import test from 'node:test';
import assert from 'node:assert/strict';
import { createHook } from '../hooks.mjs';

const options = { enabled: true, models: ['allowed'], summaryBaseUrl: 'https://summary.example/v1', summaryModel: 'summary-model', apiKeyEnv: 'TEST_SUMMARY_KEY', directSummaryEndpoint: true, gatewayTimeoutMs: 30000 };
const context = (extra = {}) => ({ protocol: 'chat', path: '/v1/chat/completions', model: 'allowed', session: 's1', agent: 'agent', key: { id: 'key1' }, options: { ...options }, signal: new AbortController().signal, ...extra });
function body(n = 95) {
  const messages = [{ role: 'system', content: 'keep system' }, { role: 'developer', content: 'keep developer' }];
  for (let i = 1; i <= n; i++) messages.push({ role: 'user', content: `question ${i}` }, { role: 'assistant', content: `answer ${i}` });
  messages.push({ role: 'user', content: 'latest task' });
  return { model: 'allowed', stream: true, tools: [{ type: 'function', function: { name: 'future_tool' } }], messages };
}
const good = () => new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Decisions and current task.' }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } });
function setup(fetch = async () => good(), extra = {}) { return createHook({ fetch, env: { TEST_SUMMARY_KEY: 'fake-secret' }, log: () => {}, ...extra }); }
function assertArchive(out) {
  assert.ok(out);
  assert.equal(out.messages.filter(m => m.role === 'assistant').length, 12);
  assert.match(out.messages[2].content, /Archived earlier conversation/);
  assert.match(out.messages[2].content, /answer 83/);
}

test('95 replies become a user summary and 12 replies without mutating input or tools', async () => {
  let sent;
  const hook = setup(async (url, init) => { sent = { url, init, body: JSON.parse(init.body) }; return good(); });
  const input = body(), before = structuredClone(input);
  const out = await hook(input, context());
  assert.deepEqual(input, before);
  assert.equal(out.messages.filter(m => m.role === 'assistant').length, 12);
  assert.deepEqual(out.messages.slice(0, 2), before.messages.slice(0, 2));
  assert.equal(out.messages[2].role, 'user');
  assert.match(out.messages[2].content, /Decisions and current task/);
  assert.deepEqual(out.messages.slice(3), before.messages.slice(168));
  assert.deepEqual(out.tools, before.tools); assert.equal(out.stream, true); assert.equal(out.model, 'allowed');
  assert.equal(sent.url, 'https://summary.example/v1/chat/completions');
  assert.equal(sent.body.model, 'summary-model'); assert.equal(sent.body.stream, false);
  assert.equal(sent.body.tools, undefined); assert.equal(sent.init.redirect, 'error');
  assert.ok(sent.init.signal); assert.match(sent.body.messages[1].content, /answer 83/);
  assert.doesNotMatch(sent.body.messages[1].content, /answer 84|latest task|fake-secret/);
});

test('84 units, disabled, empty model selection, disallowed model and unsupported protocol are no-ops; broken summary config flattens locally', async () => {
  let calls = 0; const hook = setup(async () => { calls++; return good(); });
  assert.equal(await hook(body(84), context()), undefined);
  for (const patch of [{ enabled: false }, { models: [] }]) {
    assert.equal(await hook(body(), context({ options: { ...options, ...patch } })), undefined);
  }
  // Summary layer broken but basic config usable: no summary request is sent,
  // the over-limit history is folded locally instead of passing through.
  for (const patch of [{ apiKeyEnv: '' }, { summaryModel: '' }, { directSummaryEndpoint: false }, { gatewayTimeoutMs: 1000 }, { summaryBaseUrl: '' }]) {
    assertArchive(await hook(body(), context({ options: { ...options, ...patch } })));
  }
  for (const patch of [{ options: undefined }, { model: 'other' }, { protocol: 'responses' }, { path: '/v1/responses' }]) assert.equal(await hook(body(), context(patch)), undefined);
  assert.equal(calls, 0);
});

