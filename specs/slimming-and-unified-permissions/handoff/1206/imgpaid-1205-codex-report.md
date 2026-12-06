# 第 113 批 Images 追加修正报告

2026-12-05，写手 Codex。工作树分支 `b/113-pl-images-1205`，基点 `f719856204`。本次接续上一轮未提交的刷新与分页改动，提交、构建、宿主集成测试及推送归统筹。

生图发出后，修改服务设置或账号显示名仍能收到图片。每次生成已有自己的任务 ID 和生成参数，回写只完成当次任务，每张图片创建为新的文件。取消、撤权、停用或解绑会作废旧调用。Images 的 20 个服务上限已移除，服务选择器会沿游标取完各页。

## 逐项改动

| 改动 | 代码位置 |
| --- | --- |
| 在已有的连接器失效通知上记录当前绑定标识。改显示名沿用标识，撤销或重新绑定即更换。网络请求结束到文件提交之间，即便同一账号已重新启用或绑回，旧回执也无法恢复写入资格。标识仅在当前 Home 的宿主内存中有效。 | `apps/local-host/src/connector-lifecycle.ts:27`、`apps/local-host/src/connector-lifecycle.ts:39`、`apps/local-host/src/connector-lifecycle.ts:47`、`apps/local-host/src/plugin-image-connections.ts:38`、`packages/contracts/src/platform/plugin-image-generation.ts:16` |
| 宿主派出前仍校验请求的 `expected_revision`。交付时，宿主和运行时复查执行权限、取消信号和原绑定是否仍有效。回执携带派出时的修订号。 | `apps/local-host/src/plugin-image-generation-service.ts:102`、`apps/local-host/src/plugin-image-generation-service.ts:115`、`apps/local-host/src/plugin-image-generation-service.ts:135`、`apps/local-host/src/plugin-image-generation-service.ts:141`、`packages/plugin-runtime/src/image-generation.ts:85` |
| Images 保留原任务的模型、提示词和服务名称。回包后先过 `beforeEffect()`，写每个新文件前同步复核，数据库事务提交前再次复核。失败路径也要有写入授权。结果只更新该任务的结果字段，用户后来保存的服务设置继续生效。 | `plugins/native/images/src/service.ts:215`、`plugins/native/images/src/service.ts:236`、`plugins/native/images/src/service-job.ts:34`、`plugins/native/images/src/service-job.ts:50`、`plugins/native/images/src/service-job.ts:64`。既有落库语句在 `plugins/native/images/src/store.ts:118` |
| 服务保存删除 20 条拒绝。该文件的完整差异只有删除常量和删除报错两行。`connections`、`pending_deletes` 仍分别带 `expected_revision`，由同一次 `setMany` 提交。 | `plugins/native/images/src/connections.ts:64`、`plugins/native/images/src/connections.ts:89`、`plugins/native/images/src/connections.ts:92` |
| 服务列表与历史共用创建时间和 ID 游标。服务按升序，每页默认 30 项。页面按 `next_cursor` 读到底再更新选择器。公共生图角色调用 `images.connections.list({})` 仍可取得全部选择，显式传 `cursor` 或 `page_size` 就按页返回。 | `plugins/native/images/src/actions.ts:35`、`plugins/native/images/src/actions.ts:60`、`plugins/native/images/src/service.ts:81`、`plugins/native/images/src/routes.ts:19`、`plugins/native/images/src/store.ts:16`、`plugins/native/images/src/limits.ts:15`、`plugins/native/images/src/browser/connections.ts:123`、`plugins/native/images/src/browser/jobs.ts:60`。公共角色在 `packages/contracts/src/platform/plugin-role-protocols.ts:139` |
| 在现有 owner 测试中加入真实字节回读、改名和改模型后的幂等重放、晚到结果零写入，以及超过 20 个服务后删除页末仍能续页。原有撤销用例改为在厂商已收到请求和后台实际结束两个时点检查。现有沙箱测试用更换账号和绑定标识模拟换绑，保留原拒绝断言及错误码。 | `tests/images-providers.test.ts:76`、`tests/images-service.test.ts:90`、`tests/images-service.test.ts:199`、`tests/images-service.test.ts:352`、`tests/images-actions.test.ts:34`、`tests/security-invariants-sandbox-image-ranges.test.ts:60` |
| 同步插件说明、运行时手册和三语动作说明。 | `plugins/native/images/README.md:12`、`plugins/native/images/README.md:52`、`packages/plugin-runtime/README.md:156`、`docs/platform/PLUGIN-DEVELOPMENT.md:693`、`skills/molis-plugin-dev/host.md:49`、`plugins/native/images/locales/zh.json:132`、`plugins/native/images/locales/en.json:133`、`plugins/native/images/locales/ja.json:132` |

