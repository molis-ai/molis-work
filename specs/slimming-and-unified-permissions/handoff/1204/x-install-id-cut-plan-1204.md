# X 线：安装号那刀（外装包只认 plugin_uuid）方案 · 第三版

X 线，12-04。代码对照 `x/113-x2a-extension-host` 5e8b3f21c4（= main 79a26685a3 + X-2a）。零迁移，旧 Home 删掉重建。

版本说明：
- 第一版留底在 X 会话 scratchpad 的 `x-install-id-cut-plan-1204.v1.md`，第二版留底在同处的 `.v2.md`。
- 本版按以下三份改：
  - 统筹 12-04 的 X 线决定 1–6；
  - 安全第二版复看：`x-install-id-cut-plan-security-review-1204.md` 第 238 行起，N1–N4、M3、M4、M7 与 §7 清单；
  - 方向审阅：`direction-review-x-install-id-cut-1204.md`。
- §9 逐条对照这些意见。跨设备（§1.5、§8）在用户弹窗定之前不落。

## 0. 和 C 线 W1-f ② 窗口的关系（统筹已定）

- 落点：这刀是 X 在 C 线 ② 窗口分支 `c/113-w1f-uuid` 上的宿主提交，和合同删 `publisher` / `version` / `install_id` 同一个 PR 落。
- 先后：S「库路径按 UUID、删 store_name」先合，然后开 ② 窗口。
- 和 C 计划的对接：
  - 安装记录键是 `(partition_id, plugin_uuid)`，带行版本 `revision`（规则见 §1.4）。
  - 内存租约 `PluginActivation {partition_id, plugin_uuid, signal}` 取代 `installation_generation`，唯一的存活判断是 `activationLive()`。
- 本刀只在这上面加两件事：「包内容摘要」和「Home 级已接受内容」。不另造代际。

## 1. 终态

### 1.1 身份与内容是两件事

- **身份**只有 `plugin_uuid`。
  - 授权主体是 `plugin:<plugin_uuid>`。
  - 库路径、主人文件键、同步命名空间里的插件分量、判断账、成果主人都只用它。
- **内容**用 `content_digest` 表示：`sha256(pluginPackageSigningBytes(payload))` 的完整 64 位十六进制，存全长。
  - 可以用于 pin 和比较（S-37 来源 pin、发行物登记、Home 已接受内容），只当「是不是同一份」的核对值。
  - 不当身份，不进授权主体字符串。
- 删掉：
  - `installIdentity()`、`definitionKey()`、`packageEditionKey()`；
  - `manifest_digest`，由 `content_digest` 取代；
  - `publisher_signature` 的全部列与参数。

### 1.2 Home 级「已接受的内容」

新表直接进 `home.db`。主人是 plugin-runtime，经 `registerHomeTables` 登记（113.md 第 128 行：本批新表直接进 `home.db`），波 3 不用再搬：

```sql
CREATE TABLE IF NOT EXISTS plugin_accepted_contents (
  plugin_uuid TEXT PRIMARY KEY,
  content_digest TEXT NOT NULL,   -- 64 hex
  bundled INTEGER NOT NULL CHECK (bundled IN (0, 1))
);
```

- **列只留有读者的。**
  - `origin` 和 `accepted_at` 删掉：没有代码读它们来做判断或显示。
  - `bundled` 有两个读者：
    - S6：随应用的 UUID 离开文件夹后仍是保留号（§4 S-75）；
    - 跨设备选 (乙) 时，用它决定「随应用插件只比格式」（§1.5）。
- **每个 UUID 一行，删不掉。** 卸载（留数据或丢数据）、删项目都不删这一行，和授权「卸载不清」同口径。
- **只有三处写这一行**，都和安装记录在同一事务里（见下面的「同一事务」不变量）：
  1. 本人确认安装或替换（`plugin-install-service.ts` 确认处）。
     - 只有这一处能写 `bundled=1`，而且只在预览输入是 `bundled`、宿主从随包文件夹读出字节时才写；预览和确认的输入永远写不出 `bundled=1`。
     - 外来包写 `bundled=0`。
  2. 宿主技能创作路径（`replaceSkillPack`，§9 M2）：写 `bundled=0`，只用于技能保留号。
  3. 启动时安装宿主构建的插件（`owns(definition)`，§1.6 第 1 行）：写 `bundled=0`。这些插件按 `HOST_CODE_OWNERS` 保留，外来包占不了。
