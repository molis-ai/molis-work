# 七、测试治理、存量工程卫生、跨文档冲突与各类 Docs 收口及中文报告交付规范

本分册完整融合测试治理（测试三不写、隔离夹具、换场景断言、安全测试零重跑）、存量开发要求与仓库卫生规范（`DEVELOPMENT-REQUIREMENTS.md`、`REPOSITORY-HYGIENE.md`、`tooling/gates/README.md`）、**跨文档内容冲突对账与各类 `docs`/`specs`/`skills`/包 `README` 收口（防扩散、防发散）**、分层验证纪律，以及五节中文报告交付标准。

## 1. 治理测试（把测试当生产代码审，测真行为不刷假覆盖率）

- **逐条对账业务决定与断言强度**：重要的业务决定对应哪个测试文件、哪个独立预期、哪条断言？这个决定写错时测试会怎样失败？排查只测「不抛错 / 字段存在 / mock 被调用」、用被测算法算期望、测试与实现两边共享同一个错误默认值、重度 mock 绕过真实 `UnifiedPermissionService` / 生产装配 / SQLite 持久化，以及跑了零例仍报绿的假测试。（注：纯类型转发与直白静态配置无须为凑覆盖率写形式单测。）
- **严查「测试三不写」（`CODE-QUALITY-AND-ANTICORRUPTION.md` §5）**：
  1. **不写锁死任意数值、字面文案或私有 DOM/CSS 的脆测**（浏览器用例统一用 `data-testid` 或 ARIA 语义角色）；
  2. **不写只为非安全机械限流、冷却或伪拦截服务的测试**；
  3. **不写拿源码/文档正则或机械计数自证的测试与门禁**（决定 89 只允许绝对 AST/类型/Manifest 检查，零基线、零计数、零逐文件豁免）。
- **物理隔离与拒绝断言硬门禁**：
  - 插件与模块单测默认复用功能主人已有的测试文件与 `@molis-ai/molis-work-test-kit` 的 `createIsolatedPluginHarness`（零无关内置插件挂载，意外跨插件调用抛 `ISOLATED_HOST_CROSS_PLUGIN_DENIED`），不按批次随手新建碎片测试文件，不无故拉起完整 `local-host` + 20 个内置插件。
  - `F-TEST-03` 机械拒绝断言语法由 Health 5（`scripts/gates/test-assert-matchers.mjs`，见 [`tooling/gates/README.md`](../../../tooling/gates/README.md)）阻断；评审聚焦语义断言侵蚀，严禁削弱、跳过或删除任何 `C-01..C-12` 安全拒绝断言与公开合同断言。
- **真交错、零死等待与「换场景」行为覆盖**：
  - 并发、取消、撤权（含撤权后立即重授权）与崩溃恢复用例必须真的产生异步交错并核对最终持久状态和副作用次数，**不得含 `>= 500ms` 墙钟 `sleep`、会过期的写死日历日期或与慢 CI runner 赛跑的时间窗口**；改动静态或打包检查器时，核对它能抓到声称拦住的写法且不误拒第三方合法写法。
  - 重点核查是否补齐**「换场景」行为测试**：① 外装/创作台插件与自带插件同权生效且免重启；② `ja` 语言 + 负时区（如 `TZ=America/Los_Angeles`）跨午夜本地日期与周首日；③ 超长用户输入一字不丢转 `on-demand` 材料；④ 超过一页且含并列排序值的游标续读与中途撤权；⑤ 模型回复夹杂说明文字或伪装状态文本时，仍只按结构化字段/工具参数取值（决定 90 / `R3`）。
