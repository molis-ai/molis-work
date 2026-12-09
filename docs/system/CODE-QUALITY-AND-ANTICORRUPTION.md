# 代码质量与防腐开发规范

状态：现行（对齐 [`AGENTS.md`](../../AGENTS.md)、[决定 88](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-88) 与 [决定 89](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-89)）。自动化硬门禁清单见 [`tooling/gates/README.md`](../../tooling/gates/README.md)。本文仅保留自动化工具无法覆盖的架构品味判断、用户逐条裁决口径、平台常量唯一登记表（A7）以及评审时逐条核对的写法规则（§5）。

## 1. 单一职责与反过度抽象

- **单一变化原因**：业务事实归唯一写主人（[`docs/SSOT-MATRIX.md`](../SSOT-MATRIX.md)）；方法留在 owner 包内，不复制到调用方或聚合路由。
- **反对两种极端**：不建新的全局万能 `Manager`/`Coordinator`；也不为对称或凑行数建空壳透传包装层（出现三处以上真实重复再抽离）。
- **体量参考线（评审视角，无 CI 行数锁）**：生产文件 `>800` 行、类 `>300` 行或 `>25` 方法、函数 `>150` 行时审视是否职责混杂；天然内聚的词表/样式/静态声明不必硬拆。
- **并发去重（in-flight dedupe）安全铁律**：多调用方复用同一在途 Promise 前须先同步核验各自权限、范围、撤权与 `AbortSignal`；底层取消采用引用计数，严禁单方取消连坐或泄漏有权限者结果（`C-09`/`C-11`）。

## 2. 五大高频架构抉择正面模式（Good vs Bad）

- **(a) 大载荷与长列表**：用游标分页（`pageCursor` / `next_cursor`）与流式/`BlobHandle` 旁路，展示裁剪归 CSS；绝不一次性全表扫出静默截断或塞 base64 进 JSON。
- **(b) 跨模块/跨时间授权**：统一走 `UnifiedPermissionService`（`check` / `recordGrant` / `onRevoked`），绝不在业务包私建平行权限快照表、人工 TTL 或二次白名单；插件启动阶段不急切循环 `requireGrant` 全部权限（按动作调用按需校验）。
- **(c) 并发编辑与取消止写**：写前先 `await caller.beforeEffect()` 守 `C-09` 取消/撤权零写；本机并发编辑走后写胜出（D6 LWW）或三方合并/并排保留（结构化三语标「另一处的修改」），绝不用单人 409 CAS 阻断本机保存或丢弃付费 AI 成果。
- **(d) 多插件协作场景**：平台只定义可序列化 Opt-In Manifest 块与中性容器，按 `local_access` 分档隔离 `ExtensionHost`（至多 4 进程，A9）与按需懒加载 `srcdoc` iframe；绝不在平台硬编码具体插件名或 1-of-20 私有钩子。
- **(e) 模型能力短板（Context Over Control）**：靠清晰目标、结构化工具回执与显式工具（如 `memory.erase`）解决问题，绝不用脆正则拒存或往系统提示词叠加「绝对禁止」。

## 3. 用户逐条裁决的长期口径与明确例外

