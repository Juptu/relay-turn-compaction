// Opt-in REAL Magpie host integration. Never uses the user's HOME/config or paid APIs.
// Run: node test/magpie-runtime.mjs (optionally set MAGPIE_TEST_EXE).
// Test-only wrapper injects local HTTP transport into the unmodified production createHook.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile, appendFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const home = join(process.env.PI_SCRATCH_DIR || join(root, '.artideck'), 'host-test');
const exe = process.env.MAGPIE_TEST_EXE || 'magpie';
const port = +(process.env.MAGPIE_TEST_PORT || 34991);
const base = `http://127.0.0.1:${port}`;
// Fail before any Magpie CLI command if the chosen address is already in use.
// Never accidentally reload or send test requests to an existing live gateway.
const portProbe = createServer();
await new Promise((resolve, reject) => { portProbe.once('error', reject); portProbe.listen(port, '127.0.0.1', resolve); });
await new Promise(resolve => portProbe.close(resolve));
await mkdir(home, { recursive: true });
await mkdir(join(home, 'tmp'), { recursive: true });
// Deliberate allowlist: do not inherit provider keys, user config paths or proxy credentials.
const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'COMSPEC', 'PATH', 'PATHEXT'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
Object.assign(env, { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'), XDG_DATA_HOME: join(home, '.local', 'share'), APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'), TEMP: join(home, 'tmp'), TMP: join(home, 'tmp'), MAGPIE_ADDR: `127.0.0.1:${port}`, MAGPIE_NO_ACCOUNTS: '1', MAGPIE_PLUGIN_MARKET: 'off', HOST_TEST_SUMMARY_KEY: 'fake-local-test-only', NO_PROXY: '*' });
const commandLog = join(home, 'commands.log');
await writeFile(commandLog, 'REAL Magpie host integration; isolated paths; fake keys; local mocks only\n');
async function cli(...args) {
  const child = spawn(exe, args, { env, cwd: root, windowsHide: true });
  let stdout = '', stderr = '';
  child.stdout.on('data', d => stdout += d); child.stderr.on('data', d => stderr += d);
  const [code] = await once(child, 'exit');
  await appendFile(commandLog, `$ magpie ${args.join(' ')}\n${stdout}${stderr}[exit ${code}]\n`);
  assert.equal(code, 0, `CLI ${args[0]} failed: ${stderr}`);
  return stdout;
}
const upstream = [], summaries = [];
// Intentionally exceed the real host's default 1000ms hook timeout.
const summaryDelayMs = 1200;
let summaryMode = 'ok';
const mock = createServer(async (req, res) => {
  let text = ''; for await (const part of req) text += part;
  const body = text ? JSON.parse(text) : {};
  res.setHeader('content-type', 'application/json');
  if (req.url === '/summary' || req.url === '/responses-summary') {
    summaries.push(body);
    if (summaryMode === 'error') { res.writeHead(500); res.end(JSON.stringify({ error: 'synthetic failure' })); return; }
    await new Promise(resolve => setTimeout(resolve, summaryDelayMs));
    if (req.url === '/responses-summary') res.end(JSON.stringify({ id: 'resp-local-summary', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'LOCAL MOCK RESPONSES SUMMARY.' }] }] }));
    else res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'LOCAL MOCK SUMMARY: preserved historical work and next steps.' } }] }));
    return;
  }
  if (req.url === '/v1/models') { res.end(JSON.stringify({ data: [{ id: 'host-chat', object: 'model' }] })); return; }
  upstream.push({ path: req.url, body });
  res.end(JSON.stringify({ id: 'chatcmpl-local', object: 'chat.completion', created: 1, model: 'host-chat', choices: [{ index: 0, message: { role: 'assistant', content: 'LOCAL UPSTREAM OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
});
mock.listen(0, '127.0.0.1'); await once(mock, 'listening');
const mockURL = `http://127.0.0.1:${mock.address().port}`;
const wrapper = join(home, 'localmock-wrapper');
await mkdir(wrapper, { recursive: true });
const tracePath = join(home, 'hook-trace.jsonl');
await writeFile(tracePath, '');
await writeFile(join(wrapper, 'package.json'), JSON.stringify({ name: 'magpie-turn-compaction-host-test-only', version: '0.0.0', type: 'module', magpie: { hooks: './hooks.mjs' } }, null, 2));
await writeFile(join(wrapper, 'hooks.mjs'), `// TEST ONLY. Production URL validator is unchanged; only injected transport is local.\nimport { appendFileSync } from 'node:fs';\nimport { createHook } from ${JSON.stringify(pathToFileURL(join(root, 'hooks.mjs')).href)};\nconst hook = createHook({ fetch: async (url, init) => {\n if (url !== 'https://summary.example/v1/chat/completions') throw new Error('Unexpected external destination');\n return fetch(${JSON.stringify(mockURL + '/summary')}, init);\n} });\nexport async function onRequest(body, ctx) {\n const result = await hook(body, ctx);\n const { signal, report, ...visible } = ctx;\n appendFileSync(${JSON.stringify(tracePath)}, JSON.stringify({runtime: process.versions.bun, ctx: visible, hasSignal: signal instanceof AbortSignal, hasReport: typeof report === 'function', inputAssistants: body.messages?.filter(m => m.role === 'assistant').length, outputAssistants: result?.messages?.filter(m => m.role === 'assistant').length, rewritten: !!result}) + '\\n');\n return result;\n}\n`);
const options = { enabled: true, models: ['hostmock/host-chat'], summaryBaseUrl: 'https://summary.example/v1', summaryModel: 'fake-summary', apiKeyEnv: 'HOST_TEST_SUMMARY_KEY', directSummaryEndpoint: true, gatewayTimeoutMs: 30000 };
const messages = [{ role: 'system', content: 'Keep this system instruction intact.' }];
for (let n = 1; n <= 95; n++) messages.push({ role: 'user', content: `User ${n}` }, { role: 'assistant', content: `Assistant ${n}` });
messages.push({ role: 'user', content: 'Continue the task.' });
const body = { model: 'hostmock/host-chat', stream: false, messages };
let host, hostOutput = '';
async function request(payload, session) {
  const prior = upstream.length;
  const response = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', 'x-magpie-session': session, 'x-magpie-caller-agent': 'host-test', 'x-magpie-caller-name': 'offline-test' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(45000) });
  const text = await response.text();
  assert.equal(response.status, 200, text);
  assert.equal(upstream.length, prior + 1, text);
  return upstream.at(-1).body;
}
async function traces() { return (await readFile(tracePath, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse); }
const count = b => b.messages.filter(m => m.role === 'assistant').length;
const evidence = { magpie: '', rootLoaded: false, isolation: { home, addr: env.MAGPIE_ADDR, noAccounts: true, environmentAllowlist: true }, checks: [] };
try {
  evidence.magpie = (await cli('--version')).trim();
  await cli('plugin', 'add', root);
  await cli('plugin', 'on', root);
  let listing = JSON.parse(await cli('plugin', '--json'));
  // A previous run may have left this isolated test wrapper installed.
  if (listing.plugins?.some(p => p.spec === wrapper)) await cli('plugin', 'off', wrapper);
  assert.ok(listing.loaded?.some(p => p.spec === root), JSON.stringify(listing));
  evidence.rootLoaded = true;
  await cli('provider', 'add', 'HostMock', 'id=hostmock', `url=${mockURL}/v1`, 'key=host-test-fake', 'models=host-chat', 'list=off');
  await cli('provider', 'set', 'hostmock', `url=${mockURL}/v1`, 'models=host-chat', 'list=off', 'stream=off', 'errors=pass', 'patience=off');
  // Reset overrides: exercise the actual installed package's default-disabled state.
  await cli('plugin', 'options', root, 'off');
  host = spawn(exe, ['serve'], { env, cwd: root, windowsHide: true });
  host.stdout.on('data', d => hostOutput += d); host.stderr.on('data', d => hostOutput += d);
  const deadline = Date.now() + 30000;
  while (true) {
    try { const r = await fetch(base + '/v1/models', { signal: AbortSignal.timeout(1000) }); if (r.ok) break; } catch {}
    assert.ok(Date.now() < deadline, 'isolated gateway did not start: ' + hostOutput);
    await new Promise(r => setTimeout(r, 200));
  }
  const disabled = await request(body, 'host-default-disabled');
  assert.equal(count(disabled), 95); assert.deepEqual(disabled.messages, messages); assert.equal(summaries.length, 0);
  evidence.checks.push({ name: 'real root hook disabled no-op', assistants: 95, messagesUnchanged: true, summaryCalls: 0 });
  await cli('plugin', 'off', root);
  await cli('plugin', 'add', wrapper);
  await cli('plugin', 'on', wrapper);
  await cli('plugin', 'options', wrapper, JSON.stringify(options));
  listing = JSON.parse(await cli('plugin', '--json'));
  assert.ok(listing.loaded?.some(p => p.spec === wrapper), JSON.stringify(listing));
  await new Promise(r => setTimeout(r, 600));
  for (const [route, payload] of Object.entries({
    responses: { model: body.model, input: messages, store: false },
    messages: { model: body.model, messages: messages.slice(1), max_tokens: 128 },
  })) {
    const response = await fetch(`${base}/v1/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-magpie-session': `host-${route}` }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000) });
    await response.text();
    const trace = (await traces()).find(t => t.ctx.session === `host-${route}`);
    assert.equal(response.status, 200); assert.ok(trace, `${route} request did not reach hook`); assert.equal(trace.rewritten, false);
    evidence.checks.push({ name: `gateway dispatch ${route}`, protocol: trace.ctx.protocol, path: trace.ctx.path, rewritten: trace.rewritten });
  }
  const compact = await request(body, 'host-enabled-95');
  assert.equal(count(compact), 12, JSON.stringify(await traces()));
  assert.deepEqual(compact.messages[0], messages[0]);
  assert.ok(compact.messages[1].content.includes('LOCAL MOCK SUMMARY'));
  assert.deepEqual(compact.messages.slice(2), messages.slice(167));
  assert.equal(summaries.length, 1);
  evidence.checks.push({ name: 'real host enabled production createHook 95 -> 12 + summary', before: 95, after: count(compact), leadingSystemPreserved: true, retainedTailExact: true, summaryCalls: summaries.length });
  const tools = [{ type: 'function', function: { name: 'offline_only', description: 'Declaration only', parameters: { type: 'object', properties: {} } } }];
  const withTools = { ...body, tools, tool_choice: 'auto' };
  const toolResult = await request(withTools, 'host-tools-declaration');
  assert.equal(count(toolResult), 12); assert.deepEqual(toolResult.tools, tools); assert.equal(toolResult.tool_choice, 'auto');
  evidence.checks.push({ name: 'tools declarations untouched with plain history', assistants: 12, toolsUnchanged: true });
  const toolHistory = structuredClone(withTools);
  toolHistory.messages[2].tool_calls = [{ id: 'call_local', type: 'function', function: { name: 'offline_only', arguments: '{}' } }];
  toolHistory.messages.splice(3, 0, { role: 'tool', tool_call_id: 'call_local', content: 'Synthetic historical tool result.' });
  const beforeTool = summaries.length;
  const toolFailOpen = await request(toolHistory, 'host-tool-history');
  assert.equal(count(toolFailOpen), 95); assert.deepEqual(toolFailOpen.messages, toolHistory.messages); assert.equal(summaries.length, beforeTool);
  evidence.checks.push({ name: 'historical tool_calls rejected fail-open', assistants: 95, summaryNotRequested: true });
  summaryMode = 'error';
  const beforeError = summaries.length;
  const failOpen = await request(body, 'host-error-failopen');
  assert.equal(count(failOpen), 95); assert.deepEqual(failOpen.messages, messages); assert.equal(summaries.length, beforeError + 1);
  evidence.checks.push({ name: 'summary HTTP 500 fail-open', assistants: 95, messagesUnchanged: true });
  const ctx = (await traces()).find(t => t.ctx.session === 'host-enabled-95');
  assert.ok(ctx); assert.equal(ctx.ctx.protocol, 'chat'); assert.ok(ctx.runtime); assert.equal(ctx.hasSignal, true);
  evidence.realHostContext = ctx;
  evidence.upstreamRequests = upstream.map(r => ({ path: r.path, assistants: count(r.body), tools: r.body.tools, tool_choice: r.body.tool_choice }));
  evidence.limits = ['Summary and upstream are synthetic local HTTP mocks; no paid model or live credentials tested.', 'Root hook disabled; test-only wrapper enabled production createHook with injected transport.', 'No rewritten Agent history persistence claimed.'];
  evidence.passed = true;
} catch (error) {
  evidence.passed = false; evidence.error = error.stack; process.exitCode = 1;
} finally {
  if (host && host.exitCode === null) {
    const kill = spawn('taskkill.exe', ['/PID', String(host.pid), '/T', '/F'], { windowsHide: true });
    const [killCode] = await once(kill, 'exit');
    evidence.hostProcessTerminated = killCode === 0;
    if (killCode !== 0) process.exitCode = 1;
  }
  mock.closeAllConnections(); await new Promise(r => mock.close(r));
  await writeFile(join(home, 'host.log'), hostOutput);
  await writeFile(join(home, 'evidence.json'), JSON.stringify(evidence, null, 2));
  const { summaryRequest, upstreamRequests, ...concise } = evidence;
  console.log(JSON.stringify(concise, null, 2));
}
