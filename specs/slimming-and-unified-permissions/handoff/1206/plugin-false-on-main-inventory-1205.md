# main 上原有的 `plugin: false`（origin/main 02eb0f5c69，P 线盘点，12-05）

17 处写在定义里，另有 Schedule 经 `options` 参数的 4 处，共 21 处。#2613 带进来的五组（助理规则、创作台、判断规则、Images、
Feed 来源）不在 main 上，不在此表，由 P3 收。子代理扫的，计数已人工核过（`git grep` 25 行 = 21 处 + 类型声明与注释）。

「实际拦得住插件」：受众含 agent、不含 plugin 的才真靠 `plugin: false` 拦；受众本来就只有 user（或 user+workflow）的，删掉
`plugin: false` 结果不变，属一并清理。「建议」列是 P 线的判断，非统筹裁定。

| 文件:行 | 动作 | 受众 | 效果 / 作用域 | 读写什么 | 现在为什么不给插件 | 实际拦得住插件？ | 建议的真实作用域写法 · 归哪条线 · 哪一步 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `modules/artifacts/src/artifact-actions.ts:26` | `artifacts.subject.read` | user, agent, workflow, mcp | read · project | 固定版本作为对象上下文 | :25 插件经自己 SDK 的消费合同读成果 | 是 | 同空间读按默认放行即可（矩阵同分区）；删。归 C 线（成果库主人）或 P3 顺手，113 波 4 |
| `packages/contracts/src/modules/characters.ts:190` | `characters.roles.templates.*`、`from_template`、`roles.read`、`versions.read`、`members.add/save/section/state`、`versions.restore`、`defaults.set` | 见左；`versions.read` 与六个写含 agent | read / local_write · project | 本人的角色、成员角色、各版全文与默认 | :184-186、:179 本人的版本与改角色（S-15） | 含 agent 的那七个是 | 本人的角色属个人空间资产（矩阵反方向点名「角色」）：`space: "personal"`，勾选的项目可用、未勾选拒；写类按决定「谁能修改」走 `asset:edit:character:*`。归 P 线（P3 同机制）或 Characters 主人，113 内 |
| `packages/contracts/src/platform/artifact-pins.ts:97` | `*.artifacts.compare`（dataset/form/pages/ppt） | user | read · project | 固定版本与原对象比较 | 无注释 | 否（受众只有 user） | 直接删，清理。随 P3 |
| `packages/contracts/src/platform/artifact-pins.ts:168` | `*.artifacts.continue`（同上四个） | user | local_write · project | 从固定版本新建对象继续编辑 | 无注释 | 否 | 直接删。随 P3 |
| `packages/contracts/src/platform/file-sources.ts:151` | `*.artifacts.preview`（九个提供方） | user, workflow | read · project | 成果版本转成可读文件 | 无注释 | 否 | 直接删。随 P3 |
| `packages/contracts/src/services/agent-host-capabilities.ts:559` | `agent.evidence.check` | agent, workflow | read · project | 调用者自己会话这一轮跑过的命令事实 | :550-554 按会话绑定 | 是 | 真实作用域是「调用者自己的会话」：处理器按会话核对（插件没有会话即拒）；删标志。归 P 线 / acceptance 主人，113 内 |
| `packages/contracts/src/services/blueprints.ts:338` | `blueprints.drafts.save/read` | user, agent | local_write / read · home | 场景草稿 | 机械规则：有 agent 没 plugin 就加 | 是 | 本人的草稿 = 个人空间：`space: "personal"`（同 P3 草稿类）。归 P 线，P3 后续一刀 |
| `packages/contracts/src/services/home.ts:239` | `home.pages.drafts.save` | user, agent | local_write · project | 首页草稿新版本 | 同上机械规则 | 是 | 同空间本地写按默认即可，或按首页主人自定；建议删，列由拒变放。归 C/U 线首页主人 |
| `packages/contracts/src/services/memory-queries.ts:54` | `memory.page` | user | read · home | 按管理权限翻记忆 | 无注释 | 否 | 直接删。随 P3 |
| `packages/contracts/src/services/memory.ts:544`（用在 :560、:570、:577） | `memory.recall`、`memory.list`、`memory.write` | recall: user/agent/workflow/mcp；list、write: user/agent | read / local_write · home | 个人与项目记忆 | :543、:549-556 写明是临时的：等插件有宿主确认的身份（现在已有，113 W1-e） | 是 | 记忆按矩阵反方向点名可用：个人记忆 `space: "personal"`、项目记忆按调用者项目；`MemoryService` 已把插件限在自己的命名空间。归记忆主人（R 线或 P 线），113 内 |
| `packages/contracts/src/services/skills.ts:704` | `skills.drafts.list/read/create/update/revise/discard`、`cases.put/remove`、`trials.run` | create、discard、trials.run: user/agent；其余 user | read / local_write / destructive · home | 技能草稿、样例、回放 | :702 永久：只给本人与助理 | create、discard、trials.run 是 | 草稿是本人的东西：`space: "personal"`（矩阵点名「技能」可给勾选空间用，但那是已发布技能，草稿不在内，同 P3 草稿口径拒）。归 P 线，P3 后续一刀 |
| `plugins/native/goals/src/acknowledge-actions.ts:22` | `goals.events.acknowledge` | agent, mcp | local_write · project | 外部 AI 会话声明如何对待一条备注 | :20「Goals 认不出插件身份」——113 W1-e 后已能认 | 是 | 真实身份是「外部 AI 会话」：处理器按 `runtime_session_id` / 会话主体核；删标志。归 Goals 主人（B 线），113 内 |
| `plugins/native/goals/src/lifecycle-actions.ts:16`（:23） | `goals.trash.set` | user, agent, workflow, mcp | local_write · project | 移入回收站或恢复 | :15、:22 需要本人确认（`user_confirmed`） | 是 | 本人确认是事实核对（`user_confirmed` 由受保护入口签发），按它拒即可；删标志。归 B 线 |
| `plugins/native/schedule/src/actions.ts:98` | `schedule.reminders.recover` | user, workflow, agent, mcp | local_write · project | 把旧提醒交给当前安装 | README :79（只给管理权限） | 是 | 同空间本地写；若要限「管理」，按 `asset:edit` 类或处理器核对。归 Schedule 主人（B2 线） |
| `plugins/native/schedule/src/actions.ts:101` | `schedule.reminders.reschedule` | 同上 | local_write · project | 改跳过的一次性提醒时间 | 无注释 | 是 | 同上 |
| `plugins/native/schedule/src/actions.ts:104` | `schedule.reminders.delete` | 同上 | destructive · project | 删跳过的提醒 | 无注释 | 否（destructive 本来就不给插件） | 直接删标志 |
| `plugins/native/schedule/src/actions.ts:109` | `schedule.operations.recover` | 同上 | local_write · project | 续跑/重试/跳过一次定时操作 | README :79 | 是 | 重试可能重复副作用：按效果如实标（可能是 exec / external_send），由权限服务得出。归 B2 线 |

