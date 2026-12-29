# MCP 接入

每个客户端确认接入时都会获得独立凭据。移除接入即撤销该凭据。只有 Home 主令牌的请求不能选择客户端身份。Home 快照包含加密的客户端记录，解密主密钥单独保管。在同一 Home 可解密时，恢复会让接入清单回到快照时点。快照里的客户端可以再次接入，之后新增的客户端需要重新接入，之后撤销的客户端可能重新有效。恢复后请在设置里核对清单，再次移除不再信任的客户端。

Runtime 通过 MCP 连接到项目。请调用 `molis_work_v1_context_resolve` 获取连接状态和项目身份。不要直接读取项目库、根据仓库名推测项目，或把候选项目当成已确认的选择。

## Runtime 工作入口绑定（推荐）

Runtime 宿主只在自己能保证稳定性的情况下提供 Session ID；它不是 Git 地址、目录名、仓库结构或模型从对话中推断的字符串。Molis Work 支持任意 MCP Runtime 在每次 `tools/call` 的 `_meta.threadId`、`_meta.sessionId` 或 `_meta["molis-work/sessionId"]` 中提供 Session ID，也支持 Claude Code 等 adapter 的稳定环境信号；普通工具参数不会被当成宿主身份。同一个长驻 MCP 进程收到不同 Session ID 时会清掉前一个 Session 的连接。没有 Session ID 时，Molis Work 仍可把 canonical workspace 用于查找历史候选，但绝不把目录或 MCP 进程伪装成 Session。一个 workspace 可关联多个 `project_id`；普通选择不自动设默认。

安装 Molis Work 不会自动配置外部 AI 工具。在「设置 › 外部 AI 工具」中选择 Codex、Claude Code、OpenCode、Pi Agent 或 Grok Build，预览并确认接入。Molis Work 会为这个客户端生成独立凭据，并写入 MCP 启动配置。接着，在同一页选择允许它使用的空间。

下面是启动时可用的环境变量示例。工作入口 ID 和稳定性标记由宿主提供，服务地址取决于本机配置。只复制启动命令无法获得凭据。未接入的客户端在查询工具或调用项目列表时可能收到 `actions.connection_required`。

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

- `bound` 返回唯一项目和固定连接。先查当前会话已有绑定，再查有效的目录默认项目。若都没有且会话未明确解绑，当前目录与所有祖先目录只关联一个项目时也自动连接。后续普通调用省略 `project_id` 和操作者字段，由宿主从连接与会话注入。记录某个 Goal 时仍须提供 `goal_id`。
- `choose`：当前工作目录本身及上面各层文件夹关联的项目合起来有两个或更多（例如项目文件夹在主目录下，主目录又关联了另一个项目）。`project` 和 `connection` 均为 `null`，`next_action` 为 `ask_user_to_choose_one_linked_project`。`suggested_projects` 列出全部候选，离当前目录最近的在前，每个带原因代码 `reason_code`（`linked_exact` 正好是关联文件夹，`linked_ancestor` 在关联文件夹里面），由人选一个，选定后调用 `context_bind`。项目名称不参与判断：改名或通用名不会指错项目，名字像也不会被推荐。
- `suggested`：没有关联文件夹时，同一 Runtime 的其他 Session 最近确认过某个项目（`reason_code: confirmed_history`）；或者这个 Session 明确解绑过，唯一关联的项目只作候选、不自动连上。结果只含候选项目与原因代码，不含原始路径，没有项目连接。若当前用户消息已经明确要求用 Molis Work 连接或推进一个已命名项目，且返回的现有项目中只有一个无歧义匹配，Runtime 直接调用 `context_bind`；否则才展示候选并询问。都不成立时返回 `unbound`，由 Runtime 的模型拿项目列表询问或选择。
- `unbound`：返回 `missing_stable_context` 或 `unknown_context`，不连接任何项目；同样先复用当前消息中对一个现有项目的明确选择，否则展示项目列表并询问选择或新建。
- 用户明确拒绝某个 `suggested` 候选时，Runtime 调用 `molis_work_v1_context_reject_suggestion`。它只在这个 Session 不再提示该候选，随后可返回另一个候选或显式的项目列表／新建路径；不会解绑、删除或影响其他 Session。
- 用户明确选定已有项目后，Runtime 调用 `molis_work_v1_context_bind`：`binding_scope=session` 只绑定当前原生 Session；`binding_scope=workspace_default` 将当前工作目录的默认项目记为所选项目，之后在该目录开启的新 Session 会在首次调用时自动衔接（显式 `session` 绑定仍可覆盖）；省略时有稳定 Session ID 则绑定当前 Session，并将工作目录关系记录为候选。对已绑定其他项目的入口再绑定，就是切换到新项目（可再切回）。
- 用户在当前对话中明确指定新项目的名称并要求创建后，调用 `molis_work_v1_context_create_and_bind`。传入名称、幂等键和可选的 `binding_scope`（`session` 或 `workspace_default`）。项目保存在当前 Home 中。创建与绑定一起提交，绑定失败不会留下新项目。
- 用户要求查看项目时，Runtime 调用 `molis_work_v1_context_list_projects`；它不暴露数据库路径，也不改变当前连接。
- 用户明确要求仅解绑当前工作入口时，Runtime 调用 `molis_work_v1_context_unbind`。它不删除项目、DB 或其他 Runtime 的绑定。
- 要取消当前目录的默认项目或解除工具建立的文件夹关联，调用同一工具，传入 `binding_scope=workspace_default` 和 `project_id`。用户手动建立的关联会保留，结果中会有 `kept`（`work.context.person_relation_kept`）。此时 `changed=true` 表示只取消了默认项目，`changed=false` 表示没有变更。两种情况都应告知用户，如需解除手动关联，请在项目设置中操作。当前连接以 `resolution` 为准。
- 永久删除本地项目需要单独确认。用户点名项目并确认删除项目及其数据库后，调用 `molis_work_v1_project_delete`，提供 `project_id`、`delete_confirmed=true` 和幂等键。该工具不能删除个人空间。云空间中的项目请在 Molis Work 中移入回收站。
  - 安装版通过本机常驻服务执行删除。服务未运行时，MCP 会尝试启动已安装的服务。若无法连接，请报告错误。若返回 `catalog.project_terminal_live`，请用户先关闭该项目的终端，再用原幂等键重试。
  - 删除会解除项目绑定，移除项目数据库，并清理文稿、问卷及回答、待办、记忆和助理工作等项目数据。请核对删除回执。如果还有 `pending` 项，说明清理尚未完成。重试时沿用原幂等键。不要继续使用已删除项目的连接。
  - 默认输出目录中的文件会保留。若回执包含 `kept_output_directory`，请告知用户文件所在的位置。

