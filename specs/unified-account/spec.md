# Work 统一账号接入

## 2026-12-28 登录页语言菜单

独立登录页右上角的语言框在 macOS 上打开了系统菜单，当前选项盖住了按钮。只在有语言入口时加载[工作台共用的选择菜单](../archive/mw-select-custom-menu/spec.md)。菜单紧贴按钮下方、右边对齐，在窄窗内也能看到全部选项。打开时标明当前语言，按 Esc 收起并把焦点还给按钮。选中另一种语言沿用现有偏好保存和刷新流程，主题按钮、登录方式和认证流程保持不变。

用 `node scripts/run-tests.mjs tests/account-entry.e2e.test.ts` 从实际登录入口打开菜单，在桌面与窄窗核对位置、取消和切换语言后的选中项及登录方式。

## 2026-12-26 正式安装包读取登录方式

独立登录页恢复原有的单行圆形按钮。密码登录时，按服务端实际开放的方式依次显示邮箱验证码、短信验证码、Google 和 GitHub。切换后原方式可选，正在使用的方式不重复显示。保留按钮可读名称、悬停提示与键盘焦点。只开放密码时不显示分隔线和其他方式。账号弹窗仍使用文字切换。用 `tests/account-entry.e2e.test.ts` 在 320、390 和桌面宽度核对可见按钮、位置、图标和切换结果。

登录页只提供当前客户端获准使用的方式。本地个人试用服务只提供密码。测试安装包另有邮箱、短信、Google 和 GitHub。切换页面或语言不应擅自补出服务端未启用的入口。

账号登录和添加第三方服务使用不同的服务。连接器中转的本地部署模板仍声明了账号服务使用的域名。移除这处过期的来源和路由，保留默认关闭的公开访问设置。新域名、部署和授权仍按 [BL-b124-2-signin-broker](../backlog/BL-b124-2-signin-broker.md) 单独决定。本轮不部署中转，不改第三方应用回调。

