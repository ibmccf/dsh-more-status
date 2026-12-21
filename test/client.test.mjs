import assert from 'node:assert/strict'
import test from 'node:test'

let moduleDefinition
globalThis.window = {
  __ModuleLoader__: {
    load(definition) {
      moduleDefinition = definition
    },
  },
}
await import('../client.js')

const React = {
  Fragment: Symbol('Fragment'),
  createElement(type, props, ...children) {
    return { type, props: props ?? {}, children }
  },
  memo(component) {
    return component
  },
}

function makeT(copy) {
  return (key, params = {}) => {
    const template = copy[key]
    if (template === undefined) throw new Error(`missing copy key: ${key}`)
    return template.replace(/\{(\w+)\}/g, (_, name) => String(params[name]))
  }
}

function setup() {
  assert.ok(moduleDefinition, 'client module should register itself')
  const plugin = moduleDefinition.factory(name => {
    assert.equal(name, 'react')
    return React
  })
  let copy
  let registration
  let injected
  let localeBound
  const ctx = {
    effect(run) {
      return run()
    },
    locale: {
      register(namespace, messages) {
        assert.equal(namespace, 'dsh-more-status')
        copy = messages
        return () => {}
      },
      bind(namespace) {
        assert.equal(namespace, 'dsh-more-status')
        localeBound = true
        return makeT(copy.en)
      },
    },
    slots: {
      inject(slot, register) {
        assert.equal(slot, 'conversation.chat.turnTail')
        return register()
      },
      register(options, component) {
        registration = { options, component }
        injected = options.inject()
        return () => {}
      },
    },
  }
  plugin.apply(ctx)
  assert.deepEqual(plugin.inject, ['slots', 'locale'])
  assert.equal(localeBound, true)
  assert.equal(registration.options.name, 'conversation.chat.turnTail')
  assert.equal(registration.options.id, 'dsh-more-status-turn')
  assert.equal(registration.options.order, 30)
  assert.equal(typeof injected.t, 'function')
  return { copy, component: registration.component, t: injected.t }
}

function texts(node) {
  if (node === null || node === undefined) return []
  if (typeof node === 'string' || typeof node === 'number') return [String(node)]
  if (Array.isArray(node)) return node.flatMap(texts)
  return texts(node.children)
}

function render(component, projection, t, turn = 7) {
  return component({
    turn: { turn },
    useProjection(key) {
      assert.equal(key, 'moreStatus')
      return projection
    },
    t,
  })
}

test('registers a turn-tail row in both locales with complete copy keys', () => {
  const { copy } = setup()
  assert.deepEqual(Object.keys(copy).sort(), ['en', 'zh'])
  assert.deepEqual(Object.keys(copy.en).sort(), Object.keys(copy.zh).sort())
  for (const locale of Object.values(copy)) {
    for (const value of Object.values(locale)) assert.equal(typeof value, 'string')
  }
})

test('renders one row with model, TTFT, TPS, and an explanatory title', () => {
  const { component, t } = setup()
  const tree = render(component, {
    turns: {
      7: {
        turn: 7,
        models: [{ provider: 'deepseek', model: 'deepseek-v4.1-flash-fast' }],
        ttftMs: 1234,
        tps: 42.4,
        outputTokens: 212,
        decodeMs: 5000,
      },
    },
  }, t)
  const row = tree.children[1]
  assert.equal(row.props['data-dsh-more-status'], 'turn')
  assert.equal(row.props['data-turn'], '7')
  assert.match(row.props.title, /212 provider-reported output tokens/)
  assert.match(row.props.title, /5 s of generation time/)
  assert.match(row.props.title, /Routes: deepseek\/deepseek-v4\.1-flash-fast\./)
  assert.equal(row.props['aria-describedby'], 'dsh-more-status-hint-7')
  const hidden = row.children.at(-1)
  assert.equal(hidden.props.id, 'dsh-more-status-hint-7')
  assert.equal(hidden.props.className, 'dsh-more-status-hint')
  assert.equal(hidden.children[0], row.props.title)
  const visible = texts(row).join(' ')
  assert.match(visible, /Model/)
  assert.match(visible, /deepseek-v4\.1-flash-fast/)
  assert.match(visible, /First token/)
  assert.match(visible, /1\.23 s/)
  assert.match(visible, /TPS/)
  assert.match(visible, /42 tok\/s/)
})

test('shows multiple routes and an unavailable TPS without fabricating usage', () => {
  const { component, t } = setup()
  const tree = render(component, {
    turns: {
      7: {
        turn: 7,
        models: [
          { provider: 'provider-a', model: 'model-a' },
          { provider: 'provider-b', model: 'model-b' },
        ],
        ttftMs: 800,
        tps: null,
        outputTokens: null,
        decodeMs: null,
      },
    },
  }, t)
  const row = tree.children[1]
  assert.match(texts(row).join(' '), /model-a → model-b/)
  assert.match(texts(row).join(' '), /—/)
  assert.match(row.props.title, /TPS is shown only when/)
  assert.match(row.props.title, /Routes: provider-a\/model-a, provider-b\/model-b\./)
  assert.equal(row.props['aria-label'], 'This turn: model model-a → model-b; first token 800 ms; TPS —')
})

test('hides itself when projection or reading is unavailable', () => {
  const { component, t } = setup()
  assert.equal(render(component, undefined, t), null)
  assert.equal(render(component, { turns: {} }, t), null)
  assert.equal(render(component, {
    turns: {
      7: { turn: 7, models: [], ttftMs: null, tps: null, outputTokens: null, decodeMs: null },
      8: { turn: 8, models: [], ttftMs: 300, tps: null, outputTokens: null, decodeMs: null },
    },
  }, t), null)
  assert.equal(render(component, {
    turns: {
      8: { turn: 8, models: [], ttftMs: 300, tps: null, outputTokens: null, decodeMs: null },
    },
  }, t, 8), null)
})

test('uses the right turn key and handles zero TPS', () => {
  const { component, t } = setup()
  const tree = render(component, {
    turns: {
      7: { turn: 7, models: [], ttftMs: null, tps: null, outputTokens: null, decodeMs: null },
      8: {
        turn: 8,
        models: [{ provider: 'p', model: 'm' }],
        ttftMs: 50,
        tps: 0,
        outputTokens: 0,
        decodeMs: 900,
      },
    },
  }, t, 8)
  const row = tree.children[1]
  assert.equal(row.props['data-turn'], '8')
  assert.match(texts(row).join(' '), /0\.0 tok\/s/)
})

test('shows visible text TTFT separately when reasoning delays visible text', () => {
  const { component, t } = setup()
  const tree = render(component, {
    turns: {
      9: {
        turn: 9,
        models: [{ provider: 'p', model: 'deepseek-v4.1-flash-1214' }],
        ttftMs: 900,
        apiTtftMs: 600,
        textTtftMs: 4200,
        tps: 30,
        outputTokens: 120,
        decodeMs: 4000,
      },
    },
  }, t, 9)
  const row = tree.children[1]
  const visible = texts(row).join(' ')
  assert.match(visible, /First token/)
  assert.match(visible, /900 ms/)
  assert.match(visible, /Text/)
  assert.match(visible, /4\.2 s/)
  assert.match(row.props.title, /Request → first token: 600 ms\./)
  assert.match(row.props.title, /Request → first visible text: 4\.2 s\./)
  assert.equal(row.props['aria-label'], 'This turn: model deepseek-v4.1-flash-1214; first token 900 ms; text 4.2 s; TPS 30 tok/s')
})
