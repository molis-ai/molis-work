# R 线（113-7 上游 molis-prologue）条目 → 文件 → PR 对照

基线：`origin/main` `9815b5e4`（已含 #150）。逐条明细的权威是本仓库 `docs/slices/slimming-batch-113.md`（下称「合同」），Work 总规范 §5.1 的 12 项 P0 与 113.md `113-7` 行都指向它。本表只做「落到哪个 PR」的对照，不复述条款。

本机检查命令：`pnpm quality`（tsc typecheck → build → public-api / quality-ratchet / check-doc-links → quality-gates.test.mjs → vitest 全部非 live + 本地 live → clean-consumer → cargo fmt/clippy/test）。CI 因账单不跑。

## 波 R1（本会话开工，文件互不重叠，各自从 main 切）

| PR | 兑现条目 | 主要文件 |
|---|---|---|
| R1-gates 测试与门禁瘦身 | D-59、合同 §6.1①②③④、§6.2 live-tree、§6.4（quality-ratchet 去行数锁改增量、quality.mjs 拆分、quality.yml 拆 ubuntu TS ∥ macOS Rust、clean-consumer 吸收 packaged-consumer）| `scripts/*`、`packages/sdk/test/{migration-guards,extension-seams,error-codes,slot-wiring,host-ports,public-surface}.test.ts`、`__snapshots__/public-surface.txt`、4 个 MemoryHost 假 live、11 个 MINIMAX live → `evals/live-provider/`、3 个 OS smoke、`live-tree.test.ts`、`.github/workflows/quality.yml`、根 `package.json` |
| R1-breaker 删 A4 熔断 | D-32 | `agent/core/circuit-breaker.ts`、`loop-{contract,boundary,state}.ts`、`session/core/objective.ts` 引用、`test/circuit-breaker*.test.ts`、导出与快照 |
| R1-deadfiles 零消费者整文件 | PS-12（acceptance 合并进 objective）、PS-14（intervene）、PS-01/02（plugin catalog）、OM-O09（checker-params）、PS-15/16（harness、claim、refine、collaborate，及 goal/heartbeat 从默认装配解绑）、合同 §5.1 #10/#14/#15/#16 与 4 项 P1 | `session/core/intervene.ts`、`plugin/core/catalog.ts`、`orchestration/core/{checker-params,acceptance,harness,claim,refine,collaborate}.ts`、`experimental.ts`/`index.ts` 导出、相关测试 |
| R1-ack 删 acknowledge-inputs | A-01、PS-14（25 个枚举）、OM-C07、合同 §5.1 #1 | `agent/core/input-handling.ts`、`loop-boundary.ts`、`compaction-history.ts`、`loop-tools.ts`、`loop-reply.ts`、`model/core/types.ts`、`session/core/input-receipts.ts`（只删 InputHandling，`InputReceipt`/`projectInputReceipts` Work 在用）、`context/core/reminder.ts`、`tool/core/system.ts` 的 ack 工具 |
| R1-perm-ttl 授权不再自动失效 | PA-1、E-02 的 TTL/结轮/重启取消部分、PA-4 的 TTL 与指纹作废、PA-5、A-09 的 leavePlan TTL、D-49 的「重启不取消已批」 | `effect-policy/core/{chain,pending-effects,pending-state}.ts`、`agent/core/{system-tools-agent,modes}.ts`、`composition/core/{assemble-domains,config}.ts`、`plugin/core/install.ts` |
| R1-rules 同域默认放行根因 | XC-P18、E-05 的 freezeRules/default-deny/inputGlob/standing 先于 escalation | `effect-policy/core/{rules,remembered-rules}.ts` |
| R1-net 出网与推理协议补盲 | BLIND-17、BLIND-19、B-17、D-36（Node 侧）| `host/plugin/{node-network,node-outbound}.ts`、`model/plugin/{openai,anthropic}-compatible.ts` |
| R1-bugs 真 Bug | B-18、B-20、XC-P11、XC-P12、XC-P26 | `workspace/core/mutate-patch.ts`、`orchestration/core/queue.ts`、`kernel/core/*timeout*`、`composition/core/{agent-run-tool-runner,agent-run-recipe,start-agent-run,agent-run-drive,runtime-facades}.ts`、`host/plugin/tauri.ts`、`agent/core/agent-network-boundary.ts` |
| R1-regex 正则误杀 | 病灶 2：PL-01、PL-09、PL-12、PL-14、PL-16、C-02、C-03、W-06、OM-M15、S-04 路径脱敏、D-31 ②③⑤ | `kernel/core/redact.ts`、`delivery/core/envelope.ts`、`artifact/core/artifact.ts`、`app-data/core/collection.ts`、`data-source/core/{statement,mutate}.ts`、`context/core/{screening,pack,provenance,ignore}.ts`、`workspace/core/secrets.ts`、`memory/core/export.ts`、`session/core/export.ts` |

