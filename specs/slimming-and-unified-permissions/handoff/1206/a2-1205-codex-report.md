# 第 113 批 A 线第二写手交接报告

**部分完成，当前不能合并。** 角色已改为按稳定 ID 保存、读取当前内容。记忆的批量修改、按空间清理和按会话清理已改成一条公开命令。两份原封保留的受保护测试在类型检查时报错，另有记忆编译错误、分类纠正缺撤销、边界门禁失败和旧测试调用方待改。我按约定停止改源码。C-09 尚无本次运行通过的证据。

工作树是 `/Users/yijun/code/molis-work/.claude/worktrees/113-a2-1205`，分支是 `a/113-a2-roles-memory`，基线为 `6c88b6ca62`。以下“旧行”均指这个提交。“现行”指当前未提交的工作树。沿用本批总规格 §5.3、§5.6、§5.8、§5.9、113-6 与 SLIM-08。

## 停线原因与统筹需要定的事

1. **角色隔离规则。** `tests/security-invariants-character-role-scope.test.ts:42` 同时检验成员与原件必须相符、虚构版本必须读不到，48–49 行还直接构造不存在的成员版和个人版。现行合同已删除 `CharacterRoleVersionRef`、`member_version` 和个人角色的 `version`。类型检查在 6、35、48、49 等行报错。现行 `docs/system/security-invariants/S-character-role-scope.md:5` 明文要求“版本没存过或已被移出删除，一律读不到”，同时还要求同一会话跨轮沿用钉住的版本。请统筹裁定这条旧规如何随 SLIM-08 更新。建议继续断言跨人、跨项目、成员与原件错配及删除后的读取都被拒，并分别验证“在跑的一轮保留启动内容”和“下一轮读最新内容”。
2. **S-18 撤权。** `tests/security-invariants-plugin-original-caller.test.ts:279` 将调用方在途撤权或取消注入角色发布到成果库的最后一步。293、302、305 行调用已删的 `publish`，静态检查明确报错。请统筹确定将这个场景迁到当前公开保存动作的最终业务写入，并继续断言撤权、取消后角色内容和外部副作用都没有变化。新增的事务回滚单测只覆盖其中一层。
3. **C-08 的真实删除入口需要端到端核实。** 当前对非本人调用方，仅可逆编辑能走已授权路径。批量遗忘和范围清空仍检查本人；工作台的批量删除及清空按钮会直接发命令，单条永久删除仍有既有确认框。请统筹在真实宿主核实可信本人选择和统一动作服务的不可逆删除链。永久遗忘不会保留正文供撤销，通常的编辑或停用可以经现有撤销机制恢复。

两份受保护测试的文件和断言均未修改。这里的红是针对实际测试源码的 TypeScript 报错。测试运行器启动时被沙箱拦下，未得到 S- 用例的 TAP 执行结果。也没有申请放宽隔离、跳过断言或修改门禁。

## 1　角色只保留当前内容

个人原件的 SQLite 基线只保存当前记录。项目成员按原件 ID、逐段覆盖值和上次确认的原文计算跟随状态，延续 §5.9 的“跟随原件 / 保留本项目这版 / 看差异”（总规格第 981 行）。新一轮从当前角色取内容，启动时拿到的内容供本轮使用。移除了发布、历史、回退动作、固定成果、角色版本引用及相关选择界面。原件与成员保存复用工作台 `window.molisToast(..., { undo })`，回调再走正常保存入口。运行未实测。

`apps/local-host/src/characters-host.ts:44` 使用现有 `capability.assetEdit("character", id)` 查询 UnifiedPermissionService。`modules/characters/src/action-handlers.ts:191` 将操作和提交前复核放在同一事务内。没有新建权限表。使用者包括助理、Agent 启动、Coding、能力包与本机导入/执行。编辑中的页面草稿缓存用于窗口恢复，已经撤掉持久化草稿发布流程。角色的资产版本与动作协议的版本属于不同字段。

## 2　记忆由一次命令提交

`memory.batch.change`、`memory.scope.clear` 和 `memory.session.clear` 收到所选条目或范围即可提交。公开管理合同和 HTTP 消费者移除了 `preview_id` 及清理确认用的 `fingerprint`。失败重试按原操作 ID 读取已选条目，保留 SDK 的固定身份、原始操作决定和清理回执，以避免新增的记忆被上一次清理误删。`apps/local-host/src/memory/memory-backend.ts:62` 和 `horizontal/memory/src/backend.ts:41` 仍有 Prologue SDK 的内部选取和提交方法。它们在同一次公开请求中调用，调用方无需拿预览票据回来确认。

工作台移除了批量选择的 100 条上限，服务和合同上限一起删除。普通正文与属性编辑记录可恢复的原始版本，原先活跃的条目被批量停用后会返回逐条撤销所需的变动 ID。`apps/workbench/src/settings-memory.ts:344` 复用平台 Toast。`apps/local-host/src/memory/memory-host.ts:256` 让获准的调用方在实际编辑时经统一权限服务复核。已授权调用、撤权以及重试的运行效果待验证。

总规格 §5.3 第 482 行写“全部 12 类用户自有资产统一改为**一步直存秒生效（行动即授权）＋ 一键撤销 Toast**”，483 行写“⑥ 记忆（去两步 `preview→apply` 与 7 下拉矩阵）”。§5.9 未找到“AI 发起大批量改动需要按数量再确认”的例外。本次没有设置 AI 数量阈值。需求只点名记忆编辑及预览确认路径，其他记忆管理设置未另作改版。

**未完成的撤销路径。** 工作台 `apps/workbench/src/settings-memory-editors.ts:125` 修改正式分类会调用 `reclassify`。`horizontal/memory/src/edits.ts:177` 仍写 `undo: null`，因此这一入口保存后不能撤销。正文编辑用例调用的是 `update`，不能证明分类纠正入口已经通过。

## 3　基线、动作和合同

直接改了 `modules/characters/src/open.ts` 与 `role-schema.ts` 建库基线，未写迁移或旧格式兼容。公开合同发生变化的消费者已改到角色原件、成员、当前运行内容及记忆单步命令，测试与部分说明里的旧引用仍待清理。运行 `pnpm api:update` 成功，生成六份快照。`docs/system/CONTRACT-CHANGES.md:689` 追加了本批一条变更记录。

## 4　回归用例

| 现行测试位置 | 写入的断言 |
| --- | --- |
| `tests/characters-module.test.ts:47` | 同一原件和成员 ID 保存后读到新内容，已经取到的本轮内容保留旧值。个人引用和成员引用的完整形状均无角色版本。 |
| `tests/characters-module.test.ts:79` | 模拟行已更新、事务提交前撤权，最终返回拒绝且重读角色与保存前相同。 |
| `tests/memory-management-forgetting.test.ts:92` | 一次批量操作只停用选中项，随后逐条撤销，后加入的条目不受影响。 |
| `tests/memory-management-forgetting.test.ts:276` | 直接编辑后从后端读新正文，撤销后从管理入口读回原正文和类型。 |

已有的中断重试、跨范围处理、原始 SDK 决定及历史列表用例部分换用了新命令。上述四处均是已写入的断言，沙箱内没有获得运行通过结果。尚缺真实 UI 分类纠正撤销、批量数量超过 100、授权调用方撤权/停用后的端到端证据。

## 文件清单

下列为相对上述工作树的完整 `git diff HEAD --name-only`。各组共享的文件只列一处。第 3 组包含两条功能共同使用的三语资源。

**1　角色及使用者（59 个文件）**

