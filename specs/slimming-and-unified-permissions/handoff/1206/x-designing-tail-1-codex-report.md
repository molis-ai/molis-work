# X 线插件去签名尾批 1 · Codex

**普通插件包已按 UUID 安装和替换。构建、包边界和核心安装回归通过，完整门禁和真实宿主验收仍有缺口。** 基线为 `a622841502`（父提交 `b9062096b6`）。安装包、留存文件、随应用包和运行记录已改按插件 UUID 与内容摘要工作。改动留在指定工作树。

## 五项交付

1. 包解析保留相对路径、入口、清单副本、语言包与声明资源的检查。删除 `verifyPluginPackageSignature`、`verifyPluginPackage`、`signPluginPackage`、`pluginPackageSigningBytes`、`pluginPublisherIdentity` 以及 `PluginPackageSigner`。CLI 的密钥、签发、验签命令和本 Home 签包动作退役。构建与 CLI 直接写普通包，回放继续执行原安装、调用、升级及重启链路。
2. 安装行以 UUID 为主键。`plugin-packages/<uuid>/<digest>/` 暂存替换内容，安装行选取可以激活的字节。修复核对整包摘要。分区库台账、导出、同步集合、连接绑定、默认端口连线和舞台的安装引用移除发布者键。舞台把内容摘要带入请求复核。Manifest 的作者文字只供显示，普通包可不写版本文字。开发库直接改建表定义。
3. 删除 `plugin.publisher_revoked`、`plugin.publisher_untrusted`、`plugin.signature_invalid`、`plugin.signer_mismatch` 和相关安装页、设置页的三语提示。
4. 将签名夹具改为普通包，测试同 UUID 同内容免确认、同清单不同代码须确认、作者和版本文字不限制替换、目录越界、包内资源与留存代码的完整性。下文逐条列出 S- 文件中的断言差异。
5. 调用方说明已写入 `docs/system/CONTRACT-CHANGES.md`。`pnpm api:update` 在隔离副本运行，生成九份快照差异，见同目录 `x-designing-tail-1-api.patch`。仓库内受保护的快照未写入。共享笔记里的补丁已用 `git apply --check` 校验。

删除的源文件包括 `apps/local-host/src/installed-plugin-publisher.ts`、`apps/local-host/src/package-upgrade.ts`、`tooling/plugin-cli/src/package-signing.ts`。回放辅助模块 `scripts/replay-plugins/signed-session.mjs` 改为 `package-session.mjs`。测试密钥夹具 `tests/fixtures/plugin-publisher.ts` 由普通作者夹具 `package-author.ts` 取代。原 `tests/fixtures/signed-package-host.ts` 改名为 `installed-package-host.ts`，仍使用生产宿主的生命周期。清单列出的 `signed-role-installations.ts` 在起点已退役，现行实现位于 `apps/local-host/src/plugin-role-offers.ts`。

其余退役导出包括 CLI 的 `keyFileSigner`、`readPublisherIdentity`、`signPluginPackageFile`、`verifyPluginPackageFile`、`packBundledDraft`，宿主的 `localPublisherKeyId`、`readSealedLocalPublisherKeyId`、`studioPublisherIdentity` 以及以软件包显示版本拒绝普通替换的 `assertUpgradeOf`、`upgradeRefusal`。合同退役 `LocalPackageSignInput`、`LocalPackageSignResult`、`localPackageSignAction`、`PluginTrust`、`PluginTrustLevel` 和 `PluginPublisherPin`。普通包摘要由 `pluginPackageDigest` 计算。

同一份代码包可以带相同的 Manifest 和不同的入口字节。设置、舞台、启用、修复和卸载的引用都核对实际包摘要。安装管理的同内容导入复用既有安装；从本人的项目设置选择已装包可登记当前项目。CLI 仅预览时也会报告当前项目已有的相同内容，并省去再次确认提示。插件页面发起的请求如要首次加入另一个分区，仍经过外壳的本人入口。


## 由拒变放

- 完整但未签名的外来代码包与内容包现在可预览，权限、调用人、路径和资源仍按原入口检查。依据为决定 70 的运行期与安装期零验签。
- CLI 和发版打包过去要求发布者密钥，本机技能导入过去要先创建或取得 Home 密钥。现在可直接组包并交给安装预览。依据为同一无签名包合同。
- 同一 UUID 的不同作者过去被拒，现在显示新作者和内容，经本人确认可替换。显示名称相同的不同 UUID 仍分别登记。
- 安装相同字节过去可能因版本未提高或已有安装被拒，现在返回已安装并保留原状态。摘要覆盖代码和资源，同版本文字或同 Manifest 的不同字节仍需确认。
- 对一般包，较低显示版本、相同显示版本及未声明旧包版本兼容关系，不再单独阻止本人确认内容替换。真实数据结构、权限、执行隔离和拒绝撤权后的写入仍然适用。
- 相同 UUID 的安装改作者后可继续使用其分区库、连接与默认连线。另一 UUID、另一账号或不匹配的数据结构仍需拒绝。依据为每份业务事实和安装仅有一个 UUID 主人。
- 本应用随带的普通包可以凭清单 UUID 和包内容进入预览。已经确认的替换或上一份仍在使用的包按本地安装摘要启动，作者文字改变不触发吊销。

- 同一 UUID 的普通包过去可因修改显示作者导致默认连线和授权对不上。现按源 UUID 和端口查本人对声明的同意。撤回同意仍会使默认连线失效。
- 同步和导出不再要求接收端复现发布者字段，按 UUID、集合、数据结构版本读取。跨账号、跨空间的校验继续生效。
- 新的包预览允许曾被已删除的四类签名或发布者错误拦住的内容；无效的路径、清单、资源或权限分别走各自的错误路径。无效包、取消、丢失授权和过期确认继续拒绝写入。

- OAuth 授权回调、设备授权和已建连接过去还要匹配作者标签，标签改变会中断使用。现在绑定声明插件 UUID 和端点指纹，进行中的授权另核安装与方法。禁用、换 UUID、换端点和撤权继续拒绝。
- 设备上的数据库恢复过去核对 Manifest 作者文字，现在依据同一分区、真实宿主执行记录和插件 UUID 找回既有库。

## 检查与测试

Node 24.15.0、pnpm 11.9.0。工作区源文件与产品构建均在指定工作树验证。

| 检查 | 最后结果 |
| --- | --- |
| `node scripts/machine-slot.mjs run build --label codex-tail -- pnpm build` | 通过。含 SDK、Runtime、工作台、Host、CLI 和随应用包生成。 |
| `pnpm boundary:check`、`git diff --check` | 通过。 |
| `node scripts/machine-slot.mjs run health --label codex-tail -- pnpm health:check` | 仓库内未通过。唯一剩余项为九份受保护的公开 API 快照差异。安全条目与用例引用检查通过。 |
| `pnpm api:update` | 在独立临时副本运行，来源指向本工作树，快照实际写入临时副本。生成 9 份差异，交付 `x-designing-tail-1-api.patch`。 |
| `pnpm typecheck:tests:check` | 未通过。18 个文件的错误数下降，禁改 VCS 测试一处从 0 变 1。这些发生变化的文件合计 73 → 52，总量净减 21。门禁同时要求把下降写入受保护的 `tooling/gates/test-typecheck-baseline.json`。 |
| `node scripts/machine-slot.mjs run test --label codex-tail -- node scripts/run-tests.mjs tests/plugin-package.test.ts` | 公共启动器准备阶段监听 127.0.0.1 返回 EPERM，未进入正文。 |
| `node scripts/gates/native-checks.mjs rust` | Rust 格式和受影响的服务端 wasm32 clippy 通过，后者也单独重跑。桌面原生作业 119 通过、15 失败，工作台沙箱中系统剪贴板返回空、受保护的本机操作返回 PermissionDenied。 |
| 回放 `tests/replay-plugins.test.ts` | 目录与打包样例、失败样例的回放自检通过。实际包的 CLI、常驻宿主重启两项在回环监听处失败。 |

直接单文件回归仍经同一重任务槽。每次执行 `node --import tsx --test --test-force-exit --test-concurrency=1 <文件>`。最近逐文件运行共 42 个，Node 报告 392 通过、62 失败。测试进程原生中止时只统计它实际报告的内容。

| 测试文件 | 通过 | 失败 | 运行结果 |
| --- | ---: | ---: | --- |
| `tests/blueprint-content-package.test.ts` | 5 | 0 | 通过 |
| `tests/design-accessibility-pack.test.ts` | 3 | 0 | 通过 |
| `tests/github-oauth.test.ts` | 24 | 1 | 本机监听被拒 |
| `tests/installed-plugin-libraries.test.ts` | 8 | 0 | 通过 |
| `tests/integration-registry.test.ts` | 33 | 0 | 通过 |
| `tests/kit-catalog.test.ts` | 2 | 6 | 本机监听被拒 |
| `tests/plugin-authoring.test.ts` | 6 | 0 | 通过 |
| `tests/plugin-data-export.test.ts` | 0 | 1 | Node 24.15.0 在 InternalCallbackScope 触发原生断言并中止 |
| `tests/plugin-default-bindings.test.ts` | 4 | 0 | 通过 |
| `tests/plugin-install-owners.test.ts` | 7 | 0 | 通过 |
| `tests/plugin-package.test.ts` | 2 | 0 | 通过 |
| `tests/plugin-project-database-ledger.test.ts` | 10 | 0 | 通过 |
| `tests/plugin-release-artifact.test.ts` | 25 | 0 | 通过 |
| `tests/plugin-sync-authority-lifetime.test.ts` | 11 | 0 | 通过 |
| `tests/plugin-sync-foundation.test.ts` | 12 | 0 | 通过 |
| `tests/plugin-sync-service.test.ts` | 5 | 0 | 通过 |
| `tests/project-database-baseline.test.ts` | 12 | 1 | 本机监听被拒 |
| `tests/replay-plugins.test.ts` | 2 | 2 | 本机监听被拒 |
| `tests/runtime-sync-reference.test.ts` | 3 | 0 | 通过 |
| `tests/scene-default-rule-same-scope.test.ts` | 1 | 0 | 通过 |
| `tests/security-invariants-bundled-packages.test.ts` | 8 | 0 | 通过 |
| `tests/security-invariants-connection-services.test.ts` | 2 | 6 | 本机监听被拒 |
| `tests/security-invariants-connector-oauth-callback.test.ts` | 10 | 1 | Node 24.15.0 在 InternalCallbackScope 触发原生断言并中止 |
| `tests/security-invariants-consent-revoke.test.ts` | 6 | 0 | 通过 |
| `tests/security-invariants-content-package.test.ts` | 9 | 1 | 本机监听被拒 |
| `tests/security-invariants-default-consent.test.ts` | 8 | 0 | 通过 |
| `tests/security-invariants-in-process.test.ts` | 10 | 0 | 通过 |
| `tests/security-invariants-install-identity.test.ts` | 10 | 0 | 通过 |
| `tests/security-invariants-oauth-shared-refresh.test.ts` | 64 | 1 | Node 24.15.0 在 InternalCallbackScope 触发原生断言并中止 |
| `tests/security-invariants-package-install-sheet.test.ts` | 0 | 1 | Node 24.15.0 在 InternalCallbackScope 触发原生断言并中止 |
| `tests/security-invariants-plugin-install.test.ts` | 29 | 2 | macOS 嵌套沙箱启动被拒 |
| `tests/security-invariants-plugin-install-cli.test.ts` | 1 | 5 | 本机监听被拒 |
| `tests/security-invariants-runtime-sync.test.ts` | 12 | 0 | 通过 |
| `tests/security-invariants-sandbox-agent-bodies.test.ts` | 12 | 0 | 通过 |
| `tests/security-invariants-sandbox-owner-files.test.ts` | 1 | 23 | macOS 嵌套沙箱启动被拒 |
| `tests/security-invariants-skill-authoring.test.ts` | 0 | 6 | 本机监听被拒 |
| `tests/security-invariants-skill-authoring-ownership.test.ts` | 5 | 0 | 通过 |
| `tests/security-invariants-skill-import.test.ts` | 10 | 2 | 本机监听被拒；macOS 嵌套沙箱启动被拒 |
| `tests/security-invariants-surface-installation.test.ts` | 0 | 1 | Node 24.15.0 在 InternalCallbackScope 触发原生断言并中止 |
| `tests/sync-selection-dependencies.test.ts` | 2 | 0 | 通过 |
| `apps/sync-worker/test.mjs` | 0 | 1 | 本机监听被拒 |
| `tests/ui-text-locale-files.test.ts` | 18 | 1 | Node 24.15.0 在 InternalCallbackScope 触发原生断言并中止 |

- 单独运行该文件的舞台安装身份与授权重验用例，security-invariants-surface-installation 为 2 通过、0 失败。此处未重复计入上表。
- 单独运行该文件的包内语言文件与权限文案用例，ui-text-locale-files 为 2 通过、0 失败。此处未重复计入上表。

插件发布配置另运行 `tests/release-profile.test.mjs` 的随应用内容包构建和 F-btd-01/F-btd-07，2 通过。测试验证真实包的 UUID、CI 原有配置输出以及工作流的 Rust 工具链版本。

跨 UUID 的 OAuth 刷新用例单独复跑，真实更换登记的插件并保留完全相同的方法，已确认旧请求丢弃返回的令牌；1 通过。

### 对照验收

- UUID-01 在 CLI、语言资源、无版本包和无副作用的安装预览用例验证。越界、无效 Base64、缺少入口、声明资源不一致仍会被拒绝。
- UUID-02 用安装服务、临时 Home 真实文件与独立确认检验同包复用、同清单换代码、未确认内容保留隔离、过期或竞争预览拒绝、激活异常后的包回读和原包修复。随应用内容包安装、替换及重启通过。需要 macOS ExtensionHost 的代码启动与真实 HTTP/浏览器未完整验收。
- UUID-03 在真实 SQLite 开库、库结构审查、跨 UUID 文件与绑定、同步 namespace、撤回同意的用例验证。分区设置的旧页面已接入整包摘要，完整界面交互受当前环境限制。
- UUID-04 已按起点差异清理相关导出和生产词条、生成快照、列出 S- 断言；合入受保护快照、VCS 联合消除类型错误及宿主环境复验仍待完成。

本轮用本机缓存补齐 Miniflare，实际构建了 Rust WASM 和 Worker 的 JS，然后 D1 双设备用例在启动 Miniflare 时因监听 127.0.0.1 返回 EPERM。

## 待合并与需要统筹判断的边界