- **安装时问不问**，在预览时判一次，确认提交时在同一事务里再判一次（N1）：
  - **问**：这一行存在，但摘要不同。
  - **问**：这一行不存在，但有**跨设备能带进来**的旧痕迹：
    - 经 UnifiedPermissionService 用 `listGrants({ subjectKey: "plugin:<uuid>" })` 精确查到的授权（含同步来的）；
    - 同步进来的这个 UUID 的数据。
  - **不问**：这一行存在且摘要相同；或者全新 UUID、没有上面的痕迹。
  - 找不到可比的摘要就一律问，不会因为没有比较依据而放行。
- **本机来源不再扫。** 本机的安装记录、墓碑、各处 `libraries/<uuid>.db`、Home 连接记录都不扫（方向审阅 3.3），靠不变量「安装和写这一行在同一事务」兜住：
  - 本机不可能出现「有安装痕迹但没有这一行」。
  - 配用例：在写行之前让事务失败，断言记录、包目录、这一行都没有写入。
  - 这是收窄判定来源，不是放宽：找不到依据仍然问。
- **② 窗口里授权精确查，不加过渡查询**（P 线合审，统筹采纳）：
  - P 在同一窗口里先把授权主体原地改成 `plugin:<uuid>`。开发前阶段零迁移，旧开发 Home 里带签名的授权直接不认。
  - X 的痕迹核对只用 `listGrants` 的精确 `subjectKey`（`permissions.ts:188`），不加前缀查，也不给合同加窗口专用的过渡查询。
  - 第三版里「旧授权带签名主体时仍判为有痕迹」这个用例删掉。
- **这是 spec :298 的落点。** spec 原话：「本 Home 已有分库或授权记录、而包内容和上次装的不是同一份时问一句」。
  - 重装同一份：摘要相同，不问。
  - 改了源码再从同一目录装：摘要变了，问。这比 spec 严，安全上没有意见。以后要对同一源码目录免问，「是不是同一目录」必须是 Home 里记下的事实，不能从输入读。
  - 创作台覆盖安装：本人在创作台点安装，走确认（行为即授权）。

### 1.3 一个 UUID 在一个 Home 只有一份内容

- **包仓库是 Home 级的**：`<Home>/plugin-packages/<plugin_uuid>/<content_digest 前 32 位>/`。目录名只是存放位置，从不拿来比较；比较只用记录和 `plugin_accepted_contents` 里的全长摘要。
- **安装记录仍按分区。** 启动任一分区里的这个插件时，记录摘要必须等于 Home 那一行的摘要，否则不激活，标成待替换（不算崩溃）。
- **替换的顺序：**
  1. 本人在问句里同意。问句写明「所有空间里的这个插件都会换成这一份」，并列出会沿用的授权、连接与已做的决定。
  2. 写新包目录。
  3. 在一个事务里：确认时重判询问条件（N1）→ 改 Home 那一行 → 改本分区记录的摘要并把 `revision` 加 1。
  4. 已加载的监督器（Home 和已打开的项目）逐个处理：中止租约 → 改记录摘要并把 `revision` 加 1 → 重启。
  5. 未打开的分区在下次启动时按上面的规则对齐。
  6. 旧包目录在没有任何记录引用后回收。
- **BL-586 的并存语义整条删除。** BL-586 / RAC-395 原来允许「同一 UUID 两个发布者的版本并存」，现在取代它的依据是 spec §3.2 第 3 点（11-29 裁定），统筹已定不再问。PR 正文写「取代 BL-586 的并存语义，依据 §3.2 第 3 点」，BL-same-id-same-range 结清。原用例改写成「替换后各分区都是新内容」。

### 1.4 `revision`（N3）

- **单调，不复用。**
  - `revision` 只由 plugin-runtime 写。
  - 对 `(partition_id, plugin_uuid)` 严格单调：不重置、不复用，跨墓碑也延续。
  - 丢数据卸载如果删记录行，计数也不能从 1 重来，所以计数放在 Home 级，不放在记录行里，避免同一个 `(uuid, revision)` 对应两份内容。
- **什么时候变**：替换内容、重装（含同一份）、卸载后再装、启用、停用都让 `revision` 变，并中止租约。
- **按分区计，跨库的绑定要带 `partition_id`。** 绑定在分区自己库里的可以省掉 `partition_id`；存在 Home 级或跨分区库里的必须带上。

