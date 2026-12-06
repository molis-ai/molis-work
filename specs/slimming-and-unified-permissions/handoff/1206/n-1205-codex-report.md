# 第 113 批 N 线 D-19 写手交付 · 负责人 N 线

D-19 的 Work 侧改动已留在 `n/113-n-d19` 工作树，基线 `6c88b6ca62`。本人可以通过置物架「粘贴文字或链接」、灵光「读取链接」中的工作台输入框提交内网资料。调用链传回网站给出的 HTTP 状态。Work 侧两处公共 DNS 硬连及各自的等待已删除。包边界检查通过。沙箱禁止监听回环端口，自动化用例尚未执行到断言，实机验收交统筹。

## 1　由拒变放与资料读取链

**唯一放开的操作**是本人在可信工作台输入框亲手提交当前安装本次要读取的确切 HTTP(S) 链接。依据是总规格 D-19 ①（第 349 行）及 §5.9 第 20 条（第 760 行）。公司 RFC 1918 内网、IPv6 ULA 与规范回环地址可用。地址判断沿用 contracts 的 `platform/loopback` 入口。宿主核对直接本人身份、当前安装、当前调用和网址，输入里的「本人」字段没有授权作用。

读取器逐跳校验全部 DNS 答案，连接固定到已核准的地址。私网授权可以随同一私网来源的重定向继续，换来源后重新按公网规则检查。链路本地、云元数据、Work 自身回环服务端口继续拒绝。AI、插件、定时和代调均沿原公网链。模型服务、MCP、OAuth 的局域网地址以及 S-44 独立本机页服务保留原边界。

| 改动位置 | 文件及作用 |
| --- | --- |
| 资料合同、调用者 | `packages/contracts/src/platform/{loopback,plugin-materials,ui}.ts`、`packages/contracts/src/services/materials.ts`、`packages/plugin-runtime/src/materials-service.ts`。资料接口从当前动作拿宿主上下文，结果可带 `status`。 |
| 工作台与宿主 | `apps/workbench/src/browser/plugin-frame/{child,clipboard,fetch,parent,types}.ts`、`apps/local-host/src/{plugin-actions-client,plugin-route-operations,plugin-materials-service}.ts`。工作台父页掌握空白输入框，插件只能转交这次提交的同一地址，宿主在请求结束时清除关联。 |
| 文档提取 | `apps/local-host/src/{material-source-reader,material-source-providers}.ts`。Markdown 和 JSON 保留原文，PDF 走已有文字提取器。成功结果带上游状态，HTTP 错误带 `details.status`，无 HTTP 应答时不编造状态。 |
| 置物架 | `modules/shelf/src/{admissions,contract,store,website}.ts`、`modules/shelf/src/surface/{actions,home-plugin}.ts`、`modules/shelf/src/surface/browser/{clips,document,request,types}.ts`。资料读取跟随可信调用身份。遇到 404 仍能保留链接及原状态，安全拒绝直接返回。 |
| 灵光、界面用语 | `plugins/native/lingguang/src/actions.ts`、`plugins/native/lingguang/src/browser/{commands,material,types}.ts`。两处产品入口共用父页面输入框。`apps/workbench/resources/locales/{zh,en,ja}.json`、`modules/shelf/locales/{zh,en,ja}.json`、`plugins/native/lingguang/locales/{zh,en,ja}.json` 同步入口、状态和帮助文字。 |

普通插件 iframe 内的粘贴事件由插件自己上报，无法证明文本来源。它可继续走普通资料链；内网链接用上述工作台输入框提交。此设计避免插件借一次无关点击读取自选内网地址。

## 2　去掉公共 DNS 和固定等待，沿系统代理出网

`horizontal/agent-host/src/adapters/{node-model-dns,prologue-node}.ts`、`horizontal/agent-host/src/index.ts`、`packages/contracts/src/platform/public-address.ts`、`apps/local-host/src/{material-source-reader,anysearch-transport,pinned-http}.ts`。普通解析用系统结果；需要核实代理占位地址时，只向系统配置的 DNS 查目标主机的 A 和 AAAA。混合回答中的私网地址保留给安全检查。模型复用已装 Prologue SDK 的环境代理。资料与 AnySearch 复用 Node 24 的代理 Agent，按原站点匹配代理和 `NO_PROXY`，代理连接仍指定已核准的 IP，HTTP Host 与 TLS 证书仍核对原站点。`pinned-http.ts` 是本次唯一新增的工作树文件，统筹提交时请一并收录。