- **CI 集合映射、安全测试零重跑与用例增删改退役准则**：
  - 从运行器与 `.github/workflows/`（`ci.yml`、`full-suite.yml`、`scripts/ci-test-selection.mjs`）核对测试会进入哪个集合（`T0`/`T1`、`test:security`、`test:security:macos`、`test:contracts`、`product-subset`、14 分片 `full-suite`），用 `node scripts/test-inventory.mjs` 列集合、用 `node scripts/check-spec-coverage.mjs` 找验收编号与测试文字的对应。**执行与否、断言强不强，必须分别取证。**
  - 标出漏收、跳过、隔离（`tests/quarantine.json` 须有负责人与未过期到期日）、只在专用环境运行和不稳定的用例；确认 Linux `security-invariants` 已启用 Chrome preflight 与 `--fail-on-all-skipped`（决定 87 `A4-2`），确认**所有被 `S-*.md` 点名或以 `security-invariants-` 开头的安全测试在安全作业、`ci-product-subset` 与 `full-suite` 中均严禁重试（首次失败即计失败，决定 88 `D15`）**，并单独核查 macOS 专用安全与原生测试在日常 PR 跳过时的主干/夜间真实覆盖证据。
  - 具体写明要补、改、合并或退役的用例及文件：**合并用例前必须逐条核对独有断言、平台差异和执行入口**；需求或裁定已变（如决定 69/70/88/90/91）时引用已批准新语义说明应更新的预期；需求仍有效时保留原约束并定位产品回归，给出能区分修复前后的最小行为断言。已获测试维护授权时，在原用例或合适入口落实修改、实跑受影响集合并记录结果。

- **错误分类与恢复的对照测试。** 固定结构化事实，只换诊断原句或界面语言，分类与允许的操作应不变。再用同一句话分别模拟未派发和已提交但丢回执，核对用户能做什么、原稿还在不在、实际写了几次。
- **模型调用的恢复要数真实请求**：测重试、换模型或取消时，经生产入口对本地可控的模型服务，断言实际请求次数、发往哪个服务、带的密钥和最终写入；只断言回执字段存在、或用不经宿主的假客户端，证明不了行为。

### 测试断言侵蚀排查

审 PR、重构瘦身或多提交窗时，须用 `git diff <base>..HEAD -- tests/` 专项排查四类测试侵蚀：无已批准裁定而删测/跳测/扩隔离、将具体结果/错误码/持久状态断言放宽为弱检查、打碎预期后改测试迁就坏行为、用孤立 mock 替代跨层接缝行为用例。每处删减或放宽均须指向明确的已批准变更，或由更强的真实行为断言替代；无法闭环按 P1 检出，涉及 `C-01..C-12` / `S-*` 或丢数据按 P0 检出。

## 2. 构建发布装配、存量开发要求与仓库卫生核对

- **源码、构建产物与发行归档一致性**：
  - 核对源码导出、构建入口、预装包和清单（`scripts/build-builtin-plugins.mjs`）、`pnpm package:npm` / macOS 安装包、发布配置和宿主运行时加载的是不是同一份实现；核对锁文件、发布脚本失败回滚与 CI 实际选中范围。
  - **严查双实例加载分裂（Health 4）**：用 `node scripts/test-imports.mjs --check --chains` 核查是否存在同一测试进程同时从 `src/`（tsx）和 `dist/`（包名）各加载一次同一包导致 `instanceof`、模块缓存与 `AsyncLocalStorage` 分裂。
  - 特别排查开发环境可用而发行物漏带静态资产/原生 Helper/词包、只有测试装配了某项依赖、开发缓存或 `vendor/**/*.tgz` 源归档误打入发行包、脚本依赖某台开发机私有路径或工具等隐患。
- **包 `README.md` 存量开发要求核对（`docs/system/DEVELOPMENT-REQUIREMENTS.md`）**：
  - 每个工作区包的 `README.md` 必须包含 `## Development requirements` 一节（由 `pnpm boundary:check` 校验、`affected-tests.mjs` 读取）及规范行：`- Owns:`（一句话唯一事实/职责）、`- Does not own:`、`- Public entry:`（含 `@molis-ai/molis-work-*` 包名与公开子路径）、`- Depends on:`（与 `package.json` 工作区依赖严格一致）、`- Invariants:`（长期架构/安全不变量，**严禁贴 PR 流水账或单次修复日记，全文控制在 `<= 20 KB`**）、`- Run after a change:`（真实存在的测试路径）、可选 `- Also run for UI changes:`、`- Related handbooks:`（有效相对链接）。
