# 去签名尾刀本机失败复验 · Codex

2026-12-05。工作树 `113-x-2517-61ab58`，分支 `x/113-x-designing-tail-1205`，起点与交付时的 HEAD 均为 `195b0693e2`。本轮修改保留在工作树，无暂存、提交或推送。

已修复代码包的执行边界、修复操作的目标核对、未清完的主人目录被重装接管，以及本人删除后同名重建技能复用旧身份。构建、包边界和健康检查通过。只有 RAC2866/RAC2870 的一条断言从拒绝改为允许，理由与证据单列在下文。扩展进程、真实 HTTP 和浏览器的完整回归仍待复验。[本机原始失败日志](./x-designing-tail-1-local-failures.md)

## 每条失败的结论

| 本机红项 | 原因 | 处理 |
| --- | --- | --- |
| UPP-21，Home 行出现 `host` | 分区夹具直接传了一个进程内的 `start` 函数，并把它加进 `installedByHand`。它没有安装包摘要和执行边界，所以 Runtime 落了默认值 `host`。实际代码包工厂原来已指定 `sandbox`，但 Runtime 对带包摘要的定义仍缺一道独立检查。 | **产品和夹具**。在安装、启动和恢复共用的身份检查中，带整包摘要的定义缺少 `sandbox` 或显式要求 `host` 均拒绝。包工厂直接绑定已批准摘要。分区用例改用实际保存的两个代码包和 ExtensionHost，按 Home 行读取旧 Manifest，再替换。保留对 Home 行、分区运行状态和分区库的原断言。 |
| B47-F3，损坏包的修复被放行 | HEAD 的第 292 行实际是改了目标显示版本后仍被接受。上一轮给目标比较加入整包摘要时漏掉了原来的版本字段。下一行还有独立的夹具问题，两次默认 `packageAuthor()` 生成的是完全相同的包。 | **产品和夹具**。修复先核对安装 ID、安装代次、设置行显示版本、Manifest 摘要和整包摘要；旧目标报 `plugin.install_replaced`。卸载也在撤下服务前复用该核对。替补包继续由包仓按原安装的完整摘要校验。夹具只替换入口字节，保持 UUID 和 Manifest 原样，实测报 `plugin.package_invalid`。显示版本只用于核对当前目标，正常替换允许显示版本相同。 |
| S-64 RAC-357-U1，project | 执行器清理失败后，项目的卸载行仍持有主人目录，且已选删除数据。独立 Runtime 的这条路径没有设置 Host 的清理错误码。旧夹具碰巧因作者字段改变而命中 Manifest 冲突，相同定义可能进入重装清理。 | **产品和夹具**。以原行的卸载状态、删除选择与仍持有目录判断清理未完。同 UUID 重装报 `plugin.uninstall_cleanup_pending`。运行时在注册定义、清理和保存前拒绝。安装确认同时核对 Home 行并在写包前复查，覆盖当前项目看不到旧行以及确认期间状态变化。 |
| S-64 RAC-357-U1，Home | Home 和项目共用上述 Runtime。原断言收到 Manifest 冲突的提示，无法证明同一个包也会被拒。 | **产品和夹具**。Home 同样保留目录与原记录，恢复路径后还须显式重试卸载。设置可以识别这类未完成的卸载。只要上次主动选择保留数据，同 UUID 仍可重装并读回自己的文件。 |
| SKL-41-2-AU-02，同名技能仍是 `alpha` | 旧算法优先把名称改写成 ID，仅用当前包和留存包里的技能防重。换包后旧摘要会被释放，已删除的 `alpha` 从查重集合里消失，旧草稿和使用记录却还在。 | **产品**。本人新建技能时使用 SDK 的 `mintAssetUuid()`。编辑沿用已有技能 ID。AU-02 原断言全部保留，分别覆盖包里还有其他技能、删空再重建两种情形。同步修了 AU-01 对旧 ID 外形的期望。 |
| RAC-2298，隔离状态重装 | 夹具对旧的平铺路径执行 `chmod`。即使补上摘要目录，把另一份代码覆盖进已批准目录，也会使包的实际内容与批准摘要不符。 | **仅夹具**。同一个包首次正常启动，写入笔记后从下一次启动起失败，真实 Runtime 的恢复重试使它进入隔离。再次安装的仍是最初那份字节。隔离状态、同意、数据和留存包断言均保留。 |
| B27-UN-01，改坏已留存的入口 | 用例取 `plugin-packages` 的第一个子目录，少了实际选中的摘要层。 | **仅夹具**。通过 `PluginPackageStore.load(plugin_uuid).directory` 找到当前安装选中的入口再修改。原损包诊断、设置行和卸载断言均保留。 |
| BL-915，卸载留存提示浏览器用例 | 本机日志停在第 69 行 `requiredHeadlessTestBrowser()`，当时包已安装，尚未执行页面断言。缺少 `MOLIS_WORK_TEST_CHROME` 指向的绝对专用浏览器路径。 | **环境**。核对了用例与页面的留存提示、重试按钮和目标提交逻辑。当前环境也没有配置专用浏览器，默认专用路径不存在，真实 HTTP 又受限。浏览器用例保留原样，页面操作尚未验证。 |
| sync-worker，找不到 `personal-sync-coordinator.js` | `a622841502` 和当前 HEAD 都有同路径的 `personal-sync-coordinator.ts`。引用它的 `runtime-personal-sync.ts` 两边是同一个 Git blob，一直使用 `.js` 说明符。上一轮只去掉了同步选择对象里的两个发布者字段。 | **启动环境**。直接用 Node 启动复现 `ERR_MODULE_NOT_FOUND`。项目测试入口使用 `node --import tsx --test`。用相同加载器可正常解析该夹具，并进入 Miniflare，随后在监听回环地址时遇到 `EPERM`。本轮未修改同步夹具或 worker。 |

