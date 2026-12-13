# 五、插件系统大一统、`S01..S22` 平权协议与创作台专项审查

本分册核查插件平台是否真正兑现「一套逻辑、零特殊分叉、声明即接入、新增插件不改宿主」，以及插件创作台（Plugin Studio）的新架构边界。对照 `docs/platform/PLUGIN-PLATFORM.md`、`docs/platform/PLUGIN-DEVELOPMENT.md`、`skills/molis-plugin-dev/` 与决定 70-72、87、88、92-94 逐项核查。

> **松紧度校准**：
> - **死卡到底**：运行笼特权后门、Linux 沙箱 `null` 未 fail-closed、跨库直查他人 `.db`、`srcdoc` 越界访问 `window.top.document`、`ui.icon` SVG 未做 `C-05` 消毒、启动期急切循环 `requireGrant`、残留签名/版本号锁、Manifest 顶层或安全块放过未知键、SSE 回放跨账号/撤权泄漏。
> - **留足弹性**：`S01..S22` 全是 **Opt-In 按需声明**——插件没有对应业务场景就完全不必接入，绝不按“没接满 22 块”挑刺；创作台与外部插件完全允许在 `srcdoc` 内自绘业务界面（平台只经软指引提醒，绝不在运行期或构建期硬拒自绘）。依据[平台名称登记表](../../../tooling/gates/platform-plugin-names.json)、[交付台账](../../../specs/post-anticorruption-roadmap/reference/delivery-status.json)和[安全不变量](../../../docs/system/SECURITY-INVARIANTS.md)核对当前代码。已登记且仍在计划内的缺口标明归属，已交付项出现回退则按实际影响报告。

## 1. 唯一 `plugin_uuid` 身份、去版本去签名与生命周期

- **纯 UUID 身份与零版本/零签名体系**：
  - 所有插件（内置、创作台生成、外部安装）唯一以小写 `plugin_uuid` 识别；严查源码中残留的短 slug 正则校验、名称长度硬顶、运行期/安装期 Ed25519 签名校验、发布者公钥信任分级或吊销表。
  - `1.0.0` 前必须按名硬拒 Manifest 顶层未知字段、安全块（`databases`/`owner_files`/`permissions`/`local_access`）未知键以及退役字段（`version`、`consumes`、`signature`、`upgrade_compatibility`；决定 88 `A1` / 决定 92 ③）。
- **安装、替换、停用与可选 `supersedes` 升级**：
  - 核查同 `plugin_uuid` 内容变更重装：平台不锁 `databases.partition` 表结构（`D11`），由人类替换确认面清晰展示新旧作者标签、继承的数据/授权/连接，并提供「先卸载再装」选项。
  - 破坏性升级视作新 `plugin_uuid` 插件：仅当新插件主动声明 `supersedes: <旧 uuid>` 时，经受控只读旧分库与可选一键继承旧权限迁移，旧库留作备份。
  - 外部代码包声明使用本机文件、网络或终端（`local_access` / `terminal:run`）时，必须在安装时合并向本人征得一次明确同意（个人空间放开外部代码包安装时，若跨全部项目可见须给出明确提示，`A5-1`），同意后长期有效且可在权限页逐项撤回。
  - **启动期零急切核权（`P1-34`）**：严查插件在 `start()` 阶段循环调用 `context.requireGrant(...)` 索要全部清单权限导致部分撤权后整个插件无法启动；权限必须在具体动作被调用时按需校验。
  - **故障隔离**：单个插件加载、迁移或刷新报错时不得拖垮 `ExtensionHost` 内其他插件，且发现与诊断日志能精确定位到故障 `plugin_uuid`。

## 2. 分档 `ExtensionHost`、独立分库、懒加载 `srcdoc` 与跨空间资产引用