test('multimodal, stateful and mid-history instructions pass through; reasoning fields compress and unknown text shapes flatten', async () => {
  let calls = 0; const hook = setup(async () => { calls++; return good(); });
  for (const message of [
    { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:...' } }] },
    { role: 'system', content: 'new instruction' },
  ]) {
    const b = body(); b.messages.splice(20, 0, message); const before = structuredClone(b);
    assert.equal(await hook(b, context()), undefined); assert.deepEqual(b, before);
  }
  const b = body(); b.previous_response_id = 'resp_1'; assert.equal(await hook(b, context()), undefined);
  assert.equal(calls, 0);
  // Pi-style assistant reasoning_content no longer abandons the history.
  const reasoning = body();
  reasoning.messages.splice(20, 0, { role: 'assistant', content: 'visible', reasoning_content: 'opaque' });
  const summarized = await hook(reasoning, context());
  assert.ok(summarized); assert.equal(calls, 1);
  // Unknown extra field on a plain-text message: generic lossless flatten.
  const named = body();
  named.messages.splice(20, 0, { role: 'user', content: 'named', name: 'named' });
  const flattened = await hook(named, context());
  assertArchive(flattened);
  assert.match(flattened.messages[2].content, /named/);
  assert.equal(calls, 1);
});

test('unsafe endpoints and missing key never send history; local flatten still applies', async () => {
  let calls = 0; const hook = setup(async () => { calls++; return good(); });
  for (const url of ['http://summary.example/v1', 'https://localhost/v1', 'https://127.0.0.1/v1', 'https://[::1]/v1', 'https://10.2.3.4/v1', 'https://192.168.1.1/v1', 'https://169.254.169.254/v1', 'https://fixture-user@summary.example/v1', 'https://summary.example/v1?key=x', 'https://foo.local/v1']) {
    assertArchive(await hook(body(), context({ options: { ...options, summaryBaseUrl: url } })));
  }
  assertArchive(await setup(async () => { calls++; return good(); }, { env: {} })(body(), context()));
  assert.equal(calls, 0);
});

test('summary errors fall back to local flatten without mutating input; pre-abort passes through', async () => {
  for (const fetch of [async () => { throw Error('network'); }, async () => new Response('oops', { status: 500 }), async () => new Response('bad json'), async () => new Response(JSON.stringify({ choices: [{ message: { content: '' }, finish_reason: 'stop' }] })), async () => new Response(JSON.stringify({ choices: [{ message: { content: 'truncated' }, finish_reason: 'length' }] })), async () => new Response('x'.repeat(70000))]) {
    const b = body(), before = structuredClone(b); assertArchive(await setup(fetch)(b, context())); assert.deepEqual(b, before);
  }
  let calls = 0; const ac = new AbortController(); ac.abort();
  assert.equal(await setup(async () => { calls++; return good(); })(body(), context({ signal: ac.signal })), undefined); assert.equal(calls, 0);
});

test('session cache reuses a stable prefix on growing history but never edited prefixes, keys or sessions', async () => {
  let calls = 0; const hook = setup(async () => { calls++; return good(); });
  await hook(body(), context());
  const out = await hook(body(96), context());
  assert.equal(out.messages.filter(m => m.role === 'assistant').length, 13); assert.equal(calls, 1);
  const edited = body(96); edited.messages[2].content = 'edited question'; await hook(edited, context()); assert.equal(calls, 2);
  await hook(body(), context({ session: 's2' })); assert.equal(calls, 3);
  await hook(body(), context({ key: { id: 'key2' } })); assert.equal(calls, 4);
  await hook(body(), context({ options: { ...options, summaryModel: 'different' } })); assert.equal(calls, 5);
});

test('without session no persistent cache; TTL expires; bounded cache evicts old sessions', async () => {
  let calls = 0, now = 0; const hook = setup(async () => { calls++; return good(); }, { now: () => now, ttlMs: 10, maxEntries: 2 });
  await hook(body(), context({ session: '' })); await hook(body(), context({ session: '' })); assert.equal(calls, 2);
  await hook(body(), context()); now = 11; await hook(body(), context()); assert.equal(calls, 4);
  await hook(body(), context({ session: 's2' })); await hook(body(), context({ session: 's3' })); await hook(body(), context()); assert.equal(calls, 7);
});

test('parallel same-prefix calls share work but aborting one caller leaves another intact', async () => {
  let calls = 0, release; const gate = new Promise(r => { release = r; });
  const hook = setup(async () => { calls++; await gate; return good(); });
  const ac = new AbortController();
  const first = hook(body(), context({ signal: ac.signal }));
  const second = hook(body(), context());
  await new Promise(r => setImmediate(r)); ac.abort(); release();
  assert.equal(await first, undefined); assert.ok(await second); assert.equal(calls, 1);
});

test('internal deadline aborts stalled fetch; failures do not poison cache', async () => {
  let calls = 0; const hook = setup(async (_url, { signal }) => { calls++; if (calls === 1) return new Promise((_r, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); }); return good(); }, { timeoutMs: 15 });
  assertArchive(await hook(body(), context()));
  assert.ok(await hook(body(), context())); assert.equal(calls, 2);
});