1. 唯一公开 API 快照目录和测试类型基线都在本轮禁止修改的 `tooling/gates/`。九份 API 差异已单独生成，工作树未提交、未推送，也未改 CI。VCS 负责人需要在 `tests/security-invariants-git-plugin-command-scope.test.ts:131` 去掉旧 `publisher.signature` 夹具字段，然后再核对该人负责的拒绝断言。
2. 用户预留的 `SkillPackTrust`、`SkillRef.plugin_version`、`SkillRef.publisher_signature` 与 `OfferedRoleView.version` 合同仍在。技能目录使用本机安装入口记录投影已有来源分类。本人技能编辑器仍不能改从插件设置安装的同 UUID 分发包，安装设置可按普通替换流程处理它。
3. 本轮的同 UUID 替换覆盖外来包、创作台包、本机技能包和应用附带的分发包。宿主进程内原生定义的受保护 UUID 和 `system.*` 仍由 `assertIdUnowned` 拦截。应用随带的普通包首次安装仍核对应用目录中的 UUID 与摘要。若决定 70 的“已装 UUID”也要求普通包覆盖宿主进程内原生插件，这部分仍需定下原生入口的让位方式，保留进程、凭据和授权隔离。源码目录的 `--allow-unsigned-development` 是明确运行本地源码的授权选项，其路径不使用密钥和验签。
4. 旧开发 Home 沿用项目既定的干净重建规则。已有包损坏时走原包摘要修复或现有卸载恢复入口；缺少可读的旧包时，普通更新预览不能据此展示原包差异。未验证进程被外力中止恰好发生在两份内容目录切换之间时的孤立目录清理。历史合同和回顾引用旧行为时按历史阅读。

5. 现有 `.github/workflows/release-macos.yml:82` 仍取发布者密钥，`:89` 在密钥为空时退出。该 CI 文件受本轮禁改范围保护。保留原发布配置中的密钥引用名及 profile 的 CI 输出，运行期、安装和打包工具均不读该密钥。发布流水线在该 Secret 未配置时仍会中止。应用公证与系统代码签名属于另一套机制。

## S- 断言改动

基准行号来自 `a622841502`，现行行号来自工作区。每条列出原断言与现行断言；仅改了测试准备而断言表达式相同的文件不重复列出。 共涉及 269 条原断言、182 条现行断言。

### tests/security-invariants-broken-package-uninstall.test.ts

- 原 tests/security-invariants-broken-package-uninstall.test.ts:196 → 现 tests/security-invariants-broken-package-uninstall.test.ts:196。`` assert.rejects(r.install(signedPackage(publisher, withOwnerFiles)), (error: Failure) => error.code === "plugin.uninstall_cleanup_pending", "nor a reinstall") `` → `` assert.rejects(r.install(codeBundle(publisher, withOwnerFiles)), (error: Failure) => error.code === "plugin.uninstall_cleanup_pending", "nor a reinstall") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-broken-package-uninstall.test.ts:197 → 现 tests/security-invariants-broken-package-uninstall.test.ts:197。`` assert.rejects(r.install(signedPackage(publisher, withOwnerFiles, { version: "1.1.0" })), (error: Failure) => error.code === "plugin.uninstall_cleanup_pending", "nor an upgrade") `` → `` assert.rejects(r.install(codeBundle(publisher, withOwnerFiles, { version: "1.1.0" })), (error: Failure) => error.code === "plugin.uninstall_cleanup_pending", "nor an upgrade") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-broken-package-uninstall.test.ts:237 → 现 tests/security-invariants-broken-package-uninstall.test.ts:237。`` assert.rejects(r.install(signedPackage(publisher)), (error: Failure) => error.code === "plugin.uninstall_cleanup_pending", "a reinstall is refused") `` → `` assert.rejects(r.install(codeBundle(publisher)), (error: Failure) => error.code === "plugin.uninstall_cleanup_pending", "a reinstall is refused") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-broken-package-uninstall.test.ts:238 → 现 tests/security-invariants-broken-package-uninstall.test.ts:238。`` assert.rejects(r.install(signedPackage(publisher, undefined, { version: "1.1.0" })), (error: Failure) => error.code === "plugin.uninstall_cleanup_pending", "and an upgrade") `` → `` assert.rejects(r.install(codeBundle(publisher, undefined, { version: "1.1.0" })), (error: Failure) => error.code === "plugin.uninstall_cleanup_pending", "and an upgrade") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-broken-package-uninstall.test.ts:293 → 现 tests/security-invariants-broken-package-uninstall.test.ts:293。`` assert.rejects(repair({ bundle: other }), failsWith("plugin.signer_mismatch")) `` → `` assert.rejects(repair({ bundle: other }), failsWith("plugin.package_invalid")) ``。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。

### tests/security-invariants-bundled-packages.test.ts

