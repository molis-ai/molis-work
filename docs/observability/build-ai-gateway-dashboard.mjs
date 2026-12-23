import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const dashboardUid = 'molis-ai-gateway-margin-v1'
const source = '${datasource}'
const range = '$__range'
const interval = '$__interval'
const panels = {}

// 0.6% simulated payment fee: net revenue = recognized revenue * 994 / 1000.
const NET_REVENUE_FACTOR = 0.994
const FEE_FACTOR = 0.006

function usageLog(fields = [], filter = '') {
  const names = [...new Set(['schema', 'event', ...fields])]
  const extract = names.map((name) => `${name}="${name}"`).join(', ')
  return `{service="molis-work-ai", env="$env"}\n| json ${extract}\n| __error__="" | schema="1" | event="ai.gateway.usage"${filter}`
}

const success = usageLog(
  ['status', 'attribution', 'gross_profit_micro_cny', 'recognized_rev_micro_cny', 'upstream_cost_micro_cny', 'leakage_micro_cny',
    'hold_overrun_micro_cny', 'abort_risk_micro_cny', 'prompt_tokens', 'cache_hit_tokens', 'cache_miss_tokens', 'completion_tokens',
    'estimated_input_tokens', 'estimated_output_tokens', 'held_credits', 'released_credits', 'settled_credits', 'logical_model',
    'owner_kind', 'owner_id', 'space_kind', 'usage_source', 'duration_ms', 'ttft_ms'],
  ' | status="succeeded"',
)
const allUsage = usageLog(
  ['status', 'attribution', 'gross_profit_micro_cny', 'recognized_rev_micro_cny', 'upstream_cost_micro_cny', 'leakage_micro_cny',
    'hold_overrun_micro_cny', 'abort_risk_micro_cny', 'prompt_tokens', 'cache_hit_tokens', 'cache_miss_tokens', 'completion_tokens',
    'estimated_input_tokens', 'estimated_output_tokens', 'held_credits', 'released_credits', 'settled_credits', 'logical_model',
    'owner_kind', 'owner_id', 'space_kind', 'usage_source', 'duration_ms', 'ttft_ms'],
  '',
)
const insufficient = allUsage + ' | status="insufficient_credits"'
const settleFailed = allUsage + ' | status="settle_failed"'
const faultUsage = allUsage + ' | attribution="PLATFORM_FAULT"'
const overrunUsage = allUsage + ' | hold_overrun_micro_cny!="0"'
const abortRiskUsage = allUsage + ' | abort_risk_micro_cny!="0"'
const fallbackEstimated = allUsage + ' | usage_source="FALLBACK_ESTIMATE"'
const errors = allUsage + ' | status!="succeeded"'
const renewalLimit = `{service="molis-work-ai", env="$env"}\n| json schema="schema", event="event", request_id="request_id", attempt_id="attempt_id", billing_hold_id="billing_hold_id", renew_count="renew_count", created_at="created_at", occurred_at="occurred_at"\n| __error__="" | schema="1" | event="ai.gateway.hold.renewal_limit"`

const BUILTIN_LOKI_LABELS = new Set(['__error__', '__error_message__'])
const FILTER_STAGE = /\|\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:!=|=~|!~|>=|<=|=|>|<)/g
const KEEP_STAGE = /\|\s*keep\s+([^|\n]+)/g
const UNWRAP_STAGE = /\|\s*unwrap\s+([A-Za-z_][A-Za-z0-9_]*)/g

function parseJsonExtraction(raw, source) {
  const trimmed = raw.trim()
  if (!trimmed) return null // bare | json extracts every JSON field
  const aliases = new Set()
  for (const part of trimmed.split(',')) {
    const entry = part.trim()
    if (!entry) continue
    const match = entry.match(/^([A-Za-z_][A-Za-z0-9_]*)(?:\s*=\s*"([^"]*)")?$/)
    if (!match) throw new Error(`LogQL query validation failed (${source}): invalid | json extraction "${entry}"`)
    aliases.add(match[1])
  }
  return aliases
}

