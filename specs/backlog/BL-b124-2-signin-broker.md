# BL-b124-2-signin-broker

分组：5. 插件

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-b124-2-signin-broker | 恢复一键登录的授权中转，让 Gmail、Google 日历、Google 云端硬盘和 GitHub 能一键登录 | [`124-2`（非 feed）落地](../post-anticorruption-roadmap/reference/batches/124.md#batch-124-2-delivery) | 待你决定 | 中转原来部署在 `auth.molis.ai`，这个域名现在是账号服务。换哪个域名、部署到哪个账号、放哪几家的凭据、Google 应用的回调地址怎么改，都动线上账号和凭据，要用户定 | 无 | 中 | 用户定后由平台线做 |

2026-12-22 核过：

- `apps/local-host/cloudflare/wrangler.jsonc` 仍写着 `auth.molis.ai`，它的 `/health` 和 `/providers` 都回 404；三档发布配置的 `applicationRefs` 都是空的（`apps/local-host/src/release-profiles.json`）。页面如实写「暂未开通一键登录」，要本人填自己的应用凭据。
- GitHub 另有一条不经中转的路：设备码登录。用产品的公开 Client ID 试过，GitHub 回 `device_flow_disabled`，要应用的主人在 GitHub 上勾选 Enable Device Flow。
- 恢复后把地址和服务名写进发布配置，再走 [BL-b124-2-acceptance](BL-b124-2-acceptance.md)。

2026-12-26 复核。正式账号服务已使用原域名，连接器的仓库模板移除过期的来源与路由。未选择替代域名、修改真实授权或部署。此项保留。登录 Molis Work 的提供方入口另见[账号配置](../unified-account/spec.md)。
