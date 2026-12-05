# PR #2613（113 P 线 0a）安全复查 · 2026-12-04

**结论：有要问用户的**（另有两处必须改）

- 评审对象：`refs/tmp/pr2613-a`（93bc1866e5），对照 `origin/main`（740d23dbb9）。
- 只读评审：没改文件，没构建，没跑测试。下文行号都指 PR 头。
- 标注含义：
  - 已核实：读过代码，结论直接来自代码。
  - 推断：由代码推出，没有实际运行验证。
  - 未证实：没查到底，需要再看。

---

## 一、先请统筹去问用户：由拒变放，但 PR 正文没列出，或所写依据可能管不到

背景先说清楚：

- `actionPermission`（`apps/local-host/src/permission-host.ts:149-165`）判定时，作用域一律取**调用方自己所在的空间**。目标动作即使登记在 Home 上（连接器、助理模型库等），也算「同一空间」。
- 0a 之后，凡是受众包含 `agent` 或 `plugin`、效果标成 `read` 或 `local_write`、又没写 `plugin: false` 的动作，同一空间里任何已启用的插件都能直接调。判受众的 `actionReachesAudience` 在 `packages/contracts/src/platform/actions.ts:493-496`，与 main 相同。
- 以前挡住这些调用的，是 Manifest 的 `consumes` 精确名单加上安装时的授权。（已核实）

PR 正文的 R2A-1 只举了 `agent.draft-text`、`git.*.prepare`、`commands.*.list` 三个例子。依据是 spec 的序3（:228）与矩阵 :263、:264。矩阵确实写了「连接器」和「平台服务（模型/……）」默认放行。

但下面几类有共同的问题：效果标得比实际轻，或者动用的是**本人个人账号与凭据**，所以本该出 `PROMPT` 的调用没有出。依据管不管得到这几类，要用户来定，这里不替统筹下结论。

### A. `connectors.web_search.query`：标成读，实际把插件给的文字发到外网（推断，代码已核实）

- 定义：`apps/local-host/src/web-search-actions.ts:27-29`，效果 `read`，作用域 home，受众 user/agent/mcp。
- 处理器：`connector-web-search.ts:98-114` 的 `runWebSearch`。它把查询词发给 AnySearch 或本人连上的搜索账号，本质是 `external_send`，还可能用到本人的凭据。
- 0a 后同一空间的插件不经任何确认就能调。

### B. 连接器 MCP 工具与 `resources.read`：受众写明包含插件，效果由外部服务器自报（推断，代码已核实）

- 定义：`apps/local-host/src/connector-mcp-actions.ts:79-106`，受众显式带 `"plugin"`，作用域 home。
- 效果由 `mcpToolEffect(tool.annotations)` 定（`mcp-tool-actions.ts:91-95`）：
  - `readOnlyHint: true` 判成 `read`；
  - `destructiveHint` 与 `openWorldHint` 都为 false 时判成 `local_write`。
  - 这两个标记都来自**不受信的外部 MCP 服务器**，服务器怎么写，平台就怎么判。
- 这些工具走的是本人已连接的外部服务与账号。
- 以前能力 id 是 `mcp.connector.<连接>.<工具>`（:43），`consumes` 要求精确匹配（main 上 `plugin-actions-client.ts:145`），所以插件实际调不到。现在只要服务器自报只读或本地写，插件就能调。
- 对照：项目里的外部 MCP（`external-mcp-actions.ts:65-71`）用的是 `mcpToolEffect(undefined)`，结果是 `destructive`，插件仍然够不到。（已核实）

### C. `connectors.records.read`：读本人邮件、通知、日程和文件（推断，代码已核实）

- 定义：`apps/local-host/src/connector-record-actions.ts:25-27`，效果 `read`，受众 user/agent/mcp。
- 经本人已连账号联网读取私人内容。
- 同类的还有：
  - `connectors.account.read`（`connector-account-actions.ts:36-38`，联网读登录身份与授权范围）；
  - `connectors.methods.read`、`connectors.connections.read`、`connectors.authorization.read`、`connectors.usages.read`。
- 矩阵 :268「个人空间 ↔ 被勾选的空间」写明：在项目空间里用个人空间的「已连服务」要先勾选（D-13）。
- 但 `actionPermission` 把 Home 动作算作调用方所在空间，所以没走这条地板（推断）。

### D. `agent.mcp.save` 加 `agent.mcp.control connect`：能起任意本地程序，却标成本地写（推断，处理器已核实）

- 定义：`packages/contracts/src/services/agent-host-capabilities.ts:458-467`，两个都是 `local_write`，受众只有插件（`pluginOnly`，:248）。
- 输入允许 `transport: "stdio"`，可带任意 `executable`、`argv`、`directory`（:240-243）。
- 处理器 `horizontal/agent-host/src/library-actions.ts:18-45`：
  - 保存时只要求目录已授权，而插件调用方能用的授权目录就是项目输出目录（`apps/local-host/src/agent-host-composition.ts:344`）；
  - `connect` 会真的启动这个进程。
- 实质是 `exec`，却绕过了 PR 自己的 A2R-1（`exec` 要问人，没问就拒）。同一空间任何已启用插件都能配置并运行一个本地程序。
- 这一条与「本地写默认放行」的依据正面冲突，最需要用户拍板：是改效果标注，还是接受现状。

### E. 插件可以改本人在 Home 层的连接器设置（推断，代码已核实）

以下都是 `local_write`，受众 user/agent/mcp：

- `connectors.connection.control`（`connector-management-actions.ts:40-43`）：启用或停用本人的连接；
- `connectors.authorization.cancel`（:56-59）；
- `connectors.local.prepare`（`connector-local-actions.ts:8-19`）、`connectors.cli.prepare`；
- `connectors.setup.prepare`（`connector-setup.ts:13-15`）、`connectors.setup.execute`（`connector-setup-execute.ts:9-11`）。

这些都注册在同一个提供方 `connectorAccountActionProvider` 下（`connector-account-actions.ts:106-109`，在 `project-host.ts:352` 登记）。项目里的插件能改 Home 级的本人设置，是否算「同域本地写」要用户定。

### F. 花钱的模型与生图调用不止起草一项（依据字面上覆盖，但 PR 正文只点了 draft-text）（已核实）

正文「起草动作现在的档位」一节只说了 `agent.draft-text` 能花一次模型调用。实际上同一空间的插件不经声明还能调到不少花钱的动作，例如：

