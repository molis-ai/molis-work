## 113 P3：平台服务按宿主服务表定效果，执行与外发只认已存的长期允许

依据：决定 70（同域默认放行、行为即授权、统一权限服务），统筹 12-05 P3 裁定 1–7。

### 改了什么

- **一张服务表**（`apps/local-host/src/plugin-service-permissions.ts` `HOST_SERVICE_EFFECTS`）定每个平台服务的效果，能力串是 `service:<Manifest 许可名>`，没有新名字。
  - 读、本机写：同空间已启用的插件按默认放行。
  - 跑程序或本机工具（exec）、外发（external_send）：只认权限服务里已存的长期允许。
- **已存允许从哪来**：本人安装（安装单）、启用（`projects.plugins.set@1` / `partitions.plugins.set@1`，自带插件与安装包同一步）、添加时，`recordInstallConsent` 把 Manifest 里声明的 exec/external_send 许可记成长期允许。
  - 只写还没有记录的项：本人关掉的保持关，再启用不会重新打开。
  - `materials:fetch_local`、`local-tools:read` 记在 Home 作用域，其余记在空间里。
  - 删了 `holdsPermission` 的服务分支与 `via: "install_grant"`（裁定 1）。
- **服务一律发出**（裁定 5）：读与本机写的平台服务对同空间已启用插件一律发出，每次调用只问权限服务。Manifest `permissions` 只对 exec/external_send 有意义。
- **`servicePermits` 必填**（裁定 7）：宿主级平台都走权限服务。没有 Home 的单元级平台仍按安装授予答。
- **平台登记**只留 `currentProjectPluginPlatforms`（裁定 6）。
- **Home 过渡门删掉**（裁定 4、统筹 12-05 (c) 做法 1）：Home 动作按调用插件自己所在的空间 P 问权限服务。用本人账号或密钥的动作点名 `connections:use`，调用插件自己要有已存的长期允许。
  - 能让项目插件调到的每个 Home 动作都在处理器里收窄到 P（下表「Home 动作怎么收窄」）。
  - 收不窄的对项目插件一律拒（`plugin: false` 或 `space: "personal"`，不加新门）：连接设置、账户（含网页搜索来源清单 `connectors.web_search.sources`，`plugin: false`）、CLI 与本机工具、接入向导、用量清单（`connectors.usages.read`、Home 作用域的用量、`actions.usages.read`）、代理委托、对象放在哪里（`placement.*` 读）、置物架（除放进一件）、判断规则创作与清单。
- **借本人账号**（裁定 1，做法 A）：动作点名的 exec/external_send 许可由调用插件自己持有，提供方自己的持有不外借。Feed 来源设置与 `wake` 由此收口。
- **`space: "personal"`**（裁定 2）：本人的助理规则与定时、判断规则清单、插件草稿在个人空间问。别的空间的插件（不论勾没勾选）在问权限服务之前就拒；个人空间自己启用的插件按默认。
- **`plugin: false` 去掉 7 处**（裁定 2 派发）：`artifact-pins` 两处、`file-sources`、`memory-queries`、`schedule reminders.delete`、`artifacts subject.read`、`agent.evidence.check`（处理器本身仍拒插件）。
- **Feed 启动**：同置物架，Feed 启动时不再逐条核它不靠哪些许可也能跑（`RUNS_WITHOUT` 循环删掉），每个平台服务用到时问权限服务。
  - Feed 启动时挂的对账作业（`feed-reconcile`，点名 `connections:use` 与 `evidence:collect`）在 `connections:use` 没有已存允许时会被拒。原来这一拒会让整个 Feed 起不来；现在 Feed 不挂这个作业照常运行（和 main 上撤销许可后作业停下一样），同步要登记的正文引用立刻被拒，不会一直等。`connections:use` 回来后，下次启动重新挂上。
- **灵光启动**：同 Feed，灵光启动时不再逐条核 Manifest 里的每个许可。灵光声明了 `materials:fetch`（外发），没有已存允许时原来整个插件起不来；现在只有抓网页被拒。
- **置物架启动**：置物架启动时不再逐条核 Manifest 里的每个许可，每个平台服务在用到时问权限服务。否则 Home 实例没有已存的 `materials:fetch*` 允许，整个置物架起不来。现在置物架照常运行，只有抓网页被拒（见「由放变拒」）。
- **示例项目**（用户 12-05「算作允许」）：本人在设置页建或重建示例时，`/api/settings/demo` 经 `MolisWorkLocalHost.recordPersonEnabledConsent` 记下示例打开的每个插件的同意（不点名任何插件，不开私路）。某个插件的示例数据要用本人已关掉的许可时，`initializeDemoPlugins` 跳过这一个插件的示例（记 `demo_seed_not_allowed` 日志），示例项目和其他插件照常起，与置物架没授权时跳过它的示例一样。写示例数据的 `seedDemoProject` 在自己的一次性 Home 里同样先记这次按下的同意，Home 关掉就没了。
- **引导采纳**（用户 12-05 弹窗「两条路都算」）：本人在引导页采纳时，`adoptContextJourney` 经新端口 `consent` 为这次采纳在项目里打开的插件（收文档的插件、留下草稿的插件、接手代码文件夹的插件）记下同意，与成员开关同一步（`recordPersonEnabledConsent` → `recordInstallConsent`，只写还没有记录的项，本人关掉的保持关）。端口只由引导页路由（`web-onboarding.ts`）给，`onboarding.context.adopt` 在门口拒一切非本人调用，AI、插件、MCP、工作流走不到这一步。个人同步这条路本 PR 不接，见「未交付」。
- **本人关掉某个动作存成拒绝**（统筹 U8 裁定 A）：见下「收窄」一节。
- **images**（裁定 3 ii）：`saveConnection` 只在已存地址变了时拒非本人（`isDirectHuman`），错误码 `images.address_person_only`。新建与改名照常。

