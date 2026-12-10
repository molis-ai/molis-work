# BL-b47-review-followups

分组：7. 平台与架构 / 已装插件

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-b47-review-followups | 第 47 批全 PR 评审余下的小修（不挡合并）：③ 升级时逐项改可选开关失败只记权限名、丢了错误码（B-3）；④ `plugin-page-install-http.ts` 的 `sheets` 是模块级 Map，同进程多 Home 共用 64 个名额（B-4），按 Home 分开；⑤ 生命周期守卫每次保存前多一次 `get`（C-1）、`state_machines.get@1` 先读全部再筛（C-2）；⑥ 已装宿主若是项目里第一个开平台的，平台不带 Agent 观察者开起来（E-1），只留项目监督器一个开启入口；⑧ `tests/workbench-language.e2e.test.ts` 的「FSS-35 catalog Agent display」在本机 macOS 上本批构建超时（合 main 前后都一样，main af1ada870d 的构建上通过；Linux CI 的全量在本批 9f1a3602a5 上通过）：点开角色后页面照常显示提示词，但用例用 CDP `Fetch.enable` 拦的 `/api/agent-definitions/prompts` 回应没有被拦到，`Fetch.requestPaused` 一次都没来，要查本批哪处让这次请求绕开了页面会话的拦截 | [#2239 评审](https://github.com/molis-ai/molis-work/pull/2239) | 已知缺口 | 不改行为的小修，评审定为不挡合并 | 无 | 低 | 已装插件与安装单的维护人 |

第 47 批独立复核修复（[#2264](https://github.com/molis-ai/molis-work/pull/2264)）已结清 ①（安装单按错误码取 `common.package-install.*` 界面文字，见 `apps/workbench/src/browser/plugin-frame/package-install.ts` 的 `failureCopy`；2026-12-09 复核 main 无需再改）、② 和 ⑦（`RAC-1196` 明确崩溃恢复失败时提示词源为 `disabled` 不可生效）。对应改动和验收见[修复需求书](../archive/batch-47-review-fixes/spec.md)。
