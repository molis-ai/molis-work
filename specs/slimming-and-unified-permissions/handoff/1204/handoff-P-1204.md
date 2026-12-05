## 交接（P 线，12-04）

**#2613** `p/113-permission-wiring`，头 480f989b1e（没有新提交）。统筹复看结论「可以入队」，但整轮 47456572821 红在 `tests/plugin-registry-generation.test.ts`「RAC-576 W5-02-REG-05」，干净夹具那一步退出码是 1，不是 0。
- 没查：还不知道是生成物没重生（`node scripts/generate-plugin-registry.mjs`、`pnpm merge:regenerate`），还是夹具该跟着 `plugin: false` 或删 `consumes` 一起改。下一步先本机单跑这个文件看输出。不改断言。
- 正文 A–E 没改：A 是 Home 空许可表补 computer.records.entries/content（computer-record-source.ts:31-32）；B 是「统筹已核」那几行补上文件:行；C 是 :120 的 action-service.ts:195 改成 :202；D+E 是 feed.sources.wake 仍对同空间插件开放，在由拒变放里单列（runtime-wake.ts:29-33，依据矩阵 :263）。
- 修好后本机跑这几组：plugin-registry-*、plugin-manifest-*、builtin-plugin-assembly-gate、security-invariants-plugin-*。然后报头，等统筹重起整轮。

**P3 草稿 PR**：`p/113-p3-service-capability`，头 6ee4dff526，叠在 480f989b1e 上（含 #2613）。#2613 合入后要并 main。
- 第一段 fca99405ac：
  - 能力串用 `service:<Manifest 许可名>`，效果由 `apps/local-host/src/plugin-service-permissions.ts` 的 HOST_SERVICE_EFFECTS 一处定。
  - read 和 local_write 按同域默认放行。exec 和 external_send 只认声明加安装同意（permission-evaluate 的 service_not_held），运行中不弹卡。
  - 已翻转：S-96、S-45、内置插件生命周期。
- 第二段 WIP 6ee4dff526：
  - permission-host 的 actionPermission：动作声明了 held 许可时，调用插件要自己持有（caller.permissions 加 holdsService），否则拒为 actions.plugin_permission。Home 门保留。
  - Feed 设置来源的四个动作声明全部 `sources:*`，删掉了 source-actions 的 `plugin: false`。
  - 计费三行（13 model:*、14 agent:run、25 生图）已放开：只删了调用者检查。动作声明检查（model_permission_undeclared、image_permission_undeclared）保留，网关对本人、Agent、MCP 的经典核对靠它。
  - 文档已改：skills capabilities(.en).md、S-15.md、plugin-runtime README。
- 已验证：feed-runtime-plugin、plugin-model-service、plugin-image-generation、security-invariants-plugin-agents 都绿。
- 没验证：
  - security-invariants-plugin-callers 红 1 条，是新的 P3 用例：`named()` 从本人目录里找不到 feed.sources.register，大概是本人的 claimed 少了 pulls。
  - project-approvals 新加的「113 P3 C-08 C-09」用例没跑。
  - shipped-plugin-lifecycle-feed、workflows-delegation、feed-sync-authority、integration-registry、plugin-sample.e2e 没跑；health:check 没跑。
- 统筹裁定，必须做：
  - 21 local-tools:read 不放开，按只认已存允许处理（表里已是 exec）。
  - 11 actions:delegate 不并入，另议。
  - 来源管理与连接类（22、24）在 P3 定终态：借别人的绑定用本人账号时，要么按最初调用的插件核，要么改来源配置本身要已存允许。还没做。
  - `plugin: false` 不能留到 113 出口：#2613 里四处「拒」要换成按真实作用域与效果得出的拒绝（本支只清了 Feed source-actions）。
  - Feed 拒绝用例要改用真实已绑来源。
  - feed.sources.wake 的终态和来源管理一起定。
- 要统筹定：Git 路由动作声明门仍拒收窄后的 storage:private，是留着还是一起改。
