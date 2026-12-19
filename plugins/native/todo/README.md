# 待办（Todo）

发布时保留待办内容、状态和安排。个人提醒、原分区关联、来源和批次历史不随版本进入项目。

用户需要推进的事项的正式管理位置：个人空间和每个项目各有自己的待办，手动管理不依赖 AI。数据在每个分区自己的库 `<分区>/libraries/<plugin_uuid>.db`（第 108 批）。

包名：`@molis-ai/molis-work-plugin-todo`。需求见 [specs/archive/todo-plugin/spec.md](../../../specs/archive/todo-plugin/spec.md)，实现与进度见 [implementation.md](../../../specs/archive/todo-plugin/implementation.md)。

所有动作由插件的 `actions.ts` 声明，`scope: "project"`。Todo 和别的项目插件一样按分区运行（`src/registration.ts` 的 `registration` 工厂（`create`、`package_name`、`factory_export`），页面入口是同文件的 `workbench` 导出，Manifest 的 `databases.partition` 是 `TODO_DATABASE`）：个人空间与每个项目各有一个实例、各读写自己的库，看不到别的分区的待办；个人空间里要用 Todo，就像项目里一样把它加进来（空白开始只启用项目模块新项目预设里的插件）。一件待办在分区之间移动或复制经平台的放置服务（`todo.placement.export`／`put`／`remove`，移动保留 id、日期与历史，指向留在原处的待办的关联留下）；整理批次（`todo_batch`）同样可以带走，上手时在个人空间起草的批次在新项目建好后由平台移过去再采用。HTTP 是 Manifest 声明的路由（`/projects/<分区>/api/plugins/<plugin_uuid>/…`，每条经 `bindPluginActionRoute` 转成一个动作），只转参数：身份由 Host 绑定，分区只来自页面路径，请求体里没有放在哪里的字段。

Todo 把每件还要做的待办写成平台总览表的一行 `task`（`src/overview.ts`，与待办同一个事务；做完、取消、归档或删除时移除对应行）。行上的提醒时间是还没点「知道了」的 `remind_at`：平台据此登记到期，到点只唤醒这个分区的 Todo（`onDue` → `todoDue`），提醒仍然是那件待办、时间也没变时才交给助理去说。

待办视图通过 `host.onRefresh` 接收本分区的刷新。待办变动会更新列表、到点提醒及依赖这些待办的整理结果，当前打开的详情只重读相关对象。正在输入的内容保留到保存时合并。视图收到推送或重新可见时重读。打开的待办列出与它相关的助理工作：视图订阅 `host.assistant.work.changed@1` 并写进 `refresh.triggers`，助理工作变化时整视图重读。主线另在 Manifest 声明每分钟检查一次，提醒和逾期状态会随时钟推进而变化。总览和搜索在重新可见时读取本地数据。写动作按实际改动通知本分区的待办页、总览、搜索及主线，重试或未改动的写入不会重复通知。

`todo.items.list`、`todo.organize.list` 和 `todo.reminders.due` 接受 `cursor`、`page_size`，返回 `items` 与 `next_cursor`。省略游标从第一页开始，默认每页 50 条，末页的游标为 `null`。`todo.items.get` 用同样的输入翻阅返回值里的 `history`。页面列表和修改记录可以点「显示更多」。各视图计数覆盖所有匹配项，提醒、待确认数和可关联的待办会继续读完后续页。

页面在自己的隔离框内绘制列表、详情与日期选择器。构建时 esbuild 从 `src/browser/factory.ts` 打成 `dist/client.mjs`，浏览器打开待办时按需加载。页面状态在一个 `TodoPage` 对象里（`page.ts`），列表、提醒、整理审阅、详情、快速输入各是一个部件，在启动时把自己的操作装到这个对象上；按钮是 `commands.ts` 里按顺序匹配的命令表；请求只经工作台的 `molisWorkRequest`（`request.ts`），不直接 `fetch`。Todo 与 Form 从公共 `platform/ui` 的 `UiPluginClientHost` 取实际字段，宿主同合同类型检查；`pluginId` 与 `pluginRoute` 来自 Manifest 和当前项目，`route` 只处理平台路径。esbuild 是包的直接开发依赖，版本与根相同；升级后的资源增长仍须按资源规则评审。

