# Molis Work AI Gateway 成本与 10% 净毛利监控

本目录交付 Molis Work 内建 AI Gateway（`molis/deepseek-flash` / `molis/deepseek-v4-pro`，v2026.12 定价）的 Grafana 13 看板与告警定义。看板 UID 为 `molis-ai-gateway-margin-v1`，数据源复用 `molis-grafana-logs`（Cloudflare Workers Logpush → Loki，统一 `schema=1` 的 `ai.gateway.usage` 与 `ai.gateway.hold.renewal_limit` 结构化事件）。

## 生成与导入

```sh
node docs/observability/build-ai-gateway-dashboard.mjs
# 仅打印 JSON 不写文件：
node docs/observability/build-ai-gateway-dashboard.mjs --stdout
```

1. 运行脚本生成 `docs/observability/grafana-ai-gateway-dashboard.json`。
2. 在 Grafana 13 的 **Dashboards → New → Import** 导入该 JSON，选择接收 `molis-work-test` / `molis-work-production` 日志的 Loki 数据源。
3. 在顶部变量 `env` 单选 `prod` 或 `test`（本地 `dev` 不导出到 Grafana）。

脚本在写出 JSON 前执行构建期 LogQL 查询校验：所有带 `| schema="1"` 或同类字段过滤的查询必须在前序 `| json` 显式抽取对应标签（含 `ai.gateway.hold.renewal_limit` 的 `schema`），漏抽会直接报错中止；`tests/observability-dashboard-logql.test.mjs` 覆盖生成查询与漏抽反例。

## 财务口径（10% 净毛利、0.6% 手续费）

- `1 元 = 10 积分 = 10^9 最小单位`，`1 积分 = 10^8 最小单位`；`1 micro_cny = 1,000 最小单位`。
- 定价：Flash 命中输入 ¥0.04 / 未命中 ¥2.00 / 输出 ¥8.00 每百万 Token；Pro 命中 ¥0.30 / 未命中 ¥9.00 / 输出 ¥27.00 每百万 Token。
- 目标毛利 `target_margin_bps = 1000`（10%），加价倍率 `markup_bps = 11500`（`k = 1.15`）。
- 模拟支付手续费 **0.6%**：`净收入 = 确认收入 × 0.994`，`净毛利率 = (净收入 − 上游标准成本) / 净收入`。500 元满额（损耗 10 元、手续费 3 元）验收为净收入 497 元、总成本 ≈ 444.78 元、毛利率 10.51% ≥ 10%。
- 看板中的网关口径是**保守估算**（统一高峰标准价）。Billing 自然月（Asia/Shanghai）月账单的 `costSource` 为 `STATEMENT`（所有渠道均已录入实际账单）或 `ESTIMATED_ROLLUP`（存在缺失渠道、暂估），实际口径以 Billing 月账与 Admin 后台为准，不把网关估算与实际账单重复合计。

## 日志事件结构（`ai.gateway.usage`）

每个 `/v1/ai/*` 模型调用写一条结构化日志，绝不包含 `messages`、用户/模型正文、思考内容、工具参数、`Authorization`/`Bearer` Token、`DEEPSEEK_API_KEY`、`MOLIS_INTERNAL_SECRET` 或其它凭据/敏感输入：

```json
{
  "schema": 1,
  "service": "molis-work-ai",
  "env": "test",
  "event": "ai.gateway.usage",
  "request_id": "req_...",
  "attempt_id": "att_...",
  "billing_hold_id": "hold_...",
  "owner_kind": "USER",
  "owner_id": "usr_...",
  "space_kind": "local",
  "task_id": null,
  "prompt_id": "general.chat",
  "logical_model": "molis/deepseek-flash",
  "upstream_model": "deepseek-flash",
  "pricing_version": "v2026.12",
  "status": "succeeded",
  "usage_source": "OFFICIAL",
  "attribution": "USER",
  "prompt_tokens": "20000",
  "cache_hit_tokens": "15000",
  "cache_miss_tokens": "5000",
  "completion_tokens": "1500",
  "estimated_input_tokens": "1200",
  "estimated_output_tokens": "16384",
  "held_credits": "30000000",
  "settled_credits": "25990000",
  "released_credits": "4010000",
  "upstream_cost_micro_cny": "22600",
  "recognized_rev_micro_cny": "25990",
  "gross_profit_micro_cny": "3390",
  "leakage_micro_cny": "0",
  "hold_overrun_micro_cny": "0",
  "abort_risk_micro_cny": "0",
  "ttft_ms": 480,
  "duration_ms": 2950
}
```

