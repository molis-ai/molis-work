# 全局设置直达

2026-12-28，一骏确认把截图里的七项都放到设置目录，取消「开发与诊断」。这次调整取代[决定 126 ④](../post-anticorruption-roadmap/reference/decisions.md#decision-126)中压缩目录和归并这几页的要求。原先要先猜到「开发与诊断」才能找到提示词和工作记录，允许目录变长，让每个名字直接可见、可筛选。

| 全局设置分组 | 直接打开的页面 |
| --- | --- |
| 个人 | 工作记录 |
| AI | 提示词、全部能力、判断规则、评测 |
| 本机 | 调用记录、诊断 |

工作台和独立页共用 `apps/workbench/src/platform-settings-registry.ts`。用现有标题和地址登记目录行，点击、筛选或从其他页直达后，选中目标行，保留原有项目范围、查询参数和页内定位。移除中间页及其专用分组、帮助、说明和面包屑，三种语言的排障指引直指诊断。诊断与调用记录仍可互相进入。

全局设置仍有「连接与权限」和「插件」两组，顺序不变。各页业务、权限、存储和本空间设置不变。同步、存储和用量沿用原有父页。原中间页地址不再注册，按已有的未知页面逻辑处理。

清理时一并去掉旧分组的列表生成器、用不到的三语说明和只含一个页面的能力包集合。更新页仍从同一份登记表读取同步和存储，助理页保留今日用量和查看用量的入口。

## 技能与 AI 目录

同日，一骏要求将技能改造与上述七项直达放在同一个 PR。用户看到「置物架」「自动」「内置」时，无法从包名判断自己能做什么。设置按内容直接进入，技能以名称、用途、来源和使用方式呈现。工具和 MCP 分列，角色和提示词复用已有入口。全部能力保留动作查找、版本和调用详情，能进入不同类别。

一骏确认按卡片墙原型开工。技能页没有预选角色、预选技能、常驻详情或装配入口。按一骏后续修正，点击卡片，目录从原位置向左收拢成紧凑列表，右侧显示详情。切换条目只更新详情，关闭回到原卡片，保留筛选、位置和焦点。窄屏为单列阅读，减弱动态时直接切换。关联角色和场景只读。技能正文、提示词用平台 Markdown 阅读器，可看原文。自己的技能直接编辑，其他来源沿用复制后编辑。底层安装来源、目录身份、导入导出和既有定位保留。

输入框可连续 @ 技能，选择后成为可移除的本次引用，继续走已有的明确指定技能路径。角色编辑和场景设置独立多选，保存才生效。场景由助理及当前范围活动插件的 `memory_scene` 提供，`applies_to` 仅供推荐。场景装配由技能设置保存稳定引用，空间可覆盖或恢复全局，写入检查当前范围、权限、并发变化。启动时由宿主按调用方和空间读取，与角色的 `skill_round.assembled` 去重，沿用现有按需读取、已关闭、这次不用技能、授权和预算限制。关联不授予工具权限，不强制整组注入。场景合同没有可持久标识的流程步骤，保留原型步骤为待定项，不用临时任务编号或角色冒充步骤。

## 验收标准

- **SDIR-01** 工作台和独立设置页按上表分组，每个入口只出现一次，目录中去掉「开发与诊断」和「平时用不到」。
- **SDIR-02** 七个地址直接进入目标页，选中对应目录行，保留项目范围，不显示父页面包屑。原中间页内容请求返回 404。
- **SDIR-03** 在工作台可直接点开七项，也能筛选后进入判断规则。诊断与调用记录能互相跳转。全部能力与判断规则有完整的编辑区，窄屏能操作新建判断规则的按钮。

- **SDIR-04** 技能、工具、MCP 按类别直接可达，选中内容可查详情并返回。查找或导入技能后可以定位它。来源和使用方式可辨认。全部能力保留动作及深链接。
- **SDIR-05** 明确选择多个技能应分别显示，允许取消、去重，不能泄漏到后续消息或改变长期设置。角色编辑支持多选与取消。
- **SDIR-06** 技能页初始无选中，点开后目录移到左侧，可连续切换右侧详情。收起保留搜索、页码及键盘焦点。详情可读 Markdown、查看和编辑原文、查看实际关联，角色和场景各自管理选择。窄屏可读可操作。
- **SDIR-07** 场景保存后重新进入仍可见，切换或取消不写入。全局与空间覆盖、移除、继承、并发冲突、不同场景、关闭和角色重复引用在技能目录与回合中得到验证。

## 验证命令

- `pnpm --filter @molis-ai/molis-work-app-workbench run build`
- `node scripts/run-tests.mjs tests/skill-scenes.test.ts tests/skill-directory.e2e.test.ts`，核对装配持久化、作用范围和实际浏览器交互。提交前执行 `pnpm t1`。
- `node scripts/run-tests.mjs tests/plugin-global-settings.test.ts tests/project-settings-stage.test.ts tests/settings-direct-access.test.ts`，核对分组、独立页渲染、当前行、直达地址及原有子页。
- `node scripts/run-tests.mjs --test-name-pattern=settings tests/workbench-frame.e2e.test.ts`，在隔离工作台检查目录点击、范围切换和窄屏可达性。另跑 `tests/settings-storage.e2e.test.ts` 和 `tests/settings-usage.e2e.test.ts`，验证跨页切换及返回。
- `node scripts/run-tests.mjs tests/skill-directory.test.ts tests/assistant-island-script.test.ts tests/assistant-interaction-html.test.ts`，核对来源、类别、作用范围、本次引用、去重和失效菜单。
- `node scripts/run-tests.mjs tests/kit-tools.e2e.test.ts tests/skill-authoring.e2e.test.ts tests/settings-modules.e2e.test.ts`，覆盖三语工具查找、技能编辑和加载失败重试。用 `--test-name-pattern="BL Skills"` 运行 `tests/bl-product-followups.e2e.test.ts`，检查键盘操作和返回焦点。
