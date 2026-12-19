# 服务插件目录

`@molis-ai/molis-work-integration-catalog` 在一个包里提供多个插件，每个插件有自己的 Manifest、UUID 和语言文件。[登记入口](src/registration.ts) 依次列出 RSS、GitHub、Gmail 和其余目录服务。构建通过每个插件包的 `./registration` 生成目录和独立的 worker 入口，同一包里的入口共享代码。登记顺序不决定启动时间。

## 一次典型调用

宿主按 Manifest 在调用方所在分区查找来源。插件在隔离进程里用 `pollingSource` 绑定来源并完成检查或同步。需要账号时，插件调用 `control.account.request`，宿主核对授权和地址后附加凭据。OAuth 登录和身份读取按 `auth.methods` 的声明执行。服务动作放在 `src/services/<id>/actions.ts`，写法见[给服务写动作](../../../docs/platform/PLUGIN-DEVELOPMENT.md#writing-actions-for-a-service)。

Jira/Confluence token 站点只接受 HTTPS 的 `*.atlassian.net` 根地址（也接受不带协议的主机名），Salesforce 只接受当前 Host 使用的 HTTPS `*.salesforce.com` 实例根地址；拒绝凭据、端口、路径、query、fragment 和近似域名，再构造 identity/list 请求。Atlassian OAuth 保留 Host 当前产生的 `api.atlassian.com/ex/<服务>/<cloud_id>`，但 base 必须与服务和 cloud id 精确相符。共用 [src/targets.ts](src/targets.ts)，health/sync/whoami 都经过它。

HTTP 200 的业务失败只映射封闭错误类型与固定恢复说明；远端 `error`、`errmsg`、`msg`、GraphQL errors 原话不会进入 Connector/Listener 的回执与 Feed 日志。已知认证码仍要求重新连接，HTTP 429 保留重试时间；不靠 secret 字符串正则识别和删减远端原话。

`documents[integration_id].read({ url }, control)` 读取 Notion、飞书、Lark 或 Google Docs 正文，返回标题、正文、来源与格式限制提示。每次请求前复核本次调用，只请求对应服务声明的官方 API。取消原因原样抛出，超限、失败和取消释放响应流。版本与去重由[成果库](../../../docs/modules/artifacts.md#从文档工具导入)处理。

## 语言文件和服务实现

包的共用文字在 `locales/`。每个服务在 `providers/<id>/locales/` 提供自己的文字，Manifest 用 `ui.locales.text_prefix` 声明前缀。包构建时由 [build-locales.mjs](build-locales.mjs) 把语言文件作为数据写入模块。[provider-words.ts](src/provider-words.ts) 按读者语言取词，worker 无需读取磁盘。

- **GitHub**（[src/services/github](src/services/github/index.ts)）：设备授权由平台的通用 OAuth 流程做，声明在 Manifest。通知按官方 API 的 next 页逐页读取，每次最多 20 页；只读取页号并重建固定 `https://api.github.com/notifications` 请求，不带凭据跟随任意 Link 或重定向。整批读完才提交 Last-Modified、更新时间与下一轮时间；次页失败、限流或仍有第 21 页都返回失败并保留旧游标。条件请求只用于第一页，304 不重复建条目。
- **Gmail**（[src/services/gmail](src/services/gmail/index.ts)）：授权方式（授权与令牌地址、scope、身份请求）写成 Manifest 数据，授权、回调与令牌刷新由平台的通用 OAuth 流程做；本服务不拿密钥库，看不到授权码、verifier、client secret 和 refresh token（RAC-2482）。读邮件的范围预设在 `scope.ts`，纯来源展示把 `GMAIL_SCOPE_PRESETS` 投影成 `scope_options`。首次接入或恢复时，先记录邮箱水位，再逐页读取所选范围，所有邮件详情读取完成后保存水位。增量每批最多 25 封详情、20 页历史，游标（`history-cursor.ts`，包内私有）只越过本批已成功处理的完整记录，不把短期 page token 写进游标；读取失败保留旧进度。游标失效与授权过期是不同恢复路径。
- **RSS**（[src/services/rss](src/services/rss/index.ts)）通过 `setup` 提供订阅目录、手填地址与频道表单。worker 解析 RSS 和 Atom，处理条件请求与失败游标。Host 负责核对并读取地址。

凭据不写进 Source 或 Signal 正文；三个服务都不拥有 Source/Signal/Feed 状态。真实账号检查在 `health().account` 返回已认证响应中的账号身份；未取得时不填，不用本地显示名代替。测试用隔离数据或注入端口，通过不代表真实账号已连通。

## 从哪里读代码

| 文件 | 用途 |
| --- | --- |
| [src/index.ts](src/index.ts) | 公开入口和服务的 Manifest |
| [src/services/](src/services/) | RSS、GitHub、Gmail 三个服务：Manifest、Provider、账户展示、连接引导 |
| [src/provider-locale.ts](src/provider-locale.ts) | 服务文案的读取 |
| [src/provider-words.ts](src/provider-words.ts) | 服务文案按读者语言取词 |
| [src/catalog.ts](src/catalog.ts) | 各家官方 API 目录 |
| [src/provider.ts](src/provider.ts) | health / poll |
| [src/http.ts](src/http.ts) | 请求与失败分类 |
| [src/registration.ts](src/registration.ts) | 每个插件的构建登记、Manifest 和语言文件 |
| [src/plugin.ts](src/plugin.ts) | 隔离进程中的插件工厂、来源绑定和读取接口 |
| [assets/marks](assets/marks/README.md) | 服务通过 `mark.svg_path` 引用的包内品牌图标 |
| [src/document-import.ts](src/document-import.ts) | 单文档 URL 校验、官方正文 API、大小与完整性检查 |

## 本地开发

```bash
pnpm --filter @molis-ai/molis-work-integration-catalog typecheck
pnpm --filter @molis-ai/molis-work-integration-catalog build
```

## 开发要求

- 负责：RSS、GitHub、Gmail 三个服务的 Provider、授权方式声明、账户展示与 RSS 读取适配；其余服务的账号检查、来源读取、动作和 OAuth 方法声明（[src/oauth-methods.ts](src/oauth-methods.ts) 的 `CATALOG_OAUTH_METHODS`，写进 Manifest 的 `auth.methods`，由 Host 的解释器读，W5-11 第 4 片）；本机与远程 MCP 配置在 [src/mcp-methods.ts](src/mcp-methods.ts)，写入所属服务的同一方法声明，目录、接入与调用由 Host 共用解释。
- 不负责：Source/Signal/Feed 事实、密钥持久化、宿主业务决定。
- 公开入口：`@molis-ai/molis-work-integration-catalog`（`src/index.ts`）及子路径 `/registration`（经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/plugin`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`。方向：只依赖合同与 plugin SDK；Provider 协议留在本包（[包边界规则](../../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 读取与外部发送分别按动作声明授权。宿主只读声明，平台代码不按服务名选择实现。
- 改动后必跑：`node scripts/run-tests.mjs tests/catalog-connectors.test.ts tests/catalog-trust-boundaries.test.ts tests/connector-method-directory.test.ts tests/connector-oauth-choice.test.ts tests/connector-oauth-declarations.test.ts tests/connector-provider-contracts.test.ts`
- 三个服务额外验证：`node scripts/run-tests.mjs tests/github-oauth.test.ts tests/gmail-factory-boundaries.test.ts tests/feed-connectors.test.ts tests/integration-pagination.test.ts tests/integration-registry.test.ts`，以及 `node scripts/run-tests.mjs tests/feed-sources.test.ts tests/feed-source-actions.test.ts tests/security-invariants-urls.test.ts tests/rss-socket.test.ts`（socket 用例需要 Node 24.5+ 与 OpenSSL，只在隔离进程和临时 CA/TLS/TCP 端点上跑）。
- 文档读取额外验证：`node scripts/run-tests.mjs tests/document-import-providers.test.ts tests/connector-document-import.test.ts`
- 相关手册：[skills/molis-plugin-dev/integrations.md](../../../skills/molis-plugin-dev/integrations.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
