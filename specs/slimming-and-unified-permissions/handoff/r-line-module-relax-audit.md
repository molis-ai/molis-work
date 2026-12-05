# 113-7「各模块逐项松绑」逐条核对（只读审计，2026-11-29）

- 基线：`origin/main` `cc8d38c2`（已含 #151–#172）。
- 范围：A-01..11、S-01..09、E-01..06、T-01..06、C-01..05、W-01..07、OM-C01..18、OM-O01..17、PL-01..35、D-46/51/52/62/63/64，共 120 项。
- 依据：合同 `docs/slices/slimming-batch-113.md` 各条原文 + 现 main 源码。路径都相对 `packages/sdk/src/`。
- §1.3 裁决优先：效应 5 档；「改成可确认告警」只删误杀、不加确认或告警字段；goals / heartbeats 本批不动；跑飞 / 费用 / 路径越界检查保留；五条硬底线不动。

结论五类：
- **DONE**：main 上已成立。
- **PARTIAL**：做了一部分，写明还剩什么。
- **TODO**：还要做，写明改哪里。
- **OWNED-ELSEWHERE**：归别的切片（子代理继承、权限 Port、rootRef、记忆、Host、Rust、模型、MCP、错误码 / 导出）。
- **DROP**：和 §1.3 裁决冲突、会加确认 / 检查、或削弱硬底线。

---

## 1. agent（11 项）

| 编号 | 结论 | 证据（现 main） | 剩下要做 / 理由 | 去哪个 PR |
|---|---|---|---|---|
| A-01 | DONE | #154；`agent/core/input-handling.ts` 已删，源码无 `acknowledge-inputs` | — | — |
| A-02 | TODO | `agent/core/todo.ts:35` `MAX_TODO_ITEMS = 20`、`:37` `MAX_TODO_CHARS = 200`、`:39` id 正则、`:50-51` 终态不能重开、`:100-103` 只许一条进行中 | 上限进配置、超长截断；允许多条进行中、允许重开；id 收任意非空串 | R4-01 |
| A-03 | OWNED-ELSEWHERE | `system-tools-collaboration.ts:87` 仍报 `TASKBOARD_NOT_BOUND`；`:43` `onFailure` 必填；`subagent-workspaces.ts:18` id 只收 ASCII | 主体是 XC-P01/02/03（子代理继承）。`onFailure` 默认值、Unicode 工作区 id 两个小尾巴随子代理继承切片一起做（同文件） | 子代理继承 |
| A-04 | PARTIAL | 未装工具名已求交（#154，`start-input.ts:572-574`）；`:518-531` `idempotencyKey` 仍必填且限 ASCII 正则；`:83-85` `mount` 不挂就看不见 sources/artifacts；`:544` 默认模式 `read-only` | 剩：`idempotencyKey` 可选（自动生成、任意非空串内部哈希）；默认露出已启用会话的 sources/artifacts（XC-P15）；可写姿态默认 `build`。记忆那几项（`taskText`、无角色默认读）归记忆切片 | R4-01 |
| A-05 | TODO | `agent/core/agent-permissions.ts:19-21` 只收 `[]` / `["."]` | 收根内任意规范化相对子目录（`..`、绝对路径照旧拒）。同文件 OM-C06 归子代理继承，排序要协调 | R4-01 |
| A-06 | TODO | `agent-materials.ts:107-110` 超 `MAX_UNTRUSTED_CHARS`（`context/core/provenance.ts:61` = 20_000）整份拒 | 改受 `config.resource.publish.maxBytes` 与窗口约束；`assertRequiredTextMaterialsPacked` 只核来源与引用 | R4-02 |
| A-07 | DROP | `budget.ts:186-188` 有费用上限且出现未知费用即停 | 合同要加 `onUnknownCost: "warn"` 且默认不停，等于放松费用检查、又加一个告警档。违反「费用检查保留」「不加告警字段」 | — |
| A-08 | TODO | `loop-model-call.ts:47` `MAX_OVERFLOW_COMPACTIONS = 2`、`:110` 压缩失败只在显式 `true` 时继续；`loop-reply.ts:13-14` `MAX_RESAMPLES` / `MAX_CONTINUATIONS` 写死；`:49-50` `toolNameRepaired` 一跑只修一次 | `continueWhenCompactionFails` 默认 `true`；三个次数进配置；工具名修复改「连续失败计数、成功清零」；轮次耗尽报清楚的预算终态。默认模型超时 60s→180s（`loop-model-call.ts:418`）归模型切片 D-50 | R4-02 |
| A-09 | PARTIAL | `leavePlan` TTL 已删（#155）；`compileSafeMatchPattern`（`system-tools-workspace.ts:77-90`）现在已不误杀 `(foo|bar)+?` / `.*build.*done`；`:250-258` 命令回执落盘失败仍抛 `EFFECT_RECONCILE_REQUIRED`；`bounded-script` 死桩仍在（`tool/core/system.ts:23,331`、`system-tools-agent.ts:443`） | 剩：回执落盘失败改为记一笔、不锁对账（结果已在手上，不是真未知）；整删 `bounded-script` | R4-03 |
| A-10 | PARTIAL | 单版本 Skill 裸 id 已成立（#162）；`system-tools-outward.ts:48` 只收 https；`system-tools-surface.ts:30-40` 上限写死；`skill-tools.ts:54` `find-skills` 要每个词都命中；`after-write-check.ts:87-88` 多余键整次拒 | 剩：http 交给 Host 出网策略（SSRF 闸在 Host 照旧）；surface 上限进配置；`find-skills` 打分排序；写后检查忽略多余键。XC-P19 归子代理继承。「允许带路径的可执行文件」DROP：Host 本来就不跑带路径的程序（`after-write-check.ts:92-96`） | R4-01 |
| A-11 | TODO | `agent-context.ts:94-95` 非 system 带 `zone` 抛错；`control.ts:333-337` `resume` 对 running 抛错；`:357-360` 超上限睡眠抛错；`:482-490` 撤回只抛错；`guardrail.ts:38` 护栏超时 5s | `zone` 运行期忽略；`resume` / 同角色 `handoff` 幂等；`sleep` 夹紧；撤回返回结构化结果；护栏超时默认放宽可配。「debug 模式加 pnpm/vitest/tsc」DROP：debug 模式 #168 已退役，且这些命令会执行代码，不能进只读名单。动态记忆展开归记忆切片 | R4-01（control/handoff）、R4-02（zone/guardrail） |