### 由拒变放（逐行）

| # | 以前 | 现在 | 依据 |
| --- | --- | --- | --- |
| 1 | 没在 Manifest 声明就拿不到读服务（`artifact:read`、`plugins:read`、`directory:read`、`schedule:read`、`attention:read`、`context-ledger:read`、`model:read`、`materials:read`） | 同空间已启用插件都有，每次按默认放行，本人关掉即拒 | 裁定 5；决定 70 同域默认放行 |
| 1a | S-96：没声明 `projects:exist` 就问不到「这个项目还在不在」 | 同空间已启用插件默认能问（`scope_default`）；本人关掉即拒；别的 Home、别的账号的插件问不到这个 Home 的项目。S-96.md 同步改写（本仓的安全不变量只有独立记录，没有总表行），新增真实拒绝用例 `security-invariants-plugin-projects`「S-96 RAC-1060 the person turning projects:exist off still refuses, and a plugin of another Home or account is not told this Home's projects」，原有 S- 断言没改 | **用户 12-05 原话决定：「同空间默认能问」** |
| 1b | 没在 Manifest 声明 `notifications:write` 的插件拿不到通知服务 | 未声明 notifications 的已启用插件可发通知（本人可关：关掉后投递被拒、零入队） | 总规范 §5.9 统筹口径（二十四）「『没声明就不发服务』这层去掉……每次只问权限服务」（统筹 12-05 定，已告知用户；非用户原话） |
| 2 | 没声明就拿不到本机写服务（`artifact:write`、`schedule:write`、`notifications:write`、`attention:write`、`context-ledger:write`、`storage:private`、`evidence:collect`） | 同上 | 裁定 5 |
| 3 | 插件**自己**调模型、起助手、生图、读材料原件（`model:invoke`、`agent:run`、生图、`materials:original`）要声明 + 安装授予 | 在动作里写明就能用：服务一律发出，按本机写（`materials:original` 按读）默认放行，不加安装时同意。调用所在的动作仍要写明 `model:invoke`（否则 `plugin.model_permission_undeclared`），材料同理（`plugin.materials_permission_undeclared`） | **用户 12-05 原话决定：计费服务「写明就能用（推荐）」**；裁定 5 |
| 4 | 调**别家**会调模型的动作 | 不变：按那个动作自己的效果问（本机写，同空间默认） | 裁定 5 区分 |
| 5 | Home 动作对没声明它点名的许可的插件一律拒（过渡门） | 按调用插件所在空间 P 的效果问权限服务；能调到的都在处理器里收窄到 P（下表），收不窄的对项目插件一律拒；用本人账号或密钥的要 `connections:use` 已存允许 | 裁定 4、(c)；AGENTS.md「同域跨能力默认放行（scope_default）…彻底取消 capabilities.consumes 二次白名单、目标权限重复申报」 |
| 5a | 没声明 `functions:invoke` 的插件调不到 `functions.invoke` 与 `functions.rule.*`（Feed、Inbox 靠它们） | 同空间默认放行（本机写），结果只关于调用方自己给的输入；规则的清单与正文仍属个人空间 | 同上 |
| 5b | 没声明置物架许可的插件放不进置物架 | 可以放进一件（`shelf.items.admit`），返回只有这件 | 同上 |
| 6 | 个人空间自己启用的插件调本人的助理规则/定时、判断规则清单、插件草稿（原 `plugin: false`） | 按个人空间默认放行；别的空间的插件仍拒 | 决定 70 同域默认放行（用户决定）；裁定 2 |
| 7 | 7 处 `plugin: false` 动作 | 按动作效果与权限服务答 | 决定 70 同域默认放行（用户决定）；裁定 2 派发清单 |
| 8 | 插件、Agent、MCP、工作流不能存生图服务 | 生图配置存在本人设置里，第一次读就被 S-person-settings-private 拒掉所有非本人（这条底线不动），所以插件、Agent、MCP、工作流实际仍存不了；实际放开的只是本人改地址照常（新加的地址检查只是第二道） | 决定 70 同域默认放行（用户决定）；裁定 3 ii |
| 9 | 示例项目打开的插件没有已存允许（Feed 的 `connections:use` 等），要本人逐个再启用 | 本人在设置页点「建示例项目」或「重建」（`/api/settings/demo`），算作本人启用了示例打开的每个插件，记成长期、可撤销的允许（`recordPersonEnabledConsent` 走同一 `recordInstallConsent`）；本人关掉的重建后仍关（C-09）。AI、插件、MCP、工作流没有建示例的入口，什么都不记；插件页请求 `/api/settings/demo` 403、不建项目 | 用户 12-05 弹窗：算作允许 |
| 10 | 引导采纳打开的插件没有已存允许（接手代码文件夹的若是 Git，`vcs:run` 没有允许，Git 整个起不来） | 本人在引导页采纳，算作本人启用了这次打开的每个插件，记成长期、可撤销的允许（同 `recordInstallConsent`）；本人关掉的仍关。非本人调用在 `onboarding.context.adopt` 门口被拒，什么都不记 | 用户 12-05 弹窗：两条路都算 |

