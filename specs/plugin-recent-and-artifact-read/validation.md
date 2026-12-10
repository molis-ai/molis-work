# 验证记录

负责人：Codex。目标为功能可用，主会话负责 PR 合并。基线 `c670b6bf195df052f73e1fd101dfab46ad928593`，所有验证在独立工作树、隔离 Home 中进行。

## 首页最近

- Manifest `recent_event_kinds` 与事件 `event_kind` 匹配；未声明、窗口外、未来、失效来源不进入最近。首页与项目预览使用相同筛选结果。
- Coding 使用真实 SDK 持久轮次的 run_id/ended_at；两轮真实执行（本地模型替身）、改名、挂目标、再次开轮、SDK 重启及窗口过滤已验证。原事项线会话摘要保留。
- `agent.runs.finished` 只读已启动运行时，沿原 actor/project/plugin/install 归属检查；真实 Host 冷态调用启动计数为零。记忆冷态同样不启动运行时，启动后仍按当前空间和可读权限产生事件。
- 已启动的真实系统记忆查询经受控延迟跨过首页展示预算，隔离浏览器先看到首页，释放查询后同一页自动出现原记忆，点击进入项目记忆设置。原会话收到完成通知，另一会话未收到；领取没有新增记忆列表查询。
- 同一隔离 Chrome 的两个可见标签页共用一个登录会话，打开同一项目首页。分两次放行真实记忆查询：第一页显示时第二页仍等待，第二次放行后两页都显示。实际浏览器记录每页各发一次领取 HTTP 请求，两个读取标识不同，领取期间新增记忆列表查询为零。
- 无最近声明的受控慢源没有被首页调用，完整事项读取仍调用它；实际 HTTP 首页的其他展示分片正常返回，SCS-07/08 冷态断言保留。
- 注册了最近事件的慢源仍在等待时，真实 HTTP 首页显示正常事件和卡片，正常来源可单独刷新。慢源完成后原页面收到通知，按安装取回同一次调用的结果，保留正常来源。这条回归没有用睡眠模拟完成时刻。
- 隔离测试浏览器在 1440 与 390 宽度展示真实结束轮次，没有横向溢出，并通过 Host 重读打开原 Coding 会话。来自真实 SDK 记录。隔离浏览器也从「最近」点击可见项目记忆，确认打开当前项目的记忆设置。工作台脚本未声明名称检查通过。Todo 浏览器回归验证提醒和逾期事件只进入「最近」，没有声明概览的插件仍不显示概览卡。

对应：`home-event-actions`、`home-recent-declarations`、`home-recent-passive`、`coding-work-events`、`home-recent.e2e`、`security-invariants-surface-home-http`、`assistant-line`、`project-brief` 测试。

## 固定正文授权

- 直接调用、依赖目录、动作目录委托、查询委托及页面来源均检查消费链；成果与过程项的 type/schema 匹配放行，缺声明、错误版本、跨项目、伪造提供方、归档、撤权拒绝。
- 同 UUID 的 Home/项目及多 Host 安装不可借用 Manifest；Home 路由保留原签发身份，撤销原身份后拒绝。
- 安装身份链不可变；handler、availability、scene read/write 的插件可见上下文不含该链。改写回调视图无法移除 Host 持有的授权，执行中撤权阻断交付。
- 返回前复查绑定最初固定引用；提供方篡改入参转向另一可读版本后，归档原版本仍拒绝交付。
- 当前正文导出生产方是 Coding，平台 Shelf 的现有消费者继续按生产者 copy_out 授权；SDK 成果/过程项 read 的既有 consumes 检查保留。平台不加入消费插件白名单。
- 真实签名包从 Host 预览进入安装确认，展示 `example.report @2, example.step @1`。确认单布局、非可信点击拒绝和取消不安装均通过；单元回归覆盖类型文字转义。zh/en/ja 词包已更新。

对应：`plugin-artifact-document-authority`、`security-invariants-plugin-callback-context`、`security-invariants-plugin-action-delegation`、`plugin-action-query`、`action-authority-tail`、`shelf-coding-results-platform`、`plugin-trust-view`、`security-invariants-package-install-sheet.e2e`（PBU-47-6）测试。

## 工程检查与边界

全仓构建及本次后续受影响包构建通过；健康检查、包边界检查、lint、diff whitespace 检查通过。测试按机器槽分批运行，每批至多五个文件。提交后执行 secrets 检查。

`pnpm t1` 已执行，但 affected-tests 选出 950 个文件、估算 285 分钟，被仓库本机时长护栏拒绝；没有使用 allow-long，也没有本机运行 T2。上述定向回归不能标成完整 T1/Full 通过，完整回归留给 CI。

冷态 SDK 历史/记忆没有现成被动持久读取公共接口，本实现冷态返回空，已启动后展示；没有旁路读取 SDK 私有存储或为首页启动模型。未访问真实 Home，未调用外部真实模型，未完成一骏本人体验验收，未合并或发布。

## CI 安全分片收尾

在候选 `2b61eedfa4` 上，安全分片 1/5 报告两次失败。同步到 main `38c387c0c4` 时这两处仍在。UPP-34 复用 [#2960](https://github.com/molis-ai/molis-work/pull/2960) 的原修复 `abcf483eeb11`，用未来的提醒时刻检验休眠分区重新启用后的条目，保留原有状态和时间断言。

RAC2874 的签名后台命令在发起动作结束后继续执行。原先只在下次效果和定时检查时核对安装权限，中间发生的撤销和重新授权可能被跳过。运行中的命令现在订阅同一个 Home 的已提交撤权通知，复查该命令依赖的安装权限；缺权限就终止该次运行，清理订阅。回归覆盖撤销后先重新授权再释放任务，旧任务没有结果行或输出文件，新任务仍能写入。
