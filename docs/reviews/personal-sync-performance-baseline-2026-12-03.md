# T1 · 个人同步链路盘点与性能基线

2026-12-03 · Molis Work 0.1.0 · `c969482e0dc61b7b7135d1d8e98acf8d6c9ea551`（分离 HEAD）

盘点覆盖个人空间打开「设置 → 同步」、保存集合、立即同步、自动同步和第二设备接收。第 7 轮为现行基线及验收口径。此前各轮记录保留供追溯。

## 第 7 轮基线与验收

本轮只更新盘点文档，可以交 Gemini 独立审阅。T1 验收覆盖仓库和同步链路、同修订基线、量化目标、六项前端初判及验证现状。T5 在最终集成修订完成全量回归与同工况复测。当前未实施性能改动，同修订多次测量的差值只反映环境及采样波动。

### 修订、环境和验证

工作树与宿主英文路径副本的基线均为 `c969482e0dc61b7b7135d1d8e98acf8d6c9ea551`。文档更新前 SHA-256 为 `31024a151b4b02959cb07d7b73d16babb297190d431f45480fe4bcce7f8d3c8d`，与 14:38 迁移记录吻合。宿主为 Apple Silicon 本机，执行器为 macOS 26.6.2 (25G83) arm64。Node v24.15.0、pnpm 11.9.0、冻结工作区依赖、Miniflare 5.20260918.0-alpha。执行器 Cargo 1.96.0、Node 内置 SQLite 3.51.3。预置 Swift 辅助程序的源码 SHA-256 指纹 `6ba9452caf73fee76975e53209e22dde090333466df90e85a98479be6790e972` 与当前输入一致。构建复用宿主产物，输入变化时须重新编译。

| 执行处 | 命令或检查 | 结果 |
| --- | --- | --- |
| r7 工作树 | `pnpm workspace:check` | 75 包、97 个合同子路径，0 错误（0.44 s） |
| r7 工作树 | `pnpm typecheck` / `pnpm build` | 通过（3.72 s / 9.59 s），工作区输入未变，命中 75/75 包缓存 |
| r7 工作树 | `pnpm lint` | 退出 1（14.07 s），7,182 个文件，526 个错误、3 个警告 |
| r7 工作树 | 9 文件进程内同步专项、`cargo fmt … --check` | 63/63（7.63 s）；Rust 格式通过（0.22 s） |
| r7 工作树 | `cargo check --offline --locked --manifest-path apps/sync-worker/Cargo.toml --target wasm32-unknown-unknown` | Rust Worker 目标检查通过（33.30 s） |
| r7 工作树 | 标准定向测试入口、环回探针 | **BLOCKED**。测试隔离器申请 `127.0.0.1` 端口时返回 `EPERM`，断言未启动 |
| r7 工作树 | `node apps/sync-worker/build.mjs` | **BLOCKED**。绑定生成工具 `wasm-bindgen 0.2.128` 下载在 DNS 查找处失败（4.39 s） |
| 同 SHA 宿主 | 独立英文路径类型检查、同步、浏览器、Worker | 类型检查通过 72.8 s，同步 29/29、浏览器 9/9，WASM 构建通过，真实 Worker 集成 1/1 |
| 同 SHA 宿主 | 14:38 迁移后本工作树 `pnpm typecheck` | 退出 0，包构建记录 75 built in 155.6 s，日志 `relocated-typecheck.log` |
| 同 SHA 宿主 | 英文清洁副本 `pnpm lint` | 基线失败，526 错误、3 警告，526 项均在 Git 跟踪文件，451 项在 `tests/`，见 `ascii/lint-clean-baseline.log` |
| 同 SHA 宿主 | `pnpm test --bail` | 记录下限 74/2234 文件，原生构建通过，完整退出状态未知。较早探测约 194 s 停止，首文件 19/19 |