- `images.jobs.start`（`plugins/native/images/src/actions.ts:35`，`local_write`）：把提示词发给付费的第三方生图服务；
- `images.connections.save`（:31，`local_write`）：能改 `base_url`。凭据会不会跟着发到新地址，**未证实**（`service.ts:119,182`）；
- 以及：表单出题、灵光、工作流、PPT、页面、数据集 `columns.ai`、Cognia 的 `knowledge.synthesize` 与 `knowledge.query`、待办整理、判断规则、`home-actions.ts:107`（`cost: metered`）、事项命名、收件箱、技能（`packages/contracts/src/services/skills.ts:673,736,758`）、会话 :581、资料 :426 等。

矩阵 :264 写了「模型」默认放行，所以依据字面上管得到。但「同一空间的插件可以无声地花本人的钱、把内容发给第三方生图服务」这一点，正文应当列全，再请用户确认是否接受。

---

## 二、必须改

1. **`notePluginLeftPartition` / `notePluginJoinedPartition` 没有生产调用方，注释却说有。**（已核实）
   - 位置：`apps/local-host/src/permission-host.ts:91-97`、`:125-132`，是本 PR 新加的。
   - 注释写「The Host's plugin assembly calls it」，但全仓库只有 `tests/project-approvals.test.ts:980,982` 在调。
   - 后果：`hostPermissionAnswers` 的 `inPartition`（:59-60）对 Home 级插件，只要没有记过「离开」，就在**每个分区**都算启用。Home 级插件被移出某个分区后，权限服务仍按启用放行。这是 C-09 的缺口（影响面是推断）。
   - 要么在装配处接上，要么删掉这两个方法和那句注释，并在正文写明「暂不覆盖」。

2. **正文与 S-15 说「C-11 跨空间仍被拒」，但 0a 这条路上碰不到跨空间地板。**（已核实代码，影响面推断）
   - `actionPermission` 把 `scope` 和 `caller.project_id` 都设成调用方自己的空间（:156-161），所以权限服务里的跨空间判断永远不会触发。
   - 实际挡住跨项目的是「每个项目有自己的动作目录，调用者由宿主签发」。
   - 而 Home 级动作则被一律算作同空间，这正是第一节 C、E 两条的根源。
   - 正文和 S-15 的说法要改准。用例「PW-2」测的只是「插件在那个分区没启用」，并不是跨空间地板本身。

---

## 三、建议

1. **委托之后，嵌套调用可以借用委托方 A 的全部可达范围。**（推断）
   - 位置：`apps/local-host/src/plugin-action-delegation.ts:36-66`。
   - 原调用者是插件时，外层的钉住会被去掉，B 以 A 的身份嵌套调用。以前受 A 的 `consumes` 限制，现在是 A 能到的一切。
   - 将来有人对 B 写了显式拒绝，或者 A 拿到了 `exec` 授权，都能经委托绕过去。建议在 S-43 写明，或者让嵌套调用同时问一次 B。

2. **旧注释还在说 `consumes` 名单在把关**，请随本 PR 或 0b 一并改：
   - `packages/contracts/src/modules/projects.ts:403`；
   - `packages/contracts/src/modules/workspace-artifacts.ts:576`，可能还有 :12；
   - `apps/local-host/src/plugin-callers.ts:82`；
   - `apps/local-host/src/plugin-executor.ts:110`；
   - `apps/local-host/src/plugin-platform.ts:112`；
   - `packages/contracts/src/platform/permissions.ts:246`：说 `workspace:read` 等「仍是插件可声明的权限」，现在已不管调用别家动作，措辞要说清。
   - `local-web-actions.ts:110-123` 正文已列为 P3a 遗留。（已核实）
   - 中英文 locales 里没找到安装确认页声称 `consumes` 限制的文案。（已核实，按 consum、「会调用」检索）

3. **`runsPluginsBeside` 的键与 `spaceOf` 不一致**（低风险，推断）。
   - 生产上的唯一调用在 `local-plugin-development.ts:118-126`，用 `runtime.project_id` 作键。
   - 权限判定用的是 `spaceOf(project_id)`（`permission-host.ts:136`），会把助理个人主人 id 映射成个人空间 id。
   - 若开发入口在个人空间试跑，登记会对不上，结果是更严（拒），不会放宽。
   - 另外，开发用 Manifest 理论上能列出另一个已安装但停用的插件 uuid，让它在该分区算启用（推断，低风险）。

4. **正文测试表的文件名写错一处**（已核实）。
   - 「`action-dependencies`「SYS-15-D1」」这条用例实际在 `tests/security-invariants-plugin-dependencies.test.ts`（改了 126 行）。
   - `action-dependencies.test.ts` 只改了 2 行，是 `allowed_capability_ids` 换成 `allowed_actions`。

5. **公开合同的两处改动**正文没写对调用方的影响：删 `ActionCallContext.allowed_capability_ids`、`retainAuthority` 加 `own_call`。见 `tooling/gates/api/contracts/platform/actions.txt`、`plugin.txt`。
   - 这两处不是存储变更，不必进 `docs/system/CONTRACT-CHANGES.md` 的存储登记。
   - 但按 AGENTS.md「PR 里写对调用方的影响」，应补一句。（已核实）

6. 正文「已知现状」承认：目前没有生产入口能写显式拒绝，PW-4 只有测试能造出来。也就是说，0a 合入后到 ② 窗口之前，**本人没有任何办法拒绝某个插件调某个动作**。这一点也应当随第一节一起告诉用户。（已核实）

---

## 四、已核实无问题

- **单一门且失败即拒**：内核 `pluginPermits` 端口不存在、抛错、返回非 `true`、返回 `prompt`，都以 `actions.plugin_permission` 拒（`apps/local-host/src/permission-host.ts:149-165`；用例 `action-service`「113 P 0a PW-7」）。
- **副作用前复查**：`beforeEffect` 之前再问一次（经登记可用性的 assertCurrent）。用例覆盖停用、`release` 之后零写入。
- **身份**：只认宿主签发的调用者，不从输入读；冒充别的安装或项目仍是 `host.plugin_caller_mismatch`。
- **`exec` 从放到拒**：全仓库只有三个 `exec` 动作，都是连接器的：
  - `connectors.local.execute`（`connector-local-actions.ts:20`）；
  - `connectors.cli.connect`（`connector-cli-actions.ts:14`）；
  - `connectors.connection.check`（`connector-management-actions.ts:38`）。

  plugins、modules、horizontal、examples 里没有插件调它们，所以 A2R-1 不会弄坏现有插件。Characters 的 `launch` 是 `exec`，但只给本人（`LOCAL = ["user"]`）。注意第一节 D 是绕开这条的口子。
