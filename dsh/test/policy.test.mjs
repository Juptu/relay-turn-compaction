import test from 'node:test';
import assert from 'node:assert/strict';
import { foldNodes, selectRange, createPolicy, resolveConfig, unitCount } from '../policy.mjs';

function fixture(count) {
  let nodes = [{ seq: 0, kind: 'system/message' }];
  let seq = 1;
  for (let i = 0; i < count; i++) {
    nodes = foldNodes(nodes, { seq: seq++, type: 'user/message', surfaceOp: 'append' });
    nodes = foldNodes(nodes, { seq: seq++, type: 'assistant/message', surfaceOp: 'append' });
    nodes = foldNodes(nodes, { seq: seq++, type: 'tool/result', surfaceOp: 'append' });
  }
  return nodes;
}
const config = resolveConfig({ providers: ['magpie'], models: ['imported-3/*'] });
const route = { provider: 'magpie', model: 'imported-3/gpt-6.1-sol' };
const signal = new AbortController().signal;

test('95 replies compact before the next request, retain 12 replies and tool results', async () => {
  let nodes = fixture(95);
  const calls = [];
  const agent = { session: {} };
  const policy = createPolicy(config, {
    read: () => nodes,
    balancedBefore: () => true, balancedAfter: () => true,
    async compact(start, end) {
      calls.push([start, end]);
      nodes = foldNodes(nodes, { seq: 9999, type: 'user/message', surfaceOp: { op: 'replace', startSeq: start, endSeq: end } });
    },
  });
  const decision = { accepted: true, messages: [], startsRequestSeries: true };
  assert.equal(await policy.preStep({ agent, modelSelection: route, signal }, async () => decision), decision);
  assert.ok(calls.length >= 1); // unit-capped segments
  assert.equal(nodes.filter(n => n.kind === 'assistant/message').length, 12);
  assert.equal(nodes.at(-1).seq, 285);
  const settled = calls.length;
  await policy.preStep({ agent, modelSelection: route, signal }, async () => decision);
  assert.equal(calls.length, settled);
});

test('below unit budget and unrelated routes delegate without compaction', async () => {
  let calls = 0;
  const policy = createPolicy(config, { read: () => fixture(40), balancedBefore: () => true, balancedAfter: () => true, compact: async () => { calls++; } });
  await policy.preStep({ agent: { session: {} }, modelSelection: route, signal }, async () => 'ok');
  await policy.preStep({ agent: { session: {} }, modelSelection: { provider: 'other', model: 'other' }, signal }, async () => 'ok');
  assert.equal(calls, 0);
});

test('105-reply upstream failure compacts and retries once, never loops', async () => {
  let nodes = fixture(105), calls = 0, delegates = 0;
  const agent = { session: {} };
  const policy = createPolicy(config, { read: () => nodes, route: () => route, balancedBefore: () => true, balancedAfter: () => true, async compact(start, end) { calls++; nodes = foldNodes(nodes, { seq: 9999, type: 'user/message', surfaceOp: { op: 'replace', startSeq: start, endSeq: end } }); } });
  const payload = { agent, turn: 2, step: 1, failure: { code: 'INVALID_REQUEST', message: 'This conversation has reached 105 model turns. (session_turn_limit_exceeded)' }, signal };
  assert.deepEqual(await policy.requestError(payload, async () => { delegates++; }), { kind: 'retry' });
  assert.equal(nodes.filter(n => n.kind === 'assistant/message').length, 12);
  assert.equal(await policy.requestError(payload, async () => { delegates++; }), undefined);
  assert.ok(calls >= 1); assert.equal(delegates, 1); // one retry, unit-capped segments
});

test('unrelated errors, cancellation and failed summaries never authorize retry', async () => {
  const agent = { session: {} };
  let calls = 0;
  const policy = createPolicy(config, { read: () => fixture(105), balancedBefore: () => true, balancedAfter: () => true, async compact() { calls++; throw Error('summary failed'); } });
  assert.equal(await policy.requestError({ agent, turn: 1, step: 1, failure: { message: 'HTTP 400 other error' }, signal }, async () => 'delegated'), 'delegated');
  await assert.rejects(policy.preStep({ agent, modelSelection: route, signal }, async () => 'must not dispatch'), /summary failed/);
  const aborted = AbortSignal.abort(Error('cancelled'));
  await assert.rejects(policy.preStep({ agent, modelSelection: route, signal: aborted }, async () => 'bad'), /cancelled/);
  assert.equal(calls, 1);
});

