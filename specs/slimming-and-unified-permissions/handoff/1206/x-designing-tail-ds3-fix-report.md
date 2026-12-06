# x/113-x-designing-tail-1205 · ds3 全量红修复报告

工作树：`/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58`（基于 5f9539ac52，未提交、未推送）

## 结果先说

- 本机能跑的红文件全部转绿，只剩两处不动：
  - `tests/writer-integration-host.test.ts`：测试替身和真 Coding 用了同一个插件 UUID，决定 70 下撞车。需要你定怎么改测试，见第 5 节。
  - `tests/security-invariants-plugin-artifact-join.test.ts`：三条 S-100 的断言本身写的是已删掉的模型。按规则没改断言，等你裁定，见第 4 节。
- 浏览器用例本机没有 `MOLIS_WORK_TEST_CHROME`，一条都没跑（也没下载浏览器）。下面按代码推断各自的根因，并写明哪些已修了产品或测试。
- Sync Worker 是我们这批改出来的：改过的命名空间数组少了两段，`collection_id` 从 `$[3]` 挪到了 `$[1]`，Rust 里还在按 `$[3]` 查。产品已修，但本机没装 miniflare，没能复跑。
- 门禁：`pnpm boundary:check` 通过（errors: []）；`test-typecheck --base origin/main` 通过，3364 = 基线 3364，没有减少，所以不需要 `--update`；`rustfmt --check` 也过了。
- 另外顺手修了两条 darwin 专用、CI（Linux）不跑的 S- 用例，它们在本分支同样坏了。见第 1 节根因 1b。

## 1. 根因与对应文件

### 根因 1：首页的安装引用在 JSON 往返后对不上 → `actions.provider_changed` 409、浏览器里的 peek / 弹层 / Inbox frame 打不开（产品修）

`installedPageRelease` 新加的 `package_digest` 对内置插件是 `undefined`。服务端用 `canonicalJsonText(x, "null")` 比较时，它会被写成 `"package_digest":null`；可浏览器发回来的对象里这个键已经被 JSON 丢掉，于是 `homeObjectClick` 找不到 entry，抛「原首页内容已变化」。

- 修：`apps/local-host/src/installed-stage-identity.ts`。`installedPageRelease` 和 `requestedStageInstallation` 在没有包摘要时不写这个键。
- 本机转绿：security-invariants-position-offers、security-invariants-im-discussion-surfaces、security-invariants-surface-home-consumers。
- 同一根因、只能推断已修（浏览器）：overlay-placement.e2e（`[data-home-peek]`）、surface-home-workbench.e2e（同上）、surface-placement-browser.e2e（位置弹框）、surface-cross-positions.e2e（Inbox frame、等你 peek、开页签）、project-home-start.e2e（WBR-24 Missing frame: inbox：inbox 根在 tab-workspace-pool 里且 hidden，说明首页点击这一步就被 409 挡住了）。

**1b（同类，darwin 专用、CI 不跑）**：首页插件卡的安装引用（`horizontal/surfaces/src/home.ts` 的 `installation()`）没带 `package_digest`，而目录 entry 带着，`sameInstalledRelease` 必然不等。另外 SDK 的 `checkInstallation` 是封闭键集合，不认 `package_digest`，而且要求 `version` 非空，跟 contract 的 schema 和决定 70「版本只是显示文字」都不一致。

- 修：
  - `apps/local-host/src/surface-home-directory.ts`：`home` 里带上 `package_digest`。
  - `horizontal/surfaces/src/home.ts`：读这个字段。
  - `packages/plugin-sdk/src/surface-description.ts`：允许可选的 `package_digest`（≤64），`version` 可以为空字符串（≤200）。SDK 属于共享核心，CI 会跑全量。
- 本机转绿：security-invariants-surface-home-signed（4/4）。

### 根因 2：库结构基线少了列，测试夹具还按旧形状插入（改测试夹具，零迁移）

- `tests/home-plugin-private-store.test.ts:34`：`plugin_runtime_release_artifacts` 改为 3 列插入（去掉 publisher 和 version）。
- `tests/home-store-baselines.test.ts:82`：`plugin_consents` 去掉 publisher 列，改为 9 个值。
- 同一文件 RAR-02 和 `tests/home-plugin-read-cost.test.ts` MEM-42：伪造的安装记录补上 `execution: "host"`。原来的「宿主自带清单」回退靠签名相等，现在按 `execution === "host"`，记录不写 execution 就读不到。
- `home-plugin-read-cost` BLIND-28：真实安装路径会把 `package_digest` 带进记录，测试里的安装定义补上 `package_digest: kept.digest`。

### 根因 3：历史项目夹具（`tests/fixtures/goal-event-history/*.sql`）还是签名时代的身份 → 「项目审批规则无法读取」、Goals/Schedule/Feed 的 `shape_mismatch`、the historical project snapshot must actually succeed、文档历史 404（改测试夹具）

1. `project_approval_rules.scope_json` 的 owner 里留着 `"publisher_signature"`，新的 `isApprovalRuleScope` 用封闭字段校验，直接拒读。决定记录 `record_json` 里也有一份。四个文件都已删掉。
2. 插件同步命名空间 `pluginSyncNamespace` 不再把 publisher_id 和签名算进哈希，所以 `sync_<hash>` 表前缀全变了。已按「旧哈希（uuid, molis, official-*-binding, collection, version）→ 新哈希」一一换名，共五个：goals `project_goals`、schedule `conversation_tasks`、feed `capture_rules` / `source_descriptions` / `messages`。
3. 换名后 `plugin_project_databases.tables_json` 的排序变了，账本比对用排序后的串，所以每行都重新排了序。

- 本机转绿：action-read-history（6/6）、goal-event-imported-requirements、goal-event-document-history、goals-query-actions。

