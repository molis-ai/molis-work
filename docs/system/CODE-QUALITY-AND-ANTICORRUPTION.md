# 代码质量与防腐开发规范

状态：现行（对齐 [`AGENTS.md`](../../AGENTS.md)、[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) / [决定 74](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-74) / [决定 84](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-84) / [决定 85](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-85) / [决定 87](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-87) / [决定 88](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-88)）。

本文是 Molis Work 日常编码、重构与 PR 评审的唯一工程质量与防腐标准：将全仓防腐与系统复查中经验证的长期规则沉淀为日常规范。[`docs/prompts/repository-anti-corruption.md`](../prompts/repository-anti-corruption.md) 与 [`docs/prompts/repository-systematic-review.md`](../prompts/repository-systematic-review.md) 只负责阶段性全仓巡检与单轮聚焦 PR 评审流程，不再承载隐藏编码规范。

---

## 1. 规则分层与执行机制

自第 `113-2` 批（决定 70）起，仓库废除对照 merge-base「只许变小」的数值基线门禁，将工程约束清晰分为三层：

| 层级 | 守什么 | 执行方式 |
| --- | --- | --- |
| **第一层：CI 绝对零硬门禁** | 只守 `C-01..C-12` 硬安全底线或防真实不可逆损毁 | 仅看当前工作树，通过或失败，无基线可调 |
| **第二层：受控缩减清单与按需工具** | 少量历史收口清单（只删不加）与本机静态/性能自查 | 清单由护栏精确核对；其余按需工具不挡 CI，开发自查并在 PR 说明 |
| **第三层：防线前移与评审治理** | 架构整洁、体量拆分、不干涉原则、代码风格与文档同步 | 前移至本规范、[`DEVELOPMENT-REQUIREMENTS.md`](DEVELOPMENT-REQUIREMENTS.md)、三套 Skill 与创作台 `Advanced Settings`；PR 单轮聚焦评审 |

### 1.1 CI 绝对零硬门禁与必跑护栏

CI 中能挡合并的三大阻断命令与当前 8 项健康护栏（按[决定 88](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-88) D13，`110`/`111` G1–G5、`56` `N22-G`、`91B-4` 静态 CSS/`confirm()` 门禁按批次页上线并递增护栏条数；详见 [`tooling/gates/README.md`](../../tooling/gates/README.md) 与 [`scripts/gates/README.md`](../../scripts/gates/README.md)）：

1. **密钥扫描**（`pnpm secrets:check`，守 `C-02`）：新增行禁止出现 API Key、令牌、私钥、JWT 或凭据字面量。
2. **包边界与运行隔离**（`pnpm boundary:check`）：依赖方向单向无环、禁止跨包 deep import、全仓仅用 `node:sqlite` 禁 `better-sqlite3`、受限插件禁直接引入 `child_process`/`fs`/`module`、平台源码不 import 插件包、动作合同无运行时循环、插件包完整性自检。
3. **健康检查当前 8 项护栏**（`pnpm health:check`，见 `scripts/check-health-gates.mjs`）：① `security invariants`（`docs/system/security-invariants/` 点名测试存在、CI 真实执行且含 `if:` 条件校验、AST 提取测试标题与代码列符号存在核验［A10］、Rust `#[test]` 与代码路径存在）；② `table owners`（一张表只由建它的包读写，特例仅限 `tooling/gates/table-owners.json`）；③ `plugin names in the platform`（平台源码禁点名插件，`tooling/gates/platform-plugin-names.json` 只许删行降数、绝不加行）；④ `test import splits`（单测试进程绝对零 `src` + `dist` 双加载）；⑤ `refusal assertions`（禁单参及两参数字符串/`undefined` 的 `assert.throws`/`assert.rejects`，`F-TEST-03` D15 ①）；⑥ `plugin registry`（内置插件登记表与生成器输出一致）；⑦ `vendored packages`（`vendor/**/*.tgz` 与 `.sha256`/`.provenance.json` 一致）；⑧ `interface words`（所有声明语种 `t(...)` 键与参数完整匹配）。

配套 CI 阻断检查：`pnpm build` 与启动器严格 `tsc`、`pnpm test:contracts`、`pnpm test:security`（Linux 安全分片含 Chrome 硬预检与 `--fail-on-all-skipped`，按 `test-selection` 选片并 fail-closed）、`tests/ci-product-subset.txt` 高信号产品子集（≤80 文件，fail-closed）、非 TS 零告警原生检查（`node scripts/gates/native-checks.mjs rust|swift|shell|python`），以及 UI 基线测试对设计令牌与动效曲线（`cubic-bezier` 字面量仅限设计系统基线）的断言。

> 历史背景：原 `AGENTS.md` 中列举的退役编译期私有钩子（`pageClient`、`clientUses`、`personalTaskCaptureRoute`、`home_dock_default`、`default_enabled`、`surfaceAliases`、`searchRecordKinds`、`reopenRecord`、`clientAssetSpecifiers`、`settingsClient`、`PLUGIN_OFFERS`、`INTEGRATION_DRIVERS`）与退役门禁均已在第 113 批清零，严禁重新引入。

### 1.2 受控缩减清单与按需本机工具

- **受控缩减清单（只删不加，当前工作树绝对核对）**：仅保留 `tooling/gates/platform-plugin-names.json`（护栏 3）、`APP_IMPORT_ALLOWLIST` / `PLUGIN_MODULE_IMPORT_ALLOWLIST`（`packages/test-kit/src/boundaries.ts`，由 `layer-exception-unused` 双向拒留）与 `tooling/gates/table-owners.json`（双向核对）。
- **已退役的 merge-base 数值棘轮**：`113-2` 已从 CI 移除 `baseline.json`、`limits.json`、Biome 按文件计数、兼容标记计数、合同纯度/宿主导出/Module Repository 导出/typed 能力计数、处理器输入 `as` 计数、`typecheck:tests` 基线、API/动作快照、页面资源/首屏字节阻断、DOM 事件与内核 `K1–K5` 门禁。这些规则**并未取消**，转为下列按需工具与评审标准：
  - `pnpm lint`（Biome 编辑器与本机提醒）
  - `pnpm typecheck:tests`（检查 `tests/` 类型诊断）
  - `pnpm page-assets:check` 与 `node scripts/gates/first-screen.mjs`（对照 `tooling/gates/page-asset-budgets.json` 检查体积与首屏字节）
  - `pnpm visual:compare`（改共用样式或外壳时核对像素）
  - `node scripts/audit-ui-copy.mjs --strict`（多语文案与二元语言分支巡检）
  - `node scripts/check-spec-coverage.mjs` 与 `node scripts/gates/package-inventory.mjs --check`

### 1.3 防线前移与单轮聚焦评审

