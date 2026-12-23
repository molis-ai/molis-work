# Molis Work × Molis Billing × DeepSeek AI Gateway `test` 环境上线 Runbook

> **范围**：方案 A——云端 `test` 环境端到端真实接入与验收。  
> **红线**：以下为云端变更步骤，需负责人人工审批后按顺序执行；Coding Agent 不擅自执行远端部署、不写入生产凭据。本交付实际修改 `molis-billing`、`auth` 与 `molis-work` 三仓代码，按 Billing → Auth → Work 顺序部署；未修改公共 `contracts/unified-account` 的 `PlatformCapability` 枚举及消费方快照。

## 0. 前置检查

```sh
node -v            # 24.15.x
pnpm -v            # 11.9.0
rustc --version    # 1.96.0（含 wasm32-unknown-unknown target）
node apps/sync-worker/build.mjs
cargo test --manifest-path server/Cargo.toml
pnpm test:server
```

- 本地代码与全部验收门禁（施工文档第 8 节）通过后再进入云端步骤。
- 三仓职责与干净隔离环境初始化/部署顺序：`molis-billing`（`main`）在干净隔离 D1 依次执行 `worker/migrations/0001`–`0004` 迁移与测试套餐种子并部署 Worker → `auth`（`main`）部署同源 BFF（`/api/account/platform/billing/*` 管理接口与 `/api/account/billing/*` 用户账单）及账务与毛利后台前端 → `molis-work`（`codex/personal-main` 派生的隔离分支）执行 `0005` 迁移并部署 AI Gateway / DO 与客户端。未修改公共 `contracts/unified-account` 的 `PlatformCapability` 枚举及消费方快照。
- 财务口径固定为 **10% 净毛利目标**（`target_margin_bps=1000`、`markup_bps=11500`）与 **0.6% 模拟支付手续费**（`fee_minor` 按人民币分四舍五入）。

## Step 1 — 准备环境密钥

- 确认 `test` 环境共享的 `MOLIS_INTERNAL_SECRET`（32 字节随机值无 padding base64url）。
- 准备测试用平台 `DEEPSEEK_API_KEY`（建议使用 DeepSeek 官方独立子 Key 并设置日预算上限）。
- 本地演练只使用隔离临时 `MOLIS_WORK_HOME`，**严禁读写或列出真实 `~/.molis-work`**。
- 日志排空约定：网关 `ai.gateway.usage` / `ai.gateway.hold.renewal_limit` 只记录计数、金额、ID 与状态，绝不记录 `messages`、用户/模型正文、思考内容、工具参数、`Authorization`/Bearer、`DEEPSEEK_API_KEY`、`MOLIS_INTERNAL_SECRET` 或其它凭据。

## Step 2 — 迁移并部署 `molis-billing-test`（`molis-billing` `main`）

- 在干净隔离 D1 `molis-billing-test`（`30f14079-daa8-4dfb-9bd9-b77bf9804e89`）依次应用 `worker/migrations/0001`–`0004` 及测试套餐种子（`0004` 含七张 AI 计费表与五分钟增量聚合游标，管理接口位于 `/internal/v1/admin/*`）。
- 核对四档月付套餐积分面值（¥19/¥69/¥199/¥499 → 50/500/1500/4000 积分，即 5,000,000,000 / 50,000,000,000 / 150,000,000,000 / 400,000,000,000 最小单位），`ai_revenue_minor` 为 500/5000/15000/40000 分，年付按 12 期均摊且余数归末期。
- 部署：`npm run deploy -- --env test`。
- 验收：`curl -i https://billing.test.molis.ai/api/v1/readiness` 返回 `200`。
- 复用既有契约：`entitlements/check`、`credits/balance`、`/internal/v1/credits/{holds,holds/:id/renew,settle,adjust-refund,consume}`；金额均为十进制字符串。
- 模拟支付成功后按 0.6% 写入 `fee_minor`（500 元 → 3 元），重复通知不重复入账。

## Step 3 — 部署 `molis-auth-test`（`auth` `main`）

- 按 `auth` 仓库标准构建与部署流程发布 Worker 与前端静态资源，包含本交付新增的管理员同源 BFF（浏览器经 `/api/account/platform/billing/*` 白名单转发至 Billing `/internal/v1/admin/*`）与「账务与毛利」后台（毛利总览、订单与调用、风控与审计三 Tab 及四个抽屉）；管理员权限复用 auth 现有平台管理员授权体系，不新增公共 `PlatformCapability` 枚举。
- 用户账单页面（`/api/account/billing/*`）同步使用新两位小数积分展示精度；已生效订单展示禁用退款按钮及「已生效月份不可退」，服务端继续执行退款资格检查。
- 确认 `MOLIS_INTERNAL_SECRET` 已配置。
- 确认 `BILLING` Service Binding 指向 `molis-billing-test / BillingInternal`。
- 确认 `molis-work-staging-app` 应用已注册（与 `apps/sync-worker/wrangler.test.jsonc` 的 `APPLICATION_ID` 一致）。
- 核对 Auth 控制台账单页可访问：`https://auth.test.molis.ai/console` 返回 200（`billingConsoleUrl` 指向该地址）。

