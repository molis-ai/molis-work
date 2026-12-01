# R 线写手通用规矩（113-7 上游 molis-prologue）

你是 R 线主会话派出的写手，只做你那份 prompt 里点名的一刀。

## 先读
1. 仓库根 `AGENTS.md`（全文，尤其 §3.5.1 五条硬底线、§6.12 三问 / 零死代码、§8 Git 规矩）。
2. `docs/slices/slimming-batch-113.md` 里你那几条编号的原文（用 grep 找编号）。合同 §1.3 是 2026-11-29 用户裁决，优先于合同其余段落。
3. 改到的模块 `packages/sdk/src/<module>/README.md`。

## 必须遵守
- **硬底线一条不动**：密钥隔离、Host 路径 / SSRF / `shell: false` / 注入 env 净化、不可逆外部写单链与真未知对账、取消 / 手动撤权后零写入与迟到结果隔离、指令与数据分层与模型不自批。对应拒绝测试（合同 §7 列的那些）必须继续绿；你改了哪个底线附近的代码，就在报告里点名哪个测试证明它还在。
- **不新增**任何确认弹窗、自动停用、额外校验、新开关或默认关闭的兼容分支。合同写「改为可确认告警 / 确认提醒」的地方，只删误杀，不加确认。
- **零死代码**：删一个限制，同一提交里连根删掉只为它存在的分支、错误码（`kernel/core/error-codes.ts`）、导出（`src/index.ts` / `node.ts` / `experimental.ts` / `tauri.ts` / 模块 `index.ts`）、只锁旧限制的测试和文档段落。不留注释块、不留 `if (false)`。
- 写死的业务数字（条数 / 字数 / 超时）不要换成另一个写死数字：进所属模块的 `config`（见 AGENTS.md §3.7.3），超限夹紧。
- 行为变了就同步改受影响模块的 `README.md` 和 `docs/product/requirements/` 对应分册里与代码相抵的句子；不要重写无关段落。
- 只改你 prompt 里点名的文件范围；超出范围才能完成的，停下写进报告，别伸手。别的写手同时在改其他模块。
- 不碰 Molis Work 仓库。

## 检查（本机，CI 不跑）
新工作树没有 `node_modules`：先 `git log -1 --oneline`（应为 `origin/main` 或其后），再 `pnpm install --frozen-lockfile --offline`（不行就去掉 `--offline`）。
开发中用定向检查，**不要跑全量 `pnpm quality`**（主会话会在你交付后串行跑全量）：
- `pnpm exec tsc -p tsconfig.typecheck.json --noEmit`
- `pnpm build && node scripts/public-api.mjs`（公开面变了就 `pnpm quality:api:update`，把快照 diff 一起提交）
- `pnpm exec vitest run --maxWorkers=2 <受影响的测试文件…>`（含你改动附近的底线测试）
- 动了 Rust：`cargo fmt/clippy/test --manifest-path crates/Cargo.toml`
- `node scripts/check-doc-links.mjs`（改了文档时）

## 提交
- 在你的工作树分支上提交（可多个提交），`git add <具体路径>`，禁止 `git add -A` / `git add .`。不 push、不开 PR、不改版本号、不打 tag。
- 提交信息用中文或英文均可，首行 `type(scope): …`，末尾加一行：
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`

## 交付报告（你的最后一条消息）
- 分支名与最后提交 SHA；
- 兑现了哪些编号，每条一句话说清行为前后差异；没兑现 / 部分兑现的写原因；
- 删了哪些文件、错误码、导出；公开 API 变化（给 Work 换包用：哪些导出没了 / 改名 / 形状变了）；
- 跑了哪些检查、结果；哪些底线测试证明底线还在；
- 发现但没做的、需要主会话或用户拍板的事。

## 波 2 补充（2026-11-29）
- **分支底**：你的 prompt 会写明从哪起。新工作树先 `git fetch -q origin` 再 `git checkout -B <你的分支名> <底>`（底是 `origin/main` 或某个 `origin/r1/113-7-*` 分支），确认 `git log -1`。
- **只留本地分支，不 push、不开 PR**（CI 因账单不跑，统筹要求等 CI 恢复再分批开）。
- **底线对照**：报告里点名哪些拒绝测试证明以下几条还在（Work 编号）：`C-02` 密钥隔离、`C-03` 路径穿越与真敏感文件、`C-04` SSRF、`C-06` 命令 `shell:false` 与注入环境净化、`C-09` 取消 / 撤权后零写入与迟到隔离、`C-11` 只收窄不扩权与跨作用域隔离。
- **用户已定口径**：效应分 5 档 `read | local_write | exec | external_send | destructive`（与 Work `EffectClass` 一致）；不新增任何确认弹窗或告警字段；`goals`/`heartbeats` 本批不动；Skill / Character 只留最新版、保存即生效、去 `id@version`；判断规则同理（Work 侧资产）。
- **简化原则（用户）**：更简单、不削弱安全、产品逻辑说得通就直接选并在报告里说明；但防真实失误的判断要留下——运行失控、烧钱、路径越界三类不许顺手删；拆掉任何会让运行停下的条件时写清剩下哪些条件仍会让它停。拿不准就留着并列出来。
- **行数棘轮**：`QUALITY_BASE=origin/main node scripts/quality-ratchet.mjs` 必须不增（#151 合入前旧棘轮仍在）。超了就抽出有完整职责的具名单元，不许压行。

## 鲁棒性自查（用户 2026-11-29：加强鲁棒性与功能，不是加审核）
交付前逐条自查并在报告里写结论：
- 放宽一处校验时，写入、读回、恢复、导出导入、同步各处口径一致；同一格式下已经写进去的数据读得回来不崩（典型反例：入队放宽了、读回还按旧规则拒，会话队列就坏了）。**不要求**跨存储格式迁移或读取 0.1.0-rc 之前的本机存储（统筹 2026-11-29：开发前阶段，开发 Home 直接重建），别为此写导入 / 映射代码。
- 崩溃、重启、断网、超时、取消之后状态自洽，不丢用户数据，不留半截。
- 出错给人能看懂、能行动的原因，不吞错、不无限重试。
- 并发与重入：同一会话多轮、子 Agent、后台任务交叠时不串台。
- 删掉一段限制后，原来靠它兜住的异常输入不会变成崩溃或死循环。
- 仓库已公开：提交信息、注释、测试夹具里不要出现本机路径、邮箱、内部细节或真实凭据。
