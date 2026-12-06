# D 线：BLIND-10/13..28 与热路径 B-01..B-16 核对（2026-12-06，origin/main ea48f96147，只读）

由三个只读子代理核对，D 线抽查过关键证据：BLIND-14、16/18、21、25、26 与分屏挂载。「先问」那一栏列的是动手后会构成由拒变放、改产品语义或改门禁的情形。

## BLIND（01..08、11、12 已做；09 已撤回）

| 编号 | 现状 | 差距 | 证据 | 在途 PR | 先问 |
|---|---|---|---|---|---|
| 10 | 已做 | 窄屏账号入口归 U 线，不算本条 | apps/workbench/src/browser/personal-account.ts:209,248（#2537、#2621） | 无 | — |
| 13 | 部分 | #2656 已删签名命令和 `--allow-unsigned-development`。剩：`create` 自动生成 UUID；`pack-content`/`pack-bundled` 合成一条 `pack`；`validate` 不单列；`dev` 不再手写状态目录和权限表；`install` 去掉 `--confirm` 并能直装源码目录 | tooling/plugin-cli/src/cli.ts:13-25,110 | #2656（草稿） | 改产品语义：`install` 一步直装、直装源码目录 |
| 14 | 未做 | 三件都原样：`workspace_default` 拒存；没连项目时要先手动 `context_resolve`；MCP 客户端没接 `scope_default`。补的时候要守 SUP-03（外部关联目录 AI 默认只读） | modules/private-work-context/src/project-setup.ts:33；apps/local-host/src/mcp-authority.ts:70；mcp-action-grants.ts:61-73 | 无 | 由拒变放（三件都是） |
| 15 | 部分 | `service --confirm` 已删（#2637）；`home rollback` 由 #2681 删；`demo` 按裁决保留。剩：`v1` 支持 `--project <id\|name>`，现在必须写 `--db` | apps/local-host/src/cli-project.ts:33 | #2681 | — |
| 16 | 部分 | 引导可跳过模型、不强填 Key。剩：模型页 `check_connection:true`，缺独立的测试按钮；`prompt_cache` 没配时回落 `'off'`；服务端没 Key 拒存；`draftWords` 仍依赖 `grantText`/`installation_generation`；资料步骤没有拖拽 | apps/workbench/src/scripts/onboarding-model-slide.ts:131；apps/local-host/src/model-provider-setup.ts:71；web-context-onboarding.ts:86-96 | 无 | 由拒变放：允许无 Key 保存 |
| 17 | 已做 | 上游 rc.4 有 node-outbound 代理/CA；Work 传 `network:{env}`（#2642）；桌面端收代理/CA（#2659）。#2678 的白名单保留了这些名字 | horizontal/agent-host/src/adapters/prologue-node.ts:155 | #2678（相关） | — |
| 18 | 部分 | 空 Key 毁坏报错已修（#2426）。剩：模板加 Ollama、LM Studio、Gemini 和免 Key 鉴权；连通测试改用上游 `probeModel`，不再起整套 adapter | apps/local-host/src/model-provider-templates.ts:61-78；model-provider-test.ts:11-48 | 无 | 由拒变放：免 Key（同 16） |
| 19 | 上游已做，Work 部分 | Work 的思考模式只认 `off`/`adaptive`，设置页和合同都配不了 `budget_tokens` | apps/local-host/src/web-model-settings.ts:62；packages/contracts/src/modules/model-providers.ts:50 | 无 | 改公开合同（PR 里写清对调用方的影响） |
| 20 | 已做 | 按 12-03 裁决落地（#2550） | apps/workbench/src/scripts/client/assistant-attachments.ts | 无 | — |
| 21 | 部分 | 页面接口 `open-record` 和 SDK 已有。`⌘K` 在首页只搜 personal；`all` 只等于「当前项目＋个人」；命中别的项目只能回个人空间；定位文字仍读 `contentDocument`，在 srcdoc 帧里是 null | apps/workbench/src/scripts/client/global-search.ts:52,54；horizontal/search/src/index.ts:651 | 无 | 由拒变放：跨项目直达，要先定 C-11 读法 |
| 22 | 部分 | 切项目防抖 500ms 已做。父窗仍用 `userActivation.isActive` 判断交互。裁决：先由 U 线在真机上复现再定修法 | plugin-frame/parent.ts:76-91、clipboard.ts:23 | 无 | 由拒变放（凡是放宽交互判断的修法） |
| 23 | 部分 | `/view-revision` 轮询已删（#2646）。快捷键转发还没加 ⌥[、⌥L、⌘W、⌘1..9、⌘, | plugin-frame/navigation.ts:65-74 | 无 | 由拒变放：插件帧能触发外壳关/切标签、开设置 |
| 24 | 已做 | `signed-role-installations.ts` 已删（#2640）。尾巴：角色 `version` 由 #2679 去；技能目录与 agent-definitions 里残留的签名、trust 字段由 #2656 清 | — | #2679、#2656 | — |
| 25 | 未做 | 接续仍用 `goal_ids` 调 `states.read`，用 `goal_id` 调 `progress.receipt`；continuity-admin/gateway 还在；`packages/im-ui` 还在，前置「讨论并进统一对话底座」未做 | modules/local-collab/src/continuity/service.ts:91,180 | 无 | 改界面：并入后的样子要过目 |
| 26 | 部分 | 存储一半已做（`observation.db`、按需开库）。服务与 `evaluation.*` 动作仍在每个 Home 无条件装配 | apps/local-host/src/project-host.ts:357 | 无 | 按裁决做（评测脚本或环境开关时才挂）不用问 |
| 27 | 未做 | 组件板约 5.5K 行仍在 design-system 生产包里，照样打出 `catalog-client.js`；workbench 的 `*-specimens.ts` 没拆 | packages/design-system/src/browser/catalog*.ts | 无 | 可能改体积预算表（PR 里写原因即可） |
| 28 | 部分 | 多文档插件改为让本人选（#2634）。五个单消费者微包未合并：automation-recommender、kit、person-settings、context-ledger、attention-resumption | horizontal/automation-recommender/ 等 | 无 | 要改 CODEOWNERS 和包登记，算不算改门禁？ |

