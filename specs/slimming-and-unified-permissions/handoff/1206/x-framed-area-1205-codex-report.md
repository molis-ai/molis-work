# 框区按可见范围挂载（Codex）

每页四个框区的上限已取消。占位进入可见范围时，工作台才创建控件。滚出时卸载，滚回来时按当前状态重建。整仓构建、包边界检查和健康检查均通过。浏览器端到端测试待验证。

## 提交

已生成提交对象 `975666c47ae074f9aa394053ae2a1959368ff824`，父提交为 `12720d89fdca`，涉及 14 个仓库文件。提交说明为「取消每页四个框区的上限，只挂载可见框区」，末行是 `Co-Authored-By: Codex <noreply@openai.com>`。

**目标分支尚未前移。** 沙箱拒绝在此工作树的 Git 元数据目录创建 `index.lock`。临时索引成功写出了提交对象，但普通提交写入 `COMMIT_EDITMSG` 和 Git 更新分支时创建 `HEAD.lock` 均遇到 `Operation not permitted`。分支 `x/113-x-framed-area-1205` 仍指向 `12720d89fdca`。工作树内容已逐文件与提交核对一致，原索引没有暂存项。

已保存可恢复这次提交的补丁，并用基线索引验证它能应用。已在当前工作树核对反向补丁可应用，检查过程不会改动文件。[提交补丁](./x-framed-area-1205-975666c47a.patch)

## 由拒变放

- **同一插件页面的第五个及后续框区可以打开。** 原来各类框区合计达到四个，下一次 `open()` 就返回 `null`。现在合法请求拿到框区，即使尚在屏幕外也能预留高度。依据是一骏 12 月 5 日的决定「去掉上限，只挂可见的」。

## 改动

插件框内沿现有位置上报通道通知工作台占位是否可见，包含插件自己的滚动容器。工作台再按插件框、窗口和外层裁剪范围判断是否挂载。连接卡、安装单、任务读取权限区和呈现挂载位共用这条路径。连接卡里尚未提交的输入在滚回时恢复。遮挡、重叠、真实点击、焦点和静止时间仍由可信父页面核对。[框区实现](/Users/yijun/code/molis-work/.claude/worktrees/113-x-framed-area-1205/apps/workbench/src/browser/plugin-frame/framed-area.ts) · [位置上报](/Users/yijun/code/molis-work/.claude/worktrees/113-x-framed-area-1205/apps/workbench/src/browser/plugin-frame/over-frame.ts)

更新了平台 UI、安装单和任务读取权限三处文档。三语词条中只找到仍在使用的「窗口太小」提示，没有专门的「框区已满」提示。

## 验证结果

| 验证 | 结果 |
| --- | --- |
| 整仓 `pnpm build` | 通过。首次卡在 Swift 编译器写入用户缓存，将模块缓存放入本次临时目录后完成整仓构建，最终代码也重新构建通过。 |
| `pnpm boundary:check` | 71 个包，0 个边界错误。 |
| `pnpm health:check` | 通过。按仓库默认与 `origin/main` 的合并基点核对。 |
| 生产挂载逻辑的内存检查 | 3 组通过，0 组失败。覆盖六个占位的高度与挂载切换、父页面裁剪与窄框恢复、位置消失与关闭后迟到的位置上报。DOM 几何与观察器通知由脚本模拟。 |
| 标准非浏览器测试入口 | 2 次启动失败，实际执行 0 条。`plugin-frame-browser-diagnostics.test.ts` 与 `security-invariants-task-grants-area.test.ts` 均在隔离环境初始化时遇到 `listen EPERM 127.0.0.1`，尚未进入断言。 |
| 浏览器端到端测试 | 执行 0 条。本机只找到日常 Chrome，独立测试 Chrome 不可用。新增用例和调整过的 Images 测试文件均通过 `node --check`。 |
| 三语与文案 | 翻译检查发现 0 个问题。文案巡检列出的 4 条提示均在本次改动之外。 |

新增的浏览器用例在插件内的滚动容器预留六个框区。它检查初始仅第一块挂载，滚到第五、第六块交界时只有这两块挂载，滚回后第一块重新创建 DOM，显示任务读取控件。真实浏览器中的滚动、裁剪与点击保护仍待实测。[新增用例](/Users/yijun/code/molis-work/.claude/worktrees/113-x-framed-area-1205/tests/security-invariants-task-grants-area.e2e.test.ts:573)

该浏览器测试文件的标准命令为 `node scripts/machine-slot.mjs run browser --label xf -- node scripts/run-tests.mjs tests/security-invariants-task-grants-area.e2e.test.ts`。

## 受影响的 S- 测试

- `S-task-grants-area TGA-01 TGA-06 TGA-07 TGA-11 TGA-12 TGA-16` 的测试正文已与基线逐字比对一致。第 159 行仍要求第五块被拒，第 164 行仍要求 DOM 中恰有四块。按新决定，第五块成功打开时会触发旧断言。此次没有该用例的实跑结果。[原断言](/Users/yijun/code/molis-work/.claude/worktrees/113-x-framed-area-1205/tests/security-invariants-task-grants-area.e2e.test.ts:159)
- 同文件的其他两条 S- 测试适配了真实卸载。包含 `TGA-10` 的用例现在要求控件离开 DOM，再检查恢复后的可见性与点击结果。包含 `TGA-13` 的用例在重新放置后等待读取权限行挂载，再检查授权状态。[隐藏与恢复](/Users/yijun/code/molis-work/.claude/worktrees/113-x-framed-area-1205/tests/security-invariants-task-grants-area.e2e.test.ts:232) · [授权状态](/Users/yijun/code/molis-work/.claude/worktrees/113-x-framed-area-1205/tests/security-invariants-task-grants-area.e2e.test.ts:414)
