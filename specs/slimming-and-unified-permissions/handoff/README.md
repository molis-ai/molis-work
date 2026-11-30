# C 线交接材料（第 113 批，2026-11-30，换机器用）

**这是交接用的临时目录，W1-b 开 PR 前整个删掉。** 里面的结论要落到各窗口 PR 的描述，或落到 `contract-identity-design.md` §2.2。

## 目录里有什么

| 文件 | 是什么 |
| --- | --- |
| `w1b-open-objects.mjs` | W1-b 机械脚本：去掉 `additionalProperties: false`，`closed-object-schema` 改名为 `object-schema` |
| `w1b-test-files.txt` | W1-b 要跑的 74 个测试文件 |
| `w1b-open-bags.mjs`、`w1b-open-bags.tsv` | 运行期扫描出的 176 处开放袋子（动作@版本、JSON 指针、开放方式），详见下文 |
| `w1a-versions.mjs` | W1-a（M-VER）机械脚本。在草跑副本上跑过：第一遍改 792 个文件，第二遍改 0 个。剩下要手改的见下文 |
| `w1c-gate-heads-up.md` | W1-c 要动到的 G 线门禁文件，以及 8 行 `deferred` 怎么处理 |
| `w1d-w1e-lists.md` | W1-d 的 26 个不可逆动作分类（15 / 3 / 8），W1-e 的主体写法 |
| `upstream-r4-20-r4-04.md` | 上游热点 R4-20、R4-04 在 Work 侧的现状（只读结论） |

## W1-b（分支 `c/113-w1b-open-objects`）

### 测试

74 个文件全部重跑过：
- 72 个直接通过。
- `security-invariants-management`：属于预期变化。冒名的 `actor_id` 现在被丢掉，读取会进到处理器，所以断言改成「和不带它的读取结果一样」。已改，单独重跑 4/4 通过。
- `security-invariants-connection-switch` **还没过**，见下一节。

### connection-switch 未过的原因与做法

**原因：**
- 第 44 行断言「换号结果里，一条拒绝不能带自由文字（例如 `message: "token abc"`）」。
- 输出 schema 开放以后，这条不再成立。
- 而 `apps/local-host/src/connector-usage-switch.ts:79` 把各使用方给的 `refused` 原样转给设置页。今天只调宿主自己的使用方（插件使用方一律不调，BL-1045），但这仍是 C-02 的纵深防线。

**做法（未做）：**
- 第 79 行改成只抄两个字段：`refused: result.refused.map(({ usage_id, code }) => ({ usage_id, code }))`，`switched` 也只抄字符串。
- 第 44 行的 schema 断言改成测汇总结果：
  - 用 `connectorAccountActionProvider(home, () => {}, undefined, undefined, () => stub)` 拿到汇总处理器；
  - `stub.discover` 返回一个 `kind: "system"` 的使用方，`stub.invoke` 返回带 `message` 和凭据字样的拒绝；
  - 断言汇总里每条拒绝只有 `usage_id` 和 `code`，并且整个回答里没有那段凭据字样。
- 不重新封闭 schema，这样符合决定 70。

### 两处类型错误（已修）

- `assistant-offers.ts`：`check` 回调改成块体，因为 `assertActionInput` 现在返回值，跟 `void` 类型对不上。
- `acceptance-http.ts`、`project-review-commands.ts`、`plugin-route-operations.ts`：改用 `assertActionInput` 返回的、已去掉多余字段的值。

### 还没做

1. 修 connection-switch（见上一节，需要先 `pnpm build`）。
2. `pnpm typecheck:tests:check`。
3. `pnpm api:update` 和 `pnpm actions:update`，提交生成的快照。
4. 核对下面这几条安全不变量文档的说法是否还对：S-50、S-82、S-skill-catalog、S-skill-delegation、S-task-grant-subjects、S-07。它们的测试改了，文档没动。
5. 对照表定稿后先发统筹，再写进 PR 描述。PR 要打 full-suite。
6. 删掉本目录。

### 一直保留拒绝的四处（统筹已同意）

| 位置 | 为什么不能只丢掉 |
| --- | --- |
| `mcp-start-preflight.ts` 的 `unexpected_field` | 运行期上下文 MCP 工具，C-06 |
| `horizontal/account/src/upstream/schemas.json` | Auth 仓库的合同，Work 不改 |
| kit-report | C-02 |
| 委托或 adopts 里显式写出的开放袋子 | 它们本来就开放，不受影响 |

