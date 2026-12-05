# 个人同步优化前基线（2026-12-04，本地）

唯一应用基线为 `ffd60dd1bc8a5569247c37904c36b05e00a325ea`，Git tree 为 `16a20ee870c68203d092fee0534d68fd6fc162bc`。`git merge-base --is-ancestor 402c6d6c44 ffd60dd1bc` 退出 0。12 月 3 日报告的数据来自其他修订。本次计时覆盖打开个人空间同步设置、等待一次可见轮询、查看下一页冲突、发送待同步数据以及本机消费自己的回执事件。

## 复跑条件

macOS 26.6.2 (25G83)，Darwin 25.6.0 arm64，Apple M5，10 核、16 GiB。Node 24.15.0 自带 SQLite 3.51.3，pnpm 11.9.0，Rust/Cargo 1.96.0。本次工作区按锁文件离线安装。基准脚本位于 `scripts/bench-personal-sync/`。从仓库根执行，在具有本机依赖的环境用仓库的 `pnpm workspace:build` 生成 JS，`node apps/sync-worker/build.mjs` 生成当前 Worker。依次运行以下独立检查。

```sh
node --experimental-vm-modules scripts/bench-personal-sync/transfer.mjs idle
node --experimental-vm-modules scripts/bench-personal-sync/transfer.mjs write40
node --experimental-vm-modules scripts/bench-personal-sync/transfer.mjs blob20
node scripts/bench-personal-sync/plans.mjs
node scripts/bench-personal-sync/settings.mjs
node scripts/bench-personal-sync/poll.mjs
```

默认每个传输场景丢弃一个预热样本，测 20 个样本，每样本新建临时 Home、内存副本库、空云端库及对象桶。先登录合成账号，保存策略、完成一次空轮，随后开始计时。会话有效、schema 热、键和附件均首次写入。一次运行一个设备、一个集合，5 个附件分块最多两块并发。最近秩 P50/P95；`SAMPLES`、`AUTH_RTT_MS`、`POLLS` 可覆盖默认值。RTT 取每次 25 ms 的合成等待，后续对比固定这个参数。

计时路径经过实际 AccountSessionManager、PersonalSync、构建出的 Rust/WASM 及当前迁移的事务触发器。测试隔离域只接纳本地 Auth 替身。D1 绑定由内存 SQLite 执行，每个 first/all/run 或 batch 计一次往返，batch 内语句数单独理解。R2 由内存对象桶实现，按实际 get 入口计数，限流绑定始终放行。响应字节按读取的响应体计算。本表适用于本机进程内对比。真实网络、Cloudflare 计费和部署性能均需在各自环境单独采集。

## 结果

| 用户操作 | Auth 调用/样本（Host 当前会话 + Host 用户 + Worker 用户） | P50 / P95 ms | 响应体合计 B | 结果 |
| --- | --- | ---: | ---: | --- |
| 空闲，一次 GET /v1/round | 1 + 1 + 1 | 81.85 / 84.60 | 470 | 20/20，D1 batch 1 |
| 40 个新键，各 1,024 B JSON | 41 + 41 + 41 | 3361.49 / 3415.46 | 51,814 | 20/20 全部收到回执并推进至游标 40；每次显示待继续 |
| 20,000,000 B，从 round 到 complete 响应 | 8 + 8 + 8 | 563.01 / 568.16 | 计入下一行 | 5 × 4 MiB 上限分块 |
| 同一附件，含事件发布及自事件回读的整轮 | 15 + 15 + 15 | 1067.16 / 1080.44 | 20,001,683 | 20/20 回读校验成功 |

40 个新键正好触及每轮推送上限。20/20 首轮 UI 状态均提示仍有内容，实测队列为 0、游标为 40。再次运行得到成功状态，另耗 3 次 Auth，P50/P95 81.96/85.18 ms。表中响应体来自首轮，追加轮单独统计；三个工作负载 HTTP 状态错误均为 0。

