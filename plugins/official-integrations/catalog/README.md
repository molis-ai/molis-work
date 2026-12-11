# Connector Catalog

全部官方集成的一个包：RSS、GitHub、Gmail 三个服务（各在 `src/services/<id>/`），以及其余官方账号连接的只读协议（令牌解析、identity / list API、whoami）。Host 按 connector id 装配，不按服务建空包。每个集成仍是独立的插件身份（各自的 `plugin_uuid`），Manifest 只写在代码里，没有 `manifest.json`；集成按 `src/drivers.ts` 列出的顺序启动：RSS、GitHub、Gmail，然后是目录里的连接器。


包名：`@molis-ai/molis-work-integration-catalog`。

## 一次典型调用

`createCatalogProvider({ connectorId, resolveToken })` 做 health 与 sync；`catalogWhoami` 只在设置页或显式动作时打 identity。OAuth 连接的授权、检查与读账号不调这里的代码：Host 只读 Manifest 里的 `oauth` 声明（`catalogOAuthMethod(id)` 给测试和对照用）。Feed 与行为总表由 Host 接入。

Jira/Confluence token 站点只接受 HTTPS 的 `*.atlassian.net` 根地址（也接受不带协议的主机名），Salesforce 只接受当前 Host 使用的 HTTPS `*.salesforce.com` 实例根地址；拒绝凭据、端口、路径、query、fragment 和近似域名，再构造 identity/list 请求。Atlassian OAuth 保留 Host 当前产生的 `api.atlassian.com/ex/<服务>/<cloud_id>`，但 base 必须与服务和 cloud id 精确相符。共用 [src/targets.ts](src/targets.ts)，health/sync/whoami 都经过它。

HTTP 200 的业务失败只映射封闭错误类型与固定恢复说明；远端 `error`、`errmsg`、`msg`、GraphQL errors 原话不会进入 Connector/Listener 的回执与 Feed 日志。已知认证码仍要求重新连接，HTTP 429 保留重试时间；不靠 secret 字符串正则识别和删减远端原话。