核对了 `apps/desktop`、`apps/local-host` 和 `horizontal/` 的 TS 与 Rust。线上固定公共解析器出现在上述两处 TS 实现，未找到需要修改的 Work Rust 探测代码。本批没有换 vendor 包或增添依赖。

**删除明细**。以下行号均指基线 `6c88b6ca62`，避免与删除后的工作树行号混淆。

| 基线文件与行 | 已删或替换 |
| --- | --- |
| `apps/local-host/src/material-source-reader.ts:19,87,88,92,94,99,111,114,115` | 重复假地址判定、Google DoH 请求与解析、65,536 字节 DoH 响应上限、6,000 ms 等待、128 项与 60,000 ms DNS 缓存。 |
| `horizontal/agent-host/src/adapters/node-model-dns.ts:43,44,48,56,63` | Google、阿里 DNS 主备地址、8,000 ms 超时、可达服务记忆及重复 IPv4 假地址判定。 |
| `apps/local-host/src/material-source-reader.ts:160`、`modules/shelf/src/surface/home-plugin.ts:25` | 本人资料读取允许上游真实 2xx；原有公网调用的成功状态要求保留。置物架删除「仅按 URL 就改走本机服务」分支。 |
| `tests/model-dns.test.ts:14,30,43,61,84` | 移除或改写 Google / 阿里 HTTP 回包格式、逐一尝试、固定调用次数、记忆首选及回切的断言；空结果、传输失败、混合私网仍有对应断言。 |
| `tests/fixtures/source-network.ts:35,37`、`tests/anysearch-single-owner.test.ts:135,137,186` | 公网 DNS HTTP 测试替身及「必须访问这两家」的断言改为断言只查目标站点的系统 DNS。 |
| `tests/jelly-source-providers.test.ts:35,150,281`、`tests/web-search-default-source.test.ts:101`、`tests/shelf-plugin.test.ts:190` | 旧解析器注入点改接系统查询；网络测试显式指定代理例外；置物架测试替身改接返回读取结果的入口。原有访问拒绝、取消和撤权断言保留。 |

业务 JSON Schema 上限删除项为零。上表的 65,536 是已删除的 DoH 客户端私有响应限制。

## 3　新增用例与 S 编号

| 工作树文件与行 | 场景 |
| --- | --- |
| `tests/security-invariants-plugin-local-page.test.ts:165`、`tests/fixtures/materials-local-original.ts` | 测试宿主和本机站点读取短 Markdown、JSON、PDF，检查 203、200、404。相同 URL 以 AI、插件、普通直接动作和伪造本人字段重试均拒绝；另查错网址和宿主自身端口。通过站点的实际访问记录验证没有额外请求。 |
| `tests/security-invariants-plugin-pages.e2e.test.ts:466` | 真实工作台、插件 iframe 和测试 HTTP 服务。插件自行加请求头失败，本人在父页面提交后置物架取得指定页面，插件随后重放仍失败。 |
| `tests/jelly-source-providers.test.ts:430,444,480` | 本人私网范围、混合 DNS 与受保护地址；固定实际连接地址，保留 203 和 404，跨来源不延续私网访问；`HTTPS_PROXY` 和 `NO_PROXY` 代理及直连分支。 |
| `tests/model-dns.test.ts:7,15,29,40` | 普通与私网答案不追加探测、系统只查该目标、混合私网保留、占位或空答案失败，以及单个记录族缺失与 DNS 传输错误的区别。 |
| `tests/{anysearch-single-owner,web-search-default-source,shelf-plugin}.test.ts`、`tests/fixtures/source-network.ts` | 同步上述系统 DNS 测试替身、TLS 路径与置物架调用契约。 |