test('cached prefix can roll forward with another model summary, bounded source only', async () => {
  const sources = []; const hook = setup(async (_url, init) => { sources.push(JSON.parse(init.body).messages[1].content); return good(); });
  await hook(body(), context()); const out = await hook(body(178), context());
  assert.equal(out.messages.filter(m => m.role === 'assistant').length, 12); assert.equal(sources.length, 2);
  assert.match(sources[1], /Decisions and current task/); assert.match(sources[1], /answer 166/); assert.doesNotMatch(sources[1], /answer 1"|answer 167/);
});

test('oversized uncached histories flatten locally without unbounded summary input', async () => {
  let calls = 0; const hook = setup(async () => { calls++; return good(); });
  assertArchive(await hook(body(250), context()));
  const b = body(); b.messages[2].content = 'x'.repeat(270000);
  assertArchive(await hook(b, context())); assert.equal(calls, 0);
});
test('Magpie gateway Responses summary uses local gateway credentials and parses output_text', async () => {
  let sent;
  const hook = createHook({ log: () => {}, env: { MAGPIE_SUMMARY_GATEWAY_KEY: 'gateway-key-only' }, fetch: async (url, init) => {
    sent = { url, init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ id: 'resp_summary', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Gateway summary.' }] }] }));
  } });
  const opts = { ...options, models: ['imported-3/gpt-6.1-sol'], summaryBaseUrl: 'http://127.0.0.1:3425/v1', summaryModel: 'imported-3/gpt-6.1-sol', apiKeyEnv: 'MAGPIE_SUMMARY_GATEWAY_KEY', summaryProtocol: 'responses', magpieGateway: true, gatewayProvider: 'imported-3', directSummaryEndpoint: false };
  const request = body(); request.model = 'imported-3/gpt-6.1-sol';
  const ctx = context({ model: 'imported-3/gpt-6.1-sol', options: opts, protocol: 'chat' });
  const out = await hook(request, ctx);
  assert.equal(sent.url, 'http://127.0.0.1:3425/v1/responses');
  assert.equal(sent.init.headers.authorization, 'Bearer gateway-key-only');
  assert.equal(sent.body.model, 'imported-3/gpt-6.1-sol');
  assert.equal(sent.body.store, false); assert.equal(sent.body.stream, false);
  assert.match(sent.body.instructions, /Summarize the supplied conversation data/);
  assert.match(sent.body.input, /answer 83/);
  assert.match(out.messages[2].content, /Gateway summary/);
  assert.equal(await hook(sent.body, context({ model: 'imported-3/gpt-6.1-sol', protocol: 'responses', path: '/v1/responses', options: opts })), undefined);
});

test('Magpie gateway mode rejects unsafe summary config without sending, flattening locally instead', async () => {
  let calls = 0; const hook = createHook({ log: () => {}, env: { MAGPIE_SUMMARY_GATEWAY_KEY: 'gateway-key-only' }, fetch: async () => { calls++; return new Response('{}'); } });
  for (const patch of [{ summaryBaseUrl: 'https://remote.example/v1' }, { summaryBaseUrl: 'http://10.0.0.1:3425/v1' }, { summaryProtocol: 'bogus' }, { summaryModel: 'other/gpt' }, { models: ['other/gpt'] }]) {
    const opts = { ...options, summaryBaseUrl: 'http://127.0.0.1:3425/v1', summaryModel: 'imported-3/gpt-6.1-sol', apiKeyEnv: 'MAGPIE_SUMMARY_GATEWAY_KEY', summaryProtocol: 'responses', magpieGateway: true, gatewayProvider: 'imported-3', directSummaryEndpoint: false, ...patch };
    const request = body(); request.model = opts.models[0];
    assertArchive(await hook(request, context({ model: opts.models[0], options: opts })));
  }
  assert.equal(calls, 0);
});

test('Responses ingress compacts only complete plain-text input arrays and preserves other request fields', async () => {
  let calls = 0;
  const hook = setup(async () => { calls++; return good(); });
  const history = [];
  for (let i = 1; i <= 95; i++) history.push({ role: 'user', content: `question ${i}` }, { role: 'assistant', content: `answer ${i}` });
  history.push({ role: 'user', content: 'latest task' });
  const request = { model: 'allowed', input: history, store: false, stream: false, tools: [{ type: 'function', name: 'future_tool' }] };
  const ctx = context({ protocol: 'responses', path: '/v1/responses' });
  const out = await hook(request, ctx);
  assert.equal(calls, 1);
  assert.equal(out.input.filter(item => item.role === 'assistant').length, 12);
  assert.equal(out.input[0].role, 'user');
  assert.match(out.input[0].content, /Decisions and current task/);
  assert.deepEqual(out.input.slice(1), history.slice(166));
  assert.deepEqual(out.tools, request.tools); assert.equal(out.store, false); assert.equal(out.stream, false);
  assert.deepEqual(request.input, history);
});

test('Responses stateful, multimodal and unknown shapes pass through without summary', async () => {
  let calls = 0;
  const hook = setup(async () => { calls++; return good(); });
  const history = [];
  for (let i = 1; i <= 95; i++) history.push({ role: 'user', content: `question ${i}` }, { role: 'assistant', content: `answer ${i}` });
  const ctx = context({ protocol: 'responses', path: '/v1/responses' });
  for (const patch of [
    { previous_response_id: 'resp_previous' },
    { conversation: 'conversation-id' },
    { input: [...history.slice(0, -1), { role: 'user', content: [{ type: 'input_image', image_url: 'data:...' }] }] },
  ]) {
    const request = { model: 'allowed', input: history, ...patch };
    const before = structuredClone(request);
    assert.equal(await hook(request, ctx), undefined);
    assert.deepEqual(request, before);
  }
  assert.equal(calls, 0);
  // Assistant reasoning metadata is ignored, not a reason to abandon history.
  const withReasoning = { model: 'allowed', input: [...history.slice(0, -1),
    { role: 'assistant', content: 'visible', reasoning: 'hidden' }] };
  assert.ok(await hook(withReasoning, ctx));
  assert.equal(calls, 1);
});

test('Magpie model selection accepts user wildcard patterns', async () => {
  let calls = 0;
  const hook = setup(async () => { calls++; return good(); });
  const request = body(); request.model = 'imported-3/gpt-6.3-astra';
  const out = await hook(request, context({
    model: 'imported-3/gpt-6.3-astra',
    options: { ...options, models: ['*/gpt-*'] },
  }));
  assert.ok(out); assert.equal(calls, 1);
  assert.equal(await hook(request, context({
    model: 'imported-3/gpt-6.3-astra',
    options: { ...options, models: ['*/claude-*'] },
  })), undefined);
  assert.equal(calls, 1);
});

test('Magpie hook resolves user-specific provider ids from relay URLs', async () => {
  let calls = 0;
  const hook = createHook({
    log: () => {},
    env: { TEST_SUMMARY_KEY: 'fake-secret' },
    fetch: async () => { calls++; return good(); },
    detectProviderIds: options => options.relayUrls?.includes('https://sub.omniai.cc')
      ? ['imported-7', 'my-omni'] : [],
  });
  const request = body(); request.model = 'my-omni/gpt-6.3-astra';
  const out = await hook(request, context({
    model: 'my-omni/gpt-6.3-astra',
    options: { ...options, models: [], relayUrls: ['https://api.xingchiapi.com', 'https://sub.omniai.cc'] },
  }));
  assert.ok(out); assert.equal(calls, 1);
  request.model = 'someone-else/gpt-6.3-astra';
  assert.equal(await hook(request, context({
    model: 'someone-else/gpt-6.3-astra',
    options: { ...options, models: [], relayUrls: ['https://sub.omniai.cc'] },
  })), undefined);
  assert.equal(calls, 1);
});

test('provider add, manual id rename and delete are picked up without restart', async () => {
  const { createMagpieProviderDetector } = await import('../hooks.mjs');
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'magpie-providers-'));
  const path = join(dir, 'providers.json');
  const options = { relayUrls: ['https://api.xingchiapi.com', 'https://sub.omniai.cc'], magpieProvidersPath: path };
  const detect = createMagpieProviderDetector({});
  try {
    await writeFile(path, JSON.stringify({ providers: [
      { id: 'imported-7', chat: 'https://api.xingchiapi.com/v1', key: 'x' },
    ] }));
    assert.deepEqual(detect(options), ['imported-7']);
    // Add OmniAi and manually rename the Xingchi id (old id kept in `was`).
    await writeFile(path, JSON.stringify({ providers: [
      { id: 'my-xingchi', was: ['imported-7'], chat: 'https://api.xingchiapi.com/v1', key: 'x' },
      { id: 'omni-custom', responses: 'https://sub.omniai.cc/v1', key: 'y' },
    ] }));
    assert.deepEqual(detect(options), ['my-xingchi', 'imported-7', 'omni-custom']);
    // Delete both providers.
    await writeFile(path, JSON.stringify({ providers: [] }));
    assert.deepEqual(detect(options), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Anthropic Messages ingress compacts text blocks and preserves system/tools', async () => {
  let sent;
  const hook = setup(async (url, init) => {
    sent = { url, init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({
      type: 'message', role: 'assistant', stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'Anthropic summary.' }],
    }));
  });
  const messages = [];
  for (let i = 1; i <= 95; i++) {
    messages.push({ role: 'user', content: [{ type: 'text', text: `question ${i}` }] });
    messages.push({ role: 'assistant', content: [{ type: 'text', text: `answer ${i}` }] });
  }
  messages.push({ role: 'user', content: 'latest task' });
  const request = {
    model: 'allowed', max_tokens: 4096, stream: true,
    system: [{ type: 'text', text: 'keep system' }],
    tools: [{ name: 'future_tool', input_schema: { type: 'object' } }],
    messages,
  };
  const before = structuredClone(request);
  const out = await hook(request, context({
    protocol: 'anthropic', path: '/v1/messages',
    options: { ...options, summaryBaseUrl: 'https://summary.example', summaryProtocol: 'anthropic' },
  }));
  assert.deepEqual(request, before);
  assert.equal(sent.url, 'https://summary.example/v1/messages');
  assert.equal(sent.init.headers['x-api-key'], 'fake-secret');
  assert.equal(sent.init.headers['anthropic-version'], '2023-06-01');
  assert.match(sent.body.system, /Summarize the supplied conversation data/);
  assert.match(sent.body.messages[0].content, /answer 83/);
  assert.equal(out.messages.filter(m => m.role === 'assistant').length, 12);
  assert.equal(out.messages[0].role, 'user');
  assert.match(out.messages[0].content[0].text, /Anthropic summary/);
  assert.match(out.messages[0].content[1].text, /question 84/);
  assert.deepEqual(out.system, before.system);
  assert.deepEqual(out.tools, before.tools);
  assert.equal(out.max_tokens, 4096);

  // A tool_use block in the summarized prefix is folded into the summary.
  const toolRequest = structuredClone(request);
  toolRequest.messages.splice(20, 0, { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'x', input: {} }] });
  const toolOut = await hook(toolRequest, context({
    protocol: 'anthropic', path: '/v1/messages',
    options: { ...options, summaryProtocol: 'anthropic' },
  }));
  assert.ok(toolOut);
});