## 由拒变放

1. 厂商已经接单，此时改所绑账号的显示名会改变连接修订号。原来宿主、运行时或插件会丢弃回包。现在授权仍有效即可保存原图，同时保留用户新设的服务名称和模型。同一个请求重放仍指向原任务。
2. 新建第 21 个及后续生图服务时，Images 现在接受保存。服务在后续页仍可选择。取消任务、撤销调用权限、停用账号和解绑继续阻止晚到的成功或失败写入。主动取消命令自身写下的“已取消”状态会保留。

## 已运行的验证

- `tests/images-providers.test.ts` 通过 10/10。新增四个交错用例使用真实 Images 写入代码、SQLite 和独立临时图片目录，推理端为模拟。改名后读回的 PNG 与厂商返回的字节相同。取消、仅在异步 `beforeEffect()` 报告的撤权、以及文件落盘前将同一账号重新绑定三种情况下，已受理的任务行、事务计数和图片目录均无变化。
- 用实际宿主图片端口、插件运行时和连接器存储做了四个免端口检查。改账号名后成功交付一次；停用再启用、解绑再绑回、取消调用均拒绝旧回执。推理端模拟返回，独立的助理通知回调在此检查中替换为空操作。
- 通过真实个人设置 SQLite、Images 服务和动作处理器保存 43 个服务。每页 7 项，删除第一页末项后，7 页仍恰好遍历最初的 43 个 ID 一次。角色调用返回剩余 42 项；默认分页分成 30 和 12 项。非法游标返回 `images.invalid`。
- 当前源码的 Images 服务、动作、路由及运行时生图客户端通过定向 `tsc --noEmit`；修改涉及的浏览器源码亦通过。三语 JSON 可解析，`git diff --check` 和测试双加载检查通过。单测通过 `node --import tsx --test` 直接运行，源码映射指向本工作树。仓库通用测试引导需要监听回环端口，沙箱拒绝该操作。

## 需统筹运行的测试文件

| 范围 | 文件 |
| --- | --- |
| 付费结果、C-09、并发、请求重放和服务分页 | `tests/images-service.test.ts`、`tests/images-actions.test.ts`、`tests/images-providers.test.ts`、`tests/images-concurrency.test.ts` |
| 宿主、插件运行时、绑定和分区授权 | `tests/plugin-image-generation.test.ts`、`tests/security-invariants-sandbox-image-ranges.test.ts`、`tests/security-invariants-sandbox-home-image-port.test.ts`、`tests/connector-connections.test.ts`、`tests/home-plugin-platform.test.ts`、`tests/project-deletion-owners.test.ts` |
| 页面、MCP、上一轮的分页和刷新 | `tests/images-plugin.test.ts`、`tests/images-client-bundle.test.ts`、`tests/images-plugin.e2e.test.ts`、`tests/images-actions.e2e.test.ts`、`tests/images-mcp.test.ts`、`tests/images-background-reports.test.ts`、`tests/ui-client-lifecycle.e2e.test.ts`。其余上一轮回归见同目录的 `pl-images-1205-codex-report.md` |

## 存疑与统筹衔接

- 公共个人设置对**单值**仍限制 16 KiB。Images 将服务清单存为一个设置值，配置特别长或服务很多时仍可能达到字节上限。本次取消的是 Images 的服务条数限制。见 `packages/contracts/src/platform/plugin-partition.ts:49`、`horizontal/person-settings/src/index.ts:106`。
- `PluginImageConnectionState` 新增必填的 `authorization_id: string | null`。统筹构建当前 contracts、SDK 和运行时后，请生成并核对公开 API 快照 `tooling/gates/api/contracts/platform/plugin.txt:4814`。沙箱内直接按包检查时，已安装的包声明缺少本轮的 `authorization_id` 和上一轮的 `platform/refresh`。扩至宿主和集成测试的源码检查还有 4 条其他路径的类型错误，位于 `modules/sync-replication/src/transport.ts:69` 及 `tests/fixtures/plugin-actions.ts:33`、`tests/fixtures/plugin-actions.ts:36`、`tests/fixtures/plugin-actions.ts:107`。
- 上一轮已交接的两处共享夹具在本分支仍使用旧格式。宿主用例 `tests/plugin-image-generation.test.ts:56`、`tests/plugin-image-generation.test.ts:68` 仍读 `.jobs`。页面夹具 `tests/ui-client-lifecycle.e2e.test.ts:141`、`tests/ui-client-lifecycle.e2e.test.ts:143`、`tests/ui-client-lifecycle.e2e.test.ts:149`、`tests/ui-client-lifecycle.e2e.test.ts:172` 需对齐历史页、服务页和刷新宿主。整包构建、真实 HTTPS 宿主与浏览器结果以上述统筹回归为准。