Web 是可选查看和用户确认界面，不是连接项目或推进 Goal 的前置条件。浏览页面不会绑定 Runtime；项目设置管理 Session 关联、workspace membership 与目录默认项目（`workspace_default`）。项目创建、Runtime 配置、解除关联与删除仍各有自己的授权。

## 当前工具

`molis-work-mcp` 对 Runtime 只有两类工具，受信管理入口另有第三类：

- **连接工具**（平台工具，名称以 `molis_work_v1_` 开头）：`context_resolve`、`context_list_projects`、`context_reject_suggestion`、`context_bind`、`context_unbind`、`context_create_and_bind`、`project_delete`。连接工具不收 `actor_id`：宿主记录这次调用的 MCP 客户端与 Runtime 会话（`runtime:<runtime_id>:<会话>`；宿主没有声明稳定会话时只记 `runtime:<runtime_id>`），参数里带了身份字段会被 `mcp.unexpected_field` 拒绝，什么也不写。
- **动作工具**：系统同一能力注册表里的每个动作，名称是 `molis_work_v1_action_<动作>`，例如 `molis_work_v1_action_goals.list`。两个插件有同名动作时，只有撞名的这几个工具在动作前加上提供方编号（`molis_work_v1_action_<提供方>.<动作>`），描述里写明提供方，其余工具名不变。Goals、判断规则和各插件的能力都只经这一种方式对外。
- **管理工具**（`MOLIS_WORK_MCP_AUDIENCE=management`）提供平台审查工具 `molis_work_v1_review_request`，只能读取审批请求，不能作决定。插件不再声明管理工具（第 44B 批删掉了 `management_actions` 与 Goals 的 `molis_work_v1_initialize`）：要用插件动作的客户端和别的客户端一样，按授权调动作工具。项目审批在工作台里作出，由平台把决定送到原动作提供方，同一入口适用于各插件。

外部 MCP 客户端在每个空间只有一个开关（`client:use`，见 [S-08](system/security-invariants/S-08.md)）。在「设置 › 外部 AI 工具」打开该客户端在某个空间的开关后，读与一般修改动作按空间默认放行（`scope_default`），向外发送与删除动作须由用户逐项允许（允许声明了 `required_actions` 的动作时，其依赖动作一并允许）；无权限、可逆的系统动作另按 `S-08` `openByDefault` 例外处理。授权默认长期有效并统一收口至 `UnifiedPermissionService`，精确绑定动作标识与提供方（按决定 70 动作无版本后缀）；发现和每次实际执行都检查最新授权，撤销后原连接的下一次调用也会被拒绝（`C-09`）；客户端自己的工具列表可能需要刷新。项目绑定本身不授予任何动作。在途搜索与已受理后台任务保留这次受理时的原精确授权代次；撤销后同值重新授权只对新受理调用生效，无关授权编辑和幂等保存不会打断合法调用。损坏或格式非法的授权记录在运行时拒绝且不静默覆盖（开发前阶段遵循 Clean v1，无离线迁移窗口）。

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