## 波 R2（R1 合入后；依赖 R1 的文件或需用户裁决）

| PR | 兑现条目 | 备注 |
|---|---|---|
| R2-versionless-skill-character | PL-30、PL-31、PS-03、PS-13 角色草稿发布 | `skill/`、`character/` |
| R2-versionless-pack-plugin | D-04、D-48、PL-26/27/28、PS-01/02、kernel identity | `plugin/`、`scenario-pack/`、`kernel/core/identity.ts` |
| R2-tool-registry | T-06、PS-07、PS-10 的 ToolIdempotency、tool 版本与墓碑 | `tool/core/catalog.ts` 等 |
| R2-schema-locks | T-03、HP-02、HP-09、HP-11/D-22、§3.7.2 schemaVersion/formatVersion 拒读、PL-05 | 与 R1-ack 同改 `tool/core/system.ts`，排在其后 |
| R2-taxonomy | PS-05、PS-06、D-47（AgentMode 4→2、EffectKind 5→3、RuleEffect 5→3、ApprovalPolicy、subjectOf）、E-06、T-02 | **待用户裁决 Q1**（见下）|
| R2-rootref | PS-08、OM-C01 | `composition/core/agent-run-admission.ts` 等 |
| R2-subagent-inherit | XC-P01..P10、XC-P19..P21、A-03、OM-C03/04/06/08、OM-O01/06 | composition + orchestration |
| R2-perm-port | PA-2 持久化 RememberedRules（挂 UPS 时只存服务）、PA-3 稳定 rootId、PA-6 check/recordGrant/onRevoked、§4.2.1 | 新增合同，先改 effect-policy README 合同 |
| R2-memory-single-table | PS-11、OM-M01..16、合同 §5.1 #6/7/8/11/17/18/19 | 体量最大（34 文件）|
| R2-host-storage | PS-09、HP-19、HP-22、HP-29、B-22、合同 §5.1 #2..5/#13 | 含 Rust `storage.rs` |
| R2-host-relax | HP-17/18/20/21/23/24/25、B-19、B-21、D-19、D-20、D-28 | Node + Rust |
| R2-rust-contract | HP-26..31、D-53 Tauri 无密码 Ollama、XC-P27 | crates |
| R2-model-relax | HP-01、HP-03..08、D-53 其余、D-50 | `model/` |
| R2-mcp-relax | HP-10、HP-12..16 | `mcp/` |
| R2-module-relax-* | A-02..11、S-01..09、E-01/03/04、T-01/04/05、C-01/04/05、W-01..05/07、OM-C02/05/09..18、OM-O02..17、PL-02..08/10/11/13/15/17..25/32..35、D-46、D-51、D-52、D-62、D-63、D-64 | 按模块分多个 PR |
| R2-errors-exports | PL-03 僵尸错误码、HP-32/HP-33 入口瘦身 | 收尾，随各 PR 删干净后再扫一遍 |
| R2-tests-merge | 合同 §6.3（108→~29 合并、5 个长 sleep） | 纯测试整理 |
| R2-docs | §3.6 28 组文档与 DOC-CLOSURE | 各 PR 同步改自己的 README；最后一刀补齐 |

## 需要统筹 / 用户裁决

