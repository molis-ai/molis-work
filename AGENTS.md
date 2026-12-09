# 在这个仓库里工作

Molis Work：本地优先的 **Agent OS**、**人机与团队协作工作台**及**多插件能力基座**。所有业务事实归插件或 Module 单一写主人（`docs/SSOT-MATRIX.md`），Goals 与其他项目插件同等地位，新平台能力不得绑定任何特定插件。详细工程细则与正反例见 [`docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md`](docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md)。

## 一、先问用户的红线与裁决边界

- **以下红线必须先问用户**：触碰正在运行的本机真实 Home（`~/.molis-work`；按指示重建时直接清空重建）、换 `vendor/prologue-sdk/` 或改上游、推送 / 开 PR / 发版 / 改版本号、改门禁或 CI、改变产品语义或推翻已定决定、将安全不变量 `S-*` 或拒绝边界由拒变放。
- **统筹 ≠ 用户**：统筹与子代理无权代用户拍板；引用「用户已拍板」须核到 `decisions.md`/`spec.md` 明确出处，查不到即按未定补问。
- **开发前阶段：零存量、零迁移、零兼容**：1.0.0 发布前无存量用户数据，改合同或库结构直接原地修改现行基线与全部消费者，**严禁**新增历史兼容读取、数据迁移步骤、一次性旧 Home 补丁、开发金样或休眠升级链，也不得向用户提出迁移方案。

## 二、硬安全底线、三问准入与平台核心铁律