## 2. session（9 项）

| 编号 | 结论 | 证据 | 剩下要做 / 理由 | 去哪个 PR |
|---|---|---|---|---|
| S-01 | TODO | `session/core/opening.ts:34-47` 前后两次匹配不一致就 `SESSION_HISTORY_UNAVAILABLE` | 按事件账自然顺序归属；`readOpening` 不可用回退已落盘账本 | R4-05 |
| S-02 | TODO | `session.ts:776,816` 读对话、导出前 `assertActive()`，归档会话读不了；`run-journal.ts:250-254` 一条坏记录整次 `STORAGE_UNAVAILABLE` | 归档会话可读可导出；`listUnfinishedRuns` 单条坏记录跳过并记一笔 | R4-05（归档读）、R4-10（坏记录） |
| S-03 | TODO | `collect-run.ts:30-33,43-45` 超缓冲就 `run.cancel()` | 超限只停订阅、返回 `{ text, truncated: true }`，不杀 Run | R4-05 |
| S-04 | PARTIAL | 路径脱敏已收窄（#153）；`formatVersion` 已宽容（#161）；`export.ts:232-235` 摘要对不上仍拒导入 | 去掉非密码学摘要的硬拒（键顺序一变就拒） | R4-05 |
| S-05 | TODO | `entries.ts:88-95` `undefined` 属性报错；`metadata.ts:28-32,60-116` 标题 / 标签超长直接抛 | `undefined` 照 `JSON.stringify` 忽略；条目 FIFO 淘汰；标题去换行截断；标签放开 Unicode | R4-05 |
| S-06 | TODO | `fork.ts:103-111,206-209` 摘要超长：生成的整段丢掉，调用方给的直接抛；回退没有 `scope` / `force` | 先合并 `text-delta`，超长截断；回退加 `scope`（只对话 / 对话加文件）。`force` 绕过 `CHECKPOINT_STALE` 要谨慎，只作显式可选 | R4-05 |
| S-07 | TODO | `objective.ts:56-57` 500 字 / 8 条件写死；`:142-143` argv 只整条相等 | 两个上限进配置；命令验收支持前缀匹配。停滞轮数上限保留（防跑飞），本来就可配 | R4-05 |
| S-08 | TODO | `input-queue.ts:225-229` 一条坏行整份 `STORAGE_RECONCILE_REQUIRED`；`purge.ts` 无 `deleteIfEmpty`；`recovery-inspection.ts:91` 整页变化就 `STORAGE_CONFLICT` | 坏行隔离；`takeQueued` 容忍已撤回；空会话一步删；只核目标记录 | R4-05 |
| S-09 | TODO | `run.ts:106` 非 system `zone` 抛错 | 运行期忽略。默认超时 60s（`run.ts:550`）归模型切片 D-50 | R4-20（同文件） |

## 3. effect-policy（6 项）

| 编号 | 结论 | 证据 | 剩下要做 / 理由 | 去哪个 PR |
|---|---|---|---|---|
| E-01 | TODO | `questionnaire.ts:178` 题号只收 `^[a-z][a-z0-9_]{0,31}$`；`:180` datetime 必须带时区；`:327` `allowOther` 默认关 | 放开安全非空 id（camelCase / kebab-case）；忽略跨题型无关键与坏默认；可选题缺省 `null`；`allowOther` 默认开；收本地 `datetime-local` | R4-06 |
| E-02 | DONE | #155：审批不再过期；`releaseRun` 只扔「仅这一轮」的规则（`effect-policy/README.md:64`）；重启不取消已批 | 「持久化 RememberedRules」归权限 Port | — |
| E-03 | TODO | `dispatch.ts:7` `DISPATCH_TTL_MS = 60_000` 写死；`:143-151` 已完成但落盘失败记 `reconcile-required` | 租约随操作 `timeoutMs` 加缓冲；结果已明确时落盘失败改重试 / 记一笔。慢工具超 TTL 后 Host 拒收口（HP-20）归 Host 切片 | R4-06 |
| E-04 | TODO | `chain.ts:588-589,621-626` 一条坏待批记录变全局毒丸；`composition/core/agent-run-admission.ts:126`、`runtime-lifecycle.ts:171-194` 有一条坏记录就整机拒跑 | 坏记录隔离跳过、记审计；缺预览按需重建 | R4-10 |
| E-05 | DONE | #158 / #168：通配允许规则可用、`default-deny` 删、`RuleEffect` 3 态 + `floor` / `standing`、`ApprovalPolicy`、按工具名记住、`dd` 收窄、origin 归一。`EffectKind` 按裁决为 5 档 | — | — |
| E-06 | PARTIAL | `subjectOf?(args)` 已取代 `gate` / `ownedTools` / `asksUser`（#168）；`pending-state.ts:288-305` 归属编号超 256 字仍 `EFFECT_ORIGIN_INVALID` | 超长安全截断，不挡工具 | R4-06 |

## 4. tool（6 项）

| 编号 | 结论 | 证据 | 剩下要做 / 理由 | 去哪个 PR |
|---|---|---|---|---|
| T-01 | TODO | `tool/core/system.ts:1507` 所有系统工具同一个 `timeoutMs: 30_000`；`catalog.ts:175-178,210-213` 超上限拒登记 | 按类别分档，`run-command` / `await-*` / `generate-image` / `transcribe` 跟 `config.tool.maxTimeoutMs`；超上限夹紧 + 开发诊断。`DEFAULT_TOOL_LIMITS.maxTimeoutMs` 60s→180s 归模型切片 D-50（同文件，要协调） | R4-03 |
| T-02 | DONE | #168 按真实副作用定级、编排壳归 `read`；#156 修了 `runScript` / `runRecipeStep` 漏传 `onAwaiting`。`code-mode.ts:154-168` / `recipe.ts:84-97` 的预检是「本跑够不够得着」，不是第二道审批，保留 | — | — |
| T-03 | DONE | #161：`additionalProperties: false` 剥离、未知键剥掉不报错 | — | — |
| T-04 | TODO | `invoke.ts:830-834` 超 `maxParallel` 报 `TOOL_PARALLEL_LIMIT`；`:854-866` 一个失败后面几波都不发 | 真并发池分批跑完；单条失败只回错误观察 | R4-04 |
| T-05 | TODO | `invoke.ts:31-46` 窗口图只收 PNG、4MB 硬拒；`code-mode.ts:339-349` 结果超长整次抛 | 观察头 + 尾截断、UTF-8 对齐；窗口图收 PNG/JPEG/WebP、超限降级；脚本结果截断正文、保留完整 `calls` | R4-04 |
| T-06 | DONE | #167：2 态目录、无版本、无墓碑、`idempotent?: boolean`、`find-tools` 打分 | — | — |