test('summary protocol can be Chat, Responses or Anthropic in gateway mode', async () => {
  const replies = {
    chat: () => good(),
    responses: () => new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Responses summary.' }] }] })),
    anthropic: () => new Response(JSON.stringify({ type: 'message', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Anthropic summary.' }] })),
  };
  const endpoints = {
    chat: 'http://127.0.0.1:3425/v1/chat/completions',
    responses: 'http://127.0.0.1:3425/v1/responses',
    anthropic: 'http://127.0.0.1:3425/v1/messages',
  };
  for (const protocol of ['chat', 'responses', 'anthropic']) {
    let sent;
    const hook = createHook({
      log: () => {},
      env: { MAGPIE_SUMMARY_GATEWAY_KEY: 'gateway-key-only' },
      fetch: async (url, init) => { sent = { url, init }; return replies[protocol](); },
    });
    const opts = { ...options, models: ['relay/model'], summaryBaseUrl: 'http://127.0.0.1:3425/v1',
      summaryModel: 'relay/model', apiKeyEnv: 'MAGPIE_SUMMARY_GATEWAY_KEY',
      summaryProtocol: protocol, magpieGateway: true, gatewayProvider: 'relay', directSummaryEndpoint: false };
    const request = body(); request.model = 'relay/model';
    const out = await hook(request, context({ model: 'relay/model', options: opts }));
    assert.ok(out, protocol);
    assert.equal(sent.url, endpoints[protocol]);
    if (protocol === 'anthropic') {
      assert.equal(sent.init.headers['x-api-key'], 'gateway-key-only');
      assert.equal(sent.init.headers.authorization, 'Bearer gateway-key-only');
    }
  }
});


test('hook skips DSH by default and can scope to named agents', async () => {
  let calls = 0;
  const hook = setup(async () => { calls++; return good(); });
  assert.equal(await hook(body(), context({ agent: 'dsh' })), undefined);
  assert.equal(await hook(body(), context({ caller: { agent: 'deepseek-harness' } })), undefined);
  assert.ok(await hook(body(), context({ agent: 'codex' })));
  assert.ok(await hook(body(), context({ agent: 'claude-desktop' })));
  assert.equal(calls, 2);
  const scoped = { ...options, agents: ['codex', 'pi*'], excludeAgents: [] };
  assert.ok(await hook(body(), context({ agent: 'pi-desktop', options: scoped })));
  assert.equal(await hook(body(), context({ agent: 'claude-desktop', options: scoped })), undefined);
  assert.ok(await hook(body(), context({ agent: 'dsh', options: { ...scoped, agents: ['dsh'] } })));
});

test('Chat tool history compacts by units and never splits a tool pair', async () => {
  let sent;
  const hook = setup(async (url, init) => { sent = JSON.parse(init.body); return good(); });
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'task' }];
  for (let i = 1; i <= 50; i++) {
    messages.push({ role: 'assistant', content: '', tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'read_file', arguments: `{"path":"f${i}"}` } }] });
    messages.push({ role: 'tool', tool_call_id: `c${i}`, content: `result ${i}` });
  }
  messages.push({ role: 'user', content: 'continue' });
  const out = await hook({ model: 'allowed', messages }, context());
  assert.ok(out);
  assert.equal(out.messages[0].role, 'system');
  assert.match(out.messages[1].content, /Decisions and current task/);
  const tail = out.messages.slice(2);
  assert.notEqual(tail[0].role, 'tool');
  const callIds = new Set(tail.flatMap(m => (m.tool_calls ?? []).map(c => c.id)));
  for (const m of tail) if (m.role === 'tool') assert.ok(callIds.has(m.tool_call_id));
  assert.ok(tail.filter(m => m.role === 'assistant').length <= 12);
  assert.match(sent.messages[1].content, /tool call read_file/);
  assert.match(sent.messages[1].content, /result 38/);
});