- **没有 Home 的宿主**：权限库开在内存 `:memory:` 里，写授权都要求本人（`horizontal/permissions/src/permission-service.ts:54` `requirePerson`，在 :225、258、263、280、284、288、301 使用）。生产代码不调 `recordGrant` 或 `setDirectoryMode`，与正文一致。
- **`home.actions.execute`**（`apps/local-host/src/home-offer-actions.ts:22-42`）：转调时保留插件主体，被调的动作会再判一次，不是洗身份的通道。
- **agent-host 的消息与后台任务动作**只能动调用方自己的会话（`horizontal/agent-host/src/message-actions.ts:12-56`，`ownerMatches`）。
- **错误码**：`actions.plugin_permission` 在 main 上就已存在（`packages/contracts/src/platform/action-errors.ts:52`），本 PR 没有新增错误码。
- **观测**：拒绝经动作出口报给采集一次，同步、异步两条路都有用例（`tests/action-sync.test.ts`「113 P 0a PW-4 both dispatch paths …」）。没有新增入口，所以不需要新登记 `OBSERVATION_COVERAGE_PLAN`（推断）。
- **`allowed_capability_ids`**：PR 头除文档外已无残留（`git grep` 为空）。
- **测试卫生**：
  - 改动的测试里没有新增 `setTimeout`、`sleep` 或 `delay`；
  - 实现代码只有一处 `as`（`plugin-action-dependencies` 的 `return result as Output`），是原有代码挪了行，不是新增；
  - `tooling/gates/test-typecheck-baseline.json` 只往下降（3509 → 3507）。
- **测试表逐行**：
  - 表里各行在 diff 中都能找到对应的改名或新增；
  - 表外改动的文件（`action-plugin-audience`、`agent-sdk-effects`、`mcp-action-grants`、`plugin-owner-effect-fence`、`observation-*`、`security-invariants-evaluation`、`agent-plugin-identity`、`functions-version-contract` 等）都只是给 `ActionService` 或 `LocalHost` 补上 `pluginPermits: () => true` 测试端口，或把 `allowed_capability_ids` 换成 `allowed_actions`，没有放宽断言；
  - `security-invariants-plugin-dependencies` 的 PW-6 把「没有 `dependency:write` 的插件被拒」改成「能写，本人拒绝后拒」，与表中 R2A-1 一致。
- **S- 文档的「」**：S-15、S-43、S-50、S-54、S-prompt-commands 本 PR 新增行里共 171 个「」。除一个外都能在测试里找到同名标题。唯一例外是 S-15 的「插件够得到 Agent 的动作」，那是 main 上就有的规则名，不是本 PR 引入的。

---

## 五、未证实

- `images.connections.save` 改了 `base_url` 后，保存的凭据会不会发到新地址（第一节 F）。
- Home 级插件被移出分区时，`partition_plugins` 有没有别的路径挡住它在该分区收到调用（第二节第 1 条的影响面）。
- 第一节各条的依据：spec §5.9 与方向审阅笔记（`direction-review-p-line-wiring-0a-1204.md`）本轮没有通读。「连接器 / 平台服务 read」是否本意包含联网读、本人凭据和私人内容，要用户定。

### 扫描范围（第 3 项 d）

- 目录：apps、horizontal、modules、plugins、packages、server、examples。
- 方式：
  - `grep -rlE 'audiences: *\[[^]]*"(agent|plugin)"'`，命中 87 个文件；
  - 另检索 `cost: "metered"`、`effect: "…"`、`"exec"`；
  - 再补查自写 `define` 帮手里的受众（Cognia、Goals、Characters）。
- 没覆盖到的：受众或效果经变量层层拼出来的定义，可能有漏网。

## 收口评审（5696aaff96）

对象：`refs/tmp/pr2613-c`（0a + 0b + 合后整改，已含 origin/main 82bd1a38b7）。对照：统筹合后整改清单（一至六）、PR 正文、上次（93bc1866e5）的结论。只读，没构建、没跑测试、没用 --remerge-diff。行号都按头 c。标注：已核实 = 读代码或测试确认；推断 = 由代码推出、没有测试证明；未证实 = 没查到底。

结论：**有要问用户的**。第 1、2 条是由拒变放但 PR 正文没列，请统筹去问用户，这里不下结论。其余各项没有发现要退回的缺陷。

### 一、先问用户：由拒变放，PR 正文没列

1. **别的插件能让 Feed 用本人已连的账号去拉取**（推断，读代码得出）
   - `feed.sources.sync`（`plugins/native/feed/src/source-actions.ts:53-54`）：
     - 受众 `SHARED = ["user","agent","mcp"]`（:19）；含 agent，按 `actionReachesAudience` 插件也够得到。
     - 效果 `local_write`，计费 `metered`，作用域是项目。
   - 来源是账号型（github / gmail / notion / linear）时，处理器走 `ports.connectorSync(caller).sync(...)`（:102-104），用的是本人给 Feed 绑的账号。
   - 0a 之前：调用方要在 consumes 里列出这个动作，还要持有 `feed:read` 和 `feed:write`。0a + 0b 之后：同空间里任何已启用的插件，按 `scope_default` 就能触发。
   - 拉到的内容可以再经 Feed 自己的读动作读出来。
   - 同一组里还有这些 `local_write` 动作，同样对同空间插件放开：
     - `register`、`add_account`（为某服务加账号来源）；
     - `update`、`schedule`（可以设成按分钟自动拉取，每次都计费）、`enabled`。
   - 仍然挡住的：`delete` 是 destructive，要问人；`disconnect` 和 `tick` 只给本人。
   - 和用户决定的关系：
     - 合后整改清单「一.1」与决定 70（已登录账号给别的插件用，要本人点一次）管的正是「借本人账号」。
     - PR 正文「一」只把连接器自己的动作挡在 Home 门后；Feed 是项目级动作，不过这道门。
     - 正文「二」的计费清单里也没有 `feed.sources.sync`。PR 正文里完全没提 Feed。
   - 要问用户的是：经 Feed 间接用本人账号，算不算决定 70 管的范围。算的话，要像连接器动作那样维持「声明并获授才能调」。
   - 没查完的：连接器同步那一侧有没有按「原调用插件」再核一次绑定授权（未证实）。如果核了，这条不成立。