| 绑定 | 在哪个库 | 绑什么 |
| --- | --- | --- |
| 可信决定**待办**（未提交的可信决定请求） | Home | 提交时核 `(partition_id, plugin_uuid, revision)` + `content_digest` |
| 可信决定**已完成的记录**（`decisions.ts:14` `decisionOwnerMatches`、`:141-144` `readProjectReviewDecision` 的过滤） | Home | 只按 `plugin_uuid` 过滤，**不核 `revision`，不按摘要过滤**；`content_digest` 只作出处写在记录里 |
| S-37 pending / held（`connector-mcp-configuration.ts`） | Home 连接库 | `(partition_id, plugin_uuid, revision)` + `content_digest` |
| 待本人决定的审阅命令（`project-review-commands.ts:206-227`） | 项目分区库 | `(plugin_uuid, revision)` + `content_digest` |
| S-50 / S-54 | 各自主人库，跨分区时带 `partition_id` | `(plugin_uuid, revision)` |

- **待办提交时、执行时都核。**（已完成的记录不核，见下）
  - 两处都核 `revision`，不只在创建时记下。`project-review-commands.ts` 今天两处都核 `install_id` 加 `installation_generation`，改后保持两处都核。
  - 同时核 `content_digest`，作纵深防护：`revision` 万一因实现错误没变，摘要还能挡住。
- **已做出的决定 vs 待办**（P 线合审 `p-line-answers-1204.md` 第二节，统筹采纳）：
  - 已完成的本人决定**跟 UUID 走**：按 `plugin_uuid` 过滤，不核 `revision`，不按 `content_digest` 过滤。
    - 启用、停用、重装同一份都不让插件读不到自己的已决记录。
    - 本人在问句里同意过的换内容替换之后，旧决定仍可读。按摘要过滤会让审批看起来像没决定过，是由放变拒，还丢业务事实。
    - 外来包冒用同一 UUID 换内容，先要过「本人同意替换」那一问，不会静默接管。授权主体同样只认 `plugin:<uuid>`。
  - 只有**待办**（S-37 pending/held、待本人决定的审阅命令、未提交的可信决定请求）随 `revision` 作废，并核 `content_digest`。
  - 字段（合同原地改，跑 `pnpm api:update`，不留旧字段、不写兼容读）：
    - `ProjectTrustedDecision.publisher_signature` 原地改成 `content_digest`（出处，不参与过滤）；
    - `ApprovalRuleOwner` 的 `{plugin_id, publisher_signature}` 改成 `{plugin_uuid}`；待办与审阅命令另带 `revision` 与 `content_digest`；
    - `horizontal/permissions` 不依赖 plugin-runtime：`revision` 与摘要由 local-host 从安装记录读出来传入，权限包只比较。
  - 用例：
    - 每类一条「`revision` 变了 → 旧待办被拒」；
    - 一条「重装同一份 → 已决仍有效」；
    - 一条「换内容替换后已决记录仍可读」。

### 1.5 同步

> **v3（12-04）：跨设备已按用户弹窗 105/106 定，现行写法见 `x-install-id-cross-device-v3-1204.md`；下面「统筹倾向 (乙)」一段作废。**

- **本机这一侧**（不依赖跨设备的决定）：
  - `sync-binding.ts` 的 `check()`（P 写同步身份，X 合审）同时核对三件事：
    - 记录 `state === running`；
    - 记录 `content_digest` 等于实例的摘要；
    - 租约存活，且 `revision` 没变。
  - 这三件取代今天的 `pluginManifestDigest` 和签名比较。
- **跨设备**：等用户弹窗定，问之前不落。
  - 可行性另见 `x-install-id-cross-device-feasibility-1204.md`。
  - 统筹倾向 (乙)：选中项换成 `(plugin_id, collection_id, 摘要)`。随应用插件只比格式摘要；外来包与自造包比 H(格式, 内容)。
  - (甲) 是可选的安装时提示。
  - (乙) 落了，`schema_version` 就由格式摘要取代、随本刀删掉；没定之前，`schema_version` 原样留着。

### 1.6 三个安装入口：谁写这一行、谁问（N4）