- **仓库卫生规范核对（`docs/system/REPOSITORY-HYGIENE.md`，`113-2` 起由审查把关）**：
  1. **`.impeccable/` 截图与设计记录**：只保留被现行 spec、文档、Skill、测试（`REVIEW_EVIDENCE`）或设计文档 `sidecar`（`.impeccable/design.json`）明确点名的文件（仅被 `archive/` 点名的不算）；测试新截图一律写入被忽略的 `.impeccable/qa/review/`，默认不新入库。
  2. **根目录纯洁性**：根目录不无故新增入口外杂项，不入库 `outputs/` 商业材料或个人会话工具目录（如 `.zcode/`）。
  3. **零原始大采集与零开发机绝对路径**：`docs/` 下不放 `> 64 KiB` 原始采集 JSON；**全仓文档、Skill 与代码中严禁出现带本机用户名的宿主家目录绝对路径**（统一写 `~/.molis-work` 或仓库相对路径，不写形如 macOS `Users/<name>` 或 Linux `home/<name>` 的开发机私有绝对路径）。
  4. **Zero Dead Code 六项连根清零（剥离自测孤岛）**：凡拆除或替换旧机制/旧上限，必须核查是否同步清干净了：① 死实现代码（**排查时必须剥离“仅剩它自己的旧单测还在调用”的废弃路径——此类孤岛按「生产死代码 + 真正在用新入口漏测」双重检出**）、② 适配胶水、③ 废弃开关（零 `if (false)`）、④ 废弃错误码、⑤ 三语死词条、⑥ 退役不变量文档与仅锁旧限制的脆测。
- **可维护性与体量职责边界（反机械拆文件、反空壳包装、反过度碎化）**：
  - 对照 `CODE-QUALITY-AND-ANTICORRUPTION.md` §1 体量与粒度参考线（**均仅作职责审视线索，绝非机械行数锁**）：
    - **上限线索**（与 `scripts/gates/package-inventory.mjs --table` 同步）：生产文件 `>800` 行、类 `>300` 行或 `>25` 方法、函数 `>150` 行时，核查是否混杂多种业务决定；天然内聚的词表、样式表、SQL 定义、静态契约或顺序清晰的单一流程**明确放行、绝不硬拆碎文件**。对真正混杂多种业务决定的上帝函数/巨型类，按单一变化原因指出真实职责拆分边界，并说明一次具体变更原本会迫使哪些无关位置跟着改、或哪个真实错误会被当前结构掩盖。
    - **下限反碎化线索**：内聚子域模块优先落在约 `200–600` 行区间，避免机械切出 `≤80` 行碎片文件（`*-types.ts`、`*-helpers.ts`、`*-constants.ts`、单函数单文件、拆半的 `read-*`/`write-*`）；将无状态或 `1–3` 方法的薄壳类压平为模块函数或并入所属领域类；消除无独立边界的单消费者中转文件与纯 `export *` barrel；跨包抽取仅在出现 `3+` 处真实重复时下沉（浏览器共享导出须标 `/* @__PURE__ */` 保持 tree-shaking）；避免为无独立 `SSOT-MATRIX` 写主人、无公开契约、无进程隔离边界的 `<1,000` 行单消费者代码单拆工作区包。

### 浏览器交付与随包指引

- 入口变化时，从类型检查和打包入口追到页面实际加载的产物。核对依赖顺序、重复装载和按需模块的首次打开、失败与再进入。同环境分别比较冷启动和首次使用的请求数、内联与外链 JS、共享 CSS 字节及可用时间。源码行数不能证明包体变化。纯样式、服务端模板、仍被消费的跨产物全局和有按需收益的拆包均可保留。
- 指出能复现原故障的操作和断言。让旧结果晚到或目标消失，说明接错时哪个最终状态或副作用次数会失败。同步调用链、包职责、调试入口和安全记录的实现与拒绝测试映射。同一事实保留一处正文，其他入口可直接链接。
- 作者用法变化时，按[打包清单](../../../plugins/content/plugin-development/skill-sources.json)核对安装后按名读到的章节，使用同版公开 SDK 重打包外装示例，按影响验证双开、移动、恢复和停启。关键步骤不能只在维护者章节。仅内部重组且公开用法不变，无需改示例代码或把内部细节写进随包章节。

## 3. 跨文档内容冲突对账与各类 Docs 收口（防扩散、防发散）专项核查

