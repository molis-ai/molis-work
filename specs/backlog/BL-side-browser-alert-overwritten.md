# BL-side-browser-alert-overwritten

分组：3. 助理、记忆与动态交互

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-side-browser-alert-overwritten | 侧栏浏览器的读屏提示区（`apps/workbench/src/side-panel-browser.ts` 的 `say`）只与上一句比对是否重复：页面还没加载完时，人点「这个网站不再问」，保存被拒、拒绝原因以 `alert` 说出；随后页面加载完，`render` 照例以 `status` 说「已打开《标题》」（第 209 行），把还在显示的拒绝原因连同 `alert` 一起顶掉，读屏和看的人都拿不到原因。同样会顶掉确认卡的 `alert`。修法（统筹定的规则，非用户原话）：礼貌播报不得顶掉还在显示的 `alert`，`alert` 留到下一条 `alert` 或本人的下一个动作；修复 PR 带一条确定性用例：拒绝说出之后页面才加载完，`role` 仍是 `alert`、文字仍是拒绝原因，由 T 线审。`tests/workbench-browser-targets.e2e.test.ts` 的 W2-18-BROWSER-GRANT-01 先等页面加载完再点，是避开这条，不是它不存在。 | 第 113 批 T 线分诊 #2432 全量第 56 片（run 46833226109）的 `'status' !== 'alert'` | 已知缺口 | 刚分诊出；修复派给 B 线 | 无 | 中 | B 线／侧栏浏览器（workbench） |
