import { moreStatusProjectionDefinition } from './projection.js'

/** The projection registry supplies the pane's durable, replayable turn metrics. */
export const inject = ['sessionProjections']

/**
 * Register the per-turn metrics projection. The registration is an effect on
 * this plugin's fiber, so disabling the bundle removes the key cleanly.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @returns {Promise<void>}
 */
export async function apply(ctx) {
  await ctx.sessionProjections.register(moreStatusProjectionDefinition)
}
