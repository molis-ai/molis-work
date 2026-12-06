# 第 113 批 Issues 刷新与分页交接

负责人为 Issues 执行写手，合入与运行验证归统筹。改动已留在指定工作树 `113-pl-issues-1205`。实际分支是 `b/113-pl-issues-1205`，任务单写的是 `a/113-a-1205`。开始时工作树干净，HEAD 与本地 `origin/main` 均为 `f719856204`。

## 实现与位置

| 位置 | 行为 |
| --- | --- |
| [plugins/native/issues/src/manifest.ts:54](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/manifest.ts:54>)、[plugins/native/issues/src/manifest.ts:55](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/manifest.ts:55>) | 工作区主页面和录入侧栏分别声明 `refresh.revalidate_on_visible: true`，恢复各自原有的切回重读行为。两处都只读本地分区。 |
| [plugins/native/issues/src/browser/client.ts:57](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/browser/client.ts:57>)、[plugins/native/issues/src/browser/client.ts:131](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/browser/client.ts:131>) | 挂载时读首页数据并登记 `host.onRefresh`，订阅随挂载释放。失效按主题和 Issue ID 分发。在详情里收到其他记录的通知时，记下待刷的行，返回列表再读。没有 target 时重读已展开的列表及打开的只读详情。 |
| [plugins/native/issues/src/browser/list.ts:48](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/browser/list.ts:48>)、[plugins/native/issues/src/browser/list.ts:72](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/browser/list.ts:72>)、[plugins/native/issues/src/browser/list.ts:90](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/browser/list.ts:90>) | 已显示的记录按 ID 获取摘要，删除的行就地移除。新记录可能改变列表构成，排序键变化可能移动记录，两种情况均按库中顺序读到已展开的范围。「加载更多」与刷新顺序执行，本页保存或撤销若在读取中完成，迟到的结果会重新核对。 |
| [plugins/native/issues/src/browser/detail.ts:13](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/browser/detail.ts:13>)、[plugins/native/issues/src/browser/detail.ts:72](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/browser/detail.ts:72>)、[plugins/native/issues/src/browser/detail.ts:114](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/browser/detail.ts:114>) | 详情只重读正在看的记录。返回时复核挂载、选择和编辑状态，后台更新保留焦点与滚动位置。删除或失去读取权时回列表并说明原因。编辑保留输入和原版本，取消或无修改保存时核对最新详情。 |
| [plugins/native/issues/src/browser/types.ts:21](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/browser/types.ts:21>)、[plugins/native/issues/src/browser/types.ts:85](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/browser/types.ts:85>)、[plugins/native/issues/src/browser/page.ts:17](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/browser/page.ts:17>)、[plugins/native/issues/src/browser/page.ts:71](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/browser/page.ts:71>)、[plugins/native/issues/src/browser/request.ts:14](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/browser/request.ts:14>) | 订阅签名取自公开 `UiPluginClientHost`。列表记字符串游标和待刷 ID，详情与列表把 `RefreshEvent.signal` 一直传到 `molisWorkRequest`。中止后的成功回包和错误都跳过界面写入。 |
| [plugins/native/issues/src/actions.ts:14](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/actions.ts:14>)、[plugins/native/issues/src/actions.ts:45](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/actions.ts:45>)、[plugins/native/issues/src/plugin.ts:24](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/plugin.ts:24>)、[plugins/native/issues/src/store.ts:24](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/store.ts:24>)、[plugins/native/issues/src/store.ts:57](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/store.ts:57>) | 动作 Schema、GET 路由和数据库采用同一种分页格式。新增可选的 `id` 筛选，精准刷新一行只需摘要，截图正文仍由详情读。所有筛选和游标条件都与当前记录人条件同时生效。 |
| [plugins/native/issues/README.md:20](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/README.md:20>) | 记录公共分页格式、页大小、单行摘要、两个视图收到通知后的行为和编辑保护。 |

## 刷新与失效声明的取舍

- `ui.views[issues]` 显示已存记录，`ui.views[capture]` 也显示同一分区的记录，二者各自需要在重新可见时读本地库。`directory` 只提供导航。现有窗口焦点回调负责把光标送到输入框。两处视图都没有周期读取、焦点读取或拉远端的需求，因而只声明可见性字段。
- 没有新增动作 `invalidates` 字段。创建、编辑、删除、撤销、手动存入草稿，以及起名后成功存入，影响同分区 Issues 自己的视图。按 7.1 由宿主默认发 `self`，普通写入结果提供 `id`，起名存入的结果提供 `issue.id`。X1 从这些结果产生 `{ kind: "issue", id }`，发起页面显示命令回执，其他页面处理通知。[apps/local-host/src/plugin-refresh.ts:28](</Users/yijun/code/molis-work/.claude/worktrees/113-x1-1205/apps/local-host/src/plugin-refresh.ts:28>)、[packages/contracts/src/platform/action-subjects.ts:118](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/packages/contracts/src/platform/action-subjects.ts:118>)
- 准备草稿、取消草稿、建议标题、起名返回追问，以及重复取回已经保存的草稿，都没有额外的聚合面需要唤醒。这些成功命令继续服从宿主的 `self` 默认值。没有对象 ID 的成功回执可能产生一次整面重读。插件没有另发 `services.ui.invalidate` 或 `host.invalidate`，避免同一次命令发出第二份通知。
- Manifest 没有首页供数、`overview_projection`、搜索数据源、主线或徽标查询。登记的 `searchRow` 用于定位已打开页面里的行，侧栏状态点来自本页正在整理或待补充的草稿。两者都不构成聚合数据源。[plugins/native/issues/src/registration.ts:13](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/registration.ts:13>)、[plugins/native/issues/src/browser/list.ts:35](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/browser/list.ts:35>)