### 由拒变放（单列）：一次性 Home 与本人建示例记下内置插件的同意

**依据：决定 70 行为即授权。这条不是用户原话裁定，是统筹 12-05 定的（INT-c 完整测试 47534573751 之后）。**

- **以前**（P3 之前几版）：执行/外发类服务只认本人启用时记下的长期允许。测试用的一次性 Home、直接写目录的夹具、命令行在没有运行中宿主时建示例，都没人记这一步，于是 Feed 的来源设置、Git 等被拒。
- **现在**：
  - 为跑全部内置插件而建的一次性 Host（`membersWithoutCatalog`：测试的、示例种子的一次性 Home、插件开发入口自己的 Home）在起插件前，把「建成全部开着」这一步记成本人启用（`consentEveryMember` → `recordPersonEnabledConsent` → `recordInstallConsent`）。
  - 命令行在没有运行中的 Molis Work 时，本人确认的 `molis-work demo create/reset --confirm` 同样记同意（`recordShippedEnabledConsentAtHome`）。有运行中宿主时走设置入口，照旧由宿主记。
  - 都只写还没有记录的项，本人关掉的不复活（C-09）；落账只经 UnifiedPermissionService，不另建表。
- **边界**：
  - 生产里服务本人 Home 的 Host 都不带 `membersWithoutCatalog`。只有 `demo-seed.ts`（一次性 Home）和 `local-plugin-development.ts`（开发目录里自己的 Home）带，RAC-995 守着。
  - AI、插件、MCP 都碰不到这两条入口：设置页 `/api/settings/demo` 对插件页 403（`security-invariants-plugin-pages`），目录里也没有建示例的动作。
- **测试**：`project-approvals`「113 P3 决定 70 C-09 the shipped plugins' agreement is recorded only by a Host built to run every one of them…」。本人的 Home 不会自己记；没有助理、MCP、插件动作能建示例；本人关掉的，示例再记一次也不复活。
- **示例种子**：原来单独调一次 `recordPersonEnabledConsent`，现由一次性 Host 自动记，去掉重复路径。

### 收窄：本人关掉 `action:` 存成拒绝（统筹 U8 裁定 A，非用户原话，可改）

- **改了什么**：权限服务 `patchToggle` 关掉时，`action:<capability_id>` 与本机目录、`service:*` 一样存成一条显式拒绝（来源 `ui_toggle`）。原来对 `action:` 只删掉已有的允许，于是回到同域默认又放行，关不掉。
- **只拒这一项**：同空间别的动作照旧按同域默认放行；不建新表、不另立账本，不变成逐项白名单。
- **持久**：与其他授权一样长期有效。卸载、重装、再启用、安装同意都不解除；只有本人重新打开（`ui_toggle` 开）才回到默认。
- **只能本人写**：AI、插件、MCP、工作流调 `patchToggle` 一律 C-05 拒，零写入（`project-approvals` 非本人写入者清单新增 `patchToggle off`）。
- **测试**：
  - `project-approvals`「113 P3 U8 C-09 权限服务：本人关掉某一个动作存成拒绝…」：关掉后 `explicit_deny`；同空间另一个动作仍 `scope_default`；停用再启用、安装同意之后仍拒；本人重新打开后放行。
  - `security-invariants-plugin-pages` SYS-15-U8：本人关掉被调动作后，调用 403 `actions.plugin_permission`，处理器零运行；本人重新打开后 200。
- **文档**：`horizontal/permissions/README.md`、`skills/molis-plugin-dev/capabilities.md` / `capabilities.en.md`（英文）。

### 未交付（分步交付，不是推翻「两条路都算」）

- **个人同步这条路**留给 P 线下一刀（P4，仍属第 113 批，统筹 12-05 裁定 c）。原因：同步现在不带开关与授权记录，B 电脑分不出 A 上是不是本人开的，A 撤销后 B 也收不到；直接在同步时记允许守不住这两条边界。
- **本 PR 之后的现状**：同步过来的插件在 B 上读与本机写马上能用；执行命令与外发要本人在 B 上开一次。
- **P4 交付**：只同步本人给出的允许与拒绝，拒绝优先；三条边界各有一条断言拒绝本身的测试：跨账号拒（C-11）、AI 写的授权不发、A 撤销后 B 零后续写入（C-09）。P4 合入后，A 电脑上点的允许会让 B 电脑上的插件直接执行命令或外发（用户 12-05 知情选择「两条路都算」）。

### Home 动作怎么收窄（统筹 12-05 (c)）

| 动作 | 怎么收窄到调用插件的空间 | 测试 |
| --- | --- | --- |
| `connectors.connection.availability` | 只对绑定给调用插件自己安装（项目一致）的连接答「可用」，别的一律答不可用 | `security-invariants-connection-changed`「RAC-493a PW-6 PW-4 S-54…」 |
| `connectors.records.read`、已连 MCP 的工具与资源 | 连接绑定给调用插件自己的安装（项目一致），或个人空间勾选了调用插件的空间（`requireConnectionForCaller`），另要 `connections:use` 已存允许 | `project-approvals`「113 P3 C-11 C-09 a project plugin uses the person's connected service…」 |
| `web.search.query` | 要 `connections:use` 已存允许；读公开网页，结果只回给调用方，不碰本人数据 | `project-approvals`「113 P 0a … the person's connected account only on its own stored allow of connections:use」 |
| 系统搜索 | 插件只搜到自己所在项目；打开别的项目的结果拒 | `system-search`「a plugin searches and opens only its own space…」 |
| 技能目录 | 本人与 Home 装的技能只在个人空间勾选了插件所在空间时给；系统自带包人人有 | `project-approvals`「113 P3 C-11 C-09 the person's Home-wide Skills…」 |
| `functions.invoke`、`functions.rule.*` | 结果只关于调用方给的输入，判断记录记在调用方空间 | 现有 Feed、Inbox 用例 |
| `shelf.items.admit` | 只放进，返回只有新放进的这件 | `shelf-actions`「SYS-15-F1」 |

