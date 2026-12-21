/**
 * Per-turn model, first-token latency, and output-speed projection for all
 * completed turns, including automatic wake and context-injection turns.
 *
 * The fold uses only committed session events. It deliberately mirrors DSH's
 * built-in session timing definitions:
 *   - first token: the first non-empty text/reasoning delta, or a tool-call
 *     argument/name delta, in a timed assistant stream;
 *   - decode time: first token -> settled assistant message;
 *   - TPS: provider-reported output tokens divided by summed decode time.
 *
 * The turn-level extension sums token counts and decode durations across
 * recorded assistant messages, excluding tool execution gaps. If any timed
 * assistant message lacks provider usage, the whole turn's TPS is unavailable
 * rather than being estimated from a subset. A retry's first token still counts
 * for first-token latency, as it does in the built-in sessionStats projection.
 */

/** Projection key shared with the client module. */
export const MORE_STATUS_PROJECTION_KEY = 'moreStatus'

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasFiniteTime(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value !== ''
}

function isTokenDelta(chunk) {
  if (!isRecord(chunk)) return false
  switch (chunk.type) {
    case 'text-delta':
    case 'reasoning-delta':
      return isNonEmptyString(chunk.text)
    case 'tool-call-delta':
      return isNonEmptyString(chunk.argumentsDelta) || isNonEmptyString(chunk.name)
    default:
      return false
  }
}

function runTokenTime(record) {
  const isToolCall = record.type === 'tool-call-chunks'
  const members = isToolCall ? record.args : record.texts
  if (!hasFiniteTime(record.time0)) return null
  if (isToolCall && isNonEmptyString(record.name)) return record.time0
  if (!Array.isArray(members) || members.length === 0) return null

  let time = record.time0
  for (let index = 0; index < members.length; index += 1) {
    if (index > 0) {
      const gap = Array.isArray(record.dt) ? record.dt[index - 1] : undefined
      if (!hasFiniteTime(gap)) return null
      time += gap
    }
    if (isNonEmptyString(members[index])) {
      return hasFiniteTime(time) ? time : null
    }
  }
  return null
}

function earliest(current, candidate) {
  if (candidate === null) return current
  if (current === null) return candidate
  return Math.min(current, candidate)
}

function elapsedOrNull(from, to) {
  if (!hasFiniteTime(from) || !hasFiniteTime(to) || to < from) return null
  return to - from
}

/**
 * Find the first model-output token timestamp in one durable assistant stream.
 * @param {readonly unknown[]} stream - Compact AssistantStreamRecord list.
 * @returns {number | null} Timestamp, or null when the stream has no output token.
 */
export function firstTokenTime(stream) {
  if (!Array.isArray(stream)) return null
  let found = null
  for (const record of stream) {
    if (!isRecord(record)) continue
    if (record.type === 'chunk') {
      if (isTokenDelta(record.chunk) && hasFiniteTime(record.time)) {
        found = earliest(found, record.time)
      }
      continue
    }
    if (record.type === 'text-chunks'
      || record.type === 'reasoning-chunks'
      || record.type === 'tool-call-chunks') {
      found = earliest(found, runTokenTime(record))
    }
  }
  return found
}

/**
 * Find the first non-empty visible text token timestamp (excludes reasoning and tool calls).
 * @param {readonly unknown[]} stream - Compact AssistantStreamRecord list.
 * @returns {number | null} Timestamp, or null when the stream has no visible text token.
 */
export function firstTextTime(stream) {
  if (!Array.isArray(stream)) return null
  let found = null
  for (const record of stream) {
    if (!isRecord(record)) continue
    if (record.type === 'chunk') {
      if (record.chunk?.type === 'text-delta'
        && isNonEmptyString(record.chunk.text)
        && hasFiniteTime(record.time)) {
        found = earliest(found, record.time)
      }
      continue
    }
    if (record.type === 'text-chunks') {
      found = earliest(found, runTokenTime(record))
    }
  }
  return found
}

function usageFromStream(stream) {
  if (!Array.isArray(stream)) return undefined
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index]
    if (record?.type === 'chunk'
      && record.chunk?.type === 'usage'
      && isRecord(record.chunk.usage)) {
      return record.chunk.usage
    }
  }
  return undefined
}