列表是一个可多选的列表框（`role="listbox"` 加 `aria-multiselectable`，[select.ts](src/browser/select.ts)），整行是一个选项，平台的焦点程序管上下键和唯一的 Tab 停留位：Enter 或单击打开，Space 选中，Shift 加上下键或 Shift 点击选一段，⌘/Ctrl 点击加选（不开标签），⌘/Ctrl+A 全选，Esc 全部取消；→ 到这一行的完成按钮，在完成按钮上按上下键到相邻行的完成按钮。中键照旧在后面开标签。在行上勾完成（[complete.ts](src/browser/complete.ts)）先出勾，Todo 收下后，不再属于当前视图的行离开、相邻行补位、焦点到接替它的那一行，计数随之更新；Todo 拒绝时原行恢复为待办并说明，可以再勾一次。已完成、已取消和已归档的行加 `data-dimmed` 退后，行内按钮保持原样。从搜索、首页等外部打开一件待办，在它自己的标签里打开（视图声明 `accepts_objects`）。

界面文字用 `todo.*` 稳定键，在 Manifest 的 `ui.locales` 声明 [中文](locales/zh.json)、[英文](locales/en.json)和[日文](locales/ja.json)词包，服务端和浏览器共用。

- Contract: `@molis-ai/molis-work-contracts/platform/plugin`
- Migration: `goal-reorg-f2`

确认提醒时传待办 ID 与读到的 `remind_at`；改期后旧确认返回冲突。同一次批量操作返回 `changed_count`，零变更时 `batch_id` 为 null。

## 整理师与日期读取

[Manifest 的提示词声明](src/prompts.ts)对应 [prompts](prompts/) 下的四份英文原文。每份改写都跨界面语言生效，恢复只重置选中的那一份。模型给人看的文字跟随回复语言，原文摘录、姓名、标识和结构化字段保持原样。

- 普通整理和初次使用的待办草稿读 `todo.organize.basic`。`todo.organize.extract` 选择 `method: "organizer"` 时，把这份基础方法的 ID 传给宿主的 `system`，再用 `todo.organize.organizer` 追加整理师的规则。宿主分别读取两份当前版本，按序组合并登记使用记录。段落和空行由改写者决定。
- 同一分区内，同一调用者用相同的 `request_id` 重发整理或初次使用的草稿请求时，只运行一次整理。等待者可以单独取消。首个请求结束后，等待者按自己的当前权限重读已保存的批次。若首个请求失败或批次已移走，等待者会收到无可读结果的提示，只有再次发起请求才会重新调用模型。没有请求号的调用各自独立。
- 助理会话里选择待办整理师时，`todo-organizer` 作为本轮角色材料交给助理。它指导助理先读授权材料、调用整理动作并交给本人审阅。整理动作只保存候选，采用仍需确认。
- 快速输入用 `todo.dates.read`。日期原话与时间基准、整理所读的证据和上下文都通过 `PromptCall.materials` 交给运行时。运行时为这些材料加围栏，按本次调用登记资料规则。整理时，本人这次的要求在 `data` 中单列为 `request`。超出单次输入预算时，仍在用户消息中分别标明要求和资料。要求可用 `request_material_id` 单独按需读取，只决定范围和侧重。超长资料在 `materials` 中带来源和 `material_id`，按需读取的全文同样放在围栏内。两者都保留全文，不授予权限。
- 工具发现读取固定英文的插件摘要、动作 `description` 和参数说明。划选起草用 `intake.describe` 与 `intake.examples` 判断适用场景。界面仍按词条显示标题、说明和操作名称。

## 开发要求

每条仍需处理的待办及其未确认提醒都写入总览。关闭或删除该待办时只移除它自己的投影。

