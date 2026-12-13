# 一、受检代码盘点、逐包通读法、四项防腐硬原则与硬编码全量排查

本分册完整融合全系统源码盘点法、逐包分支与跨语言易漏语义阅读法、`CODE-QUALITY-AND-ANTICORRUPTION.md` 四项防腐硬原则（`R1-R8` / `A7`、决定 90 / `R4`、`R3`、决定 91 / `R2'`），以及 `specs/hardcoding-remediation/spec.md` 的 `P1-P10` 平台原语与 `A-H` 八组硬代码专项检查清单。

## 1. 列全受检代码与可续审进度账本

1. **固定版本与隔离工作树**：
   - 用户指定提交或分支则固定到对应提交；默认核实 `origin/main` 并记录完整 40 位 SHA（仅能取得本地引用时说明这一点）。
   - 源码、`文件:行号`、测试与 CI 结果各自注明对应版本；另有未提交改动时单独说明是否纳入。
   - 全程在与受检 SHA 一致的独立工作树中检索和验证（不直接改动主检出目录，不读写或列出真实 `~/.molis-work`）。
2. **全树清单交叉核对**：
   - 用 Git 取得整棵树的跟踪文件，再与 `pnpm-workspace.yaml`、`scripts/workspace-packages.mjs`、各包 `package.json`、Rust `Cargo.toml`（`apps/desktop`、`apps/sync-worker`、`server/src`）、Swift 编译单元（`apps/local-host/native/materials`、`apps/local-host/native/computer`）、构建和发布入口交叉核对：

   ```sh
   REV=$(git rev-parse --verify 'origin/main^{commit}')
   git -c core.quotepath=false ls-tree -r --name-only "$REV"
   ```

   - 工作区之外的目录、没有包登记的代码、长期没有改动的文件都必须查清去向。
3. **全覆盖范围与冷门路径**：
   - 纳入所有项目自有手写生产代码、测试和执行工具：`apps/`、`packages/`、`modules/`、`horizontal/`、`plugins/`、`server/`、`tooling/`、`scripts/`、`tests/`、`examples/`，以及目录外的原生实现、SQL 与基线、Worker、可执行示例、启动脚本、生成器、CI 工作流（`.github/workflows/`）、打包和发布逻辑。
   - 会改变运行行为的 Manifest、工作流、模型提示词、Skill（`skills/`、`packages/system-skills/`）、多语言目录、皮肤/字体令牌（`packages/design-system/resources/`）、Biome/Grit 规则（`tooling/gates/lint/`）及门禁配置（`tooling/gates/*.json`）一并通读。
   - **特别检查冷门分支**：只有安装后、只有某个平台（如仅 macOS 或仅 Linux）、只有失败回滚或进程退出时才运行的代码。
4. **生成物与受控外部依赖边界**：
   - 对生成代码（如 `plugin-registry.generated.ts`、`bundled-drafts`）核对生成器、输入、产物及实际消费者。
   - 对外部依赖（含 `vendor/prologue-sdk/`、`intelligence-client`、`search-evidence-layer`）核对锁定版本、来源、`.sha256`、`.provenance.json`（确认 `source.dirty === false` 且为完整 40 位 commit）、`patch-history.json`、本仓修改及接入边界——**特别核查上游 Prologue 内建工具参数、结构化输出协议、会话压缩/交接或长度上限是否与本仓决定漂移**。
   - 纯二进制、媒体和历史归档材料可按类别说明去向；有手写补丁、被运行时加载或仍参与构建的内容按实际作用审查。文件名含 `generated`、`legacy`、`compat`、`backfill`、`fixture` 或位于 `examples/` 的文件，都要先核实真实用途。
5. **分批销账与续审锚点**：
   - 按包或目录分批推进，每个应审文件记录为「已通读」「仅检索」「待读」之一，另列排除项和理由。**跨角色文件只计一次，保留它的不同用途。**
   - 大文件按核心符号或行段记录进度，读完实质实现再记为「已通读」；**每批沿用同一份明细账本，保留精确接着读的位置**。可先读状态写入、公开合同、统一权限与安全边界、原生边界、模型调用点和共用代码，再继续读完其余范围。**只有应审文件全部读完才称完成全系统源码审查。**

