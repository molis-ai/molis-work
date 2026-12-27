# BL-post113-local-host-slimming-and-narrow-exports

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-post113-local-host-slimming-and-narrow-exports | 在**第 113 批收口完成后集中优化波**推进 `apps/local-host` 瘦身（现网 966 个非测源文件 / 123,474 行、77 项直接依赖、723 个 `src/` 根目录平铺文件），拆掉 `apps/local-host/src/index.ts` 的 7 处 `export *`（1,119 个导出符号）改为显式窄入口，建立内部子域边界并收窄入口导出宽度 | 2026-12-06 仓库健康审计（`origin/main` `e9b78216aa` 复测）；`apps/local-host/src/index.ts`、`apps/local-host/package.json` | 明确后续做 | 第 113 批多条并发线持续改动 `apps/local-host`，此时大规模挪文件与收窄出口极易引发合并冲突；留待第 113 批收口后集中优化波分批重构 | 第 113 批收口完成后（若恢复或新增 `hostEntryWidth` 宽度检查进 CI，改动门禁/CI 需先经用户确认） | 中 | Local Host 架构维护人（执行会话待分配） |

## 现网基线与优化要点（`origin/main` `e9b78216aa`）

- **包体量与目录平铺度**：
  - `apps/local-host` 非测试 TS/MTS 源文件共 **966 个 / 123,474 行**（其中 `apps/local-host/src/` 为 **964 个 / 123,210 行**）。
  - `apps/local-host/src/` 下有 **723 个文件直接平铺在根目录**，仅有 10 个子目录（`assistant` 99、`installer` 36、`agent-definitions` 24、`computer` 21、`browser` 16、`extension-host` 15、`memory` 15、`contextual` 9、`drafting` 4、`judgment-rules-http` 2）。
  - `apps/local-host/package.json` 含 **77** 项直接依赖（其中 **66** 项为仓内 workspace 包）。
- **入口导出宽度（按原 `host-entry-exports.mjs` `measureHostEntryWidth` 同口径实测）**：
  - `apps/local-host/src/index.ts` 共 **524 行 / 422 条 `export` 语句**，含 **7 处 `export *`**（`./local-host.js`、`./web-locale.js`、`./project-catalog.js`、`./onboarding.js`、`./web-project-settings.js`、`./web-project-presentation.js`、`./project-host.js`）。
  - TypeScript 解析出的可导入符号总数高达 **1,119 个**（`1119 names, 0 namespaces`，其中 1,087 个值／别名符号）。注：`scripts/gates/host-entry-exports.mjs` 已在 `113-2`（`#2667`）退役，当前无自动宽度守卫。
- **第 113 批收口完成后集中优化波执行清单**：
  1. **（已完成，2026-12-26）** 总入口已没有 `export *`，只留产品在用的 47 个名字；只有测试、跑分和评测在用的移到 `./testing`（`src/testing.ts`），没人用的不再往外交。原文：逐个替换 `apps/local-host/src/index.ts` 的 7 处 `export *`，按调用方需求改为显式具名导出与分角色窄入口（如宿主启动、HTTP 路由、测试支撑分离），将根入口导出符号大幅压低。
  2. 将 723 个根目录平铺文件归组为清晰的内部子域（HTTP 路由、插件装配、项目生命周期、Home 存储、连接与同步等）并约束内部单向依赖；将本应归属 `horizontal/` 或 `modules/` 的内聚逻辑下沉归位，同步压减直接依赖数（协同 [BL-post113-giant-unit-refactor-and-pr-advisory](BL-post113-giant-unit-refactor-and-pr-advisory.md) 中的 `MolisWorkLocalHost`、`VcsExecutor`、`PartitionPluginHost` 拆分）。
  3. 窄入口成型后，评估建立 `hostEntryWidth` 宽度复查工具或防回潮约束（**改动门禁/CI 需先经用户确认**）。