### 根因 4：Sync Worker 的项目到期级联按旧命名空间下标找集合（产品修）

`syncNamespace` 从 `[plugin, publisher, signature, collection, version]` 改成了 `[plugin, collection, version]`，但 `server/src/sync/maintenance.rs` 三处还在用 `json_extract(namespace,'$[3]')='projects'`，找不到项目目录头，子头、R2 字节和事件都不会被级联释放。这正对应 PCSYNC-OPT-16 的「51 !== 0」和「4 !== 3」。

- 修：三处 `$[3]` 改成 `$[1]`。
- 本机缺 miniflare，没能复跑。

### 根因 5：安装身份 = 插件 UUID 的直接后果（按新模型改测试）

- 排序：`installIdentity` 现在就是 UUID，项目按安装键列出的顺序随之变成 UUID 序。见 mainline-items MLC-05。
- 同一个 UUID 在一个 Home 只有一份安装：「每个作者一份安装」、「install id ≠ plugin id」都不再成立。见 issue-home-runtime、plugin-methods-runtime RAC-193、builtin-plugin-assembly-gate（这条是分支自己改错了，把 project_plugin_id 当 UUID 比）。

### 根因 6：内置插件按 UUID 认、成果标签按 UUID 认，放宽过头（产品修）

- `apps/local-host/src/plugin-directory.ts`：`runningPluginDirectory` 原来只按 UUID 就把内置键 `pages`、`chosen=true` 和标记给出去。这违反 S-75 ①「宿主拥有只按宿主自己登记的定义认，Manifest 开不了」，也正是 RAC-605-KEY-01（S-75）失败的原因。
  - 修：新增 `buildRegistration`，只有 UUID 相同且 Manifest 就是构建自带的那份（同一对象，或 `pluginManifestDigest` 相等）才算内置。
  - 这会和分支改过的 RAC-711「换作者仍算内置」冲突，所以把 RAC-711 改回「换了内容就不是内置」（见第 2 节）。**这一条请你看一眼。**
- `apps/local-host/src/artifact-display-words.ts`：成果类型名称只向绑定（`producer_binding_signature`）就是生产者 UUID 的版本借。这跟 `ownsRecord`（PG-107）的口径一致，修的是 artifact-browser「另一个绑定不能借类型名」。
  - 夹具里的 `official-*-binding` 改成了对应的 UUID：artifact-browser 3 处、goal-deliverables 1 处。
  - `modules/artifacts/README.md` 的同条说明已同步。

### 根因 7：已删掉的模型被测试锁着（改测试，逐条见第 2 节）

SemVer 和签名形状规则、「请递增版本」措辞、不同签名的私有存储隔离、CLI `create` 的第 4 个参数、发布者撤回状态（技能能力包组件板）、技能历史版本（对照、恢复）、`trust: "host"` 字段、`sig-` 绑定串、Coding 自己检查绑定签名。

### 根因 8：其余

- **memory-plugin-scene-installed**：产品改为从已安装记录读场景（`readHomePluginInstallations`），夹具还在往 `plugin-packages/<folder>/bundle.json` 手写包。
  - 测试改为真实保存包并安装：`codeBundle` + `PluginPackageStore.save` + `runtime.install`，带 `package_digest`。
  - 「Odd / Not A Scene」现在在读包时就被拒（`plugin.declaration_invalid`），改成断言它被拒。
  - 产品注释同步：`memory-plugin-scene.ts` 的 `keptPackageScenes`。
- **security-invariants-source-account S-95 C7**：升级预览靠 `prior.package_digest` 读旧包。测试替身的安装记录没写 `package_digest`，补上 `release.digest`。这是夹具输入，断言没动。
- **install-sheet-board PBU-47-5**（浏览器）：只有 en 375×608 这一张中间滚了 18px。按公式算，608 正好是「升级 + 换作者」那个样本，说明英文、日文的两段替换说明在窄档要 3+4 行，公式只给了 6 行。
  - 修：`apps/workbench/src/package-install-card.ts` 窄档从 6 行改成 7 行，结果 626 ≤ 640 上限。
  - 没在浏览器里验证。
- **code-scale.e2e**：性能帧 122.7ms，CI 重试已经通过，与本批无关。**home-offers.e2e**：已知偶发，没动。

## 2. 改动或删除的测试断言（file:line 旧 → 新，决定 70 理由）

- `tests/builtin-plugin-assembly-gate.test.ts:307`
  - 旧：`installed[0].plugin_id === id`（分支自己改坏的，id 是 project_plugin_id）
  - 新：`installed[0].install_id === pluginId`，「is installed under its own plugin UUID」
  - 理由：没有信任等级，安装 id 就是 UUID。
- `tests/issue-home-runtime.test.ts:125`
  - 旧：`notEqual(install.install_id, ISSUES_PLUGIN_ID)`
  - 新：`equal(…, "decision 70: the installation is the plugin UUID")`
  - 第 127 行的说明文字去掉了「separately from the public plugin id」。
- `tests/plugin-methods-runtime.test.ts:215-219`（RAC-193）
  - 旧：`Set(ids).size === 2`「two installations, one per author」，加上 RAC-198「此插件有多个安装」提示断言
  - 新：`[...ids(first), ...ids(second)]` 等于 `[AGENT_PROBE, AGENT_PROBE]`
  - **删掉了 RAC-198 那条提示断言**：同一 UUID 不会再有两份安装，它锁的是已删掉的「每个作者一份安装」。
  - 后半段（一处停、另一处还在、最后一个停了保留人的修改）原样保留，本机通过。
- `tests/plugin-declaration-rules.test.ts:564-567`：**删掉三行**，都是锁已删限制：
  - 「a version that is not SemVer」
  - 「a numeric prerelease with a leading zero」
  - 「an empty signature」
  - 理由：Manifest 版本只是显示文字，没有签名字段。