test('range never splits a tool pair and uses surface order, not numeric seq order', () => {
  const nodes = fixture(80);
  const range = selectRange(nodes, 12, seq => seq !== 205, () => true);
  assert.deepEqual(range, { start: 1, end: 121 }); // segment capped at 80 units
  const replaced = foldNodes(nodes, { seq: 9999, type: 'user/message', surfaceOp: { op: 'replace', startSeq: 1, endSeq: 204 } });
  assert.deepEqual(selectRange(replaced, 2, () => true, () => true), { start: 9999, end: 233 });
  assert.equal(replaced[0].seq, 0);
});

test('large histories are compacted in bounded summary requests', async () => {
  let nodes = fixture(250), seq = 10000;
  const sizes = [];
  const policy = createPolicy(config, {
    read: () => nodes, balancedBefore: () => true, balancedAfter: () => true,
    async compact(start, end) {
      const from = nodes.findIndex(n => n.seq === start), to = nodes.findIndex(n => n.seq === end);
      sizes.push(nodes.slice(from, to + 1).filter(n => n.kind === 'assistant/message').length);
      nodes = foldNodes(nodes, { seq: seq++, type: 'user/message', surfaceOp: { op: 'replace', startSeq: start, endSeq: end } });
    },
  });
  assert.equal(await policy.preStep({ agent: { session: {} }, modelSelection: route, signal }, async () => 'ok'), 'ok');
  assert.deepEqual(sizes, [40, 40, 40, 40, 40, 38]); // segments capped at 80 units
  assert.equal(nodes.filter(n => n.kind === 'assistant/message').length, 12);
});

test('error recovery preserves the original failure when summary fails', async () => {
  let calls = 0, warns = 0;
  const agent = { session: {} }, payload = { agent, turn: 1, step: 1, provider: route.provider, failure: { code: 'session_turn_limit_exceeded', message: 'limit' }, signal };
  const deps = { read: () => fixture(105), route: () => route, balancedBefore: () => true, balancedAfter: () => true, async compact() { calls++; throw Error('summary unavailable'); }, warn() { warns++; } };
  const policy = createPolicy(config, deps);
  const original = { kind: 'fail', failure: payload.failure };
  assert.equal(await policy.requestError(payload, async () => original), original);
  assert.equal(await policy.requestError(payload, async () => original), original);
  assert.equal(calls, 1); assert.equal(warns, 1);
  // Turn-limit error alone authorizes recovery, route naming need not match.
  const unrelated = createPolicy(config, { ...deps, route: () => ({ provider: 'other', model: 'whatever' }) });
  assert.equal(await unrelated.requestError(payload, async () => original), original);
  assert.equal(calls, 2);
});

test('configuration rejects impossible retention and unsupported fields', () => {
  assert.throws(() => resolveConfig({ maxAssistantMessages: 12, retainAssistantMessages: 12 }), /retain/);
  assert.throws(() => resolveConfig({ maxAssistantMessages: 0 }), /positive/);
  assert.throws(() => resolveConfig({ unknown: true }), /unknown/);
});

test('tool-heavy history compacts by units before 95 replies', async () => {
  // 45 replies each with a tool result = 90 units: upstream would reject,
  // reply count alone (45 < 95) would never trigger.
  let nodes = fixture(45), calls = 0;
  const policy = createPolicy(config, {
    read: () => nodes, balancedBefore: () => true, balancedAfter: () => true,
    async compact(start, end) {
      calls++;
      nodes = foldNodes(nodes, { seq: 9999, type: 'user/message', surfaceOp: { op: 'replace', startSeq: start, endSeq: end } });
    },
  });
  await policy.preStep({ agent: { session: {} }, modelSelection: route, signal }, async () => 'ok');
  assert.equal(calls, 1);
  assert.ok(nodes.filter(n => n.kind === 'assistant/message' || n.kind === 'tool/result').length <= 24);
});

test('king wildcard route triggers compaction', async () => {
  let nodes = fixture(95), calls = 0;
  const policy = createPolicy(config, {
    read: () => nodes, balancedBefore: () => true, balancedAfter: () => true,
    async compact(start, end) {
      calls++;
      nodes = foldNodes(nodes, { seq: 9999, type: 'user/message', surfaceOp: { op: 'replace', startSeq: start, endSeq: end } });
    },
  });
  await policy.preStep(
    { agent: { session: {} }, modelSelection: { provider: 'omniai', model: 'gpt-6.1-sol' }, signal },
    async () => 'ok');
  assert.ok(calls >= 1);
});