- `apps/local-host/src/`　`agent-host-composition.ts`、`artifact-display-words.ts`、`artifact-type-registry.ts`、`automation-candidates.ts`、`character-native-execution.ts`、`characters-host.ts`、`characters-http.ts`、`declared-types.ts`、`platform-sync-catalog.ts`、`project-host.ts`
- `apps/local-host/src/assistant/`　`assistant-http.ts`、`assistant-present.ts`、`assistant-service.ts`、`assistant-work-reads.ts`
- `apps/workbench/src/`　`settings-agent-diagnostics.ts`
- `apps/workbench/src/browser/characters/`　`client.ts`、`common.ts`、`drafts.ts`、`drawer.ts`、`import-client.ts`、`import-files.ts`、`task-picker.ts`、`view.ts`
- `apps/workbench/src/browser/kit/`　`details.ts`、`states.ts`
- `apps/workbench/src/characters/`　`import-ui.ts`、`styles.ts`、`ui.ts`
- `apps/workbench/src/scripts/client/`　`assistant-conversation.ts`
- `horizontal/agent-host/src/`　`character-import.ts`、`index.ts`、`run-start.ts`、`subagent-authority.ts`
- `horizontal/agent-host/src/adapters/`　`prologue-run-start.ts`
- `modules/characters/`　`README.md`
- `modules/characters/src/`　`action-bindings.ts`、`action-handlers.ts`、`actions.ts`、`agent-actions.ts`、`artifact-preview.ts（删除）`、`import-preview.ts`、`imports.ts`、`open.ts`、`publications.ts（删除）`、`replication.ts`、`repository.ts`、`role-schema.ts`、`roles.ts`、`runs.ts`、`service.ts`
- `plugins/native/coding/locales/`　`en.json`、`ja.json`、`zh.json`
- `plugins/native/coding/src/`　`character-source.ts`、`report.ts`、`start-round.ts`
- `plugins/native/coding/src/browser/main/`　`mount-events.ts`、`run-facts.ts`、`shapes.ts`

**2　记忆服务、宿主和工作台（13 个文件）**

- `apps/local-host/src/memory/`　`memory-backend.ts`、`memory-effect.ts`、`memory-host.ts`
- `apps/workbench/src/`　`settings-memory-editors.ts`、`settings-memory.ts`
- `docs/horizontal/`　`memory.md`
- `horizontal/memory/`　`README.md`
- `horizontal/memory/src/`　`batch.ts`、`edits.ts`、`operations.ts`、`scope-commands.ts`、`service.ts`、`session-clear.ts`

**3　合同、快照及共用三语资源（18 个文件）**

- `apps/workbench/resources/locales/`　`en.json`、`ja.json`、`zh.json`
- `docs/system/`　`CONTRACT-CHANGES.md`
- `packages/contracts/src/modules/`　`character-role-scope.ts`、`characters.ts`
- `packages/contracts/src/platform/`　`dom-events.ts`、`kit-report.ts`
- `packages/contracts/src/services/`　`agent-host-start.ts`、`assistant.ts`、`memory-session.ts`、`memory.ts`
- `tooling/gates/api/contracts/modules/`　`characters.txt`
- `tooling/gates/api/contracts/platform/`　`dom-events.txt`、`kit-report.txt`
- `tooling/gates/api/contracts/services/`　`agent-host.txt`、`assistant.txt`、`memory.txt`

**4　测试和测试 fixture（8 个文件）**

- `tests/`　`characters-module.test.ts`、`memory-clear-restart.test.ts`、`memory-management-forgetting.test.ts`、`memory-management-page-http.test.ts`、`memory-operations-discovery.test.ts`、`memory-service-cas.test.ts`、`memory-session-clear.test.ts`
- `tests/fixtures/`　`parameterless-reads.ts`

## 旧基线删除点

| 旧位置 | 删除的内容 |
| --- | --- |
| `packages/contracts/src/modules/characters.ts:84`、`:86`、`:89`、`:95`、`:182` | `CHARACTER_ARTIFACT_TYPE`、`CHARACTER_PUBLISHER_SIGNATURE`、`characterArtifactPreviewAction`、`CHARACTER_ARTIFACT_PRODUCER`、`VERSION_READERS`。当前内容动作有自己的读者集合。 |
| `packages/contracts/src/modules/character-role-scope.ts:11`、`:16`、`:91`；`modules/characters/src/actions.ts:13`、`:14`、`:19` | 个人/项目的固定版引用和 `CHARACTER_ROLE_VERSION_REF_SCHEMA`，写入必须附正版本的 Schema、固定成果引用 Schema、草稿必填的 `revision`。 |
| `packages/contracts/src/modules/characters.ts:226`、`:234`；`modules/characters/src/actions.ts:41`、`:46`、`:59`、`:71`、`:72` | 版本列表、恢复、发布、以草稿或发布版本身份取文件的原入口。当前角色及其导入来源改用原件 ID。 |
| `modules/characters/src/role-schema.ts:7`、`:17`、`:21`；`modules/characters/src/open.ts:23`、`:26`、`:37` | `character_versions`、`character_member_versions`、成员版本/修订号、`character_drafts` 基线及运行记录里的固定成果版本等。 |
| `modules/characters/src/roles.ts:60`、`:66`、`:72`、`:162`、`:184`；`modules/characters/src/publications.ts:1`、`modules/characters/src/artifact-preview.ts:1` | 固定版读取、历史枚举、保存快照、成员修订号与原件版比对。发布与固定成果预览两个文件删除。 |
| `horizontal/memory/src/batch.ts:31`；`packages/contracts/src/services/memory.ts:658`；`apps/workbench/src/settings-memory.ts:555` | 服务的 `request.items.length > 100`、公开 Schema 的 `maxItems: 100`、页面的 `selected.size >= 100`。三处是字面量。 |
| `horizontal/memory/src/batch.ts:55`、`:61`、`:99`；`horizontal/memory/src/scope-commands.ts:154`、`:157`、`:163`；`horizontal/memory/src/session-clear.ts:173`、`:186` | 单独生成预览号、持久化等待用户确认的票据、带票据或范围指纹执行。原操作的恢复记录仍须落库。未发现这几处原本定义过独立的预览 TTL 数值常量。 |
| `horizontal/memory/src/service.ts:1172`、`:1183`；`packages/contracts/src/services/memory.ts:655`、`:661`、`:676`、`:680`；`packages/contracts/src/services/memory-session.ts:24`、`:106`、`:114` | 废弃服务方法、批量/会话两步动作、范围预览动作、预览结果/确认输入与未完成操作的外部票据字段。 |
| `apps/workbench/resources/locales/zh.json:2358`、`:2412`、`:2452`、`:5989`；`plugins/native/coding/locales/zh.json:337` | 旧固定版、发布、版本冲突与预览确认用语，Coding 原件/成员版本标签。英文和日文同步。 |

### 原测试断言及调用调整

`tests/characters-module.test.ts:47` 和 `:59` 原来只证明旧窗口及无正修订号不能保存/发布。`:69` 和 `:82` 含失败的发布、固定版内容和停用后的读取，这两组改为当前内容和在途快照；其中原 `:96` 至 `:100` 对删除状态、拒绝再次更新和新建身份的单独断言没有逐条移植，属于接手时需补回的独立覆盖。原名不能为空的断言保留在现行 `:49`。

