# T2b 修复结果

八项修复已写入工作树。两个受影响包构建通过，health、boundary、lint 和 diff 检查通过。四个指定测试文件的运行器在测试启动前被沙箱拒绝监听端口，没有业务用例执行结果。全局记忆跳转与三语材料另有进程内验证，见下文。

工作分支 `lane/110r-assistant` 保留原五个提交，HEAD 为 `b42b2a5d61`。两次暂存均因沙箱拒绝创建工作树的 Git 索引锁而失败。已从该 HEAD 在临时目录制作按功能拆分的中文提交和补丁，提交尾行包含约定的共同作者。目标分支上的新增提交数为零。

## 八项修复

| 项 | 文件 | 改动与验证情况 |
| --- | --- | --- |
| 1. 安全用例转译 | `tests/sessions-search-assistant.test.ts` | 已有工作发送的 caller 恢复为 `{}`，分区取自已存工作。页面放卡仍显式传入分区。文件已转译通过，两个 S 编号所指的联合用例尚未执行。 |
| 2. 会话记忆跳转 | `apps/local-host/src/web-catalog-index-routes.ts`、`src/memory/memory-session-binding.ts`（同包）、`apps/workbench/src/settings-memory.ts`、`tests/memory-session-binding.test.ts`、`tests/memory-session-settings.test.ts` | 全局设置路由复用会话选择器的 ID 校验，核验本人入口和账号，从助理存储读取该人工作的真实分区，返回 302。仅转发助理会话种类和 ID。删除浏览器的 `location.replace`，浮层沿现有 fetch 加载分区页面。新增真实 HTTP 回归覆盖两种分区、错误凭证、不存在及非本人工作。浏览器用例的个人空间分支直接打开目标地址。进程内路由验证通过，真实 HTTP 与浏览器结果见下文。 |
| 3. Home 回答账号问题 | `apps/local-host/src/assistant/assistant-http.ts`、`assistant-outcomes.ts`、`tests/assistant-personal-partition.test.ts` | 回答入口用 `service.partitionOf(entry.ports.projectRef)` 绑定提交页面，回答账号题仍须由本人在工作所在分区进行。新用例先从其他项目提交同一题，断言 403 且尚未保存选择，再从 Home 提交并读取工作实际保存的账号。已构建，HTTP 用例待运行。 |
| 4. 收紧分区类型 | `apps/local-host/src/assistant/` 下的 `assistant-http.ts`、`assistant-service-shared.ts`、`assistant-service.ts`、`assistant-outcomes.ts`、`assistant-work-subtasks.ts`、`assistant-work-reads.ts`、`assistant-rule-actions.ts`、`assistant-action-policy.ts`，以及 `apps/local-host/src/authorization-{action-owners,management}.ts` | 助理面板、角色、技能与策略元数据接收明确分区。已指定但不存在的工作读取角色时按缺失拒绝。授权管理这个下游消费方从自己的分区目录选择当前项目或个人空间。普通内部轮次控制无需选择账号的权限，直接调用 send 仍支持省略页面引用。执行卡片与撤销只比较页面分区号。已通过类型构建。 |
| 5. 三语测试 | `tests/assistant-personal-partition.test.ts` | 固定时钟，从对应语言资源生成预期的时间、工作情境、页面、附图和移动目的地。另查工作标题、页面名、项目名、含花括号的附图原名和英文无汉字。保留原有 Unicode 汉字断言。测试已转译，三语构建产物另行实测。 |
| 6. 提示词与错误文案 | `apps/local-host/prompts/assistant-context.{zh,en,ja}.json`、`apps/local-host/src/assistant/assistant-{round-materials,external-sessions,present,dispatch}.ts`、`apps/workbench/resources/locales/{zh,en,ja}.json` | 三语模板渲染专业会话进展、对象版本、挂载、关联工作、正文与节选、引用摘要、读取失败及外部会话的数据边界。附图逐个引用原名。对象关系名称只从提示词 JSON 读取。执行方交接简报的中文选择已有就地说明。错误保留业务码，并携带供界面按当前语言渲染的文案键。 |
| 7. 角色文档 | `specs/onboarding-coverage/role-service-design.md` | 按角色服务读写实现写明采用回执的本人层键为空串，分区层键为分区号，个人空间号为 `personal`。成员与默认角色按当前分区读写。已移除 `projectLayerOf` 的旧描述。 |
| 8. HTTP scope 类型 | `apps/local-host/src/assistant/assistant-http.ts`、上述界面语言包、`tests/assistant-personal-partition.test.ts` | 发送和页面放卡在处理业务前检查所传 scope 的字符串类型，以 `assistant.scope` 拒绝非字符串。新用例覆盖 null、对象和布尔值，以及拒绝后工作列表仍为空。已构建，HTTP 用例待运行。 |

## 检查记录

使用 Node 24.15.0、pnpm 11.9.0 和隔离的 `MOLIS_WORK_HOME`。