test('Responses function_call history compacts and keeps pairs intact', async () => {
  const hook = setup(async () => good());
  const input = [{ role: 'user', content: 'task' }];
  for (let i = 1; i <= 50; i++) {
    input.push({ type: 'reasoning', id: `r${i}`, summary: [] });
    input.push({ type: 'function_call', call_id: `c${i}`, name: 'shell', arguments: `{"cmd":"ls ${i}"}` });
    input.push({ type: 'function_call_output', call_id: `c${i}`, output: `out ${i}` });
  }
  input.push({ role: 'user', content: 'continue' });
  const out = await hook({ model: 'allowed', input }, context({ protocol: 'responses', path: '/v1/responses' }));
  assert.ok(out);
  assert.match(out.input[0].content, /Decisions and current task/);
  const tail = out.input.slice(1);
  assert.notEqual(tail[0].type, 'function_call_output');
  const callIds = new Set(tail.filter(i => i.type === 'function_call').map(i => i.call_id));
  for (const item of tail) if (item.type === 'function_call_output') assert.ok(callIds.has(item.call_id));
});

test('Anthropic tool_use/tool_result history compacts and keeps pairs intact', async () => {
  const hook = setup(async () => good());
  const messages = [{ role: 'user', content: 'task' }];
  for (let i = 1; i <= 50; i++) {
    messages.push({ role: 'assistant', content: [{ type: 'tool_use', id: `t${i}`, name: 'read', input: { path: `f${i}` } }] });
    messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: `result ${i}` }] });
  }
  messages.push({ role: 'user', content: 'continue' });
  const out = await hook(
    { model: 'allowed', max_tokens: 4096, system: 'sys', messages },
    context({ protocol: 'anthropic', path: '/v1/messages' }));
  assert.ok(out);
  assert.equal(out.system, 'sys');
  const first = out.messages[0];
  assert.equal(first.role, 'user');
  assert.match(JSON.stringify(first.content), /Decisions and current task/);
  const useIds = new Set(out.messages.flatMap(m => Array.isArray(m.content)
    ? m.content.filter(b => b.type === 'tool_use').map(b => b.id) : []));
  for (const m of out.messages) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content) if (b.type === 'tool_result') assert.ok(useIds.has(b.tool_use_id));
  }
});

