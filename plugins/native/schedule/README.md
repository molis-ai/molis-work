# Schedule 定时任务入口

列出人手创建的对话态定时任务、其他插件登记的闹钟，以及下次叫醒时间和上次收据。对话任务到点后在自己的对话里跑一轮只读 Agent。插件通用提醒由 Schedule 保存，通过公共通知服务投递到 Inbox；后台在正式 Plugin Runtime 中运行，无须打开任何页面。

包名：`@molis-ai/molis-work-plugin-schedule`。工作区内部包，通过仓库构建和 Host 装配使用。

## 一次典型调用

工作台打开 Schedule 时，插件在隔离页内读取和绘制任务。Plugin Runtime 按 Manifest 在 `/api/plugins/<plugin_uuid>` 挂载路由，调用同一份任务动作。其他插件用公共 `services.due` 登记自己的到点唤醒，或消费 `reminders.add/cancel` 与 `schedules.add/cancel`。旧 typed `schedule.register` 与共享项目库 `services.scheduler` 入口已删除。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/ui.ts](src/ui.ts)、[src/registration.ts](src/registration.ts) | 登记主页面的描述、样式与客户端模块地址 |
| [src/roles.ts](src/roles.ts) | 唯一的只读角色 `reader`：每一轮都用它跑 |
| [src/tasks.ts](src/tasks.ts) | 对话任务 sqlite |
| [src/wakeup.ts](src/wakeup.ts) | 到点执行与次日重排 |
| [src/reminders.ts](src/reminders.ts)、[src/reminder-actions.ts](src/reminder-actions.ts) | 按安装隔离的提醒、事务投递与公共动作 |
| [src/reminder-management.ts](src/reminder-management.ts) | 提醒管理投影、重装后提醒的归属确认与原子恢复 |
| [src/operations.ts](src/operations.ts)、[src/operation-actions.ts](src/operation-actions.ts) | 安装插件的定时操作、持久单次执行记录及公共动作 |
| [src/operation-management.ts](src/operation-management.ts)、[src/browser/operation-ui.ts](src/browser/operation-ui.ts) | 原输入与执行历史、当前安装复查、未知结果的明确重试或跳过 |
| [src/routes.ts](src/routes.ts) | HTTP 路由表 |
| [src/route-handlers.ts](src/route-handlers.ts) | 创建、打开、暂停用例 |
| [src/browser/workbench.ts](src/browser/workbench.ts) | 列表、对话详情、详情区中的新建与编辑表单 |
| [src/browser/](src/browser) | `tsconfig.browser.json` 检查页面代码，esbuild 从 `factory.ts` 打成 `dist/client.mjs`。操作与恢复走 `host.pluginRoute` 和 `molisWorkRequest` |
| [locales/zh.json](locales/zh.json)、[locales/en.json](locales/en.json)、[locales/ja.json](locales/ja.json) | 页面文字的稳定键（中/英/日三语），`tests/plugin-client-bundles.test.ts` 钉住 |

Schedule 登记一个 `workbench.main` 页面，入口 `navigator` 打开它。任务列表和详情共用这个页面。工作台目录按下次执行时间列出已启用的任务。页面按最近改动排序，打开目录条目时按任务 ID 沿游标查找，直到找到或读完。翻页失败后，重试用最新列表的游标接着找当前任务。若刷新期间已翻到下一页，刷新要覆盖新增行，保留刚打开的详情。改选或点日程页签返回列表会取消原来的定位。重新打开上次的任务时，如果用户已在页面内按键或点按，后到的分页只补齐列表，保留用户当前的选择。取消定位后再点重试，也只按当前游标补齐列表。后续页的提醒与定时操作继续排在同一个折叠组里。Manifest 的 `stage_data` 指向 `schedule.tasks.list`。宿主打开页面时按当前身份授权查询，将首屏数据交给 `host.view.initial.data`。浏览器在 `host.root` 中绘制列表和详情，项目文件夹链接由 `host.route("/settings/workspaces")` 生成。运行时的装配见 [src/plugin.ts](src/plugin.ts)。

