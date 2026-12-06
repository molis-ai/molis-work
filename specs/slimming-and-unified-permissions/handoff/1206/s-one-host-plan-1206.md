# S 线 12-06 开工：唯一 PartitionPluginHost 与存储收敛（S 写）

分支 `s/113-s-one-partition-host`（工作树 admiring-mendeleev-38c463，从 origin/main `ea48f96147` 开）。

## 统筹派的块（12-06）
- ① 删 HomePluginHost、ProjectPluginPlatform、databases.project、plugin_overview_rows，只留 PartitionPluginHost。
- ② Goals 等老插件迁库收尾（还挂 `databases.project` 的：feed、goals、schedule、inbox）。
- ③ Home 存储收敛后续几组（如 D2-01 Artifact 与过程项合表）。
- 追加（用户补充，统筹转）：113-4 ② plugin-install 产物与 personal-space 存储收敛，排在前三块之后，能并进 ③ 就并。
- 113-5 ②（自带插件进单扩展进程，`s-native-ext-plan.md`）排在 #2656 合入之后，分支 `s/113-s-native-ext` 留着。

## 依赖
- 删 `databases.project` / `plugin_overview_rows` 前，四个插件必须先迁到 `databases.partition`。
- 所以实际顺序：宿主合一（HomePluginHost、每项目平台）→ 四插件迁库 → 删 `databases.project` 等与主库组实例 → ③ 与追加项。

## 进度
- 12-06：开分支、梳理中。

## 梳理结果（12-06）
- HomePluginHost 现在只跑置物架一个（`HOSTED_SURFACES` 里只有 `shelfSurface` 带 `runtime`）；它的执行器、Home 安装记录读法、`databases.home`（树里没人声明）、Home 页面/路由/阶段渲染一整套只为置物架存在。安装表本身 PartitionPluginHost 也用，留着。
- 「每项目平台」= 分区主库组实例 `PARTITION_MAIN_GROUP`：一个 PluginPlatform 跑 feed/goals/inbox/schedule（主库表）、git/diff（无库）、测试夹具、无分区库的安装包；installed-plugin-host 的 `projectPlatform` 是它的门面。
- `databases.project` 的平台侧：attention 旧 join、contextLedger、scheduler.join、notifications、artifacts.join、overview（`plugin_overview_rows`）、journal、approvalRules/History（只 Goals）都在插件事务里写主库。

## PR 切法（每个都绿、零死代码）
1. 置物架改纯平台挂载（像创作台一样由宿主直接登记动作、`/api/platform/shelf/*` 路由与阶段），删 HomePluginHost、Home 执行器与 Home 页面/路由那套、`databases.home`、`HostSurfaceRegistration.runtime`（约 45 源文件 + 50 测试）。
2. contextLedger、scheduler、notifications、journal、approvals 的自有库形态（S 线，12-04 排法）。
3–6. Inbox → Goals → Feed → Schedule 逐个迁库（照 Risk #2593 的样子）；最后一个用到旧 join 的删那条 join，最后一个 Feed/Schedule 删 `plugin_overview_rows` 与 `services.overview`。
7. 删 `databases.project`、`plugin_project_databases` 账本、`PluginProjectDatabase` 合同；主库组实例拆成各自实例（git/diff/夹具/无库安装包），删 `startGroupInstance`、`openHomelessPartition`、`currentProjectPlatform` 等。可能拆两刀。
8. ③ D2-01 Artifact + 过程项合表（与 A 线只存引用的顺序要对）；113-4 ② plugin-install 产物与 personal-space 收敛并进或紧随。
合计约 9–10 个 PR。

## 重叠
- #2654（Goals、总览服务、S-49）、#2670（Feed、Inbox）、#2664（Schedule）与 3–6 高重叠，等它们合入后再动对应插件。
- 草稿 #2641（attention-reader、总览、分区宿主）与 #2681（升级段、home-plugin-http）在 1、7 之前要先落或对齐。
- #2663 碰 project-host.ts，低。

## 交付方式改了（统筹 12-06，用户原话「没有公共PR你来组织一起改吗？不能开发完一起测吗？」）
- 不开 PR。全部提交到公共分支 `batch/113-final`（从 main 75de933038 起）：推前 `git fetch origin && git merge origin/batch/113-final`，再 `git push origin HEAD:batch/113-final`；只 merge，不 rebase、不强推。
- 本机只跑相关测试与健康检查；全量与安全评审最后统筹统一做。每推一段回统筹一句。
