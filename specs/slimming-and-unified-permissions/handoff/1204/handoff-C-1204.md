## 交接（C 线批二，12-04）

- **分支与头：** `c/113-c-batch2` @ 60ca2efef7（已推；上一次合 main 是 908a1f7569，base c85f7a97a2，main 之后又进了 3 个提交，未再合）。
- **做完：**
  1. 9d7c7d91a7：#2610 两条断言（`integration_unavailable` vs `provider_failed`、RAC-2463 拒绝码与 Bearer）。
  2. 73942cb226：插件拒绝时能说的话收成「本插件前缀 + 共用拒绝句」。contracts 加 `isSharedRefusalTextKey`（11 句 `common.error.<kind>` + `common.scene-mismatch.*`）；plugin-runtime `pluginRefusalDoor(text_prefix)` 在插件动作/场景的门上去掉别家键与其 `text_args`；`platformRefusal(error)` 用 WeakSet 给宿主替插件报的失败（ExtensionHost「插件没有回应」）担保；local-host `sharedRefusalWords` 同一判据，删 `PLUGIN_BODY_TEXT_PREFIXES`；IUI-22 状态码断言。测试类型基线 3509→3507。
  3. 60ca2efef7：#2600 评审遗留「缺失同码」。内核 `runScene` 已存绑定跑不了时用 `storedBindingUnavailable`（已删 `actions.judgment_deleted`，其余 `actions.binding_invalid`，原为 `scene_incompatible`）；local-host 场景客户端跑前/消费前自查同码（判断找不到时取该绑定的 usages 回答）。新绑定、保存、目标列表仍 `scene_incompatible`。
- **由拒变放：** 无。**S- 用例改动：** BRC-05 S-89 第三条拒绝码 `scene_incompatible`→`binding_invalid`（仍拒、`text_key` 不变）。
- **取舍（第 2 步）：** 插件转抛宿主动作带键的失败会失去宿主的话，回落为按类通用句。
- **验证过：** 定向测试——第 2 步 action-error-model 23/23、security-invariants-extension-host 25/25；第 3 步 15 个场景相关文件全绿（含 4 个 security-invariants-plugin-*）；测试类型检查 3507 = 基线。
- **没验证：** `pnpm health:check` 全组、`pnpm boundary:check`、`pnpm api:update` 在 908a1f7569 合 main 之后没重跑；全量没跑（要 full-suite 标签）；与 main 最新 3 个提交未合。
- **没做完：** 第 4 步 W1-f ② 窗口（插件只按 UUID，方案见笔记 `c-line-w1f-plan-1203.md`、`x-install-id-cut-plan-1204.md` §0）——等 S 线 #2614（库路径按 UUID）合入；P 线 #2613（0b `consumes` 机械删）要排在窗口前或后，避免 Manifest 改动相撞。
- **下一步：** 合 main → `pnpm merge:regenerate`、`pnpm api:update`、`pnpm health:check` → 去掉草稿、打 full-suite；第 4 步可等 #2614 后叠在同分支或另开。
- **要统筹/用户定：** ① 第 4 步并入本 PR 还是另开（建议本 PR 先入队，第 4 步另开，免得等 #2614）；② `common.error.judgment-deleted` 是否进共用拒绝句（现在不在，归 #2600 作者定）；③ B2 的 local-host `pluginRefusalWords(body, reader)` 合入时在 `ui-error-words.ts` 会和本 PR 删 `PLUGIN_BODY_TEXT_PREFIXES` 处小冲突，判据一致。