| 入口 | 什么时候走 | 写不写 `plugin_accepted_contents` | 问不问 |
| --- | --- | --- | --- |
| 启动时安装：`packages/plugin-runtime/src/supervisor.ts:539-543`，经 `startInstallInput`（`supervisor-releases.ts:47-53`） | 启动清单里有、本分区还没有记录的条目 | 只给宿主构建的条目（`owns(definition)`）写 `bundled=0`。别的条目一律不装、不写，标待替换 | 宿主构建的不问（它属于应用本身，靠 `HOST_CODE_OWNERS` 保留）。**别的条目永远不会在这条路上不问而装**：今天非宿主条目会拿到 `defaultGrants`（`supervisor-releases.ts:49`），只有 sandbox 拒（`supervisor.ts:540`）；本刀改成只放行 `owns`，并配用例 |
| 换版：`changeInstalledVersion`（`apps/local-host/src/installed-plugin-version.ts:12`，由 `installed-plugin-lifecycle.ts:337-345` 的 `upgradePackage` 调） | 只在本人预览、确认之后 | 写，等同「换内容」：同一问句，写行，中止租约，`revision` 加 1 | 问（就是预览确认那一次）。② 之后没有版本号可比，`assertUpgradeOf` 和版本比较随 ② 删掉，这条路并进 §1.3 的替换流程 |
| 开发夹具：`apps/local-host/src/plugin-development.ts:73` 调 `runtime.install` | 只在测试和开发里，用自己的状态库（`:72` 用 `options.repository`） | 不写也不读，不经 Home 安装路 | 不适用。配一个用例锁住「夹具不碰 Home 表」，免得以后被接到 Home 上，变成免问入口 |

- S-84 行写一句：「本刀不新增非本人的安装入口」。MCP 和 Agent 装插件仍只能走同一个预览和确认，预览对象只给 `user`。

## 2. 删掉的旧路与改的调用点（按 C 计划的归属表）

| 调用点 | 改成什么 | 主人 |
| --- | --- | --- |
| `plugin-runtime`：`installIdentity`、`definitionKey`、`ReleasePackages.signedBy`、`assertInstallIdentity` 的签名分支 | 删；记录键 `(partition_id, plugin_uuid)` + `revision` | X |
| `apps/local-host/src/bundled-packages.ts:51-70` `releasePackages`（含 :48-49「旧版本放行」、:111 `UNSIGNED` 补全） | 只留「这个 UUID 在随包文件夹里」的判断；签名核对删（§9 M4） | X |
| `plugin-package-store.ts`：目录规则、`repair()`（:223）、`replaceSkillPack`（:54-62） | 见 §9 M2 | X |
| `package-verification.ts:94-116` | 包公钥指纹核对 → 全长 `content_digest` 核对；侧文件 `index.mjs` / `client.mjs` 与 payload 字节相等的核对保留 | X |
| `running-plugin-text.ts:13/:24` | `signature` 参数换成 `content_digest` 参数 | X |
| `supervisor-releases.ts` | `RunningRelease.signature` → `content_digest`；核对 = 记录摘要 + 租约 + `revision`；`startInstallInput` 只放行 `owns`（§1.6） | X |
| `plugin_runtime_release_artifacts` | 主键 `(plugin_uuid, content_digest)` | X |
| `plugin_consents` / `consent-ledger.ts:29,62-63,67,139-140,172` | **(b)：只删签名段**（§8 第 1 项） | X 写、P 合审 |
| `horizontal/permissions` `decisions.ts:14/93/141-144`、`replication.ts:52-53` | 已决记录按 `plugin_uuid` 过滤、`publisher_signature` 原地改 `content_digest`、`ApprovalRuleOwner` 改 `{plugin_uuid}`；待办见 §1.4 | P（X 合审） |
| 授权主体 `plugin:<uuid>@<签名>` → `plugin:<uuid>`（原地改键，零迁移）；`listGrants` 精确查给 X 用 | 同一 ② 窗口里先于 X 落 | P（X 合审） |
| `project-review-commands.ts:155,206-227` | 见 §1.4 | X |
| `connector-mcp-configuration.ts:19,95,100,126-143` | S-37 来源 pin = `plugin_uuid + content_digest`；pending/held 见 §1.4 | X |
| `memory-session-binding.ts`、`local-web-actions.ts`、宿主侧 task-grant 一组 | 去签名，绑 UUID；要持久的绑 `revision` | X |
| workbench `task-grants-page` | 显示去签名 | U |
| `modules/artifacts/src/plugin-operations.ts:55,176-182` | `producer_binding_signature` 删；producer 只盖 UUID，可另记 `content_digest` 作来历，不参与授权 | C |
| `sync-binding.ts:39,43` `check()` | §1.5 本机一侧 | P 写，X 合审 |
| `builtin-sync.ts`、`personal-catalog-sync.ts` | §1.5 本机一侧 | X |
| `server/src/sync/policy.rs:29-53`、`modules/sync-replication` namespace/policy | 等跨设备的决定（§1.5、§8） | S |
| surfaces、person-settings、kit | C 先读一遍，涉及签名的交 X | C → X |
| `skill-authoring.ts:113-121` `assertOwn`、`contracts/services/skills.ts:298` | 见 §9 M3 | X |
| `installed-plugin-lifecycle.ts:224-225`（按 `plugin_id && publisher_signature` 找墓碑） | 按 UUID 找 | X |
| 三元组缓存键：`installed-plugin-common.ts:47`、`installed-plugin-definition.ts:26`、`installed-plugin-host.ts:131/374/405` | `(uuid, content_digest)` | X |
| 技能引用：`skill-catalog-host.ts:92/139`、`skill-workshop.ts:190`、`assistant-send-materials.ts:36` | `{source, plugin_uuid, skill_id}`（跟 ② 合同） | X |
| 成果对照：`artifact-display-words.ts`、`declared-types.ts`、`personal-artifact-sync.ts` | 删签名对照 | X |
| C7 来源账号的钉（#2610 新增）：`integration-registry.ts` `sourceAccount()` 的 `install_id`（`declarer?.install_id ?? builtin?.install_id`）→ `connector-source-pull.ts` → `connector-plugin-requests.ts` `SourceAccountCall.install_id` → `usableConnection` / `pinnedToAnother(…, install_id ?? "")` | 与 S-104 槽路径同一种钉，跟 connector-host 的 `install_id → plugin_uuid` 一起换；身份比较逐处手改，形状不变 | X（N 合审 connector-host 侧） |
| 其余带 `installIdentity` 的文件 | 机械换 UUID | X |