## 5. context（5 项）

| 编号 | 结论 | 证据 | 剩下要做 / 理由 | 去哪个 PR |
|---|---|---|---|---|
| C-01 | TODO | `compaction.ts:152-162` 摘要不含全部系统工具名就拒；`:271-306` 摘录一条不对整批拒；`:346-363` 出处丢相对路径和中文 | 删工具名扫描；摘录宽松归一、单条跳过；出处保留相对路径与中文 | R4-07 |
| C-02 | DONE | #153：`pack.ts` 不再拦受信任指令；`ignore.ts:30-46` 只收真凭据，模板 / 公钥 / `src/credentials/` 放行（`.npmrc` 按带凭据处理是 #153 的有意选择） | — | — |
| C-03 | PARTIAL | `neutralizeFakeMarkers` 已删（#153）；`provenance.ts:61` 数据上限仍写死 20_000；`:160-161` 未知 `zone` 抛错 | 数据上限按窗口算、进 `config.context`；未知 `zone` 忽略 | R4-07 |
| C-04 | PARTIAL | 指令上限已可配（`config.context.maxInstructionChars`）；`nested-rules.ts:87-91` 坏 glob 直接炸；`instructions.ts:76-78` 按文件名比；默认 20K | 坏 glob 单条跳过；按相对路径后缀比；默认上限放宽。「用户亲选目录默认可信」归权限 Port（目录信任档） | R4-07 |
| C-05 | TODO | `conversation.ts:137-150` 续聊每条插入长段英文说明；`memory-projection.ts:205-206` 预算为 0 / 不够就抛 | 删样板说明（只留短事实）；预算不足时省略记忆投影不抛。记忆投影同文件可能被记忆切片碰，排序要协调 | R4-07 |

## 6. workspace（7 项）

| 编号 | 结论 | 证据 | 剩下要做 / 理由 | 去哪个 PR |
|---|---|---|---|---|
| W-01 | TODO | `root.ts:642-645` 点名读也过忽略规则；默认忽略里有 `dist` / `build` / `coverage` / `node_modules`（`composition/core/config.ts:313-323`） | 忽略规则只管 list/search 默认过滤（加 `includeIgnored`）；点名读只拦真私钥 / 真 `.env` | R4-08 |
| W-02 | TODO | `root.ts:76` `READ_ONLY_METADATA` 含 `.prologue` / `.claude` / `.husky` / `node_modules` | 去掉这四个。`.git` 整个保留（含 hooks）：按裁决不加确认，也不放开 hooks | R4-08 |
| W-03 | TODO | `root.ts:713-716` 行窗超 2000 行抛错；整份读走 Host 64KB 上限 | 行窗夹紧并标 `truncated`；整份读超限回前段 + `[truncated, totalLines=…]`。Host 读上限本身（HP-18）归 Host 切片 | R4-08 |
| W-04 | TODO | `mutate-patch.ts:58-59` 无变化补丁报 `PATCH_APPLY_FAILED`；`:124-136` 每次写都先发审查快照 | 无变化返回幂等成功；只在要问人时才生成完整快照；大文件检查点按摘要回退 | R4-08 |
| W-05 | PARTIAL | 命令归 `exec`、交互进程一次批准沿用（#168）；`mutate-command.ts:24` 默认 30s；`:116-121` `escalate` 与 `grants` 互斥拒跑 | 默认超时进配置并放宽；`escalate` 吸收 `grants` | R4-08 |
| W-06 | DONE | #153：`secrets.ts:25-33` 不再拦 `sk_test_` / 泛 `sk-`，真钥匙照拦。按裁决不改成可确认告警 | — | — |
| W-07 | TODO | `root.ts:753-760` 搜索上限写死；`:779` `assertPatternIsSafe` 误判 `(?:https?:…)+`；`root.ts:60` `unusedRoots`；`context/core/ignore.ts:202-205` 忽略文件一行非法整份失败 | 上限进配置；只拦真嵌套量词；`authorize` / `adopt` 收 `trusted?`；忽略文件坏行跳过；删 `unusedRoots`（ReDoS 防护本身保留，属 L5） | R4-08 |

## 7. composition（18 项）

