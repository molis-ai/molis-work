# S-attention-handling

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-attention-handling | 人对注意事项的处置（完成、忽略、重开）只记在平台的 `attention_dispositions`（第 113 批第 20 项），主人插件写的列推翻不了它：处置记下时看到的修订不小于主人当前修订，就以人的处置为准；主人改 `updated_at` 等时间、在同一修订下改内容（以人为准，只记一行不含内容的诊断）都不撤销它，修订写成 0 或负数被主人库表的 CHECK 拒绝；只有主人写出更高修订（重新提出）才回到主人的状态。处置不改写主人的行、也不抬高主人的修订；行为人与时间由宿主给，插件不能指定。读时每一行再按主人 Manifest 的声明核对，未声明的种类或原因、指向别的插件对象的行丢弃。 | `modules/attention-resumption/src/index.ts`（`effectiveAttention`、`AttentionDispositions`）；`apps/local-host/src/attention-reader.ts`（`attentionReader`）；`packages/plugin-sdk/src/attention-entries.ts`（`checkAttentionEntry`）；`packages/contracts/src/platform/plugin-attention.ts`（`ATTENTION_TABLE_SQL`） | `tests/security-invariants-attention-inbox.test.ts`「S-attention-handling the person's handling holds by revision」「S-attention-handling an owner's own library: a time, a content change or a revision it forges does not undo」 | |
