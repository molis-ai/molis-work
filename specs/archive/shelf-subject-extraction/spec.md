> 归档（2026-12-13）：判定为**已实现**。一次性批次或审查修复工作单已完成并合入主干。

# Shelf 文档正文按需读取

负责人 Codex。目标为功能可用。Office 材料可能没有预览，PDF 预览也可能不完整。按用户 2026-12-12 决定拆分读取权限。

- `shelf.subject.read` 仍是 `shelf_item` 唯一的默认读取入口，只需 `shelf:read`。文字、Markdown、链接和网页分页读取完整副本。遇到需提取的文档，用中英日提示改用 `shelf.documents.read`，不读文档字节或预览。
- `shelf.documents.read` 另需 `materials:read`（S-39）。按材料目录从副本提取正文，宿主复用 Office worker。跟随调用方取消，不设超时。提取不全保留 `truncated`，无法提取时说明原因，取消或撤权继续报错。
- 两者都是 Home 并发只读动作，面向用户、工作流、Agent 和 MCP，无模型费用。以 `{ subject_id, page_size?, cursor? }` 请求，返回 `subjectContextPage`。共用 C-03、仅引用和图片处理，不改入库、搜索或原件。

运行 `pnpm build`、`pnpm boundary:check && pnpm health:check && pnpm lint:ci`。用 `node --import tsx --test` 在隔离 Home 验证两档 MCP 授权、默认入口、真实 PDF 和 Office 分页、失败、取消及敏感项拒绝。
