# 换包时 Work 侧要跟着改的接口变化清单（R 线波 R1，PR #152–#159）

对照基线：Work 现 vendored `@prologue/sdk@0.1.0-rc.4`（上游 `8c80bab3`）→ 上游 R1 叠放链顶。#151（门禁/CI）不改 SDK 公开面。

## A. 换包后必须改，否则编译红或开跑失败
1. `horizontal/agent-host/src/adapters/prologue-inputs.ts:38-44` 读 `receipt.handling` / `receipt.handlingRevisions` → 字段已删（#154），去掉这段投影。
2. Work 的插件注册器实现 `DomainRegistrar.revoke(pluginId)` → 改名 `withdraw(pluginId)`（#155）。
3. 任何传 `config.agent.breaker` / 订阅 `circuit-tripped` 事件或 `RunState "circuit-tripped"` / `TerminalOutcome "tripped"` 的地方 → 改为 `config.agent.repeatNotice`、订阅非终态 `repeat-noticed { kind, count, tool? }`（App 在界面上温和提醒＋一键停止）（#159）。
4. 调 `leavePlan()` 时传的 ticket / `currentPlanFingerprint` / `currentPolicyFingerprint` → 去掉，现为 `leavePlan({ limits? })`（#155）。
5. 用到下列已删导出的地方（已核：Work 非 vendor 代码零使用，列出备查）：
   - #152：`createPluginCatalog`/`PluginCatalog`/`Catalog*`、`Refine*`、`Harness*`/`createHarnessRegistry`/`BUILTIN_HARNESS`、`AcceptanceRule`/`BoundAcceptance`/`verifyAcceptance`/`proposeRepair`、`Claim*`/`createClaimRegistry`、`Intervention*`/`createInterventionStore`、`CollaborationStrategy`/`BUILT_IN_STRATEGIES`/`merge`、`Runtime.harnesses`。
   - #153：`neutralizeFakeMarkers`、`DEFAULT_EXPORT_LIMITS`；`ContextItem(Input).personApproved`。
   - #154：`DEFAULT_INPUT_REMINDERS`、`AppRefResolver`、`InputRemindersConfig`、`InputHandling*`、`InputKind`/`InputImpact`/`InputTarget`/`InputTreatment`；`createRuntime({ appRefs })`、`config.agent.inputReminders`；`SystemToolInput.inputRefs` → `inputsRead`。
   - #155：`LeavePlanTicket`。
   - #159：`createCircuitBreaker`、`DEFAULT_BREAKER_LIMITS`、`BreakerLimits`、`CircuitBreaker`、`Trip`、`TripReason`。
   - **`verifyNodeStorageContents`（Work 在用）本波未删**，R2 的 Host 存储一刀才删，届时再改。
6. 删除的错误码（Work 若按码分支要改）：`DELIVERY_BODY_UNSAFE`、`CONTEXT_INBOUND_HELD`、`CONTEXT_RULE_CONFLICT`（#153）；`AGENT_INPUT_REF_REJECTED`（#154）；`AGENT_LEAVE_PLAN_STALE`（#155）；`CLAIM_NOT_REENTRANT`、`INTERVENTION_*`×3、`COLLABORATION_*`×2、`PLUGIN_CATALOG_INVALID`、`REFINE_*`×2（#152）。