- **Q1 EffectKind 口径不一致**：上游合同 PS-06 定 3 态 `safe-read | mutate-local | mutate-external`；Work 总规范 §2.4 `EffectClass` 是 5 态 `read | local_write | exec | external_send | destructive`。Prologue 收成哪一种决定 Work 适配器怎么写。
- **Q2 「改成可确认告警」与 11-29「不新增确认」**：合同 W-06/D-31（写前密钥扫描改可确认告警）、W-02（`.git/hooks`/`.husky` 顶多默认确认）、PL-16（无 WHERE 的 DROP/DELETE 确认提醒）、D-28（缺沙箱知情确认放行）都写了「确认」。按 11-29 裁决本会话默认：只删误杀，不新增任何确认；D-28 的放行与否由消费 App 决定，SDK 只报 `sandbox: "absent"`。
- **业务上限口径**：A-02「todo 放宽至 100 条/1000 字且超长截断」、O-05「maxInputRefs 默认 32」等仍是写死数字，与「SDK 不写死业务上限、不静默截断」相抵；实施时改为 `config` 可配、超限夹紧并记诊断，不新增硬顶。
- **CI**：113.md 写「R 线开工前需要先恢复上游 CI」，现在没恢复；本会话按指示本机跑 `pnpm quality` 代替。R1-gates 会改 `.github/workflows/quality.yml`（上游自己的 CI 属 113-7「CI 瘦身」），PR 描述会单列精确改动等用户看。

## 用户裁决（2026-11-29，本会话弹窗）
- **Q1 → 跟 Work 一样 5 档**：Prologue `EffectKind` 收成 `read | local_write | exec | external_send | destructive`，与 `UnifiedPermissionService.EffectClass` 一一对应；合同 PS-06「5→3」那句随 R2-taxonomy 改写。
- **Q2 → 只删误伤，不加确认**：密钥扫描 / 钩子文件 / 无 WHERE 删除 / 缺沙箱，一律只删误杀规则，真密钥照旧拦；缺沙箱只报 `sandbox: "absent"`，放不放由 App 定。零新增弹窗或告警字段。
- **goals / heartbeats → 本批不动**：Work 后续要用，记给「个人助理优化」批次处理，113-7 不从默认装配摘除。

## 统筹转来的对账补充（2026-11-29，已按代码核过）
1. `B-17`～`B-22` 全归 R 线：B-17（Node）、B-18、B-20 已在 R1；B-19、B-21、B-22 与 B-17 的 Rust 侧在 R2-host-relax / R2-host-storage / R2-rust-contract。
2. `D-18`「7 字段 stat 变砖 / 5–10 步 2PC / 200+ 槽」→ 并入 R2-memory-single-table（对应 OM-M01、OM-M05、OM-M09 与 `memory/core/formation.ts` `maxSlots: 64` 等写死上限改 config）。`FIND_LIMIT = 8` 与 MCP 工具名 `__v1`：上游 `packages/sdk/src` 里 0 处，属于 Work `horizontal/agent-host/src/adapters/prologue-action-gateway.ts`，进「换包时 Work 侧要改」清单。
3. `SUP-09` Work `horizontal/agent-host/src/reviews.ts` ~496「只记前 10 个」→ 换包 PR 顺手去掉；上游同源上限：随 R2 逐模块松绑核查（暂未发现同名常数）。
4. 换包排在 Work P 线「模型与 Coding」组之前 → 最终报告的接口变化清单要完整。
5. 验收证据不分档：上游代码无按证据层级分叉的逻辑（仅 `testing/api/memory-host.ts:127` 注释与 AGENTS.md §7「完成等级」文字）；随 R2-docs 改文字。内部提示词不展示不改写：上游无提示词设置/改写面，无需改代码。

## R1 已开 PR（2026-11-29，均未合并，CI 因账单不跑，全部本机 `pnpm quality` 验证）
- 独立：#151 测试与门禁瘦身（用户已同意整包；其他 PR 不依赖）
- 叠放链（按序以 merge commit 合，上层以下层分支为底）：#152 零消费者整文件 → #153 正则误杀 + 真凭据文件 → #154 删 acknowledge-inputs + 未知工具名宽容 → #155 授权/待批不自动作废 → #156 真 Bug（B-18/B-20/XC-P11/P12/P26）→ #157 出网（BLIND-17/19、B-17、D-36，Node）→ #158 规则求值（XC-P18 部分、E-05）→ #159 熔断改重复提醒 + 子代理轮次夹紧
- 换包清单：`r1-work-swap-checklist.md`