- 金额与积分单位（全部为无损十进制字符串，不使用 JS Number 浮点）：
  - `held_credits`、`settled_credits`、`released_credits` 使用积分最小单位 `units`（`1 积分 = 10^8 units`）；示例 `settled_credits="25990000"` 即 `0.2599` 积分，最小单位守恒 `held_credits="30000000"` = `settled_credits="25990000"` + `released_credits="4010000"`（30,000,000 = 25,990,000 + 4,010,000）。
  - `upstream_cost_micro_cny`、`recognized_rev_micro_cny`、`gross_profit_micro_cny`、`leakage_micro_cny`、`hold_overrun_micro_cny`、`abort_risk_micro_cny` 使用整数微元 `micro_cny`（`1 元 = 1,000,000 micro_cny`，`1 积分 = 100,000 micro_cny`，`1 micro_cny = 1,000 units`）；看板中除以 `1000000` 展示人民币。
  - 上述示例按 Flash v2026.12 价格与 H=15,000、M=5,000、O=1,500 Token 计算：上游成本 `22,600 micro_cny`，确认收入 `22,600 × 1.15 = 25,990 micro_cny` = `25,990,000 units` = `0.2599` 积分，网关毛利 `25,990 − 22,600 = 3,390 micro_cny`；`gross_profit_micro_cny` 为未扣 0.6% 手续费的网关毛利，看板净毛利率另按 `recognized_rev_micro_cny × 0.994 − upstream_cost_micro_cny` 计算。
  - `minor`（人民币分）仅用于 Billing 订单、模拟支付手续费 `fee_minor` 与月账单接口，不出现在网关日志中；日志字段严格区分 `units`、`micro_cny` 与 `minor`，不得混用。
- `usage_source`：`OFFICIAL`（官方完整回执）、`PARTIAL_OFFICIAL`（部分官方字段）、`FALLBACK_ESTIMATE`（已收首包断流，按 UTF-8 字节 `floor(bytes/4)` 保守估算）、`ZERO`（无首包/平台故障/有效零费）。
- `attribution`：`USER`、`PLATFORM_FAULT`、`HOLD_OVERRUN`、`ZERO_COST`。
- `status`：`succeeded`、`cancelled`、`insufficient_credits`、`forbidden`、`upstream_error`、`settle_failed`。
- 续期达 15 分钟（900s）上限另写 `ai.gateway.hold.renewal_limit`（仅请求/尝试/冻结 ID、续期次数与时间，不含正文与凭据）；不强制终止正在生成的已付费请求。

## 核心 LogQL 与面板

看板固定使用 `$env` 环境变量过滤 `service="molis-work-ai"` 的事件：

- **净毛利率（%）**（仅 `status="succeeded"`）：`(recognized_rev_micro_cny × 0.994 − upstream_cost_micro_cny) / (recognized_rev_micro_cny × 0.994) × 100`，目标 10.0%，P0 告警线 9.5%；
- **净收入（CNY）**：`recognized_rev_micro_cny × 0.994 / 1e6`；**模拟手续费（CNY）**：`recognized_rev_micro_cny × 0.006 / 1e6`；
- **上游标准成本（CNY）**：`upstream_cost_micro_cny / 1e6`；
- **超冻差额（CNY）**：`hold_overrun_micro_cny / 1e6`（P1）；
- **平台故障调用**：`attribution="PLATFORM_FAULT"` 计数（P1）；
- **防刷与断流风险**：`abort_risk_micro_cny`、`insufficient_credits`、`forbidden`、`FALLBACK_ESTIMATE` 趋势（P2）；
- **Token 消耗与缓存命中率**：`cache_hit_tokens / prompt_tokens × 100`；
- **坏账率（Leakage Ratio）**：`leakage_micro_cny / upstream_cost_micro_cny × 100`；
- **分模型拆解表**：按 `logical_model` 聚合请求数、Token、`settled_credits`、上游成本、净毛利率、超冻差额、平台故障与余额不足次数；
- **Top 租户 / 用户表**：按 `owner_kind, owner_id` 聚合上游标准成本；
- **续期上限日志**：`event="ai.gateway.hold.renewal_limit"`；
- **异常调用日志**：`status != "succeeded"` 的最近日志（无正文/凭据）。

完整查询表达式由 `build-ai-gateway-dashboard.mjs` 生成，所有面板可按需复制到 Grafana Explore。

## 告警规则（Grafana Alerting，复制查询后固定 `env`）