### RAC2866/RAC2870 单列裁决

去签名前，`a622841502` 的第 214 行只把 `newPublisher()` 传给相同的 `partitionBundle`。它生成新的 Ed25519 密钥，插件 UUID、代码、分区、库声明和表结构都沿用默认值。到本轮起点，这里传两次默认 `packageAuthor()` 甚至得到相同内容。原来的 `plugin.definition_conflict` 专门拒绝另一发布者占用该身份。

**仅改用例**。现在让同 UUID 的作者显示名发生实际变化，经过预览和本人确认后，断言新整包摘要已生效、安装 ID 和代次保持、原库仍读出笔记 `one`。另一 UUID 读自己的库、另一分区无该库、Home 作用域、非法 DDL、跨表引用、查询写入和调用者权限等原断言全部保留。

## S-断言逐项差异

以下与本轮起点 `195b0693e2` 比较。

| 用例 | 旧 → 新 | 理由 |
| --- | --- | --- |
| UPP-21 / S-75 | Home 行 `execution === "sandbox"` → 同一断言，另核对初装、替换两次的整包摘要，以及替换后的 `sandbox`。过去靠模拟发行物提供旧 Manifest → 从 Home 安装表取回并核对旧设置键。 | 验证真正经过安装路径的代码包。原运行、库和行状态断言都在。 |
| 新增 S-75 身份回归 | 原无独立覆盖 → 分别用缺少边界、显式 `host` 的带摘要定义安装，都须报 `plugin.in_process_denied`，安装记录、同意、私有数据及执行器副作用快照不变。 | 防止夹具许可或默认值遮住 C-10。 |
| S-94 B47-F3 / B27-UN-01 | 原拒绝码、缺失入口零写入、原安装目标、授权、业务数据、重启恢复以及损包卸载断言 → 全部沿用。 | 更换输入的字节和实际损坏路径。 |
| S-64 RAC-357-U1，Home 和项目两条 | 另一作者的同 UUID 定义 → 原包原定义。预期 `plugin.definition_conflict` → `plugin.uninstall_cleanup_pending`，仍要求提示“还没清理完”。 | 原断言逐项比较所有安装行，核对链接外的文件、原目录内容、旁边安装和重试结果，这些均保留。 |
| S-64 RAC-357-U1，两个作用域、同进程与重启、原定义与新对象 | 重装遇到原路径问题报 `plugin.declaration_invalid` → 重装先报 `plugin.uninstall_cleanup_pending`。恢复路径后直接重装 → 仍须拒绝，显式重试卸载后才允许重装。原卸载自身遇到不安全路径时仍须报 `plugin.declaration_invalid`。 | 重装不能代上次卸载清目录。原先同时传入越权 grant 的 `plugin.grant_denied` 检查移到卸载重试成功后，保留该码并比较行、事件、KV、文件和启动次数。 |
| S-64 RAC-357-U1，缺少项目 KV 清理端口 | 恢复目录后直接验证缺端口 → 先验证待清理时拒绝重装、原行与文件未变；显式重试卸载后在原位置布置留存文件，再执行原来的缺端口断言。 | 原 `plugin.state_invalid`、未改行、未删文件和 KV 的断言保留。 |
| S-64 RAC-357-U1，KV 实际删除失败 | 恢复路径后直接触发 KV 故障 → 先显式重试卸载，核对目录已清但旧 KV 仍在，再触发同一只读 KV 故障。 | 仍要求 `plugin.executor_failed`、没有新安装代次、旧数据还在，恢复写权限后成功重试。 |
| 新增 S-64 安装确认回归 | 原无该交错 → 本项目不列旧行，确认等待期间 Home 表出现待清理行，以及该行已存在时再次确认，均须报 `plugin.uninstall_cleanup_pending`。 | 两次拒绝后比较整表，确认没有写包或调用项目安装。 |
| S-64 Manifest 冲突提示 | `同一插件的同一份内容不能对应不同 Manifest；请递增版本` → `同一插件的同一份内容不能对应不同 Manifest，请先确认要替换的内容`。 | 拒绝码仍为 `plugin.definition_conflict`。独立的不同 Manifest 重装拒绝用例通过。 |
| RAC2866/RAC2870 | 另一发布者必报 `plugin.definition_conflict` → 本人确认后采用新内容，保留安装身份及数据。 | 唯一从拒绝改成允许的断言，历史依据见上。 |
| S-skill-authoring AU-01 | ① 非拉丁名匹配 `skill-<8位十六进制>` → 合法资产 UUID。② 英文名等于 `meeting-notes` 且包显示 `2.0.0` → 第二个合法且不同的 UUID，显示仍为 `2.0.0`。③ 目录期望硬编码 `meeting-notes` → 使用第二次创建返回的 ID，技能修订与开关期望相同。 | 固定名称与随机八位均不能代表独立的长期身份。AU-02 的拒绝、历史、旧草稿、状态和两次重建断言原样保留。 |
| S-84 RAC-2298、浏览器 BL-915 | 原安全断言 → 原样保留。 | 隔离测试只改故障夹具；浏览器日志停在环境检查。 |