/** Every field used in a filter/keep/unwrap after | json must be explicitly extracted by that | json stage. */
export function validateLogqlQuery(query, source = 'query') {
  if (typeof query !== 'string') return query
  const selectors = [...query.matchAll(/\{[^}]*\bservice="molis-work-ai"[^}]*\}/g)]
  for (let index = 0; index < selectors.length; index += 1) {
    const selector = selectors[index]
    const pipelineStart = selector.index + selector[0].length
    const pipelineEnd = index + 1 < selectors.length ? selectors[index + 1].index : query.length
    const pipeline = query.slice(pipelineStart, pipelineEnd)
    const stages = [...pipeline.matchAll(/\|\s*json\b([^|\n]*)/g)]
    for (let stageIndex = 0; stageIndex < stages.length; stageIndex += 1) {
      const stage = stages[stageIndex]
      const aliases = parseJsonExtraction(stage[1], source)
      if (aliases === null) continue // | json without arguments extracts all JSON fields
      const restStart = stage.index + stage[0].length
      const restEnd = stageIndex + 1 < stages.length ? stages[stageIndex + 1].index : pipeline.length
      const rest = pipeline.slice(restStart, restEnd)
      const used = new Set()
      for (const match of rest.matchAll(FILTER_STAGE)) used.add(match[1])
      for (const match of rest.matchAll(KEEP_STAGE)) {
        for (const field of match[1].split(',')) {
          const name = field.trim()
          if (name) used.add(name)
        }
      }
      for (const match of rest.matchAll(UNWRAP_STAGE)) used.add(match[1])
      for (const field of used) {
        if (BUILTIN_LOKI_LABELS.has(field)) continue
        if (!aliases.has(field)) {
          throw new Error(`LogQL query validation failed (${source}): label "${field}" is used in a filter/keep/unwrap but not extracted by the preceding | json stage (${aliases.size > 0 ? [...aliases].join(', ') : 'none'})`)
        }
      }
    }
  }
  return query
}

function collectLogqlQueries(value, out = new Set()) {
  if (typeof value === 'string') {
    if (value.includes('service="molis-work-ai"')) out.add(value)
    return out
  }
  if (Array.isArray(value)) {
    for (const item of value) collectLogqlQueries(item, out)
    return out
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectLogqlQueries(item, out)
  }
  return out
}

/** Validate every LogQL expression in the built dashboard before writing it. */
export function validateDashboardQueries(dashboard) {
  const queries = [...collectLogqlQueries(dashboard)]
  if (queries.length === 0) throw new Error('LogQL query validation failed: dashboard contains no queries')
  queries.forEach((query, index) => validateLogqlQuery(query, `dashboard query ${index + 1}`))
  return queries.length
}

function sumBy(base, field, group = [], window = range) {
  const keep = [...group, field].join(', ')
  return `sum${group.length ? ` by (${group.join(', ')})` : ''} (sum_over_time(\n${base}\n| keep ${keep} | unwrap ${field} | __error__="" [${window}]))`
}

function countBy(base, group = [], window = range) {
  return `sum${group.length ? ` by (${group.join(', ')})` : ''} (count_over_time(\n${base}\n${group.length ? `| keep ${group.join(', ')}\n` : '| keep schema\n'}[${window}]))`
}

function ratio(numerator, denominator, empty = 'vector(0)') {
  return `((${numerator}) or (${empty})) / (${denominator})`
}

function netRevenueExpr(successExpr, intervalWindow) {
  const recognized = sumBy(successExpr, 'recognized_rev_micro_cny', [], intervalWindow)
  return `(${recognized}) * ${NET_REVENUE_FACTOR}`
}

function netMarginExpr(successExpr, group = [], intervalWindow = range) {
  const recognized = sumBy(successExpr, 'recognized_rev_micro_cny', group, intervalWindow)
  const cost = sumBy(successExpr, 'upstream_cost_micro_cny', group, intervalWindow)
  return `(((${recognized}) * ${NET_REVENUE_FACTOR} - (${cost})) / ((${recognized}) * ${NET_REVENUE_FACTOR})) * 100`
}

function query(expr, legendFormat, queryType = 'range') {
  return { expr, ...(legendFormat ? { legendFormat } : {}), queryType }
}
function instant(expr, legend) { return query(expr, legend, 'instant') }

const standard = {
  timeseries: { legend: { displayMode: 'list', placement: 'bottom', showLegend: true, calcs: [] }, tooltip: { mode: 'multi', sort: 'desc' } },
  stat: { orientation: 'auto', textMode: 'value', colorMode: 'value', graphMode: 'none', justifyMode: 'center', reduceOptions: { calcs: ['lastNotNull'], values: false } },
  table: { showHeader: true, cellHeight: 'sm' },
  bargauge: { orientation: 'horizontal', displayMode: 'basic', textMode: 'value_and_name', namePlacement: 'left', showUnfilled: true, reduceOptions: { calcs: ['lastNotNull'], values: false } },
  logs: { showTime: true, showLabels: false, showCommonLabels: false, wrapLogMessage: true, enableLogDetails: true, sortOrder: 'Descending', dedupStrategy: 'none', prettifyLogMessage: true },
}