S-44 和 S-47 所在文件各追加一条 C-04 D-19 测试。原有 S-44、S-47 断言未改。AnySearch 的 S-10、S-18 使用更新后的网络替身，原有拒绝目的地址、错误 TLS 对端、撤权后不发正文等断言保留。未观察到任何 S 编号断言失败；本机测试运行器在装载这些用例前就被沙箱拦下。

## 4　同步文档及公开合同

`docs/platform/{NETWORK.md,NETWORK.en.md}`、`docs/system/SECURITY-INVARIANTS.md` 的 C-04 以及 `docs/system/security-invariants/S-10.md` 写清发起者和系统 DNS。`apps/local-host/README.md`、`modules/shelf/SURFACE.md`、`skills/molis-plugin-dev/host.md`、`skills/molis-design-ui/SKILL.md`、`skills/molis-prologue-ai/SKILL.md` 同步宿主、界面、插件和模型调用写法。

`pnpm api:update` 更新了 `tooling/gates/api/contracts/platform/{loopback,plugin,public-address,ui}.txt`、`tooling/gates/api/contracts/services/materials.txt`、`tooling/gates/api/modules/shelf/contract.txt`。这些是生成的公开接口快照，门禁脚本与 CI 没有改动。

## 验证记录

所有 shell 命令均先执行 `export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH`，实际版本 `v24.15.0`。预装依赖的 pnpm 校验初次报告 `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`；随后用命令级 `pnpm_config_verify_deps_before_run=warn` 保留预装依赖，正常执行下列检查。

| 项目 | 结果 |
| --- | --- |
| `pnpm_config_verify_deps_before_run=warn pnpm boundary:check` | 通过。71 个包、251 条依赖边、0 个错误。 |
| `pnpm_config_verify_deps_before_run=warn pnpm api:update` | 生成上述六份快照。 |
| Contracts `pnpm --filter @molis-ai/molis-work-contracts exec tsc -p tsconfig.json --noEmit`、Shelf 和灵光各自 `pnpm exec tsc -p tsconfig.browser.json --noEmit` | 通过。AI DNS / Prologue 适配器按真实源文件单独做的 noEmit 也通过。 |
| Workbench 浏览器类型 | 直接使用预装包声明时缺少导出（例如 `SubjectArtifactEmbed` 与 `design-system/unsaved-inputs`）。用工作台真实的完整浏览器项目配置，将工作区包映射到当前源码后，`node node_modules/typescript/bin/tsc -p /private/tmp/molis-d19-EJJ4J3/workbench-source.json --noEmit` 通过。 |
| 宿主及测试的额外跨包类型检查 | 临时合并 Node 与 DOM 类型时，未改动的 `modules/sync-replication/src/transport.ts:69` 报 Buffer 与 DOM BodyInit 的 TS2769，单独检查同一源码亦可复现。将测试夹具一起纳入同一临时配置时，还报既有 `Promise.withResolvers` 的库目标和浏览器夹具推导错误。正式构建交统筹。 |
| `git diff --check`，逐个解析改动的 TS 和 JSON | 通过。44 个 TS 文件语法检查、9 个 JSON 文件解析均无错误。 |
| 实际 HTTP、浏览器与耗时 | 测试运行器的回环端口预检失败，未测得真实站点来回、代理通道或墙钟耗时。固定 6 秒等待的去除已由代码差异核实。 |

**沙箱拦下的测试命令原文**（第二条在第一条报错前已排队）。两条均在 `scripts/ci-linux-probe/run.mjs` 尝试监听 `127.0.0.1` 时得到 `listen EPERM: operation not permitted 127.0.0.1`，未进入测试体。

```sh
export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH
node scripts/run-tests.mjs tests/model-dns.test.ts
```

```sh
export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH
TSX_TSCONFIG_PATH=/private/tmp/molis-d19-EJJ4J3/paths.json node scripts/run-tests.mjs tests/jelly-source-providers.test.ts
```

协调排队时，沙箱同样拒绝了查看进程的 `ps -axo pid=,ppid=,comm=,args=` 和取消该已排队进程的 `kill -TERM 64069`。两条测试最终都从同一个端口预检退出。未尝试绕开预检、绑定限制或 Swift 缓存限制。