下列经用户逐条拍板的规则与交互视同已通过三问准入，作为现行长期口径执行（原文出处见 [`specs/slimming-and-unified-permissions/spec.md` §5.9](../../specs/slimming-and-unified-permissions/spec.md#ruling-28)）：

| 条目 / 出处 | 现行长期口径或例外 |
| --- | --- |
| **`#117` & `A2`（`C-09` 四条封闭例外）** | 取消/撤权/停用后零业务写盘，全仓仅限 `S-35`（跨分区移动被拒回退）、`S-95`（共用 OAuth 刷新写回）、`S-18`（起步被拒回写当次任务板格状态与原因码）、`S-subtask-stop-record`（本人停止的一轮只记「被停止了」状态，用户 2026-12-09 裁定）四条封闭例外；`S-52` 与 `S-account-refresh` 按 `A2` 收紧为严格零写（[口径二十八补充](../../specs/slimming-and-unified-permissions/spec.md#ruling-28-supplement)）。 |
| **`#90` & `D6`（本机保存不阻断）** | 仅「授予权限」与「验收决定」核精确版本；其余本机并发保存一律成功（可合并则三方合并，不可合并则两版都留 + 一键撤销），等待模型/外部服务后先过 `beforeEffect()` 守 `C-09`（[口径二十八 D6](../../specs/slimming-and-unified-permissions/spec.md#ruling-28)）。 |
| **`#38` & `D5`（关联仓库凭据文件）** | 关联项目目录内的真实 `.env`、私钥与 `~/.ssh` 对 AI、工作流、插件与外部 MCP 一律以 `C-03` 拒绝；本人亲手打开照常（[口径二十八 D5](../../specs/slimming-and-unified-permissions/spec.md#ruling-28)）。 |
| **`#122` & `D4`（个人空间未勾选对 AI 例外）** | 个人空间跨空间勾选未开时，助理、工作流与外部 MCP 工具仍可按既有权限读个人空间资产，只拦插件调用方（[口径二十八 D4](../../specs/slimming-and-unified-permissions/spec.md#ruling-28)）。 |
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
| **`L5-01`** | `apps/local-host/src/material-documents-parser.ts` | `MAX_COMPRESSION_RATIO = 200` | 压缩炸弹内存/磁盘防爆 |
| **`L5-02`** | `apps/local-host/src/material-office-worker.ts`、`material-documents-parser.ts`、`bundled-packages.ts`、`plugin-page-install-http.ts`、`plugin-trust-http.ts`、`action-gateway-http.ts`、`apps/workbench/src/scripts/client/initialization.ts`（修复路）、`packages/contracts/src/platform/plugin-agent.ts`（`SKILL_LIMITS.{packageBytes,fileBytes,filesPerPackage}`） | Office 64 MiB / 5,000 条目；文档导入归档累计 20 MiB；插件/内容包统一 64 MiB（单文件 8 MiB、4,000 文件） | 不可信归档解压与包安装缓冲有界（安装、随包与修复共用 `SKILL_LIMITS.packageBytes`；包以 base64 放在 JSON 请求体里，经 HTTP 安装时框住它的是 64 MiB 请求体上限，解码后实际约 48 MiB 以内） |
| **`L5-03`** | `apps/local-host/src/plugin-builder/build-dependencies.ts` | `zlib.gunzipSync` `maxOutputLength` | 恶意 `.tgz` gunzip 炸弹防爆 |
| **`L5-04`** | `apps/local-host/src/sandbox-package.ts` | `MAX_MANIFEST_PATTERN_CHARS = 256`、`MAX_REGEX_REPEAT_COUNT = 100` | 清单正则 ReDoS 防冻结宿主 |
| **`L5-05`** | `packages/plugin-sdk/src/oauth-pattern.ts` | `MAX_OAUTH_PATTERN_LENGTH = 256`、`SETTING_VALUE = 1024` | OAuth 正则 ReDoS 与 URL 注入防护 |
| **`L5-06`** | `packages/plugin-sdk/src/sync-document-state.ts` | `depth > 100`、`count > 1_000_000` | 深层嵌套 JSON 防 V8 栈溢出 |
| **`L5-07`** | `packages/contracts/src/platform/ui-files.ts` | `UI_FILE_LIMITS.depth = 12` | 令牌递归深度防栈溢出 |
| **`L5-08`** | `packages/plugin-sdk/src/text-diff.ts` | `DIFF_STEP_BUDGET = 200_000` | LCS 最坏复杂度护栏（仍返回完整 diff） |
| **`L5-09`** | `packages/contracts/src/modules/workspace-artifacts.ts`、`packages/contracts/src/platform/plugin-agent.ts`（`SKILL_LIMITS.skillIdChars`） | `FILE_PATH_MAX_SEGMENTS = 64`、`FILE_SEGMENT_MAX_LENGTH = 255`、`skillIdChars = 64` | POSIX `NAME_MAX` 与路径深度物理限制 |
| **`L5-10`** | `packages/contracts/src/modules/projects.ts` | `folderPath maxLength: 4096` | POSIX `PATH_MAX` 内核物理限制 |
| **`L5-11`** | `apps/local-host/src/plugin-owner-files.ts` | `bufferConstants.MAX_LENGTH` | Node 单块 `Buffer` 物理上限（超出走流式） |
| **`L5-12`** | `horizontal/scheduler/src/due-registry.ts` | `MAX_TIMER_MS = 2 ** 31 - 1` | JS `setTimeout` 32 位有符号整数防溢出 |
| **`L5-13`** | `packages/storage/src/sqlite.ts` | `PRAGMA busy_timeout = 5000` | SQLite 并发锁等待窗口 |
| **`L5-14`** | `apps/local-host/src/web-http.ts`、`plugin-owner-files-paths.ts` | `mutationKeys <= 4096` 幂等环表 + `O_NOFOLLOW`/令牌长/DNS 64 KiB | 宿主有界环表与安全解析护栏 |
| **`L5-15`** | `horizontal/observation/src/report.ts`、`writer.ts` | 64 MiB 磁盘容量 + 90 天滚动清理（无每日条数顶） | 共享观测库磁盘防爆 |
| **`L5-16`** | `apps/local-host/src/native-plugin-http.ts` 及同步 JSON 路由 | 本地同步缓冲 JSON 请求体 256 KiB | 宿主派发前整包缓冲内存护栏 |

下列常量不属于 `C-*` / `L5-*`，依据是外部预算或主人自有的有界缓冲，照实登记；它们都以结构化错误明确拒绝，从不静默截断：

| 依据 | 精确位置 / 范围 | 常量或硬保护 | 依据说明 |
| --- | --- | --- | --- |
| **外部预算：模型上下文（平台选定）** | `packages/contracts/src/platform/plugin-agent.ts`（`SKILL_LIMITS.bodyChars` = `MAX_SKILL_BODY_CHARS`）、`horizontal/agent-host/src/adapters/prologue-node-port.ts` | Skill 正文 20,000 字（UTF-16 单位） | Agent Host 交给 Prologue `config.skill.maxBodyChars` 的单轮整段注入预算；数值由平台选定（Prologue 自身默认 100,000，App 可设），不是 `L5`。保存、导入超出时按字段拒绝 |
| **外部预算：模型上下文（置物架自有）** | `modules/shelf/src/surface/ai.ts` | 组装后的单次输入 180,000 字；材料正文累计 175,000 字 | 单次模型调用的输入容量；超出抛 `shelf.too_large`，请人减少选择或先提取 |
| **外部预算：模型多模态（置物架自有）** | `modules/shelf/src/surface/ai.ts`（`MAX_IMAGES`） | 单次 50 张图片 | 单次模型请求可附图片数的预算，按主流多模态接口的单请求图片上限选定（平台选值）；超出抛 `shelf.too_large` |
| **内存缓冲（置物架自有）** | `modules/shelf/src/surface/ai.ts`、`admissions.ts`、`job-steps.ts`、`surface/actions.ts`、`surface/browser/admit.ts` | 单份材料 / 文件夹 32 MB；单次 AI 材料合计 128 MB | 材料整块读入宿主内存再交给提取与模型，缓冲有界；超出抛 `shelf.too_large` |
| **请求体上限 + 有界环表（置物架自有）** | `modules/shelf/src/surface/routes.ts`（`WRITE_BYTES = 3_000_000`）、`surface/actions.ts`（`clipboard.add` 文字 ≤ 2,000,000 字）、`clipboard-store.ts`（`CLIPBOARD_LIMIT = 10`） | 单条剪贴板不另设上限 | 单条由路由请求体 3,000,000 字节与动作 schema 框住（超出 413 / 输入无效，明确拒绝），历史只留最近 10 条环表 |

## 5. 评审核对的写法规则（不由 CI 扫源码或计数）

下列规则曾由扫源码文字或按文件计数「只许减少」的测试守在 CI 里；按用户 2026-12-09 裁决（sweep-11），它们改为规范，在编写与评审时逐条核对，不设数字、基线或白名单。运行期能拦的部分仍由行为测试守（如成果类型声明、工作台唯一外壳）。

- **宿主不替插件写成果**：插件的成果与过程项一律经它自己的 `services.artifacts` 写入，由平台按其 Manifest 声明核对；宿主代码只为宿主自有的产出调用 `registerVersion`（如工作资产包恢复、`system.materials` 自己的快照），不替任何插件登记版本，也不写 Pages 等插件的成果类型。
- **平台不持有插件的内部对象**：平台代码（`apps`、`packages`、`horizontal`、`modules`、`server`）读插件的事实只走该插件的公开动作；不持有、不经注册返回值转手拿到插件自己组装的对象（协调器、查询服务、表读取器等，例如 Goals 的 `coordinator`、`goalsQuery`），import 方向另由包边界守住。
- **工作台是唯一外壳**：新增产出整页 HTML（`<!doctype html>` 文档、工作台文档渲染入口）的源文件，必须是宿主工作台入口，或先在 [`specs/shell-page-exceptions/spec.md`](../../specs/shell-page-exceptions/spec.md) 登记例外并写明理由；插件只提供内容，不出整页、不开新标签页。
- **界面文字不拼中文标点**：不把中文标点（`：，、（）「」；！？`）拼到译文或其参数上（`t.text(k) + "："`、`` `${t.text(k)}：${v}` ``、`"（" + word + "）"`），不用 `.replace("{x}", …)` 手填译文参数，不用 `.join("、")`/`.join("；")` 拼界面列表；整句写成一个带命名参数的键，分隔用 `common.punctuation.*` 与 `common.list.separator`（见 [`skills/molis-plugin-dev/text-and-appearance.md`](../../skills/molis-plugin-dev/text-and-appearance.md)）。给模型读的提示词与材料、导出文档正文不是界面文字，不受此条约束。