test('Magpie provider ids are resolved from relay URLs, not hard-coded', async () => {
  const { matchSelection, providerIdsForRelayUrls } = await import('../policy.mjs');
  const defaults = resolveConfig({});
  const ids = providerIdsForRelayUrls({ providers: [
    { id: 'imported-7', was: ['old-xing'], chat: 'https://api.xingchiapi.com/v1', key: 'not-retained' },
    { id: 'my-king', responses: 'https://sub.omniai.cc/v1' },
    { id: 'someone-else', chat: 'https://api.example.com/v1' },
  ] }, defaults.relayUrls);
  assert.deepEqual(ids, ['imported-7', 'old-xing', 'my-king']);
  assert.equal(matchSelection(defaults, { provider: 'magpie', model: 'imported-7/gpt-6.3-astra' }, ids), true);
  assert.equal(matchSelection(defaults, { provider: 'magpie', model: 'my-king/future-model' }, ids), true);
  assert.equal(matchSelection(defaults, { provider: 'magpie', model: 'someone-else/gpt-6.3-astra' }, ids), false);
  assert.equal(matchSelection(defaults, { provider: 'magpie', model: 'imported-3/gpt-6.3-astra' }, ids), false);
  assert.equal(matchSelection(defaults, { provider: 'omniai', model: 'anything' }, []), true);

  const custom = resolveConfig({
    routes: [], providers: ['my-relay-*'], models: ['*/gpt-6.3-astra', 'claude-*'],
    relayUrls: ['relay.example.com'], maxUnits: 70, retainUnits: 20,
  });
  assert.equal(matchSelection(custom, { provider: 'my-relay-1', model: 'vendor/gpt-6.3-astra' }), true);
  assert.equal(matchSelection(custom, { provider: 'other', model: 'claude-sonnet' }), false);
  assert.equal(custom.maxUnits, 70);
  assert.throws(() => resolveConfig({ relayUrls: [''] }), /relayUrls/);
  assert.throws(() => resolveConfig({ autoDetectMagpieProviders: 'yes' }), /autoDetectMagpieProviders/);
});


test('tool-heavy session with few replies still finds a safe range', async () => {
  // 10 replies but 100 units: assistants <= retain must not mean no range.
  let nodes = [{ seq: 0, kind: 'system/message' }, { seq: 1, kind: 'user/message' }];
  let seq = 2;
  for (let i = 0; i < 10; i++) {
    nodes.push({ seq: seq++, kind: 'assistant/message' });
    for (let j = 0; j < 9; j++) nodes.push({ seq: seq++, kind: 'tool/result' });
  }
  nodes.push({ seq: seq++, kind: 'user/message' });
  const range = selectRange(nodes, 12, () => true, () => true, 24);
  assert.ok(range);
  let calls = 0;
  const policy = createPolicy(config, {
    read: () => nodes, balancedBefore: () => true, balancedAfter: () => true,
    async compact(start, end) {
      calls++;
      nodes = foldNodes(nodes, { seq: 9999 + calls, type: 'user/message', surfaceOp: { op: 'replace', startSeq: start, endSeq: end } });
    },
  });
  const decision = { accepted: true };
  assert.equal(await policy.preStep(
    { agent: { session: {} }, modelSelection: route, signal }, async () => decision), decision);
  assert.ok(calls >= 1);
  assert.ok(unitCount(nodes) <= 24);
});


test('backend no-op segment retries smaller instead of failing the turn', async () => {
  let nodes = fixture(60), calls = 0;
  const policy = createPolicy(config, {
    read: () => nodes, balancedBefore: () => true, balancedAfter: () => true,
    async compact(start, end) {
      calls++;
      if (calls === 1) return { shadowedSeqs: [] }; // backend no-op
      const before = nodes.length;
      nodes = foldNodes(nodes, { seq: 20000 + calls, type: 'user/message', surfaceOp: { op: 'replace', startSeq: start, endSeq: end } });
      return { shadowedSeqs: Array(before - nodes.length + 1) };
    },
  });
  const decision = { accepted: true };
  assert.equal(await policy.preStep(
    { agent: { session: {} }, modelSelection: route, signal }, async () => decision), decision);
  assert.ok(calls >= 2);
  assert.ok(unitCount(nodes) <= 24);
});


test('summary-not-smaller rejection retries another segment size', async () => {
  let nodes = fixture(60), calls = 0;
  const policy = createPolicy(config, {
    read: () => nodes, balancedBefore: () => true, balancedAfter: () => true,
    async compact(start, end) {
      calls++;
      if (calls === 1) throw new Error('summary is not smaller than the shadowed content (1258 estimated framed tokens >= 1252)');
      nodes = foldNodes(nodes, { seq: 30000 + calls, type: 'user/message', surfaceOp: { op: 'replace', startSeq: start, endSeq: end } });
      return { shadowedSeqs: [1] };
    },
  });
  const decision = { accepted: true };
  assert.equal(await policy.preStep(
    { agent: { session: {} }, modelSelection: route, signal }, async () => decision), decision);
  assert.ok(calls >= 2);
  assert.ok(unitCount(nodes) <= 24);
});