- `tests/plugin-release-artifact.test.ts:565`：`/请递增版本/` → `/请先确认要替换的内容/`（产品措辞随决定 70 改了，错误码不变）。
- `tests/plugin-private-storage.test.ts:115`：`/递增版本/` → `/请先确认要替换的内容/`。
- `tests/plugin-private-storage.test.ts:14-69`：「isolates signatures」改成「isolates installations」，用两个不同 UUID 代替两个签名。理由：隔离单位就是安装，安装就是 UUID。断言结构不变，只是值从 "different publisher" 改成 "another plugin"。
- `tests/probe-plugin.test.ts:45, 73-74`：`trust: "host"` → `execution: "host"`，说明文字改为「in the Host's own process」。没有信任等级，fixture 早已改报 execution。
- `tests/security-invariants-shared-process-types.test.ts:81, 85`：`sig-${id}` → `${id}`。平台盖的绑定就是插件 UUID。
- `tests/security-invariants-state-machine-declarations.test.ts:86`：`create path id "example" "signed-label"` → 去掉第 4 个参数。CLI `create` 不再收绑定签名。
- `tests/mainline-items.test.ts:170-175`（MLC-05 两处）：sources 顺序从 note→goal 改成 goal→note（`1bb0…` < `a4d6…`）。注释原本就写「按安装键排序」，现在安装键就是 UUID。
- `tests/coding-results-document.test.ts:71`：把「`producer_binding_signature: "unofficial"` 由 Coding 自己拒（`coding.shelf_material_invalid`）」挪到 CODING-05，改为由平台拒（`artifacts.plugin_denied`）。
  - 夹具 `tests/fixtures/coding-results.ts:91` 的 fake 平台按真 `ownsRecord` 同时比 UUID 和绑定。
  - 理由：Coding 自己的发布者绑定常量随决定 70 删了，绑定由平台盖、由平台核。
- `tests/plugin-directory-marks.test.ts:25, 40-42`（RAC-711）：分支原写「换作者仍是内置、给标记」，改回「UUID 相同但 Manifest 内容不同就不是内置：按自己的 id、没有标记」。理由是 S-75 ①，跟 RAC-605-KEY-01（S-75）一致。**请复核这条取舍。**
- `tests/board-skill-packs.e2e.test.ts:84`：链接数 8 → 6（item 行 2 处、标记旁 4 处）。`:95` 锁定行 3 → 2。理由：发布者撤回状态已删，组件板少了两个样本。
- `tests/skill-authoring.e2e.test.ts:183-197`：**删掉「列出两版 → 对照第 1 版 → 恢复第 1 版 → 回放 → 采用为第 3 版」整段**，改为断言只列现行一版（`.sk-version` 一条且带 `data-live`），而且没有对照、恢复按钮。理由：技能只留最新版、保存即生效，产品的 `versions()` 现在只返回现行一版。
- `tests/memory-plugin-scene-installed.test.ts:62`：「Not A Scene 不列出」前面加了一条：这样的包读包时就被拒（`plugin.declaration_invalid`）。原断言保留。

只改夹具输入、不改断言：

- `artifact-browser`（3 处绑定改 UUID）
- `goal-deliverables:34`
- `home-*` 三个文件的插入形状
- 历史 SQL 夹具
- `source-account` S-95 补 `package_digest`
- `surface-home-signed:167` S- 的卸载目标补 `package_digest`：UI 自己发出的目标本来就带这个字段
- `package-install-sheet.e2e:94-95` S- 用 `packageAuthor("example")`。main 上 Manifest 的作者就是小写 example，分支把夹具默认值改成了 "Example"；S- 断言 `/example/u` 原样不动。

## 3. 本机状态

本机通过（复跑过）：

- action-read-history、artifact-browser、builtin-plugin-assembly-gate、coding-results-document、goal-event-document-history、goal-event-imported-requirements、goals-query-actions
- home-plugin-private-store、home-plugin-read-cost、home-store-baselines、issue-home-runtime、mainline-items、memory-plugin-scene-installed
- plugin-declaration-rules、plugin-directory、plugin-methods-runtime、plugin-private-storage、plugin-release-artifact、probe-plugin
- security-invariants-{im-discussion-surfaces, position-offers, shared-process-types, source-account, state-machine-declarations, surface-home-consumers}

为了确认没改出新问题，另外跑并通过的：

- plugin-directory-marks、plugin-english-name-declaration、goal-deliverables、security-invariants-surface-home-signed（darwin）
- security-invariants-surface-composition、surface-composition、surface-home-contracts、surface-home-composition
- security-invariants-surface-home-http、security-invariants-surface-installation、security-invariants-package-install-sheet（非 e2e 孪生）
- installed-plugin-host、security-invariants-local-entry、security-invariants-plugin-pages、home-plugin-stage-navigation、home-plugin-stage-pages、space-ownership、declared-stages

本机仍红：

- writer-integration-host（1/3，见第 5 节）
- security-invariants-plugin-artifact-join（10/13，三条 S-100 等裁定）

没法跑（缺测试浏览器）：

- board-skill-packs.e2e、install-sheet-board.e2e、overlay-placement.e2e、project-home-start.e2e、security-invariants-package-install-sheet.e2e、skill-authoring.e2e、surface-cross-positions.e2e、surface-home-workbench.e2e、surface-placement-browser.e2e、code-scale.e2e、home-offers.e2e
- 推断见第 1 节。

没法跑（缺 miniflare）：

- Sync Worker（apps/sync-worker/projects.test.mjs）。

## 4. 留给你裁定的 S- 用例

**S-100（`tests/security-invariants-plugin-artifact-join.test.ts:187, 295, 302`，三条）**

