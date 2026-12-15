# BL-b47-review-followups

分组：7. 平台与架构 / 已装插件

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-b47-review-followups | 第 47 批全 PR 评审余下的小修（不挡合并）：⑥ 已装宿主若是项目里第一个开平台的，平台不带 Agent 观察者开起来（E-1），只留项目监督器一个开启入口；⑧ `tests/workbench-language.e2e.test.ts` 的「FSS-35 catalog Agent display」在本机 macOS 上本批构建超时（合 main 前后都一样，main af1ada870d 的构建上通过；Linux CI 的全量在本批 9f1a3602a5 上通过）：点开角色后页面照常显示提示词，但用例用 CDP `Fetch.enable` 拦的 `/api/agent-definitions/prompts` 回应没有被拦到，`Fetch.requestPaused` 一次都没来，要查本批哪处让这次请求绕开了页面会话的拦截 | [#2239 评审](https://github.com/molis-ai/molis-work/pull/2239) | 已知缺口 | ③、④、⑤已核对，⑥、⑧仍待处理 | 无 | 低 | 已装插件与安装单的维护人 |

第 47 批独立复核修复（[#2264](https://github.com/molis-ai/molis-work/pull/2264)）已结清 ①（安装单按错误码取 `common.package-install.*` 界面文字，见 `apps/workbench/src/browser/plugin-frame/package-install.ts` 的 `failureCopy`；2026-12-09 复核 main 无需再改）、② 和 ⑦（`RAC-1196` 明确崩溃恢复失败时提示词源为 `disabled` 不可生效）。对应改动和验收见[修复需求书](../archive/batch-47-review-fixes/spec.md)。

2026-12-13 [本分支核账](../archive/bl-next-1213/spec.md)，其余编号沿用原处置。

| 子项 | 处置 | 依据 |
| --- | --- | --- |
| ③ 升级错误码（B-3） | 已解决，沿用主线 | 第 113 批改为安装即同意，升级逐项改可选权限的路径已退役。现行安装流程通过 `hostLog.warn` 记录错误码。 |
| ④ 安装预览单（B-4） | 本分支已修复 | 预览按 Home 隔离，各自保留 64 个名额。另一 Home 的新预览不会挤掉本人的待确认单。 |
| ⑤ 生命周期与状态机（C-1、C-2） | 本分支已修复 | 持有前态时直接核对转换并保存。按状态机编号读单个安装声明，保留清单不可用与卸载语义。 |
