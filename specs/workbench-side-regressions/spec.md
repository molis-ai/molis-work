# 工作台右栏打开时的事项正文与预览

[整叠联验](https://github.com/molis-ai/molis-work/actions/runs/52574828691/job/162679161284)中，1800px 窗口打开右栏后，事项列表和事项详情的正文从 560–1240px 移到 436–1116px。工作台已经给工具留出一栏，事项页又为资料预览预留了一栏。沿用[单列页面的中线与整栏切换](../product-experience-polish/spec.md)的决定。

有工具占用右栏时，事项页不再预留第二栏。单击资料沿用窄窗已有的弹层，关闭后回到原事项，工具保持打开。此时悬停不弹出第二栏，开始事项也不自动弹窗。没有工具占用右栏时，沿用原有的宽度、悬停、固定和窄窗逻辑。调整窗口或切换工具后，已固定的预览随可用位置切换。收起工具时，等工作台实际释放右侧空间再恢复预留，动画中正文也要对齐输入框。点预览里的资料或消息前往另一处时收起预览，能直接操作到达的目标。展开文件夹时继续留在预览里。文件授权、读取失败、撤销和关联写入不变。

本机编译并运行 lint。CI 用 `node scripts/run-tests.mjs tests/workbench-columns.e2e.test.ts tests/matters-contents.e2e.test.ts tests/matters-relations.e2e.test.ts tests/matters-page.e2e.test.ts` 验证目录和工具的四种组合、手动调宽、逐帧对齐、从预览进入讨论并聚焦输入框、弹层开合及原有资料操作。保留正文边界的 1px 误差和所有原有断言。
