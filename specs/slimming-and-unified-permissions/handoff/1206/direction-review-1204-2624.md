# 方向审阅 · #2624（C 批二，`c/113-c-batch2` @ `60ca2efef7`）· 12-04

**结论：方向对，但有必须改的（1 条，与 #2625 交叉）。** `pluginRefusalDoor` 在插件的动作门和场景门上去掉「别家的文案键」，不算干涉插件的表现：插件自己的话（本插件前缀下的键）和共用拒绝句照常能说，code、kind、details 和插件自己的 message 原样保留，被去掉的只是「借宿主或别的主人的句子说话」。这是防冒充宿主文案的指令与数据分层，与 C-05 一致，是必要的分层，不是审美或文案门。它对所有插件同一个门（`action-provider.ts`、`scene-provider.ts`），没有只给内置的分支；`platformRefusal` 用 WeakSet 只给宿主自己替插件报的失败担保，插件代码在扩展进程里拿不到，形状对。「已存绑定跑不了与使用位置同码」把拒绝收成一个判据（内核 `storedBindingUnavailable`，宿主场景客户端同码），也是在减少分叉。由拒变放：无。

## 必须改的

1. **「插件能用哪些文案键」这一条判据，和 #2625 各写了一份**
   - 现在：#2624 的判据在 `packages/plugin-runtime/src/plugin-refusal-door.ts:27`（`mayName`：本插件前缀，或 `isSharedRefusalTextKey`），宿主处理路由返回内容的出口 `apps/local-host/src/ui-error-words.ts` 的 `sharedRefusalWords` 只认共用句。#2625 在同一文件新增 `pluginRefusalWords`，自己再判一遍「本插件前缀」（`key.startsWith(reader.textOwner.prefix + ".")`），而且它的分支仍用 main 上的 `PLUGIN_BODY_TEXT_PREFIXES`，正是 #2624 要删的那个。两边正文都说「判据一致」，但代码里是两份，合起来还会冲突。
   - 为什么偏：§1.1 铁律 9「不叠重复判定」；#2624 自己的注释写的是「两条出口一个判据」。
   - 长期形状：一个判据函数（例如 contracts 里的 `pluginMayNameTextKey(key, textPrefix)` = 本前缀 或 `isSharedRefusalTextKey`），动作门、场景门、路由返回内容的出口都调它。#2625 的 `pluginRefusalWords` 只负责「用这个插件当前在跑的词条把键读出来」，判断交给这个函数。由后合的那条改，统筹定先后。

## 建议改的

- 正文「取舍」写了：插件转抛宿主动作带键的失败时，会丢掉宿主原来的话，退回成按类的通用句。这是平台门造成的信息损失。建议让宿主经动作客户端交给插件的失败也带上担保（同 `platformRefusal`），插件原样转抛时能保住宿主的话；跨进程序列化后 WeakSet 认不出，要另找办法（例如宿主在出口按 error 的 code 和来源复核）。**待核实**这在扩展进程下是否可行；不行的话，正文写明这是已知的取舍即可。
- `apps/local-host/src/integration-registry.ts`：新加的 `live()` 里又写了一次 `driver.builtin !== undefined || …`。`driver.builtin` 本身就是「内置集成」的特权分支（§3.1「官方集成归并统一声明式驱动」、§5.7.3 点名清 `INTEGRATION_DRIVERS`）。本 PR 只是沿用，不算新增，但请在正文挂一句：这条内置分支归哪条线、哪一步收。
- 正文第 ② 问「`common.error.judgment-deleted` 是否进共用拒绝句」：按长期形状，共用句只放「按失败种类的一句」和场景不匹配，判断规则被删属于判断规则主人的话，建议不进共用表，由主人的键表达。

## 看不清、需要写手说明的

- `isSharedRefusalTextKey` 从 `ACTION_ERROR_KIND_NAMES` 自动派生共用句，这是好的。但「宿主抛出的那条出口能读任何已登记的键」：插件的词条是否也登记进了宿主的文案表？如果是，插件自己的键在动作出口里由宿主文案表读，在路由出口里（#2625）由「当前在跑的那次激活的词条」读，这就是两套读法。请两位写手确认，并统一成一种。