- **只守 `C-01..C-12` 12 条硬安全底线（防线左移）**：运行期硬拦截、强杀、前置弹窗与只读锁**只服务于 `C-01..C-12`**（`C-01` 回环/Origin/CSRF、`C-02` 密钥隔离、`C-03` 路径穿越与 `~/.ssh`/真 `.env`、`C-04` SSRF、`C-05` 指令数据分层与 XSS、`C-06` `shell: false` 与环境净化、`C-07` 桌面操控密码框/钥匙串/鉴权窗/真实 PID 自身窗、`C-08` 不可逆外发/真删单链、`C-09` 取消/撤权/停用后零业务写入、`C-10` 按 `local_access` 分档的 `ExtensionHost`（至多 4 进程，A9）+ `srcdoc` + 独立分区库 + 禁 npm lifecycle、`C-11` 权限求交不扩权与跨账号隔离、`C-12` 单 Home 写锁 + `CREATE TABLE IF NOT EXISTS` + 云同步真并发冲突出口）及 `L5` 真实物理/DoS 底线。质量/样式/文案/SQL 规范全面前移至开发手册、三套 Skill 与创作台 `Advanced Settings`。
- **运行期限制三问准入门槛**：任何 PR 新增运行期拦截、超时强杀、确认弹窗、只读锁、拒存/拒装或前置条件，必须同时答过三问，任一不成立即驳回（用户逐条裁决的交互视同已过三问）：① 是否直接守卫 `C-01..C-12` 或防不可逆外部损毁？② 是否无法前移至开发规范、Skill 或创作台 `Advanced Settings`？③ 是否无法用「默认宽松放行 + 即时生效 + 一键撤销/温和提醒」替代？
- **不干涉原则**：平台不审查/改写/截断/强杀健康插件（禁运行期审美/文案/output_schema 拒存）；插件与平台不替用户做判断（不拒存未完成草稿［`#129` 生效中的判断规则改成未完成时除外］、不强迫填原因、不用单人 CAS 阻断本机保存或丢弃付费 AI 成果、不用脆正则猜意图）。**词表只守 `C-01..C-12` 与必要兜底（决定 90）**：模型能判断的意图与匹配交给模型（结构化输出，确定性计算归代码）；自己写出的文字不得再用正则读回当状态，改存结构化字段；保留的词表逐处注明用途（细则见防腐规范 §4.6）。**不改、不截用户输入（决定 91）**：存的、发的、当原话显示的都原样，太长交给模型按需读，标题由 AI 另起（细则见防腐规范 §4.7）。
- **平台–插件彻底解耦（`S01..S22`）**：平台只提供统一协议与原语（`refresh`、精准 `invalidate(target)`、单复用 SSE、游标分页、流式/`BlobHandle`、`C-01..C-12`、`L5`）；禁在平台硬编码插件名、私有钩子、固定轮询、`location.reload()` 或业务大小/条数/速率硬顶与静默截断。业务能力、刷新策略（`manual|event|interval|push`）与限额主权归插件 Opt-In Manifest。
- **插件大一统与零特殊逻辑**：内置、自造、创作台与第三方共享同一 SDK、独立 WAL 分区库（`<partition>/libraries/<plugin_uuid>.db`）、按 `local_access` 分档的 `ExtensionHost`（至多 4 进程）与懒加载 `srcdoc`（仅展示允许 `official` 标签，运行期零来源分支）。去运行期签名、信任分级、插件/Skill/Character 版本号与原地升级机；插件用唯一 UUID、允许同名（AI 发现返全候选，升级 = 新 UUID + 可选 `supersedes`）；Skill/Character/判断规则只留最新版、保存即生效，修改权归 UPS（`asset:edit:<kind>:<id>`）。Plugin Studio = Coding Agent + 软 `Advanced Settings` + `Isolated Test Sandbox`。
- **统一长期权限服务（`UnifiedPermissionService`）**：全仓权限/审批/委托收口至单一 UPS（禁私建 `*-authority.ts`/`*-policy.ts`/`*-grants.ts`/TTL/委托账本）。授权默认长期有效（跨重启/升级/分支/inode 与卸载重装不清理，仅 `once` 或手动撤销失效守 `C-09`）；自然 UI/OS 行为即授权；本机目录两层轻模型（OS 授权可读，项目按目录独立设只读/可读写）；同域已启用能力默认放行 `scope_default`（除 `C-01..C-12` 与跨外部私有账号 Feed 需显式声明，见决定 87）；普通项目隔离，仅**个人空间**在空间配置提供跨空间开关与项目多选。
- **Zero Dead Code & 文档同步**：裁撤限制/旧机制须同 PR 清空死代码、胶水、废开关（禁 `if (false)`）、死错误码、三语死词条、伪安全不变量与锁旧限制的脆测；改架构/权限/协议/门禁须同步更新受影响手册、包 README、评审提示词与三套 Skill（终态重写走英文单份）。

## 三、构建、测试与协作（Step 0 · T0/T1/T2）

