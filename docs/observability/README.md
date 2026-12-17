# Molis Work AI Gateway 成本与 5% 净毛利监控

本目录交付 Molis Work 内建 AI Gateway（DeepSeek V4.1 Flash / V4 Pro）的 Grafana 13 看板与告警定义。看板 UID 为 `molis-ai-gateway-margin-v1`，数据源复用 `molis-grafana-logs`（Cloudflare Workers Logpush → Loki，统一 `schema=1` 的 `ai.gateway.usage` 结构化事件）。

## 生成与导入

```sh
node docs/observability/build-ai-gateway-dashboard.mjs
# 仅打印 JSON 不写文件：
node docs/observability/build-ai-gateway-dashboard.mjs --stdout
```

1. 运行脚本生成 `docs/observability/grafana-ai-gateway-dashboard.json`。
2. 在 Grafana 13 的 **Dashboards → New → Import** 导入该 JSON，选择接收 `molis-work-test` / `molis-work-production` 日志的 Loki 数据源。
3. 在顶部变量 `env` 单选 `prod` 或 `test`（本地 `dev` 不导出到 Grafana）。

## 日志事件结构（`ai.gateway.usage`）

每个 `/v1/ai/*` 模型调用写一条结构化日志，绝不包含 `messages`、回复正文、`Bearer` Token 或 `DEEPSEEK_API_KEY`：

```json
{
  "schema": 1,
  "service": "molis-work-ai",
  "env": "test",
  "event": "ai.gateway.usage",
  "request_id": "req_...",
  "billing_hold_id": "hold_...",
  "owner_kind": "USER",
  "owner_id": "usr_...",
  "space_kind": "local",
  "logical_model": "molis/deepseek-flash",
  "upstream_model": "deepseek-flash",
  "pricing_version": "deepseek-flash@2026-12-15.v1",
  "status": "succeeded",
  "usage_source": "upstream_exact",
  "prompt_tokens": 20000,
  "cache_hit_tokens": 15000,
  "cache_miss_tokens": 5000,
  "completion_tokens": 1500,
  "held_credits": 72,
  "settled_credits": 25,
  "released_credits": 47,
  "upstream_cost_micro_cny": 22600,
  "recognized_rev_micro_cny": 24250,
  "gross_profit_micro_cny": 1650,
  "leakage_micro_cny": 0,
  "ttft_ms": 480,
  "duration_ms": 2950
}
```

- 金额统一为整数微元 `micro_cny`（`1 CNY = 1,000,000 micro_cny`；`1 Credit = 1,000 micro_cny`，扣 3% 通道费后净收入 `970 micro_cny / Credit`）。
- 所有模型按统一高峰标准价计费与保守核算；`status="succeeded"` 的记录净毛利率恒 ≥ 5.0%。
- `usage_source`：`upstream_exact`（DeepSeek 返回的真实 usage）、`fallback_estimated`（断流/取消按已透传字节保守估算）、`none`（0 输出全额释放预扣）。
- `status`：`succeeded`、`cancelled`、`insufficient_credits`、`forbidden`、`upstream_error`、`settle_failed`。

## 核心 LogQL 与面板

看板固定使用 `$env` 环境变量过滤 `service="molis-work-ai"` 的事件：

- **实际保守净毛利率（%）**：`gross_profit_micro_cny / recognized_rev_micro_cny * 100`（仅 `status="succeeded"`），阈值虚线 5.0%，P0 告警线 4.5%；
- **确认净收入 vs 上游标准成本（CNY）**：`recognized_rev_micro_cny / 1e6` 与 `upstream_cost_micro_cny / 1e6`；
- **Token 消耗与缓存命中率**：`cache_hit_tokens / prompt_tokens * 100`，并展示 prompt / cache hit / cache miss / completion；
- **坏账率（Leakage Ratio）**：`leakage_micro_cny / upstream_cost_micro_cny * 100`，以及 `insufficient_credits`、`settle_failed`、`upstream_error`、`fallback_estimated` 趋势；
- **分模型拆解表**：按 `logical_model` 聚合请求数、Token、`settled_credits`、上游成本、净毛利率、余额不足次数；
- **Top 租户 / 用户表**：按 `owner_kind, owner_id` 聚合上游标准成本；
- **异常调用日志**：`status != "succeeded"` 的最近日志。

