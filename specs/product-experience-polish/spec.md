# 全产品界面、空间布局与行为反馈深度打磨（含开发指引收口）

状态：第 91（91A）与第 91B 批（`91B-0`～`91B-4`）均已合入 `main`，后续逐插件体验细化持续在正文跟进（2026-12-31 同步；原 2026-11-18 整理，实现：第 91／91B 批主会话）。与[对话与执行流式体验](../conversation-execution-ui/spec.md)合并为统一体验专项，排期为路线书[第 91 批（第一段 91A）](../post-anticorruption-roadmap/reference/batches/91.md)与[第 91B 批（第二段 91B）](../post-anticorruption-roadmap/reference/batches/91b.md)（[路线书决定 55](../post-anticorruption-roadmap/reference/decisions.md#decision-55)）。

- **档位与分类**（[开发流程 §1.1、§1.2](../post-anticorruption-roadmap/reference/development-workflow.md#1-分档分类与决策)）：大需求；体验与效果（视觉工艺、文案状态、空间布局、行为反馈、轻动效）、横向能力（Design System 原语与控件板、Plugin Frame 客户端脚本、统一日期/等待/Toast/自动保存/确认桥、生成插件渲染器、开发指引与创作台 Skill）、产品线（全产品入口与 23 个内置插件、4 个官方订阅源集成、IM、侧栏、Artifacts、Sessions）。
- **决策标记**：已定方向（用户 2026-11-18 确认[决定 55](../post-anticorruption-roadmap/reference/decisions.md#decision-55)）——采用 `91（91A） + 91B` 双段推进，剔除 `44-7` 待删的桌面胶囊，同步更新后续开发指引与创作台 Skill，并在 `91B-4` 收紧自动化门禁。可选组件沿用 [#2635](https://github.com/molis-ai/molis-work/pull/2635) 标本，目录与发布按 [§2.3](#workbench-directory) 分项验收。仍需复核的有 ① `91B-4` 改动门禁脚本与阈值前按 `AGENTS.md` 门禁流程复核清单；② `UXP-14` 本人实物走查。其余直接做。
- **相邻的线**：承接 [36A](../post-anticorruption-roadmap/reference/batches/36a.md)（底栏第十三版壳层、首页「项目的第一页」、Coding 前后半、设置页二段、动效曲线收口）与 [conversation-execution-ui](../conversation-execution-ui/spec.md)（`91-1`～`91-4` 流式内核）；与 [44-7](../post-anticorruption-roadmap/reference/batches/44.md#batch-44-item-7)（删除桌面胶囊）和 [56-1／56-2](../post-anticorruption-roadmap/reference/batches/56.md)（通知恢复页与切换后新入口复核）严格不重叠；`91-5` 落定的开发指引与创作台规范直接服务后续 `38～89` 批及所有新插件／生成插件。
- **预警触发条件**（开发流程 §6）：① 页面单资源体积一次增长超 `10 KB` 或新增页面资源（红线，先问用户）；② 插件开发 Skill 或创作台指引变动按第 4 节验证；③ 任一门禁规则放宽或新增豁免。

---

## 同页视图切换和窄窗搜索（2026-12-29 一骏确认）

- 「评论 / 备注」样稿确认后，按[设计规范](../../docs/design/DESIGN.md#components)统一检查插件、全局目录、工作台和设置中切换同一块内容的短标签组。由各调用方明确用途，设计系统按现有选中状态绘制，保留点击范围、键盘操作、滚动和草稿。只改这类切换，语言、权限、类型等写入选项仍用分段选择器。保留工作台标签、可关闭的记录及导航卡片各自的行为。
- 并排检查收件箱、待办和文档列表。窄窗使用鼠标时，切换行跟随同样紧凑的搜索工具，首个标签对齐标题。待办六个常用视图排为两行，较长译文可换行。触屏目标至少 44px。
- 置物架在矮窗里要容纳两行视图标签。保留两行文件名和预览高度，打开、复制、提取和更多操作均在可点击区域内。用 `tests/shelf-client-boundaries.e2e.test.ts` 检查三语 209 × 280 场景。
- 订阅阅读页的工具栏变窄时，按方向键在「更多」中选择命令只滚动菜单，正文保持原位。用 `tests/feed-source-menu-refresh.e2e.test.ts` 检查窄窗下的选择、退出和保存。
- 用 `pnpm build` 和 `pnpm page-assets:check` 检查共享样式和插件资源。用 `tests/todo.e2e.test.ts` 验证搜索框尺寸、对齐和聚焦，用 `tests/shelf-client-boundaries.e2e.test.ts` 检查视图切换。文档评论与备注的焦点和切换在文档插件内单独验证。


> [!IMPORTANT]
> **2026-11-22 / 11-25 架构与排期终校（[决定 66](../post-anticorruption-roadmap/reference/decisions.md#decision-66)：[特殊逻辑平民化](../archive/plugin-specials-demotion/spec.md) + [统一工作分区](../unified-partition-plugins/spec.md)；[决定 68](../post-anticorruption-roadmap/reference/decisions.md#decision-68)：[`112`](../post-anticorruption-roadmap/reference/batches/112.md) Jelly 瘦身）**：① **执行顺序**：`91-0a`（`#2221`）与 `91-0b`（`#2222`/`#2230`）已合入，`#2258` 已提前完成 `BL-b44-shared-styles-plugin-names`（UXP-19）共享样式去插件名及 `findSharedStylePluginSelectors` 永久门禁，`#2259` 的统一布局要求已由 [§2.3](#workbench-directory) 调整。后续按真实接口逐项排期。② **纯平台部件归 `91B-1`**：Shelf 已收归纯平台 `modules/shelf`（`system.shelf`，`/api/platform/shelf`）、创作台已归 `horizontal/plugin-studio`，连同 `111` 交付的个人空间置顶切换器与按类市场一并在 `91B-1` 收口；③ **内置插件校准为 20 个平等分区插件 + 3 统一连接器驱动**：移除已于 `#2243` 删除的 `text-stats`、已于 `44B` 彻底删除的旧 `alchemist`（第 82 批重写）、并入 `rss` 的 `youtube` 及不存在的 `goal-canvas.ts`，且 `Jelly` 按 `112-2` 瘦身后「日历日程＋极简随手记」终态在 `91B-3` 打磨（不再保留原进展页、块级格式条与自造模型台）；④ 全量界面文案、词包与走查统一遵循 `#2307` **中 / 英 / 日（`zh`/`en`/`ja`）三语零二元语言分支**铁律（下文 §1～§6 早先基线盘点中提及的 `Alchemist`、`youtube`、`Plugin Builder` 等均以此终校与 [`91b.md`](../post-anticorruption-roadmap/reference/batches/91b.md) 为准）。

## 2026-12-29 订阅列表与原文（第一项插件适配）

按 VUX-36，只让局部变化影响相关元素。窄窗显示目录时，给「返回列表」文字单独的类名，两处窄窗规则只隐藏它，保留图标、标题、按钮的可访问名称和返回行为。用 `tests/style-has-scope.test.ts` 与 `tests/feed-source-menu-refresh.e2e.test.ts` 验证。

一骏确认订阅样稿后开工。只改 `plugins/native/feed` 的消息列表、阅读和对应测试。全局目录、来源设置、捕捉规则的实现、其他插件和工作台不动。保留原有授权和[附件读取决定](../post-anticorruption-roadmap/reference/batches/124.md#batch-124-5-attachments)。

- 列表按来源、状态、时间与标题识别消息，搜索、来源和筛选仍可用。全局目录直达、列表点入、阅读中刷新与返回保留各自的条件、焦点和位置。
- 在“已保存”与状态筛选之间切换时，按本人最近一次选择显示勾选和查询结果。刷新、重试和重开页面保持一致，保留搜索词、来源、时间及排序。各筛选组沿用工作台单选键盘操作，方向键移动焦点，回车或空格选择。“加入收件箱”从窄窗菜单移回宽窗工具栏时，仍能用 Tab 键到达。
- 从文章返回普通列表后，已发出的保存、加入收件箱和忽略继续执行，结果或失败原因在当前界面可见。保留已有撤销和新目标回执。迟到的关联目标或附件不再打开，已开始的列表刷新仍能完成。
- 原文的可用操作取自阅读查询，左上返回，右上常用操作和更多。按空间收纳，保留手动加入、目标可用性、转为其他类型、忽略和撤销。已完成的去向留在标题下，可查看说明。读长文时仍能操作和跳转章节，失败能原地重试。
- 正文、摘要和关联资料不重复展示同一段引言。正文为主时，附件按行显示可打开的文件名、大小和可用的提问入口。没有独立正文时突出文件，缺失、失败、不可打开和不可提问按附件实际状态展示。阅读查询没有可靠的语义主次或 PDF 预览数据，不按词语或字数猜测，不预读原件。由本人点击文件名后使用既有预览或桌面打开。样稿中直接展开 PDF 的前提是有可用且获准的预览。
- 验收执行 `pnpm --filter @molis-ai/molis-work-plugin-feed run build`，`pnpm test:run tests/feed-native-plugin.test.ts tests/feed-stage-races.test.ts tests/feed-attachments.test.ts tests/feed-page-writes.test.ts`。独立测试浏览器复验 `feed-source-menu-refresh`、`feed-convert` 与 `feed-attachments` 的端到端用例，覆盖 390px、600px、宽窗、长文、键盘、菜单、失败和恢复。按插件单独验收。

## 2026-12-30 全仓单行按钮

一骏以项目首页的「开始办」「生成简报」为准。同排「不用」「这类别再提」和页头「自定义首页」「帮助」在触屏上露出了整块点击区域。原有触屏规则只收紧部分变体，组件板和部分页面又自行加高。以下要求统一取代前次对宽窗、大号引导按钮的尺寸例外。

- 工作台、设置、登录与引导、插件和嵌入视图的单行动作按[设计指南](../../docs/design/DESIGN.md#focus-and-accessibility)绘制。各尺寸和主次、描边、危险、图标按钮的可见高度均为 28px。触屏按原生按钮保留至少 44×44px 的可点范围，含透明部分。保留强调层级、焦点、忙碌和禁用状态。放大字体或换行可随内容增高。菜单项、整行内容、输入框、系统窗口操作和对话输入栏各自的交互区域不按普通按钮裁切。
- 通过共享样式处理 SDK 和运行时添加的按钮，排查页面及窄栏覆盖。同步组件板、原型实件、在用样稿和开发手册。跨设备接续页独立加载样式，按相同尺寸验证刷新和提交。沿用现有操作、权限、数据和布局逻辑，不改历史验收记录。
- 核对登录过期后从菜单行变成主按钮的「重新登录」、发布面板移除、Git 翻页和 Coding 的步骤操作、表单、复制及结果按钮。移除局部固定高度，让这些单行动作随共享样式响应鼠标和触屏。
- 模型设置的同一行里，模型 ID、测试和移除操作的上沿与中心线都要对齐。390px 窗口用鼠标时三者按 28px 排布，触屏时为每个控件留出至少 44px 的点击高度。保留其他输入框的尺寸，以 `tests/model-settings-plan-a.e2e.test.ts` 展开参数和价格后的实际布局为准。
- 运行 `pnpm build`、`pnpm page-assets:check`、`node docs/design/kit/build.mjs --check`、样式、组件和边界检查。定向浏览器测试用真实首页、组件板和各入口样式表分别验证鼠标和触屏，含 390px、600px、宽窗，检查可见高度、边缘可点、键盘焦点和主次并排。验证待办和首次使用页的真实调用。

## 2026-12-29 窄窗按钮和待办对齐

一骏在待办 390px 截图中指出「完成」偏高、标题下和关联行不齐，要求全仓统一优化。范围扩展到工作台、设置和插件共用的按钮尺寸及各自的窄窗覆盖。保留各页布局、功能、权限、表单行为和触控目标，不迁移设置页或其他插件。

- 由设计系统提供紧凑操作尺寸。以容器或视口决定排版，以输入方式保留触控目标。窄桌面和分栏的常规单行操作按 28px，订阅、收件箱和待办的阅读工具栏在宽窗也保持 28px，宽度只决定能显示几项。其余宽窗的单行按钮也按上节统一。触屏保持至少 44px 可点范围，紧凑页头的主次按钮在范围内绘制。长文案允许换行，不压缩字号。独立控件如菜单行、列表行、日历、工作台输入栏按各自的交互契约检查。
- 待办页头按钮、翻页和更多居中。状态、截止和提醒顺序不变，按可用宽度成组换行。来源与关联行共用标题起点和行尾操作位置，删除入口可用，悬停不挤动标题。
- 用真实待办、收件箱、订阅及共用按钮样例检查宽窗、600px、390px 和更窄分栏，核对深浅色、中英日与触控。执行构建、相关测试、样式范围、依赖边界和规范检查。浏览器验证沿用独立测试环境，不启动个人浏览器。

一骏补充指出宽窗「完成」仍高达 34px，深色预览把中文样例配上了日文「完了」。复核三个阅读页的宽窄窗、主次操作和更多，共用主次操作和危险操作的紧凑外观也适用于宽窗触屏，保留 44px 触屏目标。动作和状态分开命名，中文预览只用中文界面与样例，外语单独验证。用 `pnpm page-assets:check` 复验，合并同范围重复选择器，不改限额。

一骏要求全仓再查一次。检查产品源码中的共用单行按钮、工具栏及高度覆盖，普通操作默认紧凑，局部只保留独立用途（菜单行、列表行、聊天输入栏等）的尺寸。检查所有中英日词典及完成、确认、关闭等动作的调用方。按钮表达所执行的动作，状态表达已发生的结果。保留日语自然用词、用户内容和有意的多语言样例。复验各语言键、实际页面、`tests/project-line.test.ts` 和共用组件。

### 正文下方的关联行

一骏补充的窄窗截图里，标题已对齐，但「来源」与「相关」的起点相差约 17px。全仓检查工作台、设计系统和各插件的关联内容、附件、记录等列表，修复同组可比较的字段因文字长度、可选操作而左右跳动的问题。保留原页面分区、来源文字、关联方向、打开和移除权限。

- 同组共用图标、名称、关系、值与行尾操作的位置。分组标题贴正文边缘，展开说明和修改记录沿用名称起点。隐藏操作、只读行和缺少状态时不移动相邻行。窄窗不足以读完时，整组把辅助信息放到名称下方，保留完整文字。
- 订阅附件按同一组对齐文件名、大小和可选的「提问」。异常或权限说明单独放到名称下方，不能迫使操作换到左边。保留附件是正文和附件辅助正文两种层次。覆盖 `tests/feed-attachments.e2e.test.ts` 的权限组合和窄窗。
- 共用文件列表按组对齐勾选框、类型、名称、大小、状态和移除按钮。会话资料的时间与轮次各自对齐，窄窗改在名称下读时间。用 `tests/arrival-components.test.ts`、`tests/conversation-reading.test.ts` 和不同列组合检查，保留项目规则、首次使用和资料打开行为。
- 用同一条待办比较 390px 前后坐标，另查宽窗、更窄分栏、触屏、长关系、多语言、只读和可展开来源。运行 `pnpm run build`、`pnpm test:run tests/todo-plugin.test.ts tests/style-has-scope.test.ts tests/plugin-styles.test.ts` 和受影响调用方检查。独立浏览器用例覆盖关联与打开。

## 2026-12-29 Cognia 资料阅读与对照

一骏确认了「样品运输与现场交接」的交互样稿。当前引用直接跳转，返回仅记条目编号，窄窗搜索框比同排操作高。改动限 Cognia 插件、三语词典及对应测试。沿用全局目录、历史版本、附件限制、草稿和明确提交语义，不改资料存储、授权、AI 选材与导入核查规则。

- 列表右上可直接新建资料，更多菜单与空资料库均可导入文件夹。搜索与提问共用输入，领域、来源和可读范围清楚。宽窗左上标返回目标，按当前列表在资料间切换。右侧放出处、整理为草稿、编辑与更多，宽度不足先收整理。保留导入、新建、多选、附件下载、目录及反向链接。桌面单行搜索与操作对齐，触屏保留命中范围。
- 阅读时点引用可核对固定版本的文字，宽窗并排，窄窗从下方展开。查看原件、查看最新版本再回来，仍在原资料的原段落。失效、失败和历史版本保留原有提示及只读边界。整理结果须经确认才写入资料库。丢弃草稿放在更多菜单，继续保留二次确认。
- 在「运费与单据」中改字，编辑、预览、核对已保存原文与引用之间切换，选区和未提交内容不串到其他条目。返回暂存，放弃修改先确认，保存失败可重试，保存为新版本后再读。
- 保持原插件资源预算。浏览器文件选择器仅需后缀、大小上限和跳过的目录，构建时从同版资料目录和 Cognia 的校验函数提取。对照完整目录测试，服务端仍独立核查每个文件，界面不载入其他读取器或错误定义。
- 以插件构建、`pnpm test:run tests/cognia-workbench.test.ts tests/cognia-directory-list.test.ts`、`pnpm t1` 和 CI 的 Cognia 目录、阅读浏览器用例验收。核对 320、390、600 及宽窗，覆盖三语和明暗主题。

## 2026-12-29 灵光想法与头脑风暴

一骏确认「把装箱照贴在箱盖内侧」样稿。原详情重复标题、切换想法要退回列表，助理可能收到上一条的讨论。范围限灵光插件、三语文案和对应测试。沿用全局目录、项目位置、转为确认及打开记录的宿主链路。右栏保留底部操作，不改宿主、设置、存储结构、权限、模型和其他插件。

- 列表从全局目录查找，保留新建、导入、读取链接、多选和加载更多。标题、首行、时间和去向各自对齐。详情左上返回想法列表和切换前后条目，右上交给助理、转为与更多。窄窗先收文字，桌面紧凑控件、触屏保留命中范围。侧栏快速记入后仍可展开同一条。主区的「并排打开」使用宿主现有的分栏规则，保留当前页。
- 同条想法只出现一次完整标题，直接编辑。位置、创建时间和保存状态在标题下，失败可重试。正文和头脑风暴用文字颜色区分，正文后仅显示真实来源和已转出的对象，按可用性打开，保留原文。未保存的修改先保存或由本人选择放弃，保留空白想法回收规则。
- 读想法时只取该条已有独立讨论的标识和消息数，不为浏览新建讨论。多选条目合并讨论时材料仍可核对。切换正文、讨论和其他想法保留未发文字、选区和阅读位置，助理只带当前想法与所属讨论的最近最多六条消息。慢请求不得换掉后选中的内容。
- 以插件构建、`pnpm test:run tests/lingguang-actions.test.ts tests/lingguang-blank-discard.test.ts tests/lingguang-plugin.test.ts`、`pnpm t1` 及 CI 的 `tests/lingguang-plugin.e2e.test.ts` 验收。核对宽窗、600、390 和 320 像素、右栏、三语及明暗主题。

## 2026-12-29 Jelly 日历与随手记

一骏确认「冬日器物展」样稿。原页面把翻月、新建和分类挤在两行，换视图按旧范围起点定位，从当天的随手记也不能直接进入整篇。只改 Jelly 插件、三语文案及对应测试。沿用现有日历、随手记和分类动作、全局目录、工作台版心、帮助和 SDK 重复设置，不改数据结构、宿主、设置或简报。

- 页首放日历和随手记切换、搜索、新建和更多，日期导航与月、周、未来两周列表保持同一位置。以选中日为切换和新建依据。月历突出标题，窄窗收成日期与标记。周视图保留全天和时间轴，窄窗按日看。列表保留键盘多选与批量操作。
- 当天的时间、分类线、标题与完成操作分别对齐。宽窗在右侧阅读和编辑，窄窗在日历下看安排、单独编辑。保留当天快速待办、重复次数与截止日期、修改范围、未保存退出保护和删除撤销。
- 当天可直接写随手记，展开后按来源返回到原日或原列表。支持独立标题、关联日期、Markdown 编辑与预览、列表内翻篇。切换保留编辑选区，自动保存遇到失败可重试，中文输入、合并冲突与刷新不夺走草稿。
- 验证用 `pnpm --filter @molis-ai/molis-work-plugin-jelly run build`、`pnpm test:run tests/jelly-actions.test.ts tests/jelly-calendar.test.ts tests/jelly-repeat-change.test.ts tests/jelly-directory-list.test.ts`、`pnpm t1` 和 CI 的 Jelly 页面用例。检查宽窗、600px、390px、深浅色、跨期返回、保存失败与重试。截图注明数据来源。

## 2026-12-30 目标列表、画布、看板与详情

一骏确认「冬日器物展」的目标样稿。原详情把下一步操作埋在摘要里，要求和关联目标要离开正文才能查看。只改目标插件、三语词条和对应测试。沿用全局目录、目标事件和平台验收，不改工作框、授权规则、存储协议、设置或智能简报。

- 顶栏保留返回来源、顺序切换、添加记录、当前主操作和更多。标题下读状态、已满足要求数、更新时间和预期结果。时间线、完成要求、关联目标和说明同栏切换。保留原有深链、草稿、输入、交付物、讨论、前后翻阅及早期记录。
- 普通待决定请求用原有方案名称和影响说明对齐比较。选择只带入决定表单，提交前可修改，失败保留输入。没有独立的报价或到达时间字段时不拆解原话。变更约定仍须单独批准或拒绝，选择方案不代替授权。逐项验收仍由平台负责，收尾始终是单独动作。
- 同一批目标可搜索、筛选和切换列表、画布与看板。保留层级、前置关系、归档和回收站。同一行的依赖线跨过中间一列时走行间，箭头与相邻目标的连线分开。返回时保留来源和位置，数字只显示已读取的事实。窄窗收起次要工具，主操作保持可达。
- 用 `pnpm --filter @molis-ai/molis-work-plugin-goals run build`、`pnpm test:run tests/goals-document-ui.test.ts tests/goals-tree-ui.test.ts tests/goals-kanban-ui.test.ts tests/goals-momentum-ui.test.ts`、`pnpm t1` 和 CI 的 Goals 页面用例验证。检查宽窗、600、390 和 320 像素、深浅色及三语，截图标清数据来源。

## 2026-12-30 自动任务列表与运行结果

一骏确认「核对 8 箱展品的签收情况」样稿。原页面在列表行内展开，操作在末尾，回复至多显示三行。只改自动插件、三语词典和相关用例。沿用全局目录、单句解析、重复规则编辑器、调度与原插件权限，智能简报、宿主和设置不动。

- 列表按任务、下次运行、最近状态对齐，保留待回复优先、停用和持续任务、分页、暂停全部与恢复、读取失败及模型设置入口。搜索和筛选不把未加载的任务报成没有。详情独立阅读，按当前顺序切换任务，返回保留筛选、位置和焦点。窄窗收起次要工具，主按钮保持紧凑。
- 助理任务先看下次运行、周期、只读范围与原指令。最新结果和运行记录使用同页文字切换。按 `schedule.tasks.get` 能返回的最近记录显示原对话回复，允许表格，区分运行成功、等待回复、失败、错过和对话已删除。没有回复时不编造结果，不再存一份对话。手动运行先确认，原计划不变。其他插件的任务按来源打开，只提供来源允许的停止操作。
- 对齐主线 #4695。未选择插件时助理只读，选了插件则保留文件夹选择、权限确认卡和未授权提示，详情与运行确认说明修改权限。检查 `tests/schedule-hands-changes.e2e.test.ts` 对授权前后、实际交办和结果的验证。
- 新建和修改时保留原文、确认、撤销和离开保护。切换、刷新、保存失败不能覆盖草稿或把一项任务的结果放到另一项上。
- 验证用 `pnpm --filter @molis-ai/molis-work-plugin-schedule run build`、`pnpm test:run tests/schedule.test.ts tests/schedule-host.test.ts tests/schedule-resident-runtime.test.ts`、`pnpm t1` 和 CI 的 `tests/schedule-isolated-page.e2e.test.ts`、设置往返与恢复用例。检查宽窗、600px、390px 和深浅主题，截图注明数据来源。

## 2026-12-30 风险列表、详情与复查

一骏确认「两箱展品可能赶不上今晚的布展」样稿。原先风险等级与负责人分散，进展混在变更记录中，填写入口在正文下方。本片从 `fd56a719ec` 起按 Mode L 单插件、单 PR 交付。核过在途 PR 与主线风险页面，沿用[风险决定](../archive/risk-plugin/spec.md)、全局目录、原动作、数据、授权、复查调度及关联对象的宿主展示。不动其他插件、宿主、设置和共用合同，无须先拆公共能力。

- 通过已有 `risk.list` 搜索标题、描述和处置计划，保留状态、影响、负责人、关联筛选和分页。按状态分组，名称、等级和负责人对齐。只按当前已加载的分组顺序切换，返回恢复筛选、位置和焦点。区分没有风险、没有匹配、全部关闭、读取失败。
- 详情置顶编辑和记录进展，标题、描述和处置计划优先。宽窗两列，复查接在概况下，进展和相关内容对齐。窄窗按阅读顺序排成一列，主按钮保持紧凑。保留侧栏快速编辑和展开。进展只看手写内容，切换后查看变更。沿用原事件，关联槽位请求宿主的行视图，不复制来源或私有回复。
- 编辑即时预览影响与可能性对应的等级。保护草稿、输入法和失败重试。复查选择日期、时间和重点后才提交。提交期间保留并锁定输入，回执不明时在弹窗内核对该风险的复查计划，不重复写入。保留暂停、恢复、删除确认及既有对话入口。关闭后只能重新打开或管理已有复查，保留原撤销语义。320px 触屏按序号仍能在当前筛选结果间切换。
- 用 `pnpm --filter @molis-ai/molis-work-plugin-risk run build`、`pnpm test:run tests/risk-plugin.test.ts tests/risk-directory-list.test.ts`、`pnpm t1` 及 CI 的风险、列表按压与侧栏用例验证，检查宽窗、600、390、320 像素与深浅色、三语，截图说明数据来源。

## 2026-12-30 工作流编排与正文核对

一骏确认「整理布展交接单」微调稿。原页返回按钮、标题和步骤起点错开，核对正文有内外两层边框，窄窗还为整步预留菜单宽度。以 `471ec64753` 为基线，只调整工作流插件的呈现和相关验证。保留 [124-3](../post-anticorruption-roadmap/reference/batches/124.md#batch-124-3-scope) 与 [124-8](../post-anticorruption-roadmap/reference/batches/124.md#batch-124-8-scope) 的流程、全局目录、授权、调度、草稿和失败处理。无需新增公共组件、接口或数据。

- 保留纵向连线、一句一步、句内选择和步骤引用。返回与序号同轴，标题、句子、处理要求和添加步骤左对齐。右上角保留紧凑的运行或停止按钮。操作菜单出现时不移动正文，窄窗和触屏留足点击空间。运行记录仍在原页展开，时间和状态分列对齐。
- 保留当前步骤下的核对框，正文直接编辑，单层浅底、聚焦一条细线，确认与结束紧随其下。逐条核对仍可跳过当前项。原文、结果展开、时间配置、批量选择、发送审批和未保存提示各守原位。未保存的编辑不能绕过重试直接运行。
- 用 `pnpm --filter @molis-ai/molis-work-plugin-workflows run build`、`pnpm test:run tests/workflows-draw.test.ts tests/workflows-editor-words.test.ts` 和 `pnpm t1` 验证。检查宽窗、600、390、320 像素、深浅色与三语。沿用 CI 的工作流编排、核对后传递原文、逐条处理和保存失败用例，截图注明样例数据。

## 1. 目标与边界分工

基于 `origin/main`（`f5efe316a2`，已含 `#2110` P0 急救、`#2120` 词包治理、`#2127` 设置页 P5 第一段、`#2132` 决定 53、`#2134` 助理代码重绘与 `#2135` 第 91 批立项）的全仓 38 个产品表面深度走查，Molis Work 已具备扎实的 Soft Workbench 设计底座，但存在三类跨表面系统性体验债：
1. **组件与语义孤岛**：生成插件渲染器、多处内置插件与边缘外壳尚未统一消费 `mw-*` 原语，存在加载失败白屏吞错、拿译文做分支判断、一屏多阳色、不可逆删除误用正向墨蓝、按钮左右反序、色彩语义倒置、琥珀色被稀释、21 处原生日期/时间与 11 处阻塞 `window.confirm / alert` 裸露、手敲字符图标与私绘 SVG 等问题。
2. **空间与响应式布局断层**：分屏窗格 `.tab-pane-body` 未声明容器查询，16 个页面与插件仍绑窗口 `@media` 导致桌面二分屏或开右侧栏时 `540～680px` 窄窗格双栏挤压；主从列宽与底色分裂并存在「纸中套卡 / 卡套卡」；全仓散落 12 种野生版心宽度甚至同页左右跳轴；首屏多层顶栏堆叠「头重脚轻」。
3. **用户行为反馈闭环缺口**：`MICRO_INTERACTION_CLIENT_SCRIPT` 在全平台插件 iframe、侧栏、Home 插件页与 IM 漏挂（导致全量内置插件分段滑块与 `⌘+Enter` 弹窗提交失效）；侧栏/IM 不在 `${PAGES}` 作用域导致按压弹簧与勾选绘制脱落；缺少统一异步按钮等待助手 `window.molisBusy` 造成 21 插件未走 `data-loading`、整页 `inert` 冻屏或零延迟瞬闪；`molisCraft` 五大轻动效全仓仅 4 处真实调用；8 套 Toast 与 7 套自动保存各自为政；`copy-feedback.ts` 默认文案硬编码中文。

### 与既有／在途批次的精确边界（零重复、防撞车）

| 既有／在途批次 | 归其负责（本需求不重做） | 归本需求负责（`91A` + `91B`） |
| --- | --- | --- |
| **[36A](../post-anticorruption-roadmap/reference/batches/36a.md)**（决定 52／53） | 顶部方案 C、第十三版底栏 `helm.html` 与对话／信息栏、Coding 前后半主体、设置页 P5 二段（10 页主体）、首页「项目的第一页」（含 Work Brief 甲方案双栏）、`36A-7` 五处散落曲线收口 | 底座 `@container`、四档版心令牌、`molisBusy`、统一 Toast/自动保存/日期增强器、Coding 剩余微瑕（硬编码中文、`mw-button` 拼写、归档改 Undo、越界琥珀/胶囊）与全部未覆盖的 23 插件、4 个官方订阅源集成及外壳伴随表面 |
| **[44-7](../post-anticorruption-roadmap/reference/batches/44.md#batch-44-item-7)**（决定 42） | 删除桌面菜单栏胶囊（`apps/desktop/src/capsule-shell.ts`） | **显式剔除桌面胶囊打磨**，不投入重复工时 |
| **[56-1／56-2](../post-anticorruption-roadmap/reference/batches/56.md)** | Attention 唤醒/角标/系统通知、插件通知恢复页（`PF-A09`）与 16 切换后新入口的 `audit-ui-copy` 复核 | 其余 23 插件、4 个官方订阅源集成、生成插件渲染器与外壳已有入口的文案/双语硬编码清零、按钮词性修补与插件市场 0 条待核对常态隐藏 |
| **[conversation-execution-ui](../conversation-execution-ui/spec.md)**（`91-1`～`91-4`） | 个人助理与 Coding 的单连接 SSE、流式吐字平滑引擎、恒定 `20px` 状态环、200 轮零跳变回滚、Agent Host／Prologue 热路径 | 共用 `91-1` 共享核心与 D 轨评审窗口一次落定全站体验底座，在 `91-5` 统一沉淀开发指引，在 `91B` 收口全产品表面与三层门禁 |

---

## 2. 平台体验底座规格（并入 `91-1`）

### 2.1 行为反馈底座（0ms 按下 → 250ms 静默 → 原位等待 → 回执／回滚）

1. **补载微交互与轻动效运行时脚本、下沉触觉原语**：
   - 在 `apps/workbench/src/plugin-frame.ts`、`apps/workbench/src/side-view-document.ts`、`apps/workbench/src/home-plugin-page.ts` 与 `packages/im-ui/src/client.ts` 全量补齐 `MICRO_INTERACTION_CLIENT_SCRIPT`（恢复全部现役内置插件的 Rubber Segment 分段滑块与 `<dialog>` `⌘+Enter` 快捷提交），并为侧栏、Home 插件页与 IM 补齐缺失的 `CRAFT_FINISH_CLIENT_SCRIPT`、`REFLOW_CLIENT_SCRIPT`、`COPY_FEEDBACK_CLIENT_SCRIPT` 与 `STATE_RING_CLIENT_SCRIPT`。
   - 将按钮 `scale(.97)` 弹簧按压、复选框 `scale(.86)` + `craft-tick`、单选框 `craft-pop`、开关拉宽弹性与输入框雾蓝焦点光晕从 `${PAGES}` 窄选择器下沉至共享原语层（`packages/design-system/src/styles/buttons.ts`、`primitives.ts`），同时为 `side-view-document.ts` 等补齐语义页面类，使全产品所有 `mw-*` 控件触感一致。
2. **统一异步按钮繁忙助手 `window.molisBusy(button, work, options?)`**：
   - 自动加防连点锁、设置 `data-loading` 与 `aria-busy`、自动插拔 `.mw-spinner`（严格遵守 `DESIGN.md` `250ms` `mw-loading-in / mw-loading-out` 延迟，有图标时原位等宽替换不抖动），在弹窗内支持拦截 `Esc` 关闭并在 `finally` 绝对释放；彻底淘汰手写 `button.disabled = true` 灰死僵住、整页 `workspace.inert = true` 无声冻屏及 `Diff` 等绕开 `250ms` 的双图标瞬闪。
3. **统一宿主 Toast 契约（收拢 8 套分裂实现）**：
   - 扩展 `host.showToast(message, options?)` 至唯一宿主 `.mw-toast` 队列（继承 `placement.ts` 控件避让逻辑，底距统一 `calc(var(--helm-h) + 14px)`），淘汰 `settings-plugins`、`account-menu`、`issues`、`workflows`、`work-brief` 与灵光 `.lingguang-note` 等各自独立实现；
   - 三档规范时长与无障碍：纯确认 `2800ms`（`role="status"`）、含撤销或后续动作 `6500ms`（悬停或聚焦暂停倒计时）、错误态 `role="alert"` + 单次 `mw-toast-nudge` 轻颤且不因单行 `nowrap` 截断；每次触发必清前序计时器。
4. **统一五态自动保存模型与复制／回滚原语**：
   - 第 91 批委托复验发现，组件板的自动保存示例在公共控件脚本载入前没有绑定。反馈页要等依赖就绪再初始化。勾上模拟失败并编辑后应显示失败、保留原文和重试入口，取消模拟并重试后应显示已保存。用 `tests/catalog-workspace.e2e.test.ts` 从实际页面复验。只改开发组件板，业务保存逻辑不变。
   - 在 `packages/plugin-sdk` 提供统一自动保存状态渲染：`idle`（静默隐退，常态不刷绿也不占位）→ `dirty`（中性灰「未保存」）→ `saving`（超 `250ms` 显微环「保存中…」）→ `saved`（轻闪 `640ms` 后 `2s` 淡回静默）→ `failed`（红色常驻 + 保留草稿 + 就地 `mw-btn--link`「重试」）。
   - 修复 `packages/design-system/src/browser/copy-feedback.ts` 硬编码中文默认值 `"已复制" / "复制失败"`，改为经 `globalThis.t` 读取双语键；提供 `optimisticToggle` 乐观开关失败回滚助手（失败自动弹回原值 + 解除禁用 + 区块内就地 `role="alert"`）。
5. **共享控件与生成插件渲染器收口**：
   - **生成插件共享渲染器（`packages/design-system/src/plugin-components.ts` 与 `plugin-component-*.ts`）**：解耦页面 `opener` 与模态窗 `submit` 的阳色绑定（确保每页平面最多 1 个 `mw-btn--primary`、每个独立弹窗内正向提交恒为 `primary`）；清除 `.pc-count::before` 硬编码中文 `"共 X 条"`；废除 `TONES[index % 4]` 轮转琥珀染色；拆 `.pc-directory>.pc-record` 卡套卡与行级雾蓝底；删除 `:hover translateY(-1px)` 与 `"✓ "` 字符；未知插件回退图标由 `sparkles` 改为 `puzzle`；首载骨架守 `250ms` 延迟。
   - **统一日期／时间渐进增强器**：在 `packages/design-system` 基于 `.mw-calendar` + `.mw-popover` 封装统一 `date / time / datetime-local / month` 增强组件，清零全仓 21 处 OS 原生日期/时间拾取器。
   - **宿主确认弹窗桥 `host.confirm` 与共享件**：扩展 `apps/workbench/src/browser/plugin-frame/dialogs.ts` 支持 `{ title?, confirmLabel, tone?: "primary" | "danger" }`，不可逆删除默认危险红 `mw-btn--danger` 与具体动词（禁用泛词「确定」），按钮严格「左取消、右主动作」；修复市场卡片 `craft-finish.ts` `.mw-card:has(> .mw-btn ~ .mw-btn ~ .mw-btn)` 漏筛 `:not([hidden])` 导致的单按钮折行事故；修复 `/__ui/catalog` 裸键 `"common.control.retry"`、`context-toolbar.ts` 字符图标、`file-picker.ts` 硬编码中文与 `diff-view.ts` 琥珀普通提示及 `@container (max-width: 680px)` 单列降级；清零 `agent-review-surface.ts` 8 处硬编码色并取消审批二次确认套娃。

---

### 2.2 空间与布局架构规格（并入 `91-1` 底座，全表面在 `91B` 落地）

页面按窗格宽度响应。以下列表尺寸和切换方式用于选用了列表详情组件的页面。树、画布、看板、差分和编辑器保留自己的操作方式，按 [§2.3](#workbench-directory) 验证窄窗和分屏下的任务能否完成。

1. **窗格级 `@container` 容器查询三档断点（彻底取代插件内视口 `@media`）**：
   - 在 `apps/workbench/src/styles/tab-workspace.ts` 的 `.tab-pane-body`、`.tab-workspace-exclusive` 及插件宿主根容器统一声明 `container: plugin-stage / inline-size`；视口 `@media` 仅保留给外壳顶/底栏与 `(pointer: coarse)` 触控精度。
   - 全平台统一三档 `@container plugin-stage` 响应契约：
     - **舒展档（`≥ 960px`）**：主从双栏完全展开，或正文 + 右页边／属性轨并列；
     - **紧凑双栏档（`680px ～ 959px`）**：自动收折第三栏与右侧附属信息轨（Risk `300px`、Alchemist `340px`、PPT 右备注 `280px`、首页/简报 `216px` 依据栏下沉或转抽屉），主从左栏收窄至 `220px`，列表行隐去次要元数据列；
     - **窄窗格（`< 680px`）**。可选列表详情组件一次显示一侧。页面负责打开、返回和恢复筛选、滚动位置及焦点。专业页面可折叠次要区域或切换视图，例如 `Plugin Builder` 在 `<760px` 切「对话设计 / 实时预览」。
2. **主从舞台两档目录宽度与去「纸中套卡／卡套卡」**：
   - 冻结 `--stage-list-w: 240px`（紧凑 `220px`）与富摘要目录 `--stage-list-wide-w: 280px`（封顶 `300px`，禁用百分比拉肥）；选用该组件时，列表侧与右栏之间不画线，浅色下也不给列表侧换灰底，只靠留白分开；深色下列表侧落在更暗的 `--page`，右栏用 `--paper`（[决定 101](../post-anticorruption-roadmap/reference/decisions.md#decision-101) ⑥；本人 2026-12-18 定平台列表组件照此改，取代原「列表侧 `--surface-soft` + `1px solid var(--line)`」）。
   - 拆除 `Feed` `.mw-detail` 阴影圆角二层白卡壳与多处 3～4 层套盒（生成插件目录行、Todo、Risk、设置子页、逐项审阅栏），以留白与单根分割线建层。
3. **四档标准居中版心契约（淘汰 12 种野生宽度）**：
   - `--measure-reading: 680px ~ 720px`（Pages 正文、灵光编辑与对话同轴居中、Feed/Inbox 正文、Jelly 笔记、Coding 对话）；
   - `--measure-form: 760px ~ 880px`（设置全集 `760px`、Form 编辑器、Goals 文档 `880px` 齐头居中去 `32px` 阶梯缩进、首页与 Work Brief `640+24+216=880px`）；
   - `--measure-stage: 960px`（独立对象目录、插件市场等高双列卡片，工作台内单列目录见下文「工作台单列页面的左沿」）；
   - `--measure-wide: 1152px`（Dataset 头部与表格同宽对齐、PPT `.ppt-workspace` 居中、Goals 画布/看板、Workflows 链）。
   - **同轴铁律**：同一纵向滚动流内所有区块共享同一中心轴与起止线；选用 `.plugin-stage-detail-bar` 时保持 `48px` 单行，最多 1 主 1 次操作，其余收进 `···`，避免 `overflow-x: auto` 裁切菜单。

---

<a id="workbench-directory"></a>
### 2.3 可选组件、全局目录与项目发布

**2026-12-12 确认，替代[决定 64](../post-anticorruption-roadmap/reference/decisions.md#decision-64)中强制布局和排队的部分。** 保留 [#2635](https://github.com/molis-ai/molis-work/pull/2635) 的列表详情、多选条与组件板。`91-0c` 收口于可选组件和指引，无需新增 `stage_layout`、迁移三个样板或统一详情头。去除宿主插件名特例、导航、权限、共享样式和键盘要求继续有效。

**`91-0c` 到哪里算完成。** 在[插件开发指南](../../docs/platform/PLUGIN-DEVELOPMENT.md#workbench-directory)和[评审指引](../../skills/molis-code-review/references/05-plugin-platform.md)核对可选组件、目录贡献及导航示例。组件负责渲染，打开对象、切换视图、选择与恢复位置由调用方接入现有接口。下面的工作台交互是后续验收范围。外壳入口位置沿用[工作台已定方案](../work-line/spec.md#workbench-entry-layout)，本项不定样，也不等待新布局。

**2026-12-14 定样、12-16 细化（[决定 101](../post-anticorruption-roadmap/reference/decisions.md#decision-101)、[决定 104](../post-anticorruption-roadmap/reference/decisions.md#decision-104)），外壳由 `91B-1` 落地。** 可点原型见[整体设计](../../docs/design/whole-product/README.md)的 91-0c 与 111-3a 两组。

**工作台只维护一个全局目录。** [91B-1](../post-anticorruption-roadmap/reference/batches/91b.md#batch-91b-item-1) 与 [111-3a](../post-anticorruption-roadmap/reference/batches/111.md#batch-111-item-3a) 在 `91B-0` 后依次改同一外壳。以下为实施验收要求，组件板、原型和本次交接不代替真实操作。

| 位置 | 行为与归属 |
| --- | --- |
| 工作台导航 | 空间切换、事项切换与浏览目录相互独立。保留标签组和「＋」原地菜单。目录由左上角的按钮收起或打开，右上角只管分屏。选插件从左下角进。无有效组不留占位。设置、记忆这类使用自己的清单，样子和目录一样 |
| macOS 主窗口 | 关闭、最小化、缩放三个原生按钮与目录开关、前进后退和标签垂直居中对齐。首次打开、拉窄再拉宽、缩放页面、退出全屏后，在实际窗口里量中心线，误差不超过 1 个逻辑像素。窗口铺满可用桌面、切换焦点或系统单独重排原生按钮时，无需再改变窗口尺寸就要对齐。1800 × 1054 的工作台在原始比例下，按钮中心离顶部应为 26 点。窗口宽度固定在 1120 时，在 125% 与 150% 之间来回缩放，切换宽窄布局后无需再拖动窗口就要对齐。窗口尺寸和页面缩放不变时，登录、配置引导（含加载失败和重试）、项目选择、工作台和独立设置之间来回跳转，三个原生按钮留在原位，品牌图标、跳过按钮或当前页顶栏控件与它们垂直居中对齐。各页沿用工作台的顶栏高度，页面宽度超过 760 CSS 像素时为 52 像素，其余为 48 像素。原始比例下，1180 × 760 窗口的中心线距顶部 26 点，460 宽的窗口为 24 点。在引导页或独立设置内反复拉窄和拉宽，再切到工作台，中心线随窗口宽度调整一次，切页时保持原位。非全屏时，左侧为窗口按钮留出 88 点，切页首帧也沿用当前缩放下的留白，图标不左右跳动。分屏收窄到只显示当前窗格时，标签仍与顶栏居中对齐，避开系统按钮和目录开关。保留空白拖动区和全屏让位规则，浏览器布局不变。 |
| 左栏 | 默认收起，从左上角打开，记住本空间的开关。最上面是首页和本人钉住的插件，下面只列眼前页面所属的插件，分屏时几个插件各一组。内容来自插件声明的只读动作，由平台统一画；一组最多 60 条，多的收成「还有 N 条」，点它去整页。点组名把这个插件的列表铺到主区，没有列表的打开最近一份，不记已读、不改发布草稿。点行按已有宿主导航召回或打开。当前这条只用一个点标出，有动静的字色深一档。搜索、深链和标签切换不主动拉开目录。**在这里挑要发布的**（[决定 105](../post-anticorruption-roadmap/reference/decisions.md#decision-105)，2026-12-17）：个人空间里能发布的行可以放进「待发布」。放进了东西，输入框那一行左边才多出一个带份数的圆圈，点开的窗口里选项目、发布、看结果；发过的和撤回从原件页头点开。项目里的引用是目录里单独一组「来自个人空间」，不管眼前开着哪个插件都在，目录收起时按钮上用一个点说有新版。插件内不各加发布按钮，正文页头的入口由平台画。只有成果声明不等于可以发布，按 `artifacts.produces`、`push.kinds`、空间和权限校验原件 |
| 主区 | 关目录仍能完成核心任务。列表、树、画布、画廊或专业编辑器按任务选择。连续阅读可用「‹ 2 / 10 ›」，点数字展开当前筛选、排序下的列表，选中后回到阅读。它只在页面内切换记录，不改变全局目录开关。无强制返回列表键或右上角插槽。分屏共用一个目录，按最后工作窗格和既有召回规则定位 |
| 工作台设置正文 | 全局、本空间、链接打开的单列详情及插件设置，标题、分组与底部助理输入框左右对齐。1800 宽时正文应从 560 到 1240，切页、展开侧栏或临时出现返回按钮时不无故移位。目录和侧栏挤占这一列时先避开它们，窄屏控件换行。能力包、全部能力和判断规则保留列表与详情的宽度，空间足够时与输入框共用中线。各页统一标题、说明、帮助与操作位置，标题区下留 24，标准分组之间留 32。窄窗和触屏上的帮助按钮至少留出 44 × 44 像素的点击范围。保留编辑器、表格、面包屑及独立设置窗口的用途。用工作台浏览器测试核对边线，逐页检查宽窄窗口和插件内容，不改设置读写或权限。 |
| 工作台单列页面的中线（2026-12-27 一骏确认，取代按剩余窗格居中） | 记忆页三张截图中，正文相对底部输入框分别右移 120、左移 48、左移 168 个逻辑像素。插件和平台单栏都以整窗中线为准，正文与底部输入框同轴，等宽时左右沿相齐。原有目录、工具与宽幅编辑器可用空间不变。具体范围与验收见下文「侧栏开合时保持正文位置」。 |
| 右栏（2026-12-29 一骏选定整栏切换，负责人 Codex） | 209px 栏里消息操作盖住姓名和时间，多块分高又截短阅读区。桌面默认 320px，手调最窄 209px，最多占窗口 45%。底栏按钮、收纳规则、输入框和标签坐标不变。主区给右栏让位，右栏从标签上沿到底栏上方，最大化助理让开顶栏，手机沿用下方面板。拖动和键盘调宽继续保存，双击恢复默认。文件阅读、确认和本机选择器仅在可见时暂用至少 320px，退出恢复偏好。 |
| 整栏切换 | 打开、快捷键与定位共用最近使用顺序，仅当前工具占满整栏，其余保留原位与草稿。点已选底栏工具收起，栏头可切回已开的工具和移入的主区标签。临时查看后能返回来处。取代旧版上下堆叠、折叠和同一文件去重，沿用文件授权、插件显示与隐藏通知和移动协议。 |
| 右栏五个场景（2026-12-29，一骏定稿） | 编程仅显示一次会话名，环境紧靠输入与示例，区分回列表和移回主区。灵光只留一处标题，归属、正文、头脑风暴和转为操作分层。记忆先读原文和来源，范围、角色、卡片和期限逐项展开，使用与管理分开。风险在标题下直读影响，紧凑展示状态、负责人、计划、复查、关联和进展。讨论决定在前，保留原话定位，合并连续同作者同分钟的标记，次要操作按需出现。沿用现有数据、权限、草稿和写入路径。桌面单行操作 28px，触屏命中区至少 44px，宽度本身不触发触屏样式。保留底栏与整栏切换。用下行命令及编程会话、灵光、记忆、风险、讨论的浏览器用例核对窄栏、320px、触屏、深色、编辑恢复与返回。 |
| 右栏其余十二个场景（2026-12-29，一骏确认交互稿） | 按走查余下 21 张图和 12 个场景 32 个状态落实。资料按来源和目录归组，置物架保留原位展开，支持逐页阅读的来源共用本机文稿能力、继续阅读位置和来源跳转，其他来源给出真实状态。评论与备注保留定位、草稿和重试，问题记录就地输入、查找与回看。关联内容空态可直接添加。事件对话先看事项和委派，逐项对照先看交付和两项计数，保留逐条状态和历史。编程任务读全步骤，后台任务先处理再看进度。浏览器保留隔离、访问入口与权限，电脑按关闭、等待、操作及确认显示下一步，帮助按问题展开。依 #4641 用公共紧凑高度（鼠标 28px、触屏至少 44px），底栏不变。复用真实数据和既有授权。分场景验证，下行命令另加 pages-actions、issue-page、matters-contents、work-line-event-tab、coding-task-board、browser-search-engine、pr34-assistant-browser、on-demand-help-nux 和置物架用例，验证窄栏、触屏、长文、失败恢复、切换后不串项。 |
| 右栏各场景 | 统一标题、操作、正文和留白。资料和置物架先看名称和内容，状态与次要操作让位。浏览器、电脑先看工作区，待处理、验收、帮助和插件工具分清列表、空态和下一步。验收摘要上方只在有交付版本时标版本号，帮助标题下不再用当前主题重复标题。事项预览沿用右栏宽度，预留位置，开合时正文不跳。长名称、状态、表单与操作在窄栏也可读可用。讨论按[决定在前](../archive/project-discussion/spec.md)执行。保留现有数据、权限和业务动作。用 `pnpm t1` 和 `node scripts/run-tests.mjs tests/side-fit.test.ts tests/workbench-frame.e2e.test.ts tests/work-line-titlebar.e2e.test.ts tests/side-file-detail.e2e.test.ts tests/discussion.e2e.test.ts`，另走各工具实际入口、窄屏、主题及切换恢复。 |
| 右栏文件详情（2026-12-28，负责人 Codex） | 截图中约 209px 的项目资料与置物架同时显示同一份 PPTX，操作越界，文件类型和模型设置提示占据阅读空间。项目资料保留资料卡和来源。按来源视图及对象 ID 确认打开同一份文件后，只展开最近使用的一处详情，另一处从栏头可切回。不同文件、同名不同 ID、未打开成功的目标和无关工具互不替换。阅读时暂借 320px，退出后恢复默认或原手动宽度。置物架保留打开副本和本机提取，次要命令在更多菜单可达。桌面环境标识避开侧栏操作。无模型时在更多里提供设置，保留真实失败、敏感与不可读原因。预览展示文件名和可读格式，未知二进制不显示内部类型。复用现有文件授权和本机读字，不自动发给模型、改文件或新增幻灯片渲染器。用 `node scripts/run-tests.mjs tests/side-fit.test.ts tests/side-panel-platform.test.ts tests/side-file-detail.e2e.test.ts tests/shelf-client-boundaries.e2e.test.ts` 验证窄栏、切换、读取和恢复。 |
| 项目资料卡的操作回执 | 在资料 A 点「重新整理」，切到资料 B 或别处的预览，A 的迟到回复不能在新资料上显示卡片或错误。本人已打开编辑并继续输入时，整理的回执只更新对应卡片的状态，保留文字、关键词及本人明确的保存操作。沿用原请求、可见范围与文件处理规则。用 `node scripts/run-tests.mjs --fail-on-all-skipped tests/side-files-card.test.ts` 核对同名不同条目、无卡片、读取失败、编辑和保存交错。 |
| 项目设置中保存资料卡 | 按 VUX-31，保存或撤销时，之前发起的列表刷新不能把卡片和编辑框改回旧值。若这次读取仍是当前请求，则按同一筛选和页码重新读取。切换筛选后只看最新结果。读取失败保留已确认的改动和本人的续写，点击刷新只读列表，不重复提交。用 `node scripts/run-tests.mjs tests/knowledge-detail-undo.test.ts` 验证交错、失败和重试，页面沿用 `tests/knowledge-settings.e2e.test.ts`。 |
| 在资料卡采用整理建议 | 按 [PMAT-07](../archive/project-knowledge/spec.md)，「采用并允许自动更新」只作用于本人看到的这一项和对应建议。即使资料版本没变，也要核对该项原值和建议。任一已选项变化或建议已撤回，整次采纳都不写入。提示本人刷新资料列表，保留未保存的输入，查看后仍可自行采用。不要求处理其他项的变化。普通手改、撤销、权限和自动整理规则不变。用 `node scripts/run-tests.mjs tests/knowledge-cards.test.ts tests/knowledge-detail-undo.test.ts` 验证同一资料两处编辑、同时采纳多项、刷新、重试和其他项保留。 |
| 重新整理的结果 | 在项目资料卡点「重新整理」时按服务返回的实际数量更新。只有加入待整理列表后才显示等待或正在整理。没有加入时保留卡片原状态，使用设置页已有的三语说明。切到其他文件后不带入前一份的回执。沿用现有整理规则，不自动重试。验收沿用 `tests/side-files-card.test.ts`，覆盖加入、未加入与切换。 |
| 在项目资料的后续页查找 | 资料列表按文件名和文件夹名筛选。来源仍有下一页时，即使已加载的文件和正文都没有匹配，也保留从该来源继续查找的入口，不提前说没有找到。只在本人点击后按原请求再读一页，保留输入和已显示的结果，下一页失败可在原处重试。未输入时仍按原方式加载更多，不改变正文搜索、可见范围或分页规则。用 `node scripts/run-tests.mjs --fail-on-all-skipped tests/side-files-search.test.ts` 核对三语、首 500 项不匹配、下一页、失败重试和真正无结果。 |
| 长文件首次阅读失败 | 按 VUX-12，项目文件夹里的大文件只收到占位说明、首段还在读取或已经失败时，主区和项目资料侧栏不把它标为助理正在看的对象。主区沿用现有不可读通知。保留原有错误原因和原地重试，首次显示原文后才标记该对象。切换或关闭后，旧的失败和重试结果都不能改变新预览。其他来源的无预览说明、权限和读取规则不变。用 `node scripts/run-tests.mjs --fail-on-all-skipped tests/materials-reader-context.test.ts` 核对主区、侧栏、重试与切换。 |
| 引用段落或本人框选的片段 | 打开段落列表后又在正文框选，再点「引用选区」按新的明确选区固定片段，收起旧段落列表，完成后可直接添加。尚未选定段落或保存未完成时，不能误添加整份文件。无选区时仍可用键盘选择段落。用 `node scripts/run-tests.mjs --fail-on-all-skipped tests/materials-reader-selection.test.ts` 核对只交付选定片段的固定引用。 |
| 资料节选的行号和字数 | 引用带 Windows 换行的原文，选到行末换行符不把下一行算进去。长文按实际引用的那一段显示字数，一个 Unicode 码点算一个字符。固定引用和再次读取仍沿用原 UTF-16 起止位置、窗口和原文。用 `tests/materials-reader-selection.test.ts` 核对中英日标签、不同窗口、行末、跨行和实际保存范围。 |
| 拖入资料时有文件或目录读不到 | 按 QEA-06、07，单项读取失败不影响同批其他文件、已读取的子项和此前选择。列表逐项指出未读完的位置并提示重新选择。本人点击「导入」才提交可读文件，失败项不计入待提交数，后续选择不根据同名去重。运行中选择或拖入文件不改动本批结果。批次结束或停止后，保留已保存和失败的原始行，同时列出新选文件名。本人再次点「导入」才提交待处理及可重试的文件，不重交已成功的条目。取消后迟到的文件和错误不带入新一轮。沿用原有目录过滤、导入确认和服务接口。用 `node scripts/run-tests.mjs --fail-on-all-skipped tests/knowledge-import-drop.test.ts` 验证三语、部分成功、重试、批次交错和取消。 |
| 置物架原位展开（2026-12-28，负责人 Codex） | 一骏选定原位展开样稿。原先点一份文件就看不到其他材料，演示稿整段文字没有页序。沿用右栏、标题、宽度保护、工作副本和已有动作，在置物架内用材料、结果、剪贴板切换列表，搜索、添加和多选可达。新建文字按纯文本副本保存，即使只写了链接也不主动读取网页。单击在当前行下展开，另一行接替，再点收起。翻页、复制、打开和提取靠着预览，次要命令从更多进入。需要细读、编辑、确认或对照时用同一份详情，回来保留列表位置和搜索，外部刷新不覆盖编辑或换错文件。PPTX 复用有资源上限的本机 Office 阅读器，仅在预览时返回内嵌封面和按原顺序分开的文字（含无字页），不仿造原稿，不另装 Office、不运行宏、不访问外链。保留不可读与截断提示。插件运行时透传单页选项。整份提取保留无文档元数据时的第一页。无缩略图册、不改变权限、模型读取范围和存储。用 `pnpm t1` 及 `node scripts/run-tests.mjs tests/shelf-client-boundaries.e2e.test.ts tests/side-file-detail.e2e.test.ts tests/shelf-full-text-reads.test.ts tests/shelf-plugin.test.ts` 验证同名文件、展开与收起、窄栏及触屏、编辑失败、翻页、来源和提取。 |
| 置物架小窗看演示稿（#4518） | 英文标签换行且文件名占两行时，209 × 280 的窗口仍能直接点开副本、复制、提取和更多。只在又窄又矮的窗口缩短列表内预览，仍能展开细读。用 `tests/shelf-client-boundaries.e2e.test.ts` 在三种语言和四档窗口核对按钮完整可见、点中目标及菜单操作。 |
| 置物架的复制与子文件（#4518） | 行内复制与「更多」复制都只在本人没有继续操作时显示刚复制的记录。等候时另选、收起、多选或进入别的文件编辑，保留当前选择、草稿和保存对象，复制成功仍更新剪贴板的「当前」标记。在「更多」中复制剪贴板记录后，菜单和行内按钮各自留在原位，继续点下一条可预览、复制。系统拒绝时提示失败，不把该条设为当前。预览文件夹中的子文件不选中父目录。鼠标与键盘打开子文件都退出多选，刷新后不恢复父目录选择。核对 `tests/shelf-client-boundaries.e2e.test.ts` 的复制、拒绝和子文件场景。 |
| 置物架的编辑与选中项（#4518） | 完成编辑要等保存期间的续写也存好，失败在原处重试。拖入、粘贴和迟到的新增回执不切走编辑器。保存副本期间收到新清单时，旧保存回执不能让后来加入的文件点不开，也不能重新显示另一窗口已隐藏的文件。完成编辑后，预览和助理引用跟随清单。两次更新先后不明时只重读，不重复保存。连续拖入时保留每次成功加入的文件，先拖入的文件不能因回执晚到而切走后拖入的文件。等待打开或加入时，随后本人选中的文件、编辑、多选和收起优先，旧请求也不能留到下次刷新再打开。输入框以外的隐藏快捷键先保存再隐藏，保存失败仍在原处。对话框内的按键和粘贴只由对话框处理，不切换或隐藏背后的材料。编辑中另一处改动或移除了副本，本人没有改动直接完成时，按最新清单显示，不将旧正文作为新版本展示。关闭预览和多选时，助理不能继续引用旧选中项。回到失败任务的材料、按方向键切换剪贴板记录后，预览、行和操作指向同一项。用 `tests/shelf-client-boundaries.e2e.test.ts` 核对输入、落盘、重开和操作对象。浏览器里的单个文件与批量命令显示下载，系统仅确认发起下载。原生桌面仍显示复制，剪贴板仍复制文字。 |
| 主目录与正文（2026-12-20 细化） | 恢复窗格外阴影后，项目主页左侧出现了一道灰带，设置等页面也能看到。目录并排时与正文共用底色，中间无描边、圆角、阴影或明暗差；2026-12-21 按[决定 110](../post-anticorruption-roadmap/reference/decisions.md#decision-110) 扩大到整个窗口。适用于首页、插件、外部会话、全局与空间设置、最大化助理。保留拖宽时的把手、分屏之间和右栏的层次。目录需要覆盖时，按[参考视频](https://xhslink.cn/o/3y2h58XSgOg)在整片正文上铺一层半透明毛玻璃，保留下面的色块，文字细节虚化，目录文字清晰，不另画抽屉底板。展开时顶栏、底部输入和工具一起淡出，原位只留关闭键。动效沿用工作台缓动和错峰时长，目录各行依次变清晰，长目录可独立滚动。点空白、选中条目、按关闭键或 Esc 收起，目录淡出，正文和上下操作平滑返回。覆盖时右栏及分隔条也不接收点击或 Tab，Esc 只关目录并把焦点还给开关，保留原有右栏、草稿和正文位置。项目和空间选择页的助理短列表下方点空白也能收起，触屏开关原位不动。快速反向操作不闪回，减少动态效果时直接切换。沿用原有宽度判断和开关记忆。外部会话列表的工具标记使用主题强调色。用工作台与最大化助理的浏览器测试核对，录制 390 × 844 的外部会话和设置页。 |
| 窗格边缘 | 按[决定 110](../post-anticorruption-roadmap/reference/decisions.md#decision-110)，整个窗口一片底，窗格没有外框、圆角、影子和第二种底色。分屏之间留 20px，中段一截 56px 短线兼作把手。页面和目录的内容在底栏上方 40px 里淡掉，各处同高同浓淡。只有右栏的块是浮卡，从窗口顶上到底栏上方，四角完整，1px 细线加浅影。分屏又开着右栏、每栏不到 400px 时目录让开，仍能浮出来看。用 `node scripts/run-tests.mjs tests/workbench-frame.e2e.test.ts tests/assistant-maximized.e2e.test.ts` 和 macOS 工作台对照单页、并排、上下与嵌套分屏、设置覆盖页、独看、收窄与恢复。对比浅深色下几个窗格同一高度的实际像素，检查覆盖和收起、侧栏开合、分隔条拖动和最后一行可达。这些都由共用外壳绘制，插件不自行补边、不自己铺底色。 |
| 窄窗与动效 | 可用宽度和窗格最小宽度优先。宽度不够时点开目录，它浮在虚化的正文上，选中或点别处就收起；右边那一列始终和主区并排。手机上右边的内容放在正文下面，一次一个。临时让位不改桌面偏好，Esc 逐层关闭并恢复焦点。复用揭示、按压、移动令牌，仅变化区域运动，输入与勾选不重播。跨空间发布动效见 [T-12](../archive/spatial-transfer/spec.md)，由 `128-2` 与 `111-3a` 后落地的一方联验，不增加等待。支持减少动态效果、读屏、触屏、深浅色、三语和输入法 |

**可以先做的后端工作。** `111-3a` 复用 `111-1` 与 [`111-2`](../post-anticorruption-roadmap/reference/batches/111.md#batch-111-item-2)，可与 `91B-0` 并行核实 Pages 候选、合资格目标、既往去向、项目引用和版本读授权，只补已证实的查询缺口。打开面板和列候选不固定版本、不启用插件、不发布。工作台界面仍等 `91B-0`。

**发布链路。** 复用 [111-1 的版本、目标和授权](../unified-partition-plugins/publish-and-reference.md)，先打通 Pages 的接收、只读预览、换版和另存，再接个人发布、撤回与跨插件多选。一次发的几份统一发给同一批项目。首发不勾项目，新版只带入仍在引用且有资格的项目，多份取交集。手动取消在本次草稿持续生效。切正文、换工具、收起和返回不重置「待发布」和选择。发布内新建项目留在确认页，明确确认启用范围。空间隔离，迟到响应不得污染当前上下文。

**待发布中的输入与重试（#4518）。** 同一份待发布草稿在当前窗口收起、重画或预览读取失败后保留新项目名。创建期间不重复提交。清空草稿后，旧回执不替新一批勾选目标或清空新输入。搜索只显示当前输入对应的结果。更改原件后等新预览读完再发布，读取失败时保留项目选择，重试只读。未送出且仍留在本次草稿中的原件继续使用本人勾选和取消的项目。已完成的批次不把选择带给新一批。已记录但未送达时，即使读取发布记录失败也要保留原版补发入口，等待补发结果期间不显示已发布。保留既有启用确认、资格和授权。用 `node scripts/run-tests.mjs tests/publishing-host.test.ts` 核对收起、换单、失败、迟到及重试，用 `tests/publishing.e2e.test.ts` 核对工作台。

原件一次可发多个目标，按对象及项目分别反馈。未选项目不见也不能读新版。新版本先预览，确认才切同一引用。按版本 UUID 保持选择，另存用同一请求号重试，撤回整版不删独立副本。已记账的失败只补原版，结果不明先查去向，撤回未完全阻断时明示风险。按需补本人查询与受控入口，不增加版本库、目录索引或另一份发布历史。发布预览不扩为通用内联预览、项目事项串联或 AI 核对。

**项目中的换版和另存（#4518）。** 等目标版正文可预览后才能确认换版。换版已成功、随后读取失败时，用回执中的版号反馈，保留读取失败和重试入口，不再提交换版。本人正在查看另一版时保留所选预览。等待另存时关闭引用、切走或查看另一版，收到成功回执后只提示本人，可主动打开副本，不跳走。保留原请求号重试和撤回规则。用 `node scripts/run-tests.mjs tests/publishing-host.test.ts` 验收已选版本、重试、迟到、另存原件与副本。

**成果详情（#4518）。** 从工作台或分栏打开的固定版本找不到时，显示对应原因和回到列表的入口，不改成最新版本。把该版记为输入时，由本人选择对象。同一详情收起重开、分页或读取失败后重试时按类型和编号保留选择。原目标不可用时留空，不改选第一项。提交只写本人选中的对象，回执不冲掉后续选择。从一版继续时，原详情已关闭或切走则只提示已创建，允许本人打开该结果，不主动跳走。沿用既有插件和授权。用 `node scripts/run-tests.mjs tests/artifact-shell.test.ts tests/goal-artifact-inputs.test.ts` 核对丢失的版本、目标切换、重试与迟到回执，页面用 `tests/artifact-detail.e2e.test.ts` 和 `tests/artifacts-actions-browser.test.ts` 核对。

**切换顺序。** 项目能读已有授权版本后才开放个人发送。每个插件的原入口在可替代路径就绪时切换，移动和项目间复制仍走原接口。跨插件多选用第二种已接入的真实原件验收。遇到问题可单独撤回发送入口的代码，保留已有版本的读取、去向查询、撤回和原版补做。不双写，不迁移旧 Home。

**插件接入和验证。** 插件声明一个目录动作（[`defineDirectoryListAction`](../../packages/contracts/src/platform/workbench-directory.ts)），返回分组和行，不再往 `workbench.directory` 槽位画 HTML，这个槽位已经退役。行的编号就是 `host.openItem` 用的对象编号，指向集合的行写 `opens: "collection"`，打开走 `host.openView`。宿主核对安装、归属、权限。内置和外装共用公开接口。用一个真实内置、一个外装、一个无目录页面验证安装、跨组、停用和恢复。Pages 用已有列表与定位，Feed 保留来源并归组，Git 不复制暂存或提交区。专业布局无需豁免。

顶部标签页和多选继续遵循[插件标签组](../archive/plugin-tab-groups/spec.md)与[统一工作台](../product-flow-governance/spec.md) PFG-22～26。

   - 独立 `kind: "item"` 条目默认聚焦内容，不在每个窗格复制母列表。插件组头可回主页面。
   - **普通点击**：在插件母页（`kind: "plugin"` 组头标签）点击记录行 → **原地打开详情**（不建新标签，组头记住当前记录并压入窗格历史）；在外部入口（首页、搜索 `⌘K`、助理事件卡、引用卡）或已在另一个 `item` 标签内点击 → 在目标插件自动组内打开/激活 `kind: "item"` 标签（无组头先补组头；跨窗格已开则聚焦去重；保留 `opens_items: true` 通用的侧栏速览声明，如 `Risk` 点「展开」再进主区 `item` 标签）。
   - **组合键／中键组内新开标签**：非多选列表的 **`⌘/Ctrl`+点击** 与 **全部列表的鼠标中键（`auxclick`）** 均调用 `openBehind` 在同插件组内后台新开（或去重复用）`kind: "item"` 标签，当前页与列表位置不变；`Alt`+点击或右键「在右侧分屏打开」走 `openBeside`（`< 760px` 降级为当前栏新开）。每行右键 / `···` 菜单提供「在新标签页打开」「在右侧分屏打开」兜底（照顾无中键触控板用户）。补齐分屏窗格内关闭插件组的 6 秒撤销与 `⌘⇧T`。
   - **多选列表与 APG 键盘交互（结清 `BL-340`）**：凡支持多选的列表（`Pages`、`灵光`、`Todo`、`Cognia`、`Jelly` 日历列表、`Shelf` 及设置 › 项目知识库）统一声明 `aria-multiselectable="true"`，**`⌘/Ctrl`+点击归列表多选不开标签，鼠标中键仍后台新开标签**（守 `PTG-06` / D24 与 `W2-18-PAGES-SOURCES-01`）；`packages/design-system/src/browser/roving-focus.ts` 管单 `Tab` 停留位和 `↑/↓/Home/End`。多选列表框通过 SDK 的 `bindListboxSelection` 支持 `Enter` 原地打开、`Space` 切选、`Shift+↑/↓` 与 `Shift+点击` 区间连选、`⌘/Ctrl+A` 全选、`Esc` 清选，选中后显示批量操作和清选入口，可复用 `.mw-selection-bar`；`Pages` 带文件夹分组迁标准 APG `treegrid` 并补齐批量条。
   - 对有独立对象的视图核对 `accepts_objects` 与 `recordRow ?? searchRow`。真实不存在时用已有 `record-gone` 回传更新失效状态。分屏内验关组撤销、恢复与重验权限。按对应模块实测判定 BL-record-gone-from-framed-plugins，不能凭接口存在销账。

**侧栏开合时保持正文位置（2026-12-27）。** 用户选定全工作台统一修复。在单窗格里，目录、右栏分别关闭、单开、同时打开、动画进出、拖宽、收窄、切换标签、临时返回条出现时，能放下的标题、搜索、列表、阅读正文、空态与随正文操作保持原位。常规列宽沿用输入框栏位，专用阅读宽度保持自身尺寸并对准同一中线。左右各留必要操作间距，只有发生碰撞时才向另一边移动刚好够用的距离，两侧同时受限才收窄。空间恢复就复位。浮层不开辟新列。真正分屏和助理与页面并排时按各自窗格居中，独看或收窄为单页时重新按窗口。最大化助理的正文与输入一起遵守此规则。

工作台提供布局，页内文字照常左对齐。项目入口的项目名和事项预览作为一个双栏整体居中，沿用 960 像素上限和窄屏上下排列。首页来源、市场第二列、页内索引和工具保留操作空间。工作台侧栏与页内面板叠加时也只按实际碰撞让位，包括待办跟进、随手记索引、订阅设置和页顶确认卡。随手记的工具栏、输入文字和阅读区左右对齐。Coding 会话出现轮次索引后、文档块手柄旁的可写段落和产物版本详情也按正文检查。正文靠边时，记忆勾选框和工作流步骤菜单须完整可点，不需要横向滚动。手机上有内容的事项列表须留出行内操作向两侧伸出的 12 像素，切换至「全部」后页内列表不横向滚动。窄屏确认卡须给边缘按钮留出空间，整张卡可见，长内容只在纵向滚动。画布、看板、表格、双栏比较、文件导航等宽幅工作区仍按可用范围铺开。Diff 比较页在栏内宽度跨过 760 像素时仍和目标页共用宽幅边距，保留代码比较的空间。独立窗口不继承工作台坐标。沿用可见页面的框架通道，只投递水平布局量，不传输入内容，不更改业务、权限和存储。目录改变插件左边界时，在应用新宽度前让插件以未移动的右边缘定位，避免跨窗口异步通知晚一帧。逐帧检查文档列表开合目录与右栏时的正文中线。查内置插件清单、平台页面注册和系统标签，在隔离工作台实测窗口宽度 1800、受挤的桌面、957 和 390，检查动画、拖动、分屏、恢复和横向溢出。空间足够时中线偏差不超过 1 个逻辑像素。构建后运行 `node scripts/run-tests.mjs tests/workbench-columns.e2e.test.ts tests/workbench-frame.e2e.test.ts tests/assistant-maximized.e2e.test.ts` 及相关插件回归。

**独占正文的提示（2026-12-28）。** 按 Jelly 新项目进入「随手记」的截图补验。开着目录时，外框居中仍可能让提示整体右移约 120 像素，图标、标题和按钮还会各自靠左。插件和平台独占正文的空态、不可用提示沿用上述中线和避让规则，按可见图标、标题文字、说明文字和整组操作分别量，不能只量外框。保留页头、画布、列表分组、编辑器和侧栏内的局部提示各自的布局。沿用现有工作台列坐标，不增加事件或改变数据。用上述工作台测试覆盖截图宽度、左右栏开合、窄屏换行和恢复，再运行 `tests/jelly-actions.e2e.test.ts` 核对从空态新建和重开随手记。

<a id="listbox-selection"></a>

#### UXP-18 · 插件列表的多选与动效完成（BL-listbox-multiselect-sdk）

在 `350be47f70` 上，Todo 与 Inbox 各自处理相同的键鼠操作，Todo、Inbox 与 Feed 各自等待行离开后的动效。91B-3 接入更多列表之前，先在 SDK 统一这两种行为。沿用 91B-2 的交互和视觉，Pages 的树形表格单独处理。

- SDK `/ui` 在 `listbox` 上按稳定的记录键维护插件传入的选中集合。只选当前可用行，刷新或筛选后同步多选状态，方向键能进出行内动作。输入法选词、工作台快捷键和中键开标签仍走原入口。插件保留打开记录、保存草稿、批量业务、失败处理与撤销。组件板用同一入口演示。
- SDK `/browser` 的 `waitForMotion` 等当前子树的动效完成或取消。没有动效时直接继续，卡住时沿用原来三个移动时长的上限。写入结果和焦点去向由页面决定。
- 组件板在 390px 日文和 900px 英文下，带文字的批量按钮会挤掉计数和清选入口。只调整多选示例的排版，窄时把动作放到下一行，保留可见的计数与清选按钮。验证清选后键盘焦点回到列表。
- SDK 先交付，再分别接入 Todo、Inbox、Feed。用独立 Home 和测试浏览器验证 `node scripts/run-tests.mjs --test-name-pattern=91B-2 tests/todo.e2e.test.ts tests/inbox.e2e.test.ts tests/feed-source-menu-refresh.e2e.test.ts`，另验组件板与 SDK 的取消、重绘和解绑。只验本项，不结清整个 UXP-18。

---

### 2.4 平台共享样式表剥离具体插件类名与防回流守卫（[BL-b44-shared-styles-plugin-names](../../docs/backlog-removed.md) 已由第 44 批复核 [#2258](https://github.com/molis-ai/molis-work/pull/2258) 提前结清，[决定 65](../post-anticorruption-roadmap/reference/decisions.md#decision-65)）

对 `apps/workbench/src/styles/`（`9` 个模块：`base`、`capabilities`、`coding-companions`、`detail-reading`、`immersive-directory`、`immersive-navigation`、`linear-density`、`placement`、`plugin-stage`）与 `packages/design-system/src/styles/`（`13` 个模块：`arrival-components`、`craft-finish`、`craft-finish-pages`、`craft-finish-selectors`、`desktop-titlebar`、`directory-ledger`、`disclosure`、`foundation`、`interaction-texture`、`micro-interactions`、`navigation-ownership`、`primitives-plugin`、`workspace-panes`）逐行核查，共清点出 **`22` 个平台共享样式模块、`250+` 行**仍包含具体插件类名或数据属性。其中显式区分两项非插件通用样式：① `.form-disclosure`（见 `disclosure.ts`、`primitives-plugin.ts`、`coss-controls.ts`、`surface-language.ts`）以及 `.form-actions` / `.form-error` 属设置折叠、终端与通用表单控件共用，**不属于 `plugins/native/form/`，严禁迁入 `form/src/styles.ts`**（仅 `.form-tabs` 与 `.form-export-panel` 归 `form` 插件）；② `diff-view.ts` 的 `[data-diff-measure]`/`[data-diff-sized]` 属平台共用 `mw-diff` 控件，建议顺手更名 `[data-mw-diff-*]` 消除歧义。

按「插件目录绝对单归属、共享样式文件有序 rebase 协调、首屏字节实测净降、门禁绝对防回流」原则，拆为四段精确切片正式编入第 91／91B 批：

| 切片归属 | 涉及平台共享样式模块（精确文件） | 剥离与迁移动作 | 目标插件按需样式表 / 平台中性原语 |
| --- | --- | --- | --- |
| **片 1（#2258 已交付，余项由 `91B-1` 和 Git 所属 `91B-3` 按实况复核）** | `apps/workbench/src/styles/{base,immersive-directory,immersive-navigation,plugin-stage,coding-companions}.ts`；`packages/design-system/src/styles/{craft-finish,craft-finish-pages,craft-finish-selectors,foundation,interaction-texture,micro-interactions,workspace-panes}.ts` | ① **共用写法更名 `mw-*`**：`.goal-collection-{fold,caret,mark,empty}` → `.mw-collection-{fold,caret,mark,empty}`；跨模块共用状态 `.goal-status` / `--goal-status-tone` 收敛至 `.mw-status` / `[data-mw-status]`；`[data-feed-search]` → `[data-mw-inline-search]`；`craft-finish.ts` 轻动效钩子（`[data-feed-entry-id]`/`[data-inbox-entry-id]`/`[data-select-goal]`/`[data-goal-node-workspace]`/`[data-workspace-goal-status]`/`[data-frame-goal-*]`/`.goal-status--completed`/`.goal-tui-pane`）泛化为 `[data-mw-record-row]` / `[data-mw-record-id]` / `[data-mw-completed="true"]` / `[data-mw-craft-quiet]`；② **外壳特例清零**：`plugin-stage.ts` 7 处 `[data-*-delete]` → `[data-stage-action="danger"]`、移除 `[data-feed-stage-shell]` 与 `[data-work-surface="jelly"]` 排除、`[data-lingguang-save-status]` → `[data-autosave-status]`、`.form-tabs` → `.mw-tabs`；`immersive-navigation.ts` 清理 `.immersive-goal-tools` 与退役后的外壳 `.desktop-goal-directory`；③ **Git 样板迁出**：`coding-companions.ts` 的 `.git-browser`/`.git-reader-head` 迁回 `plugins/native/git/src/styles.ts` | 平台中性 `mw-*` 原语 + `plugins/native/git/src/styles.ts`（按需） |
| **片 2：`91-4`（Coding 切片）** | `apps/workbench/src/styles/plugin-stage.ts`；`packages/design-system/src/styles/{craft-finish-pages,disclosure,primitives-plugin}.ts` | 剥离 `.coding-start-mark`、`.coding-checkpoints`、`.coding-material`，标准披露改用 `.mw-disclosure`/`.mw-collapsible`，Coding 专属规则迁回按需样式表 | `plugins/native/coding/src/styles.ts`（按需） |
| **片 3：`91B-1`～`91B-3`（按插件目录单归属分工；对 4 个共享样式模块按合入顺序 rebase 协调）** | • **`91B-1`**（含 `44B` 收归纯平台 `modules/shelf` 与 `horizontal/plugin-studio`）：`apps/workbench/src/styles/capabilities.ts`；`packages/design-system/src/styles/{arrival-components,desktop-titlebar}.ts`；`modules/shelf/`<br>• **`91B-2`**：`apps/workbench/src/styles/{base,detail-reading,immersive-directory,immersive-navigation,linear-density,placement,plugin-stage}.ts`；`packages/design-system/src/styles/{craft-finish-pages,craft-finish-selectors,directory-ledger,foundation,interaction-texture,micro-interactions,navigation-ownership,workspace-panes}.ts`<br>• **`91B-3`**：`apps/workbench/src/styles/plugin-stage.ts`；`packages/design-system/src/styles/{craft-finish-pages,disclosure,primitives-plugin}.ts` 及各创作/知识插件 HTML 类名同步（`#2258` 已提前完成大部分共享样式去插件名，余项在本段收净） | • **`91B-1`**：`capabilities.ts` 的遗留 `.functions-{system-editor,stage-chrome,settings-document}` 改平台中性 `.capabilities-*`；`arrival-components.ts` 进度轨 `.mw-goal-track*`（9 行）改中性 `.mw-progress-track*`；`desktop-titlebar.ts:145` `.personal-new-goal` 改通用动作类；纯平台 `modules/shelf` 的 `.shelf-*` 收口；<br>• **`91B-2`**：Goals 剩余专属（`.goal-{tree,canvas-node,canvas-empty,frame-canvas,board-switch,trash-dialog,tui-pane}`、`.desktop-goal-directory`、`directory-ledger.ts` 48 行、`.navigator-goal*` `foundation.ts` 12 行、`placement.ts` `.placement-goal-*` 9 行、`linear-density.ts` `.frame-goal-actions`、`craft-finish-pages.ts` `.is-editing-goal`、`[data-goal-id]`）迁回 `plugins/native/goals/src/shell-styles.ts`（或 Goals 按需 `goals.css`）；Inbox 专属（`detail-reading.ts` 21 行 `.inbox-{attention-context,reference-body,reference-detail,reference-footer}`、`linear-density.ts` `.inbox-reference-detail`、`.inbox-compose-dialog`）迁回 `inbox` 按需样式表；<br>• **`91B-3`**：Form 插件专属 `.form-export-panel` 迁回 `plugins/native/form/src/styles.ts`（`.form-disclosure` 保持通用表单披露类或随平台并入 `.mw-disclosure`，不搬进 `form` 插件）；同步核验 `Pages`/`灵光`/`Dataset`/`PPT`/`Jelly`（`112-2` 瘦身后）/`Git` 在共享表零残留（旧 `Alchemist` 已于 `44B` 彻底删除） | `modules/shelf` + `plugins/native/{goals,inbox,form,pages,lingguang,dataset,ppt,jelly}/src/styles.ts`（按需加载） |
| **片 4：`91B-4`（首屏减负量测与永久防回流门禁）** | `scripts/gates/plugin-styles.mjs`、`tests/plugin-styles.test.ts`、`tooling/gates/page-asset-budgets.json`（只收紧不放宽） | ① 实测并记录剥离后 `molis-work-workbench.css`、`molis-work-settings.css`、`molis-work-arrival.css`、`molis-work-plugin-base.css`（`< 80 KB`）及 `first-screen` 共享 CSS 字节净降幅，按只收紧原则同步下调预算上限；② 升级 `tests/plugin-styles.test.ts:394`（原仅拦 Feed）并将**全量平台共享样式模块零插件名检查**接入 `scripts/gates/plugin-styles.mjs`（`pnpm plugin-styles:check`），对 `apps/workbench/src/styles/` 与 `packages/design-system/src/styles/` 全部 `.ts` 模块永久拦截具体插件类名（`.goal-*`/`.desktop-goal-*`/`.immersive-goal-*`/`.placement-goal-*`/`.navigator-goal*`/`.frame-goal-*`/`.personal-new-goal`/`.is-editing-goal`/`.mw-goal-*`/`.inbox-*`/`.shelf-*`/`.coding-*`/`.git-*`/`.functions-*`/`.form-tabs`/`.form-export-panel` 等，不误伤非插件通用 HTML 表单类 `.form-actions`/`.form-error`/`.form-disclosure`）与插件数据属性（`[data-<plugin>-*]`、`[data-work-surface="<plugin>"]`）；③ 全量通过后清零 `plugin-styles.json` 残余混合规则 | `pnpm plugin-styles:check` + `tests/plugin-styles.test.ts` 绝对零门禁 |

> **并行切片文件协调说明**：`91-4` 与 `91B-1`～`91B-3` 各自的插件目录与业务页面 100% 正交（纯平台 `modules/shelf/` 与 `horizontal/plugin-studio/` 归 `91B-1`，`91B-2` 与 `91B-3` 零跨片目录冲突），仅在少量共享样式模块中存在分属不同插件的独立选择器删除；拆分并行 PR 时按先合先删、后合基于 `origin/main` rebase 协调，全部合入后由 `91B-4` 统一核验归零并启用绝对零门禁。

---

## 3. 全产品表面收口清单（归属 `91B-1`～`91B-3`，已对齐 `44B`／`111`／`112` 终态）

### 3.1 `91B-1`：入口、引导、账号、市场、侧栏四视图、IM 与 5 个纯平台表面（`Artifacts`、`Characters`、`Sessions`、`Shelf`、`创作台`）

- **到达／选择／升级与首次引导**：移除 `arrival.ts` 私读 `data-resolved-theme="dark"` 与 `999px` 雾蓝完成签；`upgrade-opening.ts` 补 `appearanceHead` 与本地化 `<title>`；`context-onboarding.ts` 改调 `molisWorkPreferences?.setTheme`、连接报错改红色、补 `250ms` 加载静默并把 `1600ms linear` `.animate()` 换 `molisCraft.turn`；无项目/错跑列表守单主按钮，窄屏触控钮提至 `44px`。
- **账号、登录与租户席位**：修复 `account-subscription-form.ts` 动态套餐名误入 `t.text()` 渲染 `"这句话暂时显示不了"` 的严重 Bug 并隐藏 `seatTypeId`；清零 8 处 `window.confirm`、7 处错挂 `mw-input` 的 `<select>` 与 2 处原生 `datetime-local`；废除 `account-menu.ts` 9 处硬编码 `#hex` 与被底栏压住的 `bottom: 28px` 浮条（切宿主 Toast）；翻转全部表单底栏为「左取消、右主动作」。
- **插件市场与详情**：市场扩至 `960px` 等高双列、恢复按钮标准边框、0 条待核对通知常态隐藏、`settings-plugins.ts` 用人话标题替机器码并切宿主 Toast 与危险红卸载钮、安装完成接 `molisCraft.land`。
- **右侧面板四视图与终端**：电脑面板删除 `--accent`（`#4c8dff`）实心主按钮与 10 处硬编码色；资料面板修英文提交钮 `"Imported"` → `"Import"`、拆 6 种全琥珀文件状态、把浏览器/电脑审批条设为真正的 `--amber-soft` 并接 `molisCraft.ask`；翻转 4 处按钮反序、修侧栏拖入高亮错绑隐藏弹窗 Bug、二进制文件补系统打开、图片挂 `molisMediaZoom`、字符 `×` 换图标、分割条补 `4px` 阈值与 `Escape`。
- **IM 讨论**：消费 `91-1` 已注入 `packages/im-ui/src/client.ts` 的共享脚本，补齐 `PRESENTATION_FORM_STYLES`、`mw-dialog / mw-menu / mw-status` 样式并收窄 `svg { width: 20px }` 根治对象引用卡破相；未读话题补 `sr-only` 与 `600` 字重；发送钮独占唯一 `--action`；嵌入侧栏去重复大标题与混排 `Thread`，草稿恢复回填对象标题。
- **Artifacts、Characters 与 Sessions（纯平台表面，承接 `44C` M15 统一 `HostSurfaceRegistration`）**：修复首屏加载失败白屏吞错（补 `.mw-empty--error` + 重试）；Artifacts 清理多余 `workbench.directory` 声明、隐藏常态绿色「可用」、归档分组改中性灰、人话替换反向域名 ID 与 `Schema`、补 `molisCopy` 与 `molisMediaZoom`；**Characters（`apps/workbench/src/characters/` + `browser/characters/`）** 将 `characters/styles.ts` 中 4 处视口 `@media (max-width: 760/759/640/599px)` 全面改走窗格级 `@container plugin-stage` 并对齐标准列表—详情版心与按钮触感；Sessions 按需选择布局（独立 `item` 标签纯净单页并接入 `ITEM_TABS` 与 `recordRow`）、数据源改按需弹层释放 `240px` 首屏高度、4 处错挂 `mw-input` 的 `<select>` 修正为 `mw-select`、3 处裸剪贴板切 `molisCopy`、悬停改 `130ms` 并彻底用 `@container` 替换 `@media <= 760px`。
- **外部会话接续（2026-12-20）**。91B-1 的整理余项随 [131-1](../post-anticorruption-roadmap/reference/batches/131.md#batch-131-item-1) 一起做。按[已定高保真](../../docs/design/external-sessions/README.md)只留全局文字目录，在主区切换列表与单条原文，原地整理本项目会话。按 [SRB-19～21](../sessions-rebuild/spec.md#5-验收与当前证据) 验收。UXP-14 继续走查届时产品。
- **Shelf（`modules/shelf` 纯平台表面，`/api/platform/shelf`）**：删私读 `data-resolved-theme="dark"` 与 7 处 `!important` 抹焦点环；修空子文件永久卡死读取态并补多文件拖入逐项进度行与重试；删除 21 处私绘 SVG（修重绘丢文件夹图标）与字符按钮，`<span role="button">` 换真 `<button>` 提热区；翻转 2 处按钮反序并收敛 3 个同屏主按钮；`220ms` `.animate()` 换 `molisReflow`；接 `molisCopy` / `molisMediaZoom` / `return-trip`；并随 `91B-1` 验证窄/宽自适应布局（`< 680px` 单栏推入、`≥ 680px` 宽侧栏支持可选折叠列表轨）与标准 `aria-multiselectable="true"` APG 键盘多选，配合 `91B-2` Goals 一并结清 `BL-plugin-open-record-own-lists`。
- **创作台（`horizontal/plugin-studio` 纯平台表面）**：废除深色白底失明的 `.as-dialog` 与炭黑 `.as-primary`，全面切回 `mw-*` 原语；按阶段收敛唯一主按钮并翻转全部 `ask()` 按钮序；彻底清除 `Jev`、`门禁 G1–G6`、`合同`、裸 `op.id` 与 HTTP `Bearer` 黑话；`.as-board` 改右侧流内底栏（零遮挡），`@container (max-width: 760px)` 切顶部「对话设计 / 实时预览」单视口分段切换；去 `translateY(-3px)`、6 套私有 `@keyframes`、8 处字符图标与 4 处 `!important`；答卷/就绪接 `ask / celebrate`；同步清理 `tooling/gates/plugin-styles.json` 中 `"plugin-builder": 4` 混合规则归零。
- **全局搜索 `⌘K` 与标签拖拽**：搜索命中高亮 `#f5c542` 改 `--accent` 浅洗、范围切 `mw-toggle-group`；`tab-drag-slot.ts` `.animate([{ width }])` 改 FLIP `transform` + `--dur-move / --ease-quint`。
- **桌面失焦礼仪、滚动粘性接缝、暗淡行与单槽引导队列（[决定 63](../post-anticorruption-roadmap/reference/decisions.md#decision-63) ②）**：Tauri `WindowEvent::Focused` + Web `focus/blur` 驱动 `html[data-window-active="false"]` 两级令牌降饱和（柔化 `--accent`/顶栏当前页签 2px 顶冠/常规主按钮，浮层局部 `inherit` 让位，**刻意保留 `--amber`「轮到你」审批提醒辨识度**）；`.plugin-stage-detail-bar` 与侧栏粘性头接纯 CSS `@property` + `animation-name` / `animation-timeline: scroll()` 长写法 1px 滚动驱动接缝线（不写简写 `linear` 守时长曲线门禁，不支持引擎安全退化为 `0`）；在 `packages/design-system/` 下沉 `[data-dimmed]` 暗淡行令牌重定向（行文本退隐、行内 `:is(button, a, input, select, [role="button"])` 恢复主色可读，进入 `<80 KB` 插件基础 CSS 供 `91B-2`/`91B-3` 消费）；首次引导与非紧急提示收敛至单槽 NUX 队列（`priority` + `showAfterOthersDismiss` + 对话页仅底部视口出现，防止同时弹出多个提示或打断翻看历史）。

### 3.2 `91B-2`：工作主干 9 插件 + 3 个统一连接器驱动

- **页面导航和对象标签**。`Inbox` 清理失效入口，保留搜索、筛选和方向键分拣。`Todo`（守 `todo-detail` 定稿 + 补 `accepts_objects: true` 与 `aria-multiselectable="true"` 键盘多选）、`Issues`（按对象补 `accepts_objects: true`）、`Risk`（补 `recordRow` + `@container` + 修 `manifest.name` 本地化，保留通用 `opens_items: true` 侧栏速览）、`Workflows`（补 `recordRow` + 清旧 CSS）、`Schedule`（补 `accepts_objects: true`）与 `Goals`（图谱/看板/列表三视图统一进纯净详情、撤宽屏常驻 280px 左树结清 `BL-plugin-open-record-own-lists`）分别选择布局。`Feed` 的来源贡献与主阅读页分别验收。`Work Brief` 移除误标 `accepts_objects: true`；清理工作主干插件残留的 `workbench.directory` 空桩。
- **跨插件暗淡行收口（[决定 63](../post-anticorruption-roadmap/reference/decisions.md#decision-63) ②）**：Goals、Inbox、Feed、Todo、Schedule、Risk 与 Workflows 的已处理/已归档/已停用行统一迁至 `91B-1` 下沉的 `[data-dimmed]` 令牌重定向，替代整行 `opacity: .5` 以保证行内恢复/撤销/详情按钮可读。
- **Goals**：清除 2 处拿中文 `"请求决定"` 做分支判断的逻辑；修复解除关系 `t.text()` 乱码；静态 `open` 投影去旋转 `"running"`；提案「退回修正」补 `.mw-btn`、收敛一屏多阳色；画布/看板取消单击 `220ms` 延迟；可逆「回收站恢复」取消强制填理由弹窗改即时+Undo；列表主从切 `@container goal-board`、文档收至 `880px` 齐头去 `32px` 阶梯缩进并压缩顶部套盒、补 15 处 `mw-select`。
- **Inbox（12 月 29 日确认的收件箱样稿，更新 12 月 26 日详情）**。使用工作台统一目录和开合逻辑。列表每项先显示来源、原因和时间，下一行显示标题。保留搜索、筛选和键盘分拣，提供显式多选、当前可见列表的全选与清空。详情在工作台中线放置 `700px` 阅读栏，侧栏挤到时才让开。顶部左侧是返回列表、上一条、位置、下一条，右侧依次是转为待办、AI 处理、标记已处理、更多。忽略放在更多里，空间不足时先收进 AI 选项，再收进转待办，保留翻页和主操作。下方滚动区依次放完整标题、来源与状态、可读正文和次要的原件入口。
  - 翻页、自动推进或撤销时同步工作台当前条目和标题。标题超出标签长度仍同步条目，标签名用「收件箱」，打开原消息时在标签允许的长度内带上消息标题。AI 菜单只为可用且待处理的订阅消息提供整理成文稿和先核查。保留重开、原对象入口、故障恢复、判断建议与历史结果。已处理或已忽略的事项仅在已有待办时提供查看入口，窄窗「更多」遵循相同规则。转待办不改变处理状态，处理和忽略保留即时生效、`6.5s` 撤销、动效和自动推进。
  - 正文使用已有授权的来源摘要，和标题相同则不重复显示。保留直接打开原消息和展开原件操作的入口，原卡片仍由工作台通过 `inbox.origin` 绘制。不把原文或附件复制进事项，也不增加权限。来源失效仍可处理事项，写入失败留在原处。
  - 合入复查发现跨消息会混用草稿、返回后工作台仍指向原事项、刷新会打断键盘操作。从详情选择整理或核查只带当前消息和所选模式。手动编辑、主动多选与待重试的草稿可单独恢复，继续原请求保留身份。刷新同一事项时保留可用的菜单选项和焦点，操作失效时收起菜单。从目录打开的事项返回或处理至最后一条时回到工作台的收件箱列表，刷新后仍是列表。直接从列表阅读则保留筛选和行焦点。
  - 多条材料中有一条后来被处理或忽略，重载后恢复草稿仍保留原选择并显示状态。未提交的草稿沿用重新打开提示，人可以主动移除材料。直接重试已有请求仍用原快照并重新校验来源权限。
  - 与[工作台目录](../../docs/platform/PLUGIN-DEVELOPMENT.md#optional-controls-on-a-directory-group)共验标题、来源、加入原因的查找，两处输入各自保留。用真实条目验证搜索空态按钮的当前文案、数量及跳转结果。下列浏览器用例另覆盖切换消息、失败重试、刷新和返回。
  - 在 `plugins/native/inbox` 更新展示与交互。构建后执行 `node scripts/run-tests.mjs tests/inbox-native-plugin.test.ts tests/inbox-plugin.test.ts tests/inbox.e2e.test.ts tests/inbox-pages-recovery.e2e.test.ts`，复核目录展开、收起、窄窗、长标题、菜单键盘操作和撤销。目录控制、底部输入框和其他插件不变。
- **Feed + 3 个官方统一连接器驱动（`rss`［含 YouTube RSS］/ `gmail` / `github`）**：补齐 `zh`/`en`/`ja` 三语 `locales` 与 `icon`；关闭行严格仅展示来源与标题（去掉常驻摘要与「没有附加摘要」），点开后同步更新 `<svg class="mw-ring">`；拆 `.mw-detail` 二层阴影白卡收至 `680px` 阅读版心；搜索补防抖、忽略改 Undo Toast + `molisReflow`、去左栏重复 `<h1>`、清退 11 处裸 `<select>`、修英文断句 `"Every day at"` 与开发自证语。
- **Todo**：接管 7 处原生日期框；去「重要 / 今天截止」的越界琥珀、删除 999px 胶囊与日期重复副标题；删除确认切危险红；勾选完成补 `optimisticToggle` 失败回滚、`molisReflow` 与 `molisCraft.celebrate`；拆收集箱卡套卡并切 `@container`。
- **Schedule**：待机「已启用」退隐中性、修英文按钮 `"Resumed"` → `"Resume"`、首屏补唯一阳色入口、接管原生 `time`、日历翻月接 `molisCraft.turn`、缺模型接 `host.returns.go`、去 `capability_id / object_ref` 技术黑话。
- **Issues**：缩略图删除角标去 `--action` 实底与字符 `×`；移除整理失败越界琥珀；Toast 切宿主队列（解决 `nowrap` 截断）；删图接 `molisReflow`、新建/完成接 `land / celebrate`；缺模型接 `host.returns.go`。
  - 快捷键打开窄侧栏时，标题、问题类型、正文及编辑操作不超出栏宽。触控时每个类型按钮可点范围至少 44 × 44 px，能滚动到保存按钮。能选类型、改标题并保存，主区同步，原正文不变。用 `tests/issue-page.e2e.test.ts` 验证。
- **Risk**：静态 `mitigating / scheduled` 去旋转 `"running"`、删重复 `"项目风险"` 大标题、去 0 关联蓝横幅与双 `primary`、去 999px 描边签、接管原生 `datetime-local`、恢复标准舞台边距去套盒并切 `@container`、审查到达接 `molisCraft.ask`、裸字加载包 `.mw-loading`。
- **Work Brief**：修复 `14px`、`120ms / ease-out` 非标令牌、裸字加载包 `.mw-loading`、Toast 切宿主队列、翻转 2 处按钮反序、补弹层 `Escape` 焦点归还（双栏版式沿 `36A-6` 基线，切 `@container` 响应式）。
- **Workflows**：删除 `.mw-skeleton { animation: none }` 恢复 `250ms` 延迟、清除私造 `cubic-bezier` 与 5 处 `999px` 描边签及纯色圆点、修 `"workflows.page.title"` 裸键与 `"Started"` 按钮词性、清退 9 处越界琥珀、切统一五态自动保存与宿主 Toast、跑通接 `molisCraft.celebrate`。

### 3.3 `91B-3`：创作数据 5 + 收集知识 3 + 研发工具（Git / Diff）

<a id="pages-comments"></a>
#### Pages 遗漏项 · 评论与备注（2026-12-20，负责人 Codex）

一骏反馈 [#3514](https://github.com/molis-ai/molis-work/pull/3514) 后，文档评论与项目讨论共用气泡，窄栏里文档名、操作和输入区贴边，空白时缺少清楚的起点。沿用工作台右栏和 Pages 的文档绑定。只改 Pages 的入口、面板和中英日文案，保留评论、块备注各自的存储方式，助理仍由本人在助理面板启动。

- 在工作台工具栏、编辑器和选区里用铅笔代表文档批注。项目讨论保留气泡。顶部只标一次文档名，评论与块备注可直接切换。等评论加载时切到块备注，载入结果不能把用户带回评论。窄栏、短栏、长标题和长正文都能读、能滚动、能操作，键盘能看清焦点。
- 没有评论时可直接写整篇评论，也能从选区发起。有讨论时可切换、查看原文、定位、辨认回复对象和取消回复。原文被删保留摘录。输入区随内容长高，保留决定 2 的换行与 ⌘/Ctrl+Enter 发送，输入法选词不发。选 @助理 后才说明交接。重开、切文档和刷新不把未发送的草稿带到别处。
- 评论回复发送失败后，再打开文件面板。右栏跟随工具组收窄时，恢复操作、回复对象和输入区仍在可视范围内。用鼠标和触屏切换 @助理 前后，草稿、取消回复、助理和发送均可直接操作，触屏目标至少 44px。回复摘录保留原文，正文保存期间能看到等待原因，保存完成后可重试发送到原讨论，另一条未发评论保留。用 `tests/pages-actions.e2e.test.ts` 在 1090×670 和 800×670 的工作台验证。
- 整篇和各选区的未发草稿按目标恢复。团队文档即使切回其他讨论再刷新，也可从原入口找回。等待草稿恢复时重复打开不能用空白覆盖内容。上一条发送或刷新期间再次发起整篇评论，两条各自独立。若上一条发送失败，可从讨论列表切回未发草稿，核对后重试。
- 备注以对应段落为线索，可原地修改、保存和发起讨论。区分无备注、读取失败和正在保存。提交检查当前文档版本和目标块，变成只读或回读未确认写入时提示并留稿。保存到回读完成前继续输入（含改回原文、清空后重写）或编辑另一段，已提交的值都不能覆盖这些修改。
- 验收用 `pnpm --filter @molis-ai/molis-work-plugin-pages run build`、`node scripts/run-tests.mjs tests/pages-comments.test.ts tests/security-invariants-assistant-thread-offer.test.ts`、`node scripts/run-tests.mjs tests/pages-actions.e2e.test.ts tests/team-composer-revocation.e2e.test.ts` 和 `pnpm t1`。隔离 Home 实看浅深色、三语、宽窄窗口与多个面板上下排列时的短栏。本人验收另记。

#### 各插件范围

- **对象和专用布局**。灵光、Cognia、Form、Dataset、PPT、Images 和 [112-2](../post-anticorruption-roadmap/reference/batches/112.md#batch-112-item-2) 后的 Jelly 按真实对象补齐 `accepts_objects` 和行定位。日历保留轻弹层，日历列表保留键盘多选。Pages 验文件夹、文稿定位和批量操作，Git 消除重复目录，Cognia 与 Pages 清死样式。按真实操作复核 BL-340。
- **Pages**：收藏五角星去琥珀、报错改 `--red`、修英文 `"Imported / Replaced"`、补卡片 `<select>` 与接管 2 处原生日期、放开目录至 `960px`、编辑区 `--pages-gutter` 改 `clamp(24px, 6cqi, 64px)`、去色块 `:hover scale(1.12)` 与拖拽私造曲线、删除确认切危险红。
- **Form**：取消整页 `inert` 冻屏改走 `molisBusy`、消除双阳色与视图页签乱涂状态色、接管原生 `date`、离线填写页清旧靛蓝 `#5e6ad2`、全屏试填加 `Esc` 脏草稿二次保护、切统一五态自动保存与 `@container`、发布接 `celebrate`。
- **Dataset & PPT**：立即修复 `.dataset-note / .ppt-note` 错误/警告涂完成绿倒置事故；取消整页 `inert` 改 `molisBusy`、切统一五态自动保存（去 Dataset 常态绿标、补失败一键重试）；Dataset 去顶栏 `overflow-x: auto` 裁切菜单并消除四级宽度锯齿、日期走 `format.date` 与接管原生 `date`，粘性表头接纯 CSS `@property` + `animation-name` / `animation-timeline: scroll()` 滚动驱动接缝线，归档/禁用行迁至 `[data-dimmed]` 保行内操作控件可读（[决定 63](../post-anticorruption-roadmap/reference/decisions.md#decision-63) ②）；PPT `.ppt-workspace` 补 `margin-inline: auto` 居中、三栏切 `@container`、色块提至 `32/44px` 补内勾、放映图标改 `play`、清放映窗硬编码色。
- **Images**：删重复 `<h2>把想法变成图片</h2>`、替换 2 处 `<datalist>`、加载历史失败不与「还没有图片」矛盾、统一按钮高度、删除确认切危险红、补 `molisMediaZoom` 与 `molisCraft.land`。
- **灵光（Lingguang）**：拆 `.lingguang-note` 类名碰撞（表单内说明改为 `.lingguang-hint` 不再遮挡取消钮）；修复头脑风暴用户署名错显为 `"记下 / Save"`；目录放开 `960px`、`.lingguang-chat` 补 `margin: 0 auto` 与编辑器同轴居中并接 `molisFollow`；详情顶栏 10 按钮收敛至 `48px` 单行；首屏空态默认 `hidden`、原生 `<progress>` 换 `.mw-meter`、翻转 2 处按钮反序、丢弃切危险红、切统一五态自动保存。
  - 从右栏打开一条灵光，顶栏换行后两个操作菜单仍在栏内。按 Enter 展开转存菜单，Tab 能到达最后一个选项，文字完整可见。右栏只剩 184 px 高时，两个菜单滚动后末项仍能点到。用 `tests/lingguang-plugin.e2e.test.ts` 验证。
- **Jelly（基于 `112-2` 瘦身后日历＋极简随手记）**：清内联 `#hex` 映射至 `--mark-*` 并清退分类/优先级琥珀；撤独立 `48px` `.jelly-header`、定宽左栏 `240px`、`--surface-soft`、切 `@container`；接管原生 `time`、删除切危险红、迁出 `calendar.ts` 硬编码中文、补勾选回滚与极简笔记五态自动保存失败重试（原进展页、块级格式条与自造模型台已在 `112-2` 砍除）。
- **Cognia**：隐藏裸 `<input type="file" webkitdirectory>` 改设计系统按钮+拖放区；加载失败原位渲染 `.mw-empty--error` + 重试（不再永卡读取）；左栏 5 层压 1 层（常态隐模型条、领域管理入弹窗）并清 5 处 `!important`；4 处删除切危险红；`goForModel` 透传意图。
- **Git / Diff**（原 `text-stats` 已随 `#2243` 退役；纯平台 `Shelf` 与 `创作台` 已移归 `91B-1` 第 3.1 节统一收口）：Git 合并冲突未清零时禁顶部提交消双阳色、修正 `failed` 红/`pending` 琥珀、删侧栏重复 `head · upstream`；Diff 修错误 `"Sources"` 提示、补 3 组输入源切换器与统一/并排切换及 `molisCopy`、在 `plugin-sdk` 统一绑定 `[data-diff-unfold]` 展开、刷新改 `molisBusy`。

---

## 4. 后续开发指引与插件创作台规范更新（`91-5`，在 `91B` 之前落定）

以下是 `91-0a` / `91-0b` 当时的同步清单。后续以仓库现行文件为准。`91-0c` 的接入示例归[插件开发手册](../../docs/platform/PLUGIN-DEVELOPMENT.md#workbench-directory)，[视图指引](../../skills/molis-plugin-dev/ui.md#optional-directory)和[评审要点](../../skills/molis-code-review/references/05-plugin-platform.md)从作者和评审两个角度核对同一合同。`91B-1` 与 `111-3a` 随实现更新示例、组件板和验收。

| 文档／规范文件 | 本批必须新增或修订的具体条目 |
| --- | --- |
| `DESIGN.md` | 补齐「窗格级 `@container plugin-stage` 三档断点（`≥960 / 680–959 / <680px`）」「四档标准居中版心（`680–720 / 760–880 / 960 / 1152px`）与两档主从左栏（`240 / 280px`）」「单行 `48px` 详情栏与禁止 `overflow-x: auto` 裁切」「行为反馈闭环（`molisBusy`、`host.showToast` 三档时长、五态自动保存、`molisCraft` 五原语触发时机与克制规则、乐观开关回滚）」与 `molisStreamText` v2 流式规范 |
| `docs/design/taste.md` | 补齐「一屏一阳色」「常态退隐（不刷绿签/蓝签）」「悬停给色调、按压才下沉」「可逆高频操作即时+Undo 优于阻塞确认框」审美准绳 |
| `packages/design-system/README.md` | 登记新增与升级原语（`window.molisBusy`、统一日期/时间渐进增强器、五态自动保存、`optimisticToggle`、`molisStreamText` v2、恒定 `20px` 状态环、`molisFollow` 微阻尼）及组件板 `/__ui/catalog` 标本索引 |
| `docs/system/DEVELOPMENT-REQUIREMENTS.md` | 在各 UI／插件层通用要求里写死：插件内禁止视口布局 `@media`、禁止原生 `date/time/confirm/alert/datalist/progress`、异步按钮必用 `molisBusy`、列表增删必用 `molisReflow`、复制必用 `molisCopy`、禁止拿译文字符串做逻辑判断 |
| `skills/molis-plugin-dev/SKILL.md`、`elements.md` | 增设「空间布局与容器查询」「行为反馈闭环」必读检查段，更新「禁止」清单（禁自造 Toast、禁整页 `inert` 冻屏、禁 `sparkles` 当插件身份标、禁私读 `data-resolved-theme`） |
| `skills/molis-plugin-dev/text-and-appearance.md` | 补充动作按钮祈使动词 vs 完成态过去分词对照（防 `"Imported / Completed / Started / Resumed"` 误绑）、删除确认必用具体危险动词禁泛词「确定」、禁止 CSS `content` 硬编码中文 |
| `skills/molis-plugin-dev/ui.md`、`ui.en.md` | 双语同步：可选列表详情组件的 `@container` 与四档版心用法、使用共享详情栏时的按钮上限、`host.showToast` / `host.confirm({ tone: "danger" })` / `window.molisBusy` / `molisCraft` 标准接入示例与「左取消、右主动作」铁律 |
| `skills/molis-plugin-dev/generated-design.md`／`.en.md`、`generated-experience.md`／`.en.md`、`generated-ui.md`／`.en.md`、`horizontal/plugin-studio/src/agent-prompts.ts` | 将四档版心、单阳色、常态退隐、无卡套卡、`250ms` 等待与行为反馈标准同步至插件创作台提示词与审美复查段 |

---

## 5. 三层防回归自动化门禁收紧（`91B-4`）

### 91B-4 实物走查和阻断范围（2026-12-21，一骏确认）

以 [91B-4](../post-anticorruption-roadmap/reference/batches/91b.md#batch-91b-item-4) 和决定 70 D-59 为准，以下细化 UXP-12～19，取代旧表中指定的历史脚本、表面数量和重型视觉测试方案。保持现有 CI 流程、资源预算与权限边界。

- 同步检查 131-1 新版外部会话的首次授权、来源选择、更多菜单和整理入口。整理入口随分屏收窄，顶层对话框随窗口收窄。
- 第二轮深入检查加载后才出现的控件和组合状态。触屏在多选框、日期删除、标签与关闭、侧栏折叠的边缘落点也要命中正确动作。评论重发失败后切换「@助理」、保留未保存正文和回复时，讨论与块备注仍可滚动访问。正文的引用卡、提及和可编辑卡片要支持点击及键盘激活，右键和按下后拖开不能提前跳转。长标题只调整标签用的显示名称，原文与对象标识不变。右栏内跟随文档引用切换时，同步标题和重开目标。短窗格里选择订阅筛选菜单末项，刷新后仍能看到当前选项。重置后按 Esc 返回筛选按钮。目标列表和看板首行从切换工具栏下方开始，点分组不切换视图。三语触屏工具条在 320px 和 441px 内容区也能打开帮助，按 Esc 后焦点回到原按钮。上下分屏时，下栏标签的关闭范围不与分隔条重叠。
- 插件改动通知触发助理后台任务汇报时，后台读取与汇报各自使用 Home 当前语言。已结束的插件调用和页面授权不能传入这项工作。按原有项目范围、权限、去重及撤销规则执行。用 `tests/assistant-task-reports.test.ts` 验证异步通知、读表和汇报，再用隔离工作台复查语言告警。
- 从入口逐层打开，再由组件反查调用方。覆盖工作台、设置、助理、讨论、5 个平台页面、20 个内置插件、外装和生成页面。检查目录、分屏、标签、侧栏、工具、编辑、多选、搜索筛选、日期、菜单、提示、确认及动态生成的按钮。对比同一任务的对齐、留白、层级、字形、图标、颜色、阴影、圆角、动效和按键反馈。触屏按设计规范核对 44px 可点区域。需让开相邻控件，紧凑样式保留可访问名称和操作反馈。保留各专业布局。问题记录触发条件、实际影响、代码归属及修改前后实物。
- 一次性 Home 实测浅深色、四套皮肤、中英日、宽屏、600px 实际窗格、390px 窄屏、短栏、键盘和触屏。目录和多格并存时拖动分隔条、切换焦点、打开右侧多块并收起再回来，检查当前记录、末行、选区和未提交内容。以 Pages 文档批注、回复与块备注为例，追到内容区、工具栏、「更多」和失败恢复。无标题的直接链接在文档加载后应显示文档名，切换时核对标签、评论与草稿是否属于同一篇。记录实走、模拟和未验项。
- 确定性检查纳入现有测试。检查分屏布局、共享样式归属与变量、独立页外观与必要脚本、对象定位和开发组件板隔离。复用原生对话框禁令。只对需要随窗格变化的布局检查视口依赖，保留触控、减少动效和独立窗口行为。允许无目录、无对象、直接打开记录等有效合同，不按插件名改变行为。少量浏览器用例守住分屏、侧栏、键盘和失败恢复，不引入全站像素爬虫。
- 在独立工作树用 `pnpm build`、`node docs/design/kit/build.mjs --check`、`node scripts/run-tests.mjs tests/plugin-css-tokens.test.mjs tests/plugin-styles.test.ts tests/plugin-declarative-mounting.test.ts` 和相关工作台、Pages 定向用例验证。与 UXP-14 的实物证据、CI 和本人验收分开记录。

执行清单见[门禁索引](../../tooling/gates/README.md#pane-and-document-checks)。样式检查读取交付的 CSS，交互检查读取独立壳和传给页面的声明。审美与组合走查留在实物验收。

---

## 6. 验收标准

1. **UXP-01** `plugin-frame`、`side-view-document`、`home-plugin-page` 与 `im-ui` 均完整挂载 `MICRO_INTERACTION_CLIENT_SCRIPT` 及所需 `CRAFT_FINISH / REFLOW / COPY_FEEDBACK / STATE_RING` 脚本；全部 23 个现役内置插件内 `.mw-toggle-group` 具备弹簧滑块过渡、创建 `<dialog>` 响应 `⌘+Enter / Ctrl+Enter` 提交，且侧栏、IM 与所有 `mw-*` 控件具备统一的 `scale(.97)` 按压与 `craft-tick / craft-pop` 触感。
2. **UXP-02** 全局提供 `window.molisBusy(button, work)` 与统一宿主 `host.showToast(msg, opts)`（支持 `2.8s / 6.5s+悬停暂停 / role="alert"` 错误驻留与 `--helm-h` 智能避让），8 套分裂 Toast 全部收口；全仓 21 处原生 `date / time / datetime-local / month` 全部由统一渐进增强器接管，11 处 `window.confirm / alert`、`<datalist>`、可见原生 `file` 与 `<progress>` 全部清零。
3. **UXP-03** `packages/design-system/src/browser/copy-feedback.ts` 无硬编码中文默认值，全站绕过 `molisCopy` 的 5 处裸 `navigator.clipboard.writeText` 清零；全站 7 大编辑器落地统一五态自动保存模型（空闲静默不刷绿、超 `250ms` 保存中、成功 `2s` 淡隐、失败红字保留草稿并带就地重试）；`host.confirm` 支持 `tone: "danger"` 与具体动词，全站表单／确认弹窗严格「左取消、右主动作」。
4. **UXP-04** 生成插件共享渲染器实现每页平面最多 1 个 `mw-btn--primary` 且弹窗提交恒为 `primary`；清除 `.pc-count::before` 硬编码中文、`% 4` 轮转琥珀、目录行卡套卡、`:hover translateY(-1px)`、`"✓ "` 字符与 `sparkles` 回退身份标；市场卡片 `:not([hidden])` 按钮折行修复且 `960px` 双列等高。
   - **市场操作（#4518）**。在工作台的「全部插件」中，卡片只按显示的操作排版。960px 双列下，未添加时的单个按钮和添加后的两个按钮都与说明同行。有更新时三个操作排在说明下方同一行。较窄时可自然换行，保留全部操作。用 `tests/workbench-market.e2e.test.ts` 核对三语、亮暗、增减操作前后的实际位置和窄屏溢出。
5. **UXP-05** `.tab-pane-body` 与 `.tab-workspace-exclusive` 声明 `container: plugin-stage / inline-size`，列表详情组件按 `≥960 / 680–959 / <680px` 三档响应。在 `1440px` 桌面二分屏（每窗格 `~680px`）与开右侧面板（`~540–600px`）下，列表、三栏（PPT）与并排对比（Diff）均能完成核心操作，控件不被挤出或裁掉。列表进详情后能回到原筛选、滚动位置和焦点行。
   - **可选列表详情组件（#4518）**。在双栏收起列表后，将组件缩到 680px 以下，点返回应立即看见列表并把焦点交回选中行。此时可打开另一项。再拉宽时保留原来的折叠选择。组件板按内容区的实际宽度切换，单栏时不通过隐藏的开关修改双栏选择。只调整组件样式和板上演示，业务页面仍负责自己的导航。用 `tests/catalog-gallery.e2e.test.ts` 在真实组件板验证返回、改选另一项和宽窄往返。
6. **UXP-06** 全产品收敛为四档居中标准版心（`680–720 / 760–880 / 960 / 1152px`）与可选列表详情组件的两档 `--surface-soft` 主从左栏（`240 / 280px`），消除灵光同页左右跳轴、PPT 贴左、Dataset 四级锯齿、Goals `32px` 阶梯缩进、Feed `.mw-detail` 纸中套卡与全站多处 3～4 层套盒；`.plugin-stage-detail-bar` 锁死 `48px` 单行无 `overflow-x` 菜单裁切；Inbox 处理按钮紧跟标题，目录开合后仍与正文同轴，底部无横线；Sessions/Cognia/Jelly 压缩多层顶栏并修 Jelly `top: -28px` 截断；Plugin Builder `.as-board` 不遮挡画布且窄窗单视口分段切换。
7. **UXP-07** 全仓清除四起色彩语义倒置（Dataset/PPT 错误涂绿、电脑面板 `--accent` 实心主按钮、灵光 `.lingguang-note` 悬浮遮挡与 Plugin Builder 深色白底弹窗），收回全部越界 `--amber`（仅用于「轮到你」）、清零常态无意义绿/蓝签与静止态误转 `"running"` 环，清零硬编码 `#hex` 孤岛与私读 `data-resolved-theme="dark"`，全仓手敲 Unicode 图标与 Shelf 21 处私绘 SVG 迁回 Lucide 图标库；落地 `html[data-window-active="false"]` 桌面失焦两级令牌降饱和（保留 `--amber` 审批辨识度），并将全站已归档/已处理/已停用行迁至 `[data-dimmed]` 令牌重定向以保持行内操作控件可读。
8. **UXP-08** 修复全仓所有 P0 级文案与功能断层：租户订阅表单与 Goals 解除关系不再输出 `"这句话暂时显示不了"`；清除 Goals／浏览器／电脑面板的中文译文分支判断；修复 `"Imported / Completed / Started / Resumed"` 动词时态错误与灵光发言人 `"记下"`；`rss / youtube` 补双语 `locales`；清零 Plugin Builder 的 `Jev / G1–G6 / 合同`、Jelly 裸 JSON 及全仓裸 UTC 时间切片；Artifacts/Sessions/Shelf/Cognia/Alchemist/Images 加载失败均可原地恢复重试、零白屏吞错或永卡加载态。
9. **UXP-09** 高频可逆操作（Inbox 标记已处理/忽略、Feed 忽略、Coding/Alchemist 归档、Goals 回收站恢复）取消多余阻塞确认，改为即时执行 + `6.5s` Undo Toast + `molisReflow`（Inbox 同步顺推下一条）；Goals 取消单击 `220ms` 延迟；Diff 与 Git 均支持 `[data-diff-unfold]` 展开；补齐缺模型/缺连接的 `host.returns.go` 往返与浮层 `Escape` 焦点归还；非紧急提示与首次引导走单槽 NUX 队列（同屏最多 1 条、对话页仅在底部视口出现）。
10. **UXP-10** `molisCraft` 五大轻动效（`land / carry / turn / ask / celebrate`）、`molisReflow` 与 `molisFollow` 按第 2.1、3 节清单在目标插件与外壳节点完成克制接线，全仓清除 6 处空转 `.is-arriving` 与全部违禁 `:hover` 上浮及私有非令牌 `.animate()`；粘性详情顶栏与 Dataset 粘性表头支持纯 CSS 滚动驱动接缝线渐进增强；所有轻动效尊重 `prefers-reduced-motion` 与 `data-craft-still`，首屏绝不误触发庆祝。
11. **UXP-11** 第 4 节按实际变更同步开发、设计与评审指引。核对作者示例与 SDK 的接口、组件板和文档链接。旧 `studio:replay` 已随 `113-8` 退役，依[第 91 批](../post-anticorruption-roadmap/reference/batches/91.md)在隔离环境跑 [Studio 沙箱回归](../../tests/plugin-studio-sandbox.test.ts)。涉及实际生成路径时，另验生成插件的操作效果。
12. **UXP-12** 按第 5 节检查所有在用插件和平台页面的分屏布局、共享变量、独立壳和对象定位。实测 600px 窗格、右栏与键盘焦点。
13. **UXP-13** 复用已有等待与保存回归，检验断网后不丢草稿、可重新发送且不重复落库。单资源预算和 CI 流程保持不变。
    - 工作台「用于项目」「移动」「复制」提交失败后，更新可选位置只影响发起操作的弹窗。关闭旧弹窗再选另一项目，迟到的列表不得改变选择或覆盖新列表。若本次确认的位置已消失，移除该项，保留失败原因，请本人重新选择并确认。新开弹窗沿用现有默认位置。用 `tests/pr34-settings-failures.test.ts` 对照提交的项目和对象，核对重新打开时的选项。
    - 「关联到」只有在各处都读完且确实没有目标时才提示先创建。若关联项目暂时读不到，说明列表不全，保留其他可选目标和本人选择的版本方式，允许在原处重试未读部分。没有可显示的目标时，显示读取失败和重试。重试只读，成功后仍由本人确认才关联。沿用原项目范围、当前对象和原有位置读取失败时的停止条件。用同一测试文件核对中、英、日三语，覆盖重试失败、恢复、翻页和关闭弹窗后迟到的回执。
    - 「关联到」按所属插件刚返回的 `current` 显示已关联状态。多个位置的名称暂时读不到时，允许重读位置，保留目标和版本选择。无法区分的同名目标不默认选中，恢复位置名称也不替本人选。对照旧详情已过时、同名目标、读取中改选后的实际写入。
14. **UXP-14** `[人工]` 在一次性隔离 Home 中按浅/深色、**中 / 英 / 日（`zh`/`en`/`ja`）三语**、桌面全宽/二分屏/开侧栏/`390px` 窄屏逐板块走查入口、市场、侧栏、IM、5 个纯平台表面（Artifacts、Characters、Sessions、Shelf、创作台）、20 个平等内置分区插件与生成插件，确认按钮触感、等待态、轻动效、Toast/Undo、分屏布局、目录与标签组联动整体一致克制。
15. **UXP-15** `91B-1` 验唯一、按插件归组的全局目录。首次收起，从左上角打开，内置和外装可接入，无目录页面能独立完成核心任务。无宿主插件名分流。
16. **UXP-16** `91B-1` 与 `111-3a` 联验空间、开关、布局、分屏、焦点与右边那一列。同时开几块时互不遮挡，切正文、开别的都不改发布草稿。未选项目无新版，另存、撤回与重启补做按 §2.3 验收。
17. **UXP-17** 有独立对象的页面按真实定位核对 `accepts_objects` 与 `recordRow ?? searchRow`（PTG-06）。独立 `kind: "item"` 标签直达目标对象，默认不重复母列表；母页普通点击原地打开不建新标签、外部入口与 `item` 标签内点击在插件自动组内打开/聚焦去重；非多选列表 `⌘/Ctrl`+点击与全部列表鼠标中键调用 `openBehind` 后台组内新开标签；沙箱 iframe 404 回传 `record-gone` 标灰失效标签（结清 `BL-record-gone-from-framed-plugins`），分屏内关插件组支持 6 秒撤销与 `⌘⇧T`。
18. **UXP-18** 全部多选列表（`Pages`、`灵光`、`Todo`、`Cognia`、`Jelly` 日历列表［2026-12-19 定移到 [`125-4`](../post-anticorruption-roadmap/reference/batches/125.md#batch-125-item-4)］、`Shelf`、项目知识库）统一声明 `aria-multiselectable="true"`：`⌘/Ctrl`+点击归列表多选不开标签、鼠标中键仍后台开标签；多选列表满足 APG 单 `Tab` 停留位、`↑/↓`、`Space`、`Shift+↑/↓`、`Shift+点击`、`⌘/Ctrl+A`、`Esc`，按需使用 `.mw-selection-bar` 展示批量操作（`Pages` 文件夹分组迁标准 APG `treegrid`），结清 `BL-340` 与 `BL-plugin-open-record-own-lists`，并推进收口 `BL-shell-goals-leftovers` 中外壳导航相关项（④ `#goal-tree-pane`、⑤ `data-immersive-goal-tools` 及样式、① `placement.ts:493-500`；其余项留原 Backlog 续跟）。
19. **UXP-19**（[清理记录](../../docs/backlog-removed.md)，[决定 65](../post-anticorruption-roadmap/reference/decisions.md#decision-65)）共享样式不得含插件私有类、属性和开发组件板规则。插件和 Shelf 的专属样式随各自页面加载。保留跨页面使用的表单类 `.form-actions`、`.form-error`、`.form-disclosure` 和通用差异标记。按第 5 节在现有测试检查实际交付样式，分别报告工作台、设置、到达页和插件基础样式的压缩字节与净变化。沿用 `tests/page-assets-budget.test.ts` 预算。插件基础样式同时对照原先的 80 KB 目标，记录差额。

<a id="surface-composition-acceptance"></a>

20. **UXP-20**（91B-1「该你」轻量壳层规范；统一 5→1 `AgentReviewCard`／`ReconcileRecoveryPanel` 由 [`121-2`](../post-anticorruption-roadmap/reference/batches/121.md#batch-121-item-2) 独占实现，见[决定 78](../post-anticorruption-roadmap/reference/decisions.md#decision-78)／[决定 84](../post-anticorruption-roadmap/reference/decisions.md#decision-84)）在同一项目中分别查看普通问询、建议和已有的授权确认。问询以一个短问题带出选项，按题型提供自填、必答校验与草稿恢复；选中、跳过选填题或查看备选都不执行受保护动作。建议卡在句中点明对象，在卡底写可核对的影响。原位展开备选后，仍能找到主动作。授权卡写清动作、对象和影响范围，卡底保留一个具体动词主按钮。例如，给需要审批的「发送给项目组 8 人」准备一个待确认版本，打开材料或选择备选时核对发送记录仍为空，本人经现有审批入口确认对应版本后才产生发送记录。在 600px 多题样例里比较现有布局与逐题页码，记录可读性、错误定位与草稿恢复，再决定是否采用分页。
21. **UXP-21**（91B-1 全局搜索；91B-2 Todo／Inbox 筛选）用长中文标题分别查到多项、一项、零项。当前范围或筛选清楚，清除后恢复原结果与键盘操作；空结果给出可用的清除或返回入口。在 600px 窗格切换少量互斥状态，选中态和结果一起更新，任务名优先于次要字段，有表头时列头保持对齐。筛选计数与结果同范围；只取得一页时省略总数或标明「本页」。
    - 全局搜索按当前输入与范围判断是否查完。记忆未回或读取失败时，不能提示没有匹配的内容，失败可在原处重试。其他来源和后续页已读的结果继续可用。同一查询翻页时接纳迟到的记忆结果，换词、换范围、清空和关闭后忽略旧回复。若内容已有命中，另有新建项目入口也不能显示空态。仅在本人选择后创建、发问或切换搜索范围。用 `node scripts/run-tests.mjs tests/global-search-partial.test.ts` 验证三语、读取交错、空态与恢复。
    - 全局搜索窗口从桌面宽度变到窄屏或字体加载完成后，键盘选中行的背景跟随实际位置和大小，不改变选中项和打开对象。用 `tests/visual-foundation.test.ts` 核对文字和窗口变化，用 `tests/global-search-candidates.e2e.test.ts` 核对实际选中项。
    - 工作台目录的搜索结果也按原题名标记匹配位置。保留现有匹配方式和筛选顺序，大小写转换扩展了字母时仍精确标出原题名中的文字或图标。标题、分组标题、未命中和带特殊符号的原文用 `tests/workbench-directory.test.ts` 核对。
    - 打开正文命中后，工作台沿用逐文本节点、忽略大小写的查找方式。大小写转换改变长度时也只高亮原文中对应的字，不错位、不越过末尾。沿用上面的用例核对「İstanbul draft.」中的 draft、中英日正文、分散在不同节点的文字和未找到的情况，均保留原文及已有的定位反馈。
22. **UXP-22**（原 91B-2 Workflows；**[决定 84](../post-anticorruption-roadmap/reference/decisions.md#decision-84) R-06 已移交 [`124-3`](../post-anticorruption-roadmap/reference/batches/124.md#batch-124-item-3)**，避免在旧 5 字段工作流界面返工）用含两个节点和现有传递规则的工作流检查：节点用图标与动作名表明步骤，参数或条件按原有含义排成可读短句，能辨认作用对象及顺序；窄窗换行后仍能键盘打开原编辑入口。保存后读回既有配置，含义与改前一致。
23. **UXP-23**（原 91B-3 Dataset 记录表；**[决定 84](../post-anticorruption-roadmap/reference/decisions.md#decision-84) R-06 已移交 [`123-2`](../post-anticorruption-roadmap/reference/batches/123.md#batch-123-item-2)**，避免在单格大文本旧 `table.ts` 上返工）以「长中文标题／日期／数量／空值」的同一组记录对照现有 248px 最小列宽。600px 分屏能同时辨认前三列的列名、记录和取值，标题优先得宽，日期按格式留位，数字等宽右对齐，空值可与零区分。让焦点从标题移到数量，修改并保存，再打开同一行核对值；多列溢出只在表内滚动，粘性列头与格子保持对齐。
24. **UXP-24**（91B-3 Form 结果图）单选题选项少时用横向占比条，同时给出各项名称、票数与占本题有效回答的比例；切换类别可原位核对选中值。用 20 人有效作答、12 人选 A 验出「12 人 · 60%」。多选题用独立横条：20 人作答、两项各获 12 票时，两项都显示 60%。长选项或类别多时逐项可读，零作答时显示空态。浅深色和键盘下都能读到标签与数值。
25. **UXP-25**（91B-3 Git／Diff；91-4 负责从 Coding 到达该差异）在已有审查视图同时放入新增、删除和保留项。保留项作上下文，变更项以浅底配增删符号、文字或划线区分，汇总数与可审查的变更一致。按现有来源的能力验收。支持逐项采纳的来源要勾选部分修改，确认动作显示的数量和实际写入范围一致。只支持整组或只读的来源保留相应操作，逐项勾选不出现。窄屏与深色下仍能读出增删、对象及代码对齐关系。
26. **UXP-26**（91B-3 Pages）在 600px 分屏选中靠近窗口边缘的一段中文，用已有「改得更简洁」看候选。工具条让开所选原句，能辨认替换范围；取消保留原文，明确写回后只替换该选区，键盘可走完同一路径。
27. **UXP-27**（91B-3 创作工具属性）在 Images 既有尺寸或比例字段上，核对字段名、单位或格式、当前值及已有候选能一起读清。切换服务，选项和提交的值符合该服务原有合同。已有连续可写属性且有明确范围时才用「滑杆＋精确输入」，两种输入应反映同一值；离散预设沿用选项，自定义值仍按原合同处理。
28. **UXP-28**（91B-3 图表组合）以组件板的双序列趋势、异常和仅有汇总值三例核对[设计规范](../../docs/design/DESIGN.md#data-charts)。结论中的对象、周期、单位能在图例和数值中一一对应；异常图能从参考线及文字读出实际值、阈值和偏差，深色下仅凭线型或标签也能区分；缺少序列时只展示有依据的数字。产品页仅对已有相应数据的场景应用，Form 的真实结果另按 UXP-24 验收。

91B-1～3 各自在负责的页面验证上述条目。91B-4 在 UXP-14 的隔离 Home 走查中优先串起三张样稿：600px Dataset 编辑表、同份 Form 的单选和多选结果、在助理对话中先核对同名材料，再到「该你」作决定。最后一项消费 91-3 的材料预览；检查用户能分别找到核对来源和执行动作的入口。记录现有用例对应的编号、走查环境和实际结果；图表标本与产品页证据分别记录。

---

## 7. 决策记录

- **2026-11-18（合并进第 91 批、双段拆分、开发指引与三层门禁，用户定，[路线书决定 55](../post-anticorruption-roadmap/reference/decisions.md#decision-55)）**：
  1. 将全产品界面打磨、空间与布局架构优化、用户行为反馈全链路优化及后续开发指引更新，与[对话与执行流式体验](../conversation-execution-ui/spec.md)合并为统一体验专项，在路线书中排为紧邻双段：**[第 91 批（91A）](../post-anticorruption-roadmap/reference/batches/91.md)**（1 个 PR，先落底座/流式/全部后续开发指引）→ **[第 91B 批](../post-anticorruption-roadmap/reference/batches/91b.md)**（全产品表面收口 + 三层门禁焊死，按正交模块可拆并行 PR 或 1 个 PR）；两段均以 `35-2 / 36A / 37-2` 为前置，**不等 `38～89`**。
  2. 显式剔除已定随 [44-7](../post-anticorruption-roadmap/reference/batches/44.md#batch-44-item-7) 删除的桌面菜单栏胶囊，避免与 [36A](../post-anticorruption-roadmap/reference/batches/36a.md) 和 [56-1／56-2](../post-anticorruption-roadmap/reference/batches/56.md) 撞车。
  3. 确认将全部后续开发指引更新（`91-5`）与三层防回归门禁收紧（`91B-4`）纳入正式交付与验收标准（`UXP-11`～`UXP-13`）。
- **2026-11-20（前置 5 项真 P0 至 101 批与 `91B-4` 确定性门禁校准，[路线书决定 57](../post-anticorruption-roadmap/reference/decisions.md#decision-57) ④、[决定 58](../post-anticorruption-roadmap/reference/decisions.md#decision-58)）**：
  1. 原属 `91B` 的 5 个真 P0 功能故障（租户订阅 `"这句话暂时显示不了"`、Dataset/PPT 报错涂绿、Shelf/Cognia 永卡、Plugin Builder 深色白底弹窗、Artifacts/Sessions 首屏吞错）及 4 个文档壳微交互补挂由 **[第 101 批](../post-anticorruption-roadmap/reference/batches/101.md)** 提前抢修止血，`91B` 不再重复修补，仅补齐余下表面收口。
  2. `91B-4` 门禁收紧改为确定性底线守卫：`tests/soft-workbench-refinement.test.ts` 按规范化后的 CSS 规则比对（不写空格敏感整段正则），`tests/visual-order.e2e.test.ts` 复用单 Chrome 实例、按就绪标记/`document.fonts.ready`/两帧布局一次读取，不加超过 `500ms` 固定等待，也不拉长既有 20 分钟时限。
- **2026-11-22（对照 `open-claude-ui` 补齐 4 项壳层/列表/引导精修，用户定，[路线书决定 63](../post-anticorruption-roadmap/reference/decisions.md#decision-63) ②）**：在 `91B-1`～`91B-3` 补入桌面端 `[data-window-active="false"]` 两级令牌降饱和（保留 `--amber` 审批辨识度）、`[data-dimmed]` 暗淡行令牌重定向（行内交互控件保持主色可读）、`.plugin-stage-detail-bar` 与 Dataset 粘性表头纯 CSS 滚动驱动接缝线渐进增强，以及首次引导/非紧急提示单槽 NUX 队列（含对话页底部视口闸门）。
- **2026-11-22（布局与排期已由 12-12 的 [§2.3](#workbench-directory) 调整。原议统一「列表—详情」标准容器与顶部标签页联动架构，用户定，[路线书决定 64](../post-anticorruption-roadmap/reference/decisions.md#decision-64)）**：在第 91 批新增第三个零阻塞前置底座段 **`91-0c`**（不等 `37-2`），统一落地 `.mw-stage-list-detail`（`[data-stage-list-detail]`，显式避让设置页 `.mw-list-detail`）标准容器与 Manifest `stage_layout`（`focus`/`split` 双档）、退役插件侧 `workbench.directory` 与 `DIRECT_WORK_SURFACE_IDS`/`OWN_DIRECTORY_SURFACES`、清零外壳插件名分支（推进收口 `BL-shell-goals-leftovers` 中外壳导航项）、确立独立 `kind: "item"` 条目标签纯净单页铁律与三类点击/APG 键盘多选统一规则，再由 `91-4`（Coding 含 `recordRow`）与 `91B-1`～`91B-3`（Shelf 归 `91B-3` 独占）一次迁入全量表面、由 `91B-4` 焊死防回归门禁（验收新增 `UXP-15`～`UXP-18`）。
- **2026-11-22（`BL-b44-shared-styles-plugin-names` 正式编入第 91／91B 批，用户定，[路线书决定 65](../post-anticorruption-roadmap/reference/decisions.md#decision-65)）**：将 `apps/workbench/src/styles/`（`9` 模块）与 `packages/design-system/src/styles/`（`13` 模块）共 `22` 个共享样式模块（`250+` 行）具体插件类名与数据属性按四段切片正式编入第 91／91B 批（`91-0c` 公共 `mw-*` 更名与属性泛化 + Git 迁出 → `91-4` Coding 迁出 + `91B-1`～`91B-3` 按归属迁回 Goals/Inbox/Shelf/Form 等插件按需样式表，显式保留非插件通用表单类 `.form-disclosure` → `91B-4` 首屏共享 CSS 字节压降与 `scripts/gates/plugin-styles.mjs` + `tests/plugin-styles.test.ts` 全量零插件名绝对防回流门禁），验收新增 **UXP-19**。
- **2026-11-22 / 11-25（特殊逻辑平民化 `44B` + 统一工作分区 `106`～`111` 架构与排期校准，用户定，[路线书决定 66](../post-anticorruption-roadmap/reference/decisions.md#decision-66)）**：`91-0c` 规格已由 `#2259` 合入（代码实现 PR 排在 [`111`](../post-anticorruption-roadmap/reference/batches/111.md) 合入后、`91A` 主体之前独立落地，避免与 `107`～`109` 改 `Pages`/`Feed`/`Git` 撞车），`#2258` 已提前结清 `BL-b44-shared-styles-plugin-names`（UXP-19）；主体 `91A`（`91-2`～`91-4`）与 `91B` 紧随其后推进；Shelf 收归纯平台 `modules/shelf`（`system.shelf`，`/api/platform/shelf`）、创作台收归 `horizontal/plugin-studio`，两者连同宽侧栏 `.mw-stage-list-detail` 归 `91B-1` 独占；旧 `alchemist` 于 `44B` 删除（第 82 批重写）、`youtube` 并入 `rss`、`text-stats` 已于 `#2243` 删除，全仓校准为 **20 个平等内置插件 + 3 个统一连接器驱动**，并全面执行 `zh`/`en`/`ja` 三语零二元分支规范。
- **2026-12-05（反返工归口与 `91B-2/3` 瘦身，用户定，[路线书决定 84](../post-anticorruption-roadmap/reference/decisions.md#decision-84) R-06/M-02）**：`UXP-22`（Workflows 节点编辑 UI）移交 [`124-3`](../post-anticorruption-roadmap/reference/batches/124.md#batch-124-item-3) 在新 `EntityRef`＋TaskBoard 上一次实现，`UXP-23`（Dataset `table.ts` 行级编辑/保存）移交 [`123-2`](../post-anticorruption-roadmap/reference/batches/123.md#batch-123-item-2) 在逐行存储上一次实现；`UXP-20` 统一 5→1 审批/恢复卡归 [`121-2`](../post-anticorruption-roadmap/reference/batches/121.md#batch-121-item-2)；`91B-2`/`91B-3` 同步豁免即将重写/删除的 `Schedule` 聊天/日历 UI、`work-brief` `wb-step`、`goals↔feed` 提案与 `Jelly` 周重复编辑器。
