# BL-b124-2-acceptance

分组：1. 待你验收

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-b124-2-acceptance | 用真实账号走 GitHub、Gmail、Google 日历、Google 云端硬盘，以及 Tavily、Brave、DeepSeek 三家搜索的连接、断线、撤权、恢复；Gmail 再看一封带附件的新来信：正文是全文，附件能打开、能问（[`124-5`](../post-anticorruption-roadmap/reference/batches/124.md#batch-124-5-attachments)） | [`124-2`（非 feed）落地](../post-anticorruption-roadmap/reference/batches/124.md#batch-124-2-delivery) | 待你验收 | [124-7 实测](../post-anticorruption-roadmap/reference/batches/124.md#batch-124-7-acceptance)已补 GitHub 和 DeepSeek 的连接、本地停用、移除和重连。服务端撤权、Google 三项、Tavily 和 Brave 成功路径及本人试用仍待验证 | GitHub 与 Google 的一键登录等 [BL-b124-2-signin-broker](BL-b124-2-signin-broker.md)，也可以填自己的应用凭据；三家搜索只要密钥 | 中 | 一骏 |

此前已验证公开 MCP 的连接、检查、停用、启用、移除；只收登记应用的地址；自带搜索；订阅源；三家搜索各填一把假密钥，都没通过对方的检查，什么也没存。

2026-12-29 [第十轮进度](../../docs/qa/2026-12-29/tenth-pass.md)（第 42 项）。本轮只完成连接页面回归。连接替换、文档导入、账号和邮件专项未启动。各真实服务的首次授权、撤权、重连及新附件仍待查。