2. **不点名任何权限的 Home 级动作，现在不用 consumes 就能调**（推断，严重度低）
   - `actionPermission` 的 Home 过渡门（`apps/local-host/src/permission-host.ts:145`）是 `permissions.every(...)`。动作写 `permissions: []` 时，这一条恒为真。
   - 涉及的动作：`observation.*` 的插件可达读取、`state_machines.list/get`、`overview.read`、`actions.usages.read`、`assistant.rules.list`。
   - 以前插件只要在 consumes 里列出就能调，不需要授权；现在列表没了，同空间插件按读的默认直接放行。
   - 都是读，且大多本来就有意对插件开放，但正文「一」写的是「Home 级仍受门」，没说空权限的这些等于没有门。请统筹决定：在正文列一句即可，还是要问用户。

3. **Images 连接卡还有一条社会工程路径**（推断）
   - 这一项正文已单列为放开项。
   - 凭据会不会跟到新地址：已核实不会。
     - `pinnedImagePort` 和 `requirePinnedTo`（`apps/local-host/src/plugin-image-generation-service.ts:56-81`）在 bind 和 generate 之前都核对固定的地址；
     - `inspect` 对地址对不上的连接报不可用（`plugin-image-connections.ts:22-40`）。
   - 但正文 :121 写「要本人在连接卡里重新连接才行；没有凭据外发的缺陷」，说轻了：
     - 别的插件把 `base_url` 改成恶意地址后，卡片会以「连接不可用」请本人重连；
     - 本人如果照着输入新密钥，`saveImageKey`（`plugin-connection-need-http.ts:145-210`）会新建连接并固定到恶意地址，此后生成都发往那里。
   - 卡片响应里带了 `origin`；界面有没有醒目地显示「地址被改过」，没查（未证实）。
   - 建议正文改成：「需要本人在看到新地址后重新连接」。也请统筹判断是否要问用户：改地址后卡片要不要明确提示。
   - 小问题：正文 :116 写「改别的项目里 Images 的服务地址」，按代码是同一项目里 Images 插件的设置，应改为「改同一项目里 Images 的服务地址」。

### 二、逐项核查

**A1 本人账号类动作与 Home 过渡门**（已核实）
- 连接器 local / cli / account / web_search / records / setup / setup-execute / management / MCP / setup-intent 各动作都是 `scope: "home"`，并且点名了非空权限，过渡门（`permission-host.ts:145`）对它们成立。
- 没声明且没获授的插件被拒，用例是 `project-approvals`「…and a Home action only while it also holds the permissions it names」。
- 持有并获授的插件照旧能调，和 0a 之前一样。
- 门按「动作点名的权限」判定，不按真实作用域或效果判定，是过渡做法。正文写明由 P3 收掉，可以接受。
- 重走上次的 A–F 各点：除第一节 1、2 外，没有新缺口。

**A2 `agent.mcp.save` / `agent.mcp.control`**（已核实）
- 判定在写之前：`saveMcp` 依次走 authority → placeOf → `mcpLibrary` → beforeEffect → 写（`horizontal/agent-host/src/library-actions.ts`）。`mcpLibrary` 在 `!authority.manifest.mcp || !mcp_owner` 时抛错（`horizontal/agent-host/src/index.ts:437-441`）。
- 身份来自上下文：`pluginFor(call)` 取 `call.invocation.plugin`（`capability-registration.ts:70-98`），声明取 `caller.declaration.manifest.agent`（`agent-host-composition.ts:302-345`）。
- 不能借委托：plugin 受众的原调用保留自己的安装（S-43，未变）。
- 测试同时断言了拒绝和零写入：`named("mcp.save")` 与 `mcp.control` 为空，Coding 正常通过。
- 用例只走 http transport，stdio 的拒绝路径由同一个 `mcpLibrary` 守住（推断）。

**A3 `connection.control`、`authorization.cancel`、`local/cli/setup.prepare`、`setup.execute` 谁能调**（已核实）
- 只有两类调用方：本人、agent、mcp 受众；或者声明并获授了 `connectors:management:write` 的插件。
- `connector-plugin-slot-actions.ts:24` 的元数据只给 user。

**A4 `images.connections.save`**：见第一节 3。凭据不会发往改过的 `base_url`（已核实）。

**B 合后整改「三」**（已核实）
- `notePlugin*` 与 departed 路径已删。
- C-11 说法改为「这一问的空间永远是调用者自己的；跨项目由各项目的动作目录挡」，与代码一致（S-15.md）。
- 合同的 `own_call` 已删，内核用 `pluginPrincipalCall` 判断，并且排除生成的首页。首页的拒绝用例在 `tests/action-service.test.ts`：断言 `actions.forbidden`、`asked===0`、零写入。
- CONTRACT-CHANGES 的 0a、0b 两条都在，含对调用方的影响和快照更新。
- 推断：`retainAuthority` 对所有插件本身的调用重新钉住目标，语义比原来的 `own_call` 宽；已登记在 CONTRACT-CHANGES。
- 推断：「Home 监督器在每个分区都算启用」只影响 studio、shelf 这些平台入口。

**C 0b 抽查**（已核实）
- `local-web-actions` 页面阶段：`stageReadAuthority` 改为经权限服务判定，并且仍要求所属插件持有动作点名的权限；只用于只读阶段。所以页面比后台更严，这是一致性上的提醒，不是由拒变放。
- SDK 遇到遗留的 `consumes`：没有未知字段检查，静默不读，与 CONTRACT-CHANGES 的说法一致。
- 界面文案与 skill 文本：没有残留的 consumes 判定说法；旧注释已按整改清单「四」改掉。
- `tooling/plugin-cli/src/create.ts` 只改成 `capabilities: { provides: [] }`。

**D 由拒变放总表**（自己列的，与正文比对）
- 正文已列，依据清楚：
  - 计费动作逐个列名（正文 :110）；
  - 同空间读和普通写按默认放行；
  - `images.connections.save`；
  - Characters 的角色读取；
  - Coding 的 runtime 文本读取；
  - Git 审查的发起（S-50 三条用例）；
  - 命令读取（S-prompt-commands）；
  - `connectors.connection.availability`（RAC-493a）；
  - 页面阶段读（RAC-2505 / 2507）；
  - Goal 动作（PG006）。
