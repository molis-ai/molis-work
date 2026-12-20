# BL-work-assets-large-export

分组：7. 平台与架构

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-work-assets-large-export | 接近 256 MiB 的工作资产包导出可能超时 | [第 111 批 111-3b](../post-anticorruption-roadmap/reference/batches/111.md#batch-111-item-3b)，#3414 | 未实现 | 资产包格式 2 带上每一版的正文（单版 96 MiB、整包 256 MiB），续接服务每次请求 20 秒；包很大时导出会如实报超时，不会半截成功 | 无 | 低 | 本地协作维护人 |