function outputTokensOf(usage) {
  if (!isRecord(usage)) return null
  const value = usage.outputTokens
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function routeOf(data) {
  const source = data?.message?.source
  if (!isRecord(source)) return null
  const { provider, model } = source
  if (typeof provider !== 'string' || provider === ''
    || typeof model !== 'string' || model === '') return null
  return { provider, model }
}

function routeKey(route) {
  return `${route.provider}\u0000${route.model}`
}

function addRoute(routes, route) {
  const key = routeKey(route)
  if (routes.some(candidate => routeKey(candidate) === key)) return routes
  return [...routes, route]
}

function createActive(event) {
  return {
    turn: event.data.turn,
    startTime: event.time,
    firstStepStartTime: null,
    firstTokenTime: null,
    firstTextTime: null,
    models: [],
    outputTokens: 0,
    decodeMs: 0,
    usageSeen: false,
    usageComplete: true,
    openStep: null,
  }
}

function matchingStep(active, data) {
  const step = active.openStep
  return step !== null && step.turn === data.turn && step.step === data.step ? step : null
}

function finishActive(state) {
  const active = state.active
  if (active === null) return state
  const ttftMs = elapsedOrNull(active.startTime, active.firstTokenTime)
  const requestStart = active.firstStepStartTime ?? active.startTime
  const apiTtftMs = active.firstStepStartTime === null
    ? null
    : elapsedOrNull(active.firstStepStartTime, active.firstTokenTime)
  const textTtftMs = elapsedOrNull(requestStart, active.firstTextTime)
  const usageKnown = active.usageComplete && active.usageSeen
  const tps = usageKnown && active.decodeMs > 0
    ? active.outputTokens / (active.decodeMs / 1_000)
    : null
  const metric = {
    turn: active.turn,
    models: active.models,
    ttftMs,
    apiTtftMs,
    textTtftMs,
    tps,
    outputTokens: usageKnown ? active.outputTokens : null,
    decodeMs: usageKnown ? active.decodeMs : null,
  }
  return {
    view: {
      turns: {
        ...state.view.turns,
        [String(active.turn)]: metric,
      },
    },
    active: null,
  }
}

/**
 * Validate the projection's cached or live state at the persisted boundary.
 * The schema is intentionally dependency-free: the shape is owned by this
 * module and stateVersion gates compatibility.
 */
const stateSchema = {
  parse(value) {
    if (!isRecord(value) || !isRecord(value.view) || !isRecord(value.view.turns)) {
      throw new TypeError('dsh-more-status state must contain a turns view')
    }
    if (value.active !== null && !isRecord(value.active)) {
      throw new TypeError('dsh-more-status active state must be an object or null')
    }
    return value
  },
}

const viewSchema = {
  parse(value) {
    if (!isRecord(value) || !isRecord(value.turns)) {
      throw new TypeError('dsh-more-status view must contain a turns map')
    }
    return value
  },
}

/**
 * Pure session-projection unit consumed by sessionProjections and by tests.
 */
export const moreStatusProjectionDefinition = {
  key: MORE_STATUS_PROJECTION_KEY,
  stateVersion: 5,
  stateSchema,
  init: () => ({ view: { turns: {} }, active: null }),
  apply: (state, event) => {
    switch (event.type) {
      case 'turn/start': {
        const base = state.active === null ? state : finishActive(state)
        return { ...base, active: createActive(event) }
      }
      case 'turn/end':
        return state.active !== null && state.active.turn === event.data.turn
          ? finishActive(state)
          : state
      case 'step/start': {
        const active = state.active
        if (active === null || active.turn !== event.data.turn) return state
        const existing = matchingStep(active, event.data)
        if (existing !== null) return state
        const firstStepStartTime = hasFiniteTime(event.time)
          ? earliest(active.firstStepStartTime, event.time)
          : active.firstStepStartTime
        return {
          ...state,
          active: {
            ...active,
            firstStepStartTime,
            openStep: { turn: event.data.turn, step: event.data.step, firstTokenTime: null },
          },
        }
      }
      case 'assistant/attempt': {
        const active = state.active
        if (active === null || active.turn !== event.data.turn) return state
        const step = matchingStep(active, event.data)
        if (step === null) return state
        const tokenTime = firstTokenTime(event.data.stream)
        if (tokenTime === null) return state
        const nextFirstToken = earliest(active.firstTokenTime, tokenTime)
        const nextStepFirst = earliest(step.firstTokenTime, tokenTime)
        if (step.firstTokenTime === nextStepFirst && active.firstTokenTime === nextFirstToken) return state
        return {
          ...state,
          active: {
            ...active,
            firstTokenTime: nextFirstToken,
            openStep: step.firstTokenTime === nextStepFirst
              ? step
              : { ...step, firstTokenTime: nextStepFirst },
          },
        }
      }
      case 'assistant/message': {
        const active = state.active
        if (active === null || active.turn !== event.data.turn) return state
        const step = matchingStep(active, event.data)

        const streamFirst = firstTokenTime(event.data.stream)
        const streamTextFirst = firstTextTime(event.data.stream)
        const stepFirst = step === null ? streamFirst : earliest(step.firstTokenTime, streamFirst)
        const firstToken = earliest(active.firstTokenTime, stepFirst)
        const firstText = earliest(active.firstTextTime, streamTextFirst)
        const route = routeOf(event.data)
        const models = route === null ? active.models : addRoute(active.models, route)
        const usage = isRecord(event.data.usage) ? event.data.usage : usageFromStream(event.data.stream)
        const tokens = outputTokensOf(usage)

        let outputTokens = active.outputTokens
        let decodeMs = active.decodeMs
        let usageSeen = active.usageSeen
        let usageComplete = active.usageComplete
        // Use the settled message's own stream start for decodeMs so a failed
        // retry's wait gap does not deflate TPS.
        const decodeStart = streamFirst ?? stepFirst
        if (decodeStart !== null) {
          if (tokens !== null && hasFiniteTime(event.time) && event.time >= decodeStart) {
            outputTokens += tokens
            decodeMs += event.time - decodeStart
            usageSeen = true
          } else {
            usageComplete = false
          }
        }

        return {
          ...state,
          active: {
            ...active,
            firstTokenTime: firstToken,
            firstTextTime: firstText,
            models,
            outputTokens,
            decodeMs,
            usageSeen,
            usageComplete,
            openStep: step === null ? active.openStep : null,
          },
        }
      }
      default:
        return state
    }
  },
  wire: {
    view: state => state.view,
    viewSchema,
    summary: false,
  },
}
