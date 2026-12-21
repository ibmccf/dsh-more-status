import assert from 'node:assert/strict'
import test from 'node:test'

import {
  firstTextTime,
  firstTokenTime,
  moreStatusProjectionDefinition as definition,
} from '../projection.js'

const routeA = { provider: 'provider-a', model: 'model-a' }
const routeB = { provider: 'provider-b', model: 'model-b' }

function event(type, data, time, seq, extra = {}) {
  return { type, data, time, seq, ...extra }
}

function turnStart(turn, time, sourceKind = 'user') {
  return [
    event('turn/start', { turn }, time, 1),
    event('user/message', {
      content: [{ type: 'text', text: 'question' }],
      source: { kind: sourceKind },
    }, time + 1, 2),
  ]
}

function turnEnd(turn, time) {
  return event('turn/end', { turn, reason: { kind: 'completed' } }, time, 99)
}

function stepStart(turn, step, time) {
  return event('step/start', { turn, step }, time, 2)
}

function assistantMessage(turn, step, time, {
  stream,
  usage,
  route = routeA,
  seq = 3,
  text = 'ok',
  interrupted = false,
}) {
  return event('assistant/message', {
    turn,
    step,
    message: {
      id: `message-${turn}-${step}`,
      role: 'assistant',
      content: [{ type: 'text', text }],
      source: { kind: 'model', ...route },
    },
    stream: stream ?? [],
    ...(usage === undefined ? {} : { usage }),
    ...(interrupted ? { interrupted: true } : {}),
  }, time, seq, { surfaceOp: 'append' })
}

function assistantAttempt(turn, step, time, stream, seq = 4) {
  return event('assistant/attempt', { turn, step, stream }, time, seq)
}

function textRun(time0, texts, gaps = []) {
  return { type: 'text-chunks', time0, index: 0, dt: gaps, texts }
}

function fold(events) {
  let state = definition.init()
  for (const item of events.flat()) state = definition.apply(state, item)
  return state
}

function viewOf(events) {
  return fold(events).view
}

test('finds the first token in compact runs and raw chunks', () => {
  assert.equal(firstTokenTime([textRun(500, ['', '你好'], [300])]), 800)
  assert.equal(firstTokenTime([
    { type: 'reasoning-chunks', time0: 200, dt: [50], index: 0, texts: ['思', '考'] },
  ]), 200)
  assert.equal(firstTokenTime([
    { type: 'tool-call-chunks', time0: 700, dt: [5], index: 0, id: 'c', name: 'read', args: ['', '{}'] },
  ]), 700)
  assert.equal(firstTokenTime([
    { type: 'chunk', time: 900, chunk: { type: 'tool-call-delta', index: 0, id: 'c', argumentsDelta: '{' } },
  ]), 900)
  assert.equal(firstTokenTime([
    { type: 'chunk', time: 100, chunk: { type: 'block-start', index: 0, blockType: 'text' } },
    { type: 'chunk', time: 250, chunk: { type: 'text-delta', index: 0, text: 'word' } },
  ]), 250)
  assert.equal(firstTokenTime([
    textRun(100, ['']),
    { type: 'chunk', time: 300, chunk: { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } } },
  ]), null)
  // Empty tool-call name placeholders must not prematurely stop the TTFT clock.
  assert.equal(firstTokenTime([
    { type: 'tool-call-chunks', time0: 100, dt: [], index: 0, id: 'c', name: '', args: [''] },
    { type: 'chunk', time: 200, chunk: { type: 'tool-call-delta', index: 0, id: 'c', name: '', argumentsDelta: '' } },
    textRun(450, ['ok']),
  ]), 450)
  // firstTextTime ignores reasoning and tool-call chunks.
  assert.equal(firstTextTime([
    { type: 'reasoning-chunks', time0: 200, dt: [], index: 0, texts: ['想'] },
    { type: 'tool-call-chunks', time0: 300, dt: [], index: 0, id: 'c', name: 'read', args: ['{}'] },
    textRun(850, ['答']),
  ]), 850)
})

