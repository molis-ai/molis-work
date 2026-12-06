# MCP 接入

> **决定 70（2026-11-28）口径切换声明**：新代码与评审一律以 [`AGENTS.md`](../AGENTS.md)、[决定 70](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) 与 [瘦身与统一权限总规范](../specs/slimming-and-unified-permissions/spec.md) 为准。
> 核心收口：外部 MCP 客户端接入后按 `UnifiedPermissionService` 同域默认继承只读与安全写动作（`via: "scope_default"`，`BLIND-14`），默认支持工作区 `workspace_default` 绑定并在首次工具调用时隐式完成上下文解析（免手工重复调用 `context_resolve`），工具名取消 `__v1` 版本后缀、同名插件按 `__<uuid8>` 区分（`S12`），出站 MCP Client 收敛为单一引擎与单表（`D5-01`）。
> 本文中涉及旧 `context_resolve` 手工前置、`__v1` 版本后缀与逐动作手动赋权的描述仅为过渡期现役记录，将于 `113-3`～`113-6` 随代码同步更新。

独立客户端连接：更新到 D0071 修复后，已有 Runtime 须在设置中重新接入并重启 MCP。凭据由确认接入生成，保存在安装 Home 的私有配置目录，不填写在 Runtime 配置中；移除接入即撤销。仅持 Home 主令牌的动作网关请求不能选择客户端身份。Home 快照不携带该凭据，恢复后须重新接入。工具名与动作合同不变。

Runtime 经 MCP 连接 Molis Work 的项目。Runtime 消费 `molis_work_v1_context_resolve` 返回的公开状态、项目身份和连接，不读取 catalog 或数据库路径，也不从仓库名推断项目。已绑定 Session 或唯一、已验证 workspace membership 可以只读恢复；候选本身不授权绑定。

## Runtime 工作入口绑定（推荐）

Runtime 宿主只在自己能保证稳定性的情况下提供 Session ID；它不是 Git 地址、目录名、仓库结构或模型从对话中推断的字符串。Molis Work 支持任意 MCP Runtime 在每次 `tools/call` 的 `_meta.threadId`、`_meta.sessionId` 或 `_meta["molis-work/sessionId"]` 中提供 Session ID，也支持 Claude Code 等 adapter 的稳定环境信号；普通工具参数不会被当成宿主身份。同一个长驻 MCP 进程收到不同 Session ID 时会清掉前一个 Session 的连接。没有 Session ID 时，Molis Work 仍可把 canonical workspace 用于查找历史候选，但绝不把目录或 MCP 进程伪装成 Session。一个 workspace 可关联多个 `project_id`；普通选择不自动设默认。

安装本身不会写入 Runtime 配置。Codex 和 Claude Code 应由用户在接入预览中确认后使用稳定 launcher；其他 Runtime host 可以显式提供同一组环境值：

```bash
MOLIS_WORK_HOME="$HOME/.molis-work" \
MOLIS_WORK_RUNTIME_ID="<runtime-id>" \
MOLIS_WORK_WORK_CONTEXT_ID="<宿主提供的稳定工作入口 ID>" \
MOLIS_WORK_WORK_CONTEXT_STABLE="true" \
MOLIS_WORK_WEB_URL="http://127.0.0.1:4173" \
MOLIS_WORK_MCP_AUDIENCE="runtime" \
"$HOME/.molis-work/bin/molis-work-mcp"
```

这个 MCP 进程启动时仍是“未连接项目”状态，不会自动打开任何项目或插件视图。Runtime 先调用 `molis_work_v1_context_resolve`：

> **宿主身份**：Molis Work 优先读取单次调用 `_meta["molis-work/sessionId"]`、`_meta.threadId`、`_meta.sessionId`，再沿用宿主启动时提供的身份。是否提供这些字段由 Runtime host 决定；不能假设所有版本都会提供。没有 Session 信号时，唯一已验证 workspace membership 仍可只读恢复；其他情况按返回的候选/未绑定状态处理。