- 断言期望 `signature: "probe-pinmain"`。这是旧 Manifest 的发布者签名（`probe-${short}`）。
- 产品现在给钉住的版本盖的绑定是插件 UUID（`modules/artifacts/src/plugin-operations.ts`），实际值是 `f.main.id`。
- 我认为这条断言写死的正是已删掉的「绑定 = 发布者签名」，改成 `signature: f.main.id` 就和决定 70 一致。
- S-100 要守的（生产者、作者、项目、范围由平台定，不由插件自报）仍由其余字段覆盖。

## 5. 没修好的：writer-integration-host（Git integrates … 两条）

真实原因：测试让项目启用真 Coding（`plugins:["git","coding"]`，用来满足 C-09 的「板上写步骤只许已启用插件」）。同时又在同一个项目的 ActionService 里用 `reviewPlugins` 起一个 plugin_uuid 也等于 Coding 的替身。以前两者签名不同、安装 id 不同，现在安装 id 都是 UUID，`sdk.artifacts.<install_id>` 提供方重复注册，替身启动失败（capability_duplicate → crashed）。

试过去掉 "coding"，子任务就被 C-09 挡住了。这个夹具建立在「同一 UUID 两份安装」的已删模型上，需要重写，两条路：

- (a) 不要替身，直接取真 Coding 安装的 SDK 动作客户端来调用；
- (b) 替身换成自己的 UUID，以项目测试插件（pluginFixtures）启用，再把 Coding 的 Agent 定义登记在它名下。

两条都要动测试结构，建议你定方向后再做。产品没有问题。

## 6. 顺带发现（没动）

- `apps/local-host/src/agent-definitions/agent-definitions.ts` 的 `MULTI_INSTALL_NOTE`：同一 UUID 只剩一份安装后，除非宿主自登记（scope ""）和安装并存，否则走不到，可能是死代码。
- 技能版本区里的对照、恢复按钮（`sk-version-diff` / `sk-version-restore`、`from_version` 草稿）：`versions()` 只回现行一版后已经走不到，按零死代码应该同批删掉。
- `plugin-directory.ts` 的 `hostedPart` 仍只按 UUID 认平台部件，没改。

## 7. 门禁

- `pnpm boundary:check`：通过（errors: []）。
- `node scripts/machine-slot.mjs run health --label x-fix -- node scripts/gates/test-typecheck.mjs --base origin/main`：通过，3364 = 基线 3364，没有减少，没跑 `--update`。跑之前对 origin/main 做过一次 `git fetch`，只更新远端引用。
- `rustfmt --check --edition 2024 server/src/sync/maintenance.rs`：通过。
- `pnpm build`：全量通过。

## 改动文件

产品：

- apps/local-host/src/installed-stage-identity.ts
- apps/local-host/src/surface-home-directory.ts
- apps/local-host/src/plugin-directory.ts
- apps/local-host/src/artifact-display-words.ts
- apps/local-host/src/memory/memory-plugin-scene.ts（只改注释）
- horizontal/surfaces/src/home.ts
- packages/plugin-sdk/src/surface-description.ts
- apps/workbench/src/package-install-card.ts
- server/src/sync/maintenance.rs
- modules/artifacts/README.md

测试和夹具：见 `git status`。

---

## 追加（统筹回复后的第二轮）

### writer-integration-host：按 (a) 直接用真 Coding 安装的 SDK 客户端（只改测试）

- 「Git integrates …」两条不再在同一个项目里起和 Coding 同 UUID 的替身。
- 测试用 `t.mock.method` 包一层 `@molis-ai/molis-work-plugin-coding/registration` 的 `project_runtime.create`：宿主照常用构建里的定义启动 Coding，这一层只把宿主启动它时给的 context 留下来。之后用这个 context 的 `services.actions` 调 Git，`install_id` 也取自这个 context（就是 Coding 的 UUID）。
- 包出来的新定义对象照样经 `registerHostCode` 登记为宿主自有代码。产品代码没有改。
- 新增 `keepCodingStarts`、`enabledCoding`，删掉这两条里的 `plugins.start(CODING, …)` 和 `registerCodingAgent`，后者已由真 Coding 自己登记。
- 不变的部分：另一个项目里的同 UUID 替身（`elsewhere`，在别的项目，不冲突）、REVIEWER 替身、CODING-WORKTREE 那条（项目没启用 Coding）。断言一条没改。
- 本机 3/3 通过。整个文件 61 秒，两条 Git 用例各约 18–25 秒，在 60 秒超时之内，比原来慢。

### 技能版本区「对照 / 恢复」死代码（零死代码）

- `packages/contracts/src/services/skills.ts`：`SkillDraftCreateTarget` 的 own 分支和 `skills.drafts.create` 的输入 schema 去掉 `from_version`。已跑 `pnpm api:update`，重写了 `tooling/gates/api/contracts/services/skills.txt`（只少一行）。对调用方的影响：起草时不能再指定旧版本。
- `apps/local-host/src/agent-definitions/skill-workshop.ts`：删掉 `from_version` 起草分支。
- `apps/workbench/src/browser/kit/workshop.ts`：`versionsMarkup` 只画在用的那一版（`data-live`），去掉 `live`、`open` 参数、对照和恢复按钮、diff 和 `fieldsLike`。
- `apps/workbench/src/browser/kit/skill-actions.ts`：删掉 `sk-version-diff` / `sk-version-restore` 处理和 `openVersion`；`inDetail` 去掉不再用到的 `value` 参数，`writing.ts` 的调用一并改；`opensAnother` 名单去掉 `sk-version-restore`；两处头注释删掉「恢复的版本」。
- `apps/workbench/src/browser/kit/styles.ts`：删掉 `.sk-version-diff`、`.sk-version > .mw-item__end` 和窄容器查询，行改为两列。
- 三语词条各删 4 条：`workbench.skill-improve.version`、`version-compare`、`version-hide`、`version-restore`。
- `docs/system/GLOSSARY.md`：删掉「恢复」一行；「采用」去掉「签名」，补一句「只留这一版，保存即生效，决定 70」。
- 测试 `tests/skill-drafts.test.ts` PWA-14 PWA-105：
  - 删掉「`from_version: 1` 被拒 `skills.authored_unknown`」这条断言。它锁的是已删的恢复功能，现在这个输入字段都没有了。
  - `from_version: 2` 的起草改成不带 `from_version`，后面的断言不变。
  - 用例名后半改为「the only version it keeps (decision 70)」。