function panel(key, title, kind, description, queries, { unit, thresholds, overrides = [], options = {}, transformations = [] } = {}) {
  const id = Object.keys(panels).length + 1
  const isSeries = kind === 'timeseries'
  panels[key] = { kind: 'Panel', spec: {
    id, title, description, links: [],
    data: { kind: 'QueryGroup', spec: {
      queries: queries.map((spec, index) => ({ kind: 'PanelQuery', spec: {
        refId: String.fromCharCode(65 + index), hidden: false,
        query: { kind: 'DataQuery', group: 'loki', version: 'v0', datasource: { name: source }, spec: { editorMode: 'code', ...spec } },
      } })),
      transformations: transformations.map(({ kind: transformationKind, options: transformationOptions }) => ({ kind: 'Transformation', group: transformationKind, spec: { options: transformationOptions } })),
      queryOptions: { maxDataPoints: 360 },
    } },
    vizConfig: { kind: 'VizConfig', group: kind, version: '13.0.0', spec: {
      options: { ...standard[kind], ...options },
      fieldConfig: { defaults: {
        ...(unit ? { unit } : {}),
        ...(kind === 'bargauge' ? { displayName: '${__field.name}' } : {}),
        noValue: '—',
        color: { mode: thresholds ? 'thresholds' : 'palette-classic' },
        ...(isSeries ? { custom: { drawStyle: 'line', lineInterpolation: 'linear', lineWidth: 2, fillOpacity: 12, showPoints: 'never', spanNulls: false } } : {}),
        ...(thresholds ? { thresholds: { mode: 'absolute', steps: thresholds } } : {}),
      }, overrides },
    } },
  } }
  return key
}

const labelOverride = (name, ...properties) => ({ matcher: { id: 'byName', options: name }, properties: properties.map(([id, value]) => ({ id, value })) })
const tableLabels = [{ kind: 'labelsToFields', options: { mode: 'columns' } }, { kind: 'merge', options: {} }]
const metricColumns = (displayNames) => [...tableLabels, {
  kind: 'organize',
  options: {
    excludeByName: { Time: true },
    indexByName: Object.fromEntries(Object.keys(displayNames).map((name, index) => [name, index])),
    renameByName: displayNames,
  },
}]

const marginExpr = netMarginExpr(success)
const netRevenueRangeExpr = `(${netRevenueExpr(success, range)}) / 1000000`
const netRevenueIntervalExpr = `(${netRevenueExpr(success, interval)}) / 1000000`
const costIntervalExpr = `(${sumBy(success, 'upstream_cost_micro_cny', [], interval)}) / 1000000`
const feeRangeExpr = `(${sumBy(success, 'recognized_rev_micro_cny')}) * ${FEE_FACTOR} / 1000000`
const cacheHitRatioExpr = `(${ratio(sumBy(success, 'cache_hit_tokens'), sumBy(success, 'prompt_tokens'))}) * 100`
const leakageRatioExpr = `(${ratio(sumBy(allUsage, 'leakage_micro_cny'), sumBy(success, 'upstream_cost_micro_cny'))}) * 100`
const overrunExpr = `(${sumBy(allUsage, 'hold_overrun_micro_cny')}) / 1000000`
const abortRiskExpr = `(${sumBy(allUsage, 'abort_risk_micro_cny')}) / 1000000`

panel('kpi-margin', '净毛利率（扣除 0.6% 手续费）', 'stat', '净收入 = 确认收入 × (1 − 0.6% 模拟手续费)，净毛利率 = (净收入 − 上游标准成本) / 净收入。目标毛利 10.0%，P0 告警线 9.5%（持续 5 分钟且窗口请求 ≥ 50）。', [
  instant(marginExpr),
], { unit: 'percent', thresholds: [{ color: 'red', value: null }, { color: 'orange', value: 9.5 }, { color: 'green', value: 10 }] })

panel('kpi-revenue', '净收入（CNY，扣 0.6% 手续费）', 'stat', 'sum(recognized_rev_micro_cny) × 0.994 / 1,000,000。与 Billing 月账单实际口径区分：本面板来自网关估算/记账事件。', [
  instant(netRevenueRangeExpr),
], { unit: 'currencyCNY', thresholds: [{ color: 'green', value: null }] })