完整查询表达式由 `build-ai-gateway-dashboard.mjs` 生成，所有面板可按需复制到 Grafana Explore。

## 告警规则（Grafana Alerting，复制查询后固定 `env`）

| 告警 | 级别 | 触发条件 | 排查重点 |
| --- | --- | --- | --- |
| 毛利率跌破红线 | P0 | 过去 1 小时（请求 ≥ 50）或当日累计保守净毛利率 < 4.8%；或任一单模型 < 4.5% | 上游调价、`ai_pricing_versions` 种子/版本录入错误、`fallback_estimated` 偏低 |
| Billing 账实不一致 | P0 | `ai_usage_ledger.settled_credits` 合计 ≠ `billing_credit_ledger` 同日 `SETTLE` 合计 | DO Alarm 漏跑、结算写入失败 |
| 坏账 / 泄漏率飙升 | P0 | 10 分钟内 `leakage_micro_cny` 占上游成本 > 0.5%，或 `settle_failed` ≥ 3 次 | Billing 503、跨期 402 频发 |
| Usage 估算兜底过高 | P1 | `usage_source="fallback_estimated"` 占比 > 1% | 上游末包缺失 `usage` 或长连接超时断开 |
| T+1 上游账单超支告警 | P1 | 官方实扣账单 `vendor_billed_cost_micro` 高于平台保守估算 `total_upstream_cost_micro` | 平台 Key 被外部误用、上游暗中调价或遗漏计费项 |

### 告警 1：毛利率跌破红线（P0，持续 5 分钟且窗口请求 ≥ 50）

```logql
(
  sum(sum_over_time({service="molis-work-ai", env="test"} | json | event="ai.gateway.usage" | status="succeeded" | unwrap gross_profit_micro_cny [5m]))
  /
  sum(sum_over_time({service="molis-work-ai", env="test"} | json | event="ai.gateway.usage" | status="succeeded" | unwrap recognized_rev_micro_cny [5m]))
) * 100 < 4.5
and on() (
  sum(count_over_time({service="molis-work-ai", env="test"} | json | event="ai.gateway.usage" [5m])) >= 50
)
```

### 告警 2：坏账率飙升（P0）

```logql
(
  sum(sum_over_time({service="molis-work-ai", env="test"} | json | event="ai.gateway.usage" | unwrap leakage_micro_cny [10m]))
  /
  sum(sum_over_time({service="molis-work-ai", env="test"} | json | event="ai.gateway.usage" | status="succeeded" | unwrap upstream_cost_micro_cny [10m]))
) * 100 > 0.5
```

### 告警 3：Usage 估算兜底过高（P1）

```logql
sum(count_over_time({service="molis-work-ai", env="test"} | json | event="ai.gateway.usage" | usage_source="fallback_estimated" [1h]))
/
sum(count_over_time({service="molis-work-ai", env="test"} | json | event="ai.gateway.usage" [1h]))
> 0.01
```

## T+1 对账

- `server/src/ai-gateway/reconciliation.mjs` 的 `reconcileDay(env, 'YYYY-MM-DD', options)` 按 UTC 日汇总 `ai_usage_ledger` 写入 `ai_daily_reconciliation`（含 `conservative_margin_bps`、`credits_diff`、可选 `vendor_billed_cost_micro` / `realized_margin_bps`）。
- 每日复用 `molis-billing` 账单与 DeepSeek 官方实扣账单回填 `vendor_billed_cost_micro`；DeepSeek 空闲时段优惠自然沉淀为额外正毛利安全垫。
- 看板中的净毛利率使用统一高峰标准价，是保守下限；真实实现毛利率以 `realized_margin_bps` 为准。

## `test` 环境上线与联调

见 `docs/observability/test-env-runbook.md`（需人工审批后按顺序执行；Coding Agent 不自动部署或写入远端凭据）。