- `tests/skill-authoring.e2e.test.ts` 第一轮已改为只断言现行一版、没有对照和恢复按钮，和这次的产品改动一致。本机仍跑不了（缺浏览器）。

### MULTI_INSTALL_NOTE（已确认没有可达路径，删除）

- 原因：安装 id 就是 UUID，同一个 owner 在登记里至多一份声明。宿主自登记（scope ""）和插件安装不会同 owner，W4-02-04 会拒。所以 `declarations.length > 1` 不可能成立。
- 删了 `apps/local-host/src/agent-definitions/agent-definitions.ts` 里的常量、拼接和诊断转译分支；owner 自带的 notes 照旧原样列出。
- 三语词条 `workbench.agent-definitions.multiple-installations` 也删了。

### 本机重跑结果（全部通过）

- writer-integration-host 3/3、kit-catalog 11/11、security-invariants-kit-catalog 17/17、plugin-methods-runtime 12/12、agent-definitions 14/14
- 技能相关全部通过：agent-host-skill-reads、coding-auto-skills、cursor-skill-links、runtime-skill-flow、security-invariants-skill-{authoring, authoring-ownership, catalog, delegation, import, selection}、skill-adoption-{commit, lifecycle}、skill-catalog-{actions, runtime}、skill-connector-categories、skill-drafts 16/16、skill-pack-declarations、skill-picks-consumers、system-skill-packs、w5-14-option-skill-names
- skill-authoring.e2e 缺浏览器，没跑。

### 门禁

- 全量 `pnpm build` 通过。
- `pnpm boundary:check` 通过（errors: []）。
- test-typecheck 3364 = 基线 3364，通过，没有减少。
- 改过的文件跑 Biome，只报出两处早就有的问题（`agent-definitions.ts:414`、`writer-integration-host.test.ts:91` 的 `m:any`），不是这次引入的。

S-100 三处没动，等统筹裁定。


---

## 追加（第三轮：统筹裁定的四件事、成果库类型名、追加的两项）

本轮从 31d95ebd0f 开始。没有提交，也没有推送。名字带 S- 的断言一条都没改。

### 1. 安装和替换不再比版本号，只认 UUID 加内容（改产品）

**安装（`packages/plugin-runtime/src/index.ts` 的 `installRecord`）**
- 统一成一条规则：内容 = `package_digest`，没有包时用 `manifest_digest`（新增 `runtime-rules.ts` 的 `installedContent`）。
  - 未卸载的安装，内容不同就拒：`plugin.upgrade_required`「插件内容已改变，请先确认替换」，只能走本人确认的 `upgrade`。
  - 内容相同就原样返回：部署和授权都相同时视为重放，否则 `state_invalid`。
- 删掉的分支：
  - 同版本不同 Manifest 时，靠 `compatible_from_versions` 自声明放行（`definition_conflict`）；
  - 不同版本时，靠 `compatible_from_versions` 放行的「兼容启动」（「有新版本可用」）；
  - 「设置声明必须属于已安装的发行版本」。内容规则已经覆盖它，留着只是重复。
  - 只有不同版本「兼容启动」才用得到的 `install-rules.ts` 的 `assertConsentCovers`，函数本身一并删除。

**替换（`changeVersion`，即 upgrade / rollback）**
- 删掉三条拒绝：
  - 「同一版本的 Manifest 指纹不同，不能升级」；
  - 「升级目标必须高于当前安装版本」（回滚方向同理）；
  - 「目标 Manifest 未声明支持从当前安装版本升级」。
- 文件头 `comparePluginVersions` 的导入也删了。

**其他按版本比较的地方**
- `install-rules.ts`：
  - `recordToFollow` 去掉多余的版本比较（Manifest 摘要已经包含版本）；
  - `installationGrants` 去掉「换版本时沿用已有授权」，参数里不再要当前记录；
  - `directlyUsable` 改为宿主构建自有的定义，或内容等于记录中的内容；
  - `assertPresentationAdmitted` 去掉多余的版本比较。
- `supervisor-releases.ts`：只恢复内容等于记录中内容的发行物，不再按版本排序挑「声明兼容」的版本。报错文案改为「找不到已安装内容的可运行 Native 发行物」。
- `supervisor.ts` 的 `upgradeCandidates`：
  - 内容不同就列为可替换候选，不再比较版本先后；
  - `mode` 只剩 `compatible`、`migratable`，删掉 `unsupported`；
  - `can_upgrade`：目标声明 `migratable_from_versions` 点名当前安装时，必须提供 `validateUpgrade`，否则为真。
- `apps/local-host/src/plugin-instructions.ts`：同一安装在多个项目里跑着几份不同内容时，「最新」原来按版本号认，改为按开始持有的先后认（后开始的算新）；按内容摘要分行。删掉 `comparePluginVersions`。

**按 C 条保留的**
- 执行边界不能变：`current.execution` 和定义的不同就拒（C-12 / S-75 ⑥）。安装和替换两处都保留。
- 替换时已有授权必须被目标 Manifest 保留（「升级会丢失已有授权」），属于权限只收窄（C-11）。保留。
- 目标声明 `migratable_from_versions` 点名当前安装时，必须提供 `validateUpgrade`，读旧私有数据预检。这是数据完整性保障，保留。