另：`packages/contracts/src/platform/actions.ts:326` 是字段声明本身；`actionReachesAudience` 里的 `action.plugin !== false` 一并在最后一处收掉后删（字段与 SDK 文档 `packages/plugin-sdk/src/index.ts:334` 同删）。

## 统筹 12-05 分派（非用户原话）

- 随 P3（#2628）：受众够不到插件的五处直接删（`*.artifacts.compare/continue/preview`、`memory.page`、`schedule.reminders.delete` 只删标志）；
  `artifacts.subject.read` 同空间读默认放行（由拒变放，矩阵同分区行，正文单列）；`agent.evidence.check` 处理器按调用者自己的会话核、插件没有会话即拒。
- P3 之后 P 线紧跟一刀：`space: "personal"` 收 `characters.*`（勾选可用、未勾选拒；写类走「谁能修改」）、`blueprints.drafts.*`、`skills.drafts.*`（草稿拒）、
  `memory.recall/list/write`（个人按个人空间、项目按调用者项目，`MemoryService` 命名空间限制要有断言）、`home.pages.drafts.save`（同空间本机写）。
  只改作用域声明与核对，由拒变放逐行列依据。
- 不归 P：Schedule 另三处归 B2，Goals 两处归 B。字段声明与 `actionReachesAudience` 判断、SDK 文档行由最后收掉的 PR 同删。
- Home 盘点 A 组：删门前每项都要有按真实作用域或效果的拒法（P3 删门的前置）；B 组保持现状，正文各写一句。