- `bound`：返回唯一项目与固定连接。后续普通调用省略 `project_id` 和操作者字段，由Host从该连接与Session注入；记录某个Goal时仍明确传 `goal_id`。
- `suggested`：新 Session 有 workspace 历史或其他宿主线索。结果只含候选项目和不泄露原始路径的通用原因，没有项目连接。若当前用户消息已经明确要求用 Molis Work 连接或推进一个已命名项目，且返回的现有项目中只有一个无歧义匹配，Runtime 直接调用 `context_bind`；否则才展示候选并询问。
- `unbound`：返回 `missing_stable_context` 或 `unknown_context`，不连接任何项目；同样先复用当前消息中对一个现有项目的明确选择，否则展示项目列表并询问选择或新建。
- 用户明确拒绝某个 `suggested` 候选时，Runtime 调用 `molis_work_v1_context_reject_suggestion` 并传入 `user_confirmed=true`。它只在这个 Session 不再提示该候选，随后可返回另一个候选或显式的项目列表／新建路径；不会解绑、删除或影响其他 Session。
- 用户明确选定已有项目后，Runtime 调用 `molis_work_v1_context_bind`，传入 `user_confirmed=true`。有稳定 Session 时可使用 `binding_scope=session`；workspace 只记录关联，不保存目录默认。切换已绑定项目还需明确的切换授权与 `rebind_confirmed=true`。不要发送已移除的 `workspace_default`。
- 用户在当前对话明确要求新建一个命名项目后，Runtime 调用 `molis_work_v1_context_create_and_bind` 并传入 `user_confirmed=true`、项目名称和幂等键。它只在 `~/.molis-work` 创建项目 DB 并绑定；失败不会留下孤儿项目。
- 用户要求查看项目时，Runtime 调用 `molis_work_v1_context_list_projects`；它不暴露数据库路径，也不改变当前连接。
- 用户明确要求仅解绑当前工作入口时，Runtime 调用 `molis_work_v1_context_unbind` 并传入 `user_confirmed=true`。它不删除项目、DB 或其他 Runtime 的绑定。
- 用户要解除当前目录与某个项目的长期关联时，Runtime 调用同一个工具，再传 `binding_scope=workspace` 和 `project_id`。工具只解除工具带进来的关联。用户本人建的目录关系不解除：返回 `changed=false`、`unbound_project=null` 和 `kept`（`work.context.person_relation_kept`），Runtime 转告用户到项目设置里解除，不说成已解除。
- 删除项目及其 DB 是另一项单独确认：用户明确点名项目并确认删除后，Runtime 调用 `molis_work_v1_project_delete` 并传入 `delete_confirmed=true` 和幂等键。成功后返回删除收据（含各插件数据所有者的清理步骤，未完成的步骤用同一个幂等键重试），Runtime 不能继续使用旧连接。各插件为这个项目保存的数据（文稿、问卷与回答、待办、记忆、助理工作等）一并删除。Molis Work 正在运行时，stdio MCP 把删除交给它执行（项目的终端和运行环境都在它那里）：项目里还有正在运行的终端时拒绝（`catalog.project_terminal_live`，请用户先关闭终端，再用同一个幂等键重试），否则它先释放项目的运行环境再删除，记忆一步也由它当场完成。Molis Work 没有运行时，MCP 进程自己删除（此时没有终端可检查）：记忆放在 Agent 执行服务里，MCP 进程不运行它，所以 Home 里有 Agent 运行环境时这一步留在收据里（pending），由之后运行的 Molis Work 接着清理（它启动时和运行中每分钟做一次），收据完成之前不能把它当作已经删净；Molis Work 没有运行时，用同一个幂等键重试也只会得到同样的 pending。MCP 入口不删默认位置（`outputs/<项目>`）里的文件：结果里的 `kept_output_directory` 指明留下的文件夹位置。

Web 是可选查看和用户确认界面，不是连接项目或推进 Goal 的前置条件。浏览页面不会绑定 Runtime；项目设置管理 Session 关联与 workspace membership，不保存目录默认项目。项目创建、Runtime 配置、解除关联与删除仍各有自己的授权。

## 当前工具

`molis-work-mcp` 对 Runtime 只有两类工具，受信管理入口另有第三类：