**本轮没动、请统筹定夺的版本逻辑**
- `install-rules.ts` 的 `keptDataRefusal`：卸载时保留了数据，用别的版本重装时按版本比较决定是否拒绝（`plugin.kept_data_incompatible`）。安装服务的「先放弃旧数据」一步也靠它。S-package-install-sheet 覆盖这一路，所以没删。
- Manifest 解析对 `upgrade_compatibility` 的 SemVer 校验（`plugin-sdk/manifest.ts`）。
- `skill-folder` 的 `compatible_from`。

**改动或删除的测试**

`tests/plugin-release-artifact.test.ts`
- 删除 3 条，都只为已删的版本放行而存在：
  - 「an archived compatible Native release remains usable when a later candidate is incompatible」：依赖 `compatible_from_versions` 让 2.0.0 跑在 1.0.0 的记录上；
  - 「PluginRuntime.install refuses the same version with another Manifest, and only a same-version declaration lets it through」；
  - 「a same-version declaration lets the changed build run … only while the grants stay the same」。
- 「a bundled plugin that could not start …」：非内置一侧的候选 `"unsupported"` 改为 `"compatible"`，理由是没有版本门了。
- 「a Manifest below the installed version is not followed …」：原断言 `upgradeCandidates() === []`「低版本不当升级」，改为 `[["1.44.0","0.3.0",true]]`，即其他内容列为可替换。「不自动跟随」「旧发行物继续跑」两条照旧。
- BRC-06：原断言「同版本不当候选」，改为列为可替换。其余断言（记录不变、篡改或缺失的存档被拒）不变。
- 「PluginRuntime.install without bundled refuses …」：
  - 测试名改为「refuses any other content …」；
  - 同版本不同 Manifest 的期望码 `definition_conflict` 改为 `upgrade_required`；
  - 新增一条：声明了兼容来源也被拒。

`tests/plugin-upgrades.test.ts`
- 「compatible code can restore an older install …」改为「other content does not start over an installation …」。
  - 原断言：v2 声明兼容后直接跑在 v1 记录上。
  - 新断言：v2 启动被拒，码为 `upgrade_required`，v2 的代码一次都没跑；本人 `upgrade` 之后照旧切到 2.0.0，代次不变。
- 「an undeclared newer Manifest …」：候选 `mode` 从 `"unsupported"` 改为 `"compatible"`，`can_upgrade` 从 false 改为 true。
- 删除「a same-version Manifest change is usable only with an exact compatibility declaration …」，它只为已删的同版本声明存在。

其他测试
- `tests/plugin-host-executor.test.ts`
  - 测试名从「compatible Host execution …」改为「a confirmed replacement keeps the installation's private data …」；
  - 新增：直接 install 新内容被拒；
  - 改为经 `upgrade` 切换；
  - 断言记录版本从 `"1.0.0"` 改为 `"2.0.0"`，共两处；
  - 「摘要不变」改为「代次不变」。
  - 私有数据计数、成果历史、崩溃恢复、隔离等断言都不变。
- `tests/plugin-runtime-integration.test.ts`：「A native definition keeps a single installation」里，同 UUID 换内容期望 `definition_conflict` 且 kind 为 invalid，改为 `upgrade_required`。
- `tests/plugin-private-storage.test.ts:105`：`/市场确认升级/` 改为 `/请先确认替换/`。第 115 行：`/请先确认要替换的内容/` 改为 `/请先确认替换/`。
- `tests/plugin-lifecycle-states.test.ts` 的「a reinstall at the same version with a different manifest is still refused」改为「after an uninstall, other content … installs as that UUID's installation again」。
  - 原断言：卸载后同版本、内容不同的重装被拒，`definition_conflict`。
  - 新断言：装得上，记录摘要变为新内容。
  - 理由：决定 70 下卸载后同 UUID 换内容由安装服务说明并确认，不再按版本身份拒绝。
- `tests/plugin-methods-runtime.test.ts`（RAC-196）
  - 原断言：较旧版本后启动也不顶替，显示 `probe-role-2`。
  - 新断言：后开始持有的内容显示出来，显示 `probe-role`。
  - 理由：没有版本先后了。

### 2. 删掉 local_skill_source，「谁能修改」交给统一权限服务（改产品）

- **找到的现成写法**：`capability.assetEdit("skill", id)`（`asset:edit:skill:<id>`，`EDITABLE_ASSET_KINDS` 本来就有 skill），由 `UnifiedPermissionService.check` 判定：本人允许，其他人拒绝，除非有授权。没有新建权限表。
- **新的通用函数**：把判断规则专用的 `hostJudgmentRuleEditPermission` 抽成通用的 `hostAssetEditPermission(service, kind)`，放在 `apps/local-host/src/board-permission.ts`；判断规则那边改为调用它。
- **`SkillAuthoringService`**：新增可选端口 `mayEdit(skillId, caller)`，`save` 和 `remove` 写之前都要过；没有权限服务时，或答复不是 allow，一律拒为 `actions.forbidden`。`plugin-trust-actions.ts` 接上 `homePermissionServiceNow(home)`。
- **删掉的字段和消费者**：
  - 合同：`PluginInstanceRecord.local_skill_source` 和 `PluginDefinition.local_skill_source`；
  - Runtime 写记录的两处；
  - `installed-release.ts` 的 `localSkillSource`；
  - `installed-code-definition`、`installed-plugin-definition`、`installed-plugin-common`；
  - `plugin-install-service.ts` 的 `preview` 第 4 个参数以及 Held 里对应的项；
  - `skill-import.ts` 端口类型；
  - `skill-authoring.ts` 的「这个包是导入的」拒绝。
- **「是我的」怎么认**：`skill-catalog-host.ts` 改为只看 UUID 是否为本范围的 `SKILL_AUTHORED_PLUGIN_UUIDS`。
- **拒绝语义照旧**：
  - 本人可编辑；
  - Agent、插件、MCP、工作流碰不到编写动作（audiences 只有 user，S-skill-authoring 测试通过）；
  - 「装进来的包缺正文」仍拒为 `authored_unknown`，S- 测试第 31 行照旧通过。