项目指导是平台的，不随 Goals：只开 `projects.guidance.read`。连接的客户端能读项目说明，不能新增或修改；只有本人在项目设置里写，助理或工作流的提议也在那里由本人采用或不要（用户 2026-12-06）。

已精确授权的动作暂不可用时，`tools/list` 隐藏它；调用原工具名仍交给 Host 判断，返回同一原因和稳定错误码（例如 `actions.plugin_disabled`），并在这次操作留行时附可查询的诊断编号。未知、未授权、撤权或提供方不匹配的名字仍在 MCP 入口拒绝，不恢复管理工具权限。

修改对象前，先查看动作的输入定义。若支持 `expected_version`、`expected_revision`、`expected_revisions` 或 `expected_updated_at`，建议传入上次读取的值。若期间有人修改过对象，本次更新会被拒绝。请重新读取后再决定是否提交。标为可选的版本字段可以省略。只有在输入定义明确允许时，`expected_revision: null` 才表示仅在对象不存在时创建。

动作的输入只含业务字段：项目、操作者和创建渠道由宿主从连接与会话注入，不接受 `project_id`、数据库路径、Web URL、`actor_id` / `actor_kind` / `runtime_actor_id`、`source_kind`。Runtime 写入时，宿主用会话身份生成审计作者（`runtime:<runtime_id>:<会话>`），没有稳定会话身份时写入被拒绝。

最短工作路径是 `goals.create` → `goals.note`，无需类型或规划。需要结构化结果时用 `goals.events.configure` / `goals.events.report`。报告可以含多个事实和进展，整批有效才保存，回执给出当前状态、差距和游标。

审批由本人在工作台中完成。管理 MCP 只提供读取入口。调用 `molis_work_v1_review_request` 时传入 `project_id`，并通过 `database_path` 或 `MOLIS_WORK_DATABASE` 指定项目库。用原动作的 `action` 和 `request_id` 找到请求，或用 `reference` 重新打开。若请求包含多种可选操作，可一并传入 `draft`。请用户到工作台核对并决定。提交时，宿主会核对操作者、来源、项目、安装、版本和当前授权规则。

服务不可用时报告失败，不切换数据库、改 URL 或使用 CLI 兜底。`mcp.context_refresh_required` 仅要求只读 `context_resolve`：返回 bound 后用原 idempotency_key 原样重试；未绑定则按项目选择流程处理。

插件不另外登记 MCP 工具：插件在 Manifest 里声明的动作就是它对外的能力，见 [Plugin 开发](platform/PLUGIN-DEVELOPMENT.md)。

## 出错时的诊断编号

一次 `tools/call` 及其触发的调用共用一个诊断编号（`call_id`）。编号由 Molis Work 生成。请求参数或 `_meta` 中的自填编号不会生效。编号只用于查询记录，不授予权限。

- 失败时，将返回的 `text` 整体解析为 JSON，读取 `error`、`code` 和可选的 `details`、`call_id`。`current_version`、`fields`、`recovery` 等补充信息在 `details` 中。命令成功且有调用记录时，编号在 `_meta["molis-work/callId"]`。
- 只有写入调用记录的操作会返回编号，包括命令、标为「未执行」的请求和失败的读取。成功的读取通常没有编号，返回值不符合输出定义时也会记录。请求在到达动作前失败（例如工具未授权、工具不存在或常驻服务不可用）时没有编号。
- 报告错误时，请附上错误码和返回的诊断编号。在「设置 › 诊断」中输入完整编号或开头至少 6 个字符，即可查找近期记录。若匹配多次操作，请输入更长的前缀。
- 常驻服务与 `molis-work-mcp` 应使用同一版本。升级后，若旧 MCP 进程因缺少诊断编号收到 `actions.input_invalid`，请重启该 MCP 进程。

Goals 事件拒绝的现行 code 使用 goals.<原前缀>.<原因>，例如 goals.event_config.version_conflict、goals.event_progress.stale_goal、goals.event_http.unexpected_field。消息、kind 与 details 保持原含义；不读取或返回旧前缀。

规划 issue.code 的现行 enum 为 `goals.planning.*`；包含该输出的 `goals.planning.impact`、`goals.planning.graph.check`、`goals.tree.check`、`goals.tree.decide` 均为无版本后缀的现行动作（按决定 70 动作无版本后缀）。MCP 树检查名为 `molis_work_v1_action_goals.tree.check`，旧带版本后缀的工具名不再提供。`semantic_review.review_action` 固定为 `goals.planning.impact`。