- **连接工具**（平台工具，名称以 `molis_work_v1_` 开头）：`context_resolve`、`context_list_projects`、`context_reject_suggestion`、`context_bind`、`context_unbind`、`context_create_and_bind`、`project_delete`。连接工具不收 `actor_id`：宿主记录这次调用的 MCP 客户端与 Runtime 会话（`runtime:<runtime_id>:<会话>`；宿主没有声明稳定会话时只记 `runtime:<runtime_id>`），参数里带了身份字段会被 `mcp.unexpected_field` 拒绝，什么也不写。
- **动作工具**：系统同一能力注册表里的每个动作，名称是 `molis_work_v1_action_<动作>__v<版本>`，例如 `molis_work_v1_action_goals.list__v1`。两个插件有同名同版本的动作时，只有撞名的这几个工具在动作前加上提供方编号（`molis_work_v1_action_<提供方>.<动作>__v<版本>`），描述里写明提供方，其余工具名不变。Goals、判断规则和各插件的能力都只经这一种方式对外。
- **管理工具**（`MOLIS_WORK_MCP_AUDIENCE=management`）提供平台审查工具 `molis_work_v1_review_request` 和 `molis_work_v1_review_decide`。插件不再声明管理工具（第 44B 批删掉了 `management_actions` 与 Goals 的 `molis_work_v1_initialize`）：要用插件动作的客户端和别的客户端一样，按授权调动作工具。项目审批由平台把决定送到原动作提供方，同一入口适用于各插件。

动作工具只在用户为这个客户端、这个范围（全局或某个项目）逐项授权后出现。在「能力 → 对外接入」选择客户端和范围，可按名称或来源搜索、查看所需权限并逐项授权或撤销。授权准确绑定能力版本与提供方；发现和每次实际执行都检查最新授权，撤销后原连接的下一次调用也会被拒绝；客户端自己的工具列表可能需要刷新。项目绑定本身不授予任何动作。 在途搜索与已受理后台任务保留这次受理时的原精确授权代次；撤销后同值重新授权只对新受理调用生效，无关授权编辑和幂等保存不会打断合法调用。错版的授权配置由统一离线维护窗口处理，运行时拒绝并保留原件。

`goals.events.list`、`goals.events.latest`、`goals.events.read` 的输出包含 `input_acknowledged` 系统记录。

常用的 Goals 动作：

| 用途 | 动作 |
| --- | --- |
| 发现、创建与状态 | `goals.list`、`goals.create`、`goals.state.read` |
| 普通记录与历史 | `goals.note`、`goals.events.configure`、`goals.events.report`、`goals.progress.record`、`goals.events.acknowledge`（读到本人的笔记、要求或决定后说明怎么处理；只给 MCP 与助理、Agent）、`goals.events.list`、`goals.events.read` |
| 约定、决定与收尾 | `goals.concerns.apply`、`goals.decisions.request`、`goals.decisions.cite`、`goals.agreement.set`、`goals.closure.submit`、`goals.work.resume` |
| 结构提案 | `goals.tree.submit`、`goals.tree.read`、`goals.tree.check` |
| 图检查与影响 | `goals.planning.impact`、`goals.planning.graph.check`（规划方法是技能目录里的技能，由 Molis Work 里的助理和 Coding 按任务选用；技能目录的动作不是 MCP 工具，外部 Runtime 读不到） |
| 回收站 | `goals.trash.set`（`trashed` 为真移入、为假恢复）、`goals.trash.list` |

项目指导是平台的，不随 Goals：`projects.guidance.read`、`projects.guidance.add`、`projects.guidance.update`（写入要本人看过原文并同意）。

已精确授权的动作暂不可用时，`tools/list` 隐藏它；调用原工具名仍交给 Host 判断，返回同一原因和稳定错误码（例如 `actions.plugin_disabled`），并在这次操作留行时附可查询的诊断编号。未知、未授权、撤权或 provider/version 不匹配的名字仍在 MCP 入口拒绝，不恢复管理工具权限。

修改已有对象时，动作schema声明了读取版本（`expected_version`、`expected_revision`、`expected_revisions`、`expected_updated_at`）就建议带上读到的值：带了而对象已被别人改过，由对象的主人拒绝，原事实不变，先重新读取再决定是否提交。平台不强制带版本：schema 写成可选的不带也能提交。实际schema允许的`expected_revision: null`仍表示create-if-absent。

