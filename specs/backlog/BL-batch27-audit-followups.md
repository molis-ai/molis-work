# BL-batch27-audit-followups

分组：9. 平台小项与工程流程

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-batch27-audit-followups | 助理步骤行隐藏无法翻译的能力编号与审批效果编号 | 第 27 批合后审计（2026-11-12），见 `27.md` 收尾检查与本次审计修复 | 已知缺口 | 两条当前生产路径仍把内部编号当作对人展示的目标；只记录修复，未实现。 | 无 | 中 | 27 统筹（工程证据）；Full/C/本人验收另见 BL-batch27-acceptance |

2026-12-09 逐项复核，代码基线 `45e1e46db8fc57be5281fb2581cf5ca032e6caaf`。以下为待修复或待决定内容，不代表本次已实现；删除的旧子项见[清理记录](../../docs/backlog-removed.md)。

| 子项 | 现状与证据 | 预期与修复范围 |
| --- | --- | --- |
| ③a 能力标题缺失 | `apps/local-host/src/assistant/assistant-present.ts:207-208` 查不到标题时返回原 target；`apps/workbench/src/scripts/client/assistant-process.ts:72` 接在动词后。卸载/撤权或目录尚未更新时会显示 capability id。 | 主行只说通用动作，编号留在技术详情。改上述呈现与消费文件，补缺标题路径的实际输出测试。 |
| ③b 审批镜像失败 | `horizontal/agent-host/src/adapters/prologue-run-store.ts:389-394` 把 effectRef.id 当 target，并把 error.message 拼进 summary。 | 主行给稳定的人话失败提示，原始错误和编号保留在诊断；补 mirrorPending 拒绝路径。与③a共同核对主行/详情分离。 |

验收：已知标题照常显示；缺标题、审批镜像失败不在主行暴露内部编号或原始技术错误；诊断仍可定位。
