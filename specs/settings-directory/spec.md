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

## 验收标准

- **SDIR-01** 工作台和独立设置页按上表分组，每个入口只出现一次，目录中去掉「开发与诊断」和「平时用不到」。
- **SDIR-02** 七个地址直接进入目标页，选中对应目录行，保留项目范围，不显示父页面包屑。原中间页内容请求返回 404。
- **SDIR-03** 在工作台可直接点开七项，也能筛选后进入判断规则。诊断与调用记录能互相跳转。全部能力与判断规则有完整的编辑区，窄屏能操作新建判断规则的按钮。

## 验证命令

- `pnpm --filter @molis-ai/molis-work-app-workbench run build`
- `node scripts/run-tests.mjs tests/plugin-global-settings.test.ts tests/project-settings-stage.test.ts tests/settings-direct-access.test.ts`，核对分组、独立页渲染、当前行、直达地址及原有子页。
- `node scripts/run-tests.mjs --test-name-pattern=settings tests/workbench-frame.e2e.test.ts`，在隔离工作台检查目录点击、范围切换和窄屏可达性。另跑 `tests/settings-storage.e2e.test.ts` 和 `tests/settings-usage.e2e.test.ts`，验证跨页切换及返回。