## 验证结果

使用 Node 24.15.0、pnpm 11.9.0。构建和检查经机器重任务槽串行运行。

| 检查 | 实际结果 |
| --- | --- |
| `pnpm build`、`pnpm boundary:check`、`pnpm health:check`、`git diff --check` | 均通过。boundary 检查 71 个包，错误 0。health 对照 `origin/main` 的 merge-base `b9062096` 通过。 |
| `pnpm typecheck:tests:check` | 未通过。与上一轮报告相同，18 个文件现有错误数下降，门禁要求记入受保护基线。唯一增长在 `tests/security-invariants-git-plugin-command-scope.test.ts:131`，TS2353，夹具的 `publisher.signature` 已不属于该类型。最终门禁未报告本轮改动文件新增错误。 |
| 仓库中可独立运行的定向用例 | 安装身份 11/11，UUID 安装、修复、替换和确认 6/6，卸载重试与并发 11/11，不同 Manifest 的重装拒绝 1/1，技能编写归属 5/5。原 S-64 文件中不需要工作进程的越界清理拒绝用例也通过。 |
| UPP-21 / B47-F3 补充验证 | 真分区平台、真 Home SQLite、两个实际代码包，在插件停用时替换，初装和替换后的 Home 行均为 `sandbox`，摘要与新旧设置键匹配。另经实际修复服务验证两个错误码和两次零写入，以原包交给包仓可精确恢复原入口字节。完整的工作进程启动和浏览器修复提交仍待复验。 |
| S-64 补充验证 | 在真实 Home 和项目目录制造临时删除失败，分别重开 Runtime，再装均被拒，整表和文件内容不变。恢复目录权限后仍须先重试卸载，成功后新一代可安装。另行选择保留数据则可重装读回。两种作用域均通过。另验证了设置入口可完成独立执行器遗留的卸载。 |
| SKL-41-2-AU-01 / AU-02 补充验证 | 保留两条原用例的全部断言，将请求流直接送入真实 `handlePluginTrustHttp`。采用、删除、权限、SQLite、草稿和使用记录走产品实现，2/2 通过。未经过 TCP 监听。 |
| 完整运行受限之处 | 标准 runner 在创建回环监听时遇到 `listen EPERM 127.0.0.1`。直接逐文件运行时，RAC2866/RAC2870、技能 HTTP 和浏览器 BL-915 也遇到监听拒绝。UPP-21、RAC-2298 与依赖工作进程的 S-64 用例在 macOS 嵌套 `sandbox-exec` 启动时报 `sandbox_apply: Operation not permitted`。B27-UN-01、B47-F3 分开重试仍在 Node 的 `InternalCallbackScope::Close` 原生断言退出，未取得业务断言结果。邻近的安装单及技能采用用例也遇到该原生退出。sync-worker 已越过模块加载，Miniflare 监听受限。 |

补充脚本和逐条原始输出在本轮临时目录，未加入仓库。对应命令、错误证据和可独立运行的用例名可从日志核对。[构建记录](/private/tmp/x-designing-tail-1b.6EsuQ4/build-final.log) · [健康门禁](/private/tmp/x-designing-tail-1b.6EsuQ4/health-final.log) · [最终测试类型门禁](/private/tmp/x-designing-tail-1b.6EsuQ4/types-final.log) · [分区替换](/private/tmp/x-designing-tail-1b.6EsuQ4/partition-cold.log) · [实际目录重试](/private/tmp/x-designing-tail-1b.6EsuQ4/scoped-folders.log) · [技能设置路由](/private/tmp/x-designing-tail-1b.6EsuQ4/skill-route.log)

本轮 diff 已核对，禁改的 VCS 声明与 S-git、SkillPackTrust、SkillRef 字段、OfferedRoleView.version、vendor、门禁与基线、CI 均无修改。