记忆的预览票据与确认参数在旧 `tests/memory-management-forgetting.test.ts:96`、`:119`、`:129`、`:145`，`tests/memory-management-page-http.test.ts:98`，`tests/memory-session-clear.test.ts:35` 和 `tests/memory-operations-discovery.test.ts:43` 等处退出。重启测试原 `tests/memory-clear-restart.test.ts:49` 和范围测试原 `tests/memory-service-cas.test.ts:192` 的输入改成一次命令的原始操作。旧 `tests/fixtures/parameterless-reads.ts:34` 删除了退役的会话预览 action 登记。

下面是变更中有删除或改写的原 `assert` 语句行号，包含保留业务期望、只换呼叫形状的断言。完整语义差异以当前工作树为准。

- `tests/characters-module.test.ts`　第 25、35、52–56、62–64、66、71、73–74、77–79、86、89–92、94、96–101、112、117 行。
- `tests/memory-management-forgetting.test.ts`　第 97、120、129、146、152、154、162、210、220、222、250、260 行。
- `tests/memory-management-page-http.test.ts`　第 99–100、102 行。
- `tests/memory-operations-discovery.test.ts`　第 43–44、67–68、74、76、91–92、109–110、117、123、129、137–138 行。
- `tests/memory-service-cas.test.ts`　第 196、210、213、223、250 行。
- `tests/memory-session-clear.test.ts`　第 35–36、46、61–62、71–72、78、80、91、97、105、110、126、135、154、249、274–275、295、300 行。

## 已运行的检查

| 检查 | 本次结果 |
| --- | --- |
| `node -v`、`pnpm api:update` | Node 为 `v24.15.0`。快照更新退出 0。 |
| `git diff --check`，逐份解析工作台和 Coding 的中英日 JSON | 返回正常。 |
| `pnpm boundary:check` | 退出 1。contracts、plugin-sdk、storage、test-kit 四个前置包编译完成；唯一边界报告为 `[workspace-inventory] modules/characters/README.md: missing "## 开发要求" section`。现行 README 第 9 行为英文标题。门禁脚本未改。 |
| 定向生产源码 TypeScript 检查 | 退出 2。`horizontal/memory/src/service.ts:201` 构造 ScopePorts 时缺少 `newId`；现行 `horizontal/memory/src/scope-commands.ts:53` 还将已无调用的字段列为必填。另报 `modules/sync-replication/src/transport.ts:69` 的 Buffer/请求正文类型；该文件无本批差异，是否属于正式包构建须统筹核实。 |
| 浏览器、普通测试源码 TypeScript 检查 | 均未通过。指向浏览器源码的临时配置在 `apps/workbench/src/browser/characters/terminal.ts:20` 等处缺全局声明；普通测试在 `tests/memory-management-forgetting.test.ts:85`、`:134` 等处缺联合类型收窄，在 `tests/memory-service-cas.test.ts:535`、`:608` 等处报隐式 any。正式包和完整类型环境尚待验证。 |
| 两份受保护测试的 TypeScript 检查 | 退出 2。独立于临时配置的其他诊断，已删除的类型、字段和 `publish` 方法在两份旧测试的具体引用上都有明确报错。 |
| `node scripts/affected-tests.mjs --list` | 退出 0。共享合同使候选集合有 724 个测试文件，下面只列直接相关者。 |

纯角色单测被沙箱拦下的命令原文如下。退出 1，报 `Error: listen EPERM: operation not permitted 127.0.0.1`，测试体执行前已停止。按约定跳过，未另换启动器或重试。

```sh
export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH
TSX_TSCONFIG_PATH=/private/tmp/a2-1205-source-ts.json node scripts/run-tests.mjs tests/characters-module.test.ts
```

类型检查经过本机槽，在当前树的源码上用 `pnpm exec tsc -p <配置> --noEmit`。四份临时配置分别是 `/private/tmp/a2-1205-node-types.json`、`/private/tmp/a2-1205-browser-types.json`、`/private/tmp/a2-1205-unit-types.json` 和 `/private/tmp/a2-1205-protected-types.json`。早期单包检查也发现过合同导出/导入问题，随后改正，contracts 的正式构建已在本次边界检查中通过。没有运行本地全量、真实宿主、真实浏览器或 Swift 整体构建，没有写 Git 元数据、推送、修改 CI 或访问真实 Home。

## 统筹接手的定向测试

下列文件来自这棵树实际输出的 affected-tests 列表。统筹处理受保护合同和上面的编译错误后，应按仓库规程构建，再以 `node scripts/run-tests.mjs <单个文件>` 运行。三个分组是运行和排障顺序。

**先验受保护边界和新回归**

```text
tests/security-invariants-character-role-scope.test.ts
tests/security-invariants-plugin-original-caller.test.ts
tests/characters-module.test.ts
tests/memory-management-forgetting.test.ts
tests/memory-class-commit-fence.test.ts
tests/memory-list-revocation.test.ts
tests/memory-review-forget-revocation.test.ts
tests/memory-review-remember-cancellation.test.ts
```

**再验角色读写、复制和所有运行入口**

```text
tests/character-role-scope-contract.test.ts
tests/character-template-adoption-contract.test.ts
tests/characters-roles-service.test.ts
tests/characters-schema.test.ts
tests/characters-actions.test.ts
tests/characters-action-handlers.test.ts
tests/characters-action-client.test.ts
tests/characters-replication.test.ts
tests/characters-import.test.ts
tests/characters-import-http.test.ts
tests/characters-native-execution.test.ts
tests/characters-publication-http.test.ts
tests/characters-prologue.test.ts
tests/characters-agent-host.test.ts
tests/characters-project-deletion.test.ts
tests/assistant-character.test.ts
tests/coding-characters-http.test.ts
tests/kit-system-reporters.test.ts
tests/characters-window-drafts.e2e.test.ts
```

**最后验记忆重试、权限、HTTP 和工作台**

```text
tests/memory-operations-discovery.test.ts
tests/memory-session-clear.test.ts
tests/memory-clear-restart.test.ts
tests/memory-service-cas.test.ts
tests/memory-session-binding.test.ts
tests/memory-command-context.test.ts
tests/memory-edit-retry.test.ts
tests/memory-classification-edit.test.ts
tests/memory-renewal.test.ts
tests/memory-authorize-per-operation.test.ts
tests/memory-runtime-policy-batch.test.ts
tests/memory-management-page-http.test.ts
tests/security-invariants-assistant-memory-management.test.ts
tests/memory-session-management.e2e.test.ts
tests/memory-settings-history.e2e.test.ts
tests/memory-settings-forgetting.e2e.test.ts
tests/memory-settings-classification.e2e.test.ts
tests/memory-settings-renewal.e2e.test.ts
tests/memory-settings-roundtrip.e2e.test.ts
```

消费者待续包括 `tests/characters-roles-service.test.ts:60` 的 `member_version`、`tests/characters-action-handlers.test.ts:77` 的 `publish`、`tests/characters-native-execution.test.ts:152`/ `tests/characters-publication-http.test.ts:80` 的旧 HTTP 路径、`tests/memory-session-binding.test.ts:104`/ `tests/memory-session-management.e2e.test.ts:381` 的旧确认流程。更新这些测试时须保留原有跨人/跨项目拒绝、取消和失败恢复的实际断言。现行说明 `horizontal/memory/README.md:290` 和 `docs/system/HOME-DATA.md:95` 等处也仍有旧流程或表名；安全规范须与统筹的裁定同改。请结合正式类型环境重新核对平台手册、开发 Skill、评审提示词及剩余消费方。

本批放宽的是角色保存免修订号/发布、记忆编辑免预览票据、批量编辑免 100 条限制，以及已有写授权的调用方使用可逆记忆编辑的入口。停用、撤权、跨空间和真实遗忘的边界仍须用受保护测试及真实宿主证明。

