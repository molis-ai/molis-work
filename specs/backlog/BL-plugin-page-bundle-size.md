# BL-plugin-page-bundle-size

分组：9. 平台小项与工程流程 / 首屏加载与资源

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-plugin-page-bundle-size | 减小按需加载的插件包总量。保留各包独立运行、外装插件同等能力和现有安全边界，按相同地址集合复测。 | `node scripts/gates/page-assets.mjs --report --json` 和 `tooling/gates/page-asset-budgets.json` | 已知缺口 | 页面移入浏览器后，目标、Feed、Coding 各自带有富文本解析。单包均在 610,000 字节内，全部可选包和配套资源共 3,697,386 字节，参考值 3,500,000。首屏按实际打开的页面取包。 | 无 | 中 | 插件 SDK 与工作台（执行会话待分配） |