panel('kpi-cost', '上游标准成本（CNY）', 'stat', 'sum(upstream_cost_micro_cny) / 1,000,000，统一按 v2026.12 高峰标准价保守估算。', [
  instant(`(${sumBy(success, 'upstream_cost_micro_cny')}) / 1000000`),
], { unit: 'currencyCNY', thresholds: [{ color: 'blue', value: null }] })

panel('kpi-fee', '模拟手续费（CNY，0.6%）', 'stat', 'sum(recognized_rev_micro_cny) × 0.006 / 1,000,000。', [
  instant(feeRangeExpr),
], { unit: 'currencyCNY', thresholds: [{ color: 'orange', value: null }] })

panel('kpi-cache', 'Prompt Cache 命中率', 'stat', 'cache_hit_tokens / prompt_tokens。', [
  instant(cacheHitRatioExpr),
], { unit: 'percent', thresholds: [{ color: 'red', value: null }, { color: 'orange', value: 30 }, { color: 'green', value: 60 }] })

panel('kpi-overrun', '超冻差额（CNY）', 'stat', 'sum(hold_overrun_micro_cny) / 1,000,000。P1 告警：超冻差额异常。', [
  instant(overrunExpr),
], { unit: 'currencyCNY', thresholds: [{ color: 'green', value: null }, { color: 'orange', value: 0.01 }, { color: 'red', value: 1 }] })

panel('kpi-fault', '平台故障调用', 'stat', 'attribution="PLATFORM_FAULT" 的网关调用数。P1 告警：平台故障突增。', [
  instant(countBy(faultUsage)),
], { unit: 'short', thresholds: [{ color: 'green', value: null }, { color: 'orange', value: 10 }, { color: 'red', value: 50 }] })

panel('kpi-requests', '调用次数', 'stat', '当前时间窗口内 ai.gateway.usage 事件数。', [
  instant(countBy(allUsage)),
], { unit: 'short', thresholds: [{ color: 'green', value: null }] })

panel('margin-trend', '净毛利率趋势（%，含 0.6% 手续费）', 'timeseries', '目标毛利 10.0%，P0 告警线 9.5%；持续 5 分钟低于 9.5% 且窗口请求 ≥ 50 触发 P0。', [
  query(marginExpr, '净毛利率'),
], {
  unit: 'percent',
  thresholds: [{ color: 'red', value: null }, { color: 'orange', value: 9.5 }, { color: 'green', value: 10 }],
  overrides: [
    labelOverride('净毛利率', ['custom.thresholdsStyle', { mode: 'dashed' }], ['custom.axisSoftMin', 0], ['custom.axisSoftMax', 18]),
  ],
})

panel('revenue-cost', '净收入（扣 0.6% 手续费） vs 上游标准成本（CNY）', 'timeseries', '按 $__interval 汇总已成功调用的净收入与保守上游成本。', [
  query(netRevenueIntervalExpr, '净收入（扣手续费）'),
  query(costIntervalExpr, '上游标准成本'),
  query(`(${ratio(netRevenueIntervalExpr, costIntervalExpr)}) * 100`, '净收入 / 成本（%）'),
], {
  unit: 'currencyCNY',
  overrides: [labelOverride('净收入 / 成本（%）', ['unit', 'percent'], ['custom.axisPlacement', 'right'])],
})

panel('tokens-cache', 'Token 消耗与缓存命中率', 'timeseries', '左轴为 Token 数，右轴为 Prompt Cache 命中率（%）。', [
  query(sumBy(success, 'prompt_tokens', [], interval), 'prompt'),
  query(sumBy(success, 'cache_hit_tokens', [], interval), 'cache hit'),
  query(sumBy(success, 'cache_miss_tokens', [], interval), 'cache miss'),
  query(sumBy(success, 'completion_tokens', [], interval), 'completion'),
  query(cacheHitRatioExpr, '缓存命中率', 'instant'),
], {
  unit: 'short',
  overrides: [labelOverride('缓存命中率', ['unit', 'percent'], ['custom.axisPlacement', 'right'], ['max', 100])],
})