test('Gemini generateContent history with function calls compacts', async () => {
  let sent;
  const hook = setup(async (url, init) => {
    sent = { url, init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({
      candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: 'Gemini summary.' }] } }],
    }));
  });
  const contents = [{ role: 'user', parts: [{ text: 'task' }] }];
  for (let i = 1; i <= 50; i++) {
    contents.push({ role: 'model', parts: [{ functionCall: { name: 'read', args: { path: `f${i}` } } }] });
    contents.push({ role: 'user', parts: [{ functionResponse: { name: 'read', response: { result: `result ${i}` } } }] });
  }
  contents.push({ role: 'user', parts: [{ text: 'continue' }] });
  const request = { systemInstruction: { parts: [{ text: 'sys' }] }, contents };
  const out = await hook(request, context({
    protocol: 'gemini', path: '/v1beta/models/allowed:generateContent',
    options: { ...options, summaryBaseUrl: 'https://summary.example', summaryProtocol: 'gemini' },
  }));
  assert.ok(out);
  assert.equal(sent.url, 'https://summary.example/v1beta/models/summary-model:generateContent');
  assert.equal(sent.init.headers['x-goog-api-key'], 'fake-secret');
  assert.deepEqual(out.systemInstruction, request.systemInstruction);
  assert.equal(out.contents[0].role, 'user');
  assert.match(out.contents[0].parts[0].text, /Gemini summary/);
  const tail = out.contents.slice(1);
  assert.ok(!tail[0].parts.some(part => part.functionResponse));
});