- **改动的测试**
  - `tests/security-invariants-skill-authoring.test.ts` 的 SKL-41-2-AU-04。
    - 原断言：用个人 UUID 装进来的包不算「我的」，写入和删除都被拒。
    - 新断言：算「我的」（`authored_here === true`、`mine === true`），本人能往里写，原有技能保留。
    - 理由：决定 70 只认 UUID，防乱改交给权限服务。
  - `tests/security-invariants-skill-import.test.ts`：删掉一行 `local_skill_source === true`，字段已删。另把 `preview` 第 4 个参数去掉，这是夹具输入。

### 3. 引用和锁里去掉 package_digest（改产品，已跑 `pnpm api:update`）

**合同**
- `SurfaceInstallationRef.package_digest` 及其 schema；
- `PluginUninstallTarget.package_digest`；
- `ProjectPluginInstalledView.package_digest`。

**引用**
- `installed-stage-identity.ts`：`installedPageRelease`、`requestedStageInstallation`；
- `installed-release.ts`：`sameInstalledRelease`；
- `horizontal/surfaces/src/home.ts`；
- `surface-home-directory.ts`：首页卡的 home 字段和 revision；
- SDK `surface-description.ts`：上一轮补进去的 `package_digest` 收回；可为空的 `version` 保留；
- 卸载目标：`plugin-installed-view.ts`、`plugin-install-actions.ts` 的 schema；
- `installed-stage-section.ts` 修复目标；
- `plugin-install-service.ts` 的项目视图；
- 工作台启用目标 `settings-plugins.ts`。

**锁和比对**
- `installed-plugin-page.ts:35` 页面锁；
- `project-plugin-stages.ts` 舞台锁和 producer 键；
- `surface-home-text.ts` 来源键；
- `task-grant-actions.ts` 身份和 installation 串；
- `web-catalog-settings.ts` 与 `workbench/scripts/settings.ts` 的设置身份；
- `scope-installations.ts`；
- `surface-home-http.ts` 两处；
- `installed-plugin-host.ts:416`；
- `surface-actions.ts` revision；
- `tab-workspace-plugins.ts` 的 producer 比对。

**保留（核内容，不是身份）**
- `installed-plugin-page.ts:27`：读到的包等于记录批准的摘要；
- `installed-plugin-host.ts:197`、`:371`：同字节别处已装即加入；
- `installed-plugin-lifecycle.ts:338`：内容相同不重复替换；
- `installed-plugin-version.ts`：确认记录已换成这份发行物；
- `plugin-platform.ts` 的分区实例状态；
- 安装服务和包库按摘要读包。

**安装服务**：`plugin-install-service.ts` 比较升级前后来源时，原来要按 `package_digest` 读旧包，改为「旧包的 Manifest，或安装行自带的 Manifest」，这样 S-95 C7 不再依赖夹具里补的摘要。

**夹具撤回**：source-account（S-95）记录里的 `package_digest`、surface-home-signed 卸载目标里的 `package_digest`，S- 断言都没动。另外：
- `tests/fixtures/installed-package-host.ts`：`projectInstallation` 去掉这个字段；
- `tests/security-invariants-sandbox-signed-resources.test.ts`：替换前后摘要不同，原来从项目视图读，改为从安装记录读（`PluginPackageStore.record`），断言含义不变。

**后果**：同一份 Manifest、只换代码的替换，`manifest_digest` 和安装代次都不变，所以替换前画出的页面、舞台、首页卡和位置引用会继续有效，打开的页面会接着用新代码对应的那份安装。

### 4. 文档的签名说法改成现行说法

- `docs/platform/PLUGIN-PLATFORM.md`：第 7 节整段（安装与替换按 UUID 加内容摘要；同一 UUID 内容不同由本人确认替换；不看 `compatible_from_versions`）、发行物表的绑定方式、恢复规则，以及第 8 节两条。
- `docs/SSOT-MATRIX.md`：过渡说明、plugin-runtime 行、plugin-cli 行（命令清单）、内置插件段、技能包身份行、自带技能包行、「自己写的技能」行（谁能修改交给 `asset:edit:skill:<id>`）。
- 同批顺带同步：
  - `docs/platform/PLUGIN-DEVELOPMENT.md` 两处「递增版本」和「同版本校验」；
  - `skills/molis-plugin-dev/continuity.md` 一处；
  - `packages/plugin-runtime/README.md` 一处；
  - `modules/artifacts/README.md`（上一轮）。
- 归档目录没改。

### 成果库类型名（RAC-776、artifact-walkthrough）

**核对结果**
- 内置插件经 SDK 产出的成果，绑定写的都是自己的 UUID（`modules/artifacts/src/plugin-operations.ts`）。
- Dataset、Form、Pages、PPT 的 promote 也按 `producer_binding_signature === <自己的 UUID>` 认（`plugins/native/*/src/promote.ts`），Work Brief 同样。
- 平台材料写的是 `molis-work:system.materials`，`producer_plugin_id` 是 `system.materials`，不是插件，不走借名这条路。
- 成果库导入写的是 `official-artifacts-binding`，由 `hostWords` 先行处理。

**结论**：产品没有写 `official-*-binding` 的地方。失败的两个测试，夹具里还是签名时代的旧值。

**处理**
- 产品不改。「另一个绑定的同名生产者不能借类型名」由 artifact-browser 守着，照旧通过。
- 两个文件的夹具输入改成对应的 UUID，断言没动：
  - `tests/artifact-english.test.ts`：Dataset；
  - `tests/artifact-walkthrough.e2e.test.ts`：Pages。