test('one completed turn reports its model, first-token latency, and TPS', () => {
  const stream = [
    textRun(1500, ['你', '好'], [500, 1000]),
    { type: 'chunk', time: 3200, chunk: { type: 'usage', usage: { inputTokens: 20, outputTokens: 10 } } },
  ]
  const events = [
    turnStart(1, 1000),
    stepStart(1, 1, 1100),
    assistantMessage(1, 1, 4000, { stream, usage: { inputTokens: 20, outputTokens: 10 } }),
    turnEnd(1, 4100),
  ]
  const metric = viewOf(events).turns['1']
  assert.deepEqual(metric, {
    turn: 1,
    models: [routeA],
    ttftMs: 500,
    apiTtftMs: 400,
    textTtftMs: 400,
    tps: 4,
    outputTokens: 10,
    decodeMs: 2500,
  })
})

test('sums tokens and decode time across steps without counting tool waits', () => {
  const events = [
    turnStart(2, 0),
    stepStart(2, 1, 100),
    assistantMessage(2, 1, 1200, {
      route: routeA,
      stream: [textRun(200, ['first'])],
      usage: { inputTokens: 10, outputTokens: 20 },
      seq: 4,
    }),
    event('step/end', { turn: 2, step: 1 }, 1300, 5),
    event('tool/call', { turn: 2, step: 1, callId: 'call-1', name: 'read', arguments: '{}' }, 1300, 6),
    event('tool/result', { turn: 2, step: 1, message: { role: 'tool' } }, 3000, 7),
    event('step/end', { turn: 2, step: 1 }, 3000, 8),
    stepStart(2, 2, 3000),
    assistantMessage(2, 2, 4000, {
      route: routeB,
      stream: [textRun(3200, ['second'])],
      usage: { inputTokens: 20, outputTokens: 30 },
      seq: 9,
    }),
    turnEnd(2, 4100),
  ]
  const metric = viewOf(events).turns['2']
  assert.deepEqual(metric.models, [routeA, routeB])
  assert.equal(metric.ttftMs, 200)
  assert.equal(metric.outputTokens, 50)
  assert.equal(metric.decodeMs, 1800)
  assert.ok(Math.abs(metric.tps - 50 / 1.8) < 1e-12)
})

test('a retry first token counts for latency and decode starts at the settled stream', () => {
  const events = [
    turnStart(3, 1000),
    stepStart(3, 1, 1100),
    assistantAttempt(3, 1, 2500, [textRun(1500, ['retry'])]),
    event('llm/retry', { turn: 3, step: 1, retry: 1 }, 2600, 5),
    assistantMessage(3, 1, 5000, {
      stream: [textRun(3600, ['final'])],
      usage: { inputTokens: 12, outputTokens: 10 },
    }),
    turnEnd(3, 5100),
  ]
  const metric = viewOf(events).turns['3']
  assert.equal(metric.ttftMs, 500)
  assert.equal(metric.apiTtftMs, 400)
  assert.equal(metric.outputTokens, 10)
  assert.equal(metric.decodeMs, 1400)
  assert.ok(Math.abs(metric.tps - 10 / 1.4) < 1e-12)
})

test('missing usage keeps the route and latency while leaving TPS unavailable', () => {
  const events = [
    turnStart(4, 200),
    stepStart(4, 1, 250),
    assistantMessage(4, 1, 1300, { stream: [textRun(500, ['answer'])] }),
    turnEnd(4, 1400),
  ]
  const metric = viewOf(events).turns['4']
  assert.deepEqual(metric, {
    turn: 4,
    models: [routeA],
    ttftMs: 300,
    apiTtftMs: 250,
    textTtftMs: 250,
    tps: null,
    outputTokens: null,
    decodeMs: null,
  })
})