### 新加的 `plugin: false` 逐条理由（统筹 12-05 P0 第 7 条：对得上 C-01..C-12 才留）

这些都是 Home 层、跨所有空间的本人设置或清单，收不窄到调用插件所在的空间 P；放给插件就等于一个空间的插件看到或改动别的空间与本人账号的东西。逐条都对得上 C-xx，没有要删的。

| 动作 | 文件 | 对应 | 理由 |
| --- | --- | --- | --- |
| `connectors.account.*` 读 | `apps/local-host/src/connector-account-actions.ts` | C-02、C-11 | 本人连上的账号与凭据状态，跨所有空间；密钥只给引用，账号清单不发给插件 |
| 连接设置（`connectors.management.*` 除可用性外） | `connector-management-actions.ts` | C-02、C-11 | 本人的连接设置，Home 层；插件改连接或读别的空间的连接就是越空间、越账号 |
| CLI 与本机工具设置 | `connector-cli-actions.ts`、`connector-local-actions.ts` | C-06、C-11 | 配置本机命令行与工具，执行面；插件改它等于替本人装命令 |
| 接入向导 | `connector-setup.ts`、`connector-setup-execute.ts`、`connector-setup-intent.ts` | C-02、C-06、C-11 | 走 OAuth、写凭据、跑本机安装步骤，只能本人或本人的助理做 |
| 连接用量（Home 作用域） | `connector-usage-actions.ts`、`packages/contracts/src/services/connector-usages.ts` | C-11 | 跨所有空间的用量，一个空间的插件不该看到别的空间用了什么（项目作用域的用量照旧发出） |
| 动作用量 `actions.usages.read` | `action-usage-actions.ts` | C-11 | 同上，跨所有空间 |
| 网页搜索来源清单 `connectors.web_search.sources` | `web-search-actions.ts` | C-02、C-11 | 列本人已连账号、默认来源与上次用谁，是本人的连接设置；搜索本身 `web.search.query` 仍可调（要 `connections:use` 已存允许） |
| 代理委托 | `packages/contracts/src/services/agent-delegation-actions.ts` | C-11 | 委托是本人把权限交给助理，插件写或读它就是扩权（权限只收窄不扩权） |
| 对象放在哪里 `placement.*` 读 | `packages/contracts/src/services/placement.ts` | C-11 | 本人把对象放到了哪些空间，跨所有空间 |
| 置物架（除放进一件 `shelf.items.admit`）、置物架搜索条目 | `modules/shelf/src/surface/actions.ts`、`search.ts` | C-11 | 置物架是本人一个 Home 层的收纳处，不属于任何空间；只留放进一件，返回只有这件 |

收不窄、对项目插件拒的断言：`project-approvals`「113 P3 C-11 S-54 a project plugin reaches no Home connector setting, usage list or delegation…」（连接器提供方只剩上表三项、代理委托与 `placement.*` 全不可达、判断规则创作都在个人空间），`shelf-actions`「SYS-15-F1」（置物架只剩放进与设置读，设置读由处理器拒非本人）。