## 2. 每个包从定义与手写实现读起

- **包定义、分层边界与公开承诺**：
  - 打开 `package.json`、公开导出（检查是否滥用宽泛 `export *`）和实际实现，用几句话写清它拥有的业务事实或技术资源、对外承诺和允许依赖，对照 `docs/SSOT-MATRIX.md`、`docs/system/PACKAGE-BOUNDARIES.md`、`docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md`、`docs/system/DEVELOPMENT-REQUIREMENTS.md` 与包 `README.md`。
  - **核查分层「谁可以知道什么」（`hardcoding-remediation` §4）**：`packages/contracts` 只含协议词、Manifest 字段、`L5` 数值与回环地址唯一来源（禁含插件名、非 `C-02` 厂商名或 `coding-basics` 等插件命名枚举）；`packages/plugin-sdk` 不碰宿主内部实现与具体插件；`packages/kernel` 核心严禁反向导入情境排序（contextual ranking 须保持纯函数）；`tooling/*`（如 `tooling/design-board`）绝不打入生产载荷；`apps/workbench` 的 `BUILTIN_PLUGIN_CATALOG` 仅可作首屏占位，绝不能当运行时事实。
  - 特别标出实际**写数据、作业务判定、调模型、注册工具/动作、执行外部操作、管理资源生命周期**的符号。区分类型引用（`import type`）与运行时依赖，并抓出通过 DOM/宿主事件名（**页面级 `CustomEvent` 必须在 `packages/contracts/src/platform/dom-events.ts` 同 PR 登记**）、共享表、缓存键、全局 `Map`/`WeakMap`、注册表、提示词与环境变量形成的隐式依赖。
- **逐分支推导失效反例**：
  - 对有分支的决定写清输入、允许的前置状态、分支结果、错误和可见副作用；**简单的声明、转发和适配可按其职责合并说明**。
  - 重点看默认分支、提前返回、异常处理、异步 `await` 后继续执行、事务提交前后与 `finally` 清理。**给每条重要约束举一个会使它失效的具体输入或执行顺序，再找本来应该挡住它的代码。**
  - 继续核查各模块自己承诺的**组合约束**：例如分页与权限过滤同时存在时，读清两者的先后顺序、跨空过滤页续读和计数口径；一个旧请求晚于新请求返回时，读清提交前复核（`beforeEffect`）与撤销语义如何配合。
- **各语言易漏语义核查（定位到具体语句，结合 Biome/Grit 与 `native-checks`）**：
  - **TypeScript**：Promise 是否被等待或处理（特别警惕跨包调用因缺构建后 `.d.ts` 逃过单包 `nursery/noFloatingPromises` 的盲区）；是否存在无注释空 `catch`（`no-empty-catch.grit`）、双重强转 `x as unknown as T`（`no-double-cast.grit`）、手写 `any`（`noExplicitAny`）、生产代码遗留 `console.*`/`debugger`；动作收什么是否只写在 schema 里——处理器入参用 `InferActionInput<typeof schema>` + `bindActionHandler` 而非 `input as X`，存储与路由用到的输入类型也从 schema 读、没有第二份同形接口；合同把字段标成可选（`?`）是否纵容某个写入方漏填必填语义字段。
  - **SQLite（`node:sqlite`）**：空值 `NULL` 参与比较和唯一约束的三值语义、`CHECK` 约束与 `UPDATE ... WHERE` 条件能否表达同一条规则；是否零 `better-sqlite3`、零 `ALTER TABLE` / `ensureSqliteColumn`。
  - **Rust / Swift**：桌面壳、Sync Worker 与 Swift Helper（`materials` / `computer`）跨进程传递错误时保留或剥离了哪些信息，环境变量净化是否严守白名单，是否零警告通过 `cargo clippy -D warnings` 与 `swiftc -typecheck`。
  - **Shell / Node / Python 脚本**：何时退出（缺工具退 `2` 不退 `0`）、输出是否刷盘写完、失败会留下什么残留目录或进程（停进程只按 `pid`，禁 `pkill`/`killall`），是否通过 `shellcheck --severity=warning` 与 `python3 -I` `ast.parse`。
