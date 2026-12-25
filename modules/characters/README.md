# Characters

Characters owns personal roles, their membership in each project and the native launches made with them. Its tables are in `home/home.db` (`createCharactersOwner(…).tables`). Each original has one current record. A project member stores its original ID, the sections it overrides and what the original said when it changed them. The instructions themselves are the person's own prompts: the Host hands the owner their keeper (`createCharactersOwner(openTexts)`, from `horizontal/prompts`, owner `system:characters`), and the text is written in the same transaction as the record, and the record holds everything else. A member keeps only the hash of the original's instructions, to tell when they have moved on.

The editor saves directly. It can restore the preceding field values through the same save action from the workbench undo toast. For a member, changing the original and which sections follow it is one transaction. Settings, Assistant and Coding read the same catalog. A new turn resolves the current role. A running turn uses the instructions and tools admitted at its start. The Host checks the actor, project and original when resolving a member and checks live authority before effects.

An imported role retains the selected local source files. Native launches resolve `character_id`, capture the selected content for the run, and reuse the run for a repeated request. A role a plugin brings is not copied here. The Host hands in a `PluginRoleSource` that reads it from the plugin, and Characters keeps only which ones the person turned off in which project.

Deleting a project clears its memberships, the plugins' roles turned off in it, defaults, adoption receipts and native run records. The personal originals stay in the Home library.

A scene that brings a role into a project looks in the person's library first: an active original with the same name and content becomes the project's role, so using one scene in two projects leaves one original. Taking the adoption back removes the project's role and leaves that original.

## Development requirements

- Owns: personal role records, project memberships and defaults, and native run records.
- Does not own: The Host owns process execution and permission decisions. Agent Host owns the content captured for a running turn.
- Public entry: `@molis-ai/molis-work-module-characters` exports through `src/index.ts`. Public role and action shapes live in `@molis-ai/molis-work-contracts/modules/characters`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`, `@molis-ai/molis-work-sync-journal`.
- Invariants:
  - Saving replaces the current content under the same role ID. The next turn reads that content and a running turn keeps its admitted instructions and tools.
  - A member belongs to its owner and project. Its work style and capabilities each follow or override the original independently.
  - Adding an existing original to a project checks its Character edit grant. A combined member and original edit checks both grants before committing either change. Each check uses the declared action effect, including destructive removal.
- Run after a change: `node scripts/run-tests.mjs tests/characters-module.test.ts tests/characters-roles-service.test.ts tests/security-invariants-character-role-scope.test.ts tests/characters-replication.test.ts`
- Related handbooks: [Role scope](../../docs/system/security-invariants/S-character-role-scope.md), [Prologue AI](../../docs/platform/PROLOGUE-AI.md), [Decision 70](../../specs/slimming-and-unified-permissions/spec.md).