| 附件路由 | 请求数 | D1 往返/请求 | R2 GET 合计 | 客户端 budget |
| --- | ---: | ---: | ---: | ---: |
| POST reserve | 1 | 6 | 0 | 1 |
| PUT chunk | 5 | 6 | 0 | 5 |
| POST complete | 1 | 7 | 5 | 1 |
| GET status（自事件） | 1 | 3 | 0 | 1 |
| GET chunk（自事件） | 5 | 5 | 5 | 5 |

写请求数含 schema 守卫的一次 D1 往返；GET 使用预热后的守卫缓存。上传阶段使用 7 个 budget，自事件再用 6 个（status 一次、chunk 五次，对应 blob-transfer.ts 中每次 take），整轮使用 13/32。自事件单独回下 20 MB；complete 为全文件哈希另读 5 次。上述计数覆盖首次成功路径。

**设置页。** 真实 Host 状态处理函数直接接收 GET 请求对象，使用一个临时项目、15 个静态集合，选中 projects、approvals、guidance，目录常驻。计时含刷新、owner 读取、状态投影及 JSON 序列化。第一次 40.35 ms；之后每 5 秒一次，20 次 P50/P95 72.17/77.14 ms，均为 6,054 B、HTTP 200。每次打开 SQLite 40 次（sync.db 22、分区 molis-work.db 16、catalog.db 2，含只读探测），20 次共 800。仅构造连接的累计耗时首读 1.77 ms，热轮询 3.34/3.81 ms；其余耗时还包含操作系统、库校验、查询和关闭。此夹具未加载动态插件，随项目规模的增长幅度仍待实测。

真实设置脚本与模拟 DOM 使用 64 集合、101 条冲突，预热 5 次后测 100 次；首次绑定、已挂载无变化轮询的 P50/P95 各为 0.456/0.788、0.093/0.123 ms，每次创建的节点分别为 1,281、0。首屏和轮询各一次 `GET /api/sync`，响应 34,520 B，首屏含 100 条。点击加载更多实发 `GET /api/sync/conflicts`，namespace 是五段选择身份的 JSON，after=key-099、waiting=false、snapshot=at3mxVST_J2-7jIyBO9_uSyJyX4KCVmmaflTcJFr7ds；返末页 1 条并移除按钮。

[逐条 SQLite 执行计划](personal-sync-query-plans-2026-12-04.md) 覆盖维护 22 条、配额 2 条，以及 GC、历史、回收站、变更、策略、附件、schema 等 SQL，共 53 条。4 个空间，每个 2 集合、256 个键、32 个附件及 32 个 GC 作业，种子写入后 ANALYZE。EXPLAIN 使用当前参数化 SQL，未执行清理业务。P2 风险集中于 maintenance.rs 中待清理 head 的扫描与排序、按候选 blob 展开同空间事件附件，以及 GC 作业按状态和尝试次数排序。quota.rs 的明细两次查同空间事件，以临时 B 树分组；空轮只读 usage 主键。changes 增量用 sync_events_pull 查游标，round 按集合用 sync_heads_revision 查最大修订。要判断新增索引的写放大与收益，需在相同分布和目标数据规模复测。

## 请求链、事实归属与路径

下表路径均相对仓库根。设置脚本 `apps/workbench/src/settings-sync.ts` 读取首屏和后续冲突页，历史和项目回收分别由 `apps/workbench/src/settings-sync-history.ts`、`apps/workbench/src/settings-sync-projects.ts` 按操作请求。Host 在空间、Origin、操作令牌检查后进入 `apps/local-host/src/space-sync-http.ts`，全量状态走 refreshCatalog → status，指示器走 indicatorStatus。刷新选择和保存策略具有不同的读取及写入成本。