| 编号 | 结论 | 证据 | 剩下要做 / 理由 | 去哪个 PR |
|---|---|---|---|---|
| OM-C01 | OWNED-ELSEWHERE | rootRef 切片（PS-08） | — | rootRef |
| OM-C02 | TODO | `agent-run-drive.ts:521-523` 自定义 `agent-loop` + 记忆直接拒 | 删这条硬拦 | R4-13 |
| OM-C03 | OWNED-ELSEWHERE | 子代理继承（XC-P01/02/04/05/07/08） | — | 子代理继承 |
| OM-C04 | OWNED-ELSEWHERE | 子代理继承（XC-P06） | — | 子代理继承 |
| OM-C05 | PARTIAL | `autoSelectable` / `SKILL_PERMISSION_ESCALATION` 已删（#162）；`surfaces.ts:464` `configuredCredentials: []` 写死，要凭据的技能永远 `SKILL_CREDENTIAL_MISSING`；`config.ts:338` `maxSummaryChars: 200`；`surfaces.ts:497-499` 配方 + fork 拒 | 从 Host 读真实已配凭据名；摘要默认放宽；配方 + fork 降级成内联 | R4-09 |
| OM-C06 | OWNED-ELSEWHERE | `grants.toolNames` 求交已做（#154）；其余（XC-P04）归子代理继承 | — | 子代理继承 |
| OM-C07 | DONE | #154 随 A-01 裁掉 | — | — |
| OM-C08 | OWNED-ELSEWHERE | 子代理继承（XC-P12 余项）；#156 已修技能看不见工具 | — | 子代理继承 |
| OM-C09 | TODO | `agent-run-tool-runner.ts:296-314` 每次都重放整条子会话；`:312` 越界抛错 | 直读已缓存最终报告；越界回 `{ content: "", done: true }` | R4-13 |
| OM-C10 | TODO | `assemble-tooling.ts:132` 首调不许分页；`:130,134` 快照变就报错；`runtime-mcp.ts:240` 读 prompt 前重列；`:275` 超时用 `DEFAULT_TOOL_LIMITS` 不读配置 | 首调可分页、只目标 URI 消失才报错；复用快照；读 `config.tool.maxTimeoutMs` | R4-09 |
| OM-C11 | PARTIAL | `skillRefOf` 已接统一目录（#156，`runtime-facades.ts:172-183`）；`:256-275` 探活固定 OpenAI 形状请求体 | 探活交给协议 adapter（Gemini / Ollama 能探）；场景包非必需 Skill 缺失降级。「Runtime 级执行器也带派子任务」暂不做：Run 外没有父亲可求交，等子代理继承切片定口径 | R4-09 |
| OM-C12 | TODO | `runtime-resources.ts:113-142` 先读 1 字节再整读；认不出类型直接拒 | 单次读 + 嗅探；UTF-8 回退；开箱纯文本抽取（可用 D-46 的解析器）；递归与有界并发摄入 | R4-09 |
| OM-C13 | TODO | `config.ts:470-471` `askUserReferenceKinds` 必须配合 `reference`；`:526` 裸 `RangeError` | 自动补 `reference`；数值超限夹紧 + 开发诊断，统一 `PrologueError`。记忆预算覆写那句归记忆切片 | R4-09 |
| OM-C14 | TODO | `start-agent-run.ts:676-688` 每跑都落一份策略快照，不去重、临时会话也落 | 按指纹去重、临时会话不落；合并首字前多次串行写 | R4-13 |
| OM-C15 | TODO | `agent-run-collaborators.ts:274-280` 子代理结果未知就 `markReconcileRequired()` 停父 Run | 只标那个子节点、回报父模型；切模型遇不支持 `reasoningEffort` 自动剥离；场景包限额不强制取小 | R4-13 |
| OM-C16 | TODO | `assemble-storage.ts:60-85` 审查可用性逐块读；`assemble-orchestration.ts:361` `canReceive` 只认内存；`:437-442` 任何事件都全量 `waits.check` | 只查元数据；查持久索引；按索引精准唤醒 | R4-13 |
| OM-C17 | TODO | `assemble-recovery.ts:29-49` 串行 hydrate；`:80-84` 读不出未结束 Run 就拒所有新 Run | 单条坏会话隔离降级；独立恢复并行 | R4-10 |
| OM-C18 | PARTIAL | `node-recovery-purge-authority.ts` 已删、`purgeMemory` 幂等（#170）；`session-recovery.ts:162,193` `close` 里仍多次 `report()` | 复用一次 `report()` | R4-10 |

## 8. orchestration（17 项）

| 编号 | 结论 | 证据 | 剩下要做 / 理由 | 去哪个 PR |
|---|---|---|---|---|
| OM-O01 | OWNED-ELSEWHERE | 子代理继承（XC-P05 / D-52 快路径） | — | 子代理继承 |
| OM-O02 | TODO | `subagent-recovery.ts:152-153` 子会话不在就 `reconcile-required` | 没有未决副作用就不进对账；已终态子代理不重放 | R4-11 |
| OM-O03 | TODO | `subagent.ts:640` 独占占根；`:1051` 25ms 忙等；`:288` 转向 2000 字硬顶 | 只读子代理同根共享（写仍独占）；事件驱动等待；转向超长截断或进 Resource | R4-11 |
| OM-O04 | PARTIAL | 指数退避、32 位定时器已修（#156，B-20）；`queue.ts:353,424` 进 `reconcile-required` 后没有出口 | 补 `resolveReconcile(ref, "retry" \| "cancel")`；`cancel()` 触发 `AbortSignal`（AGENTS：锁定态必须成对给出口） | R4-12a |
| OM-O05 | TODO | `taskboard-editing.ts:20` 用 `DEFAULT_BOARD_LIMITS` 不读配置（bug）；`taskboard-contract.ts:13` 输入引用 8 条；`:371` 报告 500 字超长拒 | 读配置；上限进配置、超长截断；`dependsOn` 去重；`retry` / `rewire` / `reassign` 收 `blocked` / `cancelled` | R4-12b |
| OM-O06 | OWNED-ELSEWHERE | 子代理继承 | — | 子代理继承 |
| OM-O07 | TODO | `subagent-placement.ts:116` 自动建步写死 `block-for-human` | 走配置默认；按 `boardId+nodeId` 精准路由事件 | R4-11 |
| OM-O08 | TODO | `background.ts:293-294` `peek()` 只看 stdout；`:63` 每会话 4 条；`:136` 等待输出 4000 字写死 | `peek` 同时看 stderr；默认放宽、进配置 | R4-12a |
| OM-O09 | PARTIAL | `checker-params.ts` 已删（#152）；`wait-retention.ts:28` 整页变化就冲突；`waits.ts` 不支持等 `effect-approval` | 删整页冲突拒；允许等审批；瞬时检查错转 `failed` 不进对账 | R4-12a |
| OM-O10 | TODO | `run-parking.ts:61-67` 问题过期 / 取消就把节点推进 `needs-reconciliation`；`attempt-recovery.ts:83-88` 崩溃一律进对账 | 只有真有未决外部写（`openEffects`）才进对账，其余回 `blocked` / `ready` / `failed`（硬底线 #3 原文） | R4-11 |
| OM-O11 | TODO | `continuations.ts:104-120` 失败的 Promise 也缓存，永不重试；`collaboration-host.ts:42-44` 超长按拒绝 | `catch` 里清缓存；超长安全截断。`subagent-dispatch-parts.ts:232-246` 那段归子代理继承同文件，协调 | R4-11 |
| OM-O12 | TODO | `run-collaboration.ts:37-39` 多余键整次拒；`:84-91` 未指派节点不能一步认领 | 忽略扩展键；一步认领；合批写板；>8 子代理唤醒不静默丢 | R4-12b |
| OM-O13 | DONE | #152 整删 `claim.ts` | — | — |
| OM-O14 | DONE | #152 整删 `harness.ts` | — | — |
| OM-O15 | TODO | `schedule.ts:101-160` 一批跑完才挑下一批（队头阻塞）；转换前不重读节点 | 动态并发池；转换前重读；限额进 `config.orchestration.schedule` | R4-12b |
| OM-O16 | DROP | `goal.ts` / `planner.ts` 还在 | §1.3：goals 本批不动，留给「个人助理优化」批次 | — |
| OM-O17 | DROP | `heartbeat.ts` 还在；`refine.ts` / `collaborate.ts` 已由 #152 删 | §1.3：heartbeats 本批不动 | — |

