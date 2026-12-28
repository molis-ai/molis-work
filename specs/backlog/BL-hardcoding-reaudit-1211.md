# BL-hardcoding-reaudit-1211

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-hardcoding-reaudit-1211 | 写死整改收尾时，按[附录 B](../archive/hardcoding-remediation/spec.md#附录-b写死逻辑审查-prompt) 对 main 复查留下的几处小项 | 2026-12-11 复查 main `41cbbc1d8f`（#3013 合入后）；2026-12-28 逐行对照 main `f986f07054` 重核 | 已知缺口 | 剩下的都不会让安全检查失守或丢数据，碰到同一文件时顺手改 | 无 | 低 | 碰到该文件的人 |

原表有中影响 29 行、低影响 75 行。2026-12-28 逐行对照后，已修好的和确认保留的都已删去（原表见 git 历史），下面是还在的。编号沿用原表。

| # | 位置 | 还在的问题 |
| --- | --- | --- |
| L13 | `packages/storage/src/adapters/file-secret-store.ts`（`preferKeychain`） | 正式版里设了 `CI=true` 也会改用文件密钥。改它会影响已存密钥从哪里读，要单独做 |
| L21 | `packages/plugin-sdk/src/skill-folder.ts` 等 | 扩展名对应 MIME、图片类型清单各写一份 |
| L22 | `context-onboarding-documents.ts`、`packages/contracts/src/services/materials.ts`、桌面端 `sensitive_path.rs` | 密钥文件名清单有三份，彼此不完全一致 |
| L23 | 桌面端 `host_port.rs`、`apps/local-host/src/host-endpoint.ts` | 端口段 TS 和 Rust 各写一份，没有对账测试 |
| L48 | `horizontal/agent-host/src/adapters/prologue-conversation-board-project.ts`（`CONVERSATION_KEEP_FINISHED`） | 对话板只留 64 个已完成单元，不说明还有多少 |
| L54 | `modules/shelf/src/admissions.ts`（`SAMPLE_NAME`） | 示例文件按名字认身份 |
| L55 | `horizontal/knowledge/src/text.ts`（`NUMBERED`） | 没有 Markdown 标题的文本只认中文编号标题 |
| L61 | `server/src/team-ai/invocation.mjs`（`attribution`） | 团队 AI 的署名写死中文，存进使用记录；页面上不显示 |
| L73 | `packages/plugin-sdk/src/page-drafts.ts` 等 4 处 | `form-draft:` 前缀写了四份 |

确认保留：L5（情境推荐的规则权重有注释说明用途）、L38（故障页读不到插件名时按序号显示）、L39（Goals 只认 Feed 的这一个推进动作，注释写明原因）、L68（两处 15 秒只用于短的状态与取消请求）、L69（同一字段里存的是 JSON）。

做完一条就删掉那一行；全部做完后删除本条目。
