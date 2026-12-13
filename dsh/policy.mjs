// The turn cap belongs to the relay account/route, not to one model name.
// A Magpie provider id is user-specific (imported-3, imported-7, a custom
// name, ...), so it must not be hard-coded. The host reads Magpie's provider
// list and resolves the ids whose endpoint URL belongs to a known relay;
// only those ids (and their previous ids) are matched. Direct DSH providers
// named after a relay remain as a fallback, and users can still add their
// own provider/model patterns or exact routes.
export const DEFAULT_RELAY_URLS = [
  'https://api.xingchiapi.com',
  'https://sub.omniai.cc',
];
const DEFAULT_PROVIDERS = [];
const DEFAULT_MODELS = [];
const DEFAULT_ROUTES = [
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

const normalizeHost = host => String(host ?? '').trim().toLowerCase()
  .replace(/^\[|\]$/g, '').replace(/\.$/, '').replace(/^www\./, '');

export function hostOf(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const raw = value.trim();
  try { return normalizeHost(new URL(raw).hostname); } catch { /* bare host below */ }
  try { return normalizeHost(new URL(`https://${raw}`).hostname); } catch { return ''; }
}

const hostMatches = (host, relayHost) => Boolean(host && relayHost)
  && (host === relayHost || host.endsWith(`.${relayHost}`) || relayHost.endsWith(`.${host}`));

// Magpie stores each provider as { id, was?, chat?, responses?, anthropic?,
// gemini?, website?, keysUrl?, ... } in providers.json. Extract only the ids
// whose URLs belong to a configured relay; never retain keys or other fields.
const PROVIDER_URL_FIELDS = [
  'chat', 'responses', 'anthropic', 'gemini', 'decide',
  'website', 'keysUrl', 'modelsURL', 'mediaURL', 'balanceURL',
];
export function providerIdsForRelayUrls(data, relayUrls = DEFAULT_RELAY_URLS) {
  const relayHosts = [...new Set((relayUrls ?? []).map(hostOf).filter(Boolean))];
  const providers = Array.isArray(data) ? data : data?.providers;
  if (!relayHosts.length || !Array.isArray(providers)) return [];
  const ids = [];
  for (const provider of providers) {
    if (!provider || typeof provider !== 'object') continue;
    const urls = PROVIDER_URL_FIELDS.map(field => provider[field])
      .concat(Array.isArray(provider.addresses) ? provider.addresses : []);
    if (!urls.some(url => relayHosts.some(relayHost => hostMatches(hostOf(url), relayHost)))) continue;
    for (const id of [provider.id, ...(Array.isArray(provider.was) ? provider.was : [])]) {
      if (typeof id === 'string' && id.trim() && !/[\s/]/.test(id.trim()) && !ids.includes(id.trim())) {
        ids.push(id.trim());
      }
    }
  }
  return ids;
}

export function matchDetectedProvider(route, detectedIds = []) {
  if (!route || !Array.isArray(detectedIds) || !detectedIds.length) return false;
  const ids = new Set(detectedIds.map(id => String(id).toLowerCase()));
  if (ids.has(String(route.provider ?? '').toLowerCase())) return true;
  // Through Magpie the DSH route is provider=magpie and
  // model=<magpie-provider-id>/<model>; some hosts spell it
  // magpie/<magpie-provider-id>/<model> in the model field instead.
  const parts = String(route.model ?? '').split('/').filter(Boolean);
  const providerId = parts[0]?.toLowerCase() === 'magpie' ? parts[1] : parts[0];
  return Boolean(providerId && parts.length > 1 && ids.has(providerId.toLowerCase()));
}

export function matchSelection(config, route, detectedIds = []) {
  if (!route) return false;
  if (matchDetectedProvider(route, detectedIds)) return true;
  if (matchRoute(config.routes, route)) return true;
  // Optional user-selected models: both lists must be non-empty, so adding a
  // model pattern never silently enables compaction for every provider.
  return config.providers.length > 0 && config.models.length > 0
    && config.providers.some(pattern => matchPattern(pattern, route.provider))
    && config.models.some(pattern => matchPattern(pattern, route.model));
}

export function resolveConfig(input = {}) {
  for (const key of Object.keys(input)) {
    if (!['maxAssistantMessages', 'retainAssistantMessages', 'maxUnits', 'retainUnits', 'routes', 'providers', 'models', 'relayUrls', 'autoDetectMagpieProviders', 'magpieProvidersPath'].includes(key)) throw new TypeError(`unknown configuration field: ${key}`);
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
  const relayUrls = patterns(input.relayUrls, 'relayUrls', DEFAULT_RELAY_URLS);
  if (relayUrls.some(url => !hostOf(url))) throw new TypeError('relayUrls must contain valid URLs or host names');
  const autoDetectMagpieProviders = input.autoDetectMagpieProviders ?? true;
  if (typeof autoDetectMagpieProviders !== 'boolean') throw new TypeError('autoDetectMagpieProviders must be a boolean');
  const magpieProvidersPath = input.magpieProvidersPath ?? '';
  if (typeof magpieProvidersPath !== 'string') throw new TypeError('magpieProvidersPath must be a string');
  return {
    maxAssistantMessages, retainAssistantMessages, maxUnits, retainUnits,
    routes: routes.map(r => ({ provider: r.provider.trim(), model: r.model.trim() })),
    providers: patterns(input.providers, 'providers', DEFAULT_PROVIDERS),
    models: patterns(input.models, 'models', DEFAULT_MODELS),
    relayUrls,
    autoDetectMagpieProviders,
    magpieProvidersPath: magpieProvidersPath.trim(),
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

export function selectRange(nodes, retain, balancedBefore, balancedAfter, retainUnits = 24, segmentUnits = 80) {
  const first = nodes[0]?.kind === 'system/message' ? 1 : 0;
  const assistants = nodes.filter(n => n.kind === 'assistant/message').length;
  if (assistants <= retain && unitCount(nodes) <= retainUnits) return null;
  // Smallest keep index whose tail fits both retain budgets. This must be
  // unit-aware: a tool-heavy session can exceed the unit cap with far fewer
  // than `retain` replies, and still needs a range.
  let keep = -1;
  for (let i = first + 1; i < nodes.length; i++) {
    const tail = nodes.slice(i);
    if (tail.filter(n => n.kind === 'assistant/message').length > retain) continue;
    if (unitCount(tail) > retainUnits) continue;
    keep = i; break;
  }
  if (keep < 0) return null;
  // Include the user/tool context preceding the first retained assistant.
  while (keep > first && nodes[keep - 1].kind !== 'assistant/message' && nodes[keep - 1].kind !== 'tool/result') keep--;
  while (keep > first && (!balancedBefore(nodes[keep].seq) || !balancedAfter(nodes[keep - 1].seq))) keep--;
  // A summary request must itself remain below the upstream unit cap:
  // at most 80 units (assistant + tool/result) per compacted segment.
  let units = 0, cap = keep;
  for (let i = first; i < keep; i++) {
    if (nodes[i].kind === 'assistant/message' || nodes[i].kind === 'tool/result') units++;
    if (units > segmentUnits) { cap = i; break; }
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
    // The compaction backend can no-op or reject a segment: its summary
    // request may fail upstream, or the summary may not be smaller than a
    // short segment ("summary is not smaller than the shadowed content").
    // On rejection try a larger segment (better summary/content
    // ratio), then progressively smaller ones, instead of failing the turn.
    const attempts = [
      { segmentUnits: 80, retainUnits: config.retainUnits },
      { segmentUnits: 95, retainUnits: Math.min(config.retainUnits, 12) },
      { segmentUnits: 60, retainUnits: config.retainUnits },
      { segmentUnits: 40, retainUnits: config.retainUnits },
    ];
    let last = '';
    for (const attempt of attempts) {
      const before = deps.read(agent.session);
      const range = selectRange(before, config.retainAssistantMessages,
        seq => deps.balancedBefore(agent.session, seq), seq => deps.balancedAfter(agent.session, seq),
        attempt.retainUnits, attempt.segmentUnits);
      if (!range) throw new Error('turn compaction: no safe range; refusing to send an over-limit request');
      let result;
      try {
        result = await deps.compact(range.start, range.end, agent, signal);
      } catch (error) {
        if (!/summary is not smaller|no durable reduction/i.test(error.message)) throw error;
        last = `${error.message} (segment cap ${attempt.segmentUnits})`;
        deps.warn?.(`turn compaction: segment rejected (${last}); trying another size`);
        continue;
      }
      signal.throwIfAborted();
      const after = deps.read(agent.session);
      if (unitCount(after) < unitCount(before)) return;
      last = `units ${unitCount(before)}->${unitCount(after)}, `
        + `shadowed ${result?.shadowedSeqs?.length ?? 'unknown'} nodes, segment cap ${attempt.segmentUnits}`;
      deps.warn?.(`turn compaction: segment made no durable reduction (${last}); trying another size`);
    }
    throw new Error(`turn compaction: no durable reduction was committed (${last})`);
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
      if (matchSelection(config, modelSelection, deps.detectedProviderIds?.() ?? [])) {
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