## 第二轮

本轮按统筹裁定补齐 D-16 ④、⑥。分支为 `a/113-a2-roles-memory`，核对基线为 `6c88b6ca62`。以下是当前工作树结论。实现与静态检查已完成，实际宿主、数据库回滚和浏览器操作由统筹运行下列回归验证。

### 两份安全测试的新旧断言

| 测试 | 原断言 | 现行断言 |
| --- | --- | --- |
| `security-invariants-character-role-scope` 的身份与归属 | 用带版本的引用尝试读取他人原件、成员、其他项目成员、错配原件和虚构版本 | 用稳定 ID 实测跨人、跨项目、个人工作中选项目成员和成员与原件错配均拒绝。成员移出、原件删除后，正文读取均拒绝。停用拒绝新选择。入口另有负面输入覆盖夹带版本、正文或主人字段。虚构版本查询随接口退役。 |
| 同一文件的运行内容 | 一会话的后续轮沿用已钉住的旧版 | 已启动一轮的指令和工具保持原值，保存后下一轮读新内容。`characters-agent-host` 另经真实启动入口在同一会话开两轮，核对实际入参。派发前仍复核人、项目、原件及成员。 |
| `security-invariants-plugin-original-caller` 原第 279 行场景 | 在角色发布到成果库前注入撤权，或取消，检查固定成果和项目事件 | 经公开 `charactersActions.update`、宿主提供方和统一权限服务保存，真实 SQLite 更新后、外层事务提交前使原调用失效。撤权和取消分别断言 `actions.forbidden`、`AbortError`、角色完整记录不变、待同步记录为空、项目成果与事件游标不变。有效调用能改内容并排入同一角色的同步记录。该文件其余场景与断言未改。 |

两份同名安全文档已同步。`S-character-role-scope.md` 的直角引号只保留测试名称引用。`characters-module` 已独立断言删除状态、拒绝重新启用、拒绝再次更新、新建取得不同身份，以及已开轮仍能使用启动时的指令。

### C-08 入口逐项结论

| 入口 | 本人操作、落点与可恢复性 |
| --- | --- |
| 个人、项目与受保护会话中的单条记忆永久删除 | 弹一次本地确认，取消不发送请求。确认后由可信本人调用 `memory.remove`，在当前范围与所见版本上执行永久遗忘。 |
| 勾选条目或勾选整个分类后批量永久遗忘 | 显示数量，确认一次。提交前已固定所选范围和每项的 ID、版本。`memory.batch.change` 的 `remove` 分支要求本人。 |
| 批量停用、单项停用与启用 | 直接生效，Toast 提供撤销。批量使用每个成功项的变动 ID，部分成功仍可撤销相应条目。启用后的撤销还原原停用原因。 |
| 清空个人记忆 | 确认框点明个人范围，一次确认后发 `memory.scope.clear`。 |
| 清空项目记忆 | 确认框点明当前项目，一次确认后发同一动作。首次受理固定清理目标，重试不加入后来新增条目。 |
| 从 Coding、助理及提供者打开的会话管理页清理 | 复用同一页面与确认框。正文说明清理包含该会话的正式记忆、候选及从这里学到的长期记忆。确认后调用 `memory.session.clear`，复核当前人、项目和提供者的真实会话绑定。重试固定原会话与原目标。 |
| 编辑正文、调整分类与期限、恢复历史及采纳旧正文 | 在编辑器里保存一次即生效，回调经 `memory.changes.undo` 撤销。改类时如已发生后续写入，旧撤销被拒，后来的内容保留。 |
| 手工新增后的 Toast、最近变动及助理侧栏中可撤销的写入 | 普通手工新增也返回可撤销的收据。对 `kept`、`auto_kept`，撤销会清除正文，先说明并要求本人确认一次。恢复原内容、恢复启用等可逆撤销直接执行。 |
| 未完成操作和失败后的重试 | 使用首次确认的操作 ID、目标及原始请求。重试继续同一个决定，不重选、不扩大范围，也不再次弹窗。 |
| 角色编辑器撤销新建 | 将刚建的原件停用，仍可用同一 ID 重新启用。编辑已有原件或成员后合上抽屉，可从工作台的 Toast 撤销。成员编辑只还原本次修改的段落。 |

服务从动作上下文辨认可信工作台本人。带 `user` 受众的委托、运行中 Agent 和其他人均不能冒用永久删除。覆盖了目标正文、版本和独立遗忘记录的拒绝断言。工作台设置和助理侧栏共用 `apps/workbench/src/memory-confirmation.ts`。

### 其余补齐

- 分类改动在变更记录中保存改动前的 SDK 历史编号。同一份历史保存原分类、场景、期限、正文和会话绑定。撤销从这份历史恢复。从会话转长期后仍需回到原会话入口才能撤销。用例覆盖丢响应、重开、重复撤销、之后另有修改及错误会话读写。
- 移除 `ScopePorts` 的无用必填 `newId`。角色包 README 已补精确的 `## 开发要求` 标题。改类、启停、批量与会话管理的工作台测试已改用单次动作。
- 角色选择、实际启动、搜索、复制到同步库、导入、原生执行、助理、Coding 报告及能力包报告均改用稳定身份或当轮内容。同步更新对应手册、三个开发 Skill 和评审提示词，并清理三语废弃词条。Coding 角色选择器、不可读提示、原生终端和能力包导出界面的三语说明都已改用当前语义。保留动作协议版本、SDK 记忆历史和内部清理计划，这些仍有实际消费者。

### 验证证据

使用 Node 24.15.0、pnpm 11.9.0 和 TypeScript 5.9.3。两侧在同一共享槽内用 `pnpm exec tsc -p <配置> --noEmit --pretty false` 检查。基线取自只读导出的 `HEAD`，两侧均按包源码解析。测试对相对 `dist` 导入使用各自源码的临时映射，以便在不构建工作树的情况下检查真实调用签名。

| 检查范围 | HEAD 诊断 | 当前工作树诊断 | 新增 |
| --- | ---: | ---: | ---: |
| 角色与记忆核心包 | 0 | 0 | 0 |
| 工作台及 Coding 浏览器源码 | 0 | 0 | 0 |
| 相关宿主、合同与服务端源码 | 1 | 1 | 0 |
| 119 个定向测试文件及其依赖，含本次改过的全部 56 个测试文件 | 807 | 780 | 0 |

同一文件的错误码、消息和出现次数均已与基线核对。再按实际 diff 的新行逐条核对，**所有改动测试行上均为零诊断**，包含两份 S- 的现行场景。`S-18` 文件保留的 14 条历史诊断均在第 167 行及以前。测试组直接位于 `tests/` 内的诊断从 226 降到 199，其余包括临时分包源码映射和依赖的诊断。宿主组的 1 条是两侧相同的 `modules/sync-replication/src/transport.ts:69` TS2769。工作树所有改过的生产 TypeScript 文件均在检查范围内。

复查测试组可用 `pnpm exec tsc -p /private/tmp/a2-r2-source-work-tests.json --noEmit --pretty false`。同目录保存 `a2-r2-source-{head,work}-{core,node,browser,tests}.json` 对照配置与同名 `.log`，`python3 /private/tmp/a2-r2-source-diagnostics.py` 汇总差异。

`git diff --check` 通过。从源码导入并用 Node 解析组装后的记忆设置和助理侧栏脚本，两者均包含同一份确认框脚本，两个编辑器脚本的单独语法检查也通过。两份安全文档中的 9 和 103 个具名引用均能在对应测试源文件找到。工作台 9,258 个消息键及 Coding 2,253 个消息键在中英日三个语言文件内各自一致。按本轮要求没有运行测试，也未写 Git 元数据、改门禁或 CI。工作树中六份 API 快照是第一轮 `pnpm api:update` 的既有产物。