- **可疑死符号与防误报反向取证**：
  - 对怀疑未接入或已废弃的符号，用 `rg` 查定义、引用、合同键和历史名，再核动态注册、字符串动作名、Manifest、事件订阅、条件编译、原生绑定、包导出、生成清单及发布文件。区分「生产可达 / 仅测试或开发可达 / **供外部调用（注意：没有仓内直接 import 的 `plugin-sdk` 或 `contracts` 公开导出也可能服务外部插件作者）** / 确已废弃 / 暂无法判定」。
  - 对可疑漏洞同时查推翻判断的证据（如上游已绑定的分区上下文和已有 `security-invariants-*` 拒绝测试），确认多层配合后再定性。能从源码严格推出的错误写明推导和触发条件；依赖运行环境、时间顺序或数据规模的结论写明实测依据或尚缺证据。

## 3. 四项防腐硬原则与 `hardcoding-remediation` 全量排查

对照 `CODE-QUALITY-AND-ANTICORRUPTION.md` §§4、6-8 与 `specs/hardcoding-remediation/spec.md`（及 `inventory.md`），逐文件核查：

### 门禁 1：无硬编码 - 谁说了算就由谁定（R1 / R2 / R5 / R6 / R7 / R8 + P1/P3-P10）

- **R1 平台不分插件出身（对齐 P1 / P1b，A 组）**：
  - 严查平台直接读 `shippedParts()`、`PLATFORM_PLUGIN_REGISTRATIONS`、`BUILTIN_PLUGIN_*`、`builtinPluginBy*` 决定行为（须统一走 `effectivePluginManifests(partition)` 并监听 `plugin.changed` 事件失效缓存，严禁首次读后缓存到重启！重点核查同步来的项目报第三方插件「未安装」、伙伴插件/页面路由/可达性只看自带插件等问题）。
  - 严查按插件的种类、来源或是否内置区别对待的判断、从目录名推算插件身份或另设路由键（目录、页面、深链、侧栏、设置、看板与资源地址只认 `manifest.plugin_uuid`，界面显示名称）、在提示词/JSON 预设/正则（如 `/coding/`）/合同枚举（如 `coding-basics`）点名具体插件或 UUID，以及向模型透传 `official` 字段。
  - **唯一允许保留的两种自带差异**：① `C-10` 进程内同步绑定（前提是同一能力对所有外装插件均有声明式路径）；② 安装期确认（自带随构建视同已确认，外装在安装时确认一次，确认后本人权限与运行待遇 100% 相同，`Q3`）。新项目默认插件预设（如 Schedule / `Pages + Todo + Jelly`）须放在发行/蓝图配置而非平台源码写死 UUID（`Q5`）。