test('flatten mode folds older history verbatim without calling a summary model', async () => {
  let calls = 0;
  const hook = setup(async () => { calls++; return good(); });
  const out = await hook(body(), context({ options: { enabled: true, mode: 'flatten', models: ['allowed'] } }));
  assert.equal(calls, 0);
  assert.equal(out.messages.filter(m => m.role === 'assistant').length, 12);
  assert.match(out.messages[2].content, /Archived earlier conversation/);
  assert.match(out.messages[2].content, /answer 1/);
  assert.match(out.messages[2].content, /answer 83/);
  assert.doesNotMatch(out.messages[2].content, /latest task/);
});

test('failure log is one structured line, deduplicated for 60s, and leaks no body or secret', async () => {
  const logs = [];
  let now = 1000000;
  const hook = setup(async () => { throw Error('fake-secret answer 1 question 1'); },
    { log: line => logs.push(line), now: () => now });
  assertArchive(await hook(body(), context({ agent: 'pi-desktop' })));
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^\[relay-turn-compaction\] fallback reason=summary_failed action=flatten model=allowed agent=pi-desktop assistants=95 units=95$/);
  assert.doesNotMatch(logs[0], /fake-secret|answer|question/);
  assertArchive(await hook(body(), context({ agent: 'pi-desktop' })));
  assert.equal(logs.length, 1);
  now += 60001;
  assertArchive(await hook(body(), context({ agent: 'pi-desktop' })));
  assert.equal(logs.length, 2);
  const quiet = setup(async () => { throw Error('network'); }, { log: line => logs.push(line) });
  assertArchive(await quiet(body(), context({ options: { ...options, logFailures: false } })));
  assert.equal(logs.length, 2);
});

test('no failure log below threshold, when disabled, or for intentional agent skips', async () => {
  const logs = [];
  const hook = setup(async () => { throw Error('network'); }, { log: line => logs.push(line) });
  assert.equal(await hook(body(84), context({ options: { ...options, summaryBaseUrl: 'http://unsafe.example/v1' } })), undefined);
  assert.equal(await hook(body(), context({ options: { ...options, enabled: false } })), undefined);
  assert.equal(await hook(body(), context({ agent: 'dsh' })), undefined);
  assert.equal(await hook(body(), context({ caller: { agent: 'deepseek-harness' } })), undefined);
  assert.equal(await hook(body(), context({ agent: 'claude-desktop', options: { ...options, agents: ['codex'] } })), undefined);
  assert.deepEqual(logs, []);
});

test('model-unmatched and unknown-protocol skips log only at or over threshold', async () => {
  const logs = [];
  const hook = setup(async () => good(), { log: line => logs.push(line) });
  assert.equal(await hook(body(), context({ model: 'other' })), undefined);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /skip reason=model_unmatched model=other agent=agent assistants=95 units=95/);
  assert.equal(await hook(body(84), context({ model: 'other-below' })), undefined);
  assert.equal(logs.length, 1);
  assert.equal(await hook(body(), context({ protocol: 'bogus', path: '/whatever' })), undefined);
  assert.equal(logs.length, 2);
  assert.match(logs[1], /skip reason=unknown_protocol/);
});