- 原 tests/security-invariants-bundled-packages.test.ts:72 → 现 tests/security-invariants-bundled-packages.test.ts:71。`` assert.deepEqual(list.plugins.map(item => [item.plugin_id, item.version, item.name, item.runtime_scope, item.publisher.publisher_id, item.publisher.key_id]), [[PLUGIN_ID, "1.0.0", "设计与无障碍", "project", "molis-work", b.publisher.identity]], "a signed package is installed in a partition (batch 109-3)") `` → `` assert.deepEqual(list.plugins.map(item => [item.plugin_id, item.version, item.name, item.runtime_scope, item.publisher.publisher_id]), [[PLUGIN_ID, "1.0.0", "设计与无障碍", "project", "molis-work"]], "the package is installed in a partition (batch 109-3)") ``。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-bundled-packages.test.ts:82 → 现 tests/security-invariants-bundled-packages.test.ts:81。`` assert.deepEqual([preview.runtime_scope, preview.publisher.publisher_id], ["project", "molis-work"], "previewed as any signed package") `` → `` assert.deepEqual([preview.runtime_scope, preview.publisher.publisher_id], ["project", "molis-work"], "previewed as any other package") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-bundled-packages.test.ts:91 → 现 tests/security-invariants-bundled-packages.test.ts:90。`` assert.deepEqual(await s.install.confirm({ preview_id: preview.preview_id, consent: true }, who), { plugin_id: PLUGIN_ID, version: "1.0.0", publisher_key_id: b.publisher.identity }) `` → `` assert.deepEqual(await s.install.confirm({ preview_id: preview.preview_id, consent: true }, who), { plugin_id: PLUGIN_ID, version: "1.0.0" }) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-bundled-packages.test.ts:103 → 删除。`` assert.deepEqual(list.plugins, []) `` → —。随应用目录中通过结构和资源校验的包可以列出，同一 UUID 内容改变需重新预览。删除的发布者和密钥用例不再代表包损坏。
- 原 tests/security-invariants-bundled-packages.test.ts:104 → 删除。`` assert.deepEqual(list.refused.map(item => [item.file, item.code]), [[`${PLUGIN_ID}.json`, "plugin.signature_invalid"]]) `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-bundled-packages.test.ts:105 → 现 tests/security-invariants-bundled-packages.test.ts:105。`` assert.rejects(s.install.preview({ bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }, who), refused("plugin.signature_invalid")) `` → `` assert.rejects(s.install.preview({ bundled: previous }, who), refused("plugin.definition_missing")) ``。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:103。— → `` assert.equal(list.plugins[0]!.plugin_id, previous.plugin_id) ``。随应用目录中通过结构和资源校验的包可以列出，同一 UUID 内容改变需重新预览。删除的发布者和密钥用例不再代表包损坏。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:104。— → `` assert.notEqual(list.plugins[0]!.package_digest, previous.package_digest) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-bundled-packages.test.ts:125 → 删除。`` assert.deepEqual(list.plugins.map(item => item.plugin_id), [PLUGIN_ID], "the good one is still listed") `` → —。随应用目录中通过结构和资源校验的包可以列出，同一 UUID 内容改变需重新预览。删除的发布者和密钥用例不再代表包损坏。
- 原 tests/security-invariants-bundled-packages.test.ts:126 → 删除。`` assert.deepEqual(Object.fromEntries(list.refused.map(item => [item.file, item.code])), { "ff809ece-496a-460a-bd78-8520e0fd2b05.json": "plugin.package_invalid", "8ac99420-3784-42f9-a28d-0a040ed89686": "plugin.package_invalid", "4d5587e9-8f38-4cfb-bfa1-3115dbacea8c.json": "plugin.signature_invalid", [`${app.payload.manifest.plugin_uuid}.json`]: "plugin.declaration_invalid", "nested.json": "plugin.package_invalid", "notes.txt": "plugin.package_invalid", }) `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-bundled-packages.test.ts:136 → 删除。`` assert.rejects(s.install.preview({ bundled: { plugin_id, version: "1.0.0" } }, who), refused(code), plugin_id) `` → —。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-bundled-packages.test.ts:138 → 删除。`` assert.rejects(s.install.preview({ bundled: { plugin_id: PLUGIN_ID, version: "0.9.0" } }, who), refused("plugin.definition_missing"), "only the version the person saw") `` → —。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:125。— → `` assert.deepEqual(list.plugins.map(item => item.plugin_id).sort(), ["4d5587e9-8f38-4cfb-bfa1-3115dbacea8c", PLUGIN_ID].sort(), "both ordinary content packages are listed") ``。随应用目录中通过结构和资源校验的包可以列出，同一 UUID 内容改变需重新预览。删除的发布者和密钥用例不再代表包损坏。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:126。— → `` assert.deepEqual(Object.fromEntries(list.refused.map(item => [item.file, item.code])), { "ff809ece-496a-460a-bd78-8520e0fd2b05.json": "plugin.package_invalid", "8ac99420-3784-42f9-a28d-0a040ed89686": "plugin.package_invalid", [`${app.payload.manifest.plugin_uuid}.json`]: "plugin.declaration_invalid", "nested.json": "plugin.package_invalid", "notes.txt": "plugin.package_invalid", }) ``。保留字节、清单、路径及存储边界，在无签名包上检查。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:135。— → `` assert.rejects(s.install.preview({ bundled: { plugin_id, package_digest: "0".repeat(64) } }, who), refused(code), plugin_id) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:137。— → `` assert.rejects(s.install.preview({ bundled: { plugin_id: PLUGIN_ID, package_digest: "0".repeat(64) } }, who), refused("plugin.definition_missing"), "only the content the person saw") ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-bundled-packages.test.ts:142 → 删除。`` assert.rejects(none.install.preview({ bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }, who), refused("plugin.definition_missing")) `` → —。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-bundled-packages.test.ts:150 → 删除。`` assert.rejects(packBundledContent(PACK, target, undefined), (error: unknown) => error instanceof ActionError && error.code === "plugin.publisher_key_missing" && /26-9/u.test(error.message)) `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 原 tests/security-invariants-bundled-packages.test.ts:151 → 删除。`` assert.equal(existsSync(target), false, "no folder, no file") `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 原 tests/security-invariants-bundled-packages.test.ts:153 → 删除。`` assert.equal(await runPluginCli(["pack-bundled", PACK, target], output), 1, lines.join("")) `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 原 tests/security-invariants-bundled-packages.test.ts:154 → 删除。`` assert.equal(JSON.parse(lines.at(-1)!).code, "plugin.publisher_key_missing") `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 原 tests/security-invariants-bundled-packages.test.ts:155 → 删除。`` assert.equal(existsSync(target), false, "the command writes nothing either") `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:141。— → `` assert.rejects(none.install.preview({ bundled: { plugin_id: PLUGIN_ID, package_digest: list.plugins.find(row => row.plugin_id === PLUGIN_ID)!.package_digest } }, who), refused("plugin.definition_missing")) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:150。— → `` assert.equal(await runPluginCli(["pack-bundled", PACK, target], output), 0, lines.join("")) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:152。— → `` assert.equal(pkg.payload.manifest.plugin_uuid, PLUGIN_ID) ``。保留字节、清单、路径及存储边界，在无签名包上检查。
- 原 tests/security-invariants-bundled-packages.test.ts:215 → 删除。`` assert.deepEqual([after.plugins, after.refused.map(item => item.code)], [[], ["plugin.signature_invalid"]]) `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-bundled-packages.test.ts:216 → 删除。`` assert.rejects(client.invoke(person, ref(pluginInstallActions.preview), { bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }), /Plugin 内容或签名已改变/u) `` → —。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-bundled-packages.test.ts:217 → 现 tests/security-invariants-bundled-packages.test.ts:216。`` assert.rejects(client.invoke(person, ref(pluginInstallActions.preview), { bundle: {}, bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }), { code: "actions.input_invalid" }, "one package at a time") `` → `` assert.rejects(client.invoke(person, ref(pluginInstallActions.preview), { bundle: {}, bundled: { plugin_id: PLUGIN_ID, package_digest: list.plugins.find(row => row.plugin_id === PLUGIN_ID)!.package_digest } }), { code: "actions.input_invalid" }, "one package at a time") ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:213。— → `` assert.equal(after.plugins[0]?.plugin_id, PLUGIN_ID) ``。随应用目录中通过结构和资源校验的包可以列出，同一 UUID 内容改变需重新预览。删除的发布者和密钥用例不再代表包损坏。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:214。— → `` assert.notEqual(after.plugins[0]?.package_digest, list.plugins[0]?.package_digest) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:215。— → `` assert.rejects(client.invoke(person, ref(pluginInstallActions.preview), { bundled: { plugin_id: PLUGIN_ID, package_digest: list.plugins.find(row => row.plugin_id === PLUGIN_ID)!.package_digest } }), { code: "plugin.definition_missing" }) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-bundled-packages.test.ts:265 → 删除。`` assert.deepEqual([receipt.version, receipt.publisher_key_id], [version, publisher.identity]) `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:265。— → `` assert.equal(receipt.version, version) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-bundled-packages.test.ts:279 → 删除。`` assert.ok((await skills()).every(row => !row.availability.available), scope) `` → —。将原拒绝或零写入检查接到现行预览、确认或作用域入口。
- 原 tests/security-invariants-bundled-packages.test.ts:281 → 删除。`` assert.equal(rejected.results.length, 1) `` → —。随应用目录中通过结构和资源校验的包可以列出，同一 UUID 内容改变需重新预览。删除的发布者和密钥用例不再代表包损坏。
- 原 tests/security-invariants-bundled-packages.test.ts:282 → 删除。`` assert.equal(rejected.results[0]?.ok, false, "the prior signer's Skill is unavailable after restart") `` → —。随应用目录中通过结构和资源校验的包可以列出，同一 UUID 内容改变需重新预览。删除的发布者和密钥用例不再代表包损坏。
- 原 tests/security-invariants-bundled-packages.test.ts:306 → 删除。`` assert.deepEqual(before.plugins.map(item => [item.plugin_id, item.signed_here, item.publisher.key_id]), [[PLUGIN_ID, true, ""]], "listed as this Home's to sign; the Home has no identity yet") `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 原 tests/security-invariants-bundled-packages.test.ts:307 → 删除。`` assert.equal(existsSync(join(home, "config", "plugin-publisher.json")), false, "listing makes no identity") `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 原 tests/security-invariants-bundled-packages.test.ts:308 → 删除。`` assert.deepEqual(ours(), [], "and registers nothing") `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 原 tests/security-invariants-bundled-packages.test.ts:309 → 删除。`` assert.rejects(client.invoke({ ...person, audience: "agent" }, ref(pluginInstallActions.preview), { bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }), { code: "actions.forbidden" }, "an Agent cannot have it signed") `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 原 tests/security-invariants-bundled-packages.test.ts:312 → 删除。`` assert.deepEqual(ours(), [], "signing for the preview installs nothing") `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 原 tests/security-invariants-bundled-packages.test.ts:313 → 删除。`` assert.equal(preview.publisher.local, true, "the sheet says this computer made it") `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 原 tests/security-invariants-bundled-packages.test.ts:315 → 删除。`` assert.deepEqual(ours(), SKILLS, "installed by the person's confirmation: its Skills are registered from the package this Home signed") `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 原 tests/security-invariants-bundled-packages.test.ts:317 → 删除。`` assert.deepEqual(after.plugins.map(item => item.publisher.key_id), [preview.publisher.key_id], "and the list names the identity it was signed with") `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 原 tests/security-invariants-bundled-packages.test.ts:322 → 删除。`` assert.deepEqual([(await list()).plugins, (await list()).refused.map(item => item.file)], [[], [`${PLUGIN_ID}.draft.json`]]) `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 原 tests/security-invariants-bundled-packages.test.ts:323 → 删除。`` assert.rejects(client.invoke(person, ref(pluginInstallActions.preview), { bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }), /发布者由签名方填写/u) `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 原 tests/security-invariants-bundled-packages.test.ts:329 → 删除。`` assert.rejects(client.invoke(person, ref(pluginInstallActions.preview), { bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }), { code: "plugin.package_invalid" }, "P-13: a damaged signed release cannot authorize the draft under the Home signer") `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 原 tests/security-invariants-bundled-packages.test.ts:333 → 删除。`` assert.deepEqual([both.plugins.map(item => item.signed_here), both.refused.map(item => item.file)], [[undefined], [`${PLUGIN_ID}.draft.json`]], "the signed one is offered; its draft is refused") `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 原 tests/security-invariants-bundled-packages.test.ts:341 → 删除。`` assert.deepEqual((await s.install.bundled()).plugins, []) `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 原 tests/security-invariants-bundled-packages.test.ts:342 → 删除。`` assert.rejects(s.install.preview({ bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }, who), refused("plugin.definition_missing")) `` → —。随应用包的来源按应用目录中的 UUID 与整包摘要确认。发布者指纹无法表明包来自该目录。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:280。— → `` assert.deepEqual(current, last) ``。随应用目录中通过结构和资源校验的包可以列出，同一 UUID 内容改变需重新预览。删除的发布者和密钥用例不再代表包损坏。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:291。— → `` assert.rejects(s.install.preview({ bundle: other }, who), refused("plugin.id_namespace_conflict")) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-bundled-packages.test.ts:371 → 删除。`` assert.rejects( client.invoke(person, ref(pluginInstallActions.preview), { bundle: signedContentPackage(otherPublisher, { pluginId: customSignedId }) }), refused("plugin.id_namespace_conflict"), "a UUID the custom bundled directory carries is taken only from that folder", ) `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-bundled-packages.test.ts:392 → 删除。`` assert.notEqual(row(PLUGIN_ID)?.state, "running", "corrupt signed release file fails closed on signer binding instead of falling back to localKey") `` → —。保留字节、清单、路径及存储边界，在无签名包上检查。
- 原 tests/security-invariants-bundled-packages.test.ts:393 → 删除。`` assert.equal(row(PLUGIN_ID)?.recovery_error, "actions.plugin_unavailable") `` → —。随应用目录中通过结构和资源校验的包可以列出，同一 UUID 内容改变需重新预览。删除的发布者和密钥用例不再代表包损坏。
- 原 tests/security-invariants-bundled-packages.test.ts:394 → 删除。`` assert.deepEqual(homeAgentDefinitions(home).methods().filter(item => item.owner_id === PLUGIN_ID), [], "refused corrupt release package exposes no active methods") `` → —。随应用目录中通过结构和资源校验的包可以列出，同一 UUID 内容改变需重新预览。删除的发布者和密钥用例不再代表包损坏。
- 原 tests/security-invariants-bundled-packages.test.ts:395 → 删除。`` assert.equal(row(customSignedId)?.recovery_error, null, "valid custom-directory signed pack starts without error") `` → —。随应用目录中通过结构和资源校验的包可以列出，同一 UUID 内容改变需重新预览。删除的发布者和密钥用例不再代表包损坏。
- 原 tests/security-invariants-bundled-packages.test.ts:396 → 删除。`` assert.equal(row(customSignedId)?.state, "running", "valid custom-directory signed pack still starts cleanly") `` → —。随应用目录中通过结构和资源校验的包可以列出，同一 UUID 内容改变需重新预览。删除的发布者和密钥用例不再代表包损坏。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:294。— → `` assert.equal((await s.install.preview({ bundle: original }, who)).preview.plugin_id, offered.plugin_id) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:297。— → `` assert.equal(broken.plugins.length, 0) ``。随应用目录中通过结构和资源校验的包可以列出，同一 UUID 内容改变需重新预览。删除的发布者和密钥用例不再代表包损坏。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:298。— → `` assert.deepEqual(broken.refused.map(row => row.code), ["plugin.package_invalid"]) ``。保留字节、清单、路径及存储边界，在无签名包上检查。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:299。— → `` assert.rejects(s.install.preview({ bundled: offered }, who), refused("plugin.package_invalid")) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-bundled-packages.test.ts:300。— → `` s.nothingWritten() ``。将原拒绝或零写入检查接到现行预览、确认或作用域入口。

### tests/security-invariants-connector-oauth-callback.test.ts

- 新增 → 现 tests/security-invariants-connector-oauth-callback.test.ts:196。— → `` assert.equal((await h.complete({ origin, state: h.stateOf(started), code: "code" })).service_id, "asana") ``。保留字节、清单、路径及存储边界，在无签名包上检查。
- 新增 → 现 tests/security-invariants-connector-oauth-callback.test.ts:197。— → `` assert.equal(withConnectorConnections(h.directory, store => store.require(started.connection_id)).service_id, "asana") ``。预览或确认的拒绝必须对应现行条件。与旧签名检查配套的拒绝不再成立，实际越界和缺授权仍检查。
- 原 tests/security-invariants-connector-oauth-callback.test.ts:290 → 现 tests/security-invariants-connector-oauth-callback.test.ts:293。`` assert.deepEqual(Object.keys(configuration.binding ?? {}).sort(), ["endpoint", "plugin_id", "publisher_id"]) `` → `` assert.deepEqual(Object.keys(configuration.binding ?? {}).sort(), ["endpoint", "plugin_id"]) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-connector-oauth-callback.test.ts:291 → 现 tests/security-invariants-connector-oauth-callback.test.ts:294。`` assert.deepEqual([configuration.binding!.plugin_id, configuration.binding!.publisher_id], ["bbf17499-9103-410e-a91d-7f34b49bffb7", "io.molis"]) `` → `` assert.equal(configuration.binding!.plugin_id, "bbf17499-9103-410e-a91d-7f34b49bffb7") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-connector-oauth-callback.test.ts:340 → 现 tests/security-invariants-connector-oauth-callback.test.ts:343。`` assert.deepEqual([now.plugin_id, now.install_id, now.publisher_id], [owner.plugin_id, owner.install_id, owner.publisher_id], "only the method differs") `` → `` assert.deepEqual([now.plugin_id, now.install_id], [owner.plugin_id, owner.install_id], "only the method differs") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-consent-revoke.test.ts

- 原 tests/security-invariants-consent-revoke.test.ts:28 → 现 tests/security-invariants-consent-revoke.test.ts:27。`` assert.equal(consentStands(ledger.consents(GOALS), SIGNATURE, "default_group", "group"), true) `` → `` assert.equal(consentStands(ledger.consents(GOALS), "default_group", "group"), true) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-consent-revoke.test.ts:32 → 现 tests/security-invariants-consent-revoke.test.ts:31。`` assert.equal(consentStands(ledger.consents(GOALS), SIGNATURE, "default_group", "group"), false, "the standing agreement is gone at once") `` → `` assert.equal(consentStands(ledger.consents(GOALS), "default_group", "group"), false, "the standing agreement is gone at once") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-consent-revoke.test.ts:40 → 现 tests/security-invariants-consent-revoke.test.ts:39。`` assert.equal(consentStands(ledger.consents(GOALS), SIGNATURE, "default_group", "group"), false) `` → `` assert.equal(consentStands(ledger.consents(GOALS), "default_group", "group"), false) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-consent-revoke.test.ts:43 → 现 tests/security-invariants-consent-revoke.test.ts:42。`` assert.equal(consentStands(ledger.consents(GOALS), SIGNATURE, "default_group", "group"), true, "agreeing again is the person's own act") `` → `` assert.equal(consentStands(ledger.consents(GOALS), "default_group", "group"), true, "agreeing again is the person's own act") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-content-package.test.ts

- 原 tests/security-invariants-content-package.test.ts:87 → 现 tests/security-invariants-content-package.test.ts:86。`` assert.rejects(h.service.preview({ bundle: forgedBundle(publisher, payload) }, who), refused("plugin.package_invalid")) `` → `` assert.rejects(h.service.preview({ bundle: rawBundle(payload) }, who), refused("plugin.package_invalid")) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-content-package.test.ts:100 → 现 tests/security-invariants-content-package.test.ts:99。`` assert.rejects(h.service.preview({ bundle: forgedBundle(publisher, contentPayload(manifest, files)) }, who), refused("plugin.package_invalid"), path) `` → `` assert.rejects(h.service.preview({ bundle: rawBundle(contentPayload(manifest, files)) }, who), refused("plugin.package_invalid"), path) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-content-package.test.ts:110 → 现 tests/security-invariants-content-package.test.ts:109。`` assert.rejects(h.service.preview({ bundle: forgedBundle(publisher, contentPayload(manifest, files)) }, who), (error: unknown) => refused("plugin.declaration_invalid")(error) || refused("plugin.manifest_invalid")(error), body) `` → `` assert.rejects(h.service.preview({ bundle: rawBundle(contentPayload(manifest, files)) }, who), (error: unknown) => refused("plugin.declaration_invalid")(error) || refused("plugin.manifest_invalid")(error), body) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-content-package.test.ts:132 → 现 tests/security-invariants-content-package.test.ts:131。`` assert.rejects(h.service.preview({ bundle: forgedBundle(publisher, contentPayload(manifest, files)) }, who), (error: unknown) => refused("plugin.declaration_invalid")(error) || refused("plugin.manifest_invalid")(error), label) `` → `` assert.rejects(h.service.preview({ bundle: rawBundle(contentPayload(manifest, files)) }, who), (error: unknown) => refused("plugin.declaration_invalid")(error) || refused("plugin.manifest_invalid")(error), label) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-content-package.test.ts:168 → 现 tests/security-invariants-content-package.test.ts:167。`` assert.rejects(service.preview({ bundle: signedContentPackage(publisher, { requires: [{ capability_id: "records.search", version: 1, reason: "检索" }] }) }, who), refused("plugin.state_invalid")) `` → `` assert.rejects(service.preview({ bundle: contentBundle(publisher, { requires: [{ capability_id: "records.search", version: 1, reason: "检索" }] }) }, who), refused("plugin.state_invalid")) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-content-package.test.ts:169 → 现 tests/security-invariants-content-package.test.ts:168。`` assert.equal((await service.preview({ bundle: signedContentPackage(publisher) }, who)).skills?.length, 1, "without requirements it previews") `` → `` assert.equal((await service.preview({ bundle: contentBundle(publisher) }, who)).skills?.length, 1, "without requirements it previews") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 新增 → 现 tests/security-invariants-content-package.test.ts:200。— → `` assert.rejects(h.service.confirm({ preview_id: waiting.preview_id, consent: true }, who), { code: "plugin.preview_unknown" }) ``。将原拒绝或零写入检查接到现行预览、确认或作用域入口。
- 原 tests/security-invariants-content-package.test.ts:238 → 现 tests/security-invariants-content-package.test.ts:238。`` assert.deepEqual([record?.selected_entrypoint, record?.execution, record?.publisher_trust, record?.grants], ["", "sandbox", "unsigned", []]) `` → `` assert.deepEqual([record?.selected_entrypoint, record?.execution, record?.grants], ["", "sandbox", []]) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-content-package.test.ts:328 → 删除。`` assert.notEqual(replaced[0]!.ref.installation_generation, entry.ref.installation_generation, "the old installation came off: a new one stands") `` → —。替换保留安装与用户已选的 manual 状态。新包的正文和磁盘副本另有实值断言。
- 原 tests/security-invariants-content-package.test.ts:330 → 现 tests/security-invariants-content-package.test.ts:330。`` assert.equal(replaced[0]!.state, "off") `` → `` assert.equal(replaced[0]!.state, "manual") ``。替换保留安装与用户已选的 manual 状态。新包的正文和磁盘副本另有实值断言。
- 新增 → 现 tests/security-invariants-content-package.test.ts:328。— → `` assert.equal(replaced[0]!.ref.install_id, entry.ref.install_id, "the UUID keeps its installation across replacement") ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-content-package.test.ts:351 → 现 tests/security-invariants-content-package.test.ts:351。`` assert.notEqual(rereplaced[0]!.ref.installation_generation, replaced[0]!.ref.installation_generation, "the same version was replaced, not kept") `` → `` assert.equal(rereplaced[0]!.ref.installation_generation, replaced[0]!.ref.installation_generation, "a confirmed replacement keeps the installation generation") ``。替换保留安装与用户已选的 manual 状态。新包的正文和磁盘副本另有实值断言。

### tests/security-invariants-default-consent.test.ts

- 原 tests/security-invariants-default-consent.test.ts:96 → 现 tests/security-invariants-default-consent.test.ts:95。`` assert.deepEqual(ledger.consents(PROBE).map(row => [row.kind, row.subject, row.granted_by]), [ ["default_wiring", consentSubject.defaultWiring("text", { plugin_id: FILES, port: "before" }, filesSignature), "host_build"], ["default_group", "one", "host_build"], ]) `` → `` assert.deepEqual(ledger.consents(PROBE).map(row => [row.kind, row.subject, row.granted_by]), [ ["default_wiring", consentSubject.defaultWiring("text", { plugin_id: FILES, port: "before" }), "host_build"], ["default_group", "one", "host_build"], ]) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-default-consent.test.ts:159 → 删除。`` assert.deepEqual({ ...replacement.manifest, publisher: { ...replacement.manifest.publisher, signature: filesSignature } }, source.definition.manifest) `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-default-consent.test.ts:162 → 删除。`` assert.equal(current.supervisor.manifest(FILES)?.publisher.signature, "another-files-publisher") `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 新增 → 现 tests/security-invariants-default-consent.test.ts:159。— → `` assert.equal(current.supervisor.manifest(FILES)?.publisher.publisher_id, "Another author") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-default-consent.test.ts:166 → 删除。`` assert.equal(port(current, "text")?.source, undefined, `round ${round}: the old agreement never reads the new publisher`) `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 新增 → 现 tests/security-invariants-default-consent.test.ts:163。— → `` assert.deepEqual(port(current, "text")?.source, { source_plugin_id: FILES, source_port: "before" }, `round ${round}: the agreement follows the source UUID`) ``。保留字节、清单、路径及存储边界，在无签名包上检查。
- 原 tests/security-invariants-default-consent.test.ts:170 → 删除。`` assert.equal(port(current, "text")?.source, undefined, "removing the default was persisted, not hidden in a view") `` → —。默认授权绑定来源 UUID 和端口。同意与撤回不随作者文字变化。
- 原 tests/security-invariants-default-consent.test.ts:172 → 删除。`` assert.equal(port(current, "text")?.source, undefined) `` → —。默认授权绑定来源 UUID 和端口。同意与撤回不随作者文字变化。
- 新增 → 现 tests/security-invariants-default-consent.test.ts:167。— → `` assert.deepEqual(port(current, "text")?.source, { source_plugin_id: FILES, source_port: "before" }, "the UUID binding survived restart") ``。保留字节、清单、路径及存储边界，在无签名包上检查。
- 新增 → 现 tests/security-invariants-default-consent.test.ts:169。— → `` assert.deepEqual(port(current, "text")?.source, { source_plugin_id: FILES, source_port: "before" }) ``。保留字节、清单、路径及存储边界，在无签名包上检查。
- 原 tests/security-invariants-default-consent.test.ts:199 → 现 tests/security-invariants-default-consent.test.ts:196。`` assert.equal(current.supervisor.manifest(FILES)?.publisher.signature, filesSignature) `` → `` assert.equal(current.supervisor.manifest(FILES)?.plugin_uuid, FILES) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-in-process.test.ts

