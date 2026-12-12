# Home 外观

Local Host 为每个 Home 装配一个外观服务。外观的读取与设值走 `system.appearance` 的两个 Home 动作（`appearance.selection.get`、`appearance.selection.apply`）。服务按 Design System 的资源登记读取内置版本，通过 Plugin SDK 校验并生成有效投影。

## 开发要求

- 负责：Home 的外观选择（`home.db` 的 `appearance_selection` 一行），以及没有页面的工作所读的最近使用语言。
- 不负责：工作台绘制、页面语言、设备主题与密度、网络字体和模型。
- 公开入口：`@molis-ai/molis-work-service-appearance`。动作合同在 `@molis-ai/molis-work-contracts/platform/ui`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-design-system`、`@molis-ai/molis-work-plugin-sdk`、`@molis-ai/molis-work-storage`、`@molis-ai/molis-work-sync-journal`。
- 不变量：
  - 设值幂等、最后写入为准，没有修订号、回执或撤销账本（113 ⑩）；撤销就是再设一次原值。`selection_json` 与个人空间同步日志 `sync_json` 在同一事务里替换。
  - 写入在事务内、读到当前行之后再核对取消、撤权与 Home 是否仍开着，被取消或撤权的调用零写入（C-09）。
  - 读不出的值按基线显示并报 `appearance.state_unreadable`，不改写；下一次写入即覆盖修复。定义不可用的选择回退基线并报问题，库里的选择不动。
  - `config/ui-locale.json` 只记本人最后使用的语言。入口提供可用语言及默认值，并决定何时更新记录。
- 改动后必跑：`node scripts/run-tests.mjs tests/appearance-owner.test.ts`。
- 相关手册：[第 16 批 B/C 运行接入合同](../../specs/font-and-skin-system/bc-runtime-contract.md)。
