# Connector Host

**提供：** connection create/test/refresh/revoke、Secret reference 解析、插件连接槽绑定、health 和标准化 Connector Receipt。

**技术状态：** connection 记录、连接槽绑定、provider health（最近一次连通检查）、短期 token refresh 状态；Secret 正文只在安全 Adapter 中出现。

**不拥有：** Source desired state、Signal、Feed、Action 或 Provider-specific 业务规则。GitHub/Gmail 等协议实现跟随各自 Integration Plugin。

**调用关系：** Sources 保存用户期望；Listener/Actions 请求连接；Connector Host 调用获准 Driver 并返回 Receipt。

**当前实现与 Goal：** Connector Host 提供通用连接技术能力，Integration Plugin 拥有 Provider/OAuth/scope，Native Feed 组合账号与同步用例；FD1/FD3/Cutover 已退出旧连接目录。

**当前实现：** 原独立包 `@molis-ai/molis-work-service-connector-host` 已于 `SLIM-09` 退场并入宿主 `apps/local-host/src/connectors/`（继续提供连接与凭据引用存储、插件连接槽绑定、OAuth 协议记录和连通检查）；宿主拉取来源时直接以本次调用的控制调用 driver 并包成标准 Receipt，不另加墙钟时限。各官方集成包（GitHub、Gmail、目录连接器、RSS）通过各自的 `./drivers` 导出 `IntegrationDrivers` 驱动，经生成清单由宿主统一装配进连接器登记；宿主源码不直接导入任何 provider 实现。