自 `113-2`（决定 70）退役 `doc-links`、`doc-citations`、`spec-index`、`backlog-refs`、`doc-indexes` 等机械文档计数门禁后，**跨文档事实一致性与文档防扩散收口完全由源码审查把关**。审查时必须在全部活文档（`PRODUCT.md`、`AGENTS.md`、`docs/design/DESIGN.md`、`docs/`、`specs/`、各包 `README.md`、`skills/`，**排除历史归档区**）之间做交叉对账：

### 3.1 唯一权威裁决链与六类高频内容冲突清查

- **冲突定性与唯一权威链**：发现代码与文档、或两份活文档互相打架时，严禁和稀泥或任由两套说法并存。严格按 `AGENTS.md` / `PRODUCT.md`（产品承诺）-> `docs/SSOT-MATRIX.md` §1「文档各管什么」（全仓唯一分工总表）-> `CODE-QUALITY-AND-ANTICORRUPTION.md` & `SECURITY-INVARIANTS.md` -> `specs/post-anticorruption-roadmap/reference/decisions.md`（核对相关决定，区分本人拍板与排期备注）-> 对应 owner 手册 / `docs/design/DESIGN.md` 裁决，明确标出是**代码实现偏离**、**某份文档过期**，还是**合同尚待用户拍板**。**严禁任何子任务 `spec.md` 私自重定义模块所有权（Module/Service Owner）或架空上位安全/防腐铁律。**
- **六类高频跨文档内容冲突必查项**：
  1. **事实清单、归属与数字分叉**：核查工作区包清单与分层包数（唯一信源 `scripts/workspace-packages.mjs`，文档不手写维护易过期的第二份汇总数）、`packages/contracts` 子路径数、平台产品服务名单、SQLite 表主人与落库路径（`SSOT-MATRIX.md` vs `HOME-DATA.md` vs `ARCHITECTURE.md` vs `docs/modules|horizontal/README.md` vs `table-owners.mjs`）是否完全一致。
  2. **新旧口径并存与成熟度虚标**：对照 `decisions.md` 与 `docs/backlog-removed.md`，核查已下线/已删机制（如退役 Manifest 字段、历史兼容锁与旧路径）是否在某处宣布退役，却在 `PRODUCT.md`、`docs/platform/*.md`、`skills/` 或 `specs/README.md` 仍写成现行能力；核查标为 `slice`、`experimental` 或 `absent` 的包是否被文档、CLI、MCP 或 UI 越级宣称为 `production` 已交付功能（`SSOT-MATRIX.md` §9.4）。
  3. **路线书、批次页与 Spec 状态漂移**：交叉核对 `pnpm roadmap:status`（基线表 `delivery-status.json` + 已合 PR `<!-- delivery -->` 回执）、`batches/*.md`、`specs/README.md` 摘要与各 `specs/<task>/spec.md` 首段状态句——已合入 `main` 的批次/需求不得仍写「未启动 / 实施中」，部分实现的条目必须写清剩余 `BL-*` 去向且合入 PR/SHA 真实准确。
  4. **概念与术语发散**：对照 `docs/system/GLOSSARY.md`「一个概念一个名字、一个定义」，严查旧称回潮或同一业务概念在界面、合同、手册与包 `README` 里各起一套名字。
  5. **开发指引与实现一致。** 平台合同、Manifest、权限、UI 或 Prologue 用法变更时，检查对应的 `docs/platform/` 手册、`skills/` 入口、受影响的示例和创作台提示词。通用设计约定由 `docs/design/DESIGN.md` 维护，设计、插件开发与审查 Skill 指向同一处。SDK 和安装包内的使用方法要能独立执行。
  6. **悬空断链、失效锚点与僵尸 `BL-*` 引用**：主动用 `rg` 核查活文档中的相对链接与 `#锚点` 是否真实存在、是否仍指向已迁入 `specs/archive/` 或 `docs/archive/` 的旧路径，以及是否仍引用已列入墓碑 `docs/backlog-removed.md` 的已删除/已并入 `BL-*` 编号。

### 3.2 各类 Docs 严控收口：防扩散、防发散七条硬规