## Step 4 — 迁移并部署 `molis-work-test`（`molis-work` 分支）

- 对远端 D1 `molis-work-team-b3-l6qmc7l2`（`5255ee61-06e8-438d-b3ec-5bc9149b39f3`）应用 `0001_sync.sql`–`0005_ai_gateway.sql`（`0005` 含 `ai_pricing_versions` v2026.12 两模型、`ai_usage_ledger` 复合唯一键与无正文凭证字段、`ai_daily_reconciliation`）。
- 确认 `0005` 种子：`molis/deepseek-flash` 默认输出 16,384 / 上限 32,768；`molis/deepseek-v4-pro` 默认与上限 32,768；`target_margin_bps=1000`、`markup_bps=11500`。
- 通过 `wrangler secret put` 为 `molis-work-test` 写入 3 个 Secrets：
  - `AUTH_INTERNAL_SECRET`（= `test` 的 `MOLIS_INTERNAL_SECRET`）
  - `BILLING_INTERNAL_SECRET`（= `test` 的 `MOLIS_INTERNAL_SECRET`）
  - `DEEPSEEK_API_KEY`（DeepSeek 官方测试 Key）
- 确认 `wrangler.test.jsonc` 的 `AI_BILLING_GUARDS` DO 绑定与 `ai-gateway-v1` 迁移已在测试环境生效；`/v1/ai/status` 返回字符串金额（`availableCredits` / `available_credits` / `monthlyUsedCredits` 等），拒绝数字金额响应。
- 构建并部署：

```sh
node apps/sync-worker/build.mjs
cd examples/personal-sync-tools
npx wrangler deploy --cwd ../../apps/sync-worker --config wrangler.test.jsonc
```

## Step 5 — 端到端冒烟验收（8 步闭环）

1. 客户端启动 `pnpm start --env test --desktop`，登录测试账号。
2. 打开 `https://auth.test.molis.ai/console` 购买「个人专业版」（¥69，6900 分）并用 `mock-pay` 付款，核对发放 500.00 Credits（最小单位 `'50000000000'`，按两位小数展示）及 0.6% 模拟手续费：`6900 × 0.006 = 41.4 → 41 分（0.41 元）`；另以 ¥500 满额样例核对 `50000 × 0.006 = 300 分（3 元）`。
3. 在 **本地空间** 新建项目（Onboarding）→ 验证默认展示「Molis 平台积分」与字符串余额 → 勾选 `DeepSeek V4.1 Flash` 开始整理 → 验证流式输出正常、未开启云同步。
4. 查 `ai_usage_ledger` 与 Auth 控制台「积分流水」：验证 `settled_credits` 逐笔一致、净收入（确认收入 × 0.994，即扣除 0.6% 模拟手续费）扣除上游成本后的净毛利率 ≥ 10.0%，必要时核对 500 元满额样例（确认收入 500 元、手续费 3 元 → 净收入 497 元、总成本 ≈ 444.78 元、毛利率 10.51%）。
5. 切到 `DeepSeek V4 Pro` 发起复杂对话，再尝试带图片发送 → 验证本地即拦截（0 扣费）；用余额不足账号发起托管调用 → 验证弹出 `402` 词典提示（前往管理订阅 / 手动切换为 BYOK），且不偷用本机 BYOK。
6. 在 Auth 控制台开通团队套餐并给成员分配席位 → 切到 **团队空间** 发起对话 → 验证扣 `TENANT` 积分；回收席位后再次发起 → 验证立即报 `403 SEAT_REQUIRED` 且不静默切 BYOK。
7. 触发一次上游 429/503（或在测试环境用 stub）→ 验证托管客户端最多额外重试 2 次、每次新 `requestId`、取消立即停止、BYOK 行为不变；检查低余额降额与已花费中断词典提示。
8. 打开 Grafana 看板 `molis-ai-gateway-margin-v1` 选择 `env=test`，验证 `ai.gateway.usage` 已流入、10% 净毛利曲线（含 0.6% 手续费）、平台故障/超冻差额/防刷 P0/P1/P2 面板和分模型表格正常展示；确认日志不含正文及任何凭据。

## 回滚要点

- 若 AI Gateway 异常，可回退 `molis-work-test` Worker 到上一个部署版本；`0005_ai_gateway.sql` 仅新增表，不修改既有同步表。
- BYOK 轨道不受云端影响；平台积分与 BYOK 严格独立，任何错误都不会静默切换。
- Billing 侧在途预扣由 `AIBillingGuard` DO 的 60s Alarm（60s 续期、900s 上限只告警不强杀）与 Billing 自身 5 分钟 `hold_timeout` 双重兜底回收。