- 本机 artifact-english、artifact-browser 通过。walkthrough 需要浏览器，没跑。
- 另有约 12 个测试的夹具也写着 `official-pages-binding` 之类的旧值，但它们不断言类型名，没动。

### 追加 ①：删 #2643 带进来的东西

- **`holds_owner_files` 与 `PluginInstallationCleanup`：停下，没删。**
  - 它守的是 S-64 规则 ①：主人文件夹只归声明过它的那份安装；没声明过的安装放弃数据时不能删那个文件夹（`tests/installed-plugin-host.test.ts:640` 附近）。
  - S-64 的 S- 用例直接断言这个字段：`security-invariants-sandbox-owner-files.test.ts` 第 405、411、463、468、493 行。
  - 改用「按 UUID 命名的文件夹一律可清」，就得放宽规则 ①，还要改 S- 断言。
  - 未完成判定只靠 `last_error_code` 的 UNINSTALL_PENDING，在机制上可以做到：两条卸载路径都先置 pending，清理完再清除。但上面这一点挡住了，所以整项按要求停下。
- **`home-plugin-executor.ts:156` 的 `execution !== "sandbox"` 分支：停下，没删。**
  - 这条分支决定 `resolveFiles` 是否接上：它把主人文件的宿主绝对路径回给发起请求的插件页面（`POST /api/host/plugin-page-files`）。
  - 给装进来的代码包页面接上，就等于把 Home 路径交给不受信的代码，违反 S-64 RAC-354「插件代码拿不到位置」。
  - 现在没有「只回给外壳、不回给页面 JS」的通用通道，删掉只能靠放宽。
- **`platform-upgrade-stores.ts` 的 `SHELF_PLUGIN_ID`：已删，改为通用登记。**
  - `HostSurface`（`apps/local-host/src/host-surface-list.ts`）新增可选声明 `homeFiles`：平台部件在自己 UUID 文件夹里存的版本化文件。
  - Shelf 在它的登记项里声明 `catalog.json`。
  - `platform-upgrade-stores.ts` 改为从 `HOST_SURFACE_REGISTRATIONS` 读取，路径按 `plugin-files/<manifest.plugin_uuid>/<name>` 生成。
  - 平台代码里不再写 Shelf 的 id。顺序和原来一样，排在 computer records 之后。

### 追加 ②：SkillSelection 去掉 version 和 installation_generation

交给一个子代理做，它的报告要点：
- `SkillSelection` 只剩 `source`、`skill_id`、`install_id`。`install_id` 保留（系统技能包用包 id 占这个位置），所以没和 `SkillRef` 合并。
- 同批改的消费方：开轮核对、冻结的技能、SDK `skillSelectionKey`、观测和评测、DOM 事件、Coding 插件、助理、工作台、自动化建议。已跑 `api:update`。
- 测试的改动明细见子代理清单；它没有动任何 S- 断言。
- 它提出三处要统筹拍板：
  1. 技能「最近用过几次」改为按技能累计，不再按版本：`skill_uses` 删掉了 version 列，直接改基线；
  2. 评测和工作记录分不出同一技能换了版本；
  3. 升级后，升级前点名的引用会直接读到新正文，不再拒为 `not_current`。
- 它报的 test-typecheck 剩余 6 个错（`package_digest` 2+3 个、skill-import 参数 1 个）都在我这边的改动范围，已修。

### 本轮本机验证

**先决步骤**：全量 `pnpm build` 通过；`pnpm api:update` 已重写 6 份快照（plugin、plugin-trust、surface-composition、agent-definitions、observation、evaluation），最后再跑一次，没有新的差异。

**本机通过**
- runtime 和安装：plugin-release-artifact、plugin-private-storage、plugin-lifecycle-states、plugin-upgrades、plugin-runtime-integration、plugin-host-executor、plugin-methods-runtime、plugin-upgrade-steps、plugin-runtime-scope、security-invariants-{plugin-install, install-identity, installation-records, sandbox-owner-files, sandbox-signed-resources, content-package}、blueprint-content-package、installed-plugin-host。
- 技能：skill-catalog-actions、skill-drafts、security-invariants-skill-{authoring, authoring-ownership, import}、kit-catalog、security-invariants-kit-catalog；子代理另跑了技能全套和 assistant-methods、agent-host、prologue。
- 首页和页面：security-invariants-{position-offers, surface-home-consumers, surface-home-signed, source-account, im-discussion-surfaces, plugin-pages, plugin-page-files}。plugin-pages 第一次在机器满载时出过一次 ECONNRESET，单独重跑 42/42 通过。
- 成果库：artifact-english、artifact-browser。
- Home 和 Shelf：home-upgrade、home-upgrade-entries、security-invariants-home-upgrade、security-invariants-home-backup、home-backup-recovery、upgrade-chain、upgrade-chain-registry、shelf-plugin、shelf-owner-files、shelf-settings、shelf-current-format、security-invariants-shelf-sync、home-plugin-{platform, close, unavailable, settings}、clean-home-plugin-stores。

**能跑的部分**：security-invariants-broken-package-uninstall 6/7 通过，剩下的 B47-F3 需要 `MOLIS_WORK_TEST_CHROME`。

**顺手修的老问题**：`tests/home-plugin-settings.test.ts` 是只在 darwin 跑的老用例，夹具还按旧的包目录布局去读 `plugin-packages/<id>/bundle.json`。改为按现行布局直接删 `plugin-packages/<uuid>/`，只动夹具，现在 4/4 通过。

**没跑（缺 `MOLIS_WORK_TEST_CHROME`）**：artifact-walkthrough.e2e、skill-authoring.e2e 和其余 e2e。

### 本轮门禁
- `pnpm boundary:check` 通过（errors: []）。
- test-typecheck 结果 3363，等于合并后的基线 3363，没有减少，所以没跑 `--update`。
