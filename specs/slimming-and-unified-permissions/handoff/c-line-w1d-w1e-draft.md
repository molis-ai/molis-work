# C 线：W1-d（M-EFF）与 W1-e（M-PRN）给 P 线确认的草稿

2026-11-30，C 线据 `tooling/gates/actions/{actions,host-actions}.tsv` 整理（G1 合入前的现行快照）。数字都是快照里的现值。

## W1-d：`effect` 改成必填 `EffectClass`

**现状：** 内置 Manifest 动作 531 个，宿主动作 717 个。
- 明写或按名字推成 `irreversible` 的共 26 个。
- 其余是 `read` 或 `write`（`write` 包括按名字推出来的）。

### 1. 26 个 `irreversible`：建议全部归 `destructive`

这 26 个全是删本机数据，没有一个往外发。
- **插件动作：** `cognia.domain.delete`、`cognia.material.delete`、`cognia.source.delete`、`dataset.delete`、`feed.rules.delete`、`feed.sources.delete`、`form.delete`、`goals.artifact_inputs.remove`、`goals.deliverables.remove`、`images.connections.delete`、`images.jobs.delete`、`issues.delete`、`pages.delete`、`pages.discard`、`pages.folders.delete`、`ppt.delete`、`risk.links.remove`、`todo.items.delete`、`workflows.delete`。
- **宿主动作：** `connectors.connection.remove`、`functions.authoring.delete`、`memory.batch.apply`、`memory.scope.clear`、`memory.session.clear.apply`、`shelf.clipboard.delete`、`shelf.items.delete`。

请 P 线看三个拿不准的：
- `pages.discard`：丢弃草稿还是删页？
- `goals.*.remove` 与 `risk.links.remove`：是解除关联，还是删数据？如果只是解除关联、可以重新关联，应归 `local_write`。
- `memory.batch.apply`：批量里可能有删除，所以整个动作归 `destructive`。

### 2. `external_send`：现有动作里没有

外发今天不走具名动作，走三条路：
- MCP 工具调用（`mcp-tool:`）；
- 连接器的驱动调用；
- 插件自己联网（波 3 的 `local:network`）。

`C-08` 的「外发/破坏写」在那几层判。所以 M-EFF 不会把任何现有动作标成 `external_send`。今后真有往外发的动作，在定义处写明。

需要 P 线确认的一点：`form.publish`、`characters.publish`、`functions.authoring.publish` 都是发布到本机，不往外发，建议归 `local_write`。

### 3. `exec`（起进程）：候选，需 P 线逐个看处理器确认

不是本机写、而是直接起进程或跑命令的候选：
- **连接器：** `connectors.cli.install`、`connectors.cli.connect`、`connectors.local.execute`、`connectors.setup.execute`；
- **终端：** `shelf.terminal.open`；
- **Coding：** `coding.executor.run.start`、`coding.runs.start`、`coding.subtasks.command`；
- **Git：** `git.prepare-operation`、`git.writers.prepare`、`git.writers.integration.prepare`（如果确实跑 git）；
- **评测：** `evaluation.runs.execute`。

起 Agent 一轮的动作（`agent.run.start`、`agent.offers.run`、`characters.launch`、`workflows.instances.start`、`work-brief.next.run`、`images.jobs.start`）本身不起进程，建议归 `local_write`。那一轮里的命令由 Agent 工具链按 `exec:` 能力另行判断。

### 4. 其余

- `read` → `read`；
- 剩下的 `write` → `local_write`。
- 宿主动作里明写 `effect: "write"` 的（例如 `plugins.installed.uninstall` 删插件但留数据）照旧归 `local_write`。

**机械做法：** 每个动作定义写明 `effect`。
- 「不可逆」判断改为 `isIrreversible(effect) = effect === "external_send" || effect === "destructive"`；
- 删掉 `IRREVERSIBLE_ID` 按名字推；
- 删掉 `withActionEffect`，因为每个定义都写明了，就不再需要它。

## W1-e：`ActionCallContext.principal` 推法草稿

现有字段是 `audience`、`actor_kind`、`direct_person_entry`、`runtime_session_id`、`calling_plugin_id`（M-ID 后改名 `calling_plugin_uuid`）、`delegated_by`。

| 条件（按顺序取第一条） | principal |
| --- | --- |
| `audience: "user"` 且是本人直接入口（`direct_person_entry` 有值） | `{ kind: "human", entry }`：工作台 → `workbench`，桌面 → `desktop`，CLI/管理 MCP → `cli` |
| `audience: "user"`，没有直接入口（宿主代本人发起，例如管理工厂） | `{ kind: "human", entry: "cli" }`，待 P 线确认，也可能应归 `system` |
| `audience: "plugin"` | `{ kind: "plugin", plugin_uuid: calling_plugin_uuid }` |
| `audience: "agent"`，有子代理父轮次 | `{ kind: "subagent", parent_run_id }` |
| `audience: "agent"`，其余 | `{ kind: "assistant" }`；插件自己起的一轮走 `plugin`（设计稿 §2.2：不设 `coding` 主体） |
| `audience: "workflow"` | `{ kind: "workflow", workflow_id }`；定时任务触发的按 `scheduled_task`，看触发来源字段 |
| `audience: "mcp"` | `{ kind: "mcp_client", client_id: actor_id }` |
| 平台内部、无以上任何来源 | `{ kind: "system" }` |

