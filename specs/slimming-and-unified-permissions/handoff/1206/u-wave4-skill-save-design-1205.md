# U 线波 4 ②：Skill 去草稿/采用双轨，改为保存即生效（设计，供实现）

依据：AGENTS.md 硬约束（决定 70）「Skill 与 Character 永远只留用最新版、保存即生效……判断规则同样去掉草稿/发布双轨，保存即生效」。统筹 12-05 裁定：工坊里「草稿 → 采用为新版」就是要去掉的双轨；试用、比较、已知答案保留为保存前可选预览，不落第二份；skills.drafts.* 与采用相关的动作、表、错误码、词条、提示词卡、测试零死代码连根删。

工作树：`/Users/yijun/code/molis-work/.claude/worktrees/113-u-wave4`，分支 `u/113-u-wave4`（已有 3 个提交：权限页、去版本列表、桌面）。

## 不变的安全边界

- `S-skill-authoring`（docs/system/security-invariants/S-skill-authoring.md）：保存、删除我的技能只有本人（`user` 受众，经设置门）。助理原来只能「起草草稿并回放、撤回自己起的草稿」，草稿没了以后，**助理不再有任何写技能或已知答案的动作**（只读目录、正文不变）。这是收窄，不是放宽；文档与测试按此改。
- 新技能保存后默认关着（与原采用一致）。

## 合同（packages/contracts/src/services/skills.ts）

删：`SkillDraftTarget`、`SkillDraftOrigin`、`SkillDraft`、`SkillDraftSummary`、`SkillDraftListRequest`、`SkillDraftCreateTarget`、`SkillDraftCreateRequest`、`SkillDraftReadRequest`、`SkillDraftUpdateRequest/Result`、`SkillDraftReviseRequest`、`SkillDraftDiscardRequest/Result`、`SKILL_DISCARDED_KEPT_DAYS`、`SkillDraftAdoptRequest/Result`、整组 `skillDraftActions`、`SkillCatalogEntry.draft`，以及只为草稿/采用存在的错误码（逐个 grep：`draft_unknown`、`draft_conflict`、`draft_adopting`、`draft_refused`、`trial_required`、`trial_differs` 等；`draft_unreadable` 若仍被 `skills.authored.draft`/revise 用则保留或改名）。

新形状（名字可按包内习惯微调，但要保持这个分工）：

- 安装提供方（`plugin-install`，原 adopt 所在）`skillAuthoringActions` 加 **`skills.authored.save@1`**（本人）：输入 `{ scope, skill_id?, fields, lineage?: { ref: SkillRef; replacements: Record<string,string> } }`；没有 `skill_id` 是新建（关着），有则直接保存成这个技能的当前内容；`lineage` 给出时记下/更新来源（从别的技能复制、或带入来源的新版时）。输出沿用 `SkillAuthoredSaveResult` + `skill_id`。后保存的为准（不要 expected_revision）。
- `system.skills`（原 skillDraftActions 的位置，改名如 `skillWorkshopActions`）：
  - `skills.cases.list@1` `{ scope, skill_id }` → `{ cases }`；`skills.cases.put@1` `{ scope, skill_id, case_id?, ...SkillCaseFields }`；`skills.cases.remove@1` `{ scope, skill_id, case_id }`。已知答案挂在已保存的技能上（`skill:<scopeRef>/<skill_id>`），新技能存了以后才能加；每技能至多 `SKILL_CASES_MAX`。只给本人。
  - `skills.trials.run@1` `{ scope, skill_id?, source?: SkillRef, fields, case: SkillCaseFields }` → `SkillTrial`（去掉 `trial_id`、`draft_revision`、`case_id`；cell 的 `side` 由 `base|draft` 改为 `live|editing`）。对着「正在编辑的内容」试跑；有 `skill_id` 时并排跑现在生效的版本，有 `source` 时并排跑被复制的那个技能。**什么都不存**（删 `skill_trials` 表）。仍只调文字模型、`trial` 观测来源。只给本人。
  - `skills.authored.revise@1`（或保留在同组）`{ scope, fields, instruction }` → `{ fields }`：模型按一句话改写，只返回字段、不存。只给本人。
  - `skills.sources.read@1` `{ scope, skill_id?, ref? }` → `{ fields, ref, replacements }`：`ref` 时读一个目录技能的字段（复制用，replacements 为空）；`skill_id` 时读它来源的当前版本并套上记下的替换（带入来源新版用）。只给本人。
  - `skills.lineage.dismiss@1` 保留。
- 动作描述文字不要再出现「草稿」「采用」「第 N 版」。

## 宿主