### 安全用例对照表（草稿，C-xx 归属待统筹或 T 线核）

- 「以前」：多出的字段在处理器之前就被拒，`actions.input_invalid`。
- 「现在」：在处理器之前丢掉，结果按宿主核过的值走。凡标「无处写入」的，测试用 `tests/fixtures/written-nowhere.ts` 扫遍整个 Home（含 WAL），确认冒名的值哪里都没写。

| 不变量 / 用例 | 冒名字段 | C-xx（草） | 现在的正向断言 |
| --- | --- | --- | --- |
| S-108 RAC-2941、ASC-59（connection-switch） | `actor_id`、`project_id`、`install_id`、`audience`、`credential` | C-11 | 解析结果只剩两条连接；设置页换号照常完成；四个冒名值无处写入 |
| S-17 RCPT-391 / 393、FSS-71、点击用例（agent-run-session） | 会话、作者、回复语言 | C-11、C-05 | 记下的是核过的会话；冒名值无处写入 |
| S-17 APR-17 / 18（project-review-http） | 规则作者、决定人 `actor_id` | C-11 | `created_by` 与 `record.actor_id` 都等于本机本人；冒名值无处写入 |
| S-43 DELEGATE-09（plugin-action-delegation） | 多余字段 | C-11 | 试调用先去掉多余字段再校验，不运行目标 |
| S-85 RAC-407（plugin-trust-http） | 说明「是谁」的请求体字段 | C-11、C-10 | 预览返回 200；各控制步骤的状态和错误码与不带冒名字段时一样；`user_action` 的引用无处写入 |
| S-acceptance-evidence-tier | 层级、缺口字段 | C-11 | 报告里的层级由宿主给 |
| S-character-role-scope | 版本、正文、主人、项目 | C-11 | 读选择前丢掉，不算数 |
| S-composer-source-call | 草稿、接收者 | C-08 | 接收者只来自登记；处理器没有因此多写 |
| S-mainline-own-line | 主人、项目 | C-11 | 只读自己的主线 |
| S-project-instructions-trust | 信任档位 | C-05 | 信任只按宿主自己的读法 |
| S-state-machine-registry-metadata | `project_id` | C-10 | 带不带它，读出来一样 |
| S-ui-locale-memory | 语言 | （不属于硬底线） | 一轮照样用宿主给的语言 |
| S-50 GIT-03、WRITER-03（review-kinds） | `plugin_id`、安装、多余字段 | C-11 | 读取结果与不带这些字段时深相等 |
| S-82（shared-process-types） | 没声明的筛选键 | C-10 | 列表与 `{}` 一样 |
| S-skill-catalog | `named` | C-11 | 读取结果与不带它时深相等 |
| S-skill-delegation 第 3、5、11 项 | 点名技能 | C-11 | 要么 `frozen.skills` 为空，要么 `not_named`；不记使用 |
| S-task-grant-subjects（task-grants） | 身份字段、`all_projects` | C-11、C-09 | `actor_id` 是核过的主体；冒名主体无处写入；只回本项目的待办 |
| S-07（management） | 动作输入里的 `actor_id` | C-01（外层请求体仍封闭） | 与不带它的读取结果一样 |

**C-08 / C-09 / C-11 里以前在处理器之前就拒的用例，现在处理器没有多出任何写。** 现在放行的写只是普通的项目内写：
- 事项落到路径所在的项目；
- 设规则；
- 开一轮；
- 更新页面；
- 换连接。

### 176 处开放袋子（`w1b-open-bags.tsv`）

扫描结果按开放方式分：
- 91 处是「free object」（没写 `properties`）；
- 41 处写明 `additionalProperties: false`（多数是 Auth 同步来的账号合同，保留）；
- 28 处写明 `additionalProperties: true`；
- 16 处是带值 schema 的映射。

**结论：** 这些在 W1-b 之前就都是开放的，没有一处「本来封闭、现在变成随便放」。所以丢掉没声明的字段只会让处理器看到的更少。

**还缺：** 统筹第 (1) 条要的「哪些处理器把袋子里的键展开或存下」逐条清单。今天的结论只靠上面这条不变量和定向 grep，开 PR 前要补成逐行的「展开 / 存下 / 只读」一列。

## W1-a（还没开分支）

**做法：** 从 #2394 的头加 G1 起一个新分支（G1 已经合进 main：`f6a71f616c`），然后：
1. 跑 `w1a-versions.mjs`。
2. 手改三处：
   - `docs/platform/PLUGIN-DEVELOPMENT.md:119`；
   - `skills/molis-plugin-dev/elements.md:9`；
   - CONTRACT-CHANGES 里 W1-a 那一条。