| 归属 | 实际入口与职责 |
| --- | --- |
| 账号会话 | `apps/local-host/src/personal-auth.ts` 的 lease → `horizontal/account/src/session-manager.ts` → `horizontal/account/src/client.ts`、`horizontal/account/src/session-protocol.ts`。会话、用户、凭据和撤权归账号服务。 |
| 周期、游标、附件 | `apps/local-host/src/personal-sync.ts` 装配。 `modules/sync-replication/src/index.ts` 恢复依赖顺序、拉取、上传及消费回执事件；`modules/sync-replication/src/transport.ts` 逐请求取令牌；`modules/sync-replication/src/blob-transfer.ts` 共享 32 次预算、校验并续传；`modules/sync-replication/src/decode-content.ts` 校验引用后交解码器。 |
| 项目和固定版本 | `apps/local-host/src/personal-catalog-sync.ts`、`apps/local-host/src/project-catalog-replication.ts` 管目录；`apps/local-host/src/personal-artifact-sync.ts` 绑定成果和过程项，数据归 `modules/artifacts/src/fixed-version-replication.ts`。角色归 `modules/characters/src/replication.ts`，由 `apps/local-host/src/personal-plugin-sync.ts` 绑定。 |
| 分区事实 | `apps/local-host/src/personal-project-sync.ts` 按项目选择分库 library；`apps/local-host/src/personal-project-approval-sync.ts` 装配审批、指导和验收，分别由 `horizontal/permissions/src/replication.ts`、`modules/projects/src/project-guidance-replica.ts`、`modules/acceptance/src/replica.ts` 提供。 |
| 配置与注意 | `apps/local-host/src/personal-config-sync.ts` 登记；外观 `horizontal/appearance/src/replication.ts`、呈现 `horizontal/surfaces/src/replication.ts`、提示词 `apps/local-host/src/agent-definitions/prompt-overrides-replica.ts`、蓝图 `horizontal/blueprints/src/replication.ts`、判断规则 `modules/judgment-rules/src/replication.ts`、本人偏好 `horizontal/person-settings/src/index.ts`、注意事项 `modules/attention-resumption/src/replication.ts`。集合身份归 `apps/local-host/src/platform-sync-catalog.ts`。 |
| 扩展和启停 | `apps/local-host/src/runtime-sync-discovery.ts` 枚举启用的安装并按项目分组；`apps/local-host/src/passive-partition-sync.ts` 为未运行分区绑定受权读取；`apps/local-host/src/runtime-sync-registration.ts` 和 `apps/local-host/src/personal-runtime-sync-authority.ts` 复核账号与项目，`packages/plugin-runtime/src/plugin-sync-service.ts` 对照 manifest 校验实际声明。第三方集合依赖本机安装，清单在运行时生成。 |
| 云端 | `server/src/sync/routes.rs` 分发，`server/src/sync/access.rs` 准入、验证 schema 和写模式，`server/src/sync/identity.rs`、`server/src/auth.rs` 验身份，`server/src/sync/mutation.rs` 验契约及幂等，`server/src/sync/change_store.rs` 提交，`server/migrations/0001_sync.sql` 在同一事务更新 head、receipt 和 usage。 `server/src/sync/blobs.rs` 在 R2 I/O 前后复验选择和 generation，`server/src/sync/blob_store.rs` 承担分块读取与校验。 |

在当前构建中实际枚举 `PLATFORM_PLUGIN_REGISTRATIONS`、`HOST_SURFACE_REGISTRATIONS` 的 manifest，得到以下插件与表面集合。平台与静态集合另外由上表各 owner 登记。相同名字的客户端按调用链区分；`apps/local-host/src/local-host-sync-client.ts` 提供事务内插件动作，`horizontal/account/src/client.ts` 参与本次账号调用。

| 安装来源 | 集合 | 同步绑定入口 |
| --- | --- | --- |
| issues | issues | `plugins/native/issues/src/sync-binding.ts` |
| cognia | knowledge | `plugins/native/cognia/src/sync-binding.ts` |
| images | saved_images | `plugins/native/images/src/sync-binding.ts` |
| jelly | entries | `plugins/native/jelly/src/sync-binding.ts` |
| goals | project_goals | `plugins/native/goals/src/sync-binding.ts` |
| schedule | conversation_tasks | `plugins/native/schedule/src/sync-binding.ts` |
| feed | capture_rules, source_descriptions, messages | `plugins/native/feed/src/sync-binding.ts` |
| lingguang | ideas | `plugins/native/lingguang/src/sync-binding.ts` |
| todo | todo_items | `plugins/native/todo/src/sync-binding.ts` |
| pages | documents | `plugins/native/pages/src/sync-binding.ts` |
| form | forms | `plugins/native/form/src/sync-binding.ts` |
| dataset | datasets | `plugins/native/dataset/src/sync-binding.ts` |
| ppt | presentations | `plugins/native/ppt/src/sync-binding.ts` |
| workflows | workflow_history | `plugins/native/workflows/src/sync-binding.ts` |
| coding | sessions | `plugins/native/coding/src/sync-binding.ts` |
| risk | risks | `plugins/native/risk/src/replication.ts` |
| work-brief | briefs | `plugins/native/work-brief/src/replication.ts` |
| shelf | copies | `modules/shelf/src/surface/sync.ts`、`modules/shelf/src/sync-owner.ts`（静态 home-document） |

