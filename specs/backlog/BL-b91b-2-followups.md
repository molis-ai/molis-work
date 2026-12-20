# BL-b91b-2-followups

分组：5. 插件

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-b91b-2-followups | 第 91B-2 批九个插件打磨后留下的平台缺口与小遗留，见下表（11 项） | [第 91B-2 批收尾检查](../post-anticorruption-roadmap/reference/batches/91b.md#batch-91b-item-2-closeout) | 部分实现 | 多数要平台改动，不在单插件 PR 的范围；第 3、9 项本人已定（2026-12-18），已做；第 10、11 项为 Schedule `#3410` 推给 `125-4b` 的体验余项 | 见下表 | 中 | 平台线、插件线 |

| # | 事项 | 现状 | 归谁 |
| --- | --- | --- | --- |
| 1 | **单独标签里的返回与 Enter**：平台不告诉插件它在单独标签里。Goals 在单独标签点「‹ Goals」会切到 Goals 页，原标签留着；Todo、Risk 在单独标签用 Enter 打开另一条时，会在原标签里打开（鼠标点击已由外壳接住另开） | 插件侧已尽量处理 | 平台线 |
| 2 | **嵌入格的卡片**：Work Brief 里嵌的 Risk 卡、Inbox 详情里的原消息卡被截高，卡顶还露出放置格的说明文字（「按这里声明能放的形态和数量显示」） | 未动 | 平台线 |
| 3 | **进行中的环要不要转**：原描述有误。实际是 Goals 页「进行中」与 Risk「处置中」用静止的 `doing`，只有 Goals 正在执行和全局目录里的进行中目标用会转的 `running`，两处不一致。本人 2026-12-18 定：都改成转 | 已做：Goals「进行中」（页面、看板列头、卡片）和 Risk「处置中」（列表分组头、记录页、卡片）改用 `running`；本人 2026-12-19 又定其他插件也转，Todo「进行中」、Inbox「处理中」、Workflows（运行中的流程、运行进度、当前一站）、Form「收集中」、Coding 进行中的任务都改用 `running`（Pages 只有文字，没有环）。平台的静止 `doing` 留给平台自己的界面（归档规格 RING-01「running 运动、doing 静止」） | 已定 |
| 4 | **插件菜单打不开平台帮助**：Inbox 想把「帮助」收进「···」，插件没有受支持的接口从自己的菜单打开平台帮助，只能留 `data-help-slot` | 帮助留在页头 | 平台线 |
| 5 | **Inbox「处理中」撤销后回到「待处理」**：平台状态表只允许从已处理回到待处理 | 照旧 | 平台线 |
| 6 | **Feed「定时开着但关掉」的计划**，在频率下拉里显示为「手动拉取」 | 照旧 | 插件线 |
| 7 | **Workflows 编辑器不在 1152px 轴上**，390px 宽时标题被挤 | 照旧 | 插件线（可随 124-3） |
| 8 | **残留**：`apps/workbench/src/styles/base.ts` 的 `.trash-*` 样式在 Goals 回收站改整页列表后已无人用；`docs/design/kit/` 的生成样式（`kit.css`、`settings.css`）落后源码数千行，未重新生成 | 未删 | 91B-4 |
| 9 | **卡片上的状态词与插件页不一致**：原描述有误。处理过的 Inbox 事项不出卡片；真正的差异是卡片把 Inbox「待处理」画成平台「等待中」、「处理中」画成「进行中」，Risk「已接受」画成「已暂停」。嵌入格里按完「标记已处理」后底部的「已完成」是平台对任何动作的通用回执，不是状态词。本人 2026-12-18 定：卡片用插件自己的词，回执保持通用「已完成」 | 已做：展示声明 `status.map.<state>.label`（插件自己的文字键），四种形态和文本形态都显示，环与提醒色调不变；Inbox、Risk 已声明。Goals、Work Brief、Feed、Coding 的词与平台词一致或另有出处，暂不声明 | 已定 |
| 10 | **Schedule 缺模型引导未接 `host.returns.go`**：[`specs/product-experience-polish/spec.md`](../product-experience-polish/spec.md)（`91B-2`）要求 Schedule 缺模型提示接 `host.returns.go` 返回流，但 `plugins/native/schedule/src/browser/workbench.ts`（第 78 行）仍用裸 `href: "/settings/models"` 链接 | PR `#3410` 延期至 `125-4b`，待落地 | 插件线（`125-4b`） |
| 11 | **Schedule 提醒详情仍暴露 `capability_id` / `object_ref` 技术黑话**：[`specs/product-experience-polish/spec.md`](../product-experience-polish/spec.md)（`91B-2`）要求去掉 `capability_id` 与 `object_ref` 技术术语，但 `plugins/native/schedule/src/browser/workbench.ts`（第 188–189 行）仍直接展示裸 `job.capability_id` 与 `job.object_ref` | PR `#3410` 延期至 `125-4b`，待落地 | 插件线（`125-4b`） |
