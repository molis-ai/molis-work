# 113 收尾泳道 B2：业务插件、工作台界面与首页（Mode P，泳道内可派并发写手子代理）

- 分支：`pnpm worktree:new 113-b2 --from origin/batch/113-final`，PR 目标 `batch/113-final`，1 个 PR、按步骤分提交；子代理按插件目录分工，只跑 T0。
- 先读：交接第三节 B2、第十节、第十一节；`1206/handoff-B2-1206b.md`；`1206/pl-{ai,content,git}-1205-codex-report.md`；`1206/l2-backlog-1205.md`；`1206/handoff-A-1206.md` §3；`1206/handoff-U-1206.md`；首页方案 https://claude.ai/artifact/4hrcWnVrkyVKiFLNJyQs13 ；权限样稿 https://claude.ai/artifact/Pyb4ELrJXc5Lurc5M33kFi 。

## 输入
- 首页第一刀前半已在公共分支（`surfaces.home-layout.*@1`，e3066765b5）。
- 没合入的插件刷新与分页：`b/113-pl-ai-1205`（Cognia、灵光、Risk）、`b/113-pl-content-1205`（Dataset、Form、Pages、PPT、Workflows，Pages/PPT/Form 与已并入的 refresh-5 重叠）、`b/113-pl-git-1205`（Git、Diff）。都没编译过。

## 独占写目录
- `plugins/native/*`（每个插件目录一个子代理）、`horizontal/home/`、`horizontal/surfaces/`、`apps/workbench/src/` 里除枢纽文件外的页面与组件。
- 枢纽文件（见第十一节）的改动交给 X 泳道。

## 交付（按顺序）
0. 用户 12-06：Schedule 不提供归档，只能删除、不可恢复——删掉归档与恢复及相关测试词条；新装插件的首页块「排到最后并显示」。
1. 三条 pl 分支对照已并入的改动取缺口并进来；平台上限按 l2-backlog 改游标分页，单列「由拒变放」。
2. 摸底与第二轮全量 B2 的红（Goals、插件、首页与呈现位、工作台 e2e、Sync Worker PCSYNC 若与首页排法同步相关）；plugin-callers PW-6 按游标分页改断言。
3. 首页第一刀后半（按条纠正并进排法、删 home_order）；C14 PPT 上限、Todo 标题截断改由插件定并明示「还有 N」。
4. 首页第二刀（自定义网页块、删 `horizontal/home`）；12 类资产剩余组；U 线余项；设置三层、权限与放行单页（P3a 已落）、四处样稿；BLIND-25 先出样子给用户看。第三刀等 S05。

## 验收（≤3）
1. T1 全过；新测试用 `createIsolatedPluginHarness`，改到的插件顺手把整机重测迁到隔离夹具。
2. 平台不替插件定条数、不静默截断；插件刷新只走统一 `refresh` 与精准 `invalidate`。
3. 首页「调整」等新界面有黄金 e2e 与截图，三语词条齐全。
