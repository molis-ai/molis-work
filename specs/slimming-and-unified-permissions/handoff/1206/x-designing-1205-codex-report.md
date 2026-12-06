# 第 113 批 X 线去签名报告

负责人 Codex。2026-12-05。

已完成能力包来源和技能界面的发布者去分级、技能目录撤销原因清理，以及版本控制声明的安装放行。安装验签、按 UUID 单目录留存、技能工坊归属和 `SkillRef` 仍需与禁改文件一同切换。9 个定向文件共 99 条，73 条通过、26 条失败。构建、包边界、健康和测试类型门禁通过。

## 提交与工作树

- 提交 `95cc58d7bb29154fd2f17f4bdbb233c213ef0750`，父提交 `12720d89fdcae93b79ec7a1bea252c8374f54d5c`。提交标题为「去掉技能和能力包的发布者等级展示，允许安装包声明版本控制权限」，末行为 `Co-Authored-By: Codex <noreply@openai.com>`。[本地 Git bundle](./x-designing-1205.bundle)
- **原工作树的分支仍在 `12720d89fd`，46 个文件保留工作区改动。** Git 在 `.git/worktrees/113-x-designing-1205/` 创建 `index.lock` 时收到 `Operation not permitted`。检查未发现遗留锁，只核验分支引用的 Git 事务也因无法创建 `HEAD.lock` 失败。
- 在临时裸仓库以原提交为父提交生成了 bundle，包内分支名为 `x/113-x-designing-1205`。已从原仓库用 `git bundle verify` 验证前置提交，并在另一临时裸库实际解包。核对了包内分支头、提交署名，以及 46 个文件的完整二进制 diff 与原工作树逐字节一致。接续会话取得本工作树 Git 元数据写权限后，可用这份提交完成本地快进。
- 交付前核对了 359 个禁改路径和另外列出的目录限制，diff 与它们的交集为空。外部推送与 PR 均未发生。

## 逐项结果

| 清单 | 已完成与剩余 |
| --- | --- |
| §1 包验签和留存 | 核对了预览、随包目录、启动、修复和本机导入。当前分区库仍把发布者指纹当作所有权凭据，更换留存目录还会影响失败恢复。三个安装相关文件保留原验证，Studio / 技能导入仍由本 Home 签包。 |
| §2 安装与数据身份 | 按约定留给后续批次。安装记录、独立库、同步和导出继续共用现有身份。 |
| §3 技能分级 | 删除 `KitSource` 的 `trust`、包头计算发布者等级的逻辑，以及设置页、能力包详情和组件示例中的等级展示。按内容包与代码包的实际类型标记技能可随包导出或只供引用。删除 `publisher_revoked` 在技能可用原因、设置锁定原因、SDK 读取说明和界面中的分支。中、英、日各删 11 个失去消费者的词条。设置仍在插件停用或资源损坏时锁定。`skills.ts` 的读取说明已改按当前目录解释。技能目录的 `pack.trust` 与工坊所有权检查仍在。 |
| §4 技能引用 | 核对了类型、动作输入、DOM 事件、助理材料、Agent 轮次和观测。`SkillRef` 仍使用原字段。类型主人和真实消费入口都在禁改范围。 |
| §5 错误码 | 仓内生产 TypeScript 中，`plugin.publisher_revoked`、`plugin.publisher_untrusted` 只剩定义。删除它们会改写明确列入禁改清单的公开快照。两码随快照收尾。`plugin.signature_invalid` 仍由验签函数返回。 |
| §6 版本控制 | 删除 `refuseVcsDeclaration` 及唯一调用。签名来源与能否在清单中声明版本控制已脱钩。程序、参数、目录、用户授权与受审查写入仍由原执行器核对。 |
| §7 文档与 API | 同步技能包、能力包、提示词治理、Git 插件合同、安全登记、评审提示和插件作者手册，区分当前 CLI 与决定 70 的目标。`pnpm api:update` 只生成了 `tooling/gates/api/contracts/platform/kit-report.txt` 与 `tooling/gates/api/contracts/services/skills.txt`。最终重跑两份都没有再变动。 |

## 由拒变放