**需 P 线定的两点：**
1. 宿主代本人做的调用（没有 `direct_person_entry`）算 `human` 还是 `system`。
2. 定时任务和工作流靠哪个字段区分。

---

## 2026-11-30 补充：按统筹要求细分（逐条看了动作的说明文字）

### W1-d：26 个 `irreversible` 的分法

**A. 确定是真实删除，归 `destructive`（C-08「真实删除」这一类）**

这些动作删本机数据，而且说明文字写明删了不能撤回，或者确实删了文件、凭据：

| 动作 | 依据（动作自己的说明） |
| --- | --- |
| `pages.delete` | 「永久删除……不能撤销」 |
| `todo.items.delete` | 「永久删除一件待办及其修改记录，不能撤销」 |
| `dataset.delete` | 删表及全部本机版本 |
| `form.delete` | 原子删除问卷和答卷 |
| `ppt.delete` | 删除演示稿 |
| `images.jobs.delete` | 删终态任务及本机图片文件 |
| `cognia.material.delete` | 删当前资料（已存的固定版本引用仍有效） |
| `cognia.source.delete` | 删来源及当前资料和预览 |
| `pages.discard` | 撤回刚新建、没改过的文档，**确实删除**（改过就不删） |
| `connectors.connection.remove` | 删本产品持有的凭据、协议配置和受管理的安装目录，「不能撤回」 |
| `images.connections.delete` | 删生图配置及绑定（保留生成历史和图片） |
| `shelf.items.delete` | 删置物架副本 |
| `shelf.clipboard.delete` | 删一条剪贴板历史 |
| `memory.scope.clear`、`memory.session.clear.apply` | 清记忆 |

**B. 确定不是删除，归 `local_write`**

只是解除关联，数据和记录都留着，可以重新关联。今天它们被标成 `irreversible`，只是因为名字里有 `remove`，被按名字推了出来。

| 动作 | 依据 |
| --- | --- |
| `goals.deliverables.remove` | 「成果本身不受影响，记录保留为历史」 |
| `goals.artifact_inputs.remove` | 「成果本身不受影响」 |
| `risk.links.remove` | 「去掉风险关联的一个对象」 |

**C. 拿不准，按更严一类归 `destructive`（单列，请 P 线看）**

| 动作 | 为什么拿不准 |
| --- | --- |
| `memory.batch.apply` | 一批里可能有删除，所以整个动作按删除算 |
| `cognia.domain.delete` | 领域本身删掉了，但资料转成「未分类」保留 |
| `pages.folders.delete` | 文件夹删掉了，但文档移回根目录保留 |
| `workflows.delete` | 「从列表移除，已有运行的历史保留」，没看出流程定义本身是不是真删 |
| `feed.rules.delete`、`feed.sources.delete`、`issues.delete`、`functions.authoring.delete` | 动作说明是语言键，处理器没有逐个看 |

**C-08 依据：**
- C-08 管「不可逆外发」和「真实删除」这两件，都要走同一条链。
- A 类与 C 类都进 `destructive`，判断「是否不可逆」时用 `isIrreversible(effect) = external_send || destructive`，与今天按 `irreversible` 判的范围相同，所以**不放宽任何一个**。
- 只有 B 类那 3 个从「不可逆」变成普通写。理由是它们本来就能撤回：重新关联即可，数据都在。
- `external_send` 现有动作里没有，外发在 MCP、连接器驱动、插件联网那几层判。

### W1-e：推法要改，单靠 `audience` 推不出来

用 `audience: "workflow"` 的不只工作流，至少还有四种调用方，见下表。所以只看 `audience` 推不出 `principal`。

| 调用方 | 位置 |
| --- | --- |
| 工作流引擎 | — |
| 插件动作目录的委托嵌套调用 | `plugin-action-delegation.ts` |
| 示例填充 | `demo-seed.ts`、`plugin-demo-seed.ts` |
| 插件通知投递 | `plugin-notification-delivery.ts` |

上下文里也没有区分「定时任务」和「工作流」的字段。

**建议：** 不靠推，而是在约 40 个构造点各自写明 `principal`。脚本只负责列出构造点、填上下表的默认值，人逐个看一遍。

| 调用方 | 填的 `principal` |
| --- | --- |
| 委托的嵌套调用 | 原调用者的 `principal` 原样带过去，再加 `delegated_by` |
| 示例填充、通知投递 | `system` |
| 工作流引擎 | `workflow` |
| 定时任务触发 | `scheduled_task` |

**拿不准，按更严一类处理：**
- 宿主代本人发起、但没有直接入口（`direct_person_entry`）的调用，先归 `system`，不归 `human`。`system` 不会让 `isDirectHuman()` 为真，所以是更严的一边。
- 每个构造点都要请 P 线确认。