## R1 未覆盖、留给 R2 的（见上方 R2 表）
taxonomy（5 档 EffectKind、AgentMode 2 态、去 default-deny + scope_default）、权限 Port（check/recordGrant/onRevoked、持久化记住、稳定 rootId）、去版本（skill/character/plugin/pack/tool/kernel identity）、Schema 锁（47× additionalProperties、16 关键字、strictFields、MCP input-schema）、ToolRegistry、rootRef、子代理继承 XC-P01..10/19..21、memory 单表、Host 存储统一与离线取证删除、Host / Rust 松绑与合同 1:1（含 Tauri 侧 B-17/BLIND-19/D-36）、model / MCP 松绑、各模块逐项松绑、僵尸错误码与入口瘦身、测试归拢、文档终态。

## 权限 Port 切片待办（2026-11-29 波 2 汇总）
- 记住的规则盖上工具的 effect kinds（packages 评审第 2 条，落点 effect-policy）。
- 执行前被拒（审批拒、Host 复核拒、派发前取消）后，同参数重试仍拿到效应链的「effect is failed」，人改主意无法重新被问：需在 effect-policy 让失败的未派出 effect 可重新过门。
- git 本地路径 / file:// 来源不经 Host 路径闸（C-03 观察点，目前只有 App 代码能给）。

## 零迁移裁决（统筹 2026-11-29，非用户原话）
- host-storage 删除旧 JSON 首次打开导入（Node + Rust 全部）；旧布局目录不认、不读、不删、不改，新库照建；文档一句「0.1.0-rc 之前的本机存储不迁移」。
- 记忆下一刀（PS-11 单表）不写旧行映射；#166 的 cancelled → discarded 读取映射保留。
- （鲁棒性观察点，待后续切片）后台命令「退出即停」挂在 `process.once("exit")` 上，Node 被 SIGTERM 等未处理信号杀掉时不触发，后台子进程会成孤儿。

## 第二波收尾与第三波开工（2026-11-29）
- 第二波全部合入：#170 c8d7b41f、#171 0cbea038、#172 cc8d38c2。
- 权限 Port 接口草案已交统筹转 Work 合同线（r-line-permission-port-draft.md），等形状回来再写代码；待定：覆盖语义放 Work（A）还是 SDK（B，倾向）。
- 不改接口线已派写手（各自工作树、只留本地分支）：r3/host-relax（HP-17/18/20/21/23/24/25、B-19/21、D-19/20/28；SSH_AUTH_SOCK 继续拦）、r3/model-relax（HP-01/03..08、D-50、D-53 模型侧）、r3/mcp-relax（HP-10/12..16、D-22 余项）。
- 「各模块逐项松绑」逐条核对交给只读审计，结果写 r-line-module-relax-audit.md，出准数后再分 PR。

## 统筹对审计的决定（2026-11-29）
- D-51 余项本批做：不改接口线后段单独 1–2 个 PR（① pinnedToolNames + read-resource / grep-resource；② 资源池 80% GC + code-mode 纯数据只读算子）。新读工具过授权根与硬敏感名单（C-03）；GC 只回收可重建的；code-mode 新算子不出网、不写盘、不跑命令；pinnedToolNames 进换包清单 C 节。
- R4-03 删 bounded-script：换包清单 A 节点名「Work 要从工具名单里去掉 bounded-script」（Work tool-catalog.ts 第 91 行在用）。
- R4-13 排在「子代理默认继承」之后，不并入。
- R4-14 修 slots.ts 与 AGENTS §3.7.1 不一致：以代码该是什么为准（host 走 createRuntime({ host })，出 SLOT_NAMES），不迁就代码改文档。
- R4-04、R4-20 两个 L 开工前先发统筹设计要点（并发下副作用链顺序与取消、截断不丢模型需要的信息；流式写中断后盘上状态与回执对齐）。
- 节奏：同时开着的 PR ≤ 4，文件重叠的不同时开。
- R4-05 session、R4-17 hooks 等 Host 写手（B-19 可能碰 session）与权限 Port 写手（可能加审计种类）交付后再派。

## 第三波进度（2026-11-29）
- 已合：#173 权限口①、#174 模型、#175 context。
- 开着：#176 数据（83c4e6a2）、#177 MCP（6d38951d）、#178 权限口②（41f1e2a0）、#179 Host（d2851435）。
- 在写：r5/memory-authorize（OM-M03 授权 8→1 + OM-M01 + OM-M05，不并表）、r5/rootref（PS-08 / OM-C01）。
- 排队：子代理默认继承（等 rootref，文件重叠）、记忆单表 PS-11、R4-01（含 HP-03）等 R4 批、D-51 余项 2 刀、R4-04 / R4-20 先交设计要点。
- 记下待做：run 取消不通知 App 自带 runTool 执行器（ToolAbort）；MCP 读不到环境的 Host 上代理值检查要进 Host 合同；Tauri 去 no_proxy 需钉地址 CONNECT；mcp-discovery-refresh / agent-context.live 负载下偶发超时（待修成等真实就绪）。

