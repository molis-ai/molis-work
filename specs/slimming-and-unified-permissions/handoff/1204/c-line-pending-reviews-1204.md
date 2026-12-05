# C 线待合审（12-04 统筹告知）

- #2601（头 2a679c107f）：统筹整轮 47359152728 + 增量评审中；过了入队，之后 A 线接 `judgment_deleted`（#2600），C 合审 A 的增量。
- P 线 0a：插件间调用走统一权限服务，删 Manifest `capabilities.consumes` 六处门与合同 `allowed_capability_ids`——C 合审合同。
- P 线 0b：机械删 `capabilities.consumes` 字段（约 250 文件，碰所有 Manifest）——C 合审合同；排 W1-f ② 窗口先后时要算进去（与窗口的 Manifest 改动会撞）。
- B2 运行页「撤销」：`declaredUndo` 与点路径读取挪进 `contracts/platform/action-undo.ts`——开 PR 时 C 合审。

## 12-04 追加（统筹转达用户第 105、106 条）
- **X 线安装号去签名那刀**（C 合审）要带上同步合同改动：
  - 第 105 条：同步选中项与命名空间只剩（插件 UUID，集合）两键；删 `packages/contracts/src/platform/plugin-sync.ts` 的 `PluginSyncCollection.schema_version`，不加格式摘要字段；跑 `api:update`。审时核：`syncNamespace`、`runtime-sync-discovery.ts`、`ATTENTION_SYNC_COLLECTION`（#2604 里也带 `schema_version: 1`）等所有消费者一并改，不留比较存法/暂停/提示的分支。
  - 第 106 条：跨设备装同一身份、内容不同的包，安装时问同一句；新增个人空间平台集合「已接受内容」（主人 = 插件运行时）。审时核：集合主人唯一、只存身份＋内容摘要、问的是同一句。
  - ② 窗口终版合同要把这刀的先后排进去（与 #2604 的 `ATTENTION_SYNC_COLLECTION.schema_version` 谁先落）。
- **#2604 复审**：统筹定 B1 必改；平台给绑定、getWaiting 收 ref 本 PR 做；detail 上限/禁用词本 PR 不动、登记后续收成「只核身份与声明」；多余 SDK 导出随之收回。S 改完 C 再过合同。
- #2601：整轮 47359152728 在跑，绿了统筹入队并通知 A 接 judgment_deleted（#2600），之后 C 合审 A 的增量。

## 12-04 再追加
- #2601（2a679c107f）完整测试 47359152728 全绿、已入队；**队列期间分支 c/113-2585-followups 不动**。
- **C 下一刀要带上**增量评审的两条建议：
  1. `common.error.*` 收窄到 11 个通用句（`PLUGIN_BODY_TEXT_PREFIXES` 的 `common.error.` 前缀放行面收窄，`apps/local-host/src/ui-error-words.ts`）；
  2. IUI-22 原生路由用例（`tests/action-error-model.test.ts`）补状态码断言。
  同一刀里并入 S2 后续：宿主两条错误出口按词条转译的口径合成一处（113 页已记）。
- 合审在路上：A 线 #2600 的「资产种类 → 管理许可」映射（contracts，第 103、107 条）；X 安装号去签名那刀删 `PluginSyncCollection.schema_version`（第 105 条）；#2604 等 S 改完再过。

## 12-04 · #2600 M1 合同合审（头 040a29ace0）
- 结论：通过，无阻塞，已回 A 线。
- 非阻塞：① `ownerDeleted` 里 deleted() 抛错应当 false，免得整张 usages 列表失败；② `deleted?` 目前只有宿主侧注册能给，plugin-runtime 未接，等真有插件要时再从 Manifest 接（113 页记后续）；③ 实现每次 `service.list()` 全读，以后可按 key 查；④ 改前就有：runScene 对看不见/未登记的规则报 `scene_incompatible`，usages 报 `binding_invalid`，码不一致。
- ② 终版清单补：`FUNCTIONS_MANAGE_PERMISSION` 常量统一收口（A 线延后）。
- 下一刀注意：`COMMON_ERROR_KEYS` 新增 `common.error.judgment-deleted`；收窄到 11 条共用句时把它算进来，或核对它是否在透传名单里。

## 12-04 · C7 开 PR #2610
- 头 4272f8d34a。#2574 是 squash 合入，合 main 时树取 main，只重放 C7 自己的 diff（814dc789e6..e1f233c91a）。
- 定向测试 145 条全绿；未加 full-suite，等统筹。
- 待：安全评审（sourceAccountRequests 与跨进程函数表生命周期）、X 线合审 ExtensionHost 侧。
- #2601 已合入；w1f、w1fb、w1fs、f2585 四个工作树与本地分支已清。下一刀从 main 新开。