- 机械替换脚本只做换名，**不碰任何身份比较**。身份比较（`===` / `!==` 两边有签名、安装号或摘要的）逐处手改，PR 正文列清单。
- 只为旧语义存在的错误码（如 `plugin.project_database.publisher_mismatch`）和它们的三语词条一并删。

## 3. 和 S 线那刀的先后

S「库路径按 UUID、删 store_name」先合，再到本刀。文件交集是 `installed-plugin-host.ts`、`installed-plugin-libraries.ts`、`installed-database-upgrade.ts`，由后合的一方 merge。

## 4. 带 S- 编号的行：逐条说拒绝还在不在、哪里变了

**结论：**
- 没有一行由「拒」变成「静默放」。
- 由「拒」变「问一次」的都在 spec :298 之内。
- 有两处是如实的「变化」，不写成「在」：
  - S-bundled-packages：签名随包换了签名；
  - 跨设备：等决定。
- 本刀**不改卸载和全新安装清掉什么**。S-45、S-71、S-83 今天的清理原样保留，只把键从 install_id 换成 `plugin_uuid`：
  - 卸载不论留不留数据，都清原始文件登记与按记录绑定；
  - 没有前一条记录的安装，先清残留授权；
  - 目录授权在最后一处连同数据移除时删。

  决定 70「卸载不清授权」的终态归 P 线权限服务那一刀。
- 由「拒」变「问一次」的行：S-84 ①、S-46、S-90、S-17 RAC-411、RAC-389、RAC-1500，以及留数据卸载后仍留着的 S-83 目录授权和 S-104 连接钉。
  - 前提是 §1.2：找不到可比摘要时一律问；问句写明会沿用哪些授权和连接。
  - 每行都补一个「本人说不 → 零写入（记录、包目录、Home 那一行都不变）」的用例。