## composition 那一刀要带的（统筹 2026-11-29 点名，不要漏）
- 后台钩子失败进审计（#182 已知项）。
- session `takeQueued` 收已撤回输入：start-agent-run 按 Session 实际取到的重组上下文（#181 已知项）。
- 跑的取消通知 App 自带 runTool 执行器（ToolAbort）（#178 已知项）。
- 记忆：本机单用户授权只做成显式导出 / 默认件包里的一项，App 显式启用才有；没配仍 unavailable（统筹意见，r5/memory-authorize 要按此改）。
- 已合：#180 rootRef、#181 session、#182 hooks；main a4bbee22。

## 随下一刀带上（统筹 2026-11-29，#188 评审）
- 记忆 disable 原因改为可选（不填就不存原因）；expectedVersion / operationId 保持必填。
- memory-single-table.md B.2 与 #188 正文措辞改准：「提交之后没有取消 / 撤权 / 权限检查」，不说「没有会报错的步骤」（assertRestorable、held.has 仍可能抛 STORAGE_CONFLICT）。
- 最后一个改 Work 接口的 PR = 错误码 / 导出清扫；开时标题与正文明确标注，并附确认与合入时主干提交。
- Host PR-A / PR-C 已派（Work 零代码改动）；PR-B 等 PR-A 合后。
- 路由给后续刀：R4-02 —— `agent.maxTurns` 默认改 20（AGENTS §3.7.3）、`invoke.ts`「三十秒」旧注释；R4-09 —— MCP 工具登记读 `config.tool.maxTimeoutMs`（runtime-mcp.ts:275）；R4-01 —— after-write-check 超上限夹紧（已转写手）。

## #189 之后的小 PR（统筹 2026-11-29 定，#189 合入后由 PR-C 写手做）
- `decode_secret` 只认本格式 `<版本> <标签 JSON>\n<密钥>`：删掉裸密钥、`<版本>\n<密钥>` 两种旧形状和「头不像本格式就整段当裸密钥」的回落，一律读失败；`a_version_only_header_reads_as_unlabelled...` 改为断言读失败。
- 钥匙串测试改用测试专用服务名（不与 `prologue.credential` 共用），加 Drop 守卫保证 panic 也清掉自己建的条目。不代删用户本机已有的那条孤儿条目。

## 换包说明待补（随下一个 PR 带，tool-timeouts.md）
- Work 现配 `tool.maxTimeoutMs: 300_000`：换包后跑命令、抓网页这一档单次上限从 30 秒变约 5 分钟（B 节补一句；不写 Work 私有仓库的文件路径，公开仓库只说「Work 的工具目录」）。

## 换包说明待补（随下一个 PR 带，runtime-function.md A 节，醒目）
- 「回调用抛错表示结果未知的 App，必须改成抛 `_RECONCILE_REQUIRED` 结尾的 Prologue 错误（清扫刀后改用具名出口），否则键会被放开、同键再来会重跑」；点名 Work 用 `runtime.idempotent` 包子任务输入命令那一处（命令名 `molis.subagent.command`；公开仓库不写 Work 私有文件路径）。

## 错误码 / 导出清扫那一刀要带
- 导出一个具名出口专门造「结果未知、留着这把键」的错误；runIdempotent 认它，后缀匹配只留给 SDK 自己的码。换包说明同步改 A 节那句。

## R4-01 追加（统筹 2026-11-30 定，#193 合入后做，必须早于清扫刀）
- `startAgentRun` / 会话跑 / 探测入口 `credentialRef` 改可选：不给时 `authScheme` 必须 `none`，只到 App 放行的回环或点名局域网主机，别处准备时拒、零出网。测试含真实 Node Host「非回环不带钥匙的 Agent 跑准备时被拒、零出网」。