**统筹需处理一项门禁例外。** `tests/artifact-type-gate.test.ts:63` 仍把已退役的 `character.definition.v1` 列作豁免，`:81` 会把已不存在的类型报告为 `stale exception`。这是逐行核对名单与当前类型登记得出的预期结果。本轮保留该门禁原样，需由有权限的统筹移除这一条废弃豁免，再运行门禁。

### 统筹定向测试清单

先按仓库约定完成构建，再将下列文件交给 `node scripts/run-tests.mjs <文件…>`。含浏览器的文件用仓库独立测试浏览器。文件名均相对于 `tests/`。

**先跑安全边界、撤销与永久遗忘**

```text
security-invariants-character-role-scope.test.ts
security-invariants-plugin-original-caller.test.ts
security-invariants-doc.test.ts
characters-agent-host.test.ts
characters-module.test.ts
memory-actions.test.ts
memory-classification-edit.test.ts
memory-clear-restart.test.ts
memory-management-forgetting.test.ts
memory-operations-discovery.test.ts
memory-service-cas.test.ts
memory-session-binding.test.ts
memory-session-clear.test.ts
security-invariants-assistant-memory-management.test.ts
```

**工作台实际操作**

```text
agent-action-selection.e2e.test.ts
characters-window-drafts.e2e.test.ts
memory-session-management.e2e.test.ts
memory-session-ui-decisions.e2e.test.ts
memory-settings-cas.e2e.test.ts
memory-settings-classification.e2e.test.ts
memory-settings-forgetting.e2e.test.ts
memory-settings-history.e2e.test.ts
memory-settings-renewal.e2e.test.ts
memory-settings-roundtrip.e2e.test.ts
```

**记忆服务、权限和恢复**

```text
assistant-memory-error-model.test.ts
assistant-memory.test.ts
memory-authorize-per-operation.test.ts
memory-command-context.test.ts
memory-edit-retry.test.ts
memory-management-page-http.test.ts
memory-management-pages.test.ts
memory-presets.test.ts
memory-promotion.test.ts
memory-renewal.test.ts
memory-runtime-policy-batch.test.ts
memory-scopes.test.ts
memory-service.test.ts
memory-upkeep.test.ts
```

**角色及其使用方**

```text
agent-action-tools-prologue.test.ts
agent-sdk-effects.test.ts
agent-workspace-none.test.ts
artifact-search-summary.test.ts
assistant-character.test.ts
character-role-scope-contract.test.ts
character-template-adoption-contract.test.ts
characters-action-client.test.ts
characters-action-handlers.test.ts
characters-actions.test.ts
characters-import-http.test.ts
characters-import.test.ts
characters-native-execution.test.ts
characters-project-deletion.test.ts
characters-prologue.test.ts
characters-publication-http.test.ts
characters-replication.test.ts
characters-roles-service.test.ts
characters-schema.test.ts
clean-home-core-stores.test.ts
coding-artifacts.test.ts
coding-characters-http.test.ts
coding-report-persistence.test.ts
coding-runtime-declarations.test.ts
home-store-baselines.test.ts
kit-system-reporters.test.ts
plugin-development-artifacts.test.ts
```

**统筹清理废弃豁免后**

```text
artifact-type-gate.test.ts
```

## 第三轮

A2 写手已在 `a/113-a2-roles-memory` 的 `3177e60ef3` 上完成修复。统筹上次的 9 个红文件共 15 个失败用例，其中 6 个文件的 10 例属于产品回归，另外 3 个文件的 5 例属于测试仍在读取旧合同或旧文案。现有日志均能对应到具体代码。运行期结论以统筹重新构建后的复跑为准。

### 逐个失败的原因和改法

左列行号取自统筹的失败日志，右列行号指本轮工作树。测试路径均相对 `tests/`。

| 失败文件及原断言行 | 分类 | 根因和修复 |
| --- | --- | --- |
| `characters-agent-host.test.ts:42,111,140`（3 例） | 测试滞后 | `horizontal/agent-host/src/index.ts:549` 已将当前角色正文、导入规则和选中 Skill 的内容交给 `role.character_instructions`。旧断言在 `role.prompts` 里查找它们。探针现分别核对声明提示词、冻结的角色正文、附件和未选中的 Skill。真实模型请求中的拼接顺序由 `horizontal/agent-host/src/adapters/prologue-run-start.ts:79` 实现，`tests/characters-prologue.test.ts:58` 核对基础提示、执行角色、选中角色和项目提示的先后。 |
| `memory-actions.test.ts:120`（1 例） | 测试滞后 | `packages/contracts/src/services/memory.ts:580,615,650` 已向获授权的 Agent 开放编辑、撤销、批量修改。旧目录期望只列 4 项，现精确核对 7 项。后续仍实际尝试单条遗忘、批量遗忘与清空，核对拒绝后的正文、版本和遗忘决定。 |
| `memory-classification-edit.test.ts:257`（2 例） | 产品回归 | 会话记忆改为长期或短期后，重放分类请求会把该次修改自己的撤销记录清空。`horizontal/memory/src/service.ts:951` 随后失去识别原会话的依据，对其他会话返回 `memory.invalid`。`horizontal/memory/src/places.ts:61` 和 `edits.ts:176` 现按本次已提交的记忆版本清理更早的撤销记录。原测试继续要求外部会话得到 `memory.forbidden`，原会话可撤销并恢复范围、有效期与分类。 |
| `characters-replication.test.ts:40`（1 例） | 产品回归 | `modules/characters/src/replication.ts:117` 原先在接收设备取当前时钟并重写 `updated_at`，同一笔保存到两端就有了不同的内容。接收端现将来源记录的时间同时写入索引列和记录正文。原测试继续比较整条记录，并检查接收后无回传、本机再次编辑可上传。 |
| `assistant-character.test.ts:166`（1 例） | 产品回归 | `apps/local-host/src/assistant/assistant-service.ts:459` 拿到停用原因后只返回了「当前不可用」。显式选择现保留本人角色停用或原件停用的原因。后续轮次按稳定身份重新解析，`modules/characters/src/roles.ts:199` 在原有所有者、项目查询范围内区分停用与移出，库层原错误码保留。三语错误文案同步。助理夹具按当前轮次读取状态，原用例继续核对具体原因、零模型调用和输入草稿。真实角色库的两个原因另由 `characters-roles-service.test.ts:137,147` 检查。 |
| `memory-edit-retry.test.ts:95,139`（3 例） | 产品回归 | 更新、恢复和 SDK 已提交后恢复记账，都在重放时再次清理撤销记录。`horizontal/memory/src/edits.ts:47,81` 原先会把刚返回的同一变更从可撤销改成不可撤销。现由各内容写入点传入实际提交版本，跳过本次及后继版本的记录。测试继续对比重放前后的整份变更历史。 |
| `memory-settings-forgetting.e2e.test.ts:411`（1 例） | 测试滞后 | `apps/workbench/src/settings-memory.ts:763` 根据本次清理的作用域命名。项目操作的重试标题实际为「清空这个项目的记忆」。测试现精确核对该标题，批量分支仍核对「遗忘选中项」，并继续验证重试项不泄露正文和物理清理结果。 |
| `memory-session-management.e2e.test.ts:454`（2 例） | 产品回归 | Coding 和助理在重启后显式重试，收到逐项部分成功回执，页面却仍显示通用的操作未完成文案。`apps/workbench/src/settings-memory.ts:254` 现展示本次清理未完成、重试只处理已确认的条目，并保留逐项回执。请求结果未知时仍有独立提示。原用例继续检查两条回执、实际清理的对象和重试请求体。 |
| `characters-window-drafts.e2e.test.ts:178`（1 例） | 产品回归 | `apps/workbench/src/browser/characters/task-picker.ts:212` 强制查找已随角色版本界面删除的 `drawer-notices`。`browser/characters/common.ts:21` 在抽屉挂载前抛错。现将状态提示插入实际存在的抽屉页脚之前，并移除旧按钮选择器。原用例继续验证原地编辑和新建、恢复焦点及保留输入草稿。 |

