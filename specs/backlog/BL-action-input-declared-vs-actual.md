# BL-action-input-declared-vs-actual

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-action-input-declared-vs-actual | 动作声明和处理器实际行为对不上的地方：一类是字段声明了、传了也没人读；一类是声明放行、处理器再拒绝。AI、流程和外部工具只看声明，会以为前一类有用，也会按后一类的声明传错。逐条定「删字段」「读起来」还是「写进声明」 | 第 56-3 批逐包迁移动作输入时查出（2026-12-12） | 待你决定 | 第 56-3 批只换类型，不改 schema 取值和行为；改声明或行为都要逐条定 | 无 | 中 | 各插件与模块的主人（执行会话待分配） |

## 声明了但没人读

| 动作 | 字段 | 现在怎样 |
| --- | --- | --- |
| `issues.update`、`issues.delete` | `expected_version` | 不读，后保存的为准；README 仍写「冲突不覆盖」 |
| Cognia `material.update` | `etag` | 不据此阻止覆盖 |
| 灵光 `update` | `expected_updated_at` | 不阻止覆盖；`discard`、`revert` 会核对 |
| `todo.onboarding.keep` | `expected_revision`（必填） | 不读 |
| `todo.composer.pick` | `near` | 不读 |
| `todo.events`、`inbox.events` | 时间窗口 | 校验格式，不按它筛选 |
| `git.reconcile-index` | `workspace_id`、`operation_id`（必填） | 只用 `review_id` |
| Coding `plans.save` | `expected_revision` | 不读；`plans.confirm` 反而要它，声明里没写 |
| `goals.progress.record` | `expected_goal_cursor` | 只影响重复提交的判定 |
| Form、PPT、Dataset 的保存 | 题目、页、列的 `order`，行列的版本戳 | 按数组位置重排，版本戳由存储维护 |
| Diff 的比较 | `change_index` | 只有 Coding 的变更集比较会读 |
| `feed.sources.register` | 目录 RSS 的 `name` | 不用 |
| `workflows.update` | 说明里写能改「说明」 | schema 和处理器都没有这个字段 |

## 声明放行，处理器再拒绝

| 动作 | 声明 | 实际 |
| --- | --- | --- |
| Shelf 资料、任务 | `size_bytes: 0`；任务可不带材料 | 只引用的文件要正数；必须选材料 |
| 成果外部导入 | `connection_id` 不限长 | 最多 100 |
| 角色导入三个动作（`characters.imports.file`、`imports.import`、`source.file`） | 只写了哪几个字段必填，没写类型 | 按文字和选择范围读取，编译器也核对不到 |
| 角色、Coding 会话标题 | 可以全是空白 | 拒绝 |
| Cognia 正文 | 按字符限长 | 另按字节限长，中文会更早到上限 |
| PPT 大纲 | `text`、`page_id` 都可省 | 必须给其中一个 |
| Pages `goal_id`、`room_checkpoint` | 按 Unicode 码点限长 | 按 UTF-16 长度；后者超了不报错，直接不存 |
| Pages 评论 | `anchor` 可省 | 新开一条评论时必填 |
| Pages 修改 | `edited_blocks` 可单独传 | 没有 `read_version` 时不起作用 |
| Images 生成 | 服务、任务编号和 API 地址不限长 | 分别最多 128、2048；`id` 与 `create_id` 不能同时给 |
| Git | `conflict` 可传空路径，`integration` 可传空文件表，暂存修订不限格式 | 都拒绝；修订要 64 位小写十六进制 |
| `goals.inputs.review_change` | 移除时 `observed_new_digest` 可省 | 必填 |
| Goals 读取 | `before_cursor` 可为 0，`read_cursor` 是任意数，配置 `fields` 可空 | 要正整数；要非负整数；至少一个字段 |
| Coding `plans.read` | 可只传 `revision` | 还要 `version_uuid` |
| Coding `writers.remove` | `operation_id` 最多 200 | 最多 80 |
| Coding `runs.start` | `task` 可省 | 普通启动必填 |
| `feed.sources.sync` | `idempotency_key` 最多 200 | 去空白后 8～128 位，限定字符 |
| `feed.sources.schedule` | 间隔从 1 分钟起 | 最少 5 分钟 |
| `feed.sources.register`、捕捉规则 | 只有 `kind` 必填；匹配条件可为空 | 按来源类型要别的字段；至少一个条件 |
| Schedule 任务 | `time`、`at` 都可省 | 按重复方式必填其一 |
| 判断规则 | Choice 可只有一个选项 | 至少两个 |
| `assistant.followups.add`、`assistant.methods.read` | 文字、角色编号可为空 | 拒绝；时间要在将来 |
| 任务板跳过、移出范围 | `reason` 可省 | 必填；第 56-3 批前会直接报程序错误，现在给「不能为空」的提示 |

## 声明里只写了外壳

| 动作 | 声明 | 实际 |
| --- | --- | --- |
| 助理面板的写入（`assistant.panel.*`，大多数，只有本机页面能调） | `body` 只写到「一个对象」 | 各字段由助理服务自己检查，类型由 `pageBody` 照接口指定，编译器核对不到；随 `117-2` 重写时把字段写进 schema |
| 首次引导的选来源、存草稿、采用（`onboarding.context.select`、`.draft`、`.adopt`） | 同上 | 各字段由引导流程自己检查 |
