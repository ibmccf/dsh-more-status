window.__ModuleLoader__.load({
  id: 'dsh-more-status',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'dsh-more-status'

    const COPY = {
      en: {
        model: 'Model',
        firstToken: 'First token',
        firstText: 'Text',
        tps: 'TPS',
        empty: '—',
        ms: '{value} ms',
        seconds: '{value} s',
        tokPerSecond: '{value} tok/s',
        groupLabel: 'This turn: model {models}; first token {ttft}; TPS {tps}',
        groupLabelWithText: 'This turn: model {models}; first token {ttft}; text {textTtft}; TPS {tps}',
        apiTtftHint: 'Request → first token: {value}.',
        textTtftHint: 'Request → first visible text: {value}.',
        hintWithUsage: 'First token: from the start of this turn to the first output token, including reasoning and tool arguments. TPS: {tokens} provider-reported output tokens divided by {seconds} s of generation time across the settled assistant replies in this turn; tool and retry waits are excluded.',
        hintNoUsage: 'First token: from the start of this turn to the first output token, including reasoning and tool arguments. TPS is shown only when the provider reports output tokens for every timed reply and generation time is positive; it is not estimated from partial data.',
        routes: 'Routes: {routes}.',
      },
      zh: {
        model: '模型',
        firstToken: '首字',
        firstText: '正文',
        tps: 'TPS',
        empty: '—',
        ms: '{value} 毫秒',
        seconds: '{value} 秒',
        tokPerSecond: '{value} tok/s',
        groupLabel: '本轮：模型 {models}；首字 {ttft}；TPS {tps}',
        groupLabelWithText: '本轮：模型 {models}；首字 {ttft}；正文 {textTtft}；TPS {tps}',
        apiTtftHint: '请求→首字：{value}。',
        textTtftHint: '请求→首个可见正文：{value}。',
        hintWithUsage: '首字从本轮开始算到模型首个输出 token（含推理与工具参数）。TPS 为本轮成功落定的助手消息合计 {tokens} 个服务商回报的输出 token ÷ {seconds} 秒生成耗时，不含工具等待与失败重试等待。',
        hintNoUsage: '首字从本轮开始算到模型首个输出 token（含推理与工具参数）。服务商未回报输出 token、任一条有输出的消息缺少用量，或耗时无效时，TPS 显示 —；不按部分数据估算。',
        routes: '路由：{routes}。',
      },
    }

    const CSS = [
      '.dsh-more-status-row{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 14px;min-width:0;max-width:100%;',
      'color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;font-variant-numeric:tabular-nums}',
      '.dsh-more-status-item{display:inline-flex;align-items:baseline;gap:4px;min-width:0;max-width:100%}',
      '.dsh-more-status-key{flex:none;color:var(--dsw-alias-label-secondary)}',
      '.dsh-more-status-value{min-width:0;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary)}',
      '.dsh-more-status-model .dsh-more-status-value{color:var(--dsw-alias-label-secondary)}',
      '.dsh-more-status-hint{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;',
      'clip-path:inset(50%);white-space:nowrap;border:0}',
    ].join('')

    function trimNumber(value, digits) {
      return String(Number(value.toFixed(digits)))
    }

    function formatDuration(ms, t) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return t('empty')
      if (ms < 1000) return t('ms', { value: Math.round(ms) })
      const seconds = ms / 1000
      return t('seconds', { value: trimNumber(seconds, seconds < 10 ? 2 : 1) })
    }

    function formatTps(tps, t) {
      if (typeof tps !== 'number' || !Number.isFinite(tps) || tps < 0) return t('empty')
      if (tps > 0 && tps < 0.1) return '<0.1'
      return t('tokPerSecond', { value: tps < 10 ? tps.toFixed(1) : String(Math.round(tps)) })
    }

    function routeLabel(route) {
      return `${route.provider}/${route.model}`
    }

    function MoreStatusRow({ turn, useProjection, t }) {
      const projection = useProjection('moreStatus')
      const metric = projection && projection.turns
        ? projection.turns[String(turn.turn)]
        : undefined
      if (metric === undefined) return null

      const models = Array.isArray(metric.models) ? metric.models : []
      if (models.length === 0) return null

      const modelNames = [...new Set(models.map(route => route.model))]
      const modelText = modelNames.length === 0 ? t('empty') : modelNames.join(' → ')
      const ttftText = formatDuration(metric.ttftMs, t)
      const apiTtftMs = typeof metric.apiTtftMs === 'number' && Number.isFinite(metric.apiTtftMs) ? metric.apiTtftMs : null
      const textTtftMs = typeof metric.textTtftMs === 'number' && Number.isFinite(metric.textTtftMs) ? metric.textTtftMs : null
      const baseFirstMs = apiTtftMs ?? (typeof metric.ttftMs === 'number' && Number.isFinite(metric.ttftMs) ? metric.ttftMs : null)
      const showTextTtft = textTtftMs !== null && baseFirstMs !== null && textTtftMs > baseFirstMs + 100
      const textTtftText = showTextTtft ? formatDuration(textTtftMs, t) : ''
      const tpsText = formatTps(metric.tps, t)
      const tokens = metric.outputTokens
      const decodeMs = metric.decodeMs
      const hint = typeof metric.tps === 'number'
        && typeof tokens === 'number'
        && typeof decodeMs === 'number'
        && Number.isFinite(tokens)
        && Number.isFinite(decodeMs)
        ? t('hintWithUsage', {
          tokens,
          seconds: trimNumber(Math.max(0, decodeMs) / 1000, 2),
        })
        : t('hintNoUsage')
      const extraHints = []
      if (apiTtftMs !== null) extraHints.push(t('apiTtftHint', { value: formatDuration(apiTtftMs, t) }))
      if (textTtftMs !== null) extraHints.push(t('textTtftHint', { value: formatDuration(textTtftMs, t) }))
      const routes = models.map(routeLabel).join(', ')
      const fullHint = [
        ...extraHints,
        hint,
        routes === '' ? '' : t('routes', { routes }),
      ].filter(Boolean).join(' ')
      const groupLabel = showTextTtft
        ? t('groupLabelWithText', { models: modelText, ttft: ttftText, textTtft: textTtftText, tps: tpsText })
        : t('groupLabel', { models: modelText, ttft: ttftText, tps: tpsText })
      const hintId = `dsh-more-status-hint-${turn.turn}`

      const item = (key, label, value, className = '') => h('span', {
        key,
        className: `dsh-more-status-item${className === '' ? '' : ` ${className}`}`,
      },
      h('span', { className: 'dsh-more-status-key' }, label),
      h('span', { className: 'dsh-more-status-value' }, value))

      return h(React.Fragment, null,
        h('style', { key: 'style' }, CSS),
        h('div', {
          key: 'row',
          className: 'dsh-more-status-row',
          'data-dsh-more-status': 'turn',
          'data-turn': String(turn.turn),
          role: 'group',
          'aria-label': groupLabel,
          'aria-describedby': hintId,
          title: fullHint,
        },
        item('model', t('model'), modelText, 'dsh-more-status-model'),
        item('ttft', t('firstToken'), ttftText),
        showTextTtft ? item('textTtft', t('firstText'), textTtftText) : null,
        item('tps', t('tps'), tpsText),
        h('span', { key: 'hint', id: hintId, className: 'dsh-more-status-hint' }, fullHint)))
    }

    const MemoRow = React.memo(MoreStatusRow)

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, COPY), 'more-status: copy')
        const t = ctx.locale.bind(NS)
        ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
          name: 'conversation.chat.turnTail',
          id: 'dsh-more-status-turn',
          order: 30,
          inject: () => ({ t }),
        }, MemoRow))
      },
    }
  },
})