1. **一个结构合法、声明 `vcs.programs` 并申请 `vcs:run` 的代码包可以预览并确认安装。** 原检查只看清单有没有这两个声明，发生在解析代码包之前。新测试验证预览列出权限、确认前没有安装写入、确认后安装端口被调用。另经实际执行器验证，撤回授权后返回 `vcs.not_given`，启动进程数为 0。依据是决定 70 要求各来源插件逻辑相同、共用平台服务和统一权限服务。位置为 `AGENTS.md:48`、`AGENTS.md:68`、`packages/plugin-sdk/src/service-declarations.ts:99`、`apps/local-host/src/plugin-vcs-service.ts:132` 和 `apps/local-host/src/plugin-vcs-service.ts:1114`。安装用例在 `tests/security-invariants-plugin-install.test.ts:289`。
2. **能力包上报的插件来源可以省掉原先必填的信任等级。** 给出 UUID、标题、包版本、安装标识和发布者显示名即可通过现行合同。安装服务仍拥有包头，聚合器仍核对来源。依据是决定 70 要求取消发布者信任分级，见 `AGENTS.md:48`。合同与动作实测见 `packages/contracts/src/platform/kit-report.ts:192`、`tests/capability-pack-contract.test.ts:83`。

技能目录的 `publisher_revoked` 原先已没有生产调用方，删去它没有扩大读取、写入或安装许可。

## 验证

Node 24.15.0、pnpm 11.9.0。构建和逐文件测试都使用机器槽与临时 Home。Swift 首次因默认模块缓存不可写而失败，改用临时缓存后 71 个包及根构建通过。`pnpm boundary:check` 报告 0 个边界错误。`pnpm health:check` 通过，平台内置插件名计数为 261。`pnpm typecheck:tests:check` 通过，3505 条既有诊断与基线持平。选测使用 `node scripts/affected-tests.mjs --base 12720d89fd --list` 及直接归属用例。

标准 `node scripts/run-tests.mjs <file>` 在九个文件的启动阶段都无法监听 `127.0.0.1`，断言执行数为 0。下表是改用该脚本原有的 Node 子命令 `node --import tsx --test --test-concurrency=1` 后的实际结果。每个文件单独取槽，使用独立 Home、文件凭据后端和真实路径的临时目录。

| 测试文件（均在 `tests/`） | 通过 | 失败 |
| --- | ---: | ---: |
| `skill-catalog-actions.test.ts` | 12 | 0 |
| `capability-pack-contract.test.ts` | 7 | 0 |
| `security-invariants-plugin-install.test.ts` | 32 | 3 |
| `security-invariants-git-plugin-command-scope.test.ts` | 13 | 5 |
| `kit-catalog.test.ts` | 2 | 6 |
| `security-invariants-kit-catalog.test.ts` | 2 | 10 |
| `system-skill-packs.test.ts` | 3 | 0 |
| `kit-export.test.ts` | 0 | 2 |
| `security-invariants-skill-catalog.test.ts` | 2 | 0 |
| **合计** | **73** | **26** |

- 18 条需要 HTTP 监听，收到 `listen EPERM`。另有 3 条真实代码包启动用例收到 `sandbox-exec: sandbox_apply: Operation not permitted`。
- 1 条是本次取消拒装直接影响的旧断言。另 4 条是 Git 配置检查次数断言，分别在 `tests/security-invariants-git-plugin-command-scope.test.ts:557`、`:585`、`:649`、`:664`。只把包读取器切回基线 `12720d89fd` 后，在同一份测试上得到 14 通过、4 失败。这四条同样失败，旧拒装断言通过。命令执行器本次只改注释。
- 单独通过真实 Host 的本机动作入口安装内容包并读取能力包目录。1 个内容包技能标为随包导出，另 42 个技能标为只供引用。包头和内容包技能的来源都不含等级。三语服务端渲染另验了状态、列表详情和设置项三处，共 9 次，资源缺失说明和重新安装操作均出现。
- 常规回归未改 `S-` 断言、未加等待或隔离名单。浏览器交互、跨 Home 的实际导出导回、依赖扩展子进程的三条用例及用户本人体验未获通过证据。依任务约定未跑全量。

## needs tail cut