1. **一事一主，导航页严禁抄正文造副本**：查 `docs/SSOT-MATRIX.md` §1——每项规则、清单或事实**只允许在一份权威 owner 文档维护正文**；`docs/README.md`、`AGENTS.md`、各目录 `README.md` 与包 `README.md` 只做导航链接与一句话边界，**严禁把包清单、CI 护栏表（唯一归 `tooling/gates/README.md`）、`C/L5` 常量表（唯一归 `CODE-QUALITY-AND-ANTICORRUPTION.md` §4）或出站网络表（唯一归 `docs/platform/NETWORK.md`）复制粘贴第二份**。
2. **零散落野文档与临时副件**：仓库根目录、`docs/`、`specs/` 与各包目录内**严禁随手新建 `progress.md`、`notes.md`、`plan-v2.md`、`summary.md`、`todo.md`、`audit-draft.md` 等散落文件**；实现进度与验证证据一律收口在对应 `specs/<task>/spec.md` 内，临时设计稿（如当年 `s22-manifest-protocol-design.md`）一旦定案并入主规范必须立即从树中删除。
3. **包 `README.md` 严禁发散成流水账**：每个工作区包 `README.md` 只写唯一事实边界、公开入口、依赖与长期不变量（`<= 20 KB`），**严禁堆砌单次 PR 修复日记、批次施工流水账或重抄平台通用开发手册**。
4. **`specs/` 根目录动态收口与同族合并**：
   - `specs/` 根目录只放**现行规范**、**真正在做的 spec** 与唯一未完成待办入口 `specs/BACKLOG.md`（正文在 `specs/backlog/` 一项一文件，spec 内不再另记独立未完成清单）；
   - **已完成、已被取代、已作废或仅差本人实物验收的 spec 严禁滞留根目录**——必须按 `specs/README.md` 标准模板补齐开头 `> 归档（YYYY-MM-DD）：判定为**已实现 / 部分实现 / 未实现 / 已被取代 / 已作废**…` 引用块，将未完余项抽入 `BACKLOG.md`，整目录移入 `specs/archive/` 并更新全仓入链；
   - 同一产品方向下的多份关联子需求应合并收口为**「1 份总纲 `spec.md` + 同目录子文档」**（如 `personal-cloud-sync`、`prologue-strategies`、`context-program`），防止同主题 spec 无限裂变发散（确因独立验收前缀暂留同族的，必须在 `specs/README.md`「相关 spec 族」明示关系）。
5. **专题文档目录各守其界、零孤儿文件**：
   - `docs/decisions/`：只存需长期解释「为什么这样做」的独立 ADR，**严禁在此建第二份路线决定表或记实现进度**（路线决定归 `decisions.md`，单任务决策归该 `spec.md`）；
   - `docs/prompts/`：只定义阶段巡检与评审工作流，**严禁夹带独立于现行规范之外的隐藏编码规矩**；
   - `docs/design/`、`docs/reviews/`、`docs/qa/`、`docs/product-operations/`：新增记录必须收口进本目录 `README.md` 索引（零无索引孤儿文件），设计原型与探索稿不得冒充生产 UI 规范（设计判断查 `docs/design/DESIGN.md`，产品行为查任务书与实际调用路径）。
6. **严守单语单源边界，禁止双份文档回潮（决定 74 / 87 `G-11`）**：全部内部开发手册与开发 Skill 均为单源英文，**严禁回退或重新派生中英双份**；仅面向终端用户的公开使用文档（根 `README`、`installation`、`runtime`、`mcp`）按既定双语维护，不私自裂变 `.zh.md`/`.en.md`。
7. **安全收口前置三核与历史归档区免审**：
   - **收口不是粗暴删文丢细节**：建议合并、精简或归档任何文档前，必须写清三件事——① 旧文中的独有约束、例外与原决定出处移到哪份权威文档；② 谁仍在引用旧文及全仓入链如何一次性改完（`git grep` 零遗留）；③ Git 历史证据如何找回。仅在本轮获文档维护授权时才实际执行整理并跑 `pnpm boundary:check` 复核。
   - **归档区直接免审**：`docs/archive/` 与 `specs/archive/` 仅作历史事实留底与旧验收编号前缀占位，**一律免审其正文，绝不翻历史旧账，也绝不要求归档文件反向跟进新架构**。

## 4. 分层验证纪律与按需审计工具（T0 / T1 / T2）