由放变拒：
- Feed 来源设置四个动作与 `feed.sources.wake` 对没持有拉取许可的插件拒（裁定 1；决定 70 同域默认放行（用户决定）只放读与本机写，拉取是外发，仍要调用插件自己的已存允许）。
- Home 上用本人账号的动作对没持有 `connections:use` 已存允许的插件拒（裁定 4）。
- 以前声明并获授点名许可的插件能调到的这些 Home 动作，现在对项目插件拒（收不窄，(c)）：连接设置与账户（含网页搜索来源清单）、CLI 与本机工具、接入向导、用量清单、代理委托、`placement.*` 读、置物架除放进外的动作；可用性只对绑给自己的连接答「可用」；系统搜索只到自己项目；Home 层技能要个人空间勾选。
- 置物架材料的系统搜索条目（`shelf.search.entries`）不再列给插件（`plugin: false`），与「置物架除放进外对项目插件拒」一致。`shelf.preferences.read` 仍列给插件：设置协议要求设置读动作的受众固定是 user、plugin、agent（`packages/plugin-sdk/src/settings-declaration.ts` `settingsActionProblems`），置物架的处理器拒本人以外的一切调用方。
- 插件绑不了自定义 MCP 连接：Manifest 的账号槽只能写平台登记过的服务，所以插件用本人手连的 MCP 服务只能靠个人空间勾选它所在的空间；声明 `connections:use` 仍要写一个登记过的服务槽。
- Feed 的 `wake` 带全部 `sources:pull_*`，本人关掉其中一项，整个按时拉取就被拒。
- **`feed.sources.wake` 只认平台定时器或 Feed 自己**（统筹 12-05 P0 第 6 条，收紧）：定时器以 Feed 插件身份叫醒，处理器第一行核调用方是 Feed 自己的插件身份，别的插件、本人或 Agent 来叫一律 `actions.forbidden`，什么都不拉（`feed-runtime-plugin`「RAC-518 only the platform's clock or Feed itself wakes Feed's sources…」）。
- **`local-tools:read` 归到新的「本机只读」类**（统筹 12-05 P0 第 5 条）：原来归在 exec（跑程序）类，名不副实。现在服务表给它 `local_read`：问权限服务时按「读」问，但和 exec、外发一样只认本人给的已存允许，空间的默认放行不放它（看这台电脑装了什么属本机信息，C-03/C-11）；本人关掉即拒。权限服务里收紧为：凡是这台电脑上的服务（`materials:fetch_local`、`local-tools:read`），不论效果都只认已存允许。三语说明「只看不运行」（`packages/contracts/src/platform/plugin-trust.ts`）；`docs/platform/PLUGIN-DEVELOPMENT.md`、`skills/molis-plugin-dev/generated-code.md`、S-79.md 同步（`plugin-local-tools-service`「RAC-732 local-tools:read looks at this computer and runs nothing, yet only the person's agreement lets it through…」）。
- 置物架抓网页（`items.capture`、`clipboard.material` 用到 `materials:fetch` / `materials:fetch_local`）暂时被拒：置物架的页面是 srcdoc 插件页，Home 实例没有安装或启用这一步，所以没有已存的长期允许。原因：等 #2627 同意单；用户 12-04 原话「可以接受」（经统筹转达）。#2627 合入后另开一刀，第一次用到时由可信界面弹一次同意单。

### 改了断言的用例（旧断言 → 新断言 → 依据）

旧断言测的是裁定 5 有意去掉的「没声明就没有服务」。改成测仍然存在的拒绝，没有放宽。

| 用例 | 旧断言 | 新断言 | 依据 |
| --- | --- | --- | --- |
| `security-invariants-plugin-lifecycle` BL623-01 | 没声明 `storage:private` 的包写不了 | 新版包多要的许可换成只认已存允许的 `connections:use`：本人确认前权限服务里没有它的允许，确认后有 | 用户 12-05 弹窗：改测仍存在的拒绝 |
| 同文件 S-84 X-2a (a)–(d) | 升级多要的 `storage:private` 在确认前不生效 | 同上：拒绝确认、只预览、非本人入口确认、管理升级重放，权限服务里都没有 `connections:use` 的允许；本人确认后才有 | 同上 |
| `security-invariants-plugin-materials` RAC-25 / RAC-235 | 只声明 `materials:read` 的包恰好拿到 5 个材料方法 | 方法一律发出；没声明的 `readSource`、`readLocalPage` 调用时拒（`plugin.materials_permission_undeclared`） | 同上 |
| `security-invariants-plugin-model-metadata` S-18 RAC-39 最后一步 | 重新授予时不给 `model:invoke`，可用性答 `plugin_permission` | 本人在权限服务里关掉这个插件的 `model:read`、`model:invoke`（C-09）后，可用性答 `plugin_permission`「插件缺少模型授权」 | 同上 |
| `security-invariants-plugin-pages` SYS-15 S-47（原第 63 行） | 没声明 `directory:read` 的页面打不开选目录 | 断言仍存在的拒绝：替别的插件、出本项目、列/收回目录授权 403，页面自己写路径 400，这些都没走到选择器；正面断言：目录只是本人在系统选择器里选的那个 | 统筹按用户 12-05「改测仍存在的拒绝」同类适用（非用户原话） |
| `shipped-plugin-lifecycle-feed` RAC-1200（夹具 `tests/fixtures/shipped-lifecycle.ts` 的收回一步） | 收回 `sources:pull_public_feed` 后 Feed 起不来（`plugin.grant_denied`） | 本人在权限服务里关掉它后，Feed 照常起来、带着原有来源；登记公开订阅源被拒（`400 plugin.grant_denied`），什么都不写；重新打开后照常 | 统筹 12-05 同意，用户 12-05「改测仍存在的拒绝」：不在启动时拦，用时核 |
| 同文件 SYS-15-U8「没授权」 | 来源插件没被授予就调不到声明的依赖动作（403） | 来源插件被授予全部许可；本人关掉被调动作后 403 `actions.plugin_permission`、处理器零运行，本人重新打开后 200 | 统筹 U8 裁定 A（非用户原话，可改）；同域默认下「没授予」已不是拒绝理由 |

### 夹具改动（断言不动）

