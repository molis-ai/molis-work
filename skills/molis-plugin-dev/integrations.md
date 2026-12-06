# 接入：外部世界

所有集成插件（官方内置与外部安装完全一致，运行期零签名、零官方特权分支）均通过清单声明连接服务、可选来源及允许的接入方式，并在统一单扩展进程里按唯一插件 UUID 装配。平台按已启用的清单呈现对应入口，账号设置里的服务卡（用途、提供方、首选方式、分栏凭据）与服务图标全由清单的 `card` 给出，宿主不为哪家服务写分支（第 44C 批；第 113 批起官方集成与外部集成统一经标准清单和公开扩展合同声明图标与能力，不再保留内置专属 `marks` 图标特权或签名沙箱双轨）。Feed 只消费已经变成 Item 的结果；同分区已启用插件之间默认按插件权限放行（`scope_default`），仅守 `C-01..C-12` 硬安全底线。账号设置可挂 `workbench.settings`；来源任务、立刻拉取、token、计划留在 Feed，不进 `feed.capture`。

## 形态

用 `definePollingIntegrationPlugin`：

```ts
export function createGithubIntegrationPlugin(input: { providerFor(binding: IntegrationBinding): IntegrationProviderPort; now?: () => Date }) {
  return definePollingIntegrationPlugin({
    manifest: githubIntegrationManifest,
    createProvider(context, binding) {
      context.requireGrant("network:github.com");
      context.requireGrant("secret:github");
      return input.providerFor(binding);
    },
    now: input.now,
  });
}
```

插件只启动一次；每个来源绑定时问一次 `createProvider(context, binding)`。`binding` 是 `{ source_id, connection_id, credential_ref, has_account, config }`，没有密钥。安装的集成包拿到的 `connection_id`、`credential_ref` 都是 `null`，只凭 `has_account` 知道来源有没有选账号；要带账号发请求，用拉取时的 `control.account?.request(...)`。来源的配置变了不用重启，下一次绑定就拿到新值。可选的 `presentAccount(cursor, currentAccountLabel, binding)` 说一次拉取之后来源的账号怎样显示：返回 `{ account_label, …要写进来源配置的字段 }`，返回 `null` 或不写这一项，来源的账号与配置都不变；Feed 照它写，宿主不按集成名选。

## 声明：服务和集成

Manifest 的 `connection_services` 写插件接触的服务和设置页上的卡（标题、分组、`auth_kind`、`auth.methods`、能力、`setup_links`、`auth_help`）；`integrations` 写对每个服务做什么：`kind: "source"`（Feed 拉取）或 `"document_import"`（成果库读文档，另写 `document_source`，和 `connection_methods`：它能用哪几种接入方式的连接读，如 `["token", "oauth"]`；成果库只收接入方式在这里面的连接）。`integrations[].service_id` 必须是同一份 Manifest 声明过的服务。平台按已装插件的声明拼出每个 Home 的登记；登记、设置页的目录卡、文档导入的来源名都从它来，来源消费按已启用的声明匹配。

- 一个 id 先到先得：后装的插件声明已被占的 `service_id` 或 `integration_id`，启用失败（`plugin.integration_declaration_conflict`，写明 id 与持有者），已登记的不受影响。平台自己的卡先于插件。
- 声明不给连接权：有卡不等于能读这个服务已有的连接与凭据；要读连接走 `services.connections`，按安装逐个授权。
- 卡上和通用形状不一样的地方写在 `card`（每项可省）：`purpose` 连它做什么用，`provider` 登录的账号是谁家的，`preferred_method` 先摆出哪种方式（`cli` 装了官方客户端就先用，`mcp`、`token` 在没有一键登录时用），`credential` 一份密钥由哪几格拼成（`separator` 为 `:` 或 `|`，2 到 4 格，每格 `label` 与 `type`），`own_app` 工具服务要先备好自己的应用，`client_note` 用官方客户端登录时的一句话。文字写法同卡上的其他字。文档来源在选单里的名字与服务名不同时，在 `document_import` 上写 `title`。
- `auth.methods` 里 `token` 要写 `label`（可写 `placeholder`）；`oauth` 写完整流程声明；远程 `mcp` 写下节的服务配置，`cli` 与本机 MCP 保留只写 `kind` 的槽。

