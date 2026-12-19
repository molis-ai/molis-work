# 一、受检代码盘点、逐包通读法、四项防腐硬原则与硬编码全量排查

本分册完整融合全系统源码盘点法、逐包分支与跨语言易漏语义阅读法，以及 `CODE-QUALITY-AND-ANTICORRUPTION.md` 四项防腐硬原则（`R1-R8` / `A7`、决定 90 / `R4`、`R3`、决定 91 / `R2'` 与决定 97 界面文字归属）。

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
   - 对外部依赖（含 `vendor/prologue-sdk/`、`search-evidence-layer`）核对锁定版本、来源、`.sha256`、`.provenance.json`（确认 `source.dirty === false` 且为完整 40 位 commit）、`patch-history.json`、本仓修改及接入边界——**特别核查上游 Prologue 内建工具参数、结构化输出协议、会话压缩/交接或长度上限是否与本仓决定漂移**。
   - 纯二进制、媒体和历史归档材料可按类别说明去向；有手写补丁、被运行时加载或仍参与构建的内容按实际作用审查。文件名含 `generated`、`legacy`、`compat`、`backfill`、`fixture` 或位于 `examples/` 的文件，都要先核实真实用途。
5. **分批销账与续审锚点**：
   - 按包或目录分批推进，每个应审文件记录为「已通读」「仅检索」「待读」之一，另列排除项和理由。**跨角色文件只计一次，保留它的不同用途。**
   - 大文件按核心符号或行段记录进度，读完实质实现再记为「已通读」；**每批沿用同一份明细账本，保留精确接着读的位置**。可先读状态写入、公开合同、统一权限与安全边界、原生边界、模型调用点和共用代码，再继续读完其余范围。**只有应审文件全部读完才称完成全系统源码审查。**

## 2. 每个包从定义与手写实现读起

- **包定义、分层边界与公开承诺**：
  - 打开 `package.json`、公开导出（检查是否滥用宽泛 `export *`）和实际实现，用几句话写清它拥有的业务事实或技术资源、对外承诺和允许依赖，对照 `docs/SSOT-MATRIX.md`、`docs/system/PACKAGE-BOUNDARIES.md`、`docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md`、`docs/system/DEVELOPMENT-REQUIREMENTS.md` 与包 `README.md`。
  - **核查分层「谁可以知道什么」（`hardcoding-remediation` §4）**：`packages/contracts` 只含协议词、Manifest 字段、`L5` 数值与回环地址唯一来源（禁含具体插件名、插件命名枚举或非 `C-02` 厂商名）；`packages/plugin-sdk` 不碰宿主内部实现与具体插件；`packages/kernel` 核心严禁反向导入情境排序（contextual ranking 须保持纯函数）；`tooling/*`（如 `tooling/design-board`）绝不打入生产载荷；`apps/workbench` 的 `BUILTIN_PLUGIN_CATALOG` 仅可作首屏占位，绝不能当运行时事实。
  - 特别标出实际**写数据、作业务判定、调模型、注册工具/动作、执行外部操作、管理资源生命周期**的符号。区分类型引用（`import type`）与运行时依赖，并抓出通过 DOM/宿主事件名（**页面级 `CustomEvent` 必须在 `packages/contracts/src/platform/dom-events.ts` 同 PR 登记**）、共享表、缓存键、全局 `Map`/`WeakMap`、注册表、提示词与环境变量形成的隐式依赖。
- **逐分支推导失效反例**：
  - 对有分支的决定写清输入、允许的前置状态、分支结果、错误和可见副作用；**简单的声明、转发和适配可按其职责合并说明**。
  - 重点看默认分支、提前返回、异常处理、异步 `await` 后继续执行、事务提交前后与 `finally` 清理。**给每条重要约束举一个会使它失效的具体输入或执行顺序，再找本来应该挡住它的代码。**
  - 继续核查各模块自己承诺的**组合约束**：例如分页与权限过滤同时存在时，读清两者的先后顺序、跨空过滤页续读和计数口径；一个旧请求晚于新请求返回时，读清提交前复核（`beforeEffect`）与撤销语义如何配合；两份按位置对应的列表（请求项与回答项、句柄与结果）中任一侧先被过滤、去重或分页，再按下标去另一侧取值，就会张冠李戴，核对对齐发生在过滤之前，或每项带着原位置。
