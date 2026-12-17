import { writeFileSync } from 'node:fs'

const dashboardUid = 'molis-ai-gateway-margin-v1'
const source = '${datasource}'
const range = '$__range'
const interval = '$__interval'
const panels = {}

function usageLog(fields = [], filter = '') {
  const names = [...new Set(['schema', 'event', ...fields])]
  const extract = names.map((name) => `${name}="${name}"`).join(', ')
  return `{service="molis-work-ai", env="$env"}\n| json ${extract}\n| __error__="" | schema="1" | event="ai.gateway.usage"${filter}`
}

const success = usageLog(
  ['status', 'gross_profit_micro_cny', 'recognized_rev_micro_cny', 'upstream_cost_micro_cny', 'leakage_micro_cny',
    'prompt_tokens', 'cache_hit_tokens', 'cache_miss_tokens', 'completion_tokens', 'settled_credits', 'logical_model', 'owner_kind', 'owner_id', 'space_kind', 'usage_source', 'duration_ms', 'ttft_ms'],
  ' | status="succeeded"',
)
const allUsage = usageLog(
  ['status', 'gross_profit_micro_cny', 'recognized_rev_micro_cny', 'upstream_cost_micro_cny', 'leakage_micro_cny',
    'prompt_tokens', 'cache_hit_tokens', 'cache_miss_tokens', 'completion_tokens', 'settled_credits', 'logical_model', 'owner_kind', 'owner_id', 'space_kind', 'usage_source', 'error_code', 'duration_ms', 'ttft_ms'],
  '',
)
const insufficient = allUsage + ' | status="insufficient_credits"'
const settleFailed = allUsage + ' | status="settle_failed"'
const fallbackEstimated = allUsage + ' | usage_source="fallback_estimated"'
const errors = allUsage + ' | status!="succeeded"'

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

const marginExpr = `(${ratio(sumBy(success, 'gross_profit_micro_cny'), sumBy(success, 'recognized_rev_micro_cny'))}) * 100`
const revenueExpr = `(${sumBy(success, 'recognized_rev_micro_cny', [], interval)}) / 1000000`
const costExpr = `(${sumBy(success, 'upstream_cost_micro_cny', [], interval)}) / 1000000`
const cacheHitRatioExpr = `(${ratio(sumBy(success, 'cache_hit_tokens'), sumBy(success, 'prompt_tokens'))}) * 100`
const leakageRatioExpr = `(${ratio(sumBy(allUsage, 'leakage_micro_cny'), sumBy(success, 'upstream_cost_micro_cny'))}) * 100`

panel('kpi-margin', '实际保守净毛利率', 'stat', '已成功调用按统一高峰标准价计算的保守净毛利率（已扣除 3% 支付通道费）。红线 5.0%，P0 告警线 4.5%。', [
  instant(marginExpr),
], { unit: 'percent', thresholds: [{ color: 'red', value: null }, { color: 'red', value: 4.5 }, { color: 'green', value: 5 }] })

panel('kpi-revenue', '确认净收入（CNY）', 'stat', 'sum(recognized_rev_micro_cny) / 1,000,000。', [
  instant(`(${sumBy(success, 'recognized_rev_micro_cny')}) / 1000000`),
], { unit: 'currencyCNY', thresholds: [{ color: 'green', value: null }] })

panel('kpi-cost', '上游标准成本（CNY）', 'stat', 'sum(upstream_cost_micro_cny) / 1,000,000，统一按高峰标准价保守估算。', [
  instant(`(${sumBy(success, 'upstream_cost_micro_cny')}) / 1000000`),
], { unit: 'currencyCNY', thresholds: [{ color: 'blue', value: null }] })

panel('kpi-cache', 'Prompt Cache 命中率', 'stat', 'cache_hit_tokens / prompt_tokens。', [
  instant(cacheHitRatioExpr),
], { unit: 'percent', thresholds: [{ color: 'red', value: null }, { color: 'orange', value: 30 }, { color: 'green', value: 60 }] })

panel('kpi-leakage', '坏账率（Leakage Ratio）', 'stat', 'leakage_micro_cny / upstream_cost_micro_cny。', [
  instant(leakageRatioExpr),
], { unit: 'percent', thresholds: [{ color: 'green', value: null }, { color: 'orange', value: 0.2 }, { color: 'red', value: 0.5 }] })

panel('kpi-requests', '调用次数', 'stat', '当前时间窗口内 ai.gateway.usage 事件数。', [
  instant(countBy(allUsage)),
], { unit: 'short', thresholds: [{ color: 'green', value: null }] })

panel('margin-trend', '保守净毛利率趋势（%）', 'timeseries', '5.0% 为定价下限虚线，4.5% 为 P0 告警线；持续 5 分钟低于 4.5% 且窗口请求 ≥ 50 触发 P0。', [
  query(marginExpr, '保守净毛利率'),
], {
  unit: 'percent',
  thresholds: [{ color: 'red', value: null }, { color: 'red', value: 4.5 }, { color: 'green', value: 5 }],
  overrides: [
    labelOverride('保守净毛利率', ['custom.thresholdsStyle', { mode: 'dashed' }], ['custom.axisSoftMin', 0], ['custom.axisSoftMax', 12]),
  ],
})

