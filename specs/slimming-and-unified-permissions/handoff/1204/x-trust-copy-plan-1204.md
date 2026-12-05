# X-3 (E) 安装确认与插件设置里的信任文案：一页方案（12-04，待统筹审界面与文案）

分支 `x/113-x3-packages`。依据：决定 70（删签名、信任分级、发布者公钥、吊销）与 #2528（「信任只看这份代码是不是主人」）。目标：人在安装确认和插件设置里只看到白话——**谁做的、装到哪、它能做什么、碰到哪些地址**；不出现签名、指纹、发布者编号、内部权限名。

## 1. 现在界面上还有的（逐条）

| 位置 | 现在（zh） | 问题 |
| --- | --- | --- |
| 设置 · 安装插件包说明 `settings-plugins.choose-signed-plugin-package-before-anything-installed-see` | 「选一个签过名的插件包。…」 | 签名已删 |
| 设置 · 随应用自带 `settings-plugins.signed-on-this-computer` | 「官方签名还没有提供。安装时由这台电脑签名，…」 | 签名已删 |
| 设置 · 安装预览标题下 `settings-plugins.signed-id` + `view.plugin_id` | 「<UUID> · 签名者 <key_id>」 | 指纹与内部编号 |
| 设置 · 安装预览与已装插件的权限行 `settings-plugins.ts:102` `row(item.permission, …)` | 标题是 `network:api.x.com`、`storage:private` 原样 | 内部权限名 |
| 设置 · 预览「需要的能力」`settings-plugins.ts:258` `row(item.capability_id, …)` | 标题是能力编号 | 内部编号 |
| 设置帮助 `settings-help.plugins.scope` | 「外部包先核对发布者签名与权限…」 | 签名已删 |
| 安装单（插件框）头部小标记 `package-install-card.from-publisher` / `made-by-you-this-computer` | 「发布者：<publisher_id>」/「你做的 · 这台电脑」 | `publisher_id` 是包里自报的编号，不是人能核对的身份 |
| 能力包 `kit.export-content-package` / `kit.review-content-package` | 「内容包原样带签名…」 | 签名已删 |
| 装回旧版 `unavailable-plugin-stage.original-package` / `restore-failed` | 「选择原签名包」「请确认使用的是原签名包」 | 签名已删 |
| 安装失败 `common.package-install.signature-invalid` | 「签名未通过校验…」 | 随去签名一刀删码与词条 |

## 2. 改成什么（推荐）

1. **权限行一律用平台白话名**：安装单 `words()` 已有一套名字（「保存自己的数据」「连外部网站」「用你的模型」…）。把这张名字表从 `package-install-card.ts` 提到一个共用的工作台模块，设置页的安装预览与已装插件详情都用它；行标题 = 白话名，说明 = 插件写的用途，再下一行 = 平台的含义（`meaning`）。插件自定义的权限（`issues:write`）没有平台名，标题写「插件自己的权限」，用途照插件原话。`network:<host>` 与安装单一样合成一行并逐个列地址（本分支 D 已做）。原始权限 id 不上界面（只留 `data-permission` 给用例定位）。
2. **「需要的能力」**：标题用能力的显示名（动作目录里有），找不到时写「另一个插件的功能」，不出编号。
3. **谁做的**：头部只分两种白话——「你在这台电脑上做的」与「来自 <Manifest 的 name/作者显示名>」。不再出 `publisher_id`、`key_id`、指纹、UUID。官方标签（决定 70 允许的展示层标签）只认随应用自带的清单，写「Molis Work 自带」。
4. **删掉三句签名话**：「选一个签过名的插件包」→「选一个插件包。装之前会先列出它能做什么，由你决定；选好文件本身不会安装任何东西。」；「官方签名还没有提供……」整句删；「签名者 {id}」整段删（连同前面的 UUID）。
5. **设置帮助**：「外部包先核对发布者签名与权限」→「装之前先给你看它能做什么，你同意后才启用。」
6. **能力包与装回旧版**：「原样带签名」→「原样带上」；「选择原签名包」→「选择原来的安装包」；「请确认使用的是原签名包」→「请确认选的是装这一版时用的那个包」。
7. 三语同改；用词对齐 `GLOSSARY.md`，过 `node scripts/audit-ui-copy.mjs`。

## 3. 与「安装号去签名」那一刀的分工

- 本段（E）只改**界面文案与显示**，不动安装身份与库结构；`signature_invalid` 码、`publisher.key_id` 字段、`signed_here` 字段的删除随 #2614 合入后的「安装号去签名」一刀，同时清掉对应词条（零死代码）。
- 若统筹认为 3（谁做的）要等那一刀一起改（因为 `publisher` 字段届时会变形），E 先做 1、2、4、5、6。

## 4. 验收与用例

- 设置页安装预览 e2e（`security-invariants-plugin-trust-http` 的界面用例 / RAC-2619 e2e）加断言：界面文字里不出现 `:` 形式的权限 id、UUID、「签名」。
- 安装单组件板截图三语双主题重拍（`.impeccable/qa/review/`，不入库）。
- 不改任何拒绝语义；不新增门禁。

## 5. 要统筹定的

- 第 3 条「谁做的」现在改，还是随去签名一刀改？（推荐：现在改文案，字段随那一刀删）
- 第 1 条的共用名字表放 `apps/workbench/src/`（推荐）还是下沉到 SDK（插件作者也能用）？推荐放工作台：这是平台给人看的话，作者不需要。