按 [Auth 部署记录](https://github.com/molis-ai/auth/blob/main/docs/cloudflare-deployment.md#auth-与-club-正式切换)将正式账号来源固定为 `https://auth.molis.ai`。旧 Worker 地址已关闭。保留 Work 自己的正式客户端和 4173 回调，禁止把测试配置或模拟入口带入正式包。只改 Work 的公开环境配置及其对应的地址约束，不写入服务端、不发布。

用 `node --test tests/release-profile.test.mjs` 核对三套环境，用 `node scripts/run-tests.mjs tests/account-entry.e2e.test.ts` 核对入口。按启动脚本以安装包配置只读查询登录方式。2026-12-26 旧地址返回 404，正式域名返回 `403 POLICY_MISMATCH`，测试安装客户端返回 200 和五种方式。上线前仍须由平台核对[正式客户端登记](https://github.com/molis-ai/auth/blob/main/docs/environment-unification.md)并在正式安装包完成登录。仅凭地址变更不能认定正式登录已经恢复。

状态：2026-12-05 对齐 Auth 统一后的 v1，冻结合同版本 2.0.0。下文按日期保留此前的交付记录，旧登录、订阅和席位操作已退役。

- **WUA-25 / WUA-26** Work 只登记现行租户和审计操作。旧订阅、席位与权益路由不向 Auth 发送请求。两组断言现合在 `tests/security-invariants-account-host.test.ts`。
- **WUA-21** 所有权交接和成员移除以 Auth 的成员关系为准。订阅和席位由账号中心接入 Billing。见 `scripts/account-tenants.test.mjs`。
- **WUA-01 / WUA-03** 用 Auth 同步脚本核验合同与 DTO，Work 使用 `/api/v1/users/me` 同时读取身份和当前会话。见 `tests/account-client.test.ts`。

后续执行按 Auth 仓库 `docs/unified-account/implementation-plan.md` 第 11 节，T-01 至 T-07 状态以其交付台账为准。本仓库仍遵守 [AGENTS.md](../../AGENTS.md)、[需求开发流程](../post-anticorruption-roadmap/reference/development-workflow.md)和[并行开发规范](../../docs/system/PARALLEL-DEVELOPMENT.md)；当前先做集成收尾，代码与合同变化后须核对对应版本的验证证据。

T-01 接续记录见文末；已整理提交并进入远端评审。K-06 及首轮账号 Full 暴露的问题已有修复和本地证据；最终候选提交、CI Full、Verify 与合并状态统一以 Auth 交付台账为准。

## 本轮范围

中央客户端、合同适配、可信配置、Host 安全入口，以及 SecretStore 持久会话、刷新协调、显式活动、重启恢复和两种退出。公开 DTO 来自固定 Auth 合同。中央身份与本地 actor 分离；安装级入口遵守 ASR 的登录准入，不创建匿名业务 Home。个人订阅、租户席位、权益事实留在 Auth。

邮箱/手机注册登录、验证重发及找回密码在产品内完成；Google/GitHub 授权通过浏览器回到本机 Host，不开放浏览器安装 Token 的接口。管理操作已有固定合同映射，具体动作随相应功能接入。短信、邮件和第三方提供方继续使用 Auth mock，无支付、真实账号迁移或业务共享。

项目选择器和工作台账号入口使用同一安装级 Auth v1 会话；安装菜单负责有未保存内容时的换号/退出准备，账号设置负责个人资料、安全、租户与账号中心入口。Home 借用安装会话并始终检查自己的原账号租约，不保存第二份中央登录。

## 验收标准

- **WUA-01**（安全豁免：`C-01`/`C-02`/`D-59`，保留固定 Auth 合同严格校验）固定 Auth 合同摘要、生成 DTO 与共享夹具一致；拒绝未知操作、字段、错误 client／环境／回调及不合法响应。证明：`tests/account-client.test.ts`。
- **WUA-02** 账号 HTTP 读取只接受本机 Host、控制 Token 与同源来源；错误 Origin 不回退，未知路径／查询／正文拒绝。证明：`tests/security-invariants-account-host.test.ts`，安全不变量 S-unified-account-host。
- **WUA-03** 未配置或配置错误不破坏本地 Host；匿名不调用中央服务；安全视图不泄露中央凭据。证明：上述两个测试文件。
- **WUA-04** 当前账号变化、请求取消或 Host 关闭后拒绝迟到响应；独立 Home 隔离，借用 Web 监听器关闭不销毁 Host 账号。证明：上述两个测试文件。
- **WUA-05** 使用真实 Auth 隔离运行时，完成 mock 手机登录、读取、资料幂等更新与撤销后拒绝；不访问真实数据库。证明：显式运行 `scripts/central-account.test.mjs`。

- **WUA-06** 同 Host 共享会话；凭据只在加密 SecretStore，正常关闭后新 Host 从原 Home 恢复，浏览器无 Token 安装入口。证明：`tests/security-invariants-account-host.test.ts`、`tests/account-session.test.ts`。
- **WUA-07** 并发刷新只旋转一次；先持久销毁旧恢复材料，响应丢失、崩溃、持久失败及迟到完成都不得复活凭据。证明：`tests/account-session.test.ts`，安全不变量 S-unified-account-session。
- **WUA-08** 显式活动遵循 30/90 天截止；背景读取/刷新不延期；离线只返回展示资料，不授予管理调用或权益。证明：`tests/account-session.test.ts`、`scripts/central-account.test.mjs`。
- **WUA-09** 当前登录退出不影响其他独立登录；全局退出向 Auth 撤销全部产品；本地先持久清空，远端未确认须明确返回，同键可取回结果，中央撤销后受保护调用拒绝。证明：上述测试、`tests/security-invariants-account-host.test.ts`、真实 Auth 隔离联调。

- **WUA-29** 未登录首页与退出后直接进入现有登录表单，登录完成在当前页进入工作台。刷新／重开只恢复同一匿名浏览器的在途请求，其他浏览器仍拒绝，过期入口重新开始。证明：`scripts/account-installation.test.mjs`、`tests/personal-http.test.ts`、`tests/account-cache-isolation.e2e.test.ts`。

- **WUA-30** 建立新的登录会话时，即使用户 ID 相同也撤销旧账号租约与浏览器会话；准备期间的页面导航返回自动恢复的等待页，业务 API 仍拒绝。证明：`tests/personal-auth.test.ts`、`tests/space-surface-account-race.test.ts`、`scripts/account-installation.test.mjs`。

- **WUA-31** 连续快速登录／切换／退出及换号中立即退出不留卡住的准备、旧事件连接或在途弹窗；迟到状态响应不取消后继登录，只有匹配当前请求的完成通知触发交接。尚不可操作的新载体页面等待父页准备结束后加入，已有参与者变化仍取消。证明：`scripts/account-rapid-cycle.test.mjs`、`tests/account-cache-isolation.e2e.test.ts`、`tests/account-refresh-pages.test.ts`。

- **WUA-32** 账号浏览器内容按 Host 提供的租约 scope 隔离；退出清除本 scope 的 local/session/CacheStorage，拒绝旧页迟到写，保留无关设备数据。未提交浏览器草稿在退出前明确确认，取消保留、确认后清除。没发出的回复（`mw.composer.draft:`）和项目讨论里没发出、没确认的内容（`molis.discussion.draft:`，含写了一半的话题和结论，用户 2026-12-23 决定）按「本人＋空间」隔离，不跟租约：重启、令牌更换、登录失效，或从别的空间退出时没问过本人，就留在这台电脑上，本人回到同一个空间还在，永久删除的项目，草稿由本人在同一个空间下次打开、宿主也答得上来的页面清掉，回收站里的留着，其他账号和其他成员的页面读不到。本地空间没有账号，谁打开都是同一份。多窗口全部离开账号，等待中的动作在撤权后不能提交业务效果。证明：`tests/account-cache-isolation.e2e.test.ts`、`tests/account-inflight-effects.test.ts`、`tests/account-refresh-pages.test.ts`、`tests/ui-client-lifecycle.e2e.test.ts`。

- **WUA-33** Auth 不可用时退出仍在本地失权，恢复后可重新登录；未完成登录跨 Host 重启、中央禁用和刷新／存储失败不得复活原账号。证明：`scripts/account-high.test.mjs`、`scripts/central-account.test.mjs`、`tests/account-session.test.ts`、`tests/account-cohort-ordering.e2e.test.ts`。

- **WUA-34** 已完成登录请求重放被拒且不撤销现行身份；历史恢复同账号保留缓存，退出后恢复旧页或关闭整个 Chrome 再打开旧入口不复活账号；错误／过期验证码、重复提交与真实重发限流分别拒绝。证明：`scripts/account-medium.test.mjs`、`tests/account-session.test.ts`。

## WORK-02 验证记录

最终源码在官方独立 Node 26.9.0 与 Swift 6.3.3 / macOS 26.5 SDK 环境整体构建通过。账号客户端 14 项、会话状态机 23 项、Host 账号入口 9 项、本机入口 15 项，共 61 项全部通过；真实 Auth 的临时 D1/Home 联调再次通过。包边界、相对 origin/main 的 health、公开 API 快照、测试源码/构建混用与 diff 检查通过。

扩展包回归与安全用例共 347 文件，使用两个独立临时 Home 进程（浏览器最多一个），18.4 分钟完成：346 文件通过，3,453 项通过；知识库生命周期一项 60 秒超时，另一个真实 npm 网络用例因未设置原有显式 live 开关而跳过。

唯一失败为 `tests/security-invariants-knowledge-lifecycle.test.ts` 的 `SYS-01 SYS-02 real Host and SDK stop queued knowledge after delete`：本工作树 60,026 ms 超时，干净主线 4fd250564 使用同一官方环境 60,036 ms 超时；该文件的 exclude 与 locate 均通过。未修改该功能、用例或断言，也未将其标为通过，作为基线问题保留。未运行 CI Full suite；本轮没有提交、推送或合入主线。

环境诊断：Homebrew Node 26.9.0 的外部 libnode 被既有 Seatbelt 拒绝，插件启动失败；项目清理还出现 knowledge/search 的 SQLite 大整数读取错误。两类异常在干净主线 4fd250564 均复现。换成同版本、同 ABI 的官方独立 Node 后，在同一基线构建、同一依赖与测试上 5 文件 44 项全部通过；因此本轮修复运行环境，未更改这些产品逻辑或放宽测试断言。最终回归使用修复后的环境，不沿用受影响的旧结果。

## WORK-01 历史验证记录

已通过账号客户端 14 项、Host 账号入口 5 项、既有本机入口 15 项与 Home 存储生命周期 23 项，共 57 项；无跳过。真实 Auth 的隔离 WASM/D1 联调通过 mock 手机验证登录、Token 换取、Host 公开视图、资料修改与同键重试、租户列表，以及退出后拒绝。合同快照包含 580 个共享正反夹具，均通过。

另按 contracts 与 local-host README 执行 67 个回归文件，共 971 项。首轮两个 CLI 文件因原生构建中断而缺少 `dist/cli/main.js` 失败；单独完成原有 CLI TypeScript 编译后，这两个文件的 31 项全部通过，最终 67 个文件均通过。较慢的连接器私有状态文件也正常完成（9 项）；未停止或放宽断言。以上为定向与包回归，不替代全量。

`pnpm boundary:check`、`node scripts/check-health-gates.mjs --base origin/main`、公开 API 快照、跨源码／构建混用检查与 `git diff --check` 通过。新包及相关 Host、desktop、server TypeScript 编译通过。两处已有装配根巨大单元记录按实测各增加 2 行，仅追加账号绑定和路由装配，未更改门禁规则或阈值。

当时整体 `pnpm build` 未通过：本机默认 SDK 与 Swift 编译器不匹配；指定已安装的 macOS 26.5 SDK 后，`swift-package` 仍因 BuildServerProtocol 动态库缺少符号崩溃，单独执行 `swift package --version` 同样失败。没有绕过原生构建或写入伪产物，未运行依赖完整构建的全量回归；修复工具链后需补整体构建和全量，才能给出合并就绪结论。

全部验证使用临时 Home 和隔离 Auth D1；主检出、4207 服务与真实 Home 未修改。

2026-11-04 已修复上述工具链阻断：使用经过签名和摘要验证的官方 Swift 6.3.3 完整工具链与 macOS 26.5 SDK，整体基础构建实际编译全部 64 个工作区包及原生助手并通过。激活方式见 [开发环境](../../docs/cli-and-development.md#macos-build-runtime)，未更改系统 xcode-select。账号环境与边界说明见 [中央账号服务](../../docs/horizontal/account.md)。

复现专项联调（先构建 Auth 的 WASM；路径必须显式指定）：

```sh
MOLIS_AUTH_SOURCE=/absolute/path/to/auth node scripts/central-account.test.mjs
```

隔离分支 `codex/work-01-account-foundation` 尚未提交、推送或合入主线。后续从 WORK-04 接入第三方认证；AUTH-11 的存量盘点并行继续。

## WORK-03 验收

- **WUA-10** 入口页与工作台共用产品内表单；邮箱验证后注册、密码登录、+86 验证后自动注册/登录、重发及邮箱找回都调用固定中央协议。受保护 GET 使用显式控制选项，普通 GET 与跨源拒绝不变。证明：`scripts/account-authentication.test.mjs`、`tests/ui-request-client.test.ts`。
- **WUA-11** 发起证明、PKCE、验证/重设证明和 Token 不进入浏览器、动作、插件或 Agent；取消、过期、重复消费、错误步骤、重启及迟到 Token 均不能越权完成。证明：`tests/security-invariants-account-host.test.ts`「S-unified-account-credentials」、`scripts/account-authentication.test.mjs`。
- **WUA-12** Chrome 实际操作入口、邮箱注册与密码登录，1440/1024/390 宽度及深浅色截图无横向溢出；页面关闭清空表单，退出继续使用 WORK-02 会话协议。证明：`scripts/account-authentication.test.mjs`。

真实 Auth + 临时 Home + Chrome 联调：先构建 Auth WASM 和 Work，再运行 `MOLIS_AUTH_SOURCE=/absolute/path/to/auth node scripts/account-authentication.test.mjs`。该显式脚本不进入默认全量，外部投递继续 mock。截图只写被忽略的 `.impeccable/qa/review/account/`。

### WORK-03 页面资源增量（已获批准）

最终构建相对 `origin/main` 的 merge-base `4fd250564`：

| 已有资源 | 原字节数 | 本轮字节数 | 增量 |
| --- | --- | --- | --- |
| arrival.css | 689755 | 690207 | 452 |
| workbench.css | 1194394 | 1194846 | 452 |
| plugin-frame.js | 208033 | 208087 | 54 |
| workbench.js | 1074570 | 1081446 | 6876 |

增量来自账号表单/错误与翻译、弹窗布局和受保护 GET 的控制头选项。已复用现有按钮/输入框样式与请求助手，账号浏览器代码采用 esbuild 压缩并并入既有脚本，无新网络资源、第三方 UI 依赖或重复协议库。对应功能无法在同一资源内进一步等量抵消。用户于 2026-11-05 明确批准以上四项精确增量，已按 AGENTS 的必要增长流程在 `APPROVED_CEILINGS` 中登记旧值/新值并同步实测记录，移除已经用完的旧放行，不改变全局限制。最终资源门禁通过：51 项资源，共 7,408,448 字节；资源门禁自身的 171 项测试也通过。

### WORK-03 最终验证记录

官方 Node / Swift 环境整体构建通过。账号客户端、会话、Host 安全入口、请求助手、浏览器脚本声明与翻译六个专项文件共 97 项通过；真实 Auth WASM/D1 + 临时 Home + Chrome 最终联调通过邮箱注册验证、密码登录、手机自动注册、找回密码、取消及迟到 Token 拒绝。S-unified-account-credentials 明确覆盖同站/跨站 Fetch Metadata 拒绝，未因提供了正确 Origin 而放行。

按修改包 README、安全与合同要求整理的 395 个回归文件中，394 个通过，唯一失败仍为 `tests/security-invariants-knowledge-lifecycle.test.ts` 的 `SYS-01 SYS-02 real Host and SDK stop queued knowledge after delete` 60 秒超时。该项此前已在同一官方环境、干净基线 `4fd250564` 复现（见 WORK-02 记录），没有修改或放宽其断言。Chrome 缺失 framework 引起的环境失败已使用完整测试浏览器逐项重跑通过；安全表文档引用修正后，对应文档门禁也通过。未运行 CI Full suite，不将本轮表述为全仓全部通过。

相对 `origin/main` 的 health、包边界、公开 API 快照、测试源码/构建混用、资源预算与 diff 检查通过。既有页面视觉基线与本轮分别完成 13 项捕获、66 张截图和 22 份样式快照；样式变化均为账号入口启用。5 张像素差异图已检查，其中两张为基线瞬时悬浮提示差异，其余各 6–8 像素；未观察到额外布局问题，不记为零差异。新增账号弹窗的 1440/1024/390 深浅色截图与横向溢出检查通过。

本轮未提交、推送、部署或迁移真实数据。后续按 WORK-04 接入 Google/GitHub 系统浏览器授权与本机回跳；完整资料、绑定及商业管理页面仍按后续任务推进。

## WORK-04 第三方登录与本机回跳

Google/GitHub 使用中央事务和受控 mock。浏览器从账号弹窗打开独立授权窗口，桌面复用既有系统浏览器端口；发起 URL 必须为当前配置的 Auth 来源和对应提供方 browser-start 路径。没有新增桌面 IPC 或任意网络代理。Auth 回到精确 `/account/callback` 后，Host 校验 state、事务、提供方、当前尝试和中央状态，完成 PKCE 换取；原弹窗通过受保护查询更新。回跳只返回纯文本完成/取消提示，不含 Token、控制头、HTML、脚本或外链资源。

- **WUA-13** 两种提供方均可实际授权登录；GitHub 无邮箱身份可用；原页面完成更新，桌面桥只传受控 URL。证明：`scripts/account-provider.test.mjs`。
- **WUA-14**（安全豁免：`C-01`/`C-02`/`D-59`，保留 OAuth 回调严格校验）非导航、错误来源/state/事务、额外字段、重放、取消竞争、重启及不可信提供方 URL 均拒绝；不能安装迟到 Token。证明：`tests/security-invariants-account-host.test.ts`「S-unified-account-provider-callback」、`scripts/account-provider.test.mjs`。
- **WUA-15** 浏览器与桌面桥共用入口和状态，提供取消与打开失败提示；1440/1024/390 深浅色截图无横向溢出。证明：`scripts/account-provider.test.mjs`。桌面桥的浏览器用例模拟既有 native opener 的调用，真实授权和本机回跳保持；不将其表述为 Tauri 安装包端到端验证。

复现：构建 Work 与 Auth WASM 后，运行 `MOLIS_AUTH_SOURCE=/absolute/path/to/auth node scripts/account-provider.test.mjs`，截图写已有的被忽略账号评审目录。

本轮浏览器使用 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`，通过 `MOLIS_WORK_TEST_CHROME` 指定，并为每次测试使用独立配置目录。临时测试版 Chromium 在视口切换后挂起，只有一个按钮的最小页面也能复现；安装的 Chrome 通过同一对照。未因此改产品逻辑、放宽断言或延长超时。

用户于 2026-11-05 批准 workbench.js 在 WORK-03 基础上再增长 1,562 字节（1,081,446 → 1,083,008），相对 merge-base 的累计增长为 8,438 字节。已复用账号弹窗、请求助手和既有 native opener，并压缩到同一个脚本；没有新增资源，其余三项先前批准的字节数不变。一次性上限和实测记录已按该准确数字登记，最终共 51 项资源、7,410,010 字节。

扩展回归发现的两处旧期望已同步：桌面账号入口现在必须为可用按钮；新增 account 服务使 slice 包数量为 15，并单独断言它的成熟度。账号 Host 注释改用 authentication service，避免被 Goals 旧对象名称扫描误识别；Goals 门禁的扫描规则、空名单和断言未变。

基线对照：`tests/model-first-setup.e2e.test.ts` 的首次模型设置用例等待后台知识卡后得到 `pending` 而非 `ready`，同时记录 `knowledge.organize` 的 `ERR_OUT_OF_RANGE`。干净基线 `4fd250564` 使用同一官方 Node、Swift 和安装的 Chrome 复现相同断言；文件内其余三个用例通过。本轮没有修改该功能或断言，将其保留为基线问题。对照用临时工作树已清理，未更改主检出或真实 Home。

最终验证：整体构建、真实 Auth/临时 Home 的 HTTP 与 Chrome 第三方登录联调通过。受影响回归点名 151 个文件；首轮 146 个通过，修正及资源批准登记后复验相关 7 个文件全部通过，合计 150/151 个文件通过（1,930 项通过、上述基线失败 1 项、Grok CLI 未安装的既有可选验证跳过 1 项）。七文件复验同时覆盖资源门禁全部 171 项、安装 25 项、安装依赖链接、桌面入口、Goals 对象隔离、包成熟度和账号 Host 安全入口。

最终工作树的相对 `origin/main` health、包边界、公开 API 快照、测试源码/构建混用、页面资源与 diff 检查均通过。没有运行 CI Full suite，不将本轮定向回归表述为全仓全部通过。未提交、推送、部署或迁移真实数据；后续按 WORK-05 完成个人资料与安全管理。

## WORK-05：个人资料与账号安全

状态：开发与验证已完成；两项既有知识处理测试问题已通过干净基线对照确认，详情见下。

- **WUA-16** 已登录账号弹窗提供昵称、PNG 头像更新和移除；资料与登录方式读取经 `system.account` 动作提供方，中央版本冲突拒绝，保留本机 actor 与 Home。证明：`scripts/account-management.test.mjs`。
- **WUA-17** 邮箱密码、手机验证码、Google、GitHub 均可验证当前账号；绑定新方式须另验证，换绑固定原 binding；不能解绑最后一种可用方式，取消、退出、重启后临时证明不能继续操作。证明：`scripts/account-management.test.mjs`、`tests/security-invariants-account-host.test.ts`（S-unified-account-sensitive-operations）。
- **WUA-18** 页面完成资料、登录方式及改密流程；改密保留当前登录并调用中央撤销其他登录规则；1440/1024/390 深浅色检查，不新增网络资源，外部服务保持 mock。证明：`scripts/account-management.test.mjs`。

资料的固定 HTTP 映射调用同一动作目录，不直接调用 Auth；凭据交互仍只走受保护认证协议。中央合同不变，新增 Work 公开安全 DTO 与 `account.login-methods.read@1`、`account.profile.update@1`，不增加凭据动作或插件专用入口。

资源：用户于 2026-11-05 批准本批 `workbench.js` +8,994 字节（1,083,008 → 1,092,002）；保持 51 个既有资源，其他资源不变。已把该精确值登记到原一次性放行，资源门禁相对 `origin/main` 通过。

最终验证（2026-11-05）：整体构建、包边界、相对 `origin/main` 的健康门禁、公开 API 快照、源码/构建混用、资源与 diff 检查通过。真实 Auth/WASM/D1 + 临时 Home + Chrome 的 WORK-05 资料安全联调通过；原 WORK-02 持久会话、WORK-03 注册登录/找回及 WORK-04 第三方回跳的真实联调再次通过。账号客户端 14 项、会话 23 项、Host 安全 12 项以及动作快照 25 项全部通过。

单进程点名回归 423 个文件，首轮 420 个通过。`tests/action-read-history.test.ts` 对新增账号查询补充了明确断言：本地历史数据夹具没有中央账号配置时必须返回 `account.invalid_configuration`，其他查询和拒绝检查保持；真实登录方式读取由上述 Auth 联调验证。修正后该文件 6/6 通过，合并计算最终 421/423 个文件通过、4,309 项通过、两项未通过、两项既有可选验证跳过（未安装 Grok CLI、未启用公网沙箱探测）。未运行 CI Full suite，不将定向回归表述为全仓全部通过。

两项未通过均在独立、干净的 `4fd250564e8f48577f9f95d041106569773fcd1d` 基线、相同 Node/Swift/Chrome 环境下复现：`security-invariants-knowledge-lifecycle.test.ts` 的删除后停止知识任务在 60 秒超时；`model-first-setup.e2e.test.ts` 的知识卡为 `pending` 而非 `ready`，并伴随 `knowledge.organize` 的 `ERR_OUT_OF_RANGE`。未修改或跳过这两项测试。对照完成后临时基线工作树已清理。

本批未修改 Auth 中央合同或新增数据库迁移，未提交、推送、部署或操作真实 Home。外部服务继续 mock，Tauri 安装包端到端验证、真实投递/提供方与旧账号切换仍待后续阶段；下一批为 WORK-06 租户与成员页面。


## WORK-06：租户成员、交接及平台租户入口

状态：实现与验证已完成，外部服务继续 mock。

- **WUA-19** 个人/多租户选择、租户资料、成员与待处理邀请/交接都来自中央分页接口；切换或关闭使旧页面响应失效，不修改本地 actor 或 Home。停用租户仅显示必要状态，不请求详情和成员。证明：`scripts/account-tenants.test.mjs`。
- **WUA-20** 定向邀请、接受/拒绝/撤销、管理员任命、退出/移除均走同一动作目录；中央验证当前角色、版本及幂等键。普通成员不能邀请或使用平台入口；未知/重复查询、主体注入、错误来源、GET 正文被拒绝。证明：`tests/security-invariants-account-host.test.ts`（S-unified-account-tenants）、上述真实 Auth 联调。
- **WUA-21** 所有者向现有成员发起交接，对方确认后原所有者成为普通成员，原席位保持；移除成员由 Auth 原子结束席位分配。证明：`scripts/account-tenants.test.mjs`，付费夹具由真实中央套餐、订阅和分配 API 创建。
- **WUA-22** 平台能力分别控制创建/分配、列表及启停，普通用户调用同一路由仍由 Auth 拒绝。Chrome 完成双方邀请/交接及平台创建、停用、恢复，1440/1024/390 深浅色检查无横向溢出；手机号切换到账号 ID 清除旧表单格式限制。证明：上述安全测试和真实浏览器联调。

新增 22 个 `system.account` 固定动作，公开 DTO 从原冻结合同生成，API 与动作快照同步更新。没有新增中央业务规则、数据库迁移或任意 HTTP 转发。邀请与成员合同仍只提供中央账号 ID/脱敏目标，界面据实展示，不增加跨账号资料查询。Work 的订阅和席位界面继续由 WORK-07 完成。

资源：用户于 2026-11-05 明确批准 `workbench.js` +8,918 字节（1,092,002 → 1,100,920）。已复用现有账号弹窗、输入和分页助手，浏览器程序压缩到同一资源，无新网络资源；其余资源不变，原一次性上限按精确实测更新。


2026-11-05 WORK-06 最终验证：官方 Node/Swift 环境整体构建、包边界、相对 `origin/main` 的健康门禁、公开 API/动作快照、冻结 Auth 合同、测试源码/构建混用、资源和 diff 检查通过。真实 Auth/WASM/D1 + 临时 Home + Chrome 专项联调通过 WUA-19 至 WUA-22，含停用后的最小状态显示和成员入口拒绝；没有真实外部服务调用。

本批按四个修改包 README 与直接影响范围点名 85 文件，首轮 84 通过。唯一失败是新增 S-unified-account-tenants 安全夹具缺少合同必填 `personalScope`，被客户端按预期判为无效上游响应；补齐夹具后 Host 安全文件 13/13 通过，产品代码与拒绝断言未因此放宽。合计 85/85 文件、1,244 项通过；资源门禁另有 171/171 项通过，最终为 86 个不同文件、1,415 项通过，无失败或跳过。

本轮未运行 CI Full suite，不把定向验证等同全仓全量；前阶段记录的两项知识处理基线问题也未因此视为修复。未运行 Tauri 安装包 E2E，未提交、推送、部署或操作真实 Home/数据库。资源已按本轮批准准确冻结为 1,100,920 字节；下一批按 WORK-07 接入订阅席位及平台变更页面。


## WORK-07：订阅、席位与平台变更验收（2026-11-05）

- **WUA-23** 个人与租户范围真实读取套餐、期限、状态；所有者/管理员管理库存及分配、回收、换绑，成员仅看自身分配。保留分配与历史分开显示，到期不自动清除分配；续期不恢复已结束分配。证明：`scripts/account-billing.test.mjs` 的真实 Auth/Host/Chrome 流程，中央容量与历史规则继续由 Auth 持有。
- **WUA-24** 平台按能力开通个人/租户订阅，选择已发布套餐，分别调整套餐与数量、有效期、续期、停用/恢复；每次修改使用重新读取的版本并确认原因。数量不足、删除仍占用类型均拒绝；先回收再减量。目录为空不提供虚构套餐，首期不收款。证明：上述联调覆盖全生命周期与容量冲突、到期保留和回收后减量。
- **WUA-25** 商业操作从首次 UI 接入即进入唯一动作目录，按固定合同限定正文、查询及来源，拒绝主体注入。普通用户和普通成员不能调用平台/席位管理。平台商业操作记录按权限分页读取；新增库存只读接口不授予席位分配权限。证明：`tests/security-invariants-account-host.test.ts`（S-unified-account-billing）及上述真实联调的拒绝断言。

从 Auth 原始文件同步合同 1.1.0；新增平台订阅库存读取供非成员平台人员按真实容量维护订阅，其余商业规则不变。新增 15 个固定动作，原租户动作与商业动作共用 `management-actions.ts`。不增加数据库或任意转发入口，不改变本地 Home、actor；具体权益展示继续由 WORK-08 完成。

最终验证（2026-11-05）：官方工具链整体构建、包边界、相对 `origin/main` 的健康门禁、API/动作快照、中央合同摘要、测试加载边界和 diff 检查通过。真实 Auth/WASM/D1 + 临时 Home/Host + Chrome 的 WUA-23、WUA-24、WUA-25 流程通过；既有 WORK-06 租户与双方交接也复验通过。1440/1024/390 深浅色截图检查无横向溢出。

85 个 README 必跑与直接影响文件首轮 83 通过。动作错误扫描失败是重命名后旧 intent-to-add 索引仍枚举已删除文件，清理该索引后 15/15 通过；原有项目删除文件首轮清理回执为 pending，源码和断言不变单独复验 15/15 通过，保留首轮记录。最终该 85 个文件、1,245 项通过。工作台 README 要求的额外 10 个浏览器文件中，9 个通过，34 项通过、1 项未通过：`model-first-setup.e2e.test.ts` 的知识卡 pending/ready 断言及 `knowledge.organize` ERR_OUT_OF_RANGE，与前述干净基线已确认问题相同，未修改或跳过该断言。资源门禁 171/171 项、安装一致性 25/25 项通过。合计 97 个不同测试文件，96 个通过、1 个既有问题未通过；1,475 项通过、1 项未通过、无跳过。

用户批准的 +10,408 字节已准确登记：`workbench.js` 1,100,920 → 1,111,328，51 项既有资源合计 7,438,330 字节，其他资源不变。订阅卡片、错误状态与字段共用，减少重复代码后仍需此增量。没有新增网络资源。

未运行 CI Full、Tauri 安装包或部署后的全站 E2E，未提交、推送、部署或操作真实 Home/数据库。外部服务继续 mock，不接支付。原知识任务删除超时问题本轮未纳入上述范围，未视为修复。

## WORK-08：权益动作与来源展示验收（2026-11-05）

状态：功能实现与专项浏览器联调完成；最终回归结果见本节，外部服务 mock。

- **WUA-26** 仅登记现行租户与审计操作。核对旧 `account.features.list`、`account.entitlements.check` 及对应权益入口均不可用，宿主不会向 Auth 发出旧订阅、席位或权益请求。见 `tests/security-invariants-account-host.test.ts` 的 WUA-26。
- **WUA-27** 订阅页显示当前范围的功能决定及个人订阅/当前租户席位来源，按 Work/Shared 目录展示，读取完整分页；101 个功能分批查询通过，不比较不同请求的版本摘要。刷新先清空旧结果，网络失败显示不可确认；到 `validUntil` 自动重新查询，关闭或切换销毁旧页面监听与计时器。本地功能不依赖这份展示缓存。证明：`scripts/account-billing.test.mjs` 的真实 Host/Auth/Chrome 联调。
- **WUA-28** 联调使用真实中央套餐、订阅与席位接口，验证个人与租户功能取并集、来源叠加及独立失效、席位回收与权益变化；同时回归容量冲突、保留分配、版本和角色拒绝。未知租户/功能和主体注入均拒绝，离线不能沿用旧判断。证明：同一联调脚本 WUA-23 至 WUA-28；1440/1024/390 深浅色截图在忽略的评审目录。

新增两个动作，公开 DTO 从冻结 Auth 1.1.0 合同生成，API 与动作快照同步；无中央合同升级、支付或业务入口收费拦截。用户已批准本轮 workbench.js 最多增加 2,374 字节（1,111,328 → 1,113,702），沿用同一压缩资源，其他资源不变。


本轮最终资源实测为 `workbench.js` 1,113,668 字节（+2,340），比用户批准的最大增量少 34 字节；一次性放行和资源记录均按更小实测冻结，51 项资源总计 7,440,670 字节。


最终验证：整体构建、包边界、相对 `origin/main` 的健康门禁、公开 API/动作快照、测试源码/构建混用、资源和 diff 检查通过。真实 Auth/Host/Chrome 联调通过 WUA-23 至 WUA-28，新增 101 个 Work/Shared 功能的分批读取与 Club 功能拒绝验证。

按修改包 README 定向回归及界面必跑合计 98 个不同文件：97 文件通过，1,476 项通过、1 项失败，无跳过。失败为 `tests/model-first-setup.e2e.test.ts` 的首次模型卡片 `pending !== ready`，与前阶段在干净基线复现的知识处理失败一致，本轮未修改或声称修复。首轮历史数据夹具未认识新的中央功能目录查询，补成明确要求 `account.invalid_configuration` 后 6/6 通过；首次命令误列不存在的 `page-assets.test.ts`，已使用实际 `page-assets-budget.test.ts` 补跑 171/171 通过。

CI Full、Tauri 安装包验证未执行；外部短信、邮件和提供方为 mock，未提交、推送、部署或操作真实 Home。后续按 WORK-09 收口，真实旧身份接续依赖 Auth 的 AUTH-11。


## WORK-09：旧状态隔离与 Home 联合验收（2026-11-05）

复用现有中央 SecretStore 命名与 Host 边界，不新增旧凭据读取或数据转换。补充旧 personal 状态拒绝测试，并与 Club 在同一真实 Auth 中完成合成切换及回退；没有修改 Work 产品源码、公开合同或页面资源。

- **WORK09-01** 合成 personal SecretStore、旧 native capability 与浏览器 Cookie 不触发中央登录；无现行控制凭据拒绝访问，旧回调拒绝；重启仍匿名，新会话可以持久恢复，退出重启后不复活，旧材料原样保留。证明：`tests/security-invariants-account-host.test.ts` 的 WORK09-01（S-unified-account-host/S-unified-account-session）。
- **WORK09-02** 两产品重新登录到同一 Auth 主体，资料互相可见；Host 重启保持同一登录，access 失效只刷新一次，重启/刷新不增加用户活动；重启前事务句柄、旧回调拒绝；当前登录退出不影响 Club，全局退出在再次核验时失效。证明：Club 仓库 `scripts/test-account-cutover.mjs` 的 WORK09-02，直接加载本仓库公开构建入口并走真实 Host HTTP。
- **WORK09-03** 已有本地项目、文件和历史 actor 在登录、换成另一中央账号、离线、退出、加入/退出租户及中央回退后保持；其他产品 v1 会话仍可用，不恢复旧凭据或删除 Home。证明：同一联合脚本 WORK09-03 的逐值对照；本仓库 `tests/web-home-isolation.test.ts`、`tests/goal-management-identity.test.ts` 回归。

复现：构建 Auth WASM 与 Work 后，在 Club 检出设置 `MOLIS_AUTH_SOURCE`、`MOLIS_WORK_SOURCE` 两个绝对路径，运行 `node scripts/test-account-cutover.mjs`，遵守本仓库机器 browser 时段。脚本复用 AUTH-11 合成切换工具，创建和清理独立临时 Home/D1，不读取真实个人空间、数据库或浏览器材料；测试权限与审核证据均为夹具，不代表真实存量已审核。

本轮整体构建及账号客户端/会话、Host 安全、Home 隔离、Goals 本地身份和权益查询 6 个文件、71 项通过；联合测试通过真实刷新、重启、跨端资料、邀请/退租户、退出范围与保留历史的回退。未运行 CI Full 或 Tauri 安装包；前阶段已记录的知识处理基线问题未视为修复。Work 本轮无资源增长，也未调整资源门禁。

真实部署、personal 使用情况及完整旧 Client 集合仍未观察；D-09 真实凭据接续与外部服务验收不标完成。未提交、推送、部署或操作真实 Home。后续由 AUTH-12 汇总三仓库证据与剩余待办。

11 月 5 日的 WORK-09 最终门禁：相对 `origin/main` 的健康、包边界、公开 API、冻结合同、测试源码/构建混用、页面资源与 diff 检查通过。51 项资源合计仍为 7,440,670 字节，workbench.js 仍为 1,113,668 字节；无新增放行。


## AUTH-12 证据汇总（2026-11-05）

本轮没有修改 Work 产品源码或合同。6 个账号/Home/身份定向文件、71 项，冻结合同和资源门禁复验通过；同一真实 Auth 下两产品交替开通订阅、分配/回收席位、读取历史和权益来源通过，仍使用临时 Home/D1 与 mock。两端独立会话的权益有效期分别验证，不要求时间戳相等。完整矩阵和源码版本摘要由 Auth `docs/unified-account/acceptance-matrix.md`、`delivery-manifest.json` 持有。

后续内部收尾包括 UAS-08 的全部方式丢失帮助动线、UAS-15 的资源访问合同夹具，以及最终提交/集成 head 的 CI Full 和既有基线问题复核。未执行这些项、真实外部服务、Tauri 安装包或真实数据迁移。本节记录现有证据与缺口，不增加新的业务验收条件。


## K-03 登录方式丢失帮助（2026-11-05）

- **K03-01** 登录和个人资料/安全共用“无法使用登录方式？”折叠说明；可用方式先验证后换绑，仅忘记密码走既有邮箱找回，全部丢失先找回原方式，不提供人工恢复；新账号不自动继承原内容。展开、收起后保留表单、会话和原登录操作。证明：`scripts/account-authentication.test.mjs` 中 K03-01 / UAS-08，真实 Auth、临时 Home 与 Chrome。

新增帮助只有静态说明，不新增恢复接口或资源请求；中文/英文词典同时更新。workbench.js 从 1,113,668 增至 1,114,199 字节（+531），使用同一折叠节点、现有样式及压缩构建；用户已批准最多追加 +537 字节；复用标准折叠标记后再减少 6 字节，按最终实测收紧放行，其他资源不变。验证结果见 Auth 的交付记录；真实外部服务、真实 Home 与存量数据仍未接入。

扩展回归发现账号入口缺少与其他标题栏按钮相同的 `data-slot` 标签：补齐标准按钮/标签标记及可访问名称，复用既有窄屏图标布局。K03-01 增加 390 宽度按钮位于标题栏内的断言；未增加 CSS 或放宽布局断言。2026-12-24 项目列表重做后，账号入口是左下「你」那个圆，断言改为 390 宽度时它在底栏和窗口之内。

本轮定向验证按文件最新结果归并为 33 文件、415/418：K-01 首次模型知识卡仍 pending；项目入口的英文 768 宽度、667 横屏个人空间底栏溢出在干净 `4fd250564` 复现，登记 K-05。按钮标记修复后引导页 14/14、入口 13/15，标题栏裁切已消除，未放宽断言。整体构建、健康与资源门禁通过，未跑本地 Full；最终集成提交的 CI Full 仍待执行。

共用外壳视觉比对已执行：基线与当前各 13/13 采集检查通过；66 图中 4 张分别有 7–11 个像素、最大通道差 1，22 份计算样式快照只差既有账号入口由禁用提示变为启用时的 opacity 0.45 → 1。已审阅差异，未放宽零容差；比较命令按有差异退出 1。报告位于忽略的 `.impeccable/qa/review/visual/k03-compare/`，摘要与日志哈希记录在 Auth 交付记录；临时基线已清理。


## Work 基线失败修复（2026-11-05）

本轮针对 K-01 和 K-05 的三项已复现失败。知识卡与搜索索引 SQLite 语句使用 BigInt 接收整数结果，避免 FTS 内部行号越界让已成功的用量写入表现为失败；不改变表结构、账号合同或真实 Home。入口底栏在 900px 及以下复用已有双行布局，助理在上、操作在下；手机内容区的原 600px 规则保留。

- **K01-01** 首次配置后实际后台模型请求完成、知识卡变 ready；连续修订逐次整理且准确计量，无变化不重复计量，更新及删除成功。证明：`tests/model-first-setup.e2e.test.ts`、`tests/knowledge-cards.test.ts` 的同名注释/测试。
- **K05-01** 英文个人空间入口在各宽度不横向溢出。证明：`tests/project-arrival.e2e.test.ts` 的英文布局用例。
- **K05-02** 横屏、明暗及各入口状态的操作可见、可达、不被裁切。证明：同文件的全状态布局用例；引导页另由 `tests/onboarding-journey.e2e.test.ts` 回归。

直接复验：首次模型设置 4/4、项目入口 15/15、引导页 14/14；知识相关 6 文件 59/59。只修知识卡后的中间轮发现搜索索引相同的整数异常；补齐后 K-02 的排除/删除生命周期也恢复为 3/3，未改变 60 秒超时或安全断言。最终另 52 个文件 590/590，合计 58 个不同文件 649/649；整体构建、相对 origin/main 的健康、包边界、资源及 diff 检查通过。视觉基线与修复版采集各 13/13：66 图中 62 张相同，另 4 张仅 7–11 个像素、最大通道差 1；22 份计算样式只保留此前账号按钮启用的 opacity 变化。零容差比较退出 1，差异已核对，未改变阈值。另 10 张入口明暗截图及几何检查通过，英文 768 和横屏 667 均无溢出。干净基线知识卡文件 11/16、5 项相同搜索越界，修复后含新增回归 17/17。未运行本地 Full；最终集成提交仍需 CI Full。

入口样式表由 690,207 降至 690,165 字节（−42），同步收紧预算及已有一次性上限；其他资源不变，51 项共 7,441,159 字节。仅临时 Home、合成数据与本机模型替身；外部账号服务继续 mock，未操作真实数据。

## T-01 集成与评审安排（2026-11-05）

本批属于账号横向能力及底层授权/存储的集成收尾，不新增账号产品范围。先前批准的实现已按合同与 Host、账号界面、存储基线修复、门禁和文档分为本地提交，再合入核对时的主线 `a00f5ba1ce1db9f13853c8923c6068dac62e643f`；主检出及真实 Home 未改动。当前被验源码基准为 `feab8b3e883fdc0c95240eeb8bc18c52d8c51c86`，最终证据及后续文档提交见 Auth 交付记录。

主线连接器规范已使用 S-108，本分支的七条账号不变量顺延为 S-109 至 S-115，同步测试名称和引用；历史轮次的编号应按当时版本理解。合并保留双方词典条目，现有词典规模记录由 3210 更新为实测 3212。没有放宽安全断言、结构阈值或绕开固定中央合同。

| 资源 | 当前主线字节 | 集成后字节 | 已批准账号增量 |
| --- | --- | --- | --- |
| arrival.css | 689886 | 690296 | +410 |
| workbench.css | 1194525 | 1194977 | +452 |
| workbench.js | 1075120 | 1114749 | +39629 |
| plugin-frame.js | 208271 | 208325 | +54 |

四项增量与本分支前一被验版本相对其原主线的增量逐项相等，仅重定位已批准的一次性放行基点；无新增资源或额外增长。主线其他资源变化保持原值，最终总数 51 项、7442218 字节。

评审与后续 PR 顺序：

1. 门禁放行独立评审，仅转入已批准额度及对应基点核对，不改变门禁算法。
2. FTS 元数据修复独立评审：`7194880aaccc` 的存储 helper、调用点与准确计量测试；窄屏入口样式修复随账号界面提交查看。
3. 账号合同/Host（`8868c71a7167`）后看界面（`664477ef1c2c`），再看主线合并及编号修正；API/动作快照按合同变更规则随消费者一同核对。当前集成分支用于组合验证，推送前按此顺序整理 PR 依赖，未声称每个中间提交均已单独构建验收。

公开影响：新增 `contracts/services/account` 子路径及 `system.account` 提供方的 41 个版本 1 动作；既有 UI 请求选项增加 `control?: boolean`。认证密码、验证码和证明继续只经 Host 窄入口，不进入动作目录；新增管理动作仅对用户开放、从上下文取得本机身份，中央再次判断当前账号和权限。既有插件无需安装第二套账号 SDK，具体付费业务拦截仍未接入。

在途交集已只读核对：#1790 的 storage/包登记/锁文件，#1762 的合同版本/动作快照，#1747 的动作和资源快照，#1788 的英文词典，以及已标停的 #1817 的安全表。未改这些 PR；合并前仍须重新读取主线及其合入状态，不能以本次交集清单替代最终集成。

本轮本地验证完成：按包 README、安全不变量和基线修复选定 297 个具名文件，再补齐合同集合中 30 个未重叠文件，经机器槽串行执行。按文件最新结果归并为 327 文件、3484/3485；账号专项、三仓联合、API/动作快照、构建、健康、边界、资源与版本检查通过，不是本地 Full。

首次 UI 生命周期因未设置专用 Chrome 在启动前失败，补设后在主线与集成版均 3/3。唯一剩余 K-06 是 `tests/security-invariants-sandbox-signed-background.test.ts` 的 RAC2875：确认丢失时请求次数 3、预期 1，干净主线 `a00f5ba1` 与当前版均 18/19，相同断言失败；未放宽断言，根因和修复仍待处理。旧三项基线失败及 K-02 的文件本轮通过。

视觉采集两边各 13/13；66 图完全一致，22 份样式快照仅账号入口 opacity 0.45 → 1。零容差比较退出 1，差异已核对，未修改阈值。报告在忽略的 `.impeccable/qa/review/visual/t01-integration/`。CI Full、Verify、K-06 处置和最终评审仍是 T-01 待办；推送、开 PR 依 AGENTS.md 和用户授权另行执行，准确日志摘要以 Auth 交付记录为准。


## K-06 重试合同接续（2026-11-05）

主线 `c916a1f53` 已按 ASC-53 给 GET/HEAD 增加至多两次重发，旧 RAC2875 仍要求 GET 只发一次。本轮只改 `tests/fixtures/signed-background.ts` 和 `tests/security-invariants-sandbox-signed-background.test.ts`，保留产品行为及安全边界。

- **K06-01** GET 回执持续丢失时严格发送 3 次，保持 trusted unknown、已提交的两条数据库记录与文件，并拒绝继续写失败记录；预发送拒绝不增加请求。证明：签名后台用例的 GET 场景。
- **K06-02** POST 回执丢失只发送 1 次，同样保持 unknown 与数据、不重发、不继续失败记账。证明：同文件的 POST 场景。

本分支修复提交 `c9d6628c271ea812a9c7423b4869cda03aa8fbd6`，三个相关文件 40/40、健康门禁通过。独立评审分支 `codex/k06-background-retry-contract` 基于主线 `d8232983`，仅两个文件；其提交与独立构建/验证记录统一由 Auth `docs/unified-account/delivery.md` 第 9 节持有。没有把它的主线版本或定向结果当作账号分支已重新集成最新 main、重跑全部 327 文件或完成 CI Full。旧轮次的 3484/3485 和原始失败保留作历史证据，远端评审与最终集成验收仍待执行。

## T-01 远端评审与最终集成（2026-11-06）

本轮已将主线 `d82329833844a7dee4c7df56a2d9568b636d9957` 合入账号分支。`action-read-history` 的冲突同时保留账号参数拒绝和主线动作版本 1 的断言；公开 API 与动作快照按构建结果核对，中央合同仍为 1.1.0。整体构建、相对该主线的健康、包边界、67 份公开 API 快照、48 个合同测试文件、资源、版本与逐提交密钥扫描通过。资源仍为 51 项、7,442,218 字节，无新增增长授权。

独立前置评审为 [K-06 #1842](https://github.com/molis-ai/molis-work/pull/1842)、[既有资源放行 #1843](https://github.com/molis-ai/molis-work/pull/1843)、[FTS 整数处理 #1844](https://github.com/molis-ai/molis-work/pull/1844)；中央服务为 [Auth #2](https://github.com/molis-ai/auth/pull/2)，Club 为 [#27](https://github.com/molis-ai/molis-club/pull/27)。前置与账号最终集成的 CI 必须分别绑定实际提交，不能把排队或运行中写成通过；最新运行链接、结果和最终源码摘要统一维护于 Auth 的交付台账。

本轮 11 个定向文件 131/131，六个 Work 账号专项脚本及三端切换/回退联合脚本通过。外部服务保持 mock，账号/租户/订阅/权益验证真实实现；仅临时 Home/D1 和合成数据。未操作真实 Home、真实存量或生产部署，未运行 live。Auth/Club 当前没有仓库 CI 工作流，其本地与联合证据不称为远端 CI。

后续账号 Full 暴露 K-07：K-05 的双行底栏遮挡侧栏撤销控件，干净主线 Chrome 156 对照通过。本轮修复遵循 **T01-LAYOUT-01**：进入页的侧栏和分隔条限制在实际内容网格，手机、横屏和桌面宽度及明暗主题均不能覆盖底栏；原 ISSUE-45 的真实提交、图片摘要和撤销恢复继续通过。证明用例为 `tests/issue-draft-preview.e2e.test.ts`，最终 CI 结果与失败历史由 Auth 交付记录持有。T-01 在最终 head 的门禁、Full 和评审完成前保持未完成。

K-07 的最终本地定向批次 33/33 文件通过，包含 Workbench README 的必跑与界面用例，图片草稿文件 5/5。构建、相对 d8232983 的健康、包边界、密钥扫描和文档引用检查通过；未改提示时长或重试上限。精简选择器后的 arrival.css 为 690,569 字节，比既有额度多 273 字节，用户已批准；放行在独立 PR #1843 更新。主线 #1747 合入后，workbench.css 基点与上限同减 4 字节，批准增量仍为 452；资源清单由脚本重算，51 项共 7,442,391 字节，相对 main 9f00fd0dad 通过。视觉对照 64/66 图完全一致，另两图分别有 8、7 个像素的单通道值 1 差异；22 份样式快照仅账号入口 opacity 0.45 → 1。零容差退出 1 保留，未放宽阈值。

Full 同时发现 K-08：新增 account 包缺少随包分发的 LICENSE。补入与根许可证逐字节一致的普通文件，沿用仓库许可，不改许可条款；`tests/license-materials.test.ts` 2/2、`tests/runtime-payload.test.ts` 3/3 通过。

K-09 为 WORK-03 已启用登录入口后留下的旧断言。**T01-ACCOUNT-ENTRY-01**：项目菜单中的账号按钮可点击，在当前项目打开账号表单，关闭后焦点返回账号按钮；除入口可用状态及提示外，Goals 页面标记不变。`tests/project-home-start.e2e.test.ts` 6/6 通过；`tests/goals-page-golden.test.ts` 70 项通过、2 项按既有设计仅供生成的分支跳过。66 份原快照先与独立构建 main 9f00fd0dad 的输出逐一核对，只对其中 16 份整页快照推导去掉 disabled、替换“暂未开放”提示的预期，再与候选输出逐字节比较；未用候选 RECORD 重录。主线原来的 Goals、项目入口和运行载荷三文件均通过，对照与失败历史保留在中央交付记录。

K-10 为第三方回跳生成了未登记的整页。改为纯文本完成/取消提示，保留缓存、来源、内容类型与 CSP 限制，不增加页面例外。**T01-CALLBACK-01**：两种提供方的回跳只返回无凭据的 `text/plain`，原账号弹窗恢复登录；拒绝路径与取消、重启行为保持。`scripts/account-provider.test.mjs` 的真实 Auth/Host、mock 提供方、浏览器弹窗和桌面桥通过；Host 必跑与相关 59 文件 653/653，含原整页门禁和 S-112；相对 main 637a4c841 的健康门禁通过。

K-11 为 `account-session` 和 `security-invariants-account-host` 同时进入产品子集及必需安全作业，违反原 CI 去重规则。仅移除产品子集里的重复登记，两文件仍由 `pnpm test:security` 的准确文件名及 `security-invariants-*.test.ts` 模式执行，客户端测试保留在产品子集；未改工作流、测试、断言或重试。规划与执行器 36/36，干净主线规划对照 17/17。首轮账号 Full 16 分片已收齐：1,650/1,657 文件通过，7 个持续失败文件对应 K-07～K-11，另 5 个文件首次失败、重试通过；57 个 macOS 文件被 Linux 排除。七个持续失败均已按本地证据逐项修复，仍须等待最终 head 的 Full。

最终候选准备时，#1842 已进入 main；#1843 新 head `e4a587007` 的 Verify 通过后按用户授权重新入队，#1844 同样获准入队。隔离账号树提前合入 #1843 队列的准确提交 `31cad5be9809c22d7b393685715c073a63e994ae`（含前序合同/SDK 及 FTS 修复），形成源码基准 `3634b5b8810bcd7748a07c7976fd13f1720437c3`，无冲突、无新增功能修改。该组合的整体构建、包边界、健康门禁与资源检查通过；45 个合同/SDK/账号文件 765/765、六个 Work 账号专项脚本、Club 全账号浏览器链路及三端合成迁移/回退联合验证通过。资源仍为 51 项、7,442,391 字节，中央合同仍为 1.1.0。队列候选尚须确认实际进入 main；上述本地结果不代替最终候选的远端 Full 和 Verify，准确被测 SHA、运行链接、失败历史与完成状态仍由中央交付记录维护。

候选 `c235037f4` 的 Full 又发现 K-12：`chrome-inner-scroll.test.ts` 保留修复前的 `.arrival` 声明文本和 600px 双行底栏断点。干净 main `637a4c841` 的原文件 4/4，通过候选同文件复现 3/4；仅将两处预期同步为 T01-LAYOUT-01 所需的 `position: relative` 和 K-05 已采用的 900px 断点，原高度、网格、内部滚动断言全部保留。修复复验三个文件 12/12，含图片撤销与六种窗口尺寸的明暗主题真实点击，未修改产品样式、资源、重试或超时。该轮 CI 的失败记录保留，后续候选须重新完成 Full。

K-13：候选 `c235037f4` 的 Full 第 13 分片首次执行在 Frame 成果预览断言读到“正在打开…”；重试期间到达作业 45 分钟截止，重试无结论。原测试先等 `.artifact-facts` 出现，再经另一次 CDP 请求读取，而 `drawFrame()` 会重建引用卡并异步读取预览。该产品路径和原测试与干净 main `637a4c841` 一致，两边本地原文件均 3/3，不能声称本地复现或第二次持续失败。**T01-FRAME-01**：`tests/workbench-frame-container.e2e.test.ts` 在同一次浏览器求值内等待并取得就绪预览、内容与禁止控件快照，防止两次观察间重绘；原内容、禁止操作、活动页面和展开数断言不减，等待仍 10 秒、测试仍 90 秒。修复复验 3/3；只改测试，不改变产品渲染、资源、CI 超时或重试策略，最终 head 的 Full 仍须独立完成。

## T-01 前置合入后的最终核对（2026-11-06）

#1842、#1844、#1843 均已实际进入 main；后两项最终队列 Verify 为 `42103565729`、`42116972915`，合入提交为 `a5b5e0575`、`be628562d`。#1843 旧队列曾因 Chrome 调试进程未启动失败，保留该环境记录；最终队列中同一浏览器文件 27/27，安全分片 143/143。资源放行临时工作树与已保存在本分支历史中的本地分支已清理，远端分支未删除。

已集成实际 main `3a6b292efbc96241978eabed4951e5f8903ecc9c`，包括共享 SDK、连接器切换与升级规则。安全表冲突保留更新后的 S-108 和全部账号 S-109～S-115；旧队列带入、仍未合入的 #1847 三份文档恢复为实际 main 内容，避免混入本任务。源码基准 `db232b61a06bb8ea3f65ff550156ce4a8690b3f8` 的整体构建、边界、健康与 68 份公开 API 快照通过，资源仍为 51 项、7,442,391 字节。定向与联合复验结果、最终 head 的 Full/Verify 及准确交付提交继续记录在 Auth 交付台账；本段不将已启动或旧候选检查记为最终通过。

上述组合定向复验 61 文件、891/891，通过六个 Work 账号专项、Club 全账号浏览器与三端切换/回退脚本。版本核对为 0.3.0、64 个私有工作区包 0.0.0、41 个存储声明一致；逐提交密钥扫描通过。全部使用合成 D1、临时 Home 和外部 mock；本地完整日志与源码基准进入中央验证记录，随后固定本次文档提交作为 CI 候选，不用文档后补提交改变被验 head。

## T-01 开发流水线调整后的主线复验（2026-11-06）

Auth、Club 开发分支已改为只运行构建与测试；Cloudflare 非生产分支自动构建关闭，纠正记录已推送。Club 的新 GitHub 作业因账户账单/额度未启动，用户明确要求暂不作为本轮阻塞项；保留失败事实及本地合成验证，不记成远端通过。

本分支现已集成实际 main `2e973052234c076b4a3f13d86023193ed748ae75`，源码组合为 `d8d41cf42f9a0e9fba67cc53690216734d2da019`。唯一文本冲突是资源清单，已用整体构建实测处理。主线新增模型列表及插件标签图标后，workbench.js 基点为 1,077,514，沿用已批准的账号增量 39,629，实测 1,117,143；workbench.css 基点为 1,194,792，沿用 452，实测 1,195,244。两条一次性放行只更新准确基点，不新增资源或扩大批准增量；其余资源随主线与实际构建核对，总计 51 项、7,445,327 字节。

该组合已完成整体重建、相对上述 main 的健康/边界/资源门禁、68 份 API 快照、版本核对及逐提交密钥扫描。固定本次说明后的提交作为新的远端候选；102 个具名定向文件、六个 Work 账号专项与 Club 浏览器/切换回退联合验证、最终 head 的 Verify/Full，完成后统一在 Auth 交付台账记录，运行中不视为通过。旧 `9cf6fe623` 成功记录保留为历史，不替代本次组合。全程外部 mock、合成 D1 与临时 Home，无真实数据、上传或部署。

## T-01 新主线组件板与文案接续（2026-11-06）

候选 `f5c690d5f` 的 Verify 已通过；Full 在 `touch-targets.e2e.test.ts` 和 `fill-message.test.ts` 持续失败。两个原文件均在独立安装、构建的干净 main `2e9730522` 复现：前者 4 项中 2 项失败，普通菜单为 34px，新增说明菜单为 56/74px；后者 2 项中 1 项失败，模型数文案没有单复数变化。这两项与账号实现无关，原始结果和最终 CI 仍在中央交付记录保留。

- **T01-MENU-01（K-15）**：普通菜单精细指针高度仍精确为 34px；UIC-04 新增带说明项须增高且完整显示说明，不得裁切。手机和平板全部菜单仍不小于 44px，带说明项同样不裁切；明暗主题均验证。证明：`tests/touch-targets.e2e.test.ts`，未修改样式、等待或重试。
- **T01-MODEL-COUNT-01（K-16）**：模型列表英文数量 0/1/2 分别显示 models/model/models，Host 与浏览器使用同一填充合同；原全词典扫描继续生效。证明：`tests/fill-message.test.ts`。仅修正文案，不降低断言。
- **T01-TAB-COUNT-01（K-16）**：导航组件板的英文数量 0/1/2 分别显示 tabs/tab/tabs，Host 与浏览器一致。主线 #1852 同时带入此项遗漏，独立构建 main `242d75d03` 的原 `fill-message` 文件 1/2，明确列出模型与标签两处；原模型文案修复后，集成树继续检出标签项。证明仍为 `tests/fill-message.test.ts`，原词典扫描不放宽。
- **T01-MOTION-01（K-17）**：微交互夹具先绘制初始状态，再触发受测动画；与真实页面同为标准文档模式。原动画中间高度、反向、内容增长、隐藏焦点和减少动效断言继续生效。证明：`tests/visual-mechanisms.e2e.test.ts`。原文件在候选和干净 main `242d75d03` 均为 6/7，单补文档声明仍失败；进一步合成对照确认标准模式立即展开仍 hidden、高度 0，先经历初始绘制后，两种文档模式均 visible、高度 78，并捕获 11 个递增高度。只补夹具模式与初始两帧绘制，不改产品样式、既有超时或重试。
- **T01-ACCOUNT-READY-01（K-18）**：账号浏览器脚本先等待引导页现有 `aria-busy=false` 状态，再查找和点击离开按钮，保留真实点击和后续全部账号断言。`account-management` 原脚本在初始按钮被客户端重绘替换时报告 Unavailable；同类初始化的 provider/tenants/billing 脚本同步等待该状态，不增加重试或固定延时。证明：四个对应账号专项脚本。
- **T01-STYLE-ORDER-01（K-19）**：07-S0 新增的底栏分区样式在原底栏与助手样式之间装配，四份样式都在完整规则之间结束，输出的分区样式同样保持该顺序。`tests/design-system-giants.test.ts` 原 RAC-371 仍只期待三份样式；干净 main `242d75d03` 和账号候选 `db1cafd2d` 均为 2/3、同一顺序断言失败。只同步准确的四段顺序并补齐分区规则与输出检查，不改产品样式、构建、门禁、重试或超时。修正后本文件 3/3，与视觉基础、控件语言、入口组件合计 4 文件 60/60；最终提交的 CI 另验。
- **T01-NAV-FADE-01（K-20）**：图标标签及钉住标签的名称复用设计系统唯一的 `craft-fade-in`，保持 130ms、原曲线与 0→1 透明度。`one-motion` 在干净 main `242d75d03` 与账号候选均为 3/4：#1852 的独立 `tab-name-in` 违反现行 Motion 规则。删除重复关键帧并替换两处引用，不增加例外。`tests/board-navigation.e2e.test.ts` 在两张实际样式表及明暗主题下读取 CSSAnimation 的名称、透明度关键帧和时长；原三宽度、中英文、几何与交互断言保留。

K-20 最终整体构建后，Workbench README 与动画/资源相关 22 文件 337/337；专用 Chrome 程序副本配独立临时配置，导航板 1440/1024/390、中英文与明暗截图留在忽略的评审目录。整个账号分支与干净 main `614e57a29` 的视觉采集各 13/13，66 图中 64 相同、另两图 8/7 像素且最大通道差 1，22 份计算样式仅保留已有账号按钮 opacity 0.45→1；零容差比较退出 1，差异已核对，未调阈值。arrival.css 减 38、workbench.css 减 36，其余资源不变，51 项合计 7,458,788 字节；既有放行上限同步收紧，无新增额度。相对集成基点的健康门禁通过，最终 head 的远端 CI 由中央交付记录持有。

随后集成实际 main `242d75d038f10b7347c364d7b8ed39f986b05c19`（#1852 导航组件板），合并保留导航板和账号客户端的构建步骤。资源沿用既有账号额度：arrival.css 在主线 693,169 上加 683，workbench.css 在 1,204,497 上加 452，workbench.js 在 1,077,514 上加 39,629，plugin-frame.js 在 208,271 上加 54；无新增资源或额度。整体重建后重新测量及运行具名回归，实际结果、精确候选和远端 Full/Verify 由 Auth 台账持有，不沿用旧候选的通过结论。


## T-01 服务连接组件板主线接续（2026-11-06）

主线 `733e5da73`（#1862）与账号分支仅在 Workbench 构建入口冲突；合并 `e9420b8c6` 保留服务连接组件板和账号客户端两边的步骤。整体验证发现新增英文仓库数量未使用单复数合同，干净主线原 `fill-message` 同样失败，并继续报出已在本分支修复的模型与标签计数；原全词典断言不修改。

- **T01-REPOSITORY-COUNT-01（K-21）**：服务连接组件板的个人与团队账号，在仓库数量为 0/1/2 时分别显示 repositories/repository/repositories，Host 与浏览器一致。证明：`tests/fill-message.test.ts`；只修正两句翻译并补明确用例，不改变合同或门禁。

组合验证两轮出现 Frame 重复读取，第二轮同时命中 Feed 点击和成果相机同步。干净主线一次 3/3、页面诊断运行通过均未消除原失败。改用被动网络事件后再次复现，额外 Feed 读取的调用栈为 `refreshBoard → applyUiState → setDesktopWorkSurface → sync → applySurface → drawFrame`，来自夹具前期写入引起的页面刷新。

- **T01-FRAME-CURSOR-01（K-22）**：平台日志游标与 Goals 插件日志游标各有序号，不可比较。页面只在实际应用刷新后记住当次平台游标，后台轮询和 attention 通知都与此进度比较；不改 Goals 的事实游标。测试从真实 Host 读取当前平台游标，等页面实际消费至少该序号，再测相机交互；不伪造状态、不关闭刷新、不加固定等待。保留单次点击读取、相机同步后的节点与请求数、持有真实首次响应、身份改变拒绝以及版本 1→2 全部断言，原等待与 90 秒时限不变。证明：`tests/workbench-frame-container.e2e.test.ts`；原等待 Goals 游标追上平台游标会超时的诊断也保留，临时诊断已移除。

- **T01-BOARD-CURSOR-01（K-22）**：第一次实际同步完成后进入 Feed 刷新实验，原无刷新控制、真实 Goal 写入、自然 attention 通知、持有并检查真实响应、只提交一次刷新与菜单保持全部继续成立；`tests/feed-source-menu-refresh.e2e.test.ts` 的原断言不删。`tests/workbench-pane-feed.e2e.test.ts` 与 `tests/workbench-hidden-refresh.e2e.test.ts` 继续验证新写入和隐藏后恢复，不以停止轮询消除重复请求。

### K-23 主线服务连接状态文案

集成主线组件板后，状态说明与账号取消按钮共用了“取消登录”，却分别翻译为 Sign-in cancelled 与 Cancel sign in。状态说明改为“登录已取消”，按钮保持原动作语义；既有翻译扫描与 `tests/i18n.test.ts` 校验无冲突。翻译表的已登记单元按合并后 3,214 行更新实测大小，门禁规则不变。

### K-24 刷新后的目标图加载顺序

先恢复页面再把目标图标记为未加载，会使聚焦工作区保留旧图且无后续请求。现先标记需要更新，再由原页面恢复流程加载；不改变后台轮询、超时或读取合同。

- **T01-GRAPH-REFRESH-01** 聚焦工作区收到真实新增 Goal 的刷新后，目录和图都包含新事实，当前 Goal 不变，刷新不写回业务数据。证明：`tests/goals-refresh.e2e.test.ts`。

### K-25 连接卡多行选项的图标对齐

新主线连接卡允许账号说明换行，但前导图标仍对齐整段中点。将该卡的选项内部按首行对齐，完整保留文字和外层按钮布局；仅更改组件的内嵌样式，不新增网络资源。

- **T01-CONNECTION-CHOICE-LINE-01** 连接卡账号说明换行后，图标仍在首行中线上；浅色、深色、紧凑和手机模式均按原 VUX-46～50 对齐规则校验。原证明 `tests/visual-order.e2e.test.ts` 已随 `113-2` 退役（用户 2026-12-06：只看样子的浏览器测试不留），改由评审看。

### K-26 桌面看板列在页面切换后的展开状态

最终候选 `88f595b3b` 的 Verify 通过，Full 为 1,665/1,666；`page-interaction-flow.e2e.test.ts` 的真实隐藏看板展开状态检查持续失败。本机同一文件在候选为 2/3、干净主线 `20bdb4c16` 为 3/3。Goals 的列展开监听遗漏捕获阶段，收不到不冒泡的原生 `toggle`；点击其他入口时，共用浮层关闭逻辑会将绝对定位卡片所在的列关闭。由 Goals 自己捕获并恢复桌面列，继续按看板容器宽度判断，手机仍保留用户折叠。

- **T01-KANBAN-TOGGLE-01** 桌面看板经真实 Dock 点击切走、隐藏及重新显示后，列保持展开；看板隐藏刷新后卡片可读，手机折叠仍保留。证明：`tests/goals-kanban-visibility.e2e.test.ts`。原 `tests/page-interaction-flow.e2e.test.ts` 的隐藏浮层与 Escape 断言保持不变。

### T-01 存储与共享 SDK 主线接续

集成 main `a942bd9c3`（#1790）时，保留 storage 统一持有 SQLite 驱动、test-kit 的公开测试入口及共享 SDK 辅助函数。六处冲突中，包边界目录保留账号包及主线最新条目，spec 索引跟随主线归档；三份测试同时保留账号分支已有的更严格断言和主线新增的菜单高度约束。没有恢复根目录的驱动依赖或为账号模块增加私有存储路径。

资源重新实测为 51 项、7,466,995 字节，比前一候选少 40 字节。主线已包含 K-20 的样式缩减，不重复扣减；既有绝对放行上限不增加，workbench.js 另缩小 2 字节至 1,124,892。存储与 SDK README、账号、安全及冲突文件的具名回归，以及本提交对应的 CI 结果由 Auth 交付台账持有；前一候选的通过记录不代替新合并版本验证。


### K-27 连接设置键盘用例的面板就绪条件

候选 `356fdaa3a` 的 Full 第 11 分片在连接设置的链接焦点断言失败，原一次重试刚开始便触及作业时限。原用例在当前候选与干净主线各 1/1；持有重新打开会话的真实读取响应后，旧断言可稳定复现 0/1：链接已在 DOM 中，但面板仍隐藏，异步读取完成后才显示并设置输入框焦点。测试现明确等面板中的链接可见再检查键盘使用，不更改产品逻辑、断言、120 秒时限或 CI 重试策略。

- **T01-CONNECTOR-FOCUS-01** 持有真实响应时面板仍隐藏；释放后原链接可见并可获得焦点，Enter 打开原授权请求。原请求保留、秘密不泄露、取消和 hold/恢复等断言全部保留。证明：`tests/connector-setup.e2e.test.ts`。

管理员反馈后的接续基点为 main `7fcec863c`：合入 storage/SDK、稳定摘要与 IM/Memory 合同、CI 分片及连接失败提醒。上述七个冲突文件均已解决；保留双方有效断言，资源由整体构建后 `--update --base origin/main` 生成，51 项共 7,467,568 字节。workbench.js 为 1,125,465 字节，对主线仍为已批准的 +39,618；新增的 573 字节来自主线 #1870，无新增账号额度。K-27 的真实响应延迟复现为 0/1，补齐可见条件后 1/1；产品代码、120 秒时限、原焦点及 Enter 断言均不变。按最终提交推送验证并请 owner 评审共享合同与门禁；分支保护的 Verify 与仓库要求的共享核心 Full 分别记录，不混作同一个门槛。


### T-01 模型设置与 Manifest 主线接续

随后主线 `a4bd94b12` 合入 `task_subjects` 合同及模型/Images 设置，四处冲突已保留双方内容：工作台构建同时包含模型进度与账号客户端，翻译巨大单元元数据对应门禁实测的 3,215 行，资源仅按构建实测刷新。51 项共 7,477,607 字节；workbench.js 为 1,129,189，相对新主线仍为已批准的 +39,618，账号 CSS 与 plugin-frame 增量也未变；主线自己的设置/Images 增量不重复申请账号额度。

历史候选 `e451337fe` 的远端 Verify 与 Full 已通过：Full 精确检出该提交，16 片共 1,671/1,671；11/16 为 105/105、33 分钟。Issue 草稿浏览器用例一次既有重试通过，初次导航后 child execution context 丢失的诊断保留。Verify 检出的是 GitHub 对 main `67b5ca2f2` 的合并树，与 e451 的树不同。上述历史证据不替代此次主线接续后的最终提交检查；owner 评审与后续 CI 以中央交付台账为准。

### T-01 Personal 主线接续

接续 main `10322f83b`，解决 23 处冲突。Personal 空间入口与 Molis 账号入口分别处理，统一账号回跳进入当前 Home 的原有事务与来源校验。七条账号安全不变量使用主线的独立语义记录。41 个动作及账号合同、会话格式登记进统一版本表，保留原值。16 个页面金样移除新增账号按钮后与主线哈希和长度完全一致。

使用 Node 24.15、Swift 6.3.3 和 macOS 26.5 SDK 独立构建主线和候选。51 项资源共 6,821,172 字节。工作台脚本 904,593 → 943,871（+39,278），工作台样式 +450，到达页样式 +656，插件框脚本 +27，均在既有批准范围内。账号脚本与原工作台脚本分别合并重复字符串，仍使用同一已发布资源路径。增量按主线新格式登记在 账号资源许可（历史 `tooling/gates/page-asset-allowances/unified-account.json`，已于第 100 批退役）。

`0efd96ab` 的 Verify 与 Full 16 片通过，11/16 为 105/105、26 分钟。新候选按当前主线的 32 片 Full 流程重新验证，并提交 owner 评审。联合验证只使用临时 Home、合成库和 mock 提供方。

### K-28 项目选择页窄屏标题栏

`47424e14` 的 Verify 通过，Full 10/32 两次复现 390px 下标题栏控件裁切。本机独立 Chrome 复现相同的三个裁切元素。将原有标题栏字标折叠阈值从 360px 调整到 420px，保留品牌图标和两个账号入口。51 项 Host 下发资源字节数保持与上一候选一致。

- **T01-ACCOUNT-ARRIVAL-01** 中英文的项目选择页在原有屏宽和主题组合下，标题栏控件不重叠或裁切，并保留键盘导航。证明：`tests/project-arrival.e2e.test.ts` 的 15 项用例均通过，其中窄屏和浅深色布局断言保持原样。

`b3ad47dc` 的 [Verify](https://github.com/molis-ai/molis-work/actions/runs/42407308527) 与 [32 片 Full](https://github.com/molis-ai/molis-work/actions/runs/42407328645) 均已通过。10/32 中项目选择页 15/15，11/32 为 47/47。后续主线接续需要重新验证。

### T-01 安装登录与当前 Home

接续 Personal 安装登录和 Home 选择后，统一账号只绑定当前 Home 的单空间 Host。Personal 安装入口处理其原有回跳；统一账号的事务回跳只转发给已选择且仍有效的 Home。租约在读取完成后和中央写入前重查，`tests/security-invariants-account-host.test.ts` 的 WUA-04 断言等待身份验证时换出 Home 会拒绝资料写入。联合验证使用合成 Personal 登录、临时 Home 和 mock 中央提供方。

接续 main `ad25b414e` 后，66 条页面记录逐条核对：16 张项目页移除统一账号按钮后完全符合主线的哈希和长度，其余 50 张不变。独立构建实测 51 项资源，共 6,884,008 字节；工作台脚本 +39,251 字节、工作台样式 +450、到达页样式 +656、插件框脚本 +27，均在原批准范围内。

- **T01-CALLBACK-02** 桌面系统浏览器与 Work WebView 不共用 Personal Cookie。只接受由可信桌面会话发起、仍属于当前 Home 和租约的待完成第三方回跳。Host 继续核验精确 URL、事务、state 和中央结果；错误 state、普通网页的无 Cookie 回跳、换出 Home 后或重放均拒绝。不通过回跳授予浏览器 Personal 会话。

隔离联调以实际 Work 监听器、Club BFF、Auth WASM 和合成数据通过普通网页与桌面 WebView 两种入口。桌面模拟分别使用 WebView Cookie 与独立系统浏览器，核对正确回跳、伪造 state、重放和切换后的拒绝。两端登录返回同一 Auth 用户、各自独立会话；退出 Work 后 Club 仍登录。另用临时 Home 和 D1 验证资料、租户、订阅、席位、权限和旧数据保留。此处是候选验证，合入后仍需从 main 复验。


## 2026-11-09 V2 全面统一（实现与本地验收）

用户已批准一次完成 Auth 与 Work 的 V1→V2 统一，并要求完成后跑全量回归；未上线，不考虑 V1 的客户端、Token、Cookie、Team 或 VIEWER 兼容。自助创建租户默认开放，策略和平台权限由 Auth 持有。此任务是独立的账号迁移，不把历史防腐协调批次的验证记录当作本次证据。推送、PR 与部署仍未获授权。

安装用 `MOLIS_WORK_ACCOUNT_CONFIG` 的固定客户端与加密 SecretStore 记录；新登录先在内存候选会话中完成 V2 身份验证，成功后持久接手。取消或失败保留原账号；新浏览器只能证明并附着现行用户，不能换号。原生能力、一次性附着票据、页面 cookie、Home 控制令牌和 A/B/A 的旧进程隔离继续沿用 ASR。全局退出与当前退出都经过同一页面准备协议，Home 不接受绕过准备的借用会话退出。同步服务通过 V2 查询用户与会话，仍使用原归属元组，不修改插件业务。

- **V2U-01** 无 V1 账号请求；错误环境、客户端和已退役入口拒绝。证明：`tests/personal-auth.test.ts`、`tests/account-client.test.ts`，Auth `routes.test.ts`。
- **V2U-04** 安装与 Home 使用同一 V2 当前身份；候选验证成功后才获得 Home，换号/取消/释放失败/原生与浏览器隔离不回退。证明：`tests/personal-http.test.ts`、`tests/personal-auth.test.ts`、`tests/space-surface-account-race.test.ts`、`tests/account-process-connection.test.ts`。
- **V2U-06** 自助租户创建走同一动作目录；由中央决定创建策略及所有者，不由输入伪造、不附送商业权益。证明：Auth `tenant-creation.test.ts`，Work 中央管理映射与浏览器专项。
- **V2U-07** Cookie、控制证明、当前租约、取消与退出均拒绝迟到结果，密钥/Token 不回传浏览器。证明：`tests/security-invariants-account-host.test.ts`、`tests/personal-auth.test.ts`、`tests/space-surface-account-race.test.ts`，Auth `web-session.test.ts`。

本轮实际命令、最终源码核对、失败复验与基线对照见 [V2 回归记录](v2-regression-20261109.md)，不沿用历史通过结论。

2026-11-09 首轮验证（追加清理前，服务凭据随后移除）：Auth 全量（合同 7、Rust 16、Worker/WASM/D1 111、Web 1、SDK 2）与最终构建通过，包含 Cookie/CSRF 原子轮换及中央会话失效后的恢复。真实页面 11 组验收通过，覆盖注册、自助租户、资料、再次验证、绑定、改密、应用/客户端管理、服务凭据、用户与授权、撤销后重新登录及退出；补修了旧双列样式影响新页面页头的问题，核对 1440/1024/390 截图。Work/Auth 安装联合验收通过同一 V2 会话、A/B/A、本地内容归属、重启、原生附着和旧 Cookie 拒绝；管理、租户与商业专项通过，提供方与投递为 mock。

预检修正了测试夹具：重启用例使用独立 HTTP 连接；安装夹具按安装入口与 Home 分别选择控制令牌。全部原断言保留。修正后的账号 HTTP 11/11 和打包的新装/运行/重启/卸载/升级通过；依赖安装夹具的用例重新纳入最终全量。

最终全量完整执行 1,879 个不同文件，固定 Node 24.15 / pnpm 11.9 / 专用 Chrome 156.0.8078.80 独立测试副本，626/627/626 三份、每份 `--jobs 1`；此前批次不累计。原始结果 1,866 文件通过、13 失败。按用例要求补齐 headless 引擎和 Rust/WASM 工具，并复验时序失败后，最终为 1,874 文件通过、5 失败；这 5 项均已在同提交的干净基线复现。不是全绿或发布完成。

全量期间源码摘要保持不变。全量后仅补齐两处测试预期：无账号配置的动作扫描必须拒绝新的租户创建策略读取；V2 登录完成必须返回 JSON 成功，并继续断言迟到取消不能影响新账号。动作扫描 6/6、换号准备 12/12 通过，金样恢复/读取/重启断言也通过；金样仍有提示词使用记录的生成次数差异，干净基线的原慢时序夹具复现相同差异。没有放宽业务断言或为基线失败修改业务模块。

页面资源审查：固定 Node 24.15 / pnpm 11.9，与真实 merge-base `e05887d142b849a70171be18bf5849e5587225f0` 构建相比，workbench.js 因两种退出范围转交净增 193 字节，其他资源未增加。使用本任务独立增量记录，未调整预算、门禁或复用历史批准，不涉及新增资源或超过 10 KB 的批准边界。


### 2026-11-09 追加：删除无消费者的 V1 残留

状态：Auth 删除服务凭据页面、中央/BFF 管理操作、SERVICE_READ/WRITE 能力及旧建库表，Work 同步中央合同原始字节、摘要、生成 DTO 与公开 API 快照。清理验收由 Auth 的现行方案持有，Work 在此记录消费端改动和验证证据。

- 已移除的服务管理操作在 Work 端必须在网络请求之前拒绝；证据在 `tests/account-client.test.ts` 的原有固定操作与拒绝断言中。Auth 另验证旧请求拒绝、不写审计或业务记录，以及页面无服务凭据入口。
- 全新临时 Auth 库不创建旧会话、Token、授权、成员、邀请或服务表。Auth schema 测试拥有此断言；本次不操作已有实验库、真实 Home 或主检出。
- 中央能力收敛为 14 种，Work 快照、DTO、摘要与公开 API 一致；V2 用户会话、本机控制令牌及原生附着票据的拒绝边界保留。Work 账号相关 6 文件及专用 headless 3 文件已通过；修改后完整回归已执行全部 1,879 文件：原始 1,872 通过、7 失败；首次引导 14/14、插件方法运行时 11/11 原断言复验通过后，1,874 通过、5 个已知基线失败保留。冻结源码摘要完成后相同；证据见 [追加清理回归](v2-regression-20261109.md#追加清理后的完整回归)。首轮结果没有代替本轮验证。

本次不实现本地外部依赖 mock 环境，不修改插件业务处理。


<a id="account-window-criteria"></a>

### 账号窗口与消息重连的验收标准

- **WUA-35** 重连仅接受原页面和原账号租约，离开的页面及已撤销的租约不能重建参与者。嵌入草稿随页面参加退出准备；失联或拒绝保存时取消当次退出。
- **WUA-36** 安装登录完成后原窗口查询服务端，待账号及环境就绪才进入工作台；已有查询在途时再刷新一次，通知不可达时保留原轮询及返回入口。

2026-11-09、11-10 的详细交付记录沿用当日标签 ASR-09、ASR-10，分别对应这里的 WUA-35、WUA-36。[账号切换规范](../archive/account-switch-refresh/spec.md#验收标准)另有同名编号，分别验证插件和连接隔离、退出清理与离线连续性，各自的历史证据仍归原文。

### 2026-11-09 退出登录消息连接修复（ASR-09）

状态：实现完成，账号专项验证通过。用户批准安全自动重连、页面生命周期、父窗口统一协调和中文提示；完整全量回归按用户要求留到最终提 PR 前。

- [ASR-09](#account-window-criteria)：消息流使用服务端页面登记绑定原账号租约；连接重试不得通过当前 Cookie 为旧页面取得新账号租约，A→B→A 也拒绝旧绑定。每 10 秒心跳，35 秒无消息重建连接，重试间隔从 500 毫秒退避到 10 秒。连接恢复发送当前完整准备状态；准备过程中失联仍取消当次操作，不静默略过草稿确认。
- [ASR-09](#account-window-criteria)：同源平台子文档向父文档登记保存、取消和释放回调，不再单独登记服务端页面或建立账号消息流；不改变不可信插件的隔离。子文档加入、离开会使正在进行的准备取消，子文档拒绝保存也拒绝父窗口退出。
- [ASR-09](#account-window-criteria)：已离开的页面保留至原账号租约撤销的离开标记，拒绝晚到状态请求重新登记；离开先于首次状态登记到达也不留下幽灵参与者。确实失联、无法确认已离开的文档仍保留草稿保护，不按超时默认为已保存。
- [ASR-09](#account-window-criteria)：连接诊断通过 Node `diagnostics_channel` 的 `molis-work.account-pages` 发布登记、连接、断开、离开与取消事件，只含页面 id，不含绑定值、Cookie、身份或业务正文。

证据：`tests/account-refresh-pages.test.ts`、`tests/space-surface-account-race.test.ts` 验证绑定与迟到注销的拒绝；`tests/account-cache-isolation.e2e.test.ts` 驱动真实浏览器和本地 Host，只模拟中央 Auth，验证断连后原页面恢复、单窗口单消息连接、子页面保存和退出。


[ASR-09](#account-window-criteria) 验证结果（2026-11-09）：整体构建通过；11 个账号相关测试文件共 89 个用例均通过（初轮两个夹具按新协议修正：等待重连的新消息流、离开后使用不登记页面的安装状态查询；未删除或放宽安全断言）。最终对最后修改直接影响的 5 文件复核 36/36，包含嵌套页面成员变化取消准备、晚到保存不得恢复退出、子页面保存失败拒绝退出。8 个本轮核心文件 Biome lint 与 diff 空白检查通过。真实本地 Auth 8877 + Work 4307、预览测试账号的浏览器登录及点击退出通过：约 417 毫秒回到登录入口，账号状态为空，无错误提示。此次没有重跑完整全量回归；先前 1,879 文件的完整结果对应修复前源码，不能当作本次改动的全量证据。

页面资源相较修复前的已构建版本：workbench.js +1,700 字节、plugin-frame.js +92 字节，无新增资源；体积记录已同步。预览继续使用原隔离 Home，额外订阅上述诊断通道写入本机预览日志，不记录凭据。最终提 PR 前再结合最新 main 运行全量及全部合并门禁。


真实预览复核额外发现并修复 ASR-09 的退出后导航竞态：租约撤销通知到达早于退出响应时，发起页面先冻结业务，等待请求收尾再跳转，保证浏览器接收 Cookie 清理；已经在登录入口时，失效 Cookie 的 accountChanged 不再反复导航。原账号消息流在无效/缺失 Cookie 时收到明确 revoked，不无限重试 401。浏览器专项再次验证 Cookie 已清除、注入旧 Cookie 后入口仍稳定、子页面拒绝及晚到保存仍不越过退出准备。真实 Auth + Work 最终脚本退出码 0，登录入口稳定并成功采集截图；首次截图因刷新循环超时的诊断记录保留，不能视为首次即完整通过。

最后的过期 Cookie 事件路由调整已整体构建；`tests/personal-http.test.ts` 11/11 与 `tests/space-surface-account-race.test.ts` 13/13 再次通过，两个路由文件 Biome 检查通过。预览已恢复，Auth 本轮未修改。


### 2026-11-10 登录成功后直接返回工作台（ASR-10）

状态：实现完成，专项验证通过；完整全量仍按用户要求留到最终提 PR 前。

- [ASR-10](#account-window-criteria)：安装登录窗口在认证成功后不再绘制账号展示弹窗、用户名表单或登录帮助；只显示简短进入提示。账号管理入口的已登录页面不受影响，邮箱、验证码和第三方登录共用此成功出口。
- [ASR-10](#account-window-criteria)：通过既有 `molis-work-account` BroadcastChannel 提示原窗口立即查询服务端；消息不携带身份、不授予登录。原窗口只有在服务端确认完成及环境就绪后进入工作台，并关闭登录窗口。没有自动关闭时 5 秒后显示可关闭提示；原有 3 秒查询保留为跨窗口通知不可达时的兜底。
- [ASR-10](#account-window-criteria)：通知到达时如果旧查询尚未结束，排队一次强制刷新，不丢到下一轮轮询。`tests/personal-menu.e2e.test.ts` 的 ASR-10 注释覆盖旧查询返回后必须重新确认，沿用身份、成功提示和停止轮询断言。

验证：整体构建通过；`tests/personal-menu.e2e.test.ts`、`tests/account-cohort-ordering.e2e.test.ts`、`tests/client-script-undeclared.test.ts`、`tests/i18n.test.ts` 共 26/26。3 个本轮修改的源码/测试文件 Biome lint 与 diff 空白检查通过。真实 Auth 8877 + Work 4307 双窗口验证中禁用原窗口 3 秒轮询，仍由通知完成进入；成功节点无账号弹窗、无账号表单，登录窗口已关闭。单次本机测得成功后的衔接从修复前 2347 ms 降至 319 ms，不作为所有设备的性能保证。页面资源相对 ASR-09 增加 473 字节，无新增资源。