- **R2 零无依据业务上限、零静默截断、零死墙钟（对齐 P3 / P4，C 组 & `A7` 唯一登记表）**：
  - **对照 `A7` 唯一合法硬保护表逐一验明正身**：平台仅允许保留 `C-01..C-12`、16 项物理/DoS 护栏 **`L5-01..L5-16`**（`L5-01` 压缩比 200；`L5-02` Office/包安装 64 MiB & 单文件 8 MiB & 4000/5000 条目 & 导入归档 20 MiB；`L5-03` gunzip 防爆；`L5-04/05` 清单与 OAuth 正则长 256/重复 100；`L5-06/07` JSON 深度 100/节点 100 万 & UI 令牌递归 12；`L5-08` LCS 步数 20 万仍返完整 diff；`L5-09/10` 路径 64 段/255 字/`PATH_MAX` 4096；`L5-11` Node 单块 Buffer 上限超走流式；`L5-12` 32 位 `MAX_TIMER_MS`；`L5-13` SQLite `busy_timeout = 5000`；`L5-14` `mutationKeys <= 4096` 环表 & DNS 64 KiB；`L5-15` 观测库 64 MiB & 90 天滚动清理［无每日条数顶］；`L5-16` 同步 JSON 请求体 256 KiB、VCS 单次缓冲 8 MiB 超抛 `vcs.output_too_large` 不截断、网页抓取 4 MiB & 5 跳重定向超抛 `material.too_large` 不截断）及 `A7` 明确登记的外部上下文/内存有界缓冲（模型流空闲保护 `assistant.model_idle_minutes` 默认 10 分钟、Skill 正文 2 万字、Sessions 归属建议预算、Shelf 18 万字/50 图/32-128 MB/请求体 3 MB/剪贴板环表 10 条——全部超出时结构化报错拒绝，从不静默截断）。
  - **重点清查 `C` 组典型漏网硬上限与死墙钟**：单次 100 轮运行上限（`Q1` 已定删除，子任务/追问/续做改为设置可调）、MCP 传输与连接器动作固定 30 秒超时、写入检查器 60 秒硬上限、先 `slice`/`LIMIT`（如文件 2000 个、代码引用 50 条、工作视图 30 轮、关系 40 条）再分页导致漏数据、用户配置第 51 条关注规则或动作日志被挤掉、选择器压低插件请求的 `max`、**任务结束汇报重试 5 次后静默放弃（`assistant-task-reports.ts`，应退避或告知本人）**、以及**批准前 diff 硬截 600 行却缺「看完整改动」入口（违 `C-08` 知情批准，`C6`）**。
  - 用量只统计不越权设限，且**缺报记未知（`null`/`unknown`），绝不写 `0`**。给人的列表走 `{ items, next_cursor, omitted? }`；给模型的超长非本人材料走 `agent-host` 统一英文截断标记并附可读回 `<ref>`。
- **R5 一份事实一个主人（对齐 P6 / P7 / P8 / P9，E 组）**：
  - **地址与端口（`P6`）**：清查散落的 `"127.0.0.1:4173"`、同步 `8788`、协作 `4187` 字面量、自写回环正则与 5 份本地域名后缀清单（统一走 `platform/loopback` 的 `isLocalOnlyHostname`/`loopbackOrigin` 与 `homeHostUrl()` 读 Home 实际端口文件）。
  - **材料提取清单（`P7`）**：清查散落十余处的可读文件扩展名与跳过目录副本（统一走 `contracts/services/materials` 查询口）。
  - **集成与外部来源（`P8`）**：清查 Feed 手写 35 服务表、Inbox 抄 Feed 组织来源集合、产物库外部来源白名单、Todo 来源枚举写死 `lingguang`、宿主内置 B 站/小红书抓取与硬编码 UA、工作台连接器 `model-api`/`mcp-bearer` 分组特判（统一由 `integration-declarations` 目录声明 `category` / `document_import` 驱动，站点抓取归 `plugins/official-integrations`）。
  - **外部工具与浏览器（`P9`）**：清查按外部工具名的 `if/switch` 硬分支（统一由 `EXTERNAL_TOOLS` 数据驱动推出），以及桌面 Rust 浏览器检测未从 `BrowserKind` 统一推导。