- 正文没列的：第一节 1（Feed 的账号拉取和来源管理）、第一节 2（空权限的 Home 读）。
- 本次只做了增量扫描（a→c 和 0b 文件），扫描法同第五节。经变量拼出来的定义可能有遗漏。

**E 测试编号与 S- 文档**（已核实）
- 改名的用例都在原编号上加了 `113 P 0b PW-6` 或 `PW-6 PW-4`，翻转处都有断言。
- 删掉的用例：PRR-05、「capability requirements must also appear in capabilities.consumes」，正文已列；PG110-03 / 04 退役，specs 和 docs 里已经没有引用。
- `formDraft` 与 `DraftStore` 的用例来自 main #2605，不是本 PR 的。
- S- 文档：表格行里新写的「」共 16 个，在头 c 的测试中逐个都找到对应标题（各命中 1 个文件）。
- S-15.md:56 的「调用者」在正文段落里，不在表格行的测试引用之后，门禁（`scripts/gates/security-invariants.mjs:164`）不会读它。

**F 门禁与写法**（已核实）
- `tooling/gates` 只有这些变化：`actions.txt`、`plugin.txt` 快照，以及三处基线下降（typecheck 3509→3507、plugin-dependencies 3→2、read-one-id 9→8）。
- a→c 增量里没有新增 sleep 或长 setTimeout。
- 源码增量里没有新增处理器输入的 `as` 强转。

## 补核（5696aaff96，12-04）

只读核对，没有构建也没有跑测试。行号对应 `refs/tmp/pr2613-c`，标了 main 的除外。

### 1. Feed 账号型来源：同空间插件 X 没声明 feed 或连接器权限时能走到哪一步

**能否调到**（已核实）
- `feed.sources.*` 的受众是 `["user","agent","mcp"]`（`plugins/native/feed/src/source-actions.ts:19`）。
- `actionReachesAudience` 规定：只要动作给了 agent、又不是不可逆的，插件就能调到（`packages/contracts/src/platform/actions.ts:492-495`，本 PR 没改这段）。
- 所以 X 能调这六个：`register`、`add_account`、`update`、`schedule`、`enabled`、`sync`。
- 调不到的三个：`delete`（destructive）、`disconnect` 和 `tick`（都只给 user）。

**准入**（已核实）
- 内核对插件本身的调用不再核权限（`packages/kernel/src/action-execution-context.ts:90`）。
- 对别家插件的动作，`dependencyCaller` 不再 `requireGrant`（`apps/local-host/src/plugin-actions-client.ts:186-200`）。
- Feed 是项目级动作，不经过 Home 门（`apps/local-host/src/permission-host.ts:145`）。
- 调用上下文的 `permissions` 一直是 X 自己的 `context.grants`（`plugin-actions-client.ts:198`），进了 Feed 的处理器也不换。

**Feed 处理器之后，到连接器那一侧**
- X 直接调 `feed.sources.sync`：会被拒（推断，没有用例证实）。
  - Feed 调 `services.sourcePull.connector.pull` 时，客户端核对的是本次调用的 `scope.caller.permissions`，也就是 X 的授权。
  - X 没有 `connections:use` 和 `sources:pull_connector`，抛 `source_pull_connector_permission_undeclared`（`packages/plugin-runtime/src/source-pull-connector.ts:46-50`）。
  - 所以这一路确实按「最初调用的插件」核了一次，但核的是权限，不是绑定。
- 宿主那一侧不按原调用插件再核（已核实）。
  - 拉取时按 `target.plugin_id`（Feed 自己）加上 `record_key`（source_id）取本人的绑定（`apps/local-host/src/connector-source-pull.ts:185-197`，`apps/local-host/src/connector-plugin-requests.ts:61-64`）。
- X 新建的账号来源拉不到东西（已核实）。
  - 绑定按来源逐条记，新来源没有绑定，拉取得到拒绝回执（`connector-source-pull.ts:62-66`），要本人去绑。
- **能走通的一条路**（推断）：
  1. X 调 `feed.sources.update`，把本人已绑来源的 Gmail 范围从「未读收件箱」改成「全部收件箱」等枚举值（`plugins/native/feed/src/source-service.ts:127-140`）。
  2. X 调 `feed.sources.schedule` 把来源设成每分钟拉一次，或调 `enabled` 重新打开它。
  3. 到点后，平台时钟以 Feed 自己的身份调 `feed.sources.wake`（`plugins/native/feed/src/runtime-wake.ts:29-36`，受众只有 plugin，权限沿用 `tick` 的）。这次用 Feed 的授权和本人的绑定去拉。
  - 「wake 带的是 Feed 的授权」是推断，宿主时钟的调用上下文没有逐行追。
- **X 能读到拉回来的正文**（已核实到代码）：
  - 连接器条目的 `title`、`summary`、`body` 直接写在 Feed 条目表里，不进证据库，也不带 `content_ref`（`plugins/native/feed/src/connector-sync.ts:54-70`，`plugins/native/feed/src/store/items/ingest.ts:80-85`）。
  - `hydrate` 遇到没有证据引用的条目原样返回，不去读证据库（`plugins/native/feed/src/plugin.ts:98-100`）。所以不会撞上 `evidence:read` 的核对（`packages/plugin-runtime/src/source-pull-service.ts:74-80,164-171`）。
  - `feed.subject.read` 的受众含 plugin（`packages/contracts/src/platform/action-subjects.ts:80-84`），处理器不看调用方，直接返回 `body`（`plugins/native/feed/src/content-actions.ts:52-57`）。
  - `feed.items.content` 也能调到：给了 agent 就算插件可达（`plugins/native/feed/src/inbox-actions.ts:17`），处理器同样不看调用方（`inbox-actions.ts:110-114`）。
  - `feed.search.entries` 列出全部条目的 ID、标题和摘要（`content-actions.ts:41-51`）。
  - 对照：RSS 等公开来源的正文在证据库里。X 读这类正文时，`hydrate` 用 X 的权限读证据库，会被拒。
  - Gmail 连接器实际是否填 `body` 是推断，至少有标题和摘要。