`createProvider` 返回的 port 负责 `health` 和 `sync`（cursor、`normal` / `rebuild_cursor`）。真实 `health` 可以返回 `account: { login, account_id? }`，只有经过认证的服务响应中已验证的身份才填写；有稳定账号 id 时一并返回，显示名称和本地保存的标签不能替代身份。未返回时保持未知，不能从 message 文案解析账号。SDK 把它收成 Connector Driver 的 `poll` 和 Signal Adapter 的 `toSignalDraft`。不要在 Native 插件里直接 fetch GitHub。

现有：GitHub、Gmail、RSS（也读 YouTube 频道）、Catalog（按连接器 id 生成 Manifest）。

### 来源用本人选的账号读服务（`control.account`）

来源要以本人身份读服务时，不存令牌、不按服务查连接：`sync(input, control)` 的第二个参数 `control`（`ConnectorCallControl`）在拉取时带着 `account`，就是本人在这个来源上选的那条连接，只管这一次调用。

```ts
async sync({ cursor }, control) {
  const response = await control!.account!.request({ url: "https://api.example-feed.com/items", method: "GET" });
  if (response.status !== 200) return { ok: false, mode: "live", failure: "http", message: "…" };
  const { origin, authenticated } = await control!.account!.describe();
  // …
}
```

- 只发 GET、HEAD（别的方法报 `plugin.connections_read_only`；这是过渡写法，C7 驱动加载那一刀改为在集成块里逐项声明方法），凭据由宿主加，插件看不到令牌和连接 ID；不能自己写 `Authorization`、`Cookie` 一类的头，也不带自己的 `signal` 或 `record_key`。
- 地址只能是这个服务的来源：平台请求表（`CONNECTOR_REQUEST_SERVICES`）里有的服务名一律按表的定义发，包对同名服务写的 `origins` 不生效、也收不到带凭据的请求；表里没有的，在 `connection_services[].origins` 写精确的 `https://主机[:端口]`，安装确认单会逐个列给人看，跟着这次安装固定下来。替换内容时新增的来源在确认单上标「新增」，本人确认之前收不到请求。跳转到别的来源不带凭据。（平台请求表在 N9 随服务定义进 Manifest 删掉，之后所有插件同一种写法。）
- Manifest 声明 `connections:use`；写了 `integrations` 的集成包可以不写 `connections.slots`（账号在来源上选，不在槽里）。
- 调用结束、被取消、集成停用或卸载，或本人给来源换了账号、断开时，整次调用随之结束，`account` 以这次调用自己的原因拒绝，不再发请求。
- 现在只有拉取（`sync`）拿到 `account`；`health` 在 N9 拿到。自带集成的 `credential()` 同在 N9 删除，届时统一走 `account`。
- 规则与测试见 `docs/system/security-invariants/S-95.md`。

## 权限

- `network:<host>`：实际要访问的主机。RSS 读公开 Feed（含 YouTube 频道）可以只有 network。
- `secret:<name>`：不可导出的凭据引用。Gmail/GitHub/Catalog 需要。
- 不要在私人存储里存可导出的 token。

## OAuth 与账号

OAuth 流程写成数据：服务的 `auth.methods` 里写 `{ kind: "oauth", grant, … }`（类型 `PluginOAuthMethodDeclaration`，`packages/contracts/src/platform/plugin-integrations.ts`；形状检查在 `packages/plugin-sdk/src/oauth-declarations.ts`，宿主的解释器是 `apps/local-host/src/connector-oauth-declarations.ts`）。平台只有这一个解释器和通用回调 `/api/settings/connectors/methods/oauth/callback`，没有按服务写的 OAuth 代码，也没有插件钩子；写不成的往声明里补字段，不往宿主里加分支。回调按 state 找待完成记录，不按路径找插件；Gmail 和 Notion 在服务商控制台登记过的回调路径保留为别名，只有路径正好等于记录里的 `redirect_uri` 才收。只写 `{ kind: "oauth" }` 不带数据，或数据检查不过，整份 Manifest 以 `plugin.declaration_invalid` 被拒。