| 行 | 现在靠什么守 | 换成 | 拒绝还在吗 |
| --- | --- | --- | --- |
| S-75 | 发行物 UUID 只认它的签名 | 发行物 UUID 是保留号：只从随包文件夹装，外来包占用拒 `plugin.id_namespace_conflict`（`plugin-install-service.ts:248-250` 照旧）；`bundled=1` 那一行让它离开文件夹后仍保留（S6） | 在 |
| S-84 ① | 外来包撞已装 UUID 且签名不同 → 拒 | 摘要不同 → 问一次（§1.2），确认时重判（N1），说不 → 零写入；本刀不新增非本人的安装入口 | **变化**：拒变问（spec :298） |
| S-84 ④ | 启动核对包公钥指纹 = 清单签名 | 启动核对：磁盘字节的全长摘要 = 记录摘要 = Home 那一行，不等就不运行。已知局限：核对到 `import()`（`worker-main.ts:53`）之间有 TOCTOU 窗口 | 在 |
| S-90 | 判断账以 install_id 为主人 | 主人是 `plugin_uuid`。留数据卸载不删判断账（照今天），丢数据卸载删。重装同一份能看到留下的判断账；换内容要先过 §1.2 的问句 | 在 |
| S-46 | 账本记签名，同 id 换发布者拒 | S 那刀删账本签名列；同 UUID 换内容由 §1.2 问 | **变化**：拒变问（spec :298） |
| S-76 | 同意主体带 `@签名` | (b)：主体去掉签名段，`kind` 和判断逻辑不改。用例改名为「另一个 UUID 的来源不被默认读取」；「同 UUID 换内容先过问句」由 §1.2 的用例覆盖 | 在（跨分区拒、不同 UUID 拒都在） |
| S-17 RAC-411 | 同 id 不同签名读不到成果 | 不同 UUID 读不到；同 UUID 换内容算同一主人，前提是已过 §1.2 的问句 | 不同 UUID 的拒在；同 UUID **变化**：拒变问 |
| RAC-389 / RAC-1500 | 同 UUID 换签名当成另一个安装 | 同 UUID 换内容走替换问句 | **变化**：拒变问（spec :298） |
| S-100 | producer 盖签名 | producer 只盖 UUID | 在 |
| S-running-plugin-text | 签名、安装号与运行中的激活一致 | 摘要 + 租约 + `revision` 与运行中的激活一致 | 在 |
| S-plugin-data | Home 导出只认 Home 范围的签名 | 只认 UUID 和 S 的账本 | 在 |
| S-37 | 远程 MCP 来源 pin 带签名 | pin = UUID + 全长摘要；pending/held 绑 `(partition_id, plugin_uuid, revision)`，提交和执行时都核（§1.4） | 在 |
| S-50 / S-54 | 绑 install_id | 绑 `(plugin_uuid, revision)`，跨分区时带 `partition_id` | 在 |
| S-reserved-host-prefix | 宿主保留号（`HOST_CODE_OWNERS`）外来包不能占 | 不变；`SKILL_AUTHORED_PLUGIN_UUIDS` 并进同一保留集 | 在（变严） |
| S-bundled-packages | 随包文件夹 + 签名：文件夹里的包换了签名，已装的那份按 `signedBy`（`bundled-packages.ts:51-70`）在安装和每次启动时都过不了 | 随包文件夹 + 摘要。已装的那份按「记录摘要 = Home 那一行 = 磁盘」照常运行；文件夹里的新内容要本人在随包列表里装，走同一问句。**不自动替换**（§9 M4） | **变化**：文件夹里的包换签名后，已装的旧内容由「拒启动」变为「照常运行旧的、等本人换」。能写应用目录的人也能改宿主代码，不构成新攻击面 |
| S-content-package | 内容包签名核对 | 内容包摘要核对 | 在 |
| S-skill-authoring | `assertOwn` 比 Home 发布者键 | 保留号只认宿主创作路径（§9 M3）。用例改写成「外来包占技能保留号被拒」+「非宿主路径写技能包被拒」 | 在 |
| S-skill-catalog | 读正文时精确匹配当前安装、世代、签名、包与技能版本 | 精确匹配当前记录（`plugin_uuid`）、租约与 `revision`、`content_digest`；关闭、停用、卸载、内容损坏仍拒。用例「changed signed bytes refuse Skill reads」改成「changed content refuses Skill reads」 | 在 |
| S-104 | 连接钉在「插件 ID + 验过签名的发布者」的安装上 | 钉在 `plugin_uuid` 上，钉与连接同事务写，写了不能改（照旧）。RAC-2526「另一个安装的槽」改成「另一个 UUID 的槽」。同 UUID 换内容沿用连接，前提是过了 §1.2 的问句（问句列出会沿用的连接） | 不同 UUID 的拒在；同 UUID **变化**：拒变问 |
| S-83 | 目录授权绑插件、安装、项目；签名包最后一处连同数据移除时删 | 绑 `plugin_uuid` 与项目，删除时机不变；留数据卸载后留着的目录授权，同 UUID 换内容要先过 §1.2 的问句 | 删除时机不变；同 UUID **变化**：拒变问 |
| S-45、S-71 | 按 `install_id` 清原始文件登记、按记录绑定；没有前一条记录的安装先清残留 | 键换成 `plugin_uuid`，清理时机与范围不变 | 在 |
| **跨设备同步（新行，M7）** | 命名空间含 `publisher_id`、`publisher_signature`（`server/src/sync/policy.rs:29-53`、`modules/sync-replication/src/namespace.ts:3`）：同 UUID 不同签名在设备间互不灌数据 | 等用户弹窗定（§1.5、§8）。(乙) 是按本机算出的格式摘要或内容摘要分命名空间，强度不低于今天；不做就是放开。**定之前本刀不动命名空间** | 待定；定之前在 |
| S-08、S-15、S-43、S-50、S-94、S-mcp-session-pool、S-task-grant-subjects、S-platform-identities、S-package-install-sheet、S-surface-composition | 正文里用 `plugin_install_id`、`version`、`manifest_digest` 或「本次原安装的确切发行物」 | 读授权与嵌套调用用 `plugin_uuid`；「确切发行物」= `plugin_uuid + content_digest + revision`；S-94 的 `uninstall_target` 去掉 `version` / `manifest_digest`、加 `revision`；`sdk.artifacts.<install>.*` 动态名改 `<plugin_uuid>`（由 C 的合同给形状） | 在 |