- **环境与构建**：锁定 `Node 24.15.x` + `pnpm@11.9.0`，离线安装 `pnpm install --frozen-lockfile --offline`；单包构建 `pnpm --filter <包> run build`。
- **三档分层测试（决定 85）**：① **T0**（编码期 2–10s，免全局槽）：单包 build / `tsc --noEmit` + 单文件 `node --test`；② **T1**（提 PR 前跑 1 次）：`pnpm build` + `node scripts/affected-tests.mjs --run` + `pnpm health:check` + `pnpm boundary:check` + `pnpm secrets:check`（`pnpm t1` 一次跑完，含 `lint:ci`）；③ **T2**（`full-suite` 14 分片）从日常 PR 摘除，仅夜间 `main`、阶段关口（`57`/`76`/`90`）与核心引擎换包在 CI 运行，**本机不跑全量**。改 Rust/Swift/Shell/Python 跑 `node scripts/gates/native-checks.mjs <rust|swift|shell|python>`；推送前先 `git fetch origin main` 再 `pnpm secrets:check`。
- **CI 阻断护栏**：`pnpm secrets:check` + `pnpm boundary:check` + `pnpm health:check`（当前 8 项护栏：`security invariants`、`table owners`、`platform-plugin-names` 只删不加、`test import splits` 零 `src`/`dist` 双加载、`refusal assertions` 禁裸字符串与单参 `F-TEST-03`、`plugin registry`、`vendored packages`、`interface words`；按决定 88 D13 随 `110`/`111`/`56`/`91B-4` 门禁上线递增）+ `pnpm lint:ci`（决定 89 的绝对语法树规则）+ `pnpm test:contracts` + `pnpm test:security`（Linux 含 Chrome 硬预检与 `--fail-on-all-skipped`）。其余 Biome 规则（`pnpm lint`）、`page-assets:check`、`first-screen.mjs`、`visual:compare` 为按需工具不挡 CI。
- **测试卫生与「三不写」**：新插件/模块单测默认用 `@molis-ai/molis-work-test-kit` 的 `createIsolatedPluginHarness`（物理隔离，触及旧测试按童子军法则迁移）；修 bug 并入对应主人测试文件，不按单次修复开碎文件；浏览器复用单 Chrome 实例，禁 `>500ms` 硬编码 `sleep`。**三不写**：① 锁死任意数值/字面文案/私有 DOM 的脆测；② 服务非安全机械限流或伪拦截的测试；③ 源码/文档正则或机械计数自证。合理改动触发脆测当场删改并在 PR 列理由，但**严禁**削弱 `C-01..C-12` 或公开合同断言。
- **【Step 0】每批开工前强制四步评估（Mode S / L / P / C，决定 85/86）**：基于最新 `origin/main` 落字确认 ① **拆小**（1 插件 / 1 独立功能 = 1 小 PR，禁跨插件大杂烩 PR）→ ② **防撞**（正交并行 vs 共享枢纽单主人栈式推进）→ ③ **Wave-0 解耦**（是否先合 `<200` 行薄合同/拆抽屉）→ ④ **模式定级**（`Mode C` 安全/核心换包/CI、`Mode P` ≥3 路并行、`Mode L` 同 Hub 栈式、`Mode S` 单小修 1 短会话）。
- **工作树、槽位与效率自检**：先看 `git worktree list`，用 `pnpm worktree:new <lane>` 开独立工作树，不在主检出改、不覆盖他人改动、停进程只按 `pid` 不用 `pkill`；预览/测试一律用隔离 `MOLIS_WORK_HOME` 或 `pnpm dev`。会话中段 / PR T1 交接跑 `pnpm dev:efficiency --hours 4|24` 自检空转红灯。

---

## 四、关键边界与主链硬规