动作的输入只含业务字段：项目、操作者和创建渠道由宿主从连接与会话注入，不接受 `project_id`、数据库路径、Web URL、`actor_id` / `actor_kind` / `runtime_actor_id`、`source_kind`。Runtime 写入时，宿主用会话身份生成审计作者（`runtime:<runtime_id>:<会话>`），没有稳定会话身份时写入被拒绝。

最短工作路径是 `goals.create` → `goals.note`，无需类型或规划。需要结构化结果时用 `goals.events.configure` / `goals.events.report`。报告可以含多个事实和进展，整批有效才保存，回执给出当前状态、差距和游标。

用户在受保护的 Web 或管理入口作出决定。管理 MCP 先调用 `molis_work_v1_review_request`，传入原动作的 `action` 和 `request_id`，或直接传 `reference` 回看。同一请求有多个可能的业务效果时，先在只读调用中提交本人选定的 `draft`。确认当前选项之后，调用 `molis_work_v1_review_decide` 并传同一 `reference`、`choice_id` 和 `request_key`，可以附备注。原版本、项目、安装、授权与规则仍有效时才执行；原操作编号的相同重试返回原回执。身份和出处由 Host 注入。Runtime 可请求或引用已保存的决定。管理工具使用显式 `database_path` 或 `MOLIS_WORK_DATABASE` 指定项目库。

服务不可用时报告失败，不切换数据库、改 URL 或使用 CLI 兜底。`mcp.context_refresh_required` 仅要求只读 `context_resolve`：返回 bound 后用原 idempotency_key 原样重试；未绑定则按项目选择流程处理。

插件不另外登记 MCP 工具：插件在 Manifest 里声明的动作就是它对外的能力，见 [Plugin 开发](platform/PLUGIN-DEVELOPMENT.md)。

## 出错时的诊断编号

每条 `tools/call` 是一次操作，Molis Work 给它一个编号（`call_id`，界面上叫「诊断编号」）：这次操作引起的所有调用在调用记录里共用它。编号只由 Molis Work 给，不读工具参数、`_meta` 或请求里自带的值；它不是身份，不授予任何权限。

- 失败时，错误文本末尾的 JSON 里有 `call_id`，例如 `{"code":"actions.input_invalid","call_id":"…"}`；留了调用记录的命令成功时，结果的 `_meta["molis-work/callId"]` 有它。
- 只有这次操作在调用记录里留了行才给编号：命令（成功或失败）、处理器之前就被拒绝的调用（记为「未执行」）、失败的读取。读取成功不留行，什么都不带；还没走到动作的失败（例如工具未授权、`mcp.tool_unknown`、常驻服务不在）也没有编号。
- 向用户报告失败时把编号（至少前 6 位）和错误码一起带上，用户和维护者据此在 Molis Work 的调用记录里找到这次操作的每一步（界面上按编号查找随后续版本）。
- 常驻服务和 `molis-work-mcp` 进程要是同一个版本：旧版本的 MCP 进程调用动作时不带编号，会被新版常驻服务以 `actions.input_invalid` 拒绝，重启 MCP 进程即可。

错误响应的 text 是一份 JSON `{ error, code, details?, call_id? }`，标准动作、上下文与管理工具共用现行格式。旧的文本前缀/末行 JSON 与 message 字段已退役；owner 的 current_version、fields、recovery 等保留在 details，code 与真实已记录的 call_id 由出口给出。没有调用记录就没有编号。

Goals 事件拒绝的现行 code 使用 goals.<原前缀>.<原因>，例如 goals.event_config.version_conflict、goals.event_progress.stale_goal、goals.event_http.unexpected_field。消息、kind 与 details 保持原含义；不读取或返回旧前缀。

规划 issue.code 的现行 enum 为 goals.planning.*；包含该输出的 goals.planning.impact、goals.planning.graph.check、goals.tree.check、goals.tree.decide 均为版本1。MCP树检查名为 molis_work_v1_action_goals.tree.check__v1；发现与授权应固定当前版本，旧工具名不再提供。semantic_review.review_action固定goals.planning.impact@1。