- SI 表这些行同批改写；「包内容摘要不当身份、不进授权主体」写进 S-84 ④ 与 S-37 两行。
- 已知限制，写进 SI 表：备份导入与快照恢复会把 Home 那一行连同记录、包目录一起回滚（`installed-plugin-libraries.ts:351`）。这是本人对自己 Home 的操作，恢复后启动核对仍成立。
- PR 正文逐条列出改动的 S- 用例。

## 5. 不在这刀

- 删版本引擎：X-5a，波 3 ④。替换内容后表结构不同时，其他分区启动仍由 UPG-04/09 拒，直到 X-5a。这是已知局限，写进 §1.3 的问句文案。
- 判断规则的动态身份：C 线。
- connector-host、permissions、observation 里的 `install_id`：按 ② 分工，由 N、P、A 线在窗口分支上改。
- `plugin_consents` 整表的删除：「X 线波 3 同意与设置那一刀（P 线写判断）」（§8 第 1 项）。
- 跨设备命名空间：等用户。

规模估计：
- 产品文件约 45 个，测试文件约 95 个。
- 新表一张（`plugin_accepted_contents`，进 `home.db`）。
- 同批改 `skills/molis-plugin-dev`（英文）、SI 表，跑 `pnpm api:update`。

## 6. 统筹定（12-04 第一轮）

- 这刀是 X 在 C 线 ② 窗口分支上的宿主提交，和合同删字段同一个 PR 落。
- `plugin_consents` 去签名列归 X，动到统一权限服务读它的地方请 P 线合审。
- 先后：S「库路径按 UUID」先合，再开 ② 窗口。窗口由 C 线牵头：一个 PR，单独一轮完整测试 + Mac 两片。
- §4 的改写先交安全评审；任一行实际是由拒变放，就停下来报统筹。
- X 线现在不动手：等 S 那刀合入、C 线排窗口、安全评审结论。

## 7. 统筹定（12-04 第二轮）与本版落点

| 统筹的决定 | 本版落点 |
| --- | --- |
| 1. §8(1) 同意账本选 (b)；写明删除刀；S-76 改名 | §2、§4 S-76、§5、§8 第 1 项 |
| 2. §8(3) `revision`：单调、跨墓碑、按分区计、跨库带 `partition_id`、两处核、加 `content_digest`；已做的决定绑内容，待办随 `revision` 作废，与 P 合审 | §1.4 |
| 3. 安全必须改的：N1、N2、N4、M3、M4、M7；② 窗口按 UUID 查痕迹；§4 三处写成变化 | §1.2、§1.6、§4、§9 |
| 4. 方向三条：表进 `home.db`、删没读者的列、痕迹探测收窄 + 同一事务不变量 | §1.2 |
| 5. BL-586 已被取代，不再问 | §1.3 |
| 6. §8(2) 跨设备：不选 (iii)，(甲)(乙) 与 S 核实后再弹窗 | §1.5、§8 第 2 项；可行性笔记 |
| 7.（第三轮，P 合审）可信决定拆两行；已决按 UUID 过滤、摘要只作出处；② 窗口精确查、P 先改键 | §1.2、§1.4、§2、§8 第 3 项 |

## 8. 仍待定 / 已定的

1. **同意账本（已定 (b)）**
   - 本刀只删 `publisher_signature` 列和主体里的 `@<签名>` 段，不改 `kind`，不改判断逻辑。
   - PR 正文和 113.md X 线波 3 那一行写明：`plugin_consents` 整表、`consent-ledger.ts`、`installed-plugin-consent-actions.ts`、`plugin-default-bindings.ts` 里的同意判断，由「X 线波 3 同意与设置那一刀（P 线写判断）」删除。
   - main 上已有登记：`specs/slimming-and-unified-permissions/permission-wiring-and-grant-writers.md:56`。
2. **跨设备（已定，见 `x-install-id-cross-device-v3-1204.md`）**：原文——可行性与白话说明见 `x-install-id-cross-device-feasibility-1204.md`，S 线确认后由统筹弹窗。
3. **P 线合审（已回，统筹采纳三处）**：
   - 「可信决定」拆成待办与已完成两行；
   - 已决记录按 `plugin_uuid` 过滤，摘要只作出处；
   - ② 窗口授权精确查，P 先改键；
   - 都已写进 §1.2、§1.4、§2。

