# 整体设计 · 按批次的定样说明

打开 [index.html](index.html)，点「按批次看」。每一批是一排屏，能前后翻；网址后面加 `#屏名` 直接到那一屏，例如 `index.html#mem-one`。

大方向由用户 2026-12-14 认可（第四版）。本文件说明每一批定了什么、对应哪几屏。各批的「体检」要读当时的代码，不在这里，仍按路线书在该批第 ① 步做。

## 所有批次共用的规矩

- **版面**：页签在上；一栏里左边列表、右边内容；能左右或上下分屏。正文和输入胶囊同一根中轴。够宽时开关列表、侧栏和对话，正文不移动。
- **列表**：全产品一张列表，三种宽度。没打开条目时是整页，点开一条缩成一列，收起后只剩「2 / 7」，点数字能叫回来。行的样子处处一样：状态、名字、近况、谁、时间。来信这类带摘要，宽一点。
- **右侧栏**：六格常驻标题栏最右端，依次是置物架、灵光、资料、浏览器、电脑、讨论。收起时图标仍在原位；一次开一格，再点一下收起。某一条、某一版的细节也在右侧打开，带自己的标题和关闭。
- **底部**：框外两个圆是你和项目；框里左边的圆是状态，橙色表示有事待确认。
- **颜色**：橙色只表示等你；蓝色只用在选中、链接和进度；角色各有一个颜色，只用来认人。
- **不替用户做主**：不排优先级；简报和主动帮手默认关；对外发送、付钱、删掉找不回的东西永远先问。

## 各批定了什么

