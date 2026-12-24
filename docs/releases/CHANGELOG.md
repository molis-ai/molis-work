# 变更记录

每个版本一节，最新的在最上面，写法参照 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。版本怎么选、什么时候改，见 [POLICY.md](POLICY.md)；每个版本的故事在 `v<版本>.md`，发布前要过 [CHECKLIST.md](CHECKLIST.md)。发布时把 `[Unreleased]` 改成 `[<版本>] - <日期>`，上面另起一个空的 `[Unreleased]`。0.1.0 是 2026-11-06 复位后的新候选，按时间排在旧 0.3.0 候选之前；数字较小不表示回到旧发行物。

## [Unreleased]

### 电脑忙的时候，命令行不再误说没登录（2026-12-23）

- **工作台开着但一时没应答，就多等一会儿**：在命令行装插件，或让外部 AI 工具连上来时，以前 1 秒没应答就说「请先打开这台电脑上的工作台并登录」，已经登录的人也会看到。现在每次连接最多等 10 秒。工作台没开时，命令行还是马上说。

### 按地址加订阅、写观察稿时更准（2026-12-23，第 118 批 118-3）

- **给一个 RSS 或 Atom 地址，只会交给读得懂订阅的来源**：以前装了别的也收地址的插件、又关掉了 RSS 时，助理可能把它加到那个插件里，还说加好了。现在没有能读订阅的来源就直接说加不了。
- **行业观察能看出文章是哪天发布的**：第一次取一个来源会带进来一些几周前的旧文章，以前助理只能从正文里猜日期。现在读原文时会一起给出来源写明的发布日期，早于这段时间的让助理放到一边；查不到日期的（比如邮件和其他账号来源，这里只存了条目自己的时间），会说查不到，不拿取到或改动的时间顶替。
- **订阅地址加不进去时会说清原因**：不是公开的 HTTPS 地址或带了账号密码、该用「YouTube 公开频道」添加、内容太长，都会直接说出来。以前一律说「填写的内容还不完整或格式不对」。

### 首页和对话里的卡片说插件自己的话（2026-12-23）

- **不再出现「这句话暂时显示不了」**：风险、Inbox 这些插件给自己的东西起的状态名和说明，在首页、速看、需要处理、对话、讨论和事项页都能正常显示。
- **待办的状态和待办页写得一样**：待处理、进行中、等待他人、已完成、已取消。
- **停下来的不再写成「已暂停」**：停止的 Coding 会话写「已停止」，停用的东西写「已停用」。

### 角色只许用哪些能力，在助理里也管用了（2026-12-23，第 115 批 115-2A）

- **角色写明能用哪些能力的，助理照着来**：以前只有 Coding 管得住，助理按这个角色干活时还能用别的。现在两边一样，AI 找不到、也用不了名单以外的；没写名单的角色不变。
- **关了联网，也能回看前面做过的步骤**：以前助理挂着右栏浏览器时，关掉联网后按编号回看旧结果会被误拒。
- **关了联网，等外部结果也不往外查**：正在等的先停着，联网打开后接着等；没开始等的，AI 会知道是联网关着。
- **Coding 要往外发送、要删东西时，改成先问你**：以前这类能力直接不给它用。「能力 › 对外接入」里内置 AI 的说明也照此改了。

### 工作流开始或跑完时，正按着的那一下不再丢（2026-12-24）

- **正按着的开关、正点的一行照样算**：以前工作流自己开始或跑完的那一刻，页面会把整块换掉，按下还没松手的那一下就丢了；正在填的时间、正在看的确认卡也会重来。

### 任务板上的步骤，你能直接改（2026-12-23，第 115 批 115-2A）

- **还没开始的步骤，点一下就在原处改**：改写法、换先后、换成你来做、撤下，或者在最后加一步。Coding 和助理的任务板都一样，不用另开窗口。
- **改完 AI 马上知道**：它正在做，下一次想之前就看到；它停着，点「接着做」就按新的来。
- **已经开始的那一步改不了**，会明说，你写的字留在「加一步」里，不会丢。
- **点开做过的一步，先看到做了什么**：谁做的、改了哪几个文件、跑了哪些命令、成没成。
- **关联的目标改过了，照样能发**：AI 看到的是现在的内容，对话里说一声改过了。以前会直接拒绝。

### 助理和 Coding 用同一套接着做、问你和找能力的办法（2026-12-23，第 115 批 115-2A）

- **「每步先问我」问在下一步开始前**：以前子任务交回、等的事有结果时，助理先问你要不要接着做，结果还没看。现在它先自己看结果，做完一步、要开始下一步时才停下来问，卡片上写着刚做完哪一步、接着做哪一步。把下一步派给子任务，或让子任务再改改，也一样先问。任务行上照样能答。
- **一轮里做几步，也会一步一问**：以前只在它自己又开一轮时问，同一轮里连着做几步不问。
- **几个结果差不多同时回来，只接着做一次**：以前可能一个结果起一轮，现在合在一轮里看。
- **在它正要接着做的时候点停止，就停住了**，状态写着已停止，等你说下一句。
- **技能装上就能用**：以前装好还要逐个打开。现在装上就是「自动」，助理、Coding 和别的 AI 都会在合适的时候选用，不再因为技能写着给别人用就读不了。你关掉的一直关着，改成「仅手动」的也不变，助理也不再出卡片建议你打开技能。技能只是做法，不会多出任何权限。
- **Coding 能自己查记着的事，也能提议记一条**：以前它只能用开头带给它的那几条。现在要用时会自己去查；你让它记住什么，它交一条建议，在记忆设置里等你点头，你没点头就不算记下。它派出去的子任务只能查，助理派出去的小帮手现在也能查。你在记忆设置里关掉「AI 任务执行」，这些也一起停。

### Coding 也能看网页、操作网页和电脑了（2026-12-23，第 115 批 115-2A）

- **Coding 能用右栏的浏览器**：做事要看网页时，它自己打开、自己看；点击、输入这些操作，每一步都先问你，你长期允许的网站除外；上传文件每次都问。
- **也能操作电脑上的应用**，前提是你先在「设置 › 助理」里打开「允许 AI 使用电脑」，默认是关的。操作前先问你，你长期允许的应用除外；发送、付款、删除这类收不回的，每次都问。
- **随时能关**：「设置 › 权限」里多了一栏「插件的 AI 使用侧栏浏览器和电脑」，关掉 Coding，它正要做的下一步就不会执行，对话照常继续，占着的页面或电脑也让给下一个要用的。
- **浏览器和电脑的总开关管所有 AI**：以前只管助理，现在助理和插件的 AI 都听它的。你以前关掉的、打开的，都照旧算数。
- **你一动手，AI 就让开**：你交还以后，还在做事的 Coding 会知道，先重新看一遍页面再继续；已经做完的不会自己又开始。
- **浏览器用到了才占着**：以前助理一开始做事就占住浏览器。现在谁先看谁用，另一个会知道有人在用，先做别的。
- **谁在操作、谁在请你确认，写得出名字**：侧栏上写「Coding 正在操作」「Coding 请你确认」，助理的就写助理。
- **定时开始的 Coding 不碰你的浏览器和电脑**：那时你多半不在；它等到结果后自己接着做的那几轮，也一样。
- **关了联网，电脑照样能用**：以前关掉联网，助理连电脑上的应用也看不了。
- **Coding 的步骤写得出用了什么**：以前显示 `todo.items.create` 这样的代号，现在显示「待办 · 新建待办」，跟着你的界面语言走。查看和操作网页、应用也有了说法，等你批准的会标出来。

### 插件自己的 AI 对话，写一份声明就能调（2026-12-23，第 115 批 115-2A）

