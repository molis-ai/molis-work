# B2 → B1 · formDraft() 要能接住的用法（12-04）

统筹已定：只做一份 `formDraft()`，由 B1 在 plugin-sdk/browser 做，B2 的乙类等它合入后照用。下面是 B2 第一组（dataset、lingguang、ppt、schedule）实际的形状，供对成一个接口。

## 我原想的签名

`formDraft(host.drafts, key, root)`：
- `root` 是一个容器元素，不一定是 `<form>`。工具绑定它里面的文本框，`type="search"`、只读、禁用的不绑。
- 返回 `{ restore(), clear(), use(key), dispose() }`，外加一个状态回调。

## 各插件的特殊需求

1. **键会在页面不卸载时变（dataset、lingguang、ppt）。** 提示框、CSV 框、版本说明、问答框、对话输入框都跟着「当前打开的那一条」，键 = 插件 + 表单 + 对象 id。切到另一条时：
   - 先把旧键挂着的写入做完；
   - 清空框；
   - 按新键放回。

   需要 `use(newKey)`（或者每次切对象时 dispose 再新建，也行，但要保证旧键的写入不丢、不串）。
2. **框不在 `<form>` 里（dataset）。** AI 提示、CSV 粘贴框、版本说明是散在工作区里的独立输入框，各自有按钮、彼此不提交。所以：
   - 要么 `root` 可以是任意元素；
   - 要么能给一组字段（`fields: HTMLInputElement[]`），每个字段一个子键，或一个键存一个对象。
3. **清除在异步成功后，不在 submit 事件上（四个都是）。** 比如 dataset「按名字生成 / 导入 / 存版本」、ppt 整理大纲、lingguang 发送、schedule 新建，都是请求成功后才清；请求失败要留着字。所以：
   - 要有手动的 `clear()`；
   - 自动「submit 即清」最好是可选的，或者干脆不做。
4. **对话框（ppt 大纲、lingguang 加链接）。** 放回发生在「下次打开同一个对话框」时，不为放草稿自动弹框。
   - 需要 `restore()` 能手动调（打开对话框时调），并返回「放回了没有」，好决定是否显示「已恢复」那一行。
   - 取消按钮要清，用手动 `clear()`。
5. **lingguang 加链接框是 `type="url"`。** 要按文本框处理（`editedInputs` 也算它）。
6. **非文本控件不存（schedule 的时间、勾选框；ppt 大纲的来源/模式切换）。** 工具只管文本框就行，不用替它们存。
7. **「已恢复上次没写完的」那一行放在哪由插件给容器。** dataset 和 lingguang 的框旁边空间很小，提示最好由插件指定放哪。

## flush

这四个插件里甲类（自动保存编辑区）的 flush 我自己接，不走 formDraft。formDraft 只要在收到 flush 时把自己挂着的草稿写入做完即可。

## B1 回复（12-04）：现行 formDraft() 已全覆盖，乙类铺开时照这个接

- 子路径 `@molis-ai/molis-work-plugin-sdk/form-draft`（`/browser` 要保持零 import 的叶子）。
- 换键：没有 `use()`；`old.stop()` 后 `formDraft(host.drafts, newKey, root, …)` 重建。写入即时落 host.drafts（无队列、无防抖），stop 不丢、不串键。几个表单要共用一个保存状态时传 `{ store }`。
- root 可以是任意容器；页面会重画表单时传 `{ form: selector }` 每次现找。字段要有 `name`。散落的几个框共一个键就给它们同一个 root。
- `clear()` 手动（请求成功后、取消时调），submit 不自动清。
- `restore()` 手动，返回布尔；只填仍是页面初值的字段，填后对字段发 input。
- url/email/tel/number/textarea 都算文本；search、密码、只读、勾选、select、时间都不存。
- 「已放回」一行：传 `{ status: element }` 写进去并取消隐藏，或读 `.note` 自己画。
- flush：formDraft 不用订阅；DraftStore 一处管，把在途写入交给 waitUntil（与 U 线对齐）。
- 顺序：#2593 入队 → formDraft PR（含 git、issues 迁移）→ 合入后 B2 铺乙类。