原中文路径的 `pnpm typecheck`、`pnpm build`（r6）及宿主测试因 esbuild `Could not resolve …/project-home.ts` 受阻。入口 `build-client.mjs` 使用 `URL.pathname`，将百分号编码保留给 esbuild。迁移至英文路径后该工作树构建与类型检查通过。执行器环回 `EPERM` 依旧，HTTP 取独立宿主记录。宿主已能监听，现有材料未给出其全量最终退出结果。原生 Rust 宿主离线编译通过，单测和文档测试均为 0 项。 [构建入口](../../apps/workbench/tooling/build-client.mjs#L119)

宿主依据为 `verification/T1/results.md`。本轮可读宿主汇总，原始日志、逐请求样本和截图受沙箱权限限制，引用以下日志索引供审阅者核对。所有宿主测试和指标只归属以上应用基线 SHA。

### 同步和设置页测量

宿主实际 Rust/WASM Worker、本机 Miniflare 临时 D1、测试 Auth 替身、两个合成设备，一个账号、一个集合。每档先拉齐游标，预热 10 轮后，各采 100 次热空轮和双端交付。单进程顺序请求，每轮单条约 1 KiB、无附件，逐条校验接收值。D1 次数取 14:11 同工况独立实测，按 `first/all/run/raw/batch` 绑定调用计数。延迟取无计数器采样。

| 初始条数 | 空轮 P50/P95 ms | 双端 P50/P95 ms | 每场景错误 | D1 空轮/双端 |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 2.302/3.346 | 12.455/16.141 | 0/100 | 3/16 |
| 1,000 | 2.181/2.881 | 11.418/14.731 | 0/100 | 3/16 |

逐路由 D1 调用为 `GET /v1/round` 3、`POST /v1/changes` 5、`GET /v1/changes` 2、`GET /v1/quota` 1。逐接口延迟、响应字节和样本数的宿主原始输出见 `ascii/local-worker-baseline.log`，计数见 `ascii/d1-count.log`。r7 用真实协调器和内存 SQLite 传输适配器同规模测得 100/1,000 条双端响应体合计 3,375–3,379 B / 3,383–3,387 B，热空轮 477 / 479 B。两档双端各 14 次 SQLite 调用，简化写路径省去 Worker 每次写入的两次 schema 检查。分接口延迟、字节和样本见 `T1-evidence-r7.md`。

| r7 进程内场景 | P50/P95 ms | UTF-8 JSON B | 样本及结果 |
| --- | ---: | ---: | --- |
| 热 round，64 集合 × 1,000 条 | 0.1783/0.2410 | 18,610 | 0/200 错误，3 次 SQLite 调用 |
| 热 changes，`after=0`，相同规模 | 0.1945/0.2315 | 22,235 | 0/200 错误，2 次 SQLite 调用，返 20 条、`more=true` |
| changes 新键首次写，含 schema 校验 | 0.0351/0.0480 | 34 | 0/200 错误，5 次 SQLite 调用 |
| 同状态刷新，64 集合 | 1.1621/1.5910 | 27,763 | 0/200 错误，每次新建 580 个模拟节点 |
| 立即同步双击，64 集合 | 1.1518/1.4476 | 27,763 | 0/200 错误，每次仅 1 个 POST |
| 冲突首屏，10,000 条 | 1.4289/1.6834 | 6,885 | 0/200 错误，返 100 条 |
| 实际调度器合并两次写入通知 | 1502.0812/1502.3089 | — | 0/5 错误，每对只唤醒一次 |

同轮 SQLite 内存夹具单进程，正文 1,024 B，每场景预热 20 后采 200，SQL 使用预准备语句。设置采样运行真实脚本、模拟 DOM 与即刻完成的请求。调度表含实际 1.5 秒防抖。Chromium 由 14:14 宿主记录，真实本机应用打开 `/settings/sync`，`/api/sync` 固定返回 64 个集合的状态，宿主热启动，套件同期运行。如下每档 100 次，首个状态栏布局框及同步操作可用按动画帧判定。

| 视口 / HTTP 缓存 | 状态栏 P50/P95 ms | 同步可用 P50/P95 ms |
| --- | ---: | ---: |
| 1440 / 禁用 | 72.6/93.8 | 106.0/132.6 |
| 1440 / 启用 | 63.8/82.6 | 77.8/101.4 |
| 390 / 禁用 | 65.9/112.2 | 94.0/154.5 |
| 390 / 启用 | 61.9/102.0 | 75.4/115.4 |

同视口加载中和就绪截图、脚本与 400 次导航样本存于 `ascii/browser/`。禁用 HTTP 缓存模拟首次导航。应用冷启动、慢网几何位移、生产与浏览器贯通真实 Auth/D1 的指标留待后续。同一套测试需区分脚本耗时、浏览器导航及 Worker 调用耗时。

### 待验证的优化目标

| 优先级 / 后续阶段 | 已定位影响和基线 | 同工况目标 |
| --- | --- | --- |
| P1 / T2 设置刷新 | `settings-sync.ts` 每 5 秒可见轮询会重建集合和冲突节点。64 集合脚本刷新 P95 1.5910 ms、创建 580 节点 | P95 ≤1.27 ms（至少约 20%），连续 100 次无变化刷新零列表节点替换。宽窄视口保留保存前的焦点及滚动锚点 |
| P1 / T2 冲突列表 | `index.ts` 与 `progress.ts` 全量读取、排序及计算快照后截页。10,000 条首屏 P95 1.6834 ms | P95 ≤0.50 ms，当前页读取目标 ≤101 行，维持排序、游标失效重启、末页和去重。若计数与快照需单独查询，单列其成本 |
| P1 / T3 双端交付 | 1,000 条热宿主双端 P95 14.731 ms，16 个 D1 绑定调用 | 同样 10 次预热、100 次采样，P95 ≤11.78 ms（约 20%）、0/100 失败，双端 ≤16 次、空轮 ≤3 次，逐轮校验接收值 |
| P2 / T3 round 和读页 | 64 集合的 round 聚合按集合查高水位，P95 0.2410 ms；增量页用索引和 21 条哨兵窗口 | round P95 ≤0.19 ms，JSON ≤18,700 B，热 D1 ≤3 次。增量页保持 ≤20 条及字节预算，按 `after` 递增且无重复 |
| P2 / T2、T5 浏览器导航与触发 | 390 px 禁用缓存的同步可用 P95 154.5 ms，自动调度 P95 1502.3089 ms | 同一 Chromium 条件同步可用 P95 ≤140 ms，其余三档 P95 不超过各自基线；两次通知合并一轮，唤醒 P95 ≤1.6 s |

后端回归覆盖账号、空间、CAS 和重复投递。服务端响应保留 HTTP 状态与错误码，Host 和传输层将错误转为状态或条目失败记录，可按同步动作与上传/下载方向核查。跨 Host、Auth、D1 的统一阶段耗时仍待采集。按修订记录结果、变动量、错误与响应大小。撤回本轮只需撤回这份盘点文档。 [接口专项](../../tests/personal-sync.test.ts) · [Worker 集成](../../apps/sync-worker/test.mjs) · [传输层](../../modules/sync-replication/src/transport.ts)

## 第 6 轮状态与验证（历史）

**BLOCKED**。第 5 轮把 `DONE` 与仍有卡点同时登记，本轮按重跑结果修正。工作树为分离 HEAD `c969482e0dc61b7b7135d1d8e98acf8d6c9ea551`，与 `verification/T1/results.md` 的 T1 及英文路径宿主副本一致。本轮只修订盘点文档。

执行器为 macOS 26.6.2 arm64（Apple M5）、Node v24.15.0、pnpm 11.9.0、Cargo 1.96.0、冻结依赖及 Miniflare 5.20260918.0-alpha。`pnpm typecheck` 在 95.16 s 后退出 1。`apps/workbench/tooling/build-client.mjs:119` 将文件 URL 的 `pathname` 交给 esbuild，中文目录保留百分号编码，导致 `Could not resolve …/apps/workbench/src/browser/project-home.ts`。只读探针核实 `existsSync(url.pathname) === false` 且 `existsSync(fileURLToPath(url)) === true`。执行器环回预检仍为 `EPERM`，HTTP 验证取自宿主记录。 [构建入口](../../apps/workbench/tooling/build-client.mjs#L119)

`pnpm build` 在 88.14 s 后因同一 esbuild 路径错误退出 1。`pnpm lint` 在 23.284 s 后退出 1，检查 7,182 个文件，共 513 个错误、3 个警告，未应用修复。包级 Workbench 类型检查、无 HTTP 同步测试 63/63 和两项本地基准均通过。64 集合热 round P50/P95 为 0.1987/0.2638 ms、18,610 B、3 次 SQLite 语句；模拟刷新为 1.3701/2.3600 ms，创建 580 个模拟节点。各 200 样本、零错误。

验证结果表、数据和未解项见 `T1-evidence-r6.md`。宿主基线 `pnpm test --bail` **独立运行中／未完成**，记录显示原生构建已通过。宿主英文路径专项通过和真实 Worker/D1、Chromium 基线用作当前 HEAD 的证据。T5 仍须在最终修订完成全量自动化测试、类型检查、构建及同条件复测。

第 5 轮记录的 1,000 条宿主热负载双端 P50/P95 为 11.418/14.731 ms、0/100 错误，真实 D1 空闲 3 次、双端 16 次。Chromium 按宽窄视口和 HTTP 缓存启用/禁用配置共采样 400 次。以下保留各轮基线和量化目标，后续改动以各自修订复测。

## 第 5 轮基线与流转判定（历史）

2026-12-03 的宿主记录 `verification/T1/results.md` 指向 `c969482e0dc61b7b7135d1d8e98acf8d6c9ea551`，与本工作树和宿主英文路径副本一致。运行条件为 Apple Silicon、Node v24.15.0、pnpm 11.9.0、冻结工作区依赖及 Miniflare 5.20260918.0-alpha。执行器预检另核对 Cargo 1.96.0。宿主回环验证使用隔离环境，执行器环回仍为 `EPERM`（`BLOCKED`）。以下证据均对应当前基线提交。

### 宿主同步和真实 D1

实际 Rust/WASM Worker、本机 Miniflare 临时 D1、隔离 Auth 替身，以及合成设备 A/B。每档预热 10 轮，采样 100 轮，单进程，单条正文约 1 KiB，逐轮核验接收值。延迟来自未加计数器的采样；D1 次数来自 14:11 同工况的独立实测，单次发一个请求，保留 D1 绑定对象，统计 `first/all/run/raw/batch`，统计单位为绑定调用。

| 初始条数 | 空闲 P50/P95 ms | 双设备交付 P50/P95 ms | 各次采样错误 | D1 空闲/交付 |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 2.302/3.346 | 12.455/16.141 | 0/100 | 3/16 |
| 1,000 | 2.181/2.881 | 11.418/14.731 | 0/100 | 3/16 |

`GET /v1/round` 3 次、`POST /v1/changes` 5 次、`GET /v1/changes` 2 次、`GET /v1/quota` 1 次。记录索引为 `ascii/local-worker-baseline.log`（逐接口延迟/样本/响应字节）和 `ascii/d1-count.log`（计数），复现分别用 `node .t1-baseline/worker-baseline.mjs worker`、`node .t1-baseline/d1-probe.mjs worker`。

执行器在 Node v24.15.0 / SQLite 3.51.3 下重采本地响应尺寸。64 集合的热 round 为 18,610 B、P50/P95 0.2001/0.2987 ms，`after=0` 热变更页 22,235 B、P50/P95 0.2171/0.2930 ms、返 20 条并标记 `more=true`。每项预热 20 次、测量 200 次、失败 0。双端 1,000 条 SQLite 夹具的单轮汇总为 3,383–3,387 B、14 次本地 SQL；真实 Worker D1 以宿主的 16 次为准。

### 宿主 Chromium 同步设置

14:14，同一提交，真实 Chromium、真实本机应用与 `/settings/sync`。热宿主，固定 `/api/sync` 合成响应含 64 集合，全仓测试同期运行。分别禁用/启用 HTTP 缓存，宽 1440/390 px，各采 100 次导航。状态栏指标是首个有布局框的状态栏；操作可用是状态渲染完成且同步按钮可用。按动画帧检查。

| 视口宽度 | HTTP 缓存 | 状态栏 P50/P95 ms | 同步可用 P50/P95 ms | n |
| ---: | --- | ---: | ---: | ---: |
| 1440 | 禁用 | 72.6/93.8 | 106.0/132.6 | 100 |
| 1440 | 启用 | 63.8/82.6 | 77.8/101.4 | 100 |
| 390 | 禁用 | 65.9/112.2 | 94.0/154.5 | 100 |
| 390 | 启用 | 61.9/102.0 | 75.4/115.4 | 100 |

宿主 `ascii/browser/` 收录脚本、400 条原始记录、日志及宽窄两组同视口加载中/就绪截图，加载态使用延迟合成响应。复现 `node --import tsx --test .t1-baseline/browser-baseline.mjs`，用 `BENCH_OUTPUT` 指定可写证据目录。几何位移量、资源瀑布、冷启动应用、生产/Auth/D1 浏览器联合测量仍待后续补录。执行器 64 集合脚本刷新 P50/P95 1.3530/2.0465 ms，创建 580 模拟节点；双击只有一次 POST；实际调度器两次通知合并一次，P95 1,502.0863 ms。

### 验证和各阶段门槛

本轮通过 `pnpm workspace:check`（75 包、97 子路径）、`cargo fmt --manifest-path server/Cargo.toml --check`、`pnpm --filter @molis-ai/molis-work-app-workbench typecheck`、九文件无 HTTP 同步测试 63/63，以及两个局部基准。宿主英文路径此前通过 TypeScript 检查、同步 29/29、浏览器 9/9 和 WASM Worker 1/1。后续宿主 `cargo test --locked --offline --manifest-path server/Cargo.toml` 编译成功，单测和文档测试均 0 项。中文路径的原有 Workbench 构建失败详见第 4 轮；本轮只更新盘点与验证文档。

| 阶段 | 对照依据 | 结论与后续证据 |
| --- | --- | --- |
| T1 仓库、链路、现有测试现状与基线 | 目录和脚本核验；链路图及前端六项矩阵；宿主延迟、D1 调用、400 次导航及宽窄截图；本地 SQL/字节及触发复测；T2/T3 目标 | 第 5 轮登记为可提交审阅。回执因状态与失败栏不一致被退回，第 6 轮按实跑结果重新判定。各环境范围见 `T1-evidence-r5.md`。 |
| 基线提交的全量验证 | 宿主记录 `pnpm test --bail` 已从头启动，原生构建通过，完整结果待退出（`ascii/full-test.log`） | **独立运行中 / 未完成**。此前约 194 s 停止的探测是另一执行记录。 |
| T5 最终交付 | 最终修订须完整自动化测试、类型检查、构建均通过，并与 T1 同条件复测 | 待最终修订验证。当前证据只作 T5 对照输入。 |

量化目标保留为后续优化参考。T2 同状态刷新减少列表节点替换并保持按钮/滚动稳定，沿用 `≤3.06 ms` 和 100 次 0 替换的目标，逐格复测真实导航与操作可用。T3 在宿主 1,000 条相同热负载下目标 P95 ≤11.78 ms、0/100 错误，同时对照已测空闲 3 次、双端 16 次 D1 调用。逐提交保存命令、修订、负载与结果，再计算差值。

## 第 4 轮宿主基线与执行器复验（历史）

2026-12-03 交付工作台宿主记录 `verification/T1/results.md` 的 T1 和独立英文路径验证副本均为 `c969482e0dc61b7b7135d1d8e98acf8d6c9ea551`，与当前分离 HEAD 一致。宿主环境为本机 Apple Silicon、Node v24.15.0、pnpm 11.9.0、冻结工作区依赖、Miniflare 5.20260918.0-alpha。用隔离测试数据运行实际 Rust/WASM Worker、Miniflare 临时 D1、隔离 Auth 和双合成设备。每档预热 10 轮，采 100 轮，单进程驱动、每轮约 1 KiB，确认接收端数据。

| 初始记录数 | 宿主空轮 P50/P95 | 宿主双端交付 P50/P95 | 采样错误 |
| ---: | ---: | ---: | ---: |
| 100 | 2.302/3.346 ms | 12.455/16.141 ms | 0/100 |
| 1,000 | 2.181/2.881 ms | 11.418/14.731 ms | 0/100 |

英文路径宿主的 `pnpm typecheck` 通过（72.8 s）、同步专项 29/29（26.1 s）、浏览器行为专项 9/9（17.0 s）、Rust/WASM 构建通过、双设备/鉴权/CAS/隔离测试 1/1（19.4 s）。`pnpm test` 在约 194 s 停止，首文件 19/19，2,234 文件全量待验。宿主 localhost 监听和连接通过，执行器的环回预检仍报 `EPERM`，本轮 HTTP 采用宿主记录。

当前中文路径执行 `pnpm typecheck` 在 86.57 s 后退出 1。`apps/workbench/tooling/build-client.mjs:119` 使用 URL 的 `pathname`，esbuild 收到百分号编码路径并报 `Could not resolve`。同一构建故障在宿主中文路径阻塞 `pnpm typecheck` 和 `pnpm test`。本轮执行器用预置工具运行包级 Workbench `typecheck` 通过（19.862 s），九个无 HTTP 同步文件 63/63（6.298 s）。完整命令、时序与未测状态见交付附件 `T1-evidence-r4.md`。 [构建入口](../../apps/workbench/tooling/build-client.mjs#L119)

同一设备上用本轮 Node 24.15.0 / SQLite 3.51.3 重采局部基准。64 集合脚本刷新 P50/P95 2.1337/3.8277 ms，创建 580 个模拟节点；双击只触发一个 POST。64 集合热 round 0.3009/0.6562 ms，18,610 B，3 次 SQLite 查询；热变更页 0.3797/0.7668 ms，`after=0` 返 20 条、22,235 B，2 次 SQLite 查询。各项 200 样本、零错误。这些局部采样使用同一执行器与工作树，环境与前三轮及宿主 Worker 有别，后续按各自相同工况比较。

第 4 轮延迟采样移除了无法代理 Worker 的 D1 包装器，记录了逐接口时延和响应体日志索引。第 5 轮补充 D1 次数以及 Chromium 首屏和宽窄屏截图证据。以宿主 1,000 条热样本为 T3 对照，建议相同工况双端交付 P95 ≤11.78 ms、0/100 错误。T2 优先将同状态刷新降至 P95 ≤3.06 ms，连续 100 次刷新不替换列表节点。每次后续改动均以当次修订重新测量。

## 第 3 轮复验与交付范围

工作树 HEAD 为 `c969482e0dc61b7b7135d1d8e98acf8d6c9ea551`，项目版本 0.1.0。相对 HEAD 唯一新增路径（从工作树根起）为 `docs/reviews/personal-sync-performance-baseline-2026-12-03.md`，第 2 轮的 712 行证据保留于同一文档。`git diff --name-only` 无已跟踪文件改动，交付前复核 `git ls-files --others --exclude-standard` 仅列此文档。前轮 `.t1-r2/`、`.t1-local/` 以及本轮 `.t1-r3/` 均已清理。样本写入两套临时 Home 和内存 SQLite 夹具，生产配置、远端分支及真实数据库均未使用。

63 项同步源码测试复验通过。端到端链路的身份与接口、协调器、事务和数据访问边界见后文“端到端链路”和“`server/src` 边界”。本轮核对到 `sync/mod.rs` 调用身份和 schema 守卫，`changes.rs` 以命名空间、基线和回执驱动提交，SQLite 触发器守住选择、配额和归属。`round.rs` 的每集合两个索引查询属于单条批量读取，实测 SQLite 路径的单轮请求只调用策略、摘要、容量三次。线上 D1 绑定调用次数仍待实测。[服务端路由](../../server/src/sync/mod.rs#L39) · [轮次查询](../../server/src/sync/round.rs#L18) · [回执](../../server/src/sync/changes.rs#L76) · [事务触发器](../../server/migrations/0001_sync.sql)

### 工况与证据等级

| 环境 | 版本、设备和负载 | 数据、样本与缓存 |
| --- | --- | --- |
| 本地协调器与 SQLite | macOS 26.6.2（25G83）arm64，Apple M5、10 核、16 GiB，Node 24.22.3 和 SQLite 3.54.1。单进程、并发 1、双临时 Home；真实协调器和实际 SQL，进程内传输 | 单账号一集合，预填 100 / 1,000 条，正文 1,024 B，无附件。两端游标拉齐后预热 10 轮，分别采 100 次空轮与双端交付；语句已准备，无网络或 Worker 缓存。 |
| 本地 SQL、Workbench、调度 | 同一设备和 HEAD，Node 26.4.0、SQLite 3.53.2，单进程、并发 1。Workbench 运行实际脚本和模拟 DOM | 8 集合 ×100 条及 64 集合 ×1,000 条，1,024 B/条。SQL/脚本每场景预热 20、采 200；冲突 100/10,000 条各采 200；调度 5 次。内存库保留热页；schema 检查分支额外执行守卫语句；浏览器缓存状态待测。 |
| 隔离测试环境 | 待启动完整 Host、Chrome 158.0.8127.89、本地 Rust/WASM Worker、Miniflare、测试 Auth、临时 D1/R2 | 端到端 0 个样本。计划按相同数据量、并发 1/3、冷启动和热缓存采样；真实 HTTP P50/P95、错误率、字节、绑定往返、页面布局/绘制均待补。 |

### 第 3 轮实测

每档局部协调器样本错误率 0%。双端历时含写入至接收方验证、六次响应体和全部本地传输 SQL 调用。对照为相同 HEAD 的第 2 轮数据，两次运行的差值反映环境波动。

| 本地指标 | 100 条 P50/P95 ms | 1,000 条 P50/P95 ms | 第 3 轮响应体 B（两档） | 本地 SQLite 调用 |
| --- | ---: | ---: | --- | ---: |
| 空轮，n=100/档 | 0.767 / 0.980 | 0.718 / 0.969 | 477 / 479 | 3 |
| 双端交付，n=100/档 | 2.655 / 3.279 | 2.572 / 3.408 | 3,375–3,379 / 3,383–3,387 | 14 |
| GET `/v1/round`，n=200/档 | 0.037 / 0.060 | 0.030 / 0.039 | 477 / 479 | 3 |
| POST `/v1/changes`，n=100/档 | 0.043 / 0.063 | 0.038 / 0.050 | 32 / 33 | 3 |
| GET `/v1/changes`，n=200/档 | 0.067 / 0.095 | 0.058 / 0.070 | 1,173–1,175 / 1,174–1,176 | 2 |
| GET `/v1/quota`，n=100/档 | 0.017 / 0.034 | 0.012 / 0.014 | 43 / 44 | 1 |

双端交付 P95 相对第 2 轮的 3.175/3.075 ms 分别增加 0.104/0.333 ms。64 集合 SQL 热 round P50/P95 为 0.1326/0.1486 ms（P95 变化 −0.0459 ms，18,610 B，3 次 SQL），changes 为 0.1449/0.1566 ms（−0.0624 ms，22,235 B，2 次 SQL）。变化页 `after=0` 取 21 条哨兵窗口、返 20 条、`more=true`，两档断言均通过。写请求到真实 D1 还会经 `validate_schema`，本表的协调器适配器写阶段未执行该分支。

64 集合脚本首次绑定 P50/P95 0.9373/1.2910 ms，可见刷新 0.7442/1.2060 ms（刷新 P95 −0.4860 ms），双击立即同步 0.7394/1.2124 ms，200 次均只有 1 次 POST；刷新仍新建 580 个模拟节点。10,000 条冲突的首屏 P50/P95 0.8107/0.8570 ms（P95 −0.4920 ms），每页 100 条且跨页无重复。实际调度器两次本机通知折成一次唤醒，P50/P95 1,500.9482/1,501.9132 ms，错误 0/5。

### 下一轮可验证目标

| 场景 | 本轮实测 | 同口径目标与断言 |
| --- | --- | --- |
| 可见无变化刷新，64 集合 | P95 1.2060 ms，重建 580 个模拟节点 | P95 ≤0.8 ms（降至少 33.7%），连续 100 次同状态刷新均不替换列表节点。真实浏览器额外查保存后焦点与滚动位置。 |
| 冲突分页，10,000 项 | P95 0.8570 ms，返回 100 项 | P95 ≤0.5 ms（降至少 41.7%），每页读取 ≤101 项，覆盖并发变动后游标重启、末页与无重复。 |
| 热 round，64 集合 | P95 0.1486 ms，3 次 SQL，18,610 B | P95 ≤0.12 ms（降至少 19.2%），≤3 次热 D1 调用、响应 ≤18,700 B。真实 D1 延迟以隔离 Worker 样本单列。 |
| 自动同步与前端首次操作 | 调度 P95 1,501.9132 ms，浏览器首屏待测 | 两次通知合并为一轮，P95 ≤1.6 s。隔离浏览器同视口采首次/回访各 100 次，主体可见 P95 ≤500 ms，操作可用 P95 ≤750 ms。 |

### 实际验证命令与原始错误摘录

所列时间为本轮 wall clock。临时目录限制在工作树内。运行时环境为 `OPENSSL_CONF=/dev/null`、`TMPDIR="$PWD/.t1-r3/temp"`、`GIT_CONFIG_NOSYSTEM=1`、`GIT_CONFIG_GLOBAL=/dev/null`，npm 和 Cargo 的离线缓存及 Cargo target 位于 `.t1-r3/`。

| 真实命令 | 结果 | 耗时 |
| --- | --- | ---: |
| `git status && git branch --show-current && git rev-parse HEAD` | 通过，分离 HEAD，SHA 同上 | 0.177 s |
| `ls -la && find server/src -maxdepth 3 2>/dev/null \|\| true` | 通过，服务端文件和目录已核对 | 0.010 s |
| `cat package.json && (test -f server/package.json && cat server/package.json \|\| true)` | 通过，无 Server npm 清单，实际清单是 `server/Cargo.toml` | 0.006 s |
| `pnpm install --frozen-lockfile --offline` | 进程启动 `Operation not permitted` | 0.006 s |
| `pnpm test` | 进程启动 `Operation not permitted`，退出 126 | 0.004 s |
| `pnpm typecheck` | 进程启动 `Operation not permitted`，退出 126 | 0.004 s |
| `pnpm workspace:typecheck` | 进程启动 `Operation not permitted` | 0.004 s |
| `npm run typecheck` | `EBADDEVENGINES`，系统 Node 26.4.0 超出 24.15.x | 0.678 s |
| `npm --prefix .t1-r3 exec --offline --package=pnpm@11.9.0 -- pnpm --version` | `ENOTCACHED`，本轮工作树离线缓存缺 pnpm | 0.130 s |
| `node scripts/run-tests.mjs tests/personal-sync.test.ts` | `listen EPERM: operation not permitted 127.0.0.1` | 0.087 s |
| `node scripts/run-tests.mjs tests/personal-sync.e2e.test.ts` | 同上，未启动浏览器测量 | 0.099 s |
| `node scripts/run-tests.mjs tests/sync-consent.e2e.test.ts` | 同上 | 0.057 s |
| `node scripts/workspace-packages.mjs` | 通过，75 包、97 子路径、0 错误 | 0.412 s |
| `cargo fmt --manifest-path server/Cargo.toml --check` | 通过 | 0.340 s |
| `cargo check --offline --locked --manifest-path server/Cargo.toml --target wasm32-unknown-unknown` | `no matching package named hex found` | 0.181 s |
| `cargo clippy --offline --manifest-path server/Cargo.toml --target wasm32-unknown-unknown --all-targets --locked -- -D warnings` | 同上 | 0.119 s |
| `npm --prefix examples/personal-sync-tools ci --offline` | `ENOTCACHED`，缺 `youch-core` | 0.499 s |
| `npm --prefix examples/personal-sync-tools test` | 测试命令启动后退出 255 | 0.130 s |
| `node --import tsx --import ./examples/personal-sync-tools/environment.mjs --test apps/sync-worker/test.mjs` | `ERR_MODULE_NOT_FOUND`，缺 `tsx` | 0.070 s |
| `node apps/sync-worker/build.mjs` | `spawnSync worker-build EPERM` | 0.043 s |
| `/Applications/ChatGPT.app/Contents/Resources/node --experimental-transform-types --import ./.t1-r3/source-loader.mjs .t1-r3/coordinator.mjs worker` | `MODULE_NOT_FOUND`，缺 `miniflare` | 0.764 s |
| `/Applications/ChatGPT.app/Contents/Resources/node --experimental-transform-types --import ./.t1-r3/source-loader.mjs .t1-r3/coordinator.mjs sqlite` | 通过，见本轮协调器及 SQL 基线 | 1.786 s |
| `node .t1-r3/baseline.mjs` | 通过，原基准覆盖 SQL、Workbench 脚本、冲突页和调度 | 9.852 s |

源码回归直接执行下列命令，耗时 2.140 s，63/63 通过。使用前一轮的同一解析器和基准源码，从本文代码块提取至 `.t1-r3/`，并将仓库内两份供应包解压到同名目录下的 `vendor/`。使用标准包管理器构建完整工作区后可用仓库测试和类型检查入口。

```sh
/Applications/ChatGPT.app/Contents/Resources/node --experimental-transform-types \
  --import ./.t1-r3/source-loader.mjs --test \
  tests/sync-device.test.ts tests/sync-selection-dependencies.test.ts \
  tests/sync-baseline-triggers.test.ts tests/sync-tracking.test.ts \
  tests/sync-status-selection.test.ts tests/sync-item-isolation.test.ts \
  tests/security-invariants-personal-sync.test.ts \
  tests/security-invariants-sync-cloud-history.test.ts \
  tests/security-invariants-sync-cache-protection.test.ts
```

以下保留原输出中的报错行，pnpm 启动日志的本机目录以工作区说明中的路径标识。

```text
Error: listen EPERM: operation not permitted 127.0.0.1
  code: 'EPERM',
  errno: -1,
  syscall: 'listen',
  address: '127.0.0.1'
Operation not permitted
npm error code ENOTCACHED
npm error request to https://registry.npmjs.org/pnpm failed: cache mode is 'only-if-cached' but no cached response is available.
Error: Cannot find module 'miniflare'
  code: 'MODULE_NOT_FOUND',
Error: spawnSync worker-build EPERM
error: no matching package named `hex` found
```

独立 TCP 探针 `node -e 'require("node:net").createServer().listen(0,"127.0.0.1",function(){this.close()})'` 在 0.064 s 内得到同一个 `listen EPERM`，问题发生在仓库测试建立 fixture 之前。pnpm 启动报错指向 `~/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback/pnpm`。本轮状态 `BLOCKED`。端到端需要可用的本地环回、锁定的 Node/pnpm 及构建依赖。实际浏览器、Host HTTP、Worker、D1/R2 的测量仍待完成。

## 第 2 轮复验

原工作树 HEAD 未变。利用同机可执行的 Node 24.22.3，通过临时模块解析器运行了 9 份同步测试，共 63 项通过。解析器只映射现有 workspace 导出和两个仓内供应包，运行仓库原测试与源码。这批覆盖设备同意与停用、迟到撤权、退避、分层并行、冲突分页、资源隔离、失败重放、云历史合同和本地缓存保护。类型检查仍需锁定工具，标准测试启动器仍受环回权限影响。

### 双端协调器与 SQLite

Apple M5（10 核、16 GiB），macOS 26.6.2 arm64，Node 24.22.3、SQLite 3.54.1。两个临时 Home、真实 `PersonalSync`、owner 副本和游标，以同进程 `fetch` 适配器执行 `server/src/sync` 提取的 SQL。每档 1 个集合，预填 100 或 1,000 条，每条正文 1,024 B，单账号，无附件，并发 1。先拉齐两端，预热 10 轮，再各执行 100 次空轮和双端同步。每次双端同步从写入新键到第二端内容核对完毕，字段字节为未压缩响应体大小。`SQLite 次数` 为适配器真正执行的查询次数，守卫分支沿用第 1 轮单测。Host HTTP、Rust WASM、D1/R2、Auth 和浏览器真实体验待补。

| 操作 | n / 档 | 100 条 P50/P95 ms | 1,000 条 P50/P95 ms | 100 / 1,000 条响应体 B | 每样本 SQLite 次数 |
| --- | ---: | ---: | ---: | --- | ---: |
| 空轮（协调器） | 100 | 0.782 / 0.939 | 0.712 / 0.921 | 477 / 479 | 3 |
| 双端写入至接收（6 次请求） | 100 | 2.690 / 3.175 | 2.537 / 3.075 | 3,375–3,379 / 3,383–3,387 | 14 |
| GET `/v1/round`（传输适配器） | 200 | 0.038 / 0.058 | 0.030 / 0.041 | 477 / 479 | 3 |
| POST `/v1/changes`（新键） | 100 | 0.042 / 0.062 | 0.038 / 0.049 | 32 / 33 | 3 |
| GET `/v1/changes`（含确认回拉） | 200 | 0.067 / 0.095 | 0.058 / 0.072 | 1,173–1,175 / 1,174–1,176 | 2 |
| GET `/v1/quota` | 100 | 0.017 / 0.030 | 0.012 / 0.014 | 43 / 44 | 1 |

表中各行各档观测错误率 0%。1,000 条初始同步触及每轮分页上限，预填阶段验证后续轮次收齐，再开始计时。实测热空轮一次 `/v1/round`。每个双端样本依次有两次 round、一次上传、两次拉取和一次写后配额请求。配额请求串接在写入轮之后，可单独计入后续 RTT 分析。真实写入的两次 schema 检查由 Rust 执行，当前适配器写入次数只反映回执和插入。

### 第 1 轮同口径复测

使用原来的 Node 26.4.0、SQLite 3.53.2、数据和预热规则重新执行。错误计数、响应体大小、SQL 次数、创建节点数与前轮一致。计时差值是同一 HEAD 两次运行的波动。以下 A/B 对应原来的 8/64 集合，冲突用各自的 100/10,000 项。

| 指标 | A P50/P95 ms，R1 → R2 | ΔP95 ms | B P50/P95 ms，R1 → R2 | ΔP95 ms |
| --- | --- | ---: | --- | ---: |
| round 热读 | 0.0177 / 0.0196 → 0.0202 / 0.0225 | +0.0029 | 0.1331 / 0.1492 → 0.1629 / 0.1945 | +0.0453 |
| round 带 schema 检查 | 0.0223 / 0.0248 → 0.0271 / 0.0295 | +0.0047 | 0.1382 / 0.1677 → 0.1715 / 0.2111 | +0.0434 |
| changes 热读 | 0.1120 / 0.1380 → 0.1356 / 0.1568 | +0.0188 | 0.1496 / 0.1742 → 0.1819 / 0.2190 | +0.0448 |
| changes 带 schema 检查 | 0.1171 / 0.1440 → 0.1479 / 0.1731 | +0.0291 | 0.1519 / 0.1654 → 0.1865 / 0.2379 | +0.0725 |
| changes 新键写入 | 0.0222 / 0.0265 → 0.0267 / 0.0314 | +0.0049 | 0.0258 / 0.0327 → 0.0308 / 0.0393 | +0.0066 |
| Workbench 首次绑定 | 0.2163 / 0.3335 → 0.2539 / 0.3835 | +0.0500 | 0.9524 / 1.0305 → 1.3964 / 1.9564 | +0.9259 |
| Workbench 可见刷新 | 0.0568 / 0.0661 → 0.0608 / 0.1266 | +0.0605 | 0.7517 / 1.2370 → 1.0764 / 1.6920 | +0.4550 |
| Workbench 双击立即同步 | 0.0532 / 0.0632 → 0.0571 / 0.0850 | +0.0218 | 0.7503 / 0.8531 → 1.0677 / 1.6316 | +0.7785 |
| 冲突首屏（100 / 10,000 项） | 0.0089 / 0.0114 → 0.0108 / 0.0200 | +0.0086 | 0.8111 / 0.8723 → 1.1000 / 1.3490 | +0.4767 |

调度器五次复测 1,501.0784 / 1,503.7588 ms，P95 增 2.3122 ms，两次通知依旧合并为一次唤醒，错误 0/5。沿用后文量化目标，64 集合同状态刷新 P95 ≤0.8 ms、0 个列表节点替换。对端到端尚无实测的指标，后文保留待复测目标和样本设计。

### 第 2 轮执行记录

各命令从仓库根运行，计时为本次 wall clock。Git 使用 `GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null`，Node 使用 `OPENSSL_CONF=/dev/null`，临时文件与离线包缓存位于 `.t1-r2/`。完整参数和可复现入口见[复跑第 2 轮](#复跑第-2-轮)。

| 具体命令 | 实测结果 | 时间 |
| --- | --- | ---: |
| `git status && git branch --show-current && git rev-parse HEAD` | 分离 HEAD，盘点文档和当时的临时目录为未跟踪文件 | 0.113 s |
| `ls -la && find server/src -maxdepth 3 2>/dev/null \|\| true` | 通过，核对 server 同步和 IM 文件 | 0.008 s |
| `cat package.json && (test -f server/package.json && cat server/package.json \|\| true)` | 通过，根 Node/pnpm 脚本已核对，服务端清单另查 `cat server/Cargo.toml` | 0.003 s |
| `sh .t1-r2/v g` | 上述三条盘点命令均执行 | 0.240 s |
| `pnpm install --frozen-lockfile --offline` | pnpm 启动 `Operation not permitted` | 0.012 s |
| `pnpm typecheck` | pnpm 启动 `Operation not permitted` | 0.005 s |
| `pnpm workspace:typecheck` | pnpm 启动 `Operation not permitted` | 0.006 s |
| `npm run typecheck` | `EBADDEVENGINES`，Node 26.4.0 与 24.15.x 锁定版本不符 | 0.131 s |
| `node scripts/workspace-packages.mjs` | 通过，75 包，97 合同子路径，0 错误 | 0.191 s |
| `node scripts/run-tests.mjs tests/personal-sync.test.ts` | `listen EPERM: operation not permitted 127.0.0.1` | 0.059 s |
| `node scripts/run-tests.mjs tests/sync-consent.e2e.test.ts` | 同上，未开始浏览器断言 | 0.037 s |
| `node scripts/run-tests.mjs tests/personal-sync.e2e.test.ts` | 同上，未采设置页截图 | 0.067 s |
| `node --import tsx --test tests/sync-device.test.ts` | `ERR_MODULE_NOT_FOUND`，缺 tsx | 0.068 s |
| `sh .t1-r2/v t` | Node 24.22.3 源码运行，63/63 通过 | 1.878 s |
| `/Applications/ChatGPT.app/Contents/Resources/node --experimental-transform-types --import ./.t1-r2/source-loader.mjs --test tests/personal-sync.test.ts` | 需完整宿主的用例在模块加载时报 `ERR_MODULE_NOT_FOUND: ajv` | 0.392 s |
| `cargo fmt --manifest-path server/Cargo.toml --check` | 通过 | 0.231 s |
| `cargo check --offline --locked --manifest-path server/Cargo.toml --target wasm32-unknown-unknown` | `no matching package named hex found` | 0.157 s |
| `cargo clippy --offline --manifest-path server/Cargo.toml --target wasm32-unknown-unknown --all-targets --locked -- -D warnings` | 同上 | 0.073 s |
| `cargo test --offline --locked --manifest-path server/Cargo.toml` | 同上 | 0.039 s |
| `npm --prefix examples/personal-sync-tools ci --offline` | `ENOTCACHED`，缺 `youch-core` | 0.279 s |
| `npm --prefix examples/personal-sync-tools test` | 启动脚本后退出 1，直接执行下条命令定位缺失的运行时 | 0.303 s |
| `node --import tsx --import ./examples/personal-sync-tools/environment.mjs --test apps/sync-worker/test.mjs` | `ERR_MODULE_NOT_FOUND`，缺 tsx | 0.064 s |
| `node apps/sync-worker/build.mjs` | `spawnSync worker-build EPERM` | 0.026 s |
| `sh .t1-r2/v b` | 真实 Worker 基准在启动前报 `Cannot find module 'miniflare'` | 1.024 s |
| `sh .t1-r2/v p` | 实际协调器加 SQLite 局部基准通过 | 1.673 s |
| `node .t1-r2/baseline.mjs` | 第 1 轮局部基准同条件重跑通过 | 10.646 s |

直接探测 `node -e 'require("node:net").createServer().listen(0,"127.0.0.1",function(){this.close()})'` 也报 `listen EPERM`，Node 26.4.0 下耗时 0.033 s。用 `/Applications/ChatGPT.app/Contents/Resources/node` 执行相同脚本同样报错，耗时 0.085 s。Chrome 158.0.8127.89 的 `--version` 能运行，`'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' --headless --disable-gpu --no-first-run --no-default-browser-check --user-data-dir="$PWD/.t1-r2/chrome" --dump-dom about:blank` 启动退出 134，耗时 0.016 s。工作树内无可运行的 pnpm、完整 workspace 依赖、Worker 构建产物或 Miniflare。第 2 轮仍标 `BLOCKED`，待能使用锁定依赖及环回的本地测试环境补齐类型检查、真实 Host/Worker 端到端指标和浏览器性能。

## 仓库与可用脚本

| 位置 | 技术栈和职责 | 已核实入口 |
| --- | --- | --- |
| 根目录、`apps/desktop` | pnpm workspace，TypeScript/Node，Tauri 桌面壳，工作区还包括 `packages`、`modules`、`horizontal`、`plugins` | `pnpm build`、`pnpm typecheck`、`pnpm test:run <文件>`、`pnpm lint` |
| `apps/workbench`、`apps/local-host` | TypeScript 渲染与浏览器脚本，Node HTTP、本机账号及项目宿主，SQLite owner 分库 | `tests/sync-consent.e2e.test.ts`、`tests/personal-sync.test.ts`、`tests/sync-device.test.ts` |
| `modules/sync-replication`、`packages/{contracts,storage,plugin-sdk,plugin-runtime}` | 同步协调、合同、SQLite 日志和副本接口、内容编解码、插件注册与所有权校验 | `tests/sync-tracking.test.ts`、`tests/sync-selection-dependencies.test.ts`、`tests/sync-status-selection.test.ts` |
| `server`、`apps/sync-worker` | Rust 2024 库 `molis-work-server` 和 Cloudflare WASM 入口，D1 与私有 R2。`server` 由 Cargo 管理 | `cargo fmt --manifest-path server/Cargo.toml --check`，WASM `cargo clippy`，`examples/personal-sync-tools` 中的 `npm run build` 和 `npm test` |

`workspace:check` 核实 75 个登记包、75 个唯一包名、97 个合同子路径。根清单锁定 Node 24.15.x、pnpm 11.9.0。根历史性能记录是 `specs/personal-cloud-sync/optimization-delivery.md`。本次从清单、脚本和个人同步规格核对到现有行为测试及其他模块的性能脚本，个人同步 P50/P95 用附录的本轮采样程序取得。[工作区清单](../../package.json) · [Worker 联调说明](../../apps/sync-worker/README.md) · [历史记录](../../specs/personal-cloud-sync/optimization-delivery.md)

## 端到端链路

```mermaid
flowchart LR
    UI["Workbench · 同步设置 / 指示器 / 首次同意"] -->|"本机 /api/sync"| H["Host · 当前个人空间 / 账号租约"]
    W["本机业务写入"] --> O["owner 分库事务及变更日志"]
    W -->|"通知本机变更"| H
    H --> C["PersonalSync · 设备偏好 / 策略缓存 / 调度"]
    O <-->|"待上传 / 接收 / 回执"| C
    C -->|"Bearer · 轮询 / 游标页 / 变更 / 附件"| R["Worker → server::sync"]
    R --> A["Auth · 验证用户与应用，派生空间"]
    R --> D["D1 · 策略 / 事件 / head / 回执 / 配额"]
    R --> B["R2 · 私有附件分块"]
    D -->|"head / 增量页 / 回执"| R
    B -->|"分块 / 校验"| R
    R -->|"下一设备的同步请求"| T["接收端协调器 → owner 校验 / 事务入库"]
    C -->|"状态 / 进度"| UI
```

1. 设置挂载时读取 `GET /api/sync`，Host 刷新集合登记并汇总状态。首轮设备同意读取同一路径，指示器走 `?view=indicator` 并优先复用快照。保存集合用 `PUT /api/sync/policy`，校验登记和依赖后调用云端 `PUT /v1/policy`，成功后缓存策略，自动开启时另跑一轮。设备开关 `PUT /api/sync/device` 存入账号 Home 的 `sync/device.json`。`POST /api/sync/run` 等一轮完成并返回更新后的状态。[设置](../../apps/workbench/src/settings-sync.ts) · [设备同意](../../apps/workbench/src/browser/sync-consent.ts) · [本机路由](../../apps/local-host/src/space-sync-http.ts) · [协调器](../../modules/sync-replication/src/index.ts)
2. Host 检查选定空间、会话、来源和变更授权，用个人账号租约装配静态平台集合与声明式 Runtime 集合。退出、切换空间或停用会停止调度、取消旧请求，迟到写入仍受租约与 owner 门禁检查。本机业务写入触发后台唤醒，已开启自动同步时合并 1.5 秒内的触发。空闲轮次逐步延至 30/60/120 秒，活跃后回到 15 秒，遵守 `Retry-After`。手动同步合流到同一进行中轮次。[空间宿主](../../apps/local-host/src/space-web-server.ts) · [集合装配](../../apps/local-host/src/personal-sync.ts) · [调度](../../modules/sync-replication/src/scheduler.ts) · [传输](../../modules/sync-replication/src/transport.ts)
3. 每轮从 `/v1/round` 拉策略、配额和各集合 head。head 只提示是否要拉取，游标只由本机接收进度推进。集合按声明依赖分层，同层最多 3 路。`GET /v1/changes?namespace=…&after=…` 每页至多 20 条、约 2 MiB，每集合每轮最多 40 次拉取和 40 次发布。收到的 DTO 先由 owner 校验，需要附件时经 R2 拉块并校验摘要，再在目标分区提交内容与回执。失败按项记录及重试，缺少关联资产保留等待状态。主库 `sync/sync.db` 保存策略、分区/失败游标和传输日志，owner 库保存业务事实与副本日志。[协调器](../../modules/sync-replication/src/index.ts) · [同步库](../../modules/sync-replication/src/database.ts) · [增量分页](../../server/src/sync/changes.rs) · [内容解码](../../modules/sync-replication/src/decode-content.ts)
4. 上传从 owner 队列冻结操作，经 SDK 编解码按需将附件拆块，走云端 `status`、`reserve`、`chunk`、`complete`。`POST /v1/changes` 携带策略修订、操作 ID、基线修订和附件引用。D1 的接纳与提交触发器同次校验选择、CAS、额度和附件可用性，写入事件、head、回执和计量。操作回执支持幂等重放。客户端确认回执，并继续按事件顺序消费。云端历史与回收站另按需分页，冲突选择与恢复复用 owner 校验和回执机制。[D1 基线](../../server/migrations/0001_sync.sql) · [R2 接口](../../server/src/sync/blobs.rs) · [传输预算](../../modules/sync-replication/src/blob-transfer.ts) · [历史与回收](../../server/src/sync/history.rs)

## `server/src` 边界

| 模块 | 职责与存储边界 |
| --- | --- |
| `lib.rs`、`apps/sync-worker/src/lib.rs` | Worker 注册 fetch/scheduled。库按 `/v1/im/` 分派团队讨论，剩余请求进入同步，计划事件进入同步维护。 |
| `auth.rs`、`sync/{identity,signed_identity,rate_limit,write_mode}.rs` | 共享 Auth 凭据解析和可信身份。Sync 默认验 Auth v2 会话，签名模式仅为 round/changes GET 缓存短期证明，历史、附件和写入走实时身份。IP 与账号准入走边缘限流，维护计数走 D1。写入受运行模式约束。 |
| `sync/{mod,protocol,round,changes,quota}.rs` | 路由、错误与 no-store、字段和大小校验、同步策略、增量读写、幂等回执、配额和 schema 守卫。GET schema 检查缓存 30 秒，写入每次检查。`0001_sync.sql` 当前版本为 1。 |
| `sync/{blobs,blob_store,history,retention,maintenance}.rs` | 附件权限与计量归 D1，字节归 R2。历史分支、项目回收站、到期回收、孤立分代扫描与维护租约由 Sync 负责。 |
| `im/{mod,routes,access,shares,rooms,messages,threads,reads}.rs` | 团队讨论走 Auth v1 用户与团队成员校验，消息、主题、共享、读位置写 `0002_im.sql` 的 `im_*` 表，本机讨论另归 `modules/local-collab`。服务端两个业务模块共享 D1 绑定、部署入口和通用协议错误。 |

新增一种可同步业务类型时，插件 owner 定义选择声明、编码、校验和恢复行为，Host 从登记装配，D1 保存不透明内容。改变通用协议字段会同时影响 contracts、协调器、Rust 校验和 Worker 夹具。源码当前使用 `sync_schema=1`，`docs/modules/sync-replication.md` 的 v6 来自较早阶段，后续核对以迁移与 `quota.rs` 为准。版本不符由现行代码拒绝，现行路径采用基线建库。`publisher_id`、`publisher_signature` 仍是命名空间身份字段，当前消费者有服务端 `protocol.rs`、客户端 `namespace.ts` 与本机登记。连同旧 D1 v4/v5 夹具保留拒绝语义，清理需先核对合同与回归用例。未确认仓外消费者。[模块入口](../../server/src/lib.rs) · [实际 schema](../../server/migrations/0001_sync.sql) · [较早说明](../modules/sync-replication.md)

| 遗留与运行分支 | 现有调用与保留依据 |
| --- | --- |
| `GET /v1/policy` | Rust 仍保留独立读路由，协调器日常读取已走 `/v1/round`，保存仍使用 `PUT /v1/policy`。仓内 Worker 集成用于验证独立路由鉴权，仓外调用待核实。 [路由](../../server/src/sync/mod.rs#L77) · [协调器](../../modules/sync-replication/src/index.ts#L237) |
| `SYNC_READ_AUTH`、`SYNC_WRITE_MODE`、`SYNC_PERMANENT_CLEANUP` | 分别支撑短期读证明、运维只读和永久清理授权。保留测试与部署绑定，未来取舍须先核对 Auth 服务、部署合同及行为覆盖。 [身份](../../server/src/sync/identity.rs) · [写模式](../../server/src/sync/write_mode.rs) · [Worker 手册](../../apps/sync-worker/README.md) |
| 独立配额查询 | 协调器读取 round 中的配额，有写入时再调用 `/v1/quota`，状态展示用新配额。优化双端关键路径前应检查配额时效和写入提交后的错误语义。 [协调器](../../modules/sync-replication/src/index.ts#L332) |

路由层集中做身份、准入、schema 和写模式判断。协调器在传输前校验登记及依赖关系，D1 在写入事务内复核当前策略、基线和额度，覆盖客户端状态过期与并发变更。round 的每集合相关子查询使用现有索引，真 D1 实测整轮 3 次绑定，无逐集合网络调用。冲突列表的全量排序及快照计算在 Host 的 owner 读取路径，是集合数据增长时优先复测的成本。 [迁移](../../server/migrations/0001_sync.sql) · [round](../../server/src/sync/round.rs) · [冲突列表](../../modules/sync-replication/src/index.ts#L407)

## 第 1 轮本地采样结果

Apple M5（10 核、16 GiB），macOS 26.6.2 arm64，Node 26.4.0，SQLite 3.53.2，Rust 1.96.0。单进程、负载并发 1、合成单账号、无网络。A 为 8 集合 × 100 条，B 为 64 集合 × 1,000 条。事件正文 1,024 B，无附件。数据库位于内存。同一场景先预热 20 次，再采 200 次，用最近秩计算 P50/P95。新键写入场景从上述数据量起再增加 220 条合成记录。热读取跳过 schema 检查，带检查场景在同一热 SQLite 上执行两条 schema SQL，模拟 Worker 守卫缓存未命中。生成的 JSON 按 UTF-8 计数。

| 本地操作 | A P50 / P95（ms） | B P50 / P95（ms） | JSON 字节 A / B | 每请求 D1 调用推导 |
| --- | ---: | ---: | ---: | ---: |
| round 热读 | 0.0177 / 0.0196 | 0.1331 / 0.1492 | 2,421 / 18,610 | 3 |
| round 带 schema 检查 | 0.0223 / 0.0248 | 0.1382 / 0.1677 | 2,421 / 18,610 | 5 |
| changes 热读，`after=0` | 0.1120 / 0.1380 | 0.1496 / 0.1742 | 22,235 / 22,235 | 2 |
| changes 带 schema 检查 | 0.1171 / 0.1440 | 0.1519 / 0.1654 | 22,235 / 22,235 | 4 |
| changes 新键首次写入 | 0.0222 / 0.0265 | 0.0258 / 0.0327 | 32–33 / 34 | 5 |

每行每规模失败 0/200。D1 列为 Rust 源码调用次数，实验同样执行对应数量的 SQLite 语句。`/v1/round` 读策略、heads 和配额，`GET /v1/changes` 读选中状态与分页，`POST /v1/changes` 新写需 schema ×2、查回执、插入、复读回执。幂等命中为 3 次，连续编辑可多 1 次 D1 batch（内含两句）。写入失败重查与 Auth/R2 延时不在测量范围。SQLite 执行计划实际使用 `sync_events_pull`、`sync_heads_revision`。分页 SQL 读取 21 条，响应返回 20 条及 `more=true`。真实 HTTP 状态码错误率、实际 Worker/D1 延迟和绑定调用计数、R2 传输及生产环境均待测。

| Workbench/调度操作 | A P50 / P95（ms） | B P50 / P95（ms） | 样本与观察 |
| --- | ---: | ---: | --- |
| 初次绑定到操作重新启用 | 0.2163 / 0.3335 | 0.9524 / 1.0305 | 每规模 200 次，1 次 `GET /api/sync` |
| 同 DOM 可见条件下的一次定时刷新 | 0.0568 / 0.0661 | 0.7517 / 1.2370 | 每规模 200 次，1 次 `GET /api/sync` |
| 双击立即同步到操作重新启用 | 0.0532 / 0.0632 | 0.7503 / 0.8531 | 每规模 200 次，1 次 `POST /api/sync/run` |
| 自动触发合并 | 1,501.1204 / 1,501.4466 | 同一调度器 | 5 次，每对变更通知合并为 1 次唤醒 |

Workbench 使用真实客户端脚本、模拟 DOM 和立即返回的请求，固定 JSON 为 3,688 / 27,763 B，错误 0/200，各次状态刷新新建 76 / 580 个模拟元素。计时包含首次脚本求值、fixture 解析、异步结算，以及模拟节点更新。浏览器加载、布局、绘制、窄屏和慢网表现仍待测。同 DOM 刷新独立于重新导航场景，真实首次进入、再次进入的主体可见与操作可用时间均待测。调度器测的是实际计时器唤醒，5 次均成功，包含其固定 1.5 秒等待。

实际 `conflictPage` 对 100 / 10,000 条合成冲突，P50/P95 为 0.0089/0.0114 与 0.8111/0.8723 ms，失败均 0/200，返回各 100 条，序列化为 6,740 / 6,885 B。10,000 条夹具同时验证下一页无重复，等待状态变化使游标重启。这里度量排序、哈希、分页与 JSON，owner 数据库读和真实 HTTP 返回体待测。[冲突分页](../../modules/sync-replication/src/progress.ts)

## 第 1 轮发现与量化目标（历史）

| 优先级 | 位置与用户影响 | 待验证目标 |
| --- | --- | --- |
| P1 | `settings-sync.ts` 每 5 秒符合可见条件的轮询会重建集合、冲突和历史节点。64 集合下脚本刷新 P95 1.2370 ms、创建 580 节点。较长列表可能干扰焦点或滚动，真实屏幕影响待测。 | 相同状态空轮询 0 个列表节点替换。64 集合脚本刷新 P95 ≤0.8 ms。实机 390/1440 px 下落地首屏主体可见 ≤500 ms、操作可用 P95 ≤750 ms（回环无模拟延迟），保存后保留可见滚动锚点。 |
| P1 | `progress.ts` 与 `index.ts` 对当前集合冲突全量读取后排序、哈希再截页。10,000 条时 P95 0.8723 ms，列表翻页每次重复扫描风险已定位。 | 10,000 条时同口径 P95 ≤0.5 ms。Host 每页只读取当页及 1 条哨兵，最多 101 条。排序维持可处理优先以及键顺序，快照失效可重启且无漏项或重复项。 |
| P2 | `round.rs` 每个选择计算两个高水位，64 集合热 SQL P95 0.1492 ms、高于 8 集合 0.0196 ms，体积随选择数增长。`quota.rs` 的守卫缓存对 GET 有效，写入仍需两次验证。当前证据优先支持测 round 各阶段，保留 schema 校验。 | 64 集合同口径 round 热 SQL P95 ≤0.12 ms，JSON ≤18.7 KB，每个热 round ≤3 次 D1 调用。相同账号 0 增量的协调器轮次 1 次云端请求。真实 D1 P95 建立后，同条件复测降低 ≥20%。 |
| P2 | `changes.rs` 加入策略存在性子查询，并以窗口估算页面字节。实测两档数据均为 20 条/22,235 B，索引已使用。 | 维持每页 ≤20 条和 ≤2 MiB，64 集合夹具的热 SQL P95 ≤0.18 ms。模拟 100 ms RTT 后立即同步空轮 P95 ≤600 ms，两个连续通知只触发 1 轮，首个后台唤醒 P95 ≤1.6 s。相同负载错误率 ≤1%，账号隔离、CAS、幂等、迟到撤权后写入失效回归须全通过。 |

建议值用于后续复测对照。第 5 轮已取得两档宿主 D1 绑定计数、真实 Chromium 四格导航和宽窄屏截图。后续可补 1 MiB 附件、并发 1/3、Worker/签名缓存冷暖以及浏览器到 D1 的贯通 trace。分环境按相同夹具对照 P50/P95、错误率、字节数、布局、交互和 Auth 阶段。

## 前端验收条款适用性

| 条款 | 判定与原因 | 代码或页面依据 | 已验与待验 |
| --- | --- | --- | --- |
| 首屏加载 | 适用。同步设置主体与主操作等首次状态回填；容量、历史和回收区可独立按需打开。 | [设置状态与渲染](../../apps/workbench/src/settings-sync.ts#L139) · [设备同意的状态请求](../../apps/workbench/src/browser/sync-consent.ts#L13) | 宿主已测 1440/390 px、启用/禁用 HTTP 缓存共 400 次导航与主操作可用。真实资源瀑布、重复请求与冷启动应用待核查。 |
| 页面渲染 | 适用。设置页支持集合勾选、保存、轮询、冲突展开和加载更多。筛选子项当前无对应控件。 | [状态回填重建节点](../../apps/workbench/src/settings-sync.ts#L150) · [5 秒轮询](../../apps/workbench/src/settings-sync.ts#L281) | 已复验 64 集合刷新新建 580 个模拟节点、双击单 POST；宿主有真实 Chromium 导航与渲染时点。保存、翻页和滚动的逐阶段 trace 待核查。 |
| 骨架屏对齐 | 部分适用。加载时显示一行状态，表单隐藏，因此行高、列宽和操作区的骨架匹配子项无组件可测；内容展现位移适用。 | [初始状态行与隐藏表单](../../apps/workbench/src/settings-sync.ts#L7) | 宿主已在相同 390/1440 px 视口用延迟合成响应采集加载中和就绪截图（`ascii/browser/`）；独立复核位置变化与量化位移留作后续。 |
| 目录与分页 | 适用。现有集合按平台/插件分组，树形层级和筛选后重置页码无 UI 对应。冲突、历史和回收站按游标分页。 | 冲突请求携带 `namespace/after/waiting/snapshot`，最多返 100 条，仍全量读取后分页。历史键用 `after`，版本用 `before`，最多返 20 条；末页停止展示加载更多。 [冲突游标](../../apps/workbench/src/settings-sync.ts#L182) · [历史查询](../../server/src/sync/history.rs#L81) | 局部基准核对增量窗口、冲突下一页无重复和快照失效重启。历史 HTTP 20+3 条有现存断言，本轮未取得该文件的执行结果；浏览器末页与详情返回位置待验。 [历史用例](../../apps/sync-worker/history.test.mjs#L111) |
| 术语说明 | 适用。设备开关影响、容量、冲突、待关联资产和保留版本影响当前操作。 | [设备开关旁说明](../../apps/workbench/src/settings-sync.ts#L11) · [容量详情与状态](../../apps/workbench/src/settings-sync.ts#L147) · [保留版本入口](../../apps/workbench/src/settings-sync.ts#L206) | 已核对现有文案入口；各术语的说明一致性、鼠标、键盘和触屏触达待浏览器核验。 |
| 操作反馈 | 适用。保存、权限变化、空列表与失败恢复影响原有选项和用户位置。 | [忙碌、禁用和重试逻辑](../../apps/workbench/src/settings-sync.ts#L210) · [既有失败保存/重试场景](../../tests/personal-sync.e2e.test.ts#L57) | 模拟双击合并及 63 项源码回归包括撤权和迟到响应；真实浏览器保存失败的草稿保留、空列表、无权限、重试和滚动位置待验。 |

## 第 1 轮验证记录与恢复范围

| 已执行命令 | 结果 | 耗时 |
| --- | --- | ---: |
| `git status && git branch --show-current && git rev-parse HEAD` | 初始干净，分离 HEAD。因系统 Git 配置读取被拒，使用 `GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null` | <1 s |
| `ls -la && find server/src -maxdepth 3`、`cat package.json` 及 server 清单检查 | 通过。server 使用 `Cargo.toml`，没有 `server/package.json` | <1 s |
| `pnpm install --frozen-lockfile --offline`、`pnpm typecheck` | 启动 pnpm 时权限拒绝。`npm run typecheck` 的回退在 `devEngines` 因 Node 26.4.0 不符停止 | <1 s |
| `node scripts/run-tests.mjs tests/personal-sync.test.ts` 及 `tests/sync-consent.e2e.test.ts` | 两次均在隔离夹具申请环回监听时报 `EPERM`。直接试 `node --import tsx --test tests/sync-device.test.ts` 缺 tsx | <1 s |
| `node scripts/workspace-packages.mjs`（`workspace:check`） | 通过，75 包，0 错误 | 0.15 s |
| `node --test` 直接试跑 `server-sync-layout.test.mjs`、`package-boundary-must-contain.test.mjs` | 缺 `typescript`，断言未开始 | <1 s |
| `cargo fmt --manifest-path server/Cargo.toml --check` | 通过 | 0.19 s |
| `cargo check`、`cargo clippy`（WASM、offline、locked）、`cargo test`（offline、locked） | 缺 crates.io `hex` 缓存，均在依赖解析时退出 | <1 s |
| `npm --prefix examples/personal-sync-tools ci --offline` / `test`，及 `node apps/sync-worker/build.mjs` | npm 离线缺 Wrangler 依赖（`youch-core`）。测试未取得断言通过计数，构建启动 `worker-build` 报 `EPERM` | <1 s |
| `node .t1-local/baseline.mjs` | 通过。SQL、真实设置脚本模拟、冲突页和计时器采样如上 | 9.91 s |

直接试跑原生门禁自测也以非零退出，未获得用例通过计数。第 1 轮无前后版本差值。此轮实测不需要设备登录或真实数据，SQLite 夹具仅在内存中写入。常规测试和端到端性能仍由上述环境约束阻塞。恢复时删除本盘点文档即可，临时采样目录在交付前清理。

## 复跑局部采样

从仓库根目录提取下方代码块并执行。运行环境使用支持 `node:sqlite` 与 `node:module` 同步钩子的 Node。本机 OpenSSL 配置被沙箱拒读时使用 `OPENSSL_CONF=/dev/null`。

```sh
mkdir -p .t1-local
awk '/^```javascript$/{copy=1;next} copy && /^```$/{exit} copy' docs/reviews/personal-sync-performance-baseline-2026-12-03.md > .t1-local/baseline.mjs
OPENSSL_CONF=/dev/null node .t1-local/baseline.mjs
```

```javascript
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate as settle } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { registerHooks } from 'node:module';
import { syncScheduler } from '../modules/sync-replication/src/scheduler.ts';

const progressFile = new URL('../modules/sync-replication/src/progress.ts', import.meta.url);
const hook = registerHooks({resolve(specifier, context, next) {
  if (context.parentURL === progressFile.href && specifier === './namespace.js') {
    return next(new URL('./namespace.ts', progressFile).href, context);
  }
  return next(specifier, context);
}});
const { conflictPage } = await import(progressFile.href);
hook.deregister();

const file = path => readFileSync(path, 'utf8');
const rust = module => [...file('server/src/sync/' + module + '.rs').matchAll(/\.prepare\(\s*"([^"]+)"/g)].map(match => match[1]);
const [policySql] = rust('mod');
const selectionSql = rust('mod').find(sql => sql.includes('1 AS selected'));
assert.match(selectionSql, /1 AS selected/);
const [pageSql, receiptSql, insertSql] = rust('changes');
const [versionSql, guardsSql, quotaSql] = rust('quota');
const [headsSql] = rust('round');
const schema = file('server/migrations/0001_sync.sql');
const guardNames = JSON.stringify([...schema.matchAll(/^CREATE TRIGGER (\w+)/gm)].map(match => match[1]));
const spaceId = 'synthetic-space';
const quota = { limitBytes: 100_000_000, usedBytes: 0 };
const report = (name, time, bytes, extra = {}, errors = 0) => {
  const sorted = time.toSorted((a,b) => a-b);
  const p = percentile => Number(sorted[Math.ceil(sorted.length * percentile) - 1].toFixed(4));
  console.log(JSON.stringify({ name, n: time.length, p50ms: p(.50), p95ms: p(.95), errors, bytes, ...extra }));
};
function sample(name, work, extra = {}) {
  const time = [], bytes = [];
  let errors = 0;
  for (let i = -20; i < 200; i++) {
    const start = performance.now();
    try {
      const body = JSON.stringify(work(i));
      if (i >= 0) { time.push(performance.now() - start); bytes.push(Buffer.byteLength(body)); }
    } catch (error) {
      if (i < 0) throw error;
      errors++;
      console.error(error);
    }
  }
  report(name, time, [Math.min(...bytes),Math.max(...bytes)], extra, errors);
  assert.equal(errors, 0);
}
const selection = number => ({ plugin_id: '58428a6b-851a-40e2-93d3-8aae2772b3fd', publisher_id: 'example', publisher_signature: 'synthetic-only', collection_id: 'records-' + number, schema_version: 1 });
const namespace = s => JSON.stringify(Object.values(s));
function sqlBaseline(collectionCount, records, payloadBytes) {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  const selections = Array.from({length: collectionCount}, (_,i) => selection(i));
  const namespaces = selections.map(namespace);
  const policy = { spaceId, revision: 1, selections };
  db.prepare('INSERT INTO sync_policy VALUES (?,1,?,?)').run(spaceId, JSON.stringify(policy), JSON.stringify(namespaces));
  const stmts = [policySql, selectionSql, pageSql, receiptSql, insertSql, versionSql, guardsSql, quotaSql, headsSql].map(sql => db.prepare(sql));
  const [readPolicy, selected, page, receipt, insert, version, guards, readQuota, heads] = stmts;
  const body = JSON.stringify({text:'x'.repeat(payloadBytes - 11)});
  assert.equal(Buffer.byteLength(body), payloadBytes);
  db.exec('BEGIN');
  for (const ns of namespaces) for (let i=0;i<records;i++) insert.run(spaceId,ns,'op-'+i,'key-'+i,0,body,'[]',1,'seed-'+i,'write',null);
  db.exec('COMMIT');
  const ns = namespaces[0];
  const pageArgs = [spaceId,ns,0,21,20,2097152,20,2097152];
  const cold = () => {
    assert.equal(version.get().version, 1);
    assert.equal(guards.all(guardNames).length, JSON.parse(guardNames).length);
  };
  const round = () => ({format:1,policy:JSON.parse(readPolicy.get(spaceId).json),quota:{...quota,usedBytes:readQuota.get(spaceId).used_bytes},heads:heads.all(spaceId,1)});
  const changes = () => {
    assert.ok(selected.get(spaceId,ns));
    const rows = page.all(...pageArgs);
    const events = rows.filter(row=>row.value!==null).map(row=>({revision:row.revision,operationId:row.operation,key:row.key,base:row.base,value:JSON.parse(row.value),attachments:JSON.parse(row.attachments)}));
    assert.equal(events.length,20);
    assert.equal(rows.length,21);
    return {events,more:true};
  };
  const info = {collectionCount, records, payloadBytes};
  sample('round-warm', round, {...info,calls:3});
  sample('round-with-schema-reads', () => { cold(); return round(); }, {...info,calls:5});
  sample('changes-warm', changes, {...info,calls:2});
  sample('changes-with-schema-reads', () => { cold(); return changes(); }, {...info,calls:4});
  sample('write-new-key', i => {
    cold();
    const key = 'new-' + i;
    assert.equal(receipt.get(spaceId,ns,key), undefined);
    insert.run(spaceId,ns,key,key,0,body,'[]',1,key,'write',null);
    return {accepted:true,revision:receipt.get(spaceId,ns,key).revision};
  }, {...info,calls:5});
  const explain = (sql, args) => db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...args).map(row => row.detail);
  console.log(JSON.stringify({info, pagePlan:explain(pageSql,pageArgs), headsPlan:explain(headsSql,[spaceId,1])}));
  db.close();
}

const products = Object.fromEntries(['settings-sync','settings-sync-comparison','settings-sync-projects','settings-sync-history'].map(name => {
  const source = file('apps/workbench/src/' + name + '.ts');
  const match = source.match(/export const (\w+)=String.raw\x60([\s\S]*)\x60;/);
  assert.ok(match, name);
  return match.slice(1);
}));
const client = products.SYNC_SETTINGS_CLIENT_SCRIPT.replace(/\$\{(\w+)\}/g, (_,name) => {
  assert.ok(products[name], name);
  return products[name];
});
class Element {
  constructor(tag) { this.tag=tag; }
  children=[]; dataset={}; style={}; classList={remove() {}}; listeners={}; isConnected=true; disabled=false;
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children=nodes; }
  addEventListener(name, handler) { this.listeners[name]=handler; }
  getClientRects() { return [{}]; }
  contains() { return false; }
}
async function browserScriptBaseline(count) {
  const time = {first:[],revisit:[],manual:[]};
  const collections = Array.from({length:count}, (_,i)=>({ selection:selection(i), title:'Collection '+i, group:'plugin', pending:0, conflicts:[], decisionCount:0 }));
  const progress = { selected:count, complete:true, pending:0, conflicts:0, waiting:0, failures:0, unavailable:0 };
  const data = { available:true, policy:{spaceId,revision:1,selections:collections.map(c=>c.selection)},device:{automatic:false},collections,progress,unavailable:[],running:false };
  const json = JSON.stringify(data);
  for (let i=-20;i<200;i++) {
    let made=0, interval;
    const routes = [], elements = new Map();
    const root = new Element('section');
    const get = selector => {
      if (!elements.has(selector)) elements.set(selector,new Element(selector.includes('run')?'button':'div'));
      return elements.get(selector);
    };
    root.querySelector=get;
    root.querySelectorAll=()=>[...elements.values()];
    const doc = Object.assign(new Element('document'), {
      querySelector: selector=>selector==='[data-sync-settings]'?root:null,
      createElement: tag=>{made++;return new Element(tag);}
    });
    const context={document:doc,t:{text:x=>x},setInterval:(fn,ms)=>{interval={fn,ms};},molisWorkRequest:async (url,opts)=>{routes.push(opts.method+' '+url);return JSON.parse(json);}};
    const fields=get('[data-sync-fields]');
    const initial = performance.now();
    runInNewContext(client,context);
    await settle();
    if (i>=0) time.first.push(performance.now()-initial);
    assert.equal(fields.children.length,count+2);
    assert.equal(get('[data-sync-run]').disabled,false);
    assert.equal(interval.ms,5000);
    const firstMade=made;
    const revisit = performance.now();
    interval.fn();
    await settle();
    if (i>=0) time.revisit.push(performance.now()-revisit);
    assert.equal(made-firstMade,firstMade);
    const beginManual = performance.now();
    get('[data-sync-run]').listeners.click();
    get('[data-sync-run]').listeners.click();
    await settle();
    if (i>=0) time.manual.push(performance.now()-beginManual);
    assert.deepEqual(routes,['GET /api/sync','GET /api/sync','POST /api/sync/run']);
    if(i===0) console.log(JSON.stringify({count,createdPerRender:firstMade,routes}));
  }
  for(const [name,samples] of Object.entries(time)) report('workbench-'+name,samples,Buffer.byteLength(json),{collections:count});
}
function conflictBaseline(count) {
  const conflicts = Array.from({length:count}, (_,i)=>({
    key:'record-'+String(count-i).padStart(5,'0'), reason:'version conflict', waiting:i%2===0
  }));
  const first = conflictPage(conflicts);
  assert.equal(first.conflicts.length,100);
  assert.equal(first.waitingCount,count/2);
  if (count>100) {
    const second = conflictPage(conflicts, first.nextConflict);
    assert.equal(second.restarted,false);
    assert.equal(second.conflicts.length,100);
    assert.ok(!second.conflicts.some(row=>first.conflicts.some(prev=>prev.key===row.key)));
    const changed = conflicts.map((row,i)=>i===0?{...row,waiting:false}:row);
    assert.equal(conflictPage(changed,first.nextConflict).restarted,true);
  }
  sample('conflict-first-page',()=>conflictPage(conflicts),{count,returned:100});
}
async function schedulerBaseline() {
  const times = [];
  for(let i=0;i<5;i++) {
    let calls=0, start;
    await new Promise((resolve,reject)=>{
      const deadline=setTimeout(()=>reject(Error('missing wake')),3000);
      const scheduler=syncScheduler(()=>{
        calls++;
        if(calls===1) return;
        times.push(performance.now()-start);
        scheduler.stop();
        clearTimeout(deadline);
        resolve();
      },()=>false,()=>0,()=>false);
      scheduler.start();
      start=performance.now();
      scheduler.notifyLocalChange();
      scheduler.notifyLocalChange();
    });
    assert.equal(calls,2);
  }
  report('scheduler-local-change',times,null,{writesPerWake:2,wakesPerPair:1});
}
console.log(JSON.stringify({sqlite:process.versions.sqlite,node:process.version,guards:JSON.parse(guardNames).length}));
sqlBaseline(8,100,1024);
sqlBaseline(64,1000,1024);
await browserScriptBaseline(8);
await browserScriptBaseline(64);
conflictBaseline(100);
conflictBaseline(10000);
await schedulerBaseline();
```

## 复跑第 2 轮

以下代码块放进当前工作树 `.t1-r2/`。记录命令中的 `v` 是本轮实际执行的入口。`g` 为仓库盘点，`t` 为源码测试，`p` 为协调器与 SQLite 采样，`b` 为真实 Rust Worker 采样入口。记录中 `b` 已尝试并因缺 Miniflare 停在启动前。复跑 `b` 需要可运行的锁定 Node/pnpm、workspace 构建、`examples/personal-sync-tools` 的离线依赖和仓库 `node apps/sync-worker/build.mjs` 构建产物。它通过本机 Miniflare 分派到 Rust Worker，用测试 Auth 和临时 D1/R2，测试包装器按请求统计 D1 语句或 batch 的绑定调用。浏览器到 Host 的完整验证仍须按前文快照和浏览器 trace 口径补齐。

```sh
mkdir -p .t1-r2/temp .t1-r2/vendor/search-evidence-layer .t1-r2/vendor/intelligence-client
doc=docs/reviews/personal-sync-performance-baseline-2026-12-03.md
awk -v fence='```sh t1-verify' '$0==fence {copy=1; next} copy && /^```$/{exit} copy' "$doc" > .t1-r2/v
awk -v fence='```javascript t1-source-loader' '$0==fence {copy=1; next} copy && /^```$/{exit} copy' "$doc" > .t1-r2/source-loader.mjs
awk -v fence='```javascript t1-coordinator' '$0==fence {copy=1; next} copy && /^```$/{exit} copy' "$doc" > .t1-r2/coordinator.mjs
tar -xf vendor/search-evidence-layer/adeptify-search-evidence-layer-0.4.1.tgz -C .t1-r2/vendor/search-evidence-layer
tar -xf vendor/intelligence-client/adeptify-intelligence-client-0.2.2.tgz -C .t1-r2/vendor/intelligence-client
sh .t1-r2/v g
sh .t1-r2/v t
sh .t1-r2/v p
sh .t1-r2/v b
```

```sh t1-verify
#!/bin/sh
set -eu
export OPENSSL_CONF=/dev/null TMPDIR="$PWD/.t1-r2/temp"
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
node24=/Applications/ChatGPT.app/Contents/Resources/node
case "$1" in
  g)
    git status && git branch --show-current && git rev-parse HEAD
    ls -la && find server/src -maxdepth 3 2>/dev/null || true
    cat package.json && (test -f server/package.json && cat server/package.json || true)
    ;;
  t)
    "$node24" --experimental-transform-types --import ./.t1-r2/source-loader.mjs --test \
      tests/sync-device.test.ts tests/sync-selection-dependencies.test.ts \
      tests/sync-baseline-triggers.test.ts tests/sync-tracking.test.ts \
      tests/sync-status-selection.test.ts tests/sync-item-isolation.test.ts \
      tests/security-invariants-personal-sync.test.ts \
      tests/security-invariants-sync-cloud-history.test.ts \
      tests/security-invariants-sync-cache-protection.test.ts
    ;;
  b)
    "$node24" --experimental-transform-types --import ./.t1-r2/source-loader.mjs .t1-r2/coordinator.mjs worker
    ;;
  p)
    "$node24" --experimental-transform-types --import ./.t1-r2/source-loader.mjs .t1-r2/coordinator.mjs sqlite
    ;;
  *) exit 2 ;;
esac
```

```javascript t1-source-loader
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { execFileSync } from 'node:child_process';

const repo = new URL('../', import.meta.url);
const tracked = execFileSync('git', ['ls-files', '*package.json'], {cwd: repo, encoding:'utf8'}).trim().split('\n');
const entries = new Map();
for (const file of tracked) {
  const manifest = new URL(file, repo);
  const pkg = JSON.parse(readFileSync(manifest));
  for (const [key, value] of Object.entries(pkg.exports ?? {})) {
    const target = typeof value === 'string' ? value : value.import ?? value.default;
    if (target?.startsWith('./dist/') && target.endsWith('.js')) {
      const source = new URL(target.replace('./dist/', './src/').replace(/\.js$/, '.ts'), manifest);
      if (existsSync(source)) entries.set(pkg.name + (key === '.' ? '' : key.slice(1)), source.href);
    }
  }
}
for (const name of ['search-evidence-layer', 'intelligence-client']) {
  const manifest = new URL('./vendor/' + name + '/package/package.json', import.meta.url);
  if (!existsSync(manifest)) continue;
  const pkg = JSON.parse(readFileSync(manifest));
  for (const [key, value] of Object.entries(pkg.exports ?? {})) {
    const target = typeof value === 'string' ? value : value.import ?? value.default;
    if (typeof target === 'string') entries.set(pkg.name + (key === '.' ? '' : key.slice(1)), new URL(target, manifest).href);
  }
}
registerHooks({resolve(specifier, context, next) {
  if (entries.has(specifier)) return next(entries.get(specifier), context);
  if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.startsWith(repo.href)) {
    const candidate = new URL(specifier.replace(/\.js$/, '.ts'), context.parentURL);
    if (existsSync(candidate)) return next(candidate.href, context);
  }
  return next(specifier, context);
}});
```

```javascript t1-coordinator
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { PersonalSync, syncNamespace } from '@molis-ai/molis-work-module-sync-replication';
import { createSqliteReplica, ensureStorageSpace, initializeReplica, personalStorageSpace, queueReplicaChange, replicaSchemaSql } from '@molis-ai/molis-work-storage';

const mode = process.argv[2] ?? 'sqlite';
assert.ok(['sqlite','worker'].includes(mode));
const authOrigin = 'https://auth.example.test';
const space = personalStorageSpace(authOrigin,'work','alice');
const selection = {plugin_id:'58428a6b-851a-40e2-93d3-8aae2772b3fd',publisher_id:'example',publisher_signature:'synthetic-only',collection_id:'records',schema_version:1};
const namespace = syncNamespace(selection);
const policy = {spaceId:space.spaceId,revision:1,selections:[selection]};
const text = 'x'.repeat(1013);
const value = {text};
assert.equal(Buffer.byteLength(JSON.stringify(value)),1024);
const file = path => readFileSync(path,'utf8');
const queries = name => [...file('server/src/sync/'+name+'.rs').matchAll(/\.prepare\(\s*"([^"]+)"/g)].map(m=>m[1]);
const [pageSql, receiptSql, insertSql] = queries('changes');
const [roundSql] = queries('round');
const modSql = queries('mod');
const selectSql = modSql.find(s=>s.includes('1 AS selected'));
const usageSql = queries('quota').find(s=>s.startsWith('SELECT used_bytes FROM sync_usage'));
assert.ok(selectSql && usageSql);

async function seed(db, rows) {
  const batch = [];
  const policyInsert = db.prepare('INSERT INTO sync_policy VALUES (?,1,?,?)');
  const values = [space.spaceId,JSON.stringify(policy),JSON.stringify([namespace])];
  if (mode === 'worker') await policyInsert.bind(...values).run();
  else policyInsert.run(...values);
  const insert = db.prepare(insertSql);
  for(let i=0;i<rows;i++) {
    const args = [space.spaceId,namespace,'seed-op-'+i,'seed-key-'+i,0,JSON.stringify(value),'[]',1,'seed-'+i,'write',null];
    if (mode === 'worker') {
      batch.push(insert.bind(...args));
      if (batch.length === 40 || i === rows-1) await db.batch(batch.splice(0));
    } else insert.run(...args);
  }
}

async function sqliteCloud(rows) {
  const db = new DatabaseSync(':memory:');
  db.exec(file('server/migrations/0001_sync.sql'));
  await seed(db,rows);
  const [getPolicy,head,getUsage,selected,page,receipt,insert] = [modSql[0],roundSql,usageSql,selectSql,pageSql,receiptSql,insertSql].map(sql=>db.prepare(sql));
  const call = async (url,init) => {
    const {pathname, searchParams} = new URL(url);
    let calls = 0;
    const query = (statement,method,...args) => {calls++;return statement[method](...args);};
    const quota = () => ({limitBytes:100000000,usedBytes:query(getUsage,'get',space.spaceId).used_bytes});
    const json = body => Response.json(body,{headers:{'x-t1-db-calls':String(calls)}});
    if (pathname === '/v1/round') {
      const current = JSON.parse(query(getPolicy,'get',space.spaceId).json);
      return json({format:1,policy:current,heads:query(head,'all',space.spaceId,current.revision),quota:quota()});
    }
    if (pathname === '/v1/quota') return json(quota());
    assert.equal(pathname,'/v1/changes');
    if (init.method === 'GET') {
      assert.ok(query(selected,'get',space.spaceId,namespace));
      assert.equal(searchParams.get('namespace'),namespace);
      const result = query(page,'all',space.spaceId,namespace,Number(searchParams.get('after')),21,20,2097152,20,2097152);
      const events = result.filter(row=>row.value!==null).map(row=>({revision:row.revision,key:row.key,operationId:row.operation,base:row.base,value:JSON.parse(row.value),attachments:JSON.parse(row.attachments)}));
      return json({events,more:result.length>events.length});
    }
    assert.equal(init.method,'POST');
    const parsed = JSON.parse(String(init.body));
    const {operationId,key,base,value} = parsed.mutation;
    assert.equal(base,0);
    const previous = query(receipt,'get',space.spaceId,namespace,operationId);
    assert.equal(previous,undefined);
    query(insert,'run',space.spaceId,namespace,operationId,key,base,JSON.stringify(value),'[]',parsed.policyRevision,operationId,'write',null);
    return json({accepted:true,revision:query(receipt,'get',space.spaceId,namespace,operationId).revision});
  };
  return {call,close:()=>db.close()};
}

async function workerCloud(rows) {
  const resolve = createRequire(new URL('../examples/personal-sync-tools/package.json',import.meta.url));
  const {Miniflare,Response:WorkerResponse,convertV4MiniflareOptions} = await import(pathToFileURL(resolve.resolve('miniflare')).href);
  const {applyMigrations} = await import('../apps/sync-worker/testing.mjs');
  const root = fileURLToPath(new URL('../apps/sync-worker/dist/',import.meta.url));
  assert.ok(readFileSync(join(root,'index_bg.wasm')).length>0);
  const wrapper = [
    'import worker from "./index.js";',
    'export default { async fetch(request, env, ctx) {',
    '  let calls=0; const originals=new WeakMap();',
    '  const wrap=stmt=>{ const proxy=new Proxy(stmt,{get(target,key){',
    '    if(key==="bind")return (...args)=>wrap(target.bind(...args));',
    '    const method=Reflect.get(target,key,target);',
    '    if(typeof method!=="function")return method;',
    '    return (...args)=>{if(["first","all","run","raw"].includes(key))calls++;return method.apply(target,args);};',
    '  }}); originals.set(proxy,stmt); return proxy; };',
    '  const DB={prepare:sql=>wrap(env.DB.prepare(sql)),batch:stmts=>{calls++;return env.DB.batch(stmts.map(s=>originals.get(s)));}};',
    '  const response=await worker.fetch(request,{...env,DB},ctx);',
    '  const headers=new Headers(response.headers); headers.set("x-t1-db-calls",String(calls));',
    '  return new Response(response.body,{status:response.status,statusText:response.statusText,headers});',
    '}};',
  ].join('\n');
  const mf = new Miniflare(convertV4MiniflareOptions({
    modulesRoot:root,
    modules:[{type:'ESModule',path:join(root,'t1-measure-entry.mjs'),contents:wrapper},{type:'ESModule',path:join(root,'index.js')},{type:'CompiledWasm',path:join(root,'index_bg.wasm')}],
    compatibilityDate:'2026-09-19',d1Persist:false,r2Persist:false,
    ratelimits:{SYNC_RATE_LIMIT:{namespace_id:'471982705',simple:{limit:10000,period:60}}},
    r2Buckets:{FILES:'isolated-blobs'},d1Databases:{DB:'t1-synthetic'},
    bindings:{DEPLOYMENT_MODE:'cloud',AUTH_ORIGIN:authOrigin,APPLICATION_ID:'work'},
    outboundService:async req=>{
      assert.equal(new URL(req.url).origin,authOrigin);
      assert.equal(new URL(req.url).pathname,'/api/v2/users/me');
      assert.equal(req.headers.get('Authorization'),'Bearer alice');
      return WorkerResponse.json({data:{user:{issuer:authOrigin,userId:'alice',displayName:'Alice',email:null},session:{applicationId:'work'}}});
    },
  }));
  try {
    const db=await mf.getD1Database('DB');
    await applyMigrations(db);
    await seed(db,rows);
    return {call:(url,init)=>mf.dispatchFetch(String(url),init),close:()=>mf.dispose()};
  } catch (error) {
    await mf.dispose();
    throw error;
  }
}

function device(root,name,fetch) {
  const home = join(root,name);
  ensureStorageSpace(home,space);
  const db = new DatabaseSync(':memory:');
  db.exec(replicaSchemaSql()+'CREATE TABLE records (key TEXT PRIMARY KEY, data TEXT NOT NULL);');
  initializeReplica(db);
  const save = db.prepare('INSERT INTO records VALUES (?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data');
  const get = db.prepare('SELECT data FROM records WHERE key=?');
  const size = () => db.prepare('SELECT COUNT(*) AS count FROM records').get().count;
  const read = key => {const row=get.get(key);return row?JSON.parse(row.data):null;};
  const authorize = () => {};
  const change = (key,body) => save.run(key,JSON.stringify(body));
  const replica = createSqliteReplica(db,{authorize,read,apply:change});
  const sync = new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',
    authority:{signal:new AbortController().signal,assertCurrent:authorize,accessToken:async()=>'alice'},fetch,
    registrations:[{selection,title:'Synthetic records',async refresh(){},async prepare(){},withReplica:run=>run(replica)}],
  });
  return {sync,read,size,write(key,body){save.run(key,JSON.stringify(body));queueReplicaChange(db,key);},close(){sync.close();db.close();}};
}

function percentiles(numbers) {
  const sorted = numbers.toSorted((a,b)=>a-b);
  return [.50,.95].map(p=>+sorted[Math.ceil(sorted.length*p)-1].toFixed(3));
}

async function measure(rows) {
  const cloud = await (mode==='worker'?workerCloud:sqliteCloud)(rows);
  const root = mkdtempSync(fileURLToPath(new URL('./coordinator-',import.meta.url)));
  let trace = [];
  const fetch = async (url,init) => {
    const start = performance.now();
    const response = await cloud.call(url,init);
    const bytes = (await response.clone().arrayBuffer()).byteLength;
    const sample = {route:init.method+' '+new URL(url).pathname,ms:performance.now()-start,status:response.status,bytes,calls:Number(response.headers.get('x-t1-db-calls'))};
    assert.ok(sample.calls>0);
    trace.push(sample);
    return response;
  };
  const a=device(root,'a',fetch), b=device(root,'b',fetch);
  const run = async d => {await d.sync.run();assert.equal(d.sync.status().error,null);};
  const groups = new Map();
  const capture = (key,ms,events) => {
    if(!groups.has(key))groups.set(key,{milliseconds:[],bytes:[],calls:[],errors:0});
    const group=groups.get(key);
    group.milliseconds.push(ms);
    group.bytes.push(events.reduce((n,event)=>n+event.bytes,0));
    group.calls.push(events.reduce((n,event)=>n+event.calls,0));
    if(events.some(event=>event.status>=400))group.errors++;
  };
  try {
    for (const device of [a,b]) while (device.size()<rows) {
      const initialSize=device.size();
      await device.sync.run();
      assert.ok(device.size()>initialSize);
      if (device.size()<rows) assert.match(device.sync.status().error??'',/本轮仍有内容待同步/);
      else assert.equal(device.sync.status().error,null);
    }
    for(let i=-10;i<100;i++){
      trace=[];let start=performance.now();
      await run(b);
      if(i>=0) {
        capture('idle-coordinator',performance.now()-start,trace);
        for(const entry of trace)capture('idle '+entry.route,entry.ms,[entry]);
      }
      trace=[];start=performance.now();
      const key='round-'+i;
      a.write(key,value);
      await run(a);await run(b);
      assert.deepEqual(b.read(key),value);
      if(i>=0) {
        capture('two-device-delivery',performance.now()-start,trace);
        for(const entry of trace)capture(entry.route,entry.ms,[entry]);
      }
    }
    for(const [name,m] of groups)console.log(JSON.stringify({mode,rows,name,n:m.milliseconds.length,p50p95Ms:percentiles(m.milliseconds),errors:m.errors,bytes:[Math.min(...m.bytes),Math.max(...m.bytes)],calls:[Math.min(...m.calls),Math.max(...m.calls)]}));
  } finally {
    a.close();b.close();
    await cloud.close();
    rmSync(root,{recursive:true});
  }
}
for(const rows of [100,1000])await measure(rows);
```