## 9. 能力与平台（PL-01..35）

| 编号 | 结论 | 证据 | 剩下要做 / 理由 | 去哪个 PR |
|---|---|---|---|---|
| PL-01 | DONE | #153：`kernel/core/redact.ts` 无 `GENERIC_SECRET_HINT_RE` / `BROAD_UNIX_PATH_RE` | — | — |
| PL-02 | TODO | `kernel/core/media-type.ts` 不认 M4A brand、FLAC/WebM/SVG/DOCX/ZIP | 补 brand 与魔数 | R4-16 |
| PL-03 | OWNED-ELSEWHERE | 错误码 / 导出收尾切片 | — | 错误码 / 导出 |
| PL-04 | TODO | `runtime/core/idempotency.ts:41-44` `claimed` 永久锁 | 纯本地失败自动释放；补 `release` / `resolveReconcile` | R4-14 |
| PL-05 | PARTIAL | 刚性 `schemaVersion` 拒读已删（#161）；`registry-store.ts:235-254` 一行三次串行读；`:440` `acme` vs `acme.sub` 前缀误判 | 消串行读；前缀改双射编码；允许重建已清理记录。`.v${version}` 行键保留：函数契约和目标仍带版本（换包清单 D 节） | R4-14 |
| PL-06 | TODO | `runtime/core/preset.ts:58` `system-tool-atoms` 在 `HARD_BOUNDARIES`；`:75` 死参数 `disable[]`；`slots.ts:17,47` `host` 仍在 `SLOT_NAMES` 与 `ASSEMBLED_ONLY_SLOTS`（AGENTS §3.7.1 写的是已移出，文档与代码不符） | 移 `system-tool-atoms`；删 `disable[]`；`SLOT_NAMES` 去 `host`；合并双重校验（调用点在 `agent-run-admission.ts`，留给 R4-10 那份文件，或保留旧函数名） | R4-14 |
| PL-07 | TODO | `function/core/execute.ts:16,63,159-216` 无状态函数也强制 `idempotencyKey` + 三段对账 | 只在显式缓存复用时可选给键；超时 / 非 JSON 允许重试 | R4-14 |
| PL-08 | TODO | `function/core/contract.ts:44,81-92` 同版本只能登记一次 | 一步内联运行；同版本覆盖热重载 | R4-14 |
| PL-09 | DONE | #153：`app-data/core/collection.ts:90-96` 不按字段名猜密钥 | — | — |
| PL-10 | TODO | `collection.ts:383-390` 游标绑写代数，无关写入就 `APPDATA_PAGE_STALE` | 按 key 的稳定键集分页 | R4-15 |
| PL-11 | TODO | `collection.ts:276` `APPDATA_SHAPE_STALE`；`:228` `operations` Map 无上限 | 新形状直接覆写；`n→n+k` 迁移；Map 加上限；二进制持久化 | R4-15 |
| PL-12 | DONE | #153：`artifact.ts` 无 `assertIndexSafe` | — | — |
| PL-13 | TODO | `artifact.ts:121,329-339` `promote(ref, boolean)`；`:127-135` 必须先 `preview` 再 `commit`；拒绝复用 `ARTIFACT_NOT_FOUND` | 直接改标题入口；`registerType` 幂等；去布尔参数、区分错误码 | R4-15 |
| PL-14 | DONE | #153：删 `DELIVERY_BODY_UNSAFE` | — | — |
| PL-15 | TODO | `delivery/core/envelope.ts:182-184` 4000 字 / 4 跳 / 8 扇出 | 正文、扇出、TTL 放宽可配；`queued` / `delivered` 可直接完成；`cancel()` 幂等；终态有界淘汰。`maxHops` 是防循环，保留但可配 | R4-15 |
| PL-16 | DONE | #153：读走只读连接、UPSERT 走审批。「无 WHERE 删除确认提醒」按裁决不加 | — | — |
| PL-17 | TODO | `data-source/core/query.ts:183` 查询前必须带指纹；`:244-259` 超限报失败 | 免强制 `inspect`；超限 `truncated: true`；补 `unregister()`；区分 SQL 错与断连 | R4-15 |
| PL-18 | TODO | `hooks/plugin/transport.ts:105` 载荷塞 argv；`:26` env 只给 `PATH`；`:22` 超时 5s；`verdict-text.ts:19-25` 不容忍代码围栏 | 载荷走 stdin；补环境白名单；exit 0 空输出算放行；promptHook 超时放宽、容忍围栏 | R4-17 |
| PL-19 | TODO | `hooks/core/bus.ts:191,337` 全局 64 并发满了就对无关工具静默 `deny` | 排队或按会话计数；`register({ replace: true })` | R4-17 |
| PL-20 | TODO | `observability/core/event-log.ts:184-213` 翻页从头扫；`:38` 缓冲 256 | 偏移跳读；`subscribe({ after })` 真正实现；放宽缓冲 | R4-17 |
| PL-21 | TODO | `card.ts:13-15,33` 卡片类型闭集、超限清空 | 开放扩展类型、超限保留预览；`audit.project()` 补全现代 Run 事件 + 环形缓冲 | R4-17 |
| PL-22 | TODO | `fixtures.ts:45` 运行期默认拒录制夹具 | 移到测试 / CI 指引 | R4-17 |
| PL-23 | TODO | `resource/core/intake.ts:100` 一个失败整批报错；`:84` 不许并发 `add`；`:128` `Math.min` 压低配置 | 部分成功明细；允许并发；修 `Math.min` | R4-16 |
| PL-24 | TODO | `lineage.ts:148-155` 原件没了派生就不可用；`publish.ts:778-781` hydrate 遇孤立血缘边会炸建 Runtime | 派生独立可用（标 `originDeleted`）；孤立边记告警并清理 | R4-16 |
| PL-25 | TODO | `publish.ts:24-32` 暂存要预先给 `byteLength`；`:64` `maxOpenStages: 16` | 流式暂存；放宽上限；修 `publishDurable` 存 `mediaType` | R4-16 |
| PL-26 | DONE | #167：`plugin/core/catalog.ts` 已删；`install.ts` 无签名 / 强制摘要 / 扫描硬拒 | — | — |
| PL-27 | DONE | #167：清单只认非空 `id`，工具不必重抄 | — | — |
| PL-28 | DONE | #167：场景包去版本、共享 `PackageSource`、缺执行器只降级那一样 | — | — |
| PL-29 | DONE | #162：`skill/plugin/git.ts:51-59` 透传 `PATH` 与代理变量，`SAFE_GIT_FLAGS` 保留。`HOME` / `SSH_AUTH_SOCK` 有意不给（Host 硬拦，已有裁决） | — | — |
| PL-30 | DONE | #162：Skill 去版本、可配 `maxBodyChars`、扫描改 `warnings` | — | — |
| PL-31 | DONE | #162：角色去版本、去草稿 / 发布、绑定温和求交 | — | — |
| PL-32 | TODO | `source/core/source.ts:256-259` 有一块坏块就不切 ready；`purge` 要先 `revoke` | 有有效块即 ready；直接 `purge`；超块数截断；长网页截断索引；多词评分 | R4-16 |
| PL-33 | TODO | `extract.ts:39` 抽取 2000 字；`search.ts:208-211` 超 `maxPerCall` 直接拒；`plugin/tavily.ts:41-44` 一条缺 URL 整批拒 | 截断不弃果、允许空、>100K 分块；`limit` 夹紧；缺 URL 跳过；支持 GET | R4-16 |
| PL-34 | PARTIAL | `scroll` / `hover` / `wait` 归 `read`、按站点记住已做（#168）；`ui-control/core/surface.ts:359` 观察 10s 过期；`control-operations.ts:53-54` 规则判 `ask` 时 observe 直接拒；`:90-94` 截图超字节整份丢 | 观察 TTL 放宽可配；observe 遇 `ask` 走正常询问；`identity()` 忽略 `#hash` / 追踪参数；截图超限自动缩图（D-46） | R4-18 |
| PL-35 | TODO | `testing/api/memory-host.ts:449` 不支持 GET / 图片下载；`memory-storage.ts:137-147` 必须先墓碑才能 purge | 补齐与真实 Host 同合同 | R4-18 |

