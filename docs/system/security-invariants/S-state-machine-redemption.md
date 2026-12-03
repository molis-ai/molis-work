# S-state-machine-redemption

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-state-machine-redemption | 代码交出状态机的插件，交出的每台都必须和 Manifest 的 `state_machines` 逐台一致（编号、版本、状态与家族、起始与终止状态）：代码给了而 Manifest 没写、同一台给两次、或两边不一致，都不启动，报错指到 `machine_id`，同一平台里的其他插件照常启动。代码一台也不交出的不核对、不挡启动，不分代码是谁写的（依据决定 70 状态机按需自愿申报删去「随宿主发布的必须兑现」，第 113 批 X-1a 落地），只留一条工作记录 `home.plugin_start_notice`（只有代码 `plugin.state_machines_undelivered` 与台数，D-07）；非法状态转换照旧由 SDK 拒绝；沙箱里的生成插件没有代码声明，由创作台校验保证 Manifest 和宿主生成结果一致。转换上的触发动作引用不在声明里，不查动作目录。 | `packages/plugin-runtime/src/contribution.ts`（`assertStateMachines`） | `tests/security-invariants-state-machine-registry.test.ts`「a built-in plugin whose code runs other machines than its Manifest declares does not start」「a development plugin is checked when its code gives machines, and starts when it gives none」 | — |
