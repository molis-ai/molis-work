# BL-feed-sync-shape-lengths

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-feed-sync-shape-lengths | Feed 同步形状里带着业务长度：消息标题 300、摘要 2000（`plugins/native/feed/src/store/items/replication.ts` 的 `validate`），来源一侧也有同类长度（`plugins/native/feed/src/store/sources-replication.ts`）。要先核对本机写入（导入、来源同步、手动编辑）有没有同样的上限：本机能存而同步被拒时，放宽同步形状（只留类型、非空与形状，C-11）；本机本来就截到同样长度的，再看那处截断是否属于「严禁静默截断」。 | 113 W2-G3 F7⑤（统筹 2026-12-02 裁定：不进 G3，单列由 B 线自核） | 清理 | G3 只放开了规则名与关键字（F7②），这两处要先查本机写入路径才知道该放宽还是本来一致 | 无 | 中 | B 线 |
