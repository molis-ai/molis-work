标题：113 X：框区去掉每页四个的上限，只挂看得见的

分支 `x/113-x-framed-area-1205`，头 `39a90a82c8`，从 #2627 头 `12720d89fd` 切。

## 做了什么

- `apps/workbench/src/browser/plugin-frame/framed-area.ts`：删 `FRAMED_AREA_LIMIT = 4` 和「满四块就返回 null」；`open()` 总是给出框区。
- 只挂看得见的：插件页面通过现有的位置上报，告诉外壳占位在不在自己的视野里（含插件内的滚动容器；`over-frame.ts` 用 IntersectionObserver）。外壳自己再按插件框、窗口和外层裁剪框算一遍，相交才建 DOM，离开就卸下，回来按当前状态重建。插件报的 `inView` 只是提示，挂不挂由外壳量的位置决定。
- 连接卡、安装单、任务读取权限区和呈现挂载位共用这条路径。调用方里处理「页面框区已满」的分支已删。
- 文档：`docs/platform/UI-PLATFORM.md`、`docs/system/security-invariants/S-task-grants-area.md`、`S-package-install-sheet.md` 里「每页四块」的说法改掉。
- 没改的：真实点按、整块可见、遮挡、移动后的稳定时间、脚本点击、焦点这几道检查。

## 由拒变放

- 同一页面第五块及以后的框区：原来不显示（`open()` 返回 null，页面收到「暂时不能显示」），现在正常显示，屏幕外的不挂载。依据：总规范 §5.9 第 127 条，用户 12-05 Q6「去掉上限，只挂可见」。

## S- 断言改动

- `tests/security-invariants-task-grants-area.e2e.test.ts`，用例「S-task-grants-area TGA-01 TGA-06 TGA-07 TGA-11 TGA-12 TGA-16」，统筹 12-05 裁定 A：
  - 旧：`placed("five")` 等于「refused: 暂时不能显示」；DOM 里 `[data-framed-area]` 恰好 4 块。
  - 新：`placed("five")` 等于 "shown"，DOM 里 5 块都挂上。第六块放在视野外时 DOM 仍是 5 块（看不见的不挂），移进视野变 6 块，移出回到 5 块。
  - 同段伪造消息、坏 id、坏 key 被拒的断言一条没动。
- 同文件 TGA-10、TGA-13 所在用例：只改就绪等待条件（`.hidden` → 节点已卸下、`?.hidden === false`、等控件行挂上再读），断言没动（统筹已看过）。
- 安全登记 `S-task-grants-area.md`、`S-package-install-sheet.md`：「每页最多 4 块 / 每页四块」改为「占位进入可见范围时挂载、离开时卸载」。

## 测试（本机，隔离 Home，本机 Chrome 加独立临时 profile）

- `security-invariants-task-grants-area.e2e`：5 过 0 挂。含新用例「only visible framed areas mount, and scrolling back remounts the first area」，即插件滚动容器里放六块。
- `images-plugin.e2e` 4/4，`connection-need-board.e2e` 1/1，`install-sheet-board.e2e` 1/1，`security-invariants-package-install-sheet.e2e` 4/4，`security-invariants-signed-surface-slots.e2e` 2/2。
- `security-invariants-task-grants-area.test` 1/1，`plugin-frame-browser-diagnostics.test` 17/17。
- 整仓 build、`boundary:check`、`health:check`、测试类型门禁（3505 = 基线）、`secrets:check` 都过。
- 没跑全量。规格里「每页四个」的三处（spec:918、`proactive-assistant/task-grants-platform-area.md`、`assistant-service-connections/spec.md`）按统筹安排由 P1 规格那路改。

🤖 Generated with [Claude Code](https://claude.com/claude-code)