| 告警 | 级别 | 触发条件 | 排查重点 |
| --- | --- | --- | --- |
| 净毛利率跌破红线 | P0 | 过去 5 分钟（请求 ≥ 50）净毛利率 < 9.5%，或任一分模型过去 1 小时 < 9.0% | 上游调价、`ai_pricing_versions` / v2026.12 定价错误、`FALLBACK_ESTIMATE` 偏低、0.6% 手续费或统计口径错误 |
| 负余额 / 重复扣费 / 冻结卡死 > 15 分钟 | P0 | `settle_failed` ≥ 3；同一 `request_id`/`attempt_id` 出现多笔 `succeeded` 或 `settled_credits` 合计 ≠ Billing `SETTLE`；出现 `ai.gateway.hold.renewal_limit` 或活跃冻结持续 > 900s | Billing 502/503、DO Alarm 漏跑、幂等键冲突、Guard 恢复停滞、超 900s 续期上限 |
| 平台故障突增 | P1 | 10 分钟内 `attribution="PLATFORM_FAULT"` 或 `status="upstream_error"` 占比 > 5%（或窗口 ≥ 20 次） | DeepSeek 上游 429/503/超时、网络中断、断流估算过高 |
| 超冻差额异常 | P1 | 5 分钟内 `hold_overrun_micro_cny > 0` 的调用占比 > 1% 或差额合计 > ¥1 | 保守预估不足、输入输出超预算、报价与冻结不一致 |
| 防刷熔断 | P2 | 5 分钟内 `status="forbidden"` / `insufficient_credits` 激增，或 `abort_risk_micro_cny` 存在的调用 > 10 次 | 连续 3 次异常断流或当日风险 ≥ ¥1.00 被置为 `FORCE_NON_STREAM_AND_CAP_INPUT`，需核对风控状态与解除审计 |

### 告警 1：净毛利率跌破红线（P0，持续 5 分钟且窗口请求 ≥ 50）

```logql
(
  (
    sum(sum_over_time({service="molis-work-ai", env="test"} | json | event="ai.gateway.usage" | status="succeeded" | unwrap recognized_rev_micro_cny [5m])) * 0.994
    - sum(sum_over_time({service="molis-work-ai", env="test"} | json | event="ai.gateway.usage" | status="succeeded" | unwrap upstream_cost_micro_cny [5m]))
  )
  /
  (
    sum(sum_over_time({service="molis-work-ai", env="test"} | json | event="ai.gateway.usage" | status="succeeded" | unwrap recognized_rev_micro_cny [5m])) * 0.994
  )
) * 100 < 9.5
and on() (
  sum(count_over_time({service="molis-work-ai", env="test"} | json | event="ai.gateway.usage" [5m])) >= 50
)
```

### 告警 2：平台故障突增（P1）

```logql
sum(count_over_time({service="molis-work-ai", env="test"} | json | event="ai.gateway.usage" | attribution="PLATFORM_FAULT" [10m]))
/
sum(count_over_time({service="molis-work-ai", env="test"} | json | event="ai.gateway.usage" [10m]))
> 0.05
```

### 告警 3：超冻差额异常（P1）

```logql
sum(count_over_time({service="molis-work-ai", env="test"} | json | event="ai.gateway.usage" | hold_overrun_micro_cny!="0" [5m]))
/
sum(count_over_time({service="molis-work-ai", env="test"} | json | event="ai.gateway.usage" [5m]))
> 0.01
```

### 告警 4：防刷熔断（P2）

```logql
sum(count_over_time({service="molis-work-ai", env="test"} | json | event="ai.gateway.usage" | abort_risk_micro_cny!="0" [5m])) > 10
```

### 告警 5：续期上限 / 冻结卡死（P0）

```logql
sum(count_over_time({service="molis-work-ai", env="test"} | json | event="ai.gateway.hold.renewal_limit" [5m])) > 0
```

## T+1 对账

- `server/src/ai-gateway/reconciliation.mjs` 的 `reconcileDay(env, 'YYYY-MM-DD', options)` 按 UTC 日汇总 `ai_usage_ledger` 写入 `ai_daily_reconciliation`（含 `conservative_margin_bps`、`credits_diff`、可选 `vendor_billed_cost_micro` / `realized_margin_bps`）。
- 每日复用 `molis-billing` 月账单与 DeepSeek 官方实扣账单回填 `vendor_billed_cost_micro`；看板净毛利与 10% 目标为保守估算下限，真实毛利以 Billing 月账 `STATEMENT` 口径和 `realized_margin_bps` 为准。

## `test` 环境上线与联调

见 `docs/observability/test-env-runbook.md`（需人工审批后按顺序执行；Coding Agent 不自动部署或写入远端凭据）。