## 9. 逐条对照安全第二版复看与方向审阅

- **N1：确认时重判。** 确认提交时，在写行的同一事务里重新判定询问条件（这一行和摘要、跨设备痕迹）。和预览时不同就拒 `plugin.preview_unknown`，请本人重新预览。配用例：预览时全新 → 另一处先装了别的内容 → 确认被拒、零写入。
- **N2：发行物对齐覆盖非发行物的行。** 不再有启动对齐，所以这个口子不存在（见 M4）。`bundled=1` 只在本人从随包文件夹确认时写。随包装一个已被外来包占用的 UUID 时，摘要不同就问，问句照 §1.3。保留：如果已有行 `bundled=0`，而随包文件夹新带了这个 UUID，预览按命名空间冲突拒，要本人先卸载。配用例。
- **N3**：见 §1.4。
- **N4**：见 §1.6。
- **M2：摘要定义。**
  - 全长 `sha256(pluginPackageSigningBytes(payload))`。
  - 保留两处核对：侧文件与 payload 字节相等，以及 `installed-plugin-page.ts:86-91` 的 `clientSha256` 重算。
  - `repair()`：修复用的包摘要必须等于记录摘要，否则不修，按待替换处理。
  - `replaceSkillPack`：写新的 `<摘要>` 目录，在一个事务里改记录与 Home 那一行，再回收旧目录。只有宿主技能创作路径能调。
- **M3：保留集的例外只从可信调用上下文来。**
  - `SKILL_AUTHORED_PLUGIN_UUIDS` 并进平台保留集（和 `HOST_CODE_OWNERS`、发行物 UUID 同一处判断）。外来包声明它们 → `plugin.id_namespace_conflict`。
  - 「宿主创作路径可以写保留号」这个例外，只认调用上下文里的可信身份（宿主自己的技能创作服务），不从输入里的任何字段读。`assertOwn` 删掉发布者键比较。
  - 配用例：输入里伪造「创作路径」标记仍被拒。
- **M4：「视为已同意（spec）」改为「等同现状」，并给代码位置。**
  - 代码事实：随包插件今天是「随发行带着、不自动装」的（`plugin-install-service.ts:86`「packages it ships uninstalled」，`:91-92` 由本人经 `plugins.bundled.list@1` → 预览 `bundled` 安装）。启动时没有任何路径自动装或替换它们：`home-plugins.ts:225` 只把文件夹当 `releaseIds` 做核对，`readBundledPackages` 只由安装服务读（`:199,221`）。
  - 所以等同现状的做法是**不自动替换**：
    - 应用更新后，已装的旧内容照常运行，因为记录摘要 = Home 那一行 = 磁盘；
    - 随包列表里出现新内容，本人点安装时走 §1.2 的问句，问句就是这张安装单；
    - 这和今天「装随包的新版本要本人在安装单上确认」一致。
  - 第二版「启动时从文件夹替换、不问」比现状多出一条免问路，本版删掉。N2 和「自动替换留工作记录」都随之不需要。
  - 只对纯内容包成立：`readBundledPackages` 今天就只认 `kind: "content"`（`bundled-packages.ts:139`）。以后有带代码的随包插件，走宿主构建的 `HOST_CODE_OWNERS`。
  - 删 `bundled-packages.ts:48-49`「旧版本放行」和 `:111` `UNSIGNED` 占位：② 之后没有版本、没有发布者字段，补全是确定的。
- **M7**：§4 补了跨设备一行。S-bundled-packages 与 S-84 ① 等写成变化，不写「在」。
- **S6**：`bundled=1` 的行让发行物 UUID 离开文件夹后仍是保留号。
- **方向审阅 1–3**：§8 第 1 项；§1.5；§1.2（`home.db`、删列、收窄 + 同一事务不变量）。

## 10. 随下一个 X 线 PR 带上的 #2574 后续（统筹 12-04 评审，不挡）

- **S1**：补一个用例「代码包经桥写入，概览提交前标脏」，走 `writeNow` 的单元测试，或放进 Mac 的代码包用例里。
- **S2**：ASC-71「窗口太小」那段补两条断言：`pressAccount()` 返回 false；状态行里没有「刚移动过」。
- **S3**：统筹已转 S 线。

S1、S2 带进 X 线下一个 PR，不单开 PR。如果到波 3 出口前 X 线没有别的 PR，就并进安装号那刀。