3. 用 `node docs/design/kit/build.mjs` 重建 `docs/design/kit/kit.js`。
4. 构建，跑定向测试。

**残留检查：**
```
rg '/\*\s*@version|host_api_version|manifest_version_invalid'
```
应当只剩 docs 和 specs。

## W1-c（还没开分支）

见 `w1c-gate-heads-up.md`。等统筹定「门禁那一半由 G 线先删，还是并进 C 的 PR」。跨 Home 事件位置与 `demo-seed.ts` 同步改，已获批。

## W1-d / W1-e（还没开分支）

见 `w1d-w1e-lists.md`。统筹的意见：
- **W1-d：**
  - 15 / 3 / 8 的分法接受；
  - B 类 3 个要 P 线逐条确认后才合；
  - C 类里处理器没看过的 4 个（`feed.rules.delete`、`feed.sources.delete`、`issues.delete`、`functions.authoring.delete`）在开 PR 前看完，看完仍拿不准就留在 `destructive`。
- **W1-e：**
  - 约 40 个构造点各自写明主体，接受；
  - 委托带原调用者的主体再加 `delegated_by`，接受；
  - **还要补：** 清单里写明 `system` 相对 `human` 少哪些权、多哪些权，交 P 线确认它确实是更严的一边。

## 统筹的排期与用户裁决（**还没写进 §2.2 文档**）

### 离线恢复句柄（统筹定）

「换成热备、删旧恢复」做成一个 PR，不进换包 PR。

- **主人：** S 线，放在 S 线波 2「Home 存储收敛」那一组。
- **分工：**
  - X 线让出 `apps/local-host` 的 `home-restore-*`、`home-snapshot-*`，以及 `cli-home.ts` 里 restore 那一段；
  - R 线只审 agent-host 两个适配器与 index 导出的删除；
  - C 线审 contracts 里 `MemoryRestoreSdkPort`、`services/memory-restore.ts` 的删除，不写。
- **顺序：** 五个机械窗口全部合完之后才开（波 1 中间不插别的代码 PR），必须先于换包 PR 合入。D-57 里只提前「热备替换」这一段；「导入 Home 秒进主界面、后台建索引」「按活跃账号升级」仍留在 113-6。
- **同一 PR 连根删：**
  - 两个适配器及调用链；
  - `MemoryRestoreSdkPort`；
  - `packages/storage` 的 `home-restore-guard`；
  - 只为旧恢复存在的测试与夹具；
  - 错误码与三语词条；
  - SECURITY-INVARIANTS 里对应的条目。

  真安全的拒绝留在新实现上，并要有拒绝测试：路径穿越、Home 写锁、恢复时宿主不在运行。
- **空窗：** 万一热备赶不上换包，先告诉统筹，不要先删。

### 用户裁决（2026-11-30 弹窗，原话「保持删除」）

Home 恢复后，快照之后删掉的会话、删掉或停用的记忆，保持删除，不被旧快照带回来。

统筹对实现的要求：
1. 不依赖上游已删的离线句柄。Work 在被整份换回的目录之外记一份删除记录（会话终止、记忆删除与停用）。恢复后首次启动，经在线接口把快照之后的那些重删或重新停用。重删完成之前，这些会话与记忆对助理和界面都不可见：是先删再开放，还是启动时挡在读取之前，由 S 线定，写进设计。
2. 要有行为测试：快照 → 删会话与记忆 → 恢复 → 这些会话与记忆都不在，停用的仍停用。旧实现里证明这件事的用例，搬断言，不照搬实现。
3. 删除记录只存标识与时间，不存正文；它的保留期跟着快照的保留期走，不另设一套。

### §2.2 后续小文档 PR 还要写的

- 换包清单按上游 `909b992a4`，标「最终提交待用户确认」：
  - 唯一必须改的：`openNodeRecoveryInspection`、`openNodeRecoveryMaintenance` 从 `@prologue/sdk/node` 删掉；
  - 形状变化：memory-disable 的 `reason` 改为可选；known-not-happened 的 `why` 可省；新增 `outcomeUnknown(message)`，供子代理输入命令「做完后结果未知」那一支用。
- #198 的三项。
- 离线恢复句柄一项，加上面的排期和裁决。

换包本身「等上游全部做完再说」（用户定），**不碰 `vendor/prologue-sdk/`**。
