# Molis Work × Molis Billing × DeepSeek AI Gateway `test` 环境上线 Runbook

> **范围**：方案 A——云端 `test` 环境端到端真实接入与验收。  
> **红线**：以下为云端变更步骤，需负责人人工审批后按顺序执行；Coding Agent 不擅自执行远端部署、不写入生产凭据、不修改 `auth` / `molis-billing` 仓库代码。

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
- 三仓职责：`auth`（`main`）与 `molis-billing`（`main`）**不改代码**，仅核对绑定、环境变量与部署；全部代码改动在 `molis-work`（`codex/personal-main` 派生的隔离分支）。

## Step 1 — 准备环境密钥

- 确认 `test` 环境共享的 `MOLIS_INTERNAL_SECRET`（32 字节随机值无 padding base64url）。
- 准备测试用平台 `DEEPSEEK_API_KEY`（建议使用 DeepSeek 官方独立子 Key 并设置日预算上限）。
- 本地演练只使用隔离临时 `MOLIS_WORK_HOME`，**严禁读写或列出真实 `~/.molis-work`**。

## Step 2 — 核验 `molis-auth-test`（`auth` `main`）

- 确认 `MOLIS_INTERNAL_SECRET` 已配置。
- 确认 `BILLING` Service Binding 指向 `molis-billing-test / BillingInternal`。
- 确认 `molis-work-staging-app` 应用已注册（与 `apps/sync-worker/wrangler.test.jsonc` 的 `APPLICATION_ID` 一致）。
- 核对 Auth 控制台账单页可访问：`https://auth.test.molis.ai/console` 返回 200（`billingConsoleUrl` 指向该地址）。

## Step 3 — 迁移并部署 `molis-billing-test`（`molis-billing` `main`）

- 对远端 D1 `molis-billing-test`（`30f14079-daa8-4dfb-9bd9-b77bf9804e89`）依次应用 `worker/migrations/0001`–`0003` 及测试套餐种子。
- 部署：`npm run deploy -- --env test`。
- 验收：`curl -i https://billing.test.molis.ai/api/v1/readiness` 返回 `200`。
- 复用既有契约：`entitlements/check`、`credits/balance`、`/internal/v1/credits/{holds,settle,release,consume}`。

## Step 4 — 迁移并部署 `molis-work-test`（`molis-work` 分支）

- 对远端 D1 `molis-work-team-b3-l6qmc7l2`（`5255ee61-06e8-438d-b3ec-5bc9149b39f3`）应用 `0001_sync.sql`–`0005_ai_gateway.sql`（新增 `ai_pricing_versions`、`ai_usage_ledger`、`ai_daily_reconciliation` 及两个 DeepSeek 种子定价）。
- 通过 `wrangler secret put` 为 `molis-work-test` 写入 3 个 Secrets：
  - `AUTH_INTERNAL_SECRET`（= `test` 的 `MOLIS_INTERNAL_SECRET`）
  - `BILLING_INTERNAL_SECRET`（= `test` 的 `MOLIS_INTERNAL_SECRET`）
  - `DEEPSEEK_API_KEY`（DeepSeek 官方测试 Key）
- 确认 `wrangler.test.jsonc` 的 `AI_BILLING_GUARDS` DO 绑定与 `ai-gateway-v1` 迁移已在测试环境生效。
- 构建并部署：

```sh
node apps/sync-worker/build.mjs
cd examples/personal-sync-tools
npx wrangler deploy --cwd ../../apps/sync-worker --config wrangler.test.jsonc
```

## Step 5 — 端到端冒烟验收（8 步闭环）

1. 客户端启动 `pnpm start --env test --desktop`，登录测试账号。
2. 打开 `https://auth.test.molis.ai/console` 购买「个人专业版」并用 `mock-pay` 付款，核对发放 50,000 Credits。
3. 在 **本地空间** 新建项目（Onboarding）→ 验证默认展示「Molis 平台积分」与可用 50,000 Credits → 勾选 `DeepSeek V4.1 Flash` 开始整理 → 验证流式输出正常、未开启云同步。
4. 查 `ai_usage_ledger` 与 Auth 控制台「积分流水」：验证 `settled_credits` 逐笔一致、`gross_profit_micro_cny / recognized_rev_micro_cny >= 5%`。
5. 切到 `DeepSeek V4 Pro` 发起复杂对话，再尝试带图片发送 → 验证本地即拦截（0 扣费）。
6. 在 Auth 控制台开通团队套餐并给成员分配席位 → 切到 **团队空间** 发起对话 → 验证扣 `TENANT` 积分；回收席位后再次发起 → 验证立即报 `403 SEAT_REQUIRED` 且不静默切 BYOK。
7. 用余额不足账号发起托管调用 → 验证弹出 `402` 双按钮卡片（前往管理订阅 / 手动切换为 BYOK），且不偷用本机 BYOK。
8. 打开 Grafana 看板 `molis-ai-gateway-margin-v1` 选择 `env=test`，验证 `ai.gateway.usage` 日志已流入、5% 毛利曲线与分模型表格正常展示。

## 回滚要点

- 若 AI Gateway 异常，可回退 `molis-work-test` Worker 到上一个部署版本；`0005_ai_gateway.sql` 仅新增表，不修改既有同步表。
- BYOK 轨道不受云端影响；平台积分与 BYOK 严格独立，任何错误都不会静默切换。
- Billing 侧在途预扣由 `AIBillingGuard` DO 的 60s Alarm 与 Billing 自身 5 分钟 `hold_timeout` 双重兜底回收。