- `grant`：`authorization_code` 或 `device`（RFC 8628，平台按通用的 `methods/device/start`、`methods/device/poll` 驱动）；同一服务可各写一条，其他 kind 每种一条。
- 端点 `authorize_url`、`token_url`、`refresh_url`、`device_authorization_url`：完整 `https://` 地址（不带账号密码、端口、查询、片段，主机是名字），或写成 `{tenant}/路径`。写了 `issuer`，回调就必须带相同的 `iss`（RFC 9207）。
- `scopes`、`pkce`（只收 `S256`）、`client_auth`（`basic`、`post`、`none` 或 `{ setting }`，默认 post）、`token_format`（`form`、`json`）、`client_secret`（`required`、`optional`）、`parameters`（授权地址上的固定参数；`client_id`、`redirect_uri`、`state`、`code_challenge*`、`response_type` 由平台写，不许出现）、`quirks`（只收 `refresh_redirect_uri`、`omit_token_params`、`expiry: "jwt_exp"` 三种已知怪癖）、`note`。
- `settings`：本人在设置里填的字段，`use` 只能是 `path`、`scope`、`client_auth`、`tenant`；`use: "path"` 必须写 `pattern` 或 `enum`，`default` 也按它们检查。
- `identity`：怎样取账号，account_id 是几段、段间用 `:` 连起来，每段取第一个非空的来源；`label` 同理。来源写成 `identity:/JSON指针`、`context:键`、`literal:文字`，不取令牌响应：令牌响应里要用的值先用 `keep` 留进连接上下文，再写成 `context:` 读，授权、检查连接和读账号走同一条路。重新授权必须还是同一个 account_id，换了账号得到“请新增一条连接”。`context` 请求只在授权时发，检查、读账号、刷新都不发。
- 占位只有一份文法（`@molis-ai/molis-work-plugin-sdk/oauth` 的 `oauthPlaceholder`，SDK 的检查和宿主的解释器读同一份）：`{client_id}`、地址开头的 `{service}`、`{tenant}`、`{gateway}`、`{account}`，以及 `{context.<key>}`、`{setting.<key>}`。占位占满一个路径段，值按路径段编码，带 `/`、`\`、`..`、编码过的斜杠的拒绝；展开后每个地址再按 S-09、S-10 查一遍。`body`、`label_prefix` 原样照收、不展开，写得像占位的整份不过；`headers` 不许写平台自己写的头（`OAUTH_PLATFORM_HEADERS`）。
- 带访问令牌的 identity、context 请求只发往平台登记的地方，Manifest 只写路径：`{service}/路径` 发往 `CONNECTOR_REQUEST_SERVICES` 的来源（有几项的写完整地址，来源必须是其中一项），`{tenant}/路径` 发往钉在连接上的租户来源，`{gateway}` 发往 Atlassian 网关，`{account}` 发往只给平台自己用的 `CONNECTOR_ACCOUNT_ORIGINS`（S-69）。授权、令牌、刷新、设备授权这几个端点收的是 code、verifier、client secret、refresh token，不收访问令牌。
- 来源可变的只有租户：Manifest 不写主机后缀，只有 `use: "tenant"` 的那一个 setting 能换来源，范围是平台表里该服务 `tenant.domain` 之下；平台表里没有 `tenant` 的服务写 `use: "tenant"` 是声明错误。`keep` 的 `check: "tenant"` 必须同时 `required: true`，响应里没有就授权失败，不悄悄退回登录来源。
- 客户端凭据仍归平台，按顺序取：重新授权沿用原客户端、产品 broker、产品客户端（环境变量 `MOLIS_WORK_CONNECTOR_<服务>_OAUTH_CLIENT_ID`、`…_CLIENT_SECRET`，服务名大写、连字符改下划线）、本人填的客户端。broker 和产品客户端只给宿主构建的声明，别的插件声明同一个 service_id 也拿不到；client id/secret 只以引用存密钥库，插件拿不到 code、verifier、client secret 和 refresh token。broker Worker（`apps/local-host/cloudflare/`）留自己的 `providers.ts`，与 Manifest 声明由 `tests/connector-provider-contracts.test.ts` 钉住；改 Worker 就是重新部署，属发布，先报用户。
- 回调、刷新、设备授权怎样判断和拒绝，是 S-95、S-101、S-106（`docs/system/SECURITY-INVARIANTS.md`）：声明它的插件停用、被用户手动撤销授权（`C-09`）或端点与认证声明不再匹配时，授权和刷新都拒绝，连接标 `reauth_required`；拒绝只写取走的授权记录与状态，不动连接、凭据和 protocol 配置。旧形状的 OAuth 连接（凭据不是 `connector-protocol:`）不读、不刷新，只能新增。

账号检查（whoami）用连接器动作 `connectors.account.read`（GitHub 1.2.0 起，Catalog 连接器 1.1.0 起），不是插件自己登记的 behavior；连接 / 断开是设置页动作。这些都**不进** `feed.capture`。

项目 MCP 的来源插件是来历，不能作为连接运行寿命或其他消费者授权。Host 共用目录保留项目范围，每次调用核对当前调用者与工作区权限；项目配置只引用 Home 凭据 owner，不能把 SDK 进程内的 credential ref 当成持久密钥。停用连接保留凭据，但所有消费者都须拒绝调用；移除不删除已有业务成果。

## 远程 MCP 声明

Host 构建的集成在 `connection_services[].auth.methods` 写 `{ kind: "mcp", endpoint, auth }`；`endpoint` 是无凭据的 HTTPS 地址，`auth` 为 `oauth`、`bearer`、`either` 或 `none`。可选 `registration: "manual"`，省略表示 dynamic；可选 `endpoint_pattern: { source, flags }`，source 以 `^` 开头、`$` 结尾，flags 只收 `u` 或 `iu`；特殊头只收 `token_scheme: "Sentry-Bearer"`。配置属于服务所在插件，Host 的目录、准备接入与真实连接从同一声明读取。

SDK 校验数据形状，官方与外部插件在 OAuth 与远程 MCP 方法声明上走同一公开合同（不再按外部签名包做双轨拒绝；仅当方法字段格式非法时以 `plugin.declaration_invalid` 拒绝）。平台内置部署的 OAuth 客户端凭据（产品 broker / 产品客户端）仍只服务于对应宿主随附服务声明，不向未授权服务透出凭据（守住 `C-02`）。

连接按稳定插件 UUID（`plugin_uuid`）、所选地址与认证模式保存，经 `UnifiedPermissionService` 落账为默认长期授权（跨重启、停用再启用与卸载重装持续有效，零发布者签名、零随机安装世代、零 `held` 快照复核或倒计时 TTL 失效；同分区已启用插件与 Agent 调用已连 MCP 能力默认按 `scope_default` 放行，仅守 `C-01..C-12` 硬底线）。只有用户主动停用插件、断开连接或手动撤销授权（`C-09`）时即时生效并拒绝后续调用与写入：Host 解析 MCP 账号时交出可信的同步 `assertCurrent` 守住停用与撤权边界（不序列化进 SDK 配置），Agent 链路覆盖等待、连接/刷新、工具调用与结果交付，撤销或停用前已发出的外部请求不回滚，但晚到正文不交付且不通知 succeeded。回归：`tests/connector-mcp.test.ts` 的「RAC2885 Agent source withdrawal after validate」「RAC2885 Agent source withdrawal during an actual in-flight tool」。

飞书/Lark stdio 与 Figma 本机服务的生命周期仍留 BL-791。Figma 默认本机、none；显式 HTTPS 仅原远程地址，oauth/manual，均不自动选择产品客户端。

## Catalog 连接器

`plugins/official-integrations/catalog` 按 `connectorId` 从 `src/plugin-uuids.ts` 的固定表取 `plugin_uuid`（每个连接器一个 UUID，表里没有的连接器直接报错），生成权限主机、标题，以及它自己的 `connection_services` 与 `integrations`。新目录连接器先看 catalog spec，不要复制一份 GitHub 插件。GitHub、Gmail、RSS 已并进同一个包（D5-07），各在 `src/services/<id>/` 保留自己的 Manifest 与插件 UUID，词在 `providers/<id>/locales/`；包的 `src/drivers.ts` 把它们的集成依次列在目录连接器之前，宿主按声明顺序启动。

## 不要做的

- 在 Feed Native 里写 provider if/else。
- 把来源设置按钮放进消息详情的判断池。
- 为「以后可能有的 webhook」先声明 Listener 空壳。没有真实 poll/sync 路径就不要做 integration。
- 用 mock health 当已连接。`status === "mock"` 在 SDK 里会收成 error。

业务模块引用账号连接时，可用 contracts 的 `defineConnectorUsagesAction` 声明只读使用位置查询，返回自己当前保存的对象引用和已有业务动作。输入输出类型为 `molis.connector-usages.input.v1` / `molis.connector-usages.output.v1`；Home 的 `connectors.usages.read` 按类型发现，再以原调用者身份调用。不要另存绑定、导出凭据或替其他模块报告。报告中的动作参数只含非敏感对象 id 等已知部分；可见的使用位置不授予执行权限，目录与派出仍各自检查。公开 RSS 等没有账号的来源不生成账号引用。模型的当前配置不等于每个任务都选择该模型，不能据此列出所有推理动作。