- 经目录直接启用插件的夹具，补记本人启用时的同意（`recordInstallConsent`，与生产启用同一步）：`tests/fixtures/git-home-host.ts`（Git 的 `vcs:run`）、`feed-inbox-lifecycle`、`local-web-actions`（Feed）、`workspace-read-one-id`（Git）、`plugin-query-consumers`（Feed、Inbox）、`companion-actions`（Git）、`typed-registry-inventory`（Git）、`demo-plugin-sample` 的 `startDemoRuntime`（`recordPersonEnabledConsent`，模拟本人在设置页建示例）。
- `security-invariants-plugin-terminal-launch`：`grantInProject` 补本人开关（`holdServicesAsGranted`）。统筹 12-05 同意。
- 私有存储现在一律发出（裁定 5），三处测试桩原来 `privateStorageFor` 直接抛错，插件一启动就崩：`shelf-coding-results-platform`、`action-cross-entry`、`typed-effect-authority` 改成空的内存桩。
- 读取连接的记录（`connectors.records.read`）与网页搜索（`connectors.web_search.query`）点名了 `connections:use`（用本人账号，插件要自己的已存允许）。生产里本人持有 `LOCAL_OWNER_PERMISSIONS`（含 `connections:use`），助理持有它被提供的动作点名的全部许可（`assistantActionScope`），所以都不受影响；只是手搭的助理与本人调用方要和生产一致，补上 `connections:use`（同 `connector-mcp` 的做法）：`connector-record-actions`、`connector-cli`、`connector-failure-reminders`、`connector-status`、`connector-local-setup.e2e`、`web-search-default-source`、`security-invariants-` 的 cli-configuration、graph-cli、cli-login、connector-intent。拒绝的那几步（只有账号读许可的调用方被拒）没动。`connector-status` 的「缺哪些许可」随之多列一项 `connections:use`（预期变化：动作多点名了一项）。
  - 原因记录：fe9cb48dae 上 `connector-record-actions` 的 ASC-03 因夹具缺 `connections:use` 被拒，后面 ASC-16 等一次不会发生的请求，测试超时为 0，在本机重活槽位挂了两个多小时，已按 pid 停掉。
- `security-invariants-plugin-pages`：插件页请求 `/api/settings/demo` 403，且项目清单不变（示例「算作允许」只认本人入口）。

### 安全不变量改动

- S-15 SYS-15-N2（`security-invariants-plugin-notifications`）：原句「undeclared, unauthorized, query and serial notification calls are refused」（没声明 `notifications:write` 的插件拿不到通知服务）→ 新句「turned off by the person, unauthorized, query and serial notification calls are refused」（服务发给每个已启用插件，本人在权限服务里关掉这个插件的 `notifications:write` 后投递被拒、零入队）；「未授权、query、串行」三条原样保留。依据：总规范 §5.9 统筹口径（二十四），统筹 12-05 同意。S-15.md 的说法与片段同步。夹具可选接一个内存里的统一权限服务（`servicePermission`，宿主平台同样的接法），`servicePermission` 由 local-host 入口导出供测试用。
- S-39、S-44、S-45、S-96：服务发给每个已启用插件，每次调用由权限服务把关（原为没声明就没有方法/服务）。用例改为断言调用被拒（`plugin.grant_denied`、`plugin.materials_permission_undeclared`）。
- S-agent-evidence-own-session、EVD-32：插件调 `agent.evidence.check` 改由处理器拒（`agent.session_unknown`），不再靠 `plugin: false`。
- `security-invariants-plugin-callers`：
  - 「113 P C-11 S-15 the person's own settings…」：助理规则/定时、判断规则清单、插件草稿从 `plugin: false` 改成 `space: "personal"`（裁定 2）。所以别的空间的插件在目录里看得到这几行，但标为不可用；调用由权限服务拒，错误码从 `actions.forbidden` 变成 `actions.plugin_permission`，处理器照样不运行，零写入。
  - images 存地址一行单列成 `actions.forbidden`；输入的 `api_format` 改成合法值 `openai-images`，让调用走到权限判断而不是停在输入校验。
  - Feed 外发用例改用本人真实登记的来源（`custom_rss` 地址），收回走权限服务。本人夹具补上 Feed 来源与工作台动作点名的许可（`inbox:read`、`evidence:read`、`connections:use`、`attention:write`、`artifact:write`），让 `feed.sources.sync` 与 `feed.stage.read` 在本人目录里；读工作台改读 `snapshot.sources`。
- `feed-sync-authority`：Feed 启动不再核许可后，夹具用 `recordInstallConsent` 记下本人启用 Feed 时的同意（`feedTurnedOn`），与生产里启用同一步。
- `functions-authoring-actions`：判断规则创作的调用方移到个人空间（裁定 2）；新增 Home 调用方被拒（`actions.plugin_permission`）。
- `functions-version-contract`：夹具里没给空间的插件调用方改在个人空间调用（判断规则创作是 `space: "personal"`，裁定 2）；「没授权」那条显式不给空间的用例照旧被拒，注释改写成个人空间以外的插件被拒。断言没改。
- `feed-inbox-lifecycle`「syncing a research library again…」：读研究库要外发（`sources:read_repository`），夹具用 `recordInstallConsent` 记下本人启用 Feed 时的同意，同 `feed-sync-authority`。断言没改。
- `shelf-actions`「SYS-15-F1」：新增断言——插件能调到的置物架动作只有放进一件与设置读（设置读由处理器拒非本人）。
- `connector-mcp`：
  - 手搭的 Agent 与本人调用方带上 `connections:use`，与生产里本人和 Agent 的许可（`LOCAL_OWNER_PERMISSIONS`）一致。
  - S-43 转调用例里，发起调用的插件声明并获授 `connections:use`（声明要写一个登记过的服务槽，用例写 figma）；连接是本人手连的自定义 MCP，绑不到槽，所以由个人空间勾选这个项目放行（裁定 (c)：用本人已连服务要绑定或个人空间勾选）。