- **结论**（推断）
  - X 没有任何 feed 或连接器权限，也能读到本人账号里已经被拉进 Feed 的邮件和消息。
  - X 还能改已绑来源的范围和拉取计划，让 Feed 用本人的账号拉更多内容，再读出来。
  - X 自己调 `sync` 会在连接器客户端被拒，但不调也能拉到。
  - 这就是「借本人账号」的一条间接路。
- **main 上同一条路在哪里被拒**（已核实）
  - 头一道：`apps/local-host/src/plugin-actions-client.ts:306`（main），没在 consumes 里列出就是 `actions.forbidden`「插件没有声明消费这项动作」。
  - 列了的，`:193-194`（main）的 `requireGrant` 要求 X 持有 `feed:read`、`feed:write`，以及动作点名的 `evidence:read`、`sources:pull_connector` 等，见 `plugins/native/feed/src/runtime-actions.ts:31-44`。
  - 内核兜底：`packages/kernel/src/action-execution-context.ts:86`（main）的 `permissions.every`。
  - 所以这是由拒变放。

**顺带：0a 可能让一部分翻转实际用不了**（推断）
- 提供方的平台服务核的都是 `scope.caller.permissions`，也就是 X 的授权。例如：
  - `packages/plugin-runtime/src/image-generation.ts:43,62`；
  - `packages/plugin-runtime/src/model-service.ts:112`；
  - `packages/plugin-runtime/src/connections-service.ts:101`；
  - `packages/plugin-runtime/src/materials-service.ts:93`；
  - `packages/plugin-runtime/src/source-pull-service.ts:79`。
- 正文说已放开的一些计费或模型类动作（如 `images.jobs.start`），被没有相应权限的插件调用时，可能在处理器里面才被拒，功能上没真正放开。
- 本次没有逐个核对，建议统筹决定是否抽一个动作看看。

### 2. 五个不点名权限的 Home 级读动作：插件本身调用时拿到什么

前提（已核实）：
- 五个动作都给了 agent，插件按受众规则都能调到。
- 它们的 `permissions` 都是 `[]`，Home 门（`permission-host.ts:145`）对空权限恒为真，后面交给权限服务按效果判定。

| 动作 | 插件调用拿到什么 | 收窄依据 | 归类 |
| --- | --- | --- | --- |
| `observation.records.query` / `evidence.get` / `coverage.get`（`packages/contracts/src/services/observation.ts:551,571,589`） | 只有调用方所在项目的工作记录。项目里谁留下的都有：别的插件、本人、Agent，不按插件过滤。`coverage` 还包括 Home 级的覆盖登记（`project_id=''`），那是登记表元数据，不是内容。 | `horizontal/observation/src/access.ts:62-77`：非本人不能跨项目，也不能用 `all_projects`，只得到 `single(caller.project_id)`；`evidence.get` 用 `:102-112` 核对记录所属项目。用途默认是 `assistant`，不能用 `lookback`，用途关着就拒（`access.ts:25-36`）。处理器在 `horizontal/observation/src/read-actions.ts:156-161,308-320,429-432`。 | 只要在正文补列（已核实）。注明「同项目内含别的插件和本人的记录」。 |
| `state_machines.list` / `get`（`packages/contracts/src/platform/plugin-state-machines.ts:82,98`） | 平台、调用方所在项目和 Home 级各安装申报的状态机。只有元数据：状态、家族、起止状态、安装 ID 和安装状态。 | `packages/plugin-runtime/src/state-machine-registry.ts:106-107`：项目取 `caller.project_id`，不从输入读。 | 只要在正文补列（已核实）。 |
| `overview.read`（`packages/contracts/src/platform/plugin-overview.ts:207`） | 插件调用会被拒，不变。 | `horizontal/search/src/overview.ts:38-45` 的 `overviewReaderKind`：audience 是 plugin，或带 `calling_plugin_uuid` / `host_plugin`，都返回 null。处理器 `apps/local-host/src/overview-actions.ts:35-36` 抛 `actions.forbidden`，availability（`:18-22`）也标为不可用。 | 实际没有放开（已核实）。正文写一句即可。 |
| `actions.usages.read`（`apps/local-host/src/action-usage-actions.ts:8`） | 调用方自己目录（所在项目或 Home）里各使用位置报告方的结果，例如流程步骤、角色范围。`mcp.grants.usages` 只给 user，插件拿不到。 | `action-usage-actions.ts:23-27`：用调用方本人去 `discover` 再 `invoke`，各报告方自己的准入照常适用（同样是 0a 后的口径）。 | 只要在正文补列（已核实）。 |
| `assistant.rules.list`（`apps/local-host/src/assistant/assistant-rule-actions.ts:27`） | 本人给个人助理设的全部提醒规则：在哪些页面不提醒、暂停到什么时候、例外情况，以及本人的原话。不分项目。 | 不收窄。处理器 `:95` 是 `handle: async () => ({ rules: service().followUps.rules() })`，不看调用方。 | 返回了超出调用方空间的内容，要维持拒绝（已核实）。 |

**同一组里还有更严重的**（已核实到代码；按 local_write 默认放行这一点是推断）
- 同一个 `define` 给了 `["user","agent"]` 和 `[]`（`assistant-rule-actions.ts:22`），所以这些也都对插件可达：
  - `assistant.rules.add` / `remove`（local_write，`:28-40`，处理器 `:96-97` 不看调用方）：X 能替本人加一条「暂停所有提醒到某天」，或者删掉本人的规则。
  - `assistant.followups.list`：插件调用时 `callingWork` 是 null，于是 `list(undefined)` 列出个人助理所有工作的定时，包括到点要做的原文（`:98`，`apps/local-host/src/assistant/assistant-followups.ts:118`）。
  - `assistant.followups.remove`：没有 work 时不核对归属，按 ID 直接删任意定时（`assistant-rule-actions.ts:112-116`）。
  - `assistant.methods.read`：`work` 为 null 时读角色资料（`:105-110`）。返回的是签名资料正文，敏感度低，但也是本人层面的东西。
- 这些在 main 上要在 consumes 里列出才能调，现在不列也能调。
- 动作说明写「改规则要本人确认」，那是 agent 的确认流程。对插件调用有没有同样的确认，没查到，推断没有。
- 建议把整组 `system.assistant.rules` 维持拒绝：例如加 `plugin: false`，或者受众不再含 agent。由统筹问用户。
- `computer.records.*`（同一提供方，`apps/local-host/src/computer/computer-record-source.ts:80,95`）按 `caller.project_id` 收窄，属于只要补列。

