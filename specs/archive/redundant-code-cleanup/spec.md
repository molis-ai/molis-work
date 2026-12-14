> 归档（2026-12-13）：判定为**已实现**。一次性批次或审查修复工作单已完成并合入主干。

# 清理冗余构建和内部代码

在保留现有用户行为、包入口和权限边界的前提下，只清理已经没有消费者的产物和内部声明，统一两处重复规则。目标是本地功能和回归可验证。本项不改 SDK、公开合同、存储、授权规则、依赖或门禁。

## 开工评估（决定 86）

2026-12-12 基于 `origin/main` 的 `0baf79bdb60ee49c27ce84273ed7d5eeb316f213`，tree `b50483d4026a140aef47ce77fc95fc84d5f73660`。核查 19 个开放 PR（含草稿）、近期合入和 114 个本地工作树。

- 按独立功能拆分。Coding 和 Goals 各自只改本插件。内部声明按 Shelf 路径、显示辅助和 Host 类型分开。Shelf 权限判断单独验证与提交。
- 构建和内部清理的 9 个文件没有开放 PR 改动。Goals 三个文件与 #3127 的文案相邻，保留文本与参数。Shelf 搜索与 #3107、#3123 的 UUID 改动重叠，保留身份与路由。按实际差异复核，同一工作树依次交付。
- 无共享新合同，无须 Wave 0。前两组及 Goals 按各个独立小项 Mode S。Shelf 的 C-03 等价提取按 Mode C，单独验证拒绝路径，禁止由拒变放。每项做 T0，整体验证前运行 `pnpm t1`，本地不跑完整 T2。


## 行为与验证

1. **Coding**。只取消 `plugins/native/coding` 里退役测试的 13 份额外分包。保留正式客户端源模块、设置、任务板、计划进度、步骤、回执及方法与提示词产物。清空本树该包的构建输出后前后分别打包，核对包内文件、入口加载、发送、计划、写手、变更和回执。发现仍有消费的文件即保留。
2. **内部残留**。确认没有消费者后移除 Shelf 的 `filePathOf`、`quotePath`，Host 和组件板的 `folderBusyWords`、`renderWorkLineIndexLink`，以及 Host 的 `AuthorizationProjects`、`PersonalCrossSpaceUpdate`、`VcsErrorCode`、`HomeObjectClick`。核对导出声明、含引号文件的预览与比较、占用提示和释放、组件板跳转、跨空间请求。
3. **Goals**。三处历史类型键、两处状态键共用插件内的纯键表与查询函数。各端传入自己的取词函数，浏览器不引入后端代码。让翻译检查器能在表的原文件枚举全部键，页面词条测试同时覆盖共享文件。保留历史正文、首屏和翻页各自的转义及未知值处理，验证中、英、日的相同事件和未知事件。
4. **Shelf**。只复用 `isDirectShelfHuman`，不缓存身份，不改动作与搜索的检查时机。用同一敏感项覆盖本人、Agent、插件、间接来源和撤权。分别核对可见的标题、摘要、正文、文件和拒绝时的副作用。

在隔离 Home 用 `pnpm --filter <包名> run build` 和 `node --import tsx --test tests/<场景>.test.ts` 做定向验证。浏览器场景使用仓库 test-kit 和独立测试浏览器。补查现有 `coding-workbench`、`coding-plan-card`、`shelf-client-boundaries`、`work-line-specimens`、`goal-event-document-history`、`shelf-full-text-reads` 对应行为。

后续批次仍需的实现由原任务在替代验收后处理。D6–D8、权限文案、材料合同、驱动与页面迁移、SDK 仅对照，不纳入本次代码修改。