- 新增：`space: "personal"` 拒绝与放行（`project-approvals`）；启用即同意、本人关掉再启用仍关（`project-plugin-membership-revision`）。
- 新增：引导采纳只为新项目里打开的插件记同意（`context-onboarding`「local scope → grounded summary…」）；`security-invariants-page-entry-actions` 2 的注释写明非本人调用在门口被拒，所以走不到记同意。
- S-54：可用性只对绑给调用插件的连接答「可用」（`security-invariants-connection-changed`）；连接、技能、搜索按空间收窄（`project-approvals`、`system-search`）。
- S-73：自调用经动作目录的拒绝由权限服务给出，补 L1/L2 用例（`security-invariants-plugin-self-call`）。
- 改名：`project-approvals`「113 P 0a PW-2…PW-7 S-15」原名写着过渡门（「Home 动作要持有它点名的许可」），改成按效果问、借本人账号只认 `connections:use` 已存允许。
- 测试夹具 `holdServicesAsGranted`：真实宿主上收窄夹具插件的持有，走权限服务的已存允许。
- S-15、S-66：模型服务 `services.model` 给宿主自己运行的每个已启用插件（裁定 5），`model:read`、`model:invoke` 每次调用问权限服务；文档引用的用例名跟着 `plugin-model-service` 改名。S-18 引用的用例改为「the Runtime asks the call itself…: one whose beforeEffect refuses never reaches the model」，即取消或撤权后到不了模型的那一条。

### 公开 API 变化（`pnpm api:update`）

- `contracts/platform/permissions`：`RESERVED_CAPABILITY_PREFIXES` 加 `service:`，`capability.service(permission)` 生成 `service:<许可名>`。对插件：`service:` 开头的能力串只由平台用，插件不能自己声明。
- `contracts/platform/actions`、`platform/plugin`：`ActionMetadata` 加可选 `space?: "personal"`，标「只在个人空间可用」的动作（裁定 2）。对调用方：别的空间的插件在目录里看得到这一行但不可用，调用由权限服务拒。
- `plugins/native/goals/contract`：Goals 的入口动作随 `ActionMetadata` 带上这一可选字段，取值没变。

### 给统筹的事实

- 已合 #2613 最新头 9a58205193（含合 main 8ea6c7aa66、修回启动期误拒 `enabledProjectPluginPlatforms`）。合并冲突三处：`permission-host.ts` 取 P3 的引入并改读 `enabledProjectPluginPlatforms`；S-15.md 取 P3 文本并加上 #2613 新用例片段；`security-invariants-plugin-pages` 取 P3 的目录选择断言，注释随 main 删工作终端改成「start a terminal」。
- 此前已合 #2613 头 9f5704e3f1：1209a65eeb 舞台读取改问统一权限服务现值、删 `capturePermission`；9f5704e3f1 把 S-47 的「Manifest 没列的依赖到不了」（测已删的 consumes）改测仍存在的拒绝：本人在本项目拒了这个依赖动作后，页面调用被拒、处理器零运行（PW-4；用户 12-05「改测仍存在的拒绝」）。P3 里 `local-web-actions.ts` 的注释跟着改写。#2613 新加的 5 处 `plugin: false`（助理规则与定时、插件草稿、判断规则、Feed 来源设置、images）由本 PR 撤回：前三处改成 `space: "personal"`，Feed 来源设置改由「借本人账号」收口，images 改由处理器只在已存地址变了时拒非本人（见上）。#2613 那边不动，两个 PR 紧挨着合入。本 PR 自己新加的 `plugin: false` 见上表。
- `permission-evaluate.ts` 的效果判断以本 PR 的服务效果表为准（与 #2627 的语义冲突按统筹 12-05 第 8 条处理，本 PR 不改 #2627）。
- 已合 #2613 头 aee0c95d75（含 main 2369816e19；aee0c95d75 只改 S-50 夹具，与 P3 不重叠）。合并时 `security-invariants-connection-changed` 的 PW-6 一段取了 #2613 过渡门下的「没声明就被拒」（be43fc6e51），P3 已拆过渡门，这段回到 P3 自己的断言（没声明的插件在自己项目里得到同样的是或否，本人拒了才拒），与 #2613 那条注释说的一致。

- **夹具自查（评审第 5 条）**：只为准备授权状态的夹具都走真实权限链（`holdServicesAsGranted` 调真实 `recordInstallConsent` 与本人的 `patchToggle`；直接起运行时的夹具经 `runsOutsideSupervisors` 登记在项目旁，与开发入口同一步，其余规则照真实算）。绕过真实链的只有两处，都只收窄、不放开：
  - 安装服务的单元用例 `new PluginInstallService({ recordInstallConsent: async () => undefined, … })` 不记安装同意（于是没有已存允许，只会更拒）：`signed-package-host.ts`、`integration-registry`、`plugin-trust-view` 与 `security-invariants-` 的 bundled-packages、content-package、plugin-install、plugin-lifecycle、plugin-permissions、sandbox-agent-bodies、skill-import、source-account、surface-installation。
  - `system-search.test.ts` 的内核单测用 `pluginPermits: permitsInOneSpace`（`tests/fixtures/plugin-permits.ts:9`，恒答可用）代替权限服务，只测搜索按空间收窄本身；真实权限链下的同一行为由 `system-search-host` 覆盖（#2613 0a 起）。