页面不用系统的日期、时间控件：新建或编辑任务的「每天」时间、已跳过提醒的新时间，都写在页面自己的时刻框里（`9`、`930`、`9:30` 都认，旁边三个常用时间点一下即可，[src/browser/clock.ts](src/browser/clock.ts)）；已跳过提醒的日子在页面日历上选，只能选今天到一年后的日子，日历只占一个 Tab 停留位，方向键逐日走（[src/browser/reschedule.ts](src/browser/reschedule.ts)）。页面刷新时，选到一半的日子和时间留在原处。状态字一律中性，环区分已启用、有更新、已暂停与已跳过；琥珀只留给结果待核对、等本人决定的定时操作。已暂停的任务和闹钟、已暂停或已完成的定时操作整行带 `data-dimmed` 退后，行内按钮不变。

列表按游标分页（[src/pagination.ts](src/pagination.ts)，每页默认 50 行，不是上限）：`schedule.tasks.list` 不带 `subject` 时按「对话任务 → 其他插件的提醒 → 定时操作」一个顺序读一页，三个数组放这一页各自的行，`next_cursor` 是最后一行的排序键（任务：是否启用、更新时间、id；提醒：是否启用、下一次时间、id；定时操作：时间、id），`alarm_total` 是提醒与定时操作的总数（折叠标题上的数）。带 `subject` 时一次给出这个对象的全部任务，不分页。`schedule.reminders.list` 同样按页返回 `{ reminders, next_cursor }`（与 `schedule.tasks.list` 一样保留按种类命名的数组）。视图的 `stage_data.read_input` 声明 `cursor` 与 `page_size`：「显示更多」用 `host.view.readData({ input: { cursor } })` 读下一页，按任务或闹钟标识去重，追加行与详情。此后刷新时用 `page_size` 请求已显示的行数，保留滚动位置和仍然存在的选中项。[隔离页测试](../../../tests/schedule-isolated-page.e2e.test.ts) 用 52 个任务验证两页的内容和请求。

## 接入与边界

不导入 Feed / Goals 实现，也不接收数据库连接、安装仓库或专用宿主端口。工厂只使用独立分区 WAL 库 `services.database`、`due`、`installations`、`notifications`、`agents`、`background` 与公开动作目录（经 `services.actions` 直接调用）。业务记录、定时 job 行（`schedule_jobs`）、待发通知意图（`schedule_pending_notifications`）与总览行（`molis_overview_rows`）在同一独立分区 WAL 事务中提交；提交后再同步 `services.due` 并在二次复核 `beforeEffect()`（C-09）后经 `services.notifications.send` 投递通知。安装身份取网关和公共安装目录。宿主进程停止期间不执行闹钟。

任务、提醒与定时操作均由 Schedule 的 Manifest 注册，采用同一启停规则。新项目通过普通插件 membership 默认启用；关闭 Schedule 会一起暂停页面和后台，重开同一安装沿原身份恢复，重装不能接管旧任务。现有项目不会在读取时自动补启用。

