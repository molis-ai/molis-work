# Molis Work 本地插件样例

这个目录不在 production workspace，也不进入产品发布链。它是一个无版本号的插件样例，只导入公开 SDK，不读取仓库内部源码、用户文件或 Runtime 配置；不会请求网络或自动向 Team 分享。

同一份 Manifest 用 `connection_services` 声明本地服务 `sample-notes`，用 `integrations` 声明 `sample-results` 来源。`start` 一起返回 `sources["sample-results"]` 和动作处理器。轮询时读取保存计数，无需账号。

示例的 Manifest 注册四项核心动作：`health` 提供公开健康查询；`results.read` 读取本地用户的私人计数与最新个人 Artifact；`results.publish` 保存下一个版本；`results.preview` 把一个已保存的版本转成可读的文字，是产出的成果类型必须有的预览。处理器直接使用 Manifest 中的同一份合同，调用前后经过共同服务和安装权限校验。

它还声明内置插件能声明的那几样，用的是同一套 SDK 与合同（第 44 批 PEQ-05）：`notes.create` 是一个不收材料、带起点（`start`）的空白新建；`attach.*` 五个动作是平台形状的「挂到…」关系（`definePlacementRelationAction`，各自用 `placement_relation` 声明自己在关联 `note` 里的角色），别的对象可以挂到示例便笺上；`resume.summary` 给外部 Agent 接续会话时读；`notes.clear` 要本人在平台的可信决定里确认才执行，`notes.clear.review` 给出确认时看的原对象；`settings_entries` 声明一个设置节，读写走 `settings.read`、`settings.write`；并导出 `onDue` 演示 `services.due` 到期回调。同一关联的每个角色只由一个动作担任、必须有说明另一端是什么的 list，Manifest 在解析时整体检查，处理器用 `bindActionHandler` 按声明绑定。`tests/plugin-sample-equal-standing.test.ts` 在测试 Home 的项目里跑这个样例，核对本人能用到这些声明，并经 MCP 读它的接续摘要。

保存的版本是成果库里的成果，所以 Manifest 的 `artifacts.produces` 给这个类型写了显示名（`title`）和指向 `results.preview` 的 `preview`（[成果类型声明](../../docs/platform/PLUGIN-DEVELOPMENT.md#成果类型声明)）；解析 Manifest 时检查，缺了任何一项，`pack`、安装和本地开发运行都会拒绝。

每次 poll 调用同一个注册的 `results.publish`，按 type/schema 读回具体版本并保存原私人计数。UI 从 Manifest 的 `ui.locales` 读取独立的多语言词包（`locales/{en,zh,ja}.json`），用 `t` 按稳定键显示已保存数量。打包时带上整个 `locales/`，由 `molis-work plugin pack` 检查。崩溃后恢复原计数；卸载撤回动作和 UI，已交换的 Artifact 不删除。

健康查询可以单独授权给 MCP/工作流。个人结果的两项动作仅允许本地用户入口，并通过 `bindOwnerPluginAction` 检查真实调用者，不能用外部客户端身份借用启动用户的个人数据。这个样例不宣称已解决跨调用者的个人 Artifact 归属。

## 已验证的运行方式

直接运行方式见[插件开发指南](../../docs/platform/PLUGIN-DEVELOPMENT.md)：`molis-work plugin dev` 接受源码目录与独立开发状态目录。构建后也可运行 `node --import tsx --test tests/plugin-sample.e2e.test.ts`，测试实际执行 CLI `create`/`pack`、pnpm pack、离线安装 SDK/Contracts tarball，并通过应用 CLI 在独立进程运行、恢复计数，核对权限拒绝与普通目录保护。另一条真实 Host 调用链验证 crash/recover/uninstall。

SDK 当前版本为仓库开发版本 0.0.0，尚未宣称发布到 npm；请安装同一次构建得到的本地 tarball，不要依赖 registry 上存在同名发行物。

## 模块分工

- Plugin SDK：作者 API 与 Manifest 定义。
- Plugin Runtime：安装身份、权限、生命周期与私有存储。
- 官方 Artifacts Plugin：绑定当前用户/项目后生产、消费具体版本；内容规则仍由 Artifacts Module 维护。
- UI Host：注册与挂载，Local Host 在停止/失败时撤销 UI。

完整范围和未完成项见 [DV3 工作计划](../../specs/molis-work-architecture-reorganization/dv3-work-plan.md)。这不是整体产品用户 E2E 的替代品。

The result machine is declared in `manifest.json`. Its initial `empty` state and subsequent `saved` state both come from the persisted private counter. The publish action checks the transition with the SDK before writing. `molis-work plugin pack` reports advisories for declared machines and manifest fields.
