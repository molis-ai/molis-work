# 整页例外清单

状态：现行规范（2026-10-21，从 [artifact-positioning §4](../archive/artifact-positioning/spec.md#4-例外清单已定) 原样拆出，规则未改）。`AGENTS.md` 与 `tests/shell-page-gate.test.ts` 引用本文件；改例外先改这里，再改门禁。

验收编号：不适用（现行规范；例外表由 `tests/shell-page-gate.test.ts` 的 `EXCEPTIONS` 逐条执行，不另设编号）。

只有下面这些可以返回完整 HTML 或在新标签页打开，其余一律并进工作台或删除；门禁按这张表放行。

| 例外 | 路由或入口 | 理由 | 负责人 | 重看条件 |
| --- | --- | --- | --- | --- |
| 进入页 | `/`（项目选择）、`/onboarding`；还没有任何项目时的 `/settings/*`；升级维护态下宿主对页面请求给的开场页 | 打开任何项目之前的宿主进入页，与工作台共用底栏与组件；不是插件。没有项目就没有工作台，此时全局设置仍是整页（用户 2026-10-02 定）。升级维护态时工作台还起不来，只给开场页（第 25 批，用户 2026-11-12 定） | 宿主进入页、全局设置 | 项目外也能挂载工作台时复查这些路由。 |
| 开发规格板 | `/__ui/catalog`、`/__ui/catalog/bar`、`/__ui/catalog/conditions`、`/__ui/catalog/assistant`、`/__ui/catalog/navigation` | 只给开发者 | 工作台 | 组件板改为内嵌或取消开发入口时复查。后四个是组件板里 iframe 装的标本页，不单独打开。 |
| 宿主排版的侧栏文档 | `/projects/<id>/side/<插件>/<视图>` | 用户在任务里列为例外 | 宿主工作台 | 侧栏改为挂载插件贡献时复查服务端文档入口。 |
| 导出、打印与下载 | 问卷填写页导出、Pages 与 Jelly 导出、PPT 打印、Cognia 素材下载、成果导出 | 给别人用或存到本机的文件 | 各导出动作的提供方 | 新增导出目标、取消文件交付或改在工作台预览时复查。 |
| 沙箱框里的文档 | 试用预览（含创作台 `/studio-sandbox/<build_uuid>` 独立隔离预览与 opaque `srcdoc` 文档）、已安装的生成插件 | 生成代码要隔离；预览框不带品牌、返回链接或自带导航，动作仅经隔离通道路由 | Plugin Runtime、Plugin Studio 与工作台 | 预览隔离方式或生成插件的挂载协议变化时复查。 |
| 外部连接回跳关闭页 | 外部服务 OAuth 回调无返回页时的极简结果页 | 外部登录窗口或系统浏览器完成授权后只报状态并 `window.close()`，strict CSP 且不泄漏回调参数（`S-return-trip-delivery`） | Local Host 外部连接 | 外部登录改为非整页回跳协议时复查。 |
| 协作服务 | `/continuity`、`/im`（独立部署的 `server/`） | 给其他设备与成员用 | 协作服务 | 服务并入本机工作台或停止独立部署时复查。 |
| 外部链接 | 外部网站 | 侧栏浏览器或新标签页 | 打开链接的工作台入口 | 站外链接改由宿主接管、或目标改为站内内容时复查。 |


> [!IMPORTANT]
> **2026-11-22 架构校准（[决定 66](../post-anticorruption-roadmap/reference/decisions.md#decision-66)：[特殊逻辑平民化](../plugin-specials-demotion/spec.md) + [统一工作分区](../unified-partition-plugins/spec.md)）**：按[决定 66](../post-anticorruption-roadmap/reference/decisions.md#decision-66)（M15）：纯平台内置表面——`system.shelf`（`modules/shelf`）、`horizontal/plugin-studio`（创作台，`#2239`）、`system.artifacts`、`system.characters`（`/api/platform/characters`）、`system.sessions`——在 `44B` 统一经 `HostSurfaceRegistration` 登记与渲染，不再各自硬编码路由或以插件壳形态存在于 `plugins/native/`。

## 变更规则

- 新增、删除或修改一处例外，要同时改本表与 `tests/shell-page-gate.test.ts` 的 `EXCEPTIONS`；两处不一致算门禁失败。
- 例外只描述「可以整页打开」这件事，不改变页面归属、插件边界或授权规则。
