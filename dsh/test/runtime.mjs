import { createRequire } from 'node:module';
import { join } from 'node:path';
import assert from 'node:assert/strict';
if (!process.env.DSH_INSTALL_DIR) throw new Error('Set DSH_INSTALL_DIR to the running DSH CLI package directory');
const require = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
const { Context } = require('@deepseek-ai/cordis');
const { Session } = require('@deepseek-ai/dsh-session');
const { SessionProjectionRegistry } = require('@deepseek-ai/dsh-session-projection');
const { TokenMeter } = require('@deepseek-ai/dsh-token-meter');
const { BasicCompactionEngine } = require('@deepseek-ai/dsh-compaction-basic');
// Exercise the public package export without assuming a local installation path.
const plugin = await import('@juppt/dsh-turn-compaction');
const ctx = new Context();
const existingCompaction = { untouched: true };
ctx.provide('compaction', existingCompaction);
const guardCtx = ctx.isolate('compaction');
// Use production session, projection, token measurement and compaction code.
// Only the paid LLM summarization transport is replaced in this supporting test.
ctx.provide('llm', {
  resolveModelInfo: () => ({ context: { contextWindow: 922000 }, defaultMaxTokens: 16384 }),
  imageRequestPricing: () => undefined,
  fileRequestHandle: () => undefined,
  async *stream(options) {
    assert.equal(options.purpose, 'compaction');
    yield { type: 'text-delta', index: 0, text: '## Current Work\nContinue the user task, preserving the test contract.' };
    yield { type: 'finish', reason: { kind: 'stop' } };
  },
});
ctx.provide('sessions', { flush: async () => {} });
const projection = ctx.plugin(SessionProjectionRegistry);
const meter = ctx.plugin(TokenMeter);
const backend = guardCtx.plugin(BasicCompactionEngine, { auto: false, maxTokens: 16384 });
const guard = guardCtx.plugin(plugin, { maxAssistantMessages: 95, retainAssistantMessages: 12, autoDetectMagpieProviders: false, providers: ['magpie'], models: ['imported-3/*'] });
try {
  await projection; await meter; await backend; await guard;
  for (const fiber of [projection, meter, backend, guard]) {
    await fiber.await();
    if (fiber.error) throw fiber.error;
  }
  assert.equal(ctx.compaction, existingCompaction);
  assert.ok(guardCtx.compaction); assert.ok(ctx.sessionProjections);
  const session = Session.create('turn-compaction-integration');
  session.append('turn/start', { turn: 1 });
  session.append('system/message', { turn: 1, step: 1, message: { id: 'sys', role: 'system', content: [{ type: 'text', text: 'You are a helpful coding assistant.' }] } }, { surfaceOp: 'append' });
  session.append('request/header', { turn: 1, step: 1, reason: 'initial', header: { config: { provider: 'magpie', model: 'imported-3/gpt-6.1-sol' } } });
  for (let i = 1; i <= 105; i++) {
    session.append('step/start', { turn: 1, step: i });
    session.append('user/message', { id: `u${i}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Continue the long task. '.repeat(50) }] }, { surfaceOp: 'append' });
    session.append('assistant/message', { turn: 1, step: i, stream: [], message: { id: `a${i}`, role: 'assistant', content: [{ type: 'text', text: 'Intermediate result and rationale. '.repeat(50) }] } }, { surfaceOp: 'append' });
    session.append('step/end', { turn: 1, step: i });
  }
  const before = session.deriveMessages().filter(m => m.role === 'assistant').length;
  // Invoke through the real Cordis waterfall with an authentic open turn.
  const agent = { ctx, session, options: { provider: 'magpie', model: 'imported-3/gpt-6.1-sol' } };
  const payload = { agent, modelSelection: agent.options, signal: new AbortController().signal, turn: 1, step: 106, messages: [] };
  const { agentEvents } = require('@deepseek-ai/dsh-agent');
  const decision = await agentEvents(ctx, agent).waterfall('agent/pre-step', payload, async () => ({ accepted: true, messages: [], startsRequestSeries: true }));
  const after = session.deriveMessages().filter(m => m.role === 'assistant').length;
  assert.equal(before, 105); assert.equal(after, 12);
  assert.equal(decision.startsRequestSeries, true);
  assert.ok(session.deriveMessages().some(m => m.content?.some(b => b.type === 'text' && b.text.includes('<compacted-summary>'))));
  const ends = session.snapshotEvents().filter(e => e.type === 'compaction/end');
  assert.equal(ends.length, 1); assert.equal(ends[0].data.error, undefined);
  console.log(JSON.stringify({ runtime: process.versions.electron, before, after, compactionEnd: ends[0].data, summaryPersisted: true }));
} finally { await ctx.fiber.dispose(); }