- **R6 / R7 语言、时区、地区与环境变量动态化（对齐 P5，D / G / H 组）**：
  - 严查 `lang === "zh"` 二元分支、三语内联表写死回落 `zh`（须用 `DEFAULT_WEB_LOCALE`）、硬编码 `Intl.*Format("zh-CN")`（`no-hardcoded-locale-format.grit`）、UTC `toISOString().slice(0, 10)` 冒充本地「今天」（涉及工作记录、Goals、Jelly、Pages、Workflows 等，统一改用 SDK `localDate(tz?)`）、时间示例写死 `+08:00`、写死周一开头（须用 `weekStart(locale)` / `firstDayOfWeek`，`ja` 跟随运行时为周日不写例外 `Q6`）、按地区写死搜索引擎或字幕语言、本地协作续接页无 `t()` 写死 `zh-CN`、工作流模板用中文占位符再剥 `标题：` 前缀。
  - **严查把「未命名文档 / 未命名文件夹 / 未命名演示稿」等翻译文案直接写进数据库（`R4` / `D6`）**：库里必须存空标题或 `untitled: true` 结构化标记，展示期再按当前界面语言 `t()`！
  - **环境变量边界（`R7` / `H` 组）**：`TYPESAFE_API_KEY`、`MINIMAX_API_KEY` 等仅允许在开发与测试档位生效，严禁在生产路径悄悄覆盖本人在界面选择的连接（`HOST_CREDENTIAL_NAMES` 作 `C-02` 子进程净化清单保留并标 `R8`）；Cloudflare Worker 等部署配置缺失档位时必须直接报错（fail-closed），严禁静默回落 `dev`。