- 非 `C-01..C-12` 与真实物理/DoS 底线（`L5`）的质量规则，一律前移至开发规范、三套 Skill 与 Plugin Studio `Advanced Settings`（纯软指引，绝不在运行期强杀或拒载）。
- 按决定 85/86，日常 PR 实行**单轮聚焦逐提交评审**，以下六类硬标准可阻断合入：① `C-01..C-12` 安全底线（含任何 `S-*` 或拒绝边界由拒变放须有用户明确出处并单列对照表）；② **运行期限制三问准入**（未通过三问的新拦截/强杀/弹窗/锁一律驳回）；③ **权限单链防嵌套**（严禁在 `UnifiedPermissionService` 外私建平行 `*-authority.ts` / TTL / 二次白名单）；④ **不干涉与平台零特例**（严禁替插件/用户做主、硬编码插件名/私有钩子/业务限额/固定轮询）；⑤ **枢纽文件写锁、Wave 0 冻结合同、跨包边界与零过渡脚手架**（禁向 `contracts` 塞临时布尔/标志或建全局 `Map`/`WeakMap` 过渡胶水）；⑥ **功能闭环、Zero Dead Code 六项清单（实现/胶水/开关/错误码/三语词条/旧不变量与脆测）与脆测防滑坡合规**（详见 [`repository-systematic-review.md`](../prompts/repository-systematic-review.md#pull-request-single-pass-focused-review-decisions-85-86--87)）。风格建议仅作非阻断备注，不打回重跑 CI。

---

## 2. 代码放置、职责边界与防腐红线

### 2.1 单一变化原因与所有权

- **一个文件、一个类只承担一个清晰的变化原因**；每项业务事实在全仓只有一个写主人（见 [`docs/SSOT-MATRIX.md`](../SSOT-MATRIX.md)）。
- **方法留在数据与规则的 owner 包内**，不复制到调用方、页面或聚合路由。
- **跨模块只走公开合同与窄口 Port**，依赖方向严格单向无环，严禁 deep import 他包内部实现（详见 [`PACKAGE-BOUNDARIES.md`](PACKAGE-BOUNDARIES.md) §1–§2）。
- **并发请求去重（in-flight dedupe）安全铁律**：多调用方复用同一在途 Promise 前，**必须先同步完成当前调用方的权限、范围、撤权与 `AbortSignal` 核验**；底层取消采用引用计数（仅当所有等待者都取消时才中止底层操作），严禁单方取消连坐同伴或将有权限者的结果泄漏给无权限/已撤权的第二调用方（`C-09`/`C-11`）。
- **内核两半隔离**：`packages/kernel` 核心不导入、不转出情境排序（`contextual.ts` 走子入口 `@molis-ai/molis-work-kernel/contextual`）；情境排序保持纯函数，不做 I/O、不持有模块级可变状态、不点名插件或能力 ID。

### 2.2 各层职责禁区

| 层 / 位置 | 允许做什么 | 绝对禁止（防腐红线） |
| --- | --- | --- |
| **App 与组合根**（`apps/*`） | 装配、协议适配、进程生命周期与本机 I/O | 写业务规则、直接读写业务数据库、新增未登记的 App 间依赖 |
| **工作台与前端 UI**（`apps/workbench`、插件界面） | 呈现、交互、发起动作、响应 `onRefresh` | 承担领域状态转换、私自做权限裁决、用未登记 DOM `CustomEvent` 跨模块通信（须同 PR 登记于 `packages/contracts/src/platform/dom-events.ts`） |
| **Store / Repository** | 本主人的单库读写、事务与幂等保证 | 发网络请求、调模型、做产品策略决策、跨主人直查 SQL、跨库同提交；Module 公开入口不新增 `*Repository` / `*Store` 导出 |
| **平台产品服务**（`horizontal/*`） | 持有跨插件策略与本服务机制记录，向主人现读对象事实 | 拥有或改写 Module / 插件的业务事实、替业务对象决定领域状态 |
| **插件**（`plugins/*`） | 拥有自身业务事实与 UI，按 Opt-In Manifest 接入平台 | 重复造平台已有机制（动作目录、权限、主线、验收、搜索、记忆、终端底层等）、导入他插件实现或 Store、依赖 `packages/storage` 或私有 UI 包（`design-system` / `ui-host`） |
| **公共合同**（`packages/contracts`） | 公开类型、Schema 与无副作用小函数（显式子路径导出） | 依赖实现包/数据库/网络、承载运行时状态机、用根 barrel 重新聚合全部子路径 |
| **公共 SDK**（`packages/plugin-sdk`） | 外部作者与平台共用的稳定 API 与运行时工具 | 依赖 `packages/contracts` 之外的任何工作区私有包 |

### 2.3 反对两种结构极端

- **禁止万能巨类**：严禁用新的全局 `Manager`、`Service`、`Coordinator` 或共享 Store 替代旧大类，避免多个生命周期与写责任混在同一对象。
- **禁止空壳包装与过度切碎**：不为对称、「以后可能复用」或人为降行数创建无实际隔离价值的包装层、纯透传转发层与单用户抽象。一次性逻辑直接留在调用处；**出现三处以上真实重复再评估抽离**；失去第二消费者的抽象列为删除候选。

### 2.4 五大唯一主链（严禁第二套绕路实现）

| 主链 | 唯一实现 | 严禁出现的防腐漂移 |
| --- | --- | --- |
| **权限与授权** | `UnifiedPermissionService` | 在业务包私建平行 `*-authority.ts` / `*-policy.ts` / `*-grants.ts`、私设人工 TTL、环境哈希作废、二次白名单或卸载清权 |
| **插件运行与渲染** | `PartitionPluginHost` → `ExtensionHost`（按 `local_access` 分档隔离，至多 4 进程，A9 追认）→ 按需懒加载 `srcdoc` iframe | 按来源/官方标识分叉运行逻辑、恢复运行期签名/信任分级/插件版本号、绕过独立分区库（`WAL + synchronous=NORMAL` + 懒打开） |
| **模型与 Agent 执行** | `horizontal/agent-host`（唯一依赖 `@prologue/sdk` 的包） | 业务包直连模型供应商、另起执行循环、绕过统一提示词登记、在非平台单点处硬编码 `reply_language` |
| **能力与动作调用** | `ActionService` + `/api/internal/action-service` | 页面/CLI/MCP/工作流/Agent 走私有捷径绕过同一动作目录、新增 typed 能力定义或注册口、不同入口出现不一致权限或错误语义 |
| **刷新与状态推送** | 精准作用域 `invalidate(target)` → 单条 leader-elected 复用 SSE → 前端 `onRefresh` | 外壳硬编码固定 `setInterval` 轮询、无差别全局广播、`location.reload()` 或平台猜测陈旧 TTL |

端到端环节与调用编号（`call_id`）口径见 [`CALL-CHAINS.md`](CALL-CHAINS.md)。

---

## 3. 单元体量、宿主瘦身与拆分原则

### 3.1 评审参考线（无 CI 行数锁）

- **体量参考线**（对齐 [`DEVELOPMENT-REQUIREMENTS.md`](DEVELOPMENT-REQUIREMENTS.md#写法)）：单个生产源文件 **> 800 行**、类 **> 300 行或 > 25 个方法**、函数 **> 150 行**时，在评审中核查是否混杂了多种职责。
- **合同纯度**：`packages/contracts/src` 保持纯类型、Schema 与极简无副作用辅助函数（原 ≥20 行函数纯度警示在 `113-2` 后转为评审把关）；跨包复用的运行期逻辑迁入 `packages/plugin-sdk` 或对应服务包。

### 3.2 拆分原则

- **只按职责混杂与变化原因拆，不为凑数字机械拆**：能单独命名、单独测试、变化原因不同的职责才拆；不要把连贯的顺序流程拆成满屏一次性的私有转发函数。
- **允许合理保留**：天然内聚或结构化偏长的单元（映射表、文案词表、样式表、静态声明、生成代码）不必硬拆，在 PR 说明留下的理由即可。
- **优先治热点**：优先拆分增长最快、被多个并行泳道反复冲突的热点文件，而非翻修稳定低频代码。

### 3.3 宿主瘦身与出口收窄

- `apps/local-host/src/index.ts` **不新增 `export *`**，明确区分装配端口与消费接口，防止 `apps/local-host` 继续黑洞化。
- 组合根（`apps/local-host`、`apps/workbench`）不吸收新业务逻辑；每新增一个横向服务或业务域，逻辑留在对应包内，宿主只保留最小装配文件。
- 枢纽文件（[`PARALLEL-DEVELOPMENT.md`](PARALLEL-DEVELOPMENT.md#2-hub-files-strict-ownership-lock) §2）实行写锁，仅在专门的合同或底座 PR 改动，并行业务与插件泳道严禁顺手夹带。

---

## 4. 扩展性、零兼容与零死代码防腐

### 4.1 能力一次注册与平台-插件彻底解耦

- **能力注册一次**：所有对外能力经共同动作目录（`ActionDefinition`）注册一次，UI、Agent、工作流与 MCP 共享同一执行与授权路径；可信身份一律来自 `ActionCallContext`，不从输入读取；等待模型或外部服务的动作声明 `scheduling: "concurrent"`，返回后先过 `beforeEffect()` 守住 `C-09` 取消/撤权止写（**不以单人 CAS 阻断本机保存**；单机并发编辑走三方合并/并排保留，仅 `C-12` 云端同步与受保护本人决定核精确版本）。
- **新内置插件唯一装配路**：在自己包的 `src/registration.ts` 声明 `registration` 并在 `package.json` 写 `"molis-work"` 块，运行 `node scripts/generate-plugin-registry.mjs` 生成登记表，不手改宿主或工作台名单（详见 [`EXTENSION-POINTS.md`](EXTENSION-POINTS.md) 与 [`skills/molis-plugin-dev/host.md`](../../skills/molis-plugin-dev/host.md)）。
- **平台零插件硬编码与 Opt-In Manifest**：在全部 `S01..S22` 多插件聚合与协作场景中，平台只提供统一协议与基础设施原语；插件通过可序列化 Manifest 按需（Opt-In）接入，未声明即零参与、零唤醒、零副作用。平台源码严禁点名具体插件或新增仅服务少数内置插件的编译期私有钩子。

### 4.2 不干涉原则、主权归属与三问准入

- **刷新与业务限额主权归插件，禁机械熔断**：平台只守 `C-01..C-12` 硬安全底线与真实物理/DoS 安全底线（`L5-01..L5-16`，其中 `L5-15` 仅保留观测库 64 MiB 磁盘容量与 90 天滚动清理，无每日条数硬顶），不强加业务大小、条数、长度、载荷、速率或固定轮询周期上限，不静默截断业务数据；分页、流式与 `BlobHandle` 原语由平台提供，具体策略由插件声明与控制。**不对命令或插件查询设机械业务墙钟/内存强杀**（仅宿主同步等插件回答保留 30s `L5` 防主线程死锁；保留随时手动停止与久跑提醒）；重复调用与连续失败不自动中止 Run，将客观次数写入模型上下文并提示用户可一键停；流中途断线自动重试默认上限 2 次（可配）；存盘可回看产物不占 512 MiB 运行时内存共用池。
- **词表不做业务判断（[决定 90](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-90)）**：关键词表与自然语言正则只守安全底线和必要兜底，业务与使用流程交给模型或结构化字段，细则见 [§4.6](#46-词表类逻辑只守安全底线与必要兜底决定-90)。
- **运行期限制三问准入**：任何 PR 新增运行期拦截、超时强杀、确认弹窗、只读锁、拒存/拒装或前置条件，必须同时满足三条，否则驳回（用户逐条裁决的交互视同已过三问，完整口径与例外见 §4.4）：① 直接守卫 `C-01..C-12` 或防不可逆外部损毁；② 无法前移至开发规范、Skill 或创作台 `Advanced Settings`；③ 无法用「默认宽松放行 + 即时生效 + 一键撤销/温和提醒」替代（[`AGENTS.md`](../../AGENTS.md)）。
- **唯一 UUID、去版本号与 `asset:edit:<kind>:<id>`**：插件以唯一 `plugin_uuid` 识别并允许同名（助理发现返回全部候选交 AI 判断，`official` 不影响排序），升级视作安装新插件（按需可选 `supersedes` 轻迁移）；Skill、Character、Memory 与判断规则取消多版本发布与草稿/发布双态锁，保存即生效，修改权统一交由 `UnifiedPermissionService` 的 `asset:edit:<kind>:<id>` 控制（判断规则另守：持有管理许可的插件可新建/修改/停用，但删除仅限本人界面操作，正在使用的规则改成未填完时拒存）。
- **两处并发编辑默认合并/两版都留**：整份写回类编辑禁止单人版本号硬拒：数据表按格合并（同格本人优先），问卷/演示/文档段落/笔记按基线三方合并，恰改同一条目/同一行时保留本人版并紧邻附加另一版、用结构化字段记三语「另一处的修改」（不拼进标题/正文）；页面可带 `read_version` 供服务端算三方合并基线，AI/外部工具不强制带版本，绝不因 409 拒存本机编辑或丢弃付费 AI 成果。

### 4.3 开发前阶段零兼容与 Zero Dead Code

- **开发前阶段原地演进（阶段一）**：1.0.0 对外发布前零存量用户、零数据迁移、零历史格式读时兼容、零开发金样（详见 [`CONTRACT-CHANGES.md`](CONTRACT-CHANGES.md#3-阶段一现在不留兼容期) §3）。改合同或库结构直接原地更新现行 v1 基线与全部仓内消费者，不在源码中新增 `legacy`、`compat`、`@deprecated`、`backfill` 或 `ALTER TABLE` 补列；旧开发 Home 直接清空重建，仅守最小 `C-12` 底线（单 Home 独占写锁、`CREATE TABLE IF NOT EXISTS` 与多端云同步冲突出口）。
- **公开合同变化透明**：改 `packages/contracts` 子路径、`packages/plugin-sdk` 或包的 `./contract` 时，在 PR「公开合同与 API 影响」写清对调用方的影响；Wave 0 冻结合同在并行波期间只经增量可选字段演进，不中途改名或删除。
- **Zero Dead Code**：凡拆除或放宽限制、旧实现、旧开关或旧合同，必须在同一 PR 内连根删除对应实现、适配胶水、废弃配置开关（严禁留 `if (false)` 或默认关闭旧分支）、废弃错误码、多语死词条、已推翻的不变量文档与锁死旧限制的测试。

### 4.4 用户逐条裁决的长期口径与明确例外

下列经用户逐条拍板的规则与交互视同已通过三问准入，作为现行长期口径执行（原文出处见 [`specs/slimming-and-unified-permissions/spec.md` §5.9](../../specs/slimming-and-unified-permissions/spec.md#ruling-28)）：

| 条目 / 出处 | 现行长期口径或例外 |
| --- | --- |
| **`#117` & `A2`（`C-09` 三条封闭例外）** | 取消/撤权/停用后零业务写盘，全仓仅限 `S-35`（跨分区移动被拒回退）、`S-95`（共用 OAuth 刷新写回）、`S-18`（起步被拒回写当次任务板格状态与原因码）三条封闭例外；`S-52` 与 `S-account-refresh` 按 `A2` 收紧为严格零写，不增第 4 条（[口径二十八补充](../../specs/slimming-and-unified-permissions/spec.md#ruling-28-supplement)）。 |
| **`#90` & `D6`（本机保存不阻断）** | 仅「授予权限」与「验收决定」核精确版本；其余本机并发保存一律成功（可合并则三方合并，不可合并则两版都留 + 一键撤销），等待模型/外部服务后先过 `beforeEffect()` 守 `C-09`（[口径二十八 D6](../../specs/slimming-and-unified-permissions/spec.md#ruling-28)）。 |
| **`#38` & `D5`（关联仓库凭据文件）** | 关联项目目录内的真实 `.env`、私钥与 `~/.ssh` 对 AI、工作流、插件与外部 MCP 一律以 `C-03` 拒绝；本人亲手打开照常（[口径二十八 D5](../../specs/slimming-and-unified-permissions/spec.md#ruling-28)）。 |
| **`#122` & `D4`（个人空间未勾选对 AI 例外）** | 个人空间跨空间勾选未开时，助理、工作流与外部 MCP 工具仍可按既有权限读个人空间资产，只拦插件调用方（[口径二十八 D4](../../specs/slimming-and-unified-permissions/spec.md#ruling-28)）。 |
| **`#127` & `D17`（页面插件框区无上限）** | 页面不设插件框区数量上限、只挂可见框区，并移除 `KEPT_PANE_FRAMES` 不回收隐藏插件框（[口径二十八 D17](../../specs/slimming-and-unified-permissions/spec.md#ruling-28)）。 |
| **`#129`（生效中判断规则例外）** | 普遍不拒存未完成草稿，但**已生效的判断规则**改成未填完时仍拒存；持管理许可的插件可新建/修改/停用，删除仅限本人界面（[§5.9 #129](../../specs/slimming-and-unified-permissions/spec.md)）。 |
| **决定 84 ⑧（密钥与服务地址绑定）** | 仅本人亲手修改服务地址放行；AI 或插件修改已绑定密钥的服务地址一律拒绝（守 `C-02`，[§5.9 决定 84 ⑧](../../specs/slimming-and-unified-permissions/spec.md)）。 |
| **在途请求去重（§2.1）** | 复用同一在途 Promise 前须先同步核验当前调用方权限、范围、撤权与 `AbortSignal`，底层取消采用引用计数（守 `C-09`/`C-11`）。 |
| **`A6` / `perm-07`（定时任务与已入队通知）** | 定时任务到期运行复核执行者权限；已入队的通知按现状照常投递，不因中途权限变动回溯拦截（[口径二十八补充 A6](../../specs/slimming-and-unified-permissions/spec.md#ruling-28-supplement)）。 |

### 4.5 平台常量 ↔ C/L5 依据登记表（A7）

按[决定 88](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-88) D8 与补充裁定 `A7`：平台禁止保留或新增非 `C-01..C-12` / 非 `L5-01..L5-16` 的业务上限（墙钟强杀、任意条数/字数/载荷/频率顶一律删除或下放给插件）。全仓允许留在平台的保护性硬常量仅限下表（新增必须先登记依据并通过三问准入）：

| 依据 | 精确位置 / 范围 | 常量或硬保护 | 物理 / 安全依据 |
| --- | --- | --- | --- |
| **`C-01..C-12`** | 各安全边界（见 [`SECURITY-INVARIANTS.md`](SECURITY-INVARIANTS.md)） | 回环/Origin/CSRF、密钥脱敏与隔离、`realpath`/`O_NOFOLLOW`/禁区路径、SSRF 阻断、CSP/`srcdoc`/XSS 清洗、`shell: false`、桌面禁区与急停、外部写单链、取消零写、扩展进程隔离（至多 4 档 `A9`）、权限求交、单 Home 写锁 | 12 条不可退让硬安全底线 |
| **`L5-01`** | `apps/local-host/src/material-documents-parser.ts` | `MAX_COMPRESSION_RATIO = 200` | 压缩炸弹内存/磁盘防爆 |
| **`L5-02`** | `apps/local-host/src/material-office-worker.ts`、`material-documents-parser.ts`、`bundled-packages.ts`、`plugin-page-install-http.ts`、`plugin-trust-http.ts`、`action-gateway-http.ts`、`apps/workbench/src/scripts/client/initialization.ts`（修复路）、`packages/contracts/src/platform/plugin-agent.ts`（`SKILL_LIMITS.{packageBytes,fileBytes,filesPerPackage}`） | Office 64 MiB / 5,000 条目；文档导入归档累计 20 MiB；插件/内容包统一 64 MiB（单文件 8 MiB、4,000 文件） | 不可信归档解压与包安装缓冲有界（安装、随包与修复共用 `SKILL_LIMITS.packageBytes`；包以 base64 放在 JSON 请求体里，经 HTTP 安装时框住它的是 64 MiB 请求体上限，解码后实际约 48 MiB 以内） |
| **`L5-03`** | `apps/local-host/src/plugin-builder/build-dependencies.ts` | `zlib.gunzipSync` `maxOutputLength` | 恶意 `.tgz` gunzip 炸弹防爆 |
| **`L5-04`** | `apps/local-host/src/sandbox-package.ts` | `MAX_MANIFEST_PATTERN_CHARS = 256`、`MAX_REGEX_REPEAT_COUNT = 100` | 清单正则 ReDoS 防冻结宿主 |
| **`L5-05`** | `packages/plugin-sdk/src/oauth-pattern.ts` | `MAX_OAUTH_PATTERN_LENGTH = 256`、`SETTING_VALUE = 1024` | OAuth 正则 ReDoS 与 URL 注入防护 |
| **`L5-06`** | `packages/plugin-sdk/src/sync-document-state.ts` | `depth > 100`、`count > 1_000_000` | 深层嵌套 JSON 防 V8 栈溢出 |
| **`L5-07`** | `packages/contracts/src/platform/ui-files.ts` | `UI_FILE_LIMITS.depth = 12` | 令牌递归深度防栈溢出 |
| **`L5-08`** | `packages/plugin-sdk/src/text-diff.ts` | `DIFF_STEP_BUDGET = 200_000` | LCS 最坏复杂度护栏（仍返回完整 diff） |
| **`L5-09`** | `packages/contracts/src/modules/workspace-artifacts.ts`、`packages/contracts/src/platform/plugin-agent.ts`（`SKILL_LIMITS.skillIdChars`） | `FILE_PATH_MAX_SEGMENTS = 64`、`FILE_SEGMENT_MAX_LENGTH = 255`、`skillIdChars = 64` | POSIX `NAME_MAX` 与路径深度物理限制 |
| **`L5-10`** | `packages/contracts/src/modules/projects.ts` | `folderPath maxLength: 4096` | POSIX `PATH_MAX` 内核物理限制 |
| **`L5-11`** | `apps/local-host/src/plugin-owner-files.ts` | `bufferConstants.MAX_LENGTH` | Node 单块 `Buffer` 物理上限（超出走流式） |
| **`L5-12`** | `horizontal/scheduler/src/due-registry.ts` | `MAX_TIMER_MS = 2 ** 31 - 1` | JS `setTimeout` 32 位有符号整数防溢出 |
| **`L5-13`** | `packages/storage/src/sqlite.ts` | `PRAGMA busy_timeout = 5000` | SQLite 并发锁等待窗口 |
| **`L5-14`** | `apps/local-host/src/web-http.ts`、`plugin-owner-files-paths.ts` | `mutationKeys <= 4096` 幂等环表 + `O_NOFOLLOW`/令牌长/DNS 64 KiB | 宿主有界环表与安全解析护栏 |
| **`L5-15`** | `horizontal/observation/src/report.ts`、`writer.ts` | 64 MiB 磁盘容量 + 90 天滚动清理（无每日条数顶） | 共享观测库磁盘防爆 |
| **`L5-16`** | `apps/local-host/src/native-plugin-http.ts` 及同步 JSON 路由 | 本地同步缓冲 JSON 请求体 256 KiB | 宿主派发前整包缓冲内存护栏 |

下列常量不属于 `C-*` / `L5-*`，依据是外部预算或主人自有的有界缓冲，照实登记；它们都以结构化错误明确拒绝，从不静默截断：

| 依据 | 精确位置 / 范围 | 常量或硬保护 | 依据说明 |
| --- | --- | --- | --- |
| **外部预算：模型上下文（平台选定）** | `packages/contracts/src/platform/plugin-agent.ts`（`SKILL_LIMITS.bodyChars` = `MAX_SKILL_BODY_CHARS`）、`horizontal/agent-host/src/adapters/prologue-node-port.ts` | Skill 正文 20,000 字（UTF-16 单位） | Agent Host 交给 Prologue `config.skill.maxBodyChars` 的单轮整段注入预算；数值由平台选定（Prologue 自身默认 100,000，App 可设），不是 `L5`。保存、导入超出时按字段拒绝 |
| **外部预算：模型上下文（置物架自有）** | `modules/shelf/src/surface/ai.ts` | 组装后的单次输入 180,000 字；材料正文累计 175,000 字 | 单次模型调用的输入容量；超出抛 `shelf.too_large`，请人减少选择或先提取 |
| **外部预算：模型多模态（置物架自有）** | `modules/shelf/src/surface/ai.ts`（`MAX_IMAGES`） | 单次 50 张图片 | 单次模型请求可附图片数的预算，按主流多模态接口的单请求图片上限选定（平台选值）；超出抛 `shelf.too_large` |
| **内存缓冲（置物架自有）** | `modules/shelf/src/surface/ai.ts`、`admissions.ts`、`job-steps.ts`、`surface/actions.ts`、`surface/browser/admit.ts` | 单份材料 / 文件夹 32 MB；单次 AI 材料合计 128 MB | 材料整块读入宿主内存再交给提取与模型，缓冲有界；超出抛 `shelf.too_large` |
| **请求体上限 + 有界环表（置物架自有）** | `modules/shelf/src/surface/routes.ts`（`WRITE_BYTES = 3_000_000`）、`surface/actions.ts`（`clipboard.add` 文字 ≤ 2,000,000 字）、`clipboard-store.ts`（`CLIPBOARD_LIMIT = 10`） | 单条剪贴板不另设上限 | 单条由路由请求体 3,000,000 字节与动作 schema 框住（超出 413 / 输入无效，明确拒绝），历史只留最近 10 条环表 |

### 4.6 词表类逻辑：只守安全底线与必要兜底（决定 90）

**什么算词表类逻辑**：凭一串词、自然语言正则或某句话的开头/包含来走分支。例如关键词数组、`/保存|记住|saved/`、`startsWith("用户跳过：")`、拿界面文案或报错原文认状态、约定用户或模型写某个词（「无」「none」）再去识别。纯格式解析不算：ISO 日期、错误码（`MODEL_*`、`ECONNREFUSED`）、HTTP 状态码、路径、MIME、ID 形状。

**只许三种用途，每处在代码旁用一行注释写明属于哪种**：

1. **守 `C-01..C-12`**：命中只能让系统更严（多问一次、拒绝、不看），不能据此放行；注释写明守的是哪条（如 `C-07`、`C-08`）。能补结构化信号（系统控件类型、应用 ID、动作声明的 `effect`）就一起用，词表只作为补充。
2. **必要兜底**：第三方服务或运行时只给文字、不给结构化码时做归类。先读状态码、错误码、类别，文字最后读；兜底结果只能落到更保守或更通用的提示，不能驱动业务决定；注释写明兜的是哪个来源。宿主或插件自己写出的文字不属于兜底。
3. **单向否决**：只会让系统少做、绝不会让它多做的判断（如本人说「别记」时这一轮不学记忆）。同时要把同一意思告诉模型，词表只是最后一道保险。

**其余一律不准，按下表改**：

| 场景 | 不要 | 改成 |
| --- | --- | --- |
| 意图、内容、匹配、语言理解（该不该学记忆、回复是否声称做了没做的事、Skill 是否适合项目、日期说法） | 关键词表或正则猜 | 交给模型，模型给结构化输出（枚举、列表、JSON）；确定性计算（推算日期、计数、比较）仍归代码 |
| 自家写出的文字（步骤备注、停止原因、续轮标记、拼进提示词的标题、界面文案） | 写一句话，回头再用正则或 `startsWith` 认回来当状态 | 写的时候就存结构化字段（事件、错误码、类别、作者字段、每轮记录），读的人只读字段，文字只给人看 |
| 人在界面上的选择 | 识别输入框里的「无」「none」「0」 | 明确的控件（勾选框、下拉、开关） |
| 模型输出里的「没有」 | 约定写「无」再清洗 | 用结构表达：`[]`、`null`、`false` |
| 读别人写的文字找作者或来源 | 看备注是不是以「用户」开头 | 读记录里的作者字段（如步骤回报的 `by.kind`） |

```ts
// BAD：拿宿主自己写的中文认状态；模型在回报里写同样的开头就能冒充本人
if (report.note.startsWith("用户核对完成：")) unknownOutcome = false;

// GOOD：本人的决定在写入时就存成结构化记录，回报上的 decision 只由宿主标注
if (report.decision === "confirm-done") unknownOutcome = false;

// GOOD（守 C-07，只会让系统更严）：应用名像密码管理器或银行时助理不看不动；精确的应用 ID 另有名单
// 词表：守 C-07；命中只会不看不动，从不据此放行
const FORBIDDEN_NAME = /password|密码|keychain|钥匙串|\bbank\b|银行|wallet|钱包/iu;
```

**评审与测试**：

- 新增或保留的词表，在 PR「开工前检查 › 防腐与代码质量」逐处列出属于哪种用途；没有写「无」。违反本节归入单轮聚焦评审第 ④ 类硬阻断（不干涉原则，[批次执行手册第六节](../../specs/post-anticorruption-roadmap/reference/batch-runbook.md)）。
- 测行为，不测词表：断言结构化字段驱动结果，并加一条「写得像但不是」的反例（如持有步骤的模型写「用户跳过：」不算跳过）。不写锁死词表条目或文案的脆测（三不写）。
- 不加扫描源码正则的机械门禁（三不写第 ③ 条）：靠本节、三套 Skill、PR 清单与评审把关。
- 改到存量代码时按童子军法则顺手处理同一文件里的业务词表；处理不了的在 PR「没做 / 待定」里写明位置。

### 4.7 不改、不截用户输入（决定 91）

**人敲进来的文字，存的、发出去的、当成「你说的」显示的，都是原样。** 范围包括对话与任务、执行中补充的话、记忆、笔记与页面、标题与名称、评论与审查意见、表单回答、搜索词、本人写的提示词与 Skill，以及页面代本人转交的选区与文字。

- **不截**：不用 `slice` / `cutHead` / `cutWithEllipsis` / `cutCharacters` / 只取第一行去缩短要存、要发、要当原话显示的输入；输入框不用 `maxlength` 悄悄截掉粘贴的内容。
- **不改写**：不剥前缀（如「记住：」）、不删 Markdown 符号、不压空白、不改大小写、不换行尾、不用摘要替换原文。唯一允许的是去掉首尾看不见的空白，中间的换行与空格一律不动。
- **太长时**：存储不设业务字数上限；发给模型放不下，就把全文作为材料交给模型按需读取（`text_materials` 的 `on-demand` 投递），一字不丢。只有真会拖垮本机的物理上限（`L5`）才拒绝，并说明原因，绝不截一段继续。
- **派生字段另起，原文不动**：要标题时由 AI 另起一个标注为自动标题、可改的标题，不拿原话截一段当标题；要结构（如 RSS 地址规范化、频道 ID）时原样保存输入，另存解析结果。
- **显示**：列表与预览为排版可以显示得短，但存的、发的都是全文，且点开能看全文；凡标成「你说：」「原话」的地方必须是全文，或明确带「展开」。
- **安全例外**：只为守 `C-01..C-12` 才改发出去的副本（如发给模型或导出时把密钥换成占位、把项目说明作为数据转义），原文照存，并在代码旁注明守哪条。

评审归入单轮聚焦评审第 ④ 类（不替用户做主）；PR「开工前检查」逐处列出本 PR 碰到的输入处理。测试断言存的、发的与原文一致，并加一条超长输入不丢字的用例。
---

## 5. 类型、静态质量与测试防腐

### 5.1 TypeScript、动作契约与多语纪律

- **严格编译基线**：所有工作区包继承根 [`tsconfig.base.json`](../../tsconfig.base.json)（`strict: true`、`noUnusedLocals: true`、`noUnusedParameters: true`、`noEmitOnError: true`），生产代码零错误通过构建与类型检查。
- **动作输入与错误契约**：动作处理器输入优先使用 `InferActionInput<typeof schema>` 推导（`packages/contracts` 手写公开接口以 `inputSchemaFor` 证同形），不再新增处理器输入 `as` 强转；业务失败抛结构化 `ActionError(code, kind, details)`，错误码经 `defineErrorCodes` 声明并以所在包主人名作前缀，在出口按当前语言转译；插件拒绝文案键统一经单一白名单 `pluginMayNameTextKey(key, textPrefix)` 放行（只允许插件自有前缀及已登记 `common.error.<kind>` / `common.scene-mismatch.*` / `common.input-mismatch.*`，严禁裸信插件返回的任意 `common.*` 键）。
- **多语与提示词纪律**：界面通过 `apps/workbench/resources/languages.json` 并行支持 `zh`/`en`/`ja` 及 N 语种，禁止新增二元 `zh`/`en` 分支、硬编码区域格式或按译文做逻辑判断；面向模型的提示词与工具说明保持稳定英文单份，回复语言由平台单点注入。

### 5.2 Biome 静态质量与原生检查

Biome（[`biome.jsonc`](../../biome.jsonc) 与 `tooling/gates/lint/*.grit`）作为编辑器与本机 `pnpm lint` 提醒（不挡 CI），日常开发须保持新增与修改代码零违规：

| 规则 | 要求 |
| --- | --- |
| `no-empty-catch` | 禁止无语句且无说明注释的空 `catch`；忽略错误必须写明原因，否则正确处理或抛出 |
| `no-double-cast` | 禁止 `x as unknown as T` 双重强转 |
| `suspicious/noExplicitAny` | 禁止显式 `any`，改用 `unknown` 收窄 |
| `nursery/noFloatingPromises` | 禁止未处理的浮动 Promise（必须 `await`、`return`、`.catch`/`.then` 或显式 `void`） |
| `suspicious/noConsole` / `noDebugger` | 禁止遗留调试输出与断点（CLI 与脚本目录由 `overrides` 按需豁免 `noConsole`） |

- **跨包浮动 Promise 提醒**：Biome 跨包按包名导入依赖已构建的 `.d.ts` / `node_modules` 类型解析；检查跨包异步调用须先完成 `pnpm build`，再在工作树根目录运行 `pnpm lint`（[`tooling/gates/README.md`](../../tooling/gates/README.md#static-checks-biome)）。
- **原生与脚本零告警**：改 Rust、Swift、`.sh` 或 `.py` 时，运行 `node scripts/gates/native-checks.mjs <rust|swift|shell|python>`，零告警通过。

### 5.3 测试防腐与卫生规范

- **类型与导入干净**：新增及改动的测试保持 0 TypeScript 错误（按需运行 `pnpm typecheck:tests`）；只经包公开入口或测试端口导入，不插进他包内部 `src/` 或 `dist/`；单测试进程严禁混载同一包的 `src` 与 `dist`（护栏 4，可用 `node scripts/test-imports.mjs --write` 修复）。
- **有效拒绝断言**：`assert.throws` / `assert.rejects` 禁止两参数传字符串或 `undefined`（护栏 5，`F-TEST-03`），须给 `RegExp`、错误对象、校验函数或三参数形式；安全不变量测试必须断言拒绝本身并登记在 `docs/system/security-invariants/`。
- **物理隔离防串崩（决定 85）**：新插件与模块单测默认使用 `@molis-ai/molis-work-test-kit` 的 `createIsolatedPluginHarness`（零无关内置插件，`<5 ms` 启动），触及存量插件时按童子军法则迁移其整机重型单测并清重；禁止断言无关插件存在、内置插件总数、精确本地化文案或私有 DOM/CSS 细节。
- **性能与防膨胀**：修 bug 与补断言优先并入对应功能/owner 测试文件，不按单次修复新开碎文件；浏览器测试复用同夹具 Chrome 实例、用 `data-testid` 或 ARIA 角色等待真实就绪条件，**禁止超过 500ms 的硬编码 `sleep`**；不把抓图脚本写进 `*.test.ts`；对应 spec 验收编号写入测试名或注释。
- **测试「三不写」与防滑坡红线**：
  1. 不写锁死任意数值、字面风格/文案细节或内部私有实现的脆弱测试；
  2. 不写服务于非安全机械限流、人工冷却或伪严谨拦截的测试；
  3. 不写用源码或文档字符串正则、机械计数充数的测试。
  - 合理改动触发无关白盒脆测时可当场删改并在 PR 逐条列出理由，但**严禁**借此削弱或删除任何 `C-01..C-12` 安全拒绝或公开合同断言；偶发失败登记于 `tests/quarantine.json`（带 owner 与 ≤30 天到期日）。
- **三档分层验证**：编码期跑 **T0**（单包构建 + 单文件 `node --test`），PR 定稿前跑 1 次 **T1**（`pnpm build` + `node scripts/affected-tests.mjs --run` + `pnpm health:check` + `pnpm boundary:check` + `pnpm secrets:check`），**T2** 全量仅 CI 夜间 `main`、阶段关口与核心引擎换包运行（[`PARALLEL-DEVELOPMENT.md`](PARALLEL-DEVELOPMENT.md#5-builds-tests-and-the-machine-slot) §5–§7）。

---

## 5.4 五大高频架构抉择正面模式（Good vs Bad）

遇到下列五类高频架构抉择时，直接套用正面模式，避免退回旧防御性叠锁：

### (a) 大载荷与长列表：游标分页 / 流式 / `BlobHandle`

```ts
// BAD: 一次性全表扫出并静默截断，或把大文件 base64 塞进 JSON 响应
const rows = db.prepare("SELECT * FROM items").all().slice(0, 500);
return { items: rows, fileBase64: readFileSync(path).toString("base64") };

// GOOD: 游标分页 + 流式/BlobHandle 旁路，展示裁剪全归 CSS
const page = pageByKey(db, { cursor: input.cursor, pageSize: input.page_size });
const blob = await services.files.openReadStream(assetRef, { signal });
return { items: page.items, next_cursor: page.next_cursor, blob_handle: blob.handle };
```

### (b) 跨模块 / 跨插件 / 跨时间授权：唯一 `UnifiedPermissionService` 薄三口

```ts
// BAD: 在定时/后台/工作流模块私建权限快照表、TTL 或二次白名单
const grant = localAuthorityTable.get(pluginId);
if (!grant || Date.now() > grant.expiresAt || !manifest.consumes.includes(target)) {
  throw forbidden();
}

// GOOD: 极薄对接 UnifiedPermissionService 三口（check / recordGrant / onRevoked）
const decision = await permissions.check({ scope, subject, capability, resourcePath });
if (!decision.allowed) throw actionErrorFromDecision(decision);
const off = permissions.onRevoked(subject, () => controller.abort());
try {
  return await runWork(controller.signal);
} finally {
  off();
}
```

### (c) 并发编辑与取消止写：三方合并 / 并排保留 + `beforeEffect()`

```ts
// BAD: 单机保存强行按旧版本号 409 拒存，或丢弃已付费生成的 AI 草稿
if (current.revision !== input.expected_revision) {
  throw actionError("docs.conflict", "conflict"); // 阻断本人保存或丢 AI 稿
}

// GOOD: 先以 beforeEffect() 守 C-09 取消/撤权止写；本机并发按基线三方合并，冲突并排保留
await ctx.beforeEffect(); // 仅拦截已取消/已撤权/已停用（C-09），不以单人 CAS 拒存
const merged = mergeTextOrCells({ base: baseSnapshot, local: current, incoming: input.draft });
// 若同行/同项冲突：保留本人版 + 紧邻附加另一版，并用结构化字段标三语「另一处的修改」
saveDocument(merged);
```

### (d) 新增多插件聚合或协作场景（平台维护者视角）：Opt-In Manifest 零特例

```ts
// BAD: 在工作台或宿主里硬编码具体插件名或 1-of-20 私有注册钩子
if (plugin.id === "io.molis.work.todo" && registration.customQuickCapture) {
  mountTodoQuickCapture();
}

// GOOD: 平台只定义可序列化 Opt-In Manifest 块 + 中性容器，插件按需声明
// 1) 在 packages/contracts 增加可选 Manifest 块并接入 PLUGIN_CONTRIBUTION_POINTS
// 2) 外壳/宿主按运行时目录中所有声明该块的插件（内置/自造/Studio/外装平权）统一渲染
// 3) 同步写入 skills/molis-plugin-dev/ 与 Plugin Studio Advanced Settings 软指引
for (const entry of runtimeDirectory.entriesWithCapability(CONTRIBUTION_ID)) {
  mountNeutralContributionSlot(entry);
}
```

### (e) 模型能力短板：Context Over Control（工具契约与客观事实）

```ts
// BAD: 用脆正则拒存用户记忆，或每次出错就往系统提示词叠加一条「绝对禁止」
if (/password|token|secret/i.test(memoryText)) throw refused("looks like secret");
systemPrompt += "\nNEVER call the wrong tool twice!";

// GOOD: 写入门只守硬厂商密钥前缀（C-02），提供 memory.erase 显式工具；
// 工具回执返回结构化真实状态与客观重复次数，交给模型与用户判断
if (matchesHardVendorSecret(memoryText)) throw refused("secret_detected");
// 记忆支持本人对话轮调用 memory.erase 抹除敏感段；
// 重复失败时把客观次数与失败原因写入上下文，绝不自动强杀 Run
```

---

## 6. 规范类文档总地图（单一事实源分工）

每条规则只在唯一权威文档定义，其他文档仅作链接引用，避免多处复制粘贴造成漂移。改动平台架构、权限模型、协议、护栏或协作流程时，须在同一 PR 同步更新对应文档与受影响 Skill。

| 文档 | 唯一负责什么 | 何时读 | 何时同步更新 |
| --- | --- | --- | --- |
| [`AGENTS.md`](../../AGENTS.md) | 仓库最高执行总则、产品定位、硬约束总纲、需先问用户的红线、构建与协作入口 | 任何会话或新成员进入仓库第一步 | 仓库级硬约束、红线审批项或核心研发模式变更时 |
| [`docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md`](CODE-QUALITY-AND-ANTICORRUPTION.md)（本文） | 规则三层执行、代码放置与职责禁区、五大主链防腐、体量拆分、扩展/零兼容/零死代码、静态检查与测试卫生 | 写代码、做重构、清技术债、审 PR 之前 | 永久工程质量规则、护栏分层或测试卫生口径变更时 |
| [`docs/system/PACKAGE-BOUNDARIES.md`](PACKAGE-BOUNDARIES.md) | 分层依赖方向、强制禁止导入、Adapter 放置、CI 分片布局与现行包清单（§7） | 新增/移动代码、改依赖、加包或看 CI 作业时 | 增删包、改分层依赖/白名单或改 CI 分片结构时 |
| [`docs/system/DEVELOPMENT-REQUIREMENTS.md`](DEVELOPMENT-REQUIREMENTS.md) | 各包 README `## 开发要求` 的必填格式、校验门禁与按层通用开发要求 | 新建包或修改某个包 README 与测试清单时 | 包 README 模板、按层要求或 `affected-tests` 选取规则变更时 |
| [`docs/system/CONTRACT-CHANGES.md`](CONTRACT-CHANGES.md) | 合同边界、开发前阶段（阶段一）原地改 v1 零迁移零兼容规则、1.0 阶段二流程与插件作者变更记录 | 修改公开子路径、动作、Manifest、MCP 或库表结构前 | 阶段切换或发生影响插件作者的合同变更时 |
| [`docs/system/SECURITY-INVARIANTS.md`](SECURITY-INVARIANTS.md) | `C-01..C-12` 安全边界总说明、开放项与 `docs/system/security-invariants/` 逐条拒绝台账 | 触碰鉴权、密钥、路径、SSRF、命令、沙箱、权限或取消边界时 | 新增、修改或重命名安全边界代码或其拒绝测试时（必同步） |
| [`docs/system/REPOSITORY-HYGIENE.md`](REPOSITORY-HYGIENE.md) | `.impeccable/` 评审截图与设计记录、根目录条目、`docs/` 禁放原始采集与本机路径、vendored 包记录 | 新增根目录文件、处理评审图、写文档或换 vendor 包时 | 仓库卫生规则或 vendored 包治理流程变化时 |
| [`docs/system/PARALLEL-DEVELOPMENT.md`](PARALLEL-DEVELOPMENT.md) | 研发模式分诊（Mode S/L/P/C）、Wave 0 合同冻结、枢纽写锁、工作树/栈式分支、T0/T1/T2 与 `pnpm dev:efficiency` | 开分支、建工作树、并行开发、排测试或合入 PR 前 | 研发协作、合并队列、分档测试或效率自检规则变更时 |
| [`docs/SSOT-MATRIX.md`](../SSOT-MATRIX.md) | 全仓「文档各管什么」权威分工表、包成熟度四词定义、各包事实 owner 与 CODEOWNERS 归属 | 查某项事实归谁、文档冲突裁决或找评审 owner 时 | 增删包、变更事实 owner、成熟度或归属规则时 |
| [`tooling/gates/README.md`](../../tooling/gates/README.md) | CI 阻断护栏（`pnpm health:check` 8 项 + `secrets:check` + `boundary:check`）、CI 作业表、数据文件说明、按需工具清单、Biome 规则与退役门禁 | 护栏红了、想跑按需检查或了解 CI 拦什么时 | 新增、修改或退役任何护栏、CI 作业或数据文件时（需先问用户） |
| [`scripts/gates/README.md`](../../scripts/gates/README.md) | 护栏与按需工具脚本的模块入口、扫描边界、拒绝语义、对应测试与新增护栏开发步骤 | 调试或修改护栏脚本与自测时 | 修改 `scripts/gates/` 实现或入口脚本时 |
| [`docs/prompts/README.md`](../prompts/README.md)（含 [`repository-anti-corruption.md`](../prompts/repository-anti-corruption.md)、[`repository-systematic-review.md`](../prompts/repository-systematic-review.md)） | 全仓防腐巡检、系统复查与 PR 单轮聚焦评审的执行流程提示词（不承载独立编码规范） | 发起阶段性全仓巡检或执行 PR 评审时 | `AGENTS.md`、本文或决定 70/74/85 评审口径变化时 |
| 三套开发 Skill：[`molis-plugin-dev`](../../skills/molis-plugin-dev/SKILL.md)、[`molis-design-ui`](../../skills/molis-design-ui/SKILL.md)、[`molis-prologue-ai`](../../skills/molis-prologue-ai/SKILL.md) | 面向开发者、Coding Agent 与 Plugin Studio 的一线执行手册与软指引（插件、UI/文案、Prologue AI） | 写插件、改界面/样式/文案、接模型/提示词/Agent 时 | 对应平台协议、Manifest、设计令牌、AI 接口或软指引变更时 |

> 架构与事实参考（按需查阅，非流程规范）：[`ARCHITECTURE.md`](ARCHITECTURE.md)（分层与部署）、[`CALL-CHAINS.md`](CALL-CHAINS.md)（端到端调用链）、[`EXTENSION-POINTS.md`](EXTENSION-POINTS.md)（扩展点清单）、[`GLOSSARY.md`](GLOSSARY.md)（唯一术语表）、[`HOME-DATA.md`](HOME-DATA.md)（Home 库与文件归属）、[`DESIGN.md`](../../DESIGN.md)（界面视觉总规范）。
