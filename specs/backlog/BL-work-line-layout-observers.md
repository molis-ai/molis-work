# BL-work-line-layout-observers

分组：3. 助理、记忆与动态交互

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-work-line-layout-observers | 侧栏拖宽后重算页签分宽；减少动态效果不取消首屏就绪等待 | 第 32 批跟进 PR #2098 的独立只读评审 | 已知缺口 | 代码能定位两处触发缺口；实际浏览器症状尚待定向复现，不能称已修复。 | 无 | 低 | 工作台线 |

2026-12-09 逐项复核，代码基线 `45e1e46db8fc57be5281fb2581cf5ca032e6caaf`。以下为待修复或待决定内容，不代表本次已实现；删除的旧子项见[清理记录](../../docs/backlog-removed.md)。

| 原子项 | 证据与症状 | 修复范围与验收 |
| --- | --- | --- |
| 1 标题栏分宽 | `apps/workbench/src/scripts/client/tab-workspace.ts:336-346` 只观察整栏尺寸和子节点；`side-panel.ts:259` 改 body 的 --side-panel-width，`styles/top-strip.ts:156,159` 据此改变拖动区占宽，整栏尺寸/子节点未变时不能触发分宽。 | 先在拥挤多标签场景拖侧栏确认；观察不受自身写回影响的占宽盒，或在侧栏宽度变化时通知重算。改 tab-workspace.ts，必要时 side-panel.ts，补真实布局用例，保持 VUX-07/VUX-31，无 observer 循环。 |
| 3 减少动态效果 | `styles/top-strip.ts:38` 以 animation-delay:3s 等图标绘制；`packages/design-system/src/styles/craft-finish.ts:1689` 把此延迟强制置零；就绪由 navigation-presentation.ts:134 设置 data-dock-drawn。 | 等待就绪与动效时长分开。改 top-strip.ts、navigation-presentation.ts；模拟慢首屏并启用 reduced-motion，未就绪不提前显示，失败兜底仍会显示，无可见跳动。 |

两项只列可派发缺陷与复现路径，本次没有启动界面。