## 热路径 B-01..B-16

| 编号 | 现状 | 差距 | 证据 | 在途 PR | 先问 |
|---|---|---|---|---|---|
| 01 | 部分 | 有 2.5 秒健康租约。读响应头仍逐字节 `read`；控制 token 每次从磁盘读 | apps/desktop/adapters/tauri/src/web_identity.rs:405-410,77-79 | 无 | — |
| 02 | 未做 | setup 同步起服务阻塞主线程，没有骨架窗；轮询仍每 120ms 睡一次，没有用 stdout 信号唤醒 | main.rs:1485；web_service.rs:30,125 | 无 | — |
| 03 | 未做 | ① 插件每条 SQL 重查整张 schema，没按 `schema_version` 缓存；② MCP 配置每次读文件；③ Manifest 缓存没有 | packages/storage/src/sqlite-owner-boundary.ts:31,124；apps/local-host/src/mcp-action-client.ts:12,62 | 无 | ①：C-10 边界，缓存要按版本失效并补拒绝用例；②：C-09 撤权，写入即失效 |
| 04 | 未做 | ① 一次调用多次开 models.db；② 项目库读后再写开两次（未核实）；③ `decideProjectReview` 两次 `loadOffer` | host-complete-text.ts:103-135；project-review-commands.ts:116,140 | 无 | ①：行为变化（调用中途设置变了就停）；③：第二次是「执行前复核」，建议保留 |
| 05 | 作废 | plugin-sandbox 已删 | — | — | — |
| 06 | 未做 | 动作调用日志同步 stat/append；末尾变了整文件重读；超限整份重写 | apps/local-host/src/action-call-log.ts:149-198 | 无 | 行为变化（异步追加后「落盘后才显示调用编号」会变） |
| 07 | 未做 | Git 摘要串行起 7 类子进程；暂存一个文件要 4～5 个进程；强制 `untrackedCache=false` | plugins/native/git/src/operations.ts:90-101,417-439 | 无 | 开 untrackedCache 会往用户仓库的 index 写东西 |
| 08 | 未做 | 每次读视图都给每轮每条回复重渲 Markdown；`roundMaterials` 串行 await；`offers.sweep()` 在读路径上 | assistant-view-html.ts:82；assistant-round-materials.ts:200；assistant-work-view.ts:102 | 无 | — |
| 09 | 部分 | 帧轮询已换成外壳 SSE（#2633）。外观仍有一条独立 SSE；助理列表每 15 秒轮询；同步指示按 2 秒或 15 秒轮询 | web-appearance.ts:49-62；assistant-island.ts:586；sync-indicator.ts:19 | 无 | — |
| 10 | 未做 | 插件启动按依赖逐个 await，没按层并发；`jumpToRecord` 靠 MutationObserver 加模拟点击，间隔 450ms，最多 3 次 | packages/plugin-runtime/src/supervisor.ts:210；tab-workspace-plugins.ts:146-190 | 无 | — |
| 11 | 未做 | Claude Code 历史每次读都把 `~/.claude/projects` 往下扫 3 层；归属计算仍同步 | horizontal/sessions/src/adapters/claude-code.ts:104-113 | 无 | — |
| 12 | 未做 | OAuth 回调 302 跳回整页设置，打开方每 2 秒轮询；能力包结果没缓存；多处仍全量 `discover()` | web-connector-api-methods.ts:33；plugin-frame/connection-need.ts:66；kit-actions.ts:54 | 无 | — |
| 13 | 未做 | `held.delete(preview_id)` 写在校验之前，输错一次就得重新预览 | apps/local-host/src/plugin-install-service.ts:362-367 | 无 | — |
| 14 | 未做 | AJV 字段提示在所有语言里都换成 `common.error.invalid`；en/ja 界面下中文后端句子被整句换掉 | apps/local-host/src/ui-error-words.ts:310-316,445-461 | 无 | 和「不向界面裸露异语言报错」冲突，要用户定 |
| 15 | 部分 | 灵光 Enter 发送已做。Feed 仍写死 `anysearch`；回退锁的事由 #2681 整删 | feed/src/source-request.ts:6 | #2681 | Feed 改读默认搜索引擎，和 D5-05 绑在一起 |
| 16 | 部分 | 原生 confirm 只剩 im-ui locale.ts:76 一处；插件弹窗 ⌘+Enter 已有；`.tab-pane` 没设 `container-type` | packages/im-ui/src/browser/locale.ts:76；styles/tab-workspace.ts:23 | 无 | — |

