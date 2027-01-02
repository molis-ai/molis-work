# 114-4 · 改已装的插件、恢复与导出：方案

状态：**主线 2026-12-30 已定**（[决定 150](../post-anticorruption-roadmap/reference/decisions.md#decision-150)），样稿第三版同日定稿。⓪、① 已合入，② 做好了（各见第 6 节）。做法对着 `origin/main`（`a45ddf09fc`）和当天合入的 [molis-work#4749](https://github.com/molis-ai/molis-work/pull/4749) 逐处查过，再请两位没参与写的评审分别对代码和对审查 Skill 挑过两轮错，查出的都改在下面。除了写明「实测」的，结论都来自读代码。范围见 [114 批](../post-anticorruption-roadmap/reference/batches/114.md#batch-114-item-4)，样稿见[整体设计](../../docs/design/whole-product/README.md#studio-114-4)。

第 1 节是定下来的事；第 2 节是一次修改从头到尾；第 3 节是每一步怎么做；第 4 节是边界情况；第 5 节逐条对审查 Skill；第 6、7 节是分几个 PR 和怎么验。

几个会反复出现的词：

| 词 | 意思 |
| --- | --- |
| 空间 | 我的工作台，或一个项目。同一个插件在每个空间各有一份自己的数据 |
| 旧表、新表 | 插件存东西的格子。样子要变时，旧的不动，另建一张新的 |
| 抄 | 把旧表里的一条放进新表。旧表那条还在 |
| 副本沙箱 | 单独一间，放着你数据的副本，新的一版先在里面试。用完就删 |
| 确认单 | 平台画在插件外面的那张单子，按了才装 |
| 小队 | 创作台里替你做插件的那几个 AI：助理、设计、前端、后端、迁移、QA |
| 包、声明 | 装好的插件是一个包；包里有一份声明，写着它有哪些页面、动作、数据和权限 |
| 登记 | 平台在插件自己的库里记一笔「这一条抄过了」 |
| 一跳 | 从一版的表抄到下一版的表。改过三版就有两跳 |
| 起步数据 | 做插件时给它试用的假数据 |

## 1. 定下来的事

一骏 2026-12-30 看过两种做法的对照后答「按推荐定」「同步数据的插件例外」。记在[决定 150](../post-anticorruption-roadmap/reference/decisions.md#decision-150)，它改了决定 70 ④、71 ④ 和 146 ⑨ 里对应的一条，并把[总规范第 105 条](../slimming-and-unified-permissions/spec.md)「改得不兼容就必须发成新插件」收窄到同步数据的插件。

1. **改自己做的插件，一直是同一个。** 编号、数据、权限、账号和各处引用都是原来那一个，哪怕旧数据接不上、草稿删了。
2. **旧表原样留着，旁边建新表，一条一条抄。** 换之前在每个空间的副本上试；换上以后随时能换回原来那版。
3. **有一个空间没抄全，所有空间都先不换。** 数据本来就坏了、换不换都读不出来的空间不算。换上以后才出错的，不自动换回，由本人决定。
4. **例外：声明了几台电脑之间同步数据的插件，只能往上加。** 代码里同步认的是原来那张表，换了表，库会打不开，或把没发出去的改动当成删除。多记一样可以，但只能加在最后，原有的同步项一个字不改。要大改，就另做一个新的，旧的能导出。创作台的提示词没有让小队声明同步，平常碰不到。
5. **副本里 AI 看不到内容**；换上不再走「试用」；收回过的权限仍然关着。

`moved` 这套抄法不只给创作台用：别处发来的、同一个编号的新版本，按现行规则本来就能替换，也可以这样写（这是我的安排，不是本人原话）。用新编号升级的照旧走 `supersedes`。

想要新旧两个一起用的，说「另做一个新的」，走 114-2 的新插件，不带旧数据。没选「做成新的一份」的理由见第 8 节。

## 2. 一次修改从头到尾

例子：报销用了两个月，我的工作台 23 笔、河岸放映会 6 笔、纸船工作室 4 笔。要能记外币，「存成 PDF」不要了。

| # | 本人看到的 | 平台做的 | 这时断了 |
| --- | --- | --- | --- |
| 1 | 在插件的菜单里点「改一改」，回到原来那段对话 | 按插件编号找草稿；草稿删过就照装着的包重写一份 | 没有影响 |
| 2 | 说要改什么 | 小队动手。右边「现在用的／新的」来回看 | 接着说就行 |
| 3 | 「存成 PDF」在原来的位置圈出来：上个月用过 2 次，「月底交报销」在用。去掉，还是留着 | 比两版的声明，少了又没点过头的，不算做好 | 卡还在 |
| 4 | 「拿你自己的 33 笔试过了」，右边是换过以后的样子，三个地方都能切着看 | 每个空间各拷一份，在副本沙箱里换一遍、比一遍、再换回去一遍 | 副本删掉，重试；正在用的没动过 |
| 5 | 有一笔没写币种，页面上标「没写」，点开能补 | 新表允许「没写」，不替人猜 | — |
| 6 | 按「换上」，一屏：改了什么、去掉什么、谁会受影响、三个地方都用新的、权限和现在一样 | 画确认单，只对这一版有效 | 没换，再按一次 |
| 7 | 「助理正在用它，等它做完」；可以「现在就换」或「先不换」 | 等在跑的做完，再停旧的、写记录、起新的 | 写记录之前：还是旧的。之后：下次打开就是新的 |
| 8 | 「换好了，我的工作台 23 笔都在。另两个地方下次打开时把旧数据抄过去」 | 每个空间第一次启动新版时抄，当场核对 | 抄过的已登记，接着抄剩下的，不会重 |
| 9 | 「换回原来那版」一直在；旧的那份不要了可以清掉 | 上一版的包和旧表都留着 | 同 7 |

## 3. 每一步怎么做

### 3.1 从装着的插件回到草稿

**现在**：一个插件编号只能有一份草稿（唯一约束），但没有按编号找草稿的方法。#4749 用「有没有草稿」判断是不是本人做的，草稿一删就认不出来。包里只有打包后的代码，没有源码。

**做法**

- 加 `drafts.find({ plugin_uuid })`。菜单写什么由安装记录的视图给：本人做的写「改一改」，别的没有这一项（[决定 162](../post-anticorruption-roadmap/reference/decisions.md#decision-162)）。
- 新建一张表 `plugin_studio_installs(plugin_uuid, build_uuid, version, package_digest, at)`：每次从创作台装上时记一行，删草稿时留着，彻底卸载并删数据时才删。它回答两件事：是不是本人做的、装着的是哪次构建。只建新表，不给旧表加列；已有的草稿照旧算本人做的。
- 草稿删过的，新草稿仍用原来的插件编号，装着的包解开放进只读的 `reference/`，小队照着重写。开头就说「原来的源码删了，照着装着的这份重写，细节可能不同」。删草稿时如果插件还装着，也先说这句。

### 3.2 旧数据怎么抄

| 要改的 | 怎么存 |
| --- | --- |
| 多记一样 | 放一张旁边的小表，按编号对上。旧表不动 |
| 样子要变 | 新名字建一张新表，从旧表一条一条抄 |
| 旧的里有些算不出来 | 照样抄，那一格记成「没写」，页面上标出来让本人补。不猜，不丢下整条 |

**每条旧的只抄一次，抄过就登记。** 手册现在教的是每次启动都 `INSERT OR IGNORE … SELECT` 一遍。实测这样会出错：在新版里删掉的，插件下次启动（闲置 10 分钟就会停）又从旧表抄回来。改用平台现成的「做过的事只做一次」（`transaction.requests.once`）：抄和登记在同一次提交里，登记表在插件自己的库里，不同步出去。SDK 加一个薄的 `moveRows`（⓪，[molis-work#4781](https://github.com/molis-ai/molis-work/pull/4781)），分批、登记、确认新表里真的有了，插件只写「这一条怎么变」：

```ts
// Manifest：databases.partition.moved，可选，任何插件都能写
moved: [{ from: "entries", key: "id", to: "entries_2", to_key: "id" }]

// start：抄完才算启动；一跳写一次
await moveRows(services.database, moved[0], (row, tx) => {
  tx.run("INSERT INTO entries_2 (id, title, amount, currency) VALUES (?, ?, ?, NULL)", [row.id, row.title, row.amount]);
});
```

登记的写法定死：名字是 `moved:<旧表>:<新表>`，表名一律小写，键是旧编号，不带这一条的内容。带了内容，换回旧版改过一条，再换上就会报错；不带去向，同一张旧表后来要抄到第二张新表时会被当成抄过了。照老手册写的插件已经有新表、没有登记：第一次用 `moveRows` 时，新表里已有同一编号的，只登记不抄。另有一种 `moved-all:<旧表>:<新表>`，记的是「这一批旧编号整批过了一遍」，没有新东西要抄时启动只问一次。**平台数条数只认 `moved:`，不认它。**

平台据此自己数，准确到哪几条：旧表里有、登记里没有的，就是没抄过来的。**装着的那版写过的每一跳也算进来**，新版漏写了的，整跳都算没抄过来。登记是插件的代码写的，所以在副本上再查一遍：这次新登记的每一条，平台按 `to`、`to_key` 到新表里找，找不到就算没抄过来。某一条抄不成，只退那一条，别的照抄。

规矩，写进手册。构建时逐条查，没守的写成问题交给小队改，不算做好；和现在一样不拦构建，本人要装也能装，只有副本上的三种「失败」才不能换（3.3）：

- 编号和对象种类沿用原来的，链接、事项和处理记录才接得上。编号用随机的字，不用 1、2、3 往上数：数字会被重新用到，换回旧版再添的一条会和抄过的、或新版里添的撞上。
- 旧表只读，旧表的声明也留着。
- **每一跳都要留着。** 改过三版的，第三版要同时写着「一到二」和「二到三」。有的项目从没开过第二版，少了第一跳就会得到一张空表，还被数成「都在」。
- 还有别的表连着旧表（外键）时，那些表要一起抄。否则新添的连不上旧表，会存不进去。
- **表还留着的，索引原样留着。** 改了内容的索引另起名字，旧的也留着：同名的平台直接跳过，不会更新。旧的唯一索引太严，就是该建新表的理由。触发器不用管：Manifest 校验本来就不许插件声明触发器，② 核过。
- 编号那一列要能把每一条分开：单独做主键，或单独有唯一索引，不然两条会只剩一条，Manifest 校验直接拒绝。几列合起来才分得开的表抄不了，留着不动，新的内容放在旁边的表里。类型也不变，数字还是数字，字还是字；新表的外键不用「提交时才检查」（`DEFERRABLE INITIALLY DEFERRED`），也不用 `ON CONFLICT ROLLBACK`，否则一条坏的会拖住整批。
- 声明了同步的表不能出现在 `moved` 里。这一条由 Manifest 校验直接拒绝，因为装上以后整个库会打不开，或把没发出去的改动当成删除。

**第一次抄有多快。** 只算数据库，30,000 条 0.46 秒。装好的插件在自己的进程里，每条要来回好几趟，⓪ 在一台很忙的机器上实测 2,000 条约 15 秒，照此几万条要几分钟；抄过以后再启动几乎不花时间。启动没有总时限，只有 30 秒没动静才算卡住，抄的时候一直有来回，不会被停掉。但这几分钟里插件用不了，② 做了第一件，第二件的时间已经量下来，句子写在 ④：

- 已做：一批（50 条）的读、写、登记合成几趟来回，「抄过没有」也一次问一批。三万条在很忙的机器上从 141 秒降到 53 秒，机器不忙时约 22 秒；别的插件碰上一批，中位多等 0.06 秒。有一条一直抄不成的，下次启动从 12.8 秒降到 1 秒以内。登记的写法不变。
- 副本上本来就要抄一遍，把那次用的时间记下来。超过 10 秒的，确认单和「在带过来」上写「大约要几分钟，这段时间用不了」。样稿里只有 33 笔，没画这一句。

### 3.3 在副本上换一遍（副本沙箱）

**现在**：#4749 的 `rehearse` 用空库，只装本人交来的表；本人自己记的那些从来没试过。对真的库只看表名和列名，而且只看个人空间。

**做法**（② 已做，`apps/local-host/src/plugin-studio/{sandbox-copy,rehearsal}.ts`；给本人看的那份原来走 `copy-http.ts`，④ 改成 `plugin_builder.update.told`）：底子用创作台现有的沙箱 `SandboxSpace`，不用 `RoomHost`。原来选 `RoomHost`，是因为它有真的库和文件服务；开工时核对，`SandboxSpace` 用的就是装好的插件那一套服务，本来就跑在没有网络、读不到本机文件的那一层，预览、动作、刷新和「停下再起指定的一版」也都现成。给它一个真空间的副本、真的空间编号和安装编号就够了，`RoomHost` 里那些入口不用再写一遍。同时给它补上附件和设置两个服务，平常的沙箱也有了。副本是一个小的 Home：只有一个空间里这个插件自己的库、附件、设置和没到点的提醒。一个空间一个空间来，每一步都用一份新的副本：

1. **算地方。** 库留三份的地方（一份留着不动，一份拿来试，新表再占一份），不够就说差多少，不开始。附件也按三份算，放不下就不带附件，写明。
2. **拷。** 库一次拷完，拿的是同一时刻的一份，正在用的不停。分批拷的话，插件一直在写时每次都从头来，实测 15 秒也拷不完；一次拷完，36 MB 用 0.08 秒。附件能共用磁盘的就共用。插件的设置值、还没到点的提醒一起拷。账号和密钥不拷。固定版本的正文没有拷：创作台的沙箱里本来就没有这个服务。
3. **问旧的。** 在一份副本上装现在用的那版，把不用填条件的查询都问一遍，翻到最后一页。问两次，两次不一样的（带「今天」「刚刚」的）不拿来比。
4. **换成新的。** 在**另一份没动过的副本**上直接装新的，让它抄。不能接着用上一份：旧版会先把更早的数据抄好，看不出少了一跳。
5. **比。** 逐条按编号比查询的答案；数没抄过来的；看旧表有没有被改过；编号变了的写成「变了的是编号」；没到点的提醒两版各答一次，旧的答得出、新的答不出或报错才算。
6. **重启。** 停下再起一次，条数不许变；现在用的那版每次启动自己也会变的，不算。再从新表里删一条，看它从哪个列表里消失，重启以后不许回来。按 `moved` 抄的又回来，不能换；没写 `moved`、每次启动自己抄的又回来，列出来由本人决定，因为有的插件每次启动本来就会补上旁边那张表。没人看得见的表（比如每次启动重建的索引）重新填上不算。照着旧的一条，用新编号往新表里添一条试试，添不进去就列出来。本人交来的表，先在现在用的那版上问每张放进去多少、放到第几行，新版答得比它少就列出来：忘掉的那些行，再放一次就成了两份，这一条给本人单独写一句。新版还收这种表，却问不出放到第几行（比如进度动作改了名），或现在用的那版答不上来，也列出来；两样动作都没了，才算有意不收。
7. **换回旧的。** 再问一遍，和第 3 步比。起不来或答得不一样，都算「换上以后不能换回」。
8. **本人要看时，当场再拷一份，装上新的。** 不在磁盘上留着等人看，看到的也就是现在的数据。没有页面看着它、草稿又试了一次、删掉草稿，就拆掉。

**结果怎么用。** 只有三种不能换上，小队接着修：**有没抄过来的、起不来的、重启以后条数会变的**（「没跑过或失败就不装」是 11-29 定的，这三种就是「失败」）。其余的分两类，都列给本人看，按「就是这样」就能换：和原来不一样的，和平台核对不了的（查询每次答得都不一样、现在用的那版在副本里起不来、新版起不来但可能是缺了副本里没有的东西、附件没放进去、删一条以后新版起不来所以看不出会不会回来）。现在用的那版本来就答不上来的查询只写明，不算；副本里没有别的插件、模型、联网、本机文件和大半平台服务，要用到这些的查询算核对不了，不管它答没答上来：动作自己声明要用的、运行时找过却没有的都算；声明了能读本机文件或自己联网的插件，它的查询一律这样算。空间不够、没试成也不能换，下次再问会重试。看没看过，确认单上都再写一遍，比如改成外币后合计不同、提醒的时间变了、新版动过旧表。换不回旧的，也由本人决定，单子上写明「换上以后不能换回」。还在试用、改好会自动换上的，只要有一处不一样就不自动换，等本人按。没有能比的查询，写「平台核对不了，请你看一眼」，不写成通过。新版在副本上起不来、又找过副本里没有的东西时，再在一份空的副本上启动一次来分辨；分不清的单独写一句：可能只是副本里缺东西，也可能是读不了已有数据。本人更新之前就能看到，小队要先放进有内容的数据再启动一次查清楚。

结果只在内存里，按「草稿版本 + 装着的那版」记着：给小队的只有条数和第几条，不同的值只给本人的页面看。没有另建表，重启以后再试一次就是。小队又改了一版，旧结果作废。旧数据又添了几条不算作废，真换上时还会再核对。交来的表重新放过，旧结果也作废。同一份草稿同时只跑一次，第二个窗口接着看同一次，先核对它有没有权看。

**本人看的画面。** ④ 改成：结果由创作台的页面读（`plugin_builder.update.told`），要看换上以后的样子，用 114-2 做的「换份数据」，在那个空间的副本上打开（`plugin_builder.spaces.try`）。原来 `sandbox-copy` 的两个地址都拿掉了。

**AI 看不到内容。** 副本里是本人的数据，代码是没审过的草稿，出口逐个关：

| 出口 | 现在 | 怎么关 |
| --- | --- | --- |
| 调模型、派 AI 干活、联网、发送 | 平常的沙箱能用本人的模型 | 副本沙箱没有模型，也没有派活、账号、联网的服务；要发送的只记下来 |
| 别的插件 | 能带进沙箱 | 副本沙箱不带 |
| 小队的沙箱工具 | 工作流和外部工具也能调 | 副本沙箱另放一处，`plugin_builder.sandbox.*` 找不到它 |
| 预览地址 | 签过名就能打开，QA 的浏览器也行 | 只给本人的页面；QA 的监听不认它 |
| 报错原文 | 插件写的话会跟着堆栈到模型 | 小队只收到：哪一步、哪个查询、第几条、固定的几种错、两版声明里的名字 |
| 错误码、词条编号、字段名 | 插件自己取名，能夹带内容 | 错误只报平台固定的几类；字段名只报声明过的 |
| 控制台输出、共用的进程 | 直接写进宿主的错误输出；同一个进程里的插件没有完全隔开 | 副本在单独的进程里跑，它写什么都没人读；最后一份副本没了，进程就结束 |
| 宿主日志 | 插件启动和提醒出错会带着错误进日志；找不到的词条会把名字记下来 | 副本里的插件出错，日志里不带错误内容；找不到的词条不记 |
| 指着改、画给它看 | 带名字、页面里的路径、最多 400 字；整张图，字都在 | ② 还没有把副本放进创作台的画面，指不到也画不到；④ 接上时，指着改只带控件种类和第几个，画之前先切到起步数据 |
| 断电后剩下的副本 | 等下次打开创作台才清 | 宿主一启动就清，② 核过并补了用例 |

想给它看某一条，就在那一条上按「给它看」，这一条的字作为本人交的文件进对话，按之前写明「会留在这段对话里」。「现在用的」那一边照旧能指、能画，那是本人自己指的。

### 3.4 要拿掉东西，先问

- **看声明，这一层算数**：比两版的动作、页面、对象种类、首页的块、工具条按钮，还有同名动作的必填项、答案里的字段和影响范围。少了的写进 `requirements.get` 的 `removed`，和现有的 `drawn` 并排；没点头，就不算做好。
- **看页面，这一层只提示**：同一份起步数据、同一种语言，两版的每一页各读一遍控件。少了的提醒 QA 去看，不当门槛，换个说法也会少一个名字。
- **点头**：助理用 `plugin_builder.removals.ask` 提出来，页面画卡，只有本人按「去掉」才记进 `plugin_studio_removals`。本人一开始就说「不要 PDF 了」，也出一次卡，因为要让他看到谁在用。这只管「能不能算做好」，不拦本人自己安装。
- 「上个月用过几次」读 `observation.records.summarize`，本人、AI、工作流分开数。查不到写「没有记录」，不写 0：记录可能清过或关掉，也只有这台电脑的。

### 3.5 谁在用它

**现在**：平台的 `actions.usages.read` 会问工作流、角色和对外接入「谁在用这个动作」。它一次只能问一个动作，不含首页、导航和工作流盯着的对象；没开着的主人不会出现，也不提示。停用、卸载时完全不问。

**做法**：补全它，不另造。加一个按插件问的入口，每个主人对一个插件只答一次，写明用到它的哪几样（首页的块、盯着的对象不属于任何一个动作，挨个动作问问不出来）；首页和导航各补一个同类型的回答；工作流补上触发、角色和正在跑的。主人没开着的，写明没法确认，不当成没人用。只问装了这个插件、现在开着的空间，在那里停用着的也列、标明停用；没开的列出项目名，不为它叫醒。

用在三处：拿掉东西时、确认单上、停用和卸载之前。停用照旧拨一下就生效，不加弹窗，只在开关旁边写明「25 号的提醒会取消，再打开要重新设；『月底交报销』跑到第 1 步会停」。

### 3.6 换上

**现在**：本人按的替换不等在跑的调用，当场打断；只有试用中的自动换新会等。新版起不来时，新同意的权限也没记上。

**做法**

1. **确认单**还是现有的那一张，多三段：去掉了什么、谁会受影响、几个地方都用新的。权限和现在一样的收成一行，能展开；新要的单独标。收回过的写「这几样继续关着」，这张单子不能重新打开它们。
2. **等在跑的做完。** 把 `renewTrial` 里「等 → 重查 → 换」的循环提出来，两边共用。等在 `plugins.install.confirm` **之前**做：那个动作占着项目的队列，在里面等会两头都不动。拿到安装锁以后再看一次，刚好又有人在用，就答「还在用」、回去接着等，单子不作废（现在是先作废单子再拿锁，要调过来）。等的时候写明在等谁（现在只知道「有人在用」，要补上是谁），给「现在就换」「先不换」。关掉页面等于先不换。
3. **换。** 重查一遍：同一个安装、同一版、单子还作数、人还在。停下所有空间里的旧插件，写安装记录，起新的。和新版的编号同一次提交里，记下 `previous`（上一版的包，和换上的时间）；每次替换、换回都重写它；没换成退回来的，还原成换之前的那份。再上一份的包，等这次真换成了才删。
4. **权限。** 起来以后，在按下的这个空间记上新同意的，和现在一样。没起来、中途断了、或是别的空间，就还没有同意：插件行里写「还差 1 样没同意」，在那里点一下就给，只给这个空间、只给单子上看到的那几样。这个入口接在现有「重新打开收回过的权限」那条路上（`plugins.installed.permissions`，同一道本人核对），多认一种「还没同意过」。不能再按一次「换上」来补：同一个包已经装着，那个动作会直接返回，什么也不记。不在没人的时候替他补。
5. **核对。** 每个空间第一次启动新版时，在 `start` 做完、动作放出来之前数一次。结果不另存，要看时再数。少了几条，插件照用，页面最上面写明少了几条、旧表还在，给「看是哪几条」「让助理修」「换回原来那版」。
6. **不自动换回**（决定 70）。起不来的写明原因，给「换回原来那版」。

没打开的项目，下次打开或被定时任务叫醒时，先抄完再做事。不为它把所有项目叫醒。

**③ 做成什么样**（`plugin-in-use.ts`、`plugin-earlier.ts`、`plugin-rows.ts`、`plugin-answers.ts`）。界面都在 ④，③ 只有下面这些入口：

- 等：`onceFree` 是两边共用的那段循环，试用中的自动换新已经走它；`plugins.install.confirm` 多一个 `unless_in_use`，有人在用就答 `in_use`（是谁、在哪个项目、哪段对话），单子还能再按。本人按的换上先不传它，照旧当场换，等 ④ 有了说明再打开。停在等本人批准的那种，答里有是哪段对话，卡的位置由 ④ 去找。
- 核对：不在启动时数，要看时再数，因为抄过哪些已经登记在库里，什么时候数都一样（`plugins.installed.earlier.read`，一个空间一行：抄完了、还差第几条、还没打开过、读不出来）。试换和真换上用的是同一段代码。
- 补权限：行里的 `unagreed_permissions`，和 `plugins.installed.permissions` 的 `agree`。换新版时多要的，碰本机的也只记在按下的这个空间。停用着的也列出来，因为重新启用本来就等于同意（`S-84`）。

### 3.7 换回去，和清掉旧的

- **换回原来那版**：拿 `previous` 的包再做一次 3.6，同样由本人按。不管从哪里按，都先写同一句：「三个地方一起换回。换上以后新记的看不到，改过、删掉的会变回原来的样子。这些都留着，再换上就回来。」从文件装的、别人发的新版同样有这个入口；没在副本上试过换回的，写明「没试过」。
- **再换上**：换回去期间新添的会补抄过来。改过和删掉的，以新的那版为准，单子上写明。旧表的编号是 1、2、3 往上数的例外：换回之前就写明「这段时间新添的，再换上时带不过来」，换回过的这种插件不能清旧表，只能导出。不去猜哪边更新，免得把后来的改动盖掉。
- **清掉旧的那份**：本人在新的里删掉的，旧表里还有；旧表不清，这段内容就一直在。插件的菜单里给「清掉旧的那份」。三样都满足才能清：所有空间都抄完（没抄完的列出名字）；现在用的是新的那版（换回去以后不给这个入口）；没有别的表还连着旧表，平台清之前当场查，有就不给清，免得连带删掉别的。清之前先写「你正在用的不受影响」，再写明不能恢复、不能再换回。清空旧表、删掉旧包，登记留着，所以不会再抄。
- 旧包只留一份，下次换上时换成更近的那版。

**③ 做成什么样**：换回是 `plugins.install.preview` 里写 `previous`，包从平台自己的存放处取，后面和换上是同一张单子、同一次确认。反复起不来、已经停住的新版，也只有换回这一条能替换它。清掉旧的是 `plugins.installed.earlier.clear`，照上面三样查，查完就清。

新版会不会其实还在用旧表，平台不去猜：新版的声明里写了从哪张表抄，平台就不让它再碰那张表，从它启动起就不行，只有抄的那一步（`moveRows`）能读。SQLite 为外键自己去查的不算，所以旧表引用着的那张表照样能删。写错了的版本，小队第一次在沙箱里跑就报错，不会等到本人清掉以后才发现。试过另一种做法：在副本上把旧表清空，把动作挨个叫一遍，看它还去不去旧表。三轮评审每轮都找出漏的，还让没问题的插件清不掉，所以不用了。

新表没带的列，新版本来就看不到，清掉以后就真没有了；④ 在清之前写明这一句。只有声明、没有代码的包（技能包）不留上一版，照 `S-content-package`。在留着的数据上装另一个包，分不清谁先谁后，编号是自动数的就当换回过。


### 3.8 导出

**原来**：`plugins.data.export` 能导，但没有界面；整份在内存里拼成一个 JSON，一次一个空间，不含键值存储和设置。

**做法**：一次能选几个空间，边读边写成一个压缩包：每个空间、每类一张表格，附件原样放，另附一份逐行的数据给 [73-B](../post-anticorruption-roadmap/reference/batches/73.md#batch-73-item-3) 读回。补上键值存储和设置；不含账号和密钥。写完放上置物架，标成敏感；置物架单个文件最多 32 MB，更大的改成从那一页存到电脑，留半小时。取消或写坏就删掉半成品。抄过的旧表默认不带，要带就自己勾，写明「里面有你后来删掉的」；还没抄的空间，旧表就是正文。停用的、卸载但留着数据的、包坏了的都能导；库坏了的，能读多少导多少，写明哪张表没读全。

### 3.9 打不开了

| 哪种 | 怎么回来 | 要补什么 |
| --- | --- | --- |
| 本人做的 | 从创作台留着的那次构建装回，内容和装着的一致才算 | 3.1 的 `plugin_studio_installs` 说得出是哪次。用留着的产物，不重新构建：平台更新以后，重新构建出来的不一样 |
| 应用自带的 | 重装应用 | 不补。包直接从应用的文件夹里读，不在 Home 里另存一份；坏了就是应用的文件坏了，现在的提示已经这样写（[决定 162](../post-anticorruption-roadmap/reference/decisions.md#decision-162)） |
| 从文件装的 | 请本人再选一次那个文件 | 已有 |

自己做的和从文件装的都走现有的修复，数据和权限不动。修好以后所有开着的空间都重启它，现在只重启按下的那一个。

### 3.10 参考它做一个：不做

一骏 2027-01-02 定（[决定 162](../post-anticorruption-roadmap/reference/decisions.md#decision-162)）。别人做的和自带的插件不提供这个入口。

### 3.11 安全规则

五处要改，放宽的有两处：副本沙箱能放本人的数据；安装以后多一个补权限的入口，只有本人能按。按决定 146 的程序，动条文前把新旧条文和拒绝用例给本人看过再改。

| 规则 | 现在写的 | 改成 | 方向 |
| --- | --- | --- | --- |
| `S-studio-sandbox-contained` | 沙箱里没有本人的数据；试换从不用装着的插件的库，只读它的表名和列名 | 「副本沙箱例外。它放一个空间里这个插件自己的库、附件和设置的副本，没有模型、网络、账号和别的插件。只有平台能在里面调动作，只有本人的页面能看。小队只收到条数、位置、固定的几种错和声明过的列名。用完就删，断电没删掉的，宿主启动时删。只有本人按了『给它看』的那一条能出来。」 | **放宽一处**，做法本人 12-30 已定，条文还没给本人看 |
| `S-package-install-sheet` | 单子上标了「收回过」的，同意就等于重新打开 | 加一句：「换新版的单子不重新打开收回过的，只写明它们继续关着」；并写上换之前先等在跑的做完 | 收紧 |
| `S-closed-permissions`、`S-94` | 权限只在安装时给；之后只有「重新打开收回过的」这一个入口，单子上标了收回过、同意了也算 | 多一种「新版要的、这个空间还没同意过的」，同一道核对、同样只有本人能按；换新版的单子不算重新打开 | **放宽一处**：装好以后还能补给权限 |
| `S-plugin-trial` | 自动换新前后，看有没有哪个列表变空了 | 换成逐条比；换之前先在副本上试 | 收紧 |
| `S-plugin-data` | 「会报告截断」；一次只导一个项目；包坏了、停住的不给导 | 整条换掉，见下面「⑤ 改了的条文」 | **放宽三处**，收紧两处 |

不动的：替换只认本人按（`S-84`）、没人在场不新增授权、收回过的不自己回来、旧插件的数据只读（`S-predecessor-read`，留给别处发来的、用新编号升级的插件）。

#### ② 要改的条文：`S-studio-sandbox-contained`（12-31 本人同意，已写进去）

放宽的只有一处：副本沙箱里能放本人的数据。

**现在写的**（英文原文，要换掉的是这一句）

> Trying an update (`rehearse`) puts the installed package and then the draft's build on a library made for that alone, never on the installed plugin's: of that one only the names of its tables and columns are read, to find what an earlier version left there.

**改成**

> **A sandbox on a copy** (decision 150) is, beside the tables they handed over, the one place where what the person keeps is in a sandbox. Before the draft's build takes the installed plugin's place it is tried (`rehearse`) on copies of what that plugin keeps, one for each of the person's spaces it keeps something in, but for those in the recycle bin. The platform makes the copy while the plugin goes on, and changes nothing in the original. It holds that plugin's library and due entries of that one space, its files there where there is room for them, and the person's settings of the plugin, and nothing of an account, a secret, another plugin or another space. The installed package and the draft's build run on it in the tier without local access and in an extension process of their own (`copiesExtensionHost`), never beside the team's sandbox or a plugin at work, with the services of any sandbox but no model, no other plugin and nothing that sends, and count as no plugin at work in that space. While they are tried only the platform calls their actions. Whoever calls the Studio's actions, the team included, is told codes and kinds from fixed lists, places, counts, how long the build took to start and names that this or an earlier version declares, and not what is in the copy: not an error's text or code, not the name of a space, not a field that is not declared; a build written for it could still say a little by how many entries it gets wrong or how long it takes. What that process prints is not read, and the Host's log is given neither what the code throws nor the names of words it has none for. No action knows such a sandbox or its address. What the entries say, and the build on a copy made anew to look at and use, is answered to the person's own page alone, by a post in their session (`/api/plugin-studio/sandbox-copy/<build_uuid>/{told,look}`; a plugin's page gets `actions.forbidden`), and QA's listener answers `404` to its address. A copy is deleted once it is done with: when the try is over, half a minute after the last page that looks at it is gone, when the draft is tried again or deleted, and as the Host closes; what a crash left goes as the Host next starts.

同时要在[决定 88 的 `A9`](../post-anticorruption-roadmap/reference/decisions.md#decision-88) 旁边加一句：原来定的是按本机访问分档、最多 4 个插件进程；副本在的时候另多开一个，单独给副本用，最后一份没了就结束。

另有两处跟着改字：服务的名单加上 `ownerFiles` 和 `personSettings`（都在沙箱自己的临时目录里）；「里面唯一的本人数据是交来的表」后面加上「副本沙箱除外」。

**白话**：换新版之前，平台把这个插件在每个空间里存的东西各拷一份，新旧两版都在副本上跑一遍，原来的不改。副本在单独的进程里跑，里面没有模型、联网、账号和别的插件。小队只知道哪一步错了、第几条、几条、新版起来用了多久、哪个声明过的名字，看不到内容，报错的原话也看不到。内容只有本人自己的页面能看。用完就删，断电剩下的，下次启动时删。有一处堵不死，照实写进条款：故意写坏的草稿，可以用「错了几条」「起来用了多久」这样的数字带出一点点信息。

**守着它的用例**（`tests/security-invariants-plugin-studio-sandbox-copy.test.ts`，12 个）：副本试完，本人的库一个字没变；两个空间各拷各的，试完临时目录是空的；草稿在副本里调模型、派 AI、联网、读写磁盘、起程序、调别的插件，全被拒；副本和小队的沙箱、和在用的插件不在一个进程，最后一份副本没了进程也结束；把内容写进报错、错误码、字段名、日志、找不到的词条名，小队的结果和宿主日志里都搜不到；停着的插件不因为副本在跑就算开着；没有本人会话的请求读不到，QA 的监听答「没有」；换了构建、删了草稿、断过电，副本都没了；空间不够就不开始。

#### ③ 要改的条文（2027-01-01 本人同意）

放宽的只有 A 一处，B、C 收紧，D 是新加的一条。下面只列要换的句子，同一条里别的字不动。

**A. `S-closed-permissions`、`S-94`：换了新版以后，还没同意过的权限可以在插件行里补给（放宽）**

现在写的：

> (`S-94`) … and afterwards no audience and no entry point can switch them item by item, except that the person turns on again what they themselves had taken back ([S-closed-permissions](../../docs/system/security-invariants/S-closed-permissions.md), user decision, 2026-12-24)
>
> (`S-94` ②) … and the plugins page offers no switch but the one that turns those on again …

改成：

> (`S-94`) … except that the person turns on again what they themselves had taken back, and agrees to what a version that took the installed one's place asks for where they have not agreed to it yet (both in [S-closed-permissions](../../docs/system/security-invariants/S-closed-permissions.md))
>
> (`S-94` ②) … and the plugins page offers no switch but those two …

`S-closed-permissions` 加一段：

> **What was never agreed to here.** When a version takes the installed one's place, what it asks for besides is agreed to in the space where the person pressed. In every other space, and where the version did not start or the Host stopped before the agreement was written, it is still refused, and the plugin's row names it (`unagreed_permissions`). `plugins.installed.permissions` with `agree` gives it, under the conditions of ①: the credential of the project settings entry, and the installation the row named, which is that very version. It gives only what was named, what that version's Manifest declares and what nothing is decided about yet, and only in this space, this computer's files and network included. What the person took back is not among them and stays off. No round asks for it, and nothing gives it while the person is not there.

**B. `S-closed-permissions`、`S-package-install-sheet`：换新版的单子不再顺带打开收回过的权限（收紧）**

现在写的：

> (`S-closed-permissions`) ② Agreeing on an install sheet that marked them (`reopen_permissions`); an entry that shows no mark, such as the command line, leaves them off, and so does the sheet that only adds what is installed elsewhere.
>
> (`S-package-install-sheet`) … one the person had taken back carries a mark saying so, and only a sheet that showed the mark turns it on again …

改成：

> (`S-closed-permissions`) ② Agreeing on an install sheet that marked them (`reopen_permissions`), for a plugin that is not installed; an entry that shows no mark, such as the command line, leaves them off, and so do the sheet that only adds what is installed elsewhere and the sheet of a version that takes the installed one's place, which says that they stay off.
>
> (`S-package-install-sheet`) … one the person had taken back carries a mark saying so, and only a sheet that showed the mark turns it on again; on the sheet of a version that takes the installed one's place the mark says that it stays off, and agreeing leaves it so …

**C. `S-plugin-trial`：试用中自动换新，改成逐条比（收紧）**

现在写的：

> … are made as the person right before the change and right after it, for at most thirty seconds in all while the installation is held, and a list that had entries may not stand empty while most of them are in none of the answers.

改成：

> … are made as the person right before the change and right after it, for at most thirty seconds in all while the installation is held. Every entry that was there is to be there still and to say what it said, and every row of an old table that a declared step (`moved`) copies is to be recorded as copied. What the version before says otherwise when it is asked twice is not held against the new one, and an entry that came besides is no loss. Before any of this the version was tried on copies of what the plugin keeps ([S-studio-sandbox-contained](../../docs/system/security-invariants/S-studio-sandbox-contained.md)), and it goes in with nobody pressing only when all of it was found there as it was.

**D. 新加 `S-plugin-earlier-version`：留着上一版，换回去，清掉旧的**

现在没有这一条。换新版成功后，上一版的包当场就删。

> When another package takes an installed plugin's place, the package before it is kept, one and no more, and the installation's record names it (`previous`), written in the same commit as the new one. A replacement that is undone leaves the record as it was.
>
> **Going back** is a replacement like any other ([S-84](../../docs/system/security-invariants/S-84.md)): the person's own press on the sheet, for the installation they saw. The platform does it by itself only where [S-plugin-trial](../../docs/system/security-invariants/S-plugin-trial.md) says so. The package comes from the platform's own store and is checked against the digest in the record; nobody hands it in. Going back gives no permission that was not agreed to, turns on none that was taken back, and changes no table.
>
> **Clearing what is left of the earlier version** cannot be undone. It is the person's own act with the credential of the project settings entry; agents, plugins, a plugin's page, workflows and MCP are refused. It is for exactly the installation they saw. It ends the way back first, and then empties, in every space, the old tables that the installed version's declared steps copy from. The record of what was copied stays, so that none of it comes back. Nothing is cleared where the rows of any space, one in the recycle bin among them, are not all recorded as copied or cannot be read; where the installed version is one the person went back to; where a table that stays refers to an old one or a trigger stands on one; and where the old rows have numbers that SQLite gives and the person has gone back since, as one number may then be two entries. All spaces are looked at before the first is cleared, and each once more in the transaction that clears it.

**写进去时多出来的几句**（评审查出来的，合入前另给本人看）

- D 放宽一处：反复起不来、已经停住的版本，可以换回上一版。原来停住以后什么都换不上。
- D 收紧：新版从启动起就碰不到旧表，只有抄的那一步能读；在留着的数据上装过另一个包的，编号自动数的旧行不清；清的时候多核对一样，留着的上一版还是本人看到的那份；各空间有什么、哪些行没抄过来，只告诉本人，只说数量和位置。只声明、没有代码的包不留上一版。
- `S-84` 补一句：新版多要的权限，连同读写本机、联网，只记在按下的那个空间，不再记到所有空间（收紧，A 的另一半）。
- C 补半句：原来有内容的列表整个空了，即使旧版自己每次答得都不一样，也算少了（收紧）。

**守着它们的用例**

| 条文 | 用例（故意违反，要被拒） |
| --- | --- |
| A | 助理、工作流、MCP、插件页面、没有设置凭证的请求来补，都被拒，权限一样没多；拿上一版的行来补，被拒；没列出来的、包里没写的、本人收回过的，补不上；在甲项目补了，乙项目仍然没有；没人在场时不补 |
| B | 收回过一样，换上新版，即使请求里写了 `reopen_permissions`，它还关着；换回旧版也一样；没装着时从单子装，照旧能打开 |
| C | 新版少显示一条、改了一条里的一个数、有一行没登记：都换回原来那版；旧版自己两次答得不一样的，不误判 |
| D | 写记录前后各断一次电，`previous` 和装着的那版总是对得上；别人来换回、清掉，都被拒；包的内容和记录对不上，不换；有一个项目没抄完（含回收站里的）、正用着换回来的那版、别的表连着旧表、旧表上有触发器、号码是自动编的又换回过（卸载后装回第一版也算）：都不清，一条不少；新版启动时或之后自己去读、去写旧表，都被拒；清完重启，删掉的不回来 |

#### ④ 要改的条文（一骏 2027-01-01 同意十处都改，已经写进四条条款）

四条里共十处：放宽三处（A1、D1、D2），多一个能按的地方（B），多告诉本人一样（C），换掉一段提示（A2），收紧四处（A3、A4、D3、E）。下面只列要换的句子，同一条里别的字不动。

**A. `S-package-install-sheet`（确认单）**

**A1 · 插件的页面可以请平台当场打开「上一版留下的」（放宽）**

现在写的：

> A plugin page can only hand a whole plugin package to the shell, or name a plugin on trial by its UUID for the person to keep (`UiPluginClientHost.packageInstall`) …
>
> … or only `keep`, the UUID of a plugin on trial) …
>
> … and the final result (the installed plugin's id, the person choosing not to install for now, or the refusal's error code) …

改成：

> A plugin page can only hand a whole plugin package to the shell, name a plugin on trial by its UUID for the person to keep, or name an installed plugin by its UUID for the shell to show what is kept of the version before it, where the person goes back or clears it ([S-plugin-earlier-version](S-plugin-earlier-version.md)) (`UiPluginClientHost.packageInstall`) …
>
> … only `keep`, the UUID of a plugin on trial, or only `earlier`, the UUID of an installed plugin) …
>
> … and the final result (the installed plugin's id, the person choosing not to install for now, that they went back or cleared it, or the refusal's error code) …

**A2 · 换的是自己做的插件，或换回上一版时，用具体的话代替「内容会被接管」那段提示**

现在写的：

> … the sheet says that the person made the plugin only where the Host found it to be a draft of their own (`own_work`: handed over by the Studio's page under that draft, with that draft's UUID) …
>
> A replacement preview for the same UUID with different content, unless it is the next version of a plugin on trial from the source that made it ([S-plugin-trial](S-plugin-trial.md)), shows that the original plugin's data, granted permissions and existing connections (including signed-in external accounts) will be taken over by the new content, and explains that the person can uninstall first and then install; when the author changes, it shows the old and the new author.

改成：

> … (`own_work`: handed over by the Studio's page, with the UUID of a draft that is there) …
>
> A replacement preview for the same UUID with different content, unless it is the next version of a plugin on trial from the source that made it ([S-plugin-trial](S-plugin-trial.md)), a draft of the person's own (`own_work`) or the version they go back to, shows that … (下同). For a draft of their own and for going back, by the same author, the sheet says instead what this version has no more and who uses that, in which of their spaces it takes the other's place, what was otherwise as it was tried on a copy, which permissions it asks for besides, and what going back hides. The permissions agreed to already may stand under one line that says how many they are and opens to each of them.

**A3 · 换上之前等在跑的做完（收紧）**

现在没有这一句：本人一按就换，正在跑的当场打断。加一段：

> **A version that takes an installed one's place waits for what is under way.** Agreed to, it goes in once nobody is in the middle of something with the plugin. Until then the sheet says who that is, and the person may have it done now, which ends what was being done, or leave it. Nothing is written and the installation is not held while it waits. The press stands for this wait and no other: nothing goes in once the page closes or the person leaves it, nor once the installed version, the preview or the person's access is not what it was at the press; access taken away and given back in between counts as gone (C-09). The command line, where nobody can be told who is waited for, replaces at once.

**A4 · 副本上试出会丢东西的，没有「换上」（收紧）**

现在没有这一句：试出问题也能照样换。加一句：

> Where the package is a draft of the person's own in the place of their plugin, and on a copy of what it keeps ([S-studio-sandbox-contained](S-studio-sandbox-contained.md)) something was left behind, it was itself what kept it from starting, or a restart changed what was there, or where it was not tried, the sheet says so and has no press that puts it in.

**B. `S-closed-permissions`：还没同意过的权限，在插件自己的页面上面也能当场同意（多一个地方）**

现在写的：

> No round asks for it, and nothing gives it while the person is not there.

改成：

> No round asks for it, and nothing gives it while the person is not there. The shell also names it over the plugin's page in that space, without waiting for a refusal. The press there is the same one, under the same conditions as for what was taken back: the shell reads it from the Host, draws it outside the frame, takes no word from the page, and counts only a press on words that stood uncovered for the steady time.

**C. `S-plugin-earlier-version`：少了的那几条写了什么，本人点了就给他看（多告诉本人一样）**

现在写的：

> What the spaces have and which rows did not come along (`plugins.installed.earlier.read`) is told to the person alone, by count and place.

改成：

> What the spaces have and which rows did not come along (`plugins.installed.earlier.read`) is told to the person alone, by count and place. What those rows say is read only as they ask for it, in the space they are in and with the credential of the project settings entry (`plugins.installed.earlier.rows`), and is shown by the shell: a plugin's page, an agent, a workflow and MCP are refused. Whoever is asked to mend it is told the count and the places.

**D. `S-studio-sandbox-contained`（创作台）**

**D1 · 试出来哪里不一样，改在创作台的页面里看（放宽，和「空间的副本」同一道门）**

现在写的：

> What the entries say, and the build on a copy made anew to look at and use, is answered to the person's own page alone, by a post in their session (`/api/plugin-studio/sandbox-copy/<build_uuid>/{told,look}`; a plugin's page gets `actions.forbidden`), and QA's listener answers `404` to its address.

改成：

> What the entries say is answered to the person alone, at the Studio's own page (`plugin_builder.update.told`): whoever acts for them, another plugin's page, a workflow, an outside tool and a program that calls in their name are refused, and the work records keep nothing of it. To use the build with what they keep, they have it on a copy of a space (below).

**D2 · 本人按了「给它看」的那一条，可以给小队（放宽）**

现在没有这一句：小队只知道第几条、错在哪一种。加一句：

> What is in the copy goes to the team only where the person presses to show it one entry: that entry alone, as a file of theirs in the conversation, where it stays, as the page says before they press.

**D3 · 新版少了什么，只有本人能点头（收紧）**

现在没有这一句。加一段：

> What a new version has no more of the installed one (an action, a page, a kind of object, a block of the home page, a toolbar button, or a field that an action took or answered) is the person's alone to agree to, at the Studio's own page (`plugin_builder.removals.decide`); the team can only ask, and until they have, its work is not done. Who uses it and how often it was used is told to the person alone. Agreeing gives no permission, and not having agreed keeps nobody from installing a version themselves.

**E. 本人现在打不开的项目，不试、不说名字（收紧，`S-studio-sandbox-contained` 和 `S-plugin-earlier-version` 各一句）**

114-2 的会话评审时查到：本人被移出一个团队项目、文件还在这台电脑上时，② 的试换仍会把那里的数据拷一份来试，回答里带着项目名和记录。③ 的「查看上一版留下的」同样会列出项目名。两处现在都没有页面在用，④ 接上页面就会看到，所以一起改。

`S-studio-sandbox-contained` 现在写的：

> … one for each of the person's spaces it keeps something in, but for those in the recycle bin.

改成：

> … one for each of the person's spaces it keeps something in, but for those in the recycle bin and those they may not open now: nothing of these is copied, tried or told.

`S-plugin-earlier-version` 加一句：

> A space the person may not open now is told without its name and without which rows are there, only as one more that is not looked into; it keeps the old tables from being cleared as long as its rows are not all recorded as copied.

换上以后，那个项目等本人又能打开时才抄。抄不全的，照样在插件页面上面写明。

**守着它们的用例**

| 条文 | 用例（故意违反，要被拒） |
| --- | --- |
| E | 本人被移出团队项目、文件还在：不拷、不试，页面和小队的回答里都没有它的名字、条数和内容；那里还没抄完时清不掉旧的，只说「还有 1 个现在打不开的地方」；又能打开以后照常抄 |
| A1 | 页面多带一个字段、写别的插件没装的编号、脚本代按：打不开或不算；页面只听到结果，听不到各空间有什么、少了哪几条 |
| A2 | 不是创作台交来的、没有这份草稿的、作者换了的：照旧给「会被接管」那段；折起来的权限点开一样不少 |
| A3 | 等的时候关页面、先不换、插件被换了、退出再登录、收回又马上同意：都没写，还是旧的；等的时候停用和卸载照样立刻生效 |
| A4 | 漏一条、起不来、重启后条数变了、没试成：单子上没有「换上」，直接发确认请求也被拒 |
| B | 插件自己的页面、助理、工作流、没有设置凭证的请求来同意：都被拒；被盖住的字按了不算；只在这个空间给 |
| C | 插件页面、助理、工作流、MCP 来读那几条写了什么：都被拒；让助理修时，发过去的话里没有内容 |
| D1 | 助理、QA、工作流、外部工具、命令行、别的插件页面来读：都被拒；工作记录里搜不到内容 |
| D2 | 没按的那些条，在模型请求、小队消息和日志里都搜不到 |
| D3 | 助理替本人点头被拒；没点头时不算做好；点了头权限一样没多；没点头本人照样能装 |

#### ⑤ 改了的条文：`S-plugin-data`（2027-01-02 本人同意，已写进去）

放宽三处，收紧两处，另把一句早就不对的话（「会报告截断」）去掉。

**现在写的**（英文原文，整条换掉）

> `plugins.data.sections` and `plugins.data.export` allow only direct calls by the person (refusing Agents, plugins, workflows, MCP, delegated calls and forged Host-plugin identities); a project-scoped call must not read across projects, and refuses with `actions.scope_mismatch` to export Home-level `owner_files` that are not isolated per project (including the built-in `shelf`) and non-partitioned Home tables that lack a `project_id` column; a non-built-in in-process (`execution: "host"`) plugin never falls back to reading the real `homeDirectory`; discovery picks the authoritative install record independently per scope (an active record wins over an uninstalled record that kept its data, so rows are never mixed together), skips `quarantined` and damaged packages, and does not let a third party override a built-in Manifest; a plugin database (`SLIM-05` consolidated it to `<partition>/libraries/<plugin_uuid>.db` and removed `databases.home`) goes through `lstatSync` (`C-03` refuses symbolic links and hard links) and `readDatabaseSpace` (`C-11` checks that it belongs to the current space) before export; queries use a fixed order and report truncation explicitly.

**改成**

> `plugins.data.places` and `plugins.data.export` allow only direct calls by the person from the platform's own pages (refusing Agents, plugins and their pages, workflows, MCP, delegated calls and forged Host-plugin identities). The person names one installed plugin and the spaces, one or several, whichever project the page is of. The Host works out again for each, as it reads it, that it is one of this Home's spaces, that the person may open it now and that this plugin keeps something there, and refuses the whole export where one is not. A plugin's data is found by its own UUID, so no other package's Manifest can name it; a platform part (the `shelf` among them) and an installation that runs in the Host's own process (`execution: "host"`) are refused. No code of the plugin runs: one that is off, uninstalled with its data kept, `quarantined`, or whose package cannot be read is exported from what it keeps. Out of each space go that plugin's library `<partition>/libraries/<plugin_uuid>.db`, with what it keeps by key there, its own files, and the person's settings of it; never a setting that names an account or a secret, another plugin's data, or a space that was not picked. A library goes through `lstatSync` (`C-03` refuses symbolic links and hard links) and `readDatabaseSpace` (`C-11` checks that it belongs to the current space) first, and is read read-only, row by row in a fixed order, as it was at one moment. What could not be read, and an earlier version's table left out because its rows came along, are named in the file and on the page. The file goes onto the person's Shelf marked as sensitive, which neither an Agent nor a plugin reads; one too large for the Shelf is handed to the page that asked for it and then deleted. One that was cancelled, refused or cut off leaves nothing behind.

**白话**

| | 现在 | 改后 |
| --- | --- | --- |
| 放宽：选哪几个空间 | 在一个项目里只能导这个项目的 | 你能一次勾几个，在哪个项目里点都一样；每个空间读之前各自再核对一遍 |
| 放宽：打不开的 | 包坏了、反复起不来被停住的，不给导 | 也能导。导的时候不运行插件的代码，只读它存下的东西 |
| 放宽：导哪些 | 只有数据表和附件 | 加上插件零散存的内容，和你对它的设置。账号和密钥仍然不导 |
| 收紧：谁能点 | 只有你本人 | 仍然只有你本人，另写明插件自己的页面也不行 |
| 收紧：导出来的文件 | 没写 | 放上置物架时标成「敏感」，AI 和别的插件读不到；取消或出错不留半个文件 |

装回自己做的插件不用改条文：装回去的必须和当初你同意的那份一模一样，`S-94` 已经这样写。

**守着它的用例**：AI、插件、插件页面、工作流、外部工具、转交的调用都被拒；勾了一个不属于这台电脑的空间，整份不导；勾两个只出这两个；别的插件的数据不在里面；包坏了的、停住的、卸载留数据的都能导，而且导的时候没有起过它的代码；账号和密钥类的设置不在里面；符号链接、硬链接、别处拷来的库被拒；取消、断电、磁盘满以后没有半成品；置物架上的那份 AI 和插件读不到。

## 4. 边界情况

最右边是第 7 节守着它的用例。

### 4.1 开始改

| 情况 | 怎么处理，本人看到什么 | 用例 |
| --- | --- | --- |
| 草稿删了 | 还是原来的插件，源码重写，先说「细节可能不同」 | 1 |
| 同一个插件已经有一份草稿 | 回到那一份，不会出第二份 | 1 |
| 装着的是别人做的 | 没有「改一改」 | 1 |
| 自己在另一台电脑上做的 | 设置里写「这台电脑上没有它的源码。要改它，请到当初做它的那台电脑上改。」包里没写作者、又不是在这台电脑上做的，就写这句 | 1 |
| 停用着的 | 能改能换，换完还是停用；抄数据等到打开时 | 9 |
| 还在试用的 | 照 114-2 自动换上；换之前改用副本试 | 3 |
| 卸载了但留着数据 | 从草稿装回来时同样先在副本上试 | 3 |
| 工作流或外部工具让小队改的 | 只做到「改好了」，等本人按；拿掉东西的卡也等本人 | 5 |
| 草稿是旧 SDK 时写的，现在构建不过 | 正在用的不受影响；小队先修到能构建 | 4 |
| 插件没有自己的数据 | 不开副本沙箱，只比页面和动作 | 3 |
| 只有键值、附件或设置 | 同一个插件，都不用搬；副本里带上，看到的才是真样子 | 3 |
| 声明了几台电脑之间同步数据 | 多记一样可以；要改样子，说明原因，建议另做一个，旧的能导出 | 2 |

### 4.2 在副本上试

| 情况 | 怎么处理，本人看到什么 | 用例 |
| --- | --- | --- |
| 拷的时候插件一直在写 | 拷不完整就从头来；一直拷不成就说「它正忙，过一会儿再试」，不停它 | 3 |
| 电脑空间不够 | 先算再拷，写明还差多少；不留半份 | 3 |
| 附件很大，空间放不下三份 | 不带附件，写「副本里没放附件」。换上不动附件，不影响核对 | 3 |
| 某个空间的库本来就坏了 | 写明「这里的数据现在就读不出来，换不换都一样」，给导出；不拖住别的空间 | 8 |
| 有几条没抄过来 | 不能换。小队只知道「第 3 条，`currency` 空着」；本人看得到是哪一条 | 2、6 |
| 条数一样，数值变了 | 逐条比出来，本人按「就是这样」，或让小队改 | 2 |
| 要翻很多页 | 翻到没有下一页；页码重复就停，写「这一项没比完」 | 2 |
| 没有不填条件就能问的查询 | 写「平台核对不了，请你看一眼」，不算通过也不拦 | 2 |
| 查询里带「今天」「刚刚」 | 旧版先问两次，自己就不一样的不拿来比 | 2 |
| 重启一次，条数变了 | 不能换，小队改 | 2 |
| 在新的里删掉一条，重启又回来 | 不能换，小队改 | 2 |
| 新版改了旧表 | 列出来：「换回去会和现在不一样」，本人决定 | 2 |
| 旧表还连着别的表 | 没一起抄的，构建时写成问题；副本上添一条试试，添不进就列出来 | 2 |
| 新版少写了一跳 | 构建时和上一版比，写成问题；数的时候把装着的那版写过的也算进来，整跳都是没抄过来的，不能换 | 2、12 |
| 新版不认已经登记的提醒 | 逐条列出来，本人决定 | 2 |
| 编号变了，链接会断 | 列出来是哪几条、变的是编号，本人决定 | 2 |
| 换回去以后旧版读不出，或能读、添不进 | 写明「换上以后不能换回」，本人决定 | 2 |
| 新版要用副本里没有的（账号、联网） | 写「这里连不上，换上以后才能用」；不当失败 | 3 |
| 本人在副本里改了东西 | 上面一直写着「这是副本，改了不算」 | 4 |
| 试过以后小队又改了一版 | 旧结果作废，重新试 | 4 |
| 两个窗口同时让它试 | 只跑一次，两边看同一个结果 | 3 |
| 本人中途说「先别试了」 | 停下、删副本；正在用的没动过 | 3 |
| 断电、进程被杀 | 下次启动先删剩下的副本 | 7 |

### 4.3 换上的那一刻

| 情况 | 怎么处理，本人看到什么 | 用例 |
| --- | --- | --- |
| 助理正用着它 | 写明在等谁，能「现在就换」「先不换」 | 9 |
| 那一次在等本人批准，一直不结束 | 写明在等你点头；是助理在用的，能在旁边打开那段对话，那张卡就在里面 | 9 |
| 一直有新的调用进来 | 每结束一次就试一次；随时能「现在就换」 | 9 |
| 确认单打开以后，插件被换了、停了，或又构建了一版 | 单子作废，按最新的重画 | 10 |
| 两个窗口都按了 | 第二个看到「已经是这一版」 | 10 |
| 等的时候关掉页面、退出登录、收回权限、收回又马上同意 | 等于先不换，什么都没写 | 10 |
| 写记录之前断电 | 还是旧的 | 7 |
| 写记录之后断电 | 下次打开是新的，接着抄；没记上的权限写「还差 1 样没同意」 | 7 |
| 抄到一半磁盘满 | 抄过的都登记了，旧表没动；写明缺空间，腾出来再打开就接着抄，也能换回 | 8 |
| 旧的有几万条，要抄几分钟 | 换之前就写「大约要几分钟，这段时间用不了」；抄的时候写到第几条；别的插件能用，每抄一批会顿一下（#4781 实测最长 0.6 秒）；关掉再打开接着抄 | 8 |
| 新的在一个空间起不来，别的都好 | 那个空间写明，别的照用；要换回是一起换回 | 8 |
| 换的时候正好有提醒到点 | 登记不动，起来以后照常响。一直起不来、过了 10 分钟的，按现有规则记为错过，写明 | 9 |
| 新的多要一样权限 | 单子上标「新」；按了只在这个空间给；别的空间打开时写「还差 1 样没同意」，在那里点一下 | 11 |
| 本人收回过的权限 | 继续关着；这张单子不能重新打开 | 11 |
| 工作流用到拿掉的动作 | 单子上点名；跑到那一步停下，不跳过 | 5 |
| 动作还在，但必填项、答案或影响范围变了 | 写「这一步要重新看一眼」；自动跑的按现有规则停下来重新问 | 5 |

### 4.4 换上以后

| 情况 | 怎么处理，本人看到什么 | 用例 |
| --- | --- | --- |
| 没打开的项目 | 写「下次打开时抄」；定时任务叫醒它时也先抄 | 9 |
| 回收站里的项目后来恢复、从备份恢复、从别处拷来 | 打开时自己抄，隔了几版也从最早的那张抄起 | 9、12 |
| 试过以后旧的里又添了两条，其中一条抄不过来 | 核对出来，插件页上面写明是哪一条，给「让助理修」 | 8 |
| 有一条一直抄不成 | 每次启动再试这一条，别的不重抄；一直写着少了哪条，旧表里还在 | 8 |
| 开着的标签页指着被拿掉的页面 | 回到插件的主页面，说一句「这一页去掉了」 | 5 |
| 换回去，再换上 | 新添的补抄；改过、删掉的以新的为准，单子上写明 | 12 |
| 连着改三版 | 每一跳都留着，从没开过第二版的项目也抄得全 | 12 |
| 在新的里删掉一条，旧表里还有 | 不会回来；要彻底没有，按「清掉旧的那份」 | 12 |
| 有项目还没抄，就想清掉旧的 | 不清，列出是哪几个项目 | 12 |
| 换回原来那版以后，想清掉旧的 | 没有这个入口：这时旧表就是正在用的 | 12 |
| 别的表还连着旧表，想清掉旧的 | 不清，写明「还有别的内容连着它」 | 12 |
| 旧表的编号是 1、2、3 往上数的，换回去又添了几条 | 换回之前就说明带不过来；再换上时列出是哪几条，能导出 | 12 |
| 插件是照老手册写的，已经抄过一遍 | 认得新表里已有的，只登记，不重抄 | 2 |
| 还在试用，改好以后和原来有不一样的地方 | 不自动换，写明哪里不一样，等本人按 | 4 |

### 4.5 另一台电脑、别的账号

| 情况 | 怎么处理，本人看到什么 | 用例 |
| --- | --- | --- |
| 另一台电脑上装着原来那版 | 照常用，不受影响，不提示、不暂停（总规范第 105 条） | 13 |
| 两台各有各的数据，两台都换上 | 各抄各的，互不影响 | 13 |
| 另一个账号 | 每个账号有自己的目录，互相看不到 | 已有 |
| 团队空间里的 | 那是另一份安装，这次不动。写明「团队里用的那份没有换」 | 13 |

### 4.6 停用、卸载、导出、恢复

| 情况 | 怎么处理，本人看到什么 | 用例 |
| --- | --- | --- |
| 停用时有工作流在用 | 开关旁边写明哪几条会停；照样拨得动 | 5 |
| 用到它的插件自己没开着 | 写「没法确认」，不写「没人用」 | 5 |
| 卸载并删数据 | 写明会一起删掉哪几个空间的几条，包括回收站里的项目；先给导出 | 14 |
| 导出几万条加大附件 | 边读边写，内存不跟着涨 | 14 |
| 导出中途取消或磁盘满 | 删掉半成品，写明没导成 | 14 |
| 导出时又在写 | 每个库按同一时刻的一份读，条数写进清单 | 14 |
| 表格里有以 `=` 开头的字 | 表格那份前面加一个 `'`，免得表格软件当公式跑；逐行那份保持原样 | 14 |
| 留着的构建装回来内容不一致 | 不装，写明原因，改走「选文件」或「让助理修」 | 15 |
| 包坏了，想先把数据拿走 | 不用起插件就能导 | 14 |

## 5. 逐条对审查 Skill

对的是 `skills/molis-code-review` 在 `3d7a4e9186`（2026-12-31）的版本，七个分册都读过。只列和这次有关的。

### 5.1 九道门

| 门 | 这次怎么做到 | 拿什么证明 |
| --- | --- | --- |
| 一 · 不写死、不另造 | 「谁在用」补全 `actions.usages.read`；抄数据用 `requests.once`；副本用创作台现有的沙箱；等待和核对从 `renewTrial` 提出来共用；修复、导出改现有的。平台代码不出现插件名 | 每个 PR 写「查过哪些现有能力、为什么用或不用」；`health:check` 的插件名门禁 |
| 一 · 词表和正则（决定 90） | 拿掉了什么、错在哪、谁在用，全部比声明和错误码，不读名字、不读报错句子 | 用例 5：换成日语、换掉报错句子各跑一遍，结论不变 |
| 一 · 结构化（R3） | `moved`、`removals.ask`、试换结果都是带类型的字段；模型说「都抄过去了」不算数 | 用例 4 |
| 一 · 原话不改（决定 91） | 抄数据不许改字，按值比；导出那份逐行数据保持原样 | 用例 2、14 |
| 一 · 不设没依据的上限（A7） | 不设条数、大小、时长上限。空间够不够按实际算 | 用例 14 跑三十万条；评审查新常量 |
| 二 · 去特权 | 自带、外装、创作台做的走同一段替换、抄写、核对、换回、导出。副本试换在创作台里，因为只有它手上有没装的草稿 | 用例 9：同一份插件随包和外装各跑一遍 |
| 二 · 不替人决定 | 不自动换回；差异给本人看；拿掉的先问；「现在就换」由本人按。硬拦的只有 3.3 的三种 | 用例 5、8 |
| 二 · 少操作 | 一次确认；停用不加弹窗；没打开的项目不用管。只有「清掉旧的」和删数据撤不回，才确认 | 样稿按键数对照 |
| 三 · 五条主链 | 动作走动作服务；模型这条在副本里是断的；刷新用现有的 `plugin.changed`；不加轮询 | `boundary:check`；用例 6 |
| 三 · 取消就不写（C-09） | 每次等待以后、写之前重查安装、版本、单子、人和授权。收回后马上又同意，原来那次仍然作废 | 用例 10 |
| 三 · 在途合并 | 同一份草稿的试换合并成一次，合并前核对第二个人有没有权看；一边取消不停另一边 | 用例 3 |
| 三 · 保存和断电（D6、C-08） | 抄和登记同一次提交；`previous` 和新版同一次提交；旧表不动 | 用例 7：每一次提交之前杀进程，逐个试 |
| 三 · 隔离的环境不带授权 | 副本沙箱里先拒绝本机文件、联网、程序、账号、模型和派活，再装插件 | 用例 6 用真去读写磁盘、联网的插件验 |
| 三 · 预 1.0 不迁移（决定 69） | 平台自己的表只新建，不改列、不写升级代码。插件的数据由插件自己抄 | 评审查 `ALTER TABLE`、非空 `upgrades` |
| 三 · 删掉的要真没有 | 给「清掉旧的那份」；试换结果和日志里不留内容；导出默认不带旧表 | 用例 6、12 |
| 四 · 给模型的 | 提示词和手册写英文，方法放技能里，不抄进提示词；小队拿到的结果短而固定。改三轮、装满压缩后同一段对话接着做 | 提示词登记检查；用例 16 |
| 四 · 观测 | 现有的动作和安装记录够用，不加新埋点 | 评审确认 |
| 五 · 插件平台 | `moved` 可选，不写就和现在一样。未知键照旧拒绝 | 用例 2；Manifest 校验用例 |
| 五 · 创作台 | 做没做完只看记录和构建结果，不看助理的话；自己画的界面照样能装 | 用例 4、5 |
| 六 · 界面 | 读不出、没有、还在读、没换成，四种分开写；草稿、焦点、滚动位置留着 | 浏览器用例 |
| 六 · 文案七条 | ④ 单列一轮：中、英、日各一遍，逐屏对着真实状态读，查「试过／换上／换好／没换成」有没有说混 | 由没写这些句子的评审读，记录附在 PR |
| 七 · 测试 | 写进各自主人已有的文件，除了断电那个要新开进程夹具；不锁字面和样式；不写等半秒以上的死等；安全用例失败一次就算失败，不重试 | 评审按第七分册查 |
| 七 · 文档 | 5.4 的清单，和代码同一个 PR 改 | PR 清单 |

### 5.2 权限十类，动不动

| 类 | 这次 |
| --- | --- |
| 目录读写、项目命令信任 | 不动；副本沙箱里一律拒绝 |
| 插件本机访问和平台服务 | 判断不变。新要的只在按下的空间记；没同意的仍拒绝，多一个本人按的入口补上 |
| 动作、工具、助理逐项开关 | 编号不变，原来的开关照旧管用 |
| 外部接入和对外 MCP | 不动；副本沙箱里没有 |
| 跨空间 | 不动。试换和导出逐个空间核对归属 |
| 四类自有资产 | 不动 |
| 外部会话 | 不涉及 |
| 界面操控 | 不涉及；QA 的浏览器不能开副本 |
| 后台、定时、工作流许可 | 换上不续、不放宽；影响范围变了，按现有规则停下来重新问 |

不新增权限种类，不建第二份名单。`plugin_studio_removals` 记的是「东西可以拿掉」，不是授权，权限服务不读它。

### 5.3 最怕的错，故意弄坏一次

每条都要在 PR 里证明：把那行规矩改错，对应的用例变红。没红过的不算数。

| 故意弄坏什么 | 哪条变红 |
| --- | --- |
| 抄数据不登记，每次启动重抄 | 2：删掉的又回来 |
| 去掉第一跳 | 12：没开过第二版的项目少了数据 |
| 只比总数，不比编号 | 2：少一条、多一条，总数一样 |
| 副本沙箱接上真的模型，或把报错原文放回给小队 | 6：搜到了那段特别的字 |
| 去掉写记录前的重查 | 10：收回后仍然换上了 |
| 把等待挪进确认动作里 | 9：两头不动 |
| 退回时留着旧的 `previous` | 8：「换回」指错了版本 |
| 核对失败写成「都在」 | 8 |
| 查不到使用记录写成 0 | 5 |
| 收回过的权限随确认单打开 | 11 |
| 没抄完就清旧表，或清之前不查有没有表连着它 | 12 |
| 登记里带上这一条的内容 | 12：换回改过一条，再换上就报错 |

### 5.4 要跟着改和要删的

- **已改（定案）**：决定 70 ④、71 ④、146 ⑨ 加注，决定 150；`batches/114.md` 的对应几行；总规范 §5.5、第 105 条；`CALL-CHAINS.md`、`CONTRACT-CHANGES.md`、`PLUGIN-PLATFORM.md`、`POLICY.md`、`development-workflow.md`、`apps/local-host/README.md` 和路线图的条目说明里「升级就是新插件」的说法；审查 Skill 第五分册的两句，不先改，② ③ 会被拿旧口径判错。
- **手册和技能**：`elements.md` 的抄法（见 6 的 ⓪）、`PLUGIN-DEVELOPMENT.md` 的「Replacing an installed plugin」、`THIRD-PARTY-PLUGINS.md`、`HOME-DATA.md` 和 `SSOT-MATRIX.md`（三张新表）、随包章节 `skill-sources.json`、各包 README。
- **三处代码注释**（② 顺手改）：`plugin-core-specs.ts`、`declaration-problems.ts` 和 `tests/security-invariants-sync-discovery.test.ts` 里「升级就是新插件」的说法。
- **要删的旧代码**：`rehearse` 的空库路径；`outOfSight` 只看「变空了」的比法，和它在 `renewTrial` 里的用处，一起换成逐条比；`renewTrial` 里自己的等待循环。
- **留着的**：`supersedes` 和 `services.predecessor`，给别处发来的、用新编号升级的插件用。
- 做完以后，长期有效的规矩进手册和安全规则，这份方案随 `specs/plugin-builder-upgrade` 一起归档。

### 5.5 每个 PR 怎么过审

1. **动手前**：按决定 86 写四步评估，列出要复用的现有能力，和同时在改这些文件的别的 PR。
2. **写的时候**：只跑构建和直接相关的单测，先设隔离的 Home。
3. **开 PR**：合并前检查和浏览器用例交给 GitHub CI。正文写清改了什么、没做什么、5.3 里哪几条红过。
4. **入队前**：请一位没参与写的评审，用**当天 main 上**的审查 Skill，按第 6 节指定的分册通读全部手写改动，固定提交，另开工作树。只给代码和方案，不给我的结论。P0～P2 改完再请他复核；改动超出原来那几处，重新审。
5. **回执**：正文附上审查用的 Skill 提交、受检提交、读了哪些文件、每条发现怎么处理、哪些没验。
6. **全部合入以后**：在主线上整批再审一次，专看几个 PR 接起来的地方：试换和真换上是不是同一段核对代码，文案说的和实际做的对不对得上。

### 5.6 有意不做的

审查 Skill 同样反对防得过头：不自动换回；不做版本号和多版历史，只留上一份；不给停用加确认框；不拦自己画的界面；不给试换设时间上限；不为没打开的项目排队叫醒；不猜换回期间哪边的改动更新。

## 6. 分几个 PR

| PR | 做什么 | 主要动哪里 | 等谁 | 必读分册 |
| --- | --- | --- | --- | --- |
| ⓪ 手册的抄法 | SDK 的 `moveRows` 和登记的写法，手册改成用它，加「删掉、重启、不回来」的用例。这是现在就有的错，和 114-4 的定案无关。已经做好，在 molis-work#4781 | `packages/plugin-sdk`、`skills/molis-plugin-dev/elements.md`、迁移提示词 | 不等 | 1、4、5、7 |
| 定案 | 决定 150、批次页、总规范、审查 Skill 的几句、这份方案和样稿第三版 | 只有文档 | 已定 | 7 |
| ① 谁在用它 | 按插件问、首页和导航的回答、工作流补全。界面在 ④ | `action-words.ts`、首页和导航的主人、工作流的 `usages` | 不等 | 1、2、5、7 |
| ② 副本试换 | 抄数据一批一趟、`moved`、副本沙箱和它的画面、逐条比、关出口、`S-studio-sandbox-contained` | `plugin-data-specs.ts`、`plugin-studio/sandbox*.ts`、`preview.ts`、`plugin-holdings.ts`、`host-relay.ts` | 定案、⓪ | 1～5、7 |
| ③ 换上和换回 | 已做（2027-01-01）。共用的等待、在等谁、`previous`、每个空间的核对、还没同意的权限、清掉旧的、试用中的自动换新改用副本试。等待先不对本人的换上打开，等 ④ 有了说明再打开 | `plugin-trial.ts`、`plugin-install-service.ts`、`installed-plugin-lifecycle.ts`、`extension-host.ts` | ② | 1、3、5、7 |
| ④ 各屏 | 已做（2027-01-02）。「改一改」、`plugin_studio_installs`、拿掉先问、确认单、等它做完、换好以后、少了几条、还差 1 样、清掉旧的、停用和卸载前的说明、三语 | `horizontal/plugin-studio`、确认单、设置里的插件行 | ①②③ | 全部 |
| ⑤ 导出和装回 | 已做（2027-01-02）。流式导出和它的界面、要不要带旧表、本人做的从构建装回和它的界面、修好后各空间都重启、`S-plugin-data` | `plugin-data-export.ts`、`plugin-package-store.ts`、设置里的插件行 | ②④ | 1、3、5、6、7 |

原来的 ⑥「参考它做一个」不做，⑦「操作面存成视图或页面」改归 [`121-4A`](../post-anticorruption-roadmap/reference/batches/121.md#saved-surface)，⑤ 里应用自带的修复也去掉（[决定 162](../post-anticorruption-roadmap/reference/decisions.md#decision-162)）。

② 和 ③ 不能同时做，都动核对和安装服务。

**批次页 114-4 那一行的要求，各在哪里交**

| 要求 | 在哪 |
| --- | --- |
| 局部修改不误删 | ④，用例 5 |
| 缺包、损坏、卸载留数据、重启恢复（`PBU-13`、`PBU-14`） | ③⑤，用例 7、8、14、15 |
| 同一插件在两个项目写不同记录；个人空间换一次，两个项目都收到 | ③，用例 9 |
| 「A 成功、B 失败，B 用旧的」 | 按推荐改成「B 没过就都不换；换上后 B 出错，A 照用、B 写明、能一起换回」，用例 8 |
| 导出流式、不截断 | ⑤，用例 14 |
| 长对话多轮修补，压缩后同一轮接着做 | ④，用例 16 |
| 沙箱端到端冒烟 3～5 条 | ②，用例 17 |
| 对象回执直连 `120-3` | 已接：114-2 起，进行中说的话用平台那一份回执。④ 核过：一段对话从头到尾只改这一个插件，没有「改了哪件」要认；哪些没有了、谁在用它，由要去掉的卡、换上之前那屏和确认单点名（`removed.ts`），不另做一份 |

**每个 PR 做完的标准**：第 4 节里归它的每一行都有用例；5.3 里归它的都红过一次；三语在真页面里看过；手册和代码一致；独立评审没有剩下的 P0～P2。

**样例改完算哪一个**：2027-01-02 已定（[决定 165](../post-anticorruption-roadmap/reference/decisions.md#decision-165)）。点开样例，得到的就是本人自己的一份，之后照决定 150 改，旧数据留在原处。做法见 [114-5](../post-anticorruption-roadmap/reference/batches/114.md#batch-114-5-plan)。

## 7. 怎么验

### 7.1 用例

| # | 造什么 | 看到什么才算过 | 放哪个文件 |
| --- | --- | --- | --- |
| 1 | 有草稿、草稿删了、别人的包、另一台做的包 | 入口的字和去处都对；重写后编号不变；不会有第二份草稿 | `plugin-studio-install` |
| 2 | 一组故意写坏的新版：漏一条、多一条、改数值、改旧表、重启重抄、删了又回来、少一跳、登记了却没抄、漏抄连着的表、编号变了、不认提醒、换不回去、换回去能看但添不进、同步的表；照老手册写的插件；另有一个带「今天」的查询 | 每种都说得出是什么、第几条；好的那版判都在；带「今天」的不误报；排序值相同的翻页不漏 | `plugin-studio-sandbox`、Manifest 校验的文件 |
| 3 | 带库、键值、附件和设置的插件，两个空间；空间不够、一直在写、取消、两个窗口一起试 | 副本里和原来一样；原来的库一个字没变；结束后临时目录是空的；只跑一次 | `security-invariants-plugin-studio-sandbox` |
| 4 | 假模型在回话里说「都抄过去了」；试过以后再构建；还在试用时改出不一样的结果 | 仍按核对结果判；旧结果作废；不自动换上 | `plugin-studio-team` |
| 5 | 工作流、首页、角色都在用；拿掉一个动作、改一个动作的必填项；工作流没开着；使用记录清空；换成日语、把报错句子换掉各跑一遍 | 点名列出；没点头不算做好；写「没法确认」「没有记录」；换语言结论不变 | `action-usages`、`plugin-studio-uses` |
| 6 | 副本里放一段特别的字；草稿故意报错、写日志、拿它当错误码、调模型、派 AI、联网、读写磁盘 | 模型请求、小队消息、工具结果、宿主日志里都搜不到；磁盘和网络没有动静；按「给它看」只出来那一条 | `security-invariants-plugin-studio-sandbox-peers` |
| 7 | 照 `memory-process-kill` 的办法，在试换和换上的每一次提交之前杀进程 | 每次重开都是完整的旧或完整的新；抄过的不重、没抄的接着抄；没有剩下的副本；没同意的权限没有 | 新开一个进程夹具 |
| 8 | 试过以后旧的里添一条抄不过来的，再重启三次；三万条；磁盘满；一个空间起不来；退回一次再换 | 写明是哪一条，重启时只再试这一条；三万条先写了要多久，说得和实际差不多；旧数据都在；不自动换回；按「换回」回到对的那版 | `installed-plugin-host` |
| 9 | 三个空间：开着、关着、回收站，各有各的记录；有调用在跑、那次调用又要用同一个项目的队列；有提醒到点；停用着的；随包和外装各一遍 | 在跑的做完；不会两头不动；换一次，每个空间都是新的、记录各是各的；提醒没丢；停用的还是停用 | `installed-plugin-host` |
| 10 | 等待期间：收回、收回又同意、停用、卸载、换了一版、关页面、两个窗口 | 该作废的都没写；只换一次 | `security-invariants-plugin-trial` |
| 11 | 收回过一样；新的多要一样；没起来再来一次 | 收回的还关着；多要的按了才有，而且只在这个空间；助理、工作流、插件自己都按不了 | `security-invariants-closed-permissions` |
| 12 | 换上、记三条、删一条、重启、换回、再添一条改一条、再换上、清掉；另一个项目从第一版直接到第三版；编号往上数的旧表；连着别的表的旧表 | 删的不回来；条数和提示都对；没抄完不清；清完没有「换回」；隔版的那个项目一条不少；后两种不给清，别的表里一条没少 | `installed-plugin-host` |
| 13 | 两台电脑同步启停、首页和工作流；其中一台换上 | 另一台原来那版照常用，没有被停 | `security-invariants-partition-enablement-sync` |
| 14 | 三十万条加大附件、边导边写、取消、包坏了、库坏了一张表、`=` 开头的字、还没抄的空间 | 内存不随条数涨；条数和清单一致，逐行那份每个字都和原来一样；没有半成品；没抄的空间旧表当正文导 | `plugin-data-export` |
| 15 | 三类包各弄坏一次；内容不一致的包 | 自己做的和从文件装的能修好，每个空间都起来；应用自带的写明重装应用；不一致的拒绝 | `security-invariants-broken-package-uninstall` |
| 16 | 同一段对话改三轮，中途装满压缩 | 还是同一段对话、同一轮接着做；请求的开头部分没变 | `plugin-studio-long-work` |
| 17 | 构建 → 启动 → 调用，五种插件各一条：有库、只有键值、只有动作、带附件、改过一次样子 | 都走通 | `security-invariants-plugin-studio-sandbox-peers` |

浏览器里再走一遍完整的流程，用日语和美西时区各一次，390 宽一次。

### 7.2 真实模型

用 deepseek-flash 走三件：报销加「谁先付的」（旁边加一张小表）；报销改成记外币（建新表抄过去，有一条没写币种）；去掉「存成 PDF」（要先问）。看小队会不会用 `moveRows`、会不会留住每一跳、会不会把算不出来的写成「没写」。

### 7.3 要本人看的

样稿已定稿；`S-*` 五处条文各一次；合入前用自己的一个插件在隔离的环境里走一遍。

## 8. 为什么不做成新的一份

留作以后再问时的依据。换了编号，下面每一样都要另做，漏一处就坏一处：

- **二十多类记录记着旧编号**：工作流的步骤、触发和撤回，首页的布局和卡片，导航，角色的工具和默认，判断规则和本人改写的提示词，验收、关注和「不让 AI 看」的标记，日程和简报里点名的插件，表单、图表、待办、Git 里的引用。浏览器里开着的标签页服务器改不到。
- **本人关掉过的会自己开回来**：「助理不许用」「外部工具不许用」「关掉的角色、技能和通知」不记在插件自己名下。处理过的「等我处理」会重新冒出来。
- **撞名**：默认规则、连接服务和网站解析各只能有一个主人，旧的还在就装不上新的。
- **两台电脑**：停旧的会同步过去，新的包不会，另一台两个都没有。
- **安全规则要多放宽两处**：一次确认管几个项目，旧插件绑着的账号带过去。

它换来的是：一个项目没搬过来别的先换，新旧能同时开着，数据同步的插件也能大改。

## 9. 开工第一天先核的

| 核什么 | 怎么核 | 影响 |
| --- | --- | --- |
| 一批合成几趟来回以后，三万条要多久 | 已量：很忙的机器上 53 秒，不忙时约 22 秒（原来 141 秒） | 再加大每批省不了多少，别的插件却要多等，所以每批仍是 50 条 |
| 插件一直在写时，拷副本会不会总是从头来 | 已量：会，15 秒也拷不完 | 改成一次拷完，不分批 |
| 留着的构建再打包，内容和装着的一不一样 | 换一个 SDK 版本再打一次 | 不一样就在安装时直接留那份包 |
| 所有项目共用一份的插件（`runtime.scope: home`），库在哪、几个空间同时启动会不会各抄一遍 | 已查：库还是每个空间一份，各抄各的 | 不用按库加锁 |
| 副本沙箱的内存 | 已量三万条：整套试一遍 6.7 秒（不含抄），宿主占用约 400 MB，别的操作最多等 0.17 秒 | 一个空间一个空间来 |
