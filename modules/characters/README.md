# Characters

Characters owns personal roles, their membership in each project and the native launches made with them. The Home library is `characters/characters.sqlite`. Each original has one current record. A project member stores its original ID, the sections it overrides and the original section values it last acknowledged.

The editor saves directly. It can restore the preceding field values through the same save action from the workbench undo toast. For a member, changing the original and which sections follow it is one transaction. Settings, Assistant and Coding read the same catalog. A new round resolves the current role. A running round uses the instructions and tools admitted at its start. The Host checks the actor, project and original when resolving a member and checks live authority before effects.

An imported role retains the selected local source files. Native launches resolve `character_id`, capture the selected content for the run, and reuse the run for a repeated request. Deleting a project clears its memberships, defaults, adoption receipts and native run records. The personal originals stay in the Home library.


Personal sync keeps the existing Characters selection. Originals retain their identities and provenance. Personal defaults and adoption receipts travel together, and each project carries its members, their current overrides, its default and adoption receipts as one scoped record. This keeps member references consistent when a conflict is resolved. Only catalogued projects can receive live role membership. Missing projects or originals wait for their owner, and removing a member or clearing a default replicates without recreating it. Project deletion continues to clear that project's records without touching personal roles or native launches on another device.

## 开发要求

- 负责：Owns personal role records, project memberships and defaults, and native run records.
- 不负责：The Host owns process execution and permission decisions. Agent Host owns the content captured for a running round.
- 公开入口：`@molis-ai/molis-work-module-characters` exports through `src/index.ts`. Public role and action shapes live in `@molis-ai/molis-work-contracts/modules/characters`.
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`、`@molis-ai/molis-work-storage`。
- 不变量：
  - Saving replaces the current content under the same role ID. The next round reads that content and a running round keeps its admitted instructions and tools.
  - A member belongs to its owner and project. Its work style and capabilities each follow or override the original independently.
  - Adding an existing original to a project checks its Character edit grant. A combined member and original edit checks both grants before committing either change. Each check uses the declared action effect, including destructive removal.
- 改动后必跑：`node scripts/run-tests.mjs tests/characters-module.test.ts tests/characters-roles-service.test.ts tests/security-invariants-character-role-scope.test.ts tests/characters-replication.test.ts`。
- 界面改动加跑：`node scripts/run-tests.mjs tests/characters-window-drafts.e2e.test.ts`。
- 相关手册：[Role scope](../../docs/system/security-invariants/S-character-role-scope.md), [Prologue AI](../../docs/platform/PROLOGUE-AI.md), [Decision 70](../../specs/slimming-and-unified-permissions/spec.md).
