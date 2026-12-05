# N 线剩余清单（12-03 刷新）

口径：一行一项，「做什么 / 排在谁后 / 卡在哪」。热路径条目标 **[B-xx]**。PR 头以写稿时 `gh pr view` 为准。

## 一、两条「批内第二条路」的答复

| 项 | 现状 | 排在哪个 PR |
| --- | --- | --- |
| **SLIM-09** AnySearch 专用路径 | #2432 已删每次搜索的 `:memory:` 库与 SEL，现在内置搜索是 `anysearch-transport.ts` 一次调用；但 `connector-web-search.ts:82` 仍按 `source.kind !== "builtin"` 分两条路，**第二条路还在** | **N-c2 已开 #2509**：AnySearch 改成标准 `WebSearchDriver`，删 builtin 分支。S-10 的传输绑定保留（Feed `search-evidence-runtime` 在用，S-97）。合同改动（`signal`、`token` 可选）按 C 线建议并在同一 PR，由 C 合审 |
| **node-model-dns 公共 DNS 复核** | main 上 `horizontal/agent-host/src/adapters/node-model-dns.ts:48` 在「有代理且系统解析出 198.18/15 或 `fdfe:dcba:9876::`」时向 `dns.google` / `dns.alidns.com` 复核；`material-source-reader.ts:94` 也有一处 `dns.google` | 与 **D-19 同一个 PR**（方案见 `n-line-d19-plan.md`，R16）：删 `queryPublicDns` 两处和 fdfe 特例，`resolveModelHostname` 只留系统解析；P 线审 agent-host 部分。**已核：vendored Prologue（rc.4）`network-guard` 本来就不把 198.18/15 当私网，不需要换包。** 卡在 W1-e：`ActionExecutionContext.principal` 还没上 main（#2446 `isDirectHuman`、C-04 基线 #2427 已合） |

## 二、已合（波 0 登记 19 条对应的 PR）

| 登记条目 | PR |
| --- | --- |
| BM-1117 | #2431 |
| D5-02 外壳删除 | #2432 |
| D5-05 每次搜索内存库 / SEL | #2432（剩 SLIM-09，见上） |
| SUP-02 与 §5.8 修订 | #2437 |
| A-54 3xx | #2460（端口/gzip 在 #2485，代理部分随 D-19） |
| B27-UN-02 卸载连接一次清 | #2466 |
| 保留的模型选择 | #2472 |
| 重装清选择（含测试） | #2478 |

## 三、在途

| 做什么 | 排在谁后 | 卡在哪 |
| --- | --- | --- |
| #2500 D5-01 第 1 刀：MCP 连接池（统筹评审七项必改已改，等评审看增量） | — | 头 6f8bdc8ef5（含 main c969482e0d）；改 X 的 `project-host.ts:345` 与 `plugin-installation-cleanup.ts` 各一处接线；BL-mcp-pool-fingerprint-retire-in-use、BL-mcp-event-stream-request-timeout 已立 |
| #2485 N-g2 插件联网端口放开 + 宿主自管 gzip（A-54） | — | 头 6223e29438，等入队 |
| #2487 旧沙箱代理拒绝用例补齐 | #2485 合入后改 base 到 main | 叠在 #2485 上（头 826aa23497） |
| #2489 plugin-sdk 定时器/路由/属性 | — | 头 dab3e99fe2，等入队 |
| #2495 侧栏浏览器按键收一处（LH4D、BM-1145/1146） | — | 头 9e571d9247，已排全量 |
| #2496 桌面任务记录照结果写（BM-1166） | — | 头 9a6a9712ec，已排全量 |
| #2509 N-c2 SLIM-09：AnySearch 成为标准 `WebSearchDriver`（合同 `signal`、`token` 可选，C 合审） | — | 头 e20d04b6dd；C 合同部分已认可；宿主侧评审四条已改，统筹复审通过，进第 5 组合测（与 #2516） |

## 四、待做

