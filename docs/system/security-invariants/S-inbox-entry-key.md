# S-inbox-entry-key

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-inbox-entry-key | Inbox 与 Home 只按主人给的键（`<owner_plugin_uuid>:<entry_id>`）称呼一条注意事项，不按裸 `entry_id` 跨主人猜：两个主人持有同一 `entry_id` 时各是各的；裸标识、伪造的键、换了主人的同一标识都找不到任何条目（`inbox.entry_not_found`），整批选择先全部核过才调模型或生成页面，空键按输入不合法拒绝。`entry_id` 里的 `:` 属于标识本身，键只在第一个 `:` 处分开，主人部分必须是插件 UUID。 | `packages/contracts/src/platform/plugin-attention.ts`（`attentionEntryKey`、`attentionEntryOfKey`）；`plugins/native/inbox/src/plugin.ts` | `tests/security-invariants-attention-inbox.test.ts`「S-inbox-entry-key the Inbox names an entry by its owner's key」；`tests/inbox-action-scenes.test.ts`「QEA-147 Inbox consumes a registered judgment」 | `tests/pages-cross-module.test.ts`「W5-01-PAGES-08 Inbox generates via Pages」 |