## 10. D 系列（6 项）

| 编号 | 结论 | 证据 | 剩下要做 / 理由 | 去哪个 PR |
|---|---|---|---|---|
| D-46 | PARTIAL | 护栏出错策略可配（`config.agent.guardrailOnError`，`config.ts:305` 默认 `trip`）；源码无 `createSameModelCompactor` / `createBasicTextDocumentParser` / 官方基础护栏；`continueWhenCompactionFails` 默认关；截图超限整份丢 | 新增可选官方默认件包（同模型压缩器、纯文本 / Markdown / JSON 解析器、本机单用户记忆预设归记忆切片、基础护栏）；压缩抖动默认继续；护栏超时可配且默认不因单次超时绊停；截图缩图 | R4-19（默认件）、R4-02（循环默认）、R4-09（`guardrailOnError` 默认）、R4-18（缩图） |
| D-51 | PARTIAL | 2 态目录（#167）、剥 `additionalProperties`（#161）已成立；`bounded-script` 仍在；无 `pinnedToolNames`、`read-resource` / `grep-resource`、资源池 80% 自动 GC、code-mode 数据算子 | `bounded-script` 整删随 R4-03。其余是新能力，不是松绑，建议另立切片并先问用户要不要 | R4-03（删桩）；其余待定 |
| D-52 | PARTIAL | `hooks/core/bus.ts:148,390` 所有钩子默认阻塞；无 `toolFilter` | 事后观测钩子（`tool-after` / `tool-failed` / `session-start` / `session-end` / `subagent-end`）默认非阻塞；`toolFilter`；无监听零拷贝。只读子代理快路径归子代理继承 | R4-17 |
| D-62 | TODO | `session/core/run.ts:343-375` 每次进度都整段 `buffer.slice(0, end)` 重写，`text-delta` 要等落盘后才放给订阅者；无跨 Run `compaction-checkpoint` | 状态边界落盘 vs `text-delta` 实时推送分开；追加写；跨 Run 压缩检查点。`prompt_cache` 默认归模型切片；Host 侧追加写与 Host 切片协调 | R4-20 |
| D-63 | TODO | `agent/core/loop-tools.ts:50-81` 逐个串行调；`invokeAll` 见 T-04 | 修 `invokeAll` 并接进 `loop-tools.ts`：只读和无冲突写按 `lockOn` 同波并发、按原序回填 | R4-04 |
| D-64 | DONE | #170：单一 SQLite WAL、观察缓存、坏行隔离、折叠 headless、删 `mountMemory` / `.json.cas` | 单表 `MemoryRecord` 与 `authorize(req)` 归记忆切片；Rust 1:1 归 Rust 切片 | — |

---

## 11. PR 分组建议（只含 TODO / PARTIAL，不含归别处的）

原则：每个 PR 一个模块或一组别的 PR 不碰的文件；一个写手配定向测试能做完。

**不可避免的共享文件**：`packages/sdk/src/index.ts`、`kernel/core/error-codes.ts`、公开面快照、`composition/core/config.ts`（各 PR 只加自己模块那一组配置）、`docs/product/architecture.md`。这些按合入先后 rebase，不算分组冲突。

