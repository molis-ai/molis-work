### A2 全量回归复核

A2 已合入 main `fb771a6545`。角色状态动作的三语说明现在写明了操作对象和所需编辑权。记忆历史按实际执行者逐版核对创建、停用、续期及后续编辑。角色预设用例在重启后按角色记忆 ID 验证项目清空结果。真实 Host 列出的 1,216 个动作都有合法效果，`destructive` 清单补入 `characters.members.state`，并将旧的两个 apply 名称更新为 `memory.batch.change` 和 `memory.session.clear`。[A2 验收与一步保存决定](https://github.com/molis-ai/molis-work/blob/3fe5701139c5a330efe03c556ba026ac13898b0d/specs/slimming-and-unified-permissions/spec.md#L484-L489)

构建、health 和测试类型门禁通过。本轮没有改动 S- 断言，没有新增“由拒变放”条目。QEA-10 在 A2 首次失败后同提交重试 9/9 通过，最近一次 main 定时全量也为 9/9。[A2 分片日志](https://github.com/molis-ai/molis-work/actions/runs/47566314457/job/145819929811) · [main 分片日志](https://github.com/molis-ai/molis-work/actions/runs/47448286120/job/145445088267)

**合并阻塞仍有一项。** MEM-15 的启用、停用两例均能续期、重启并重放原决定。点击撤销时，Work 请求把原条目的期限恢复为续期前已过去的日期，当前 Prologue SDK 拒绝提交，两个原断言仍红。真实 HTTP 和浏览器文件由统筹复跑。[Work 撤销断言](https://github.com/molis-ai/molis-work/blob/3fe5701139c5a330efe03c556ba026ac13898b0d/tests/memory-renewal.test.ts#L44-L49) · [SDK 提交前的期限检查](https://github.com/molis-ai/molis-prologue/blob/16d157178c312e2604506bbea6e2b3b1a5689de6/packages/sdk/src/memory/core/access.ts#L304-L321)