| 检查 | 结果 |
| --- | --- |
| `pnpm --filter @molis-ai/molis-work-app-workbench run build` | 通过。 |
| `pnpm --filter @molis-ai/molis-work-app-local-host run build` | 通过。首次构建发现角色查找可能返回 null，补上缺失工作拒绝后重新构建通过。 |
| `pnpm health:check` | 通过。 |
| `pnpm boundary:check` | 通过，67 包，0 错误。 |
| `pnpm lint:ci` | 通过。 |
| `git diff --check` | 通过。 |
| esbuild 转译 | 四个指定测试文件及含浏览器用例的 `memory-session-settings.test.ts` 全部转译通过。 |
| 构建产物，进程内调用全局设置路由 | 用真实工作存储、Web 会话凭证检查和 Node HTTP 响应序列化检查 Location。个人空间和 Atlas 项目各返回 302。无效凭证返回 403 且无 Location。其他人的工作和缺失的工作均由工作主人抛出 `assistant.not_found`。此检查未经过监听端口或浏览器。 |
| 构建产物，三语轮次材料 | zh、en、ja 均实际组装了个人工作情境、带引号的附图原名、移到 Atlas 的对象、外部会话背景，并渲染了带原名的界面拒绝文案。英文样本未出现汉字。 |

## 定向测试的阻塞范围

分别执行以下两批，各用一个 worker。两批均以退出码 1 结束。公共运行器在 `prepareIsolatedTestEnv` 中申请临时回环端口时收到 `listen EPERM: operation not permitted 127.0.0.1`。该步骤早于 Node 测试进程启动，四个文件均未执行任何用例。测试和运行器保留原有监听要求。

```sh
MOLIS_WORK_TEST_JOBS=1 node scripts/run-tests.mjs tests/sessions-search-assistant.test.ts tests/memory-session-binding.test.ts
MOLIS_WORK_TEST_JOBS=1 node scripts/run-tests.mjs tests/assistant-personal-partition.test.ts tests/characters-roles-service.test.ts
```

下列用例均待在允许本机监听的环境中验证。

### sessions-search-assistant.test.ts（2 项）

- SRB-02 SRB-06: search indexes only external_session metadata for the local person and drops narrowed entries immediately even at zero query budget
- S-sessions-person-decides S-sessions-untrusted-text: Assistant @ metadata-only and explicit selection enter Round 1 as untrusted data, vanish in Round 2, leave zero relations/memory/stored body, and refuse running-round supplements

### memory-session-binding.test.ts（11 项）

- A4-M binding: Coding accepts one execution identity and retains it after a competing first binding and reopen
- A4-M binding: Assistant's own session is single-assignment without freezing its executor mapping
- global Assistant memory settings redirect only the person's work to its stored partition
- a Home Assistant session writes partition memory in the personal space and an ordinary project cannot read it
- A4-M protected Coding and Assistant manage only their canonical Session and keep classification CAS and archive boundaries
- A4-M global selected-remove and scope-clear retain their existing person selection and related-decision chain
- bound single remove replays the same complete HTTP body, refuses other Session and new operation, and replays with another observed version
- bound single remove resumes accepted-before-sdk-cleanup after reopening without forgotten revision authority
- bound single remove resumes ledger-closed-before-response after reopening without forgotten revision authority
- accepted bound removal is discoverable on its bound page and the reopened Home can globally continue only its explicit original request
- BL-memory-shared-scene-session-binding dual plugins sharing coding scene disambiguate formation, source reading, binding, clear and revocation

### assistant-personal-partition.test.ts（7 项）

- an Assistant without a personal-space resolver cannot create unbound work
- 110-1d: personal work asked from a project page, the Home or the personal space runs in the personal space
- a plugin in the personal space finds the result of a Home work, while the same plugin in another project cannot
- Home accepts a personal work's account choice after another project is refused
- the Assistant HTTP entry refuses a non-string scope before a send or page card
- Home lists the personal space's plugin roles, selected methods and capabilities, even when another partition has removed the plugin
- the round's situation and moved objects use the requested language for both kinds of destination

### characters-roles-service.test.ts（13 项）

- ROLE-02: a member follows the original's latest version in both sections; overriding one keeps the other following and an earlier override
- ROLE-03: only a change to a section the member overrode prompts; keeping clears it until that section changes again; following reads the original again
- ROLE-05: a new task's role is the task's own, else the project's, else the person's, else the Assistant; an explicit Assistant is not inheriting
- B36F-05 saving to the original and undoing use one guarded write for both roles
- ROLE-06: a turned-off project default gives the Assistant naming it, without falling back to the person's default; the setting stays
- ROLE-09: personal work can use roles: the person's default resolves and a chosen original is kept as a stable choice
- ROLE-12: template adoption creates or reuses once per request, replays its receipt and refuses reuse after removal
- the same adoption request in the person layer and personal space replays independently across partition cleanup
- B36F-03 ROLE-12: personal reuse reads the latest edit and still replays the original receipt
- ROLE-13: one roles.list read holds everything the picker and both settings pages show
- ROLE-15: the kit catalog reads originals Home-wide with how many projects use them, and this project's members with the sections they changed
- ROLE-02 ROLE-13: a member reads the original as it is now, and restoring it keeps a following section following
- F-modules-server-03 saveMember rejects duplicate or unknown host_tools on override

## S 用例及其余边界

`S-sessions-person-decides` 与 `S-sessions-untrusted-text` 共用一条用例。唯一改动是恢复已有工作发送时的 caller 参数。拒绝码、数据断言及负向检查均保留原文，S 用例的断言改动数为零。

按任务约定跳过浏览器批和全量测试。此次未操作真实 Home、既有提交历史、远端、CI、门禁脚本或产品裁定。没有待产品拍板项。