`readExternalDocument({ source, url }, { token, fetch? })` 显式读取 Notion、飞书、Lark 或 Google Docs 的正文快照，返回标题、正文、来源与格式限制提示。只请求所选供应商的固定官方 API；凭据由 Host 注入，不在这里保存。本包不创建 Artifact，版本与去重由 [Artifacts Plugin](../../../docs/modules/artifacts.md#从文档工具导入) 编排。飞书与 Lark 使用独立连接器凭据和各自 API 域名。

文档读取接受可信 `signal` / `beforeDispatch`，每次 API 请求前复查，包括元信息、正文和获取应用令牌。30 秒总时限覆盖异步派出检查，取消原因原样抛出，不伪装成网络错误或触发凭据刷新；超限、失败和取消释放响应流。账号身份及提交校验由 Host 负责。

## 三个服务

文案：本包自己的话在 `locales/`（`src/fallback-text.ts` 的 `CATALOG_TEXT` 声明）；每个服务与目录里的连接器各自在 `providers/<id>/locales/`，由各自 Manifest 的 `ui.locales.text_prefix` 声明。服务在运行时说的话（Gmail 最近邮件、读邮件范围名称，RSS 分类名称与各源说明）经 `src/provider-words.ts` 按读者语言取出：有页面语言时取已装好的文字，否则读该服务 Manifest 声明的各语言文件；打包进宿主驱动与扩展运行时时，构建脚本只把 `providers/*/locales/*.json` 作为数据嵌入 `provider-locale.js`，运行时不读文件。

- **GitHub**（[src/services/github](src/services/github/index.ts)）：设备授权由平台的通用 OAuth 流程做，声明在 Manifest。通知按官方 API 的 next 页逐页读取，每次最多 20 页；只读取页号并重建固定 `https://api.github.com/notifications` 请求，不带凭据跟随任意 Link 或重定向。整批读完才提交 Last-Modified、更新时间与下一轮时间；次页失败、限流或仍有第 21 页都返回失败并保留旧游标。条件请求只用于第一页，304 不重复建条目。
- **Gmail**（[src/services/gmail](src/services/gmail/index.ts)）：授权方式（授权与令牌地址、scope、身份请求）写成 Manifest 数据，授权、回调与令牌刷新由平台的通用 OAuth 流程做；本服务不拿密钥库，看不到授权码、verifier、client secret 和 refresh token（RAC-2482）。读邮件的范围预设在 `scope.ts`，纯来源展示把 `GMAIL_SCOPE_PRESETS` 投影成 `scope_options`。首次接入或恢复时，先记录邮箱水位，再逐页读取所选范围，所有邮件详情读取完成后保存水位。增量每批最多 25 封详情、20 页历史，游标（`history-cursor.ts`，包内私有）只越过本批已成功处理的完整记录，不把短期 page token 写进游标；读取失败保留旧进度。游标失效与授权过期是不同恢复路径。
- **RSS**（[src/services/rss](src/services/rss/index.ts)）：目录来源与自定义 RSS 的 Provider 适配、条件请求状态（`http-state.ts`）与正文处理（`feed-body.ts`）；公开 Feed 拉取仍由 Host 的 `sourcePull` 输送，经 `@molis-ai/molis-work-integration-catalog/rss-transport` 取读取适配。自定义 RSS 每次请求及同域跳转先检查全部 DNS 答案，再把选定地址固定为实际 HTTPS lookup 的唯一结果（`pinned-request.ts`，Node 内置 HTTPS）；原域名仍用于 Host、SNI 和证书校验。条件头、304、两次同域跳转和 2 MB 正文上限（含解压后）保留；地址政策在 `custom-rss.ts`，`198.18.0.0/15` 的透明代理例外保持原样。Node 启用了环境代理并配置 HTTPS 代理时，自定义 RSS 在连接前返回配置错误，不静默直连或回退普通 fetch；目录来源和 YouTube 仍用 Host fetch。

凭据不写进 Source 或 Signal 正文；三个服务都不拥有 Source/Signal/Feed 状态。真实账号检查在 `health().account` 返回已认证响应中的账号身份；未取得时不填，不用本地显示名代替。测试用隔离数据或注入端口，通过不代表真实账号已连通。

## 从哪里读代码

| 文件 | 用途 |
| --- | --- |
| [src/index.ts](src/index.ts) | 公共入口、目录连接器的动态 Integration Manifest，并转出三个服务 |
| [src/services/](src/services/) | RSS、GitHub、Gmail 三个服务：Manifest、Provider、账户展示、连接引导 |
| [src/rss-transport.ts](src/rss-transport.ts) | Host 的公开订阅拉取用的 RSS 读取适配 |
| [src/provider-locale.ts](src/provider-locale.ts) | 服务文案的读取 |
| [src/provider-words.ts](src/provider-words.ts) | 服务文案按读者语言取词 |
| [src/catalog.ts](src/catalog.ts) | 各家官方 API 目录 |
| [src/provider.ts](src/provider.ts) | health / poll |
| [src/http.ts](src/http.ts) | 请求与失败分类 |
| [src/drivers.ts](src/drivers.ts) | 交给宿主的唯一一份驱动：集成（按列出顺序）、账号、文档、网页搜索、官方客户端、本机 MCP、图标 |
| [src/marks.ts](src/marks.ts) | 各服务的品牌图标（来源见 [assets/marks](assets/marks/README.md)） |
| [src/document-import.ts](src/document-import.ts) | 单文档 URL 校验、官方正文 API、大小与完整性检查 |

## 本地开发

```bash
pnpm --filter @molis-ai/molis-work-integration-catalog typecheck
pnpm --filter @molis-ai/molis-work-integration-catalog build
```

## 开发要求

- 负责：RSS、GitHub、Gmail 三个服务的 Provider、授权方式声明、账户展示与 RSS 读取适配；其余官方账号连接的只读协议：令牌解析、身份与列表 API、whoami；37 个服务的 OAuth 方法声明（[src/oauth-methods.ts](src/oauth-methods.ts) 的 `CATALOG_OAUTH_METHODS`，写进 Manifest 的 `auth.methods`，由 Host 的解释器读，W5-11 第 4 片）；远程 MCP 配置在 [src/mcp-methods.ts](src/mcp-methods.ts)，写入所属服务的同一方法声明，目录、接入与调用由 Host 共用解释。
- 不负责：Source/Signal/Feed 事实、密钥持久化、宿主业务决定。
- 公开入口：`@molis-ai/molis-work-integration-catalog`（`src/index.ts`）及子路径 `/drivers`、`/cli`、`/rss-transport`（经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/plugin`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`。方向：只依赖合同与 plugin SDK；Provider 协议留在本包（[包边界规则](../../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 只读；`catalogWhoami` 只在设置页或显式动作时调用。
  - Host 按 connector id 装配，不按服务建空包。
- 改动后必跑：`node scripts/run-tests.mjs tests/catalog-connectors.test.ts tests/catalog-trust-boundaries.test.ts tests/connector-method-directory.test.ts tests/connector-oauth-choice.test.ts tests/connector-oauth-declarations.test.ts tests/connector-provider-contracts.test.ts`
- 三个服务额外验证：`node scripts/run-tests.mjs tests/github-oauth.test.ts tests/gmail-factory-boundaries.test.ts tests/feed-connectors.test.ts tests/integration-pagination.test.ts tests/integration-registry.test.ts`，以及 `node scripts/run-tests.mjs tests/feed-sources.test.ts tests/feed-source-actions.test.ts tests/security-invariants-urls.test.ts tests/rss-socket.test.ts`（socket 用例需要 Node 24.5+ 与 OpenSSL，只在隔离进程和临时 CA/TLS/TCP 端点上跑）。
- 文档读取额外验证：`node scripts/run-tests.mjs tests/document-import-providers.test.ts tests/connector-document-import.test.ts`
- 相关手册：[skills/molis-plugin-dev/integrations.md](../../../skills/molis-plugin-dev/integrations.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
