# 服务连接

[宿主](../../apps/local-host/src/connectors/) 保存服务登记、账号、授权和插件连接槽绑定，处理登录、连通检查、令牌刷新与撤销。凭据由宿主保管。卸载带来服务的插件时，已有账号的服务仍保留。

插件在 Manifest 的 `connection_services` 声明自带的服务，在 `integrations` 声明来源和读取能力。调用方使用哪个账号由本人授权。宿主按分区查找运行实例，隔离进程在 `start` 中按 `service_id` 提供账号检查，按 `integration_id` 提供来源、文档、最近邮件、网站和网页搜索实现。接口见 [plugin-readers](../../packages/contracts/src/platform/plugin-readers.ts)。

拉取来源时，宿主核对调用方、授权与地址。插件通过本次调用的 `control.account.request` 请求账号数据，宿主在发出请求时附加凭据，再把响应交给插件解析。宿主沿用调用方的取消信号，返回标准回执。来源配置、信号和 Feed 进度由各自的模块保存。

构建从工作区插件包的 `./registration` 生成目录和隔离入口。运行时只读目录里的声明和资源。新增服务只需在插件里[声明并实现](../platform/PLUGIN-DEVELOPMENT.md#writing-actions-for-a-service)。