- `apps/local-host/src/agent-definitions/skill-drafts.ts` → 只剩已知答案与来源（建议改名 `skill-cases.ts` / `SkillCaseStore`）；`SKILL_WORK_TABLES_SQL` 删 `skill_drafts`、`skill_trials` 两张表（开发前阶段零迁移，直接改基线；查 `agent-definitions.ts` 的建库与 `tooling/gates/table-owners.json`、库结构快照 `pnpm schemas:update` 若存在）。
- `skill-workshop.ts`：删 open/acting/view/list/read/start/create/update/discard/写草稿；保留并改写 cases、runTrial（按输入 fields 跑）、revise（只返回 fields）、sources.read、dismissSource、`decorate`（去掉 `draft`，保留 `based_on`）。
- `apps/local-host/src/skill-authoring.ts`：删 `adoptDraft`，加保存入口（复用 `SkillAuthoringService.save`，保存成功后按 `lineage` upsert 来源；删除技能时 `forgetSkill` 已有）。注意 `save()` 的注释「Since batch 42 only adopting a draft calls this」要改。
- `plugin-install-actions.ts`、`plugin-trust-http.ts`（`skills/drafts/adopt` 路由）、`skill-settings-http.ts`（`WORKSHOP_ROUTES`）、`skill-catalog-actions.ts`、`local-owner-permissions.ts`（`skills:draft` 权限若只为草稿则删）、`agent-definitions.ts`、`horizontal/observation/src/coverage-plan.ts`（登记的动作/来源同步改）。
- 系统提示词 `SKILL_DRAFT`（一句话起草，`skills.authored.draft` 用）、`SKILL_REVISE`、`SKILL_TRIAL`、`SKILL_TRIAL_JUDGE` 保留，正文里「草稿/采用」的说法改掉；助理用的「存成技能」工具说明（`skills.drafts.create` 的长描述）随动作一起删。

## 工作台（apps/workbench/src/browser/kit/）

- 编辑技能 = 直接改表单字段，按「保存」调用 `skills.authored.save`，立即生效（新技能关着，提示去打开）；离开/取消就是丢弃未保存的改动（不再有 7 天找回）。
- 「试用」「比较」侧栏保留：试用对着表单当前内容 + 一个已知答案调 `skills.trials.run`；比较是表单内容与现在生效内容（或来源）的文字对照。都不落库。
- 已知答案：已保存技能用 cases.list/put/remove；新技能可先只在页面里写一个临时答案用于试用，保存后再加入。
- 「告诉助理怎么改」调 revise，把返回的字段填回表单（未保存）。
- 删：草稿列表与「已放弃」区、`draft-save.ts`/`draft-revisions.ts`/`draft-turns.ts` 等只为服务端草稿存在的部分、`draftBand`、`sk-open`/`sk-undiscard`/`sk-adopt*`/`sk-discard` 等动作、`SkillCatalogEntry.draft` 的用法。
- 三语词条：`workbench.skill-improve.*` 里草稿/采用/版本号的全部删或改写（如「采用为新版」→「保存」，「现在的第 {v} 版」→「现在生效的」，「「{n}」出了第 {v} 版」→「「{n}」有更新」）；新增词条中英日三语齐全，按五条标尺（温和、克制、准确、中性、不暴露内部）。词条值里不能有 `< > & " '`（构建会拒）。
- 界面要求见 `skills/molis-design-ui/SKILL.md`。

## 测试（不放宽断言、不加等待）

- 删只为草稿/采用写的：`tests/skill-adoption-commit.test.ts`、`tests/skill-adoption-lifecycle.test.ts`、`tests/skill-draft-recovery.e2e.test.ts` 里纯草稿的部分（先读，确认没有别的现役语义；有就迁到对应 owner 测试里）。
- `tests/skill-drafts.test.ts` 改写为保存即生效的行为测试（保存、已知答案挂在技能上、试用不落库、revise 只返回、来源记录与 dismiss）。保留现有验收编号（PWA-*/BL-166/SKP-11 等）在新测试名里，删掉的编号单列。
- `tests/security-invariants-skill-authoring*.test.ts`：S-skill-authoring 改成「保存、删除、已知答案、试用都只有本人；助理与插件、MCP、工作流都拒」。**S- 编号相关的断言只能收窄或随动作删除，不能放宽**；有变化逐条记下。
- 其它引用：`tests/assistant-chooser-open-result.e2e.test.ts`、`tests/host-configured-text.test.ts`、`tests/memory-owner-routing.test.ts`、`tests/skill-catalog-runtime.test.ts`、`tests/skill-authoring.e2e.test.ts`、`tests/ci-shard-weights-macos.json`。
- 浏览器 e2e 本机跑不了（要专用测试浏览器）：照实改写，交统筹跑。

## 文档

`docs/system/CONTRACT-CHANGES.md`（同一条「第 113 批波 4 U 线」下加：依据决定 70 原文、对调用方的影响：不再有草稿 id 与采用动作、删掉与新增的动作清单）、`docs/system/security-invariants/S-skill-authoring.md`、`docs/system/CALL-CHAINS.md`、`docs/system/PACKAGE-BOUNDARIES.md`、`docs/platform/PROLOGUE-AI.md`、`apps/local-host/README.md`、`skills/molis-prologue-ai/` 与 `skills/molis-plugin-dev/` 里提到技能草稿/采用的地方。归档的 specs 不改。