- **五大唯一主链（禁绕路）**：`UnifiedPermissionService`、`PartitionPluginHost`/`ExtensionHost`/`srcdoc`、`horizontal/agent-host`（唯一 `@prologue/sdk` 消费方）、`ActionService` + `/api/internal/action-service`、leader-elected `/api/events` SSE + `refresh`。
- **合同与职责**：跨模块只走公开合同（插件不 import 他插件）；能力注册一次，新动作输入用 `InferActionInput<typeof schema>`（禁新增处理器输入 `as` 强转），错误码前缀用主人包名；平台产品服务只持策略/机制记录，不拥有业务事实；外部插件作者仅装 `packages/contracts` 与 `packages/plugin-sdk`（SDK 只依赖 contracts）。
- **协作与治理不重造**：可信决定与项目审批归 `horizontal/permissions`；验收要求/证据归 `modules/acceptance`（**验收证据不分档**，如实展示谁报的、跑了什么、结果如何，本人决定经受保护入口核精确版本）；主线/后台总表归 `horizontal/mainline`；外部会话归 `horizontal/sessions`（UPS 单开关 + `@session` 按需脱敏正文）；观测归 `horizontal/observation`（三条写入路，同步登记 `OBSERVATION_COVERAGE_PLAN`）；中央账号 `horizontal/account` 以 Auth 仓为准只读同步；插件 `state_machines` 按需自愿申报，经 `system.state-machines` 只读投影。
- **取消/撤权零写（`C-09`）与并发编辑**：等待模型或外部服务的动作声明 `scheduling: "concurrent"`，返回后先过 `beforeEffect()` 守住取消/撤权止写（**不以单人 CAS 阻断本机保存**；单机并发走三方合并/并排保留，仅 `C-12` 云端多端同步与受保护本人决定核版本）。`C-09` 全仓**仅限三条封闭例外**：`S-35`（跨分区移动被拒回退）、`S-95`（共用 OAuth 刷新写回）、`S-18`（起步被拒仅回写当次任务板格状态与原因码），详见 `docs/system/SECURITY-INVARIANTS.md`。
- **内置插件唯一装配路**：所有目录插件按分区运行（含个人空间 `projects/personal`），在 `src/registration.ts` 声明 `registration` 与 `project_runtime`，由 `apps/local-host/src/project-plugins.ts` 装配（不为新插件改宿主，严禁 `runtime.scope: "home"`）；用 `node scripts/generate-plugin-registry.mjs` 生成登记表，构建期手写接线保持为零。仅插件创作台与置物架经 `HostSurfaceRegistration` 托管于 Home。删除项目唯一服务：`apps/local-host/src/project-deletion-service.ts`。可信身份来自 `ActionCallContext`，密钥只传引用。
- **存储、安全与 vendor**：每资产唯一 UUID、跨库只存引用与当时元信息、零跨库同提交；所有库经 `packages/storage` 走 `node:sqlite`（禁 `better-sqlite3`），共写表登记 `tooling/gates/table-owners.json`；本机地址唯一 SSOT 为 `@molis-ai/molis-work-contracts/platform/loopback`；安全不变量逐条登记 `docs/system/SECURITY-INVARIANTS.md`；`vendor/*.tgz` 必配 `.sha256` 与 `.provenance.json`。
- **界面、三语与提示词**：支持 `zh`/`en`/`ja` 及 N 语种，禁新增二元 `zh/en` 分支与写死区域格式；界面走 `t(...)` / `OwnedTextRef` / 语义变量，业务失败抛结构化 `ActionError` 由出口转译，页面跨模块用 `packages/contracts/src/platform/dom-events.ts` 登记的 `CustomEvent`；给模型的提示词与工具说明固定英文单份，`reply_language` 单点注入；文案遵循五条标尺（`skills/molis-plugin-dev/text-and-appearance.md`）。包归属改 `scripts/package-owners.mjs`（`--write`），成熟度改 `scripts/workspace-packages.mjs`。

## 五、先读哪里

| 要做的 | 唯一权威入口 |
| --- | --- |
| 质量规则、五大主链、Good vs Bad 正反模板与文档总地图 | [`docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md`](docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md) |
| 找文档、查事实 owner、包边界与分层依赖 | `docs/README.md`、`docs/SSOT-MATRIX.md`、`docs/system/PACKAGE-BOUNDARIES.md`、`docs/system/ARCHITECTURE.md` |
| 批次并行、Step 0、枢纽锁、T0/T1/T2 与单轮聚焦评审 | `specs/post-anticorruption-roadmap/reference/batch-runbook.md`、`docs/system/PARALLEL-DEVELOPMENT.md` |
| 开需求、拍板红线、平台能力准入 | `specs/post-anticorruption-roadmap/reference/development-workflow.md` |
| 写/改插件、UI/设计/动效、调模型/Agent/提示词 | `skills/molis-plugin-dev/SKILL.md`、`skills/molis-design-ui/SKILL.md`（+ `DESIGN.md`）、`skills/molis-prologue-ai/SKILL.md` |
| 合同、安全不变量、包 README 写法、术语、本机登录与门禁 | `docs/system/CONTRACT-CHANGES.md`、`SECURITY-INVARIANTS.md`、`DEVELOPMENT-REQUIREMENTS.md`、`GLOSSARY.md`、`docs/cli-and-development.md`、`tooling/gates/README.md`、`PRODUCT.md` |