| 批次 | 定下的做法 | 屏 |
| --- | --- | --- |
| 91-0c 列表、多选和 @ | 列表的三种宽度、分组、筛、键盘（上下走、回车开、X 勾上、Esc 回整页）。@ 一张表分两组：交给谁、带上什么。勾上几份后，动作收进输入框。全局目录默认关，从右上角「布局」打开，一次展开一组，由 91B-1 落地 | `list-full` `list-status` `pages` `list-fold` `list-todo` `dir` `mention` `tagged` `long` `slash` `many` |
| 111-3a 空间、发布与引用 | 个人空间排第一；发布是固定一版；项目里的引用只读，有新版自己决定换不换，想改就另存；被撤回只剩标题和时间 | `shell` `rail` `side-files` `side-idea` `side-talk` `split` `stack` `switch` `me-first` `me` `publish` `publish-many` `uses` `ref` `ref-copy` `ref-gone` `library` `pack-add` `disk` |
| 114-2 创作台 | 一句话开始，最多问两句，三个样子挑一个；谁在搭哪块看得见，搭好的先能点；试用时要真做的事只列出来；验收分「行的、修过的、要你试的」 | `studio` `studio-ask` `studio-pick` `studio-make` `studio-qa` `studio-code` `studio-install` |
| 115-1 Coding 日常 | 主路径四样：标准或 Goal、联网、旁问、分叉。任务板在右侧。重启后本地的自己核对，对外发没发出去要你定，定之前只看不写 | `coding` `goal` `board` `recover` `net` `approve-out` `approve-box` `hooks` `browser` `browser-ai` `computer-ask` `computer` `fork` `btw` `outside` `handoff` |
| 115-10 Coding 第二波 | 计划页把主张、代码、要你定的放一起，能批注后送回；老代码一片一片换，对不上只停那一片；深查前先说开几路、花多少 | `plan` `modern` `modern-diff` `review` `ci` `deep` |
| 116-1 记忆 | 分类、卡片、一条条三层；一条只有一份，范围能多选；会过期的写日期，会变的写「用前先查」；归纳出来的挂着依据；整理过的都能还原 | `knows` `mem-short` `mem-one` `mem-rule` `mem-card` `mem-dream` `mem-past` `mem-used` `mem-said` `mem-inc` |
| 117-1 助理 | 自己拆活派人，也能直接 @；「每步先问我」「一直办到完」在对话右边开；设置三块：认识你、定时简报、主动帮手；安静准备的只有一行虚线 | `team` `ask-step` `as-goal` `dock` `intro` `intro-done` `briefing` `brief-page` `helper` `offers` `terminal` |
| 118-1 引导 | 第一问、最多两句补问、一屏预览，每步都能跳过；中途走了都还在；存摆法不存内容 | `welcome` `ob-ask` `ob-preview` `ob-resume` `ob-new` `ob-open` `prep` `ob-save` |
| 119-1 情境与置物架 | 划选条五个位置固定，停半秒第四个换成推荐；轻的松手就放加撤销，重的先看样子；在一行上按 M 能用键盘放 | `pick` `pick-date` `pick-more` `make` `drag-light` `drag-heavy` `drag-key` `shelf` `recipe` `edge` `service` |
| 120-1 输入与回执 | 第一次用麦克风先说清用什么听写；每句话下面写用在哪、没用上为什么；新材料到了接着办，到次数就停下问 | `mic-first` `voice` `voice-fail` `receipt` `steer` `arrive` `arrive-limit` `receipt-else` |
| 121-1 智能呈现 | 下一步建议放输入框里（推荐），放框上的做了对比；让你选的控件选完收成一行；智能整理点了才排，说清理由 | `next-in` `next-up` `next-split` `next-splitup` `choose` `workcard` `workcard-text` `home` `tidy` `confirm` `worklist` `accept` |
| 122-1 主线 | 事项和对话同一张表；一次只提一条发现，点了才连；轻事项能变待办、日程、Issue，也能变回来 | `lines` `lines-group` `lines-time` `lines-conv` `lines-all` `finds` `switch-matter` |
| 123-1 文稿与数据 | 问卷自动进表；图表旧了只提示，点了才刷新，定稿后冻结；AI 写的段落左边一道细线，改过就没了，来源一直查得到 | `data` `data-rows` `chart-old` `chart-frozen` `template` `versions` `word` `origin` `flow` |
| 124-1 资料与连接 | 一张表写清每个服务能看、找、写、盯；附件读了哪个、没读哪个写在旁边；没字幕就直说；资料变了逐条列出照旧版写的地方 | `links` `service-on` `service-off` `mcp` `attach` `captions` `no-captions` `recheck` |
| 125-1 日程、待办与提醒 | 重复用人话写，并列出接下来三次；同一个人的几件一封信催；通知四档，按平台和能力包分；角标只算待确认的和 @ 你的 | `repeat` `todos` `nudge` `notify` `bell` `later` `dock-badge` |
| 126-1 外观与语言 | 点一下就换；六个颜色边改边看；太淡只提醒不拦；跟助理说感觉，给三种试 | `look` `palette` `palette-faint` `palette-ask` |
| 128-1 空间传递 | 原样轻抬，走弧线收成一枚，落点接一下。推荐 440 毫秒、弧度 20%、收到 32 像素。只在你正看着的时候飞 | `motion` `motion-shelf` |

## 和路线书写法不一样的地方

这几处是合成整体时改的，实施前以用户确认为准。

1. **后台任务没有单独一格。** 现在产品的右侧栏有「后台任务」，这里并进输入框里的状态圆和事项清单，免得两处都报数。
2. **通知从你的圆点开。** 路线书写的是通知铃，这里没有单独的铃，有新通知时圆上带一个蓝点。
3. **宽窗口里点开一条，列表默认留一列。** 路线书里文稿、待办这类点开后列表先收起。这里按你要的双栏默认留着，窄到 760 以下才自己收起。
4. **多选条放进输入框。** 组件板的多选条贴在列表底部；这里勾上的东西收进输入框，动作和「说一句」在同一处。
5. **浏览器可以搬到分屏。** 平时在右侧栏，嫌窄时点一下放到旁边。

## 没有画的

- 日文界面：外观页里有选项，原型只写了中文和英文。
- 创作台的「改已装的」和「搭场景」：路线书安排在 114-4、114-6 各自定样。
- 91-0c 的开发示例和评审指引是文档，不在原型里。
- 128-1 选了六种有代表性的去处，没有把 31 个场景逐个画出。
