# BL-platform-live-announcer

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-platform-live-announcer | 平台没有统一的读屏播报原语，各面各写 live region：侧栏浏览器的 `say`（`apps/workbench/src/side-panel-browser.ts`）、`materials-reader-client.ts`、`side-panel-computer.ts`、`scripts/context-onboarding.ts` 各有一份 `say`，`packages/design-system/src/browser/copy-feedback.ts` 有 `announce`，外观页有 `announceAppearance`，工作台里还有二十来个自带 `role="alert"` 的面板。凡在 `status` 与 `alert` 之间切角色的写法，都可能像侧栏浏览器那样让礼貌播报顶掉还在显示的 `alert`（侧栏浏览器已在 #2470 单独修过）。做法：`packages/design-system` 出一个平台播报原语（`status`、`alert` 两个区，同一条保持规则：`alert` 留到下一条 `alert` 或本人的下一次点按、按键，期间的礼貌播报直接丢、不排队），各面板改调它，侧栏浏览器届时并入、删掉自己的 `say`。 | 第 113 批方向审阅对 #2470 的意见（统筹转达，2026-12-02） | 明确后续做 | 第 113 批只修了侧栏浏览器这一处；收口要动 design-system 与各面板，不在小修 PR 里做 | 无 | 中 | U 线／design-system |
