# BL-docs-code-divergence-1211

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-docs-code-divergence-1211 | 12-11 文档与代码对账查出、尚未有人覆盖的背离（插件一视同仁、写死上限、Context over Control、死代码），逐条见下表 | 2026-12-11 对账，决定 92 | 整改 | 12-11 才查出 | 约一半条目依赖 #3013 合入 | P1 | 按下表分给写死整改、决定 90/91 复查、113.3 收口会话；死代码与 SDK 尾部各开了一个会话（#3030、#3033） |

2026-12-11 按开发手册（防腐规范 §4/§6/§7/§8、插件开发与 Prologue AI 两份 Skill、平台手册）对 main `db8781d4c4` 做的文档与代码对账。范围是通用性、扩展性、写死与死板逻辑、死代码，以及 AI 能力的 Context over Control。

已排除的内容：
- [写死逻辑清单](../hardcoding-remediation/inventory.md)、`BL-decision-90-91-final-sweep`、`BL-decision-90-91-codex-sweep` 已登记的条目；
- 在途 PR #3013、#3015、#3017、#3018、#3021 已改掉的条目。

新增裁定见[决定 92](../post-anticorruption-roadmap/reference/decisions.md#decision-92)。其余条目按现行规则直接定做法，不再另问。

| 编号 | 位置（main `db8781d4c4`） | 问题 | 依据 | 归属 | 状态 |
| --- | --- | --- | --- | --- | --- |
| G1 | `apps/local-host/src/integration-registry.ts` `assertFree`、`oauthOwner`/`mcpOwner`；`plugin-integrations.ts:60`；S-101 | 外装连接器不能自带 OAuth/MCP 授权流程 | 决定 92 ① | 113.3 收口会话 | 已合 #3044（外装连接器的 OAuth/远程 MCP 授权在安装时固定方法、源站与回调，凭据只进钥匙串） |
| G2 | `integration-registry.ts:506-531`、`scripts/build-builtin-plugins.mjs:258` | 连接方式的引导文字只从自带插件的构建产物读，外装包没有 | §8、决定 70 | 写死整改会话 | 待做 |
| G3 | `apps/local-host/src/partition-plugin-host.ts` `declaredIds` 三处 | 崩溃重试只给自带插件；停用的外装插件被调用时报「找不到」 | 决定 92 ② | 113.3 收口会话 | 已合 #3041（崩溃重试与「已停用」不分自带与外装；停用插件不出现在任何列表） |
| G5 | `partition-plugin-host.ts:75,117`、`plugin-platform.ts:229` 注释 | 注释还写「主库组实例」 | 113-4 | 写死整改会话 | 待做（文档已改） |
| G6 | `apps/local-host/src/project-stage-data.ts` `declaredStageData` | 只遍历自带插件（#3013 只改了 `declaredStageRequests`） | §8 R1、决定 70 | 写死整改会话 | 待做 |
| G7 | `apps/local-host/src/plugin-data-export.ts:105-150,233-234` | 数据导出分开发现自带与外装插件；外装插件读旧字段 `runtime.scope` | §8 R1、零迁移 | 写死整改会话 | 待做（P1 遗漏） |
| G9 | `packages/plugin-sdk/src/manifest.ts:46-61` | Manifest 顶层不认识的字段被静默忽略 | 决定 92 ③ | 113.3 收口会话 | 已合 #3039（打包与安装点名拒绝不认识的顶层字段） |
| G11 | `plugin-manifest.ts:348` `adopts`；`package-manifest.ts:22-27` | `adopts` 声明了却没人读，外装包一律拒绝 | 决定 70、零迁移 | 写死整改会话 | 待做 |
| G13 | `plugin-integrations.ts:3`、SDK `integration-declarations.ts:23` | 平台合同里写着厂商名 `"feishu"` | 决定 70、§8 | 写死整改会话 | 待做 |
| G14 | `apps/local-host/src/agent-question-surfaces.ts:41-63` | 项目可见性只对自带插件判断；`:44` 注释过时 | §8 R1 | 写死整改会话 | 待做（P1 遗漏） |
| H1 | `apps/local-host/src/assistant/assistant-jobs.ts:14,69` | 跟进插件后台任务写死 6 小时，到点判失败；`background_job` 不能声明期限 | §4 A7、§8 R2 | 写死整改会话 | 待做 |
| H2 | `apps/local-host/src/plugin-vcs-files.ts:15,188,192` | 读文件写死 1 MiB，超出时报成「不是文本文件」；调用方给不了预算 | §8 R2、§4 L5-16 | 写死整改会话 | 待做 |
| H3 | `apps/local-host/src/character-import-scan.ts:155-156`；`contracts/modules/character-import.ts:23` | 导入角色时静默截名称与描述；规则、Skill、文件数有上限 | 决定 91、§4 A7 | 决定 90/91 复查会话 | 待做 |
| H4 | `contracts/services/agent-delegation-actions.ts`、`agent-authorizations.ts`；`assistant-delegation-candidates.ts:140,176` | 授权确认卡的条数上限，以及 12,000 字「不可用」 | 决定 92 ④ | 113.3 收口会话 | 已合 #3043（分页、长参数折叠可展开，批准绑定完整原文） |
| H5 | `assistant/ooxml-extract.ts:7-19`、`material-office-worker`、`material-documents-parser.ts:8-10` | 同类 Office 文件有三套防压缩炸弹上限 | §8 R5、§4 L5-01/02 | 写死整改会话 | 待做（统一用 §4 登记值） |
| H6 | `browser/surface-node-types.ts:2-3`、`programs/surface-nodes.ts:52-60`、`browser-page.ts:16` | 网页文本截断不标出来、没有续读；给模型看的文字是中文 | §8 R2/R6 | 决定 90/91 复查会话 | 待做 |
| H7 | `horizontal/agent-host/src/adapters/prologue-write-checks.ts:17,59-61` | 写前检查 15 秒超时，超时后静默放行 | §4 A7、§8 R8 | 写死整改会话 | 待做（随本轮取消，卡片写明「检查没做完」） |
| H8 | 防腐规范 §4 L5-15 行 | 漏了 `observation-types.ts` 的每个上报方每日额度；90 天是可调的默认值 | §4 | 写死整改会话 | 待做 |
| H9 | `busy_timeout` 约 10 份副本；`plugin-sdk/src/manifest-refresh.ts:5` `MAX_TIMER_MS`；`web-http.ts:366` | 同一事实有多份常量（#3013 又加了一份 `MAX_TIMER_MS`） | §8 R5 | 写死整改会话 | 待做 |
| H10 | 防腐规范 §4 L5-14 行 | 写的「令牌长度 / DNS 64 KiB」在代码里找不到 | §4 | 写死整改会话 | 待做 |
| H11 | `plugins/native/ppt/src/store.ts:278-281` | 把「未命名演示稿」存进数据 | §8 R4 | 写死整改会话 | 待做（原负责会话已结束） |
| H12 | `apps/local-host/src/assistant/assistant-surroundings.ts:15,117,129` | 不可用列表截到 30 条，不报省略了多少 | §8 R2 | 写死整改会话 | 待做 |
| H13 | `contracts/services/im.ts:72`、`modules/shelf/src/admissions.ts:28`、`shelf/src/surface/routes.ts:31`、`web-search.ts:61`、`cloud-im-http.ts:139-141` | 几处小上限没登记；一个常量没人用；`has_more` 差一 | §4、§8 R8 | 写死整改会话 | 待做 |
| A1 | `horizontal/agent-host/src/run-start.ts:108`、`adapters/prologue-run-start.ts:78-82`、`adapters/prologue-run.ts:235-241` | 回复语言和每轮状态拼进了缓存的固定前缀 | 决定 92 ⑤；Prologue AI Skill「KV-Cache」 | SDK 每轮尾部会话 | 已合 #3033（不用改 SDK：已有的 `start.messages` `zone: "dynamic"` 就够；切换界面语言仍会改前缀，等第 127 批提示词改为只有英文） |
| A2 | `horizontal/agent-host/src/adapters/prologue-action-gateway.ts:134-148` | 能力搜索按手写词权重打分，一个词都没命中的直接丢掉 | §8 R3、Context over Control | 写死整改会话 | 待做 |
| A3 | `apps/local-host/src/assistant/assistant-work-title.ts:39-41`、`prompts/assistant.work-title.en.md` | 自动标题让模型写「一行」再用正则判断 | §8 R3 | 113.3 收口会话 | 在途 #3032（结构化 `{ title }`，不合的保留并标 `title_kept`） |
| A7 | `horizontal/agent-host/src/adapters/ending-review.ts:50` | 只取回复的最后 3,000 字，不标截断 | §8 R2 | 决定 90/91 复查会话 | 待做（第 62 批会整体退场） |
| D1 | `modules/characters/src/project-data.ts`、`modules/judgment-rules/src/project-data.ts` | 删除路径已废弃，测试还在测它，真正在用的 `forgetProject` 没被测到 | 死代码 | 死代码清理会话 | 已合 #3030 |
| D2 | 各 `*_HOME_STORE`、`clearInExistingHomeSqlite`、`deleteSecretEntriesWithPrefix`、`inspectMemoryLedger` | 已不再登记、也没有调用方；涉及的 README 跟着改 | 零迁移 | 死代码清理会话 | 已合 #3030 |
| D3 | `apps/local-host/src/plugin-project-coordination.ts` | 没有任何地方引用 | 109-3 | 死代码清理会话 | 已合 #3030 |
| D4 | `packages/plugin-runtime/src/index.ts:79`、`install-identity.ts:130`、`PLUGIN_HOME_SCHEMA_LIMITS` | 运行时还留着 `"home"` 作用域分支 | 109-3 | 写死整改会话 | 待做（#3013 又加了几处旧字段读取） |
| D5 | `apps/local-host/src/plugin-service-permissions.ts:5-6,28,30` | `schedule:*` 仍登记为平台服务，那是 Schedule 插件自己的权限 | 决定 70 | 113.3 收口会话 | 已合 #3039（`schedule:*` 不再登记为平台服务） |
| D6 | `apps/workbench/src/settings-local-directories.ts` | 为让旧 import 编译而留的空导出 | 零迁移 | 死代码清理会话 | 待做（等 #3013 合入后由死代码清理会话接着做） |
| D7 | `assistant/assistant-setting-records.ts:32` `noteOverview`、`OverviewReadPorts.delivered` | 标了 `@deprecated` 的空函数 | 合同变更 §3.7 | 死代码清理会话 | 待做（等 #3013 合入后由死代码清理会话接着做） |
| D8 | `contracts/modules/workspace-artifacts.ts` `WorkspaceRef` 一族、`FilesCollection` | 没有任何引用 | 死代码 | 死代码清理会话 | 待做（等 #3013 合入后由死代码清理会话接着做） |
| D9 | `contracts/platform/package.ts` `ContractMaturity`/`ContractDescriptor` | 已退役的成熟度词；6 个描述只有测试在用 | 零迁移 | 死代码清理会话 | 已合 #3030 |
| D10 | `contracts/platform/actions.ts:822` `EXPECTED_VERSION_CAS_WHITELIST` | 没人读这个常量 | 决定 70 | 死代码清理会话 | 已合 #3030 |
| D11 | `apps/workbench/resources/locales/en.json:1643,2432,6205,6261,6267`；coding `en.json:1290` | 英文界面仍是 "Subagent"、"Subtask"、"Connectors" | 术语表 | 死代码清理会话 | 已合 #3030 |
| D12 | `apps/workbench/src/project-settings-stage.ts` | 只有它自己的测试在用 | 死代码 | 死代码清理会话 | 已合 #3030 |
| D13 | `plugin-home-database-client.ts:37`、pages `database.ts:43`、work-brief `database.ts:9`、`fix.ts:47` | 注释还写已退役的 `pinned_rows` | SLIM-05.1 | 死代码清理会话 | 已合 #3030 |
| D14 | `directlyUsable`、`safeErrorMessage`、`CONSENT_ACTOR`、`pluginRequiredPorts`，以及只有测试在调的三个函数 | 没人用的导出 | 死代码 | 死代码清理会话 | 已合 #3030 |

文档侧已随本条目改完：
- 进程分档（G4）、按（插件, 分区）各起一个实例（G5 文档）、外装插件的设置页（G8）、Manifest 可选块（G10）、`services.due` 的权限（D5 文档）；
- Prologue AI 的超时表、灵光材料与 Skill 正文检查位置（A5、A6、A8），以及「只读的网页、搜索、转写」（A4）。

G12 已由 #3013 改掉。

## 依赖与顺序

- 十几条的代码与 #3013 改的是同一处，在 #3013 合入之后、基于它改，冲突最少：G3、G5、G6、G13、A1、A7、H5、H6、D4、D6、D7、D8。
- A1 实际不需要改 SDK（见 #3033），决定 92 ⑤ 批准的 vendor 补丁没有用上。
- 每条做完把「状态」改为「已合 #N」；全部结清后删除本条目。