- 负责：待办的记录、状态、三种日期（截止、计划处理、提醒）、来源与形成原因、关联、修改记录与撤销、视图、搜索与对象读取、批量处理、分区之间带走一件待办或一份整理批次；总览表里的待办行与到期时的提醒内容、首页事项；整理结果（候选、依据、与已有待办的关系、忽略与已处理的记忆）及其审阅与采用；基础整理、整理师追加规则与角色说明；快速输入里一句话的日期读取（登记的指令 `todo.dates.read`，动作 `todo.dates.read`）。
- 不负责：一件待办在哪个分区（平台的放置服务）、到期登记与唤醒（平台）、助理对话与任务推进（Assistant 可发起整理，Todo 在 [organize-actions.ts](src/organize-actions.ts) 组装提示、经宿主模型端口提取并校验候选，在 [organize.ts](src/organize.ts) 保存整理批次及采用结果）、Goal 与业务结果、提醒的送达渠道、材料正文（只存引用）。
- 公开入口：`@molis-ai/molis-work-plugin-todo`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；插件协议 `@molis-ai/molis-work-contracts/platform/plugin`，数据合同 `@molis-ai/molis-work-plugin-todo/contract`（`src/contract.ts`）；别的使用方按动作 id 调用，就地声明自己用到的字段，不 import 它。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（`defineErrorCodes`，错误码都是 `todo.<原因>`，状态由错误种类决定，Todo 不自带状态表）。方向：只依赖合同、SDK 与声明过的 Module/Service/UI 包；不导入另一个插件的实现（[包边界规则](../../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 本人写下或交来的文字原样保存（决定 70、90）：待办标题（`title`、`other_title`）、说明（`notes`）、整理候选标题、关联名称、等待内容（`waiting.what`）与来源的名称、依据和原因都不设字数上限，写入、整理、搬运、同步与界面输入框里不截断、不合并空白，只去掉首尾空白。快速记录那一行原样作为标题，读出的日期只填进日期字段；`todo.fragment.offers` 以选区第一整行作标题、全文放进 `notes` 与来源依据，只有提议卡片的一行摘要用 `todo.preview.truncated-chars` 显式标明「还有 N 字」。整理读完每份材料：超过一次调用的长材料分段读，每段一次调用，不丢字。
  - 更新动作落在事项此刻的内容上（多端同时改由同步冲突出口 C-12 处理），改错了按历史撤回；标题和备注是整段文字，保存时带上读取时的 `read_revision`（及当时的 `read_title`、`read_notes`），期间别处改过就按行合并（路线书第 75 项「保存合并」）：只一边改的地方取那一边，两边把同一处改得不同时备注留下两份、别处的那份紧跟在自己的后面并记进 `notes_marks`，标题保留自己的、别处的放进 `other_title` 在旁边显示「另一处的修改」；不带 `read_revision` 就照给出的整段写；页面保存总带 `read_revision`。其他字段照给出的写，`todo.conflict` 只留作同一时刻两次写入的出口（C-12）；确认提醒仍核对读取时的 `remind_at`，提醒时间已改就不确认。
  - 每次修改记一条历史；用户本人改过的字段记入 `edited_fields`，之后的自动更新据此保护。
  - 撤销按历史进行，之后又被改过就拒绝；删除不可撤销，执行前确认。
  - 个人同步不按来源设备限制撤销。接收时历史修订与待办修订一同平移，保持可撤销关系及版本间隙；历史按修订排序，不依赖设备时钟。旧页面与后续编辑仍按原规则拒绝；同步的载荷不带分区，接收方写进自己这一分区的库并同步更新总览行。回归：`tests/todo-replication.test.ts`。
  - 从 Inbox、灵光“转为待办”走情境的创作入口（`todo.items.create` 声明的 intake，由 `todo.fragment.offers` 准备）：原条目只作为来源（`material`，`subject` 记着它是哪个对象）保留，不改它的状态；请求号 `intake:todo:<对象种类>:<id>` 让同一条再转时找到原来的待办；来源要不要显示成可点开的链接，由工作台按插件声明的对象种类找页面决定（找不到或有几个都不显示链接，只显示文字）。转出的待办在调用所在的分区，输入里没有放在哪里的字段。
  - 重要标记只能由用户本人设置。
  - 新建带 `request_id` 时同一请求重试不重复创建；请求号按调用者分别记、各分区各自一份（整理结果的请求号同理），别的调用者用了同一个号是另一次请求，不会拿到别人的待办。
  - 已落库的旧请求号不迁移、不回退匹配：按调用者与项目分别记之前写入 `todo_requests` 和 `todo_batches.request_id` 的行存的是原始请求号，现在的键是 `[调用者, 请求号]`，旧行不再命中。后果：升级前已转过的 Inbox／灵光条目（`inbox:<id>`、`lingguang:<id>`，也含改走创作入口之前的 `intake` 以外的请求号）再转一次会新建一条待办，升级前发出的整理请求重试也不再去重；升级后新写入的请求照常去重。旧行只是不再命中，读取与整理都不会因它报错，`todo_requests` 的旧行随它所属待办的删除或撤销一并清掉；这是按“没有旧数据”处理的取舍，不另写回退匹配或改写旧行的逻辑。
  - 整理只产生待确认的候选，不直接新建或修改待办；依据必须能在原文里找到，原文没写的日期只作建议，用户手动改过的字段只作冲突提示——采用时按待办此刻的状态再判断，整理之后才改的字段同样不被覆盖。
  - 日期“模型理解、代码计算”：模型（任何语言）只说出日期原话的意思——结构化的日期表达（绝对日期，或以天、周、月为基准的偏移加星期几或几号，可带时间，及“截止前”“提醒我”与歧义说明），具体哪天由 [date-reading.ts](src/date-reading.ts) 按写下时间（材料的时间或本人此刻的本地时间）算出，不采用模型的日期算术，也不用任何语言的词表判断意思。整理时候选、新建、原项的更新与受保护字段使用同一结果；没有写时间就不补时刻，模型说有歧义或材料没有时间可算时只给建议日期。
  - 快速输入在停止输入约一秒后请模型读这一句的日期（`todo.dates.read`，只读不写），读出的日期以可去掉的标签显示；再打字会作废还没回来的旧回答；提交从不等待读取，没有标签就按原文保存、不带日期；没有可用模型时同样照常保存。只写日号时，当月没有这一天就不填日期。例如四月写「31 号」，不会顺延到五月。
  - 保存失败或标题为空会阻止离开与后续动作，保留编辑器各字段；明确确认重新读取或删除才丢弃。删除会先等正在派出的保存结束，之后不再派出该项的保存。
  - 选中文本的“记成待办”是 `todo.items.create` 上的创建入口（`intake`，context-program W4-1）：`todo.fragment.offers` 只做它的 `prepare`，从选区确定地算出整份输入（来源文本与对象固定在这时），浮条不再从它单独出选项。因为声明了 `undo`（`todo.changes.revert`），点一下就直接建，完成卡片上有「打开」「撤销」；同一请求号只建一条，之后在别处改过就拒绝撤销、不删也不改。
  - 项目被删除时它的分区连同 Todo 的库一起删掉（确认框里的标签是 `databases.partition.deletion`）；别的分区的待办不受影响，插件的代码不参与。
- 改动后必跑：`node scripts/run-tests.mjs tests/todo-actions.test.ts tests/todo-prompts.test.ts tests/todo-organize.test.ts tests/todo-plugin.test.ts tests/translation-check.test.ts tests/todo.e2e.test.ts tests/contextual-create.test.ts tests/context-onboarding-todo.test.ts tests/project-deletion-owners.test.ts tests/action-error-model.test.ts tests/action-error-edges.test.ts tests/todo-replication.test.ts tests/todo-agent-declaration.test.ts tests/assistant-reminders.test.ts tests/web-route-table.test.ts tests/security-invariants-plugin-installations.test.ts`
- 相关手册：[skills/molis-plugin-dev/SKILL.md](../../../skills/molis-plugin-dev/SKILL.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
