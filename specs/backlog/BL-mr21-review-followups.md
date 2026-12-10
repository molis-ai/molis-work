# BL-mr21-review-followups

分组：9. 平台小项与工程流程

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-mr21-review-followups | 场景采用失败存结构化错误；报告重发与设置标题两项待决定 | [三天复核](../archive/main-review-1121/spec.md)（2026-11-21） | 部分实现 | ③有现存错误呈现缺陷；④、⑥涉及不同产品语义，尚未擅自选择。 | 无 | 中 | 待分配 |

2026-12-09 逐项复核，代码基线 `45e1e46db8fc57be5281fb2581cf5ca032e6caaf`。以下为待修复或待决定内容，不代表本次已实现；删除的旧子项见[清理记录](../../docs/backlog-removed.md)。

| 原子项 | 处置 | 当前证据与下一步 |
| --- | --- | --- |
| ③ 场景采用错误 | FIX | `horizontal/blueprints/src/adopt.ts:58,305` 将主人的 error.message 写进 BlueprintStepError；`apps/workbench/src/browser/scene-review-view.ts:193` 直接显示。改 `packages/contracts/src/services/blueprints.ts:144` 的结构化码/词键/参数，并同步生产者、页面和三语文案；无可用词键时给通用提示，原错误留诊断。验收已知/未知 owner 错误、不同语言、采用与撤销失败，刷新后不回到旧语言字符串。不恢复无产生处的 sandbox_unsupported。 |
| ④ 设置页标题 | DECIDE | `apps/workbench/src/styles/project-settings-page.ts:37,142` 为 24px/手机20px，与已接受的 `specs/screen-polish/p5-settings.md:15` 一致；其他设置表用 30px 的 --type-display-size。要保留既定24/20外观并整理同义 token，还是统一改为30px？不能把替换变量假装成无视觉变化。决定后改该样式及必要 token，做视觉对照。 |
| ⑥ 重发核对报告 | DECIDE | `modules/acceptance/src/service.ts:161-206` 每次 report 都追加 check，并重新核查引用；视图取最新，不会重复满足要求。相同内容可能是网络重试，也可能是新的一次复核。要引入明确的请求幂等键（同一键重放一条，不同键仍是新复核），还是保留每次都记一条？若前者，改 acceptance 合同、service/store、宿主入口和生产调用者，验并发重试及键冲突；不按正文相等去重。 |

③可先独立派发；④、⑥等决定，不因此阻塞其他修复。