panel('fault-overrun-trend', '平台故障、超冻差额与坏账趋势', 'timeseries', 'P1 平台故障突增（attribution=PLATFORM_FAULT）与超冻差额异常（hold_overrun_micro_cny）；同时展示坏账率与 usage_source=FALLBACK_ESTIMATE。', [
  query(`(${ratio(sumBy(allUsage, 'leakage_micro_cny'), sumBy(success, 'upstream_cost_micro_cny'))}) * 100`, '坏账率 %'),
  query(countBy(faultUsage, [], interval), '平台故障次数'),
  query(`(${sumBy(allUsage, 'hold_overrun_micro_cny', [], interval)}) / 1000000`, '超冻差额 CNY'),
  query(countBy(fallbackEstimated, [], interval), 'FALLBACK_ESTIMATE 次数'),
  query(countBy(settleFailed, [], interval), '结算失败次数'),
], {
  thresholds: [{ color: 'green', value: null }, { color: 'orange', value: 0.2 }, { color: 'red', value: 0.5 }],
  overrides: [
    labelOverride('坏账率 %', ['unit', 'percent'], ['custom.thresholdsStyle', { mode: 'dashed' }], ['custom.axisPlacement', 'right']),
    labelOverride('超冻差额 CNY', ['unit', 'currencyCNY']),
  ],
})

panel('abuse-trend', '防刷与异常调用（P2）', 'timeseries', 'P2 防刷熔断：abort_risk_micro_cny、insufficient_credits、forbidden 与 FALLBACK_ESTIMATE 趋势。', [
  query(countBy(insufficient, [], interval), '余额不足（402）'),
  query(countBy(allUsage + ' | status="forbidden"', [], interval), '权限/席位拒绝（403）'),
  query(countBy(abortRiskUsage, [], interval), '存在断流风险的调用'),
  query(`(${sumBy(allUsage, 'abort_risk_micro_cny', [], interval)}) / 1000000`, '断流风险敞口 CNY'),
  query(countBy(fallbackEstimated, [], interval), 'FALLBACK_ESTIMATE'),
], {
  overrides: [
    labelOverride('断流风险敞口 CNY', ['unit', 'currencyCNY']),
  ],
})

panel('model-breakdown', '分模型拆解', 'table', '按 logical_model 汇总 Token、积分、净成本、10% 毛利线、超冻与平台故障次数。', [
  instant(countBy(allUsage, ['logical_model']), '请求数'),
  instant(sumBy(success, 'prompt_tokens', ['logical_model']), 'prompt_tokens'),
  instant(sumBy(success, 'cache_hit_tokens', ['logical_model']), 'cache_hit_tokens'),
  instant(sumBy(success, 'completion_tokens', ['logical_model']), 'completion_tokens'),
  instant(sumBy(success, 'settled_credits', ['logical_model']), 'settled_credits'),
  instant(`(${sumBy(success, 'upstream_cost_micro_cny', ['logical_model'])}) / 1000000`, '上游成本 CNY'),
  instant(netMarginExpr(success, ['logical_model']), '净毛利率 %'),
  instant(`(${sumBy(allUsage, 'hold_overrun_micro_cny', ['logical_model'])}) / 1000000`, '超冻差额 CNY'),
  instant(countBy(faultUsage, ['logical_model']), '平台故障次数'),
  instant(countBy(insufficient, ['logical_model']), '余额不足次数'),
], {
  transformations: metricColumns({ logical_model: '模型', 'Value #A': '请求数', 'Value #B': 'prompt_tokens', 'Value #C': 'cache_hit_tokens', 'Value #D': 'completion_tokens', 'Value #E': 'settled_credits', 'Value #F': '上游成本 CNY', 'Value #G': '净毛利率 %', 'Value #H': '超冻差额 CNY', 'Value #I': '平台故障次数', 'Value #J': '余额不足次数' }),
  overrides: [
    labelOverride('上游成本 CNY', ['unit', 'currencyCNY']),
    labelOverride('超冻差额 CNY', ['unit', 'currencyCNY']),
    labelOverride('净毛利率 %', ['unit', 'percent'], ['thresholds', { mode: 'absolute', steps: [{ color: 'red', value: null }, { color: 'orange', value: 9.5 }, { color: 'green', value: 10 }] }]),
  ],
})

panel('top-owners', 'Top 租户 / 用户消耗', 'bargauge', '按 owner_kind + owner_id 统计上游标准成本与已结算积分。', [
  instant(`topk(20, sum by (owner_kind, owner_id) (sum_over_time(\n${success}\n| keep owner_kind, owner_id, upstream_cost_micro_cny | unwrap upstream_cost_micro_cny | __error__="" [${range}])) / 1000000)`, '{{owner_kind}} · {{owner_id}}'),
], { unit: 'currencyCNY' })

