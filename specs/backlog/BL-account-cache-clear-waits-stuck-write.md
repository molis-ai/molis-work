# BL-account-cache-clear-waits-stuck-write

分组：7. 平台与架构 / 工作台外壳

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-account-cache-clear-waits-stuck-write | 账号离开时清本页账号缓存（`account-cache.ts` `clear`）先等所有已发出的 Cache 写入落定再删，没有截止。若某次草稿写入一直不落定（本人在第 102 条那一问上选了确定、照常切换），`invalidate` 就一直等，页面停在「正在切换账号」不跳走，要本人手动刷新。等写入是为了不让晚到的写入在删除之后把旧账号的草稿写回来 | [#2598](https://github.com/molis-ai/molis-work/pull/2598) 复核 `hasDrafts` 时发现（12-04） | 已知缺口 | 给清理加截止要同时说清晚到写入怎么处理（删除后再删一次或按账号前缀拒写），牵涉账号隔离（C-11），不在本 PR 顺手改 | 无 | 中 | U 线 |