panel('revenue-cost', '确认净收入 vs 上游标准成本（CNY）', 'timeseries', '按 $__interval 汇总已成功调用的确认净收入与保守上游成本。', [
  query(revenueExpr, '确认净收入'),
  query(costExpr, '上游标准成本'),
  query(`(${ratio(revenueExpr, costExpr)}) * 100`, '净收入 / 成本（%）'),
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

panel('leakage-trend', '坏账与异常调用趋势', 'timeseries', '坏账率红线 0.5%；同时展示 insufficient_credits、settle_failed 与 upstream_error 次数。', [
  query(leakageRatioExpr, '坏账率'),
  query(countBy(insufficient), '余额不足（402）'),
  query(countBy(settleFailed), '结算失败'),
  query(countBy(allUsage + ' | status="upstream_error"'), '上游错误'),
  query(countBy(fallbackEstimated), 'fallback_estimated'),
], {
  unit: 'percent',
  thresholds: [{ color: 'green', value: null }, { color: 'orange', value: 0.2 }, { color: 'red', value: 0.5 }],
  overrides: [
    labelOverride('坏账率', ['custom.thresholdsStyle', { mode: 'dashed' }]),
    { matcher: { id: 'byRegexp', options: '/（402）|结算失败|上游错误|fallback_estimated/' }, properties: [{ id: 'unit', value: 'short' }, { id: 'custom.axisPlacement', value: 'right' }] },
  ],
})

const groupModel = { group: ['logical_model'] }
panel('model-breakdown', '分模型拆解', 'table', '按 logical_model 汇总 Token、积分、保守成本、毛利率与余额不足次数。', [
  instant(countBy(allUsage, ['logical_model']), '请求数'),
  instant(sumBy(success, 'prompt_tokens', ['logical_model']), 'prompt_tokens'),
  instant(sumBy(success, 'cache_hit_tokens', ['logical_model']), 'cache_hit_tokens'),
  instant(sumBy(success, 'completion_tokens', ['logical_model']), 'completion_tokens'),
  instant(sumBy(success, 'settled_credits', ['logical_model']), 'settled_credits'),
  instant(`(${sumBy(success, 'upstream_cost_micro_cny', ['logical_model'])}) / 1000000`, '上游成本 CNY'),
  instant(`(${ratio(sumBy(success, 'gross_profit_micro_cny', ['logical_model']), sumBy(success, 'recognized_rev_micro_cny', ['logical_model']))}) * 100`, '净毛利率 %'),
  instant(countBy(insufficient, ['logical_model']), '余额不足次数'),
], {
  transformations: metricColumns({ logical_model: '模型', 'Value #A': '请求数', 'Value #B': 'prompt_tokens', 'Value #C': 'cache_hit_tokens', 'Value #D': 'completion_tokens', 'Value #E': 'settled_credits', 'Value #F': '上游成本 CNY', 'Value #G': '净毛利率 %', 'Value #H': '余额不足次数' }),
  overrides: [labelOverride('上游成本 CNY', ['unit', 'currencyCNY']), labelOverride('净毛利率 %', ['unit', 'percent'], ['thresholds', { mode: 'absolute', steps: [{ color: 'red', value: null }, { color: 'green', value: 5 }] }])],
})

panel('top-owners', 'Top 租户 / 用户消耗', 'bargauge', '按 owner_kind + owner_id 统计上游标准成本与已结算积分。', [
  instant(`topk(20, sum by (owner_kind, owner_id) (sum_over_time(\n${success}\n| keep owner_kind, owner_id, upstream_cost_micro_cny | unwrap upstream_cost_micro_cny | __error__="" [${range}])) / 1000000)`, '{{owner_kind}} · {{owner_id}}'),
], { unit: 'currencyCNY' })

panel('recent-errors', '异常调用日志', 'logs', '最近失败、余额不足、结算失败或上游错误事件；不含任何 prompt、回复正文、Bearer Token 或 Key。', [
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
    title: 'Molis Work AI Gateway 成本与 5% 毛利看板',
    description: 'Molis Work AI Gateway（DeepSeek 4.1 Flash / V4 Pro）保守净毛利、Token、缓存命中率、坏账与分模型拆解。数据源：molis-grafana-logs（Loki），统一 schema 1。',
    tags: ['molis', 'work', 'ai-gateway', 'margin', 'cloudflare', 'loki'],
    annotations: [], cursorSync: 'Off', editable: true, preload: false,
    elements: panels,
    layout: { kind: 'RowsLayout', spec: { rows: [
      row(grid([
        ['kpi-margin', 0, 0, 4, 4], ['kpi-revenue', 4, 0, 4, 4], ['kpi-cost', 8, 0, 4, 4],
        ['kpi-cache', 12, 0, 4, 4], ['kpi-leakage', 16, 0, 4, 4], ['kpi-requests', 20, 0, 4, 4],
      ])),
      row(grid([['margin-trend', 0, 0, 12, 9], ['revenue-cost', 12, 0, 12, 9]])),
      row(grid([['tokens-cache', 0, 0, 12, 9], ['leakage-trend', 12, 0, 12, 9]])),
      row(grid([['model-breakdown', 0, 0, 15, 9], ['top-owners', 15, 0, 9, 9]])),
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

const output = `${JSON.stringify(resource, null, 2)}\n`
if (process.argv.includes('--stdout')) process.stdout.write(output)
else writeFileSync(new URL('./grafana-ai-gateway-dashboard.json', import.meta.url), output)