- **各语言易漏语义核查（定位到具体语句，结合 Biome/Grit 与 `native-checks`）**：
  - **TypeScript**：Promise 是否被等待或处理（特别警惕跨包调用因缺构建后 `.d.ts` 逃过单包 `nursery/noFloatingPromises` 的盲区）；是否存在无注释空 `catch`（`no-empty-catch.grit`）、双重强转 `x as unknown as T`（`no-double-cast.grit`）、手写 `any`（`noExplicitAny`）、生产代码遗留 `console.*`/`debugger`；动作收什么是否只写在 schema 里——处理器入参用 `InferActionInput<typeof schema>` + `bindActionHandler` 而非 `input as X`（静态检查看不见存储层另写的同形接口和与绑定解耦的处理器，评审时留心）；合同把字段标成可选（`?`）是否纵容某个写入方漏填必填语义字段。
  - **SQLite（`node:sqlite`）**：空值 `NULL` 参与比较和唯一约束的三值语义、`CHECK` 约束与 `UPDATE ... WHERE` 条件能否表达同一条规则；是否零 `better-sqlite3`、零 `ALTER TABLE` / `ensureSqliteColumn`。
  - **Rust / Swift**：桌面壳、Sync Worker 与 Swift Helper（`materials` / `computer`）跨进程传递错误时保留或剥离了哪些信息，环境变量净化是否严守白名单，是否零警告通过 `cargo clippy -D warnings` 与 `swiftc -typecheck`。
  - **Shell / Node / Python 脚本**：何时退出（缺工具退 `2` 不退 `0`）、输出是否刷盘写完、失败会留下什么残留目录或进程（停进程只按 `pid`，禁 `pkill`/`killall`），是否通过 `shellcheck --severity=warning` 与 `python3 -I` `ast.parse`。
- **可疑死符号与防误报反向取证**：
  - 对怀疑未接入或已废弃的符号，用 `rg` 查定义、引用、合同键和历史名，再核动态注册、字符串动作名、Manifest、事件订阅、条件编译、原生绑定、包导出、生成清单及发布文件。区分「生产可达 / 仅测试或开发可达 / **供外部调用（注意：没有仓内直接 import 的 `plugin-sdk` 或 `contracts` 公开导出也可能服务外部插件作者）** / 确已废弃 / 暂无法判定」。
  - 对可疑漏洞同时查推翻判断的证据（如上游已绑定的分区上下文和已有 `security-invariants-*` 拒绝测试），确认多层配合后再定性。能从源码严格推出的错误写明推导和触发条件；依赖运行环境、时间顺序或数据规模的结论写明实测依据或尚缺证据。

### 差异退化与接缝检查