### 八个类型门禁文件

下表是统筹日志中的实测诊断数和本轮实测结果。8 个文件合计从 40 条降到 0 条。

| 测试文件 | 修复前 → 修复后 | 原因和改法 |
| --- | --- | --- |
| `action-usages.test.ts:44` | 2 → 0 | 保存及动作引用改用 `character.character_id` 和当前更新合同。 |
| `appearance-terminal.e2e.test.ts:26` | 3 → 0 | 取已创建项目的 ID，用导入后立即生效的角色直接准备、启动原生终端。 |
| `coding-input-ports.test.ts:194,235,249` | 18 → 0 | 角色正文读取、编辑和启动改用当前合同。页面角色选择使用公开类型，测试提供方使用实际需要的注册接口，资料夹具传入当前所有者和事件游标。 |
| `default-output-first-use.test.ts:149` | 4 → 0 | 原生启动使用当前角色内容及工作区、任务和请求 ID。PTY 记录采用真实请求类型。 |
| `kit-catalog.test.ts:27,63` | 3 → 0 | 通过公开动作保存真实角色，核对目录中的稳定身份和无版本结果。其他有版本的条目继续逐项校验版本标签，并修正角色联合类型收窄。 |
| `personal-sync-creative.test.ts:68` | 1 → 0 | 同步选集改用平台角色记录集合 `records` 及其现行同步身份。测试仍逐项比对可选集合，并读取另一设备实际收到的角色。 |
| `security-invariants-directory-output-only.test.ts:137` | 6 → 0 | 原生角色夹具改用现行启动参数。对调用数组取当次快照检查为空，避免类型系统误判稍后写入的数组永远为空。 |
| `security-invariants-plugin-terminals.e2e.test.ts:24` | 3 → 0 | 导入后按角色 ID 直接准备和启动终端。保留对测试可执行文件、只附着面板、终端输入输出与重连的检查。 |

### S- 用例

**本轮需要改变的 S- 断言语义为 0。** `coding-input-ports` 的 `S-15` 将已退役的版本正文查询替换为现行受限的 `characters.content.read`，并使用有效的成员编辑请求。原拒绝码和「被拒调用没有抵达处理器」的精确记录均保留。`S-directory-output-only` 更新了原生启动夹具和数组快照写法，仍验证输入目录零进程、零运行记录，输出目录实际启动并使用指定路径。`security-invariants-plugin-terminals.e2e` 中改的是 `SYS-15` 的准备步骤。`S-character-role-scope` 的安全断言本轮无修改。

### 两项门禁及已退役豁免

- **Health**　`apps/workbench/src/memory-confirmation.ts:5` 原来创建的 HTML `form` 标签与插件目录同名。确认框仍服务于 C-08 的永久遗忘、清空和可能删除记忆的撤销。改用普通内容容器，保留原生对话框、明确按钮、取消与焦点返回。仓库的 `countPlatformPluginNames` 对该文件实测 1 → 0，本轮改动的其他平台源文件均无增长。
- **Boundary**　`modules/characters/README.md:9` 已补齐「开发要求」七项，写明当前角色记录、成员两节独立跟随、首次保存即生效、下轮重读和写前授权。以实际清单和 README 调用仓库 `checkDevRequirements`，七项、依赖、命令中的测试路径和手册链接均通过。
- **成果类型豁免**　`tests/artifact-type-gate.test.ts:63` 的 `character.definition.v1` 已在 `594fd0d633` 删除。核对该提交在此文件只删了这一行，当前工作树也没有该条目。统筹已有 `a2-verify/t-artifact-type-gate.log` 记录 5/5 通过。

### 验证与统筹复跑清单

Node 24.15.0 下，Memory、Characters、Local Host、Workbench 的包级 `tsc --noEmit` 和 Workbench 的浏览器配置共 5 项通过。三份语言包均能解析且含新增词条，`git diff --check` 通过。只读测试类型门禁对 `origin/main` 的 merge-base 为 `f7198562`，报出 15 个下降、0 个增长，因基线要求精确匹配而退出 1。基线收紧归统筹。检查日志在 `/private/tmp/claude-501/s/014332130738/scratchpad/codex/a2-round3-source-types.log` 和同目录的 `a2-round3-final-types.log`。

本轮运行期回归待统筹从当前工作树构建后验证。以下均为 `tests/` 下的完整文件名。

| 复跑范围 | 文件 |
| --- | --- |
| 原红，角色 | `characters-agent-host.test.ts`、`characters-replication.test.ts`、`assistant-character.test.ts`、`characters-window-drafts.e2e.test.ts` |
| 原红，记忆 | `memory-actions.test.ts`、`memory-classification-edit.test.ts`、`memory-edit-retry.test.ts`、`memory-settings-forgetting.e2e.test.ts`、`memory-session-management.e2e.test.ts` |
| 改过的类型门禁夹具 | `action-usages.test.ts`、`appearance-terminal.e2e.test.ts`、`coding-input-ports.test.ts`、`default-output-first-use.test.ts`、`kit-catalog.test.ts`、`personal-sync-creative.test.ts`、`security-invariants-directory-output-only.test.ts`、`security-invariants-plugin-terminals.e2e.test.ts` |
| 同链路回归 | `characters-roles-service.test.ts`、`security-invariants-character-role-scope.test.ts`、`characters-prologue.test.ts`、`memory-service.test.ts`、`memory-service-cas.test.ts` |

构建后由统筹运行完整 `health:check`、`boundary:check`，在记录已有的类型基线下降后再跑测试类型门禁。

## 第四轮：评审 M1/M2 与顺手修

负责人为 A2 第四轮写手。分支为 `a/113-a2-roles-memory`，工作树起点为 `99bd693079`。M1、M2 和角色三项修改已落在工作树。241 个无监听定向用例通过。完整宿主和浏览器验收留给统筹。已有的 `tooling/gates/test-typecheck-baseline.json` 下调由统筹持有，本轮仅对照读取。

### 交付行为