- 原 tests/security-invariants-in-process.test.ts:77 → 现 tests/security-invariants-in-process.test.ts:75。`` assert.throws(() => h.runtime.install({ definition: inProcessDefinition(manifest("62cafdef-3146-422c-9f75-e67835ffaa86", signature)), deployment: "local", grants: [] }), code("plugin.in_process_denied"), signature) `` → `` assert.throws(() => h.runtime.install({ definition: inProcessDefinition(manifest()), deployment: "local", grants: [] }), code("plugin.in_process_denied")) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-in-process.test.ts:86 → 现 tests/security-invariants-in-process.test.ts:82。`` assert.equal(h.runtime.install({ definition: registerHostCode(inProcessDefinition(manifest("2606b0b4-383f-4be2-8ebd-be28265f5cc0", "build"))), deployment: "local" }).install.publisher_trust, "host") `` → `` assert.equal(h.runtime.install({ definition: registerHostCode(inProcessDefinition(manifest("2606b0b4-383f-4be2-8ebd-be28265f5cc0"))), deployment: "local" }).install.execution, "host") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-in-process.test.ts:87 → 现 tests/security-invariants-in-process.test.ts:83。`` assert.equal(h.runtime.install({ definition: sandboxedDefinition(manifest("bd6899d5-6347-48e4-9e31-470ff3492e16", "generated")), deployment: "local", grants: [] }).install.publisher_trust, "unsigned") `` → `` assert.equal(h.runtime.install({ definition: sandboxedDefinition(manifest("bd6899d5-6347-48e4-9e31-470ff3492e16")), deployment: "local", grants: [] }).install.execution, "sandbox") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-in-process.test.ts:88 → 删除。`` assert.equal(h.runtime.install({ definition: sandboxedDefinition(manifest("6f18896b-e522-4a26-83b0-a541151a55dc", FINGERPRINT)), deployment: "local", grants: [] }).install.publisher_trust, "unsigned") `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-install-identity.test.ts

- 原 tests/security-invariants-install-identity.test.ts:58 → 删除。`` assert.notEqual(second.install.install_id, first.install.install_id, "BL-586 remains a separate decision") `` → —。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-install-identity.test.ts:59 → 删除。`` assert.equal(second.install.plugin_id, first.install.plugin_id) `` → —。内置执行入口检查真实宿主登记，普通包检查 UUID 和内容，作者字符串不授予这些权利。
- 新增 → 现 tests/security-invariants-install-identity.test.ts:57。— → `` assert.equal(first.install.install_id, id) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-install-identity.test.ts:58。— → `` assert.equal(installIdentity(manifest(id, "Second")), id) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 新增 → 现 tests/security-invariants-install-identity.test.ts:59。— → `` assert.deepEqual(h.runtime.list().map(row => row.install_id), [id]) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-install-identity.test.ts:67 → 现 tests/security-invariants-install-identity.test.ts:67。`` assert.equal(installOwned(h.runtime, owners, manifest(shipped, "host-label")).install.publisher_trust, "host") `` → `` assert.equal(installOwned(h.runtime, owners, manifest(shipped, "host-label")).install.state, "installed") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-install-identity.test.ts:68 → 现 tests/security-invariants-install-identity.test.ts:68。`` assert.equal(installOwned(h.runtime, owners, manifest("d0a4ba9e-9fc0-4a40-b1f3-3140d00e04a5", "host-label")).install.publisher_trust, "host") `` → `` assert.equal(installOwned(h.runtime, owners, manifest("d0a4ba9e-9fc0-4a40-b1f3-3140d00e04a5", "host-label")).install.state, "installed") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-install-identity.test.ts:73 → 现 tests/security-invariants-install-identity.test.ts:73。`` assert.equal(install(h.runtime, "ec816a07-64a6-4a90-a5d1-0df59fc85458", "someone").install.publisher_trust, "unsigned") `` → `` assert.equal(install(h.runtime, "ec816a07-64a6-4a90-a5d1-0df59fc85458", "someone").install.state, "installed") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-install-identity.test.ts:81 → 现 tests/security-invariants-install-identity.test.ts:81。`` h.refused(() => install(h.runtime, id, `ed25519:sha256:${"a".repeat(64)}`)) `` → `` h.refused(() => install(h.runtime, id, "a".repeat(64))) ``。内置执行入口检查真实宿主登记，普通包检查 UUID 和内容，作者字符串不授予这些权利。
- 原 tests/security-invariants-install-identity.test.ts:83 → 现 tests/security-invariants-install-identity.test.ts:83。`` assert.equal(installOwned(h.runtime, owners, manifest("system.shelf", "host-label")).install.publisher_trust, "host", "the platform's own Shelf runs in the runtime") `` → `` assert.equal(installOwned(h.runtime, owners, manifest("system.shelf", "host-label")).install.state, "installed", "the platform's own Shelf runs in the runtime") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-install-identity.test.ts:95 → 现 tests/security-invariants-install-identity.test.ts:95。`` h.refused(() => h.runtime.install({ definition: sandboxed(shipped, OTHER_KEY), deployment: "local", grants: [] })) `` → `` h.refused(() => h.runtime.install({ definition: sandboxed(shipped, OTHER_DIGEST), deployment: "local", grants: [] })) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-install-identity.test.ts:97 → 现 tests/security-invariants-install-identity.test.ts:97。`` h.refused(() => install(h.runtime, shipped, FOLDER_KEY)) `` → `` h.refused(() => install(h.runtime, shipped, RELEASE_DIGEST)) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-install-identity.test.ts:98 → 现 tests/security-invariants-install-identity.test.ts:98。`` assert.equal(h.runtime.install({ definition: sandboxed(shipped, FOLDER_KEY), deployment: "local", grants: [] }).install.plugin_id, shipped) `` → `` assert.equal(h.runtime.install({ definition: sandboxed(shipped, RELEASE_DIGEST), deployment: "local", grants: [] }).install.plugin_id, shipped) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-install-identity.test.ts:100 → 现 tests/security-invariants-install-identity.test.ts:100。`` assert.equal(h.runtime.install({ definition: sandboxed("294ae82b-b3fe-4dd6-8e65-28613de2a18e", OTHER_KEY), deployment: "local", grants: [] }).install.plugin_id, "294ae82b-b3fe-4dd6-8e65-28613de2a18e") `` → `` assert.equal(h.runtime.install({ definition: sandboxed("294ae82b-b3fe-4dd6-8e65-28613de2a18e", OTHER_DIGEST), deployment: "local", grants: [] }).install.plugin_id, "294ae82b-b3fe-4dd6-8e65-28613de2a18e") ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-install-identity.test.ts:114 → 现 tests/security-invariants-install-identity.test.ts:114。`` h.refused(() => installWorded("0b4f7d1e-7a6d-4c0e-9d3c-5b1f2a7e8c90", `ed25519:sha256:${"a".repeat(64)}`, prefix)) `` → `` h.refused(() => installWorded("0b4f7d1e-7a6d-4c0e-9d3c-5b1f2a7e8c90", "a".repeat(64), prefix)) ``。内置执行入口检查真实宿主登记，普通包检查 UUID 和内容，作者字符串不授予这些权利。
- 原 tests/security-invariants-install-identity.test.ts:118 → 现 tests/security-invariants-install-identity.test.ts:118。`` assert.equal(installWorded("0b4f7d1e-7a6d-4c0e-9d3c-5b1f2a7e8c90", "someone", "notes").install.publisher_trust, "unsigned", "its own prefix installs") `` → `` assert.equal(installWorded("0b4f7d1e-7a6d-4c0e-9d3c-5b1f2a7e8c90", "someone", "notes").install.state, "installed", "its own prefix installs") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-install-identity.test.ts:119 → 现 tests/security-invariants-install-identity.test.ts:119。`` assert.equal(installOwned(h.runtime, owners, worded(shelf, "host-label", "shelf")).install.publisher_trust, "host", "the owner holds its own prefix") `` → `` assert.equal(installOwned(h.runtime, owners, worded(shelf, "host-label", "shelf")).install.state, "installed", "the owner holds its own prefix") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-kit-catalog.test.ts

- 原 tests/security-invariants-kit-catalog.test.ts:190 → 现 tests/security-invariants-kit-catalog.test.ts:190。`` assert.equal(file.publisher_key_id, publisher.identity) `` → `` assert.equal(JSON.parse(file.content).payload.manifest.plugin_uuid, file.plugin_id) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-oauth-shared-refresh.test.ts

- 原 tests/security-invariants-oauth-shared-refresh.test.ts:399 → 删除。`` assert.deepEqual([reinstalled.plugin_id, reinstalled.publisher_id, JSON.stringify(reinstalled.method)], [owner.plugin_id, owner.publisher_id, JSON.stringify(owner.method)]) `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 新增 → 现 tests/security-invariants-oauth-shared-refresh.test.ts:401。— → `` assert.equal(reinstalled.plugin_id, replacement.manifest.plugin_uuid) ``。保留字节、清单、路径及存储边界，在无签名包上检查。
- 新增 → 现 tests/security-invariants-oauth-shared-refresh.test.ts:402。— → `` assert.deepEqual(reinstalled.method, owner.method) ``。连接的源声明按 UUID 与实际安装代次检查，保留原授权、凭据隔离和在途操作的撤权检查。

### tests/security-invariants-package-install-sheet.test.ts

- 原 tests/security-invariants-package-install-sheet.test.ts:124 → 现 tests/security-invariants-package-install-sheet.test.ts:124。`` assert.deepEqual(done, { plugin_id: ID, version: "1.0.0", publisher_key_id: publisher.identity }) `` → `` assert.deepEqual(done, { plugin_id: ID, version: "1.0.0", publisher_key_id: publisher.label }) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-package-install-sheet.test.ts:135 → 现 tests/security-invariants-package-install-sheet.test.ts:135。`` assert.deepEqual(moved, { plugin_id: ID, version: "1.1.0", publisher_key_id: publisher.identity }) `` → `` assert.deepEqual(moved, { plugin_id: ID, version: "1.1.0", publisher_key_id: publisher.label }) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-partition-isolation.test.ts

- 原 tests/security-invariants-partition-isolation.test.ts:915 → 现 tests/security-invariants-partition-isolation.test.ts:914。`` assert.equal(homeRows.get(scope.install_id)?.publisher_trust, "unsigned", "installed once, in the Home's install table, as code the Host's build does not own") `` → `` assert.equal(homeRows.get(scope.install_id)?.execution, "sandbox", "the Home row retains the plugin execution boundary") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-plugin-install-cli.test.ts