- **扩展进程分档隔离（`C-10` / 决定 88 `A9`）**：
  - 核查宿主是否按插件声明的 `local_access` 等级分档运行**至多 4 个 `ExtensionHost` 进程**，零内置同进程豁免；底层 OS 沙箱规则（macOS Seatbelt / Linux `bwrap`）须以真沙箱进程实测拒绝与正式安装路径启动，Linux `sandbox=null` 必须严格 **fail-closed** 并在挂载层遮蔽全部 `C-03` 敏感凭据路径（`1b A1/A2`）。
- **独立分区 WAL 库**：
  - 核实全部 20 个内置分区插件与外装有状态插件均将业务表建在 `<partition>/libraries/<plugin_uuid>.db`（`WAL + synchronous=NORMAL`、懒打开连接池），确认旧 6 插件（`goals`/`feed`/`coding`/`schedule`/`risk`/`inbox`）已无业务表残留在分区主库 `molis-work.db`。
  - 插件严禁直接 `import` 另一插件代码或跨库 SQL 查询他人的 `.db`；跨插件协同必须经 `services.actions.directory` 以 `ActionReference`（`{ capability_id }`）委托调用，并在可选兄弟插件未启用时优雅降级。
- **100% 按需懒加载 `srcdoc` iframe**：
  - 全部插件视图（含 `Goals`）统一经 `clientFactory` 渲染在 `srcdoc` iframe 内，共用 `<80 KB` `molis-work-plugin-base.css`。
  - 无限分屏/多页签仅挂载当前可见框区，确认 `KEPT_PANE_FRAMES` 隐藏框回收上限已移除（`D17`）；严查插件前端代码越界访问 `window.top.document` 或残留 `?workbenchPane=` 宿主耦合（`C-10`）。
- **跨空间资产「发布 + `AssetRef` 引用」（决定 72）**：
  - 个人空间将资产固定为带唯一 `AssetUuid` 的已发布版本（单库单次提交，不可变二进制落 Home `blobs/`），项目空间只存 `AssetRef`（主人 `plugin_uuid` + `asset_uuid` + 当时标题/类型/时间/修订快照），按 UUID 只读取用；项目内要改须「另存一份」成为项目自有对象；原件发新版后支持原地换版，撤回后仅留当时元信息。核查是否仍有跨库事务或旧三步推送账本残留。
  - **落地进度**：这是第 111 批的终态，按[设计稿](../../../specs/unified-partition-plugins/publish-and-reference.md) §6 的 PR 分步落地。审查前先核对受检提交做到哪一步，还没做到的按计划记，不当回归。

## 3. `S01..S22` 统一 Opt-In Manifest 22 场景协议核查

平台在全部 22 类跨插件聚合与协作场景中只提供中性协议与基础设施原语——**未在 Manifest 声明对应块，即零参与、零唤醒、零副作用**：