## 分页与清理

- 唯一的列表查询 `issues.list@1` 原本就按创建时间和 ID 做键集分页。本次把私有 `limit` 和对象游标改为公共 `PageRequest` 的 `page_size`、`cursor`，输出直接使用 `Page<IssueSummary>`。默认一页 50 条，允许 1 到 100 条，只限制单次读取量。SQL 多读一条判断是否还有下一页，末页返回 `next_cursor: null`。调用方原样回传游标，即使上一页最后一行已删除，仍可继续。`issues.read@1` 一次读一个 ID，其余都是命令。
- 删除浏览器和路由对游标的二次 JSON 编解码、私有 `IssueCursor` 形状、输出 Schema 的重复 100 条上限、旧的列表读取序号、`whenVisible` 重读和全局 `molis:assistant-effect` 监听。回归用例改走刷新订阅。待整理行的首行预览交给已有 CSS 换行裁剪，移除了固定 90 字截断。[plugins/native/issues/src/browser/list.ts:25](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/browser/list.ts:25>)、[plugins/native/issues/src/styles.ts:26](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/styles.ts:26>)
- 旧刷新路径没有专用三语词条。读失败、重试、记录消失的词条仍用于实际错误状态。录入与重新整理的超时处理、提示消失计时都与视图轮询无关。

## 验证与测试交接

本地仅做静态自查。Node 为 `v24.15.0`。核对了 `platform/refresh` 的包导出、C1 的 `UiRequestInit.signal` 和 `UiPluginClientHost.onRefresh`、X1 子帧的实际注册及释放路径。`git diff --check` 通过，旧刷新入口和旧游标调用在 Issues 范围内均无残留。仓库 diff 只涉及 Issues 包及下面两份原有测试。仓库没有 `tooling/gates/api/plugins/native/issues/` 快照。

| 统筹优先运行 | 覆盖的行为 |
| --- | --- |
| [tests/issue-home.test.ts:91](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/tests/issue-home.test.ts:91>) | 同一时间的记录按 ID 稳定排序，按类型分页，插入新记录和删除游标所在行后还能接着翻到末页。验证单 ID 摘要、所有者隔离、无效游标及原页大小上限。 |
| [tests/issue-page.e2e.test.ts:47](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/tests/issue-page.e2e.test.ts:47>)、[tests/issue-page.e2e.test.ts:189](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/tests/issue-page.e2e.test.ts:189>) | 真实命令推动打开的页面更新，加载更多走真实单条分页，隐藏后补读、卸载后停止、重复挂载仍只读一次。还覆盖对象级摘要和详情、编辑时的外部更新、外部删除，以及中止后迟到的回包。 |

其余回归文件均在 `tests/` 下。

- 动作、助理与数据接线用 `issue-home-runtime.test.ts`、`issue-capture.test.ts`、`issue-naming.test.ts`、`issue-assistant.test.ts`、`issues-client-bundle.test.ts`、`issues-replication.test.ts`。
- 页面与录入用 `issue-capture-page.e2e.test.ts`、`issue-manual-save.e2e.test.ts`、`issue-global-navigation.e2e.test.ts`、`issue-clarification-page.e2e.test.ts`、`issue-draft-preview.e2e.test.ts`、`issue-restore-readiness.e2e.test.ts`、`issue-reorganize.e2e.test.ts`、`issue-home-locale.e2e.test.ts`。

类型检查、构建、运行测试与完整评审均待统筹合入 X1 后执行。本次没有产生运行结果或 `S-` 用例失败记录。

## 平台缺口与存疑

1. **X1 匹配复用同一 contribution 的视图时有歧义。** Issues 的声明顺序为 `directory`、`issues`、`capture`，三者的 `contribution_id` 相同。X1 将全部声明按原序送给浏览器，浏览器先按 contribution 取第一个匹配项，再以侧栏视图名或包名兜底。主页面携带该 contribution 时会匹配到 `directory`，因此可能漏掉重新可见时的读取及 `view:issues` 定向通知。`self` 的匹配不依赖视图名。统筹可分别验证主页面和侧栏在没有写入时隐藏再显示是否读一次，再检查单发对应 `view:<id>` 时是否只唤醒该视图。通用视图定位归 X1。[plugins/native/issues/src/manifest.ts:53](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/manifest.ts:53>)、[apps/local-host/src/plugin-page-authority.ts:234](</Users/yijun/code/molis-work/.claude/worktrees/113-x1-1205/apps/local-host/src/plugin-page-authority.ts:234>)、[apps/workbench/src/browser/plugin-frame/view.ts:193](</Users/yijun/code/molis-work/.claude/worktrees/113-x1-1205/apps/workbench/src/browser/plugin-frame/view.ts:193>)、[apps/workbench/src/browser/plugin-frame/view.ts:255](</Users/yijun/code/molis-work/.claude/worktrees/113-x1-1205/apps/workbench/src/browser/plugin-frame/view.ts:255>)
2. 手册合入时，`ui.md` 可把普通视图重读的旧可见性轮询示例统一换成 `onRefresh` 的初读、取消和定向读法。`elements.md` 已写明成功命令默认刷新自己的视图。[skills/molis-plugin-dev/ui.md:193](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/skills/molis-plugin-dev/ui.md:193>)、[skills/molis-plugin-dev/elements.md:104](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/skills/molis-plugin-dev/elements.md:104>)
3. 列表以外另见截图导入时将文件名裁到 200 字符，写入动作也有对应名称规则。本线只涉及刷新与列表协议，附件写入约束留给统筹归线。[plugins/native/issues/src/browser/images.ts:46](</Users/yijun/code/molis-work/.claude/worktrees/113-pl-issues-1205/plugins/native/issues/src/browser/images.ts:46>)