审 PR、重构瘦身或多提交叠加时，静态门禁与孤立单测全绿不代表跨层组合无回归，须沿差异增量同步核对四点（测试断言防侵蚀见[第七分册 §1](07-testing-docs-and-delivery.md#测试断言侵蚀排查)）：

1. **端到端载荷接缝**：改动 Schema、钩子或包装层时，沿真实调用链拼出完整运行期载荷核对，避免上下游改型、覆写或收紧约束彼此冲突。
2. **删行必追活路与半迁移漏网**：对非平凡删除块、收紧条件或字段改名，逐一确认原依赖路径的新承接方，并横扫同类消费/写入方防半迁移双轨。证明旧路径已删时，沿原入口核对生产者、消费者、转发与实际下发的产物（含同义入口和动态装配），搜不到旧名字不能单独作证。
3. **隐式副作用与错误身份保真**：只读、缓存或辅助初始化路径不得在主路径前置检查前产生破坏「空/未初始化」前提的副作用。从[错误码声明和状态映射](../../../docs/platform/PLUGIN-DEVELOPMENT.md#action-errors)追到出口，核对错误码是否有唯一声明、跨模块和进程后是否保留原始原因与类别，`text_key` 和参数是否由实际处理请求的插件或平台获准使用。拒绝、缺失、失败须可区分。
4. **热区叠加走查**：审查多轮提交窗时，先定位反复被改的热区文件及跨层组合，按合入后的完整执行与关闭路径联合推导。
- **放行边界**：经现行决定批准的预 1.0 拆除或改型、且全部调用方与测试已同步迁净的，不记为退化。

## 3. 防腐硬原则与硬编码排查

对照 [`CODE-QUALITY-AND-ANTICORRUPTION.md`](../../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md) §§4、6-9 逐文件核查（不在此复制 `L5` 登记表，直接核对唯一权威表）：

### 门禁 1：无硬编码 - 谁说了算就由谁定（R1 / R2 / R5 / R6 / R7 / R8 + A7）

- **R1 平台不分插件出身与种类（决定 95）**：
  - 严查平台直接读 `shippedParts()`、`PLATFORM_PLUGIN_REGISTRATIONS`、`BUILTIN_PLUGIN_*`、`builtinPluginBy*` 决定行为（须统一走 `effectivePluginManifests(partition)` / 实时生效 Manifest 读取并监听 `plugin.changed` 失效缓存，严禁首次读后缓存到重启、或只给内置插件做多语译名而让外装降级显示原名）。
  - 严查按插件的 `kind`、来源或是否内置区别对待的判断、从目录名推算插件身份或另设短名路由键（目录、页面、深链、侧栏、设置、看板与资源地址只认 `manifest.plugin_uuid`，界面按当前语言显示名称）、在提示词/预设/正则/合同枚举里点名具体插件或 UUID，以及向模型透传 `official` 字段。
  - **服务归平台、账号归用户、插件只声明**：卸载插件不删用户账号，仍有账号在用时保留服务；新项目默认插件预设放发行/蓝图配置而非平台源码写死 UUID。
- **R2 零无依据业务上限、零静默截断、零死墙钟（对齐 `A7` 唯一登记表）**：
  - **严格对照 [平台常量登记表（A7）](../../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#4-registry-of-platform-constants--cl5-grounds-a7) 验明正身**：平台仅允许保留 `C-01..C-12`、已登记的 `L5-01..L5-16` 物理/DoS 护栏及表中明示的外部上下文/有界缓冲（全部超限时结构化拒绝，从不静默截断）。
  - **重点清查**：未登记的业务条数/字数/轮次/并发顶、无取消通道的硬墙钟超时、先 `slice`/`LIMIT` 再分页造成漏数据、选择器压低调用方请求的上限、重试耗尽后静默放弃且不告知本人、批准前 diff 截断缺「看完整改动」入口（违 `C-08`）。
  - **状态标记透传与外部上限**：底层 `truncated` / `json_invalid` 状态标记须透传给调用方与界面，不静默当成完整结果；界面用平台统一的一句 `common.model.answer-truncated`（平台画的结果靠 `result_view.truncated_pointer`），不各写一句，截断的结构化回答说截断、不说格式不对；按模型窗口或比例派生上限时，兼顾外部协议/服务商硬顶。
  - 用量只统计不越权设限，且**缺报记未知（`null`/`unknown`），绝不写 `0`**。给人的列表走 `{ items, next_cursor, omitted? }`；给模型的超长非本人材料走 `agent-host` 统一英文截断标记并附可读回 `<ref>`。
- **R5 一份事实一个主人**：
  - 凡已有唯一主人的共享清单与判断（回环地址与端口走 `platform/loopback` 与 `homeHostUrl()`；可读扩展名与跳过目录走 `contracts/services/materials`；集成/来源/连接器分类走 `integration-declarations` 目录声明；外部工具与浏览器从唯一数据定义推导；UUID/HTML 转义/语种匹配走公共原语），严禁在第二处复制一份。
- **R6 / R7 语言、时区、地区与环境变量动态化**：
  - 严查 `lang === "zh"` 二元分支、硬编码回落 `zh`（须用 `DEFAULT_WEB_LOCALE`）、硬编码 `Intl.*Format("zh-CN")`（`no-hardcoded-locale-format.grit`）、UTC `toISOString().slice(0, 10)` 冒充本地「今天」（统一用 SDK `localDate` / `addLocalDays`）、写死时区或周一开头（用 `firstDayOfWeek`）、按地区写死外部站点或语种、把「未命名…」等界面译文写进数据库（库里存空标题或结构化标记，显示期再 `t()`）。
  - **环境变量边界（`R7`）**：开发/测试用密钥环境变量仅限开发与测试档位生效，严禁在生产路径悄悄覆盖本人在界面选择的连接（`HOST_CREDENTIAL_NAMES` 作 `C-02` 子进程净化清单保留并标 `R8`）；部署配置缺失档位必须 fail-closed 报错，严禁静默回落 `dev`。
- **界面文字归属（决定 97，规范第 9 节）**：谁的话谁说。平台词典的句子写死插件名、拿插件显示名选目标或判权限、出口新增「原句直接给人看」或判断语言的分支，按平台零特例与决定 90 抓；取词编号要让语法树认得出（完整编号或对照表），删了引用要同删各语言词条。[门禁已覆盖的形式](../../../tooling/gates/README.md#interface-words-part-of-guardrail-6)评审不重复，仅补核静态语法树看不见的动态拼接、间接包装或跨归属借用。第三方只提供一种语言、措辞风格不卡。
- **R8 保留项逐处旁注**：凡合法保留项（守 `C-xx`、`L5-xx`、第三方固定格式兜底、单向否决、目录数据、有决定编号的产品预设、`C-10` 进程内绑定）旁边必须有一行注释写明依据；**缺注释的一并检出**。

### 门禁 2：词表与自然语言正则边界（决定 90 / R4）

- 关键词数组、自然语言正则、`startsWith`/`includes` 某句话、拿显示文案/`label`/`error.message` 走分支、约定写「无 / none / 0」再识别清洗，**只许三种用途且每处旁必须有一行注释写明属于哪种**：① **守 `C-01..C-12`**（只严不宽，从不据此放行，且**必须覆盖产品全部支持语种，含繁简中文、英文、日文**）；② **第三方无结构化码时的保守兜底**（先读状态码/错误码/类别，文字最后读，只落通用保守提示不驱动业务决定）；③ **单向否决**（只少做不多做，且同步告知模型）。
- **严禁**：① 用词表/正则猜意图、内容、语种、日期说法、相关性或是否「只说没做」；② **自家写出的文字（步骤备注、停止原因、续轮标记、拼进提示词的标题、报错文字）再用正则或 `startsWith` 读回当状态或作者身份**（写入时必存 `code`/`kind`/`decision`/`stop_category`/`by.kind`）；③ 输入框识别「无/none/0」代控件或让模型写「无」再清洗。

### 门禁 3：工具化供模型调用，而非写死文本格式与手调打分（R3）

- **单次调用结构化输出**：插件一律传 `output: { schema, name? }`（宿主 `draftText` 同理）、平台模块走 `structured`；由 `agent-host` 在协议支持 `toolChoice` 时使用唯一必调提交答案工具（`submit_answer`，`toolChoice: "required"`），否则在指令提供 Schema 并本地校验（按决定 99 ⑤ 不发送协议自带结构化输出字段；不合 Schema 仍保留已付费原文并标 `json_invalid: true`）。严查剥代码块、扫大括号、取首行、按纯文本标记拆分模型回复。
- **多步 Agent 真工具化**：计划提议、步骤进度、每轮重要性汇报、引用 `cited[]` 与业务动作必须注册为真实工具，只从工具调用参数取值。
- **结构字段有度（反过度填表）**：`output: { schema }` 与工具入参只把执行、判断或当前呈现真正必需的字段设为必填；宿主已知的客观事实由代码自动挂接，不为凑满卡片版面强求模型硬填无依据的补充槽位（允许省略或用自然语言承载）。
- **统一全文检索与去私有分词/手调权重**：清查只认拉丁字母+汉字而漏掉日文假名/韩文/带音标字符的私有分词（统一复用 `packages/storage` FTS），清查手调权重阈值或按名称模糊打分（候选走 FTS 或登记目录精确匹配，相关性交模型与用户可调）；编码符号提取走 `code-intelligence` 语言服务而非手写正则。

### 门禁 4：本人输入一字不改（决定 91 / R2'）

- 覆盖对话与交办、执行中插话补充、记忆、笔记与页面、标题与名称、评论与验收意见、表单回答、搜索词、本人写的提示词与 Skill、页面代本人转交的选区与文字。
- 核查**存、发、当「原话」显示**三路：输入框禁 `maxlength` 吃粘贴，禁 `slice`/`cut*`/取首行缩短原文，禁剥前缀、删 Markdown 符号、压空白、改大小写、换换行符或用摘要替原文（仅允去首尾不可见空白）；超长整段转 `on-demand` 材料引用（助理知晓原文总长并按需读全文，`Q2`），仅在 `L5` 物理极限明示拒绝；自动标题由 AI 另起独立可改字段；仅守 `C-01..C-12` 时修改外发副本（原文照存并旁注依据），无法按安全或体积规则外发的原文须在入队前识别跳过并原位说明，不留成无解失败。

### 四项防腐原则的合理放行边界（防矫枉过正误杀）

- **纯协议解析与确定性计算必须留在代码里**：ISO 日期、UUID、MIME、HTTP 状态码、错误码前缀、文件路径解析，以及日期加减推算、拓扑依赖无环校验、精确计数比较、SQLite FTS 索引检索，均属确定性代码职责，绝不盲目推给大模型。
- **健康的默认页大小 ≠ 违规硬上限**：提供合理默认 `page_size`、支持调用方传参覆盖且返回 `next_cursor` 不丢数据，属健康分页设计。
- **正当保留项**：把成品文字渲染为文档块/链接、`writesToolCallAsText` 检测模型误把工具调用敲成正文的兜底检查（带 `R8` 注释）、外部接口固有带类型返回。
- **必要呈现字段不是过度填表**：确实服务于当前交互、列表识别或用户决策的结构字段（如标题、关键摘要、可选项或必要说明）正常保留，不机械以「展示字段」为由一刀切砍掉。

## 4. 跨包重复实现与冗余收敛对账（抓真分叉，忌过度抽象）

1. **按业务规则抓全仓同义实现**：从具体判定提取一句规则，用状态枚举、错误码、写入字段、合同键、SQL 条件跨同包不同函数、插件之间及宿主/SDK/界面/CLI/MCP/后台任务/回放/测试夹具横向检索。特别查改名重写、只复制一半分支、判断先后顺序不同，以及**已有公共原语（UPS、`effectivePluginManifests`、`platform/loopback` + `homeHostUrl`、`materials` 提取登记、集成目录、`EXTERNAL_TOOLS`、`packages/storage` FTS、`setHtmlIfChanged`、SDK `localDate`/`firstDayOfWeek`、宿主 `structured`、`molisDropZone`）却另写一套**的情况。
2. **给出最小分叉反例**：列出多端 `路径 + 符号`、各自服务谁、同一边界输入得到什么结果；已分叉给最小反例，结果相同则评估改规则时漏改一处的风险。
3. **明确定主与克制合并**：核心安全/权限/跨处分叉规则必须指定唯一事实主人收口；**未满三处真实重复的轻量局部代码、或职责本就分层互补的两端（如界面预先提示 vs 宿主执行前核权、生成投影 vs 独立测试预期），明确写出每处单独防住的错误并予以保留**，严禁强抽单消费者空壳 Wrapper。同步核对重复存储、未消费字段、死导出、永不抛出的错误码、孤立三语词条、死分支、预 1.0 过期兼容与无效果配置。