1. **首页聚合与总览（`S01`/`S03`）**：`presentation.overview` + `overview_projection`（插件维护的平台定格式只读总览表，零动态 SQL、同步 `dirty` 懒刷新；进展树与 `Work Brief` 开头均作为中性可选数据段接入，平台首页不认识任何具体插件名）。
2. **全局搜索 `⌘K`（`S02`）**：统一走 `search.query`，严格按调用者当前可读范围返回（仅本人按 `⌘K` 可跨全部已打开项目 + 个人空间，并列名提示未打开未搜的项目；助理、工作流、MCP 与插件严禁使用该跨项目全搜特权）；点击命中结果先经原插件核对再打开定位。
3. **主线/事项线、快捷新建、引用上下文（`S04`/`S05`/`S06`）**：事件登记、快捷新建/拖放吸纳（`intake`/`attach`、`promote_target`）、`@` 引用与终端对象上下文（`subject_context` / `composer_source`）均严格按 Manifest 角色发现。
4. **成果、文件处理器与导入导出（`S07`）**：核对 `113.1` 补齐的 `file_handlers`（扩展名/MIME 预览与导入导出声明）、二进制流式与 `BlobHandle` 旁路（严禁把大文件 base64 塞进同步 JSON 绕过 `L5-16` 256 KiB 门禁）。
5. **到期提醒与通用通知渠道（`S08`/`S09`）**：到期唤醒统一走 `background.wakeups` + `services.due.register` / `onDue`（核查 `Schedule` 已收口为纯后台触发器，人用日历归 `Jelly`、待办归 `Todo`）；通知走 `notifications.channels` Opt-In 声明与「设置 › 通知」用户自主勾选。
6. **设置、多标签/标题栏动作/自定义图标（`S10`/`S11`）**：核对 `settings_entries` / `slot: "settings"` / `person_settings`；核对 `accepts_objects` + `recordRow`（及 `record-gone` 404 回传）、`ui.views[].toolbar_actions` 标题栏动作，以及 `ui.icon` 包内 SVG 的 `C-05` 严格消毒。
   - 评审[插件页面](../../../docs/platform/PLUGIN-DEVELOPMENT.md#workbench-directory)时，关闭目录走一次主路径。列表进入详情后缩窄窗格，确认还能看到目标，返回时保留筛选、滚动位置与焦点。有目录贡献时核实集合按主表面 ID 定位，独立对象按所属插件 ID 和对象 ID 打开，重复点击能召回同一对象。内置和外装共用宿主接口。用了 SDK 列表容器或多选条，Manifest 要声明 `style_features: ["list-stage"]`。查有无按插件名分支、另建索引或强制详情头。目录不决定发布资格。涉及发布时核对成果类型、`push.kinds`、动作和权限，仅产生成果不代表可以发布。
   - 评审 [91B-1 和 111-3a](../../../specs/product-experience-polish/spec.md#workbench-directory) 对应改动时，再验默认关闭、展开组不换正文、切正文不改发布草稿、分屏和窄窗恢复。切空间或撤权后，旧响应不能覆盖新选择，未选项目不能读取新版。
7. **精准失效刷新与实时回放（`S15`）**：逐条追踪 `/api/events` SSE 投递与断线重连回放——核查是否按接收端当前会话、账号、启用源与分区授权逐帧校验；某个挂起的 `subject` 读取器是否绝不阻塞其他插件安装；已删除条目在回放时是否干净退化为分区级全主题提示而不泄露已删 ID；撤权会话或宿主重启旧 UUID 是否只收到零正文的重置信号；未知刷新主题在作者校验期报精确诊断而不阻断合法主题运行。

## 4. 插件创作台（Plugin Studio）专项核查

- **旧包袱彻底清零**：确认旧 14.5K 行刚性 JSON-DSL 审讯机、11 组件树与 4.14 MB `studio-replay` 锁死回放夹具已无任何残留代码、配置或死词条。
- **新三大支柱边界（决定 70 / 71）**：
  1. **特化 Coding Agent**：复用 Prologue 循环直接编写标准 `PluginDefinition`（TS/HTML/CSS），**作为平台独立能力运行，绝不依赖项目安装 `Coding` 插件**；草稿与产出插件产权归个人层。
  2. **透明可编辑的 `PluginStudioAdvancedSettings`**：将 `S01..S22` 平台集成、分页流式与 `mw-*` UI 规范注入 Builder 系统提示词，**必须纯属可开关/可改写的软指引，绝不在运行期硬拒生成的自绘插件**（且确认 `skills/molis-plugin-dev/` 的更新与 Builder 指引保持同步）。
  3. **隔离测试沙箱（`Isolated Test Sandbox`）**：并发沙箱预览拥有独立临时分库、`ExtensionHost` 与实时 `srcdoc` 预览地址；同一草稿反复试装覆盖同一插件，从已装插件修改才生成新 `plugin_uuid`（可选迁移在沙箱用旧数据副本实跑通过后才允许替换安装）；确认保留了 `as-*` 7 组创作台进度动效关键帧。