- 原 tests/security-invariants-plugin-install-cli.test.ts:83 → 现 tests/security-invariants-plugin-install-cli.test.ts:82。`` assert.deepEqual([preview.body.installed, (preview.body.preview as { publisher: { key_id: string } }).publisher.key_id], [undefined, publisher.identity]) `` → `` assert.deepEqual([preview.body.installed, (preview.body.preview as { publisher: { publisher_id: string } }).publisher.publisher_id], [undefined, publisher.label]) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install-cli.test.ts:87 → 现 tests/security-invariants-plugin-install-cli.test.ts:86。`` assert.deepEqual(installed.body.installed, { plugin_id: PACKAGE_PLUGIN_ID, version: "1.0.0", publisher_key_id: publisher.identity }) `` → `` assert.deepEqual(installed.body.installed, { plugin_id: PACKAGE_PLUGIN_ID, version: "1.0.0" }) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install-cli.test.ts:88 → 现 tests/security-invariants-plugin-install-cli.test.ts:87。`` assert.deepEqual((await env.records()).map(item => [item.publisher_trust, item.publisher_signature, item.state]), [["unsigned", publisher.identity, "running"]]) `` → `` assert.deepEqual((await env.records()).map(item => [item.install_id, item.state]), [[PACKAGE_PLUGIN_ID, "running"]]) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 新增 → 现 tests/security-invariants-plugin-install-cli.test.ts:101。— → `` assert.equal((await env.records()).length, 1) ``。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 新增 → 现 tests/security-invariants-plugin-install-cli.test.ts:103。— → `` assert.equal(repeated.code, 0, repeated.stderr) ``。保留字节、清单、路径及存储边界，在无签名包上检查。
- 新增 → 现 tests/security-invariants-plugin-install-cli.test.ts:104。— → `` assert.deepEqual(json(repeated.stdout).installed, json(installed.stdout).installed) ``。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 新增 → 现 tests/security-invariants-plugin-install-cli.test.ts:105。— → `` assert.equal(json(repeated.stdout).next, undefined) ``。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 原 tests/security-invariants-plugin-install-cli.test.ts:153 → 现 tests/security-invariants-plugin-install-cli.test.ts:157。`` assert.deepEqual([json(preview.stdout).installed, json(preview.stdout).preview.publisher.key_id], [false, publisher.identity]) `` → `` assert.deepEqual([json(preview.stdout).installed, json(preview.stdout).preview.publisher.publisher_id], [false, publisher.label]) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install-cli.test.ts:158 → 现 tests/security-invariants-plugin-install-cli.test.ts:162。`` assert.deepEqual(json(confirmed.stdout).installed, { plugin_id: PACKAGE_PLUGIN_ID, version: "1.0.0", publisher_key_id: publisher.identity }) `` → `` assert.deepEqual(json(confirmed.stdout).installed, { plugin_id: PACKAGE_PLUGIN_ID, version: "1.0.0" }) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install-cli.test.ts:160 → 删除。`` assert.deepEqual(rows.map(row => [row.version, row.trust, row.publisher_signature, row.publisher_label, row.state]), [["1.0.0", "pinned", publisher.identity, null, "running"]]) `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 新增 → 现 tests/security-invariants-plugin-install-cli.test.ts:164。— → `` assert.deepEqual(rows.map(row => [row.version, row.plugin_id, row.state]), [["1.0.0", PACKAGE_PLUGIN_ID, "running"]]) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-plugin-install-cli.test.ts:210。— → `` assert.equal(existing.installed.plugin_id, PACKAGE_PLUGIN_ID) ``。预览或确认的拒绝必须对应现行条件。与旧签名检查配套的拒绝不再成立，实际越界和缺授权仍检查。
- 新增 → 现 tests/security-invariants-plugin-install-cli.test.ts:211。— → `` assert.equal(existing.next, undefined) ``。预览或确认的拒绝必须对应现行条件。与旧签名检查配套的拒绝不再成立，实际越界和缺授权仍检查。

### tests/security-invariants-plugin-install.test.ts

- 原 tests/security-invariants-plugin-install.test.ts:87 → 删除。`` assert.equal(localPackageSignAction.operation, "command") `` → —。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 原 tests/security-invariants-plugin-install.test.ts:88 → 删除。`` assert.deepEqual(localPackageSignAction.action.audiences, ["user"]) `` → —。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 原 tests/security-invariants-plugin-install.test.ts:89 → 删除。`` assert.deepEqual(localPackageSignAction.action.permissions, ["plugin-install:write"]) `` → —。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 原 tests/security-invariants-plugin-install.test.ts:92 → 删除。`` assert.equal(input(draft), true) `` → —。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 原 tests/security-invariants-plugin-install.test.ts:93 → 删除。`` assert.equal(input({ manifest: draft.manifest }), false) `` → —。保留字节、清单、路径及存储边界，在无签名包上检查。
- 原 tests/security-invariants-plugin-install.test.ts:95 → 删除。`` assert.deepEqual(assertActionInput(localPackageSignAction.action.input_schema, { ...draft, actor_id: "somebody" }), draft) `` → —。将原拒绝或零写入检查接到现行预览、确认或作用域入口。
- 原 tests/security-invariants-plugin-install.test.ts:96 → 删除。`` assert.deepEqual(assertActionInput(localPackageSignAction.action.input_schema, { ...draft, files: [{ ...draft.files[0], bytes: 1 }, ...draft.files.slice(1)] }), draft) `` → —。保留字节、清单、路径及存储边界，在无签名包上检查。
- 原 tests/security-invariants-plugin-install.test.ts:97 → 删除。`` assert.equal(output({ preview_id: "preview" }), true) `` → —。将原拒绝或零写入检查接到现行预览、确认或作用域入口。
- 原 tests/security-invariants-plugin-install.test.ts:117 → 删除。`` assert.rejects(actions.invoke(signPerson, signRef, candidate), refused(code)) `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-plugin-install.test.ts:120 → 删除。`` assert.equal((await actions.discover(caller)).some(view => view.capability_id === signRef.capability_id), false) `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-plugin-install.test.ts:121 → 删除。`` assert.rejects(actions.invoke(caller, signRef, draft), refused("actions.forbidden")) `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-plugin-install.test.ts:123 → 删除。`` assert.rejects(actions.invoke({ ...signPerson, user_action: undefined }, signRef, draft), refused("actions.forbidden")) `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-plugin-install.test.ts:124 → 删除。`` assert.rejects(actions.invoke({ ...signPerson, permissions: ["plugin-install:read"] }, signRef, draft), refused("actions.forbidden")) `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-plugin-install.test.ts:125 → 删除。`` assert.rejects(actions.invoke({ ...signPerson, project_id: null }, signRef, localDraft("home")), refused("actions.project_required")) `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-plugin-install.test.ts:126 → 删除。`` assert.equal(existsSync(identityPath(h.home)), false) `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install.test.ts:127 → 删除。`` assert.equal(existsSync(join(h.home, "security", "secrets.json")), false) `` → —。同步与导出按插件 UUID、集合和数据结构版本寻址。
- 原 tests/security-invariants-plugin-install.test.ts:128 → 删除。`` assert.equal(existsSync(join(h.home, "security", "secrets.key")), false) `` → —。同步与导出按插件 UUID、集合和数据结构版本寻址。
- 原 tests/security-invariants-plugin-install.test.ts:129 → 删除。`` h.nothingWritten() `` → —。将原拒绝或零写入检查接到现行预览、确认或作用域入口。
- 原 tests/security-invariants-plugin-install.test.ts:141 → 删除。`` assert.rejects(actions.invoke(signPerson, signRef, { ...draft, manifest: { ...draft.manifest, name } }), refused("plugin.declaration_invalid")) `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-plugin-install.test.ts:142 → 删除。`` assert.equal(existsSync(identityPath(h.home)), false, "an oversized final manifest never opens the signing identity") `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-plugin-install.test.ts:143 → 删除。`` assert.equal(existsSync(join(h.home, "security", "secrets.json")), false) `` → —。同步与导出按插件 UUID、集合和数据结构版本寻址。
- 原 tests/security-invariants-plugin-install.test.ts:144 → 删除。`` assert.equal(existsSync(join(h.home, "security", "secrets.key")), false) `` → —。同步与导出按插件 UUID、集合和数据结构版本寻址。
- 原 tests/security-invariants-plugin-install.test.ts:145 → 删除。`` h.nothingWritten() `` → —。将原拒绝或零写入检查接到现行预览、确认或作用域入口。
- 原 tests/security-invariants-plugin-install.test.ts:152 → 删除。`` assert.deepEqual(rest, {}) `` → —。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 原 tests/security-invariants-plugin-install.test.ts:153 → 删除。`` assert.match(preview_id, /^[0-9a-f-]{36}$/u) `` → —。将原拒绝或零写入检查接到现行预览、确认或作用域入口。
- 原 tests/security-invariants-plugin-install.test.ts:154 → 删除。`` assert.equal(existsSync(identityPath(h.home)), true) `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install.test.ts:155 → 删除。`` assert.equal(existsSync(join(h.home, "plugin-packages")), false) `` → —。同步与导出按插件 UUID、集合和数据结构版本寻址。
- 原 tests/security-invariants-plugin-install.test.ts:158 → 删除。`` assert.deepEqual(await installed(), []) `` → —。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 原 tests/security-invariants-plugin-install.test.ts:161 → 删除。`` assert.deepEqual([confirmed.plugin_id, confirmed.version], [localContentId, "1.0.0"]) `` → —。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-plugin-install.test.ts:162 → 删除。`` assert.deepEqual((await installed()).map(plugin => plugin.version), ["1.0.0"]) `` → —。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-plugin-install.test.ts:164 → 删除。`` assert.equal(store.load(localContentId, confirmed.publisher_key_id, "1.0.0").packaged?.manifest.publisher.signature, confirmed.publisher_key_id) `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-plugin-install.test.ts:165 → 删除。`` assert.rejects(h.client.invoke(h.person, pluginInstallActions.confirm, { preview_id, consent: true }), refused("plugin.preview_unknown")) `` → —。将原拒绝或零写入检查接到现行预览、确认或作用域入口。
- 原 tests/security-invariants-plugin-install.test.ts:166 → 删除。`` assert.deepEqual(store.releases(localContentId, confirmed.publisher_key_id).map(pkg => pkg.manifest.version), ["1.0.0"]) `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install.test.ts:189 → 删除。`` assert.equal(view.publisher.key_id, homeKey, "the Home's one signing identity signs both drafts") `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-plugin-install.test.ts:197 → 现 tests/security-invariants-plugin-install.test.ts:103。`` assert.equal(h.service.readPreview(expiring, who).publisher.key_id, homeKey) `` → `` assert.equal(h.service.readPreview(expiring, who).preview_id, expiring) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install.test.ts:223 → 删除。`` assert.equal(existsSync(identityPath(h.home)), stage === "preview") `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install.test.ts:227 → 删除。`` assert.deepEqual(h.service.readPreview(oldest.preview_id, who), oldest, "a refused call did not evict a held preview") `` → —。将原拒绝或零写入检查接到现行预览、确认或作用域入口。
- 原 tests/security-invariants-plugin-install.test.ts:228 → 删除。`` assert.equal(existsSync(identityPath(h.home)), stage === "preview") `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:127。— → `` assert.deepEqual(h.service.readPreview(oldest.preview_id, who), oldest) ``。将原拒绝或零写入检查接到现行预览、确认或作用域入口。
- 原 tests/security-invariants-plugin-install.test.ts:238 → 删除。`` assert.rejects(h.service.preview({ bundle: unsigned }, who), refused("plugin.signature_invalid")) `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:135。— → `` assert.equal((await h.service.preview({ bundle: codeBundle() }, who)).preview.plugin_id, PACKAGE_PLUGIN_ID) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-plugin-install.test.ts:249 → 删除。`` assert.rejects(h.service.preview({ bundle: altered }, who), refused("plugin.signature_invalid")) `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-plugin-install.test.ts:251 → 删除。`` assert.rejects(h.service.preview({ bundle: { ...bundle, publisher_key: { algorithm: "ed25519", spki_base64: other.signer.public_key_spki_base64 } } }, who), refused("plugin.signer_mismatch")) `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-plugin-install.test.ts:252 → 删除。`` h.nothingWritten() `` → —。将原拒绝或零写入检查接到现行预览、确认或作用域入口。
- 原 tests/security-invariants-plugin-install.test.ts:253 → 删除。`` assert.equal((await h.service.preview({ bundle }, who)).preview.plugin_id, PACKAGE_PLUGIN_ID, "the unaltered package previews") `` → —。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-plugin-install.test.ts:274 → 现 tests/security-invariants-plugin-install.test.ts:158。`` assert.throws(() => signedPackage(newPublisher(), (_files, manifest) => { Object.assign(manifest, { kind: "content" }); }), refused("plugin.declaration_invalid"), "a content package that carries code") `` → `` assert.rejects(h.service.preview({ bundle: codeBundle(packageAuthor(), (_files, manifest) => { Object.assign(manifest, { kind: "content" }); }) }, who), refused("plugin.declaration_invalid"), "a content package that carries code") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install.test.ts:277 → 现 tests/security-invariants-plugin-install.test.ts:161。`` assert.throws(() => signedPackage(newPublisher(), files => { files[PLUGIN_PACKAGE_FILES.entry] = undefined; }), refused("plugin.package_invalid"), "no index.mjs") `` → `` assert.rejects(h.service.preview({ bundle: codeBundle(packageAuthor(), files => { files[PLUGIN_PACKAGE_FILES.entry] = undefined; }) }, who), refused("plugin.package_invalid"), "no index.mjs") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install.test.ts:332 → 现 tests/security-invariants-plugin-install.test.ts:205。`` assert.rejects(h.service.preview({ bundle: candidate }, who), { code, message }) `` → `` assert.rejects(h.service.preview({ bundle: mismatched }, who), { code: "plugin.package_invalid", message: /manifest\.json 不一致/ }) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-plugin-install.test.ts:347 → 现 tests/security-invariants-plugin-install.test.ts:219。`` assert.throws(() => signedPackage(newPublisher(), (_files, manifest) => { Object.assign(manifest, { runtime: { scope: "unknown" } }); }), refused("plugin.manifest_invalid")) `` → `` assert.rejects(h.service.preview({ bundle: codeBundle(packageAuthor(), (_files, manifest) => { Object.assign(manifest, { runtime: { scope: "unknown" } }); }) }, who), refused("plugin.manifest_invalid")) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install.test.ts:359 → 现 tests/security-invariants-plugin-install.test.ts:231。`` assert.equal(preview.publisher.key_id, publisher.identity) `` → `` assert.equal(preview.publisher.publisher_id, publisher.label) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install.test.ts:367 → 现 tests/security-invariants-plugin-install.test.ts:239。`` assert.deepEqual(await h.service.confirm({ preview_id: confirmed.preview_id, consent: true }, who), { plugin_id: PACKAGE_PLUGIN_ID, version: "1.0.0", publisher_key_id: publisher.identity }) `` → `` assert.deepEqual(await h.service.confirm({ preview_id: confirmed.preview_id, consent: true }, who), { plugin_id: PACKAGE_PLUGIN_ID, version: "1.0.0" }) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install.test.ts:410 → 现 tests/security-invariants-plugin-install.test.ts:282。`` assert.equal((await h.service.preview({ bundle: signedPackage(newPublisher()) }, who)).runtime_scope, "project", "a package that says nothing runs where it is added") `` → `` assert.equal((await h.service.preview({ bundle: codeBundle(packageAuthor()) }, who)).runtime_scope, "project", "a package that says nothing runs where it is added") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install.test.ts:429 → 删除。`` assert.deepEqual([store.load(...key).pluginId, store.load(...key).packaged?.manifest.publisher.signature], [PACKAGE_PLUGIN_ID, publisher.identity]) `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install.test.ts:430 → 删除。`` assert.throws(() => store.load(PACKAGE_PLUGIN_ID, publisher.identity, "9.9.9"), /找不到已安装的插件包/) `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install.test.ts:431 → 删除。`` assert.throws(() => store.load(PACKAGE_PLUGIN_ID, newPublisher().identity, "1.0.0"), /找不到已安装的插件包/, "another publisher's key does not read it") `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install.test.ts:435 → 删除。`` assert.throws(() => store.load(...key), /被改过/, "code that differs from the signed package is not run") `` → —。保留字节、清单、路径及存储边界，在无签名包上检查。
- 原 tests/security-invariants-plugin-install.test.ts:452 → 删除。`` assert.equal(await confirm(signedPackage(a)), "installed", "a's plugin is in the Home's one install table") `` → —。预览或确认的拒绝必须对应现行条件。与旧签名检查配套的拒绝不再成立，实际越界和缺授权仍检查。
- 原 tests/security-invariants-plugin-install.test.ts:458 → 删除。`` assert.equal(await confirm(signedPackage(c, undefined, { pluginId: SECOND_PLUGIN_ID })), "installed", "c has a plugin of its own") `` → —。预览或确认的拒绝必须对应现行条件。与旧签名检查配套的拒绝不再成立，实际越界和缺授权仍检查。
- 原 tests/security-invariants-plugin-install.test.ts:463 → 删除。`` assert.deepEqual(results, { "RAC-1500 b, a new publisher": refusedUntouched, "RAC-1501 c, a publisher the Home knows": refusedUntouched, "RAC-1502 b, installation switched off": refusedUntouched }, "refused, with no package kept and nothing installed") `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:302。— → `` assert.equal(kept.pluginId, PACKAGE_PLUGIN_ID) ``。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:303。— → `` assert.throws(() => store.load(PACKAGE_PLUGIN_ID, "0".repeat(64)), { code: "plugin.package_missing" }) ``。保留字节、清单、路径及存储边界，在无签名包上检查。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:304。— → `` assert.throws(() => store.load(SECOND_PLUGIN_ID, digest), { code: "plugin.package_missing" }) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:307。— → `` assert.throws(() => store.load(PACKAGE_PLUGIN_ID, digest), { code: "plugin.package_invalid" }) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:319。— → `` assert.equal(installed.plugin_id, PACKAGE_PLUGIN_ID) ``。无版本包通过同一入口安装。修复拒绝另一份包，正确包可以修复，已确认的新内容可以替换。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:320。— → `` assert.equal(installed.version, "") ``。无版本包通过同一入口安装。修复拒绝另一份包，正确包可以修复，已确认的新内容可以替换。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:327。— → `` assert.throws(() => store.repair(row, changed), { code: "plugin.package_invalid" }) ``。无版本包通过同一入口安装。修复拒绝另一份包，正确包可以修复，已确认的新内容可以替换。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:328。— → `` assert.throws(() => store.load(row.plugin_id, row.package_digest), { code: "plugin.package_invalid" }) ``。无版本包通过同一入口安装。修复拒绝另一份包，正确包可以修复，已确认的新内容可以替换。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:330。— → `` assert.equal(store.load(row.plugin_id, row.package_digest).digest, before.digest) ``。无版本包通过同一入口安装。修复拒绝另一份包，正确包可以修复，已确认的新内容可以替换。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:332。— → `` assert.equal(next.replacing_version, "") ``。无版本包通过同一入口安装。修复拒绝另一份包，正确包可以修复，已确认的新内容可以替换。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:334。— → `` assert.notEqual(h.projectRecords[0]!.package_digest, before.digest) ``。无版本包通过同一入口安装。修复拒绝另一份包，正确包可以修复，已确认的新内容可以替换。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:350。— → `` assert.rejects(install(left), /activation failed/) ``。激活异常后检回旧内容，再让两次确认真实竞争，检查实际选中的包、错误和目录。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:351。— → `` assert.equal(h.projectRecords[0]!.package_digest, held) ``。激活异常后检回旧内容，再让两次确认真实竞争，检查实际选中的包、错误和目录。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:352。— → `` assert.deepEqual(await readdir(path), [held]) ``。激活异常后检回旧内容，再让两次确认真实竞争，检查实际选中的包、错误和目录。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:353。— → `` assert.equal(store.load(PACKAGE_PLUGIN_ID, held).digest, held) ``。激活异常后检回旧内容，再让两次确认真实竞争，检查实际选中的包、错误和目录。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:358。— → `` assert.equal(conflicts.length, 1) ``。激活异常后检回旧内容，再让两次确认真实竞争，检查实际选中的包、错误和目录。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:359。— → `` assert.equal(conflicts[0]!.reason.code, "plugin.preview_unknown") ``。激活异常后检回旧内容，再让两次确认真实竞争，检查实际选中的包、错误和目录。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:361。— → `` assert.notEqual(selected, held) ``。激活异常后检回旧内容，再让两次确认真实竞争，检查实际选中的包、错误和目录。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:362。— → `` assert.deepEqual(await readdir(path), [selected]) ``。激活异常后检回旧内容，再让两次确认真实竞争，检查实际选中的包、错误和目录。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:363。— → `` assert.equal(store.load(PACKAGE_PLUGIN_ID, selected).digest, selected) ``。激活异常后检回旧内容，再让两次确认真实竞争，检查实际选中的包、错误和目录。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:380。— → `` assert.equal(same.already_installed, true) ``。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:381。— → `` assert.equal(same.already_installed_here, true) ``。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:383。— → `` assert.equal(h.installed.length, 1) ``。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:385。— → `` assert.equal(candidate.already_installed, false) ``。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:386。— → `` assert.equal(candidate.already_installed_here, false) ``。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:387。— → `` assert.rejects(h.service.confirm({ preview_id: candidate.preview_id, consent: false }, who), refused("plugin.consent_required")) ``。将原拒绝或零写入检查接到现行预览、确认或作用域入口。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:388。— → `` assert.equal(h.projectRecords[0]!.package_digest, original) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:389。— → `` assert.equal(await confirmIn(h.service)(b), "installed") ``。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:390。— → `` assert.equal(h.projectRecords.length, 1) ``。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:391。— → `` assert.equal(h.projectRecords[0]!.install_id, PACKAGE_PLUGIN_ID) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:392。— → `` assert.notEqual(h.projectRecords[0]!.package_digest, original) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:393。— → `` assert.throws(() => store.load(PACKAGE_PLUGIN_ID, original), { code: "plugin.package_missing" }) ``。保留字节、清单、路径及存储边界，在无签名包上检查。
- 原 tests/security-invariants-plugin-install.test.ts:501 → 现 tests/security-invariants-plugin-install.test.ts:428。`` assert.equal(await confirmIn(h.service)(signedPackage(publisher, undefined, { pluginId: "294ae82b-b3fe-4dd6-8e65-28613de2a18e" })), "installed", "a UUID of its own installs") `` → `` assert.equal(await confirmIn(h.service)(codeBundle(publisher, undefined, { pluginId: "294ae82b-b3fe-4dd6-8e65-28613de2a18e" })), "installed", "a UUID of its own installs") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install.test.ts:523 → 现 tests/security-invariants-plugin-install.test.ts:450。`` assert.throws(() => keyed("common", PACKAGE_PLUGIN_ID), { message: /ui\.locales\.text_prefix 不能是 common/u }) `` → `` assert.rejects(h.service.preview({ bundle: keyed("common", PACKAGE_PLUGIN_ID) }, who), { message: /ui\.locales\.text_prefix 不能是 common/u }) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-plugin-install.test.ts:557 → 现 tests/security-invariants-plugin-install.test.ts:484。`` assert.equal(await confirmIn(h.service)(keyedPackage(newPublisher(), "notes", PACKAGE_PLUGIN_ID)), "installed") `` → `` assert.equal(await confirmIn(h.service)(keyedPackage(packageAuthor(), "notes", PACKAGE_PLUGIN_ID)), "installed") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install.test.ts:573 → 现 tests/security-invariants-plugin-install.test.ts:500。`` assert.equal(await confirm(signedPackage(publisher)), "installed") `` → `` assert.equal(await confirm(codeBundle(publisher)), "installed") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install.test.ts:581 → 现 tests/security-invariants-plugin-install.test.ts:508。`` assert.equal((await readdir(join(h.home, "plugin-packages"))).length, count + 1) `` → `` assert.deepEqual(await readdir(join(h.home, "plugin-packages")), [PACKAGE_PLUGIN_ID]) ``。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 原 tests/security-invariants-plugin-install.test.ts:621 → 删除。`` assert.deepEqual(results, Object.fromEntries(Object.keys(results).map(name => [name, refusedUntouched])), "refused, with no package kept and nothing installed") `` → —。预览或确认的拒绝必须对应现行条件。与旧签名检查配套的拒绝不再成立，实际越界和缺授权仍检查。
- 原 tests/security-invariants-plugin-install.test.ts:622 → 删除。`` assert.equal(await confirmIn(h.service)(signedPackage(a, declares("1.0.0"), { version: "1.1.0" })), "installed", "its upgrade is not in the way") `` → —。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-plugin-install.test.ts:623 → 删除。`` assert.equal(h.installed.length, 1, "and it went on to the install") `` → —。预览或确认的拒绝必须对应现行条件。与旧签名检查配套的拒绝不再成立，实际越界和缺授权仍检查。
- 原 tests/security-invariants-plugin-install.test.ts:648 → 现 tests/security-invariants-plugin-install.test.ts:547。`` assert.deepEqual([record?.publisher_trust, record?.publisher_signature, record?.state, record?.version, record?.execution], ["unsigned", publisher.identity, "installed", "1.0.0", "sandbox"]) `` → `` assert.deepEqual([record?.install_id, record?.state, record?.version, record?.execution], [PACKAGE_PLUGIN_ID, "installed", "1.0.0", "sandbox"]) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:509。— → `` assert.deepEqual(await readdir(join(h.home, "plugin-packages", PACKAGE_PLUGIN_ID)), [h.projectRecords[0]!.package_digest]) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:518。— → `` assert.equal(await confirm(codeBundle(packageAuthor("First"))), "installed") ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:520。— → `` assert.equal(await confirm(changed), "installed") ``。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:521。— → `` assert.equal(h.projectRecords.length, 1) ``。安装与回读验证本人确认的包，测试使用真实安装记录及其包内容，不再构造发布者密钥、固定或替代安装。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:522。— → `` assert.equal(h.projectRecords[0]!.install_id, PACKAGE_PLUGIN_ID) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-plugin-install.test.ts:523。— → `` assert.equal(h.projectRecords[0]!.version, "0.9.0") ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-plugin-install.test.ts:675 → 现 tests/security-invariants-plugin-install.test.ts:574。`` assert.equal(peek.preview.publisher_signature, publisher.identity) `` → `` assert.equal(peek.publisher.publisher_id, publisher.label) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-install.test.ts:801 → 现 tests/security-invariants-plugin-install.test.ts:695。`` assert.rejects(h.install(signedPackage(newPublisher())), refused("actions.execution_failed")) `` → `` assert.rejects(h.install(codeBundle(packageAuthor())), refused("actions.execution_failed")) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-plugin-lifecycle.test.ts

- 原 tests/security-invariants-plugin-lifecycle.test.ts:124 → 删除。`` assert.deepEqual([one.version, one.state], ["1.0.0", "running"]) `` → —。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-plugin-lifecycle.test.ts:124。— → `` assert.deepEqual(await only(h), before) ``。安装状态、数据、修复和清理归于同一 UUID，相关运行时动作继续复核原安装代次与包内容。
- 新增 → 现 tests/security-invariants-plugin-lifecycle.test.ts:126。— → `` assert.equal((await only(h)).install_id, before.install_id) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-plugin-lifecycle.test.ts:127。— → `` assert.equal((await only(h)).version, "0.9.0") ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-plugin-lifecycle.test.ts:127 → 删除。`` assert.rejects(h.install(signedPackage(publisher)), refused("plugin.upgrade_required"), "the same version again") `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-lifecycle.test.ts:128 → 删除。`` unchanged() `` → —。安装状态、数据、修复和清理归于同一 UUID，相关运行时动作继续复核原安装代次与包内容。
- 原 tests/security-invariants-plugin-lifecycle.test.ts:129 → 删除。`` assert.rejects(h.install(signedPackage(publisher, upgrade(false), { version: "1.1.0" })), refused("plugin.upgrade_required"), "a package that does not say it can be upgraded to from this version") `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-lifecycle.test.ts:130 → 删除。`` unchanged() `` → —。安装状态、数据、修复和清理归于同一 UUID，相关运行时动作继续复核原安装代次与包内容。
- 原 tests/security-invariants-plugin-lifecycle.test.ts:133 → 删除。`` assert.rejects(h.install(signedPackage(other, undefined, { version: "2.0.0" })), refused("plugin.definition_conflict"), "another publisher's package of the same plugin") `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-lifecycle.test.ts:134 → 删除。`` assert.deepEqual(h.ledger.consents(PACKAGE_PLUGIN_ID), consents, "and no consent was recorded on the way") `` → —。安装状态、数据、修复和清理归于同一 UUID，相关运行时动作继续复核原安装代次与包内容。
- 原 tests/security-invariants-plugin-lifecycle.test.ts:135 → 删除。`` unchanged() `` → —。安装状态、数据、修复和清理归于同一 UUID，相关运行时动作继续复核原安装代次与包内容。
- 原 tests/security-invariants-plugin-lifecycle.test.ts:164 → 删除。`` assert.deepEqual(results, Object.fromEntries(Object.keys(results).map(name => [name, refusedUntouched])), "refused, with no package kept") `` → —。安装状态、数据、修复和清理归于同一 UUID，相关运行时动作继续复核原安装代次与包内容。
- 原 tests/security-invariants-plugin-lifecycle.test.ts:165 → 删除。`` assert.deepEqual(await only(h), installed, "the installation is as it was") `` → —。安装状态、数据、修复和清理归于同一 UUID，相关运行时动作继续复核原安装代次与包内容。
- 原 tests/security-invariants-plugin-lifecycle.test.ts:166 → 删除。`` assert.deepEqual(await notes(h), ["one"], "and so is its data") `` → —。安装状态、数据、修复和清理归于同一 UUID，相关运行时动作继续复核原安装代次与包内容。
- 原 tests/security-invariants-plugin-lifecycle.test.ts:303 → 删除。`` assert.rejects(h.install(signedPackage(publisher)), refused("plugin.upgrade_required"), "the same version again, after the quarantine") `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-lifecycle.test.ts:323 → 删除。`` assert.rejects(h.install(signedPackage(publisher)), refused("plugin.upgrade_required"), "the same version again, with the kept package gone") `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 新增 → 现 tests/security-invariants-plugin-lifecycle.test.ts:285。— → `` assert.rejects(h.install(codeBundle(publisher)), refused("plugin.package_missing"), "preview reports the missing retained bytes") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-plugin-owner-files.test.ts

