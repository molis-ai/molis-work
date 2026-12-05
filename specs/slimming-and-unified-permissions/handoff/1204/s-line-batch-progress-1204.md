# S 线进度（12-04，按「少 PR、统一评审」）

## #2614 插件库按 UUID —— 头 7ecd3073ea（已推，正文已更新）
- 评审 0-1～0-3 按统筹裁定取更严：账本记发布者（`publisher_mismatch`）、Runtime `install` 拒同 UUID 另一发布者（在装或卸载留数据）、导出核发布者；0-4 清除整删 `libraries/` 单列在正文。
- 原 #2616（同步保留不认识的列）已合进来（合并提交 390a0d3b03），#2616 已关并留言指向 #2614；`sync_wording.py` 指引已改。
- 已 merge origin/main（82bd1a38b7）；`merge:regenerate` 无需重生。
- `test-typecheck` 只减（plugin-project-database 2→1），已 `--update --base origin/main`。
- health（`--base origin/main`）通过；`secrets:check` 通过。
- 定向共 29 个文件全绿，清单在 PR 正文「验证」。创作台冒烟 `plugin-studio-build` 10/10。
- X 交叉清单：`s-2614-crossover-for-x-1204.md`。

## #2604 第 20 项 S3 —— 头 f726db4596（已推，正文已更新，仍为草稿）
- Inbox 按主人的键称呼一条（原交 B1，本 PR 收完）：合同 `attentionEntryKey`/`attentionEntryOfKey`；路由 `/entries/:entry_key/status`、`entry_key(s)` 输入、判断对象与 Home `inbox_entry` 用键；新记录 `S-inbox-entry-key`。
- Home 级删数据卸载清每个分区的处置：`forgetAttentionHandlingEverywhere`，`S-attention-handling` 补用例。
- 113 页两条「交给别处的」改为已收；正文去掉这两项。
- 合 main（82bd1a38b7）后：api:update 重写 3 份快照（合并时丢了 S3 合同面）；test-typecheck 只减；health 通过（旧共享库写路注释从 legacy 改称 shared-library，兼容标记回到 main 水平；一处 assert.rejects 补匹配）；secrets 通过。
- 修订期望（desktop-tui、home-mcp-actions）按 S3 改为不变，正文单列。
- 定向约 20 个文件全绿，清单在正文「验证」。