## #194 之后的后续（统筹 2026-11-30 定）
1. 行为类尾巴：开跑门（`unknownBelow` 非空 → startAgentRun 报 EFFECT_RECONCILE_REQUIRED）与树停写重复且更重。核它是否还有树停写没覆盖的保护；没有就改为「照常开跑、写停着、读和回答照常」，单 agent 自己的未知写同理；带测试。若有独立作用，报统筹是哪条路。
2. 清扫刀带：`known-not-happened` 的 `why` 改可选（与 person-confirmed-happened 一致）。
3. 行为类一刀（本批收尾前）：模型的 `session-archive` / `session-fork` 过与寄信同一道作用域关（同树或同图），C-11；不改形状。

## 文档收尾那一刀要带（#198 评审低项）
- `tool/core/system.ts` session-create 工具说明「Create a sibling session」→ 说明它在当前会话树外、模型之后不能寄信 / 归档 / 分叉它。
- behaviour-tail.md D：停写期间仍能经 hand-off / session-send 请任务图上树外的同伴代做（方案 A 范围）；App `onQueuedWork` 原来靠开跑被拒把排队项记成 reconcile-required，现在一跑完成、写没做。
- hand-off drop 在内置循环不过滤历史（R4-01 遗留）。

## 行为类小 PR：模型建 / 分叉的会话算进创建者那棵树（统筹 2026-11-30 定 A，排在清扫刀之后，#198 合入后开写）
- 只顺着「模型经系统工具 session-create / session-fork 建出」这一种链接走；App 直接建的会话照旧独立根（测试：App 建的够不着、不被别人停写连带）。
- 链接与子代理派出记录同处落盘，重启后在；零迁移：无链接的旧会话就是独立根。
- subagentTreeRoot / 同树判断顺着它走；树停写、作用域关、开跑用同一判断。
- 测试：模型建的会话可寄信 / 归档；创建者树停写时它的写也停；App 建的够不着；重启后链接在。
- 换包说明 B：模型建出的会话里有结果不明的写时创建者那棵树一起停写；核销入口与 effect-unknown.rootSession 指向谁写清。
- session-create 工具说明随这个 PR 改准（不留到文档收尾）。

## 文档收尾那一刀还要带（#199 跟进，统筹 2026-11-30）
- errors-exports.md A2 补两句（通用写法，不提下游名字）：
  1. 没有等价替代的一种用法：App 在 Runtime 没起来时，对刚还原的存储目录离线核对并补删。现做法：先起 Runtime，再按原来的 PurgePreview 调 runtime.sessions.purge、按同一 operationId 调 memory.purge；App 自己留着这些决定。
  2. 起 Runtime 之前不能再对存储目录只读检视；依赖这一点的 App 要把检视挪到起 Runtime 之后。

## 里程碑（2026-11-30）
- 最后一个改 Work 接口的 PR：#199，合入提交 909b992a4aa187c72e627e6abfe99fee28ca762b。此后各刀不改 Work 接口。
- 待办：在换包说明总表（slimming-batch-113-work-swap.md 头部）或 not-done.md 记上这个提交号——随下一个开出的 PR 带（模型建会话那刀或文档收尾）。
- 换包用哪个提交、何时换：统筹问用户，定了再说；之前 Work 不动 vendor。

## 文档收尾那一刀还要带（#200 评审低项）
- model-session-tree.md B4/D：App 清除持有未知写的模型建会话（或其创建者）会解开链接、创建者那棵树不再停写（效果仍在 readRecovery）；子代理回报的 reconcileRequired 只数派出的会话、不数它的模型建的会话（停写仍整棵树生效）。

## 下一批接口变更候选（#199 之后攒着，不在本批做）
- `GUARDRAIL_FAILED` 已不再抛出（R4-02 护栏超时改跳过）→ 删码。
- 轮次用尽的错误码由 `TOOL_FAILED` 改 `AGENT_BUDGET_EXCEEDED`（语义更准）。
- AGENTS.md §3.7.1 写护栏「支持 warn-and-continue」，实际做的是「单条超时跳过、不加告警字段」——措辞要对齐（AGENTS.md 改动请统筹 / 用户定）。

## 文档收尾那一刀还要带（#200 统筹小项）
- session-tree record：先进本进程再落盘，落盘失败时进程内边仍留、会话已建出。核一下撤边 vs 连新会话一起收掉哪个更干净；改或在注释里写明为何留（保守：进程内仍算同树，重启后成独立根）。

