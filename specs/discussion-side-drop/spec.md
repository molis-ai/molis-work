# 右栏预览选区放入讨论

[整栏切换](../product-experience-polish/spec.md)后，置物架或文件预览与讨论不再同时显示。原来从[置物架](https://github.com/molis-ai/molis-work/actions/runs/52574828691/job/162679161359)和[文件预览](https://github.com/molis-ai/molis-work/actions/runs/52574828691/job/162679161284)拖到讨论输入框的路径断开。沿用[讨论引用](../project-discussion/spec.md)的原文、出处、读权限和不自动发送的约定。

项目成员已打开讨论，又切换到其他右栏工具时，拖动预览里选中的文字，拖放栏提供刚才的讨论。松手前保留来源的可见性和选区，不写入，不切走。松手在讨论目标上才切回原讨论，确认目标与草稿未变、讨论输入区可用，再通过原有的讨论接收逻辑校验来源、去重和引用。取消、目标不可用或内容不可读均不写入。不给整行、文件和图片增加这个入口。讨论在前台时，主区选区仍直接拖到输入框。

CI 用 `node scripts/run-tests.mjs tests/context-carry-shelf.e2e.test.ts tests/discussion-sending.e2e.test.ts tests/context-carry-places.e2e.test.ts` 验证实际指针移动、目标高亮、撤销、不发送、主动发送、重试、来源消失和重新进入。用原有讨论与消息框测试核对权限和草稿归属。本机执行编译、lint 和非浏览器测试。未修改身份、网络协议、存储或输入框语义。
