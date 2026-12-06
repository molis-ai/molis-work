# P3a 旧账清单（2026-12-06，batch/113-final@3b4718575d，只读核对）

| 旧账 | 存在哪 | 生产写入 | 生产读取 | 超出允许/拒绝的规则 | 对到 UPS |
| --- | --- | --- | --- | --- | --- |
| A MCP 客户端动作授权 | `<home>/config/mcp-tools.json`（`mcp-settings-store.ts`，原子 rename，按 stat 重读） | 设置 › 对外接入 `web-mcp-action-settings.ts:179`；授权管理撤销 `authorization-action-owners.ts:61`；任务授权（D） | `mcp-action-client.ts` authorizeMcpActions（action-gateway-http、mcp-context-gateway、agent-host-composition）、`mcp-background-authority.ts`、管理页、Kit、用量 | 版本/提供方/权限集精确匹配；每行 generation CAS；整次调用钉住；启用时依赖闭包；坏文件全拒；非任务行项目删后留作 missing | scope `partition:<p>` 或 `home`；subject `mcp_client:<id>`；capability `action:<id>`；read/local_write 走 scope_default（BLIND-14）；`agent:prologue` 在 UPS 没有主体 |
| B mayUseInstallationSlot | 无存储，`connector-plugin-requests.ts:280` 的判定 | — | `boundConnection` | 调用方种类矩阵 | 是底线不是授权，**不要**用 scope_default（会放宽，S-71） |
| C 插件同意账本 | Home plugin-runtime SQLite 表 `plugin_consents` | 安装 `recordInstallConsents`；本人撤销/授默认来源 | `plugin-default-bindings.ts` 默认接线/默认组 | 主体=精确声明；host_build 撤后不再自动同意 | home / `plugin:<uuid>` / `wiring:default:*`、`wiring:group:*`；撤销=显式 deny |
| D 任务授权 | 同 A 的文件，客户端 `agent:task:<p>:<install>:<key>` | `task-grant-actions.ts` set/clear；卸载、删项目清理 | agent-host-composition → resolveMcpActionContext + taskGrantBounds | 分类 R1–R5、sha256 修订 CAS、只读 | `partition:<p>` / `scheduled_task:<…>` / `action:<id>`；**不**用 scope_default（G1） |
| E WorkDelegationStore | Prologue 加密存储 `<home>/agent-runtime` | 助理委派、审批卡「自动允许」、授权管理 | prologue-work-delegation、action-reviews | CAS、epoch、TTL、只收窄、精确对象/摘要 | 不好对；建议留存储、由 UPS 询问，或只把 ongoing 自动选择记成 UPS 授权 |
| F overview_grants | Home assistant SQLite 偏好 `assistant.overview_grants`（分区 × 字段矩阵） | `assistant.preferences.write@1`（设置 › 个人助理） | `overview.read@1`、`assistant-dispatch.ts:375` 历史开关 | 逐字段 | `space:cross` + `space:use:<p>`（评估器已有，`permission-evaluate.ts:87-95`），**没有生产写入、没有界面**；字段级在 UPS 没地方 |
| G BLIND-14 | `project-setup.ts:29`、`project-binding-commands.ts:82` 拒 workspace_default；`mcp-authority.ts:54-74` 先 context_resolve；`openByDefault` 不给 MCP 客户端插件动作 | | | | UPS 写入现状：recordActionGrant 只有安装/启用；setDirectoryAccess 只有目录；recordGrant / setProjectTrustTier / patchToggle 零生产调用 |

另外还没进 UPS 的：授权管理里合并的 `run-app`、`session-command`（agent reviews）、`assistant-policy`。

mcp-tools.json 只有常驻 Host 读（桌面 stdio 启动器总带 URL，转发给 Host）；嵌入模式只在测试里用。
