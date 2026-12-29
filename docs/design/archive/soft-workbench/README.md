# Molis Work 高保真交互原型

> **参考原型，不是生产规范。** 2026-09-28 起生产界面已按本原型正式升级，规范见根目录 [DESIGN.md](../../../../DESIGN.md)，迁移记录见 [specs/archive/soft-workbench-rollout](../../../../specs/archive/soft-workbench-rollout/spec.md)。本目录的数据、截图和本地脚本仅作对照，不要当产品图使用。

本轮验证项目首页、目标、信息流和视频参考的新手引导。保留 Molis Work 的底部统一菜单和对话栏；插件自己的目录属于内容区。原型本身没有改动生产 UI。

从仓库根目录启动：

```sh
node docs/design/soft-workbench/server.mjs
```

- 首页：http://127.0.0.1:4338/#home
- 目标：http://127.0.0.1:4338/#goals
- 信息流：http://127.0.0.1:4338/#feed
- 新手引导：http://127.0.0.1:4338/#onboarding

建议先在首页查看字重、内容层次和底栏；切换目标并记录一条进展，进入信息流保存一篇资料；最后从左下角菜单打开新手引导，体验选项联动和转场。引导提供“播放演示”和“重新体验”。

数据和文章为原型示例。记事、进展、收藏、统一对话草稿、示例对话和引导偏好仅保存到当前浏览器的独立 localStorage。右下角“项目与外观偏好”可重置示例内容。AI 回复是明确标注的本地脚本演示；不调用模型、连接 Runtime、申请通知权限或写入真实项目。

采用 macOS 系统字体 / 苹方，Inter 后备；视频的确切字体名称尚未确认。动效提供按压、选项反馈、浮层进出、密度预览和引导转场，尊重减少动态效果设置。

需求：`specs/archive/soft-workbench-ui/spec.md`。验证结果见同目录 `verification.md`。

<!-- 从设计索引保留的说明与决策；后续只在本目录维护。 -->

用户认可的 Soft Workbench 高保真原型（首页、目标、信息流、新手引导）

当前视觉语言的**参考原型**；已按 [specs/archive/soft-workbench-rollout](../../../../specs/archive/soft-workbench-rollout/spec.md) 落到生产。原型里的数据、AI 回复和 localStorage 都是演示
