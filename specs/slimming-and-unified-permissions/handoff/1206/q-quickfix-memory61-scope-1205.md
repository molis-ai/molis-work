# Q 线快修：决定 61 第 3、4 项现状与分刀建议（12-05）

本 PR 已做：拆 `text.ts` 的 `SECRET_SHAPES`/`looksLikeSecret`/`INSTRUCTION_SHAPES`/`looksLikeInstruction`（5 处拒存 + 3 处扣下）；
新增 `memory.erase` 动作（动作目录，destructive，user+agent）与助理工具 `erase-from-memory`（horizontal/agent-host 网关，非 Host-governed → Runtime 先问本人，C-08）。

## 第 3 项 `apps/local-host/src/memory/memory-runtime-policy.ts`：本 PR 没拆

- 它不是死代码（总规范 §6 把它列进「7 项死代码目标」是误判）。299 行，是 Prologue SDK `MemoryAuthority` 在 Work 侧的唯一实现：
  `memory-runtime.ts:41` 生产装配；判空间归属（个人/项目/角色，C-11 跨项目隔离）、`alive()`/`current()` 撤权即失效（C-09）、
  插件只写自己命名空间、遗忘中条目拒读、会话清除计划核对、以及「7 下拉」分类×使用方读写矩阵。
- 引用：生产 1 处 + `apps/local-host/src/index.ts` 导出 + `scripts/memory-evaluation` + 约 25 个测试文件。
- 直接删 = 记忆读写失去授权门，违反 C-09/C-11。正确拆法分两刀：
  1. **A 线 ⑥「去 7 下拉矩阵」**（决定 76/78）先删分类×使用方矩阵（`spaceRestrictions`/`bySpace`/`access`/`declaredPolicy` 的 rows），文件剩空间归属 + 撤权 + 命名空间三件事（预计 < 100 行）。
  2. **contract-identity-design #183「记忆授权合成一个 authorize」**：把剩下三件事接到 `UnifiedPermissionService` 后面，文件整删。依赖 65-0 换包后 Prologue 的 authority 接口形状。

## 第 4 项 记忆表 9 → ≤3：本 PR 没做

- 现状 9 张（`packages/storage/src/adapters/memory-ledger.ts`）：memory_revisions、memory_candidates、memory_changes、memory_prefs、
  memory_signal_events、memory_uses、memory_owners、memory_pairs、memory_markers；另有 `memory-ledger-retention.ts` 的清理逻辑横跨 6 张。
- 116.md 定的终态：记忆收拢到 Prologue 单表 `MemoryRecord`（`65-0` Prologue 记忆瘦身），`home.db` 只留分类/卡片/Dreaming 队列 ≤3 张轻表。依赖 65-0 换包（换 vendor 要用户点头）。
- 分刀建议（都排 65-0 之后，归 116-2）：
  - 刀 1：revisions 归因 `{version, change, by, at}` 并进 SDK 修订 meta；uses 并进 SDK 召回回执 → 删 2 张。
  - 刀 2：owners 由角色登记现算；signal_events + pairs + markers 合成一张 `memory_notes`(actor, key, body) → 删 3 张。
  - 刀 3：candidates 的说明并进 SDK 候选 meta；prefs 并进统一设置 → 剩 changes + notes (+ 视 Dreaming 队列) ≤ 3。

## 由拒变放的一处保留

Prologue vendor 包自己的 `HARD_SECRET_PATTERNS`（OpenAI/GitHub/AWS/Stripe 等固定格式 + PEM 私钥）仍在存储边界拒收（C-02，116.md 要求保留）。
Work 侧不再拒，但把这条 SDK 拒收报成写入的 `refused`（导入时计 1 条拒收），不让整次导入失败。`密码是 xxx` 这类人写的密码照记。