## 保留依赖、优化优先级与验收边界

- **P1 · Auth 放大。** 在 live 读身份模式中每次同步请求触发会话、用户和 Worker 用户校验。signed 模式仅覆盖部分读路由，依赖短时证明、密钥和过期处理。客户端逐请求验证、Worker 写前与分块读后验证分别保护不同边界。后续减调用需重跑撤权、切号、上传中止、并发和重放；固定 25 ms RTT 才可比较。
- **P1 · 自上传回读。** 回执确认本机队列后仍按日志顺序交给 owner；解码器先读附件再准备接收。多块 complete 的服务端全文件哈希和自事件的回下有各自的 R2 读。可单独以自事件回下和预算为优化指标，保留服务端校验、其他设备接收及冲突语义。
- **P1 · 轮询。** 真实空闲页也会刷新目录和 owner 状态。同一同步周期的借用连接只覆盖 cycle。后续如复用连接，须限定 Home、账号、所有者生命周期；如新增项目范围筛选，需同步修改设置请求、Host 的过滤与分页、owner 查询及游标快照，避免过滤后翻漏其他分区。
- **P2 · 兼容与开关。** `GET /v1/policy` 仍有 Worker 集成用例直接调用，协调器轮次走 round、保存走 PUT。写回执的 followup/after 可选，缺页时协调器仍可 GET changes；无新 quota 时读 `/v1/quota`。逐条核对调用方后再收口。清理、只读和签名开关由服务端配置与测试消费。仓外调用待核实。老开发 Home 按 AGENTS 的零迁移策略处理；现行 receipt、历史 pin、GC generation 及上传断点均有在用读者。
- **页面。** 首屏 GET 无分页参数，响应内含每集合首批冲突，后页携带 namespace、after、waiting 和 snapshot。列表快照相同时保留节点。冲突快照变化可重启分页；只对整份 journal 获授权的适配器能走索引分页，其余按 scope 过滤。浏览器布局、慢网宽窄屏截图、真实输入/滚动、可操作时间、保存中/迟到/重试及焦点体验需要本机浏览器单独验证。模拟节点计时仅覆盖客户端脚本。此设置页没有表格页码、筛选框或目录树；术语或布局无改动。
- **仓库门禁。** `pnpm-workspace.yaml` 有 apps、packages、modules、horizontal、两类插件和 plugin-cli。根 `pnpm test` 先 build 再调用 `pnpm test:run`，定向入口为 `node scripts/run-tests.mjs <files>`；`pnpm workspace:verify` 串联边界测试、边界检查和 workspace 构建，另有 `pnpm lint`、`pnpm typecheck`、`pnpm test:affected`。Rust 的 `server/Cargo.toml` 定义 library，没有独立 bench target；本机 Worker 构建及 Miniflare 测试入口由 `examples/personal-sync-tools/package.json` 定义。用根 `AGENTS.md`「硬约束」和 `specs/slimming-and-unified-permissions/spec.md` 的十二行逐项核对：C-01 回环与 Origin、02 凭据、03 敏感路径、04 SSRF、05 指令数据隔离及 XSS、06 命令环境、07 桌面隔离、08 不可逆操作、09 撤权、10 插件进程与分库、11 权限求交与跨账号、12 单 Home 锁与并发。
- 本轮只加本地测量入口和记录。复测使用同夹具、相同缓存状态与样本数，报告绝对变化及错误率。恢复基线时移除本次新增的脚本与报告即可，无数据或发布操作。