## 统筹接手

`node scripts/affected-tests.mjs --list` 因共享合同列出 612 个候选。以下文件均在该命令的输出中。统筹完成正常构建后，可按仓库规则逐文件运行 `node scripts/run-tests.mjs <文件>`。优先前两组。

| 验收路径 | 定向测试文件（均相对仓库根） |
| --- | --- |
| 本人、AI、插件、伪造、地址与代理 | `tests/security-invariants-plugin-local-page.test.ts`、`tests/security-invariants-plugin-pages.e2e.test.ts`、`tests/jelly-source-providers.test.ts`、`tests/model-dns.test.ts`、`tests/security-invariants-urls.test.ts` |
| 资料授权、iframe、产品入口 | `tests/security-invariants-plugin-pages.test.ts`、`tests/security-invariants-plugin-materials.test.ts`、`tests/plugin-materials-allowed-domains.test.ts`、`tests/lingguang-material.test.ts`、`tests/shelf-plugin.test.ts`、`tests/material-web.test.ts` |
| 代理消费方与不放开的端点 | `tests/anysearch-single-owner.test.ts`、`tests/web-search-default-source.test.ts`、`tests/prologue-node-start-order.test.ts`、`tests/connector-mcp.test.ts`、`tests/connector-oauth-broker.test.ts` |

目前没有新增的产品裁决。实际宿主、真实浏览器和系统代理的运行结果待统筹确认。工作树保留全部改动，提交、合并、完整回归、评审、推送由统筹处理。

## 第二轮

2026-12-05，113 批 N 线，负责人 Codex。基线为 `n/113-n-d19` 的 `6f587df301`。已逐项核对统筹首轮的 16 份测试日志。4 个文件各有 1 例失败，其余 12 个通过。健康门禁另报 DNS 测试跨包导入内部实现。[统筹验证汇总](/private/tmp/claude-501/s/014332130738/scratchpad/codex/n-verify/summary.log)

### 修改与证据

