# K 线检查点（2026-12-06 b）

公共分支 `batch/113-final` 头：**2840654344**（K 线最后一次推送，pnpm build 过）。

## 已做完（都在公共分支上）

- 113-6 ③ 付费结果不丢：A 组、平台服务组（此前）；kernel 时限后迟到结果照存、置物架非 JSON 照原样交出 d0c5702c3e。
- L5 #2693 三处小修＋两条测试 eb45ce4326。
- 3b 一键安装的打包动作 `plugin_builder.package@1` 42b440aa20（页面按钮随 K2-c）。
- 安全记录 S-14（删 upg19，改指现存 Rust 用例）、S-54（改实际标题）e8cfed085d。
- D 线：B-02 桌面冷启动出主线程 59eebd2b56；B-14 输入不合合同三语说清字段＋B-04 一次调用只开一次 catalog.db db9193dfd6；B-10 插件分层并发启动＋记录跳转走 open-record、B-03 ③ 留存包按文件身份缓存 308db3251e。
- 全量摸底 K 线红：action-read-history（Goal 历史夹具对齐现行基线）、QRF-04（打开评测）63b604e272。
- sqlite-baseline 瘦身：结论是不动（113-8 已删升级部分，剩下都服务三道拒绝或连接复用）。

## 没做完（按优先级）

1. 全量摸底 K 线剩下的红（都没开始修）：cli-protocol（BLIND-15，Home 写锁还被占着）、web-route-table（W5-07 路由表不符）、context-ledger（`feed.query.window` 已不存在，要换 Feed 现行分页）、knowledge-round-fact（PMAT-33..39 什么都没数到）、coding-product-http、coding-git-handoff.e2e、coding-inputs.e2e、code-incremental.e2e（后两个与 git-handoff 日志里都有 search `index_update_failed actions.forbidden`，可能是真的权限回归）。本机没有专用测试浏览器，e2e 只能交 CI。
2. B-09 / B-12：半成品分支（见下），要补跑安全测试、评审后再并。
3. 3b 页面按钮与 `sandbox_preview`（随 K2-c 创作台页面）。
4. 两张总览表合一：等 S/X 把 feed/goals/inbox/schedule 迁出 molis-work.db（Feed 还在用 `databases.project`）。

## 半成品分支

- `k/113-wip-1206` @ aa9fee31d3（已推）：B-09（外观、同步、助理列表改走外壳唯一事件流，去掉 2s/15s 轮询）＋ B-12（OAuth 回调不再 302 回设置页、连接卡不再 2s 轮询、kit 只列上报动作、MCP 授权探针查单个动作）。能编译；已跑 kit-catalog、connector-api-oauth、sync-status-selection、security-invariants-appearance、connector-connections、connector-mcp 全过。没跑：gmail/notion/github-oauth、context-onboarding、security-invariants-connector-oauth-callback / plugin-pages / return-trips、connector-authorization-recovery、assistant-island-script、i18n、三个浏览器测试；health:check 没跑。改了 S-web-sessions、S-return-trip 记录与 security-invariants-appearance 测试（要评审）。

## 已知的红（非 K 线或待 CI）

- S-skill-authoring 两个旧用例名（X 线）；SLIM-17 `scopeOf`（X 线）；plugin-callers PW-6（B2 线）。
- B-10/B-03 子代理报的非本改动红：plugin-trust-view（workbench 缺导出）、security-invariants-plugin-lifecycle 两例（listGrants 没有调用方身份）、broken-package-uninstall 一例（要浏览器）。
- contracts＋kernel 改过（B-14、B-03③），affected-tests 等于全量，要 T2 全量覆盖；记录跳转（B-10）没在真浏览器里看过，e2e 先查它。

## 要用户定的

1. B-10 记录跳转改走 open-record 后少了两样：静默重开时「页面开着才算」的核对；会话页的「没显示出来」提示（记录照样送到）。可以接受吗？
2. B-09 外观变动通知改为绑本机登录、不再绑打开它的页面（外观读写仍要页面凭证）。可以吗？
3. B-12 kit 结果缓存没做：条目里有用量计数和技能文件，没有变动信号，缓存会违背 C-09。同意不做？
4. Prologue SDK 记忆上限（16 条草稿、1000 字、200 字引用）是 vendor 里的，要改得换 vendor，需用户点头。
5. B-10：起不来的依赖插件不挡它的下游（现状如此，只有被拦的依赖才挡）。保持？