- **界面文字归属（决定 97，规范第 9 节）**：谁的话谁说。平台词典的句子写死插件名、拿插件显示名选目标或判权限、出口新增「原句直接给人看」或判断语言的分支，按平台零特例与决定 90 抓；取词编号要让语法树认得出（完整编号或对照表），删了引用要同删各语言词条。[门禁已覆盖的形式](../../../tooling/gates/README.md#interface-words-part-of-guardrail-6)评审不重复。仍要核对跨归属、命名空间或再次导出的包装函数，靠展开或赋值组装的引用，只有同名字符串却没有实际使用的词，以及跨作用域、改过值或经其他包装函数取得的列表分隔符。第三方只提供一种语言、措辞风格不卡。
- **R8 保留项逐处旁注**：凡合法保留项（守 `C-xx`、`L5-xx`、第三方固定格式兜底、单向否决、目录数据、有决定编号的产品预设、`C-10` 进程内绑定）旁边必须有一行注释写明依据；**缺注释的一并检出**。

### 门禁 2：词表与自然语言正则边界（决定 90 / R4）

- 关键词数组、自然语言正则、`startsWith`/`includes` 某句话、拿显示文案/`label`/`error.message` 走分支、约定写「无 / none / 0」再识别清洗，**只许三种用途且每处旁必须有一行注释写明属于哪种**：① **守 `C-01..C-12`**（只严不宽，从不据此放行）；② **第三方无结构化码时的保守兜底**（先读状态码/错误码/类别，文字最后读，只落通用保守提示不驱动业务决定）；③ **单向否决**（只少做不多做，且同步告知模型）。
- **严禁**：① 用词表/正则猜意图、内容、语言（如 `title_language` 按字符猜语种）、日期说法、相关性、该不该记记忆、是否「只说没做」、某 Skill/角色是否适配项目；② **自家写出的文字（步骤备注、停止原因、续轮标记、拼进提示词的标题、报错文字）再用正则或 `startsWith` 读回当状态或作者身份**（写入时必存 `code`/`kind`/`decision`/`stop_category`/`by.kind`）；③ 输入框识别「无/none/0」代控件或让模型写「无」再清洗。

### 门禁 3：工具化供模型调用，而非写死文本格式与手调打分（R3 + P2/P10，B / F 组）

- **单次调用双线结构化（`P2` / `Q7`）**：插件一律传 `output: { schema, name? }`（宿主 `draftText` 同理）、平台模块走 `structured`；由 `agent-host` 按协议能力自动选**原生 `json_schema`（OpenAI 兼容线）**或**唯一必调「提交答案」工具 `toolChoice: "required"`（Anthropic 兼容线）**，仅双线均不可用才回退本地校验（不合 Schema 仍保留已付费原文并标 `json_invalid: true`）。严查剥代码块、扫大括号（`kept-json.ts` / `salvagedList` / `parsedJson`）、取 `firstLine`、按 Markdown 切幻灯片（`slidesFromMarkdown` 仅限本人粘贴导入）。
- **多步 Agent 真工具化**：计划提议（如 `coding.plan.propose`）、步骤进度（如 `step-progress`，禁 `PROGRESS_UPDATE_RE`）、每轮重要性汇报（如 `schedule.round.report`，禁首行 `IMPORTANT: yes/no`）、引用 `cited[]` 与业务动作，必须注册为真实工具，只从工具调用参数取值。
- **统一全文检索与去私有分词/手调权重（`P10` / `F` 组）**：清查**只认拉丁字母+汉字导致日文假名、韩文、带音标拉丁字母切不出词的私有分词函数**（统一复用 `packages/storage` FTS 全文索引）；清查记忆召回、Cognia、连接器摘要与项目推荐里的手调 `KIND_WEIGHT`/`SOURCE_WEIGHT`/`0.85` 合并阈值或按项目名模糊打分（候选走 FTS 或登记目录路径精确匹配，相关性挑选用模型 + 用户可调，`Q4`）；编码符号提取走 `code-intelligence` 语言服务而非手搓正则。

### 门禁 4：本人输入一字不改（决定 91 / R2'）

- 覆盖对话与交办、执行中插话补充、记忆、笔记与页面、标题与名称、评论与验收意见、表单回答、搜索词、本人写的提示词与 Skill、页面代本人转交的选区与文字。
- 核查**存、发、当「原话」显示**三路：输入框禁 `maxlength` 吃粘贴，禁 `slice`/`cut*`/取首行缩短原文，禁剥前缀、删 Markdown 符号、压空白、改大小写、换换行符或用摘要替原文（仅允去首尾不可见空白）；超长整段转 `on-demand` 材料引用（助理知晓原文总长并按需读全文，`Q2`），仅在 `L5` 物理极限明示拒绝；自动标题由 AI 另起独立可改字段；仅守 `C-01..C-12` 时修改外发副本（原文照存并旁注依据）。

### 四项防腐原则的合理放行边界（防矫枉过正误杀）

- **纯协议解析与确定性计算必须留在代码里**：ISO 日期、UUID、MIME、HTTP 状态码、错误码前缀、文件路径解析，以及日期加减推算、拓扑依赖无环校验、精确计数比较、SQLite FTS 索引检索，均属确定性代码职责，绝不盲目推给大模型。
- **健康的默认页大小 ≠ 违规硬上限**：提供合理默认 `page_size`、支持调用方传参覆盖且返回 `next_cursor` 不丢数据，属健康分页设计。
- **正当保留项**：把成品文字渲染为文档块/链接、`writesToolCallAsText` 检测模型误把工具调用敲成正文的兜底检查（带 `R8` 注释）、外部接口固有带类型返回。

## 4. 跨包重复实现与冗余收敛对账（抓真分叉，忌过度抽象）

1. **按业务规则抓全仓同义实现**：从具体判定提取一句规则，用状态枚举、错误码、写入字段、合同键、SQL 条件跨同包不同函数、插件之间及宿主/SDK/界面/CLI/MCP/后台任务/回放/测试夹具横向检索。特别查改名重写、只复制一半分支、判断先后顺序不同，以及**已有公共原语（UPS、`effectivePluginManifests`、`platform/loopback` + `homeHostUrl`、`materials` 提取登记、集成目录、`EXTERNAL_TOOLS`、`packages/storage` FTS、`setHtmlIfChanged`、SDK `localDate`/`firstDayOfWeek`、宿主 `structured`、`molisDropZone`）却另写一套**的情况。
2. **给出最小分叉反例**：列出多端 `路径 + 符号`、各自服务谁、同一边界输入得到什么结果；已分叉给最小反例，结果相同则评估改规则时漏改一处的风险。
3. **明确定主与克制合并**：核心安全/权限/跨处分叉规则必须指定唯一事实主人收口；**未满三处真实重复的轻量局部代码、或职责本就分层互补的两端（如界面预先提示 vs 宿主执行前核权、生成投影 vs 独立测试预期），明确写出每处单独防住的错误并予以保留**，严禁强抽单消费者空壳 Wrapper。同步核对重复存储、未消费字段、死导出、永不抛出的错误码、孤立三语词条、死分支、预 1.0 过期兼容与无效果配置。
