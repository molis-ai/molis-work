# 2026-12-26 · 第三轮委托验收

接续[第二轮的 63 项](second-pass.md)。这次移出 3 项，保留 60 项，其中 53 项部分通过，7 项待实测。之前的两项未通过分别转为代验通过与部分通过。签认权仍归一骏。

| 原批次 | 移出 | 仍在原清单 |
| --- | ---: | ---: |
| 首轮 87 项 | 19 | 68 |
| 第二轮 68 项 | 5 | 63 |
| 第三轮 63 项 | 3 | 60 |

核对清单按 `type=待你验收` 统计。主线 [#4092](https://github.com/molis-ai/molis-work/pull/4092) 后来新增 [BL-b124-7-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b124-7-acceptance.md)，还要验证附件、知识库、信息流转换、工作流与三类评测记录。它与原批次的 60 项合计 61 项。第 124-2 步按新版收窄了剩余的账号范围。

## 三个复现问题

| 入口 | 发现与修复 | 怎样核实 |
| --- | --- | --- |
| [首次设置 · 多个文件夹](https://github.com/molis-ai/molis-work/blob/28912ab82ac1a46d7a96c98df4efac20809bfc3c/docs/qa/2026-12-26/app-folders.png) | 旧 Local 两次选目录出现通用错误，新构建未复现相同错误，不能断言旧包失败的原因。在新版本能复现已选位置无法单独取消、再选空目录遮住原预览。改用可取消的多选，按位置保留授权和日期，区分授权与预览失败。 | 原生文件框分别选测试用的下载与文稿。各放 4 份文件，分别相隔 1、20、60、120 天。撤掉下载，文稿仍在。再选回下载无需重新授权。取消系统选择器、选空目录、返回上一步都保留两项。7 天、30 天、90 天、不限分别为 2、4、6、8 份。[原要求](../../../specs/archive/onboarding-folder-places/spec.md)已通过。 |
| [角色设置 · 停用](https://github.com/molis-ai/molis-work/blob/28912ab82ac1a46d7a96c98df4efac20809bfc3c/docs/qa/2026-12-26/app-role.png) | 操作原先直接提交。现在原处显示角色名、影响范围、对进行中和新任务的影响，确认后才提交。 | Mac 端新建「报价复核」，修改未保存时返回继续编辑。停用时按 Esc 未停用，确认后变已停用，撤销后恢复，重开能读回修改。浏览器补看项目成员和原件两种情形、中英、深浅色、三种宽度共 24 组，取消无写入且焦点返回。跨项目跟随及真实任务生效仍待验。 |
| Inbox · 消息详情 | 未添加 Pages 时，请求关联文稿列表返回 `503 actions.dependency_missing`。仅在该只读列表缺少依赖时返回空列表。生成文稿仍要求 Pages，权限、执行和未知错误照常报告。 | 同一消息，分别在有、无 Pages 的项目读详情，列表均返回 200。无 Pages 的原生项目可从 Feed 到 Inbox，转待办、完成、撤销、回到原消息。跨项目再切回，状态、来源和记录仍在。另有离页期间的后台请求错误，未把它当作详情故障。 |

在这条路径上还看到[新待办的标签](https://github.com/molis-ai/molis-work/blob/28912ab82ac1a46d7a96c98df4efac20809bfc3c/docs/qa/2026-12-26/app-title.png)一度只显示内部编号。修复前用真实工作台复现，创建回执请求到了标题，打开标签时漏传。现在点回执「打开」和从待办点来源返回，都显示「核对十月发票金额」。

## 另两项通过

**[第 38 批 · 逐项采用设置](https://github.com/molis-ai/molis-work/blob/28912ab82ac1a46d7a96c98df4efac20809bfc3c/docs/qa/2026-12-26/settings-undone.png)**。从项目设置打开场景草稿，逐项核对当前值、建议值和范围。四项中只选两项。轮盘从开启改为关闭，仅限本机。主动回看从 48 小时改为 2 周，作为个人默认。浏览器让采用回执暂不返回页面，离开后从同一项目重开历史，核实只生效两项且只有一次采用记录。在助理设置改成 3 周，再撤销。轮盘恢复，3 周仍在。原先收起结果只显示「已跳过」，现在直接说明保留原因。另有服务测试覆盖第一步写入后中断、重开续办、重复撤销与其他场景共用设置。[验收要求](../../../specs/onboarding-coverage/spec.md#13-第-38-批--插件配置采用)

**[第 123-6 步 · 报名到文稿与评测](../../../specs/post-anticorruption-roadmap/reference/batches/123.md#batch-123-6-acceptance)**。同一个隔离项目用真实宿主动作提交 6 人、2 人，重复提交不重复计数。按同表建立图表并固定版本，再加 3 人，工作流得到 3 组、11 个座位。PPT 显示来源变更但仍为 8，手动刷新显示 11，再刷新未新增版本，固定版为 8。移除来源后流程暂停，未新建误导性文稿。

在浏览器把个人模板发布到项目，用默认模板新建普通文稿并核对标题和正文。沿用前轮桌面两版比较与导出，再用系统文稿转换器读取第二版 Word，见 10:00，旧时间 09:00 已移除。设置中的评测页用可控的已完成记录打开实验、答题详情、第一和第二次完整回答，分别能读到 8 与 11。这里只验证评测界面，没有发起新的模型评测。

## 实测范围

- 桌面为隔离的 macOS 原生构建，使用临时 Home、离线试用身份和自建项目。三处问题对应产品提交 `bea1d50341`，标签回测 `639bc7425a`。同步主线 `0051f52799` 后，产品代码为 `687c1f1813`。该版重新打包后启动成功，专用启动器退出再开后本地健康检查为 200。Mac 随后仍处于锁屏状态，独立浏览器访问打包服务只到登录页，未再操作该版原生窗口。下面的最终回归运行在同版源代码及独立测试宿主上。已有桌面安装未替换，没有使用私人账号、付费模型或日常 Home 做验收。
- 首页 5 种状态 × 2 种语言 × 2 种配色 × 3 种宽度。390、1024、1440 均未发现页面横向溢出。来源读取失败由测试浏览器模拟，恢复后重新读取成功。只启用 Goals 的空项目没有独立「目标」段。现行加号展示当前栏菜单。第 121 批另行处理首页设计。
- 定向验证分多次进行。目录相关原生测试 22 项、角色与收件箱 7 个文件、相关界面和服务 31 个文件、标签和模板等 8 个文件。不同组有重合，不相加。测试命令、结果与版本见下文。未在本机执行全量 T2。
- 项目自然空闲超过 10 分钟后，直接复用旧动作出现 `actions.missing`。另一次把两个项目设为可休眠后，从工作台正常打开项目，读回原简报，另一个仍休眠。这不能证明真实定时唤醒或设备睡眠后的行为。
- 表中的「沿用」指前轮已有可复查的记录。代码、受控样本、浏览器和原生操作的证据范围分开，未取得相应环境的项目保持开放。

## 原 63 项逐项结论

按第二轮保留顺序排列。原序号对应最初 87 项，移出项链接到[移出记录](../../backlog-removed.md)。

| 次序 | 原序号 | 事项 | 结论 | 依据与未验部分 |
| ---: | ---: | --- | --- | --- |
| 1 | 3 | [BL-003](../../../specs/backlog/BL-003.md) · Todo 待办闭环 | 部分通过 | 在原生 App 将报价转成待办，完成再撤销，跨项目回来仍为待处理，来源和 3 条修改记录保留。修复回执打开的标签误显编号，另用发票消息实测正反向标题。还需两种角色整理同一份材料及真实推进。 |
| 2 | 4 | [BL-004](fourth-pass.md) · 个人空间与项目间发布和引用 | 部分通过 | 复核前轮的发布、另存和撤回记录。另验个人模板发至指定项目后可用，项目只能用已发布版本。仍缺其他对象在多个项目间移动时的权限组合。 |
| 3 | 6 | [BL-006](../../../specs/backlog/BL-006.md) · 选区推荐与情境操作 | 部分通过 | 从 Inbox 正文创建有出处的待办，再沿来源返回。原有 Shelf 选段新建和插入已验。其他应用划选后的推荐次序还要配真实模型试。 |
| 4 | 10 | [BL-011](../../../specs/backlog/BL-011.md) · 从 Feed 到 Inbox，再写入 Pages | 部分通过 | 复现并修复无 Pages 时读取关联文稿报错。两种插件组合均能打开详情并转待办。写入仍受限。还需真实订阅、助理生成文稿及回链。 |
| 5 | 11 | [BL-012](../../../specs/backlog/BL-012.md) · 首次带入来源与授权 | 部分通过 | 系统选择器授权两个测试目录，预览、移除、切日期和取消都已实测。外部服务首次授权、取消和首次同步仍缺真实账号。 |
| 6 | 12 | [BL-013](../../../specs/backlog/BL-013.md) · 项目讨论、重试与多人权限 | 部分通过 | 前轮已在一人群和本地项目发送、引用、切换栏位。另验工作台换语言与设置返回，无法代替多人断线重连和共享边界的实测。 |
| 7 | 17 | [BL-1057](sixth-pass.md) · 生成插件的原处连接卡 | 部分通过 | 确认现存回归覆盖 Feed 的连接卡与原处返回。未见由新生成的插件主动请求连接、取消后再试的完整记录。 |
| 8 | 18 | [BL-109](../../../specs/backlog/BL-109.md) · 原生窗口与首屏性能 | 部分通过 | 本次原生窗口可重开，能在两个项目间切换、编辑角色和输入。浏览器唤醒读回含冷启动，不能当原生首屏耗时。仍缺同机重复计时及长文滚动。 |
| 9 | 20 | [BL-400](fourth-pass.md) · 成果交付与再次引用 | 部分通过 | 复核前轮成果入口与固定版证据，补查项目内工作区切换。仍需完整走过向另一个 Goal 交付再引用及 S1–S7、A1–A7。 |
| 10 | 29 | [BL-950](../../backlog-removed.md) · 桌面引导同时选择多个目录 | 代验通过 | 下载和文稿可同时选。撤下下载后文稿仍选中，再选回无需重复授权。7 天、30 天、90 天和不限分别读到 2、4、6、8 份。取消和空目录不丢原选择。 |
| 11 | 32 | [BL-953](../../../specs/backlog/BL-953.md) · 输入、附件与代码差异 | 部分通过 | 原生端测试目录预览与个人速记，前轮已能带入两份附件。三处输入框拖放和长代码差异的缩放、复制、定位恢复仍待验。 |
| 12 | 40 | [BL-b108-acceptance](../../../specs/backlog/BL-b108-acceptance.md) · 个人空间与多项目隔离 | 部分通过 | 在个人空间记录一句，切到两个不同项目分别看首页与内容。核对日报开关和手动恢复设置。仍缺跨项目提醒、图片服务中断和各项目总览组合。 |
| 13 | 41 | [BL-b111-3a-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b111-3a-acceptance.md) · 个人空间、发布与市场 | 部分通过 | 关闭后重走引导，目录与日期保留。原生端确认速记原文和灵光列表，浏览器验模板发布。仍需在桌面改速记去向、文稿表格同发及换版撤销。 |
| 14 | 43 | [BL-b118-3-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b118-3-acceptance.md) · 首次选代码文件夹 | 部分通过 | 临时目录与首次设置中的预览已复查。没有实际发出编程任务，仍需验证第一份产物写到所选文件夹。 |
| 15 | 44 | [BL-b119-2-acceptance](../../../specs/backlog/BL-b119-2-acceptance.md) · 从选区或自然语言创建 | 部分通过 | 完成两种带出处的创建路径，前轮从选区新建文稿、本轮从消息创建待办。真实模型排序、补标题和期限仍待查。 |
| 16 | 45 | [BL-b123-6-acceptance](../../backlog-removed.md) · 表单、工作流、幻灯片和导出 | 代验通过 | 同一报名表从 8 人增至 11 人，工作流读到 11。PPT 刷新前 8，手动刷新后 11，固定版仍是 8。用发布模板新建、比较两版、读取新版 Word，在评测页打开样本实验、切换试次并展开回答。 |
| 17 | 47 | [BL-b127-2-acceptance](../../../specs/backlog/BL-b127-2-acceptance.md) · 语言切换和多轮改写 | 部分通过 | 补测 10 项工作台语言切换及中英角色、首页宽度组合。前轮已有中英日提示。真实多轮纠偏和跨入口改写仍缺。 |
| 18 | 48 | [BL-b16-appearance-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b16-appearance-acceptance.md) · 外观设置、首屏与组件板 | 部分通过 | 原生应用重开后继续使用，浏览器外观设置 7 项通过。前轮已实看四套皮肤。首屏时序、不同窗口恢复和 Folio 最终观感仍待验。 |
| 19 | 49 | [BL-b17-risk-acceptance](../../../specs/backlog/BL-b17-risk-acceptance.md) · 风险侧栏与来源 | 部分通过 | 浏览器在带简报的项目检查风险条目与来源区域。前轮已测侧栏转整页。仍缺真实风险处置后简报同步及失效来源回查。 |
| 20 | 50 | [BL-b19-work-brief-acceptance](../../../specs/backlog/BL-b19-work-brief-acceptance.md) · 工作简报与依据 | 部分通过 | 核对简报未写、已有两版、来源暂时读不到与重试。休眠后从项目入口能重读原简报。逐句依据、改写与提案尚未使用真实来源走完。 |
| 21 | 51 | [BL-b32-acceptance](../../../specs/backlog/BL-b32-acceptance.md) · 事项、工作台与交办 | 部分通过 | 实操工作台标签、状态、跨项目恢复，补测事件标签与任务窗口。未连续完成从不同入口交办同一事项、结果回流和逐条认可。 |
| 22 | 52 | [BL-b34-sessions-acceptance](../../../specs/backlog/BL-b34-sessions-acceptance.md) · 外部工具的真实会话历史 | 部分通过 | 现有证据是测试会话的历史、定位、权限与读取失败。未打开日常 Home 或外部工具的私人会话，真实历史部分保留。 |
| 23 | 53 | [BL-b35-acceptance](../../../specs/backlog/BL-b35-acceptance.md) · 外部会话导入引导 | 部分通过 | 对照原有会话来源引导用例与本轮目录授权，目录授权无法验证导入。还需真实会话在新旧项目导入、继续读取和初始化 Coding。 |
| 24 | 54 | [BL-b36-roles-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b36-roles-acceptance.md) · 角色设置、生效与恢复 | 部分通过 | 原生新建、编辑角色，取消停用后仍可用，确认后停用，撤销恢复。浏览器另验原版及项目范围、键盘焦点和取消无写入。仍缺原版更新对比、跨项目跟随和实际新任务使用的默认角色。 |
| 25 | 56 | [BL-b38-settings-adoption-acceptance](../../backlog-removed.md) · 逐项采用设置及撤销 | 代验通过 | 从项目设置预览四项，只采用设备和个人设置。等待回执时离开，重开能看到两项已生效。手改回看范围至 3 周再撤销，轮盘恢复，3 周保留并显示原因。 |
| 26 | 57 | [BL-b40-governance-help-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b40-governance-help-acceptance.md) · 按需帮助与治理事项 | 部分通过 | 复看引导、目录授权异常提示与角色停用文案，检查操作对象及影响范围。四项治理入口及各插件的按需帮助尚未全部实操。 |
| 27 | 58 | [BL-b41-acceptance](../../../specs/backlog/BL-b41-acceptance.md) · 技能选择、重新生成与保存 | 部分通过 | 核对本机技能包 7 项及设置层级 2 项，前轮已独立切换手动与自动。尚缺真实回复上换技能重做、本次不用及失败后继续。 |
| 28 | 60 | [BL-b47-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b47-acceptance.md) · 插件创作、安装、升级和恢复 | 部分通过 | 复查安装目录、信任清单和原有创作台构建与重装记录。仍需连续走完坏包修复、不同发布者同编号和设置导入。 |
| 29 | 62 | [BL-b58-subtask-acceptance](https://github.com/molis-ai/molis-work/blob/cbad29840fec3c42eb3199d13b96e904603ce0b5/specs/backlog/BL-b58-subtask-acceptance.md) · 子任务对话与审批返回 | 部分通过 | 前轮有子任务对话和 48 组界面样本。本轮任务浮窗可以打开。仍需真实父子及兄弟对话切换、阅读位置和未知结果处置。 |
| 30 | 63 | [BL-b59-subtask-acceptance](../../../specs/backlog/BL-b59-subtask-acceptance.md) · 助理与 Coding 的真实子任务 | 部分通过 | 前轮覆盖 Coding 问题回传和重启重开。本轮没用真实模型从两个入口分别派出子任务，保留。 |
| 31 | 64 | [BL-b91-0b-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b91-0b-acceptance.md) · 四套外观与共享交互 | 部分通过 | 结合前轮四种皮肤实测，补查外观设置、中英深浅色、三种宽度。未逐一覆盖共享控件、全部设置页与触屏。 |
| 32 | 65 | [BL-b91-4-acceptance](../../../specs/backlog/BL-b91-4-acceptance.md) · Coding 多轮任务与引用 | 部分通过 | 复核任务板、发送和引用既有用例，没有真实多轮对话可衡量引用残留、触控及首次理解耗时。 |
| 33 | 68 | [BL-batch27-acceptance](../../../specs/backlog/BL-batch27-acceptance.md) · 项目选择、审批卡与窄窗设置 | 部分通过 | 在原生端查看新版项目列表并切换两个项目，浏览器补测选择器 11 项与入口请求 3 项。窄窗审批卡和同批设置组合仍缺。 |
| 34 | 69 | [BL-batch33-acceptance](../../../specs/backlog/BL-batch33-acceptance.md) · Coding 中断与资料恢复 | 部分通过 | 应用重启后实际回读目录与上次选择，另有会话恢复的既有证据。还缺进行中的 Coding 中断、失效资料处理和多入口归属恢复。 |
| 35 | 72 | [BL-dialog-36a3-acceptance](../../../specs/backlog/BL-dialog-36a3-acceptance.md) · 对话栏、动效和位置恢复 | 部分通过 | 核对事件标签、工作线、助理导航和前轮讨论右栏与底栏切换。仍需按十条原型路径查动效、操作步数和阅读位置。 |
| 36 | 73 | [BL-draft-return-acceptance](../../../specs/backlog/BL-draft-return-acceptance.md) · 从设置返回原任务 | 部分通过 | 设置往返 28 项通过，覆盖返回和保留上下文。尚未在全部入口组合验证关闭窗口后重启、配置失败再续做。 |
| 37 | 75 | [BL-home-36a6-acceptance](https://github.com/molis-ai/molis-work/blob/cbad29840fec3c42eb3199d13b96e904603ce0b5/specs/backlog/BL-home-36a6-acceptance.md) · 首页五组内容和异常状态 | 部分通过 | 五组页面各测中英、深浅色和三宽度共 60 组。仅装 Goals 的空项目没有独立目标段，现行「＋」为当前栏菜单。旧样稿与现行入口不同，留待第 121 批核对。 |
| 38 | 76 | [BL-materials-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-materials-acceptance.md) · 资料预览、选择和往返 | 部分通过 | 系统文件框选 TXT，保存为项目资料 v1 后编辑 Shelf 副本，新值 16、项目固定值 11、原文件 11。剩余任务、Coding 文件与差异页往返待验。 |
| 39 | 80 | [BL-skill-packs-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-skill-packs-acceptance.md) · 技能包导入和独立启停 | 部分通过 | 隔离 App 实测本地技能导入、启停、撤销、重开。浏览器键盘切换自动、仅手动与关闭。只重新导入一项，取消后两项不变，确认后只移除未选项，保留手动设置。撤销发布者、卸载、保存后的键盘焦点和本人确认仍待验。 |
| 40 | 81 | [BL-sqlite-sqld11](fourth-pass.md) · 正式包中的 Node 与 SQLite | 部分通过 | 隔离包用 Node 24.15 系列和原生桌面壳，前轮查过 Local 的 SQLite。正式发行包和正式打包冒烟仍未执行。 |
| 41 | 82 | [BL-surface-home-acceptance](../../../specs/backlog/BL-surface-home-acceptance.md) · 四个插件的首页卡片 | 部分通过 | 实看 Feed、Inbox 内容，点速览遇到首页内容已变，刷新短暂读不到后恢复。组合测试 13 项、合同 9 项通过。仍需 Goals、Coding 有内容及四卡故障重试全程。 |
| 42 | 83 | [BL-unified-input-acceptance](../../../specs/backlog/BL-unified-input-acceptance.md) · 统一输入、语音与权限 | 部分通过 | 原生端实际输入中文、保存和切换项目。前轮有输入和语音组件用例。真实录音、拒绝麦克风、中文组词及软键盘保留。 |
| 43 | 84 | [BL-unified-input-coding-acceptance](../../../specs/backlog/BL-unified-input-coding-acceptance.md) · Coding 输入框与模型切换 | 部分通过 | 复核前轮 Coding 的下一轮资料、起始模型、问题卡与轮次恢复。运行中切换真实模型、思考力度和中断续做仍缺。 |
| 44 | 85 | [BL-webkit-390px-spotchecks](../../../specs/backlog/BL-webkit-390px-spotchecks.md) · WebKit 窄窗与辅助功能 | 部分通过 | 新增独立浏览器 390 宽首页、角色与异常画面。与首轮 WebKit 证据分开，尚缺旧版 macOS、VoiceOver 和长对话。 |
| 45 | 86 | [BL-work-records-acceptance](../../../specs/backlog/BL-work-records-acceptance.md) · 工作记录、预览和清理 | 部分通过 | 原生设置查看工作记录四页签、90 天期限、五类预览，0 MB 时取消。未删除内容，缺有记录可清理的逐对象预览与恢复。 |
| 46 | 87 | [BL-workbench-navigation-acceptance](../../../specs/backlog/BL-workbench-navigation-acceptance.md) · 导航、标签与分屏 | 部分通过 | 原生实走项目切换、消息与待办间的标签跳转，并发现回执标签问题。另测助理导航和事件标签。仍缺多种真机宽度触控与完整分屏回焦。 |
| 47 | 5 | [BL-005](sixth-pass.md) · 记忆的生效、纠错与遗忘 | 部分通过 | 既有隔离证据覆盖记忆、隐私、遗忘和事实检查。真实对话跨轮召回、纠错、停用后回答与重启仍需实测。 |
| 48 | 9 | [BL-010](../../../specs/backlog/BL-010.md) · 创作台的完整实际场景 | 部分通过 | 复核前两轮创作台测试，已有受控预览和构建安装。没有真实需求生成完整作品后修改再打开的记录。 |
| 49 | 13 | [BL-014](../../../specs/backlog/BL-014.md) · Shelf 系统划选与拖放 | 部分通过 | 系统文件框能选取和带入资料。前轮可划选文本，尚缺 Finder 跨窗拖入以及真人划选是否误触轮盘。 |
| 50 | 14 | [BL-016](../../../specs/backlog/BL-016.md) · 中文输入法与 VoiceOver | 待实测 | 使用程序输入中文无法验证组词和朗读。未启用系统 VoiceOver 或移动端软键盘，保留待实测。 |
| 51 | 19 | [BL-325](../../../specs/backlog/BL-325.md) · 应用内的电脑操作与接管 | 部分通过 | 本轮电脑操作用于测试桌面应用。产品内的电脑控制、跨应用 20 步、接管与系统拒绝仍待专门实测。 |
| 52 | 22 | [BL-929](../../../specs/backlog/BL-929.md) · 真实 Home 体验 | 待实测 | 新包与项目均使用临时目录。此项要求本人在日常 Home 查看已有成果与 Goals，保持未测。 |
| 53 | 23 | [BL-940](../../../specs/backlog/BL-940.md) · 原生文件打开、复制与拖出 | 部分通过 | 在桌面端双击测试文件，两次都进入置物架预览，未确认到独立文件窗口。三项原生测试通过，含专用剪贴板中多文件地址往返。仍缺从应用复制、拖到 Finder 及核对接收文件。 |
| 54 | 34 | [BL-988](../../../specs/backlog/BL-988.md) · 历史防腐清单的提交对照 | 部分通过 | 复核前轮 R-01 对照结果。#1051 最后同步后的结果及 #1076 早期 84 份和后续 38 份的逐一对应仍缺原始记录，不能用现版绿测倒推。 |
| 55 | 37 | [BL-999](sixth-pass.md) · 评论与大纲中的中文输入 | 待实测 | 未操作系统候选窗。文稿评论、块备注、PPT 大纲与标题的选词、取消及撤销仍需逐处实测。 |
| 56 | 39 | [BL-b103-acceptance](https://github.com/molis-ai/molis-work/blob/cbad29840fec3c42eb3199d13b96e904603ce0b5/specs/backlog/BL-b103-acceptance.md) · 项目休眠与唤醒 | 部分通过 | 两个项目闲置逾 10 分钟后均休眠，已有动作直接重放失败。另测从工作台打开，可读回简报且只唤醒目标项目。仍缺定时自行唤醒、运行中不睡及同机性能对照。 |
| 57 | 42 | [BL-b112-acceptance](https://github.com/molis-ai/molis-work/blob/379af80682b6511619b0ff4cdf2b5c8ec92c4b02/specs/backlog/BL-b112-acceptance.md) · 日历实物与重复日程 | 部分通过 | 补跑日历操作 3 项，结合已有重复范围与单次例外。尚缺逐个视图手动改重复日程并核对同批其他功能。 |
| 58 | 46 | [BL-b124-2-acceptance](../../../specs/backlog/BL-b124-2-acceptance.md) · 真实服务账号连接与撤权 | 待实测 | #4092 已补 GitHub 和 DeepSeek 的连接、本地停用、移除与重连。本轮未连接个人账号。余下 Google 三项、Tavily、Brave 及服务端撤权恢复按新清单保留。 |
| 59 | 55 | [BL-b37-generated-home-mainline-acceptance](../../../specs/backlog/BL-b37-generated-home-mainline-acceptance.md) · 生成首页与事项工作台 | 待实测 | 本轮画面为普通项目与受控数据，原单要求生成首页和事项工作台共用一组真实内容，保持未测。 |
| 60 | 59 | [BL-b44c-acceptance](../../../specs/backlog/BL-b44c-acceptance.md) · 桌面热键、剪贴板和拖入 | 部分通过 | 测试系统目录框与桌面资料入口。全局热键、跨应用剪贴板、权限变化和系统拖放尚未整体验证。 |
| 61 | 67 | [BL-b99-acceptance](../../backlog-removed.md) · Coding 并行修改与删除 | 部分通过 | 重测新建工作树、检查未提交修改、确认移除并刷新。仍缺真实多写手同轮增、改、删后的批准、清单回看和恢复。 |
| 62 | 77 | [BL-memory-own-app-walkthrough](../../../specs/backlog/BL-memory-own-app-walkthrough.md) · 本人在日常应用中的体验 | 待实测 | 要求本人在日常应用比较两个项目的准确度、便利性和用量。未触碰个人数据，也未代签。 |
| 63 | 78 | [BL-resident-runtime-acceptance](../../../specs/backlog/BL-resident-runtime-acceptance.md) · 休眠后处理错过的任务 | 待实测 | 项目空闲休眠与整机睡眠是两种情形。未合盖或更改常驻设置，仍缺睡过真实定时点后菜单栏补做、跳过及退出提示。 |

## 复验入口

- 用 `node scripts/run-tests.mjs` 运行 `tests/characters-creation.e2e.test.ts`、`tests/inbox.e2e.test.ts`、`tests/inbox-plugin.test.ts`、`tests/inbox-native-plugin.test.ts`、`tests/inbox-pages-recovery.e2e.test.ts`。多目录用 `tests/onboarding-journey.e2e.test.ts` 的 ONB-FOLDER-01，另在 macOS 原生窗口实际选择目录。
- 逐项采用涉及 `tests/scene-adoption-step-errors.test.ts`、`tests/blueprint-adoption-service.test.ts`。文稿和评测可分别运行 `tests/pages-templates.e2e.test.ts`、`tests/pages-docx.test.ts` 和 `tests/settings-evaluation.e2e.test.ts`。报名贯通和页面关闭重开按上文的样本与操作核对。

## 本轮回归

- `687c1f1813` 上的定向回归 11 个文件、65 项通过。另用独立测试浏览器实测有无 Pages 时的消息处理、角色确认、手改后的设置撤销、个人模板与评测详情，隔离宿主复验报名与刷新。独立页面资源检查通过，覆盖 107 个路径、6 条路由。
- `pnpm t1` 的构建通过。受影响测试第一次为 212/214 个文件通过，命令在此停止。Inbox 自动判断有一例超过 60 秒，单独运行 `node scripts/run-tests.mjs tests/inbox-automatic-judgments.test.ts` 三项全部通过，约 18 秒。未放宽超时，批跑时超时的原因未确定。
- 置物架的旧测试在压缩脚本中查找固定代码片段。提交 `6ee1bbdb8b` 只调整测试，改验文字中以 .pdf 结尾的链接保持完整、普通文件的扩展名独立显示，以及按回车展开、收起后列表和预览的可见性与焦点。运行 `node scripts/run-tests.mjs tests/shelf-plugin.test.ts tests/shelf-client-boundaries.e2e.test.ts`，25 + 21 项通过。以上为分项补验，未称整次 T1 一遍通过。
- 补跑 `pnpm health:check`、`node scripts/check-spec-coverage.mjs --strict-refs`、`pnpm boundary:check`、`pnpm lint:ci`、`pnpm secrets:check` 及 `pnpm typecheck:tests`，均通过。路线图的 52 项 Python 测试和 20 项本地渲染测试通过。
