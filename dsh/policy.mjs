// The turn cap belongs to the relay account/route, not to one model name.
// Defaults therefore identify known relay routes/prefixes and accept every
// model under them; users can add their own provider/model patterns below.
const DEFAULT_PROVIDERS = ['magpie', 'xing', 'xingchiapi', 'omniai'];
const DEFAULT_MODELS = ['gpt-*', '*/gpt-*'];
const DEFAULT_ROUTES = [
  { provider: 'magpie', model: 'imported-3/*' },
  { provider: 'magpie', model: 'xingchiapi/*' },
  { provider: 'magpie', model: 'omniai/*' },
  { provider: 'xing', model: '*' },
  { provider: 'xingchiapi', model: '*' },
  { provider: 'omniai', model: '*' },
];

// Upstream counts request units (assistant messages + *_call entries), not
// replies: a tool-heavy reply can burn many units. tool/result nodes are the
// visible proxy for *_call entries in the surface projection.
export const unitCount = nodes =>
  nodes.filter(n => n.kind === 'assistant/message' || n.kind === 'tool/result').length;

export function matchPattern(pattern, value) {
  if (typeof pattern !== 'string' || typeof value !== 'string') return false;
  const source = pattern.trim().split('*')
    .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${source}$`, 'i').test(value.trim());
}

export function matchRoute(routes, route) {
  if (!route) return false;
  return routes.some(r => matchPattern(r.provider, route.provider)
    && matchPattern(r.model, route.model));
}

export function matchSelection(config, route) {
  if (!route) return false;
  if (matchRoute(config.routes, route)) return true;
  // Optional user-selected models: both lists must be non-empty, so adding a
  // model pattern never silently enables compaction for every provider.
  return config.providers.length > 0 && config.models.length > 0
    && config.providers.some(pattern => matchPattern(pattern, route.provider))
    && config.models.some(pattern => matchPattern(pattern, route.model));
}

export function resolveConfig(input = {}) {
  for (const key of Object.keys(input)) {
    if (!['maxAssistantMessages', 'retainAssistantMessages', 'maxUnits', 'retainUnits', 'routes', 'providers', 'models'].includes(key)) throw new TypeError(`unknown configuration field: ${key}`);
  }
  const maxAssistantMessages = input.maxAssistantMessages ?? 95;
  const retainAssistantMessages = input.retainAssistantMessages ?? 12;
  const maxUnits = input.maxUnits ?? 85;
  const retainUnits = input.retainUnits ?? 24;
  for (const n of [maxAssistantMessages, retainAssistantMessages, maxUnits, retainUnits]) {
    if (!Number.isSafeInteger(n) || n < 1) throw new TypeError('message budgets must be positive safe integers');
  }
  if (retainAssistantMessages >= maxAssistantMessages) throw new TypeError('retainAssistantMessages must be below maxAssistantMessages');
  if (retainUnits >= maxUnits) throw new TypeError('retainUnits must be below maxUnits');
  const routes = input.routes ?? DEFAULT_ROUTES;
  if (!Array.isArray(routes) || routes.some(r => !r || typeof r.provider !== 'string' || !r.provider.trim() || typeof r.model !== 'string' || !r.model.trim())) throw new TypeError('routes must contain provider/model pairs');
  const patterns = (value, field, fallback) => {
    const list = value ?? fallback;
    if (!Array.isArray(list) || list.some(item => typeof item !== 'string' || !item.trim())) {
      throw new TypeError(`${field} must contain non-empty pattern strings`);
    }
    return list.map(item => item.trim());
  };
  return {
    maxAssistantMessages, retainAssistantMessages, maxUnits, retainUnits,
    routes: routes.map(r => ({ provider: r.provider.trim(), model: r.model.trim() })),
    providers: patterns(input.providers, 'providers', DEFAULT_PROVIDERS),
    models: patterns(input.models, 'models', DEFAULT_MODELS),
  };
}

// Framework-driven, JSON-only projection: no history polling or custom log events.
export function foldNodes(nodes, event) {
  if (event.surfaceOp === undefined) return nodes;
  const node = { seq: event.seq, kind: event.type };
  if (event.surfaceOp === 'append') return [...nodes, node];
  const start = nodes.findIndex(n => n.seq === event.surfaceOp.startSeq);
  const end = nodes.findIndex(n => n.seq === event.surfaceOp.endSeq);
  if (start < 0 || end < start) throw new Error('turn compaction: invalid surface replacement');
  return [...nodes.slice(0, start), node, ...nodes.slice(end + 1)];
}

export function selectRange(nodes, retain, balancedBefore, balancedAfter) {
  const assistants = nodes.flatMap((n, i) => n.kind === 'assistant/message' ? [i] : []);
  if (assistants.length <= retain) return null;
  const first = nodes[0]?.kind === 'system/message' ? 1 : 0;
  let keep = assistants[assistants.length - retain];
  // Include the user/tool context preceding the first retained assistant.
  while (keep > first && nodes[keep - 1].kind !== 'assistant/message' && nodes[keep - 1].kind !== 'tool/result') keep--;
  while (keep > first && (!balancedBefore(nodes[keep].seq) || !balancedAfter(nodes[keep - 1].seq))) keep--;
  // A summary request must itself remain below the upstream unit cap:
  // at most 80 units (assistant + tool/result) per compacted segment.
  let units = 0, cap = keep;
  for (let i = first; i < keep; i++) {
    if (nodes[i].kind === 'assistant/message' || nodes[i].kind === 'tool/result') units++;
    if (units > 80) { cap = i; break; }
  }
  if (cap < keep) {
    keep = cap;
    while (keep > first && (!balancedBefore(nodes[keep].seq) || !balancedAfter(nodes[keep - 1].seq))) keep--;
  }
  if (keep <= first || !balancedBefore(nodes[first].seq)) return null;
  return { start: nodes[first].seq, end: nodes[keep - 1].seq };
}

export function createPolicy(config, deps) {
  const retried = new WeakMap();
  async function compactOnce(agent, signal) {
    signal.throwIfAborted();
    const before = deps.read(agent.session);
    const range = selectRange(before, config.retainAssistantMessages,
      seq => deps.balancedBefore(agent.session, seq), seq => deps.balancedAfter(agent.session, seq));
    if (!range) throw new Error('turn compaction: no safe range; refusing to send an over-limit request');
    await deps.compact(range.start, range.end, agent, signal);
    signal.throwIfAborted();
    const after = deps.read(agent.session);
    if (unitCount(after) >= unitCount(before)) throw new Error('turn compaction: no durable reduction was committed');
  }
  async function compact(agent, signal) {
    for (let attempts = 0; attempts < 32; attempts++) {
      await compactOnce(agent, signal);
      const nodes = deps.read(agent.session);
      if (unitCount(nodes) <= config.retainUnits
        && nodes.filter(n => n.kind === 'assistant/message').length <= config.retainAssistantMessages) return;
    }
    throw new Error('turn compaction: history exceeds the bounded recovery budget');
  }
  return {
    async preStep(payload, next) {
      const { agent, modelSelection, signal } = payload;
      signal.throwIfAborted();
      if (matchSelection(config, modelSelection)) {
        const nodes = deps.read(agent.session);
        const replies = nodes.filter(n => n.kind === 'assistant/message').length;
        if (replies >= config.maxAssistantMessages || unitCount(nodes) >= config.maxUnits) {
          await compact(agent, signal);
        }
      }
      return next();
    },
    async requestError(payload, next) {
      const { agent, failure, signal, turn, step } = payload;
      const marker = `${turn}:${step}`;
      const isLimit = /session_turn_limit_exceeded|This conversation has reached \d+ model turns|当前会话模型已回复\s*\d+\s*轮/i.test(`${failure.code ?? ''} ${failure.message ?? ''}`);
      // A turn-limit error is proof this route needs compaction, even if it
      // is not in the configured routes (provider/model naming varies).
      if (!isLimit || signal.aborted || retried.get(agent) === marker) return next();
      retried.set(agent, marker);
      try {
        await compact(agent, signal);
        return { kind: 'retry' };
      } catch (error) {
        signal.throwIfAborted();
        deps.warn?.(`turn-limit recovery failed; preserving original error: ${error.message}`);
        return next();
      }
    },
  };
}