### 3. 顺带：Images 改地址后请本人重连时，卡片显示的是哪个地址

已核实：
- 卡片显示的是新地址，但没有说地址变了。
- `origin` 取自现在的 `base_url`（`apps/local-host/src/plugin-connection-need-http.ts:83`）。
- 「已不可用」那一档的文案是「这里的密钥不能用了，请输入新的」（`apps/workbench/src/connection-need-card.ts:76`）。
- 输入框上方写「密钥只发往 {origin}」（`connection-need-card.ts:66,85`）。

## 最终复看（480f989b1e）

**可以入队。** 头上不用再改代码。正文有四处小改（下面 A–D），可以在入队前改，也可以和入队同时改，都不用出新头。另有一项交统筹判断要不要问用户（E：`feed.sources.wake`），它不挡这次入队。

只看了增量：b1af6cf418、480f989b1e、合并提交 5b5a335e68 的 `permission-host.ts`（用 `git show --cc` 看，没用 --remerge-diff）。没构建，没跑测试，没发 GitHub。

### 1. 清单一的四处

- **已核实：四处都回到「拒」，而且是各动作的主人在动作定义里写 `plugin: false` 拒的，宿主里没有新造名单。**
  - Images：`plugins/native/images/src/actions.ts:24` 定义 `notForPlugins`，`:32-33` 把它包在 `saveConnection` 外面。
  - Feed：`plugins/native/feed/src/source-actions.ts:22-30` 给六个 `feed.sources.*` 都加了 `plugin: false`，注释写明是过渡做法、P3 收。这六个动作的受众是 user/agent/mcp（`:19`）。
  - 个人助理：`apps/local-host/src/assistant/assistant-rule-actions.ts:23-24` 让 rules 和 followups 整组只给 user/agent，并加 `plugin: false`。
  - 判断规则：`modules/judgment-rules/src/actions.ts:25-38`，`personOnly` 管 `connectionUsages`；`define` 给非判断类动作加 `plugin: false`。
  - 创作台：`horizontal/plugin-studio/src/actions.ts:24,39-42`。
  - 拒绝落在 `actionReachesAudience`（`packages/contracts/src/platform/actions.ts:492-495`）：插件本身调用时，它返回 false，到内核 `packages/kernel/src/action-service.ts:202` 就给 `actions.forbidden`。
- **已核实：有用例断言拒绝本身，也断言零写入。** 用例在 `tests/security-invariants-plugin-callers.test.ts` 约 `:518-556`，标题是「113 P C-11 S-15 the person's own settings are never offered to a plugin calling as itself」。
  - 覆盖的动作：`images.connections.save`；Feed 的 register、update、schedule、enabled、sync；`assistant.rules.list/add/remove`；`assistant.followups.list/remove`；functions 的 list/describe；`plugin_builder.drafts` 的 create/list。
  - 每一条都断言该动作不在提供给插件的列表里（`offered.has(id) === false`），返回码是 `actions.forbidden`。
  - 零写入：规则还是 `[]`，草稿还是 `[]`，图片服务没被调到别处。
  - 不挡入队的瑕疵：Feed 几条用的是一个不存在的来源 id（`00000000-…0001`），所以只证明了网关这一层拒了，没有在「真的已绑来源」上断言零写入。拒绝发生在处理器之前，这样足够；以后想更严可以补。
- **已核实：「X 改已绑来源的范围 → 设成定时 → Feed 用自己的身份去拉」这条路断了。** X 在第一步（update）和第二步（schedule）都被拒。
- **推断：清单要求的「机械列全」还有漏项。** 我抽查了受众能到插件、登记在 Home、`permissions: []` 的动作：
  - 正文列了，我也逐行对上的：
    - `actions.usages.read`（`apps/local-host/src/action-usage-actions.ts:10`）；
    - `state_machines.list/get`（`plugin-state-machines.ts:84,100`）；
    - `observation.report/records/evidence/coverage`（`observation.ts:541,555,575,593`）；
    - `overview.read`：受众是 user/agent（`plugin-overview.ts:209`），插件本身实际被拒；
    - `agent.delegation.prepare`：受众是 user/agent（`agent-delegation-actions.ts:126-128`）；
    - assistant settings：处理器里会拒（`assistant-settings-actions.ts:39-53`）；
    - retention。
  - **漏了 `computer.records.entries` 和 `computer.records.content`**：`apps/local-host/src/computer/computer-record-source.ts:31-32`，是 Home 级、`[]`。统筹已核过它们只读列表，清单原文也点名要列。→ **正文改动 A**。
  - 正文有几行只写「统筹已核」，没给文件:行，和清单「每行写文件:行」的要求不符。→ **正文改动 B**。
  - 其余是只给本人的或已排除的，没有漏：
    - `mcp.grants.usages` 只给本人（`action-usage-actions.ts:21-23`）；
    - `agent-authorizations.ts:65-66`；
    - evaluation 和 observation-holds，以及 observation 的 settings、space、cleanup；
    - `assistant.runs.*`；
    - `web-entry-actions.ts:87`；
    - blueprints 加了 `plugin: false`（`blueprints.ts:338`）。
  - `assistant.threads.*` 和 `assistant.works.related` 是项目级，不在这张表的范围。`assistant.panel.*` 由 door 限定在面板里（`assistant-http.ts:342`，这一条是推断）。
- **已核实：过渡做法正文写了收的地方。** 正文 :118-132 写了「P3 改为在目标自己的空间问权限服务时一并再审」，:194 写了 Home 的过渡门到 P3 去掉。但正文 :120 引的是 `action-service.ts:195`，实际行号是 `:202`。→ **正文改动 C**。
- **已核实：没有哪个自带插件今天的正常调用被拒。**
  - Feed 自己读写来源是在进程里直接走仓库（list/get/upsert），不经过这几个动作。
  - `functions.*` 只有 `apps/local-host/src/judgment-rules-http` 代本人调。
  - 连接用途由 `connector-usage-actions.ts`（system.connectors）汇总。
  - plugins/ 和 modules/ 下没有任何代码调 `plugin_builder.*`。
  - Inbox、个人助理、Images 没有以插件身份调这几组动作的路径。

### 2. 清单二

