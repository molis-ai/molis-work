# BL-hardcoding-reaudit-1211

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-hardcoding-reaudit-1211 | 写死整改收尾时，按[附录 B](../archive/hardcoding-remediation/spec.md#附录-b写死逻辑审查-prompt) 对 main 复查。查出的中、低影响项逐条见下表 | 2026-12-11 复查 main `41cbbc1d8f`（#3013 合入后） | 已知缺口 | 高影响的 4 项已在收尾 PR 里修好，12-12 复查补修了 C-05 的繁体与日文句式。下表都不会让安全检查失守或丢数据，按影响排在后续批次 | 无 | 中 | 待排批次 |

复查分三路：R1/R5、R2/R3、R4/R6/R7。每条都打开前后文核实过；已在[盘点清单](../archive/hardcoding-remediation/inventory.md)、第 127 批和其他 backlog 登记的条目不重复列出。

收尾 PR 已修好的 4 项高影响：

- Shelf 给 AI 读的正文只到 2 万字；
- C-07 禁区应用名单不认日文和繁体；
- C-05 记忆防注入名单不认日文；
- 首页「下一步」的默认规则只收自带插件的 `joins`。

2026-12-13 的集成范围和复验方式见[12-13 规范](../archive/bl-next-1213/spec.md)；2026-12-14 的独立子项修复（`M10`、`M19`、`M20`、`M26`、`M28`、`L7`）与主线复核（`M16`、`M22`、`M29`）见[12-14 规范](../archive/bl-next-1214/spec.md)。下表区分已有主线修复和本分支补充。

## 中影响

| # | 位置 | 问题 | 改法 |
| --- | --- | --- | --- |
| M1 | `apps/local-host/src/connectors/outbound-mcp.ts:115` | 交给模型的外部 MCP 工具说明只取前 400 字，不标截断 | 已修。发现工具时保留完整说明。 |
| M2 | `horizontal/memory/src/learning.ts:94,96` | 记忆提炼只给模型最近 30 条记忆、20 条建议，不说明省略了多少 | 已修。提炼时传入授权范围内的记忆和建议，不再按固定条数丢弃。 |
| M3 | `apps/local-host/src/context-onboarding-sessions.ts:19,94-102` | 超过 40 个会话时，后面的会话不读，也不提示 | 本分支已修。沿用 #3130、#3142 的全量游标读取、暂存及授权复核。本分支补验 165 个会话、短页、长原文与中途取消，不恢复 40 个上限。 |
| M4 | `apps/local-host/src/assistant/assistant-questions.ts:5,19` | 回答草稿超过 2 万字时保存被拒，前端把错误吞掉（违反决定 91） | 已复核。存储已经支持超过 2 万字的回答（assistant-answers.test.ts），本次补上草稿保存失败提示。 |
| M5 | `horizontal/code-intelligence/src/lsp-client.ts:47` | 每个 LSP 请求 15 秒就强行结束；jdtls 这类慢的语言服务器用不了 | 本分支已修。移除语言服务器请求默认 15 秒时限。单次取消只清除对应请求，保留显式期限及关闭握手。 |
| M6 | `project-replication-content.ts:77` 等 4 处 | 项目名超过 120 字就发不出、收不进，报的却是「范围不匹配」 | 已补齐。项目同步已修，本次去掉聚合复制入口的 120 字限制，仍校验非空与操作身份。 |
| M7 | `plugins/native/coding/src/session-source.ts` | 会话引用只写最近 3 轮并截掉回答文末 | 本分支保留三轮预览，回答全文走正文分页。更早的轮数和 `coding.runs.list` 翻页起点随会话给出。 |
| M8 | `apps/local-host/src/sessions-ports.ts:49-52` | 读外部工具会话的命令 15 秒就强行结束；8 MiB 缓冲没有在 §4 登记 | 本分支已修。外部会话命令和版本探测随调用方取消，关闭标准输入。8 MiB 和 256 KiB 整块缓冲已登记到 L5-16。 |
| M9 | `packages/storage/src/adapters/file-secret-store.ts:151,204` | 读钥匙串 3 秒就杀进程，本人来不及点允许 | 本分支已修。钥匙串读取密码及写入时不再用 3 秒时限，保留不读取密码的元数据探测期限。 |
| M10 | `apps/local-host/src/browser/browser-page.ts:652-660` | 侧栏浏览器的出错说明写死中文，存进 `problem.message`，en/ja 用户也看到中文 | 2026-12-14 本分支已修。`BrowserPageState.problem` 改存结构化 `code` 与参数（`detail`/`scheme`/`engine`/`error_text`），删除写死中文 `problem.message`，工作台侧栏浏览器经三语 `t()` 呈现（见 [bl-next-1214](../archive/bl-next-1214/spec.md)）。 |
| M11 | `horizontal/agent-host/src/adapters/prologue-waits.ts:24-37` | 「在等什么」的标签写死中文，存进合同字段；会话名靠正则从标题里切出来 | 合同存 `kind` 和参数，界面用 `t()` 拼 |
| M12 | `apps/workbench/src/browser/characters/import-client.ts:295` | 角色任务只能交给进程内的自带 Coding，外装插件找不到也收不到 | Manifest 声明「接受角色任务」，经插件框桥转发 |
| M13 | `apps/local-host/src/project-deleted-owners.ts:106` | 删除项目的确认框不列外装插件的分区库 | 已修。删除确认展示分区的已安装插件及卸载后保留的库。 |
| M14 | `apps/local-host/src/installer/runtime-config-adapters.ts` | 安装器写死 `~/.codex` 和 `~/.config` | 本分支与角色导入共用工具目录登记，按 `CODEX_HOME`、`XDG_CONFIG_HOME` 探测、预览、连接和移除。见 [验证范围](../archive/bl-next-1212/spec.md)。 |
| M15 | `apps/local-host/src/system-materials-actions.ts:270-276` | 另抄一份扩展名对应 MIME 的表，.docx 被标成 `text/plain` | 本分支已修。沿用 #3130 的材料目录和 Office 类型识别。本分支补验列表与读取的 Office、PDF、文本、图片及未知扩展名。 |
| M16 | `apps/local-host/src/plugin-notification-delivery.ts:46-50` | 手写「自带加外装」合并，自带接收方永远排在前面 | 已合 #3180（2026-12-14 复核：`projectNotificationSources` 已改用 `effectivePluginManifests(projectId, home)`）。 |

| M17 | `modules/shelf/src/surface/search.ts:55-64` | Shelf 里的 docx、xlsx 等文件给 AI 读时正文为空；PDF 只给 2 万字预览，不一定标截断（2026-12-12 复查） | 经材料提取登记取全文并分页；读不出时说明原因 已合 #3079（12-12 收尾，改判高影响，`shelf.documents.read`） |
| M18 | `apps/local-host/src/judgment-rules-host.ts:82-83` | 首页规则名与说明写死中文并存进数据，en/ja 看到中文（G#25 只覆盖给模型的部分） | 存词条键，显示时 `t()`；说明进提示词登记 |
| M19 | `apps/local-host/src/automation-recommender/scan.ts:19` | 只读 `AGENTS.md`、`CLAUDE.md`，用 GEMINI.md、Cursor 规则等的项目判断不到已有配置 | 2026-12-14 本分支已修。`EXTERNAL_TOOLS` 增补 `project_instructions`，`scan.ts` 从外部工具登记表派生说明文件与规则目录（覆盖 `GEMINI.md`、`.cursor/rules`、`.github/copilot-instructions.md` 等）。 |
| M20 | `apps/local-host/src/extension-host/network-forwarder.ts:50` | 插件网络转发口直连，不走系统代理（129-4 接通后生效） | 2026-12-14 本分支已修。复用 `pinned-http.ts` 的 `selectSystemProxy` 选择代理并仅透传 `SYSTEM_PROXY_ENV_NAMES`，保持 `C-04` 与 `C-09` 全部安全边界。 |

| M21 | `apps/workbench/src/home-plugin-navigation.ts:13-16,38-40` | 首页、项目列表、引导页侧栏只列自带插件；外装插件声明的侧栏视图和快捷键不出现（12-12 复核） | 遍历宿主下发的插件目录 |
| M22 | `apps/workbench/src/scene-onboarding-renderer.ts:12-21` | 场景设置页只下发自带插件的词包，外装插件的设置标题显示占位 | 已合 #3166（2026-12-14 复核：`sceneSettingText` 已合并 `options.settingOwners` 外装插件词包）。 |
| M23 | `apps/local-host/src/material-extraction.ts:6-7` | PDF 超过 200 页就截掉，调用方无法续读，未在 §4 登记 | 本分支已修。PDF 文本层按 `startPage` 与 `maxPages` 续读，单次默认且最多 200 页，分段缓冲已登记到 L5-16。返回原页码、处理页数、总页数和未读完标志。 |
| M24 | `modules/shelf/src/admissions.ts:55`、`surface/ai.ts:100,107`、`job-steps.ts:176` | Shelf 提取自带 12 秒 / 60 秒墙钟，大文件被强杀 | 本分支已修。置物架预览、本地提取和两类 AI 来源读取都改随调用方取消，保留材料容量约束。 |
| M25 | `horizontal/memory/src/management-pages.ts:31-33` | 按工作筛记忆变更时先取最近 80 条再筛，旧工作的列表为空 | 本分支已修。沿用 #3130 的可见结果游标。本分支将获准范围与工作条件下推至 SQL，核对会话身份后才计入条数，保留遗忘脱敏。 |
| M26 | `plugins/native/coding/src/session-title.ts:3` 等 6 处 | 「新编码会话」写进数据并当「未命名」判断；ja/en 看到中文 | 2026-12-14 本分支已修。删除 `"新编码会话"` 占位存储与文本比较，改存结构化 `untitled` 标记并在显示时用 Coding 三语词典 `t()` 取词。 |
| M27 | `horizontal/memory/src/service.ts:1379-1388` 等 | 记忆来源与变更说明存成中文整句和中文日期 | 存字段，显示时拼 |
| M28 | `horizontal/memory/src/spoken.ts:29` | 「别记住」单向否决词表缺繁体与常见日文 | 2026-12-14 本分支已修。补齐 `DO_NOT_REMEMBER` 繁体中文（避开「記得/記錄」）与常见日文敬体／口语写法，保留决定 90 单向更严注释。 |
| M29 | `apps/local-host/src/computer/app-tiers.ts:44-81` | C-07 名单缺英文、日文类别词和美日主流银行/券商 ID | 已部分合入 #3061、#3074（2026-12-14 复核：繁／日／英类别词与 `paypay`/`coincheck`/`bitflyer`/`robinhood`/`coinbase` 等已补；`FORBIDDEN_IDS` 美日主流银行／券商精确 bundle ID 与长期按应用类别判定保留跟进）。 |

## 低影响

| # | 位置 | 问题 |
| --- | --- | --- |
| L1 | `apps/local-host/src/assistant/assistant-executor.ts:123` | 执行插件承接的工作只显示最近 6 轮，没有更早轮次的游标 |
| L2 | `horizontal/knowledge/src/organize.ts` | 本分支对只预览前 60 个锚点的资料附上可见原文章节总数。仍可按需读原文，资料提供方的截断信号保留。 |
| L3 | `horizontal/agent-host/src/adapters/ending-review.ts:40`、`announce-guard.ts:140` | 「声称做了但没做」复查只看回复末尾 3,000 字（另见 BL-docs-code-divergence-1211 A7） |
| L4 | `apps/local-host/src/mainline-http.ts` 和 `computer/computer-http.ts` | 放入置物架时有额外字数限制。本分支去掉正文 20 万字和电脑记录标题 200 字的拒绝条件，保留原有 JSON 字节上限，超出时返回 413。 |
| L5 | `apps/local-host/src/contextual/ranking.ts:121-139` | 情境推荐用手调权重，只交前 8 个去处给模型判断；缺 R8 注释和决定出处 |
| L6 | `apps/workbench/src/assistant-text-parts.ts:51,65-67` | 回复里的对象链接只认直角引号，并按标题找对象 |
| L7 | `plugins/native/coding/src/timeline-words.ts:55-76` | 失败卡片用正则读停止原因的文字，不读 `stop_category` 和 `error_code`（2026-12-14 本分支已修：改读结构化 `error_code` 与 `stop_category`，删除停止原因文本正则，并移除未引用词条 `coding.failure.dropped*`） |
| L8 | `plugins/native/pages/src/editor-browser.ts:87,94-100` | 日历块写死从周日开始 |
| L9 | `apps/workbench/src/browser/project-home-render.ts:172` | 日期格式跟系统地区，不跟界面语言 |
| L10 | `horizontal/evaluation/src/store.ts:190-199` | 只写日期的查询范围按 UTC 日算 |
| L11 | `horizontal/memory/src/service.ts:1151` | 记忆到期说明取 UTC 日，写死中文并存进数据 |
| L12 | `apps/local-host/src/cli-host.ts:31-35` | `LANG`/`LC_ALL` 排在本人选的界面语言前面 |
| L13 | `packages/storage/src/adapters/file-secret-store.ts:111-119` | `CI=true` 等环境变量在发布档位也能改密钥后端 |
| L14 | `apps/workbench/src/browser/kit/files.ts:91-92` | 成套配置导入时，按显示名判断「已具备」 |
| L15 | `apps/local-host/src/home-plugin-store.ts:40-44` | 拿 `error.message === "SPACE_OWNERSHIP_MISMATCH"` 当错误身份 |
| L16 | `apps/local-host/src/plugin-interaction.ts:89-95` | 没有页面语言时写死回落到 `zh` |
| L17 | `apps/local-host/src/web-owner-unavailable.ts:28`、`authorization-management.ts:110` | 插件名只从自带插件里查，外装插件显示 UUID 或能力 ID |
| L18 | `apps/workbench/src/settings-connectors.ts:67`、`integration-declarations.ts:95,98` | 连接器按钮写死「打开 Feed」「在 Coding 中选择」 |
| L19 | `horizontal/agent-host/src/adapters/prologue-session-index.ts:120,128,141` | 平台层报错文字点名 Coding |
| L20 | `apps/local-host/src/partition-plugin-host.ts:123,209` | 宿主不在时，按出身判断插件是不是分区插件 |
| L21 | `packages/plugin-sdk/src/skill-folder.ts:25` 等 4 处 | 扩展名对应 MIME、图片类型清单各写一份 |
| L22 | `context-onboarding-documents.ts:18`、`context_directory_files.rs:86-97` | 三份密钥文件名清单彼此不一致（只会更严），缺 R8 注释 |
| L23 | `host_port.rs:18-19`、`host-endpoint.ts:18-19` | 端口段 TS 和 Rust 各写一份；Rust 里有三种回环判断规则 |
| L24 | `assistant-context-words.ts:12` 等 3 处 | 支持的语言清单另写一份 |

| L25 | `plugins/native/form/src/content-actions.ts:51-52` | 工作流交给 Form 时 `json_invalid` 直接报错，草稿路径却保留全文 已修。先保留原回复和来源，补齐题目后重试复用同一份问卷。 |
| L26 | `apps/local-host/src/character-import-scan.ts:77-78,87,171` | 扫描提示与原因写死中文 |
| L27 | `apps/local-host/src/drafting/draft-data.ts:46-47` | 新增给模型的读材料说明是中文（127 同类） |
| L28 | `plugins/native/cognia/src/import-file-type.ts` | 上传上限另抄一份。本分支让上传预检、目录扫描与解码共用文件类型和导入上限。 |
| L29 | `apps/workbench/src/browser/knowledge/import.ts` | 主线 #3081 已改用成果库的 `ARTIFACT_ORIGINAL_INLINE_MAX_BYTES`，与原件存储相同（6,000,000 字节）。 |
| L30 | `prologue-mcp.ts:53` 等 3 处 | C-02 凭证参数正则写了三份 |
| L31 | `network-forwarder-process.ts:20-31` | 系统 DNS 回落另写一份 |
| L32 | `plugins/native/feed/src/contract/feed.ts:47` | 来源枚举缺 R8 注释（仅显示分组） |
| L33 | `prologue-node-port.ts:96` | SDK 字节上限没在 §4 登记 |
| L34 | `agent-host-start.ts:143`、`shelf/src/clipboard.ts:4` | 已登记的上限缺 R8 注释 |
| L35 | `plugins/native/git/locales/*.json` | [#3143](https://github.com/molis-ai/molis-work/pull/3143) 已移除未使用的 `integration-base-too-large` 和 `integration-merge-too-large` 三语词条。保留实际的字符串容量拒绝及差异预览提示。 |
| L36 | `prologue-action-gateway.ts:204,713` | 给模型的纠错提示截断 schema 不标省略 |

| L37 | `apps/local-host/src/artifact-display-words.ts:63-66` | 产出插件停用后，外装插件的成果类型名丢失 |
| L38 | `apps/workbench/src/owner-unavailable.ts:22-31` | 故障页只查自带插件的名字 |
| L39 | `plugins/native/goals/src/ledger-refs.ts:5,13-24` 等 | Goals 写死 Feed 的 UUID 与推进动作 |
| L40 | `apps/workbench/src/scripts/client/assistant-attachments.ts:26-44` | 附件格式另写一份，与材料目录分叉。本分支已修。工作台从材料目录生成附件预检和文件选择清单，保留原有提示与图片缩放规则。 |
| L41 | `apps/local-host/src/model-provider-list.ts` | 文本协议清单另写一份。本分支改用 `TEXT_MODEL_API_FORMATS`，拒绝数组冒充表单字符串。 |
| L42 | `character-import-discovery.ts:25` 等 3 处 | 三份可执行文件搜索目录各不相同 |
| L43 | `apps/local-host/cloudflare/worker.ts:18` | OAuth 回调路径另写一份，没有对账测试 |
| L44 | `plugins/native/coding/src/history-digest.ts` | 续轮只列前八条，容易误当成全部。本分支在续轮摘要和摘要材料中分别注明剩余失败和结果未知的命令数。 |
| L45 | `apps/local-host/src/assistant/assistant-agent.ts:35` | 压缩门槛写死 48K，缺 `window_ratio` |
| L46 | `apps/mcp/src/stdio.ts:95` | 32 个待处理请求就断开整个 MCP 会话 |
| L47 | `packages/plugin-runtime/src/source-pull-connector.ts:21,104,172` | 服务数、事件大小、设置值上限未登记，报错原因不对 |
| L48 | `prologue-conversation-board.ts:16` | 对话板只留 64 个已完成单元，无计数 |
| L49 | `apps/workbench/src/settings-assistant.ts:492` | 禁区应用选择只显示前 60 个，无「还有 N 个」 |
| L50 | `plugins/native/form/src/drafting.ts:85-87` | 起草问题静默截到 4 个、300/120 字 |
| L51 | `plugins/native/form/src/store.ts:115,466` | 「未命名问卷」写进数据 |
| L52 | `assistant-threads.ts:59`、`assistant-delegation.ts:170` | 工作标题后缀「· 评论」「委托」写进数据 |
| L53 | `modules/shelf/src/recipes.ts:107-113` | 翻译默认目标写死中文，目标语言是封闭清单 |
| L54 | `modules/shelf/src/shelve.ts:11` | 示例文件按名字认身份 |
| L55 | `horizontal/knowledge/src/text.ts:14-17` | 无标题文本只认中文编号标题 |
| L56 | `apps/local-host/src/computer/computer-windows.ts` | 本分支按 CU-G09 补上繁体「視窗」菜单。只提示同一应用可选的窗口，沿用菜单原名。 |
| L57 | `plugins/native/todo/src/views.ts:24` | 「陈旧」按 UTC 日比本地日。本分支已改，复用 Todo 本地日历，按本地午夜判断最近更新的日期。 |
| L58 | `horizontal/observation/src/holds.ts:53` 等 | 纯日期截止按 UTC 日末。本分支已改，留存到期日与查询共用本地日末，时刻保留原偏移。 |
| L59 | `apps/local-host/src/extension-host/worker-adapters.ts:67` | 按 `error.message` 判断错误归属 |
| L60 | `prologue-stream-usage.ts:29` | 只统计美元费用 |

| L61 | `server/src/team-ai/invocation.mjs:10-11`、`team-ai-http.ts:56` | 团队 AI 署名写死中文并存进观测（12-12 最终核对） |
| L62 | `team-ai-http.ts:53-59`、`server/src/team-ai/bindings.mjs:42-49` | 团队 AI 回答丢了截断信号（#3077 同类） |
| L63 | `apps/local-host/src/artifact-actions.ts:120-121` | 插件自存版本一律 JSON.parse，不看 media_type。111-3b 已改：正文按资产记下的类型读，是 JSON 才解析，其余给字节（`apps/local-host/src/version-bodies.ts` 的 `versionBodyContent`）。 |
| L64 | `team-memory-http.ts:32`、`server/src/team_memory.rs:56` | 团队记忆 16,000 字节上限未在 §4 登记，报错不说原因 |
| L65 | `packages/contracts/src/services/assistant-budgets.ts:14-15` | 一次带全 schema 的工具上限 128，没考虑模型窗口 |
| L66 | `server/src/team-ai/gateway.mjs:24-26` | 团队 AI prompt 上限 530,000 字节未登记；兜底文字写死中文 |
| L67 | `team-memory-http.ts:33-37`、`team_memory.rs:57-86` | 发布前的拒绝词表缺 R8 注释，TS 与 Rust 各写一份 |
| L68 | `team-approval-vote.ts:22` 等 4 处 | 团队请求 15 秒固定墙钟 |
| L69 | `horizontal/placement/src/index.ts:503,514,538-539` | 把状态拼进 cause 字符串再读回来 |
| L70 | `packages/contracts/src/modules/model-providers.ts:44` | 120K 默认窗口手抄 SDK 常量；48K 手算 |
| L71 | `workbench/browser/team-space-switcher.ts:63-64,75` | 回环只认 127.0.0.1；数字格式跟系统地区 |
| L72 | `apps/local-host/src/space-sync-http.ts:140` | 用 error.message 认错误身份 |
| L73 | `page-drafts.ts:277` 等 3 处 | `form-draft:` 前缀写了三份 |
| L74 | `server/src/realtime/room.mjs:6` | 实时单帧 2 MiB 未在 §4 登记 |
| L75 | `apps/local-host/src/project-version-stores.ts`（还原时 `markUnavailable` 的原因） | 把还原的版本标成不可用的原因写死中文，应换成结构化原因或词典里的词（111-3b 发现，未改） |

做完一条就把这一行改成「已合 #N」；全部做完后删除本条目。