| 项目 | 长期行为 |
| --- | --- |
| M1 记忆编辑权 | `memory.change`、`memory.changes.undo` 和 `memory.batch.change` 只向本人公开。宿主把可信主体和每条记忆的 `asset:edit:memory:<id>` 交给 UnifiedPermissionService，在 SDK 提交和记账前复核。批量先检查完整选择，撤销从原收据取目标，撤销合并还核对当时被合并的条目。明确拒绝同样约束本人。 |
| 新建与替换 | D-18 保留助理将可验证的本人原话直接记为新条目。助理指定既有条目时提交纠正建议，本人认可后替换。指定同一目标的不同纠正保留会改变含义的标点和比较符号。原来受控的助理 `forget` 工具仍可按本人要求单条停用。 |
| 插件私有保存 | 插件可新建、替换自己命名空间中的条目。私有 `write(replaces)` 核对现存条目归属，SDK 保存时还核对要写入的命名空间。已启用的插件及其 `memory:write` 不能据此改写本人条目。 |
| M2 执行者 | 正文版本、状态变动和撤销收据从可信调用或实际执行的维护策略记录执行者。插件保留 UUID，MCP、工作流和定时任务保留各自身份。撤销保留原来的 `by` 并另存 `undone_by`。界面按当前语言展示两者。没有执行者记录的旧版本显示身份未知，认可来源另存。 |
| 角色权限 | 给项目添加已有角色先查原件编辑权。角色处理器把声明的 effect 传入同一权限服务。删除原件和移出成员按 `destructive` 查权，工作台 HTTP 复用已有的本人操作入口。 |
| 角色指令 | 宿主冻结本轮提示词时给项目、任务和回复语言标出 `after_character`。适配器据此插入角色正文，各组内顺序保留；未选角色时保留收到的原顺序。 |
| 清理 | 修正角色创建描述的双逗号、两处成员说明中的旧版措辞和记忆合同中的插件注释。用 `rg` 检查四组退役动作，并将分支删除的引用与现行三语词条、错误码和所有者调用点交叉核对。退役的记忆 preview/apply、角色版本/发布和指纹拒绝没有残余运行词条或错误码可删。现用的角色导入文件预览、Coding 规则指纹展示和记忆并发冲突都有调用点。 |

### 文件

下表为本轮相对 HEAD 的 51 个仓库文件。需求书沿用同一份 `specs/slimming-and-unified-permissions/spec.md`，验收项为 A2-M1、A2-M2、A2-ROLE。

| 目录 | 文件 |
| --- | --- |
| `apps/local-host/src/` | `characters-host.ts`、`characters-http.ts` |
| `apps/local-host/src/memory/` | `memory-effect.ts`、`memory-host.ts`、`memory-runtime-policy.ts` |
| `apps/workbench/resources/locales/` | `en.json`、`ja.json`、`zh.json` |
| `apps/workbench/src/` | `settings-memory-editors.ts`、`settings-memory.ts` |
| `docs/horizontal/` | `memory.md` |
| `docs/prompts/` | `repository-systematic-review.md` |
| `docs/system/` | `CONTRACT-CHANGES.md` |
| `horizontal/agent-host/` | `README.md` |
| `horizontal/agent-host/src/adapters/` | `prologue-run-start.ts` |
| `horizontal/agent-host/src/` | `run-start.ts` |
| `horizontal/memory/` | `README.md` |
| `horizontal/memory/src/` | `batch.ts`、`edits.ts`、`promotion.ts`、`service.ts`、`shapes.ts`、`upkeep.ts` |
| `modules/characters/` | `README.md` |
| `modules/characters/src/` | `action-bindings.ts`、`action-handlers.ts`、`actions.ts` |
| `packages/contracts/src/modules/` | `characters-errors.ts`、`characters.ts` |
| `packages/contracts/src/platform/` | `permissions.ts` |
| `packages/contracts/src/services/` | `agent-host-start.ts`、`memory.ts` |
| `packages/storage/src/adapters/` | `memory-ledger.ts` |
| `skills/molis-design-ui/` | `review-and-gates.md` |
| `skills/molis-plugin-dev/` | `host.md` |
| `skills/molis-prologue-ai/` | `SKILL.md` |
| `specs/slimming-and-unified-permissions/` | `spec.md` |
| `tests/` | `agent-workspace-none.test.ts`、`characters-actions.test.ts`、`characters-agent-host.test.ts`、`memory-actions.test.ts`、`memory-plugin-save.test.ts`、`memory-run-expansion-boundaries.test.ts`、`memory-service-cas.test.ts`、`memory-service.test.ts`、`memory-settings-history.e2e.test.ts`、`project-approvals.test.ts`、`security-invariants-assistant-memory-management.test.ts` |
| `tooling/gates/api/contracts/platform/` | `permissions.txt` |
| `tooling/gates/api/contracts/services/` | `agent-host.txt`、`memory.txt` |

### 新增与调整的用例

- `A2-M1 personal memory edits, restores, undo and batches refuse indirect callers and leave every selected entry unchanged`。真实宿主用例覆盖插件、MCP、工作流和 Agent 的 update、restore、enable、undo、batch。逐次核对正文、版本、历史、变动和待处理操作，另验单项明确拒绝会挡住整批，以及本人的编辑、撤销。待统筹运行。
- `A2-M1 personal memory grants apply only to the selected asset and stop on revocation`。实际权限服务覆盖本人默认可改、普通写授权不足、单条明确授权和撤权。已通过。
- `A2-M2 signed executors survive history, undo and reopen even when input claims another author`。验证可信主体映射、业务输入伪称作者无效，以及真实账本重开后的原作者和撤销人。已通过。
- `A2-ROLE Character instructions use the marked slot when reply and role prompts move`。实际适配器接进程内 Runtime 替身，验证打乱输入顺序后角色正文的位置，并核对没有角色时的完整指令。已通过。
- 现有 C1 用例改为 `A2-M1 C1 Assistant remember proposes replacing the explicit-only target returned by list-memories`，覆盖提出建议、原文保持和本人认可。现有插件保存、角色动作、记忆并发与浏览器历史用例也增加了对应断言。

### 验证与中途发现

- 使用 Node 24.15.0 和 pnpm 11.9.0。contracts、storage、memory、agent-host、characters、local-host、workbench 七个包的 `pnpm --filter <包> exec tsc -p tsconfig.json --noEmit` 及 Workbench 的 `tsconfig.browser.json` 均通过。相关 TypeScript 产物在本工作树内编译。
- `pnpm boundary:check` 通过。检查 71 个包、4,363 个源文件、24,318 处导入，错误为 0。`pnpm api:update` 刷新三份合同快照。`node scripts/gates/api-snapshot.mjs` 复核 129 份快照、5,957 项声明均一致。`git diff --check` 通过。记忆设置前端脚本可编译，三语的 11 个执行者及撤销显示键与占位参数检查通过。
- 无监听单元测试使用共享重任务槽、隔离临时 Home、文件凭据后端和 Node 原生测试进程。下面按文件列最终通过数。同一例多次运行只计一次。
  - `project-approvals` 此轮具名用例 1，`agent-workspace-none` 7，`characters-agent-host` 14，`characters-roles-service` 12，`security-invariants-character-role-scope` 5。
  - `memory-service` 31，`memory-plugin-save` 5，`memory-upkeep` 32，`memory-runtime-policy` 22，`memory-promotion` 10，`memory-service-cas` 90，`memory-management-forgetting` 12。共 241 项通过。
- 另用真实 ActionService 注册现行三项记忆管理合同。4 类非本人主体发起的 20 次请求全部返回 `actions.forbidden`，处理器调用数为 0。本人请求抵达处理器并取得一次收据。此检查的处理器返回固定收据，完整宿主接线由上面的 A2-M1 集成用例验证。
- 测试源码用临时配置 `a2-fourth-tests.json` 执行 `pnpm exec tsc -p <临时配置> --noEmit --pretty false`，退出 2。7 个文件共 32 条诊断，各文件计数均与统筹现有基线相等，本轮新增或修改的行上为 0 条。未修改基线、门禁脚本、CI 或隔离名单。
- 第一次打开临时记忆账本报 `memory.forgetting_invalid`，定位到 macOS 的 `/var` 符号链接。沿用仓库夹具的 `realpath(tmpdir())` 后同一套存储校验通过。后续回归实际发现并修复了指定目标的相反比较符号被误判为重复建议，以及插件私有保存可替换本人正文。并发测试还确认重复来源登记不额外写编辑历史；两项助理停用的并发测试改用现有真实记忆策略夹具，继续核对原来的版本冲突、失败重放与幂等断言。运行日志在 `/private/tmp/claude-501/s/014332130738/scratchpad/codex/a2-fourth-*.log`。