## 统筹认可排程（2026-11-30）
- 文档收尾合入 = 上游全部做完。R4-04 / R4-20 先各发一页设计说明：前后行为差、哪条底线测试守着、出问题怎样看得出来。每刀开 PR 照旧发编号、头、基于哪个 main、是否动 Rust。
- 下一批接口候选：护栏跳过 / 出错放行要有专门信号（新 AuditKind 或事件）。R4-02 里护栏超时改为随 guardrailOnError（默认 trip）；R4-09 若把 guardrailOnError 默认改成放行，要先有这个信号，否则护栏失效无痕——R4-09 开写前与统筹确认。

## R4-09 口径（统筹 2026-11-30）
- 不改 guardrailOnError 默认（保持 trip），这一条跳过；记进 not-done.md：等下一批接口变更有「护栏被跳过」的专门信号再议。
## 文档收尾 / 或下个 PR 要带
- agent-loop-defaults.md B 写清：maxTurns 默认 8 → 20、单条护栏默认超时 5 → 30 秒，App 自己传了值不受影响，没传的跟着变。

## 待办：重启本会话（R 线主会话）
用户选择「等写手都交回后再重启」，让 .claude/settings.json 的 autoCompactWindow=500000 生效。所有后台写手（R4-08/06/16/18/12b/04/20）交回、且没有在跑的后台任务时，提醒用户停掉并恢复本会话。

- 2026-11-30：#201（R4-02）已合入，main = b483d6369（未动 Rust）。已通知 7 个写手合这个提交。

### R4-06 交回（头 cfbc15337，基于 b483d6369）
- 双重失败（动作失败且落盘两次都失败）抛的码从存储错改为动作自己的码：我判为 E-03 本身的行为修正（码集合不变、换包说明 B7 已写明），PR 里单独向统筹点出，由统筹否决。
- 遗留给 R4-09：`QUESTIONNAIRE_LIMITS` 可配（要 `config.tool`，在 composition/core/config.ts）。
- 遗留（后续刀或文档收尾记 not-done）：`ask-user` 工具入参解析仍拒认不得的字段名 / 非选择题 `options` / 形状错字段（agent 侧解析，R4-03 的文件）——按 §3.5.1 宜改为宽容丢弃。
- 合并顺序：R4-06 动了 workspace/core/mutate-command.ts 1 行（R4-08 的文件），R4-08 先开 PR、合入后 R4-06 再合 main。

### R4-18 交回（头 f64759784，基于 b483d6369）
- 遗留：模型 `surface-observe` 命中 ask 仍拒——要在 tool/core/invoke.ts 只读路径给 owner 处理的读带 gate（awaitApproval + 截止暂停），并给 surface-observe `subjectOf: namedByOwner`。invoke.ts 是 R4-04 的文件，等 R4-04 合入后作为尾巴（并入 R4-09 或单独小刀）。
- 保留不改：`assess()` 抖动升级为 destructive（README 不可配规则，宁严，偏安全；记 not-done）。
- 给 R4-09：观察新鲜期 `observationTtlMs` 现在在 `surfaces.limits`，合同写的是 `config.ui-control`——R4-09 动 config.ts 时决定是否挪。
- not-done：JPEG/WebP 截图不缩（无解码器；可选 App 缩图器以后再说）。

### R4-12b 交回（头 fa4db58cf，基于 b483d6369）
- 决定：`MAX_BOARD_INPUT_REFS` 默认保持 8（已可经 `config.orchestration.board.maxInputRefs` 调大；改导出常量的字面值会动快照与消费者夹具，不值）。认领交接说明留空（文案归 App）。
- not-done：默认 `onFailure`（要改 NodeProposal 或 tool/core/system.ts 模型工具 schema + agent/core/system-tools-collaboration.ts failurePolicy，归后续刀）；`config.orchestration.schedule` 不加（driveBoard 不由 Runtime 跑，会是死配置）。
- 冲突预警：subagent-placement.ts ~116 行与 R4-11 / OM-O07 同区。