panel('renewal-limit', '续期达 15 分钟上限告警', 'logs', 'ai.gateway.hold.renewal_limit：活跃请求达 900s 续期上限时停止续期并告警，不强杀正在生成的请求。', [
  { ...query(renewalLimit, '', 'range'), maxLines: 100 },
])

panel('recent-errors', '异常调用日志', 'logs', '最近失败、余额不足、结算失败或上游错误事件；日志不含 prompt、回复正文、Bearer Token 或 Key。', [
  { ...query(errors, '', 'range'), maxLines: 200 },
])

function grid(items) {
  return { kind: 'GridLayout', spec: { items: items.map(([name, x, y, width, height]) => ({ kind: 'GridLayoutItem', spec: { x, y, width, height, element: { kind: 'ElementReference', name } } })) } }
}
function row(layout) { return { kind: 'RowsLayoutRow', spec: { hideHeader: true, collapse: false, layout } } }

const option = (value, text = value) => ({ text, value })
function custom(name, label, options, defaultValue) {
  const current = options.find((entry) => entry.value === defaultValue)
  return { kind: 'CustomVariable', spec: { name, label, query: options.map(({ text, value }) => text === value ? value : `${text} : ${value}`).join(','), options, current, multi: false, includeAll: false, allowCustomValue: false, hide: 'dontHide', skipUrlSync: false } }
}

const resource = {
  apiVersion: 'dashboard.grafana.app/v2', kind: 'Dashboard', metadata: { name: dashboardUid },
  spec: {
    title: 'Molis Work AI Gateway 成本与 10% 净毛利看板',
    description: 'Molis Work AI Gateway（DeepSeek 4.1 Flash / V4 Pro）目标 10% 净毛利（已扣 0.6% 模拟手续费）、Token、缓存命中率、平台故障、超冻差额与 P0/P1/P2 告警。数据源：molis-grafana-logs（Loki），统一 schema 1。',
    tags: ['molis', 'work', 'ai-gateway', 'margin', 'cloudflare', 'loki'],
    annotations: [], cursorSync: 'Off', editable: true, preload: false,
    elements: panels,
    layout: { kind: 'RowsLayout', spec: { rows: [
      row(grid([
        ['kpi-margin', 0, 0, 4, 4], ['kpi-revenue', 4, 0, 4, 4], ['kpi-cost', 8, 0, 4, 4],
        ['kpi-fee', 12, 0, 4, 4], ['kpi-overrun', 16, 0, 4, 4], ['kpi-fault', 20, 0, 4, 4],
      ])),
      row(grid([
        ['kpi-cache', 0, 0, 4, 4], ['kpi-requests', 4, 0, 4, 4],
      ])),
      row(grid([['margin-trend', 0, 0, 12, 9], ['revenue-cost', 12, 0, 12, 9]])),
      row(grid([['tokens-cache', 0, 0, 12, 9], ['fault-overrun-trend', 12, 0, 12, 9]])),
      row(grid([['abuse-trend', 0, 0, 12, 9], ['model-breakdown', 12, 0, 12, 9]])),
      row(grid([['top-owners', 0, 0, 12, 9], ['renewal-limit', 12, 0, 12, 9]])),
      row(grid([['recent-errors', 0, 0, 24, 10]])),
    ] } },
    links: [],
    timeSettings: { from: 'now-24h', to: 'now', timezone: 'browser', autoRefresh: '1m', autoRefreshIntervals: ['1m', '5m', '15m', '1h'], quickRanges: ['1h', '6h', '24h', '7d'].map((value) => ({ display: value, from: `now-${value}`, to: 'now' })), hideTimepicker: false, weekStart: 'monday' },
    variables: [
      { kind: 'DatasourceVariable', spec: { name: 'datasource', label: 'Loki 数据源（molis-grafana-logs）', pluginId: 'loki', regex: '', current: option(''), options: [], refresh: 'onDashboardLoad', multi: false, includeAll: false, allowCustomValue: false, hide: 'dontHide', skipUrlSync: false } },
      custom('env', '环境', [option('prod', 'PROD 生产环境'), option('test', 'TEST 测试环境')], 'prod'),
    ],
  },
}

validateDashboardQueries(resource)
const output = `${JSON.stringify(resource, null, 2)}\n`
const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  if (process.argv.includes('--stdout')) process.stdout.write(output)
  else writeFileSync(new URL('./grafana-ai-gateway-dashboard.json', import.meta.url), output)
}
export { renewalLimit, resource as dashboardResource }