test('basic config invalid logs a skip; summary config invalid logs the flatten fallback', async () => {
  const logs = [];
  let calls = 0;
  const hook = setup(async () => { calls++; return good(); }, { log: line => logs.push(line) });
  assert.equal(await hook(body(), context({ options: { ...options, models: [] } })), undefined);
  assert.match(logs[0], /skip reason=model_selection_empty/);
  assert.equal(await hook(body(), context({ options: { ...options, maxAssistantMessages: 200 } })), undefined);
  assert.match(logs[1], /skip reason=thresholds_invalid/);
  assertArchive(await hook(body(), context({ options: { ...options, summaryBaseUrl: 'https://127.0.0.1/v1' } })));
  assert.match(logs[2], /fallback reason=summary_url_unsafe action=flatten/);
  assert.equal(calls, 0);
});

test('Pi reasoning fields and tool name compress; reasoning never enters the summary source', async () => {
  let sent;
  const hook = setup(async (url, init) => { sent = JSON.parse(init.body); return good(); });
  const b = body();
  for (const m of b.messages) if (m.role === 'assistant') m.reasoning_content = 'secret-thinking';
  b.messages.splice(20, 0,
    { role: 'assistant', content: '', thinking: 'secret-thinking', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"f"}' } }] },
    { role: 'tool', tool_call_id: 'c1', name: 'read_file', content: 'file result' });
  const out = await hook(b, context({ agent: 'pi-desktop' }));
  assert.ok(out);
  assert.match(out.messages[2].content, /Decisions and current task/);
  assert.doesNotMatch(sent.messages[1].content, /secret-thinking/);
  assert.match(sent.messages[1].content, /tool call read_file/);
});

test('unknown text shape with tool history generic-flattens without splitting pairs', async () => {
  const logs = [];
  let calls = 0;
  const hook = setup(async () => { calls++; return good(); }, { log: line => logs.push(line) });
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'task', metadata: { client: 'pi' } }];
  for (let i = 1; i <= 50; i++) {
    messages.push({ role: 'assistant', content: '', tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'read_file', arguments: `{"path":"f${i}"}` } }] });
    messages.push({ role: 'tool', tool_call_id: `c${i}`, name: 'read_file', content: `result ${i}` });
  }
  messages.push({ role: 'user', content: 'continue' });
  const out = await hook({ model: 'allowed', messages }, context({ agent: 'pi-desktop' }));
  assert.ok(out); assert.equal(calls, 0);
  assert.equal(out.messages[0].role, 'system');
  assert.match(out.messages[1].content, /Archived earlier conversation/);
  const tail = out.messages.slice(2);
  assert.notEqual(tail[0].role, 'tool');
  const callIds = new Set(tail.flatMap(m => (m.tool_calls ?? []).map(c => c.id)));
  for (const m of tail) if (m.role === 'tool') assert.ok(callIds.has(m.tool_call_id));
  assert.ok(tail.filter(m => m.role === 'assistant').length <= 12);
  assert.match(logs[0], /fallback reason=unknown_shape action=generic_flatten/);
});

test('multimodal history still fails open and logs the skip', async () => {
  const logs = [];
  let calls = 0;
  const hook = setup(async () => { calls++; return good(); }, { log: line => logs.push(line) });
  const b = body();
  b.messages.splice(20, 0, { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:...' } }] });
  const before = structuredClone(b);
  assert.equal(await hook(b, context()), undefined);
  assert.deepEqual(b, before);
  assert.equal(calls, 0);
  assert.match(logs[0], /skip reason=multimodal/);
});

test('summary capacity full falls back to flatten instead of passing over-limit history', async () => {
  const logs = [];
  let calls = 0, release;
  const gate = new Promise(r => { release = r; });
  const hook = setup(async () => { calls++; await gate; return good(); },
    { log: line => logs.push(line) });
  const pending = Array.from({ length: 8 }, (_, i) => hook(body(), context({ session: `busy-${i}` })));
  await new Promise(r => setImmediate(r));
  assertArchive(await hook(body(), context({ session: 'busy-9' })));
  assert.equal(calls, 8);
  assert.match(logs[0], /fallback reason=summary_busy action=flatten/);
  release();
  for (const out of await Promise.all(pending)) assert.ok(out);
});