## B. 换包后行为变化，Work 应顺手改（不改也不崩）
1. Work 仍在 toolNames / 角色 / 运行授权名单里写 `"acknowledge-inputs"`：`packages/contracts/src/platform/plugin-agent.ts:26,36`、`plugins/native/coding/src/roles.ts:64,73,83`、`horizontal/agent-host/src/tool-catalog.ts:39`。换包后被宽容滤掉（每跑一条 `tool-names-ignored` 诊断），应删掉。`prologue-inputs.ts:18`、`prologue-stream.ts:725`、`assistant-present.ts:199` 的 `inputs-acknowledged` 分支与 `packages/contracts/src/services/agent-inputs.ts:163-183`、`platform/ui.ts:4,775-776`、`design-system/src/input-receipts-client.ts:137` 及对应词条变成死代码。
2. **模型不再看到输入编号**（#154，统筹定方案 A）：Work 读 `receipt.about` / `input.about`（`prologue-inputs.ts:41,97`、`prologue-recovery.ts:34`）与任务板节点 `report.inputs`（`prologue-plan-steps.ts:396`）。若 Work 要这些关联，需自己把编号交给模型。
3. 审批默认不再 10 分钟过期（#155）：Work 若依赖「10 分钟后自动判拒」要改为自己给有限 TTL 或在 UI 上处理。跑结束 / 取消仍会关闭该跑的待批。同指纹的已批 Effect 不再跨会话复用。
4. `remembered()` 返回的规则可能带新字段 `escalation?`、`grants?`（#158）；Work 若把记住的规则落到 `UnifiedPermissionService`，要一并保存，否则记住的出沙箱/额外授权批准会丢。工具记住改按工具名；命令记住仍按完整 argv 前缀。
5. 真凭据文件读不到、也被策略硬拒（#153/#158）：`.env`/`*.env`/`.env.*`（模板除外）、`.pem`（公开证书名除外）、`.p12`/`.pfx`、`id_rsa`/`id_ed25519`/`id_ecdsa`/`id_dsa`、`.npmrc`、`.netrc`、`.git-credentials`、`.pypirc`、`.pgpass`、`.ssh`、`.aws`。`.env.example` 等模板、公钥、`src/credentials/` 源码现在可读可改。
6. Agent 间消息里的真密钥打码后送达（原来抛 `DELIVERY_BODY_UNSAFE`）（#153）。
7. 数据源：读必须走以只读方式打开的连接（`query_only` 不算）；UPSERT 改为行变更走审批（#153）。
8. 编辑工具 `edit`：查找文本命中多处且未传 `replaceAll: true` 时报错并给行号（原来静默改第一处）（#156）。
9. 未传 `network` 的 Node Host 会读 `https_proxy`/`HTTPS_PROXY`/`http_proxy`/`ALL_PROXY`/`NO_PROXY`/`SSL_CERT_FILE`（#157）；Work `horizontal/agent-host/src/adapters/prologue-node.ts:150-160` 可不再自行拼代理（与 113-6 `BLIND-02` 联动）。
10. 回复开始后、首字节前断线默认自动重发（总共最多 2 次，`RetryPolicy.maxUnansweredAttempts` 可配），用尽后错误带 `retryable: true`，Work UI 可给「重试」按钮；`PrologueError.providerReason` 给出闭集原因（#157）。
11. 子代理 `maxTurns` 被夹到父级上限；模型给子代理的 `maxTurns`/`maxToolCalls` 现在真正生效（原来被静默忽略）（#159）。
12. 重复失败/重复调用不再中止运行，改为给模型一次中立提醒＋发 `repeat-noticed` 事件（#159）。
13. 插件 `disable()`/`uninstall()` 绝不让 SDK 清用户长期授权（#155）。

## C. 新增（可选使用）
`EffectChain.endRun`、`PolicyRule.escalation?/grants?`、`InnerCallScope`、`QueueDeps.retry?`、`ProviderReason`、`ThinkingBudget`、`PrologueError.retryable?/providerReason?`、`NodeNetworkOptions.env?`、`RetryPolicy.maxUnansweredAttempts?`、`ModelNetworkInspect.unanswered?`、`RepeatKind`、`RepeatNoticeLimits`、`MemoryImportReceipt.unreadable`、`StoredEnvelope.contentDigest?`、`AuditKind "tool-names-ignored"`、`CharacterRegistry.freeze`/`prepareHandoff` 的 `knownTools?`、`edit` 的 `replaceAll?`。

## D. 统筹转来的 Work 侧配套（换包 PR 顺手做）
- `horizontal/agent-host/src/adapters/prologue-action-gateway.ts`：去 `FIND_LIMIT = 8` 截断、MCP 工具名 `__v1` 后缀（上游 0 处，纯 Work 侧）。
- `horizontal/agent-host/src/reviews.ts` ~496「等待处理的审查只记前 10 个」（`SUP-09`）。

## E. R2 波 2 追加（#161 / #162 起）
- #162：`createGitSkillFetcher` 新必填 `egress: { loopback?, resolveHost }`（导出 `GitEgress`）；Work 传 Host 同一个回环开关与系统 DNS 解析。注意：本地路径 / `file://` 来源由 git 直接读、不经 Host 路径闸——只传 App 自己选的本地路径，绝不把目录列表、包声明或模型输出里的本地路径转手交进来。
- #162：Skill/Character 去版本（删 `CharacterState`、`publish`、`version` 字段、`assertPinnedSource`→`assertSkillSource`、`MAX_SKILL_BODY_CHARS`→`maxBodyChars?`，7 个错误码删/改名，`SkillReceipt.contentFingerprint` 新增，安装结果 `warnings` 只是信息、不触发任何弹窗）。
- #161：删 `assertShapeUnchanged`、`MCP_SHAPE_DRIFTED`、`shapeFingerprint`；模型多传的入参静默剥掉；`StructuredMode "auto"`、`formatVersion` 可选。
