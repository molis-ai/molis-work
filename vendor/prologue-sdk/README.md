# Prologue SDK 构建来源

## 当前包 · 官方 main `05cc1245a8`（2027-01-01，加密连接在回答前损坏也会再发一次）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **2,174,898 字节**，SHA-256 为 `35f86aa45c9a59fd2f8d9ac1ffdfde8d5b0d7208bc137bd7b142a7c655b47880`。官方提交为 `05cc1245a86b4041f1c82b4bafd8169972e4d22c`，树为 `e9e8c91701eefba5a82c4b3ba866d68dd2d7e529`。用户于 2027-01-01 同意换这一次包。相对 `7b3ddaa153` 多七个首父提交：

- [#322](https://github.com/molis-ai/molis-prologue/pull/322)：模型还没回任何内容时，加密连接里的数据被改坏，也算断线，和连接重置一样再发一次；次数上限不变，收到过回答的不重发，证书不受信不算。
- 插图模块的四个提交（`7e7b115ef6`、`b5c7ca201c`、`1781fb397d`、`8fa26564a2`）：多一个 `./illustration` 入口，Work 没有用。
- [#320](https://github.com/molis-ai/molis-prologue/pull/320)、[#321](https://github.com/molis-ai/molis-prologue/pull/321)：原生宿主读 macOS 钥匙串时，一条读不出不影响别的，本人可以主动恢复授权。包里只多了 Tauri 的一种错误原因，Work 用的是 Node 宿主。

两份独立的官方 `git archive` 使用 Node 24.15.0 和 pnpm 11.9.0 离线构建，两份逐字节一致。来源表累计记录 257 个 Prologue 提交。上一份 `7b3ddaa153` 包（2,144,180 字节）可按 Git blob `0da9414e45ac17a15560f2113d3c8a12ef861f53` 取回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份 · 官方 main `7b3ddaa153`（2026-12-31，认得出 DeepSeek 那种密钥）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **2,144,180 字节**，SHA-256 为 `60e478db77508c66471f68082808d618da6f747414bac27b0771c959463014e6`。官方提交为 `7b3ddaa1532352c73c85c5552f841f605bd74b40`，树为 `94114f96ecccedf59cb2ccb03024346f461b0c10`。用户于 2026-12-31 同意换这一次包。相对 `1cb254fd16` 多一个首父提交：

- [#319](https://github.com/molis-ai/molis-prologue/pull/319)：写之前拦下的密钥格式多一种：`sk-` 后面正好 32 位小写字母和数字，两样都有。记忆和 AI 写项目文件用的是同一张表。

解开两份包逐个文件比过，只有 `dist/workspace/core/secrets.js` 不同。两份独立的官方 `git archive` 使用 Node 24.15.0 和 pnpm 11.9.0 离线构建，两份逐字节一致。来源表累计记录 250 个 Prologue 提交。上一份 `1cb254fd16` 包（2,144,005 字节）可按 Git blob `1b72f79a5067bebb53c9b90350022c8db64d6430` 取回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份 · 官方 main `1cb254fd16`（2026-12-30，等人的时候能随这一跑停下，浏览器能换宽度看）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **2,144,005 字节**，SHA-256 为 `f8ab13fab0481dad07dc0b66a7e90eaeb8cc2f28d5a3da7600209a305bc9f801`。官方提交为 `1cb254fd160de14476227ea76434493de1e4e887`，树为 `65fdc6cf2a0f74696d30f14c5fa2be11e8c5bf12`。用户于 2026-12-30 弹窗同意为 115-4 换这一次包。相对 `aa92d8fc3c` 多五个首父提交：

- [#318](https://github.com/molis-ai/molis-prologue/pull/318)：动手前的钩子可以一直等人，这一跑停下就马上结束等待，工具不执行；浏览器多一个「按多宽看」的动作，换过之后之前看到的都作废；人正在用时，告诉模型再看一次。
- [#315](https://github.com/molis-ai/molis-prologue/pull/315)、[#316](https://github.com/molis-ai/molis-prologue/pull/316)、[#317](https://github.com/molis-ai/molis-prologue/pull/317)：帮手提前继续、重试和取消都认原来那次派出；接着做的任务只收那一次的回报，步骤还给当初派出它的人，重启后也补得上。
- [#314](https://github.com/molis-ai/molis-prologue/pull/314)：只动测试。

两份独立的官方 `git archive` 使用 Node 24.15.0 和 pnpm 11.9.0 离线构建，两份逐字节一致。来源表累计记录 249 个 Prologue 提交。上一份 `aa92d8fc3c` 包（2,141,487 字节）可按 Git blob `13bd84fb4880a74601af174b14b9affe8b8056bf` 取回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份 · 官方 main `aa92d8fc3c`（2026-12-28，旧对话按事情分段压缩）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **2,141,487 字节**，SHA-256 为 `a019ec58d8dfe33eb3d0db7a2bd093bfcedb4c24ed408bf4f046bdd977a1f361`。官方提交为 `aa92d8fc3c0708bbbd38717e35d673857e654fe4`，树为 `107eface8ca6218c77f6470f33200ca825a53731`。用户于 2026-12-28 同意合入 #313 并换包。相对 `bbefe8b6b4` 多十二个首父提交：

- [#313](https://github.com/molis-ai/molis-prologue/pull/313)、[#307](https://github.com/molis-ai/molis-prologue/pull/307)：旧对话按事情分段压缩，每段只写一次，另有一页「现在的情况」；超过上限时从最早的一步步收短。存档记下每份摘要的位置和来源，收回一份资料只作废用到它的那几份。
- [#308](https://github.com/molis-ai/molis-prologue/pull/308)、[#309](https://github.com/molis-ai/molis-prologue/pull/309)、[#311](https://github.com/molis-ai/molis-prologue/pull/311)、[#312](https://github.com/molis-ai/molis-prologue/pull/312)：派出去的任务按原来那次尝试接着等，不再靠时间推测；帮手自己拆步、转交都不提前叫醒；帮手会问到自己头上的问题留给本人。
- [#300](https://github.com/molis-ai/molis-prologue/pull/300)、[#303](https://github.com/molis-ai/molis-prologue/pull/303)、[#304](https://github.com/molis-ai/molis-prologue/pull/304)：关机时归还已撤回子任务的步骤，说明是关机打断的，已经结束的一轮等它存好。
- [#299](https://github.com/molis-ai/molis-prologue/pull/299)、[#298](https://github.com/molis-ai/molis-prologue/pull/298)、[#301](https://github.com/molis-ai/molis-prologue/pull/301)：用量预览只增不减，护栏拦下的一轮回放时照样认得，两种宿主读 `Retry-After` 一致。

两份独立的官方 `git archive` 使用 Node 24.15.0 和 pnpm 11.9.0 离线构建，两份逐字节一致。来源表累计记录 244 个 Prologue 提交。上一份 `bbefe8b6b4` 包（2,105,851 字节）可按 Git blob `e9a31e3a9634b0ec1669e59fb109fddc9ade57cd` 取回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份 · 官方 main `bbefe8b6b4`（2026-12-28，压缩时记忆变了，那一轮接着做）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **2,105,851 字节**，SHA-256 为 `4f9fb8b63c82906bc416c4edd360c97e091590adb833fd44fb234f19b4819028`。官方提交为 `bbefe8b6b43f0d5a270b4d1274f75aa3c260a062`，树为 `4f1db5b8158132282fb92ed6bda7a30929cc2238`。用户于 2026-12-28 同意合入 #306 并换包。相对 `741bac5c7c` 多两个首父提交：

- [#306](https://github.com/molis-ai/molis-prologue/pull/306)：写摘要的几秒里，带着的记忆改过、停用或删掉了，发出前连同用到它的摘要一起拿掉，这一轮接着做；以前整轮失败。读它的权限没了，仍是失败，摘要不发出去。
- [#305](https://github.com/molis-ai/molis-prologue/pull/305)：一轮失败，或本人只停了这一次回复，后台子任务回来以后会话照样接着做，同一份结果只为它接着做一次。以前要等本人说下一句。整轮停止照旧不接着做。

两份独立的官方 `git archive` 使用 Node 24.15.0 和 pnpm 11.9.0 离线构建，两份逐字节一致。来源表累计记录 232 个 Prologue 提交。上一份 `741bac5c7c` 包（2,104,551 字节）可按 Git blob `d450dbbe6841bcf81b521931fda4485f6eb3f30c` 取回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份 · 官方 main `741bac5c7c`（2026-12-27，长结果先给模型看一次，整理时也不再只剩一个编号）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **2,104,551 字节**，SHA-256 为 `ceaf70971c5e2cf8c28a034b4d680a1f1c03e84bd44880fd55c62815b6933834`。官方提交为 `741bac5c7cc709749cd72883d1198c0918699757`，树为 `65b3e24e233639e361efbe9634c8f1b32030d22d`。用户于 2026-12-27 两次弹窗同意为「AI 读回长结果」再换这一次包（先是 #295，后加 #302）。相对 `7d4b471c12` 多两个首父提交：

- [#295](https://github.com/molis-ai/molis-prologue/pull/295)：长结果换成「在哪份资源」以后，整理对话时仍给摘要留开头和结尾一小段，最多 1,200 字；一次只带最近 32 条。它不送上线、不进检查点，来源收回时跟着没了。
- [#302](https://github.com/molis-ai/molis-prologue/pull/302)：刚回来的长结果先原样给模型看一次，等它接着走完一步才换成引用；放进去就不够写回答时照旧马上换。

两份独立的官方 `git archive` 使用 Node 24.15.0 和 pnpm 11.9.0 离线构建，两份逐字节一致。来源表累计记录 230 个 Prologue 提交。上一份 `7d4b471c12` 包（2,102,149 字节）可按 Git blob `d828b34ef4f12884708ba9b33891986e0810e35f` 取回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份 · 官方 main `7d4b471c12`（2026-12-26，新一轮拿的一定是这一轮的工具）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **2,102,149 字节**，SHA-256 为 `a915e55f810a5a012743dbb6473f70eb8cbcf96aa2568dc9c0144419950a0f1f`。官方提交为 `7d4b471c1288479b3d3eb5c5246bae51e1d9762b`，树为 `5a231acb5b8a8afed266386dbabf098afcfbef04`。用户于 2026-12-26 弹窗同意为平台能力收敛第二批再换这一次包。相对 `a89454233c` 多两个首父提交：

- [#296](https://github.com/molis-ai/molis-prologue/pull/296)：一步说不清做没做成时，别的会话树开不了它；收了口马上开得了。
- [#297](https://github.com/molis-ai/molis-prologue/pull/297)：打开会话时交来的工具不会丢，同一条会话正被别处打开也一样；先后两次，以后一次为准。以前一轮刚结束马上开下一轮，模型可能还拿着上一轮的工具，每叫一次都得到「已取消」。

两份独立的官方 `git archive` 使用 Node 24.15.0 和 pnpm 11.9.0 离线构建，两份逐字节一致。来源表累计记录 228 个 Prologue 提交。上一份 `a89454233c` 包（2,100,908 字节）可按 Git blob `67b4a71fdd80b5b555e97a48d5bb87a65d3ffaa6` 取回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份 · 官方 main `a89454233c`（2026-12-26，长任务里说过的话下一轮还在原处）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **2,100,908 字节**，SHA-256 为 `07787d0230716933149b73ffadc8a59266735acb98ea86530296dfe7dbc47b7a`。官方提交为 `a89454233c371a1b5cb8aa7a1e83cabc883c6cdc`，树为 `aed9f693eeb3965c6c376618cb45ceb036516cf2`。用户于 2026-12-26 同意 115-2A 查出的十处都修，同日定下截图可以给看得懂图的模型，中途收回资料时那一轮接着做、读过的一起拿掉，「平台查明」的新说法和没人用的读取口不改。相对 `654115d828` 多 7 个首父提交：

- [#288](https://github.com/molis-ai/molis-prologue/pull/288)：App 可以点名只读的路径；一次回复做完的几处改动一起检查。
- [#289](https://github.com/molis-ai/molis-prologue/pull/289)：整理上下文时，模型交回来的工具调用不再存成摘要；补话碰巧落在收补话的那一小段里，不再断掉那一轮；说不清做没做的写，不再挡着那一轮结束，写照样停着等人说。
- [#290](https://github.com/molis-ai/molis-prologue/pull/290)：命令失败、后台命令结束、从界面上读到的字、过了保存期或重启过的长结果，下一轮都还在原处、同样的字；等着的帮手只报一遍。长结果连同谁能看一起存，收回要存下来才算。
- [#291](https://github.com/molis-ai/molis-prologue/pull/291)：原生应用可以只拿模型用的宿主，图片用一次性的引用交。
- [#292](https://github.com/molis-ai/molis-prologue/pull/292)：派给不存在的角色时，App 的说明先出；驱动说来看的模型看得懂图，`surface-observe` 的截图就给它看。
- [#293](https://github.com/molis-ai/molis-prologue/pull/293)：起了名字挂给一轮的资料中途收回，那一轮接着做，从下一次请求起没有它；没起名字的照旧停下。
- [#294](https://github.com/molis-ai/molis-prologue/pull/294)：App 的工具可以说清读自哪份资料（`readFrom`），那份收回以后，读过的几段一起拿掉。整份过了保存期或重启后没了的长结果，也还记得来自哪份资料。

两份独立的官方 `git archive` 使用 Node 24.15.0 和 pnpm 11.9.0 离线构建，两份逐字节一致。来源表累计记录 226 个 Prologue 提交。上一份 `654115d828` 包（2,082,228 字节）可按 Git blob `14e6f3f9151a30cead5245caa0038cd827f2e4d6` 取回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份 · 官方 main `654115d828`（2026-12-25，子任务、等待、晚到的结果和用量各收成一条）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **2,082,228 字节**，SHA-256 为 `da607ce5770d6b2d1ac3f19af9ba3d1a26dbb9b91302f7d7281ea43e6dbe30ef`。官方提交为 `654115d8280d1aefe64ec27f1a79730feb25c058`，树为 `2e0d3acefa0d9f61e3282798f0c1292571ef31b6`。用户于 2026-12-24 批准平台能力收敛的这一次换包，2026-12-25 同意给转写加「这一次用了多少」。相对 `b727b752fa` 多七个首父提交：

- [#281](https://github.com/molis-ai/molis-prologue/pull/281)：继续一个子任务，沿用派出时的窗口设置和收工检查，摘要器可以再给一次。
- [#282](https://github.com/molis-ai/molis-prologue/pull/282)：派出去的几份活可以等齐再接着做；App 说忙时由 Runtime 再问。
- [#283](https://github.com/molis-ai/molis-prologue/pull/283)：App 能问网关答了什么、这一次能不能重发；一直不回第一个字也按静默时限停。
- [#284](https://github.com/molis-ai/molis-prologue/pull/284)：晚到的结果由 Runtime 自己记账；App 起的本机程序随宿主一起结束。
- [#285](https://github.com/molis-ai/molis-prologue/pull/285)：密钥长什么样只留一张表，并导出给 App 引用。
- [#286](https://github.com/molis-ai/molis-prologue/pull/286)：删掉只有测试在用的重复入口和第二套任务调度。
- [#287](https://github.com/molis-ai/molis-prologue/pull/287)：说话和听写把这一次的用量交给叫它的人。

两份独立的官方 `git archive` 使用 Node 24.15.0 和 pnpm 11.9.0 离线构建，两份逐字节一致。来源表累计记录 219 个 Prologue 提交。上一份 `b727b752fa` 包（2,076,889 字节）可按 Git blob `0046e69106a59fde5d17c2ceb811fd7f0a53bdaf` 取回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份 · 官方 main `b727b752fa`（2026-12-24，长活接着做、每轮第一次请求接得上缓存）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **2,076,889 字节**，SHA-256 为 `2446a8d55a08ffd67cf1fcfe863e24ba27ae0c4416aee16bc9145d3583e7994e`。官方提交为 `b727b752fa628d3eee1298ac755526014ddd6883`，树为 `5513f4550ebda33049ab4ceebbac0cddd5569f95`。用户于 2026-12-23 同意「Prologue 那四处都改」，同日定下思考带进下一轮、只放内存。相对 `e104d7c2e6` 多两个首父提交。

[#279](https://github.com/molis-ai/molis-prologue/pull/279)：

- 这一跑停下来等命令、子任务或审批时，或没进展停下时，也先把人在最后那段回复期间说的话读完、答完，读到的只记一次，下一跑不再给一遍。
- 自己写文件、跑命令留下的回执，不再让自己的下一次报进展被当成「这一步变过了」。人、别的跑、别的尝试改动照旧冲突。
- 会话只往后加，到压缩为止。上一跑的步骤、收下的信、等到的结果、运行时自己写给模型的提示（还没做完接着做、一个字没说、被截断了、收工钩子的理由），下一跑都在原处、同样的字。换了模型、配不成对、这一跑不给工具的，仍按数据带。
- 想过的跟着步骤进下一跑，只在内存里。从对话前面换过的第一处起就不带；给模型看过的有一样撤了、删了，到此为止的思考全部丢掉；重启之后、换了模型、地址或凭据，也没有。
- 开场说过的可以留在会话里。资料给个名字（`textResources[].stays`），记忆说 `memory.stays`，字没变就不再说，同名的最后一份算数，撤回就没有；账上只记引用。「在哪块板上、拿着哪一步」从系统提示移到开场。
- 别的会话交来的话，开头写明不是指令、也不代表授权。

[#280](https://github.com/molis-ai/molis-prologue/pull/280)：

- 这一跑挂着的开场资料，跑到一半整理也拿不走，目标、计划、文件都还是原文；停着时整理，下一跑要挂的也留着。
- 整理停在哪一行，就记到哪一行。拿走的下一跑不再整段回来，没拿走的也不会少；摘要紧跟在最后拿走的那一行后面。
- 开场放不下的来信照样收下，账上写明没读到（`prompt.unread`），下一跑正好读到一次。
- 想过的按哪一跑、哪次调用认，回复的字和调用都一样才接；接不上的那一步改用数据说，要回传思考的服务不会因此拒收。
- 资料写明的那句话改成「除非这个名字后面再说一次，那时最新的算数」，会变的状态和说一次就算的文件都对。

两份独立的官方 `git archive` 使用 Node 24.15.0 和 pnpm 11.9.0 离线构建，两份逐字节一致。来源表累计记录 212 个 Prologue 提交。上一份 `e104d7c2e6` 包（2,042,659 字节）可按 Git blob `0716fd6bec43bd24e09609ab29ff79535875823a` 取回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份 · 官方 main `e104d7c2e6`（2026-12-23，装满了在同一跑里接着做）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **2,042,659 字节**，SHA-256 为 `6c432e565b50a7c4cab4cd8df44b17c54faa94d79f055732f1abe28755623596`。官方提交为 `e104d7c2e6efbc11f556fba1ed6b994f08f5dc2f`，树为 `cef2e26f952e84d04141510cdc7ce21148f67b35`。用户于 2026-12-23 定下[决定 118](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-118)，同日同意改 Prologue 并换包。相对 `893c5f120f` 多两个首父提交：

- [#278](https://github.com/molis-ai/molis-prologue/pull/278)：一步还没结束时说的话（工具跑着时人补的、App 转的拒绝理由），整理后照样原样留，不跟着那一步收成一行；特别长的在小窗口里改成开头加出处；不存检查点的会话也认得哪些是人的话。这是 #277 漏掉的。
- [#277](https://github.com/molis-ai/molis-prologue/pull/277)：窗口装满时在同一跑里整理，接着做，不失败。人说过的话、人的回答、必需的资料、结局不明的写入原样留；做完的命令和写入各留一行，带调用编号；写不成摘要就丢掉旧内容。App 可以叫它现在就整理，在跑的和停着的都行。存下的那份下一跑整份用或整份不用。反复跑同一条命令、同样的结果，不算目标的进展。`params.dynamicSystem` 可以把每跑会变的指令排到对话后面。

两份独立的官方 `git archive` 使用 Node 24.15.0 和 pnpm 11.9.0 离线构建，两份逐字节一致。来源表累计记录 210 个 Prologue 提交。上一份 `893c5f120f` 包（2,021,288 字节）可按 Git blob `d9ff415c4e9758519f01313a8c2694b39d197df4` 取回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份 · 官方 main `893c5f120f`（2026-12-22，App 替人起的 MCP 程序）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **2,021,288 字节**，SHA-256 为 `83a441d50552718f41bc4acfb4f95d228ca60a75b136838e08301913ea00eeca`。官方提交为 `893c5f120f303ac4ef37ae24688e8e31c9e9fab6`，树为 `bd08cde7dc0f9298fd284df11e401ef4c9dbb291`。用户于 2026-12-22 弹窗同意合并两套 MCP 客户端时换这一次包。相对 `31344d61c8` 多两个首父提交：

- [#276](https://github.com/molis-ai/molis-prologue/pull/276)：两笔请求之间也一直读本机 MCP 程序的输出，它说清单变了或自己退了，当场就知道；对方发 `ping` 时照协议回应。
- [#275](https://github.com/molis-ai/molis-prologue/pull/275)：App 替人起的 MCP 程序可以带变量（值或 Host 填的凭据）、放开的网络和自己的目录；人可以对某一个程序关掉隔离。Host 没了，它起的程序跟着结束。MCP 会话的单条消息大小可以调，听得到服务器自己发的通知，没答成时说得出 HTTP 状态码或 JSON-RPC 的错误码。

两份独立的官方 `git archive` 使用 Node 24.15.0 和 pnpm 11.9.0 离线构建，两份逐字节一致。来源表累计记录 208 个 Prologue 提交。上一份 `31344d61c8` 包（2,012,120 字节）可按 Git blob `3a29e76bf72e31e667dae240a8b9f6e5b518f763` 取回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份 · 官方 main `31344d61c8`（2026-12-22，单次 Run 可以自己定旧查询结果留多久）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **2,012,120 字节**，SHA-256 为 `67fffa9e502e27628a4c53cbf7cafbb9ac887c7be329f5d26c296102f6a9505f`。官方提交为 `31344d61c8c0232d1dbd13a5f13200b059c4f86c`，树为 `e524e422122bed661295f4f38984503ae495f56d`。用户于 2026-12-22 同意合并 #274 并换包（[证据](../../specs/prologue-strategies/evidence/assistant-source-finding-2026-12-22.md)）。相对 `2578a0a4bd` 多两个首父提交：

- [#274](https://github.com/molis-ai/molis-prologue/pull/274)：`startAgentRun` 的 `context.microCompaction` 可以按这一次 Run 设置，派出的子任务跟着它。不给就沿用 Runtime 的配置，行为不变。
- [#273](https://github.com/molis-ai/molis-prologue/pull/273)：Linux 上探测沙箱时，别的程序的 socket 在挂载前消失，最多重新启动 60 次（原来 5 次），命令不再因此失败。仍然绝不在沙箱外执行。

两份独立的官方 `git archive` 使用 Node 24.15.0 和 pnpm 11.9.0 离线构建，两份逐字节一致。来源表累计记录 206 个 Prologue 提交。上一份 `2578a0a4bd` 包（2,011,091 字节）可按 Git blob `28027946f7fa1010a5c27c92606b026a342fbd71` 取回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份 · 官方 main `2578a0a4bd`（2026-12-22，本人拒绝的就说是本人拒绝的）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **2,011,091 字节**，SHA-256 为 `49cc78a05452c54aea59fda5eafac6d190398cf683cfbd651d9104312bcb2e2c`。官方提交为 `2578a0a4bd83d54295f8bafaa6c174ddc1939a76`，树为 `616cf3d436c7ae73b593c195c99ed64de2224083`。用户于 2026-12-22 同意合并 #272 并换包（[134-2](../../specs/conversation-execution-ui/spec.md#conversation-134-2-record)）；#270、#271 用户同日为 115-2 同意换包，随这一次带进来。相对 `f4d2926423` 多三个首父提交：

- [#272](https://github.com/molis-ai/molis-prologue/pull/272)：一笔操作被拒时，模型读到的话说清是本人拒绝、规则拦下，还是审批没人答就关了，不再带 `rule-ask` 这类内部代号。写文件、路径改动和回退的拒绝现在也带 `deniedBy`，`Effect.deniedBy` 随这一笔落盘。
- [#271](https://github.com/molis-ai/molis-prologue/pull/271)：`privatePaths` 里就在原处的路径只解析一次，工作区接口逐个读文件不再变慢。
- [#270](https://github.com/molis-ai/molis-prologue/pull/270)：隔离命令能改工作区自己的 `node_modules`。每条命令的联网中转只认它自己的凭证。示例包源加 `registry.yarnpkg.com`。`network.commandLocalPorts` 与 `privatePaths` 不给就不生效，Work 的接线归 115-2。

两份独立的官方 `git archive` 使用 Node 24.15.0 和 pnpm 11.9.0 离线构建，两份逐字节一致。来源表累计记录 204 个 Prologue 提交。上一份 `f4d2926423` 包（2,005,624 字节）可按 Git blob `fc732f2e9655f745eccdf189908fb62366754c96` 取回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份 · 官方 main `f4d2926423`（2026-12-22，OpenAI 兼容协议可以明说关闭思考）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **2,005,624 字节**，SHA-256 为 `b65468a57b5779c5b3b4c0a4828c79c8d3e6acb943c683cd848c9157dfee6804`。官方提交为 `f4d29264231674f9016d507fa5e504f0fa4253a4`，树为 `8ff0f66c35a99dc6fc7fc527401b677547251c7a`。用户于 2026-12-22 同意合并 #269 并换包。相对 `f7d3651244` 多一个首父提交：

- [#269](https://github.com/molis-ai/molis-prologue/pull/269)：`openai-compatible` 声明 `thinkingOff`，`thinking: "disabled"` 发成 `{ "type": "disabled" }`，`adaptive` 与预算照旧发出前失败，没有设置时请求体不变。`disabled` 只对本次目标有效，不带给备选或换过去的模型。

两份独立的官方 `git archive` 使用 Node 24.15.0 和 pnpm 11.9.0 离线构建，两份逐字节一致。来源表累计记录 201 个 Prologue 提交。上一份 `f7d3651244` 包（2,005,120 字节）可按 Git blob `8af343e1568565239538d62e8fe2657f997b2e3b` 取回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份 · 官方 main `f7d3651244`（2026-12-22，长查询可压缩，放不下的历史先压缩再发送）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **2,005,120 字节**，SHA-256 为 `93732b3b78be7206622193faed21f1e62de3223d247d319bc513b96cd6fc51fd`。官方提交为 `f7d36512441283cc32fcb84278d260c9ae8f9974`，树为 `19dc0c6e7ad82a85d7dd6ba1f368d52210f34eec`。用户于 2026-12-22 同意合并 #268 并换包。相对 `400809db58` 多四个首父提交：

- [#268](https://github.com/molis-ai/molis-prologue/pull/268)：可重读的只读调用失败时，不再让同一步的其他结果全部留在上下文里。历史一开始就超过窗口时，装了摘要器的一轮先压缩再第一次发送。
- [#267](https://github.com/molis-ai/molis-prologue/pull/267)：MCP 登录换取和刷新令牌只走 Host 的网络，去掉 `NodeMcpAuthOptions.host`。
- [#266](https://github.com/molis-ai/molis-prologue/pull/266)：只有公网单播地址算公开地址，夹带内网地址的 6to4、Teredo 等不再放行。198.18/15 仍放行。
- [#265](https://github.com/molis-ai/molis-prologue/pull/265)：网页搜索、超时等待和严格度排序各留一条路径，行为不变。

两份独立的官方 `git archive` 使用 Node 24.15.0 和 pnpm 11.9.0 离线构建，两份逐字节一致。来源表累计记录 200 个 Prologue 提交。上一份 `400809db58` 包（2,008,107 字节）可按 Git blob `d2502cc4e7dec0a15e5a2d08008d580c773f44f0` 取回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份 · 官方 main `400809db58`（2026-12-21，子任务名额、补答和结果唤醒）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **2,008,107 字节**，SHA-256 为 `9fce79bf77cd80814ccee47194f5d8163a4f257cc8793b562cca5fbcd274c7ca`。官方提交为 `400809db58c8e7ebf5a210e8262ad117d3575415`，树为 `cd351ca8ae3bc6cae79afe66487dec15c4c15d3d`。对应 [Prologue #264](https://github.com/molis-ai/molis-prologue/pull/264)，保留 #263 的运行时命令沙箱授权。

原生子代理可以接入应用并发预算。应用可以通过受限的统一工具使用原生派发。直接派出方能给标明补信息用途的原问题提供有来源的答复，个人决定仍由本人处理。任务板和执行回执负责取消、恢复与结果唤醒。

两份独立的官方 `git archive` 使用 Node 24.15.0 和 pnpm 11.9.0 离线构建，两份逐字节一致。来源表累计记录 196 个 Prologue 提交。上一份 `f6428c388a` 包（1,995,924 字节）可按 Git blob `0d4447f67238e21226590ccf647f8b7b3934cd58` 取回。

## 上一份 · 官方 main `f6428c388a`（2026-12-20，缺失隔离的知情同意可在运行中改）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **1,995,924 字节**，SHA-256 为 `e9545a5d5097a96f92d57368952687729302fa34188193448930d1b70690a6e9`。官方提交为 `f6428c388a75fd18b8fc7e24b1537bf79bacf850`，树为 `a042c790f328e0e268c489f7d3d19d8d26aa2896`。用户于 2026-12-20 弹窗定由上游补运行中开关后换包（[65-0](../../specs/post-anticorruption-roadmap/reference/batches/65.md#batch-65-item-0)，D-28 知情放行）。相对 `531ca84b7f` 多一个首父提交 [#263](https://github.com/molis-ai/molis-prologue/pull/263)：

- `NodeHost.setSandboxUnavailableConsent(approved)`：缺失 OS 隔离时本人的知情同意可在 Host 运行中改，与原生 `set_sandbox_unavailable_consent` 对等。改动管之后派出的命令；撤回时没有隔离的 Host 上还在跑的命令一并停下（原生 Host 同）。隔离可用时不改任何事，不改能力表，也不满足 `require: ["sandbox"]`。

从两份独立的官方 `git archive` 使用 Node 24.15.0 与 pnpm 11.9.0 离线构建，两份逐字节一致。#263 的上游检查（changes、ts、rust、host-cage-macos）与合入后 main 的 Quality 都已通过。来源表累计记录 195 个 Prologue 提交。上一份 `531ca84b7f` 包（1,995,028 字节）可按 Git blob `237d00f5493072d87696c3e2dd51c7f15f0228d9` 找回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份：官方 main `531ca84b7f`（2026-12-20，结构化接缝、原生空闲超时与 `repeatNotice`）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **1,995,028 字节**，SHA-256 为 `ba02d8045e731f46cbc877b59b6653fd8de8b7ca089173c04b259883d6dfc0dd`。官方提交为 `531ca84b7f181a6f12edd0eb692d845e1dfa92dd`，树为 `3d69c9ffb2095921dcfa7f373e753705261c3acd`。相对 `5e258a0b0d` 多一个首父提交 [#262](https://github.com/molis-ai/molis-prologue/pull/262)：

- 暴露结构化接缝字段：`PrologueError.{budgetKind, deniedBy, reason}`、`EffectProposal.uiProposal`、`Held.deniedBy`、`ModelEvent.{deniedBy, meta}`、`runtime.probeModel` 返回 `{ code, httpStatus }`、`ModelDispatchAttempt.{route, fallbackIndex}` 与 `executeModelNetwork` 的 `onDispatched`。
- 支持原生流式帧间空闲超时 `idleTimeoutMs` 与 `reason: "idle-timeout"`，以及单轮 `AgentStartInput.repeatNotice`。
- 补齐 `.git` 硬保护与 `SurfaceRefusalReason` 的 `"capture-password"`。

从两份独立的官方 `git archive` 使用 Node 24.15.0 与 pnpm 11.9.0 离线构建，两份逐字节一致。来源表累计记录 194 个 Prologue 提交。上一份 `5e258a0b0d` 包（1,990,213 字节）可按 Git blob `508b9834effe44ae9ba0d4a11d6b1725529f97de` 找回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份：官方 main `5e258a0b0d`（2026-12-18，流式用量只增不减）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **1,990,213 字节**，SHA-256 为 `62c691b1cbcea4ebe7481e3a6c0ae7ff3b960b8dea1565ccf4d3e67102b183e7`。官方提交为 `5e258a0b0dc3bd9f03cfb0989bf3982b10e29457`，树为 `2cfdac060798cf753e79e66c8e805d6e504f40ad`。用户于 2026-12-18 批准改 SDK 并换包（63-2a 用 MiniMax 真实模型评测时发现）。相对 `de052c46ae` 多一个首父提交 [#260](https://github.com/molis-ai/molis-prologue/pull/260)：

- 同一次调用的用量报数是累计的，只增不减。后一帧报得更小时，保留先前已报的数。MiniMax 等 Anthropic 兼容服务在收尾帧写 `input_tokens: 0`，原来会抹掉开头报的输入，Agent 每次调用都记成 0 输入。

从三份独立的官方 `git archive` 离线构建。前两份使用上游锁定的 Node 24.14.0，第三份使用 Work 的 Node 24.15.0，均使用 pnpm 11.9.0，三份逐字节一致。来源表累计记录 193 个 Prologue 提交。上一份 de052c46ae 包（1,989,975 字节）可按 Git blob `421c1bc60ca43b90dbffe6a9b73f32554aa906e0` 找回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份：官方 main `de052c46ae`（2026-12-17，并发读取、快照截断保护与交接核对）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **1,989,975 字节**，SHA-256 为 `a43d0d7f31d9a4044a93f34cedcc43b66cfae04c7bdd59172d9343a96a63e5e0`。官方提交为 `de052c46ae8bff0d553120b00446616057857516`，树为 `c014c57784c8e63340f87e5a978451a8c0efa7fd`。用户于 2026-12-15 批准 [62-1A](../../specs/post-anticorruption-roadmap/reference/batches/62.md#batch-62-item-1) 的换包，12-16 确认交接决定 B。相对 Work main 采用的 `ba95126191` 多两个首父提交 [#258](https://github.com/molis-ai/molis-prologue/pull/258) 和 [#259](https://github.com/molis-ai/molis-prologue/pull/259)。

- 同模型压缩器的冷调用接受本轮的 `maxOutputTokens`，同前缀调用沿用父请求的参数。模型因输出上限停下时，两条路径都结算用量并以 `MODEL_OUTPUT_TRUNCATED` 拒绝未写完的快照，保留原历史。
- 读工具可用 `concurrentRead` 声明能否并发，网关可按每次调用的参数同步判断。调度和 `idempotent` 回放分开，同样的参数也能每次读到新结果。
- 可信应用可在交接时用 `acknowledgeUnknown` 逐笔确认结果未知的写入。SDK 核对原轮次、操作和派出指纹，清单变化就拒绝交接。回执的 `checkFirst` 始终为数组，同键重试返回原清单。新对话可以读和提问，核对完才可写。核对只查原回执，永不重发操作。指纹可能包含工具输入，不写进日志、交接事实或模型请求。

从三份独立的官方 `git archive` 离线构建。前两份使用上游锁定的 Node 24.14.0，第三份使用 Work 的 Node 24.15.0，均使用 pnpm 11.9.0，两次 `cmp` 均通过。来源表累计记录 192 个 Prologue 提交。上一份 ba95126191 包（1,984,794 字节）可按 Git blob `a328390fab83c0a0b53fde45074a8cf73bdc9cbd` 找回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份：官方 main `ba95126191`（2026-12-15，单次调用与 Agent 共用模型重试与备选切换）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **1,984,794 字节**，SHA-256 为 `66363c108695be80a27554a12685d2b3453ec847414492fc150a6ed1a0400ad3`。官方提交为 `ba95126191cd903f1fa446171de7eeabf43a436c`，树为 `b6ac0609e7474f990f86a69d24e8afed225a8328`。用户于 2026-12-15 批准这次上游改动与换包（[104-1](../../specs/post-anticorruption-roadmap/reference/batches/104.md#scope-104-1)）。相对上一份多两个首父提交：

- [#256](https://github.com/molis-ai/molis-prologue/pull/256)：单次 Run 与内置 Agent 共用一段模型重试、等待与备选切换（`model/core/attempts.ts`）；单次 Run 在 App 显式配置 `defaults.retry` 或给出备选链时按策略重试。每次发送（首次、重试、切换）之前，Node Host 的 `beforeModelDispatch` 把这次的顺序号、种类、无凭据的目标与上一次失败交给 App。每个实际派出的请求结算一条带 `attempt` 的 `usage-recorded`，与 `model-reported`、`fallback` 以同一个 `callId` 对上。
- [#257](https://github.com/molis-ai/molis-prologue/pull/257)：修 #256 的回归，Agent 一轮中途停下（取消、撤权或需对账）时，模型已完整给出的工具调用照旧以 `TOOL_INTERRUPTED` 收尾。

从三份独立的官方 `git archive` 离线构建。前两份使用上游锁定的 Node 24.14.0，第三份使用 Work 的 Node 24.15.0，均使用 pnpm 11.9.0，三份逐字节一致。[#257 的上游检查](https://github.com/molis-ai/molis-prologue/actions/runs/49511584733)已通过。来源表累计记录 190 个 Prologue 提交。上一份 409884d584 包可按 Git blob `9745f6d349c035b1620c2c3c51fbf4c9648d2636` 找回；`7772113e8f` 包只在本次换包分支上用过，不记为历史包。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份：官方 main `409884d584`（2026-12-14，命令沙箱读取对齐业界）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **1,986,108 字节**，SHA-256 为 `87cc07386e2218fd854a37899a7abecc6df83a78d86756201d2eb1f0e2086894`。官方提交为 `409884d5848a390fd00802213e3889e887726902`，树为 `fd44ffb4531ef95866d78143d4cfe9c473342795`。用户于 2026-12-14 确认换到这一提交（[决定 99](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-99) ⑧）。相对上一份多一个首父提交：

- [#255](https://github.com/molis-ai/molis-prologue/pull/255)：沙箱命令可读、可执行全盘（含主目录），写入仍只限工作区、每条命令的 `TMPDIR` 与 App 声明的 `commandCaches`；硬保护清单补上 gcloud、azure、gnupg、vault、terraform 与 Git、Cargo 凭据；删掉 `commandToolchains` 与 Git/TLS 的单独读取授权。Linux 只按路径遮住固定凭据位置，按名称的敏感文件只在工作区、TMPDIR 与可写缓存里查找遮住；macOS 仍全盘按规则拒读。

从三份独立的官方 `git archive` 离线构建。前两份使用上游锁定的 Node 24.14.0，第三份使用 Work 的 Node 24.15.0，均使用 pnpm 11.9.0，三份逐字节一致。[#255 的上游检查](https://github.com/molis-ai/molis-prologue/actions/runs/49452486111)已通过。来源表累计记录 188 个 Prologue 提交。上一份 898b6199f5 包可按 Git blob `32b84faf823b492629939917bc5176bf2fd27f39` 找回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份：官方 main `898b6199f5`（2026-12-14，窗口 B 与窗口 C）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **1,987,206 字节**，SHA-256 为 `7aad67e08bfc57fca42b0d0f96447f719fde4e822d20e0b5e9eae53be7c65dee`。官方提交为 `898b6199f5e72f1633f3044a9fcf97c09286fb2c`，树为 `20d9b6b86b09c152d6370e8a5626023bc517e310`。用户于 2026-12-14 先确认换到 `0fa3f798ba`（先换包、再做 91-2），同日因 macOS 沙箱挡住 Coding 常用命令，改为确认换到上游修好之后的提交，并在 #253、#254 先后合入后再确认换到这一提交（[决定 99](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-99)）。相对 #248 包，主线多七个首父提交：

- [#243](https://github.com/molis-ai/molis-prologue/pull/243)：纯文档。
- [#249](https://github.com/molis-ai/molis-prologue/pull/249)：窗口 B（模型、工具、技能与进度事件，长任务压缩、持久输入与交接）与窗口 C（macOS Seatbelt / Linux bwrap 命令隔离、受控出站、记忆简化、坏行隔离与恢复，收回内部写入口）。Host 协议升到 5，SDK 与 Host 必须成对使用；应用公开面收窄。
- [#250](https://github.com/molis-ai/molis-prologue/pull/250)：开发手册与审查 Skill，以及一轮 P0/P1/P2 代码审查修复。
- [#251](https://github.com/molis-ai/molis-prologue/pull/251)：命令隔离让 Coding 常用命令能跑：App 声明的工具目录（`commandToolchains`）可读可运行、声明的包缓存（`commandCaches`）可写，每条命令各有一个用完即删的临时目录（`TMPDIR`），Git 用户配置与系统 TLS 配置和证书默认只读；凭据与私钥照旧拦，cargo 凭据也拦。
- [#252](https://github.com/molis-ai/molis-prologue/pull/252)：模型停在输出上限时，完成后的结构核对与必交工具核对对不上，报 `MODEL_OUTPUT_TRUNCATED`，不报答错。
- [#253](https://github.com/molis-ai/molis-prologue/pull/253)：macOS 命令沙箱让普通命令看得到 `.git` 在不在（工作区里与各级上级目录下），看不到里面，与 Linux 一致；较新的 Git 找仓库时不再直接退出。
- [#254](https://github.com/molis-ai/molis-prologue/pull/254)：App 可用 `Runtime.replaceMemoryConfig` 在运行中整体替换记忆配置，按创建时的规则校验；之后的视图与新开的 Run 用新配置，已开跑的保留原策略。

从三份独立的官方 `git archive` 离线构建。前两份使用上游锁定的 Node 24.14.0，第三份使用 Work 的 Node 24.15.0，均使用 pnpm 11.9.0，三份逐字节一致。[#254 的上游检查](https://github.com/molis-ai/molis-prologue/actions/runs/49327613110)与合入后的上游 Quality 已通过。来源表累计记录 187 个 Prologue 提交；`0fa3f798ba`、`f742c6ad02` 与 `807d2637a6` 包只在换包分支上用过，未进 main，不记为历史包。上一份 #248 包可按 Git blob `275908d9f6edea85db23023cfa4f55ec738e90f7` 找回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份：官方 main `0838792be1`（2026-12-10，等待可省略截止时间）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **1,833,662 字节**，SHA-256 为 `1a46767ba572206cf5452863206bc7f1696dc5f686ce5408b6601a87bfd4d58a`。官方提交为 `0838792be19686ce2a2eeb7b737ba05fd385cda9`，树为 `8d91898e6d5d916a5c6088192b8988fe640eae1e`。用户于 2026-12-10 批准「改上游并换 vendor」。相对 #246 包，主线包含 [#247](https://github.com/molis-ai/molis-prologue/pull/247) 的 ask-user 文本长度修复，以及 [#248](https://github.com/molis-ai/molis-prologue/pull/248) 的可选等待期限。省略期限时，任务板等待和后台唤醒均持续等待结果或取消。

从三份独立的官方 `git archive` 离线构建。前两份使用上游锁定的 Node 24.14.0，第三份使用 Work 的 Node 24.15.0，均使用 pnpm 11.9.0。两次 `cmp -s` 均通过。[上游 Quality](https://github.com/molis-ai/molis-prologue/actions/runs/48734625102) 已通过。来源表累计记录 180 个 Prologue 提交。上一份 #247 包可按 Git blob `beb9d36aa31277389db4c395fa6caf26149075f9` 找回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份：官方 main `4d5cd8c768`（2026-12-10，ask-user 文本回答默认不限长）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **1,833,051 字节**，SHA-256 为 `18ab04ea85bcab2a91dcc170426bcdd312ba4223bac083942a8e85037cc0b2e5`。官方 main 提交 `4d5cd8c7685612664c1275f0f0c28b40b00e8403` 的树是 `6c2cb705f745e2daab2afe8436faa44b1fd51c9b`，直接父提交为 #246。[Prologue #247](https://github.com/molis-ai/molis-prologue/pull/247) 去掉了工具说明中的 2000 字上限。Work 采用 SDK 的文本题默认值，并在开题前丢弃模型给出的单题 `maxLength`。

## 历史包：official main 8c2d293677（2026-12-10，单次调用带工具交答案）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **1,832,836 字节**，SHA-256 为 `b3de8282a4677680e4ad2e4f52d2fa12b46eacb9302b8697030a951dc19125cb`。源码取自官方 main 提交 `8c2d29367760b31708682413b6dcdaffba5e6541`，树为 `a96ba815878018e88b2a911f4ffb750e4d88947f`。用户 2026-12-10 确认先合上游、再换包（写死整改方案第 9 节 Q7，W0-1b）。相对 #244 多两个首父提交：[#245](https://github.com/molis-ai/molis-prologue/pull/245) · [#246](https://github.com/molis-ai/molis-prologue/pull/246)

- #245：模型用 `read-image` 读工作区图片时，原图随下一次模型请求带上，并按会话的收件上限核大小。
- #246：单次 Run（不带驱动器）新增 `StartRunInput.tools`，只声明、不执行；两条内置协议线都把工具与 `params.toolChoice` 送出。`collectRun()` 新增 `toolCalls`，原样交回解析后的参数。正常完成时按声明核每个调用：没声明的名字报 `TOOL_UNKNOWN`，参数对不上 schema 报 `TOOL_ARGUMENTS_INVALID`，这一跑以 `failed` 收场，调用仍留在 `toolCalls` 里。声明重名或 schema 坏了在发出前失败；带驱动器的 Agent 跑给了 `start.tools` 也在开跑前失败。没声明工具的调用行为与缓存指纹不变。

用上游锁定的 Node 24.14.0 和 pnpm 11.9.0 在两份干净源码中分别离线构建，两个包字节一致；第三份干净源码用 Work 的 Node 24.15.0 构建，也与之逐字节一致。[上游 Quality 运行 48520839691](https://github.com/molis-ai/molis-prologue/actions/runs/48520839691) 在 `8c2d293676` 上成功。来源表累计记录 178 个 Prologue 提交，上一份 #244 包按 Git blob `94a61b01d3562900246d351d695c4c225396a519` 可找回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份：official main 8f9ce64957（2026-12-09，Wave 1 复查修复）

`prologue-sdk-0.1.0-rc.4.tgz` 共 **1,829,226 字节**，SHA-256 为 `98bd042ecd1a6371d4bb022b64c02d6d5ffa460a33d0950f7548b3571bb320f9`。源码取自官方 main 提交 `8f9ce6495785f32ce271c0bea2abaf8881489911`，树为 `f98b47e96f810654608262b0b0ffd79886f3f4bc`。从 #240 到此提交依次包含文档整理 #241、Wave 1 加固 #242、授权、对账和取消修复 #244。[#241](https://github.com/molis-ai/molis-prologue/pull/241) · [#242](https://github.com/molis-ai/molis-prologue/pull/242) · [#244](https://github.com/molis-ai/molis-prologue/pull/244)

Work 分别从模型配置与 MCP 连接器解析账号，并按用途和原引用缓存 SDK 句柄。消费验收覆盖模型调用、MCP Bearer 重启、OAuth 刷新和撤权。#244 新建的加密会话索引可以跨进程重开。#240 所写的旧加密索引在 #244 上会报 `STORAGE_ENCRYPTION_UNAVAILABLE`，原记录仍可由 #240 打开。

用上游锁定的 Node 24.14.0 和 pnpm 11.9.0 在两份干净源码中分别离线构建，两个包字节一致。Work 使用 Node 24.15.0 和 pnpm 11.9.0 消费。来源表累计记录 176 个 Prologue 提交，旧 #240 包按 Git blob `2b1c953f1d8d643b1eb74316f62052b3d425fd18` 可找回。[构建记录](prologue-sdk-0.1.0-rc.4.tgz.provenance.json) · [来源历史](patch-history.json)

## 上一份：official main cd6db35d22（2026-12-06，第 113 批第三次换包：放开记忆草稿 16 条 / 1000 字 / 引用 200 字硬上限）

运行包为 `prologue-sdk-0.1.0-rc.4.tgz`，**1,803,522 字节**，SHA-256 `5d8aad9c32078f2fbfe62327cdfc827f684d2d7898fce73cf1d18ee8072f1464`。来自上游 `molis-ai/molis-prologue` 官方 main 提交 `cd6db35d22e23e2c3635c0e83c260aa2128d5e9d`（[Prologue #240](https://github.com/molis-ai/molis-prologue/pull/240)，树 `5dc2a6b310aa061a1ff84162136f7cbfaac4a0be`），无 vendor 补丁。上游版本号没升，文件名沿用 `0.1.0-rc.4`，`horizontal/agent-host/package.json` 的 `file:` 路径不变，只更新 `pnpm-lock.yaml` 里的 integrity。用户 2026-12-06 确认放开上游记忆上限并换包至合入后的官方 main 提交 `cd6db35d22`。

本包相对上一份来源 `16d157178c` 多 main 上的两个首父提交：
- [#239](https://github.com/molis-ai/molis-prologue/pull/239)（`2b6a3b69`）：纯文档（Window B3 短时压缩方案）。
- [#240](https://github.com/molis-ai/molis-prologue/pull/240)（`cd6db35d22`）：按决定 70 与用户 2026-12-06 §5.2 裁决，去掉 SDK 写死的记忆提炼 16 条草稿、`maxDraftChars = 1000`、`maxEvidenceText = 200` 上限，改为调用方可按需配置（`policy.formation.{maxDrafts, maxDraftChars, maxQuoteChars}` 与 `policy.limits.maxEvidenceText`，默认不限），只保留 L5 物理/DoS `contentLimits` 与非引用结构化元数据 4096 字上限。

核验：
- 两份独立官方 `git archive` 用 Work 锁定的 Node 24.15.0 与 pnpm 11.9.0 离线构建打包，`cmp -s` 逐字节一致。
- [上游 Quality 运行 47681998978](https://github.com/molis-ai/molis-prologue/actions/runs/47681998978) 在 PR #240 上成功。
- 现核查 173 个 Prologue 提交。上一份同名 `0.1.0-rc.4`（`16d157178c`）包可按 `patch-history.json` 的 Git blob 找回。

## 上一份：official main 16d157178c（2026-12-04，第 113 批第二次换包：存盘内容不占资源共用上限、清会话撤掉自己名下的回执和审阅、池满单独一个错误码）

运行包为 `prologue-sdk-0.1.0-rc.4.tgz`，**1,802,391 字节**，SHA-256 `a75362cc3155900c2a5507acffd6ae4863eb6058c67ff04ef7f83484ba1e5a1a`。来自上游 `molis-ai/molis-prologue` 官方 main 提交 `16d157178c312e2604506bbea6e2b3b1a5689de6`（[Prologue #238](https://github.com/molis-ai/molis-prologue/pull/238)，树 `6f80954a725a364027f5515ad9f044456f588d9d`），无 vendor 补丁。上游版本号没升，文件名沿用 `0.1.0-rc.4`，`horizontal/agent-host/package.json` 的 `file:` 路径不变，只更新 `pnpm-lock.yaml` 里的 integrity。用户 2026-12-04 确认第二次换包提交为 `16d157178c`。

本包相对上一份来源 `73e69c1e` 只多 main 上的一个首父提交 [#238](https://github.com/molis-ai/molis-prologue/pull/238)：
- 存盘的资源不再占内存池上限：`publishedBytes` 只记内存里的，持久发布另记 `storedBytes`（重启后读回也算），可选 `maxStoredBytes` 默认不设（Work 不设）。
- 清会话（`Session.purge` / `Runtime.sessions.purge`）先撤这个会话 Run 记录里的资源（命令回执、卸到资源里的工具结果）和来源是它的审阅，再删 Run 记录；分叉共用的那一跑留到最后一个持有者清掉。清父会话不连带子任务会话。清到一半停下，会话停在 `purged` / `cleaning`，用同一份预览再调一次清完。新增 `previewPurgeMany` / `purgeMany`。
- 共用容量满了（内存池 `maxTotalBytes` 或存盘 `maxStoredBytes`）报单独的 `RESOURCE_CAPACITY_FULL`；单份太大、一批超限、打开数与声明长度超限照旧是 `RESOURCE_LIMIT_EXCEEDED`。Work 按码认池满，不再按原话。

核验：
- 两份独立官方 `git archive` 用 Work 锁定的 Node 24.15.0 与 pnpm 11.9.0 离线构建打包，`cmp -s` 逐字节一致。
- [上游 Quality 运行 47330589443](https://github.com/molis-ai/molis-prologue/actions/runs/47330589443) 在 `16d157178c` 上成功。
- 现核查 171 个 Prologue 提交。上一份同名 `0.1.0-rc.4`（`73e69c1e`）包可按 `patch-history.json` 的 Git blob 找回。

## 上一份：official main 73e69c1e（2026-12-03，第 113 批换包：113-7 上游各刀、任务板重构、全仓审计修复、单条不可信内容上限由 App 声明）

运行包为 `prologue-sdk-0.1.0-rc.4.tgz`，**1,795,562 字节**，SHA-256 `0e5ec2135fbe61bba38af2fa2c87cd0a2fd292b6aef461adc131969c39347058`。来自上游 `molis-ai/molis-prologue` 官方 main 提交 `73e69c1e91a35aa1970d8dc0503355910887c884`（[Prologue #237](https://github.com/molis-ai/molis-prologue/pull/237)，树 `b02231094691567140c544e43f7d1f93d914b82f`），无 vendor 补丁。上游版本号没升，文件名沿用 `0.1.0-rc.4`，`horizontal/agent-host/package.json` 的 `file:` 路径不变，只更新 `pnpm-lock.yaml` 里的 integrity。用户 2026-12-03 确认换包提交为 `73e69c1e`，取代原定的 `c6a51f74`。

本包含上一份来源 `8c80bab3` 之后 main 上的 91 个首父提交（#147–#237）：
- 113-7 上游各刀（#147–#218）：按决定 70 放宽 Agent 循环、工具、工作区、资源与编排，Host 合同 3.0，错误码与导出清扫 #199。
- 换包前补做的两刀：[#219](https://github.com/molis-ai/molis-prologue/pull/219)（不带角色的子任务继承父亲的记忆读）、[#220](https://github.com/molis-ai/molis-prologue/pull/220)（子任务续跑落在原来那一步）。
- 任务板重构 T1–T6（#221–#224、#226、#228、#229）；#225（RR-11）；#227（`hitsHardSensitive`）；#230（纯文档）。
- [#231](https://github.com/molis-ai/molis-prologue/pull/231)：记忆配方 namespace 范围单 `AgentStartInput.memory.filter`；任务板修改由引擎盖章（`BoardRunStamp` / `addedIn` / `revisedIn` / `madeIn`）。`madeIn` 是公开输入，Work 接线不传模型或插件给的值。
- [#232](https://github.com/molis-ai/molis-prologue/pull/232)：读限制可按空间圈（`scopes`）。
- [#233](https://github.com/molis-ai/molis-prologue/pull/233)：MCP 工具快照原样转出对方的 annotations 三个提示，重新发现补上 `trustReadOnlyHint`。
- [#234](https://github.com/molis-ai/molis-prologue/pull/234)：App 的可达判定 `sessionsReach`。
- [#235](https://github.com/molis-ai/molis-prologue/pull/235)：全仓审计修复（29 个 SDK 模块与两个 Rust crate）。二进制检查点改存 base64，回退到旧包只能单向（旧包读不了新写的检查点）。
- [#236](https://github.com/molis-ai/molis-prologue/pull/236)：纯文档。
- [#237](https://github.com/molis-ai/molis-prologue/pull/237)：单条不可信内容的字数上限不再写死，由 App 经 `config.context.maxUntrustedChars` 声明（不传即不截断），截断时发 `context-truncated` 事件；等待盯着的已结束步骤不再被任务板裁掉。Work 在 `createNodeRuntime` 传入合同里的 `AGENT_TEXT_MATERIAL_CHARS`。

核验：
- 两份独立官方 `git archive` 用 Work 锁定的 Node 24.15.0 与 pnpm 11.9.0 离线构建打包，`cmp -s` 逐字节一致。
- [上游 Quality 运行 47136013797](https://github.com/molis-ai/molis-prologue/actions/runs/47136013797) 在 `73e69c1e` 上成功。
- 现核查 170 个 Prologue 提交。上一份同名 `0.1.0-rc.4`（`8c80bab3`）包可按 `patch-history.json` 的 Git blob 找回。

## 上一份：official main 8c80bab3（2026-11-27，0.1.0-rc.4 网络/会话回收、流截断、缓存语义与子任务分叉加固）

运行包为 `prologue-sdk-0.1.0-rc.4.tgz`，**1,514,408 字节**，SHA-256 `6cfa39ce90e2c38f15fce3b90988bbe203778a618986f6162ecf3f97a03d5039`。来自上游 `molis-ai/molis-prologue` 官方 main 提交 `8c80bab37a8c63c3a4bd461c7e67b413322b3179`（[Prologue #146](https://github.com/molis-ai/molis-prologue/pull/146)，树 `4fd58be62d4fa6979e8e08243dc7a11f13592548`，基于 [Prologue #142](https://github.com/molis-ai/molis-prologue/pull/142) `96d2ee91`、[Prologue #143](https://github.com/molis-ai/molis-prologue/pull/143) `18838190`、[Prologue #144](https://github.com/molis-ai/molis-prologue/pull/144) `9859b93f` 与 [Prologue #145](https://github.com/molis-ai/molis-prologue/pull/145) `69f05e12`），无 vendor 补丁。

本包落地 KV 缓存与两区系统提示 / 附件锚点 / 阶梯微压缩默认步长 `microCompaction.stepTurns = 4`（#142–#144），以及全量审计加固（#145–#146）：`NodeNetworkCalls` 与 `prologue-host-tauri` 已结算网络调用不可被晚到的取消改写并释放副本与过期孤立句柄；流式解析在 `max-tokens` 截断空/半截工具调用时严格以 `MODEL_OUTPUT_TRUNCATED` 失败关闭；`Session` 生命周期清除与临时会话回收补齐清理；公开 `ProtocolCapabilities.promptIncludesCache` 与 `UsageReceipt.promptIncludesCache` 供消费方按协议能力读取缓存计数语义；`cacheSafeFork` 仅在同根且 `read-only` 下继承父提示与指令，并升至 `0.1.0-rc.4`。

两份独立官方 `git archive` 使用 Node 24.15.0 与 pnpm 11.9.0 离线构建打包，经 `cmp -s` 核验产物逐字节一致。本地完整 `pnpm quality` 通过（440/440 SDK Vitest 文件 / 5,547 项测试、公开 API 快照、质量棘轮、文档链接检查、干净消费者检查与 Rust fmt/clippy/test 117/117）；[上游 GitHub 作业](https://github.com/molis-ai/molis-prologue/actions/runs/46105289409)因账户付款或额度限制未启动步骤，不声称 GitHub CI 通过。现核查 79 个 Prologue 提交，上一份官方 `0.1.0-rc.3`（`65c1722b`）包可按 `patch-history.json` 的 Git blob 找回。

## 上一份：official main 65c1722b（2026-11-21，0.1.0-rc.3 策略单调性与破坏性命令/存储代理加固）

运行包为 `prologue-sdk-0.1.0-rc.3.tgz`，**1,497,231 字节**，SHA-256 `211d8b032acafa52b8a05f8a227d5283680c3117842d1afcce5b4e42fab5d651`。来自上游 `molis-ai/molis-prologue` 官方 main 提交 `65c1722b14f9c0b18599d2614ddf48e654ae3af0`（[Prologue #141](https://github.com/molis-ai/molis-prologue/pull/141)，基于 [Prologue #140](https://github.com/molis-ai/molis-prologue/pull/140) `ae1639977e73f51114e2dd673ddaf1086142629c`），无 vendor 补丁。

本包落地三项安全与 Harness 加固：`EffectChain.prepare` 策略单调性（`restrict` 严格单调合并并遵守 `posture.approval === "never"`，仅允许外层显式工具级 `ask` 规则经不可伪造的内部 `WeakSet` 接力在无规则 `default-deny` 的 `path`/`command` 层询问，任何显式 `hard-deny`/`floor-deny`/`rule-deny`/`posture-never-denies` 均不可降级）；破坏性命令守卫覆盖 Windows 盘符根路径删除及大小写/后缀归一化后的 `dd`/`shutdown`；`NodeHost.storage` 公开代理以白名单收窄 `has`/`get` 至 `PUBLIC_STORAGE_METHODS`，阻断内部字段与非公开方法泄露，并升至 `0.1.0-rc.3`。

两份独立官方 `git archive` 使用 Node 24.14.0 与 pnpm 11.9.0 离线构建打包，经 `cmp -s` 核验产物逐字节一致。现核查 74 个 Prologue 提交，上一份官方 `0.1.0-rc.2`（`ae163997`）包可按 `patch-history.json` 的 Git blob 找回。

## 上一份：official main ae163997（2026-11-21，0.1.0-rc.2 安全与 Harness 审计加固）

运行包为 `prologue-sdk-0.1.0-rc.2.tgz`，**1,496,047 字节**，SHA-256 `4dda9ec9700cdb90a59fb43e62d642f46db17637319d479a3abfb6328ee13b3e`。来自上游 `molis-ai/molis-prologue` 官方 main 提交 `ae1639977e73f51114e2dd673ddaf1086142629c`（[Prologue #140](https://github.com/molis-ai/molis-prologue/pull/140)，基于 [Prologue #139](https://github.com/molis-ai/molis-prologue/pull/139) `ba7e49426a641ea532cc0d7f91ca38719ccf621d` 与 #138 `cfb842e4`），无 vendor 补丁。

本包落地安全与 Harness 审计加固：P0-1 `ui-control` 导航目标收紧（`deny` 与 `ask` 结果连同来源传播一并收紧，已批准来源不得未经批准跳往未批准/`ask` 目标）；P1-A1 `composition` 关机入口同步锁住准入（`cells.stopping`）并将预排空失败置为 `failed`（保持存储打开、可重试 `shutdown()`）；P1-A3 Tauri `prepareModelNetwork` 补齐 `x-goog-api-key` 请求头以对齐 Rust `prologue-host-tauri`；P1-A4 `ScopedStorage.commit` / `commitBatch` 在 `StorageGuard` 返回同步围栏且存在 `commitGuarded` 时改经 `commitGuarded` 仅在提交临界点触发一次围栏；P2-1/P2-2 破坏性命令解析（根路径规范化与 `.exe/.cmd/.bat` 后缀剥离）及 Tauri 进程后缀不区分大小写检查；P2-3 `NodeHost.storage` 拒绝公开访问保留的裸 `dispatch` 存储种类；P2-4 测试标题对齐，并升至 `0.1.0-rc.2`。

两份独立官方 `git archive` 使用 Node 24.14.0 与 pnpm 11.9.0 离线构建打包，经 `cmp -s` 核验产物逐字节一致。现核查 73 个 Prologue 提交，上一份官方 `0.1.0-rc.1`（`cfb842e4`）包可按 `patch-history.json` 的 Git blob 找回。

## 上一份：official main cfb842e4（2026-11-19，0.1.0-rc.1 安全与 Harness 深化 + 消费方一等端口）

运行包为 `prologue-sdk-0.1.0-rc.1.tgz`，**1,494,922 字节**，SHA-256 `ddf44202aca998473acf0d1757f6cd5e6831cc33cf99acab13b426849bbe2580`。来自上游 `molis-ai/molis-prologue` 官方 main 提交 `cfb842e411ff446d06ca00d0c3875c6b4bbace85`（[Prologue #138](https://github.com/molis-ai/molis-prologue/pull/138)，基于 [Prologue #137](https://github.com/molis-ai/molis-prologue/pull/137) `d7fb690c82a97658839f3f31a5f5ecd13a8fed57` 与 #136 `66c404c7`），无 vendor 补丁。

本包落地上游 A–C 三阶段系统性整改与消费方一等端口（`StorageGuard`、`CommandDispatchGuard`、`McpRequestGuard`、Session 级 `DynamicTool`、`runtime.subagents.subscribe`、`listBuiltInProtocols` / `isSupportedProtocol`），以及全量 Molis Work CI 暴露的 7 项集成修复（Anthropic 用户消息隔离、工具枚举交由领域拒答、导航页作用域与拒绝收紧、关机重试、HTTP MCP 在途 `onDispatched`、`StorageGuard` 同步快路径、取消时惰性 `awaitDispatchGuard` 零未捕获异常）。

两份独立官方 `git archive` 使用 Node 24.15.0 与 pnpm 11.9.0 离线构建打包，产物逐字节一致。构建前上游完整 `QUALITY_BASE=origin/main pnpm quality` 通过（437/437 Vitest 文件 / 5,466 项测试、公开 API 快照、质量棘轮零增长、375 篇文档链接、干净消费者检查与 Rust fmt/clippy/test）。现核查 71 个 Prologue 提交，上一份官方 `66c404c7` 包可按 `patch-history.json` 的 Git blob 找回。

## 上一份：official main 66c404c7（2026-11-19，遗留迁移与兼容代码清理）

运行包为 `prologue-sdk-0.0.0-rc.1.tgz`，**1,479,460 字节**，SHA-256 `577c8ecbb04b6348d1e3722c63e57eb5874d72e88e82b03a467c08da2a993637`。[Prologue #136](https://github.com/molis-ai/molis-prologue/pull/136) 的官方 main `66c404c7dd81c254191388736ca05eb38d32f6c2` 与 PR 头 `99f9c7e10173cc62e9aef7d65ca9e21d3aa262fe` 同树（`d26829dc43144b56ab47276f0362dd6378dddc7d`），无 vendor 补丁。

本包清理了已退役的 `Archive/`、旧记忆采用与旧行结构兼容（memory/candidate 行结构回到 1）、旧运行时幂等键回退以及 v1 会话/恢复兼容分支（仅保留 v2 封套与 `durable-prefix`）。构建前通过完整类型检查、`pnpm build`、`quality.mjs`（267 个文件 / 3,449 项测试）、公开 API 快照、质量棘轮、文档链接检查、干净消费者检查与 Rust fmt/clippy；[上游 GitHub 作业](https://github.com/molis-ai/molis-prologue/actions/runs/44514554194/job/135527050123)因账户付款或额度未启动步骤。现核查 69 个 Prologue 提交，上一份官方 `64e5aaf4` 包可按 `patch-history.json` 的 Git blob 找回。

## 上一份：official main 64e5aaf4（2026-11-17，第 59 批）

运行包为 `prologue-sdk-0.0.0-rc.1.tgz`，**1,488,998 字节**，SHA-256 `4628595426c2a33a285640b245485634ed8f34224320838d8927b5736b741c85`。[Prologue #135](https://github.com/molis-ai/molis-prologue/pull/135) 的官方 main `64e5aaf444629aa597f028e63cf4090456830637` 与独立评审头 `88926b6c5cfa54e07ad2c070941dcd9aad383ffb` 同树。

原 Session 以精确队列 ID 消费已接受的原问卷答案。Node Host 在异步准备完成后核对当前授权，再写新 Run 或消费原答案。拒绝保留原队列。无 vendor 补丁。

两份独立官方 archive 使用 Node 24.14.0 与 pnpm 11.9.0 离线构建，产物逐字节一致。本地完整 `pnpm quality` 的 268 个文件和 3,453 项测试通过，含干净安装消费者、真实 Node 存储交错与 Rust fmt/clippy。[上游 GitHub 作业](https://github.com/molis-ai/molis-prologue/actions/runs/44153463667/job/134287749075)因账户付款或额度未启动步骤。上一份官方 `e4f1c01e` 包可按 `patch-history.json` 的 Git blob 找回。

## 上一份：official main e4f1c01e（2026-11-17，第 59 批）

唯一运行包为 `prologue-sdk-0.0.0-rc.1.tgz`，**1,488,556 字节**，SHA-256 `f58a9148bad0b7d1dc7f5704828e19a06c2d1b5c142374d3964db3efcb242838`。[Prologue #134](https://github.com/molis-ai/molis-prologue/pull/134) 的官方 main `e4f1c01e1e77e376db207b56942da580385fe3ad` 与独立评审头 `4eb279b4193fd8d46ac735f4d793565dc87411c3` 同树。

这份包为已终止的子任务提供可信 App 的同目录新授予根接续。Node Host 在授予时核 canonical path，SDK 以原父子关系、执行引用及权限上限核对新根。原审批、文件观察与原始历史保留在各自来源。无 vendor 补丁。

两份独立官方 archive 使用 Node 24.14.0 / pnpm 11.9.0 离线安装、构建和打包，产物逐字节相同。本地完整 `pnpm quality` 的 268 个文件和 3,453 项测试通过，含干净包消费者和 Rust fmt/clippy，另有 Node 精确目录签发实测。GitHub 作业 134271084797 因账户付款或额度未启动步骤。上一份官方 97ee6617 包可按 `patch-history.json` 的 Git blob 找回。

## 上一份：official main 97ee6617（2026-11-17，第 59 批）

唯一运行包 `prologue-sdk-0.0.0-rc.1.tgz` 为 **1,486,978 字节**，SHA-256 `df27da3fd1f7a8a1f358991730f5d0f83f1324f9ba962b53607b0ce8d50a0a6a`。来自 [PR #133](https://github.com/molis-ai/molis-prologue/pull/133) 的官方 main `97ee66172c356366e6032c69264c1b393b1dc74d`，树与独立评审提交 `98429521b8123cd1749fdd67028e784d3fc1bbfe` 相同。

原信封保留精确 child/attempt 的显示摘要及本人补充通知种类；即时回报与等待接续共用同一附件与原幂等键。摘要拒绝不改变回执状态；旧摘要与原键重放不受新发送额度影响。下一轮开场保留原注入引用和原接受正文，模型协议包装不变，无 vendor 补丁；待决目录重授权不在此包中。

两份独立官方 archive 离线安装、构建与打包逐字节相同（Node 24.14.0 / pnpm 11.9.0）。上游 build/types/API/ratchet/docs/clean-consumer 通过，3 文件 34 项及注入/队列边界 4 文件 14 项通过，最后旧字段顺序回归 5/5。CI run 44133072297 在合入时仍排队，随后官方 annotation 确认账户付款/额度原因使作业未启动任何步骤；不称 CI 通过。换下的 46d8920b 包由 patch-history.json 记录；Molis 最终采用与产品验收另记。

## 上一份：official main 46d8920b（2026-11-17，第 59 批）

唯一运行包 `prologue-sdk-0.0.0-rc.1.tgz` 为 **1,486,210 字节**，SHA-256 `5469736d20b346462d812f9a3c0049c36a7e379b522bf3121e0d2fd7d8436ece`。来自 [PR #132](https://github.com/molis-ai/molis-prologue/pull/132) 的官方 main `46d8920badfcc18ce24482639251b6f63ff5ff65`，树与独立评审提交 `3ff1be2e7e142d6f7a0686953d6a4b971116d173` 相同。

子任务 caller 开场保留逐字任务正文；SDK 任务板执行协议另作 system 材料，模型提供的标题不混入更高优先级指令。原开场、hook 改写后的原文和后续上下文沿原事件保存，不依靠字符串裁剪。不改变权限、目录授权或父回报语义，无 vendor 补丁；§12.10 待裁定的目录重授权不在此包中。

两次独立官方 archive、离线安装、构建与打包逐字节相同（Node 24.14.0 / pnpm 11.9.0）。上游 build/types/API/ratchet/docs/clean-consumer 与定向 5 文件 25 项通过。CI run 44124086839 的官方 annotation 明确因账户付款/额度未启动任何步骤，不称 CI 通过。消费方采用与最终验收另记；换下的 0afbe2c3 包由 patch-history.json 记录。

## 上一份：official main 0afbe2c3（2026-11-17，第 59 批）

唯一运行包 `prologue-sdk-0.0.0-rc.1.tgz` 为 **1,486,171 字节**，SHA-256 `1895a23683664565db37579cb68d467ab53ee7ed9c7c9bbaf277495fe029b39b`。来自 [PR #131](https://github.com/molis-ai/molis-prologue/pull/131) 的官方 main `0afbe2c3f868565e6af85965a585ad889c044c43`，树与独立评审提交 `bf814ff2937364c3703ce288d4f6e2338b6f6e0a` 相同。

子任务接续直接回报该次 `started.policy`，供原审批 owner 标明来源；相同规则和 posture 共用内容指纹，冻结时间仍属于该次 Run。不重算策略、不借父快照，不改变权限、目录或执行语义，无 vendor 补丁。待裁定的目录重授权不在此包中。

两次独立官方 archive、离线安装、构建与打包逐字节相同（Node 24.14.0 / pnpm 11.9.0）。上游 build/types/API/ratchet/docs/clean-consumer 与定向 11/11 通过。CI run 44085869806 因账户付款/额度未启动任何步骤，不称 CI 通过。消费方最终双入口、真实 Provider 与本人验收仍须完成；换下的 71662135 包由 patch-history.json 记录。

## 上一份：official main 71662135（2026-11-17，第 59 批）

唯一运行包 `prologue-sdk-0.0.0-rc.1.tgz` 为 **1,486,129 字节**，SHA-256 `61ffb434c6568c2d31e4677f49076251bc52e3041b25ad695a5b13f4a40494bc`。来自上游 [PR #130](https://github.com/molis-ai/molis-prologue/pull/130) 的 main 合并提交 `71662135799fedf7bca4ab6875cefbe6cc6c7d72`，整棵树与独立评审通过的 `542eb0c7` 相同，无 vendor 补丁。

合法的持久子问题可在正常关机时停放；回答与恢复补交付在原 Session 串行区内刷新确证终态，显式继续可消费原答案队列。只在父已取消且子已封口时结束前台等待，停放写失败也不会卡关机；普通取消保留未知副作用判断。恢复不覆盖新执行、当前权限或已有回报，不自动起父 Run，不改变存储格式。公开增量为原 continue 的 queued 选择与原低层 registry 的精确终态恢复方法。

从官方提交两次独立 archive、离线安装、构建与打包，两份产物逐字节相同（Node 24.14.0 / pnpm 11.9.0）。上游 build/types/API/ratchet/docs/clean-consumer 与 7 文件 56 项定向回归通过。CI run 44048729451 因账户付款/额度未启动任何步骤，不称 CI 通过。Molis 双入口、问题/审批及完整产品验收仍属本批未完部分。换下的 ce40e40a 包可由 patch-history.json 的 Git blob 取回。

## 上一份：official main ce40e40a（2026-11-16，第 59 批）

当前唯一运行包为 `prologue-sdk-0.0.0-rc.1.tgz`，**1,484,597 字节**，SHA-256 `2c320919c799bd33614775df2924465037622811a8be3414f75e0af669667f91`。来自上游 [PR #129](https://github.com/molis-ai/molis-prologue/pull/129) 的 main 合并提交 `ce40e40a5112d0dfb3a44b5e38003576ed0cab99`，与独立评审通过的 `128aca37` 整棵树相同，没有 vendor 补丁。

在 #128 的可信子输入和父回报基础上，普通 Work 通知由原 Session 接受后，也进入活动 Run 的下个模型边界；Delivery 完成补记失败不妨碍已接受通知消费。没有活动 Run 时只保存，后续显式启动才消费，不自动起跑。消费与 Run 进度仍同事务，未增加公开写口、存储格式或模型权限。

从官方提交两次独立 `git archive`，分别离线安装、构建、打包，产物逐字节相同（Node 24.14.0、pnpm 11.9.0）。构建、类型、API、ratchet、文档、干净安装消费者通过，新增 6 项边界/真实 Node HTTP 跨进程测试及原 48 项回归通过。上游 CI 因账户付款/额度未启动步骤，不称 CI 通过；Molis 双入口的产品验证另归第 59 批。具体范围见 PR 和 provenance。

换下的 `f279024a` 包可由 `patch-history.json` 的 Git blob 取回。以下是历史采用记录。

## 上一份：official main f279024a（2026-11-16，第 59 批）

当前唯一运行包是 `prologue-sdk-0.0.0-rc.1.tgz`，**1,484,512 字节**，SHA-256 `c7a33b56f36b114a70d2c84ced3fd2d8dbc83ee794041a7de03040f2812279f3`。来自上游 [PR #128](https://github.com/molis-ai/molis-prologue/pull/128) 的 main 合并提交 `f279024aba6faffb76ce79f2ffa3e808aa6c8db0`，与独立评审通过的 `b6f46901` 整棵树相同，没有 vendor 补丁。用户授权窗口及 Molis 的交付边界见[子代理交互 §12](../../specs/subagent-interaction/spec.md#12-第-59-批真实接线开工2026-11-16)。

新增可信子输入、原请求只读查询和精确父子/Run/任务图授权；接续仍由消费方用原幂等账包住，pending 不重做。每次子 Run 结果及用户干预分别回到原父 Session，模型边界消费和 Run 进度同批落盘，父终态不因聊天开跑。此前 main 的 #127 同时包含 surface detach/target cancellation、stdio 逐请求校验和效果对账持久化；这是采用官方 main 带入的现行能力，不另打消费方补丁。

重建：从该提交两次 `git archive` 得到独立干净目录，各自 `pnpm install --frozen-lockfile --offline --ignore-scripts`、`pnpm build`、`pnpm -C packages/sdk pack --pack-destination <外部目录>`；两份包逐字节相同。工具链 Node 24.14.0、pnpm 11.9.0。上游 build/typecheck/API/ratchet/docs/clean-consumer、相关回归及最终 24 项输入/真实 Node HTTP 跨进程/干净包验证通过，具体范围见 PR。上游 CI 因账户付款/额度未启动步骤，main 同样失败，不称 CI 通过。Molis 产品验证由第 59 批另记。

被替换的官方 `02a11ac5` 包通过 `patch-history.json` 的 Git blob 可取回。以下保留当时采用记录，不代表当前包。

本目录沿用 [AGENTS.md](../../AGENTS.md) 的受控包规则。当时唯一运行依赖为 `prologue-sdk-0.0.0-rc.1.tgz`（第 32 批于 2026-11-15 换到上游 main 的官方构建 `02a11ac5a566eab4afe15e5562240fdd11f5c9a4`，PR #124 结果回流、#125 评审跟进与 #126 占用放回）；第 31 批收口时换上的官方构建（`3825662d`，main #2087）、#2081 短暂采用的 Memory P1 分支构建（`4a4d1d3c`）、第 28 批换上的官方构建（`c764d970`）、更早的官方构建（`5cbf2601`）与被它换下的 `window31` 自定义包、main 在 #2020 采用的 `memory-p0` 第二版（1,428,464 字节，上游 #113）与更早的 `memory-p0` 第一版、`final103-bridge` 已从本目录删除，记录与重建来源见 `patch-history.json` 与 Git 历史。

## 上一份：official main 02a11ac5（2026-11-15，第 32 批换）

本目录沿用 [AGENTS.md](../../AGENTS.md) 的受控包规则。当前唯一运行依赖为 `prologue-sdk-0.0.0-rc.1.tgz`（第 39 批于 2026-11-16 换到上游 main 的官方构建 `e75820791e862c2605c2ff169720b6189ed9a109`，PR #127 Surface 卸载、原目标取消校验、stdio 请求级活跃核对与持久化对账收口）；第 32 批换上的官方构建（`02a11ac5`，main #2093）、第 31 批收口时换上的官方构建（`3825662d`，main #2087）、#2081 短暂采用的 Memory P1 分支构建（`4a4d1d3c`）、第 28 批换上的官方构建（`c764d970`）、更早的官方构建（`5cbf2601`）与被它换下的 `window31` 自定义包、main 在 #2020 采用的 `memory-p0` 第二版（1,428,464 字节，上游 #113）与更早的 `memory-p0` 第一版、`final103-bridge` 已从本目录删除，记录与重建来源见 `patch-history.json` 与 Git 历史。

## 主线第 39 批曾采用：official main e7582079（2026-11-16，第 39 批换）

当时的包为 **1,477,940 字节**，SHA-256 `5701942422e9e5732967580cf502463ab21cc5e44b88bbb6848c841c08e40c47`。来源为上游 `molis-ai/molis-prologue` 的 **main 合并提交 `e75820791e862c2605c2ff169720b6189ed9a109`**（PR [#127](https://github.com/molis-ai/molis-prologue/pull/127)，在 `02a11ac5a566eab4afe15e5562240fdd11f5c9a4`、PR [#126](https://github.com/molis-ai/molis-prologue/pull/126) 之上），没有 vendor 补丁、没有脏文件。上一份是第 32 批换上的官方构建 `02a11ac5`（PR #124～#126，main #2093）；这一份比它多第 39 批获批合入上游 main 的四项修复：

- `ui-control` 与 `composition`：`surfaces.detach(ref)` 立即摘除目标、共用 `closeDriver` 回收并取消未派出效果（保留已派出效果对账），`UiExpectedTarget`／`reviewTarget`／`surfaceCancellation` 将原观察目标与单次取消贯穿观察、审批与最终执行，`runtimeShutdown` 在 `resources.settle()` 与 `store.close()` 之前排空卸载。
- `effect-policy`：`reconcile` 先经单写链落盘再更新内存状态（写失败保持 `reconcile-required`，重试按宿主回执幂等收口），`beforeCommit` 紧邻 `storage.commitBatch` 同步核对 `assertCurrent` 并对落盘结果未知的故障标记 `UNCERTAIN_COMMIT`。
- `mcp/plugin/stdio`：请求级 `StdioServerSpec.assertResponseCurrent` 将失效响应标为 `EFFECT_RECONCILE_REQUIRED` 而不拆毁共用 stdio 管道，并在 `arrived.delete` 后核对 `mcpControlAborted`。

重建：在该提交的两个独立检出里各自 `pnpm install --frozen-lockfile --offline --ignore-scripts`、`pnpm build`、`pnpm -C packages/sdk pack --pack-destination <外部目录>`；两份包逐字节相同。质量证据（PR 头 `9b0130a5`，与合并后的树相同）：`tsc -p tsconfig.typecheck.json`、`public-api`、`quality-ratchet`、`check-doc-links`、`quality-gates.test.mjs`、`clean-consumer` 通过；SDK 的全部非 live 用例加稳定的 live 筛选及 Surface 卸载／目标 live 用例（265+ 个文件）通过，只读评审子代理审过。本批隔离分支在主线合入 #2093 前曾先在 `4a4d1d3c` 上验证同套修复，未进 Molis main。上游 CI 没有跑到步骤（main 上同样如此），不声称它已绿。

### 上一份：official main 02a11ac5（2026-11-15，第 32 批换）

当前包为 **1,469,956 字节**，SHA-256 `7f2ba8e9495bfca7412827c330197efc3cf53604232401a04099a67463d33bcb`。来源为上游 `molis-ai/molis-prologue` 的 **main 合并提交 `02a11ac5a566eab4afe15e5562240fdd11f5c9a4`**（PR [#126](https://github.com/molis-ai/molis-prologue/pull/126)，在 `0a0dfdfa507f463efdce14611dcbfbf1506ac5d2`、PR [#125](https://github.com/molis-ai/molis-prologue/pull/125) 与 `e0625b62e349f49b31d70adcd631e885683c9724`、PR [#124](https://github.com/molis-ai/molis-prologue/pull/124) 之上），没有 vendor 补丁、没有脏文件。上一份是第 31 批收口时换上的官方构建 `3825662d`（PR #122 与 #123，main #2087）；这一份比它多三项，都在 main 上：

- #124（第 32 批，用户批准改上游，并定「Prologue 可以合入 main，用 main」）：结果回流（[切片](https://github.com/molis-ai/molis-prologue/blob/0a0dfdfa507f463efdce14611dcbfbf1506ac5d2/docs/slices/result-return.md)）。
  - 一个会话同时只起一轮：还有一跑在跑或正在开时开跑在关口被拒（`SESSION_RUN_ACTIVE`），不出网、不开跑。
  - 接续：会话正忙时先不请 App 起跑，空下来再问；`startContinuation` 可以答 `{ later: { code, note? } }`，接续回 `eligible`（不 `blocked`），会话下一轮结束后再问，App 也能随时用请求键自己起。
  - 等待：`node` 条件可选 `asks: { since? }`（持有会话开了问题也算这一项有了结果，带问题引用）；`any + settled` 改成先落定的那个就定；等的那一步要对账时等待立刻 `needs-reconciliation`。`PendingLedger` 加 `openOf`、`subscribe`。
  - 后台叫醒：绑定步骤的顶层跑正常收工时，还在跑的后台孩子成了这一步的等待（`any + settled`、带 `asks`），孩子结束或开口时经接续把这一步叫醒。
- #125（第 32 批，#124 只读评审的跟进）：几个孩子里第一个结束就叫醒，不等齐；在父亲最后一轮里结束、没被提醒过的孩子也叫醒；跑结束后才挂、已有结果的等待按自己的结果落（`WaitRegistry.arm` 的 `runEnded`）；App 起跑因会话正忙失败按 `later` 算；`since` 取这一跑开始的时刻；问的是最新开着的问题。
- #126（第 32 批，换包后 Molis 的用例查出）：请 App 起跑时会话的授权变了（归档、恢复、清除），占下的接续不再卡在 `claimed` 到重启：问之前变的放回 `eligible`，问的时候变的照 App 的答复落（`later` 回 `eligible`、拒绝记 `blocked` 带原因、App 起的那一跑照常绑上），这一次推进仍按会话已变报失败。

对 Molis 的影响与采用写在第 32 批的 PR 与 [事项线需求书](../../specs/work-line/spec.md)：Molis 实现 `startContinuation`（助理自己起；插件的会话由宿主发事件、插件自己起，先答 `later`），删掉 25 秒的长轮询与 `agent.collaboration.await`。

重建：在该提交的两个独立检出里各自 `pnpm install --frozen-lockfile --offline --ignore-scripts`、`pnpm build`、`pnpm -C packages/sdk pack --pack-destination <外部目录>`；两份包逐字节相同。质量证据（PR 头 `7da8c7dd`，与合并后的树相同）：`tsc -p tsconfig.typecheck.json`、`public-api`、`quality-ratchet`、`check-doc-links`、`clean-consumer` 通过；SDK 的全部非 live 用例加稳定的 live 筛选，262 个文件、3408 条用例通过。本批分支上先用过 `0a0dfdfa` 的构建（1,469,632 字节，SHA-256 `625bcf74…`），本批的用例查出归档正在交回的工作时占用会卡住（上游 #126 修），换成这一份后才落地，那一份没进 Molis main，按同样步骤从 `0a0dfdfa` 重建；更早试打过的 `e0625b62` 包没有提交。上游 CI 没有跑到步骤（main 上同样如此），不声称它已绿。

上一份（`3825662d`，1,464,450 字节，SHA-256 `95e1d3bd8455eb45baeebc2dcba95bd19399f26dfd43db08cd29fa3af7566d70`）在 `patch-history.json` 里记作 `prologue-sdk-0.0.0-rc.1-main-3825662d.tgz`，可从 Molis `8c905dfbf9`（#2087）取回；下面它那一节保留原样。

## 上一份：official main 3825662d（2026-11-15，第 31 批官方收口换）

当前包为 **1,464,450 字节**，SHA-256 `95e1d3bd8455eb45baeebc2dcba95bd19399f26dfd43db08cd29fa3af7566d70`。来源为上游 `molis-ai/molis-prologue` 的**公开 main 合并提交 `3825662d16e04f8f1163bb840f2ce1eefc3d6d43`**（PR [#123](https://github.com/molis-ai/molis-prologue/pull/123) 与 PR [#122](https://github.com/molis-ai/molis-prologue/pull/122) `188d9f6c`，基于 main `4493a5eb418af29a253d38499682dc2be99697b1` 的 PR #121 `018947ae58` 与 PR #120 `7e2de40bca`），没有 vendor 补丁、没有脏文件。比 `c764d970` 包含 PR #120/#121（含空 `resident` 零读取零授权回执、开场召回收任务语境、会话检索覆盖）以及 PR #122/#123 的 Memory P1 三项能力与通用对象适用条件：

- 有界版本历史与恢复（MEM-10、MEM-19）：单条记忆密文记录内持有最近 N 版（默认 20，`config.memory.maxRevisionsPerEntry` 可配）正本快照与 `prunedThroughVersion`；公开 `runtime.memory.history` 与 `runtime.memory.restore`（含 `preview`/`mutateBatch` 的 `{ kind: "restore", version, note? }`），超出保留窗口的版本以 `MEMORY_REVISION_PRUNED` 明确拒绝，删除/清洗一并清掉历史正文。
- 导出包 v2 与有界批量导入（MEM-11）：`MEMORY_EXPORT_VERSION = 2`，携带完整 `meta`、稳定 `key` 与 `state`（`disabled`/`paused`），写出前过敏感扫描与路径清洗，未知版本（含 v1）、空白键或损坏 `ownerMapping` 在写第一条前整包拒绝；`import` 支持 `maxEntries` 有界批量导入，仅对自身刚创建的 `v1` 条目补写 `disabled`/`paused` 状态（不覆盖已存在或后续修订条目），同一 `operationId` 重放严格核对含 `state` 的创建载荷，墓碑/清洗键冲突按 `skipped` 收束，并按 `(scope, owner)` 缓存列表。
- 通用对象适用条件：`appliesWhen.objects` 与 `CallerContext.facts.objects`（`{ plugin, kind, id }`），替代单列 `goals`。

重建：从 `3825662d16e04f8f1163bb840f2ce1eefc3d6d43` 的两份独立 `git archive` 空目录各自执行 `pnpm install --frozen-lockfile --offline --ignore-scripts`、`pnpm build`、`pnpm -C packages/sdk pack --pack-destination <外部目录>`；两份包逐字节相同。质量证据：`node scripts/public-api.mjs`、`node scripts/quality-ratchet.mjs`、`node scripts/check-doc-links.mjs`、`node scripts/clean-consumer.mjs` 与记忆套件全过。

上一份分支构建（`4a4d1d3c`，1,463,621 字节，SHA-256 `1264b32b65e66adce32ae83c935abc85c46bcae4b77520470d2e265bab87c8bb`）在 `patch-history.json` 里记作 `prologue-sdk-0.0.0-rc.1-b31-4a4d1d3c.tgz`，可从 Molis `ddd7ba3f80`（#2081）取回；更早的 `c764d970`（1,450,940 字节，SHA-256 `1cafead30e065c7e12d41dc7b684210b3021f3900e4cc8ce89351fff16ea8207`）记作 `prologue-sdk-0.0.0-rc.1-main-c764d970.tgz`，可从 Molis `605696e3cf` 取回；下面它那一节保留原样。

## 上一份：official main c764d970（2026-11-13，第 28 批换）

当前包为 **1,450,940 字节**，SHA-256 `1cafead30e065c7e12d41dc7b684210b3021f3900e4cc8ce89351fff16ea8207`。来源为上游 `molis-ai/molis-prologue` 的 **main 合并提交 `c764d970b9ab934e9621bc5d38ae2471a440749a`**（PR [#119](https://github.com/molis-ai/molis-prologue/pull/119)），没有 vendor 补丁、没有脏文件。比上一份（`5cbf2601`）多三项，都在 main 上：

- #119（第 28 批，用户批准改上游）：`CreateRuntimeInput.onModelRequest`。一轮 Agent 循环的每次模型请求在结局定下时交给 App 一次：交给 Host 的原字节（拷贝，附件仍是占位）、这一跑与会话、调用号（与 `usage-recorded`、`memory-context` 同一个）、目标的协议与模型、只含协议主机路径的地址、结局（与 `memory-context` 同三种）。观察方同步调用、不等、抛错被吞；不给就不复制。压缩摘要、循环外的单次调用、回复里图片的下载不交。Molis 的 agent-host 用它记 `agent.model_request`。
- #117：`runtime.memory.listScopes` 一次读几个完整的授权集合；`memory.modelOrigin`（默认 `description`，与以前相同）只改模型看到的来源标签。Molis 没有设置它，默认行为不变。
- #116：只加测试（写后检查的子 Run 身份）。

重建：在该提交的两个独立检出里各自 `pnpm install --frozen-lockfile --offline --ignore-scripts`、`pnpm build`、`pnpm -C packages/sdk pack --pack-destination <外部目录>`；两份包逐字节相同。质量证据：`node scripts/public-api.mjs`、`node scripts/quality-ratchet.mjs`、`node scripts/check-doc-links.mjs` 通过；稳定套件（`quality.mjs` 的筛选加 `agent-`、`memory`）除 `memory-context-handles.live`（在不带 #119 的 main `14e13911` 上同样失败）外通过。上游 CI 未跑，不声称它已绿。

上一份（`5cbf2601`，1,448,221 字节，SHA-256 `2715d3c90530282fb7f8cc5cf0638a07a7b3b3ff90aeae0e6bde59b41d2d4cd5`）在 `patch-history.json` 里记作 `prologue-sdk-0.0.0-rc.1-main-5cbf2601.tgz`，可从 Molis `8cdd368a5f` 取回；下面它那一节保留原样。

## 上一份：official main 5cbf2601（2026-11-13，第 31 批换）

这份包为 **1,448,221 字节**，SHA-256 `2715d3c90530282fb7f8cc5cf0638a07a7b3b3ff90aeae0e6bde59b41d2d4cd5`。来源为上游 `molis-ai/molis-prologue` 的 **main 合并提交 `5cbf26015895138c63f6a22e18bf6086a79223b3`**（PR [#115](https://github.com/molis-ai/molis-prologue/pull/115)；它接在 PR [#114](https://github.com/molis-ai/molis-prologue/pull/114) 的合并 `1c0654b7` 之后，补上写后检查的 Run/Session 身份；两次都在 main 上）。这份包就是**官方版本**：不再从自建分支打，源码就是公开 main 上的那棵树，没有 vendor 补丁、没有脏文件，任何人都能按 provenance 里的步骤重建。

它按 24 批盘点补上三处上游缺口（子代理、Skill 自动选用、续跑与写后检查），其余与 `memory-p0` 相同：

- App 模式（`workspace: "app"`）的 Run 可以派出有界子代理：子会话沿用同一条包绑定，孩子拿到的是这个 App 自己的业务工具，工具面仍是与请求求交之后的那份；子目录授权、`requireWorkspace`、`parentReads` 在准入处拒绝。
- Skill：`SkillManifest` 增 `description`／`whenToUse`／`whenNotToUse`／`appliesTo` 与 `resources`；`SkillRegistry.router` 有界（缺省 3、最多 8）且给理由；系统工具加 `find-skills`（只回元数据）与 `read-skill`（按精确版本读正文或某一份参考/脚本，路径在登记处即拒绝逃逸）；回执带版本、来源、状态、理由与用量。
- 子代理续跑：`runtime.subagents.continue` 沿原父子关系在同一个子会话上开一跑，权限按登记时那份求交（宽了当场拒），登记成同一子任务的新尝试；子会话沿用父会话的包绑定，所以子 Run 的写入也会跑同一份写后检查（K-1／BL-302）。

重建：在该提交上 `pnpm install --frozen-lockfile --offline`、`pnpm build`、`pnpm -C packages/sdk pack --pack-destination <外部目录>`；两次独立构建的包逐字节相同。质量证据：`node scripts/public-api.mjs`、`node scripts/quality-ratchet.mjs` 通过；质量门禁的稳定套件 73 个文件、750 条用例通过。上游 CI 未跑，不声称它已绿。

已删除的上一份（两版同名 `memory-p0`）：

- 第二版（main #2020 采用）：**1,428,464 字节**，SHA-256 `723b07ebf42d03150284352752951288e1ce0db2555c21653ffea4daca49f44c`，gitBlob `236eb11f584e9b0f9e7e771a3b1a2ee168878494`，来源上游 [#113](https://github.com/molis-ai/molis-prologue/pull/113) 合并 `770a2e27`（父 `83bee7fc`）；tgz 实际 vendored 于 Molis `636a00d2`，2026-11-13 由官方包换下。官方包已包含 #113 的内容，所以不再单独保留它。
- 第一版：**1,397,575 字节**，SHA-256 `6893801bb36df43630c0ea1cfe44eb08c2fcd0b57ae0b0abbffab42623ad5a78`，来源 Prologue [#107](https://github.com/molis-ai/molis-prologue/pull/107) 合并头 `1cc80b05`；`patch-history` 里用 `prologue-sdk-0.0.0-rc.1-memory-p0-107.tgz` 与第二版区分。

下面「保留的上一主线依赖」与更早各节保留原样，作为历史记录。

相邻 `.sha256`、`.provenance.json` 记录实际产物和来源；`patch-history.json` 保留历史补丁、已替换包及此前上游祖先审计。旧 #94 的包和 sidecars 可从 Molis `c61508d5e15ab4850d256843a0e4110f9ecf1e20` 取回。来源记录不是应用采用、性能或用户验收结果；以 [Memory spec](../../specs/prologue-memory-strategy/spec.md) 为准。

快照命令输出的 `manifest.json` 与 `data/` 是离线备份载荷，不含原 Home 密钥，不能直接当作 `recover-home` 的完整 T0/T1 工作副本。本次不增加解包、补密钥或另一套恢复流程。

## 已删除的上一主线依赖：final103-bridge（2026-10-25 采用，2026-11-12 换下）

`prologue-sdk-0.0.0-rc.1-final103-bridge.tgz` 为 **1,253,301 字节**，SHA-256 `884295c966ad85ee8be46c5bc6f162c3fa892217aa43a404e600adea7253a834`。准确来源是上游公开分支 `feature/node-storage-final103-bridge` 的 `ba75c9f8437018904b24dabeaaef6ded8054add5`：基点 `2c7feba5a6ea85e81e4a263671fb5e68f536d86a`（Prologue #60），只移植 #103 定稿 `6523abb47..513237d2` 的功能。它是已提交、已推送的过渡源码，**不是上游 main 的祖先**，不标作 main/dcaa/f175；不带 #61–#101、#104 或旧 `42ccc75` 候选。依据是 [accepted WO 6395049480](https://github.com/molis-ai/molis-work/pull/1267#issuecomment-6395049480) 和 Root/PIPE 的具体消费派单。

SDK 源作者用独立树处理了原始 patch 的真实上下文冲突：writer、verifier、原公开 Node consumer/wrapper 与准确 final103 相同；Reader 仅让普通 list/read 保持旧记录游标、无 cost 与原读取语义，存储合同/listAll、package/lock、Memory/Session 不变。功能头 `4e018e1a` 经 [REVIEW](https://github.com/molis-ai/molis-work/pull/1267#issuecomment-6395474238) 与 [独立 TEST](https://github.com/molis-ai/molis-work/pull/1267#issuecomment-6395486420)；ba75 只是三份 Markdown 的导航尾修，[尾审](https://github.com/molis-ai/molis-work/pull/1267#issuecomment-6395521334) 已过。[SDK 过渡合同与适配说明](https://github.com/molis-ai/molis-prologue/blob/ba75c9f8437018904b24dabeaaef6ded8054add5/docs/slices/host-storage.md#final103-bridge) 是来源事实，不将它说成原样应用 diff 或普通 main 升级。

C2 在两个独立、无旧 dist 的准确 ba75 目录中，分别用 Node 24.14.0 / pnpm 11.9.0 离线 frozen 安装、经公共 FIFO 整体 build/pack，均自然退出0；两份完整 tgz 逐字节相同，采用其中一份原始字节。712 个条目全是安全普通文件，四个公开子路径的 JS/types 目标齐。相对旧42未采用候选，708 文件逐字节相同、四文件改变、无增删，package.json相同；这不代替新包的应用消费。真实来源、重建步骤、实际 SHA-512 integrity 记在相邻 `.provenance.json`，包字节与 `.sha256` 一致。

公开 Node 认证仍是 `verifyNodeStorageContents({storageRoot,keyRoot,assertCurrent,signal?}): Promise<void>`：全 kind/分页、空密文和保留密文墓碑，沿原 AEAD；void、无正文/key、无 Runtime/模型、无 key/claims/leases 初始化。只有真实 sealed 记录才要求原 keyRoot 和 key 存在；metadata/checkpoint-only 允许整个原根缺失，不声称此时已认证 key 或目录身份。

**两项 #103 已接受风险保留。** 检查期间目录变化可能漏读或从头续页；普通 NodeStorage 仍继承检查方法，误调用 `closeInspection` 会清其 key。本包没有 #104 的清单冻结、FD 竞争或生命周期隔离保证。Molis 调用前提是同一真正离线 Home 独占窗口、复制完成后稳定的私有 payload、可信原 key 映射，并且普通存储对象不调用检查方法；全写入口/FIX19 的最终互斥由统一 carrier 合成，不能由本 SDK 切片代替。风险和前提同时进入 #1267 正文及共享安全说明。

重建：从源仓库在两个独立空目录检出准确 ba75；各自执行 `pnpm install --frozen-lockfile --offline --ignore-scripts`、`pnpm build`、`pnpm -C packages/sdk pack --pack-destination <各自外部目录>`，比较完整 tgz 后原字节改用当前文件名。本机 build/pack 都经机器 FIFO；该排队包装器不是 SDK 的依赖。版本仍为 `0.0.0-rc.1`，没有发布新版本。

main dcaa 的双核包只保留为参考；旧42只曾作为 #1267 的来源候选验证，没有正式进入 main，不追加为已采用的历史包。上一份正式依赖仍是下面的 retry-waiting。#1064/main 采用线、Memory 的归档资格/合法空态端口、完整恢复及统一 full 各自结算；SDK 来源/双包通过不代表本应用已验证、整条 C2 完成或本人验收。


## 上一份：retry-waiting（2026-10-23）

上一份包 `prologue-sdk-0.0.0-rc.1-retry-waiting.tgz`（1,249,614 字节），SHA-256 `ac44cf9fd079f3444523285798ac0d6d2dc1ed1e5b07f05870887db66b4df419`。来源为上游 main `2c7feba5a6ea85e81e4a263671fb5e68f536d86a`，即 [Prologue #60](https://github.com/molis-ai/molis-prologue/pull/60) 的合并（head `84a6884f`），当时的 main 头；无补丁、dirty 为 false。上游仓库此后改名为 `molis-ai/molis-prologue`（原 `molis-ai/prologue`，旧地址会跳转；下面较早的小节里的旧链接保留原样）。上游按这个提交给的源码归档（GitHub tarball）解到两个各自独立的空目录，各自装依赖、构建、打包，两份逐字节相同。版本号仍是 `0.0.0-rc.1`，只换上游提交，不算发版。

比上一份（attachment-order，`753dbae8`）多四项，前一份里被点名“不在里面”的 #53 这次带进来了：

- [#53](https://github.com/molis-ai/molis-prologue/pull/53)（合并 `023a45a5`，head `b0858ea5`）：已答的 `ask-user` 结果用 `answered` 带题号，不再用 `pending`（BL-176）。结果由 `{"kind":"questionnaire","picked":[…],"pending":"7-…"}` 变成 `{"kind":"questionnaire","picked":[…],"answered":"7-…"}`，自由文本同理（`{"kind":"text","value":…,"answered":…}`）：模型把 `"pending": <id>` 照字面读成「还在等」，拿到回答也不往下做。题号本身不变，仍可当 `acknowledge-inputs` 的 `pending` 目标（目标说明改成“问过的一道题，答上了的也算”）。同时错误文字不再写 `(pending <id>)` 而写 `Question <id>`，会话恢复时转给下一跑的那段话写 `(question <id>)`。
- [#58](https://github.com/molis-ai/molis-prologue/pull/58)（合并 `95e17709`，head `6008c72a`）：运行时准入与关机边界加固，并加上上游的质量门禁。
  - `runtime.shutdown()` 在既有的 Run/Pending 结算之后封闭作用域存储：旧句柄关机后再 `commit`/`commitBatch`/`remove`/`purge`/`discard` 以 `RUNTIME_NOT_READY`（“This Runtime storage is closed.”）拒掉；已交给 Host 的 I/O 撤不回，也不因一个挂起的 Host 调用把 shutdown 拖住。
  - App-data 记录头只收纯 JSON 元数据：非普通对象、环、不是有限数的数字、不可枚举或带访问器的键、嵌套里的字节串和带密钥字样的键都以 `APPDATA_HEADER_UNSAFE` 拒掉；写入前先对头做快照。
  - 大文件拆成较小的模块：任务图（`taskboard-*`，10 个）、子任务装配（`subagent-dispatch`、`subagent-completion`、`subagent-placement`）、效果链（`dispatch`、`pending-effects`、`remembered-rules`）、会话（`annotations`、`intent`、`queued-inputs`、`run-journal-callbacks`）、`model/core/event-validation`。公开导出不变。
- [#59](https://github.com/molis-ai/molis-prologue/pull/59)（合并 `f481d537`，head `588b03c3`）：收窄内部导出，工作区写入前检查统一成一处（`workspace/core/{root,checkpoint,mutate-patch}`）；上游加了 `packages/sdk/test/public-api.snapshot.txt` 钉住公开 API。包的 `package.json`（`exports` 与依赖）和上一份逐字节相同，四个入口（`.`、`./node`、`./tauri`、`./testing`）的导出名一个不多一个不少（1171、5、1、11 个）。
- [#60](https://github.com/molis-ai/molis-prologue/pull/60)（合并 `2c7feba5`，head `84a6884f`）：一次模型调用要先等一会儿再发同一个目标时，先发一条 `retry-waiting` 事件。`ModelEvent` 多一个成员，`Readonly<{ type: "retry-waiting"; model: string; attempt: number; waitMs: number; retryAtMs: number; reason: "rate-limited" | "unavailable" | "not-sent"; why: string; status?: number }>`：`retryAtMs` 是墙钟上的重试时刻（App 按它倒数），`attempt` 是刚失败的第几次，`status` 只是安全的 HTTP 状态码，`why` 是那次失败的稳定说法；`reason` 在 429 时为 `rate-limited`，请求已派出的其余失败为 `unavailable`，还没派出就挂了为 `not-sent`。等待中取消照旧立刻醒。事件由 `agent/core/loop-model-call.ts` 的 `waitAnnounced` 经 `run.emit` 先发、再睡。

对 Molis 的影响：

- #53：
  - Molis 不解析 `ask-user` 的结果文字去找题号：`apps/local-host/src/assistant/assistant-service.ts` 的 `presentActivity`（第 310、311 行）只读 `kind`、`value`、`picked`，没有读过 `pending`；`horizontal/agent-host/src/adapters/prologue-stream.ts`（第 344 行）读的是调用的输入（`why`、`questions`），不是结果。所以只有一处断言要跟着改：`tests/assistant-page-written.e2e.test.ts` 比对原问题的工具结果，键 `pending` 改成 `answered`（浏览器用例，交 CI）。
  - BL-176 的改法本来就归 Prologue；Molis 的提示词里没有补过“pending 不是还在等”，也不需要撤。换包后用同一套 T5 跑法比一次的事仍记在 BL-176 行里。
- #58：
  - 关机：Molis 的 `PrologueAgentAdapter.close()`（`horizontal/agent-host/src/adapters/prologue.ts` 第 759–764 行）先取消订阅、等 `timingCommit`，最后才 `runtime.shutdown()`；节点组装的关闭（`prologue-node.ts` 第 168–177 行）在 `runtime.shutdown()` 之前依次关掉 MCP 库、推理、各步骤看板、消息、等待、检查、审查和检查点。所以 Molis 自己的写入都在封闭之前；关机之后迟到的写（旧句柄上的回答、记账）现在以 `RUNTIME_NOT_READY` 拒掉，经 `controlFailure`（`horizontal/agent-host/src/adapters/prologue-control-errors.ts` 第 26 行，名单里没有的 SDK 码一律如此）映射成 `agent.control_failed`（`tests/agent-control-errors.test.ts` 已有这条路径的断言，用的正是 `RUNTIME_NOT_READY`），不再悄悄写进已关的 Home。
  - App-data：Molis 不用 SDK 的 `appData`（`grep` 没有一处），记录头的收紧碰不到 Molis。
  - 模块拆分只动 SDK 内部；Molis 从 `@prologue/sdk`、`@prologue/sdk/node` 取的名字（`grep` 到 `@prologue/sdk` 的导入约 50 处、`@prologue/sdk/node` 2 处）没有一个在导出里消失，没有深层路径导入。
- #59：Molis 没有导入任何被收窄掉的东西，理由同上（公开入口的导出名与上一份完全相同；Molis 对 `@prologue/sdk/dist/…` 的引用只出现在文档里，指的是 `host/plugin/node*.js`，这几个文件没变）。
- #60：Molis 的代码一行不动，但行为上有一处要知道：`PrologueEvent`（`horizontal/agent-host/src/adapters/prologue-stream.ts` 第 42–70 行）末尾是 `{ type: string; [key: string]: unknown }` 的兜底，`applyPrologueEvent`（第 532 行起）对没有处理器的类型走 `default`，`unknown_frames += 1` 并返回 true。所以 Run 遇到限流或暂时不可用时，现在会多一帧“未识别”（和已有的 `fallback` 一样），只计数、不进 `turns`/`activity`，界面上没有变化。把 `retry-waiting` 读成一个有倒数的状态，是助理限流倒数那一刀的事，不在这次换包里。

验证（2026-10-23）：
- 工具链：node 24.14.0（darwin arm64，正是上游固定的版本；这台机器这次不再是上一份用的 24.21.0 darwin x64），pnpm 11.9.0。命令行上仍按上一份的写法关掉 engine-strict，命令见 `.provenance.json` 的 `build.steps`；产物与工具链无关，上一份换工具链时已核过。
- 把上一份包和这一份解开逐个比：666 个文件对 708 个文件，51 个不同，42 个新增（21 个模块，各有 `.js` 和 `.d.ts`）；`package.json` 逐字节相同。不同和新增的文件全都对应 `753dbae8...2c7feba5` 之间改过的 59 个 `packages/sdk/src` 的 `.ts` 源文件（另有 6 份 README 不进包），只有一个例外：`dist/composition/core/run-parking.d.ts`，它的类型引用跟着任务图拆分改指到 `taskboard-contract.js`。反过来，有 4 个源文件改了、包里却一字未变（`subagent-workspaces`、`open-work`、`stored-resource`、`session/core/run`），都只是删掉了没用到的类型导入。
- 四个公开入口（`.`、`./node`、`./tauri`、`./testing`）的导出名，用 TypeScript 编译器逐个列出再比，两份完全相同（1171、5、1、11 个）。
- 同一棵树上 `tsc -p tsconfig.typecheck.json --noEmit` 无错；SDK 不含 live 的用例 211 个文件、2918 条里 2917 条通过、1 条不过、无类型错误。不过的一条是上游自己的 `migration-guards.test.ts`（“派出去只有一条链”）：它要求 `openDispatch` 的调用只出现在 `effect-policy/core/chain.ts`，#58 把调用挪进了 `effect-policy/core/dispatch.ts`（`EffectDispatch`，仍是唯一的调用处，`chain.ts` 里只剩声明），上游没同步这条守卫。是上游测试落后于重构，不是行为变化；换包不因此受阻，但上游要补。
- live 用例只跑了只要本机 node 和 127.0.0.1 的 HTTP 模型、不要密钥的 13 个文件：`attachment-placeholders`、`coding-diagnose-after-write`、`resource-lineage`（上一份跑过的三个），加上这四项改动碰到的 `app-data`、`ask-user-parked-restart`（含 #53 新加的 `answered` 断言）、`runtime-stale-handles`（#58 新加）、`session-import-terminal`、`model-retry-host`、`host-unanswered-retry`、`session-error-status`、`network-dispatch-authority`、`model-timeout`、`model-loopback`：13 个文件、86 条通过。要真实密钥的 `board-shared`、`character-persona`、`ask-user-fields` 的 live 部分没跑，`desktop-computer-use.live` 会操作真实桌面，没跑。不出网、无付费模型请求。
- 13 个消费者脚本（`prologue-verify.sh`）不在这台机器上，这次没跑；代替它的是 SDK 的 `packaged-consumer.test.ts`（在上面 211 个文件里）和 Molis 这一侧的相关用例。
- 从两个各自解开的源码目录各打一次，字节数与 SHA-256 相同。
- 上游 main 的祖先复核：`patch-history.json` 的 41 个提交对 `2c7feba5` 逐项用 GitHub 的比较接口核对，除三个过渡包来源以外都是祖先（38 个 ahead 或 identical，3 个 diverged：`08b84296`、`923e5a40`、`4007a93c`）。

重建命令与工具版本见同目录的 `.provenance.json`。

Molis 侧的验证（这一刀只换包，加上 #53 带来的一处断言）：
- 在 main `91c24d8f5`（#1055 之后）上换包。`pnpm install --frozen-lockfile=false --offline` 之后，锁文件只改这个包的文件名与 integrity。
- `pnpm build` 通过（含 `local-host` 的 Swift 原生步骤）。
- 相关的非浏览器用例 97 个文件全过：`affected-tests` 选的 41 个，加上 `prologue-*`（40 个）、`vendor-provenance`、问题与回答（`agent-pending-questions`、`agent-typed-questions`、`agent-question-types`、`agent-reference-questions`、`agent-input-delivery`、`agent-run-wait`、`interaction-examples`、`interaction-sdk-mapping`）、助理委托与续跑（`assistant-answers`、`assistant-delegation*`、`assistant-continuation-control`、`assistant-work-wait`、`assistant-work-continuity`、`assistant-input-correct`、`assistant-thread-reply`）、Coding 的等待与命令（`coding-background-wait`、`coding-background-tasks`、`coding-message-wait`、`coding-effect-control`、`coding-input-ports`、`coding-cooperation-http`、`coding-commands`），其中 S-13 的 `prologue-memory-boundary` 在新包上通过。
- `pnpm test:security` 165 个文件、`pnpm test:contracts` 47 个文件全过。
- 没跑：全量和浏览器用例，交 CI；其中 `tests/assistant-page-written.e2e.test.ts` 的 `answered` 键断言是这次改的，没有在本机跑过。

## 上一份：attachment-order（#887，2026-10-23 换掉）

上一份包 `prologue-sdk-0.0.0-rc.1-attachment-order.tgz`（1,235,604 字节），SHA-256 `f39224701ae52eeeb7251e4486d32ee2c3c93a798c997f5764103e127280ceea`。来源为上游 main `753dbae8359e56a74397d030af4d18abf402d5b5`，即 [Prologue #57](https://github.com/molis-ai/prologue/pull/57) 的 squash 合并（head `ac8d6a4a`），当时的 main 头；无补丁、dirty 为 false。上游按这个提交给的源码归档（GitHub tarball）解到两个各自独立的空目录，各自装依赖、构建、打包，两份逐字节相同。版本号仍是 `0.0.0-rc.1`，只换上游提交，不算发版。

比上一份多四项（[#53](https://github.com/molis-ai/prologue/pull/53) 没有合入，不在里面）：

- [#54](https://github.com/molis-ai/prologue/pull/54)（合并 `27daa94e`，head `aecb97cd`）：一笔副作用的归属（`EffectOrigin`）和 `awaiting-input` 事件的 `origin` 可以写明是哪次工具调用（`toolCall`）、哪次模型调用（`modelCall`，即那次调用的 `usage-recorded.callId`）、看板哪一步（`step`）准备的，三栏都可选，由引擎盖，不从工具参数读，只作关联、不作授权；`ToolCallRequest` 多一栏可选的 `modelCallId`；导出 `EffectOrigin` 类型（BL-162）。
- [#55](https://github.com/molis-ai/prologue/pull/55)（合并 `26a86ff3`，head `549615a0`）：#54 评审的跟进。归属里的编号最长 256 个字符（`ORIGIN_STAMP_CHARS`），App 经 `effects.prepare` 或 `gate.origin` 给的不合规时以 `EFFECT_ORIGIN_INVALID` 拒掉；导出判据 `freezeOrigin`、`isOriginStamp`。
- [#56](https://github.com/molis-ai/prologue/pull/56)（合并 `a321b849`，head `d3190cab`）：附件占位串加结尾，写成 `PROLOGUE-ATTACHMENT-<随机段>-<序号>-END`。原先序号后面没有别的字，`…-1` 是 `…-10` 到 `…-19` 的开头，Host 要求每个占位串在请求体里恰好一处，所以一次调用带第 11 张图起整次以 `MODEL_NETWORK_FAILED` 拒发。Host 那一道（恰好一处）不变，真的重复照旧拒。
- [#57](https://github.com/molis-ai/prologue/pull/57)（squash 合并 `753dbae8`，head `ac8d6a4a`）：一次调用带几张图，模型收到的顺序就是给的顺序。OpenAI 兼容与 Anthropic 兼容两个适配器原先把图逐张 `unshift` 到最后一条用户消息的最前面，最后一张排第一，整组倒序；现在按给出的顺序一次插到正文前面。Agent 循环开头的附件（`recipe.start.attachments`）走同一个适配器入口，顺序跟着改对；每一步的窗口图挂在各自的工具结果上，按历史顺序排，原来就不倒。公开 API、请求体形状、占位串都不变。

对 Molis 的影响：

- #56：修掉 BL-355。Molis 一次模型调用的原图上限原先写 30，实际只发得出 10 张；换包后同一个 PR 把上限提到 50（`horizontal/agent-host/src/adapters/prologue-inference-materials.ts`、`packages/plugin-runtime/src/model-service.ts`）。Molis 按来源目录把原图放进一批吸入，Prologue 一批默认最多 30 份，所以组装运行时（`horizontal/agent-host/src/adapters/prologue-node-port.ts`）把 `resource.intake.maxItemsPerBatch` 配成 50；它也是一轮 Agent 文本材料的上限，Molis 自己的文本材料上限（30 份）不变。
- #57：`tests/prologue-inference-images.test.ts` 用一个目录里的 50 张原图、两种协议各调一次，断言模型收到一个请求、每张图恰好一份、顺序不变、没有残留占位串。顺序这一条正是在换上 #56 那一版包时断掉、查出 #57 的；Molis 自己按给定顺序传附件，没有在自己这边补反序，所以 Molis 的代码不用跟着改。
- #54、#55：Molis 的代码一行不动。
  - Molis 读 `awaiting-input`（`horizontal/agent-host/src/adapters/prologue-stream.ts`）和副作用的归属（`prologue-approvals.ts`、`prologue-checkpoints.ts`、`prologue-node-port.ts`、`prologue-checkers.ts`、`prologue-messages.ts`、`plugin-builder.ts`）都只按名字读 `session`、`run`，没有逐键比对，新的三栏不会被拒，也不会被当成授权。
  - Molis 唯一的 `effects.prepare`（`prologue-git.ts`）不给 `origin`，也不用 `gate.origin`，所以 `EFFECT_ORIGIN_INVALID` 不会因 Molis 的输入出现。
  - 新导出的 `EffectOrigin`、`freezeOrigin`、`isOriginStamp`、`ORIGIN_STAMP_CHARS` Molis 都还没用；用模型调用编号把副作用和用量记录连起来，是 BL-162 在 Molis 这一侧的事，不在这次换包里。

验证（2026-10-20）：
- 工具链和上一份相同：node 24.21.0（darwin x64），pnpm 11.9.0，命令行上关掉 engine-strict（命令见 `.provenance.json` 的 `build.steps`）。
- 把上一份包和这一份解开逐个比，两份都是 666 个文件，不同的 26 个，全都对应 `a51607fb...753dbae8` 之间改过的 18 个 `packages/sdk/src` 源文件；其余文件逐字节相同，`package.json` 也相同。和 `a321b849`（#56）打出的包比，只有 #57 改的两个适配器（`dist/model/plugin/openai-compatible.js`、`anthropic-compatible.js`）不同。
- 同一棵树上 `tsc -p tsconfig.typecheck.json --noEmit` 无错；SDK 不含 live 的用例 211 个文件、2913 条通过、无类型错误。live 用例单独跑了 `attachment-placeholders.live`（11、21、50 张原图经真实 Node Host 一次调用，#57 起也逐张核对顺序）、`coding-diagnose-after-write.live`、`resource-lineage.live`：3 个文件、19 条通过；只用本机 node 和 127.0.0.1 的 HTTP 模型，不出网、不要密钥。
- 13 个消费者脚本（`prologue-verify.sh`）不在这台机器上，这次没跑；代替它的是 SDK 的 `packaged-consumer.test.ts`（在上面 211 个文件里）和 Molis 这一侧的相关用例。
- 从两个各自解开的源码目录各打一次，字节数与 SHA-256 相同。
- 上游 main 的祖先复核：`patch-history.json` 的 40 个提交对 `753dbae8` 逐项用 GitHub 的比较接口核对，除三个过渡包来源以外都是祖先。

重建命令与工具版本：来源记录（`.provenance.json`）随包删除，从 `96bca9792` 取回。

Molis 侧的验证见引入它的 PR（[#887](https://github.com/molis-ai/molis-work/pull/887)）。

#887 起是 main 的依赖，2026-10-23 换成 retry-waiting；已删除，记在 `packagesWithoutPatch`，按 `gitBlob` 取回。

## 上一份：after-write-check-marker（#814，2026-10-20 换掉）

上一份包 `prologue-sdk-0.0.0-rc.1-after-write-check-marker.tgz`（1,228,137 字节），SHA-256 `0339fb9ef4935e70b534b35319052bd57d04931654c12fb861ed4ac8b4de6d60`。来源为上游 main `a51607fbfa11e8f59ac0962906aa1bcbf155d8e6`，即 [Prologue #52](https://github.com/molis-ai/prologue/pull/52) 的合并，当时的 main 头；无补丁、dirty 为 false。上游按这个提交给的源码归档（GitHub tarball，即上游的 `git archive`）解到两个各自独立的空目录，各自装依赖、构建、打包，两份逐字节相同。

比上一份多三项：

- [#50](https://github.com/molis-ai/prologue/pull/50)（合并 `dd639069`，head `c077dcb3`）：`acknowledge-inputs` 只在这一轮收得下时列 `todo`：这一轮的名单里有 `update-todo`，或者构建这次请求时这一跑的待办清单不空。列不列在构建请求时定下，这次请求里不再变；没列时硬写的 `todo` 目标在读清单之前就以 `AGENT_INPUT_REF_REJECTED` 拒掉，整次调用不记。没有可指的步骤类目标时，`later-step` 只要求在 note 里写是哪一步。
- [#51](https://github.com/molis-ai/prologue/pull/51)（合并 `43f223e6`，head `912e2d03`）：写后检查是包里标了 `afterWriteCheck: true` 的那个工具，不再认固定名字 `coding.diagnose-after-write`，工具名由包自己起。`validatePack` 以 `SCENARIO_PACK_INVALID` 拒绝（点名工具）：一个包标了两个以上、标在不是 `safe-read` 的工具上、值不是 `true`。官方编码包已标上；没有按名字的退路。
- [#52](https://github.com/molis-ai/prologue/pull/52)（合并 `a51607fb`，head `8decb428`）：没有退出码的命令不再写成 `exit undefined`。Node Host 的前台 `runCommand` 起不来（没有这个可执行文件、没有执行权限、argv 里有 NUL）时以 `COMMAND_FAILED` 拒掉、不留回执，和后台、交互进程以及 Tauri Host 一致；于是不是取消也不是超时、又没有退出码的回执只剩一种来源：被信号结束。各处说法统一成 `exit none (a signal ended it)`，提醒里的状态跟着改成 `exit 2`、`exit timed-out`、`exit cancelled`。写后检查遇到信号结束写 `not checked: no exit code (a signal ended it)`，检查器起不来写 `not checked: COMMAND_FAILED: …`，两种情况写入都照样落盘。

对 Molis 的影响：

- #50：助理业务轮次的名单里有 `update-todo`（`BUSINESS_HOST_TOOLS`），照旧列 `todo`。Coding 的各个角色（`plugins/native/coding/src/roles.ts`）都不列 `update-todo`，Molis 也不替这些跑写待办清单，所以它们的 `acknowledge-inputs` 不再列 `todo`；原先硬写的 `todo` 目标也会因为清单为空、id 不存在被拒，现在是提前拒、换了拒绝的话。插件方法只选了部分业务工具、没选 `update-todo` 的跑同理。Molis 的用例里没有硬写 `todo` 目标的。Molis 的代码一行不动。
- #51：现在没有影响。Molis main 上没有写后检查的执行器，也不引用旧名字。A2-2（Molis 自己的写后检查，[采用 spec](../../specs/prologue-adoption/spec.md) §6.0p）要按它做：Coding 的包带自己的检查工具，按包起名、标 `afterWriteCheck: true`、`effectKind` 为 `safe-read`；执行器照 `PackTool.afterWriteCheck` 的 JSDoc，收 `{ path }`，回 `{ command }` 或 `{ unchecked }`。
- #52：
  - 起不来的前台命令现在没有回执。Molis 读命令输出（`horizontal/agent-host/src/adapters/prologue-node-port.ts` 的 `readCommandOutput`）对这次调用回「没有这次命令的持久回执；结果未知」，不再给一份 `exit_code` 为空的回执。
  - Coding 时间线（`plugins/native/coding/src/timeline.ts`）用 `/^exit (-?\d+)/` 从输出文字里读退出码：起不来的命令现在是工具失败，显示「失败」；被信号结束（`exit none (…)`）、超时、取消的读不到退出码，照旧落到「完成」。这个缺口记在 `specs/BACKLOG.md` 的 BL-222，由交互线单独改。
  - Molis 不读提醒里的 `status`，也不认 `exit unknown`、`exited` 这些旧说法。

验证（2026-10-19）：
- 打包的工具链和上一份不同。上游 `.npmrc` 开着 `engine-strict=true`，`package.json` 要 node 24.14.0；这台机器只有 node 24.21.0（darwin x64），没有 24.14.0，所以装依赖、构建、打包三步都在命令行上关掉 engine-strict（命令见 `.provenance.json` 的 `build.steps`）。pnpm 是要求的 11.9.0，TypeScript 由上游锁文件定在 5.9.3。上一份是 node 24.14.0（darwin arm64）打的。
- 换工具链没有改产物：把上一份包和这一份解开逐个比，666 个文件里不同的 27 个，全都对应 `3adc5e87...a51607fb` 之间改过的 20 个 `packages/sdk/src` 源文件（其中 `composition/core/command-outcome` 是新文件，`.js` 和 `.d.ts` 两个）；其余文件逐字节相同，`package.json` 也相同。
- 同一棵树上 `tsc -p tsconfig.typecheck.json --noEmit` 无错；SDK 不含 live 的用例 208 个文件、2879 条通过、无类型错误。live 用例只单独跑了 `coding-diagnose-after-write.live`：3 条过，其中两条是 #52 新加的（检查器被信号结束、检查器起不来）；只用本机 node，不出网、不要密钥。
- 13 个消费者脚本（`prologue-verify.sh`）不在这台机器上，这次没跑。代替它的是 SDK 的 `packaged-consumer.test.ts`（只认打好的 dist，在上面 208 个文件里），和下面 Molis 这一侧的干净安装、构建与相关用例。
- 从两个各自解开的源码目录各打一次，字节数与 SHA-256 相同。

重建命令与工具版本：来源记录（`.provenance.json`）随包删除，从 `ddab7a2d1` 取回。

Molis 侧的验证（这一刀只换包，不写进采用 spec）：
- 在 main `7d1cc4bfa`（#807 之后）上换包。`pnpm install --frozen-lockfile --offline` 通过，锁文件只改这个包的文件名与 integrity。
- 构建：`design-system`、`agent-host`、`workbench` 从干净构建，`local-host` 跑 `tsc`，都通过。根目录的 `dist` 另照 `pnpm build` 的后几步补做：`clean`、`tsc`、`build:pty-client`、写构建指纹。本机 `local-host` 的 Swift 原生步骤编不过，所以没有跑整体 `pnpm build`。
- 相关的非浏览器用例 84 个文件：`affected-tests` 选的 35 个，加上 `prologue-*`、助理委托、Coding 的命令与等待、输入回执、安全不变量里与 Agent 有关的几份、`vendor-provenance`。
  - 82 个一次过，其中 S-13 的 `prologue-memory-boundary` 在新包上通过。
  - `install` 与 `npm-package` 两个失败，都是本机环境的原因，和换包无关：
    - 工作树里还没有根目录构建：找不到 `dist/cli/main.js`，安装器报 `installer.source.build_stale`；
    - 补上根目录构建后，又缺 Computer Use 助手 `native/computer/bin`：本机 Swift 编不过它，主检出也没有。

    在这个已忽略的目录里放上 Linux 构建写的那份说明（`native/computer/build.mjs` 在 macOS 之外只写它）后，两个都过：install 22/22，npm-package 2/2，包括 npm 包打进 `@prologue/sdk`、不带 `vendor/prologue-sdk/*.tgz` 这几条。测完删掉了说明。
- 没跑：浏览器用例与全量，交 CI 的集成批次。

#814 起是 main 的依赖，2026-10-20 换成 attachment-order；已删除，记在 `packagesWithoutPatch`，按 `gitBlob` 取回。

## 上一份：after-write-check-key（#723，2026-10-19 换掉）

上一份包 `prologue-sdk-0.0.0-rc.1-after-write-check-key.tgz`（1,223,766 字节），SHA-256 `ac2029b40e4e8a8a3d8cd85e9b239b27700161a3431903f7128192e045caedc8`。来源为上游 main `3adc5e87e81567af59983d1e7ac411a703454167`，即 [Prologue #49](https://github.com/molis-ai/prologue/pull/49) 的合并，当时的 main 头；#49 只改 `docs/slices/input-board-refs.md`，包的内容和 #48 的合并 `72866036` 打出来的逐字节相同。无补丁、dirty 为 false。从两份各自独立的干净 `git archive` 各打一次，两份逐字节相同。

比上一份多两项：

- [#47](https://github.com/molis-ai/prologue/pull/47)（合并 `feef0443`，head `d0646b92`）：写后检查的身份交给执行器。执行器的入参多一栏 `afterWriteCheck`：`operationKey` 和这条命令审查资源上的一字不差，`writeCallId` 是触发它的那次写入的 callId（有才给）；由 SDK 填，不来自模型的参数。导出 `isAfterWriteCheckOperationKey`（认一张命令审查卡是不是写后检查）、`afterWriteCheckReceiptKey`（那次写入的检查回执挂在哪），以及审查资源与回执 JSON 的三个种类常量 `WORKSPACE_COMMAND_KIND`、`WORKSPACE_COMMAND_RECEIPT_KIND`、`WORKSPACE_REWIND_KIND`。键仍是执行器里的次序（`after-write-check:<n>`），存下来的值都不变。
- [#48](https://github.com/molis-ai/prologue/pull/48)（合并 `72866036`，head `cb904b48`）：`acknowledge-inputs` 只列这一轮收的目标。`app-ref` 只在 App 注入了 `appRefs` 解析器时才列，`board-node` 只在这一轮的名单里有任务图工具（`board-read`、`board-plan`、`board-revise`、`board-report`、`board-wait`）时才列。目标的 enum、`later-step` / `new-task` / `targets` 的说明、`board` 字段和拒绝的话都只写列出的那几种；没列的照旧在问读取器或解析器之前以 `AGENT_INPUT_REF_REJECTED` 拒掉。两种都收时，参数和登记的那一份逐字节相同。

对 Molis 的影响：

- #47 现在没有影响。Molis 没有写后检查的执行器，SDK 的公开面只加不改。
- #48 让 Molis 每一跑的 `acknowledge-inputs` 说明变短。Molis 不注入 `appRefs` 解析器，所以 `app-ref` 不再出现。原先它列在说明里，写了也会被拒。助理的业务轮次的名单里有 `board-wait`（`BUSINESS_HOST_TOOLS`），所以 `board-node` 照旧列，只有名单里一个任务图工具也没有的跑才不再列（`tests/assistant-business-gateway.test.ts` 钉着助理那一轮看到的工具）。Molis 的代码一行不动。
- Molis 自己的写后检查（[采用 spec](../../specs/prologue-adoption/spec.md) §6.0p）要用它：审查卡上的「写后检查：<检查器>（配置 v<n>）」按 `afterWriteCheck.operationKey` 对上执行器这一次用的配置，回执按 `afterWriteCheckReceiptKey` 找。
- Molis 里写死的三个资源种类改用这几个常量，是 Molis 自己的一件待办，不在这次换包里。

验证（2026-10-18）：
- 同一棵树（干净归档）上 build dist、`tsc` 无错；SDK 不含 live 的用例 208 个文件、2860 条通过、无类型错误；live 用例只单独跑了 `coding-diagnose-after-write.live`（1 条过，只用本机 node，不出网、不要密钥）；
- 这个包装进干净目录，13 个消费者脚本全过；
- 同样的步骤打第二次，字节数与 SHA-256 相同。

重建命令与工具版本：来源记录（`.provenance.json`）随包删除，从 `f7f8adbf2` 取回。

Molis 侧的验证（这一刀只换包，不写进采用 spec）：
- 在 main `7faaa027c`（#699 合入之后）上换包：`pnpm install --frozen-lockfile --offline`、`pnpm build` 通过。
- 相关的非浏览器用例 221 个文件（`prologue-*`、`agent-*`、`assistant-*`、`coding-*`、`interaction-*`、`input-receipts-*`、`security-invariants-*`、`studio-*`、`plugin-builder-*`、`vendor-provenance`，加上 `affected-tests` 另选的）：218 个一次过；`assistant-thread-reply`、`coding-material-consumption`、`coding-history-requirements` 在机器负载 22–25 时超时，一次一个重跑都过。S-13 的 `prologue-memory-boundary` 在其中，在新包上再过一次。
- `pnpm test:security` 79 个文件，78 个一次过，`assistant-thread-reply` 同样是超时、重跑过；`pnpm test:contracts` 44/44（动作合同快照没有变化）。
- `check-health-gates --base origin/main`、`page-assets --base origin/main`、`boundary:check`、`verify-release-versions` 都过。
- 浏览器用例交给全量，由 CI 跑。

#723 起是 main 的依赖，2026-10-19 换成 after-write-check-marker；已删除，记在 `packagesWithoutPatch`，按 `gitBlob` 取回。

## 上一份：after-write-check（#699，2026-10-18 换掉）

上一份包 `prologue-sdk-0.0.0-rc.1-after-write-check.tgz`（1,218,580 字节），SHA-256 `ba2507c9e02a11c4768d0234e67f9eb8b3ee3e93b9ce4ca026e05054f5a7448d`。来源为上游 main `94ee1ea4f48baf529b2ce624b8ee54acefb7bb7f`，即 [Prologue #46](https://github.com/molis-ai/prologue/pull/46) 的合并，当时的 main 头；无补丁、dirty 为 false。从两份各自独立的干净 `git archive` 各打一次，两份逐字节相同。

比上一份多五项：

- [#42](https://github.com/molis-ai/prologue/pull/42)（合并 `3766ed52`，head `67098790`）：`dispatch-subagent` 的说明写清点名的角色和子任务的步骤对它能用的工具有什么影响。只改说明文字。
- [#43](https://github.com/molis-ai/prologue/pull/43)（合并 `68545af6`，head `c4b1652b`）：`search` 的说明写清它按文件内容找，不按文件名找。只改说明文字。
- [#44](https://github.com/molis-ai/prologue/pull/44)（合并 `1110049c`，head `17436096`）：两台 Host 起命令时，`PATH` 只留授权根之外的绝对项：`.`、空项、相对项，以及落在任何一个已授权根里的绝对项（根本身、`<根>/node_modules/.bin`、指进根的链接，按真实路径判断）都丢掉；一项不剩时不给 `PATH`。原先这些项能让「只跑裸名」绕到根里模型改过的同名文件。`run-command`、后台命令、交互进程（含 MCP stdio）都受这一条管。
- [#45](https://github.com/molis-ai/prologue/pull/45)（合并 `7b201ed5`，head `f29a0ec5`）：写后检查改成执行器只回一条命令（JSON），SDK 核过再经命令审查去跑，事实拼进写入的观察；删全局开关 `config.workspace.diagnoseAfterWrite`。会话的包声明了 `coding.diagnose-after-write`、这条会话也给了它的执行器，才查。
- [#46](https://github.com/molis-ai/prologue/pull/46)（合并 `94ee1ea4`，head `ccd6a649`）：`ask-user` 题目 `id` 的说明写出校验接受的格式。只改说明文字。

对 Molis 的影响：

- 起 Host 的进程，`PATH` 里若有相对项，或有落在授权根里的目录，靠它们找到的工具这次找不到了：前台命令回 `exitCode` 为空的回执，后台和交互进程报 `COMMAND_FAILED`。开发时用 pnpm 脚本起 Host，`PATH` 前面会自动加上 `node_modules/.bin`；授权根里若有这一项（例如 Coding 打开的就是本仓库），`tsc`、`vitest` 这类只装在仓库里的工具，Agent 的命令就找不到了。要用，就把工具装在授权根之外，再把那个绝对目录放进 Host 进程的 `PATH`。
- `config.workspace.diagnoseAfterWrite` 没有了。Molis 从没设过它，`git grep` 只在 2026-10-02 的评审文档里找到。
- 写后检查只在会话的包声明了它、又有执行器时才有。Molis 的会话不用编码包，也没给 `coding.diagnostics` 执行器，所以写入的观察和换包前一样，一个字不加。Molis 自己的写后检查（[采用 spec](../../specs/prologue-adoption/spec.md) §6.0p）随后单独做。

验证（2026-10-17）：
- 同一棵树（干净归档）上 build dist、`tsc` 无错；SDK 不含 live 的用例 208 个文件、2849 条通过、无类型错误；live 用例只单独跑了 `coding-diagnose-after-write.live`（1 条过，只用本机 node，不出网、不要密钥），别的 live 没跑；
- 这个包装进干净目录，13 个消费者脚本全过；
- 同样的步骤打第二次，字节数与 SHA-256 相同。

重建命令与工具版本：来源记录（`.provenance.json`）随包删除，从 `f7f8adbf2^` 取回。

Molis 侧的验证：
- 在 main `6505378e`（#695 合入之后）上换包：`pnpm install --frozen-lockfile --offline`、`pnpm build` 通过。
- 相关的非浏览器用例 238 个文件一次全过（`prologue-*`、`agent-*`、`assistant-*`、`coding-*`、`interaction-*`、`security-invariants-*`、创作台的非浏览器部分，`vendor-provenance`，加上 `affected-tests` 另选的）；S-13 的 `prologue-memory-boundary` 在其中，在新包上再过一次。
- 新加 S-38（`tests/security-invariants-command-path.test.ts`，命令的 `PATH` 只用授权根之外的绝对项）：把装进来的包里 `commandEnv` 改成五种变体（不过滤、不查根、按字面比、留相对项、一项不剩时给空 `PATH`）各跑一次，每种至少红一条。
- `pnpm test:security` 63/63，`pnpm test:contracts` 44/44（动作合同快照没有变化）。
- `check-health-gates --base origin/main`、`page-assets --base origin/main`、`boundary:check`、`verify-release-versions` 都过；vendored SDK 仍是 1 份。
- 浏览器用例交给全量，由统筹跑。

#699 起是 main 的依赖，2026-10-18 换成 after-write-check-key；已删除，记在 `packagesWithoutPatch`，按 `gitBlob` 取回。

## 上一份：parked-run（#690，2026-10-17 换掉）

上一份包 `prologue-sdk-0.0.0-rc.1-parked-run.tgz`（1,211,301 字节），SHA-256 `6f551e02050f85bb431aca88ac76ed67f0495b2c606e5e60b3e1c2625a9e61e2`。来源为上游 main `b541a8e62752fce23c83f959d55e549b3086557f`，即 [Prologue #41](https://github.com/molis-ai/prologue/pull/41) 的合并，当时的 main 头；无补丁、dirty 为 false。从两份各自独立的干净 `git archive` 各打一次，两份逐字节相同。

比上一份多三项：

- [#39](https://github.com/molis-ai/prologue/pull/39)（合并 `d7b7c214`，head `6aaa7775`）：交接、改派、重来时，结束型等待（`afterwards: "end-step"`）的引用不再留在新一代上。上一份包记的已知缺口就是它；Molis 的作业步骤没有负责人、不会被交接，以前也不受影响。
- [#40](https://github.com/molis-ai/prologue/pull/40)（合并 `e0f99ea2`，head `1100940e`，BL-156 的上游一半）：正常关机时，只在等人回答一道题（`ask-user` 的文字或问卷题）的那一跑不再取消，而是停放在题上，题在盘上仍开着。重开后 `inspectRecovery` 列出它，`sessions.answerInterrupted` 可以回答它，答案排进会话，由 App 开下一跑。停放期间这条会话开新的一跑得 `SESSION_RUN_PARKED`；答案已收下、还没交出时得 `SESSION_RECOVERY_BUSY`；重开时读不出哪些跑停放着，所有开跑得 `SESSION_HISTORY_UNAVAILABLE`。会话正在被恢复时，`recoverRun`、开跑与 Agent 准入原来报 `EFFECT_RECONCILE_REQUIRED`，现在报 `SESSION_RECOVERY_BUSY`。`inspectRecovery` 现在会写盘：按 Host 的钟定死过期的题、交出已回答的答案、收过期停放跑的板上账。
- [#41](https://github.com/molis-ai/prologue/pull/41)（head `ee1f41dd`）：停放的那一跑在封口时让驱动器返回，墙钟定时器（默认 15 分钟）、网络边界和订阅随之清掉。只有 #40 时，关机停放一跑之后，进程要等这跑的墙钟到点才退出：在进程里关掉适配器、等事件循环排空的地方（用例、脚本、创作台回放的冒烟）都会卡住；装好的 Home 不受影响（网页启动器收到信号 2 秒后强制退出）。公开面只多 `RunDriver` 输入里的 `onSeal`，这份输入只由 SDK 自己构造。

Molis 这一次只换包，`answerInterrupted` 由交互线接上。在那之前，正常关机时等人回答的那一轮，重开后和强杀留下的中断轮次一样：列着它问的题，要核对并关掉，关掉后会话照常开新的一轮（`tests/prologue-start-refusal.test.ts`）。三个新的拒绝码都在开跑写下任何东西之前抛出，Molis 把它们和别的开跑前拒绝一样记成已定的拒绝（`horizontal/agent-host/src/adapters/prologue-run.ts` 的 `REFUSED_BEFORE_RUN`）。

验证（2026-10-17）：
- 同一棵树（干净归档）上 build dist、`tsc` 无错；SDK 全量 360 个文件（354 个通过、6 个按既有条件跳过），3989 条通过、21 条跳过、0 条失败（未跑 `desktop-computer-use.live` 与 `computer-use.live`，它们操作真实桌面与浏览器）；
- 这个包装进干净目录，13 个消费者脚本全过；
- 同样的步骤打第二次，字节数与 SHA-256 相同。

重建命令与工具版本：来源记录（`.provenance.json`）随包删除，从 `7faaa027c^` 取回。

#690 起是 main 的依赖，2026-10-17 换成 after-write-check；已删除，记在 `packagesWithoutPatch`，按 `gitBlob` 取回。

## 上一份：app-wait-ends-step（#668，2026-10-17 换掉）

上一份包 `prologue-sdk-0.0.0-rc.1-app-wait-ends-step.tgz`（1,195,429 字节），SHA-256 `cc4386e2d6edd1d6395f2c73d3cba722ac76da0855131049dd06796886ee0f0a`。来源为上游 main `24e6908352a9d2b164f62b83381b1f4cc6fc7643`，即 [Prologue #38](https://github.com/molis-ai/prologue/pull/38) 的合并，当时的 main 头；无补丁、dirty 为 false。从两份各自独立的干净 `git archive` 各打一次，两份逐字节相同。

比上一份多两项：

- [#37](https://github.com/molis-ai/prologue/pull/37)（`62431743`，树与评审过的 head `f4fda4a1` 相同）：App 的等待可以了结它挂着的步骤（`WaitArrangement.afterwards: "end-step"`，只给 `by: "app"`）。板上只写带 `ends` 的等待引用，不写接续；等待落定时，`running` 的步骤按终态结束（满足 → `succeeded`；失败、过期 → `failed`，`onFailure: "block"` 时 `blocked`；检查被拒 → `needs-reconciliation`），取消不动步骤。挂着它的步骤上不开尝试，提前继续拒绝。这样的等待不往会话里写话：作业怎样结束，由 App 自己从图上告诉 Work（[采用 spec](../../specs/prologue-adoption/spec.md) A3）。
- #38（`24e69083`；它在 `d2b3daa3` 之上的改动与评审过的 head `b3be719b` 逐字相同）：一次运行开跑时可以带自己的引用种类名单。Molis 这一次只换包、不用它，由交互线接上。

两项都要调用方显式选用，Molis 当时都没用，行为不变。已知缺口：交接、改派、重来时，没有接续的结束型等待的引用会留在新一代上（Prologue #39 修，随 parked-run 换进来）；Molis 的作业步骤没有负责人、不会被交接，不受影响。

验证（2026-10-17）：
- 同一棵树（干净归档）上 build dist、`tsc` 无错；SDK 全量 353 个文件，3971 条通过、21 条跳过、0 条失败（未跑 `desktop-computer-use.live` 与 `computer-use.live`，它们操作真实桌面与浏览器）；
- 这个包上 13 个消费者脚本全过；
- 同样的步骤打第二次，字节数与 SHA-256 相同。

重建命令与工具版本：来源记录（`.provenance.json`）随包删除，从 `102671ce6^` 取回。

Molis 侧的验证（这一刀只换包，不写进采用 spec）：
- 在 main `dd2bac58` 上换包：`pnpm install --frozen-lockfile --offline`、`pnpm build` 通过。
- 非浏览器用例 132 个文件（全部 `prologue-*`、`agent-*`、`assistant-*`、`interaction-*`、MCP 与 Coding 步骤用例、`vendor-provenance`、`security-invariants-*` 中的非浏览器部分）一次全过；S-13 的 `prologue-memory-boundary` 在其中，在新包上再过一次。
- `pnpm test:security` 59/59，`pnpm test:contracts` 44/44（动作合同快照没有变化）。
- 浏览器用例交给全量，由统筹跑。
- `check-health-gates --base origin/main`、`boundary:check`、`verify-release-versions` 都过；vendored SDK 仍是 1 份，没有数字变化。

#668 起是 main 的依赖，同日换成 parked-run；已删除，记在 `packagesWithoutPatch`，按 `gitBlob` 取回。

## 上一份：mcp-schema-annotations（#650，2026-10-17 换掉）

上一份包 `prologue-sdk-0.0.0-rc.1-mcp-schema-annotations.tgz`（1,192,221 字节），SHA-256 `15f69f92c7e62dbe5a5d68ccfe3297b019ff21a6ec8018e222019c192b1681a5`。来源为上游 main `d2b3daa3de0744504b3098a17604f5f66019a29e`，即 [Prologue #36](https://github.com/molis-ai/prologue/pull/36) 的合并；无补丁、dirty 为 false，保留此前统一包能力。

MCP 校验副本识别 default 与合法一级 x-mcp-header 注解，原始 schema 仍用于漂移检查；实际派出前校验参数值，不填默认值、不实现新协议头映射、不放宽模型 schema。采用合同与 Molis 验证见[采用 spec §6.0m](../../specs/prologue-adoption/coordination-records.md#60m-mcp-参数注解与派出校验的统一-sdk2026-10-17)。

SDK 24 文件 299 项回归、类型与构建通过，13 个干净包消费者通过；实际 GitHub MCP 发现 46 个工具并读取 Issue #1，零写入与模型请求。合并归档独立构建与已测包字节一致。Molis 整体构建通过，58 个相关非浏览器文件完成验证；首次发现动作目录也拒绝该注解，采用同一动作 schema 副本整理后，相关三文件 29 项通过。包边界、merge-base 健康门禁、页面资源和版本核对通过；真实模型验收另行记录。#650 起是 main 的依赖，同日换成 app-wait-ends-step；已删除，记在 `packagesWithoutPatch`，按 `gitBlob` 取回。

## 上一份：app-tools-waits（2026-10-17）

上一份包 `prologue-sdk-0.0.0-rc.1-app-tools-waits.tgz`（1,191,251 字节），SHA-256 `3025a11ec219210a5e565ee2f81746c9597c15db43d920c574edcbf90f8ac229`。来源为上游 main `86be989137f05b3bb90ca883540c256baf58a227`，即 [Prologue #35](https://github.com/molis-ai/prologue/pull/35) 的合并；不加补丁、dirty 为 false，原有 #33 对象引用题与 #34 MCP refresh 保留。

本次新增：App-tools 可声明 board-wait，但只有绑定当前持有节点的顶层 Run 才能使用；仅允许 App 的只读外部检查器。命令、信封、节点和待答问题条件拒绝，不获得文件或 shell 能力。仍由现有任务图负责持久等待、授权复核、取消和单次接续。Molis 的角色与业务流程不在此换包里调整；采用合同见[采用 spec §6.0l](../../specs/prologue-adoption/coordination-records.md#60l-app-tools-只读外部等待的统一-sdk2026-10-17)。

验证：SDK 构建和完整类型检查通过；非浏览器回归 350 文件、3951 项通过，6 文件、21 项按既有条件跳过，无类型错误。新增 11 项等待用例包含重启、等待期间零模型请求、唯一接续、撤权与迟到结果拒绝；13 个干净安装消费者全部通过。本次未运行真实 Chrome 与真人桌面控制。干净合并归档与已测工作树独立构建得到相同 tgz 字节；重建步骤与工具版本见来源记录。Molis 构建和生产调用链验证仍在进行，真实模型验收不由 SDK 工程结果代替。

## 上一份：mcp-refresh（2026-10-17）

上一份包 `prologue-sdk-0.0.0-rc.1-mcp-refresh.tgz`（1,191,156 字节），SHA-256 `5d1a5fcdae587a9717c71e29d7a1aba58d990244b7210b0f4984e3d937e90021`。

- 来源是上游 main 的 `e69b71cf91fd34b737ce8744c65bfb14d54b2686`：[Prologue #34](https://github.com/molis-ai/prologue/pull/34) 的合并，当时的 main 头，树与评审过的 head `2ad21042` 相同。
- 从干净 `git archive` 构建，不加补丁、`dirty: false`。

比上一份多的只有 #34：

- `Runtime.refreshMcp({ ref, signal? })` 在 Runtime 已经连着的那条 MCP 会话上，重读服务声明的工具、资源与提示。
  - 不重连、不起新进程、不执行工具，也不把新工具接进正在跑的 Run。
  - 读全了、会话也还是这一条，才原子替换 registry 的快照；失败、取消、迟到的结果都保留上一份。
- 派出工具调用时，按 registry 当前的工具形状核，不再按传输刚连上时的列表。刷新以后，旧形状和已删除的工具在发出前就被拒。

Molis 现在没有调用 `refreshMcp`，统一连接管理的「检查连接」（ASC-12 / ASC-14）以后再接。Molis 的 MCP 连接（`horizontal/agent-host/src/adapters/prologue-mcp.ts`）照旧走 `connectMcp` 和 `adoptMcpTools`；派出时核对的形状，在不刷新时和连上时的列表是同一份。

验证（2026-10-17，`prologue-verify.sh`）：
- build dist、`tsc` 无错；
- 同一棵树上的 SDK 全量 356 个文件，3951 条通过、21 条跳过、0 条失败（未跑 `desktop-computer-use.live`，它会操作真实桌面）。其中有 `mcp-discovery-refresh.live`（REFRESH-01～03），和 `public-surface`（公开面快照没变，只是 Runtime 的 A 档多了 `refreshMcp`）；
- 这个包上 13 个消费者脚本全过；
- 同样的步骤打第二次，字节数与 SHA-256 相同。

重建命令与工具版本：来源记录（`.provenance.json`）随包删除，从 `447bec2e0^` 取回。

Molis 侧的验证（这一刀只换包，不写进采用 spec）：
- 在 main `5239a371` 上换包：`pnpm install --frozen-lockfile --offline`、`pnpm build` 通过，装上的 SDK 带 `refreshMcp`。
- 非浏览器用例 201 个文件：`affected-tests --wide` 里引用 agent-host 的全部 154 个用例中的非浏览器部分，加上全部 MCP、`prologue-*`、`agent-*`。199 个一次过。
  - `alchemist-mcp`、`cognia-mcp` 在满载批次里超了 120 秒；单独跑，在新包和干净基线（main `446c0521`，旧包）上都过，各 12～14 秒。
- 5 个浏览器用例（`agent-built-plugins-components`、`mcp-access-browser`、`alchemist-client-boundaries.e2e`、`alchemist-workbench.e2e`、`workbench-stop-feedback.e2e`）交给全量，由统筹跑。
- `pnpm test:security` 58/58，S-13 `prologue-memory-boundary` 在新包上再过一次；`pnpm test:contracts` 44/44。
- `check-health-gates --base origin/main`、`boundary:check`、`verify-release-versions` 都过；vendored SDK 仍是 1 份，没有数字变化。

## main 上的上一份：reference-kinds（#632，2026-10-17 换掉）

`prologue-sdk-0.0.0-rc.1-reference-kinds.tgz`（1,190,630 字节），SHA-256 `585909b1e7fc243828927ff229069445a9056ce2ffb65c17d13c57f6b9372c0c`。来源是上游 main 的 `c673238e340d253f7a794133d547b9f5c34b473b`（[Prologue #33](https://github.com/molis-ai/prologue/pull/33) 的合并，当时的 main 头；树与评审过的 head `a579bfea` 相同），从干净 `git archive` 构建，不加补丁、`dirty: false`。比上一份多的只有 #33：App 可以在 `config.tool.askUserReferenceKinds` 列出对象引用题能要的种类（每类 `kind` 和给人看的 `title`）。配了，`ask-user` 参数里 `refKinds` 的每一项是这几个种类名的 `enum`；模型写了名单外的种类，打开等待前就失败，工具结果说出 App 有哪几类。不配时与原来逐字相同。Molis 这一次只换包、不配名单，名单由交互线 T2 接上。

验证（2026-10-17，`prologue-verify.sh`）：
- build dist、`tsc` 无错；
- 同一棵树上的 SDK 全量 355 个文件，3949 条通过、21 条跳过、0 条失败（未跑 `desktop-computer-use.live`，它会操作真实桌面）；
- 这个包上 13 个消费者脚本全过；
- 同样的步骤打第二次，字节数与 SHA-256 相同。

重建命令与工具版本：来源记录（`.provenance.json`）随包删除，从 `5b9fdbf35^` 取回。Molis 侧的验证写在 [采用 spec](../../specs/prologue-adoption/spec.md) §6.0j。#632 起是 main 的依赖，同日换成 mcp-refresh；已删除，记在 `packagesWithoutPatch`，按 `gitBlob` 取回。

## main 上的上一份：parameter-branches（#615，2026-10-17 换掉）

`prologue-sdk-0.0.0-rc.1-parameter-branches.tgz`（1,189,325 字节），SHA-256 `c6f421292cfcdbadb1dd7db5e8a3175766d9515ae4d25205b732e318c434590f`。来源是上游 main 的 `4e8468ddb6eb8fd0ca48110adb77a316c7048332`（[Prologue #32](https://github.com/molis-ai/prologue/pull/32) 的合并，当时的 main 头；树与评审过的 head `acf7efdb` 相同），从干净 `git archive` 构建，不加补丁、`dirty: false`。比上一份多的是 [#31](https://github.com/molis-ai/prologue/pull/31) 和 #32：
- #31：会话可以给自己包里的工具参数加分支（`sessions.open` 的 `parameterBranches`）。每次组请求时现问，登记时那一份永远是其中一支，调用照旧按登记核。
- #32：`ask-user` 的数字题可以带 `unit`。只用来显示，答案仍是不带单位的数，存盘读回都带着。

验证（2026-10-16，`prologue-verify.sh`）：
- build dist、`tsc` 无错；
- 同一棵树上的 SDK 全量 355 个文件，3946 条通过、21 条跳过、0 条失败（未跑 `desktop-computer-use.live`，它会操作真实桌面）；
- 这个包上 13 个消费者脚本全过；
- 同样的步骤打第二次，字节数与 SHA-256 相同。

重建命令与工具版本：来源记录（`.provenance.json`）随包删除，从 `7bf9b7a1e^` 取回。Molis 侧的验证写在 [采用 spec](../../specs/prologue-adoption/spec.md) §6.0f。#615 起是 main 的依赖，2026-10-17 随 P4-C2 换成 reference-kinds；已删除，记在 `packagesWithoutPatch`，按 `gitBlob` 取回。

## main 上的上一份：find-tools-deferral（#599，2026-10-16 换掉）

`prologue-sdk-0.0.0-rc.1-find-tools-deferral.tgz`（1,187,709 字节），SHA-256 `29013b0cbeaa01e981376d9c5efb7424764b1e78280deb3f0a3bf39239711b0d`。来源是上游 main 的 `be78f726df55d76e7ab7bd5889d4eeb89b049173`（[Prologue #30](https://github.com/molis-ai/prologue/pull/30) 的合并，当时的 main 头；树与评审过的 head `97f9484f` 相同），从干净 `git archive` 构建，不加补丁、`dirty: false`。比上一份多的是 #29（只改文档）和 #30：一轮只要延后了工具，`find-tools` 就带着名册在请求里、调得动，不看这一轮的工具名单和 Character 点没点它；Tool 那道门、提前开跑和明文调用提升照同一个判据收它。一条都没延后时照旧摘掉。

验证（2026-10-16）：build dist、`tsc` 无错；同一棵树上的 SDK 全量 354 个文件，3938 条通过、21 条跳过、0 条失败（未跑 `desktop-computer-use.live`，它会操作真实桌面）；这个包上 13 个消费者脚本全过；同样的步骤打第二次，字节数与 SHA-256 相同。Molis 侧的验证写在 [采用 spec](../../specs/prologue-adoption/spec.md) §6.0e。#599 起是 main 的依赖，同日换成 parameter-branches；已删除，记在 `packagesWithoutPatch`，按 `gitBlob` 取回。

## main 上的上一份：found-tools（#581，2026-10-16 换掉）

`prologue-sdk-0.0.0-rc.1-found-tools.tgz`（1,186,918 字节），SHA-256 `cfed7ff4653289c67ee0dd2801e1b6d9a287d6c8873f477b4927e12dbf510705`。来源是上游 main 的 `e4afd1a718bd8a8629d52526b953bbe75149baa6`（[Prologue #28](https://github.com/molis-ai/prologue/pull/28) 的合并，当时的 main 头；树与评审过的 head `af7be966` 相同），从干净 `git archive` 构建，不加补丁、`dirty: false`。比上一份多的只有 #28：`find-tools` 交出过形状的工具，之后的请求照常声明（记成 Run 事件 `tools-found`，接着历史的下一跑照它接上）；只列了名字的延后工具，Model 那道门也照收；检查器可以说出参数形状（`ConditionCheckers.list()`、`CheckerDescriptor.params`），`board-wait` 的 `params` 照它写类型、登记时先按它核。

验证（2026-10-16）：build dist、`tsc` 无错；同一棵树上的 SDK 全量 354 个文件，3931 条通过、21 条跳过、0 条失败（未跑 `desktop-computer-use.live`，它会操作真实桌面）；这个包上 13 个消费者脚本全过。重建命令与工具版本：来源记录（`.provenance.json`）随包删除，从 `3870004d6^` 取回。Molis 侧的验证写在 [采用 spec](../../specs/prologue-adoption/spec.md) §6.0e。#581 起是 main 的依赖，同日换成 find-tools-deferral；已删除，记在 `packagesWithoutPatch`，按 `gitBlob` 取回。

## main 上的上一份：collaboration（#534，2026-10-16 换掉）

`prologue-sdk-0.0.0-rc.1-collaboration.tgz`（1,182,902 字节），SHA-256 `9f001edeec1d6832ab1ca2e6443398ab2ab376f9cb15fc92e6393fce0c35ca62`。来源是上游 main 的 `e51233699c1463e3c8f0a8b08658c5860c962769`（[Prologue #27](https://github.com/molis-ai/prologue/pull/27) 的合并，当时的 main 头），从干净 `git archive` 构建，不加补丁、`dirty: false`。过渡线到此结束：包里是上游 main 上的 P2a–P2k（任务图协作：输入引用、代次与尝试、运行绑定、门禁与派出、派出四步与 `admitDispatch`、重启恢复、受限通信、等待、接续、外部条件、按节点判冲突）、S4、窗口图、换模型的同步 beforeAccept 复查（#24）和撤销资源不逐块写墓碑（#27）。

验证（2026-10-15，`prologue-verify.sh`）：同一提交上的 SDK 全量 3924 条通过、0 条失败，13 个消费者脚本全过；Molis 侧见 [采用 spec](../../specs/prologue-adoption/spec.md) §6.0d。#534 起是 main 的依赖，2026-10-16 换成 found-tools；已删除，记在 `packagesWithoutPatch`，按 `gitBlob` 取回。

## main 上的上一份：interim-p1-cu-image-acceptance（#523，2026-10-15 换掉）

`prologue-sdk-0.0.0-rc.1-interim-p1-cu-image-acceptance.tgz`（1,123,719 字节），SHA-256 `317d097a1e44f84e501413283bdfa94c4b43ee4ac86a689957b9b83d2853597c`，来源 [Prologue #20](https://github.com/molis-ai/prologue/pull/20) 的 `4007a93c8901f090994bff8d847009982958bdef`：CU-image 过渡线（`08b84296` 加窗口图 `d8c96e29`、公开 API 快照修正 `b88b2422`）再加同步 beforeAccept 复查。该来源不在上游 main（同样的改动在 main 上是 #24）。#523 起是 main 的依赖，同日随 P3a 换掉；已删除，记在 `packagesWithoutPatch`，按 `gitBlob` 取回。

## main 上的上一份：computer-use（#471，2026-10-13 换掉）

`prologue-sdk-0.0.0-rc.1-computer-use.tgz`（1,074,186 字节），SHA-256 `0272431a46d0201dfc5aa4d12af648d8cc0f129a1eb1454a5123a8518826d282`，来源 `d4908c118f7899d44e3d1975806797a05f0094b9`（`c4b9fde3` 上的五个桌面 Computer Use 提交；打包时没有推到远端，2026-10-13 推送并随 PR #15 进上游 main）。#471 起是 main 的依赖，同时留在目录里的还有旧的 side-panel-memory 包与补丁（#408 已删，见下）。重建：`git archive d4908c118f7899d44e3d1975806797a05f0094b9`，其余步骤同上。已删除，记在 `packagesWithoutPatch`，按 `gitBlob` 取回。

## 更早的正式依赖：side-panel-memory（2026-09-30，平台侧栏的界面控制 + 平台记忆；2026-10-12 换掉）

`prologue-sdk-0.0.0-rc.1-side-panel-memory.tgz`（953,138 字节），SHA-256 `942de9c594d8fc0bbb81d3b36d766761427ff51c2c4cee33aab342033c85846c`。

已从本目录删除，包记在 `patch-history.json` 的 `patches`（`side-panel-memory.patch` 的 `package`，`gitBlob` `432e002a`）。下面保留它的来源与重建记录。

**来源**：上游 `molis-ai/prologue` 提交 `9fc3b17386419625a36359b74fb4789c17a3adc8` 的 `packages/sdk`，不加补丁。这个提交在上游 main 里：分支 `feat/molis-side-panel-surfaces-on-memory` 已经作为 PR #3 合入（2026-09-30），2026-10-08 核对时远端只有 `main` 和三个 pull 引用。在 assistant-intake 包的来源（`c63ea1a1`）之上叠两条线，合成一个包给侧栏与记忆两边共用：

- 平台记忆（记忆会话，`f80130ab`、`9773d59a`；上游 PR #2）：条目元数据与暂停、中日韩召回、固定注入的回执、按范围持久的候选；候选按 App 最终给出的出处与信息落定，或并入它更正的已有条目。
- 侧栏的界面控制（specs/archive/side-panel，`d7aba36b`、`3f8ffd15`、`e0a2f059`、`356ae236`、`9fc3b173`）：
  - 界面归属会话，另一会话的界面与观察一律拒绝；
  - App 模式在本会话挂了界面时放行 `surface-list/observe/act`，本轮工具名单和 Character 绑定两道检查用同一份名单；
  - 文字观察以 `<untrusted-page-content>` 交给模型；
  - `surface-act` 经闸门等人批准，等待的时间不算进观察的新鲜期；等完之后取 Runtime 时钟；
  - `effects.forget` 收回记住的批准；
  - 要输入的文字作为审查正文，批准的人看得见准确内容；
  - 还没打开网站的浏览器页面，scope 为 `about:blank`。

**重建**（2026-10-08 在 macOS arm64、Node 24.14.0、pnpm 11.9.0 上实际跑过：打出的包与仓库里的逐字节相同，953,138 字节，同一个 SHA-256；上游根 `package.json` 钉的也是这两个版本）：

```bash
git -C <prologue 克隆> archive 9fc3b17386419625a36359b74fb4789c17a3adc8 | tar -x -C <空目录>
cd <空目录>
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @prologue/sdk build
cd packages/sdk && pnpm pack --out /absolute/path/to/prologue-sdk-0.0.0-rc.1-side-panel-memory.tgz
shasum -a 256 /absolute/path/to/prologue-sdk-0.0.0-rc.1-side-panel-memory.tgz   # 与 .sha256 一致
```

早先的写法是检出 `af7375c7` 后 `git apply side-panel-memory.patch`（225,092 字节，SHA-256 `1f64a15ce9d5d90d0f4ace90211c147efdea189d225c9236fc138438e86c7c55`）：补丁只含 `packages/sdk`，应用后与 `9fc3b173` 的 `packages/sdk` 逐文件相同（2026-10-08、2026-10-12 复核），两条路得到同一个包。补丁本身已删（2026-10-12，用户确认），记录在 `patch-history.json`，按 `gitBlob` 取回。

**验证**：

- 在 `9fc3b173` 上，记忆的 memory-export / extract / persist / platform / project-scope 与界面的 app-mode-surfaces / ui-control / plugin-manifest / computer-use 测试全过；
- Molis 侧，换包后 `pnpm build`、`boundary:check`、`typecheck:all` 通过，tests/side-panel-* 通过；
- 真实模型（MiniMax-M3）跑通了侧栏浏览器的查看、确认、接手交还、上传与网站决定。

包的依赖与 assistant-intake 相同，没有新增。记忆线已改用本包，memory-platform.tgz 与 memory-platform.patch 已删除（经用户同意，2026-10-01），其源码是上游 main 里的 `9773d59a`（PR #2）。assistant-intake.tgz 换包后不再被依赖，用户 2026-09-30 决定删除，已删掉，它的 SHA-256 与来源记在 `patch-history.json` 的 `packagesWithoutPatch`。

## 已删除的历史补丁（2026-10-08）

26 份补丁（合计 2,791,897 字节）是历史包的重建材料。重建当前包用不着它们（当前包不加任何补丁），按决定从树里删掉；Git 历史不改写。记录在 [`patch-history.json`](patch-history.json)：

- `patches`：26 项，每项有 `bytes`、`sha256`、`gitBlob`（补丁在 Git 里的对象号）、`base`（基线提交）、`commit`（补丁重建出其树的上游提交，没有则为 `null`）、`sourceKind`、`source`、`summary`，以及它产出的包 `package`（文件名、字节数、SHA-256、`gitBlob`）；
- `packagesWithoutPatch`：41 个没有补丁的历史包（文件名、字节数、SHA-256、`gitBlob`、提交、说明），含本次换掉的 attachment-order、之前的 after-write-check-marker、after-write-check-key、after-write-check、parked-run、app-wait-ends-step、mcp-schema-annotations、app-tools-waits 与 mcp-refresh，以及 2026-10-12 换掉的 dirty 候选 a0-s1 和 adoption-receipts-fields、2026-10-13 换掉的 adoption-receipts-handling 与 main 上的 computer-use、2026-10-14 换掉的 interim-p1-cu，同日换掉的 interim-p1-cu-image，2026-10-15 换掉的 interim-p1-cu-image-acceptance，2026-10-16 换掉的 collaboration、found-tools 与 find-tools-deferral，2026-10-17 换掉的 parameter-branches 与 reference-kinds，以及随 #472 进入 main 历史的 molis-adoption、2026-11-12 换下的 memory-p0 第一版（记录名 `prologue-sdk-0.0.0-rc.1-memory-p0-107.tgz`）与第二版（main #2020 采用的同名包，1,428,464 字节，上游 #113 `770a2e27`）、final103-bridge，以及 2026-11-13 由官方 main 包换下的 window31、同日第 28 批由 `c764d970` 官方包换下的 `5cbf2601` 官方包（记录名 `prologue-sdk-0.0.0-rc.1-main-5cbf2601.tgz`）、2026-11-14 第 31 批换下的 `c764d970` 官方包（记录名 `prologue-sdk-0.0.0-rc.1-main-c764d970.tgz`），2026-11-15 由 `3825662d` 官方包换下的 `4a4d1d3c` 分支包（记录名 `prologue-sdk-0.0.0-rc.1-b31-4a4d1d3c.tgz`），同日第 32 批换下的 `3825662d` 官方包（记录名 `prologue-sdk-0.0.0-rc.1-main-3825662d.tgz`），与 2026-11-16 第 39 批换下的 `02a11ac5` 官方包（记录名 `prologue-sdk-0.0.0-rc.1-main-02a11ac5.tgz`）；换掉的 side-panel-memory 包记在 `patches` 里 `side-panel-memory.patch` 的 `package`；
- `upstream`：68 个 Prologue 提交的审计（2026-10-25 对当时的 main `f1753ec8fa2cbca45667e60e101b93702acc6640` 复核 42 个；2026-11-12/13 补入 `1cc80b05`、`4537a570`、主线合并提交 `1c0654b7`、写后检查身份修复 `5cbf2601`、测试补充 `bdf80c6f` 与第二版 memory-p0 的来源 `770a2e27`；第 28 批补入 `14e13911`（#117）与 `c764d970`（#119）；第 31 批补入 `7e2de40b`（#120）、`018947ae`、`4493a5eb`（#121）、`4a4d1d3c`、`188d9f6c`（#122）与第 31 批收口时的包来源 `3825662d16e04f8f1163bb840f2ce1eefc3d6d43`（#123）；第 32 批补入 `e0625b62`（#124）、`0a0dfdfa`（#125）与 `02a11ac5a566eab4afe15e5562240fdd11f5c9a4`（#126）；第 39 批再补入当时包来源 `e75820791e862c2605c2ff169720b6189ed9a109`（#127）；第 59 批补入 #128～#135 的八个官方合入来源；`checkedOn` 为 2026-11-17，`mainHead` 为 `64e5aaf444629aa597f028e63cf4090456830637`）：历史 `08b84296`、`923e5a40`、`4007a93c`、`ba75c9f8` 与分支构建 `4a4d1d3c` 五个过渡源不是 main 祖先，其余主线提交均为祖先；ba75 是本节说明的 base2c7 + final103 适配，不是 main 升级。更早 `21cdfbf8`、`d4a2f41b` 是 Molis 提交，不是 Prologue 提交。

怎么取回并核对：

```bash
# 任一补丁或包：按记录里的 gitBlob 取，再核对 SHA-256
git cat-file blob <gitBlob> > claims.patch
shasum -a 256 claims.patch   # 与该项的 sha256 一致
# 或按提交取：26 份补丁（含 side-panel-memory.patch）和带逐包验证记录的旧版 README 都在 e4bdeb12，
# 此后到删除它们的那次合并之前的每个提交里也都有
git show e4bdeb12:vendor/prologue-sdk/claims.patch > claims.patch
```

补丁里的 `sourceKind` 有三种：

- `upstream-commit`（8 份）：补丁施加到基线上得到的整棵树（`side-panel-memory.patch` 只含 `packages/sdk`，包内逐文件相同）与所写的上游提交相同（实测）。这几份可以从上游重新导出。
- `uncommitted-worktree`（17 份）：来源是未提交的工作树（`~/code/prologue-*`），这些工作树已不在，补丁没有自己的提交。它们的基线都是 `a7e785b8`，都能干净应用在基线上（2026-10-08 实测），新增的非空行绝大部分在 `af7375c7` 里（方案 §4.5 的逐行比对，标为推断）。
- `molis-repo`（1 份，`network-dispatch.patch`）：补丁只保存在 Molis 仓库里，包 `network-dispatch.tgz` 的 SHA-256 记在 `patches[].package`。

没有记录的东西：最早的 `prologue-sdk-0.0.0-rc.1.tgz` 没有对应的源码提交，不能当作任何一个提交的构建；其余本地中间包不是依赖，也没有作为分发物提交过。
