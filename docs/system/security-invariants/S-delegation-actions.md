# S-delegation-actions

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-delegation-actions | 实际动作参数须与原轮次固定的工作世代、当前选择及原动作与目标的主人相符；工作委托收口至统一权限服务 `permission_grants`（无并行 `molis-work-delegation-*` 账本，默认长期有效、不按 `expires_at` 过期，不因安装世代或声明摘要变化作废，统一撤权经 `onRevoked`/`revocationSignal` 即时中断在途 Run，C-09）。无法解析的有限声明和明确人审标记禁止自动授权；只读方式拒绝写入。本人才能授予，旧候选无法覆盖已保存的选择。Pages 拒绝越界和写前已撤销的操作。MCP 的连接身份另由其主人核对。 | `horizontal/agent-host/src/delegation-actions.ts`；`horizontal/agent-host/src/delegations.ts`；`horizontal/agent-host/src/adapters/prologue-delegations.ts`；`horizontal/agent-host/src/adapters/prologue-action-reviews.ts`；`apps/local-host/src/assistant/assistant-delegation-actions.ts`；`apps/local-host/src/assistant/assistant-action-delegation.ts` | `tests/security-invariants-delegation-actions.test.ts`「APR-08: declared unsupported」「APR-11/13: read-only writes」「APR-07/11: final control rejects」「APR-11/13: ongoing source」；`tests/security-invariants-work-delegations.test.ts`「APR-11/ASC-51/P3b: work delegations converge onto UnifiedPermissionService」；`tests/security-invariants-assistant-pages-permissions.test.ts`「the selected Pages scope survives rounds and restart」「a saved delegation withdrawn while the real Pages write waits」「stopping the original work closes its permission across restart」 | — |

`WorkDelegationStore.actionDecision` 只接可信适配器传入的原 `prepareActionReview` 控制及目标 owner 检查，不是开放动作。准备时复制实际 JSON，生成输入指纹；持久选择来自现有 owner。同一工作重开产生新 epoch，原轮不能补读新 epoch 继续；持续委托的来源也使用实际工作 epoch。动作效果沿公共 `actionEffect`，并同时要求 `operation=query` 才按读取处理，不额外改变原默认合同。

只读模式先拒绝写；明确人审对读取同样有效。目标 owner 检查只绑定已命中的对象委托，不影响原策略、普通读取和交给本人确认的提案；命中后目标失效会拒绝原许可，不能改绑新目标继续。新增用例「APR-08/11: target fences guard」验证这个边界。

第一组用例经实际 ActionService 和 Pages SQLite 事务验证范围与拒绝；委托存储端口用受控内存记录。助理用例在临时 Home 走登记的权限动作、实际 Prologue 待批、可信来源保存和 Pages 写事务，并核对重启后的同一授权、越界待审和写前撤销的全部业务行。模型响应由测试固定。界面体验与本人验收在整批交付时验证。

同一用例文件还核对停止时拒绝迟到的原问题回答、撤销后用当前授权版本重试收口并拒绝旧版本和 Agent 调用、敏感精确参数不进入候选，以及原可撤销策略通过同一个 SDK effect 保存来源后才允许 Todo 写入。重启后读回原策略记录。工作管理的撤销结果区分授权已经失效与原停止回执待核对。

服务连接的 MCP 动作由 `apps/local-host/src/connectors/outbound-mcp.ts` 绑定账号、目标、协议来源和实际工具指纹，单次审批绑定原提案的完整参数。本人单独选择记住工具时，`horizontal/agent-host/src/review-permissions.ts` 按主体、范围、服务、工具和必填参数结构在 UPS 核对，换账号或改变必填参数须重批。原地重登保留授权，派发仍核对本次凭据修订。实际 HTTP 请求与 stdio 写管道在最后同步确认当前性后才计为派出。已派出的业务帧没有可靠结果时，原 SDK effect 进入待核对。回归 `tests/security-invariants-assistant-pages-permissions.test.ts`「Assistant reuses one real connector MCP tool」用两个有独立测试凭据的回环连接，逐项断言换连接、单次批准后改参数、发送前切换修订及撤权后无远端写入。测试另让服务实际写入后断开响应并查原审批回执。

决定 92 ④：分页和参数折叠只改变显示，授权仍按原提案的完整规范 JSON 核对。回归 `tests/security-invariants-assistant-pages-permissions.test.ts`「H4: a person can keep a later scope」核对跨页收窄、越界编号、长参数末尾改动与敏感内容的拒绝；「Assistant reuses one real connector MCP tool」核对长参数的完整预览、单次审批对末尾改动的拒绝与记住工具后重启写入的真实来源；「exact parameters are previewed」核对长文本末尾的敏感内容仍须逐次确认。`tests/security-invariants-run-dispatch.test.ts`「the original command is reused」覆盖长命令参数。`tests/authorization-settings.e2e.test.ts`「H4」用浏览器核对展开全文、逐层翻页及跨页收窄后实际保存的范围。目标名称仍按主人声明的单次读取条数分批核对。