工作区依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`。

个人空间本机同步可选传输对话任务和历史回复。接收设备的任务默认暂停，不复制 job ID、Scheduler lease 或安装级提醒；要在接收设备运行，用户需明确重新启用。插件通用提醒与定时 operation 仍是本机运行状态，不参与此集合。

## 本地开发

以下命令在**仓库根目录**执行，使用 Node.js 24+ 与仓库配置的 pnpm。首次准备运行 `pnpm install --frozen-lockfile` 和 `pnpm build`；之后可单独检查此包。

```bash
pnpm --filter @molis-ai/molis-work-plugin-schedule typecheck
pnpm --filter @molis-ai/molis-work-plugin-schedule build
```

已有行为示例与回归：[schedule-plugin.test.ts](../../../tests/schedule-plugin.test.ts)、[schedule-conversation-tasks.test.ts](../../../tests/schedule-conversation-tasks.test.ts)。完成上述构建后运行：

```bash
node --import tsx --test tests/schedule-plugin.test.ts tests/schedule-conversation-tasks.test.ts
```

## 开发要求

- 负责：对话式定时任务、安装级通用提醒和定时操作、单次执行状态、其他插件登记的闹钟列表、收据与暂停。
- 不负责：Feed 与 Goal 事实、cron 表达式、闹钟主人的执行实现。
- 公开入口：`@molis-ai/molis-work-plugin-schedule`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/plugin`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（动作声明、同步内容；页面客户端用它的类型认出 `molisWorkRequest`，通过共用失败视图显示诊断编号与恢复操作）。方向：本包通过合同使用 Runtime 服务，不导入另一个插件的实现（[包边界规则](../../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 失败都是 `ActionError`：码是 `schedule.<原因>`（`scheduleErrors`）；状态只由 kind 推出，本插件没有错误类和状态表。Scheduler 服务的 `schedulerErrors` 在本插件的动作边界（`scheduleFailure`）换成 `schedule.job_not_found` 或 `schedule.job_invalid`，不带着 Scheduler 的码出去；`actions.ts` 的 `bind`、`reminder-actions.ts`、`operation-actions.ts` 的五处包装各由 `tests/feed-inbox-schedule-error-model.test.ts` 用服务公开的错误声明和真实的 Scheduler 驱动，去掉任何一处都会失败。`runtime-installations.ts` 经公共安装目录检查提醒所属插件 UUID 当前是否运行；插件停用、卸载或不属于当前插件时拒绝（C-09），真实 Runtime 用例见 `tests/schedule-reminder-recovery.test.ts`。
  - 其他插件自有业务闹钟由 Scheduler 叫醒它们自己的能力；通用提醒由本插件拥有，使用 `reminders.add/cancel`。按决定 70（UUID 唯一身份、无版本号、同 UUID 卸载重装平滑续用），提醒与定时操作归属按 `plugin_id`（UUID）绑定，不再设 `schedule_jobs.authorization` 列、`needs_confirmation` 状态或 `installationGeneration` 重装作废；插件停用或卸载期间不执行（C-09），同 UUID 重新启用或重装后无缝继续运行。
  - 错过的一次性提醒超过宽限期即直接跳过、不补发、不删除（用户 12-06 §5.3，无 7 天补跑窗口）：提醒记录里记下 `skippedAt`，闹钟停着，列表上标「已跳过」、写「原定」时间；详情里选新时间经 `schedule.reminders.reschedule` 重新定时（同一个 job，时间带时区、还没过去（容许一分钟误差）、一年以内），同项目有写权限的插件也可重新定时。之后照常提醒、送达即结束。标记只写一次，之后的对账轮不再改动它。
    - 已跳过的提醒不能用 `schedule.jobs.set_enabled` 重新打开（报 `schedule.job_invalid`，提示改用重新定时）：它的时间已过，打开后只会停在过去的时间上永远不响；要再提醒只经 `reschedule` 给新时间。
    - 详情里「删除」经 `schedule.reminders.delete`（`destructive`）删掉一条已跳过的提醒，与插件自己取消走同一条删除路（取消闹钟、删提醒记录），不再二次确认；还会按时提醒的不在这里删。
    - 跳过的提醒仍计入每个插件 200 条。满了再加一条时，先删掉这个插件里最早跳过的那条腾位置；还会按时提醒的永远不会被挤掉，没有已跳过的可删就照旧报 `schedule.job_invalid`（`tests/schedule-missed-runs.test.ts`）。
  - 提醒的 daily/weekly 是固定 24 小时/7 天间隔；创建、取消与 Scheduler job 同库事务，Inbox 投递与一次性消费也在同一事务内复查 lease。
  - `schedule.reminders.list` 只读本项目的提醒（内容、来自哪个插件、下一次时间、是否启用、是否已跳过），不带安装信息、唤醒目标和其他插件登记的定时操作与它们的输入；它是读取分组「提醒」唯一的动作，日程 = Jelly「日历」+ 这一组（第 18 批）。`schedule.tasks.list` 另在「定时操作」组里。
  - 提醒送达时通知标题是「插件名：文字」；超过通知服务的 200 个单元时按整字截到 199 个单元以内、以「…」结尾，不劈开代理对，摘要和正文仍是整段文字（`tests/agent-built-plugins-reminders.test.ts` 的 RAC-1670、RAC-1671）。
  - 对话任务到点在自己的对话里跑一轮只读 Agent；提示词正文随目录条目声明，不写动作 id 与版本。
  - `schedules.add/cancel` 由 Schedule 的 Runtime 实例拥有，实际 operation 仍由当前运行的所属插件执行。首次派出前持久化 pending/running；只有尚未派出的 pending 能自动等待新唤醒，已派出结果未知时进入 `needs_review` 暂停（C-08），不能自动重放。
  - 执行入口注册不补跑任务。每次派出使用本次 Scheduler lease 并复核所属插件 UUID 当前在运行（C-09）；结果、Inbox 与单次执行终态同事务提交。失败/未知不能报告成功；撤销或停用后的迟到结果不能写业务状态或 Inbox。
  - `schedule.operations.recover` 只供具有管理权限的调用方使用，显式 `plugin: false`，仅用于核对 `needs_review`（结果未知，C-08）的定时操作。确认按当前执行记录处理，交给提交时正在运行且提供原功能的安装；`retry` / `skip` 可带上看过的那一次的 `occurrence_due_at`，与当前待核对的那一次对不上就不动（迟到或重复的确认不会作用到后来新出现的结果未知），不带时针对当前待核对的那一次；未知结果不能用普通恢复隐式重跑。`retry` / `skip` 保留核对历史，确认本身不运行插件；一次性任务跳过后结束。
  - 本地 Web 宿主没运行时闹钟不响。
  - 新建对话任务时不检查就绪（W2-18 决定 3，2026-10-09）：没有文字模型或项目没绑定已核对的工作区，新建表单给一句提示、仍允许创建，到点才会叫醒失败。`schedule.tasks.readiness`（查询，`schedule:read`，返回 `{ model, workspace }`）通过公开工作区查询与 `services.model.availability()` 读取元数据，不解密凭据、不启动模型；实际唤醒由公共 Agent 服务再次检查工作区和运行环境，所以提示不是执行保证。表单每次点「新建」时读一次，读不到就不提示；编辑已有任务不提示。答案只算给发出它的那一次打开：离开后再开编辑、或再开新建，迟到的旧答案不会显示在后一次里（`tests/schedule-readiness.test.ts`）。两条提示各带一个普通链接：模型指向 `/settings/models`，工作区指向本项目的 `/settings/workspaces`（工作目录设置）；表单写在页面里、不是盖在上面的对话框，设置打开时它留在原处，写了的内容还在。提示是 `.mw-alert`（网格，用 `div`，和设计系统的 alert 一致，`<p>` 的默认外边距会把两条提示撑开），句子和链接装在同一个 `<span>` 里，链接才跟在句末、点击区只是它自己的字；直接放在提示下它会单独占一行并撑满整行。链接不换行（`white-space:nowrap`），窄处整条挪到下一行，不在词中间断开。新建表单开着时收到 `molis-work:model-ready`（模型设置报告第一个能用的模型，见 `skills/molis-prologue-ai/SKILL.md`），按同一个打开编号重读一次，模型提示随之消失；表单没开或在编辑时不读（`tests/schedule-readiness.test.ts`）。
  - 新建与编辑都写在右边详情区里，不弹对话框（第 18 批，用户 2026-11-04 定样）；Esc 与「取消」回到原来在看的任务。
  - 每一轮都以只读角色 `reader` 跑：读文件与搜索之外，按空间默认还能经手边的只读动作读本项目的数据。没有逐任务、逐类别的读取授权，也没有要人选的「能读的数据」（决定 D-23：创建定时任务即自动授最小读权，同域默认放行，免写授权记录）。
  - 删除不可逆（C-08，用户 12-06 §5.1 裁决，无归档与恢复）：点「删除」经 `host.confirm` 弹危险确认（`tone: "danger"`、`mw-btn--danger` + 具体动词「删除任务」），确认后调 `schedule.tasks.delete`（`effect: "destructive"`，路由 `POST /tasks/:task_id/delete`），取消尚未到点的唤醒并永久删除任务及其全部对话记录，不可恢复。
- 改动后必跑：`node scripts/run-tests.mjs tests/schedule-plugin.test.ts tests/schedule-actions.test.ts tests/schedule-conversation-tasks.test.ts tests/schedule-replication.test.ts tests/schedule-one-off-tasks.test.ts tests/schedule-task-runner.test.ts tests/agent-built-plugins-reminders.test.ts tests/schedule-reminder-recovery.test.ts tests/schedule-operations.test.ts tests/schedule-operation-recovery.test.ts tests/schedule-readiness.test.ts tests/feed-inbox-schedule-error-model.test.ts tests/security-invariants-plugin-installations.test.ts`
- 界面改动加跑（需要本机 Chrome）：`node scripts/run-tests.mjs tests/cross-plugin-recovery.e2e.test.ts tests/schedule-isolated-page.e2e.test.ts`
- 相关手册：[docs/horizontal/scheduler.md](../../../docs/horizontal/scheduler.md)、[skills/molis-prologue-ai/SKILL.md](../../../skills/molis-prologue-ai/SKILL.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [架构与当前实现索引](../../../docs/SSOT-MATRIX.md)
- [对话态定时任务需求](../../../specs/archive/schedule-conversation-tasks/spec.md)
- [闹钟层需求](../../../specs/archive/schedule-plugin/spec.md)

- SSOT: `docs/SSOT-MATRIX.md`
- Contract: `@molis-ai/molis-work-contracts/platform/plugin`

对话任务的 runner 消费 Scheduler 执行控制，授权从本次唤醒的当前 lease 来，不能沿用创建动作的临时回调。等待前后复查任务是否存在与启用，暂停或删除后的迟到结果不追加助手回复或失败说明（C-09）；运行期间改标题、说明或时间不丢弃已付费的本轮结果（113-6 ③ C3）。Host 把同一检查传入 Prologue 派出前门禁并取消原运行。

页面用 `host.onRefresh` 收通知，再用 `host.view.readData()` 读取最新任务。自动刷新保留未读标记。宿主在读取前后复核页面授权。请求失败时保留原列表，只有成功读到空列表时才显示空状态。表单、恢复或操作对话框开着、或正有写入时，通知先记下，空闲后再画一次；页面隐藏期间的通知由宿主在重新显示时送一次，所以视图不声明 `refresh`。通知的来源：命令成功后宿主按各动作的 `invalidates` 发（任务的新建、修改、暂停与恢复、删除为 `self`、`search`、`overview`，新建、修改、暂停与恢复还用 `result_subject` 指出是哪条任务；标为已读只改未读标记和检索版本，为 `self`、`search`；提醒与定时操作的命令、其他插件调用的 `reminders.*`、`schedules.*` 为 `self`、`overview`；查询不发）。唤醒成功由宿主在调度器收下回执后发；唤醒抛错时这一轮仍写下了没跑成的原因，由插件自己用 `services.ui.invalidate` 发同样的主题（任务唤醒带上那条任务），被取消或撤权的不发（C-09）。后台核对改了排期时发 `self`、`search`、`overview`。实际新建、编辑、暂停、重开、恢复与删除确认见 [schedule-isolated-page.e2e.test.ts](../../../tests/schedule-isolated-page.e2e.test.ts)。

后台接入与关闭验证：`tests/schedule-runtime-lifecycle.test.ts`、`tests/schedule-runtime-delivery.test.ts`、`tests/schedule-resident-runtime.test.ts`。前两者检查真实 Runtime 启停、身份、通知和重启恢复；驻留测试用真实时钟入口证明不打开页面也会执行，以及服务关闭、项目关闭和删除均取消在途依赖，不留迟到结果。公共服务的跨安装、跨项目、撤权与通知隔离验证分别见 `tests/security-invariants-plugin-dependencies.test.ts`、`tests/security-invariants-plugin-notifications.test.ts`。