| 做什么 | 排在谁后 | 卡在哪 |
| --- | --- | --- |
| D5-01 第 2 刀：终端环境净化合一（含 LD_\*/DYLD_\*，不再误删 CLAUDE\*/CODEX_\*/PNPM_\*/NODE_）、PATH 收进 `resolveLocalExecutable()`、登录 shell 环境异步取且失败不缓存、删死的 `has?`；并 D5-04 | #2500 合入 | 无外部阻塞；不做 Win/Linux |
| D5-01 第 3 刀：解钉（照参考补丁 42f8d31b4c），沙箱测试改一次授权，截断按 spec 294 行返回形状 | 换包合入、插件 MCP 行改 UUID、S12 | 连接列表行的样稿未交（见下）；`x-mcp-header` 放宽等统筹确认 |
| 连接列表行设计（每种原因一张样稿） | 与 U 线对齐放置位置 | 先发样稿给统筹，再写代码 |
| SecretStore `state()` 成本结论 | — | 已写进 `n-line-d5-01-plan.md`「第 2 刀追加」，随第 2 刀一起落 |
| connector-host 申报方 `install_id` → `plugin_uuid` | UUID 窗口（插件只认 UUID，W1-e 之后） | 等窗口开。统筹 12-03 定：T-134 钉保留（C-02 跨插件凭据隔离），主体随窗口改 `plugin_uuid`；验收加用例「卸载重装同一插件后仍能用它原来建的账号，别的插件仍绑不上」 |
| N-e：D5-03 枚举收口 + OAuth 合并（方案 `n-line-ne-plan.md`） | 第 2 刀 | 无外部阻塞 |
| N-f：D5-04（统筹 12-03 补范围，模块 18B）：除宿主 11 个 `connector-tool-*` 等文件外，一并删官方集成包 `catalog/src/cli-drivers.ts` 的 `distribution` 整套与 `CLI_RELEASE_HOSTS`、合同 `CliDistribution` 家族、`builtin-drivers.ts` 的 `cliReleaseHosts` / `powerShellModules`；B 合审插件包、C 合审合同。用户所见：探测本机命令行工具，没装就显示驱动已声明的官方 `install` 页链接和「装好了，再检查」；`pwsh` 四个服务先探 `pwsh`、再用现有 `version` 命令探模块，缺模块给可复制的 `Install-Module <模块> -Scope CurrentUser`；三类都不再代装。统筹 12-03 认可并加两条：① 界面归统筹审，PR 附中英日 × 深浅色截图四个状态（没装工具、缺 PowerShell、缺模块、点「再检查」后装好）；文案写给没有编程基础的人：先说这一步为什么要这个工具、装了会怎样，再给链接或命令，命令放可复制容器、不折行。② 零兼容：不再认代装目录，原来靠代装连上的连接探不到本机工具就如实显示「需要先装」，不留旧路径，写进方案。与 B2 的 D5-07 四包合一挨着排 | 并入第 2 刀；与 D5-07 挨着 | 同上 |
| N-h：D5-02 收口合并 | 合并窗口 | 等窗口 |
| D-19（+ node-model-dns + material dns.google） | W1-e | `principal` 未上 main |
| 知识库截断去掉（`cutHead`）+ knowledge 进 `home.db` | S 线分区库 / home.db 落地 | 等 S |
| 模块 11 ⑤：`knowledgeCutPieces` 随 32K 同刀删；`cutHead`（12,000）去掉，去不掉的部分要让人看得见「只读了开头」；每天 100 篇 / 60 万字配额本批不动 | 同上一行（知识库截断那刀） | 配额在出口时问用户 |
| `connectors` / `web-search` 两个库进 `home.db`（方案 `n-line-search-home-block-plan.md`） | #2479 与 S 线 | 等 S |
| 重装清理测试补齐 | #2478 已合，剩余用例随 X 线安装去签名 PR | 等 X |
| #2487 改 base | #2485 合入 | — |
| 沙箱 https 代理死代码（`n-line-sandbox-https-proxy-dead-code.md`） | `113-5` 删 plugin-sandbox 整包 | 随 X 删包一起清，或删包前单清 |
| 模块 11 ④：knowledge `catchUp()` 假搜索删掉。终态是切片缓存后由 `markChanged` 推着补，`knowledge.list` 只读 `status()`；真要显式补索引就给 `SearchService` 加正式 `catchUp`，不借 `query` 的副作用 | 并进 D2-04 那刀（N11，S 切片缓存之后） | 等 S |
| 模块 11 ①：`freshMs` 删掉，五个显式传它的测试文件同改 | 113-4 ③ | 等 113-4 ③ |
| 模块 11 ②：`openSearchHit` 跨项目（BLIND-21）只对本人主动 ⌘K 放开，助理与插件照旧拒；`system-search.test.ts:295` 拆成「本人能开 / 助理仍拒」两条。服务端归 N，⌘K 界面归 U。**统筹 12-03 约束（模块 17B）**：⌘K 现在把「不属于当前项目」的命中一律标成个人空间（`global-search.ts:52/55/111`），服务端放开必须与 U 改这三处同一批合入，不能先合服务端；开刀前和 U 对齐并报统筹 | 与 U 同批 | 无外部阻塞，排期待定 |
| 模块 11 ③：`overview.ts` 的 `OverviewGrant` 矩阵改读权限服务，保住 S-49 / UPP-06 的拒绝 | P 线 `space:*` | 等 P |
| 波 0 其余登记：A-55+C7 → N9（C+X Manifest 后，波 4；统筹 12-03 定分工：合同 C、宿主加载与 `sandbox-package.ts:389,421-424` 拒绝 X-7c、封闭服务名单换来源策略 N。N 牵头与 X 合写方案：哪些安全条目的拒绝会变、新的拒绝测试；过方向审阅后发统筹，出来前不动代码）；D2-04 检索 → N11（S 之后）；RF-39（S 切片缓存后）；S02 → N12（波 4）；SUP-10 → N13（S BlobHandle 后）；BL-plugin-id-length-limit → UUID 窗口 | 见各条 | 均等前置线 |
| 交出去的：P 卸载清理、P commit_held → P 线；B-12/RF-48 客户端 → U/H | — | 不在 N |
| 清理已合入的工作树 | — | 随手做 |

