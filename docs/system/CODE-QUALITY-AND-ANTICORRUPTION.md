# 代码质量与防腐开发规范

状态：现行（对齐 [`AGENTS.md`](../../AGENTS.md)、[决定 88](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-88) 与 [决定 89](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-89)）。自动化硬门禁清单见 [`tooling/gates/README.md`](../../tooling/gates/README.md)。本文仅保留自动化工具无法覆盖的架构品味判断、用户逐条裁决口径、平台常量唯一登记表（A7）以及评审时逐条核对的写法规则（§5）。

## 1. 单一职责与反过度抽象

- **单一变化原因**：业务事实归唯一写主人（[`docs/SSOT-MATRIX.md`](../SSOT-MATRIX.md)）；方法留在 owner 包内，不复制到调用方或聚合路由。
- **反对两种极端**：不建新的全局万能 `Manager`/`Coordinator`；也不为对称或凑行数建空壳透传包装层（出现三处以上真实重复再抽离）。
- **体量参考线（评审视角，无 CI 行数锁）**：生产文件 `>800` 行、类 `>300` 行或 `>25` 方法、函数 `>150` 行时审视是否职责混杂；天然内聚的词表/样式/静态声明不必硬拆。
- **并发去重（in-flight dedupe）安全铁律**：多调用方复用同一在途 Promise 前须先同步核验各自权限、范围、撤权与 `AbortSignal`；底层取消采用引用计数，严禁单方取消连坐或泄漏有权限者结果（`C-09`/`C-11`）。

### 什么时候需要兜底

**先把主路径做好，尽量少加兜底。** 设计或评审任何产品功能时，先问「去掉这层兜底，用户具体会损失什么？」能修主路径就直接修。说清实际结果、保留已有工作、让用户能继续，往往就够了。

