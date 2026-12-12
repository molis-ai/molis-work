# BL-hardcoding-reaudit-1211

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-hardcoding-reaudit-1211 | 写死整改收尾时，按[附录 B](../hardcoding-remediation/spec.md#附录-b写死逻辑审查-prompt) 对 main 复查。查出的中、低影响项逐条见下表 | 2026-12-11 复查 main `41cbbc1d8f`（#3013 合入后） | 整改 | 高影响的 4 项已在收尾 PR 里修好，12-12 复查补修了 C-05 的繁体与日文句式。下表都不会让安全检查失守或丢数据，按影响排在后续批次 | 无 | P2 | 待排批次 |

复查分三路：R1/R5、R2/R3、R4/R6/R7。每条都打开前后文核实过；已在[盘点清单](../hardcoding-remediation/inventory.md)、第 127 批和其他 backlog 登记的条目不重复列出。

收尾 PR 已修好的 4 项高影响：

- Shelf 给 AI 读的正文只到 2 万字；
- C-07 禁区应用名单不认日文和繁体；
- C-05 记忆防注入名单不认日文；
- 首页「下一步」的默认规则只收自带插件的 `joins`。

## 中影响

| # | 位置 | 问题 | 改法 |
| --- | --- | --- | --- |
| M1 | `apps/local-host/src/connectors/outbound-mcp.ts:115` | 交给模型的外部 MCP 工具说明只取前 400 字，不标截断 | 已修。发现工具时保留完整说明。 |
| M2 | `horizontal/memory/src/learning.ts:94,96` | 记忆提炼只给模型最近 30 条记忆、20 条建议，不说明省略了多少 | 已修。提炼时传入授权范围内的记忆和建议，不再按固定条数丢弃。 |
| M3 | `apps/local-host/src/context-onboarding-sessions.ts:19,94-102` | 超过 40 个会话时，后面的会话不读，也不提示 | 用游标读完，或写出「还有 N 个会话未读」 |
| M4 | `apps/local-host/src/assistant/assistant-questions.ts:5,19` | 回答草稿超过 2 万字时保存被拒，前端把错误吞掉（违反决定 91） | 已复核。存储已经支持超过 2 万字的回答（assistant-answers.test.ts），本次补上草稿保存失败提示。 |
| M5 | `horizontal/agent-host/src/code-intelligence/lsp-client.ts:47` | 每个 LSP 请求 15 秒就强行结束；jdtls 这类慢的语言服务器用不了 | 随本轮取消，有进度时续期；或在 `LanguageServerSpec` 加 `timeout_ms` |
| M6 | `project-replication-content.ts:77` 等 4 处 | 项目名超过 120 字就发不出、收不进，报的却是「范围不匹配」 | 已补齐。项目同步已修，本次去掉聚合复制入口的 120 字限制，仍校验非空与操作身份。 |
| M7 | `plugins/native/coding/src/session-source.ts:42,47` | 别的 AI 读 Coding 会话时只看到最近 3 轮，每轮截到 1,200 字，不标省略 | 按轮次分页，或说明省略了多少并指向全文读取 |
| M8 | `apps/local-host/src/sessions-ports.ts:49-52` | 读外部工具会话的命令 15 秒就强行结束；8 MiB 缓冲没有在 §4 登记 | 只随调用方取消；8 MiB 补登到 L5-16 |
| M9 | `packages/storage/src/adapters/file-secret-store.ts:151,204` | 读钥匙串 3 秒就杀进程，本人来不及点允许 | 可能弹出授权框的读取不设墙钟 |
| M10 | `apps/local-host/src/browser/browser-page.ts:652-660` | 侧栏浏览器的出错说明写死中文，存进 `problem.message`，en/ja 用户也看到中文 | 只存 `code`，界面用 `t()` 取词 |
| M11 | `horizontal/agent-host/src/adapters/prologue-waits.ts:24-37` | 「在等什么」的标签写死中文，存进合同字段；会话名靠正则从标题里切出来 | 合同存 `kind` 和参数，界面用 `t()` 拼 |
| M12 | `apps/workbench/src/browser/characters/import-client.ts:295` | 角色任务只能交给进程内的自带 Coding，外装插件找不到也收不到 | Manifest 声明「接受角色任务」，经插件框桥转发 |
| M13 | `apps/local-host/src/project-deleted-owners.ts:106` | 删除项目的确认框不列外装插件的分区库 | 已修。删除确认展示分区的已安装插件及卸载后保留的库。 |
| M14 | `apps/local-host/src/installer/runtime-config-adapters.ts:11-13` | 安装器写死 `~/.codex` 和 `~/.config`，不认 `CODEX_HOME`、`XDG_CONFIG_HOME` | 路径从 `EXTERNAL_TOOLS` 推出 |
| M15 | `apps/local-host/src/system-materials-actions.ts:270-276` | 另抄一份扩展名对应 MIME 的表，.docx 被标成 `text/plain` | 用 `materialFormatOf()` |
| M16 | `apps/local-host/src/plugin-notification-delivery.ts:46-50` | 手写「自带加外装」合并，自带接收方永远排在前面 | 用 `effectivePluginManifests` |

| M17 | `modules/shelf/src/surface/search.ts:55-64` | Shelf 里的 docx、xlsx 等文件给 AI 读时正文为空；PDF 只给 2 万字预览，不一定标截断（2026-12-12 复查） | 已修。具有材料读取权限时按需提取并分页，区分预览、正文和读取失败。 |
| M18 | `apps/local-host/src/judgment-rules-host.ts:82-83` | 首页规则名与说明写死中文并存进数据，en/ja 看到中文（G#25 只覆盖给模型的部分） | 存词条键，显示时 `t()`；说明进提示词登记 |
| M19 | `apps/local-host/src/automation-recommender/scan.ts:19` | 只读 `AGENTS.md`、`CLAUDE.md`，用 GEMINI.md、Cursor 规则等的项目判断不到已有配置 | 从外部工具登记表推出说明文件名 |
| M20 | `apps/local-host/src/extension-host/network-forwarder.ts:50` | 插件网络转发口直连，不走系统代理（129-4 接通后生效） | 复用宿主的代理选择 |

## 低影响

| # | 位置 | 问题 |
| --- | --- | --- |
| L1 | `apps/local-host/src/assistant/assistant-executor.ts:123` | 执行插件承接的工作只显示最近 6 轮，没有更早轮次的游标 |
| L2 | `horizontal/knowledge/src/organize.ts:143` | 知识整理只给前 60 个章节锚点，不给总数 |
| L3 | `horizontal/agent-host/src/adapters/ending-review.ts:40`、`announce-guard.ts:140` | 「声称做了但没做」复查只看回复末尾 3,000 字（另见 BL-docs-code-divergence-1211 A7） |
| L4 | `apps/local-host/src/mainline-http.ts:138`、`computer/computer-http.ts:124` | 正文超过 20 万字或标题超过 200 字被拒，提示里不说原因 |
| L5 | `packages/kernel/src/contextual.ts:121-139` | 情境推荐用手调权重，只交前 8 个去处给模型判断；缺 R8 注释和决定出处 |
| L6 | `apps/workbench/src/assistant-text-parts.ts:51,65-67` | 回复里的对象链接只认直角引号，并按标题找对象 |
| L7 | `plugins/native/coding/src/timeline-words.ts:55-76` | 失败卡片用正则读停止原因的文字，不读 `stop_category` 和 `error_code` |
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
| L28 | `plugins/native/cognia/src/browser/wire.ts:8` | 上传上限另抄一份 |
| L29 | `apps/workbench/src/browser/knowledge/import.ts:9` | 6 MiB 门槛没有从服务端常量推出 |
| L30 | `prologue-mcp.ts:53` 等 3 处 | C-02 凭证参数正则写了三份 |
| L31 | `network-forwarder-process.ts:20-31` | 系统 DNS 回落另写一份 |
| L32 | `plugins/native/feed/src/contract/feed.ts:47` | 来源枚举缺 R8 注释（仅显示分组） |
| L33 | `prologue-node-port.ts:96` | SDK 字节上限没在 §4 登记 |
| L34 | `agent-host-start.ts:143`、`shelf/src/clipboard.ts:4` | 已登记的上限缺 R8 注释 |
| L35 | `plugins/native/git/locales/*.json` | `integration-*-too-large` 死词条，还写着 256 KiB |
| L36 | `prologue-action-gateway.ts:204,713` | 给模型的纠错提示截断 schema 不标省略 |

做完一条就把这一行改成「已合 #N」；全部做完后删除本条目。
