# C 线批二进度（分支 `c/113-c-batch2`，本地未推，12-04）

| 刀 | 状态 | 提交 |
| --- | --- | --- |
| 1 · #2610 两条断言 | 完成 | 9d7c7d91a7 |
| 2 · `common.error.*` 收成 11 句 + 宿主两条出口同一判据 + IUI-22 状态码 | 完成，定向测试绿，测试类型基线 3509→3507 | 73942cb226 |
| 3 · #2600 的「缺失」同码：内核 runScene 已存绑定跑不了时用 `storedBindingUnavailable`（已删 `judgment_deleted`，其余 `binding_invalid`）；本机宿主场景客户端跑前/消费前自查同码（判断找不到时取该绑定的 usages 回答，删没删由规则主人答）；新绑定、保存、目标列表仍 `scene_incompatible` | 完成，定向 15 个文件绿、测试类型基线 3507 不变；S- 用例 BRC-05 S-89 第三条拒绝码 `scene_incompatible`→`binding_invalid`（仍拒），PR 正文单列；inbox 删规则用例加两条宿主路径断言 | 60ca2efef7（前一个 908a1f7569 是合 main） |
| 4 · W1-f ② 窗口 | **等 #2614 合入**（X 方案 §0：S「库路径按 UUID」先合再开窗）；P 线 0b `consumes` 机械删要排在窗口前或后，与窗口的 Manifest 改动会撞 | — |
| 5 · 收尾、一个 PR | 3、4 之后 | — |

## 第 2 刀的小决定（PR 正文会写）

- **判据放在插件的门上**（plugin-runtime `pluginActionProvider` / `pluginSceneHandler` 经 `pluginRefusalDoor(text_prefix)`）：插件抛出的失败与动作、场景位置的不可用，`text_key` 只留本插件前缀下的键或共用拒绝句（contracts `isSharedRefusalTextKey`），别的键连同 `text_args` 去掉；码、kind、details、插件自己的 message 不动。进程内夹具与 ExtensionHost 插件都过这道门。
- 宿主抛出的出口（`resolveActionErrorText`）照常读任何登记的键：宿主自己的代码合法地抛 `workbench.*`，插件到不了那里。正文出口 `sharedRefusalWords` 收成同一份共用句，删 `PLUGIN_BODY_TEXT_PREFIXES`。
- **`platformRefusal(error)`**：宿主在门里替插件报的失败（ExtensionHost `#notAnswering` 的「插件没有回应」）用 WeakSet 登记，过门不剥。插件代码在扩展进程里拿不到宿主的 WeakSet。
- **取舍**：插件转抛宿主动作带键的失败会失去宿主的话（回落按 kind 的通用句）。
- 与 B2 `b2-plugin-error-words-1204.md` 相容：B2 在 local-host 加的 `pluginRefusalWords(body, reader)` 只认本插件前缀，和门的规则一致；我把自己的函数改名 `pluginRefusalDoor` 免得同名。合并时 `ui-error-words.ts` 只会在 `PLUGIN_BODY_TEXT_PREFIXES` 删除处有小冲突。
- `common.error.judgment-deleted` 要不要进共用拒绝句：由 #2600 作者定；现在不在（只有 11 个 kind 句）。