| PR | 条目 | 主要文件 | 规模 | 换包清单要记的行为变化 |
|---|---|---|---|---|
| **R4-01 agent 工具入参与控制** | A-02、A-04（余项）、A-05、A-10（余项）、A-11（control / handoff） | `agent/core/{todo,start-input,agent-permissions,system-tools-outward,system-tools-surface,skill-tools,after-write-check,control,handoff}.ts` | M | 待办可多条进行中、可重开；`idempotencyKey` 可省；sources / artifacts 默认看得见；`AgentRunGrants.paths` 收子目录；`fetch-page` 收 http；`find-skills` 排序；`resume` / `sleep` 不再报错（夹紧） |
| **R4-02 agent 循环默认** | A-06、A-08、A-11（zone / 护栏超时）、D-46（压缩默认继续） | `agent/core/{agent-materials,loop-model-call,loop-reply,loop,loop-state,loop-contract,agent-context,guardrail}.ts` | M | 压缩失败默认继续；挂载文本不再 20K 硬拒；工具名修复按连续失败计；非 system `zone` 被忽略 |
| **R4-03 工具超时分档与删 bounded-script** | T-01、A-09（余项）、D-51（删桩） | `tool/core/{system,catalog}.ts`、`agent/core/{system-tools,system-tools-agent,system-tools-workspace}.ts` | M | 系统工具超时分档；超上限夹紧不拒；`bounded-script` 从闭集消失；命令回执落盘失败不再锁对账。`catalog.ts` 默认值与模型切片 D-50 同文件，先后要排 |
| **R4-04 同轮真并发与观察截断** | T-04、D-63、T-05 | `tool/core/{invoke,code-mode}.ts`、`agent/core/loop-tools.ts` | L | 同一轮只读 / 无冲突工具并发；超 4 个不报错；一个失败不连坐；观察头尾截断；窗口图收 JPEG/WebP |
| **R4-05 session 放宽** | S-01、S-02（归档读）、S-03、S-04、S-05、S-06、S-07、S-08 | `session/core/{opening,session,collect-run,export,entries,metadata,fork,rewind,objective,input-queue,purge,recovery-inspection}.ts` | M | 重复发同一句不再炸续聊；归档会话可读可导出；`collectRun` 超限不杀 Run；导出摘要不再硬拒；标签收中文；分叉摘要超长截断 |
| **R4-06 effect-policy 小项** | E-01、E-03、E-06（余项） | `effect-policy/core/{questionnaire,dispatch,pending-state}.ts` | S | 问卷收 camelCase / kebab-case、`allowOther` 默认开；派出租约随超时；归属编号超长截断 |
| **R4-07 context 放宽** | C-01、C-03（余项）、C-04（余项）、C-05 | `context/core/{compaction,provenance,nested-rules,instructions,conversation,memory-projection}.ts` | M | 压缩不再因少工具名失败；坏 glob 跳过；续聊少了英文样板；记忆预算不够时省略不抛 |
| **R4-08 workspace 放宽** | W-01、W-02、W-03、W-04、W-05（余项）、W-07 | `workspace/core/{root,mutate-patch,checkpoint,mutate-command}.ts`、`context/core/ignore.ts` | M | 点名读 `dist/` 等可读；`.claude` / `.prologue` / `.husky` 可写（`.git` 不变）；行窗超 2000 夹紧；无变化补丁算成功；命令默认超时放宽 |
| **R4-09 装配：资源 / MCP / 探活 / 配置** | OM-C05（余项）、OM-C10、OM-C11（探活）、OM-C12、OM-C13、D-46（`guardrailOnError` 默认） | `composition/core/{surfaces,runtime-mcp,assemble-tooling,runtime-facades(仅探活函数),runtime-resources,config}.ts` | M | 要凭据的技能能用；Gemini / Ollama 能探活；MCP 资源首调可分页；配置数值超限夹紧不抛 `RangeError`；护栏单次超时默认不绊停 |
| **R4-10 恢复与坏行隔离（会话 / 效应 / 装配）** | S-02（坏记录）、E-04、OM-C17、OM-C18（余项） | `session/core/run-journal.ts`、`effect-policy/core/{chain,stored-policy}.ts`、`composition/core/{runtime-lifecycle,agent-run-admission,assemble-recovery,subagent-message-recovery,session-recovery}.ts` | M | 一条坏记录不再让整机拒跑；坏的单独报出来。`chain.ts` 与权限 Port、`agent-run-admission.ts` 与 rootRef 同文件，排在它们之后或先合 |
| **R4-11 编排：子任务登记与恢复** | OM-O02、OM-O03、OM-O07、OM-O10、OM-O11 | `orchestration/core/{subagent-recovery,subagent,subagent-report,subagent-placement,subagent-input,subagent-authority,run-parking,attempt-recovery,continuations,collaboration-host}.ts` | M | 子会话删了不再砖化父会话；问题过期 / 纯只读崩溃不再进对账；只读子代理可同根并发；转向超长截断 |
| **R4-12a 编排：队列 / 后台 / 等待** | OM-O04（余项）、OM-O08、OM-O09（余项） | `orchestration/core/{queue,queue-admission,background,waits,wait-retention,external-checks,wait-observations}.ts` | M | 队列对账有出口 `resolveReconcile`；`cancel()` 真停；`peek` 看 stderr；可以等审批 |
| **R4-12b 编排：任务图 / 调度 / 协作** | OM-O05、OM-O12、OM-O15 | `orchestration/core/{taskboard-contract,taskboard-editing,taskboard-graph,taskboard-progress,taskboard-ownership,run-collaboration,schedule}.ts` | M | 任务图上限读配置（修 200 写死 bug）；报告超长截断；未指派节点可一步认领；调度不再队头阻塞 |
| **R4-13 子任务运行期装配杂项** | OM-C02、OM-C09、OM-C14、OM-C15、OM-C16 | `composition/core/{agent-run-drive,agent-run-tool-runner,start-agent-run,agent-run-collaborators,assemble-storage,assemble-orchestration}.ts` | M | 自定义循环可开记忆；子代理报告直读；子代理不确定不再停父 Run。**这些文件子代理继承切片也要改，建议排在它之后，或并进它** |
| **R4-14 runtime / function 解锁** | PL-04、PL-05（余项）、PL-06、PL-07、PL-08 | `runtime/core/{idempotency,registry-store,preset,slots}.ts`、`function/core/{execute,contract}.ts` | M | `SlotName` 去掉 `host`（类型变化）；`resolvePreset` 去 `disable` 参数；无状态函数不再强制键；同版本可覆盖登记 |
| **R4-15 数据类模块** | PL-10、PL-11、PL-13、PL-15、PL-17 | `app-data/core/{collection,migrate}.ts`、`artifact/core/artifact.ts`、`delivery/core/envelope.ts`、`data-source/core/{query,registry,mutate}.ts` | M | app-data 游标改键集、旧游标失效；`promote` 去布尔参数；信封上限放宽；数据源超限回 `truncated` |
| **R4-16 资源 / 资料源 / 媒体类型** | PL-02、PL-23、PL-24、PL-25、PL-32、PL-33 | `kernel/core/media-type.ts`、`resource/core/{intake,lineage,publish,stored-resource}.ts`、`source/core/{source,ingest,extract,search}.ts`、`source/plugin/tavily.ts` | M | 批量吸入部分成功；孤立血缘边不再炸建 Runtime；资料源有好块即就绪；搜索 `limit` 夹紧 |
| **R4-17 hooks 与可观察性** | PL-18、PL-19、D-52（钩子默认）、PL-20、PL-21、PL-22 | `hooks/plugin/transport.ts`、`hooks/core/{bus,verdict-text}.ts`、`observability/core/{event-log,card,audit,fixtures}.ts` | M | 命令钩子载荷改走 stdin（钩子脚本要改读法）；事后观测钩子默认非阻塞；忙时不再静默 deny |
| **R4-18 ui-control 与 testing** | PL-34（余项）、D-46（截图缩图）、PL-35 | `ui-control/core/{surface,control-operations}.ts`、`testing/api/{memory-host,memory-storage}.ts` | S | 观察有效期放宽；observe 遇 ask 会问而不是拒；截图超限自动缩 |
| **R4-19 官方标准默认件** | D-46（默认件包） | 新文件：`context/plugin/`（同模型压缩器）、`resource/plugin/`（纯文本 / Markdown / JSON 解析器）、`agent/plugin/`（基础护栏）；导出 | M | 新增可选导出，不装不变。OM-C12 的纯文本抽取可复用，建议先于 R4-09 |
| **R4-20 流式落盘热路径** | D-62、S-09 | `session/core/{run,run-journal-callbacks}.ts`，可能碰 `composition/core/start-agent-run.ts` 的 flush（与 R4-13 协调） | L | `text-delta` 实时推给订阅者、不再等落盘；进度改追加写。Host 侧追加写与 Host 切片协调 |