1. **可信粘贴原先返回 400。** 请求体、标记字段和工作台请求头符合实际入口。宿主按用户操作对象登记这次粘贴，排队时却复制了对象，导致材料服务查不到登记。现在宿主保留本次已登记且冻结的对象，插件处理器取得副本，请求结束就清除登记。匹配仍要求同一次直接本人调用、同一安装和确切 URL。回归用同一插件真正嵌套调用自己的动作，核对 `parent_action`、拒绝码和文档服务器的访问清单。原有的伪造、AI、插件直调和宿主自身端口拒绝断言均保留。
2. **域名解析与跳转。** 每一跳核对全部解析结果。回环结果只与 URL 中明确的 `localhost`、`127.0.0.1`、`[::1]` 匹配，判断来自 contracts 的 `platform/loopback`。普通域名混入一个回环结果即拒绝。内网域名解析到 RFC 1918 地址仍可读。测试断言公网 302 跳往回环及 `10.x` 时只发出首跳请求，也核对三种明确回环写法确实读到了正文。
3. **云元数据。** 在同一个地址判断中列出 Google Cloud `fd20:ce::254`、Oracle Cloud `fd00:c1::a9fe:a9fe` 和 EKS Pod Identity 凭据端点 `fd00:ec2::23`，连同已有的 EC2 元数据地址一起拒绝。检查前先规范化 IPv6。用例覆盖字面地址、大写或展开写法、正常内网地址与元数据地址混在同一组 DNS 答案。[Google Cloud](https://docs.cloud.google.com/compute/docs/metadata/querying-metadata) · [Oracle Cloud](https://docs.oracle.com/en-us/iaas/Content/Compute/Tasks/gettingmetadata.htm) · [Amazon EKS](https://docs.aws.amazon.com/eks/latest/userguide/pod-id-agent-setup.html)
4. **Shelf 权限。** 从网页抓取和剪贴板转材料两个动作、Manifest 及中英日 reason 文案中删除闲置权限，并同步 `SURFACE.md`、包手册和权限断言。全仓检索 `materials:fetch_local`、`readLocalPage` 及旧 reason，Shelf 的现行声明、调用和文案命中为零。其余命中归属 S-44 的独立本机页服务、该服务的测试与文档，或历史归档。
5. **SOCKS-only。** 目标需要走代理时，在创建请求之前抛出 `ActionError`，沿用 `material.source.unavailable`，以 `details.reason = proxy_configuration` 区分普通断网或网站返回的 HTTP 错误。SOCKS 使用 `common.error.socks-proxy`，无法解析及其他不支持的代理配置使用独立通用文案。资料读取、Shelf、AnySearch 默认搜索和 Feed 的调用方能取得结构化原因。Feed 仍登记中断，修正配置后同键可重试。宿主错误出口已实测中英日三语。HTTP(S) 代理和 `NO_PROXY` 沿现有选择规则。
6. **同批其他红项。** Jelly 代理测试现在返回与 Node HTTP 相同的字节流。Shelf 界面断言匹配现行按钮文字。模型 DNS 测试通过 agent-host 的公开入口导入。Shelf 浏览器用例停在提交后等待资料名，路径经过第 1 项修复，真实浏览器结果待统筹复跑。中英文联网说明、C-04、S-44、插件与 AI 开发手册已同步。此次沿用原粘贴交互，未增加频率限制、冷却、近期操作前提或确认弹窗。

### 本轮验证

Node `24.15.0`，pnpm `11.9.0`。完整构建、包类型、测试类型基线、包边界、健康门禁与 `git diff --check` 均通过。包边界为 71 个包、251 条依赖边、0 个错误。测试类型检查与仓库既有 3,506 项诊断持平。健康门禁以 `origin/main` 的 merge-base 为参照，云地址排除表使用冻结数组。运行 `pnpm api:update` 刷新了 1 份快照，新增的公开函数是供消费者识别代理配置错误的 `isMaterialProxyConfigurationError`。[构建](/private/tmp/molis-113-n-round2.vSE8bC/build-final.log) · [四个包的类型](/private/tmp/molis-113-n-round2.vSE8bC/package-types-final.log) · [测试类型](/private/tmp/molis-113-n-round2.vSE8bC/test-types-final.log) · [边界](/private/tmp/molis-113-n-round2.vSE8bC/boundary-final.log) · [健康门禁](/private/tmp/molis-113-n-round2.vSE8bC/health-final.log) · [API 快照](/private/tmp/molis-113-n-round2.vSE8bC/api.log)

- 用本轮构建和原 owner 测试的插件与路由，在内存中连接路由、真实队列快照函数、Kernel 动作分发、插件上下文及材料读取器，仅由内存流提供 HTTP 响应字节。Markdown、JSON、PDF 三次路由都返回 200，上游分别为 203、200、200，均取到预期正文。缺页保留上游 404。未授权及真实嵌套自调均被拒，第二次动作可见真实父动作，命中清单只有预期的四次读取。[粘贴路由与 PDF 解析结果](/private/tmp/molis-113-n-round2.vSE8bC/paste-route-final.log)
- 无端口 owner 用例共 **49 项通过**。材料 32、模型 DNS 4、AnySearch 10、Shelf 2、Feed 1。在隔离临时 Home 中使用 Node 测试运行器，并禁止监听与真实 socket 连接。仓库统一测试入口会先绑定回环端口，因此留给统筹做完整文件验证。[材料](/private/tmp/molis-113-n-round2.vSE8bC/offline-jelly-final.log) · [模型 DNS](/private/tmp/molis-113-n-round2.vSE8bC/offline-model-dns.log) · [AnySearch](/private/tmp/molis-113-n-round2.vSE8bC/offline-anysearch-single-owner.log) · [Shelf](/private/tmp/molis-113-n-round2.vSE8bC/offline-shelf-plugin.log) · [Feed](/private/tmp/molis-113-n-round2.vSE8bC/offline-feed-sources.log)
- 直接调用默认网页搜索服务，验证 SOCKS 拒绝穿过搜索适配器，连接数为 0，最近使用记录为空。在宿主错误出口实读三语文字，并验证换安装、换 URL、复制对象及请求结束后的登记不可用。[默认搜索](/private/tmp/molis-113-n-round2.vSE8bC/offline-default-search.log) · [路由登记与三语错误](/private/tmp/molis-113-n-round2.vSE8bC/route-and-words.log) · [Shelf 全仓检索](/private/tmp/molis-113-n-round2.vSE8bC/audit.log)

### 统筹复跑与待验证项

在可监听回环端口的本机，从本轮工作树构建后逐文件运行 `node scripts/run-tests.mjs <文件>`。优先跑前两项。

| 路径 | 测试文件 |
| --- | --- |
| 上轮返回 400 的真实 HTTP 请求、PDF、插件自调和上游状态 | `tests/security-invariants-plugin-local-page.test.ts` |
| 真实工作台粘贴框、隔离 iframe、Shelf 保存、伪造与重放拒绝 | `tests/security-invariants-plugin-pages.e2e.test.ts` |
| 上轮其他两个红项、DNS 与代理 | `tests/jelly-source-providers.test.ts`、`tests/shelf-plugin.test.ts`、`tests/model-dns.test.ts` |
| AnySearch、默认搜索与 Feed 提示及重试 | `tests/anysearch-single-owner.test.ts`、`tests/web-search-default-source.test.ts`、`tests/feed-sources.test.ts` |
| 相邻的资料、插件页面与拉取授权 | `tests/security-invariants-plugin-pages.test.ts`、`tests/security-invariants-plugin-materials.test.ts`、`tests/plugin-materials-allowed-domains.test.ts`、`tests/security-invariants-plugin-source-pull.test.ts`、`tests/security-invariants-evidence-shared-key.test.ts`、`tests/lingguang-material.test.ts`、`tests/material-web.test.ts` |

本轮沙箱未启动宿主或浏览器。真实 HTTP 回环、Shelf iframe 从粘贴到出现资料名、真实 HTTP 代理隧道仍待统筹验证。第一轮日志中已通过的模型启动、MCP 和 OAuth 边界结果见前一节清单。本轮无待拍板的产品问题，改动保留在工作树，未提交。

## 第三轮：验证红项

2026-12-05，负责人 N 线写手 Codex。统筹日志对应首轮提交 `6f587df301`。工作树里的第二轮修复解决了可信粘贴的宿主关联和 DNS 导入。本轮修正了 HTTPS 正文读取，并恢复 Jelly 原用例、改写 Shelf 按钮断言。

1. **可信粘贴为何返回 400。** 首轮宿主把粘贴记录登记在用户操作对象上，动作入队时却复制了这个对象。材料服务因此按普通公网链接校验，测试地址的非标准端口触发 `material.source.invalid_url`（`apps/local-host/src/material-source-reader.ts:28`），当时还没读取文档。第二轮在 `apps/local-host/src/plugin-actions-client.ts:55` 冻结并登记原对象，在 `apps/local-host/src/plugin-consent-settings-entry.ts:73` 入队时保留它，由 `apps/local-host/src/material-paste-entry.ts:7` 核对插件安装、精确 URL 和本人直接调用。用同一请求只替换队列快照实现，首轮返回 400、文档读取 0 次，当前返回 200、读取 1 次并保留上游 203。Markdown、JSON、PDF、上游 404 和无粘贴登记时拒绝也已在内存路由验证。原正向断言见 `tests/security-invariants-plugin-local-page.test.ts:180`。 [队列对照](/private/tmp/molis-113-n-round3.k554HH/queue-ab.log) · [格式与状态](/private/tmp/molis-113-n-round3.k554HH/paste-rendered.log)

2. **Shelf 等不到手册标题。** 首轮浏览器已提交父页输入框，停在 `tests/security-invariants-plugin-pages.e2e.test.ts:497`。父页接收输入（`apps/workbench/src/browser/plugin-frame/parent.ts:588`），Shelf 先记录 `/clipboard`，再提交 `/items`（`modules/shelf/src/surface/browser/clips.ts:87`）。父页只在后一请求的值匹配时转交粘贴标记（`apps/workbench/src/browser/plugin-frame/fetch.ts:143`）。宿主复用第 1 项队列，Shelf 读取成功后按网页标题保存，再用返回的快照画出资料名（`modules/shelf/src/admissions.ts:203`、`modules/shelf/src/surface/browser/rows.ts:29`）。以同一父页选定值在内存中传送请求，首轮队列的 `/clipboard` 返回 200、`/items` 返回 400，手册零读取且架上没有该条目。当前队列只读手册一次，重开临时 Home 能读出 `Company handbook D19.md` 及其正文，渲染出的 `.shelf-name` 含目标标题。真实输入框和 iframe 操作仍须统筹跑原浏览器用例。 [Shelf 路由与保存记录](/private/tmp/molis-113-n-round3.k554HH/shelf-queue-ab.log)

3. **Jelly 代理响应报 `Buffer.concat` 类型错误。** 原用例的响应流会发出字符串 `# Manual`，读取器把它原样放进字节数组。第二轮曾把测试输入改成 Buffer，本轮在 `tests/jelly-source-providers.test.ts:555` 恢复了原输入，整条代理用例已与首轮提交逐字比对。`apps/local-host/src/public-https.ts:68` 读取流编码，`:82`、`:93` 按真实字节数检查传输与解压上限，`:95` 将字符串转成字节，`:98` 让解压器使用同一输入编码。Jelly 32/32 通过，覆盖代理与 NO_PROXY 直连分支。另验过多字节文字、混合字节块、带编码的 gzip 流及超限拒绝。 [Jelly 测试](/private/tmp/molis-113-n-round3.k554HH/jelly-source-providers.log) · [字节边界](/private/tmp/molis-113-n-round3.k554HH/bytes.log)

4. **Shelf 按钮断言锁定旧中文。** `tests/shelf-plugin.test.ts:417` 现在按 Manifest 声明的中、英、日三语渲染，定位 `data-shelf-paste-clip` 菜单项，分别断言它存在、文字等于 `t("shelf.ui.paste-current-clipboard")`。该键由 `modules/shelf/src/surface/ui.ts:65` 使用。Shelf 的 11 项无端口用例全部通过，另两项 HTTP 用例需要本机。 [Shelf 单元结果](/private/tmp/molis-113-n-round3.k554HH/shelf-units.log)

5. **模型 DNS 测试越过包边界。** 首轮测试直接引用 `agent-host/src/adapters`。第二轮已将 `tests/model-dns.test.ts:5` 改为使用 `@molis-ai/molis-work-service-agent-host`，所需两函数在 `horizontal/agent-host/src/index.ts:100` 已有公开导出。本轮 DNS 4/4 通过，`pnpm health:check --base origin/main` 通过，原文件新增一处内部导入的告警已消除。 [DNS 测试](/private/tmp/molis-113-n-round3.k554HH/model-dns.log) · [健康检查](/private/tmp/molis-113-n-round3.k554HH/health.log)

**验证范围。** `pnpm build`、`pnpm typecheck:tests:check` 和 `git diff --check` 通过。测试类型门禁与仓库既有基线持平。统一测试入口在执行用例前监听回环地址，沙箱返回 `EPERM`。随后用同一 Node 24.15.0 测试引擎、独立临时 Home 和机器槽执行了 49 项无端口用例，包含 2 项 S-44，全部通过。 [构建](/private/tmp/molis-113-n-round3.k554HH/build.log) · [类型门禁](/private/tmp/molis-113-n-round3.k554HH/test-types.log) · [运行器端口限制](/private/tmp/molis-113-n-round3.k554HH/runner.log) · [S-44](/private/tmp/molis-113-n-round3.k554HH/local-port-units.log)

**统筹本机复跑。** 从当前工作树构建后，逐文件执行 `node scripts/run-tests.mjs <文件>`。

- `tests/security-invariants-plugin-local-page.test.ts`，验证真实宿主 HTTP、上游状态及同文件全部拒绝场景。
- `tests/security-invariants-plugin-pages.e2e.test.ts`，验证真实父页弹窗、隔离 iframe、手册标题及重放拒绝。
- `tests/shelf-plugin.test.ts`，补全 `:576` 的演示项目 HTTP 和 `:636` 的 Shelf 路由用例。这两项在沙箱被端口限制挡在宿主启动时。
