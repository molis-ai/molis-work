# BL-git-covered-prepare-result

分组：5. 插件

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-git-covered-prepare-result | 人在 Git 页点了「提交」（或别的要 Host 审批的操作），Host 还没回答，页面就被遮住了（比如打开项目设置）。Host 的回答在页面被遮住时到达，`plugins/native/git/src/browser/source.ts` 的 `prepare` 走到 `if (!stillShowing()) return;`，不调 `selectResult`，所以这次操作的结果区（标题、「待审批」说明）不打开。人回到 Git 页后，审批卡仍在 Host 槽里（列表刷新时 `showReviews` 会再画出来），也能照常批准；但结果区是关着的，看不出这张卡对应哪一次提交。页面一直可见时，同一操作会打开结果区并显示「待审批」。复现：Git 页点「提交」，在 Host 回答前打开项目设置，等回答到达后关掉设置，`[data-git-results]` 仍是 hidden。确定性复现：在 `tests/plugin-page-reviews.e2e.test.ts` 里把提交的 `/operations` 请求扣住 3 秒，同时点一下刷新，再照用例遮住、回来。两种做法：(a) 维持现状——被遮住即放弃显示，靠 Host 槽承接；(b) 回来时若 `lastPrepared` 的审批仍在待定，就重新打开它的结果区（`whenVisible` 里补开），并在用例里加这条。第 113 批统筹 12-02 暂定 (a)（不是用户原话，可改）：`stillShowing` 的注释与 `clearResultSelection` 的约定是「隐藏或换工作区就结束显示所有权，不结束已受理的操作」，审批本身不丢。 | 第 113 批 T 线分诊 #2429 合并队列 run 46848238410 第 2/8 片（SYS-15-U10）；用例侧已在 #2469 补就绪条件 | 已知缺口 | 是产品取舍不是缺陷；#2469 只补了用例的就绪条件，不改产品。要改成 (b) 时由用户定 | 无 | 低 | B 线／Git 插件 |
