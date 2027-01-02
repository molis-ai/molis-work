# 五、插件系统大一统、`S01..S22` 平权协议与创作台专项审查

本分册核查插件平台是否真正兑现「只有一种插件、一套逻辑、零特殊分叉、声明即接入、新增插件不改宿主」，以及插件创作台（Plugin Studio）的新架构边界。对照 `docs/platform/PLUGIN-PLATFORM.md`、`docs/platform/PLUGIN-DEVELOPMENT.md`、`skills/molis-plugin-dev/` 及 [`decisions.md` 长期开发原则索引](../../../specs/post-anticorruption-roadmap/reference/decisions.md#principles)逐项核查。

> **松紧度校准**：
> - **死卡到底**：运行笼特权后门、Manifest 残留 `kind` 或按插件出身分叉、沙箱漏护整个安装根目录或联网档绕过宿主转发口、Linux 沙箱 `null` 未 fail-closed、跨库直查他人 `.db`、`srcdoc` 越界访问 `window.top.document`、`ui.icon` SVG 未做 `C-05` 消毒、启动期急切循环 `requireGrant`、懒启动加载完成漏按调用方重核权限、残留签名/版本号锁、Manifest 顶层或安全块放过未知键、同步 `AssetRef` 自生读取权、SSE 回放跨账号/撤权泄漏。
> - **留足弹性**：`S01..S22` 全是 **Opt-In 按需声明**——插件没有对应业务场景就完全不必接入，绝不按“没接满 22 块”挑刺；创作台与外部插件完全允许在 `srcdoc` 内自绘业务界面（平台只经软指引提醒，绝不在运行期或构建期硬拒自绘）。依据[平台名称登记表](../../../tooling/gates/platform-plugin-names.json)、`pnpm roadmap:status`（[交付台账](../../../specs/post-anticorruption-roadmap/reference/delivery-status.json)基线 + 已合 PR `<!-- delivery -->` 回执）和[安全不变量](../../../docs/system/SECURITY-INVARIANTS.md)核对当前代码。已登记且仍在计划内的缺口标明归属，已交付项出现回退则按实际影响报告。

## 1. 只有一种插件、唯一 `plugin_uuid`、服务与账号分离及懒启动生命周期（决定 95）

- **只有一种插件 & 纯 UUID 身份（去 `kind`、去短名、去版本、去签名）**：
  - Manifest 不设顶层 `kind`。按需声明 `connection_services`、`integrations`、`actions`、`ui.views` 和 `settings_entries`。按实际能力核对 `permissions`，声明本身不授予权限。同一份插件随应用带与外装走同一条路对照验收，差异只减不增。
  - 所有插件（内置、创作台生成、外部安装）全仓唯一以小写 `plugin_uuid` 识别；严查残留短 slug 路由、名称长度硬顶、运行期/安装期 Ed25519 签名校验、发布者公钥信任分级或吊销表。
  - Manifest 顶层与安全块（`databases`/`owner_files`/`permissions`/`local_access`）未知键及退役字段硬拒均由 `parsePluginManifest` 与 `G2` 门禁持续阻断（见 [`tooling/gates/README.md#g1-g5`](../../../tooling/gates/README.md#g1-g5)）；评审聚焦门禁是否被放宽及动态装配路径是否绕过 `parsePluginManifest`。
- **操作默认向助理开放（[决定 155](../../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-155)）**：页面上本人能做的，助理也该做得到。看到 `audiences: ["user"]`，要说得出为什么不能让 AI 做；页面自己算、背后没有操作的，助理就用不了。要本人拍板的操作仍归本人；开放后先不先问，由 `effect` 和本人的权限设置决定，不为此另加限制。
- **服务归平台、账号归用户、插件只声明（决定 95）**：
  - 插件只声明自带外部服务与所需账号能力，绝不把账号生命周期绑定到单一插件；卸载插件不删用户账号，卸载带来服务的插件时只要还有账号在用就保留服务；外装连接器声明的 OAuth / 远端 MCP 授权在安装确认时钉死方法、公网 HTTPS 源站与回调路径（升级变更须重问），凭据永留宿主密钥库。
  - **服务与账号**：按 `S-101`、`S-104` 核对服务登记、账号使用授权与地址确认。声明方分区休眠不撤销其他使用方的授权，卸载或换主须使在途授权失效。
- **安装、替换、按需懒启动与可选 `supersedes` 升级**：
  - 核查同 `plugin_uuid` 内容变更重装：平台不锁 `databases.partition` 表结构（`D11`），由人类替换确认面清晰展示新旧作者标签、继承的数据/授权/连接，并提供「先卸载再装」选项；卸载过的预装插件更新后不自动装回。
  - 本人改自己做的插件，一直是同一个 `plugin_uuid`（[决定 150](../../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-150)）；另起一个新的，只在本人这样要求，或声明了数据同步的插件要大改时才对。别处发来的：同一编号的新内容照现行规则替换；用新编号升级的，仅当主动声明 `supersedes: <旧 uuid>` 时，经受控只读旧分库与可选一键继承旧权限迁移，旧库留作备份。
  - 同一编号下数据要变样子：旧表不改，旁边建新表，旧数据只抄一次；抄没抄全以平台自己数的为准，不采信插件或模型的说法。
  - 外部代码包声明使用本机文件、网络或终端（`local_access` / `terminal:run`）时，必须在安装时合并向本人征得一次明确同意（个人空间放开外部代码包安装时，若跨全部项目可见须给出明确提示，`A5-1`），同意后长期有效且可在权限页逐项撤回。
  - **按需懒启动与零急切核权**：无页面、订阅、后台任务等启动期声明的插件在打开项目时仅按 Manifest 登记，首次实际用到才加载代码、闲置自动卸载（安装/升级/启用/重启时照旧当场运行校验）；**加载完成后必须按每个等待调用方重新核验实时权限才运行处理函数，首次加载途中撤权或停用必须立即终止插件进程**。严查插件在 `start()` 阶段循环调用 `context.requireGrant(...)` 导致部分撤权后整个插件不可用。
  - **故障隔离**：单个插件加载、迁移或刷新报错时不得拖垮 `ExtensionHost` 内其他插件，且发现与诊断日志能精确定位到故障 `plugin_uuid`。

## 2. 分档 `ExtensionHost`、宿主联网转发口、独立分库、懒加载 `srcdoc` 与跨空间资产引用

- **扩展进程分档隔离与联网转发口（`C-04` / `C-10` / 决定 88 `A9` / 决定 94）**：
  - 核查宿主是否按插件声明的 `local_access` 等级分档运行**至多 4 个 `ExtensionHost` 进程**（创作台在副本上试换时另多一个，只跑副本）、零内置同进程豁免；安装根目录护栏、Linux `bwrap` fail-closed 与宿主联网转发口细则见[第三分册 §5](03-data-concurrency-and-security.md#5-c-01c-12-硬安全底线专项核对)（`C-03`/`C-04`/`C-10`）。同档插件共用进程未完全隔离（[S-extension-host-isolation](../../../docs/system/security-invariants/S-extension-host-isolation.md) 已知缺口 ④），外装包的安装确认页、安装单与命令行须如实明示。
- **独立分区 WAL 库**：
  - 核实全部有状态插件均将业务表建在 `<partition>/libraries/<plugin_uuid>.db`（`WAL + synchronous=NORMAL`、懒打开连接池），确认分区主库 `molis-work.db` 无插件业务表残留。
  - 插件严禁直接 `import` 另一插件代码或跨库 SQL 查询他人的 `.db`；跨插件协同必须经 `services.actions.directory` 以 `ActionReference`（`{ capability_id }`）委托调用，并在可选兄弟插件未启用时优雅降级。
- **插件页面的挂载和隔离**
  - 插件页面统一按隔离 `srcdoc` 框为唯一现行标准核对：沿 `start` 返回的 `UiPageContribution.descriptor` 追到隔离 `srcdoc` 中按需加载的 `client.mjs`。内置与外装插件都在 `host.root` 绘制，沿用轻量基础样式（`molis-work-plugin-base.css`，体积守住 `page-assets-budget.test.ts` 与 `page-asset-budgets.json` 预算）。检查首屏、翻页、对象读取和刷新是否只传本次挂载获准的数据，撤权、切换实例或取消后旧结果能否覆盖当前内容。区分插件页面 HTML、业务原文和平台自己的可信界面。
  - 从实际入口验证主区、右栏和设置。打开工作台目录，核对当前可见插件声明的只读列表、定位条目和收起后的状态（决定 104）。验证项目直达链接，静态 `settings_overview` 不得执行插件代码或获得页面授权。`workbench.overlay` 标识主区内打开的面板，核对打开、取消、焦点恢复和确认后仅提交一次。`plugin dev` 返回的 `pages` 只证明登记情况，操作要在可见框内验证。
  - **对象、位置、实例各指什么？** 沿[对象移位与嵌入](../../../docs/system/CALL-CHAINS.md#moving-and-embedding-objects)追到宿主选定的根。移动同一标签保留编辑和位置键，双开与不同嵌入槽分别核对授权和实例，启动恢复不能覆盖新选择。插件需要区分位置时读 `host.placeKey`，按结构化目标打开对象。允许读取 `host.search` 的公开参数、按对象存业务数据。无需区分位置的页面可以不读位置键。
  - **隐藏后哪些工作还在运行？** 同源父文档逐层下发 `molis:frame-visible`，隔离框走端口。检查新增承载文档、复显重读与销毁清理，子页不能读外层 DOM 推断位置或可见性。隐藏期间保留挂载和草稿是允许的，持续测量或订阅累积要用[实测](06-ui-craft-and-gui-operations.md#静置与动态定位)判断。
  - **右栏只有一条声明与打开路径**：插件只经 `ui.views[slot="side"]` 声明；平台页签与插件页签共用工作台的一份描述、同一条排序与打开路径（`molis:side-open` → `state.side`）。新增右栏能力时追到这条路径，查有无第二份登记表、第二份右栏状态或按插件名与出身的分支。不该拦：平台自己的页面由宿主直接绘制、插件视图进隔离框，挂载方式不同属正常。
- **跨空间资产「发布 + `AssetRef` 引用」（决定 72）**：
  - 个人空间将资产固定为带唯一 `version_uuid` 的不可变版本（记录落插件自库平台表 `molis_fixed_versions`，固定不改原对象修订号，不可变二进制落 Home `blobs/`），成果库以外一律以 `ArtifactReference = { version_uuid }` 引用；项目空间只存 `AssetRef` 按 UUID 只读取用，要改须「另存一份」，原件发新版支持原地换版，撤回后仅留当时元信息。**跨空间读取权唯一以源空间发布记录为真值，随同步到达的 `AssetRef` 绝不自生读取权。**
  - **五道防回流门禁**：G1～G5 各由哪条检查守着见 [tooling/gates/README.md](../../../tooling/gates/README.md#g1-g5)。改动让其中一条测试少验了东西，按放宽门禁报。

- **插件读“本人正在做什么”只走能力目录的上下文一栏（决定 109）**：默认对所有插件开放、开发者不用声明，这本身不是缺陷。要查的是：有没有别的路把这些内容塞给插件（随调用附带、事件、视图数据），本人关掉后是否当场拒绝，工作记录有没有存下内容，以及多开放一项有没有用户的决定。边界以 [S-plugin-context](../../../docs/system/security-invariants/S-plugin-context.md) 为准。

- **语音输入只有平台一条路**：对话输入框自带麦克风，其他文字框调 `window.molisDictate(field)`。要查的是：有没有别的入口能开麦（动作、后台、框内消息），录音有没有落盘或交给页面，选用的转写服务换地址或撤回后是否当场停发。插件自己画语音按钮、不接语音都不是缺陷。边界以 [S-voice-input](../../../docs/system/security-invariants/S-voice-input.md) 为准。

- **动作写的是哪件东西，由声明说**：会写东西的动作用 `result_subject` 指到自己这类对象，版本写成对象读取器答的那种。答的是别的东西时写 `false`，不写就会被当成自己的对象，对话里显示成「不在了」。改了已有的对象又答不出新版本，只写 `input_subject`；答案里带着别的东西的 id，再加 `false`。删掉对象的写 `removes_subject`。一次改好几样也写 `false`，每一样在写入处经 `services.ui.invalidate` 的 `subjects` 报出。声明了 `change_view` 的，核对它只给本人用、调用时重查授权，前后两份正文取自那次改动的记录而不是对象现在的样子。没声明 `change_view` 不是缺陷。

- **插件不重做平台的模型恢复**：插件调 `services.model` 只管任务、材料、结果与写入。插件里自己的重试、换模型、按报错原文判断原因或另做用量统计，都是重复平台能力；内置插件与外装包走同一合同。

## 3. `S01..S22` 统一 Opt-In Manifest 22 场景协议核查

平台在全部 22 类跨插件聚合与协作场景中只提供中性协议与基础设施原语——**未在 Manifest 声明对应块，即零参与、零唤醒、零副作用**：

1. **首页聚合与总览（`S01`/`S03`）**：`presentation.overview` + `overview_projection`（插件维护的平台定格式只读总览表，零动态 SQL、同步 `dirty` 懒刷新；进展树与 `Work Brief` 开头均作为中性可选数据段接入，平台首页不认识任何具体插件名）；对象展示与动作按钮、需本人批准卡、AI 当场提议分别复用 `presentation`、`reviews.kinds` 与 `AgentActionOffer`，不另造并行卡片声明体系（决定 125）。首页数字/图表/图片由插件经 `presentation.blocks` 声明只读无副作用数据、平台选样式绘制（仅平台样式确无法表达时用 `slot: "home"`），缺失值用 `null` 不写 `0`；首页不设「下一步」重复栏，首页内让助理排版先原处预览确认、对话中排版直接生效并给撤销，助理绘块内带改数据按钮每次必经平台真点击确认（决定 132）。
2. **全局搜索 `⌘K`（`S02`）**：统一走 `search.query`，严格按调用者当前可读范围返回（仅本人按 `⌘K` 可跨全部已打开项目 + 个人空间，并列名提示未打开未搜的项目；助理、工作流、MCP 与插件严禁使用该跨项目全搜特权）；点击命中结果先经原插件核对再打开定位。
3. **主线/事项线、快捷新建、引用上下文（`S04`/`S05`/`S06`）**：事件登记、快捷新建/拖放吸纳（`intake`/`attach`）、`@` 引用与终端对象上下文（`subject_context` / `composer_source`）均严格按 Manifest 角色发现（保存固定版本统一走 `artifacts.pin`，禁设并行 `promote`）。
4. **成果、文件处理器与导入导出（`S07`）**：核对 `file_handlers`（扩展名/MIME 预览与导入导出声明）、二进制流式与 `BlobHandle` 旁路（严禁把大文件 base64 塞进同步 JSON 绕过 `L5-16` 256 KiB 门禁）。材料提取只收文件句柄：平台给的句柄（`fixedVersions.open`、`ownerFiles.open`）应原样交给 `materials.extract`，先整份读进内存再包一层、留到下一次调用再用都算问题；宿主侧读句柄须按实收字节计上限，不信 `info.size`，取消时不等对方应答。
5. **到期提醒、自动运行与通用通知渠道（`S08`/`S09`）**：到期唤醒统一走 `services.due.register` / `.repeat` 与 `PluginDefinition.onDue`；插件里出现 `setInterval` 轮询、自己登记下一次、自己推算重复日期或自己存「错过」都要拦。会自己跑的任务经 `defineSelfRunningAction` 申报进平台「自动」页（`automatic.read`/`stop`/`hold`，已退役 `schedules.add`/`schedules.cancel`，决定 126）；`Schedule` 只管本人设的定时，人用日历归 `Jelly`、待办归 `Todo`；通知走 `notifications.channels` Opt-In 声明与「设置 › 通知」用户自主勾选。
6. **设置、多标签/标题栏动作/自定义图标（`S10`/`S11`）**：核对 `settings_entries` / `slot: "settings"` / `person_settings`；核对 `accepts_objects` + `recordRow`（及 `record-gone` 404 回传）、`ui.views[].toolbar_actions` 标题栏动作，以及 `ui.icon` 包内 SVG 的 `C-05` 严格消毒。
   - 核对[插件页面与可选目录](../../../docs/platform/PLUGIN-DEVELOPMENT.md#workbench-directory)：关闭目录仍可独立走通主路径；复用 SDK 列表/多选组件须在 Manifest 声明 `style_features: ["list-stage"]`；目录由插件的只读动作（`defineDirectoryListAction`）给数据、工作台统一画，行编号须与 `host.openItem` / 搜索的 `open.id` 一致，`state` 只在主人真的知道时给；内置与外装同一接口，严禁按插件名分支、另建索引、轮询或往目录里画 HTML；目录行声明可选 `kind` 仅提供个人空间发布挑选入口（决定 105），不决定发布资格，涉及发布仍须核对成果类型、`push.kinds`、动作与权限。声明可选 `tools`（`search`/`filters`/`add`）时，须先筛选再截断、零结果保留控件；部分源失败设 `partial: true`，保留可读行并提供重试而不报总数。
7. **精准失效刷新与实时回放（`S15`）**：逐条追踪 `/api/events` SSE 投递与断线重连回放——核查是否按接收端当前会话、账号、启用源与分区授权逐帧校验；某个挂起的 `subject` 读取器是否绝不阻塞其他插件安装；已删除条目在回放时是否干净退化为分区级全主题提示而不泄露已删 ID；撤权会话或宿主重启旧 UUID 是否只收到零正文的重置信号；未知刷新主题在作者校验期报精确诊断而不阻断合法主题运行。

## 4. 插件创作台（Plugin Studio）专项核查

- **新三大支柱边界（决定 70 / 71）**：
  1. **创作小队（[`team.ts`](../../../horizontal/plugin-studio/src/team.ts)）**：创作助理带五个成员，用平台公共派活，不另造派发、等待或续跑。核对三件事：成员提示词只写「是谁、负责什么」，写法靠装配的开发技能；做没做完只看 QA 在最新构建上的记录，不从回复文字判断，也不拦安装；没人发话时草稿不自己跑，删草稿先收权限再停人。动手前每条要求怎么实现已写进清单，平台只核对能确定的事实（能力在不在、沙箱里验不验得了、和构建对不对得上），拿它评判做法好坏就是越界；小队能改做法，不能改本人要什么和怎么验。复用 Prologue 循环直接编写标准 `PluginDefinition`（TS/HTML/CSS），**作为平台独立能力运行，绝不依赖项目安装 `Coding` 插件**；草稿与产出插件产权归个人层。
  2. **透明可编辑的 `PluginStudioAdvancedSettings`**。核对[小队提示词](../../../horizontal/plugin-studio/prompts/plugin-studio-base.md)和本轮实际采用的[开发标准](../../../horizontal/plugin-studio/src/settings.ts)。平台集成、分页流式和界面规范必须是可开关、可改写的软指引，不能在运行期据此拒绝自绘插件。本人没提样子时，页面只用组件板（Skill `plugin-parts`）：构建逐处指出自画的，没换完不算做好；仍可构建、试用和安装，写成硬拦就是缺陷。成员按 `team.ts` 装配的开发技能干活，作者技能改名或拆分时同步改那里，别把技能正文再抄进提示词。
  3. **隔离测试沙箱（`Isolated Test Sandbox`）**：成员的对话各用各的沙箱，那一步结束就清；输入按已装插件同一个检查函数校验；QA 的浏览器只能打开沙箱预览（[S-studio-qa-browser](../../../docs/system/security-invariants/S-studio-qa-browser.md)）。沙箱使用独立临时分库与实时 `srcdoc` 预览（除副本试换外与无 `local_access` 已装插件共用 `ExtensionHost`，边界见 [S-studio-sandbox-contained](../../../docs/system/security-invariants/S-studio-sandbox-contained.md) 与 [S-extension-host-isolation](../../../docs/system/security-invariants/S-extension-host-isolation.md) 已知缺口 ④）；同一草稿反复试装、从已装插件修改，都是同一个插件；换上之前在旧数据副本上实跑过，没抄过来、起不来、重启后条数会变的不能换，其余差异交本人决定；确认保留了 `as-*` 7 组创作台进度动效关键帧。
  4. **试用就是已装插件（[S-plugin-trial](../../../docs/system/security-invariants/S-plugin-trial.md)）**：走同一张安装确认、同一套授权和同一个库，差别只有一个标记。核对：自动换上每次都现问本人那条长期同意，多要一项就停下等确认，起不来换回原来那份且数据还在；转正式只去标记。页面上的「到哪一步」由记录算出，不另存步骤；「用到什么」从构建好的包读，不采信助理的说法；本人交来的表由代码按行搬，模型不抄数。
  5. **做出来的是什么要看得见**：没有自己页面的工具保留标准页（SDK `toolPage`），按 Manifest 声明画，词都来自声明的 `title_text`，把编号或英文原文给人看就是缺陷；「做出来的是」和它与方案的出入由包和记录算出，不靠比对文字，也不采信助理的说法。