test('usage can come from the embedded stream; a zero-token reply reports zero TPS', () => {
  const events = [
    turnStart(5, 100),
    stepStart(5, 1, 100),
    assistantMessage(5, 1, 2100, {
      stream: [
        textRun(600, ['a']),
        { type: 'chunk', time: 2000, chunk: { type: 'usage', usage: { inputTokens: 3, outputTokens: 0 } } },
      ],
    }),
    turnEnd(5, 2200),
  ]
  const metric = viewOf(events).turns['5']
  assert.equal(metric.ttftMs, 500)
  assert.equal(metric.outputTokens, 0)
  assert.equal(metric.tps, 0)
})

test('a missing usage on any timed message leaves the whole turn TPS unavailable', () => {
  const events = [
    turnStart(10, 1000),
    stepStart(10, 1, 1000),
    assistantMessage(10, 1, 2000, {
      stream: [textRun(1500, ['first'])],
      usage: { inputTokens: 5, outputTokens: 10 },
    }),
    stepStart(10, 2, 2100),
    assistantMessage(10, 2, 3100, {
      stream: [textRun(2600, ['second'])],
      seq: 8,
    }),
    turnEnd(10, 3200),
  ]
  const metric = viewOf(events).turns['10']
  assert.equal(metric.ttftMs, 500)
  assert.equal(metric.tps, null)
  assert.equal(metric.outputTokens, null)
  assert.equal(metric.decodeMs, null)
})

test('an interrupted assistant message keeps the metrics that it actually recorded', () => {
  const events = [
    turnStart(11, 1000),
    stepStart(11, 1, 1000),
    assistantMessage(11, 1, 2200, {
      stream: [textRun(1400, ['partial'])],
      usage: { inputTokens: 5, outputTokens: 8 },
      interrupted: true,
    }),
    turnEnd(11, 2300),
  ]
  const metric = viewOf(events).turns['11']
  assert.deepEqual(metric.models, [routeA])
  assert.equal(metric.ttftMs, 400)
  assert.equal(metric.outputTokens, 8)
  assert.equal(metric.decodeMs, 800)
  assert.ok(Math.abs(metric.tps - 10) < 1e-12)
})

test('state view keeps its reference during active work and changes once finalized', () => {
  const started = fold([turnStart(6, 1000)])
  const viewAtStart = started.view
  let state = definition.apply(started, stepStart(6, 1, 1100))
  assert.equal(state.view, viewAtStart)
  state = definition.apply(state, assistantAttempt(6, 1, 1600, [textRun(1500, ['x'])]))
  assert.equal(state.view, viewAtStart)
  state = definition.apply(state, assistantMessage(6, 1, 2000, {
    stream: [textRun(1500, ['x'])],
    usage: { inputTokens: 1, outputTokens: 2 },
  }))
  assert.equal(state.view, viewAtStart)
  state = definition.apply(state, turnEnd(6, 2100))
  assert.notEqual(state.view, viewAtStart)
  assert.deepEqual(Object.keys(state.view.turns), ['6'])
})

test('multiple turns remain separate and duplicate routes are listed once', () => {
  const events = [
    turnStart(7, 100),
    stepStart(7, 1, 100),
    assistantMessage(7, 1, 1100, { stream: [textRun(500, ['a'])], usage: { outputTokens: 5 } }),
    turnEnd(7, 1200),
    turnStart(8, 2000),
    stepStart(8, 1, 2000),
    assistantMessage(8, 1, 3000, { stream: [textRun(2400, ['b'])], usage: { outputTokens: 6 }, seq: 10 }),
    stepStart(8, 2, 3100),
    assistantMessage(8, 2, 4100, { stream: [textRun(3500, ['c'])], usage: { outputTokens: 7 }, seq: 11 }),
    turnEnd(8, 4200),
  ]
  const turns = viewOf(events).turns
  assert.equal(turns['7'].ttftMs, 400)
  assert.equal(turns['8'].ttftMs, 400)
  assert.equal(turns['8'].outputTokens, 13)
  assert.deepEqual(turns['8'].models, [routeA])
})

