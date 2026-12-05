# #2613（头 5696aaff96）收口清单 · 统筹 12-04

收口评审与补核全文在 `p-2613-security-review-1204.md` 末尾「收口评审（5696aaff96）」「补核」两节。上一张清单的 A–F 都核过、没有退回项。以下一次改完、merge main（现在 DIRTY）、报一个头；原评审只复看本清单一、二两节，统筹对那个头起一轮整轮。

## 一、统筹裁定：四处维持 main 上的拒绝（按严的定，不问用户）

1. **`images.connections.save` 不放开**——撤回我 12-04 早些时候「作为放开项单列」的裁定。理由：之后用户定了第 108 条「只有本人在设置页亲手改地址，AI 和插件不能改」；评审另指出改地址后连接卡会请本人重连，卡片显示新地址却不说地址变过（`plugin-connection-need-http.ts:83`、`connection-need-card.ts:66,76,85`），本人照着输密钥就钉到新地址。没持有它点名许可的插件调用被拒、零写入，补用例；正文那节「放开项（单列）」删掉。
2. **Feed 的来源管理六个动作不放开**：`feed.sources.register / add_account / update / schedule / enabled / sync`。走得通的路（补核第 1 条）：没声明任何 feed 或连接器许可的插件 X 改本人已绑来源的范围（`source-service.ts:127-140`），再设成定时；平台时钟以 Feed 的身份去拉（`runtime-wake.ts:29-36`），用的是本人给 Feed 绑的账号。这是借 Feed 用本人账号，归用户第 70 条管。维持 main 的结果：调用方没持有这些动作点名的许可（`runtime-actions.ts:31-44`）就拒、零写入，各补一条断言拒绝本身的用例（至少 update 与 schedule）。
3. **`system.assistant.rules` 整组不放开**：`assistant.rules.list / add / remove`、`assistant.followups.list / remove`（`assistant-rule-actions.ts:22,95-98,112-116`）。它们读写的是本人层面、不分项目的个人助理规则与定时（含本人原话），项目里的插件够到它等于跨进个人空间（C-11：未勾选不可见）。插件本身调用一律拒，补用例。
4. **不点名任何许可的 Home 级动作不能因为 `permissions.every(...)` 对空数组恒真就算过了门**（`permission-host.ts:145`）。评审只扫到五组，请你从动作目录机械地列全：受众能到插件、登记在 Home 上、`permissions: []` 的全部动作，每个写一行「对插件本身返回或改动什么、按什么收窄（文件:行）」。只限调用方自己项目或纯元数据的，正文补列（已核实属于这类的：`observation.records.query / evidence.get / coverage.get`、`state_machines.list / get`、`actions.usages.read`、`computer.records.*`；`overview.read` 实际对插件仍拒，写一句）；超出调用方空间或本人层面的，按第 3 条维持拒绝。

做法你定，原则同上一张清单：不在宿主里新造动作名单，优先由动作的主人把真实作用域、真实效果或自己的核对写在动作定义或处理器里；做不到的写明是过渡、由 P3 哪一步收。**若哪一项按严的做会让现有自带插件用不了，列出插件名、动作名、文件:行回我——那是要问用户的。**

## 二、必须改

1. 完整测试 47446822861 红了一个文件，其余 59 片被连带取消、没跑到：`tests/home-judgment-plugin-caller.test.ts` 的 RAC-1014、RAC-1015（重试也红；断言文字「an entry the rule covers is judged as the plugin」）。先分清产品回归还是用例该跟着变，不为变绿改断言；修完本机把 Home 判断、Feed、Inbox、project-approvals、security-invariants-plugin-* 相关文件都跑一遍。
2. 正文「计费动作的翻转」如实写到哪一层：补核发现提供方的平台服务仍核调用方自己的声明（`plugin-runtime/src/image-generation.ts:43,62`、`model-service.ts:112`、`connections-service.ts:101`、`materials-service.ts:93`），没声明的插件调 `images.jobs.start` 这类动作可能在处理器里才被拒。抽两个动作实测，正文写成「动作这一层放开；处理器里的平台服务门到 P3 才收」，别让读的人以为今天就能花钱。
3. 正文补列的由拒变放（有依据，如实写）：同空间没声明 `feed:read` 的插件现在能读 Feed 条目，其中含从本人已绑账号拉回来的标题、摘要、正文（`feed.subject.read`、`feed.items.content`、`feed.search.entries`；依据矩阵 :263「同分区插件 B 的动作与产物 read ALLOW」）。我会如实告诉用户。
4. 正文 :116「别的项目里」的说法随第一节第 1 条一并删。

## 三、P3（`service:*` 方案，`p-line-service-capability-kind-proposal-1204.md`）的裁定

- 方案认可：能力串沿用原许可名、效果由宿主服务表一处定、`exec` / `external_send` / `destructive` 只认已存的长期允许（声明 + 安装同意）。
- 计费三行（13 `model:*`、14 `agent:run`、25 生成）：放开，依据矩阵 :264 原文点了名（平台服务含「模型／Agent」，清 `agent:run` 微权墙）；正文逐行列，我如实告诉用户。
- 21 `local-tools:read`：不放开，按 `local:` 一类「只认已存允许」处理——它读的是这台电脑上装了什么，不在任何空间里，:228 的同域默认盖不住。
- 11 `actions:delegate` 不并入，同意另议。
- 第一节第 2 条的来源管理、连接类（22、24）在 P3 里一起定终态：借别的插件的绑定去用本人账号，要么按最初调用的插件核，要么改来源配置本身要已存允许；出方案时写清。
- P3 一个 PR，叠在 #2613 合入后的 main 上；开工不用等我，做完一段再报。