- **评审收紧 1–4**（各用例并进已有 owner 文件）：
  1. `projects.workspace` 写成员关系：只有直接本人（`isDirectHuman`）才记启用同意；插件转交或场景里的调用照常保存成员关系与刷新、不记同意，不再留「已落库、同意没记、刷新被跳过」（`project-plugin-membership-revision`「113 P3 C-09 enabling a plugin…」）。
  2. Home 作用域的允许只对本机那两项服务（`THIS_COMPUTER_SERVICES`：`materials:fetch_local`、`local-tools:read`，移到权限服务里定义）兼作项目的已存允许；其余 exec/external_send 只认本空间（`project-approvals`：Home 上开 `connections:use` 后项目里仍不持有）。
  3. 连接器记录与已连 MCP 的工具/资源：个人空间勾选在 `beforeEffect` 之后、真正派发前再核一次（`connectionEffectGuard`），取消勾选后零后续写入（C-09，`project-approvals` 个人空间勾选那条）。
  4. 引导采纳：本人同意挪到所有检查（含 `documentsTaker`）都过之后再记；中途停下不留允许（`context-onboarding`「local scope → grounded summary…」）。
- **Git 路由门**（没改）：
  - 内核 `action-service.ts:202` 抛 `actions.forbidden`；`visibleAction` 在 `action-execution-context.ts:90`。
  - SDK `routes.ts:35-50` `bindPluginActionRoute`。
  - 签发的调用方许可在 `plugin-callers.ts:43` `heldPermissions(manifest, context.grants)`，在 `plugin-host-services.ts:134` 签发。
  - Git 动作许可在 `plugins/native/git/src/action-definitions.ts:39-42`；路由不声明许可（`manifest.ts:119-130`）。
  - 现在拒什么：插件路由调自己的 Git 动作时，签发的调用方许可按安装授予算，没声明 `storage:private` 等读/本机写许可的拒。
  - 建议：签发时读/本机写许可改按权限服务的现答。本 PR 没做。
- **images 发现**：生图配置存在本人设置里，S-person-settings-private 在第一次读就以 `actions.forbidden` 拒所有非本人调用方，新加的地址检查只是第二道。所以「插件新建一条配置」（裁定 3 里的由拒变放）不改那条底线就做不到，这里写成「本人改地址照常」的放行用例。

### INT-c（integration/113-1205-c）红的定性与修复（12-05）

- 全是 P3 的，#2613 单跑同样的文件全绿。
- **合 #2613 时我选错了「谁启用了」的来源**（6c9bef4ce8）：解冲突时让权限服务读 #2613 的 `enabledProjectPluginPlatforms`，看不到到期唤醒起的单插件实例。结果睡着的分区里 Jelly、Todo、Images 被叫醒时连 `storage:private` 都被拒，起不来（partition-isolation 四条）。已改回 P3 的 live 平台清单（从建出到停下都在，启动中也算，已覆盖 #2613 修的启动期误拒），P3 里删掉 #2613 那套 starting 登记。
- **一次性 Home / 直接写目录的夹具没记同意**：见上「由拒变放（单列）」。夹具补记的有：
  - 直接写目录的夹具：goal-browser、demo-seed、signed-package-host、catalog-host、coding-product-host、desktop-entry-streams、project-terminal；
  - 测试文件自己的准备步骤：system-agent-service、inbox-automatic-scenes、personal-feed-sync。
  - 都按本人启用记，断言不动。直接装进 Runtime 的 knowledge-source-retention 插件经 `runsOutsideSupervisors` 登记。
- **blueprint-memory-preferences B38**：被监督器收回的 Shelf「回来」原来用裸 `runtime.start`，它这时不算启用、服务被拒、起不来（C-09），改走 `supervisor.enable`。断言不动。
- **S- 已按统筹 12-05 改**：`security-invariants-plugin-notifications` SYS-15-N2，见「安全不变量改动」。
- **仍红、等 #2627**：`shelf-plugin.e2e`「Shelf opens as the side panel's first tab…」在剪贴板放进置物架（`clipboard.material`，点名 `materials:fetch`/`materials:fetch_local`）一步被拒。这是上文「由放变拒」里置物架抓网页暂时被拒那一条（用户 12-04 原话「可以接受」，等 #2627 同意单），没改测试。

### 本机跑过（12-05，头 d6894501b8 之前的构建）

- 合 #2613 新头后：`feed-runtime-plugin` 86/86、`memory-session-management.e2e` 8/8、`security-invariants-plugin-pages` 36/36、`local-web-actions` 17/17、`connector-mcp` 116/116、`security-invariants-plugin-callers` 22/22、`plugin-local-tools-service` 9/9、`security-invariants-plugin-projects` 11/11、`connector-record-actions` 3/3、`security-invariants-signed-form-gateway` 2/2、`project-approvals` 46/46、`project-plugin-membership-revision` 12/12；`pnpm typecheck`、`pnpm health:check` 过。
- 合之前同一批改动：`connector-cli`、`security-invariants-` cli-configuration / graph-cli / cli-login / connector-intent / owned-checks / local-mcp（206/206）/ assistant-pages-permissions / plugin-action-delegation / plugin-materials / plugin-local-page / plugin-permissions-http / connector-scope、`connector-failure-reminders`、`connector-status`、`connector-local-actions`、`connector-account-actions`、`connector-local-setup.e2e`、`skill-connector-categories`、`web-search-default-source`、`plugin-local-tools-declaration`、`plugin-trust-view`、`external-mcp-actions`、`external-mcp-dispatch`、`agent-host-actions`、`exact-action-reference`、`security-invariants-ui-text-page` 全过。
- 全量未在本机跑，由统筹开。

🤖 Generated with [Claude Code](https://claude.com/claude-code)
