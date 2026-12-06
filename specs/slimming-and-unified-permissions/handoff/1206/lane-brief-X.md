# 113 收尾泳道 X：插件大一统、存储、合同与底座（Mode C，单写手）

- 分支：`pnpm worktree:new 113-x --from origin/batch/113-final`，PR 目标 `batch/113-final`，1 个 PR、按步骤分提交。
- 先读：交接 `coordinator-handoff-1206.md` 第三节 X、第十节、第十一节；`1206/handoff-X-1206b.md`；`1206/x-supersedes-plan-1206.md`。

## 输入
- 公共分支头 bd73e8f791；半成品 `x/113-wip-1206`@d864c2ed7b（测试里 version 字段清理约 250 个文件，没编译过）。
- 已定：插件无版本号、唯一 UUID；supersedes 装时同意、只读、求交（方案已批）。

## 独占写目录
- `packages/plugin-runtime/`、`packages/storage/`、`tooling/plugin-cli/`、`horizontal/plugin-studio/`（与 K 分界：K 只碰 studio 的打包按钮页面）。
- **枢纽文件写锁归本泳道**：`packages/contracts/`、`packages/plugin-sdk/`、`apps/local-host/src/{local-host,project-host,web-server,web-request,web-catalog,project-plugins}.ts`、`apps/workbench/src/{document-shell,renderer,immersive-shell,ui-composition,page-assets,shell-page-renderer,builtin-plugins}.ts`、插件登记生成物、`tests/ci-product-subset.txt`、`tests/quarantine.json`、`AGENTS.md`、`skills/*/SKILL.md`。其他泳道需要的枢纽改动由本泳道统一做，先交付这一步，别的泳道栈在上面。
- 对应的测试文件（插件运行时、安装、升级、生命周期、技能、存储、plugin-cli）。

## 交付（按顺序）
0. 用户 12-06：已删功能的 S- 用例「删掉并写明依据」，每条在 PR 正文单列。
1. 并入 wip；清掉测试里的 version 字段与 `producer_plugin_version` 等已删列；收尾本线测试类型错误。
2. S-skill-authoring 两条：拒绝还在就改指现存用例、不在就补测试；SLIM-17 `scopeOf`；Goals「molis-work.db 结构与基线不符」；摸底全量 X 的红。
3. 复核 `plugin-upgrades` SKC-10 被放宽的断言（恢复或给出依据）；`S-package-install-sheet.md` 跟上 B47-K1/K2 删除；已删功能的 S- 用例按用户裁定处理（交接第五节第 4 项）。
4. Goals 进 srcdoc、删 pageClient 等平台私有钩子；supersedes 迁移工具；draftWords＋installation_generation；S 线余项（删 HomePluginHost/ProjectPluginPlatform、Inbox/Goals/Feed/Schedule 迁出 molis-work.db、Artifact 与过程项合表、113-4 ②）；113-5 ② 自带插件进单扩展进程；`r/113-sync-namespace`。

## 验收（≤3）
1. T1 全过（build、affected-tests、health:check 安全不变量清零、secrets）。
2. 第二轮全量里 X 的红（版本夹具、已删列、安装/升级断言）在本 PR 头上不再出现；不放宽任何 C-01..C-12 拒绝断言。
3. 平台代码零插件名硬编码、零版本字段残留、零死代码；所有 S- 变动在 PR 正文单列并指到决定原文。
