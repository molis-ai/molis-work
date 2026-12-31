# BL-post113-local-host-slimming-and-narrow-exports

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-post113-local-host-slimming-and-narrow-exports | 在**第 113 批收口完成后集中优化波**继续推进 `apps/local-host` 瘦身与内部子域归组（现网已收窄至 426 个非测源文件 / 117,873 行、345 个 `src/` 根目录平铺文件；`apps/local-host/src/index.ts` 的 7 处 `export *` 已于 2026-12-26 清零并改为显式窄入口） | 2026-12-06 仓库健康审计（`origin/main` `e9b78216aa`；2026-12-31 复测校准）；`apps/local-host/src/index.ts`、`apps/local-host/package.json` | 明确后续做 | 窄入口收窄已完成，剩余根目录平铺文件按内部子域归组与依赖下沉体量仍大，分批重构推进 | 第 113 批收口完成后（若恢复或新增 `hostEntryWidth` 宽度检查进 CI，改动门禁/CI 需先经用户确认） | 中 | Local Host 架构维护人（执行会话待分配） |

## 现网基线与优化要点（2026-12-31 复测；原 `origin/main` `e9b78216aa`）

- **包体量与目录平铺度（2026-12-31 复测）**：
  - `apps/local-host/src/` 非测试 TS/MTS 源文件已从 964 个（123,210 行）降至 **426 个 / 117,873 行**，根目录平铺文件从 723 个降至 **345 个**。
- **入口导出宽度**：
  - `apps/local-host/src/index.ts` 的 7 处 `export *` 已全部清零（`0` 处），完成显式窄入口与 `./testing` 分离。
- **剩余执行清单**：
  1. **（已完成，2026-12-26）** 总入口已没有 `export *`，只留产品在用的显式具名导出；只有测试、跑分和评测在用的移到 `./testing`（`src/testing.ts`），没人用的不再往外交。
  2. 将剩余 345 个根目录平铺文件归组为清晰的内部子域（HTTP 路由、插件装配、项目生命周期、Home 存储、连接与同步等）并约束内部单向依赖；将本应归属 `horizontal/` 或 `modules/` 的内聚逻辑下沉归位，同步压减直接依赖数（协同 [BL-post113-giant-unit-refactor-and-pr-advisory](BL-post113-giant-unit-refactor-and-pr-advisory.md) 中的 `MolisWorkLocalHost`、`VcsExecutor`、`PartitionPluginHost` 拆分）。
  3. 窄入口成型后，评估建立 `hostEntryWidth` 宽度复查工具或防回潮约束（**改动门禁/CI 需先经用户确认**）。