**待定（不进上表）**：D-51 新能力（`pinnedToolNames`、`read-resource` / `grep-resource`、资源池 80% 自动 GC、code-mode 数据算子、6–8 核心工具 + 场景扩展拆分）。这些是加功能，不是松绑，建议另立切片并先问用户。

**和归别处切片的同文件提醒**：
- 子代理继承：`agent/core/{agent-permissions,after-write-check,system-tools-collaboration}.ts`、`composition/core/{agent-run-tool-runner,agent-run-drive,start-agent-run,runtime-facades,subagent-dispatch-parts}.ts` → R4-01、R4-09、R4-11、R4-13 要排序。
- 模型切片 D-50：`tool/core/catalog.ts`、`composition/core/config.ts` 默认值 → R4-03、R4-09。
- 权限 Port：`effect-policy/core/chain.ts`、`stored-policy.ts` → R4-10。
- rootRef：`composition/core/agent-run-admission.ts` → R4-10、R4-14。
- 记忆：`agent/core/start-input.ts`（记忆段）、`context/core/memory-projection.ts` → R4-01、R4-07。
- Host：W-03 的整份读上限、E-03 的 HP-20、D-62 的追加写。

建议顺序：先做不碰共享热点的 R4-05、R4-06、R4-07、R4-08、R4-12b、R4-14、R4-15、R4-16、R4-17、R4-18、R4-19（可并行）；R4-01 / R4-02 / R4-03 / R4-04 次之；R4-09 / R4-10 / R4-11 / R4-12a 等对应归属切片合入后再上；R4-13、R4-20 最后。

---

## 12. 数目汇总

| 分组 | 项数 | DONE | PARTIAL | TODO | OWNED-ELSEWHERE | DROP |
|---|---:|---:|---:|---:|---:|---:|
| agent A | 11 | 1 | 3 | 5 | 1 | 1 |
| session S | 9 | 0 | 1 | 8 | 0 | 0 |
| effect-policy E | 6 | 2 | 1 | 3 | 0 | 0 |
| tool T | 6 | 3 | 0 | 3 | 0 | 0 |
| context C | 5 | 1 | 2 | 2 | 0 | 0 |
| workspace W | 7 | 1 | 1 | 5 | 0 | 0 |
| composition OM-C | 18 | 1 | 3 | 9 | 5 | 0 |
| orchestration OM-O | 17 | 2 | 2 | 9 | 2 | 2 |
| 能力与平台 PL | 35 | 11 | 2 | 21 | 1 | 0 |
| D 系列 | 6 | 1 | 3 | 2 | 0 | 0 |
| **合计** | **120** | **23** | **18** | **67** | **9** | **3** |

- DROP 的 3 项：A-07（费用检查）、OM-O16（goals）、OM-O17（heartbeats）。另有几处子项按裁决不做，写在各行里：A-10 带路径可执行文件、A-11 debug 命令名单、W-02 放开 `.git/hooks`、PL-05 `.v` 行键、PL-16 无 WHERE 确认、W-06 改可确认告警。
- E-02、D-64 记为 DONE：本审计范围内已无事可做，剩下的分别归权限 Port、记忆、Rust 切片。
- 建议 PR 数：21 个（R4-01 至 R4-20，其中 R4-12 拆成 12a / 12b），另有 D-51 新能力待定。比之前粗估的 4–6 多，原因是 85 项未完成里大多分散在不同文件，按「文件不重叠、一人可完成」切更细。