优先利用同一提交已有的有效证据；对会改变结论的疑点，在独立工作树 + 隔离 `MOLIS_WORK_HOME`、临时数据或专用测试浏览器里执行最小定向验证。真实账号、真实模型、真机设备和对外写入严格按本轮已有授权处理：

- **T0（定向快验，2-10s，免抢全局槽）**：`pnpm --filter <pkg> run build` + `node --test <test-file>`。
- **按需专项核验工具（不挡日常 CI，审查对口模块时按需取证）**：
  - 健康、类型与静态门禁：`pnpm health:check`、`pnpm boundary:check`、`pnpm lint:ci`（绝对阻断的 Grit 规则，清单见 `tooling/gates/README.md`）、`pnpm typecheck:tests`（零报错，已并入 `pnpm t1` 与 CI `checks`）、`pnpm lint`（含 `no-empty-catch`/`no-double-cast`/`noFloatingPromises` 提醒）、`pnpm secrets:check`、`node scripts/gates/native-checks.mjs rust|swift|shell|python`；
  - 界面文案与词包：`node scripts/gates/translations.mjs --missing`（缺译、参数不一致、拼出来的编号、没人读的词条都会列出并阻断）、`node scripts/audit-ui-copy.mjs --strict`；
  - 包清单、测试分裂与验收映射：`node scripts/gates/package-inventory.mjs --check`、`node scripts/test-imports.mjs --check --chains`、`node scripts/check-spec-coverage.mjs --strict-refs`（`stale-reference`/`duplicate-id` 分级阻断，完整报告模式不加参数）；
  - 首屏与资源体积：`pnpm page-assets:check`、`node scripts/gates/first-screen.mjs`、`pnpm visual:compare`。
- **T1（整链门禁）**：`pnpm t1`（按 `AGENTS.md`、`PARALLEL-DEVELOPMENT.md` 与决定 85 取本机执行槽）。
- **T2（14 分片全量 `full-suite.yml`）**：**本机严禁跑完整 14 分片 `T2`，日常小 PR 也不强求挂 `full-suite`**；全量结果查对应版本 GitHub CI。
- 如实报出实际命令、结果、跳过项及环境限制；界面体验、模型效果或双设备运行只有相应真实证据才能下结论。

## 5. 交付物规范：独立可读五节中文报告 + 决定 86 小 PR 处置方案

交付一份能脱离对话独立阅读的中文 Markdown 报告（放在用户指定位置；未指定时默认使用本次仓库主检出之外的隔离输出目录，绝不污染工作区，并返回可直接打开的路径/链接），严格按以下五节顺序写：

1. **结论与范围**
   - 给出运行模式（全系统总审 / 指定范围深审）、受检分支与完整 40 位 SHA、工作区未提交状态说明、应审文件通读是否完成、对代码与文档/体验质量的整体判断，以及最影响决定的几项核心事实。
   - 阅读覆盖程度与问题严重度分别写；关键区域仍待读时标为**「阶段报告」**，保留未读范围、原因和精确续审位置。
2. **代码覆盖销账表**
   - 按包或目录列：`范围 | 应审文件数 | 已通读 | 仅检索 | 待读 | 排除及依据 | 关键符号或明细位置`。
   - 每行的 `已通读 + 仅检索 + 待读 == 应审文件数`，全表的应审和排除项能精确对回 Git 文件清单（**正文可按包汇总，明细能查到具体文件**）；另标哪些结论做了隔离运行验证。