| 项目 | 需要一起处理的位置和原因 |
| --- | --- |
| 安装时去签名 | `apps/local-host/src/plugin-install-service.ts:260` 验证待装包，`apps/local-host/src/bundled-packages.ts:59`、`:146` 验证随包发布物。`packages/plugin-runtime/src/install-identity.ts:76` 启动时仍按随包 UUID 的签发方检查。`packages/plugin-sdk/src/manifest.ts:60` 仍要求发布者指纹与包版本。禁改的 `apps/local-host/src/installed-plugin-libraries.ts:182` 据指纹决定能否打开已有库。等所有权核对改为宿主管理的 UUID 后，再一起切换这些调用方。 |
| 留存目录与修复 | `apps/local-host/src/plugin-package-store.ts:27` 以 UUID、指纹和版本算目录。`:184`、`:207` 在读回时验签，`:240` 核对修复包。禁改的 `apps/local-host/src/installed-plugin-host.ts:391` 更换内容包后删除旧版本目录，单独合并目录会删到新包。`apps/local-host/src/installed-plugin-version.ts:110` 在安装失败时取旧代码恢复。须一起改替换、修复和恢复语义。 |
| 本机导入与 §2 | `apps/local-host/src/plugin-trust-actions.ts:47`、`:171` 使用 Studio 的 Home 密钥，`apps/local-host/src/skill-import.ts:191` 把选择后的内容交给这条签包路径。数据和角色消费者包括 `apps/local-host/src/plugin-data-export.ts:323`、`apps/local-host/src/plugin-sync-sections.ts:85` 和 `apps/local-host/src/signed-role-installations.ts:20`。 |
| 验签助手 | 保留 `packages/plugin-runtime/src/package-verification.ts:110` 的 `verifyPluginPackageSignature` 与 `public-api.ts:88` 导出。`scripts/replay-plugins.mjs:48`、`:74` 和 `tooling/plugin-cli/src/pack-bundled.ts:93` 仍调用它。`pluginPublisherIdentity`（同文件第 9 行）和 `signPluginPackage`（第 82 行）仍供 `tooling/plugin-cli/src/package-signing.ts:15`、`:24` 及发布打包使用。`pluginPackageSigningBytes`（第 78 行）仍被签包与验签函数调用。 |
| 技能工坊 | `packages/contracts/src/services/skills.ts:121`、`:144`、`:574` 仍公开 `SkillPackTrust` 和 `pack.trust`。禁改的 `tests/assistant-methods.test.ts:169` 含显式类型的该字段，`tests/security-invariants-skill-import.test.ts:354` 断言 `home_local`。宿主在 `apps/local-host/src/agent-definitions/skill-catalog-host.ts:114` 生产这个值，`skill-catalog.ts:116`、`skill-workshop.ts:138`、`:382` 和 `apps/workbench/src/browser/kit/writing-context.ts:59` 仍用它判断哪些技能属于本人。`apps/local-host/src/skill-authoring.ts:117` 执行写入前的所有权检查。 |
| 技能引用 | 禁改的 `packages/contracts/src/services/agent-definitions.ts:41` 定义 `SkillRef` 并强制三个待删字段。`apps/local-host/src/assistant/assistant-send-materials.ts:36`、`:46` 会拒收删字段后的引用，`horizontal/agent-host/src/adapters/prologue-run-observation.ts:53`、`:82` 仍读技能版本。应同时切 `packages/contracts/src/services/skill-ref-schema.ts:13`、`horizontal/agent-host/src/round-skills.ts:32`、`:61` 和目录生产方。`packages/contracts/src/platform/action-named-skills.ts:14` 与 `dom-events.ts:587` 已引用共用类型。 |
| 通用错误码与文档 | `packages/contracts/src/platform/plugin-errors.ts:38`、`:39` 对应禁改的 `tooling/gates/api/contracts/platform/plugin.txt:9285`、`:9286`。`:43` 的 `signature_invalid` 仍有生产用途。禁改的 `packages/plugin-runtime/README.md:43`、`skills/molis-plugin-dev/authoring.md:104` 需随安装合同收尾。`apps/local-host/src/plugin-host-services.ts:378` 仍有一条把 VCS 限定为宿主自带的旧注释。 |

**涉及的安全断言。** 本次实际冲突仅有 `tests/security-invariants-git-plugin-command-scope.test.ts:135`。它用没有文件的包要求返回旧 VCS 拒装错误，现在该包因缺少 `manifest.json` 被拒。其余关于撤权和缺声明的断言有独立验证。后续去签名时还须处理 `tests/security-invariants-plugin-install.test.ts:150`、`:235`、`:245`、`:459`、`:482`，`tests/security-invariants-bundled-packages.test.ts:66`、`:97`、`:110`、`:146`、`:215`、`:291`、`:347`，以及 `tests/security-invariants-skill-import.test.ts:190`、`:278`、`:347`、`:354` 对旧签发方、旧版本或撤销规则的预期。测试中对目录越界、安装前零写入、失去授权后停止和资源完整性的断言继续适用。
