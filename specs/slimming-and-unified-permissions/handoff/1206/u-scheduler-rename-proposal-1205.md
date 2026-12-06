# 平台定时权限改名提案（U 线，12-05）

## 结论
把平台定时服务的权限 `schedule:read` / `schedule:write` 全仓改名为 `scheduler:read` / `scheduler:write`。

## 为什么是这个名
- 与它守的服务同名：Host 服务叫 `services.scheduler`（apps/local-host/src/plugin-scheduler-service.ts），观测名也是 `scheduler`。
- 不再撞插件名：G1 门禁按 `schedule[.:_]` 数插件名，`scheduler:` 不命中；平台源码里不再出现插件名 `schedule`。
- 不另起说法，三语文案只改键。

## 范围（推荐：一次全改，行为完全不变）
29 个文件、66 处（12-05 在 origin/main 2be4eeea56 上数）：
- 平台：apps/local-host/src/plugin-service-permissions.ts（两个常量）
- feed 插件：permissions.ts、runtime-wake.ts、locales（`*.permission.schedule-read/write.reason`）
- schedule 插件：actions.ts、background-actions.ts、manifest.ts、search.ts、README.md、locales
- 文档：docs/platform/PLUGIN-DEVELOPMENT.md:142、specs 18.md、risk-plugin spec
- 约 11 个测试文件
- X 线 #2627：apps/workbench/src/permission-words.ts 的 kind 键 `schedule` → `scheduler`，其测试里的 `schedule:read/write` 同步改。

## 不推荐的做法
拆成两套权限（Host 服务用 `scheduler:*`，schedule 插件自己的动作继续用 `schedule:*` 并另外申报 `scheduler:*`）：改了语义还多了权限，违背「零特例、少权限税」。

## 需要统筹定的
1. 用不用这个名。
2. 在哪做：涉及 B 组插件（feed、schedule），建议单开一个小 PR，不放进 #2623（#2623 撤回豁免后 G1 已绿，不依赖改名）。
3. #2627 合入顺序：先合者改，后合者跟。