## 无限分屏只挂可见格子（SLIM-06、§5.9 第 127 条 Q6；没有一条 B 行直接管它）

- **现在：** 每个窗格的当前标签都会挂载（tab-workspace-panes.ts:293）。窄分屏（`data-split-narrow`）和独看（`data-solo`）时，没焦点的窗格只靠 CSS `display:none` 藏起来（styles/tab-workspace.ts:187）。deferred-plugin-client 只认 `[hidden]`/`[data-surface-pool]`（:56,108,127），所以看不见的格子照样建 iframe、开 grant、连 SSE。
- **现在：** 切走的标签原件只设 `hidden`，不卸载；只有副本受 `KEPT_PANE_FRAMES=4` 约束（pane-clones.ts:152），原件不受上限约束。
- **最小改法（不用问）：** 窄分屏或独看时，给没焦点的窗格 `section` 加 `hidden`；deferred client 现有的 MutationObserver 本来就在监听 `hidden`，加上后看不见的格子就不挂，切回时自动挂上。
- **要问：** 把原件也算进 4 个保活帧的上限，会丢框内状态（Q6 已定 4 个是资源参数）。

## D 线建议先做（都不用问）

- **PR-a 分屏可见挂载：** 上面的最小改法，再加 B-16 ③ `container-type`、B-16 ① im-ui 的那一处 confirm。
- **PR-b 桌面热路径：** B-01（BufReader、控制 token 缓存）、B-02（异步起服务、骨架窗、靠信号唤醒代替睡眠）。都在 apps/desktop。
- **PR-c 宿主读路径：** B-08（Markdown 缓存、并发 roundMaterials、把 sweep 移出读路径）、B-13（校验通过后再删预览）、B-11（`relative_path` 缓存）。
- **PR-d：** BLIND-26 按裁决只在评测开关时才装配。
- **其余条目：** B-09/B-10/B-12、BLIND-27/28/15/18 模板/19 文件分散在别的线，由统筹分派。要问的条目等用户定。