### R4-16 交回（头 8db93c081，基于 b483d6369）
- 下一个接口窗口候选：删 `SOURCE_LIMIT_EXCEEDED`（已不再抛，为不动 Work 类型暂留，注释已说明）。
- 不做（维持）：空抽取结果（会退役 SOURCE_EXTRACT_EMPTY）；original/derived 复用（C-11 邻近）；publish() 逐项结果（要新返回形状）。
- 给 R4-09：`config.source` 从未传给 `createSourceRegistry`（composition 装配 bug）；`ingestSourceFrom` 每个文件一整块，超 4000 字的文件被隔离不可检索——R4-09 修装配时一并处理（与 R4-08 的 ingest 超整读上限跳过相邻）。
- 待评审确认：`ResourceDeclaration.byteLength` 必填→可选，若出现在返回值里需改为只放宽入参。

## 复工（统筹 2026-11-30，用户新指示）：已在写的 7 刀做到合入，不开新刀
- 统筹裁：R4-08 L2 用开发期诊断；查 command_path 偶发超时是否用例时序问题，是就修用例。R4-06 ①② 同意（②须不进核销、不停树、有测试）。R4-04 夹紧诊断单独起名，除非诊断种类是 App 穷举的封闭集合；intoWaves/lockOn 与两码留待下一窗口。R4-20 分说同意；断口必须有诊断；单目标最坏 < 360 s 写进换包说明；Tauri 未跑如实写。R4-12b H1 测试 + M1 修完才开 PR。R4-18 文档与 PUT 测试补完。R4-16 补查并修两低项。
- 顺序：R4-08 先于 R4-06；R4-04、R4-20 评审过后再开；同时开 PR ≤ 4。全部合入或卡住后回统筹最终状态、更新 r-line-113-7-handoff.md，然后停手。
- 已开：#203 R4-16（521cf197d）、#204 R4-04（bb88ba3ac）、#205 R4-18（fc92bcf73），都基于 b483d6369。统筹：#203 先合；之后 #204 合新 main（merge）重跑快照与全量再发新头。同改快照 / not-done.md / error-codes.ts 的 PR 一律「先合一个、另一个合新 main 再发头」。
- #203（R4-16）合入，main = b342685b3。#206 开（853abd187），统筹评审通过、squash。顺序 #204 → #205 → #206，各自合新 main 再发头。#202（别线 not-done 同步）等 7 刀合完再处理。
- #204（R4-04）合入，main = 8b156fdb4。#205 合新 main 中；#206 等 #205 合入后同步。surface-observe 接「问」本轮不做（统筹定，留 not-done 交接）。not-done.md R4-16 节缺换行由后面一刀顺手补。
- #205（R4-18）合入，main = b6309beb2。#206 合新 main 中。
- R4-08 正则判据第三轮仍 3 高（死循环挂死、多处比 main 松）→ 按 §6.6 停止补丁：撤回本刀对检索正则判据的全部改写、恢复 main 旧判据；W-07 正则放宽记 not-done，根本解法 worker + 掐时另起一刀。存储守卫保留。
- #206 新头 1d872fbea 统筹核过、等 CI。#202 是用户账号名下合入（非统筹）；以后 main 上出现非你我合的提交照样同步并告知统筹。R4-08 撤回正则改写获同意：PR 写明「判据与 main 逐字一致」+ 对比命令，回归测试覆盖评审全部形状；worker 掐时本轮不做、留 not-done。
- #206（R4-12b）合入，main = 558166935。#207（R4-08，动 Rust）合新 main 中；之后 R4-06。R4-20 修正轮短评审 2 中（慢读者误报断口、并块持续失败无记录且平方重写）在修。
- #207（R4-08）合入（rust 过），main = f040fbf83。R4-06 合新 main 中，过了开 PR；R4-20 评审过了开。已合 5/7：R4-16 #203、R4-04 #204、R4-18 #205、R4-12b #206、R4-08 #207。
- #208（R4-06，14b968ad3）开，统筹评审通过等 CI。
## 文档收尾要带（统筹 2026-11-30，#208）
- 换包总表给 Work 加注意事项：App 登记为读的工具若内部可能做写且结果会不明（抛 outcomeUnknown / EFFECT_RECONCILE_REQUIRED），必须登记成非读，否则 Agent 循环与 invokeAll 把它当普通失败、模型可能重试。
- #208（R4-06）合入，main = 581143a32。已合 6/7，只剩 R4-20（窄评审中）。
- #209（R4-20）合入，main = ef8bb138e。7 刀全部合入，交接收尾完成。
