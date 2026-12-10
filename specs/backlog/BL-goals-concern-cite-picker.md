# BL-goals-concern-cite-picker

分组：5. 插件

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-goals-concern-cite-picker | Goal 页面的「问题与风险」表单里，人还不能挑要引用的对象（如一条风险）；今天引用由助理与执行 AI 经 `goals.concern@1` 的 `cited_subjects` 写入。用户 2026-12-09 定：做。Goal 页面现在由 Goals 插件自己画，表单用通用的引用搜索（`search.references`）按种类找对象，Goals 不点名哪个插件的种类 | 第 17 批界面片（`b17/ui`）；用户 2026-12-09 定 | 明确后续做 | 原先卡在外壳页面没有动作调用口；页面已归 Goals 插件自己画，可直接接通用引用搜索 | 通用引用搜索；BL-goals-cited-object-names 的名字片 | 中 | C 轨（执行会话待分配） |