## 五、热路径 B-01～B-16 落在 N 文件上的

| 条目 | N 的部分 | 排期 |
| --- | --- | --- |
| **B-12①** OAuth 回调改轻量页（去 4 MB 新标签 + 2 s 轮询） | 服务端：`connector-oauth-callback-paths.ts:15`、`connector-api-oauth.ts`、`web-connector-api-methods.ts:21` | 随 N-e（OAuth 合并）一起做；客户端去轮询归 U（`connectors-settings.ts:580`），回调页形状与 U 对齐 |
| B-15② Feed 默认搜索引擎（联动 D5-05） | 不在 N 文件（Feed 插件，B 线）；N 只保证搜索驱动接口稳定 | Feed 迁库之后 |
| B-03② MCP 配置内存缓存 | `mcp-settings-store.ts` 归 P | 不在 N |

其余 B 条目不落在 N 文件上。

## 六、统筹回复（12-03）

- `x-mcp-header`：统筹确认「只剥离、不再校验」（统筹判断，非用户原话）。第 3 刀 PR 正文写明「原来因标注不合格而用不了的工具会变可用」；以后真要按标注发头另立需求、按 C-06 防注入。
- N-c2 合同（`signal`、`token` 可选）已转 C 线，窗口由 C 回。
- #2485 已绿已入队 → 合入后 #2487 改 base 到 main 报头。#2489 在合组第 1 组，#2495/#2496 在第 2 组。
- #2500 6f8bdc8ef5 等评审看增量；#2509 e20d04b6dd 在第 5 组合测；#2487 头 fe84ea3f31。
- N-e 中 `settings-view.ts`、`connectors-settings.ts` 那几行由 U 线（local_8ee5f6fa）审；连接列表行样稿先发统筹，放置和 U 对。B-12① 服务端归 N，客户端归 U。
- 模块 11（搜索/知识）审计由统筹核实后转来。

- 模块 11 审计（`audit-module-11-search-knowledge-memory-verdicts-1203.md`）：统筹核完，N 名下 search、knowledge 五条已补进第四节，都随已排的刀做、不提前补。

## ASC-07（connector-local-setup.e2e）本机红的结论 12-03（N 线）
- CI 在跑且绿：完整测试 60 片 Linux，nightly 46900930865（ffc79dcf）与 fs-batch-5b 47044662298（含 c969482e0d）都 `ok 2/2`。
- 本机红是 Mac 专有：`apps/local-host/src/connector-cli.ts` 的 `loadCliLoginPty()` 自己 `import("node-pty")`，绕过了 `horizontal/runtime-host/src/adapters/terminal-pty.ts` 的 `ensureMacosSpawnHelperExecutable()`。pnpm 不跑 lifecycle 脚本（C-10），重装后 `node-pty/prebuilds/darwin-arm64/spawn-helper` 是 0644，spawn 报 `posix_spawnp failed.`，登录作业起不来，页面等不到 "Enter fixture login:"。Linux 的 node-pty 不用 spawn-helper，所以 CI 永远看不到。本机 node_modules 12-02 10:07 重装后才暴露。
- 不是最近的合入带进来的：这条私有加载路径自 #2183（01bc73109a，11-21）就在；之前本机能过是因为同进程里别的终端先走过 runtime-host 把 helper chmod 成 755。
- 修法（长期方案）：连接器 CLI 登录改走唯一 PTY 宿主 runtime-host 的加载（含 macOS helper 初始化），删掉 connector-cli 自己的 node-pty 加载器；动 runtime-host 的公开出口需 `pnpm api:update`（快照归 C）。N 线可修，等统筹点头。
