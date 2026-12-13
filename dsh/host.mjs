import { createRequire } from 'node:module';
import { join } from 'node:path';
import { foldNodes, createPolicy, resolveConfig } from './policy.mjs';

// Resolve shipped APIs from the running installation, including Desktop ASAR.
const installation = process.env.DSH_INSTALL_DIR || (process.resourcesPath && join(process.resourcesPath, 'app.asar/dsh/node_modules/@deepseek-ai/dsh'));
if (!installation) throw new Error('turn-compaction requires DSH_INSTALL_DIR or the Desktop runtime resource path');
const require = createRequire(join(installation, 'package.json'));
const { z } = require('zod');
const schema = require('@deepseek-ai/schemastery');
const { toolPairingBalancedBefore, toolPairingBalancedAfter } = require('@deepseek-ai/dsh-compaction');
export const name = 'turn-compaction';
export const inject = ['compaction', 'sessionProjections'];
export const Config = schema.object({
  maxAssistantMessages: schema.number().step(1).min(2),
  retainAssistantMessages: schema.number().step(1).min(1),
  maxUnits: schema.number().step(1).min(2),
  retainUnits: schema.number().step(1).min(1),
  routes: schema.array(schema.object({ provider: schema.string().required(), model: schema.string().required() })).default(resolveConfig().routes),
});

export async function apply(ctx, input) {
  const config = resolveConfig(input);
  const projection = await ctx.sessionProjections.register({
    key: 'localTurnCompactionSurface', stateVersion: 1,
    stateSchema: z.array(z.object({ seq: z.number().int().nonnegative(), kind: z.string() })),
    init: () => [],
    apply: foldNodes,
  });
  const policy = createPolicy(config, {
    read: session => projection.stateOf(session),
    route: (agent, provider) => { const config = agent.session.requestHeader()?.config; return config && { provider: provider ?? config.provider, model: config.model }; },
    warn: message => ctx.logger.warn(message),
    balancedBefore: toolPairingBalancedBefore,
    balancedAfter: toolPairingBalancedAfter,
    async compact(start, end, agent, signal) {
      const result = await ctx.compaction.compactRegion(start, end, agent, signal);
      ctx.logger.info(`turn budget compaction: ${agent.session.id}; shadowed ${result.shadowedSeqs.length} nodes`);
    },
  });
  ctx.on('agent/pre-step', policy.preStep);
  ctx.on('agent/request-error', policy.requestError);
}