- **筛选无匹配**时，保留条件，让人自己调整。自动放宽条件会混入不相关的结果。查询失败要说明失败，不能报成零条。
- **预览不可用**时，如果还能打开原文件，保留这个入口就能继续工作，通常无需再做一套预览。
- **创意、探索和建议**通常没有唯一答案。点子好不好由人判断，可选建议没有合适的就留空。不要为凑出答案叠加模板、规则、自动重试或备用模型。效果持续不好，先查模型实际拿到的目标、材料和工具回执，按 [AI 手册 §16.3](../platform/PROLOGUE-AI.md#163-before-and-after-comparisons-how-to-run-and-record-them) 区分设计问题与模型能力边界。
- **发送后没收到回执**时，结果仍未知。先核对是否已发送，避免重复发送。权限校验、取消止写、保护草稿和已付费产出等必要保障始终保留。

确有具体损失或明确的产品承诺需要保护时，比较能挽回的损失和新增的等待、费用、误导风险与维护成本，选最简单的有效方案。自动处理要有明确的触发和停止条件，复用已有恢复机制，避免各层分别重试。仍然失败时，让用户知道哪些已完成、哪些还可以继续。

## 2. 五大高频架构抉择正面模式（Good vs Bad）

- **(a) 大载荷与长列表**：用游标分页（`pageCursor` / `next_cursor`）与流式/`BlobHandle` 旁路，展示裁剪归 CSS；绝不一次性全表扫出静默截断或塞 base64 进 JSON。
- **(b) 跨模块/跨时间授权**：统一走 `UnifiedPermissionService`（`check` / `recordGrant` / `onRevoked`），绝不在业务包私建平行权限快照表、人工 TTL 或二次白名单；插件启动阶段不急切循环 `requireGrant` 全部权限（按动作调用按需校验）。
- **(c) 并发编辑与取消止写**：写前先 `await caller.beforeEffect()` 守 `C-09` 取消/撤权零写；受外部撤权或成员资格影响的写入，须在提交事务内核权。本机并发编辑走后写胜出（D6 LWW）或三方合并/并排保留（结构化三语标「另一处的修改」），绝不用单人 409 CAS 阻断本机保存或丢弃付费 AI 成果；异步提交不串写旧目标、不把已确认提交当失败重发，也不吞掉提交后继续输入的内容。
- **(d) 多插件协作、统一分区与跨空间边界（决定 72 / 94 / 95；第 110 / 111 批）**：只有一种插件——删 Manifest `kind`，声明即开口子；平台只定义可序列化 Opt-In Manifest 块与中性容器，按 `local_access` 分档隔离 `ExtensionHost`（至多 4 进程，A9；获授 `local:network` 的插件走宿主转发口守 `C-04`）与按需懒加载 `srcdoc` iframe；无启动期声明的插件用到才启动（加载后按调用方重核权限）；服务归平台、账号归用户、插件只声明（卸载不删账号、有账号在用保留服务，随 `129-1` 阶段二落完）。个人空间即普通分区（`PERSONAL_SPACE_PROJECT_ID`，无 `home` 别名）。跨空间固定版本引用只传 `ArtifactReference = { version_uuid }`，读取权以源空间发布记录为准（同步引用不自生读取权）。绝不在平台硬编码具体插件名或 1-of-20 私有钩子。
- **(e) 模型能力短板（Context Over Control）**：靠清晰目标、结构化工具回执与显式工具（如 `memory.erase`）解决问题，绝不用脆正则拒存或往系统提示词叠加「绝对禁止」。

## 3. 用户逐条裁决的长期口径与明确例外

下列经用户逐条拍板的规则与交互视同已通过三问准入，作为现行长期口径执行（原文出处见 [`specs/slimming-and-unified-permissions/spec.md` §5.9](../../specs/slimming-and-unified-permissions/spec.md#ruling-28)）：

| 条目 / 出处 | 现行长期口径或例外 |
| --- | --- |
| **`#117` & `A2`（`C-09` 四条封闭例外）** | 取消/撤权/停用后零业务写盘，全仓仅限 `S-35`（跨分区移动被拒回退）、`S-95`（共用 OAuth 刷新写回）、`S-18`（起步被拒回写当次任务板格状态与原因码）、`S-subtask-stop-record`（本人停止的一轮只记「被停止了」状态，用户 2026-12-09 裁定）四条封闭例外；`S-52` 与 `S-account-refresh` 按 `A2` 收紧为严格零写（[口径二十八补充](../../specs/slimming-and-unified-permissions/spec.md#ruling-28-supplement)）。 |
| **`#90` & `D6`（本机保存不阻断）** | 仅「授予权限」（含凭据落在哪条连接上：服务连接的换密钥、OAuth 授权与本机 MCP 接入只在所读连接的 `updated_at` 未变时写入，免得凭据落到已删除、已改指别的站点或已换过密钥的连接上，守 `C-02`/`C-11`）与「验收决定」核精确版本；其余本机并发保存一律成功（可合并则三方合并，不可合并则两版都留 + 一键撤销），等待模型/外部服务后先过 `beforeEffect()` 守 `C-09`（[口径二十八 D6](../../specs/slimming-and-unified-permissions/spec.md#ruling-28)）。 |
| **`#38` & `D5`（关联仓库凭据文件）** | 关联项目目录内的真实 `.env`、私钥与 `~/.ssh` 对 AI、工作流、插件与外部 MCP 一律以 `C-03` 拒绝；本人亲手打开照常（[口径二十八 D5](../../specs/slimming-and-unified-permissions/spec.md#ruling-28)）。 |
| **`#122` & `D4`（个人空间未勾选对 AI 例外）** | 个人空间跨空间勾选未开时，助理、工作流与外部 MCP 工具仍可按既有权限读个人空间资产，只拦插件调用方（[口径二十八 D4](../../specs/slimming-and-unified-permissions/spec.md#ruling-28)）。 |
| **决定 88 D15（安全测试重跑）** | 用户 2026-12-10 裁定：凡 S-* 记录点名的测试一律不重跑。两个测试列及 `security-invariants-*` 文件均适用，CI 首次失败即计失败。 |
| **`#127` & `D17`（页面插件框区无上限）** | 页面不设插件框区数量上限、只挂可见框区，并移除 `KEPT_PANE_FRAMES` 不回收隐藏插件框（[口径二十八 D17](../../specs/slimming-and-unified-permissions/spec.md#ruling-28)）。 |
| **`#129`（生效中判断规则例外）** | 普遍不拒存未完成草稿，但**已生效的判断规则**改成未填完时仍拒存；持管理许可的插件可新建/修改/停用，删除仅限本人界面（[§5.9 #129](../../specs/slimming-and-unified-permissions/spec.md)）。 |
| **决定 84 ⑧（密钥与服务地址绑定）** | 仅本人亲手修改服务地址放行；AI 或插件修改已绑定密钥的服务地址一律拒绝（守 `C-02`，[§5.9 决定 84 ⑧](../../specs/slimming-and-unified-permissions/spec.md)）。 |
| **在途请求去重（§1）** | 复用同一在途 Promise 前须先同步核验当前调用方权限、范围、撤权与 `AbortSignal`，底层取消采用引用计数（守 `C-09`/`C-11`）。 |
| **`A6` / `perm-07`（定时任务与已入队通知）** | 定时任务到期运行复核执行者权限；已入队的通知按现状照常投递，不因中途权限变动回溯拦截（[口径二十八补充 A6](../../specs/slimming-and-unified-permissions/spec.md#ruling-28-supplement)）。 |

## 4. 平台常量 ↔ C/L5 依据登记表（A7）

按[决定 88](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-88) D8 与补充裁定 `A7`：平台禁止保留或新增非 `C-01..C-12` / 非 `L5-01..L5-16` 的业务上限（墙钟强杀、任意条数/字数/载荷/频率顶一律删除或下放给插件）。全仓允许留在平台的保护性硬常量仅限下表（新增必须先登记依据并通过三问准入）：

| 依据 | 精确位置 / 范围 | 常量或硬保护 | 物理 / 安全依据 |
| --- | --- | --- | --- |
| **`C-01..C-12`** | 各安全边界（见 [`SECURITY-INVARIANTS.md`](SECURITY-INVARIANTS.md)） | 回环/Origin/CSRF、密钥脱敏与隔离、`realpath`/`O_NOFOLLOW`/禁区路径、SSRF 阻断、CSP/`srcdoc`/XSS 清洗、`shell: false`、桌面禁区与急停、外部写单链、取消零写、扩展进程隔离（至多 4 档 `A9`）、权限求交、单 Home 写锁 | 12 条不可退让硬安全底线 |
| **`L5-01`** | `apps/local-host/src/office-archive-limits.ts` | `maxCompressionRatio = 200` | 压缩炸弹内存/磁盘防爆 |
| **`L5-02`** | `apps/local-host/src/material-office-worker.ts`、`material-documents-parser.ts`、`bundled-packages.ts`、`plugin-page-install-http.ts`、`plugin-trust-http.ts`、`action-gateway-http.ts`、`apps/workbench/src/browser/shell/initialization.ts`（修复路）、`packages/contracts/src/platform/plugin-agent.ts`（`SKILL_LIMITS.{packageBytes,fileBytes,filesPerPackage}`） | Office 64 MiB / 5,000 条目，OOXML 的 XML 嵌套最多 128 层；文档导入归档累计 20 MiB；插件/内容包统一 64 MiB（单文件 8 MiB、4,000 文件） | 不可信归档解压与包安装缓冲有界（安装、随包与修复共用 `SKILL_LIMITS.packageBytes`；包以 base64 放在 JSON 请求体里，经 HTTP 安装时框住它的是 64 MiB 请求体上限，解码后实际约 48 MiB 以内） |
| **`L5-03`** | 当前无代码：原 `apps/local-host/src/plugin-builder/build-dependencies.ts` 随第 113 批 K1 旧创作台退场删除，宿主不再解压 `.tgz` | `zlib.gunzipSync` `maxOutputLength` | 恶意 `.tgz` gunzip 炸弹防爆 |
| **`L5-04`** | `apps/local-host/src/plugin-package.ts` | `MAX_MANIFEST_PATTERN_CHARS = 256`、`MAX_REGEX_REPEAT_COUNT = 100` | 清单正则 ReDoS 防冻结宿主 |
| **`L5-05`** | `packages/plugin-sdk/src/oauth-pattern.ts` | `MAX_OAUTH_PATTERN_LENGTH = 256`、`SETTING_VALUE = 1024` | OAuth 正则 ReDoS 与 URL 注入防护 |
| **`L5-06`** | `packages/plugin-sdk/src/sync-document-state.ts` | `depth > 100`、`count > 1_000_000` | 深层嵌套 JSON 防 V8 栈溢出 |
| **`L5-07`** | `packages/contracts/src/platform/ui-files.ts` | `UI_FILE_LIMITS.depth = 12` | 令牌递归深度防栈溢出 |
| **`L5-08`** | `packages/plugin-sdk/src/text-diff.ts` | `DIFF_STEP_BUDGET = 200_000` | LCS 最坏复杂度护栏（仍返回完整 diff） |
| **`L5-09`** | `packages/contracts/src/modules/workspace-artifacts.ts`、`packages/contracts/src/platform/plugin-agent.ts`（`SKILL_LIMITS.skillIdChars`） | `FILE_PATH_MAX_SEGMENTS = 64`、`FILE_SEGMENT_MAX_LENGTH = 255`、`skillIdChars = 64` | POSIX `NAME_MAX` 与路径深度物理限制 |
| **`L5-10`** | `packages/contracts/src/modules/projects.ts` | `folderPath maxLength: 4096` | POSIX `PATH_MAX` 内核物理限制 |
| **`L5-11`** | `apps/local-host/src/plugin-owner-files.ts`、`workspace-files.ts`、`plugin-vcs-files.ts`、`plugin-vcs-service.ts`（scratch read） | Node `Buffer` 与 V8 单个字符串的物理上限（`MAX_LENGTH`、`MAX_STRING_LENGTH`） | 文件可分块读取。需要交付完整的文本或 Base64 字符串时，超过运行时可表示的大小即拒绝并说明原因。 |
| **`L5-12`** | `packages/contracts/src/platform/timer.ts`（清单校验、调度 due-registry 与运行时 prologue-model-idle 共用） | `MAX_TIMER_MS = 2 ** 31 - 1` | JS `setTimeout` 32 位有符号整数防溢出 |
| **`L5-13`** | `packages/storage/src/sqlite-defaults.ts` | `PRAGMA busy_timeout = 5000` | sqlite.ts 等共用的 SQLite 并发锁等待窗口 |
| **`L5-14`** | `apps/local-host/src/web-http.ts`、`plugin-owner-files-paths.ts` | 幂等键超过 4,096 项时淘汰已完成项，保留执行中的键；主人文件用 `O_NOFOLLOW` 打开；令牌长度和 DNS 64 KiB 护栏 | 宿主有界环表与安全解析护栏 |
| **`L5-15`** | `packages/contracts/src/services/observation-types.ts`、`horizontal/observation/src/report.ts`、`writer.ts`、`cleanup.ts` | 全库 64 MiB，默认保留 90 天，本人可更改。不按上报方限制每日累计字节或条数。留存、手动与容量清理共用 `CLEANUP_BATCH_ROWS = 500`，分批处理完整范围 | 共享观测库磁盘防爆 |
| **`L5-16`** | `apps/local-host/src/web-http.ts`、`native-plugin-http.ts`、`plugin-route-operations.ts`、`packages/plugin-sdk/src/chunked-json.ts`（`CHUNKED_JSON_POST_BYTES`） | Web JSON 默认 256,000 字节，原生 JSON 默认 1,000,000 字节，未声明容量的插件路由默认 12 MiB，分段协议的单次 POST 256 KiB | 宿主派发前整包缓冲。插件路由可声明其解析所需的容量，Web 派发超过时返回 413 并告知字节上限。 |
| **`L5-16`（同类：本地控制请求缓冲）** | `apps/local-host/src/native-plugin-http.ts`（`LOCAL_JSON_CONTROL_BYTES`）及采用此上限的本地 JSON 控制路由 | 本地同步处理的控制请求 JSON 缓冲 256 KiB | 宿主派发前整包缓冲内存护栏 |
| **`L5-16`（同类：分段 JSON 重组缓冲）** | `packages/plugin-sdk/src/chunked-json-route.ts`、`packages/plugin-runtime/src/routes.ts` | 宿主内每位操作者的分段路由共用 32 MiB UTF-8 JSON 缓冲，同时重组一份，空闲 60 秒回收未完成的缓冲 | 派发给插件前须在内存中解析整份 JSON。超出缓冲容量时返回 `actions.input_too_large` 和字节上限。并发传输明确返回冲突，原传输可继续。 |
| **`L5-16`（同类：文档导入 JSON 缓冲）** | `apps/local-host/src/artifact-document-import.ts`（`ARTIFACT_IMPORT_BODY_BYTES`） | 文档导入 JSON 请求体 12 MiB + 16 KiB | 导入路由在内存中拼接、解码并解析完整请求。超出以 `artifacts.document.too_large` 告知容量，较大的原文件可走流式文件上传。 |
| **`L5-16`（同类：本地协作 JSON 缓冲）** | `modules/local-collab/src/im/http.ts`（`MAX_BODY_BYTES`） | 本地协作 IM 单次 JSON 请求体 64,000 字节 | 本地协作服务在派发前解析整份请求。超出以 `im.body_too_large` 告知请求缓冲容量。 |
| **`L5-16`（同类：执行提醒的清单预览缓冲）** | `horizontal/agent-host/src/adapters/prologue-execution-reminders.ts`（`MANIFEST_BYTES`） | 一份包清单前后两侧正文的 JSON 合计 1 MiB | 运行时在内存中拼出两侧完整正文才回预览，超过即拒绝（`WORKSPACE_TOO_LARGE`），从不截断。超出的清单只按改前是否存在判断，不比对依赖，提醒不声称做过比对。 |
| **`L5-16`（同类：模型材料缓冲）** | `packages/contracts/src/services/agent-host-start.ts`（`RUN_MATERIAL_BYTES`）、`horizontal/agent-host/src/adapters/prologue-frozen.ts`、`apps/local-host/src/automation-recommender/scan.ts` | 单份 32 MiB，整批 128 MiB，每份按至少 4 KiB 计 | 模型材料由运行时整份保留，按需分页读取。自动化扫描按同一缓冲容量收集说明文件和数据围栏，超出的文件在报告中注明可用容量。 |
| **`L5-16`（同类：Pages 单篇文档缓冲）** | `plugins/native/pages/src/document.ts`（`MAX_BODY_CHARS`）、`actions.ts`（`MAX_MARKDOWN_CHARS`） | 单篇正文 JSON 1,500,000 个 UTF-16 单位（不含顶层块标识）；Markdown 转换输入 1,000,000 个 Unicode 字符 | 编辑器把单篇正文作为完整文档保存和解析。Markdown 转换时同时保留原文和解析结果。超过对应容量时返回 `pages.body_too_large` 并说明所达上限。 |
| **`L5-16`（同类：助理请求缓冲）** | `apps/local-host/src/assistant/assistant-http.ts` | 助理发送与附件上传的 JSON 请求体 11,500,000 字节，其余普通助理 JSON 路由 400,000 字节。文档原件按 `CONVERSATION_ATTACHMENT_LIMITS.document_bytes` 收取 | 工作台直传文档字节，避免 base64 膨胀占用 JSON 预算。发送可携带完整 Pages 草稿，超出缓冲容量时整次返回 413。 |
| **`L5-16`（同类：本机 WebSocket 整包缓冲）** | `apps/local-host/src/pty-socket.ts`、`packages/contracts/src/platform/ui.ts`（`PTY_MESSAGE_MAX_BYTES`）、`apps/workbench/src/terminal/message.ts` | 终端 WebSocket 单条 JSON 消息 1,048,576 字节（含消息封装） | 宿主在解析前整包缓冲内存有界。工作台按顺序分发长粘贴，粘贴总长无此限制。超过单条缓冲容量时拒绝该消息，以关闭码 1009 告知工作台并显示字节上限。 |
| **[`S-prompt-commands`](security-invariants/S-prompt-commands.md)** | `packages/contracts/src/services/prompt-commands.ts`（`PROMPT_COMMAND_LIMITS.bytes`）、`packages/plugin-sdk/src/prompt-commands.ts` | 单个命令文件正文 65,536 字节（64 KiB） | 命令文件整份读取为提示数据，保护读取和缓冲边界。超出的文件列为 `unreadable: "too-large"`，不读正文。 |
| **`L5-16`（同类：外部会话文件缓冲）** | `packages/contracts/src/services/sessions.ts`（`EXTERNAL_SESSION_FILE_MAX_BYTES`）、`horizontal/sessions/src/adapters/shared.ts`、`gemini-cli.ts` | 外部会话单个文件 64 MiB | 外部会话历史按文件缓冲后解析，限制单次读取的内存占用。超出以 `sessions.file_too_large` 说明原因；JSONL 只返回上限内读到的完整条目，整文件 JSON 无法部分解析。 |
| **`L5-16`（同类：角色导入文件缓冲）** | `packages/contracts/src/modules/character-import.ts`（`CHARACTER_IMPORT_LIMITS`）、`apps/local-host/src/character-import-scan.ts` | 单个文件 8 MiB，每份扫描快照的规则正文和资源合计 64 MiB（Base64 按原始字节计） | 宿主同步读取文件并在内存中保留完整快照。超过缓冲上限时，发现阶段说明原因并跳过整份超限文件，标记受影响的 Skill；快照校验拒绝保存超限内容。 |
| **`L5-16`（同类：宿主整块缓冲）** | `apps/local-host/src/plugin-vcs-service.ts`（`VCS_OUTPUT_LIMIT`） | 插件发起的 `git`/`gh` 一次运行的标准输出与错误合计缓冲默认 8 MiB | VCS 文件文本默认共用此预算，可用 `readFile.max_bytes` 调整。子进程默认在宿主缓冲输出，可按次给 `output_limit`；超出即停进程并以 `vcs.output_too_large` 告知容量。`cat-file blob` 和 `merge-file -p` 的标准输出可直接流入本次调用的临时文件，标准错误仍受缓冲上限约束。运行时限由调用方决定。 |
| **`L5-16`（同类：宿主整块缓冲）** | `apps/local-host/src/public-https.ts`（`sendPublicHttps`） | 公网 HTTPS 回答的传输正文与解压后正文各 1 MiB | 连接槽与 OAuth 的文本接口在宿主内存整块缓冲；超出拒绝，防止内存耗尽和解压炸弹。随调用取消 |
| **`L5-16`（同类：宿主整块缓冲）+ `C-04`** | `apps/local-host/src/material-web.ts`（`MATERIAL_PAGE_LIMITS`） | 读一页网页：正文（传输与解压后）4 MiB、重定向 5 跳 | 正文整块缓冲在宿主内存里再交给提取，传输与解压字节都有界（同防压缩炸弹）；超出抛 `material.too_large`，从不截断。跳数挡重定向环，每一跳仍按 `C-04`/`S-44` 重查地址。无墙钟，只随调用方取消停止 |
| **`L5-16`（宿主整块缓冲）** | `apps/local-host/src/connectors/mcp-transport.ts`、`connectors/cli.ts` | MCP 单消息 16 MiB；CLI 版本探测 64,000 字节、账号读取 512,000 字节、API 响应 3 MiB | 第三方消息或子进程输出须整块缓冲；超限拒绝本次读取，不按总时长截断。 |
| **`L5-16`（宿主整块缓冲）** | `apps/local-host/src/sessions-ports.ts`（`COMMAND_MAX_BUFFER_BYTES`、`VERSION_MAX_BUFFER_BYTES`） | 外部工具只读会话命令输出 8 MiB；可执行文件版本探测输出 256 KiB | 宿主整块缓冲外部 CLI 子进程输出后再解析；超出明确拒绝本次读取，无固定墙钟，仅随调用方 `AbortSignal` 取消。 |
| **`L5-16`（宿主材料提取缓冲）** | `apps/local-host/src/material-extraction.ts`、`material-pdf-worker.ts` | 常规提取输入默认 25 MiB，最高 32 MiB。单次正文 2,000,000 个 UTF-16 单位、8,000,000 字节。PDF 文本层每段默认且最多 200 页 | 工作线程一次返回正文、逐页结果与问题列表。即使是空白页，逐页对象也占内存。调用方用 `startPage` 续读，按原页码和覆盖信息判断后续范围。引导读取全文另走整份读取入口。 |
| **`L5-16`（活动诊断缓冲）** | `horizontal/agent-host/src/adapters/prologue-stream.ts`、`prologue-run-store.ts` | 每条工具活动输出或审批镜像故障诊断最多 16,384 个 UTF-16 单位 | 每次运行在内存中保留逐条活动并向界面发布。超出标明 `output_truncated`。只限活动记录中的副本，不改原始输入和动作结果。 |
| **`L5-16`（宿主整块缓冲）** | `horizontal/agent-host/src/model-list.ts` | 模型列表响应每页 4 MiB | 宿主整页缓冲第三方 JSON 再解析。超过时明确拒绝该页，可手填模型名。分页数不限，调用方可取消。 |
| **`L5-16`（同类：证据正文封装缓冲）** | `packages/storage/src/adapters/evidence-content.ts`（`MAX_CONTENT_BYTES`） | 单条证据正文 1 MiB（1,048,576 字节） | 证据正文在内存整块做 AES-256-GCM 加密封装并写为单份 JSON 信封文件（`A7` / `R8`）。超出明确拒绝，不静默截断。 |

下列常量不属于 `C-*` / `L5-*`，依据是外部预算或主人自有的有界缓冲，照实登记；它们都以结构化错误明确拒绝，从不静默截断：

| 依据 | 精确位置 / 范围 | 常量或硬保护 | 依据说明 |
| --- | --- | --- | --- |
| **主人自有的有界缓冲（110-3）** | `apps/local-host/src/personal-access-requests.ts` | `MAX_WAITING = 20` 个客户端，`REQUEST_TTL_MS = 15 * 60_000` 毫秒 | Host 为每个客户端保留一张待答卡。超过容量淘汰最早的请求，超时撤下并通知页面；客户端再请求时重新排队，访问仍须本人决定。 |
| **外部预算：SDK 的开场召回查询** | `horizontal/agent-host/src/adapters/prologue-run.ts` | Prologue 的 `MEMORY_TASK_TEXT_MAX_CHARS` | 只限制交给 SDK 的检索提示，保留完整字符。本人请求继续整段交付或按需读取，当前轮的记忆选择器使用完整任务。 |
| **本人设置：模型流空闲保护（A2#35）** | `packages/contracts/src/modules/model-providers.ts`、`horizontal/agent-host/src/adapters/prologue-run.ts`、`prologue-model-idle.ts` | 个人助理设置 `assistant.model_idle_minutes`，默认 10 分钟 | 无时长预算时，每次模型请求从派出起等待，每个原始流事件（含心跳）重新计时。连续静默到期关闭该请求，结束原因类别为 `model-idle`。显式轮次时限仍由调用方决定。 |
| **外部预算：模型上下文（平台选定）** | `horizontal/agent-host/src/adapters/prologue-role-materials.ts` | 角色、项目指导和所选方法共用本轮 `instructionChars` 与模型可用窗口 | 超出后按需读取本轮冻结的原文，保存、导入和登记不受本轮预算限制。内容包仍受 `L5-02` 约束 |
| **外部预算：项目资料每轮读取与目录预算（A7 / R8）** | `packages/contracts/src/services/knowledge.ts`（`KNOWLEDGE_READ_DEFAULT_CHARS`、`KNOWLEDGE_ROUND_READ_CHARS`、`KNOWLEDGE_CATALOG_WHOLE_PIECES`、`KNOWLEDGE_CATALOG_WHOLE_CHARS`、`KNOWLEDGE_CATALOG_RELATED`） | 单次默认读取 6,000 字、单轮累计读取 60,000 字；整目录直出阈值 40 份 / 8,000 字，超出时给 20 份相关目录 | 保护 Agent 单轮模型上下文窗口不被整份项目资料撑爆；目录仅决定是否改按相关性与搜索按需读取，不限项目资料总量，本人与插件自选阅读不计入轮次预算 |
| **外部预算：模型上下文（外部会话归属建议自有）** | `horizontal/sessions/src/suggest.ts`（`OPENING_MAX_MESSAGES`）、`horizontal/sessions/src/suggest-input.ts`（`SUGGEST_INPUT_BUDGET_CHARS`） | 每个目录组代表会话的前 3 条本人消息；单次内联分组和项目资料 160,000 个 UTF-16 单位 | 分组保持完整，超预算的原文作为按需材料。超过运行时单份或整批材料内存上限时，该组返回 `reason_code: material_too_large` |
| **外部预算：模型上下文（置物架自有）** | `modules/shelf/src/surface/ai.ts` | 组装后的单次输入 180,000 字；材料正文累计 175,000 字 | 单次模型调用的输入容量；超出抛 `shelf.too_large`，请人减少选择或先提取 |
| **外部预算：模型多模态（置物架自有）** | `modules/shelf/src/surface/ai.ts`（`MAX_IMAGES`） | 单次 50 张图片 | 单次模型请求可附图片数的预算，按主流多模态接口的单请求图片上限选定（平台选值）；超出抛 `shelf.too_large` |
| **内存缓冲（置物架自有）** | `modules/shelf/src/surface/ai.ts`、`admissions.ts`、`job-steps.ts`、`surface/actions.ts`、`surface/browser/admit.ts` | 单份材料 / 文件夹 32 MB，每文件夹一次最多处理 10,000 项，上传请求体 45,000,000 字节（含 Base64）；单次 AI 材料合计 128 MB | 材料整块读入宿主内存再交给提取与模型，缓冲有界；超出抛 `shelf.too_large` |
| **`L5-16`（同类：置物架整块缓冲）+ 有界环表** | `modules/shelf/src/contract.ts`（`SHELF_WRITE_BODY_BYTES`）、`surface/routes.ts`、`surface/browser/edit.ts`、`clipboard.ts`（`SHELF_TEXT_MAX_CHARACTERS`）、`admissions.ts`（`items.admit`）、`clipboard-store.ts`（`clipboard.add`、`CLIPBOARD_LIMIT = 10`） | 剪贴板与文字放入单次 2,000,000 个 Unicode 字符；剪贴板与编辑等写路由请求体 3,000,000 字节 | 剪贴文字整块保留于内存，再写入剪贴板目录或材料文件。编辑器打开和保存时按序列化后的请求字节检查同一容量。超过缓冲容量时说明原因。剪贴板历史只留最近 10 条。 |

## 5. 评审核对的写法规则（不由 CI 扫源码或计数）

下列规则曾由扫源码文字或按文件计数「只许减少」的测试守在 CI 里；按用户 2026-12-09 裁决（sweep-11），它们改为规范，在编写与评审时逐条核对，不设数字、基线或白名单。运行期能拦的部分仍由行为测试守（如成果类型声明、工作台唯一外壳）。

- **宿主不替插件写成果**：插件的成果与过程项一律经它自己的 `services.artifacts` 写入，由平台按其 Manifest 声明核对；宿主代码只为宿主自有的产出调用 `registerVersion`（如工作资产包恢复、`system.materials` 自己的快照），不替任何插件登记版本，也不写 Pages 等插件的成果类型。
- **平台不持有插件的内部对象**：平台代码（`apps`、`packages`、`horizontal`、`modules`、`server`）读插件的事实只走该插件的公开动作；不持有、不经注册返回值转手拿到插件自己组装的对象（协调器、查询服务、表读取器等，例如 Goals 的 `coordinator`、`goalsQuery`），import 方向另由包边界守住。
- **工作台是唯一外壳**：新增产出整页 HTML（`<!doctype html>` 文档、工作台文档渲染入口）的源文件，必须是宿主工作台入口，或先在 [`specs/shell-page-exceptions/spec.md`](../../specs/shell-page-exceptions/spec.md) 登记例外并写明理由；插件只提供内容，不出整页、不开新标签页。
- **界面文字不拼中文标点**：不把中文标点（`：，、（）「」；！？`）拼到译文或其参数上（`t.text(k) + "："`、`` `${t.text(k)}：${v}` ``、`"（" + word + "）"`），不用 `.replace("{x}", …)` 手填译文参数，不用 `.join("、")`/`.join("；")` 拼界面列表；整句写成一个带命名参数的键，标点用 `common.punctuation.*`，列表交给开发包（[第 9 节](#9-界面文字归属决定-97)）。给模型读的提示词与材料、导出文档正文不是界面文字，不受此条约束。
- <a id="test-three-donts"></a>**测试三不写**：① 不写锁死任意数值、字面文案或私有 DOM 的脆测；② 不写只为非安全的机械限流或伪拦截服务的测试；③ 不写拿源码 / 文档正则或机械计数自证的测试与门禁。合理改动碰红了这类脆测，当场删改并在 PR 里逐条列理由；`C-01..C-12` 的拒绝断言与公开合同断言一律不得削弱。逐条核对口径见[批次执行手册第六节](../../specs/post-anticorruption-roadmap/reference/batch-runbook.md)第 ⑦ 类。

## 6. 词表类逻辑：只守安全底线与必要兜底（决定 90）

**什么算词表类逻辑**：凭一串词、自然语言正则或某句话的开头/包含来走分支。例如关键词数组、`/保存|记住|saved/`、`startsWith("用户跳过：")`、拿界面文案或报错原文认状态、约定用户或模型写某个词（「无」「none」）再去识别。纯格式解析不算：ISO 日期、错误码（`MODEL_*`、`ECONNREFUSED`）、HTTP 状态码、路径、MIME、ID 形状。

**只许三种用途，每处在代码旁用一行注释写明属于哪种**：

1. **守 `C-01..C-12`**：命中只能让系统更严（多问一次、拒绝、不看），不能据此放行；注释写明守的是哪条（如 `C-07`、`C-08`）。能补结构化信号（系统控件类型、应用 ID、动作声明的 `effect`）就一起用，词表只作为补充；保留的安全词表覆盖产品支持语种（含繁简中文、英文、日文）。
2. **必要兜底**：第三方服务或运行时只给文字、不给结构化码时做归类。先读状态码、错误码、类别，文字最后读；兜底结果只能落到更保守或更通用的提示，不能驱动业务决定；注释写明兜的是哪个来源。宿主或插件自己写出的文字不属于兜底。
3. **单向否决**：只会让系统少做、绝不会让它多做的判断（如本人说「别记」时这一轮不学记忆）。同时要把同一意思告诉模型，词表只是最后一道保险。

**其余一律不准，按下表改**：

| 场景 | 不要 | 改成 |
| --- | --- | --- |
| 意图、内容、匹配、语言理解（该不该学记忆、回复是否声称做了没做的事、Skill 是否适合项目、日期说法） | 关键词表或正则猜 | 交给模型，模型给结构化输出（枚举、列表、JSON）；确定性计算（推算日期、计数、比较）仍归代码 |
| 自家写出的文字（步骤备注、停止原因、续轮标记、拼进提示词的标题、界面文案） | 写一句话，回头再用正则或 `startsWith` 认回来当状态 | 写的时候就存结构化字段（事件、错误码、类别、作者字段、每轮记录），读的人只读字段，文字只给人看 |
| 人在界面上的选择 | 识别输入框里的「无」「none」「0」 | 明确的控件（勾选框、下拉、开关） |
| 模型输出里的「没有」 | 约定写「无」再清洗 | 用结构表达：`[]`、`null`、`false` |
| 读别人写的文字找作者或来源 | 看备注是不是以「用户」开头 | 读记录里的作者字段（如步骤回报的 `by.kind`） |

```ts
// BAD：拿宿主自己写的中文认状态；模型在回报里写同样的开头就能冒充本人
if (report.note.startsWith("用户核对完成：")) unknownOutcome = false;

// GOOD：本人的决定在写入时就存成结构化记录，回报上的 decision 只由宿主标注
if (report.decision === "confirm-done") unknownOutcome = false;

// GOOD（守 C-07，只会让系统更严）：应用名像密码管理器或银行时助理不看不动；精确的应用 ID 另有名单
// 词表：守 C-07；命中只会不看不动，从不据此放行
const FORBIDDEN_NAME = /password|密码|keychain|钥匙串|\bbank\b|银行|wallet|钱包/iu;
```

**评审与测试**：

- 新增或保留的词表，在 PR「开工前检查 › 防腐与代码质量」逐处列出属于哪种用途；没有写「无」。违反本节归入单轮聚焦评审第 ④ 类硬阻断（不干涉原则，[批次执行手册第六节](../../specs/post-anticorruption-roadmap/reference/batch-runbook.md)）。
- 测行为，不测词表：断言结构化字段驱动结果，并加一条「写得像但不是」的反例（如持有步骤的模型写「用户跳过：」不算跳过）。不写锁死词表条目或文案的脆测（三不写）。
- 不加扫描源码正则的机械门禁（[三不写](#test-three-donts)第 ③ 条）：靠本节、Skill、PR 清单与评审把关。
- 改到存量代码时按童子军法则顺手处理同一文件里的业务词表；处理不了的在 PR「没做 / 待定」里写明位置。

## 7. 不改、不截用户输入（决定 91）

**人敲进来的文字，存的、发出去的、当成「你说的」显示的，都是原样。** 范围包括对话与任务、执行中补充的话、记忆、笔记与页面、标题与名称、评论与审查意见、表单回答、搜索词、本人写的提示词与 Skill，以及页面代本人转交的选区与文字。

- **不截**：不用 `slice` / `cutHead` / `cutWithEllipsis` / `cutCharacters` / 只取第一行去缩短要存、要发、要当原话显示的输入；输入框不用 `maxlength` 悄悄截掉粘贴的内容。
- **不改写**：不剥前缀（如「记住：」）、不删 Markdown 符号、不压空白、不改大小写、不换行尾、不用摘要替换原文。唯一允许的是去掉首尾看不见的空白，中间的换行与空格一律不动。
- **太长时**：存储不设业务字数上限；发给模型放不下，就把全文作为材料交给模型按需读取（`text_materials` 的 `on-demand` 投递），一字不丢。只有真会拖垮本机的物理上限（`L5`）才拒绝，并说明原因，绝不截一段继续。
- **派生字段另起，原文不动**：要标题时由 AI 另起一个标注为自动标题、可改的标题，不拿原话截一段当标题；要结构（如 RSS 地址规范化、频道 ID）时原样保存输入，另存解析结果。
- **显示**：列表与预览为排版可以显示得短，但存的、发的都是全文，且点开能看全文；凡标成「你说：」「原话」的地方必须是全文，或明确带「展开」。
- **安全例外**：只为守 `C-01..C-12` 才改发出去的副本（如发给模型或导出时把密钥换成占位、把项目说明作为数据转义），原文照存，并在代码旁注明守哪条。

评审归入单轮聚焦评审第 ④ 类（不替用户做主）；PR「开工前检查」逐处列出本 PR 碰到的输入处理。测试断言存的、发的与原文一致，并加一条超长输入不丢字的用例。

## 8. 写死与不灵活逻辑：谁说了算就由谁定

换一个插件、语言、时区、模型、端口、项目类型或数据量就得改代码或会悄悄出错的逻辑，算写死。逐条盘点与分批见 [`specs/hardcoding-remediation/spec.md`](../../specs/hardcoding-remediation/spec.md)。

| 规则 | 不要 | 改成 |
| --- | --- | --- |
| **R1 平台不分插件出身与种类** | 平台按 `shippedParts()` / `BUILTIN_PLUGIN_*`、Manifest `kind` 或来源决定行为；在提示词、预设、正则、合同枚举里写插件名或 UUID | 只有一种插件（决定 95），经统一插件目录读分区内全部生效 Manifest（自带、外装、创作台同一条路，按声明开口子），目录、路由和资源只认 `manifest.plugin_uuid`，界面取视图标题或插件名；服务归平台、账号归用户、插件只声明 |
| **R2 量由调用方定，截断要说出来** | 平台写死业务条数、字数、轮次、并发、保留期；`slice` / `LIMIT` 后不留痕迹；中间适配层静默吞掉截断或无效标记 | 请求字段或 Manifest 声明预算，不声明就不计时；列表用游标分页；给模型的长文本带截断标记和可读回引用；底层 `truncated` / `json_invalid` 状态标记透传给调用方与界面，按窗口派生上限时兼顾外部协议硬顶 |
| **R2′ 本人输入一字不改** | 见第 7 节（决定 91） | 见第 7 节 |
| **R3 模型交结果走工具，判断交给模型** | 让模型按某种格式写文字（JSON、标题、首行、标记词、标签）再由代码解析；剥代码块、扫大括号、按措辞认状态；手调权重阈值做业务判断；为了凑满界面呈现把无依据或宿主已有的信息强设成必填字段 | 单次调用：插件传 `output: { schema }`（平台模块用 `structured`），宿主在协议支持时走唯一必调的「提交答案」工具，否则在指令提供 Schema 并本地校验；Agent 运行：主人注册真工具（提交计划、标记完成等），状态与决定只从工具调用里取；检索走存储层全文索引，相关性交给模型；字段只留执行、判断或当前呈现真正必需的项，宿主已知事实由代码补齐，其余允许留空或用自然语言 |
| **R4 自己写的事存字段** | 用显示文案、`label`、`error.message` 当身份或状态；把「未命名…」存进数据 | 存 `key` / `kind` / `code` 等字段，显示时 `t(key)` |
| **R5 一个事实一个主人** | 在第二处复制文件类型、跳过目录、站点、浏览器列表、回环判断、端口号 | 查主人的口：`platform/loopback`、材料提取登记、集成目录、外部工具登记 |
| **R6 语言与地区由运行时决定** | `lang === "zh"` 二元分支；`toISOString().slice(0, 10)` 当「今天」；写死时区、周一开头 | `t()` 与语言包；SDK `localDate` / `firstDayOfWeek`、`listArg` / `format.list`；模型可见文字英文单份 + `reply_language`（界面文字见第 9 节） |
| **R7 环境变量只给开发和测试** | 环境变量悄悄覆盖本人在界面上的选择；部署配置缺失时回落到 `dev` | 只在开发与测试档位生效；部署档位缺失时报错（`C-02` / `C-06` 的环境净化清单保留） |

**R8 保留的写死逐处注明**：守 `C-xx`、`L5-xx`（平台常量须在[第 4 节登记表](#4-平台常量--cl5-依据登记表a7)有依据）、第三方固定格式兜底、单向否决、目录数据、有决定出处的产品预设，可以保留；每处旁边一行注释写明属于哪种。PR「开工前检查」逐处列出新增或保留的写死值，没有写「无」。测试测行为并加「换场景」用例（外装插件、`ja` + `TZ=America/Los_Angeles`、超过一页、模型回复多带说明文字），不写锁数值的脆测，不加扫描源码的正则门禁。

## 9. 界面文字归属（决定 97）

**谁的话谁说。** 界面上给人看的每句话都在它主人的词典里：平台的在工作台词典，插件的在插件自己的 `locales/<语言>.json`。代码只写编号，不写给人看的字符串，业务代码里不翻译。内置插件、创作台插件和第三方插件同一套写法。

- **平台写整句，插件名由插件提供。** 平台句子需要插件名时留 `{plugin}` 空位：宿主用 `pluginNameWords` 按当前语言读插件清单的 `name_text`，跨进程传 `plugin_text`，插件没给译名就用原名。插件没装或已停用时，句子说当前没有能接手的插件，不写一个找不到的名字。说明与空状态不点具体插件名。名字只用来显示，选目标、判权限只看 `plugin_uuid`。「交给别处继续」类按钮由 `117-2` 改成插件声明、一家一个按钮。
- **报错给人看的话只来自词典。** 用 `defineErrorCodes` 定义错误码，抛错时传英文说明与词条（`{ key, args }`；没有专门的话就用 `common.error.<kind>`；参数是数据：文字、数字或 `listArg` / `numberArg` / `dateArg`，由出口按读者的语言排版，抛错处不先排版）。说明只供开发者排错，人和 MCP 客户端看到的都是词条；排查靠错误码与诊断编号，宿主日志不记原文。出口按「词条编号（插件的编号只认被调用的那个插件）→ 按错误码找公共句 → 通用句」给出人看的话。词条是必填的：`defineErrorCodes` 抛错函数的第二个参数、`ActionError` 的 `text_key`，没有专门的话就写 `common.error.<kind>`。出口不判断语言，也从不显示说明。
- **取词写完整编号。** 调用取词函数、创建 `TextRef` 或填写 `text_key` 时写全名。按状态选句子时用完整编号表，用 `as const satisfies Record<状态类型, string>` 让编译器检查漏项。不写自动补前缀的取词函数。
- **句子不拼接，列表、日期、数字交给开发包。** 一句话写成一个带命名参数的词条；列表作参数用 `listArg(items)`，直接显示用 `format.list` / `format.list.text`，不用 `.join("、")` 或分隔词条；日期、数字用 `dateArg` / `numberArg` / `format`。用户原文只作参数，不改不截（第 7 节）。
- **平台的拒绝与插件的报错分开。** 宿主自己造好、交给插件代码的拒绝（平台服务客户端的报错、宿主替插件调模型的失败）用 `platformRefusal` / `platformClient` 担保，插件原样抛回时仍是平台的话；宿主原样转交的错误可能来自插件自己的回调，不担保。从插件进程到达的错误标为插件的（`pluginRaised`）：它点名的平台词条在到达时换成同类的共用句，宿主也不给它发回传凭据（`platform_ref`）。判断「这是不是平台自己的词条」只用合同的 `isPlatformTextKey`，不另写前缀判断。
- **没有自己的话就不硬塞一句。** 回执、结果这类记录里，一次失败没带词条时，用记录自己的句子说它知道的（没运行、失败了、结果未确认且不会自动重试），不补一句通用的「请稍后再试」；结果未确认时尤其不能叫人重试。
- **页面的失败只走共用失败视图**（`molisWorkRequest.show`）：它带出诊断编号和失败自带的下一步（`recovery`），同一个下一步只画一次；把失败交给别的部件（如输入框的发送状态）时连 `recovery` 一起交。页面按结构化代码（如账号服务的 `authCode`）选的专门句子，改用共用视图时保留。
- **删引用就删词条。** 同一个 PR 里中英日一起删。
- **桌面壳的话也在工作台词典。** 构建检查默认语言的 `workbench.native-*` 编号是否属于托盘（含启动）、滚轮、选目录的固定字段或已登记的常量族。macOS 的 `clippy -D warnings` 能拦下参与编译却没被引用的常量。托盘的 `valid()` 已读遍所有字段，编译通过不能证明界面用到了它们。`workbench.native-other-platform.*` 只在其他平台编译，那里允许未使用的常量。系统菜单的命令同样从词典取标题，不留框架自带的英文。

评审归入单轮聚焦评审第 ④ 类（平台零特例：平台词典句子写死插件名、拿显示名做判断）与第 ⑥ 类（删了引用不删词条）；新增「原句直接给人看」或判断语言的分支按决定 90 处理。`health:check` 拦截缺译、参数名不一致、能识别的动态编号和没有静态引用的词条。[翻译检查范围](../../tooling/gates/README.md#interface-words-part-of-guardrail-6)列出能追踪的取词调用、引用和声明。`lint:ci` 的 `no-hand-joined-ui-list` 检查 `.join()` 直接使用取词调用或同一作用域内用它初始化的 `const` 分隔符。
