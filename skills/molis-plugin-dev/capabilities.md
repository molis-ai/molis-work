# 能力：五类效果与谁能调用

平台里所有能力（系统能力、每个已安装插件对外提供的动作、以后接入的 MCP 与连接器）只有一个目录：统一动作服务（`ActionService`）。不要为插件另建能力表或工具清单。

[Package identity and replacement consent](authoring.md#package-and-install)

## 每个动作说清三件事

状态转换照常走写动作、授权和写前检查。状态机里的动作引用是静态说明。见[状态与转换](state-machine.md)。

| 字段 | 意思 |
|---|---|
| `audiences` | 谁能看见并调用：`user`、`agent`、`workflow`、`mcp`、`plugin` |
| `effect` | 必写。调用它做了什么：`read`（只读）、`local_write`（改本机数据，改了能改回来或能重建）、`exec`（在本机起进程）、`external_send`（发出 Home，不能撤回）、`destructive`（删了找不回） |
| `plugin: false` | 即使给了 agent，也不给生成插件 |
| `space` | 可选。`personal`：读写本人自己的东西（只在个人空间），插件只有在个人空间启用才按默认放行；`home`：读写本人 Home 范围的东西（连上的账号、置物架等），插件只有在 Home 启用才放行，项目里的插件一律拒。由统一权限服务判断，不用再写 `plugin: false` |

平台不按名字推断 `effect`：缺了或写错，Manifest 校验直接报出来。`createActionDefinition(id, shape, …)` 的 `shape` 写 `"query"` 或上面五类之一。按真实后果写：移除一个标签、移入可恢复的回收站是 `local_write`；真删且产品里没有恢复入口是 `destructive`。`destructive` 与 `external_send` 不能声明 `undo`。`external: true`（把内容发出 Home）是另一个字段，不等于 `external_send`。

**给生成插件的规则**：带 `agent` 受众的动作自动对 `plugin` 受众开放，除非它是 `external_send` / `destructive` 或写了 `plugin: false`。这两类动作永远不给插件。

## 写官方插件时

- 新动作注册进共同目录，UI、编排、Agent、MCP 共用同一个处理器（定义用 SDK 的 `defineAction`，见 `packages/plugin-sdk/README.md` 与 [host.md](host.md) 必改第 12 步）。
- 会改数据的动作写清 `effect`；不希望被自动化调用的写 `plugin: false`，或不给 `agent`。
- 输入输出 schema 写完整：生成插件、Agent、MCP 都按它调用和校验，缺字段就等于没法被别人用。
- 可信身份（actor、项目、安装）从上下文来，不从输入里读。
- 写入要算在某个 Runtime 会话名下的，声明 `authorship: "session"`：经 MCP 调用必须带稳定会话，作者从 `caller.audit_actor_id` 读。
- 处理器里等模型或外部服务的，声明 `scheduling: "concurrent"`，并在返回后 `await caller.beforeEffect()`、按读取时的版本提交。
- **决定 70 口径（`113-3`/`113-5` 落地）**：同一分区内已启用插件引用其他已启用插件、工具、平台服务或已连 MCP 时，除 Bucket C 安全底线（`C-01..C-12`，含 `C-08` 外部/破坏写）外默认以当前插件权限直接放行（`via: "scope_default"`），不再要求 `consumes` 或微权限二次白名单；授权按稳定 `plugin:<plugin_uuid>` 长期持久有效（卸载重装不清理），移除运行期 `output_invalid_after_effect` 强校验与 `additionalProperties: false` 闭集锁，不再以插件版本或 Manifest 指纹作废授权。
- **平台服务（第 113 批 P3）**：宿主按 `service:<Manifest 许可名>` 问，效果由一张服务表定（`apps/local-host/src/plugin-service-permissions.ts`）。读与本机普通写（含 `model:invoke`、`agent:run`、生图）按 `scope_default` 放行；跑命令或本机工具（`exec`）、外发（`external_send`，如 `sources:*`、`connections:use`、`materials:fetch`）只认插件持有的——Manifest 声明并在安装时同意，运行中不弹卡。这一步是通用的：本人安装、在空间里启用或添加时记进统一权限服务；Home 级插件（自带的与装进来的一样）在这个 Home 第一次启用时按它自己的 Manifest 记在 Home 范围。本人在权限服务里撤销的保持撤销，再启用也不重开。调用别的插件声明了这类许可的动作，同样要本插件自己持有，否则目录里显示不可用、调用拒为 `actions.plugin_permission`。计费服务不再另问调用者：网关按动作声明向本人、Agent 与客户端展示并核对。
- One action the person turned off (batch 113 P3, U8): the person can turn off a single action of another plugin for your plugin in a space. That is stored as a deny for `action:<capability_id>` under your plugin; the call is refused with `actions.plugin_permission` and the provider never runs, while every other action in the space still passes on `scope_default`. Reinstalling or re-enabling does not clear it; only the person turning it back on does. Treat that refusal like any other unavailable action.
- 结果合同在 `113-5` 前现役测试仍按当前合同校验；开发前阶段直接修改 v1 现状与所有读写消费者，不做旧数据迁移，schema 里不留历史取值。

## 声明有限委托范围

无法固定目标或在业务写入前验证归属的动作，声明 `action.delegation: "confirmation-only"`。这是禁止可复用自动委托，不禁用人工确认后的调用；会间接调用这种入口的外层动作也须声明。SDK 提取结果只有 `undeclared` 能进入完整参数精确授权，`confirmation-only` 和有限声明的其他失败均保留原确认；准备、授予和实际执行一致处理，不按插件名猜。

插件可在同一动作的 `action.delegation` 声明有限 string 目标、各项副作用与版本／幂等控制字段。输入必须是封闭顶层对象，每个业务字段只归一个操作；移动或关联字段同时是目标和副作用，不能藏在 control_fields。省略目标只允许 owner 明确声明的常量 default_value；动态读取当前关联的默认值不能当授权。名称沿提供方词包：目标／操作的 title_text、目标空串的 empty_title 都是非 literal 的 TextRef；空值名称不能代替允许值。

原 schema 验证之后才用 SDK `extractActionDelegation`；字段存在就激活操作，包括 false 和空串，所有操作都须在完整授权行内。提取结果不是许可，执行仍核原 owner 的对象、项目、版本、安装与写前当前性。有声明但本次缺目标或不支持该值时保留确认，不能改走完整参数匹配来放行。名字复用 `presentation.values` 按 owner 批读标题，不读正文；授予时读过不替代业务写入前的 owner 校验。Pages 的非空 Goal 目前缺最终 owner 校验，仅支持明确不关联的空串自动范围；见[有限委托合同](../../specs/agent-approval/delegation-contract-design.md)。

## 生成插件用能力时

- 只能用能力板上列出的、并且安装时用户授权过的能力。读类随安装一并授予；写类在安装清单里逐项列出；不可撤销的不会出现。
- 目录里标着"还没启用"的插件也可以用：开工前平台会请用户确认启用；用户不启用，就把"不要用它"作为修改意见交回主线设计。已启用的插件能做到的，优先用已启用的。
- 试用和验收时，写入别处的动作一律由替身代答（按输出 schema 生成合法结果），不碰真实数据；装好之后才调用真的。所以例子和验收只检查结构或插件自己保存的内容，不检查别处的真实结果。
- 读取平台能力的操作，例子不承诺精确结果（替身答的是示例数据），用部分匹配。替身按输出 schema 生成：列表里有一条示例记录，文字字段是「示例」，数字取最小值，枚举取第一个。
- 需要付费或有配额的能力（例如调用模型）只放在由用户点击触发的操作里，不放在打开页面就会自动运行的查询里。

## 调用身份与限额

生成插件调用时，身份是它自己（`plugin:<plugin_uuid>`），历史里显示为"插件「名称」"；授权长期持久化（仅手动撤权即时生效守 `C-09`，卸载重装不清理），无平台越权微限额或版本指纹作废。

生成插件的公开操作从已发布 `contract.operations` 自动登记，不另写 MCP/Action 清单。Host 按实际依赖如实反映 `execution.cost`；费用声明不代表实际用量，也不授予执行权限。同分区内读/本地写默认以插件权限放行（仅 Bucket C 外部/破坏写触发确认），不按插件版本号或 Manifest 指纹重索授权。
# 有界模型调用与取消

插件模型能力按 [Prologue AI Skill](../molis-prologue-ai/SKILL.md) 接入。业务只拿 Host 注入的函数端口；需结构、进度与回执时由 Host 使用 `hostTextGeneration`。Coding 的短草稿与 Cognia 的知识生成都复用 Home Runtime，不能复制测试中创建 adapter 的做法到按钮处理器。

调用 Host Capability 时可传 `{ signal, before_effect }` 收紧本次执行。Plugin SDK 保留取消信号，Host 在 invocation 暴露它并持续核对原身份；这些选项不允许覆盖 plugin_caller。异步结果返回后仍须业务版本与提交检查。过程进度不等于已验证结果，未知用量不等于零。

长任务的进程内取消、时限和周期性所有权检查使用 Plugin SDK `createExecutionLifetime`；同步 `monitor.check()` 抛错会取消该次执行。外部等待传其 signal，返回后 `assertActive()` 再进入业务事务/CAS，并在 finally dispose。它不授予执行权限，不替代 beforeEffect，不拥有持久状态或重试策略。Images 的取消监测是实际示例；业务取消、关闭、失租不得写成普通失败，结果未知的收费调用不得自动重放。


### 让动作结果可以直接读懂

动作可声明 `action.result_view`，与动作定义放在同一处：`summary` 为准确的业务结果说明，`title_pointer`、`text_pointer` 从原输出的 JSON Pointer 读取标题/正文；`link: { label, href_template }` 指向本站原对象页面。模板仅替换 `{project_id}` 和 `{/输出/字段}`，替换值逐个 URL 编码。完整例子及长结果、历史、缺字段行为见 [公开 SDK](../../packages/plugin-sdk/README.md#展示动作结果)。不要更改业务返回值来迎合 UI，也不要在 Host 按插件 ID 分支生成摘要。