- **已核实：RAC-1014 和 RAC-1015 改的是用例，不是产品，断言没放宽。** 文件是 `tests/home-judgment-plugin-caller.test.ts`（b1af6cf418）。
  - 新加了 `refuse(name, capabilityId)`：经权限服务给这个插件记一条针对 `inbox.entry.status` 的 `deny`（受分区限定）。
  - 原用例里，被测插件靠「没声明许可」被拒。PR 的 0a 改了同空间插件的默认，于是改成显式拒绝来造出同样的前提。
  - 两条断言没动：`actions.binding_invalid`，以及 `judged() === 0`。
  - 标题前面加了「113 P 0a PW-4 PW-6」。
  - 这是预期变化，产品没有回归。
- **已核实：计费那段写到了「动作这一层放开；处理器里的平台服务门到 P3 才收」**（正文 :109-111）。
  - 实测的两个动作在 `tests/security-invariants-plugin-callers.test.ts` 约 `:558-580`。
  - `images.jobs.start` 返回 `actions.connection_required`，`jobs.list` 为空。
  - `agent.draft-text` 返回 `agent_definitions.not_found`。
- **已核实：「没声明 `feed:read` 的插件能读 Feed 条目」已补列**（正文 :112，依据矩阵 :263）。
- **已核实：「放开项（单列）」那节和「别的项目里」的说法都删了。**

### 3. 合 #2600 后的 D-16

- **已核实：三处拒绝码翻转都还是拒、零写入，只是拒得更早。**
  - `tests/functions-authoring-actions.test.ts`：Disabled 和 Disabled manager 两条从 `functions.edit_not_allowed` 改成 `actions.plugin_permission`（`:108` 一带）。零写入仍断言：名字还是 "Allowed"/"Managed"（约 `:112`），以及 "nothing written"（约 `:163`）。
  - `tests/functions-version-contract.test.ts:80`：audience 是 plugin 时期望 `actions.plugin_permission`，否则还是 `actions.forbidden`。`rules.list()` 仍逐项等于 `[before]`。
  - 改成拒得更早，是因为这两个用例现在走宿主真实的权限链：`actionPermission`，加上 `hostPluginPermits`（`tests/fixtures/plugin-permits.ts:17`）。
- **已核实：D-16 其余的拒绝码没变，没有用例被删或放宽。** 撤销授权、其他各项（循环里那组）、assistant、`declared_fixed` 仍然是 `functions.edit_not_allowed`。AI、MCP、工作流各条的码也没变。
- **已核实：「旁挂启用集补上 manifest/grantsOf」是什么、谁能设。**
  - 合并后的 `apps/local-host/src/permission-host.ts` 同时保留了 main 导出的 `EnabledPlugins`（带 `manifest`/`grantsOf`）和 `holdsPermission`（约 `:80-85`），以及本分支的 `beside`（`:38-42,47-51`）和 `serving`。两边的改动都在，没丢。
  - 生产代码里唯一的设置方是开发者试装入口：`local-plugin-development.ts:121-128` 的 `bindInstallation`。它登记 `runsPluginsBeside`，`manifest` 用正在生效的那份，`grantsOf` 返回 `grants()`。
  - `grants()` 只在那个插件正在运行时，返回运行记录里的授权（`plugin-development.ts:23,83-84`）。来源是开发入口的 `input.grants`（`:74`），而这个入口要求开了 `allow_unsigned_development`。
  - 测试夹具 `tests/fixtures/outside-supervisors.ts` 的 `BesideSet` 做法相同。
- **推断：试装插件拿不到没授予的许可。** `heldPermissions(manifest, grantsOf)` 算的是「声明的」和「安装时授予的」两者的交集，和发给它的调用方本来就持有的一致。
  - 唯一的行为变化：按决定 103，声明并被授予了 `functions:manage` 的试装插件，现在能像正式安装的插件一样改判断规则；以前它在这一步被当成「未启用」拒掉。这是和正式插件拉平，不是越权。

### 4. 增量的其他检查

- **已核实：没有新的由拒变放**（E 不是增量带进来的，见下）。
- **已核实：没有新的 sleep，也没有新的处理器输入 `as` 强转。**
- **已核实：门禁和预算只往严里变。** `tooling/gates/test-typecheck-baseline.json` 相对 main 只减少（3509→3507）。没动门禁脚本、CI、页面预算。
- **已核实：S- 文档表格行里「」的测试名都和实际标题一致。** 增量没改 S- 文档。被改名的用例标题（RAC-1014/1015、D-16），没有任何 S- 行引用它们的旧片段（我在 docs 里 grep 了 "dock judgment"、"D-16 M0" 等，没有命中）。`tests/security-invariants-doc.test.ts:42` 会核对 doc→测试这个方向。

### 正文小改（不出新头）

- A. Home 空许可表补上 `computer.records.entries/content`（`computer-record-source.ts:31-32`，只读列表）。
- B. 表里「统筹已核」的几行补上文件:行（行号见上面第 1 条）。
- C. :120 的 `action-service.ts:195` 改成 `:202`。
- D. 在「来源管理维持拒绝」处加一句：`feed.sources.wake` 仍对插件开放（`runtime-wake.ts:32`），只会触发已经到点的拉取（见 E）。

### E. 交统筹：`feed.sources.wake`（不替统筹下结论）

- **已核实：它的状态。** `plugins/native/feed/src/runtime-wake.ts:29-33`：受众是 `["plugin"]`，许可沿用 tick 的，项目级，没有 `plugin: false`。main 上同一行（`:32`）也是这样。
- 处理器跑的就是 tick（`source-actions.ts:145-156`），只拉已经到点的来源。时间用 `wakeTimeForInput` 算（约 `:137-148`）：只有调度器正在执行的那个 job 对得上时才用调度给的时间，否则用当前真实时间。
- **推断：它在 0a 之后由拒变放了。** 在 main 上，同空间里没持有 tick 那组点名许可的插件 X 调它会被拒；按本 PR 的 0a，现在能调。
- **推断：它能做的事有限。** X 只能让「本人已经设成定时、而且已经到点」的来源提前在这一刻被拉。改不了范围和计划（update/schedule 已拒），也拉不了没到点的来源。
- 它不在正文列出的由拒变放里，也不在清单一那六个动作里。统筹可以选：作为放开项如实列进正文；或者和来源管理一样在 P3 定终态，比如按「最初调用的插件」核。要不要问用户由统筹定。