test('unrelated events leave the state reference unchanged', () => {
  const state = fold([
    turnStart(9, 100),
    stepStart(9, 1, 200),
    assistantMessage(9, 1, 900, { stream: [textRun(300, ['x'])], usage: { outputTokens: 2 } }),
  ])
  assert.equal(definition.apply(state, event('tool/call', { turn: 9, step: 1 }, 950, 50)), state)
  assert.equal(definition.apply(state, event('request/header', { config: {} }, 960, 51)), state)
})

test('automatic wake turns remain in the view', () => {
  const automatic = viewOf([
    turnStart(12, 1000, 'game-companion'),
    stepStart(12, 1, 1100),
    assistantMessage(12, 1, 4000, {
      stream: [textRun(1500, ['automatic'])],
      usage: { inputTokens: 20, outputTokens: 10 },
    }),
    turnEnd(12, 4100),
  ])
  assert.deepEqual(automatic.turns['12'], {
    turn: 12,
    models: [routeA],
    ttftMs: 500,
    apiTtftMs: 400,
    textTtftMs: 400,
    tps: 4,
    outputTokens: 10,
    decodeMs: 2500,
  })

  const mixed = viewOf([
    turnStart(13, 5000, 'time-context'),
    stepStart(13, 1, 5100),
    assistantMessage(13, 1, 7000, {
      stream: [textRun(5200, ['automatic'])],
      usage: { inputTokens: 20, outputTokens: 10 },
    }),
    turnEnd(13, 7100),
    turnStart(14, 8000),
    stepStart(14, 1, 8100),
    assistantMessage(14, 1, 9000, {
      stream: [textRun(8300, ['answer'])],
      usage: { inputTokens: 20, outputTokens: 10 },
      seq: 12,
    }),
    turnEnd(14, 9100),
  ])
  assert.deepEqual(Object.keys(mixed.turns), ['13', '14'])
})

test('reasoning-first turn separates apiTtftMs and visible textTtftMs; missing step/start and clock skew handled', () => {
  const reasoning = viewOf([
    turnStart(15, 1000),
    stepStart(15, 1, 1300),
    assistantMessage(15, 1, 5000, {
      stream: [
        { type: 'reasoning-chunks', time0: 1800, dt: [], index: 0, texts: ['思考'] },
        textRun(4300, ['正文']),
      ],
      usage: { inputTokens: 10, outputTokens: 20 },
    }),
    turnEnd(15, 5100),
  ]).turns['15']
  assert.equal(reasoning.ttftMs, 800)
  assert.equal(reasoning.apiTtftMs, 500)
  assert.equal(reasoning.textTtftMs, 3000)

  // Missing step/start still keeps the turn instead of dropping it silently.
  const noStep = viewOf([
    turnStart(16, 1000),
    assistantMessage(16, 1, 2500, {
      stream: [textRun(1400, ['reply'])],
      usage: { inputTokens: 5, outputTokens: 11 },
    }),
    turnEnd(16, 2600),
  ]).turns['16']
  assert.equal(noStep.ttftMs, 400)
  assert.equal(noStep.apiTtftMs, null)
  assert.equal(noStep.textTtftMs, 400)
  assert.equal(noStep.outputTokens, 11)

  // Backward clock skew reports null instead of clamping to 0 ms.
  const skewed = viewOf([
    turnStart(17, 2000),
    stepStart(17, 1, 2100),
    assistantMessage(17, 1, 3000, {
      stream: [textRun(1500, ['early'])],
      usage: { inputTokens: 5, outputTokens: 5 },
    }),
    turnEnd(17, 3100),
  ]).turns['17']
  assert.equal(skewed.ttftMs, null)
  assert.equal(skewed.apiTtftMs, null)
  assert.equal(skewed.textTtftMs, null)
})