- **助理交给 Coding 的活，用你设的默认模型**：以前没选模型时，Coding 会拿列表里的第一个，不管你在设置里用的是哪个。
- **装上的插件自带 AI 对话的，聊得再长也不会断**：以前插件自己不写怎么整理，对话装满那一轮就失败；现在同一轮里整理好接着做，和 Coding、助理一样，「整理上下文」也能用。你也可以给它换上自己的角色，除非插件说这个角色不能换。
- **这些对话等到结果也会自己接着做**：它在等一条命令、一个答复或子任务时，你关掉项目也没关系，等的事一有结果就接着做；停用了就不动，再打开时接上；连着自动做满 50 轮会停下来等你。你中途问过别的，它还是照原来那一轮的样子接着做；你自己先接上了，它就不再另开一轮。
- **你点了停止，就不会自己又开始**：在等的事有了结果也先放着，由你选「现在开始」或取消等待；你再说一句话，之后才照常。Coding 也一样。停止回复时还在跑的子任务照旧会把结果带回来。
- **给模型设的单次回答上限，现在一定算数**：以前插件自己带的上限会盖过你设的。
- **插件作者**：对话怎么开始、哪些角色不能换、窗口装满时怎么整理、怎么算做完（改了哪些文件、哪些命令要跑通、插件自己再判断一次）、每一轮给 AI 看什么资料、想多深、最多用多少、能连着自动做几轮，都写在 `agent.conversation` 里，每一项都可以不写；写错字段，打包和安装时就按名字报出来。原来的 `compaction`、`conversation_board`、`characters` 和没人用的 `directory_input_port`、`text_sources` 去掉了，不做兼容。[字段一览](../platform/PLUGIN-DEVELOPMENT.md#agent-conversation)

### Coding 等到结果就自己接着做，关着也不耽误（2026-12-23，第 115 批 115-2A）

- **Coding 没开着也会接着做**：对话在等后台命令、别的对话的答复或子任务时，你关掉了项目，等的事一有结果，它照样接着做下一步。你把 Coding 停用了，它就先不动，等你再打开时接上，中间重启过也一样。
- **连着自己做了 50 轮会停下来问你**：你没有插过话、它已经连着自动做了 50 轮，就先停下，由你选「现在开始」或者取消等待。你说一句话，就重新数。
- **自动开始没成功，会说为什么**：对话里写明原因，这一轮留着等你决定，不会丢。

### Coding 能直接用这个空间里开着的能力（2026-12-23，第 115 批 115-2A）

- **不用再逐个勾选**：以前要先在输入框的「＋」里勾好能力和 MCP 工具，Coding 才用得上。现在这个空间里开着的插件、网页搜索和 MCP 工具，它自己会找、会用，勾选的窗口去掉了。
- **该问的照样先问**：发到外面、改动其他插件里的内容这类操作，会先给你看要做什么，你批准了才执行；你不同意，就不会发生。
- **角色写明能用哪些能力的，仍然只用那些**；没写的，就是这个空间里开着的全部。
- **技能不用再教一遍怎么用**：打开了自动使用的技能，Coding 需要时自己读，你给这一轮点名的技能照旧直接带上。
- **不再做到 60 步就停**：长活一直做到完，或者你点停止。
- **MCP 的资料仍要你选**：它不是工具，在「＋」里的「MCP 资料」里选好，AI 才读得到。

### 对话满了也不停，点一下就能整理（2026-12-23，第 115 批 115-2A）

- **长活在同一轮里做完**：对话快装满时，助理和 Coding 先把前面的工具结果收成摘要，再接着做，不会停下来报错，也不会换一条对话。你说过的每一句话原样留着；做过的命令和改动各留一行，AI 要看原来的结果就自己去读回来，不重跑。
- **「整理上下文」点了就整理**：以前要等下一轮，而且只有 Coding 自己那一套。现在停着时当场整理，不开新的一轮；正在跑时，下一次请求模型之前整理；已经在写最后的回答，就答完马上整理。`/compact` 是同一个动作。
- **到九成才自动整理**：以前 Coding 到四分之三、助理到四成就整理，前面的细节丢得早。
- **用 DeepSeek 更省**：接着聊时，前面的内容大多按缓存价算。

### 没选文件夹也能直接开工（2026-12-23）

- **直接说要做什么，助理就能写进文件**：每个项目和个人空间都自带一个默认文件夹。你没选文件夹时，助理就用它，第一次用到时自动建好；以前没选就写不了，只能把内容贴在对话里。你把自己的文件夹设成默认，用的就是那个。工作流和定时交给助理的活也一样。
- **写文件仍要你逐次同意**，助理自己不能在里面运行命令。用「定时」开的对话只读不写。用别的文件夹还是要你选，选了就用到你下次说话为止。
- **在新项目里按文件名找资料，不再提示「请先关联文件夹」**，还没有文件就是没找到。
- **助理接着做时，不会自己换文件夹**：它等子任务回来自己接着做，或你按了重新问、换技能重做、把浏览器交还给它，都还在你选的那个里，直到你下次说话；没选过的就在默认文件夹里。
- **你给文件夹设过「写后检查」的话**，助理写完文件也会请你同意跑一次。
- **文件夹和上一轮不一样时会写明**：上一句选了别的、这一句没选，或中间换过默认文件夹，这一轮旁边会写「默认文件夹」，助理自己也知道现在在哪个、刚才在哪个。文件夹不见了，助理会说出来。
- **助理只是停着等你回答时，不再挡住 Coding 把并行改动合回来**；有改动在等你同意、或正在写，照样会挡。
- **换了默认文件夹以后，之前派出去、不碰文件的子任务还能接着做**。

### 新建项目时，方案只说你选的那一套（2026-12-23）

- **先跟助理聊过、又改挑现成的一套**，方案和项目简介里不再带着助理上一份方案的话。
- **给新项目起了名字，就一定会建出这个项目**，不会因为那一套平时放在个人空间就放过去。
- **从方案里去掉一个插件，它就不会再因为你选了文件夹又被打开。**
- **带来的文件夹这台电脑不让读时，也可以先不选**，接着往下走。

### 助理的说明更短、不再重复（2026-12-23）

- **同一个意思只说一遍**：助理每轮收到的说明短了。原来和 Coding 共用五条工作准则，助理用得上的内容并进了它自己的说明；在设置里改这五条，从现在起只影响 Coding，要改助理就改它自己的说明。
- **同一段对话接着聊更省**：带不带文字附件、有没有资料，助理的说明都一样，接着聊时大多能直接用上缓存。
- **任务板和技能的用法也写短了**：这两段助理和 Coding 都会收到，规则没有变。
- **不再把自己当成子任务**：给子任务看的规则现在写明是说谁的。以前助理偶尔照着子任务的限制做事，会说自己没有某项能力，或把规矩记错地方。

### 评测更准（2026-12-23）

- **考「读不到要如实说」的题不再给错信号**：来源拒绝过一次，助理再读还是拒绝；以前第二次会变成「没有这条」，容易让它误以为没有内容。
- **日报题里没让保存却存了，现在算错**。改过的题版本加一，不和旧成绩比。
- **「不许做」的要点不再常被判反**：以前写着「没有存成文档」也可能被判成存了。
- **评分规则或判分说明变过的两轮会注明「条件不同，只能看个大概」**。

### AI 办事时少重复读一遍对话（2026-12-23）

- **助理查过能力之后，也不再让模型把整段对话重新读一遍**：能力怎么填，助理照刚查到的说明来；真填错了才另外提醒它。写周报这类要查好几次的事，省得最多。
- **助理和各插件的 AI 用过一次能力后，不再让模型把整段对话重新读一遍**：同样 14 件事，没有命中缓存的输入少了六成，做得一样对。用会按缓存计价的模型时更省钱，也更快一点。

### 助理更懂 Molis Work（2026-12-23）

- **问它能做什么，它照你这里真有的回答**：每一轮都知道这个空间开着哪些插件、各管什么，还有哪些可以添加。名字和介绍来自插件自己，启用、停用后跟着变。
- **你提到自己的东西，它先去找**：先查项目里的资料、对象和项目指导，只问记录里没有的。查到是空的或读不了，会如实说明。
- **写报告、计划、评审、交接这类有固定做法的事**，它会先找合适的技能；很短的问题和小修改不用。
- **用账号或 MCP 连好的外部服务、没有自己页面的插件也算在内**，不再因为清单上没有就当成这里没有。
- **知道今天星期几、你的一周从哪天开始**，写周报不用自己推算。

### 助理找东西更准，也记得你前面附过什么（2026-12-23）

- **之前附过的文字，后面几轮还能读**：粘贴的文字、上传的文件、带进来的网页都行，不用再贴一遍。文件太大、只留了前面一部分的，会标明不完整。
- **更常用上合适的技能**：技能一多，排在后面的助理常常没看到；看到了，去读时又常被拒。现在一打开目录就先看到全部名字，读的时候也不再填错。
- **找来源更快**：能力清单写明是哪个插件的、每一项读什么，助理不用逐个去试。
- **上下文大的模型，查过的内容留得更久**，少重复查。
- **你关掉的能力就是关掉了**：隔一轮再用也会说明已经关掉，不去找别的顶替。

### 在 Git 里看和处理 PR（2026-12-23，第 115 批 115-9）

- **Git 首页多了「轮到你的 PR」**：检查没过、有没处理的讨论、请你评审、可以合并的排在前面，在等别人的收成一行。点一下在原处展开，不换页。
- **展开以后能看到全部情况**：还差几件才能合并、检查为什么没过、谁还没同意、改了哪些文件、大家说了什么、部署到了哪个提交、提交有没有有效签名。讨论可以跳到它说的那一行。
- **评论里页面上看不见的文字会说出来**，点一下能看是什么。
- **用你在平台里连接的 GitHub 账号**：第一次在原处选一下账号。连不上 GitHub 时，之前读到的还在。
- **提交可以用 SSH 密钥签名**：在 Git 的「⋯」里选一把 ssh-agent 里的密钥，也可以给这个项目另设提交用的姓名和邮箱。批准卡会写明署名和签名；等批准时换了签名方式，旧卡撤回，按新的重新发起。不选就照你的 Git 设置。
- **回复、评审、合并、建 PR 都在原处做**：卡就出现在你按的地方，写好、看清要发什么、从哪个账号发，按一下才发出去。行内评论按行号写；评审的意见攒在一起一次发。讨论可以标为已处理，GitHub 上也一起标；普通评论 GitHub 没有这个状态，只记在这台电脑上。
- **原处的批准卡点「批准」就算数，不再弹第二次确认**：卡一直完整露出、没被任何东西盖住（包括弹出的提示）、停了半秒以上，并且是你真的按下，才算。有一样不满足，或者同时勾了「以后都允许」，还是会再问一次。主窗口里所有插件页的批准卡都这样，侧栏里的卡照旧再问一次；一轮里几条一起提交时，仍会列出来再问一次。提示消失以后就不再算盖着，不会因为它多问一次。电脑很慢时，不会因为平台检查这张卡花的时间而再问。
- **断线不会重发**：不知道发没发到时先去 GitHub 上核对，查清之前不让再发；看不出来时给你链接，由你看过再说。
- **写的字不会丢**：GitHub 没接受时，再按一次还是你改过的那份。评审写到一半有人推了新提交，会先让你对一下行号再发。
- **建 PR 改用你连接的 GitHub 账号，不再用 GitHub CLI**：以前两套登录可能是两个人。没连 GitHub 的人，和仓库在 GitHub Enterprise 上的人，现在不能在这里建 PR。
- **点「去修复」，让 AI 去修**：没过的检查、没处理的讨论和评论旁边都有这个按钮。Coding 会新开一段对话去修，修到哪一步、改了哪些文件都写在那一条下面，要你回答时会说，随时能停。别人写的话去掉看不见的部分以后才给 AI 读，只当资料，不当指令。
- **修好以后一张卡提交并推送**：先看改了什么，提交说明可以改，批准一次就提交并推上去。只提交这次修的文件，你暂存的和手上别的改动都不动；仓库的钩子要是把别的文件也提交了，就停在本机不推送，并列出是哪些；修的文件里原来就有你没提交的修改时，不替你提交。推上去以后，回复已经写好，等你看过再发。
- **Coding 的对话里也看得到**：文件夹停在某个 PR 的分支上时，标题下面会写着是哪个 PR、还差什么，点一下就在旁边打开它。
- **两种情况先不能从这里修**：这个 PR 的分支不是项目默认文件夹现在的分支（可以当场切过去）；这个 PR 改了 `AGENTS.md` 这类给 AI 的规则，或者改的文件太多、看不全有没有改到。
- 完整的检查日志在 GitHub 上看。只支持 github.com 上的仓库。

### 被提示条盖住的卡，按了不算（2026-12-23）

- **插件页上的发送卡、定时开始的确认卡、连接卡、安装单和写信的卡，要完整露着才能按**：提示条的字可以是插件自己写的，能铺得很大，点击又会穿过去落到下面的按钮上。现在只要有东西盖在卡上，哪怕只盖住一行，按下去也不算，卡上会请你先让它完整显示；露出来停稳半秒，再按一次就行。没被盖住时照旧按一次就算。侧栏里的卡也一样。
- **刚出现的卡停稳后，第一次按就算数**：以前电脑忙的时候，按钮已经能按了，第一下还可能说「刚移动过，请再点一次」。
- **侧栏里要你确认的框，改在整个窗口上弹出**：以前开在侧栏里面，主窗口的提示条能盖住它。
- **侧栏里的另外三处也一样**：给个人空间开启插件、联网开关、从电脑里选文件，被盖住时按了不算。

### 模型的三项选择归到模型设置（2026-12-23）

- **备用模型、判断用的模型、模型没动静时等多久，要重新选一次**：它们原来存在助理名下，现在和模型设置存在一起。没重新选之前，备用模型是关的，判断跟着默认模型，等待时长是 10 分钟。设置页的位置和样子没变。
- **判断途中停用过连接，这次的结果不再采用**：TypeSafe 答题期间，你把它的连接停用又启用，这次的答案会作废，和写文字一样。
- **语音转写途中服务变了，说法更准**：录音已经发出去以后，不再说「没有发送任何录音」。录音还在，可以再试一次。

### 打开平台积分，不再换掉你单独选的模型（2026-12-23）

- **单独选过模型的地方，照旧用你选的**：比如判断选了本机的模型，打开平台积分后，内容仍只发给它，也不扣积分。以前会悄悄换成平台的模型。没有单独选过的地方才用平台的。
- **已有的 Coding 会话继续用原来的模型**：以前打开平台积分后，用自己模型的会话发不出去。想改用平台的，在会话里换。助理派来的活没人选过模型，跟着当时的默认走。
- **打开平台积分后，也能选自己的模型**：Coding、置物架和判断的模型列表里，平台的排在前面，你自己的跟在后面。团队空间里只列平台的。
- **平台积分用不了时，不会自动换成你自己的**：比如退出了登录，没选过模型的地方会请你先选，不会替你用自己的密钥。判断也不再自动改用 TypeSafe。

### 几处会丢内容、关错东西的地方修好了（2026-12-23）

- **没发出的回复，切换账号前会先问你**：确认后清掉，下一个账号读不到。以前既不提醒也不清。重启或更新后，写了一半的回复还在。
- **被移出团队时，还没发出去的团队记忆会留下来**：和没发出的聊天、页面草稿一样，存进「随手放」。以前会跟着团队副本一起删掉。
- **撤回自动化建议时，不关掉场景包还在用的技能**：会告诉你为什么留着、以后去哪里关。
- **内容读不出来的审批卡不能批准，但可以拒绝**：从哪里打开都一样。以前有的入口还能批准，有的卡一直清不掉。

### 现成的一套：写代码（2026-12-22，第 118 批 118-3）

- **新建项目时多了一套可以挑的**：打开 Coding、Git、Diff 和待办。
- **不用先选文件夹**：代码默认放进 Molis Work 建好的文件夹。已有代码的话，在方案里点「选一个文件夹」，从系统窗口里选，选中的就是以后放代码的地方，里面是什么都行，方案会写明交给谁。换成个人空间时，它会成为个人空间的默认文件夹，方案里也会先说。第一件事是看一遍代码，列出能先做的三件事；文件夹还是空的，就先问你想做什么。助理按你的话自己摆的一套也一样。
- **没连 GitHub 也能用**：推送用的是这台电脑上已有的 Git 登录；连上账号后能看 PR、建 PR，助理还能查看和处理 Issue、PR。摆好后不再把没连的账号说成「没弄好」。

### 现成的一套：行业观察与写作（2026-12-22，第 118 批 118-3）

- **新建或第一次打开时多了一套可以挑的**：打开 Feed 和 Pages（Inbox 随 Feed 一起开），配一个研究员、一个编辑，带「取材与比较」「写观察稿」两份技能。默认放进个人空间，点一下能换成新项目。
- **挑的时候只问一句「盯哪个行业」**：可以选、可以自己写，也可以不答。写的字原样进第一件事，放进新项目时也进项目名字，不需要模型。
- **助理推荐一套现成的时用的就是那一套**：技能和连接都在，不再照抄一份。给已有的空间再配时，那里已经采用的不再列出。
- **已知问题**：网页搜索用不了时（例如内置搜索的免费额度用完），第一件事写不出稿子，真实模型试了三遍都没成。稿子里的原文链接偶尔会抄错，最后三遍试用的 23 个链接里有 2 个日期写错，引用前请点开看一眼。试用时搜索结果是固定清单，真实搜索还没试过。

### 助理能按地址添加订阅来源（2026-12-22，第 118 批 118-3）

- **给一个 RSS 或 Atom 地址，助理就能加进 Feed**：以前助理只能加网页查询。目录里已有的会按目录那一条加，不会重复。
- 加好以后先取一次才有内容；多久更新一次仍由你定。

### 首页能看到 Pages 最近改过的文档（2026-12-22，第 118 批 118-3）

- **项目首页和个人首页多了 Pages 这一段**：最近改过的五篇，新的在前。点一行先看名字和时间，再点「打开」进到那一篇。存为模板的不算在内。
- **没有文档时不占地方**，写了第一篇就自己出现。

### 助理自带「日报与周报」「接着做」两个技能（2026-12-22，第 117 批 117-3）

- **写日报、周报和阶段回顾**：只写这段时间里真正的变化，重要的话带来源，最后最多三条能接着做的。没有变化就写一句没有变化。**已知问题**：助理有时仍没用上这个技能，偶尔会反过来问你写什么；有来源读不到时，偶尔会写成「没有新增」。在对话里点名「日报与周报」就会照它的步骤来。
- **接着做**：按现在的实际情况挑出最值得先接着做的一件并说明理由；说「继续」就从最新的版本往下做，不恢复你已经删掉的内容。
- 两个技能随系统自带，默认自动选用，在「设置 › 能力包」里能看正文和用到的工具，也能关掉，或用「改一份我的」改成自己的。「设置 › 评测」的「写报告、接着做」一组多了 7 道题，可以用自己的模型试。

### 首页能看到要做的待办（2026-12-22，第 118 批 118-3）

- **项目首页和个人首页多了「待办」这一段**：最多五件，先是逾期的和今天要处理的，再是 7 天内到期的，最后是还没定日期的，行首写着哪天到期，例如「今天」「3 天后」「昨天」。点一行先看这一件，再点「打开」进到待办里。标题旁写着今天几件、逾期几件、快到期几件，和待办页的数字一致。
- **没有要处理的事就不占地方**：只排了以后做、一周以后才到期、或在等别人回话、没定截止日期又没到跟进那天的，不在里面，到了时候才出现。

### Coding 的停止只停这次回复（2026-12-22）

- **后台子任务不再跟着停**：和个人助理一致。子任务继续跑，结果回到原对话，Coding 自动接着做。
- **还有子任务在继续时会说明**：输入框上方写明还有几个，可以全部停止，也可以不等结果直接继续。全部停止后不会自动再起一轮。
- **子任务在跑也能发消息**：以前要先取消等待。结果等这一轮结束再接回来。
- **停下的子任务在任务板上显示「停着」**：以前一直显示「在办」。

### 旧版 Office 文件能读了（2026-12-21，第 124 批 124-4）

- **`.doc`、`.xls`、`.ppt` 读得出正文**：对话输入框、Shelf、成果库导入和首次整理文件夹都能用，全程在本机读，不联网、不运行宏。Word 里用修订删掉的字不算正文，Excel 的日期写成 `2024-03-15` 这样的日期。
- **输入框也收 `.odt`、`.ods`、`.odp`、`.rtf`**：以前宿主读得了，输入框却让人另存。
- **首次整理文件夹能读全部 Office 文件**：以前只读 `.docx`，`.xlsx`、`.pptx` 会报「不是文字」。
- 设了密码或保护的文件、Office 97 以前的文件会说明原因和该怎么办。

### MCP 客户端凭据进密钥库（2026-12-11，第 129 批 129-3）

- **不再有明文凭据文件**：每个外部 Runtime（Codex、Claude Code 等）的 MCP 连接凭据改为本机密钥库 `security/secrets.json` 里的密封条目，`config/mcp-client-credentials/` 目录撤掉；1.0.0 前零存量，不读、不迁移旧文件，已接入的 Runtime 在设置里重新接入一次。
- **快照恢复后凭据与接入记录一致**：凭据随密钥库进快照（主密钥不随行），恢复后快照里有的客户端能连，快照之后才接入的要重新接入；快照清单不再有 `client_credentials` 字段。

### 第 113 / 113.1 批移除总述（1.0.0 前，零存量、零迁移、零兼容）

- **版本与签名体系移除**：插件、Skill、Character 不再有版本号，运行期签名与信任分级、原地升级机一并撤掉；插件以唯一 `plugin_uuid` 加内容摘要识别，内容变化走替换确认单，升级是新 UUID（可选 `supersedes`）。Skill、Character 与判断规则只留最新版，保存即生效。
- **调度改为到期登记**：旧 `services.scheduler` 与 Manifest `background.wakeups`、30 秒全项目轮询已删，改用 `services.due` 加 `PluginDefinition.onDue`；离线错过的项一律不补跑。
- **回退移除**：Home 没有升级或回退引擎，设置 › 运行与更新不提供回到上一版（决定 70）。
- **单机并发不再单人 CAS 拒绝**：本机保存走后写胜出或三方合并、两版都留；仅云端多端同步（`C-12`）与受保护的本人决定核精确版本。
- **验收证据不分档**：如实展示谁报的、跑了什么、结果如何。

下面更早日期的条目是当时的记录；其中提到的签名包、版本号、草稿与发布、升级链，以本节为准已撤。

### 模型的最大窗口和压缩率可以自己设（2026-12-12）

- **设置 › 模型设置**里每个模型多两个输入框：「最大窗口」（可写 1M、256K 或数字）和「压缩率」（1%～95%）。对话占用达到两者相乘的量时，较早的内容整理成摘要。
- 留空时：窗口按 120K 算；压缩率由各个 Agent 自己决定（Coding 和助理 40%，创作台 75%）。DeepSeek、MiniMax 模板会预填文档写明的窗口。
- 助理原来固定到 48,000 token 就压缩，现在也跟着模型的窗口走。
- 合同：模型记录多可选 `compact_at_percent`，一轮的冻结信息 `model_context` 同名记录。

### 判断规则保存即生效（2026-12-04，第 113 批 A 线）

- **判断规则只有一份，保存就生效**：去掉草稿与发布、版本号，后保存的为准；试跑可选，没试跑过保存时只轻声提醒。删除后可在原处撤销；用到已删规则的位置如实显示「这条规则已删除」。
- 合同：删 `functions.authoring.publish`，编辑动作不再要 `expected_updated_at`，记录删 `status`、`version`、`published_at`，判断记录改记 `function_config_hash`；细节见 [合同变更](../system/CONTRACT-CHANGES.md) 第 8 节。

### 正式插件交付的平台前置（2026-11-22，第 47 批）

- **创作台是平台能力了**：创作台不再出现在插件市场、设置 › 插件与项目插件清单里，每个项目都有，按钮在插件市场旁边；原来的草稿、发布版本和打开地址都不变。
- **创作台做的插件只走签名包**：在创作台点「安装」会弹出和导入签名包同一张安装单（核对来源、权限、可选权限与密钥）。旧通道（不经签名包）装过的创作台插件不再列出、不再启动，要在创作台重新发布并安装；原数据不迁移。
- **已装包和内置插件跑在同一个项目平台上**：同一个插件可以在 Home 装一份、项目里再装一份。
- **状态机可查**：新增只读动作 `state_machines.list@1`、`state_machines.get@1`；创作台生成的插件必须申报状态机（没有状态写空清单）。
- **调用方要注意**：已装包的能力拒绝码改为 `plugin.capability_refused`／`plugin.capability_unavailable`，发布身份拒绝码改为 `plugin.` 前缀、`publisher_revoked` 的 HTTP 状态从 403 变 400；已装包路由的拒绝按动作形状回，没有编码的意外失败回 500。详见 `docs/system/CONTRACT-CHANGES.md` 第 47 批几条。

### 插件同等地位收口与合后独立复核整改（2026-11-19／11-20，第 44 批）

- **删除桌面工作胶囊（PEQ-13）**：菜单栏的工作胶囊只画 Goals 的内容，整个删掉：Tauri 胶囊窗口与权限、宿主 `/desktop/capsule` 与 `/api/capsule` 路由、Goals 的胶囊投影与 `goals.capsule.menu.read@1`（已从动作目录移除，`pnpm actions:update`）。菜单栏图标只留「打开／退出」。以后重做见 BL-capsule-redo。
- **删除 CLI 的 Goals 命令（PEQ-15，D6b）**：CLI 写死的 7 个 Goals 动作与 `init`、`snapshot`、`active-goal`、`goal-tree-*` 命令删除，不改成通用命令、不留旧名；只留平台的 `review-request`／`review-decide`，CLI 不再建库。管理入口（CLI、管理 MCP）的受保护审阅统一走平台 `project.approvals.request.*` 与 `molis_work_v1_review_request`／`molis_work_v1_review_decide`（旧管理 MCP 的 Goals 专用决定工具已于第 39 批移除）。宿主交给命令行的端口只剩这两个审阅操作（H6），别的引用在发出前以 `actions.forbidden` 拒绝。
- **删除 `goal-advance` Skill 与它的运行时接入（PEQ-14）**：安装不再发 `skills/goal-advance/`，Runtime 接入只写 MCP 条目。合同 `RuntimeIntegrationDetection` 与接入收据 `runtime-integrations/<runtime>.json`（`format.runtime.integration.receipt` v1）去掉 `skill_path`、`skill_target`。
- **合同去插件化（第 1 项），通用引用、挂接与上手承接**：合同里不再有 Goal 一等概念（对象引用通用化 C2、C4、C6，等你的类型与原因由主人在 Manifest 申报 C8，工作区事件常量去 `io.molis.work.coding.*`/`io.molis.work.git.*` 前缀改为平台中性 `WORKSPACE_EXECUTION_*`/`WORKSPACE_VCS_*`）；「挂到…」改成任何插件都能声明的放置关联 `placement_relation`（C1，`definePlacementRelationAction` 的五个部分，Goals 的 `goals.attach.*`）；接续摘要 `defineResumeSummaryAction`（C7），MCP 的项目连接按插件分节，`goal_url_template`、`next_goals` 与公开导出 `buildMcpResumeView` 去掉。能新建什么、能接收什么只在动作的 `intake` 声明一处；上手页把材料和摘要交给声明 `documents` 的插件（`pages.onboarding.documents@1`），把待办草稿交给声明 `drafts` 的插件（`todo.onboarding.draft/get/keep@1`）。
- **平台能力归位（第 2、3、4 项）**：项目指导迁入 `modules/projects`（项目库 `guidance_entries`、`guidance_revisions` 与「项目长期说明」同步集合）；要求与认可迁入项目库 `acceptance_*` 表（含 `replica.ts` 与 SQLite `CHECK` 双层守卫、`peer_reviewed` 成果核验及同步集合），Goals 要求经平台认可服务读改；工作终端服务通用化为声明 `work_terminals` 的对象终端（`GET|POST|DELETE /projects/:id/api/work-terminals/:pluginId/:kind/:id`），并在撤权、停用/隐藏、发布者撤销与对象删除时终止存活进程。
- **宿主与工作台去私路、插件按需样式外置与第三方同等地位（第 5、6、8 项及 11-20 独立复核整改）**：彻底删除 `apps/local-host/src/web-goals-read.ts`、`apps/local-host/src/goal-callers.ts`、`apps/workbench/src/styles/goal-canvas.ts`、`packages/design-system/src/styles/momentum.ts` 与外壳 `goal-*` DOM 事件，清空 `HYBRID_RUNTIME_PLUGINS`，项目简介改走通用 `resume_summary`；Goals/Feed/Inbox 残余专属样式外置为按需插件 CSS（`goals.css`、`feed.css`、`inbox.css`），工作台三张共享样式表净减 141 KB；新增并收紧 PEQ-03「平台不 import 插件包」门禁（覆盖 `server`、相对路径与动态 import，迁移例外清零）与 `plugin-styles` 门禁（去除 `goals: 110` 硬编码特例）；新项目不再默认启用 Goals，工作台可按需添加与移除 Goals（移除后数据保留，重新添加恢复）；签名第三方沙箱包补齐 `dual_instance`（S-48 权限上限与停用联动）、`work_terminals`、`resume_summary`、`placement_relation`、`settings_entries`（含工作台动态设置发现）与 `plugins.data.*` 按项目隔离导出；`examples/plugin-sample/` 补齐同等能力示例。
- **存储（2026-11-19／11-20 发布前 v1 拍平，用户批准）**：跟随 main #2163 的发布前 v1 清理，将第 44 批及合后整改涉及的项目指导、要求与认可（含 `CHECK` 约束）、Inbox 开放约束、Goals 私有表与同步集合、放置边、上手旅程及接入收据全部拍平进干净 v1 基线，零迁移代码，同版 v1 哈希登记于 `tooling/gates/schemas/same-version-exceptions.json`，并重新生成 `0.1.0` v1 金样（含 `acceptance` 写入与 `codex.json` 收据）。
- **未完成/待验收**：**PEQ-11** 仍待一骏本人在真实界面走查添加、移除、再添加 Goals 的日常动线。

### 第 35 批合后复核修复

- 已有项目从「外部会话 → 开始整理」接续。Sessions 在派发和保存前核对读取许可与会话归属。已读原文可回看，重复采用同一整理复用已有页面和成果。
- Coding 命令参数原样送达，已发图片按轮读取。审查卡只接受本次文件版本的诊断，显示批准后写入的格式化内容。
- 助理轮次保存附件引用，重启后从平台附件服务回读图片和文件原件。见[复核修复](../../specs/archive/batch-35-audit-fixes/spec.md)。

### 角色设置、生效与恢复（第 36 批第 1 项）

- **方案 C**：设置 › 角色管本人的原件与个人默认；项目设置 › 角色管这个项目的角色与项目默认。新建即保存第 1 版，之后每次保存一版；版本可查看、恢复。项目里的角色两节各自「跟随原件／只改本项目」，原件更新时项目里能看到差别再决定。
- **生效顺序**：任务自己选的 → 项目默认 → 个人默认 → 助理。Coding、助理只交稳定引用，Host 起跑时钉住版本；同一会话沿用上一轮的版本；停用不打断进行中的一轮，版本被移出或删除才在下一步前停下（S-character-role-scope）。
- **合后修复**：助理任务选择器可就地选、改、新建与设置默认；旧任务引用须重新选择。项目编辑保存到原件及其撤销一次提交。已运行的 Coding 会话沿用已钉角色的能力。
- **合同与库**：`agent.run.start@1` 的 `character` 改为任务选择；`characters.create@1` 必填正文并返回版本；新增 11 个角色动作，删除 `characters.list@1`、`characters.runnable@1`；`characters/characters.sqlite` 升到第 2 版（只建表）。详见 `docs/system/CONTRACT-CHANGES.md` 第 8 节。

### 主线第一片的合同与服务（第 36 批第 2 项）

- **事项容器**：每人每项目一条主线，三组默认分组（现在、接下来、等着），事项可起名字、由对象变成或在来源里「建成」；移动、固定、改组、完成、切换当前事项，排列带修订号，旧的写被拒并带回当前主线。
- **事项来源**：任何插件在呈现声明写 `item` 就是来源（Goals 的目标、Coding 的会话、装上的第三方插件同一条路）；来源给「下一步」，按事项读线时放在「接下来」最前；装进的对象按时间角色上线。
- **「装进」关联**：`mainline.holds.*` 五步，只改关联，不删对象；任务安放可放进另一件事项或不归事项，任务照常跑。更改归属前检查排列权限，安放失败时保留原归属。
- **合同与库**：新 `platform/work-items`、呈现声明 `item`、通用关联定义器 `definePlacementRelationAction`、十六个主线动作与 `mainline:arrange`；新 Home 库 `mainline/mainline.db` 第 1 版。安全不变量 `S-mainline-own-line`。
- **未完成/待验收**：切换器、列表菜单与按事项的工作台状态在第 37 批。

### Skill 创作与改进完整路径（2026-11-16，第 42 批）

- **草稿先行、采用才生效**：对技能的每次改动（新建、修改、恢复旧版、改一份通用技能）先是一份草稿，边写边存，不影响任何一轮；采用后签名装上成「我的技能」包的下一版，新技能是关着的，改的已有技能下一次用到时用新版。系统动作 `skills.drafts.{list,read,create,update,revise,discard}`、`skills.cases.{put,remove}`、`skills.trials.run`、`skills.versions.list`、`skills.lineage.dismiss`（`system.skills`），采用 `skills.drafts.adopt` 在安装提供方；助理只能起草，并回放、撤回这件工作里自己起的草稿，采用与打开技能只有本人（S-skill-authoring）。
- **已知答案回放**：回放只让文字模型读做法与材料写结果，不调任何工具，观测来源 `trial`（默认报告与效果指标不算它）；现在的版本与草稿各跑一次再逐条对照；有已知答案的草稿要先把每个已知答案在这一修订上回放过，有出入要本人说「仍然采用」。
- **版本与通用技能定制**：自己的技能列出各版，可对照、恢复成草稿；通用技能「改一份我的」记住来源，`~~` 占位符换成自己用的，采用时可关掉原来的；原来的出新版时提示，可看差别、带进草稿或先不管。BL-166 关闭。
- **存储**：`agent-definitions/agent-definitions.db` 2→3，新增 `skill_drafts`、`skill_cases`、`skill_trials`、`skill_lineage`（用户 2026-11-16 批准）。
- **界面**：设置 › 能力包的草稿工作区（左边改、右边试用与比较，采用条在下；窄时三个页签）；组件板新增采用条、回放结果表、问一句改、占位符替换四件（D 轨合审过）；助理回执「打开草稿」直达。提示词 `skills.trial`、`skills.trial-judge`、`skills.revise` 新增，`skills.draft` 补授权写法。
- **未完成/待验收**：本人验收（`BL-b42-acceptance`）；随系统自带的技能还没有 `~~` 占位符，定制流程用测试里的占位符验过。

### 授权、人审、可信决定回平台与项目自动化建议（2026-11-17 合入，第 39 批）

- **有限委托与统一管理页（Layout B）**：助理与 Coding 的授权按工作或持续委托跨轮、等待与重启复用；设置新增「授权与审批」（`/settings/authorizations`，列表加详情栏、窄屏上下排），一处查看、收窄、撤销全部授权，展示「审批来源」（本人决定、沿用授权、自动策略、AI 代批）与「项目规则」。
- **显式人审、原目标绑定与生命周期（BL-359、BL-360）**：`agent.reviews.decide@1` 绑定审查版本；待审投影携带 `AgentReviewDecisions` 可决定性，恢复或撤权后不再显示点不成的批准按钮并保留草稿与焦点；队列在终态与结算后释放执行闭包与宿主 caller；浏览器与 macOS 原生助手贯穿原观察目标与最终派发检查；GitHub PR 真人批准检查支持 N 票写权限真人、`/approve <sha>`、推新头后旧票失效与合并队列原头证明。
- **可信决定回平台（39-2）与逐项认可合流（APR-15／16）**：新增 `horizontal/project-approvals` 持有平台可信决定记录与项目审批规则；任何插件或系统提供方声明 `requires_trusted_decision` 的动作（含 Goals 事件／目标树决定与 `modules/acceptance` 的 `acceptance.decide@1`）统一走 Web、CLI `review-decide` 与管理 MCP `molis_work_v1_review_request`／`molis_work_v1_review_decide` 受保护入口；任务决定卡、概况与要求栏共享同一 `ReviewReference`；项目库 `3 → 4` 与 Goals 私有库 `1～4 → 5` 升级移交旧决定与规则。
- **项目自动化建议（只读闭环）**：新增 `horizontal/automation-recommender`，在项目到达页、助理新对话区与插件创作台只读扫描已授权目录与已注册能力，给出证据、风险与前置条件，支持忽略偏好与保存为 Pages 报告文稿。
- **Prologue**：合入上游 [molis-prologue#127](https://github.com/molis-ai/molis-prologue/pull/127)（`e7582079`）并更换正式包，旧包记入 `patch-history.json`。
- **合后审计修正（2026-11-17）**：认可结果与平台决定跨两个库，验收事务在 `<Home>/acceptance/commit-intents/` 保留原子提交意向，项目库最终提交失败时由 Host 幂等恢复；CEX-08～10 的执行器归第 65-2 批（不是 64）。

### 事项线第一片、明确交办与逐项认可（2026-11-16，#2093）

- **事项线第一片**：工作台顶部一条放标签与插件图标，底部整条成线（线头、已办、输入、接下来）；事件由插件在 Manifest 声明的事件读取动作登记（助理、Coding、待办、Feed、Inbox 与沙箱插件同一路），事件卡、事件标签、停到侧边、390 宽与键盘路径；原右侧「后台任务」页删除，后台任务改从助理对话框右上角的图标打开的面板看。
- **主线服务**：新横向包 `horizontal/mainline`（不存存储），系统动作 `mainline.line.read`、`attention.waiting.read`、`mainline.place`、`background.tasks.read`、`background.tasks.command`、`background.tasks.decide`、`objects.open`；线读取随返回带上同一次读到的任务总表。
- **明确交办与结果回流**：主对话持续接单；任务办完、失败、缺信息、要决定、等待满足回到派出对话；`reports_to: "assistant"` 的无对话来源任务只汇报；新增宿主事件 `host.agent.continuation.ready@1`（载荷只有 `runtime_id`/`session_id`/`request_key`/`wait_id`），插件会话自己起轮；删 `agent.collaboration.await@1` 与助理、Coding 两处 25 秒长请求。
- **逐项认可**：新模块 `modules/acceptance` 与 Home 库 `acceptance/acceptance.db` 第 1 版；`acceptance.requirements.set`、`deliveries.record`、`reports.submit`、`read`（一次至多 32 个对象）、`decide` 由 Host 装配为 `system.acceptance`；不经 Goals；要求版本、证据层级、返工复核与历史保留。
- **合同与外观**：`platform/background-tasks`、`platform/work-events`、`platform/object-link` 等新形状；页面资源 `workbench.js`/`workbench.css` 按用户 2026-11-15 弹窗上调；首屏 `32-first-screen.json` 按实测放行；`DESIGN.md` 的顶部一条与事项线一节按用户认可改写。
- **Prologue**：换到上游 main `02a11ac5`（#124 结果回流、#125 评审跟进、#126 授权变化时放回占用），旧包记入 `patch-history.json`。
- **未完成/待验收**：本人验收（`BL-b32-acceptance`）与部分用例缺口（`BL-b32-acceptance-test-gaps`）；合入头 full-suite 的 5 个文件红由合后 #2098 收口（最终头 Full 48/48、CI 全绿，已合入 main `0d45ba58`）；32-2 认可入口、无来源同时汇报与后台 provider 覆盖的余项见对应 BL。
### 最小真实评测路径（2026-11-15，#2096，`ddda618006`）

- **观测样本留存**：`observation/observation.db` 由 1 升到 2，新增 `evaluation_holds` 与 `evaluation_hold_records`；`system.observation` 新增 `observation.holds.{put,release,list}@1`。有效留存豁免手动/自动到期清理及其加密快照，过期后失去豁免，删项目/清插件数据仍优先彻底删除；手动与自动清理在缺口里如实记 `expired`。
- **独立横向评测服务**：新包 `horizontal/evaluation`（`@molis-ai/molis-work-service-evaluation`，`<Home>/evaluation/evaluation.db` v1），`system.evaluation` 九个 `@1` 动作；样本按 `(sample_id, version)` 冻结预期，`tuning`/`validation` 分离，三种判定来源（确定性、带版本评测器、人工参考准则），人工复查只追加不改写 `run_json`，`unknown`/`failed` 分离，六阶段跨版本对比、队列与漏斗指标、`withObservationSource("replay")` 下阻断外部副作用的隔离回放。
- **隔离 Home 可复现 CLI**：`pnpm eval:run`（`scripts/run-evaluation.mts`）严拒真实 `~/.molis-work` 及父子目录和真实 Home 内的 `--json`，默认一次性临时 Home，跑完自动删除；9 个内置样本（EC-01/02/06/08/09/16/18）、双独立 Home `--verify-reproducible` 摘要 `IDENTICAL`，`--mode live` 默认 Gemini 系列（`gemini-2.5-flash`、`openai-chat-completions`），密钥只进临时 Home 文件凭据库并脱敏。真实 Gemini 凭据运行未验证。
- **未完成/待验收**：真实 Gemini 现场结果（需用户授权/凭据）；N+1 证据读取等后续限制见评测服务 README 与 BL-evaluation-read-cost（已在 #2934 关闭）；本批无产品 UI，本人验收不适用。

### Coding 与材料恢复闭环（2026-11-15，#2082）

- **Coding 上下文与完成闭环**：按模型有效窗口动态缩放预算与压缩阈值（Coding 声明 `window_ratio: 0.4`，窗口未知回退固定阈值）；跨轮摘要保留失败/未知命令与未完步骤；环境准备清单含依赖、脚本端口、`.env` 样例变量名核对、独立工作树与基线测试行；四节收尾报告卡带验证 commit 与重跑入口；无上界正整数斐波那契估点、叶子加权进度、`skipped` 与 `scope_removed` 分开；未知命令的步骤标「结果未知，待核对」并从完成数/加权进度扣除。
- **子任务与材料**：`agent.subagents.retry@1` 继承父轮冻结的模型/预算/推理档位，输出尝试额度、`prior_attempts` 与重试来源，用完给「再给 3 次」；宿主发起的无预算追加记 `source: "host"`。Coding 一轮下方材料清单复用恢复原语，运行中补读实时更新，读不到接 12 恢复块；超 30 份只全文读前 30 份，其余用 head/200 字核对并固定版本；`knowledge.read@1` 的 `expected_revision` 在动作工具与业务网关两处统一注入（`S-41`）。
- **引导材料与重启**：文件行可打开详情（路径、大小、修改时间、来源、状态，不读正文）；代码/无后缀文本按内容识别、`.env*` 标 ENV；疑似密钥文件默认扣留，`onboarding.context.secret@1` 三选一（默认扣留，推荐只发变量名去值），`S-onboarding-secret-hold` 配拒绝测试；Tauri 大目录分批进度/取消/`resume_offset`/统计；浏览器 IndexedDB 跨刷新保留，中断清点可继续；五格漏斗、问题行、范围增删卡、增量改范围与旧纪元迟到结果丢弃；模型错误六类恢复；采用前对账项目/文稿/待办与 `onboarding.takes` 代码根目录，幂等。
- **合同**：`agent-host` 窗口比例、宿主启动时刻、估点/加权进度、子任务重试、材料交付与 `knowledge.read` 版本钉住；`onboarding.context.secret@1`；全部在 @1 原版本内扩展或新增，API/动作快照同批更新。CONTRACT-CHANGES、GLOSSARY、CALL-CHAINS 与设计说明同步。
- **合后五维收口（PR #2095）**：`knowledge.read@1` 与 `materials.read@1` 在动作工具和业务网关两个出口都按轮次冻结版本钉住；任务板/进度统一按叶子节点汇总并持久化 `skipped`，跨轮接续保留 `progress_basis`／`scope_removed`／`unknown_outcome`／`skipped`；目录扫描与 Tauri 枚举同步识别 `client_secret*.json`、`auth.json`、`.npmrc`、`.netrc`、`.pypirc`、`.pgpass`；`onboarding.context.secret@1` 写前复核，取消/过期不写旅程；删除 19 条死词条与服务端预翻译字段，环境清单按所选目录展示。
- **未完成/待验收**：本人实物走查（[BL-batch33-acceptance](../../specs/backlog/BL-batch33-acceptance.md)）；页面资源在最终头重测后更新许可；`BL-106`、`BL-107` 按原排期留第 45／57 批。

### 工作记录：历史查询与记录管理（2026-11-15，#2084、#2088）

- **公共动作**：`system.observation` 新增 8 个 `@1` 动作：只读 `records.query`／`evidence.get`／`coverage.get`，本人管理 `settings.get/set`／`space.get`／`cleanup.preview/apply`；按受众、用途开关、S-74 与模拟来源隔离裁决；支持当时证据快照解封、主人版本引用核对、`after_seq` 增量与迟到标记。既有 `observation.report@1` 形状不变，合同成熟度升为 `implemented`。
- **设置界面**：全局设置「个人 → 工作记录」四个页签（记了什么、保留与清理、占用、覆盖与缺口）、暂停／恢复、用途开关、保留期限缩短提示、手动清理预览与执行、容量提醒；按需资源 `/assets/molis-work-work-records.js`；`observation` 库升级失败只阻断该设置页。
- **组件板**：`#kind-mark`（五种 `--mark-*` 色相与独立字形）与 `#category-bar`（比例轨道与零值图例），组件板与产品页共用 `@molis-ai/molis-work-design-system/work-records`。
- **合后小修 #2088**：`purged`/全部写入缺口原因的徽章、影响说明与横幅判定；收敛 5 个包内未跨文件 `export` 与 6 个不可达短名分支；同步 `CALL-CHAINS.md`、observation spec §10、design README 与 29.md 的旧字面量/合入号。
- **合后审计收口**：OCL-05 的主人对版本引用比较当前 revision，改写后标 `unverified`；OCL-13 的默认模拟隔离扩到 `assistant`／`evaluation`／`export`（本机回看保留并标注来源）；覆盖横幅考虑 unavailable/redacted entry；保留需求改从服务端 `requirements` 取。
- **未完成/待验收**：本人实物与连续工作走查（`BL-work-records-acceptance`）；评测样本留存与回放已由第 30 批接入（见上一条）。

### Work Brief 首页与简报核心（2026-11-14，#2077）

- **首页主区内容**：插件可在呈现声明里写 `presentation.overview.lead: { view_id }`，`surfaces.compose@1` 的 `home` 描述多一个 `kind: "lead"` 的组；首页把该主区视图收进主区，细栏「看基础首页／回到」只是页面状态，移除/停用/打不开回基础首页。第三方插件同一条合同，不按插件名分支。**2026-11-22 已删除**（路线书决定 62 ③）：项目只有一个首页，`overview.lead` 与 `lead` 组不再存在，还写着它的插件申报会被拒；简报开头的几句话改由概况的 `lede` 交给首页。
- **Work Brief 插件**：项目简报（各来源、逐句依据与缺口、刷新只报变化、本人修改与提案、版本与当时/现在、固定成成果、下一步）、个人简报（跨项目汇总、项目/个人标签与跳转）、风险接续（WBR-17/18）、首页概况与对象读取器、搜索来源；项目里没有 Goals 也完整。库为 `work-brief/work-brief.db` 第 1 版。
- **安全与合同**：概况动作受众加 `workflow`；插件页面调本安装自己的动作且安装持有 `actions:delegate` 时带本人调用者（S-43）；页面链接只对另一个项目的裸首页让外壳跳转（S-47）。两处公开 API 与动作/库快照随批更新。
- **未完成/待验收**：本人实物验收（`BL-b19-work-brief-acceptance`）、决定卡（39-2）、定时生成（52）、生成页面（37）；32 的通用打开与「等你」统一读取仍是最薄接法。

### 合后复查修复（2026-11-14）

- **`/rich-text`**：`renderRichText`／`richPlainText` 从 Marked 换成 Micromark + GFM；SDK 的 peer dependencies 从 `marked` 换成 `micromark`、`micromark-extension-gfm`、`sanitize-html`。用这个子路径的插件要改自己的 `package.json`（见 `docs/system/CONTRACT-CHANGES.md` 第 8 节）。
- **固定成果库资料**：`materials.read` 读固定版本时要求 `artifact:read`（插件的 `artifacts:read` 也算；快照仍只要 `workspace:read`）；本人与助理已有这项权限，只有 `workspace:read` 的插件 caller 会被拒绝。
- **页面写入取消**：引导、审批、助理面板三组每个 POST 都带 response close 的取消信号；等模型的写入在 `beforeEffect` 前检查，页面关掉后不再把回答、卡片或归档留到无页面的地方。
- **运行面板与胶囊**：Schedule/Feed 的「运行」来源标题改用各自插件的语言包；胶囊在窗口获得焦点时比较外观 revision，换肤后无需重启（真实 Tauri 仍待实操验）。
- **停止原因**：运行视图与助理轮次新增可选 `stop_reason_code`（`person`／`host`），页面用它判断是否显示原因，不再比较「已停止」这句译文；`stop_reason` 仍是给人看的理由。
- **回退**：`rollbackHome` 先写 hold 再动 stores/program；写 hold 失败什么都不动。
- **研究/文档**：IUI-01/04/09/20 与 MEM-35 的验收证据补齐或标人工；`#2029` 墓碑补 shard 7／17／26 的证据；LSP 帧体上限 16 MiB。
- **组件板设计语言一章补英文**：`workbench.catalog.language.*` 170 个键进中英词包，四个章节函数经 `say` 翻译；隔离构建的页面资源仍通过（无新资源、无单项 >10 KB）。
- **运行正文身份核对**：新增 `tests/security-invariants-running-plugin-text.test.ts`，用 Host 的公开读取入口覆盖发行物签名、安装号、状态、插件、世代、版本、签名与 Manifest 摘要不一致时的拒绝。
- **第 31 批（SDK 窗口一与 Memory P1）及合后复查收口**：换入上游 `molis-prologue` 正式 main `3825662d` 构建（App 模式有界子代理、Skill 自动选用、子代理续跑与写后检查、空 `resident` 零读取零授权回执、Memory P1 有界 20 版计数历史与恢复、Export v2 严谨状态与输入不可变对账）；`memory/memory.db` 升到第 3 版（`2 → 3` 清洗 `memory_revisions` 只留四键无正文归因并清掉非 `pending` 的 `memory_markers` 暂态 `merge` 字段，读取拒绝残留正文）；每条自动记忆改动记录结构化策略版本 `policy` 与触发证据 `trigger_evidence`（`memory.change@1`、`memory.changes.list@1`、`memory.changes.undo@1` 输出新增可选字段，遗忘与撤销删除时同步从 `memory_changes` 与 `memory_markers` 擦除）；记忆适用条件 `applies.goal_ids` 切为通用对象引用 `applies.objects`；记忆包严格校验 `state` 互斥与非空原因并拒绝旧 `goal_ids`；宿主侧 LSP 代码智能按服务器键合并并发启动、损坏帧终止子进程、符号结果统一输出相对授权根路径，接入 Coding 全部 7 个主角色（规划、阅读、评审、协调、并行写入、构建、改写），并补齐主/子轮次 `after-write -> SessionIndex -> 审查卡` 集成回归。

### 风险插件基础完整路径（2026-11-14，#2058）

- **新插件「风险」**：风险独立记录（标题、描述、影响 × 可能性、处置、负责人、状态、进展、通用关联对象），项目总览按状态分组、已关闭收起，两栏详情与从别处点开先进右栏、可展开整页；Goal 的顾虑可以引用任意对象（`cited_subjects`），但 Goals 只存 `{kind,id}`，不复制风险。风险插件不调 AI。
- **复查**：详情里安排一次性复查，Schedule 登记一次性对象任务，到点由后台助理看一轮，结果留在 Schedule；改期、暂停、取消、关闭归档不另建任务，停用/撤权后的迟到结果不写业务记录。复查段只显示最后一轮结论，没有历次结果与“采纳/不采纳”（[BL-risk-review-history-adopt](../../specs/backlog/BL-risk-review-history-adopt.md)）。
- **合同与存储**：Goals 项目库 2→3（`cited_subjects_json`），Schedule 项目库 2→3（`repeat`、`run_at`、`subject_kind`、`subject_id`）；Goals 顾虑、`Schedule.tasks.*`、Manifest `opens_items` 与 SDK `renderSeverityGrid` 都在原版本 @1 上改，没有读取兼容。旧 `concern_opened` 缺 `cited_subjects` 读作“没有引用对象”，是该可选字段的缺省。
- **页面资源**：新增按需下发的 `risk.js` 46,453 字节；合后审计整改再追加 2,909（合计 49,362）；三张样式各 +1,275；`workbench.js` 原 1,238、整改相对 ddd7ba3f 再 +534；`plugin-frame.js` 原 +82、整改再 +1（合计 +83）；`schedule.js` +376（用户 2026-11-13 批准新增资源；整改首屏冷启动追加 +1/+535 见 `17-audit-followups.json`）。
- **未完成/待验收**：RISK-05 侧栏展开、RISK-06 实物与历次结果取舍、RISK-09 真没装 Goals；第 19 批 Work Brief 的简报侧接入。

### 首页公共能力与智能呈现第一片（2026-11-13，#2017）

- **组合服务**：新增 `horizontal/surfaces` 的 `surfaces.compose@1`／`surfaces.correct@1`，按插件 Manifest 的呈现声明做确定组合；宿主只装配，SDK 只留作者与平台共用的声明/描述校验。不调模型，不按插件名分支。
- **公共呈现**：名字片、行、卡片、速览四种形态与组件板「呈现形态」；`renderPresentationForm` 与 `surfaceSlot` 由原生、签包和第三方共用；四人主人（Goals、Inbox、Coding、Feed）首批接入首页、插件内、对话、项目讨论与「等你」。
- **基础首页与 Feed**：首页按「等你 → 接着做 → 项目插件卡片」组合（工作记录未交付时不出「接着做」）；Feed 的项目/个人归属按来源原记录，不再按 Gmail/RSS 类型猜；同步来的资料不算 Attention 或工作计数。
- **合同与存储**：组合、呈现、`composer_source.title_text` 与 IM 消息 `subjects_json` 按阶段一更新；项目库 2→3 新建 `surface_corrections` 并带升级段；`server/server.sqlite` 保持 v1，`subjects_json` 走用户 2026-11-09 批准的同版本窄例外，旧结构拒绝且不转换。
- **未完成**：本人实物验收（`BL-surface-home-acceptance`）、Todo 首页呈现（`BL-todo-home-presentation`）、IUI-20 切换后复测（`BL-surface-home-performance`）与 C2/C3/D2/D3 等后续项。四个 Linux 原始红已由 #2044/#2046 了结（`BL-linux-ci-browser-reds` 已删）；#2046 另记 `BL-feed-wake-resets-page`、`BL-inbox-update-blocks-host`、`BL-assistant-card-press-scrolls` 三个产品缺陷与仍红的 `surface-cross-positions`，不属于本批四个原始红的遗留。

### Files 退役与平台资料服务（2026-11-13，#2009）

- **Files 插件退役**：内置 Files 插件删除，`files.state`、`files.directory`、`files.open`、`files.capture`、`files.side.entries`、`files.side.content` 六个动作删除；项目文件夹的浏览、阅读、固定快照、选区和交给 Diff 的前后两版改由平台资料服务 `system.materials` 与工作台公共界面提供。新动作 `materials.open`、`materials.capture`、`materials.read`、`materials.pinned`、`materials.position`、`materials.subject.read`、`materials.files.entries`、`materials.files.content`；Diff/Text Stats 的默认来源改为 `system.materials`。旧安装、事件游标、目录成员在显式采用时退役，插件 id `io.molis.work.files` 保留不可占用。
- **资料界面**：侧栏「资料」就地预览（引用选区、固定快照带对比端口、加入任务）、主区「资料」标签、资料选择器、Coding 文件面、Diff/Text Stats「打开资料」；同步设置里的过程项四步与插件设置「同意默认来源」。
- **SDK 与合同**：`/browser` 的 `pluginRequest`、`requiredQuery`、`textCell`、`isAbort`、`codeOf`，`zonedParts`、`isTimeZone`，`cutWithEllipsis`；N12 Home 成果固定（`transactionProjectRow`、`artifact_join`、`join`）；`molis-work:knowledge-pick`／`knowledge-picked` 载荷改形状；`knowledge.cards` 上限 200→500 并加 `subjects`。

### 持续运行与升级恢复（2026-11-12，#2034）

- **常驻运行与错过的事**：关掉窗口后 Molis Work 继续在后台跑（设置 › 运行可关）；菜单栏「运行」面板显示是否在运行、等着什么、错过的事（每件可「现在做」「跳过」）与接下来 5 件，有未处理的错过时托盘带一个点；退出前先列出 24 小时内不会运行的事；再次打开时首页顶部先提示没在运行的时段与错过的事。错过的事由各自的主人保存（Schedule 的定时任务与提醒、Feed 的拉取、助理的跟进），晚过宽限（10 分钟）就不自动补跑，平台只按类型汇总展示。
- **Home 地址文件**：宿主监听后把端口写进 `run/endpoint.json`（不含令牌）；桌面、命令行与 MCP 按 `MOLIS_WORK_WEB_URL` > 地址文件 > `127.0.0.1:4173` 找宿主，桌面只对核过身份的端口开授权（S-14 改写）。BL-108 删除。
- **主人暂不可用与回到上一版**：升级时某个库失败只停它那一块（说明卡、可复制的诊断号、Dock 暂不可用），维护态给开场页与 `/upgrade-progress`，上次没做完的升级接着做完后在首页给结果卡；保留上一版程序与升级前快照，`molis-work home rollback` 或设置 › 更新里的一个按钮回退（默认先把现在的数据另存一份），回退后停在上一版，「重新装上」后下次启动装回新版。
- **库与文件**：Schedule、Feed 的项目库从第 1 版升到第 2 版（各新增一张错过表，由升级链自动升级）；新带版本文件 `run/presence.json`、`run/endpoint.json`、`config/desktop.json`、`releases/previous/rollback.json`、`config/rollback-hold.json`、`upgrade/notice.json`，卸载按安装器自己的文件处理。
- **新合同（全是新增）**：`platform/actions` 新增 `scheduled-runs` 一组（`defineRunsOverviewAction`、`defineRunDecisionAction`、四个类型、宽限 `RUN_MISSED_GRACE_MS` 与上限常量），由 SDK 转出；自己定时跑东西的插件声明这一对就进菜单栏面板与首页错过提示。`services/assistant` 的 `AssistantFollowUp` 加可选 `missed`。已有插件不用改。

### Feed 有界读取（2026-11-11，待 CI 验收）

- `feed.snapshot@1`、`feed.stage.read@1` 改为每页最多 200 条元数据，输入为字符串 `offset` 和 JSON 字符串 `filter`，返回 `offset`、`next_offset`、来源汇总 `facets`；移除 `include_contents`。列表不含正文与材料，调用方使用 `feed.items.get@1` 读取一项完整内容，页面通过阅读器按页读取材料。固定引用须按 `next_offset` 继续读取，不能将第一页当完整集合。
- 工作区内 `FeedQuery.list` 必须显式传分页，且只返回元数据；移除原无分页聚合入口。单项完整读取语义不变。
- `feed.items.reader@1` 接受 `material_offset`，返回材料页位置与下一页。后台引用与检索操作按稳定键遍历，由 Feed 库去重；来源计数与筛选选项独立于当前消息页。
- `UiPageView.readDocument` 可传 Manifest 已声明的字符串 `input`，通用舞台端口拒绝未声明参数和身份覆盖。权限、MCP 名称与动作版本沿阶段一现行合同更新；不含库结构变更或历史读取回退。

### 日评 A-1 合同说明（2026-11-09）

- 已有Home库的只读查询保留完整空间归属核对；外来或缺失归属以 `storage.space_ownership_mismatch`（forbidden）拒绝，不创建描述符、表或业务记录。

- 当前 `assistant.methods.read@1` 与 `plugins.install.preview@1` 均按第02批统一版本合同调用。下文历史切片中的 @2/@3/@4 是当时记录，不是现在可调用的版本；固定旧引用须重新选择现行合同，不保留旧工具别名。
- Manifest 版本1使用 SDK 的完整声明检查（动作、交叉引用、权限、Agent、方法与成果等）；没有放宽旧规则的开关。SDK和Runtime共用同一解析；Runtime安装不再把SDK声明/权限错误二次包装成manifest_invalid，保留原owner码。错版统一为 `plugin.manifest_version_invalid`，含 found/expected 原因。
- SDK 的 `PLUGIN_ID` 及 `/execution` 是公开面；平台路由、内核和插件作者复用同一实现。浏览器请求错误码由合同 `UI_HOST_CLIENT_CODES` 统一；外部业务错误仍保留自己的码。
- 对象正文页长按 Unicode 码点计数。读取方原样传回主人的不透明游标，每页检查调用身份、对象和修订。动作id与版本遵循当前开发期政策不变，公开快照随本批更新。

- 隐藏胶囊新增只读`goals.capsule.menu.read@1`，由Goals统一注册并走同一动作目录；MCP/Agent目录可发现此查询，权限仍是goals:read。`goals.collection.read@1`和`goals.stage.read@1`的display_status新增cancelled，固定引用须处理该状态；本仓所有消费者已同步，按当前阶段一在原版本修改。
- 平台内部createUiRequest工厂显式接收共享UI_HOST_CLIENT_CODES；序列化脚本与所有平台调用方已更新。外部插件仍使用现有SDK页面端口。

### 升级须知（需要动手）

- **用过旧版主线的人**：新版主线从空库 v1 开始，每件事项单独保存修订号。缺少事项修订列的旧 v1 和旧 v2 都会被拒绝打开，已有库会保留。何时重建由你决定。准备好后，先退出 Molis Work 并停止常驻宿主，备份并移开对应空间的整个 `mainline/` 目录，再启动。新主线从空白开始，旧事项、排列和关联仍在备份中。
- **动作卡片的 `outcome` 改成文字引用**（2026-11-17，阶段一不留兼容）：合同 `AssistantCard.outcome` 与 SDK `ActionCard.outcome` 现在是 `OwnedTextRef`，不再是句子；自己读它的插件改用 `say.text(card.outcome)`，交给 Host 的卡片只许 `{ literal }` 或平台 `common.action-card.*` 键。助理库升到 2、项目库升到 5、Work Brief 库升到 2，旧句子在升级时原样转成 `{ literal }`，打开 Home 时自动完成；已固定进成果库的简报版本不改。

- **第 36 批：角色的版本、项目成员与默认（阶段一不留兼容）**：固定引用 `characters.list@1`、`characters.runnable@1` 的工作流或插件改用 `characters.roles.list@1`／`characters.roles.resolve@1`；向 `agent.run.start@1` 传成果引用作 `character` 的调用改传 `{kind:"personal",character_id}` 或 `{kind:"project",member_id}`。升级后已有的角色草稿在设置 › 角色里显示「还没保存过」，打开保存一次即成第 1 版，才能被选。
- **第 39 批把项目审批移到平台。** 调用管理 MCP `molis_work_v1_event_decide`、`molis_work_v1_goal_tree_decide` 或 CLI `goal-tree-decide` 的脚本，先用 `molis_work_v1_review_request` 或 `review-request` 读取原请求，再用 `molis_work_v1_review_decide` 或 `review-decide` 提交当前审查引用、选项与本次请求键；`acceptance.decide@1` 同样改为经 `acceptance.review@1` 与通用可信决定入口兑现。读取或修改原 `goals.policy.history@1`、`goals.policy.save@1` 的调用改用 `project.approvals.rules.read@1`、`project.approvals.rules.change@1`。调用 `agent.reviews.decide@1` 时带上原审查的 `reference.version` 作为 `version`。页面从「授权与审批」查看原决定和修改规则。正常升级把项目库从 v3 升到 v4，把 Goals 私有库从 v1～v4 升到 v5，保留原记录和归属。使用同步的项目按已确认的交接窗口升级。[管理 CLI](../cli-and-development.md) · [项目审批移交](../../specs/agent-approval/trusted-decisions-design.md)

- **第 31 批：记忆适用情境 `applies.goal_ids` 改为 `applies.objects`，导出包拒绝旧 `goal_ids`（阶段一不留兼容）**（#2081 及复查修复，2026-11-15）：`memory.write@1`、`memory.change@1`、`memory.recall@1`、`memory.list@1`、`memory.page@1`、`memory.candidates.list@1`、`memory.candidates.accept@1`、`memory.candidates.discard@1`、`memory.history@1` 的适用条件删掉 `goal_ids`，改为通用关联对象 `objects: [{ plugin_id, kind, id }]`；固定构造旧字段的调用方与工作流绑定要改用 `objects`，带 `applies.goal_ids` 的旧导出包在导入预检即整包拒绝。`memory/memory.db` 由升级链自动走 `2 → 3` 清洗重复历史正文，无需手工操作。

- **第 41 批：Skill 选用、规划方法变成系统技能包、在设置里写自己的技能**（[#2078](https://github.com/molis-ai/molis-work/pull/2078) + 收尾 [#2083](https://github.com/molis-ai/molis-work/pull/2083)，2026-11-15；阶段一在原版本改，没有读取兼容）：Goals 的 `goals.planning.catalog/read/save/apply/personal.list/personal.save` 六个动作删除，MCP 同名工具随之消失；工作流、固定引用或外部 Runtime 里固定了这些动作的要重选。`goals.events.configure` 不再收 `adopted_planning`、`adopt_default_requirement_ids`；`goals.snapshot.read`／`goals.document.read` 不再带方法。取舍是「规划与拆解」成为随系统自带的技能包（`plugins/content/planning-methods`，37 个），由宿主里的助理和 Coding 按任务选用；`skills.catalog.list`／`skills.body.read` 不是 MCP 工具，外部 Runtime 读不到。Goals 项目库 3→4 删 `planning_method_packs` 表和 `adopted_planning_json` 列；旧 Home 库 `goals/goals.db` 在升级轮连目录删除，**升级前先用旧版程序做完整备份**。新动作 `skills.authored.read/save/remove/draft@1` 只给本人，插件 Agent 轮也能用「依据」面板（`SkillPickConsumer` 含 `agent`），自写技能是每个范围一个内容包（`io.molis.work.my-skills.project`／`.home`），走和本机导入同一条安装路径。页面资源：`/assets/molis-work-kit.js` +16,528 字节（用户批准 +15.8 KB，整改多 714 B 后认可）；工作台英文词包换内容寻址路径、四个页面英文冷启动各 +26 B（用户 2026-11-15 批准）；合后审计修第三方 agent 受众，插件框脚本再 +17 B、八个首屏冷启动各 +17 B（另立 `skill-selection-b41-audit.json`，无新增资源）。

- **第 06 批：Files 插件删除，资料改走 `system.materials`；旧布局第 2 版项目库要先采用**（[#2009](https://github.com/molis-ai/molis-work/pull/2009)，2026-11-13）：内置 Files 插件与 `files.*` 六个动作删除，项目文件夹的浏览、阅读、固定快照、选区和 Diff 前后两版改由平台资料服务；Diff/Text Stats 的默认来源改为 `system.materials`，原来指向 Files 的默认连线在本人到插件设置「同意默认来源」之前不再生效。页面、工作流、Agent 或 MCP 里固定了 `files.*` 动作、`io.molis.work.files` 安装或 Files 事件/游标的引用要重选或随采用退役。旧布局第 2 版项目库在升级后普通打开会被拒绝，要在同步设置的过程项四步（或维护窗口的采用程序）里先采用再打开；真实 Home 的采用由用户另授权。`molis-work:knowledge-pick` 的 `selected` 改为 `{ ref, title }`、`knowledge-picked` 改为 `outcome + items`，发送方与监听方同批更新，没有读取兼容。

- **第 09 批：助理和 Coding 改用同一份技能目录，第三方工作执行方要接住 `run.start` 的 `skills`**（#2015 + 收尾 #2019，2026-11-11；阶段一不留兼容）：`run.start` 在同一版本上多一个 `skills`（`SkillRef` 数组，至多 20 项），把这一轮要用的技能交给执行方；第三方工作执行方要按引用读正文并按精确引用冻结，读不到就整轮拒绝、不悄悄换版本。读共同目录用插件自己的身份、要 `skills:read`：第三方执行方要在 Manifest 里声明并获授予，才能用目录给它的技能（本人在助理里点名、由宿主按调用绑定到冻结名单的那几项例外）；缺这项权限时目录读取被拒、这一轮不开。Manifest 角色的 `skills` 字段与 `AgentRoleSkillsDeclaration` 已删，写了旧字段的声明检查直接拒绝；角色不再自带技能表，技能写进 Manifest 的 `methods`（给别的 Agent 用）或 `agent.skills`（自己的 Agent 用）。SDK 新增 `/skill-ref` 子路径（`skillRefKey`，页面也能引）；`ActionCallContext` 多 `named_skills`、`skill_round`，冻结记录里的 `skills` 改成带 `ref`、`origin`、`name`、`tools`、`named` 并多 `reply_locale`。旧写法、旧版本引用都要改成现行形状，没有读取兼容。

- **技能包方法声明与 SDK 出口（第 08 批）**：含 Manifest `methods` 的插件作者须为每项方法补齐 `description` 与 `applies_to`，再重新打包签名。旧三键方法声明的签名包会被明确拒绝，不做自动迁移。使用 SDK 的作者将 `ContentPackageSkill` 改为 `PackagedSkillBody`；原 `sandboxAgentBodyIdentity` 的角色用途改为 `sandboxRoleIdentity`，方法身份使用声明中的 `skill_id` 与 `version`，正文使用声明中的 `body` 路径。固定调用 `plugins.install.preview@1` 的调用方须接受新增的技能、需求及升级差异字段；输入现在支持 `bundle` 或 `bundled` 二选一。安装或导入技能后仍为关闭，需本人另行启用。

- **MCP 独立客户端凭据（D0071，2026-11-08）**：更新后在设置中对已有 Runtime 重新执行接入，并重启其 MCP 连接。主控制令牌不再允许动作网关声明任意客户端身份；旧请求体 `client_id` 被拒绝。连接凭据只存安装 Home，不写入 Runtime 配置、不随快照恢复；恢复后重新接入。动作名称、版本、输入输出 schema 与 MCP 工具名不变。实验 Server 的本地 `authorize` 命令须提供 `--host-home DIR`，由管理员为该成员建立独立连接。

- MCP 客户端和已保存的调用：判断规则的 `functions.authoring.update`、`preview`、`publish`、`delete`、`sample.add`、`sample.remove` 改为必须带读取时的版本 `expected_updated_at`（必填的非空字符串，取读到的记录的 `updated_at`），原来的 `updated_at` 字段不再接受。Agent 和 MCP 缺版本时得到 `actions.version_required`，字段名写旧或值非法得到 `actions.input_invalid`，版本过期得到 `functions.draft_stale`：先用 `functions.authoring.get` 读最新内容，再决定怎样提交。另有三处结果变了，按原来的结果判断的客户端要改：
  - 版本过期的错误码从 `functions.conflict` 改成 `functions.draft_stale`。`functions.conflict` 只剩「草稿用途变了」这一种。
  - `functions.authoring.sample.remove` 找不到样例，从 `functions.not_found` 改成 `functions.sample_not_found`。
  - `functions.authoring.publish` 遇到已发布的记录不再一律成功：读到的正是发布的那一版才幂等成功，读到更早的版本得到 `functions.published_immutable`。

  `updated_at` 现在只随定义变化：试跑、样例、发布和规整后无变化的保存都不推它，规则列表按 `COALESCE(published_at, updated_at)` 排序。拿它当「最后改动时间」的客户端会看到不同。

- **项目的文件夹分成「输入」和「输出」，目录动作换成 `projects.directories.*`（路线书 05 ②，`specs/shared-sources-and-surfaces/spec.md` §3）。** 项目关联的每个文件夹现在是输入（只读，可以有多个，界面叫「参考」）、输出（只有一个，Agent、Git、终端在这里写和运行）或两者都是；原来的「默认目录」（`is_default`）和项目设置里「Files、Git 看哪个目录」的浏览选择都没有了：Files、Git 不指定文件夹时看输出目录，页面里看哪个文件夹只是页面自己的状态，项目不记。没选过输出的项目，输出就是它的默认输出目录（见下面「新项目的默认输出目录」一条），Git 默认就在输出目录里写。目录库（`projects/catalog.db`）与项目库升到第 2 版：关联过恰好一个文件夹的项目，那个文件夹成为输出（同时仍是输入）；关联过几个的，每个都是输入，输出是它的默认输出目录；原来存的浏览选择删掉，各调用方「最近用过」的资料从空开始。想在别的文件夹里写、运行，先在项目设置里把它设为输出目录。调用方（都在原版本 @1 上改，不留兼容）：删掉的动作有 `projects.workspaces.add`、`projects.workspaces.repair`、`projects.workspaces.unlink`、`projects.workspaces.list`、`projects.settings.workspaces.read`、`projects.workspace.read`（首选工作区，没有了：要输出目录就取 `roles` 含 `output` 的那一项）、`projects.settings.browsing-workspace.read`、`projects.settings.browsing-workspace.select`；读目录改用 `projects.directories.get`（输入是空对象，输出 `{ project_id, directories, source_links, revision }`，`directories` 每项带 `roles`、`state`），改目录改用本人的 `projects.directories.add_input`、`remove_input`、`set_output`、`repair`、`map_source`、`unmap_source`，输入都带读到的版本 `expected_revision`，过期以 `actions.conflict` 拒绝。Manifest `capabilities.consumes` 里写着旧 id 的插件要改；工作流程步骤、绑定和固定了旧引用的调用方同样要改；MCP 工具 `molis_work_v1_action_projects.workspace.read__v1` 没有了，新增 `molis_work_v1_action_projects.directories.get__v1`（改目录的动作只给本人，MCP 调不到）。宿主路由 `POST /api/workspaces`、`PATCH /api/workspaces/:id/path`、`POST /api/workspaces/:id/unlink`、`GET|POST /api/project-settings/workspaces` 删掉，设置页用 `GET|POST /api/project-settings/directories`（POST 带 `{ change, input }`，`change` 是上面六个名字之一），系统选文件夹的 `POST /api/workspaces/pick` 不变。页面里的插件：`host.workspaces.select(id)` 删掉，换成 `host.workspaces.setOutput(id)`（宿主确认后把项目已有的目录设为输出），`host.workspaces.add(path)` 现在加的是输入目录。Files 的 `files.state` 输入多了可选的 `workspace_id`，输出多了必有的 `resolved`；Git 的 `git.state`、`git.summary`、`git.operations`、`git.results`、`git.pr-support`、`git.conflict` 输入多了可选的 `workspace_id`，不给就是输出目录。新增 `materials.recent`、`materials.recent.record`、`materials.origins`（最近用过的资料，与每份引用此刻的出处）。公开合同的完整清单见 `docs/system/CONTRACT-CHANGES.md` 第 8 节。

- **并行写手的独立工作树不再算项目的目录（路线书 05 ②，`specs/shared-sources-and-surfaces/spec.md` §3 方案 A）。** 升级前还没做完的写手轮次（Coding 的「并行写手」），升级后不能续跑，也不能把子任务的成果整合回来：续跑会被拒，整合时提示「这一轮是旧版本开的，写手的目录接不上，请重开一轮」，请重开一轮。旧轮次照常显示，独立目录只显示路径。存下的下一轮分工也要重新选工作树（旧分工发出时被拒）。目录库升级到第 2 版时，旧版本为写手工作树加进项目的那些目录被去掉（只认宿主自己建工作树的位置，别的目录不动），所以只关联过一个文件夹、开过写手轮次的项目，那个文件夹照样成为输出目录。Coding 写手对话框里的「用于下一轮」照旧：点了之后这个会话以后的轮次在那个独立工作树里跑，项目的输出目录不变。选中的那一行改为「整合回主工作区」：把会话最近一轮在那里改的文件逐个审查，批准后整合回输出目录，没跑过写手、直接新建的工作树也一样；整合不删工作树，整合完在目录对话框里选回输出目录，下一轮就回到输出目录。工作树不在了或分支被手动切换，开轮时被拒并提示换回输出目录或重新选，不会悄悄改回输出目录。调用方：`coding.runs.start@1` 输入多了可选的 `worktree_id`（在会话目录的哪个独立工作树里跑），会话设置多了可选的 `worktree`；开轮输入 `subagent_workspaces[]` 每项的 `workspace_id` 改名 `worktree_id`（值是宿主建的工作树 id，不是目录 id），冻结的轮次信息多了 `directories`（开轮时的输出、输入和执行位置）；`projects.workspace.writers.list` 与 `.prepare` 输出的目录不再有 `workspace_id`，`projects.workspace.writers.integration.read` 输出的 `writer_workspace_id` 改为 `worktree_id`；`projects.workspace.writers.integration.read` 与 `.prepare` 输入的 `subagent_id` 改为可选，不给时整合的是会话在宿主工作树里跑过的那一轮（在哪儿跑只看那一轮冻结的 `directories.execution`，不看输入），`git-integration` 审查文档的 `source.subagent_id` 随之可选；都在原版本 @1 上改，不留兼容。

- **只作输入的目录谁都只能读（SSC-15）。** Agent 的轮次和会话、原生 Character、终端、Git 的写和 MCP 的本机进程只在项目的输出目录里开；在只作输入的目录里开会被拒（`projects.directory_input_only`），设为输出目录后再开。找方法（Skill）照样能读输入目录。

- **新项目的默认输出目录第一次在里面写或运行时才建（SSC-24、SSC-17、SSC-22、SSC-23）。** 项目建好时，它在 Home `outputs/` 下的输出目录还不在磁盘上：第一次在里面开 Agent 会话或轮次、启动原生 Character、开终端、连本机进程的 MCP 时才建，而且是各项检查都过了之后；被拒的那一次什么都不建。建好之前，Git 的暂存和提交答「这个文件夹还没有建立，不是 Git 仓库」（`workspace_git.not_a_repository`），独立工作树列表为空，新建工作树被拒；按项目内引用打开文件答找不到。Home 快照不含 `outputs/`（里面的符号链接和 `.sqlite` 文件也不看），恢复不动它。调用方：插件的 Agent（`services.agents.run`）没传 `workspace_id` 时在项目的输出目录里跑，原来是第一个目录；Runtime 上下文里的目录（`resolveRuntimeContext` 等返回的 `context.workspace`）不再带 `workspace_id`，宿主按路径找到这个目录的行（`ProjectsQueryApi.workspaceIdAt`）；在项目的输出目录里解除「目录关联」什么都不改（`changed: false`），换输出目录在项目设置里做。

- **永久删除项目时，默认输出目录里的文件删不删由人选（SSC-23、SSC-21）。** 只有设置页的删除确认框问：项目的默认输出目录里有文件时问一句删还是留；没问过的都留，包括 MCP 的 `project_delete`（请求里写了要删也不删）、CLI 和设置页删示例项目、卸载。留下的文件夹在 Home 的 `outputs/<project_id>/`，界面上再找不到，删除结果里的 `kept_output_directory` 写着它的绝对路径（不存库）；`uninstall --purge-user-data` 才清掉它。示例项目删除后再建，认回原来的文件夹；重置也不动它。选了删时，项目还有运行或排队的任务就拒绝（`catalog.project_task_live`）；删除收据多一步 `project-output`，`outputs` 或这个文件夹是符号链接时不删，这一步留着重试，里面的符号链接只删链接本身。调用方：`DeleteProjectInput` 多了可选的 `output_files`（`keep` 或 `delete`，缺省 `keep`；只有设置页的路由从请求里读，别的值答 400），同一个请求键换了选择按 `catalog.deletion_idempotency_conflict` 拒绝；设置页的 `delete-scope` 多了 `default_output`（`empty`、`has_files`、`unknown`）；删除结果的 `deleted_binding_count` 也数项目自己默认输出目录的那一条关联，比以前多 1。

- **项目库换到 Node 自带的 SQLite（路线书 05 ③，`specs/archive/sqlite-driver-switch/spec.md`）。** 库文件格式没变，已有的库照常打开。要做的是**服务必须用官方 Node 24.15.0 运行**（`.nvmrc`）：SQLite 现在跟着 Node 走，版本不是 3.51.3 时项目库里的插件语句全部被拒，启动时会提示，数据不受影响；Homebrew 的 Node 带的是系统另一版 SQLite，不能用来跑服务。改了 Node 之后，常驻服务要重装或重启才换得过来。插件作者：官方构建没有 `DELETE … LIMIT`、`UPDATE … LIMIT`（改成先 `SELECT` 出主键），`LIKE` 现在也会匹配 BLOB；写了这些的插件语句行为会变。

- **第 02 批 Feed 证据和搜索回到统一起点。** 证据只读写 `feed/evidence/` 与一把现行密钥，搜索意图只用 `feed-intent-v1`；不再读取恢复副本或尝试旧环境口令盐。已有正文缺钥、错钥或损坏时拒绝，原文件不变。此变更须随约定维护窗口先验证完整备份可恢复，再干净重建真实 Home；不要把此构建直接用于旧 Home 的就地升级。实际现场完成另记。
- **个人版合入主线存储调整**：保留合并后的完整结构和同步日志，重建前各库与本机持久化文件归一为 1；同步日志随 owner 的完整结构验证。各库版本见[发布清单](CHECKLIST.md)。旧 Work／Sessions 功能随主线移除，其他个人同步保留；旧库不就地升级。安装前按第 02 批已定维护窗口先验证完整备份可恢复，再搬开旧 Home 并干净重建。这次只合代码，不维护正在使用的数据。
- **第 02 批统一插件与动作版本。** 插件清单的 `schema_version` 和 `host_api_version` 都填 1，使用当前完整声明；填 2 的清单会被拒绝。内置清单和宿主快照中，101 个原为 @2～@8 的动作回到 @1；之后合入的 `shelf.items.edit@2` 也回到 @1，MCP 工具名从 `shelf.items.edit__v2` 变成 `shelf.items.edit__v1`。工作流步骤、绑定、外部脚本应按现行目录逐项核对输入输出：名字保留的动作若曾固定在旧 @1，现在会直接对上现行形状，版本号本身不会拒绝这条旧引用。真实 Home 在约定维护窗口重建。
- **第 02 批：清单按统一起点 1 严格检查声明。** 插件 SDK 解析清单即执行现行声明检查（`assertDeclarations`）：声明按现行合同逐项核对，不合的清单解析不过、装不进去；没有只在开发期放宽的旧规则开关，也不保留旧工具别名（旧 MCP 工具名按现行目录版本重算，见上条）。本次统一起点把内置清单与动作回到 1，`plugins.install.preview`、`assistant.methods.read` 现行都是 @1；外部插件以各自 Manifest 声明的版本为准，不随这条复位。下面历史版本段（0.3.0、0.2.0）里的版本号与时间保留当时含义，不是当前检查。
- **第 02 批：内置方法的版本回到 1。** Goals 内置规划方法的版本由 2、3 回到 1，`issues-capture` 由 11 回到 1，`meeting-notes` 由 2 回到 1，方法详情页显示的版本随之变化。`goals.events.configure` 明确固定旧版本 2、3 的调用会被拒（`goals.event_config.planning_version_unavailable`），要改成 1 或不传 `version`；固定 1 的引用现在对上现行正文。动作快照看不到这个变化。
- **第 02 批：动作工厂的版本成为必填。** 20 个 `define*Action` 工厂的 `version` 改成紧跟 id 的必填参数，`createActionDefinition` 的末位 `version` 和 `defineWorkExecutorAction` 的 `version` 也去掉了缺省 1。插件源码要补上这个参数。
- **记忆导出包的版本回到 1。** `molis.memory` 包只收 `version: 1`，之前导出的版本 2 文件导入时被拒（「版本 2 不认识」），不转换。
- Agent 及项目工作区动作的名字不再带 `.vN`。单条记录绑定的 `connectors.plugin_slot.read@2`、`connectors.plugin_slot.bind@2` 分别改为 `connectors.plugin_slot.record.read@1`、`connectors.plugin_slot.record.bind@1`；按安装绑定仍用原 `read@1`、`bind@1`。MCP 客户端须重新发现工具，例如 `molis_work_v1_action_projects.workspace.read.v1__v1` 改为 `molis_work_v1_action_projects.workspace.read__v1`，`molis_work_v1_action_feed.items.promote__v2` 改为 `molis_work_v1_action_feed.items.promote__v1`。按旧名调用会失败。本节 10 月条目保留当时的版本变化；更新固定引用时请使用这次复位后的目录。
- **判断规则编辑器目录的字段改名 `options`、`option_id`、`option_ids`**（2026-11-03，BL-900，路线书第 05 批）：`functions.authoring.catalog` 输出的 `catalog.behaviors` → `catalog.options`，每项的 `behavior_id` → `option_id`，每个去处的 `behavior_ids` → `option_ids`；合同导出的 `filterSuggestedBehaviorIds`、`defaultInboxNextBehaviorIds`、`defaultFeedCaptureBehaviorIds` → `…OptionIds`。这份目录只在宿主与编辑器之间传，不落库；读这个动作输出的 MCP 客户端或脚本要改读新字段；按用户 11-02 的决定（对抗式审查台账 N35），阶段一在原版本 @1 上直接改形状、不升版本；仓库里没有固定这个能力的工作流、场景或绑定，MCP 工具名不变。判断结果里落库的 `suggested_behavior_ids` 不变。

- **远程 MCP 连接绑定声明来源**（2026-11-01，T-068 BL-790）：旧远程连接没有来源 pin 时不能继续使用，须在服务连接里新增连接，并重新选择 Agent 的工具连接；平台不按服务名自动补来源或迁移。已带合法 pin 的连接正常重启后仍可发起新操作，重启前 pending/held 或停用再启用前的在途操作失效。飞书/Lark stdio 和 Figma 本机例外保持；本片没有动作 id、版本或 MCP 工具名变更。

- **Goals 工作终端的 open/list 升到 @2**（2026-10-31，T-148）：`goals.terminal.open@2` 新增可选的 `resume_session_id`，`goals.terminal.list@2` 的每行新增 `program`；`close/prompt` 仍为 @1。固定旧 open/list@1 的调用方（工作流步骤、绑定或脚本）保留原引用并收到能力未注册/版本失效，须显式重选 @2；平台不自动换号，也不提供旧版本别名。四个动作仍只给 `user`，没有 MCP 工具；HTTP 路径、权限与会话格式拒绝规则不变，产品/包版本不变。

- **Feed 的「开始处理」链删除，`feed.items.promote` 与 `feed.items.offers` 升到 @2**（2026-10-31，BL-121 ② T-336）：`feed.items.promote@1` 不再存在，固定这个版本的调用方（工作流步骤与绑定、MCP 授权、脚本）要改到 `@2`；输入不再接受 `start_processing`（还发这个字段会得到 `actions.input_invalid`），输出不再有 `runtime_autofill`。`feed.items.offers@1` 不再存在，改到 `@2`（清单里 `feed.promote` 的 offer 指向 `feed.items.promote@2`）。MCP 工具名随之改变：`molis_work_v1_action_feed.items.promote__v1` 变成 `molis_work_v1_action_feed.items.promote__v2`、`molis_work_v1_action_feed.items.offers__v1` 变成 `…items.offers__v2`，旧名消失。HTTP `POST /api/feed/items/:id/start` 不再存在（400「Feed 动作不存在」）；`?feed-start=1`、终端自动填入与 `feed_item_id` 查询参数一并删除，界面上的「开始处理」入口早在此前已撤。按 CONTRACT-CHANGES 不留兼容。

- **已装插件的两份列表带上没能启动的原因，个人空间里的签名包能在设置里停用、启用、卸载**（2026-10-31，PG-011 BL-715 T-138）：`plugins.installed.list@2` → `@3`、`plugins.home.installed.list@1` → `@2`，每行多了必有的 `recovery_error`（插件宿主记着的没能启动的原因，没有为 `null`）；新增 `plugins.home.installed.disable@1`、`plugins.home.installed.enable@1`、`plugins.home.installed.uninstall@1`，范围 `home`，只给本人，要宿主设置入口的凭据。都没有 MCP 工具；固定旧版本的引用须重新选择。
- **Feed 来源的账号改由本人在平台上按来源绑定：`feed.sources.update` 升到 @2，`feed.connection.usages` 删除**（2026-10-31，T-121，FI-7b，`specs/archive/repository-anti-corruption/slices/feed-inbox-runtime-plugins.md` §13，S-71）：`feed.sources.update@2` 的输入不再有 `connection_id`，@1 同时删掉；固定了 `feed.sources.update@1` 的工作流程步骤、绑定和 MCP 工具（`feed.sources.update__v1`）要改选 @2，且不能再用它换账号。来源的账号改在 Feed 的来源设置里选，经宿主的 `/api/settings/connectors/plugin-slots/record` 调 `connectors.plugin_slot.bind@2`；要换账号先断开来源（游标随之清空），再选新账号。新增 `feed.sources.add_account@1`（GitHub、Gmail 账号来源，先建空来源再选账号）。连接的使用位置改由平台的 `connectors.plugin_slot.usages@1` 报（按安装的槽，和按项目计数的按记录的槽，不列记录键），`feed.connection.usages@1` 的固定引用失效。存量来源配置里的 `connection_id` 不再被读。`feed.sources.delete@1` 同版本多要一项 `connections:use`（删除账号来源时一并解除本人给它选的账号）：没有这项授权的 MCP 客户端、Agent 或工作流程调用会被拒，要补授权。已删除来源的名称不能再用来建账号来源。经记录槽位路径给已选好账号的来源改选另一个账号会被拒（409），要先断开。

- **目录库起点 1（W5-17，干净 Home）**：项目库位置由 Home 与 project_id 推导，目录不再存 database_path。按用户2026-10-30决定，不迁移旧目录；旧Home整体搬开后创建当前结构1，等代码合入/构建就绪后用户另说“开始”。旧目录版本直接拒绝，无离线升级工具；目录可推导不改变原Home/原key的完整恢复约束。

- **按问题选资料分节（`knowledge.locate`）升到 @3，输出多一个 `omitted`**（2026-10-30，T-132）：分节树太长时只把放得下的整节交给模型，`omitted` 是没给模型看的节数。固定了 `knowledge.locate@2` 的工作流步骤会报错并保留原引用，要在工作流里重选这个动作；直接调用（Agent、MCP、插件）不用改，只是多读到一个字段。
- **「被谁引用」（`artifacts.links@1`）的输出按声明链接的插件分组**（2026-10-30，BL-646 T-113，`specs/archive/repository-anti-corruption/slices/ac-artifacts.md` §3.5）：输出的 `goals`（`goal_id`、四值 `role`）换成 `plugins`（每组 `plugin_id`、`plugin_title` 与对象的 `id`、`title`、`role: input|output`、`proposal`、`open`）。直接读这个动作输出的调用方（工作流步骤、MCP 客户端、脚本）照新形状改；开发 Home 里固定了 `artifacts.links@1` 的工作流会读到新形状。MCP 客户端要看到 Goal 标题，需同时被授予 `goals.artifacts.link_subjects@1`（原先是 `goals.directory.read`），否则只看到 id。声明了 Manifest `artifacts.links` 的插件，要用 plugin SDK 导出的 `defineArtifactLinkSubjectsAction` 声明一个按 id 说出自己对象名字的动作，否则成果库只显示对象 id。
- **Alchemist 的 GitHub 脉冲：旧 OAuth 连接需本人重选**（T-067；随 OAuth 父实际采用生效）：旧 GitHub OAuth 连接不可再读取或刷新；在新增 GitHub 连接并在 Alchemist 中重新选择以前，脉冲沿原行为使用匿名访问。新连接可用后，旧连接由本人删除，不自动迁移或清除；个人访问令牌（PAT）的原行为不变。Feed 本人换绑保留旧消息，Notion 导入每次选择连接，分别按下方 Gmail/Notion/GitHub 升级须知操作。

- **GitHub 并进声明式 OAuth：设备授权成为平台的一种 grant，旧 GitHub 设备授权连接要新增一条，环境变量与路由改名，`ConnectorAuthKind` 收窄**（2026-10-31，W5-11 第 8 片，T-066，`specs/archive/repository-anti-corruption/slices/w511-connector-oauth-declarations.md` §2.5，S-106、RAC-2540～2549）：
  - 原来用 GitHub 设备授权建立的连接（凭据不是 `connector-protocol:`）从这一版起标为“需重新授权”，不读、不刷新、不发请求；请新增一条 GitHub 连接，Feed 来源用到旧连接的，在来源详情的“使用的账号连接”里换。个人访问令牌（PAT）连接不受影响。
  - 路由：`/api/settings/connectors/github/device/start`、`…/device/poll`、`…/github/client` 删除，改用通用的 `/api/settings/connectors/methods/device/start`、`…/device/poll`（输入多一个 `service_id`）。
  - 平台自己的 GitHub 客户端环境变量改名，不留旧名：`MOLIS_WORK_GITHUB_CLIENT_ID`、`GITHUB_CLIENT_ID` → `MOLIS_WORK_CONNECTOR_GITHUB_OAUTH_CLIENT_ID`（设备授权不需要密钥）。设置页里存过的 `connector:github:client_id` 不再被读，`github_client_id_configured` 字段删除，是否能一键登录改读各 OAuth 方法的 `login_ready` 与 `oauth.device.login_ready`。
  - `ConnectorAuthKind` 从 `oauth | github | gmail | notion | feishu | token | none` 收窄为 `oauth | feishu | token | none`：GitHub、Gmail、Notion 的 Manifest 都写 `auth_kind: "oauth"`（内置 Manifest 不升版本）。读 `auth_kind` 的调用方不再能靠它区分这三个服务，要区分就用 `service_id`；`ConnectorMethodOption.oauth` 多一个可选的 `device: { login_ready }`。
  - 一个服务的 `auth.methods` 里 `oauth` 现在可以按 grant 各写一个（`authorization_code` 与 `device`），不再按种类一刻只许一个。
- **Notion 并进通用 OAuth 流程：旧 Notion 授权连接要新增一条，环境变量改名**（2026-10-30，W5-11 第 7 片，T-065，`specs/archive/repository-anti-corruption/slices/w511-connector-oauth-declarations.md` §2.4、§10 Q2、Q5，S-101、RAC-2533～2539）：
  - 原来用 Notion 自己的授权流程建立的连接（凭据是 `connector-connection:<id>:access`，不是 `connector-protocol:`）从这一版起标为“需重新授权”，不读、不刷新、不发请求；点“重新授权”只会得到“请新增一条连接”。请新增一条 Notion 连接，成果库导入每次选连接，之后选新的；新连接可用后删掉旧连接。用个人访问令牌（PAT）建的 Notion 连接不受影响。
  - Notion 判断“重新授权是同一个账号”仍按工作区（`workspace_id`），换了工作区被拒；授权时的 `owner=user` 参数、Basic 认证与 JSON 体的令牌请求不变。
  - 平台自己的 Notion 客户端环境变量改名，不留旧名：`MOLIS_WORK_NOTION_CLIENT_ID`、`MOLIS_WORK_NOTION_CLIENT_SECRET` → `MOLIS_WORK_CONNECTOR_NOTION_OAUTH_CLIENT_ID`、`MOLIS_WORK_CONNECTOR_NOTION_OAUTH_CLIENT_SECRET`。设置页里存过的 Notion Client ID / Secret（`connector:notion:client_id`、`connector:notion:client_secret`）不再被读，要在新增连接时重新填，或由部署配置上面两个变量。
  - Notion 在控制台登记过的本机回调 `http://localhost:<端口>/api/settings/connectors/notion/oauth/callback` 继续有效：它是平台回调别名表里 Notion 的一项，声明了主机名 `localhost`（Notion 不收数字 IP），只有 `localhost` 与 `127.0.0.1`、`[::1]`、同端口同协议才视为同一来源，别的服务没有这条放宽。
  - 设置页的 `POST /api/settings/connectors/notion/oauth/start` 本机路由删除，统一走 `methods/oauth/start`；连接卡片 JSON 里的 `notion_oauth_configured` 字段删除，`ConnectorMethodOption.oauth` 多一个可选的 `callback_host`。
- **Gmail 并进通用 OAuth 流程：旧 Gmail 连接要新增一条，环境变量改名**（2026-10-29，W5-11 第 6 片，T-064，`specs/archive/repository-anti-corruption/slices/w511-connector-oauth-declarations.md` §2.4、§10 Q2、Q5、Q6，S-101、RAC-2476～2486）：
  - 原来用 Gmail 自己的授权流程建立的连接（设置里显示“账号授权”、凭据是 `connector-connection:<id>:access`）从这一版起标为“需重新授权”，不读、不刷新、不发请求；点“重新授权”只会得到“请新增一条连接”。请新增一条 Gmail 连接，在 Feed 来源详情的“使用的账号连接”里换到新连接（换连接会建出独立的新来源、暂停旧来源，原消息保留），新连接可用后删掉旧连接。
  - Gmail 判断“重新授权是同一个账号”改按 Google 的 `sub`（不再按邮箱）；授权多要 `openid email` 两个 scope。
  - 平台自己的 Gmail 客户端环境变量改名，不留旧名：`MOLIS_WORK_GMAIL_CLIENT_ID`、`MOLIS_WORK_GMAIL_CLIENT_SECRET` → `MOLIS_WORK_CONNECTOR_GMAIL_OAUTH_CLIENT_ID`、`MOLIS_WORK_CONNECTOR_GMAIL_OAUTH_CLIENT_SECRET`。设置页里存过的 Gmail Client ID / Secret（`connector:gmail:client_id`）不再被读，要在新增连接时重新填，或由部署配置上面两个变量。
  - `MOLIS_WORK_PUBLIC_BASE_URL` 不再给 Gmail 单独算回调地址；服务器部署要用自己的 HTTPS 回调，在“高级：使用已注册的 HTTPS 回调”里填。Gmail 在 Google 控制台登记过的本机回调 `/api/feed/connectors/gmail/oauth/callback`（可带一段项目路径）继续有效。
  - 设置页的 `POST /api/settings/connectors/gmail/client`、`gmail/oauth/start` 两个本机路由删除，统一走 `methods/oauth/start`；连接卡片 JSON 里的 `gmail_oauth_configured` 字段删除，`ConnectorMethodOption.oauth` 多一个可选的 `callback_path`。
- **平台合同删去 Goals 的三个子路径**（2026-10-29，PG-111 T-112，[#1527](https://github.com/molis-ai/molis-work/pull/1527)，`specs/archive/repository-anti-corruption/slices/pg111-goals-contracts.md`）：`@molis-ai/molis-work-contracts/modules/goals`、`/modules/goal-actions`、`/modules/governance-collaboration` 不再导出，按包名导入得 `ERR_PACKAGE_PATH_NOT_EXPORTED`。Goals 的类型、动作描述符与 schema 搬进 Goals 插件（`@molis-ai/molis-work-plugin-goals/contract`），只给 Goals 自己和宿主用。别的插件要调 Goals，照 Coding（`plugins/native/coding/src/goals-actions.ts`）的写法按动作 id 与版本调用，用到的字段就地声明；动作的 id、版本、权限与 schema 都不变。`MCP_TOOLS` 改从 `@molis-ai/molis-work-app-local-host` 导出（原来在 `@molis-ai/molis-work-app-mcp`）。
- **判断规则编辑器的 `Behavior` 改名 `Option`，Agent 的 `Method` 合同名改名 `Skill`**（2026-10-29，W5-14 R-A5/R-A6 T-111，[#1468](https://github.com/molis-ai/molis-work/pull/1468)，`specs/archive/repository-anti-corruption/slices/w5-14-option-skill-names.md`）：`@molis-ai/molis-work-contracts/modules/functions` 里 `JudgmentRuleAuthoringBehavior` 改名 `JudgmentRuleAuthoringOption`，12 个 `*_BEHAVIOR_ID` 常量改名 `*_OPTION_ID`（值不变）；`…/services/agent-definitions` 里 `AgentMethodRegistration`、`AgentMethodView` 改名 `AgentSkillRegistration`、`AgentSkillView`；`…/platform/plugin-agent` 的 `METHOD_TOOLS` 改名 `SKILL_TOOLS`（值不变），`…/platform/plugin` 的转出也一样；SDK 内部的声明检查 `inspectMethodDeclarations` 改名 `inspectSkillDeclarations`、宿主内部字段 `method_owner` 改名 `skill_owner`（两者不是公开出口，插件作者碰不到，无需改）。**不留旧名别名**：旧名是值的（`*_BEHAVIOR_ID`、`METHOD_TOOLS`）重新打包后 ESM 加载报 `The requested module … does not provide an export named …`；旧名是类型的（`JudgmentRuleAuthoringBehavior`、`AgentMethodRegistration`、`AgentMethodView`）在编译时报找不到导出的成员，运行时不报。按新名改即可，行为不变。判断结果的 `suggested_behavior_ids` 与编辑器目录的 `behavior*` 字段这次不改，留 BL-900。
- **Feed 的合同搬进 Feed，平台合同删去四个子路径**（2026-10-29，PG-111 T-110，[#1440](https://github.com/molis-ai/molis-work/pull/1440)，`specs/archive/repository-anti-corruption/slices/pg111-feed-contracts.md`）：`@molis-ai/molis-work-contracts/modules/feed`、`…/modules/signals`、`…/modules/sources`、`…/services/listener-host` 不再导出，按包名导入得 `ERR_PACKAGE_PATH_NOT_EXPORTED`。Feed 的事项、来源、信号与监听合同搬进 `@molis-ai/molis-work-plugin-feed/contract`；`RawEventAdapter`（原在 `…/services/listener-host`）、`RssFetchReceipt`（原在 `…/modules/sources`）改从 `@molis-ai/molis-work-contracts/platform/plugin-source-pull` 取；`ConnectorSignalDraft` 本来就在那里，现在写成六个字段，路径不变。六个错误码改名（kind 与 HTTP 400 不变）：`feed.custom_rss_url_invalid` → `rss.custom_url_invalid`，`feed.source_use_youtube_channel` → `rss.use_youtube_channel`，`feed.source_use_official_reddit` → `rss.use_official_reddit`，`feed.youtube_channel_invalid` → `youtube.channel_invalid`；平台 `sourcePull.plan` 的 `feed.source_query_invalid`、`feed.source_definition_unavailable` 改成 `actions.input_invalid`（Feed 自己的来源登记仍抛那两个 `feed.*`）。按这些码分支的调用方要改。别的插件不要再 import 这些 Feed 类型：按动作 id 调 Feed 的动作、用自己的视图读结果；动作 id、版本、权限与 schema 不变。
- **Feed、Inbox 迁到 Plugin Runtime，下列开放给 MCP 的动作权限集合变宽**（2026-10-28，批 C，[#1327](https://github.com/molis-ai/molis-work/pull/1327)，`specs/archive/repository-anti-corruption/slices/feed-inbox-runtime-plugins.md`）：动作 id 与版本不变，没有动作少权限或被删。MCP 授权要求权限集合与授权时逐项相同，所以已经授权这些动作的 MCP 客户端会显示「能力所需权限已变化」，要在设置页重新授权；固定了这些动作的工作流绑定，要重新确认。
  - 多要 `attention:write`：`feed.content.receive`、`feed.items.disposition`、`feed.items.inbox`、`feed.items.promote`、`feed.items.restore`、`feed.rules.create`、`feed.rules.evaluate`、`feed.rules.preview-judgment`、`feed.rules.update`、`feed.sources.delete`、`feed.sources.sync`、`inbox.entry.status`。
  - 多要 `evidence:read`：`feed.content.read`、`feed.content.receive`、`feed.home.events`、`feed.items.promote`、`feed.rules.evaluate`、`feed.rules.preview`、`feed.rules.preview-judgment`、`feed.rules.recommendations`、`feed.sources.sync`、`feed.subject.read`。
  - 多要 `judgments:write`：`feed.rules.create`、`feed.rules.evaluate`、`feed.rules.preview-judgment`、`feed.rules.update`。
  - 多要 `artifact:write`（捕捉的成果与事项同一次提交）：`feed.content.receive`、`feed.rules.evaluate`、`feed.sources.sync`。
  - 多要 `context-ledger:write`：`feed.items.promote`、`feed.sources.delete`。
  - 多要 `sources:pull_feed`：`feed.sources.delete`、`feed.sources.register`、`feed.sources.sync`、`feed.sources.update`。`feed.sources.sync` 另多要 `sources:pull_connector`、`sources:pull_query`、`sources:read_repository`、`connections:use`。
  - 多要 `feed:read`：`inbox.content.receive`、`inbox.judgment.evaluate`、`inbox.judgment.recommendations`。
  - 启用场景：`scenes.enable:feed.capture` 多要 `attention:write`、`judgments:write`，`scenes.enable:inbox.next` 多要 `judgments:write`。
  - `required_actions`：`inbox.judgment.evaluate` 多了 `feed.items.content`，`inbox.pages.generate` 多了 `feed.items.material`，两者都是新加的 Feed 读取。只授权了这两个 Inbox 动作的客户端，要连同这两个读取一起授权；`inbox.judgment.evaluate` 自己也多要 `feed:read`，见上。

  只给本人的 `feed.connections.status`、`feed.goals.context`、`feed.items.get`、`feed.snapshot`、`feed.sources.disconnect`、`feed.sources.tick` 权限也变宽了，不涉及 MCP 客户端。新加的 `feed.sources.wake` 只给插件，`feed.notifications.receive` 只由平台投递通知时调用，都不给 MCP。
- **收口组合的安装合同正常升版本**（2026-10-26）：`plugins.install.preview@2` → `@3`，输出包含 Home/项目运行范围及集成包的来源；`plugins.installed.list@1` → `@2`，权限输出带当前 `granted`。界面、CLI 和测试改用新合同，旧版本拒绝、不留别名；这两个动作只给本人，没有 MCP 工具，不改产品/插件发行版本。下文原片在未采用时记录的「未再升版本」仅为历史，最终采用版本以本项为准。
- **Coding 与 Shelf 的合同不再在 contracts 包里**（PG-111、PG-095，`specs/archive/repository-anti-corruption/slices/pg111-plugin-contracts.md`）：删掉子路径 `@molis-ai/molis-work-contracts/modules/coding` 与 `…/modules/shelf`，不留转发。`codingResultDocument` 等改从 `@molis-ai/molis-work-plugin-coding/contract` 取，`SHELF_ADMIT_ACTION`、`ShelfItemRecord` 等改从 `@molis-ai/molis-work-module-shelf/contract` 取；调用 Shelf 的 `shelf.items.admit@2` 或 Coding 的 `coding.results.document@1` 的插件，在 Manifest 的 `capabilities.consumes` 写动作 id，用自己的视图经 `services.actions.invoke` 发问，不 import 对方的包。动作的 id、版本、权限与输入输出不变，已固定的引用不受影响。
- **集成插件声明自己的服务与集成，一个 Home 一份登记**（PG-046：FI-3 `c98614235` 与 `claude/ac-registry-pg046`）：Integration Plugin 的 Manifest 新增 `connection_services`（设置页上的卡）和 `integrations`（`kind: "source"` 给 Feed 拉取，`"document_import"` 给成果库导入文档，后者必须写 `document_source` 和 `connection_methods`）。宿主不再写死 GitHub、Gmail、目录连接器，也不再写死 notion、feishu、lark、google-docs 四个文档来源。`PluginIntegrationContribution` 不再直接给 `connector_driver`、`signal_adapter`，改为 `bind(binding)` 按来源返回这一对，可以多给一个 `account(cursor, current_account_label)`，说拉取后账号怎样显示；SDK 的 `definePollingIntegrationPlugin` 相应改成 `createProvider(context, binding)`，并多一个可选的 `presentAccount`。三个集成包不再导出 `githubAccountPresentation`、`gmailAccountPresentation`、`catalogAccountPresentation`。自己写的集成插件要按新写法改：声明服务与集成，令牌引用从绑定里取，不在启动时固定。存量数据不动（来源表与连接记录的形状不变），不需要维护。
- **插件卸载后，连接绑定随最后一处安装清掉**（BL-596，S-71）：同一个插件（同一发布者）在各项目和 Home 里共用一个按安装的连接槽；现在最后一处也卸载时，宿主删掉这个槽，和它在各项目名下的按记录绑定（账号本身不动）。升级后，早先已卸载插件留下的连接绑定会被清掉，重装要重新绑定。只保留私有数据的卸载记录不算还装着；宿主读不全各项目的安装记录时保留绑定并记一行日志。
- **签名的沙箱包可以装进 Home：`plugins.install.preview@2` 的输出多了 `runtime_scope`**（`claude/bl628-sandboxed-home-plugins`，BL-628，S-80、S-84、S-91，设计稿 `specs/archive/repository-anti-corruption/slices/bl628-sandboxed-home-plugins.md`）：沙箱包的 Manifest 现在可以写 `runtime: { scope: "home" }`，签名固定的发布者的这种包装进 Home 的 Runtime（一个实例，所有项目共用，由 Home 的插件宿主在沙箱里承载），不再装进当前项目；预览输出的 `runtime_scope`（`"home"` 或 `"project"`）告诉本人会装到哪。没写 `runtime` 的包行为不变。`plugins.install.preview@2` 的输出只加了一个必有的字段、没有再升版本：版本 2 本身就在这个未发布的版本里（ac-trust T7 升的），还没有任何外部引用固定过它；它也只被本人在安装界面（`user` 受众）调用，读输出的是宿主自己的界面和命令行，加一个字段它们都照常读。契约：`SandboxIdentity.projectId` 现在可以是 `null`（Home 实例的调用没有项目）；`runtimeDeclarationProblems` 与 Manifest 的 `runtime` 字段不变。数据：没有迁移。装进 Home 的包的批准、密钥和提示词登记放在 Home 的库里（`~home` 名下）；停用、卸载走同一条生命周期。已知缺口（BL-710～715）：装进 Home 的包的模型调用、升级与回滚、没有项目的页面入口、设置页的已装插件列表里看不到 Home 包（撤销发布者的入口是 T5b 的，对 Home 包同样生效，但列表要等 BL-715）尚未做。
- **项目库 v8：项目是自己的根，插件的表由插件声明**（`feat/project-library-l1b`，PG-020、PG-021，`specs/archive/plugin-project-database` L1b）：项目库多一张 `project_root`（一库一行，项目本身）和插件的表的账本 `plugin_project_databases`；原来指向 Goals 看板 `boards` 的 11 张表改指 `project_root`；Coding、Feed、Goals、Schedule 的表不再在基线里，改由各自 Manifest 的 `databases.project` 声明，宿主开库时建表、记账本、再打开时核对，不符只停那个插件（Goals 的 31 张表含 `boards` 与治理的 4 张，S8）；`boards` 去掉 `title` 列，外键指 `project_root`，项目名只在项目目录里。原逐版本升级路线已于2026-10-30由用户取消：现行结构保留并归项目库/Feed声明起点1，旧升级工具与结构夹具删除。旧Home整体搬开后新建，真实执行等全部代码就绪后用户另说“开始”；不读取兼容旧数据。
- **Goals 的看板不再有名字，四个动作升版本**（`feat/goals-s8-project-database`，S8，`specs/archive/plugin-project-database`）：`boards` 去掉 `title` 列，项目的名字只在项目目录里；`goals.board.initialize` 由 v1 升 v2（输入只有 `idempotency_key`），输出里带看板的 `goals.snapshot.read`、`goals.contract.read`、`goals.collection.read` 也各升到 v2，直接替换，不留 v1，固定旧版本的客户端要重新发现：MCP 的动作工具名 `molis_work_v1_action_goals.snapshot.read__v1`、`…goals.contract.read__v1`、`…goals.collection.read__v1` 变成 `__v2`；管理 MCP 工具 `molis_work_v1_initialize` 名字不变，不再收 `title`；命令行 `v1 init` 不再收标题；Feed 的 `feed.goals.context` 所需的 `goals.contract.read` 固定到 v2（`feed.goals.context@1` 的输入输出不变，动作合同快照只在它的依赖声明一格上变了；它只给用户入口，仓库里没有固定它的引用，所以不升版本）。快照、目标约定、目标集合和 `board.created` 事件的内容里不再有看板名字，项目长期说明的提示词前缀不再有 “Project: …” 一行。
- **插件 Agent 的连接器接入按会话核对。** 一轮直接调用动作或人点该轮建议，都带宿主核过的原会话；同一插件的另一会话不能继续它准备的接入。升级前在会话里准备但尚未完成的接入，请回原会话重新准备，再继续连接。
- **插件 Agent 的 Goals 提议按会话区分幂等键。** 作者和提交会话取宿主核过的运行记录；同一个幂等键在不同会话里会分别产生提议。升级前已用过的幂等键不再回放旧提议，重新提交前先查看已有提议，避免把同一内容再提交一份。
- **Pages 迁到 Plugin Runtime**：每个项目一个实例；旧 `/api/pages/…` 路由返回 404。`pages.import.preview`、`pages.import`、`pages.artifacts.continue` 的权限集合变宽（加 `materials:read`），已经授权的 MCP 客户端需要在设置页重新授权；动作 id 与版本不变。见 [#847](https://github.com/molis-ai/molis-work/pull/847)。
- **Pages 新建动作升到 2**：`pages.create@2` 加入请求号重放与只在首次创建时返回的撤销版本，替换原来的严格返回合同。固定 `pages.create@1` 的工作流程、绑定和外部插件需重新发现并绑定当前动作；MCP 工具改为 `pages.create__v2`，不保留旧工具别名。HTTP `/pages` 路径不变。
- **签名包的安装预览动作升到 2**：`plugins.install.preview@2` 的输出里，每项权限多了插件写的理由和平台对这项权限的说明（`reason`、`meaning`），预览多了插件在后台常做的事（`jobs`），替换原来只有权限名和是否必需的形状。固定 `plugins.install.preview@1` 的引用须重新选择当前版本，旧版调用明确拒绝，不保留别名。这个动作只给本人（界面和 `plugin install` 命令调它），没有 MCP 工具，MCP 工具名不变；确认安装的 `plugins.install.confirm@1` 与发布者列表不变。
- **助理添加提醒规则动作升到 2**：`assistant.rules.add@2` 接受已安装插件的页面 id，每条规则最多指定 20 个页面。固定 `assistant.rules.add@1` 的动作引用须重新选择当前版本，旧版调用明确拒绝；现有规则、设置页 HTTP 接口和其他提醒动作的版本不变。
- **Agent 会话与一轮的四个读取动作升到 2**（BL-470，`specs/archive/repository-anti-corruption/slices/w5-10-agent-host.md`）：`agent.run.read@2`、`agent.run.wait@2`、`agent.session.read@2`、`agent.subagents.list@2` 的输出里，嵌套对象（冻结的开始、轮次、活动、用量、待答的问题、步骤板、建议、待读输入等）按字段核对类型，不符合的返回被拒；@1 不再登记。固定 `@1` 的动作引用须重新选择当前版本，旧版调用明确拒绝；按合同描述符或 `capability_id` 调用的插件（Coding、插件创作台）不用改。四个动作只给插件调，不涉及 MCP 工具、工作流步骤与绑定。
- **插件的界面词随 Manifest 声明**（batch-40，PG-071）：插件自带的界面文字和英文译文写在 Manifest 的 `messages`、`translations` 里，作者和宿主用 `@molis-ai/molis-work-plugin-sdk` 的同一份 `messageDeclarationProblems()` 检查（上限 `PLUGIN_MESSAGE_LIMITS`）；工作台注册 `PluginRegistration` 不再接受 `messages`。自带界面词的外部插件要把这份表搬进 Manifest，再重新打包安装。
- **六个插件的合同类型从平台合同包移出**（batch-41，PG-111）：`@molis-ai/molis-work-contracts` 删掉 `./modules/form`、`./modules/lingguang`、`./modules/ppt`、`./modules/dataset`、`./modules/todo`、`./modules/pages` 六个子路径，不留转发。它们只是各插件动作的输入输出，现在只在各插件包自己的 `./contract` 里。外部插件不要再从平台合同包取这些类型：按动作 id 调这几个插件，自己声明要读的字段，以动作 schema 为准。
- **删项目时插件的数据只按插件自己的声明删**（batch-41，PG-024，S-86，`specs/archive/repository-anti-corruption/slices/w5-02-registry.md` §2.1）：`PluginRegistration` 不再接受 `project_data`；分区的 Home 库由 Manifest 声明，删项目时平台删掉这个项目在库里的行；Manifest `project_rows` 新增 `files`，平台只删这个项目的行点名的、插件自己文件里的普通文件，别的项目还在点名的文件留着，查不了的文件让这一步失败、下次再删。`ProjectDataDeclaration.purge` 改为必填。自己在注册里写 `project_data` 的插件改成在 Manifest 里声明；内置插件已在本批改完。
- **包描述符不再从合同包和插件 SDK 导出**（batch-42，W5-15，`specs/archive/repository-anti-corruption/slices/w5-15-maturity.md`）：`@molis-ai/molis-work-contracts` 删掉值导出 `packageDescriptor` 和类型 `PackageDescriptor`、`PackageKind`、`PackageMaturity`，`platform/package` 的合同成熟度改名 `ContractMaturity`；`@molis-ai/molis-work-plugin-sdk` 删掉 `packageDescriptor` 与 `MolisWorkPackageDescriptor`。包的成熟度只写在 `docs/SSOT-MATRIX.md`，取值为 `production`、`experimental`、`slice`、`absent`。import 过这些名字的插件，重新打包后 ESM 加载会报错，删掉这些 import 即可，运行时行为不受影响。
- **插件页面读相关助理工作改调动作**（`ac-kernel/pg031-pg057`，PG-057）：隔离的插件页面不能再直接请求 `/api/assistant/related`（宿主返回 403），改调宿主动作 `assistant.works.related@1`（页面经 `invokeAction`），并在 Manifest 的 `capabilities.consumes` 里声明它。插件只能读自己 Manifest 读得回的对象：有对应的 subject reader，且这个 reader 要的权限已授予；读的是页面所在的项目。返回的只有工作的状态和结果链接，不含对话与材料。内置 Todo 已改；外部插件照此改。
- **插件页面请助理回复评论改为交给助理面板**（`ac-kernel/pg031-pg057`，PG-057）：`AssistantPluginMessage`（`molis:assistant-message`）多了可选的 `thread: { thread_id, message_id, draft? }`，`source` 多了外壳从 frame 填的 `plugin_id`（页面自己写的会被覆盖）。插件页面不再请求 `/api/assistant/threads/*`（隔离页面里本来就被拒），而是发一条带 `thread` 的 `suggest`；助理面板画「让助理回复」，人点了才以本人调 `assistant.threads.start@1`，跟进、重试、停止都在助理面板里。`assistant.threads.*@1` 仍只给 `user` 受众。外部插件要请助理回复自己的评论线程，改发这条消息，并提供该对象的 subject reader。
- **非 `host` 等级的代码不在宿主进程里跑**（BL-588，S-75 ⑥，`specs/archive/repository-anti-corruption/slices/bl588-non-host-trust-in-host-process.md`）：`PluginRuntime` 构造选项多了 `inProcess`（宿主自己的代码逐个放行的进程内定义对象）；给了它的 Runtime 在安装、启动与恢复前拒绝 `unsigned` 或 `pinned` 等级配 `execution: "host"` 的定义，错误码是新增的 `plugin.in_process_denied`（`@molis-ai/molis-work-contracts/platform/plugin` 的错误表加一项，快照已刷新；插件 SDK 与公开 API 不变，没有外部调用方要改）。项目、Home、官方集成与开发目录四处生产构造都写 `inProcess`，由 `tests/plugin-in-process-call-sites.test.ts` 钉住；`developInPrivateHost` 只接受 `createPrivateDevelopmentHost()` 建的宿主。不给 `inProcess` 的裸 Runtime 照旧不查，所以单元测试不受影响；测试里往常驻宿主的 Runtime 手工装未签名的进程内定义，要放进 `pluginFixtures.installed`。

### 变化

- **插件的表可以随版本升级**（升级链 U1-f，路线书第 05 批，`specs/archive/upgrade-continuity/upgrade-chain-design.md` §2.4）：Manifest 的 `databases.project`、`databases.home` 多一个可选的 `upgrades: [{ from, sql, reduces_rows? }]`（合同 `PluginDatabaseUpgradeStep`，`@molis-ai/molis-work-contracts/platform/plugin` 的快照已刷新；`HomeStoreDeclaration.library.baseline` 的类型提成具名的 `HomeStoreBaseline`，只多了可选的 `upgrades`）。新程序启动时，平台在升级过程里先升项目库自己，再按插件逐个、各一个事务跑它的段；段只能碰这个插件自己的表，跑完的表必须正好是新声明的样子，否则这个插件整轮回滚、只停它自己（`plugin.project_database.upgrade_out_of_scope`、`upgrade_nondeterministic`、`upgrade_failed`），升级记录里的种类多一个 `plugin_tables`。现在只有随宿主构建的插件能写段：装上的插件的 Manifest 写了 `upgrades`，安装与换版本都以新增的 `plugin.upgrade_steps_unsupported` 拒绝，直到 U4。内置插件的表都还是第 1 版，没有写段，现有的库不变；插件 SDK 的公开 API 没变。
- **签名包装进来的插件可以升级、停用、启用、卸载**（`claude/ac-trust-bl623`，BL-623，S-84）：同一个插件、同一个发布者的更高版本的包，经原来的预览与确认就是升级（安装与数据保留，清单要声明能从当前版本升）；新增三个只给本人的动作 `plugins.installed.disable@1`、`plugins.installed.enable@1`、`plugins.installed.uninstall@1`，项目设置的「插件」页有对应的按钮。此前这类插件只能先卸载再装。回滚仍不支持。
- **插件的可选权限能在项目设置里逐项开关**（PG-002，S-94）：新增动作 `plugins.permissions.set@1`（只给本人，非破坏性，已发布的动作都没有变形状）；同批新增的 `plugins.installed.list@1` 的每项权限带 `granted`。个人空间里自己运行的插件有同样的开关：新增 `plugins.home.permissions.set@1` 与 `plugins.home.installed.list@1`（范围 `home`，BL-700），项目设置的插件页把它们列在项目的插件下面。关掉一项会让运行中的插件重启一次，在途的调用在下一次写被拒；放宽 `actions:delegate`、`network:*`、`secret:*`、`model:invoke` 前页面先确认。
- **外部集成插件的沙箱包（BL-530 第一部分，`claude/ac-registry-bl530`）**：沙箱包多一种集成包，只有 `manifest.json`、`contract.json`、`plugin.mjs`，清单是 Integration Plugin 的（`kind: "integration"`），合同只有平台定的 `integration.health`、`integration.poll` 与可选的 `integration.account`（contracts 的 `SANDBOX_INTEGRATION_OPERATIONS`、`SANDBOX_INTEGRATION_CONTRACT`）。拉取时用来源的账号经保留的槽 `source`，只在这一次调用里（S-95）。连接服务的声明多一个可选的 `origins`：只给签名沙箱包里平台请求表没有的服务写；宿主构建的插件写了会被登记拒绝。SDK 多导出 `pollingIntegrationBinding`（`definePollingIntegrationPlugin` 每个来源用的那一份读法，宿主的沙箱代理也用它）。都是新增，现有插件不用改。
- **外部集成包装进 Home（BL-530 第二部分，`claude/ac-registry-bl530`）**：集成包照 BL-628 的预览、确认装进 Home，代码在 Home 的沙箱实例里跑，运行时由 Home 交给集成登记（`IntegrationRegistry.attach/detach`，登记自己的 Runtime 仍只装内置），停用、卸载、Host 关闭时放掉。预览与确认都拿包的 id 对登记查撞（`plugin.integration_declaration_conflict`），`plugins.install.preview@2` 的输出多一个可选的 `origins`（集成包写的来源，BL-691）。**升级须知**：集成包的清单现在要写 `runtime: { scope: "home" }`，且只声明一个来源和它的一个服务；第一部分做的集成包（还装不进 Home）照此改清单。`PluginInstallService.preview` 改成异步。
- **合作源码许可**：Molis Work 项目代码（含 SDK、contracts 与内置插件）从 MIT 声明切换为 [Molis AI Cooperation Source License](../../LICENSE)。合作方可在约定范围内阅读和参与开发；对外销售、提供收费服务或转授权须事先取得实际著作权人或其合法授权代表的明确书面授权。Molis AI 的主体公司尚未设立，未来公司须取得相应权利或授权。第三方许可、独立工作成果以及旧版本已合法授予的权利保留；本条不追溯改变过去的发行物。

## [0.1.0] - 统一起点候选，未发布

### 升级须知（需要动手）

- **产品与内置插件复位 0.1.0（N34）。** 按用户 2026-11-02 决定，根产品、桌面端、宿主和全部现行内置 Manifest 一起复位；63 个私有工作区包仍为 0.0.0，独立插件、示例及上游版本保留原归属。装过 0.3.0 的开发机随约定的真实 Home 重建窗口手动重装，不能把版本数字变小当成可直接打开旧数据的证明。
- **旧同名发布已经释放，新候选尚未发布。** 旧 GoalBoard `v0.1.0` release 及同名 tag 已于 2026-11-06 按追加授权删除并核实；不影响 v0.2.0 或历史许可。本候选的最终构建、清单摘要、登记和隔离安装另验。开发机的真实 Home 已于 2026-11-07 干净重建到 0.1.0，见[检查清单第 4 节](CHECKLIST.md#4-真实-home搬开后干净重建)。范围与待验项见 [v0.1.0.md](v0.1.0.md)。

## [0.3.0] - 2026-10-16（历史候选，未发布）

本节固定记录 v0.2.0 之后至 main `aadce77ac` 的原候选，已由上面的 0.1.0 复位计划取代。以下库版本、升级步骤与清单数量均保留当时含义，不代表当前源码或真实 Home 的状态。原发布范围与实际验证见 [v0.3.0.md](v0.3.0.md)；现行版本与重建步骤以 [CHECKLIST.md](CHECKLIST.md)为准。

### 升级须知（需要动手）

- **Goals 当前错误合同**：事件、目标、规划、树提案和决定错误统一以 `goals.` 开头；HTTP/MCP 保留消息、kind、owner 详情和真实调用编号。规划影响/关系图检查、树检查/决定动作改为 v2，固定旧动作版本的客户端须重新发现并授予当前动作；业务事件类型与历史事实不变。

- **改名。** 产品名从 GoalBoard 改为 Molis Work（`9824f6e6`，2026-09-15；v0.2.0 的 tag 仍是旧名）。npm 包 `@adeptify/goalboard` 现在是 `@molis-ai/molis-work`；命令 `goalboard`、`goalboard-mcp`、`goalboard-web` 现在是 `molis-work`、`molis-work-mcp`、`molis-work-web`；默认 Home `~/.goalboard` 现在是 `~/.molis-work`；环境变量 `GOALBOARD_*` 现在是 `MOLIS_WORK_*`，代码不再认旧名；MCP 工具名前缀 `goalboard_v1_` 现在是 `molis_work_v1_`。按旧名写的 Runtime 接入配置不再有效（MCP 会报「MCP 宿主没有提供 Runtime 标识」），要用产品自己的 Runtime 接入流程重写（「设置 → AI 与执行工具」）。
- **每个库只认一个当前版本，不就地升级。** 项目库、目录库、会话库和 Home 级的库各留一份当前建库代码加版本号，版本不符就拒绝打开（#255、#260、#261、#264、#265、#267；有特殊处理的见检查清单）；v0.2.0 里按序执行的数据库迁移链和 V3 导入已经删除。v0.2.0 的目录库是 10、会话库是 5，现在分别是 22 和 7；各库现行版本见 [CHECKLIST.md](CHECKLIST.md) 第 3 节。所以 v0.2.0 的 Home 不能直接用新版本打开，产品里也没有随发行的升级工具：要保留数据，发布者按检查清单第 4 节先备份、在副本上演练，再做一次性维护。
- **`board_id` 全部改为 `project_id`**（#287）：存储列、平台自己存的 JSON 键、索引名（项目库 v6、Functions v3、目录库 v21）、命令行参数 `--board-id` 改为 `--project-id`。Casebook 对接随后已移除，见本版「移除」。
- **MCP 只留一套工具**（#269）：连接工具加用户授权的动作工具。动作工具只在用户给这个客户端、这个范围逐项授权后出现，授权存在 `config/mcp-tools.json`（`version` 2；其他版本明确拒绝读取并保留原文件，须修复后恢复）。工具清单见 [docs/mcp.md](../mcp.md)。Runtime 要加载新版 MCP 与 `goal-advance` Skill 并新开 Session。
- **根包不再导出代码**（#262）：v0.2.0 的 0.1.x 根 SDK 已删，`@molis-ai/molis-work` 只提供命令和打包内容。
- **凭据只在「连接」里**（#273、#275）：模型、图片服务、TypeSafe 的密钥只从连接读取；Feed 的 Gmail 按邮箱安装、单账号默认安装、旧引用镜像、Notion 旧槽位删除。
- **旧历史删除。** 事件模型之前的运行、领取、依据、评审等旧历史连表带显示删除（#268）；治理的旧提案三张表删除（#263）；Goal 的风险、合同修订与退役提案条目删除（#272）。
- **内置插件一律跟宿主的构建**（#237 起，2026-10-08 补全）：随宿主发布的内置插件（监督器条目标 `bundled`）启动时，安装记录和宿主这个构建的清单只要有一点不同，Runtime 就把记录改成当前构建的清单，保留 `install_id` 与私有数据，也不再恢复旧发行物。不同包括版本更高（#237 起）、版本更低、版本相同而清单内容（摘要）变了；后两种以前 Runtime 不跟，已装的旧代码继续悄悄跑，旧发行物的存档不在时插件启动失败。授权：内置插件拿到新清单声明的全部权限，必需的和可选的都给，不再声明的去掉（用户 2026-10-10 的决定，W3-06 B；此前是「保留仍声明的、补上必需的」，可选权限不会自己补上）。安装时和每次启动时都是这样，条目自己传的 `grants` 对内置插件不起作用，记录缺了清单声明的任一权限就在启动时补齐，同一构建也一样；内置插件的权限不能逐项关掉，「可选」只表示缺它时插件仍能做一部分事。已装的 7 个 Runtime 内置插件权限本来都是必需的，没有变化。为旧版本写的「可从旧版本升级」名单已删除；第三方与生成的插件不变，规则一字没改。0.3.0 的发布 PR 再把内置清单版本改成产品版本，见 [POLICY.md](POLICY.md) 第 7 节。

- **目录库 v22：删除项目的所有者步骤**（`fix/project-deletion-owners`，#325）。目录库多一张表 `project_deletion_steps`，版本由 21 升到 22。新构建拒绝 v21 的目录库（`catalog.unsupported_schema`），做完维护后只认 21 的旧构建又拒绝 v22（`catalog.reader_too_old`）。真实 Home 已于 2026-10-09 维护（维护四）；别的 v21 Home 要先做一次一次性维护：`tests/fixtures/catalog-maintenance-v22.sql`（已删，从 Git 历史 `bccdcee17` 取），一个事务，版本或表不符就整体回滚；流程与演练记录见 [防腐整理 spec](../../specs/archive/repository-anti-corruption/spec.md) §4.1 的维护四。
- **项目库 v7：删除 Casebook 的五张表**（`chore/delete-casebook`，#369；真实 Home 已于 2026-10-10 维护，Home 安装版同日用含它的 main 构建（`72137e89a`）重装，安装版 MCP 列出 18 个项目（只读目录库；新构建还没有打开过 v7 项目库），维护工具已删，从 Git 历史 `9fba2db43` 取）。项目库版本由 6 升到 7，少了 `casebook_interaction_scopes`、`casebook_interaction_facts`、`casebook_goal_contexts`、`casebook_interaction_audit_keys`、`casebook_interaction_actions`。新构建拒绝 v6 的项目库（`storage.schema_version_mismatch`；恢复报 `project_recovery_unsupported_schema`），只认 6 的旧构建拒绝 v7。**真实 Home 要先做维护六**：`tests/fixtures/project-maintenance-v7.sql`（一库一个事务，具名 CHECK：版本是 6、表正好是 v6 那一套、Casebook 的表列对、没有视图和触发器；删 5 张表、版本改 7，否则整体回滚），演练用例 `tests/project-maintenance-v7.test.ts`；做完以后这两份工具删除，要用从 Git 历史取。`config/casebook.json` 不再被读取，Home 里留着的是残留。
- **命令行和管理 MCP 不再有默认数据库路径**（`fix/orphan-resources`，#345）：以前不给路径就用按当前目录算的 `.molis-work/molis-work.db`，在 `$HOME` 下运行会在真实 Home 旁边悄悄建出一个多余的库。现在命令行的 `--db` 必须给（缺、空，或后面直接跟另一个参数，都在建任何文件之前报错），管理 MCP 的 `initialize`、`event_decide`、`goal_tree_decide` 必须给 `database_path` 或设置 `MOLIS_WORK_DATABASE`（否则 `mcp.path_required`）。依赖旧默认路径的脚本要显式写上路径；Web 服务找不到库时的提示也改为 `molis-work v1 init --db <路径>`。
- **炼金术士搜索库有了版本 1**（`refactor/version-unversioned-stores`，#346）。这个库原来没有版本（`CREATE TABLE IF NOT EXISTS`），现在和别的库一样经 `applySqliteBaseline`：新建的带版本 1，有表没有版本的旧文件新构建拒绝打开（`storage.schema_version_mismatch`，只影响该项目的炼金术士搜索，不影响宿主启动）。同一个 PR 也给实验插件的私有库盖了版本 1，实验插件随后在 2026-10-10 删除（见下条），那一份不再需要。真实 Home 已于 2026-10-09 维护（维护五）；别的 Home 若有 `alchemist/projects/*/search.sqlite`，要先做一次一次性维护再用新构建（工具已删，从 Git 历史 `bccdcee17` 取）：`tests/fixtures/store-maintenance-alchemist-search-v1.sql`；它只写 `PRAGMA user_version = 1`，不动表和行；窗口里的步骤由同目录的 `store-maintenance-run.sh`（先演练、再备份后盖章）和 `store-maintenance-verify-open.mjs` 承担，流程见 [防腐整理 spec](../../specs/archive/repository-anti-corruption/spec.md) §4.1 的维护五。只认旧代码的构建不看这个版本，所以先维护、后升级最稳：唯一的窗口是新构建在维护之前打不开该搜索库。
- **工作区读取只剩一个 id，Files、Git、Coding 多了必需权限 `workspace:read`**（W2-09，#348）。typed 能力 `projects.workspace.file.read.v1`、`projects.workspace.git.read.v1` 已删，每个读只剩动作 `projects.workspace.files.read`、`projects.workspace.git.inspect`；Files、Git、Coding 在清单里声明并持有 `workspace:read`，经 `capabilities.consumes` 和 `services.actions` 调它们，Files 与 Git 里依赖读取的 10 个动作（`files.directory`、`files.open`、`files.capture`、`files.side.entries`、`files.side.content`、`git.state`、`git.select-diff`、`git.summary`、`git.pr-support`、`git.conflict`）多了 `required_actions` 和权限 `workspace:read`。已经装过这三个插件的 Home 不用动手：启动时清单跟当前构建，必需权限自动获得。**外部 MCP 客户端不用重新授权，也不受影响**：这 10 个动作绑定的是本机用户的个人浏览状态（`bindOwnerPluginAction`），调用者的 `actor_id` 不是本机用户时一律是 `actions.owner_mismatch`，改动前后 MCP 客户端都调不了它们（`tests/files-git-actions.test.ts`）；客户端读工作区只用上面那两个读动作，受众、权限（`workspace:read`，逐项精确授权）都没变。插件创作台的能力板不再把这 10 个动作列给生成插件（有 `required_actions` 的动作按「依赖其他能力」暂不开放），没有能用的功能被拿走：生成插件以 `plugin:<id>` 的身份调用，这些动作本来就拒绝它（`actions.owner_mismatch`）。读文件动作的入参 `kind` 多了 `bytes`（整份文件，图片与 PDF 预览），它对所有调用方的目录都可见，但宿主只放行宿主运行的、把这个动作写进 `consumes` 的插件，其他调用方（包括生成插件）收到 `actions.forbidden`。
- **实验插件删除**（2026-10-10 用户决定，`chore/delete-experiments`，#370；真实 Home 的维护六数据部分已于当天做完，新构建打开 v7 项目库的收尾核对还没做，见 [CHECKLIST.md](CHECKLIST.md) 第 4.3 节「做完核对」）：插件 `io.molis.work.experiments`（界面「实验」）整个移除，不留兼容读取；决定要求「删掉的 PR 合入后立刻维护」，所以带这个构建的 Home **必须先做维护六**（[CHECKLIST.md](CHECKLIST.md) 第 4.3 节的维护六）再装新构建。维护六把 Home 里的 `plugins/experiments/`（`private.sqlite`、`-wal`、`-shm`，里面是实验和多模型对比结果）整个搬到 `~/molis-work-backups`，并在备份拷贝上只读数它留在别处的残留行（连接器绑定、项目的插件隐藏记录与添加、移除事件、MCP 授权、工作流步骤、助理与放置里的关联、搜索索引），报告后经用户批准再清；没做维护就装新构建也能启动，新构建不再读这个目录，残留只是不再有用。历史调用记录 `logs/action-calls.jsonl` 里的 `experiments.*` 行保留。 本机跑过实验插件的检出里若还有 `.experiments-runtime/`（Laya 虚拟环境、隔离 Home 与私有结果），它不再被忽略，请手动删掉，别提交。
- **7 个运行平台内置插件的能力来源编号改成插件名**（用户 2026-10-10 的决定，W3-06 C）：Characters、Shelf、Coding、Files、Diff、Git、Text Stats 原来以安装编号 `plugin-install-<哈希>` 登记动作，现在和其他内置插件一样用插件名（`io.molis.work.coding` 这样）；创作台生成的、开发中未签名的和第三方插件仍用安装编号。“随宿主发布”只由宿主自己的启动名单说了算（标 `bundled` 的条目），插件的 Manifest 声明了内置插件的名字也拿不到它。合同上：`ActionProvider` 多一个可选字段 `plugin_install_id`（Runtime 的登记总带它，说明读哪一份安装的授权），`bindOwnerPluginAction` 的嵌套复查按它找插件自己的那条登记；动作合同快照里这 7 个插件 62 个动作的 `registered_provider` 由安装编号改成 `plugin_id`（动作 id 与版本不变）。`PluginRuntime` 的构造选项 `actions` 多一个可选的 `providerId`。**指向旧编号的存量记录对不上新动作，真实 Home 要先做维护七**（开发机的真实 Home 已于 2026-10-11 核对：没有要改的记录；维护工具已删，从 Git 历史 `9f9bda551` 取）：MCP 逐客户端授权、工作流步骤、角色草稿里选好的能力、Coding 会话里选好的能力，以及助理库里的卡片、可撤销操作、后台任务和两项能力设置；工具、范围和步骤见 [CHECKLIST.md](CHECKLIST.md) 第 4.3 节。已发布的角色版本是固定的，工具不改，草稿改好后在「设置 › 角色」重新发布一次；搜索索引会自己重建。工具还会列出它的规则不认识的地方（SQLite 库和所有 JSON、JSONL 文件里的旧编号），并点名它看不见的：加密的运行记录（Agent 轮次冻结的能力引用在里面）；所以进窗口前要让等批准或暂停的 Agent 轮次结束，否则它们窗口后恢复时调这 7 个插件的动作报 `actions.missing`。

### 新增

- **Issue**：个人问题记录、整理与重新整理，跨项目共享（#395、#396、#520、#521）。
- **助理与 Coding 的输入和上下文**：输入回执、同键重发、补充输入与恢复报告；输入上方的上下文条；Coding 回合可给出操作建议（#552、#554、#564、#571、#573）。
- **Pages 评论与上下文落点**：文档评论线程、把当前材料写入选定位置；Pages 库基线由 1 变为 2。

- **项目到达流程**：项目选择页、开场、Welcome 与新建项目引导（#159）；首页一屏（#147）。
- **插件切换器**：Feed 与 Coding 的添加、移除也就地生效，不再整页刷新（#171）；插件通知并入底栏「需要你看看」，标题栏不再有第二个铃铛（#140）。
- **系统助理**（#98）：页面带着准备好的操作卡开工作（#105）；开发者诊断页「助理与执行服务」（#121）。
- **记忆系统**（#130）、**系统级搜索**（#96）。
- **侧栏与情境交互**：平台侧栏（#118）；Pages 选中内容在底栏出动作，点击后按冻结范围预览并写回（#119）。
- **成果库**：从本地文件和已连接文档导入 Artifact（#80）；收尾时把成果库里的版本记为 Goal 的交付物（#205），助理、Coding 等可以提议交付物、由用户在收尾时确认（#208）；「被谁引用」列出助理工作和正文里链接了这一版的文档（#222、#225）；成果版本可以「交给助理」「交给 Coding」（#226），可以作为工作流一次运行的起点（#228）；Goal 只留一个「加输入」（#230）。
- **插件**：Coding App 与 FlyLeaf 的插件族（#62 起）；Alchemist、Cognia、插件创作台和 Coding 工作台（#81）；本机图片生成（Images）、Jelly 把日历、笔记和素材收成个人插件（#80）；项目能撤下插件（#82）。
- **模型设置**：在模型设置页填写钥匙，并从未配模型处直达（#90）。

### 变化

- **统一产品版本 0.3.0**：桌面端、宿主与全部内置插件 Manifest 同版；工作区包仍为私有 0.0.0，官方集成和第三方插件独立编号。
- **插件运行与 AI**：Form 接入 Plugin Runtime；Manifest 方法生效；Prologue 更新到 main `e4afd1a7` 的合成包，恢复按需发现工具（#551、#562、#581）。
- **工作台与宿主**：共用 Coding 客户端、减少注意力轮询、构建和浏览器测试按机器槽位排队、宿主部分启动失败时仍能正常关闭（#555、#578、#584）。

- **管理 MCP 复用 Goals 动作**（W3-07 PR-4）：`initialize`、`event_decide`、`goal_tree_decide` 经 Host 现有管理工厂，以本机这个人和原 management 出处各调用一个 Goals 动作，消除 typed 业务的重复结算。工具名/schema、成功 JSON、身份拒绝、显式路径与幂等键不变；真正进入动作才留单一行与 Host 编号，前置拒绝可无行、无号。

- **工作台是唯一的外壳**：插件只提供内容、挂在工作台的位置，不出自己的整页、不开第二个浏览器标签页（#176、#177、#186、#187、#193、#195、#197、#198）；门禁 `tests/shell-page-gate.test.ts` 在 CI 里跑（#196）。
- **Soft Workbench 全局升级**（#101）；页面动线与导航（#114）；Characters 只在「设置 › 角色」（#141）。
- **收想法只在灵光**：Jelly 去掉灵感页，灵光接上导入文件、读取链接和转成 Jelly 笔记（#153）。
- **删除项目时，各数据所有者一起清、可重试**（`fix/project-deletion-owners`，#325）：Pages、Form（含全部回答）、Dataset、PPT、Workflows、Todo、Functions、灵光、Images、炼金术士、插件创作台、记忆、助理工作各自清掉按项目保存的数据；删除回执里每个所有者一步，失败的步骤保持 pending，用同一个删除请求重试，运行中的 Web 服务也会接着做完；确认框列出会一起删的数据。
- **「卸载并清除用户数据」也清掉「讨论」库**（W2-12，防腐 spec 决定 4 与决定 20；`fix/im-home-registration`，#349）：右栏「讨论」页签的群聊与 Thread 存在 `server/server.sqlite`，以前它不在 `PERSONAL_HOME_SQLITE_STORES` 里，`uninstall --purge-user-data` 会留着它。现在 `server` 登记进这份名单，确认后的清除会永久删除整个 `server/` 目录（群聊正文、成员显示名、房间邀请令牌）；普通卸载仍保留。备份表同时登记这个库：必备份，副本因含明文房间邀请令牌按密钥对待，见 [HOME-DATA.md](../system/HOME-DATA.md) 3.4。`server` 包由基础包改归业务包，SSOT 对应行同步。
- **调用记录每行带诊断编号，被拒绝的调用也记一行「未执行」**（用户 2026-10-10 决定，W3-01 B）：`logs/action-calls.jsonl` 里每个命令一行，读取只在失败时记，处理器之前就被拒的调用（取消、撤权、停用、无权、输入不合、限流）记一行，只记谁、什么动作、结果与错误码，不记内容（输入、返回、动作给的错误信息都不记），失败的读取同；每行带这次操作的编号。没有编号的旧行不再显示，文件下次整理时去掉（不需要动手，也不写迁移）。硬规则「被取消、撤权、停用的调用不再写任何记录」改写为只管业务记录。页面自己找项目没有的插件的区域（Feed、Inbox、Schedule、Artifacts，含 Feed 的定时拉取）时得到的「未启用」是它要的答案，不记行，但只免这一次调用自己的拒绝，处理器再调的被拒了照常记，免记也只在页面自己那次调用还没结束时有效。执行过又失败的命令照旧另存一句错误信息（至多 200 字），其中带合同校验错误码（`actions.input_invalid`、`actions.output_invalid`、`actions.output_invalid_after_effect`）的只存到第一个「：」为止，不存字段路径。
- **插件的 HTTP 路由按失败的种类答，响应体只有一种**（W3-02 C，`refactor/route-binders-in-sdk`）：`bindPluginActionRoute` 与 `bindOwnerPluginAction` 从合同包 `@molis-ai/molis-work-contracts/platform/actions` 搬进插件开发包 `@molis-ai/molis-work-plugin-sdk`（签名不变；合同包不再导出它们，旧的导入路径直接失效）。经 `bindPluginActionRoute` 绑定的路由，动作失败时状态由错误的 kind 定，响应体是 `{ error, code, details? }`：`actions.scope_mismatch`、`actions.plugin_disabled` 等答 403，`actions.connection_required` 答 503，没有我们的码的错误答 500 `actions.execution_failed`（以前一律 400）；路由自己的请求映射函数拒绝请求答 400 `actions.input_invalid`；Files、Git、Diff 里「请求与当前状态对不上」的拒绝（工作目录变了、参数无效等）带主人码 `files.invalid`、`git.invalid`、`diff.invalid`，状态仍是 400，Shelf 的材料检查带 `shelf.invalid`（Host 里 Coding 成果进 Shelf 的检查带 `coding.shelf_material_invalid`）。Plugin Runtime 路由器自己的四种拒绝（以前是 `plugin_route_permission_denied`、`plugin_not_enabled`、`plugin_unavailable`、`plugin_route_unbound` 四个裸字符串）改答 `actions.forbidden`、`actions.plugin_disabled`（404 变 403）、`actions.plugin_unavailable`、`actions.execution_failed`，页面外层对「项目没有启用该插件」答同一个码和同一句话；Coding 设置页的「为当前项目启用 Coding」按钮据此判断。读 `plugin_not_enabled` 的插件页面脚本要改读 `actions.plugin_disabled`。
- **页面答复带诊断编号**（W3-01 C）：网页服务给每个请求、每次后台拉取和每个定时器各一个调用编号；JSON 答复只在这次操作在调用记录里留了行时带它——响应头 `x-molis-work-call-id`，状态码 400 以上且体带 `error` 或 `code` 时，体里再加 `call_id`。没留行的答复（鉴权拒绝、读成功后由路由自己判的 404）什么都不带；请求头里自带的同名头不读。只多了可选的头和可选的字段，调用方不用改；MCP、助理、Agent、命令行的编号和界面上的显示是 W3-01 的后续片。
- **「设置 › 诊断」按诊断编号查找调用，「能力 › 调用记录」每行显示诊断编号**（用户 2026-10-10 决定，W3-01 F）：诊断页最上面多了「按诊断编号查找」，粘贴诊断编号（六个字符起，不分大小写）就列出这次操作留下的每一行：时间、做了什么、谁做的、结果与错误码、所在项目和到该项目调用记录的链接；没填时列出各项目最近 20 条失败或未执行的调用。调用记录每行有「诊断编号 xxxxxxxx」按钮，点一下复制完整编号；宿主自己发的调用写「Molis Work」，不再写成「你」。错误详情里的「诊断编号」按钮随共用请求助手（W3-10）出现：设置、项目设置、引导等页面和工作台里已迁的部分（见下一条）有；工作台的导航、助理底栏和插件客户端的报错详情还没有，那里先从调用记录或响应头里复制编号。内核不再导出 `shortCallId`（只有测试用它），给人看的短形式在 `@molis-ai/molis-work-ui-host`。
- **设置、侧栏里的报错：断线时说人话，查得到的失败带诊断编号**（用户 2026-10-10 决定，W3-10-1b）：工作台里设置各页（模型、提示词、助理、记忆、诊断、常驻服务、项目与项目说明、Runtime 接入预览）、右栏（含浏览器与文件）、设置目录、后台任务和插件通知，请求改走同一个共用助手。连不上本机服务时，读取说「连不上 Molis Work 服务，请稍后重试」，保存说「不知道这次操作有没有完成，请刷新后核对」（填的内容保留、不自动重发），不再显示浏览器的英文原话；记忆页和项目说明里记进调用记录的操作失败，错误旁多一个「诊断编号 xxxxxxxx」按钮（点一下复制完整编号，到「设置 › 诊断」查），带编号的错误吐司停约 8 秒、指着时不消失；模型供应商、提示词、助理能力与用量、常驻服务等不进调用记录的设置修改失败不显示编号。「设置 › 诊断」「能力 › 调用记录」里的诊断编号按钮复制后变成「已复制」，不再另弹「引用已复制」。错误吐司不再缩成半个窗口宽：它按文字宽度、最宽到窗口两边各留 16px，手机上放不下时「诊断编号」按钮排到消息下面（用吐司自己的字色加下划线），在手机与粗指针下这个按钮（吐司里与错误区域里）是 44px 的点按目标；设置页单独打开时的吐司也从屏幕右半边的宽条改成贴右下角的窄条。工作台主程序的 `molis-work-workbench.js` 没有变大（比之前小 135 字节）。
- **MCP 的错误与命令结果带诊断编号**（W3-01 D）：MCP 进程给收到的每条消息一个调用编号，经本机网关转发的 `invoke` 把它写进请求体的 `call_id`，常驻 Host 在同一个编号下写调用记录；工具失败时错误文本末尾的 JSON 带 `call_id`，留了行的命令成功时结果的 `_meta["molis-work/callId"]` 带它，读成功不留行、什么都不带；客户端在 `_meta`、工具参数、请求头里自带的编号不读。**升级须知（不留兼容）**：网关的 `invoke` 现在必须带小写 UUID 的 `call_id`，`discover` 不许带，旧版本的 stdio MCP 进程调用动作会被新版常驻 Host 以 `actions.input_invalid` 拒绝，把 MCP 进程换成同版本重启即可；对 Runtime 和 MCP 客户端只多了错误 JSON 里可选的 `call_id` 与结果里可选的 `_meta`，不用改。助理、Agent 和命令行已由 W3-01 E 接通；调用记录与诊断页已有编号显示（W3-01 F），错误详情继续随 W3-10 的后续片。
- **助理、Agent、定时任务、命令行和生成插件的调用也有编号**（W3-01 E）：助理或 Agent 的每一轮开始时宿主给一个调用编号，这一轮的所有工具调用同号，也写进这一轮的冻结记录（`frozen.call_id`，记在 Molis Work 自己的记录里，不交给 Prologue）；人在页面发消息开的一轮与那次请求同号，定时任务到点跑的一轮与那次 tick 同号；命令行每条命令一个；创作台生成的插件在沙箱里发起的调用与调起它的操作同号。只多了可选字段，调用方不用改；MCP 的编号由 W3-01 D 接通；调用记录与诊断页已有编号显示（W3-01 F），错误详情继续随 W3-10 的后续片。
- **场景绑定一套模型**（#279）；会话表为唯一来源（#277）；判断方式四种、复审状态两种（#278）。
- **生成插件只走统一能力目录**：工作室目录之前的能力和内联模型要求删除（#284）。

### 移除

- **Casebook**（用户 2026-10-10 决定，以后重做）：宿主子系统 `apps/local-host/src/casebook/`、`/casebook/v1/` 通道、typed 能力 `io.molis.work.casebook.*`（5 个）、对外合同 `molis-work.casebook.*` 与它的 JSON Schema、参考客户端 `@molis-ai/molis-work-casebook-client` 的打包脚本与说明、`config/casebook.json` 的读取、`LocalHost` 的 observation 钩子、项目库里的 5 张表。外部 Casebook 插件不再有可对接的宿主接口。
- 类型化宿主能力 `projects.workspace.file.read.v1`、`projects.workspace.git.read.v1` 和合同里的 `readWorkspaceFileCapability`、`readWorkspaceGitCapability`（W2-09）：每个工作区读取只留动作 `projects.workspace.files.read`、`projects.workspace.git.inspect`。
- 0.1.x 根 SDK（#262）；数据库迁移链与 V3 导入；其他已确认不再需要的兼容路径，源码里的兼容标记按文件计数、只许减少（#283、#285、#289）。
- 实验插件（2026-10-10）：包 `@molis-ai/molis-work-plugin-experiments` 和它在宿主里的接线（15 个动作 `experiments.*`、`/api/experiments/*`、私有库打开代码与基线 `EXPERIMENTS_PRIVATE_BASELINE`）；本地 `grok` 命令行和 `laya` 检查点的调用（登记在 `docs/system/CALL-CHAINS.md` §10.1 的例外随之删除）、Python 工作进程 `apps/local-host/tooling/experiments/`、插件手册 `docs/experiments/`；目录条目、插件图标与调色、页面资源 `/assets/molis-work-plugins/experiments.js`。TypeSafe 连接现在只给 Functions 用。合同 `@molis-ai/molis-work-contracts/modules/functions` 的 `TypeSafeEvaluateResult` 去掉可选字段 `usage`（只有实验插件读它；`@molis-ai/molis-work-module-functions` 的提供方不再解析 TypeSafe 响应里的 `usage`），Functions 自己的调用方不受影响。

### 开发流程

- 健康门禁：巨大单元、测试引用包内部、vendored SDK 份数、就地补表、spec 状态句、兼容标记，CI 里对照 merge-base 比较（#179、#293）。
- 本节所属的版本与发布策略：[POLICY.md](POLICY.md)、[CHECKLIST.md](CHECKLIST.md)，`scripts/verify-release-versions.mjs` 在 CI 里跑。

## [0.2.0] - 2026-09-11

已发布的 GoalBoard 历史版本，保留当时 MIT 许可及已合法授予的权利。事件工作流与 Runtime 简化：Goal 详情收敛为当前整体进展、时间线和事件阅读；Runtime 工具从 57 个收敛为 35 个，移除旧 Claim、Run、Evidence、Review、Draft Dialogue 入口；事件类型可以演化，人工验收要求真实保存；安装器校验源码与构建产物一致。完整说明见 [v0.2.0.md](v0.2.0.md)（正文里「旧项目有数据库升级路径」一句对今天的 main 已不成立；现行 0.1.0 候选按上面的升级须知干净重建）。当时未提供公开 macOS 安装包，仍须按现行发布流程完成 Developer ID 签名与 Apple 公证。

[Unreleased]: https://github.com/molis-ai/molis-work/compare/v0.2.0...HEAD
[0.1.0]: v0.1.0.md
[0.3.0]: https://github.com/molis-ai/molis-work/compare/v0.2.0...aadce77ac5d35ca08c27624a4e38aaeb4244cde7
[0.2.0]: https://github.com/molis-ai/molis-work/compare/v0.1.14...v0.2.0

当前实现补充（质量审查第51批，QEA-84–86／117）：新认可改为同连接 ATTACH 两库单次原子提交，主干既存 `commit-intents` 仍幂等恢复，不再生成新意向。见 `specs/quality-experience-audit/spec.md` 第51批；本次验证独立记录，不延伸上列历史验收结论。