### 沙箱、S- 用例与统筹复跑

本轮没有新命令被操作系统沙箱拦下。先前三轮报告中的端口拒绝仍适用，仓库通用运行器在进入用例前固定探测 `127.0.0.1`。本轮未重试该命令，也未运行宿主、浏览器或 Swift 整体构建。下面是第一轮报告已记录过的拒绝命令原文，错误为 `listen EPERM: operation not permitted 127.0.0.1`。

```sh
export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH
TSX_TSCONFIG_PATH=/private/tmp/a2-1205-source-ts.json node scripts/run-tests.mjs tests/characters-module.test.ts
```

已有 S- 断言改动为 0。`tests/security-invariants-assistant-memory-management.test.ts` 只增了独立的 A2-M1 用例和所需导入，原 S-assistant-memory-management 的版本、范围、断连及零写入断言均保留。运行的 6 个具名 S-character-role-scope 用例全部通过，其余需要宿主的安全用例列在下表。

将本轮实际变更的 TypeScript 路径传给 `node scripts/affected-tests.mjs --list` 得到 595 个候选，清单保存在 `a2-fourth-affected.txt`。以下 25 个相对仓库根的文件均在输出中，且逐个核实存在。前三组需统筹在可监听环境构建后运行；第四组可用于合并后的定向复核。

| 范围 | 真实路径 |
| --- | --- |
| 记忆动作、助理与取消 | `tests/security-invariants-assistant-memory-management.test.ts`、`tests/memory-actions.test.ts`、`tests/memory-run-expansion-boundaries.test.ts`、`tests/memory-edit-retry.test.ts` |
| 角色操作与真实 SDK | `tests/characters-actions.test.ts`、`tests/characters-native-execution.test.ts`、`tests/characters-prologue.test.ts`、`tests/characters-publication-http.test.ts`、`tests/characters-import-http.test.ts` |
| 浏览器实操 | `tests/memory-settings-history.e2e.test.ts`、`tests/memory-settings-forgetting.e2e.test.ts`、`tests/memory-session-management.e2e.test.ts`、`tests/characters-window-drafts.e2e.test.ts` |
| 记忆、角色与权限单元 | `tests/project-approvals.test.ts`、`tests/agent-workspace-none.test.ts`、`tests/characters-agent-host.test.ts`、`tests/characters-roles-service.test.ts`、`tests/security-invariants-character-role-scope.test.ts`、`tests/memory-service.test.ts`、`tests/memory-plugin-save.test.ts`、`tests/memory-runtime-policy.test.ts`、`tests/memory-promotion.test.ts`、`tests/memory-service-cas.test.ts`、`tests/memory-management-forgetting.test.ts`、`tests/memory-upkeep.test.ts` |

本轮没有待统筹裁定的产品或权限问题。待统筹完成的是完整宿主上的权限拒绝与收据、真实 SDK 会话及浏览器操作验证。工作树未提交。

## 第五轮

负责人为 A2 第五轮执行写手。本轮基于 `77ee9248ea`（第四轮 `55ab93b84a` 合入 `2369816e19`）。统筹标出的三个失败用例均在临时 Home 上通过。统筹的 `memoryCaller` 公开导出与测试导入两处改动均已保留，工作树未提交。

### 归因与改动

1. **A2-M1 是测试夹具缺陷。** 工作台在 `apps/workbench/src/settings-memory.ts:369` 为全局查询传入当前范围，宿主在 `apps/local-host/src/memory/memory-host.ts:298` 原样转交。`horizontal/memory/src/service.ts:1228` 要求未绑定会话的调用明确指定范围。新用例用空对象读取待处理操作，第一份快照就失败了。`tests/security-invariants-assistant-memory-management.test.ts:168` 改为查询本例两条记忆所属的 `personal`。继续执行后发现，原夹具只给了随机插件 UUID，网关先报 `host.plugin_caller_invalid`。同文件第 149、171、178 行现在使用进程内真实宿主，在临时 Home 安装并启动声明了记忆权限的测试插件，通过插件 SDK 取得宿主签发的调用身份。第 184、191、194 行继续精确检查间接调用拒绝、本人遇到资产拒绝，以及撤去拒绝后的撤销结果。
2. **两条 C-09 失败来自第四轮的产品回归。** 对照 `git diff 2250ad11f1 HEAD`，逐资产复核由 `55ab93b84a` 引入，两次合并在这段宿主、记忆服务和清理用例上均无差异。原调用先构造无 Home 的宿主，再用明确的 Home 和存储所有权注册记忆服务。第四轮只从构造时的宿主取权限服务。修复前实测首次删除返回 `memory.forbidden`，SDK 尚未执行删除，仍可列出 1 条。`tests/memory-actions.test.ts:319` 因此在注入取消或撤权前就失败了。`apps/local-host/src/project-host.ts:328`、`:418` 现在用同一入口绑定 Home，首次核实存储所有权，同一 Home 复用宿主持有的统一权限服务。`apps/local-host/src/memory/memory-host.ts:237`、`:262` 在注册时取得该服务，写前继续逐资产核对。两条清理测试保留了原来的调用和断言。

### 验证

- Node 24.15.0，17 个定向用例通过。`tests/security-invariants-assistant-memory-management.test.ts` 的 A2-M1 通过，覆盖四类间接调用者共 20 次 `actions.forbidden`、本人受资产拒绝的 5 次 `memory.forbidden`、前后快照和本人撤销。`tests/memory-actions.test.ts` 的 14 个无监听用例全部通过，其中取消、撤权两例均验证原账本保持完整，随后有效的原请求可完成清理。`tests/memory-operations-discovery.test.ts` 的 2 例通过，包含未绑定会话且不传范围时的原拒绝。
- 另用后绑定 Home 的真实宿主验证，重复绑定取得同一权限服务，换 Home 被拒。本人对单条记忆有显式拒绝时，删除返回 `memory.forbidden`，条目与此前一致。撤掉拒绝并重试原请求后才删除。
- Local Host 的 `tsc --noEmit` 与 `git diff --check` 通过。对修改的安全测试执行定向类型检查，退出 2。该文件自身 0 条诊断。已有的 `tests/fixtures/plugin-callers.ts` 1 条、`tests/fixtures/test-home.ts` 4 条，与仓库按文件记录的基线相符。
- 仓库运行器在 `scripts/ci-linux-probe/run.mjs:26` 启动探测时收到 `listen EPERM: operation not permitted 127.0.0.1`，尚未进入测试。上述无监听用例改用共享重任务槽中的 Node 原生测试进程运行，两份修改的宿主源码在内存转译，其余模块使用统筹构建的 dist。两份原红文件的整文件复跑留给可监听环境，余下 9 个 HTTP 用例和 1 个回环模型用例在统筹上次日志中均已通过。本轮保留所有具名 S- 用例，未触及其断言。
- 复现与验证日志在 `/private/tmp/claude-501/s/014332130738/scratchpad/codex/a2-r5.B47Glu/`。首次删除的错误见 `before.log`，端口限制见 `runner.log`，最终结果见 `m1-verified.log`、`actions-final.log`、`scope.log`、`late-deny.log`、`host-types-final.log` 和 `test-types.log`。