- 原 tests/security-invariants-plugin-owner-files.test.ts:398 → 现 tests/security-invariants-plugin-owner-files.test.ts:394。`` assert.rejects( homeClient.invoke(homePerson, exportRef, { plugin_id: ownedId }), (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden", "cross-publisher Home DB ledger mismatch is refused", ) `` → `` assert.rejects( homeClient.invoke(homePerson, exportRef, { plugin_id: ownedId }), (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden", "a different UUID cannot own this library", ) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-plugin-project-database.test.ts

- 原 tests/security-invariants-plugin-project-database.test.ts:119 → 现 tests/security-invariants-plugin-project-database.test.ts:119。`` assert.equal(row?.publisher_signature, plugin.definition.manifest.publisher.signature, `${plugin.id}: recorded in the ledger at start`) `` → `` assert.equal(row?.plugin_id, plugin.definition.manifest.plugin_uuid, `${plugin.id}: recorded in the ledger at start`) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-plugin-trust-http.test.ts

- 原 tests/security-invariants-plugin-trust-http.test.ts:73 → 现 tests/security-invariants-plugin-trust-http.test.ts:73。`` assert.deepEqual([plugin.trust, plugin.publisher_signature, plugin.manifest_available, plugin.permissions.map(item => item.permission)], ["pinned", publisher.identity, true, ["storage:private"]]) `` → `` assert.deepEqual([plugin.plugin_id, plugin.manifest_available, plugin.permissions.map(item => item.permission)], [PACKAGE_PLUGIN_ID, true, ["storage:private"]]) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-trust-http.test.ts:74 → 现 tests/security-invariants-plugin-trust-http.test.ts:74。`` assert.equal(after.plugins.some(item => item.trust === "host"), true, "the plugins that ship with Molis Work are listed too, as such") `` → `` assert.equal(after.plugins.some(item => item.plugin_id !== PACKAGE_PLUGIN_ID), true, "the plugins that ship with Molis Work are listed too, as such") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-plugin-upgrade-steps.test.ts

- 原 tests/security-invariants-plugin-upgrade-steps.test.ts:197 → 现 tests/security-invariants-plugin-upgrade-steps.test.ts:197。`` assert.equal(install(false, legal).install.publisher_trust, "unsigned") `` → `` assert.equal(install(false, legal).install.state, "installed") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-plugin-upgrade-steps.test.ts:200 → 现 tests/security-invariants-plugin-upgrade-steps.test.ts:200。`` assert.equal(install(true, legal).install.publisher_trust, "host") `` → `` assert.equal(install(true, legal).install.state, "installed") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-project-metadata-sync.test.ts

- 原 tests/security-invariants-project-metadata-sync.test.ts:142 → 现 tests/security-invariants-project-metadata-sync.test.ts:142。`` assert.throws(()=>createPersonalCatalogRegistration(home,f.space.spaceId,'alice',()=>{},withMolisWorkProjectCatalog,'molis'),/不属于当前个人空间/) `` → `` assert.throws(()=>createPersonalCatalogRegistration(home, f.space.spaceId, 'alice', ()=>{}, withMolisWorkProjectCatalog),/不属于当前个人空间/) ``。同步选择只包含 UUID、集合与数据结构版本，剔除旧身份的字段比较。

### tests/security-invariants-registration-not-trust.test.ts

- 原 tests/security-invariants-registration-not-trust.test.ts:24 → 删除。`` assert.notEqual(install.publisher_trust, "host", "not vouched for as part of the build") `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-registration-not-trust.test.ts:51 → 现 tests/security-invariants-registration-not-trust.test.ts:50。`` assert.deepEqual(platform.runtime.list().filter(record => record.plugin_id === todo.manifest.plugin_uuid).map(record => record.publisher_trust), ["host"], "one installation under the id, the built-in's") `` → `` assert.deepEqual(platform.runtime.list().filter(record => record.plugin_id === todo.manifest.plugin_uuid).map(record => record.install_id), [todo.manifest.plugin_uuid], "one installation under the id, the built-in's") ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-running-plugin-text.test.ts

- 原 tests/security-invariants-running-plugin-text.test.ts:29 → 删除。`` assert.equal(runningPluginText(platform(), { ...release, signature: "other" }), null, "release signature") `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-runtime-sync.test.ts

- 原 tests/security-invariants-runtime-sync.test.ts:42 → 现 tests/security-invariants-runtime-sync.test.ts:42。`` assert.equal(runtime.list()[0]!.publisher_trust, 'unsigned') `` → `` assert.equal(runtime.list()[0]!.plugin_id, manifest.plugin_uuid) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-runtime-sync.test.ts:51 → 现 tests/security-invariants-runtime-sync.test.ts:51。`` assert.equal(binding.publisher_signature, a.manifest.publisher.signature) `` → `` assert.equal(binding.plugin_id, a.manifest.plugin_uuid) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-sandbox-agent-bodies.test.ts

- 原 tests/security-invariants-sandbox-agent-bodies.test.ts:81 → 现 tests/security-invariants-sandbox-agent-bodies.test.ts:79。`` assert.rejects(h.service.preview({ bundle: rawSigned(payload, publisher) }, previewWho), refusal) `` → `` assert.rejects(h.service.preview({ bundle: rawPackage(payload) }, previewWho), refusal) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-sandbox-agent-bodies.test.ts:93 → 现 tests/security-invariants-sandbox-agent-bodies.test.ts:91。`` assert.rejects(h.service.preview({ bundle: rawSigned(payload, publisher) }, previewWho), (error: unknown) => { assert.equal((error as { code?: string }).code, "plugin.declaration_invalid"); assert.match(String((error as Error).message), /方法声明不合法/); return true; }) `` → `` assert.rejects(h.service.preview({ bundle: rawPackage(payload) }, previewWho), (error: unknown) => { assert.equal((error as { code?: string }).code, "plugin.declaration_invalid"); assert.match(String((error as Error).message), /方法声明不合法/); return true; }) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-sandbox-agent-bodies.test.ts:138 → 现 tests/security-invariants-sandbox-agent-bodies.test.ts:136。`` assert.rejects(h.service.preview({ bundle: rawSigned(payload, publisher) }, previewWho), /不认识字段/) `` → `` assert.rejects(h.service.preview({ bundle: rawPackage(payload) }, previewWho), /不认识字段/) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-sandbox-agent-bodies.test.ts:156 → 现 tests/security-invariants-sandbox-agent-bodies.test.ts:154。`` assert.rejects(h.service.preview({ bundle: rawSigned(payload, publisher) }, previewWho), (error: unknown) => (error as Error).message === message) `` → `` assert.rejects(h.service.preview({ bundle: rawPackage(payload) }, previewWho), (error: unknown) => (error as Error).message === message) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-sandbox-owner-files.test.ts

- 原 tests/security-invariants-sandbox-owner-files.test.ts:512 → 删除。`` assert.throws(installLookalike, { code: pluginErrors.definition_conflict("x").code, message: /另一个发布者装上了/u }) `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:513 → 删除。`` assert.deepEqual(runtime.list(), installed, "the refusal writes no install record") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:516 → 删除。`` assert.throws(installLookalike, { code: pluginErrors.definition_conflict("x").code, message: /卸载时保留的数据/u }) `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:517 → 删除。`` assert.deepEqual(runtime.list(), kept, "the refusal writes no install record") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:518 → 删除。`` assert.equal(r.probe.contexts.length, 1, "no code was started for the lookalike") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:519 → 删除。`` assert.equal(readFileSync(join(r.root, "catalog.json"), "utf8"), "first publisher's data", "the kept files are as the first publisher left them") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:535 → 删除。`` assert.equal(readFileSync(join(r.root, "catalog.json"), "utf8"), "first publisher's data", `the first publisher's files are as it left them ${when}`) `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:537 → 删除。`` assert.notEqual(peer.install_id, r.install.install_id, "two signatures, two installations") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:540 → 删除。`` assert.rejects(r.project.runtime.upgrade({ install_id: peer.install_id, definition: withFiles, grants: next.permissions }), { code: pluginErrors.definition_conflict("x").code, message }) `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:541 → 删除。`` assert.deepEqual(r.project.runtime.list(), records, "the refused version change writes nothing") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:546 → 删除。`` assert.equal(r.project.runtime.get(peer.install_id).version, "1.0.0") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:552 → 删除。`` assert.equal(installLookalike().install_id, peer.install_id) `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:557 → 删除。`` assert.equal(again.install_id, r.install.install_id) `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:559 → 删除。`` assert.deepEqual(await r.ok(read("read", "catalog.json")), { text: "first publisher's data", byte_length: 22 }) `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:580 → 删除。`` assert.equal(runtime.get(first.install_id).holds_owner_files, true, "with no owner yet, the package that declares files becomes it") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:582 → 删除。`` assert.rejects(upgrade, { code: pluginErrors.definition_conflict("x").code, message: /另一个发布者装上了/u }) `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:584 → 删除。`` assert.equal(after.version, "1.0.0", "the refused version change wrote no row") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:585 → 删除。`` assert.equal(after.holds_owner_files, undefined, "and never became the folder's owner") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:586 → 删除。`` assert.equal(runtime.get(first.install_id).holds_owner_files, true) `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:597 → 删除。`` assert.equal(r.project.runtime.get(r.install.install_id).version, "1.1.0") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:598 → 删除。`` assert.equal(readFileSync(join(r.root, "catalog.json"), "utf8"), "earlier version's data", "the upgrade leaves the folder") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:600 → 删除。`` assert.equal(existsSync(r.root), false, "the folder goes with the rest of the plugin's data") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:603 → 删除。`` assert.equal(await r.ok(read("read", "catalog.json")), null) `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:617 → 删除。`` assert.equal(readFileSync(join(r.root, "catalog.json"), "utf8"), "first publisher's data", `the first publisher's files are as it left them ${when}`) `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:619 → 删除。`` assert.notEqual(peer.install_id, r.install.install_id) `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:623 → 删除。`` assert.equal(installLookalike().install_id, peer.install_id) `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:631 → 删除。`` assert.deepEqual(await r.ok(read("read", "catalog.json")), { text: "first publisher's data", byte_length: 22 }) `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:650 → 删除。`` assert.equal(existsSync(r.root), false, "the folder the person chose to discard goes at once, though another publisher's package is installed under the UUID") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:651 → 删除。`` assert.equal(r.project.runtime.get(peer.install_id).state, "installed", "the other publisher's package stays as it was") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:656 → 删除。`` assert.equal(r.project.runtime.get(peer.install_id).version, "1.1.0", "with no owner, the other publisher's version that declares files goes ahead") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:657 → 删除。`` assert.equal(existsSync(r.root), false, "and nothing of the discarded data is there for it") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:679 → 删除。`` assert.rejects(async () => attempt(), { code: pluginErrors.definition_conflict("x").code, message: /卸载时保留的数据/u }) `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:680 → 删除。`` assert.deepEqual(r.project.runtime.list(), records, "the refusal writes nothing") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:688 → 删除。`` assert.equal(r.project.runtime.get(peer.install_id).version, "1.0.0") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:689 → 删除。`` assert.equal(readFileSync(join(r.root, "catalog.json"), "utf8"), "first publisher's data", "the kept files are as the first publisher left them") `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:694 → 删除。`` assert.equal(again.install_id, r.install.install_id) `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:696 → 删除。`` assert.deepEqual(await r.ok(read("read", "catalog.json")), { text: "first publisher's data", byte_length: 22 }) `` → —。旧用例用同 UUID、两位发布者构造两个同时持有目录的安装。UUID 唯一后无法形成该状态。不同 UUID 的目录隔离、保留数据、链接拒绝、清理失败与重试仍由同文件的独立用例检查。

### tests/security-invariants-sandbox-signed-resources.test.ts

- 原 tests/security-invariants-sandbox-signed-resources.test.ts:214 → 现 tests/security-invariants-sandbox-signed-resources.test.ts:214。`` assert.rejects(r.install(partitionBundle(newPublisher())), { code: "plugin.definition_conflict" }) `` → `` assert.rejects(r.install(partitionBundle(packageAuthor())), { code: "plugin.definition_conflict" }) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### tests/security-invariants-signed-surface-slots.e2e.test.ts

- 原 tests/security-invariants-signed-surface-slots.e2e.test.ts:41 → 现 tests/security-invariants-signed-surface-slots.e2e.test.ts:41。`` assert.throws(() => verifyPluginPackageSignature(changed), { code: "plugin.signature_invalid" }) `` → `` assert.notEqual(pluginPackageDigest(changed.payload), pluginPackageDigest(bundle.payload), "the reviewed page bytes are part of the package digest") ``。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。

### tests/security-invariants-skill-authoring-ownership.test.ts

- 原 tests/security-invariants-skill-authoring-ownership.test.ts:51 → 删除。`` assert.rejects(service.save({ name: "mine", description: "用户要mine时使用。", applies_to: "assistant", body: "# mine", scope: "project" }, { project_id: "project-a", actor_id: "person" }, {} as never), (error: { code?: string }) => error.code === "skills.authored_unknown") `` → —。本人技能编辑入口按实际本机写入来源认领。普通包同 UUID、同展示版本无法借此进入编辑路径，预览、卸载的副作用分别核对。
- 原 tests/security-invariants-skill-authoring-ownership.test.ts:54 → 删除。`` assert.deepEqual([signed, removed], [0, 0], "nothing was signed or taken off") `` → —。本人技能编辑入口按实际本机写入来源认领。普通包同 UUID、同展示版本无法借此进入编辑路径，预览、卸载的副作用分别核对。
- 新增 → 现 tests/security-invariants-skill-authoring-ownership.test.ts:43。— → `` assert.rejects(service.save({ name: "mine", description: "用户要mine时使用。", applies_to: "assistant", body: "# mine", scope: "project" }, { project_id: "project-a", actor_id: "person" }, {} as never), { code: "skills.authored_unknown" }) ``。本人技能编辑入口按实际本机写入来源认领。普通包同 UUID、同展示版本无法借此进入编辑路径，预览、卸载的副作用分别核对。
- 新增 → 现 tests/security-invariants-skill-authoring-ownership.test.ts:45。— → `` assert.deepEqual([previews, removals], [0, 0]) ``。本人技能编辑入口按实际本机写入来源认领。普通包同 UUID、同展示版本无法借此进入编辑路径，预览、卸载的副作用分别核对。
- 原 tests/security-invariants-skill-authoring-ownership.test.ts:103 → 现 tests/security-invariants-skill-authoring-ownership.test.ts:91。`` assert.equal(signCalls, 0, "refused confirm must not sign") `` → `` assert.equal(previews, 0, "refused confirm must not prepare an install") ``。本人技能编辑入口按实际本机写入来源认领。普通包同 UUID、同展示版本无法借此进入编辑路径，预览、卸载的副作用分别核对。
- 原 tests/security-invariants-skill-authoring-ownership.test.ts:109 → 现 tests/security-invariants-skill-authoring-ownership.test.ts:97。`` assert.equal(signCalls, 1) `` → `` assert.equal(previews, 1) ``。本人技能编辑入口按实际本机写入来源认领。普通包同 UUID、同展示版本无法借此进入编辑路径，预览、卸载的副作用分别核对。

### tests/security-invariants-skill-import.test.ts

- 原 tests/security-invariants-skill-import.test.ts:98 → 删除。`` assert.equal(publisherKeyId(), null, "no signing identity was created") `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-skill-import.test.ts:99 → 删除。`` assert.equal(signOutcomes.some(outcome => outcome.ok), false, "no signing completed") `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-skill-import.test.ts:178 → 删除。`` assert.deepEqual([first.package.version, first.package.installed_version], ["1.0.0", null]) `` → —。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-skill-import.test.ts:179 → 删除。`` assert.equal((await h.service.confirm({ preview_id: first.preview_id, skill_ids: ["notes"], scope: "project" }, who)).version, "1.0.0") `` → —。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-skill-import.test.ts:181 → 删除。`` assert.ok(sealed, "the confirmation created this Home's sealed publisher identity") `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-skill-import.test.ts:185 → 删除。`` assert.deepEqual([second.package.version, second.package.installed_version], ["2.0.0", "1.0.0"]) `` → —。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-skill-import.test.ts:186 → 删除。`` assert.equal(upgraded.version, "2.0.0", "the version the confirmation installs is the one the preview named") `` → —。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-skill-import.test.ts:198 → 删除。`` assert.deepEqual(result, { plugin_id: first.package.plugin_id, version: "1.0.0", publisher_key_id: h.publisherKeyId() }) `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 新增 → 现 tests/security-invariants-skill-import.test.ts:170。— → `` assert.deepEqual(result, { plugin_id: first.package.plugin_id, version: "1.0.0" }) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-skill-import.test.ts:300 → 现 tests/security-invariants-skill-import.test.ts:272。`` assert.deepEqual(contentPackagePayload({ plugin_uuid: "aa3e670a-4aa5-43ff-869d-b039ad24b771", version: "1.0.0", name: "打包的技能", scope: "project", publisher: { publisher_id: "example", signature: publisher.identity }, skills: [skillFromFolder(files)] }), bundle.payload) `` → `` assert.deepEqual(contentPackagePayload({ plugin_uuid: "aa3e670a-4aa5-43ff-869d-b039ad24b771", version: "1.0.0", name: "打包的技能", scope: "project", publisher: { publisher_id: "example" }, skills: [skillFromFolder(files)] }), bundle.payload) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-skill-import.test.ts:303 → 删除。`` assert.equal(verifyPluginPackageSignature(signed).key_id, publisher.identity) `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 新增 → 现 tests/security-invariants-skill-import.test.ts:274。— → `` assert.equal(parsePluginPackage(bundle).payload.manifest.plugin_uuid, bundle.payload.manifest.plugin_uuid) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-skill-import.test.ts:347 → 删除。`` assert.equal(result.publisher_key_id, priorKey, "signed with the Home's existing publishing identity") `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-skill-import.test.ts:348 → 删除。`` assert.ok(signChecks.length > 0, "the import entered the shared signing action with this person's authority") `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-skill-import.test.ts:349 → 删除。`` assert.deepEqual([...new Set(signChecks)], [signing.provider_id]) `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-skill-import.test.ts:365 → 删除。`` assert.equal(existsSync(identityPath(h.home)), false) `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-skill-import.test.ts:367 → 删除。`` assert.equal(existsSync(identityPath(h.home)), false, "a caller without signing authority cannot repair the metadata") `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-skill-import.test.ts:371 → 删除。`` assert.equal(await readFile(identityPath(h.home), "utf8"), metadata) `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-skill-import.test.ts:374 → 删除。`` assert.deepEqual(upgraded.manifest.upgrade_compatibility?.compatible_from_versions, ["1.0.0"]) `` → —。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-skill-import.test.ts:332。— → `` assert.equal(upgraded.manifest.plugin_uuid, next.plugin_id) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-skill-import.test.ts:423 → 删除。`` assert.equal(existsSync(identityPath(h.home)), false, "a rejected final package never restores publisher metadata") `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-skill-import.test.ts:424 → 现 tests/security-invariants-skill-import.test.ts:380。`` assert.deepEqual(new PluginPackageStore(h.home).releases(pluginId, publisher_key_id).map(pkg => pkg.manifest.version), ["9.0.0"]) `` → `` assert.deepEqual(new PluginPackageStore(h.home).releasesOf(pluginId).map(pkg => pkg.manifest.version), ["9.0.0"]) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-skill-import.test.ts:453 → 删除。`` assert.equal(h.signOutcomes.some(outcome => outcome.ok), false, "the nested signing action never returned a preview") `` → —。移除包签名、公钥与本 Home 签包动作。保留适用的预览、资源及权限验证。
- 原 tests/security-invariants-skill-import.test.ts:454 → 删除。`` assert.equal(h.publisherKeyId(), null, "a cancelled source read never creates a signing identity") `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-skill-import.test.ts:479 → 删除。`` assert.deepEqual(retained.map(pkg => pkg.manifest.methods!.map(method => [method.skill_id, method.version, method.applies_to])), [ [["notes", 1, "both"], ["plain", 1, "assistant"]], [["notes", 2, "both"], ["plain", 2, "coding"]], [["plain", 3, "assistant"]], [["notes", 2, "both"], ["plain", 3, "assistant"]], ]) `` → —。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-skill-import.test.ts:483 → 删除。`` assert.match(retained[0]!.agentBodies![0]!.body, /按步骤做/u, "the retained first release is unchanged") `` → —。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-skill-import.test.ts:485 → 删除。`` assert.equal(upgraded.version, "5.0.0") `` → —。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 原 tests/security-invariants-skill-import.test.ts:486 → 删除。`` assert.deepEqual(h.packages.load(upgraded.plugin_id, first.publisher_key_id, upgraded.version).packaged!.manifest.upgrade_compatibility?.compatible_from_versions, ["2.0.0"]) `` → —。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 新增 → 现 tests/security-invariants-skill-import.test.ts:434。— → `` assert.equal(kept.packaged.manifest.version, fourth.version) ``。安装记录选择经确认的包内容，重复导入及替换按 UUID 与整包内容判断。
- 新增 → 现 tests/security-invariants-skill-import.test.ts:435。— → `` assert.deepEqual(kept.packaged.manifest.methods!.map(method => method.skill_id).sort(), ["notes", "plain"]) ``。保留字节、清单、路径及存储边界，在无签名包上检查。

### tests/security-invariants-surface-installation.test.ts

- 原 tests/security-invariants-surface-installation.test.ts:69 → 现 tests/security-invariants-surface-installation.test.ts:69。`` assert.equal(new PluginPackageStore(home).scopeOf(pluginId, publisher), undefined) `` → `` assert.equal(new PluginPackageStore(home).record(pluginId), null) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-surface-installation.test.ts:157 → 现 tests/security-invariants-surface-installation.test.ts:157。`` assertAbsent(h.home, deniedId, deniedOwner.identity, () => recordOf(deniedId)) `` → `` assertAbsent(h.home, deniedId, () => recordOf(deniedId)) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。
- 原 tests/security-invariants-surface-installation.test.ts:167 → 现 tests/security-invariants-surface-installation.test.ts:167。`` assertAbsent(h.home, deniedId, deniedOwner.identity, () => recordOf(deniedId)) `` → `` assertAbsent(h.home, deniedId, () => recordOf(deniedId)) ``。决定 70 将插件安装与所有权归于 UUID，作者只用于显示。

### 循环断言的输入变化

- 原 tests/security-invariants-bundled-packages.test.ts:134。`` for (const [plugin_id, code] of [["ff809ece-496a-460a-bd78-8520e0fd2b05", "plugin.package_invalid"], ["4d5587e9-8f38-4cfb-bfa1-3115dbacea8c", "plugin.signature_invalid"], ``。随带包列表保留格式、资源、UUID 拒绝，用应用包内容取代密钥拒绝。
- 现 tests/security-invariants-bundled-packages.test.ts:133。`` for (const [plugin_id, code] of [["ff809ece-496a-460a-bd78-8520e0fd2b05", "plugin.package_invalid"], ``。随带包列表保留格式、资源、UUID 拒绝，用应用包内容取代密钥拒绝。
- 原 tests/security-invariants-in-process.test.ts:75。`` for (const signature of ["inproc-label", FINGERPRINT]) { ``。宿主进程仍只接受登记对象，来源名称或指纹形状不会授予权限。
- 原 tests/security-invariants-install-identity.test.ts:65。`` for (const signature of ["someone", `ed25519:sha256:${"a".repeat(64)}`, "host-label"]) h.refused(() => install(h.runtime, shipped, signature)); ``。宿主进程仍只接受登记对象，来源名称或指纹形状不会授予权限。
- 现 tests/security-invariants-install-identity.test.ts:65。`` for (const signature of ["someone", "a".repeat(64), "host-label"]) h.refused(() => install(h.runtime, shipped, signature)); ``。宿主进程仍只接受登记对象，来源名称或指纹形状不会授予权限。
- 原 tests/security-invariants-package-install-sheet.e2e.test.ts:227。`` for (const [name, bundle, copy, phase] of [["signature", badSignature, bad, 0], ["start", broken, start, 2]] as const) { ``。旧签名拒绝替换为真实的无效路径或清单拒绝，安装和启动错误分支保留。
- 现 tests/security-invariants-package-install-sheet.e2e.test.ts:227。`` for (const [name, bundle, copy, phase] of [["invalid-path", invalidPath, bad, 0], ["start", broken, start, 2]] as const) { ``。旧签名拒绝替换为真实的无效路径或清单拒绝，安装和启动错误分支保留。
- 原 tests/security-invariants-plugin-install-cli.test.ts:72。`` for (const [bundle, code] of [[unsigned, "plugin.signature_invalid"], [altered, "plugin.signature_invalid"], [notInTheFormat, "plugin.declaration_invalid"]] as const) { ``。旧签名拒绝替换为真实的无效路径或清单拒绝，安装和启动错误分支保留。
- 现 tests/security-invariants-plugin-install-cli.test.ts:71。`` for (const [bundle, code] of [[altered, "plugin.package_invalid"], [notInTheFormat, "plugin.declaration_invalid"]] as const) { ``。旧签名拒绝替换为真实的无效路径或清单拒绝，安装和启动错误分支保留。
- 原 tests/security-invariants-plugin-install.test.ts:109。`` for (const [candidate, code] of [ ``。用例参数随 UUID 和包内容变化。
- 原 tests/security-invariants-plugin-install.test.ts:118。`` for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) { ``。用例参数随 UUID 和包内容变化。
- 原 tests/security-invariants-plugin-install.test.ts:204。`` for (const stage of ["identity", "preview"] as const) for (const denial of ["cancelled", "forbidden"] as const) { ``。用例参数随 UUID 和包内容变化。
- 现 tests/security-invariants-plugin-install.test.ts:110。`` for (const denial of ["cancelled", "forbidden"] as const) { ``。用例参数随 UUID 和包内容变化。
- 原 tests/security-invariants-plugin-install.test.ts:215。`` for (let index = 1; index < 16; index++) await h.service.preview({ bundle }, who); ``。用例参数随 UUID 和包内容变化。
- 现 tests/security-invariants-plugin-install.test.ts:116。`` for (let i = 1; i < 16; i++) await h.service.preview({ bundle }, who); ``。用例参数随 UUID 和包内容变化。
- 原 tests/security-invariants-plugin-install.test.ts:326。`` for (const [candidate, code, message] of [ ``。用例参数随 UUID 和包内容变化。
- 原 tests/security-invariants-plugin-install.test.ts:497。`` for (const id of ids) results[id] = await h.service.preview({ bundle: signedPackage(publisher, undefined, { pluginId: id }) }, who) ``。用例参数随 UUID 和包内容变化。
- 现 tests/security-invariants-plugin-install.test.ts:424。`` for (const id of ids) results[id] = await h.service.preview({ bundle: codeBundle(publisher, undefined, { pluginId: id }) }, who) ``。用例参数随 UUID 和包内容变化。
- 原 tests/security-invariants-plugin-lifecycle.test.ts:320。`` for (const file of await readdir(kept)) await unlink(join(kept, file)); ``。用例参数随 UUID 和包内容变化。
- 现 tests/security-invariants-plugin-lifecycle.test.ts:282。`` for (const dir of await readdir(kept)) await rm(join(kept, dir), { recursive: true }); ``。用例参数随 UUID 和包内容变化。
- 原 tests/security-invariants-running-plugin-text.test.ts:32。`` for (const field of ["state", "plugin_id", "installation_generation", "version", "publisher_signature", "manifest_digest"]) { ``。用例参数随 UUID 和包内容变化。
- 现 tests/security-invariants-running-plugin-text.test.ts:31。`` for (const field of ["state", "plugin_id", "installation_generation", "version", "manifest_digest"]) { ``。用例参数随 UUID 和包内容变化。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:506。`` for (const scope of ["project", "home"] as const) test(`S-64 RAC-357-U1 ${scope}: another publisher's package with the same UUID never gets the files the first publisher's installation wrote or kept`, { timeout: 90_000 }, async t => { ``。两个发布者同时拥有同一 UUID 的组合被删除，跨 UUID 隔离仍保留。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:526。`` for (const scope of ["project", "home"] as const) test(`S-64 RAC-357-U1 ${scope}: another publisher's package that declares no files is refused a version that declares them, and an uninstall of it that keeps nothing leaves the first publisher's files`, { timeout: 90_000 }, async t => { ``。两个发布者同时拥有同一 UUID 的组合被删除，跨 UUID 隔离仍保留。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:565。`` for (const scope of ["project", "home"] as const) test(`S-64 RAC-357-U1 ${scope}: a version that starts declaring files is refused when, while it waited for the running version to stop, another publisher's package that declares them was installed`, { timeout: 90_000 }, async t => { ``。两个发布者同时拥有同一 UUID 的组合被删除，跨 UUID 隔离仍保留。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:591。`` for (const scope of ["project", "home"] as const) test(`S-64 RAC-357-U1 ${scope}: an uninstall that keeps nothing, of a version that stopped declaring files, still removes the files an earlier version wrote`, { timeout: 90_000 }, async t => { ``。两个发布者同时拥有同一 UUID 的组合被删除，跨 UUID 隔离仍保留。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:609。`` for (const scope of ["project", "home"] as const) test(`S-64 RAC-357-U1 ${scope}: after the first publisher's version stops declaring files, an uninstall of another publisher's package that keeps nothing leaves the first publisher's files`, { timeout: 90_000 }, async t => { ``。两个发布者同时拥有同一 UUID 的组合被删除，跨 UUID 隔离仍保留。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:638。`` for (const scope of ["project", "home"] as const) for (const stopped of [false, true]) ``。两个发布者同时拥有同一 UUID 的组合被删除，跨 UUID 隔离仍保留。
- 原 tests/security-invariants-sandbox-owner-files.test.ts:663。`` for (const scope of ["project", "home"] as const) for (const stopped of [false, true]) ``。两个发布者同时拥有同一 UUID 的组合被删除，跨 UUID 隔离仍保留。

### OAuth 参数组合覆盖逐项说明

- 原 tests/security-invariants-connector-oauth-callback.test.ts:185 在第 176 行“只改作者”的组合要求回调拒绝。现 tests/security-invariants-connector-oauth-callback.test.ts:196、:197 改验回调成功并读回同一条连接。原拒绝仍用于停用、换安装、换插件 UUID 和换方法。
- 原 tests/security-invariants-connector-oauth-callback.test.ts:186 在第 176 行“只改作者”的组合要求零网络请求。现 tests/security-invariants-connector-oauth-callback.test.ts:196、:197 改验回调成功并读回同一条连接。原拒绝仍用于停用、换安装、换插件 UUID 和换方法。
- 原 tests/security-invariants-connector-oauth-callback.test.ts:187 在第 176 行“只改作者”的组合要求授权状态为 failed。现 tests/security-invariants-connector-oauth-callback.test.ts:196、:197 改验回调成功并读回同一条连接。原拒绝仍用于停用、换安装、换插件 UUID 和换方法。
- 原 tests/security-invariants-connector-oauth-callback.test.ts:188 在第 176 行“只改作者”的组合要求连接、配置和凭据零写入。现 tests/security-invariants-connector-oauth-callback.test.ts:196、:197 改验回调成功并读回同一条连接。原拒绝仍用于停用、换安装、换插件 UUID 和换方法。
- 原 tests/security-invariants-connector-oauth-callback.test.ts:190 在第 176 行“只改作者”的组合要求失败后旧 state 不可再用。现 tests/security-invariants-connector-oauth-callback.test.ts:196、:197 改验回调成功并读回同一条连接。原拒绝仍用于停用、换安装、换插件 UUID 和换方法。
- 原 tests/security-invariants-oauth-shared-refresh.test.ts:446 在第 439 行“只改作者”的两个令牌状态组合要求安装时存在绑定。删除这两个组合。现 tests/security-invariants-oauth-shared-refresh.test.ts:448 对无绑定、其他插件 UUID 和其他端点仍逐项验证；授权时的允许路径见前项。
- 原 tests/security-invariants-oauth-shared-refresh.test.ts:452 在第 439 行“只改作者”的两个令牌状态组合要求请求被拒。删除这两个组合。现 tests/security-invariants-oauth-shared-refresh.test.ts:454 对无绑定、其他插件 UUID 和其他端点仍逐项验证；授权时的允许路径见前项。
- 原 tests/security-invariants-oauth-shared-refresh.test.ts:453 在第 439 行“只改作者”的两个令牌状态组合要求刷新令牌和访问令牌均不发出。删除这两个组合。现 tests/security-invariants-oauth-shared-refresh.test.ts:455 对无绑定、其他插件 UUID 和其他端点仍逐项验证；授权时的允许路径见前项。
- 原 tests/security-invariants-oauth-shared-refresh.test.ts:454 在第 439 行“只改作者”的两个令牌状态组合要求标记需要重新授权。删除这两个组合。现 tests/security-invariants-oauth-shared-refresh.test.ts:456 对无绑定、其他插件 UUID 和其他端点仍逐项验证；授权时的允许路径见前项。
- 原 tests/security-invariants-oauth-shared-refresh.test.ts:455 在第 439 行“只改作者”的两个令牌状态组合要求凭据保持原值。删除这两个组合。现 tests/security-invariants-oauth-shared-refresh.test.ts:457 对无绑定、其他插件 UUID 和其他端点仍逐项验证；授权时的允许路径见前项。