3. **审查发现（严格按严厉度四分法单列，绝不把建议和演进混充现行 Bug）**
   - **(A) 已确认的现行缺陷（P0 - P2，必须有源码/文档实锤或复现证据）**：
     - P0（死卡阻断）：`C-01..C-12` 安全漏洞、生产路径绕过 UPS / `permissions?: undefined` 静默裸奔 / 私建平行权限账本、`C-09` 取消或撤权后写盘、丢数据或篡改用户原文（决定 91）。
     - P1（高优修复）：五大主链破窗、内置特权后门、未过「三问准入」的越权拦截/单人 409 CAS/死墙钟强杀、自家文字正则读回或业务词表猜意图（决定 90）、模型纯文本硬解析（`R3`）、吞草稿/吞焦点/报错装空态、多轮迭代引入的已交付功能隐性退化/跨层接缝破坏或未经批准的回归测试断言侵蚀、子 spec 私改模块所有权或手册/开发 Skill 严重失真误导实现。
     - P2（中优收敛）：无依据硬编码与漏标 `R8`、跨插件私造本该平台化的孤岛机制、多余操作弹窗摩擦、白盒脆测、**跨活文档事实/状态冲突、同一规则/清单多处复制扩散、散落野文档与未归档已完成 spec、包 `README.md` 流水账化、悬空断链与僵尸 `BL-*` 引用**。
     - 每项完整给出：**归属门禁规则标签**（对九大一等门禁、`C-01..C-12`/`C-09` 及文档冲突/收口项单独标明）、**优先级**、**触发条件与用户/开发者后果**、**应有行为（或唯一权威口径）vs 实际结果**、**带受检版本的 `文件:行号` 与符号（跨文件重复、分叉或文档冲突必须列出所有已确认位置）**、**根因推导**、**最小修复/收口位置**与**能抓住它的行为测试或核验命令**。同一根因合并叙述。
   - **(B) 路线图待开工批次承接核对与三方需求对账（不计入现行 Bug）**：对照 `pnpm roadmap:status`（基线表 `delivery-status.json` + 已合 PR `<!-- delivery -->` 回执）并链接已有批次、待办或盘点表（如 `specs/BACKLOG.md`、`specs/archive/hardcoding-remediation/inventory.md`、`tooling/gates/platform-plugin-names.json`），核对当前代码是否守住前置契约、还缺什么未覆盖或有无新挖阻碍。阶段总审或多批次叠加复盘时，须做**「代码 ↔ 原始需求书 ↔ 新架构演进」三方互审**，清晰分列「实现遗漏/后续回归（归入 A 类）」「需求书自身盲区导致功能不全」「旧需求书在新架构下可顺势合并/简化/松绑的优化项」与「路线图未开工规划项」，并附[第一分册 §4](01-inventory-and-anticorruption.md#4-横向方案对比逻辑分叉矩阵与冗余套壳收敛抓真分叉忌过度抽象)横向能力分叉矩阵、参数/概念收敛清单与过度防御松绑清单。
   - **(C) 待用户本人裁定的产品/文档口径取舍 & 仍缺证据的疑点**：取舍项给 2-3 个清晰选项与后果；疑点项写明如何通过最小实验证实或排除。
   - **(D) 非阻断优化、架构演进与品味微调备注（P3，可做可放）**：不影响正确性与主链的低成本清理、辅助签名收紧或主观视觉微调建议（交本人实物验收定夺）。
4. **具体处置路线（严守决定 86 单插件 / 单独立功能小 PR 纪律）**
   - 按依赖顺序列出：先修哪些 P0 安全/UPS/`C-09` 与正确性问题 -> 哪些写死/词表/自由文本解析按 `R1-R8` 改为工具化/结构化/运行时配置或补 `R8` 注释 -> 哪些实现应共用平台原语或分层保留 -> 哪些去特权/减步骤改造 -> 哪些脆测应清退及行为测试补齐 -> **哪些跨文档冲突应统一回唯一 owner 文档、哪些散落 docs/已完成 spec 应合并或归档（逐项写清独有信息去向与入链替换清单）、哪些决定应同步进三套开发 Skill**。
   - **严禁开具横扫多插件的大杂烩重构单**：给出实际负责模块、改动边界，按**决定 86「1 个插件 = 1 个独立小 PR / 1 个独立功能 = 1 个独立小 PR」**切分建议，附 **Step 0 四步评估**（拆小边界、Hub 防撞单线 vs 物理并行、是否需 `<200` 行 Wave-0 薄合同解耦、验证档位 `T0/T1` 与验收办法）。
   - **值得保留的优秀设计也明确指出它正在保护的具体约束**，防止后续演进误拆。
5. **验证与未决项**
   - 严格区分五类证据边界：① 源码与活文档交叉推导；② 隔离定向回归（`T0`/`T1`）；③ 受检版本 CI（`T2`/macOS/Security）；④ 真实产物、真机设备或真实模型实测；⑤ 待本人实物验收（决定 12）。
   - 写明未验证项会影响哪项判断；没有发现问题的区域如实写明核过哪些实现与约束。结论边界严格以本次真实读过的代码、文档和取得的证据为准。
