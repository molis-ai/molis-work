# Blueprint adoption

Saves a blueprint draft, lists the scenes packages carry and the setups the person saved, reads a space as a setup, previews what each part would do, and hands each part to its owner within the scope the person picked. After the person reopens it, the adoption can continue, and the person can undo the changes this adoption still holds.

## Development requirements

- Owns: saving drafts, the person's saved setups (`blueprint_setups`), adoption records and per-item progress in `home/home.db` (`BLUEPRINTS_HOME_TABLES`), and coordinating preview, continue and undo.
- Does not own: plugins opened in a space, Skill states, roles, settings and content each stay with their owner; installing a plugin, connecting an account, granting and external publishing each go through their original entry.
- One table: `src/adopt.ts` keeps the order, the checkpoints and the record. `src/owners.ts` (plugin, connection, Skill, role, content) and `src/settings-owner.ts` hold one `PartOwner` per kind of part, which plans, writes, reads back and undoes it through the owner's public actions, and says with `offer` what a space has of it that another could take (`src/capture.ts` walks the same table the other way). A new kind of part is one more entry, never a branch in the pipeline.
- Order: `PART_ORDER`. Plugins open first, because their settings, Skills and content can only be read after that; undo runs the other way. A part that waits for a plugin or a project this adoption makes is planned again just before it is written.
- Public entry: `blueprintProvider` (its host port `AdoptionAccess` is all an owner is reached through) and `BLUEPRINTS_HOME_TABLES` (including `forgetProject` for project deletion) of `@molis-ai/molis-work-service-blueprints` (internal `AdoptionStore` stays package-private).
- Ready-made scenes: the library says of each which plugins it opens, where it goes (`place`), what it asks (`ask`) and whether this space still holds it (`in_use`: it was adopted here and not undone, whatever was switched off since). The Assistant proposes one by its package; nothing of it is copied into a draft.
- Saved setups: one is the person's own record, synced with their account, never a package and never tied to the project it was read from. Reading a space writes nothing. What an owner does not offer is not in it; an owner that fails is named in `missed`, and the rest can still be saved. No account, key, chosen object or automatic start is ever part of one.
- What a call opens, it does not reach: the authority of a call is settled when it begins. Parts of a plugin opened by the same call stay `not_started`; the same request, made again, does them (`handleBlueprintHttp` makes that second call for the pages).
- Depends on: `@molis-ai/molis-work-contracts` for the action and settings contracts, `@molis-ai/molis-work-plugin-sdk` to validate blueprints and settings, `@molis-ai/molis-work-storage` to manage the blueprint database, `@molis-ai/molis-work-sync-journal` to record the blueprint's sync changes.
- Invariants:
  - A nested action keeps the caller's identity, project and grants. After it waits for the owner to return, it checks the grants again, then commits the progress of the matching step.
  - One adoption continues only within the scope confirmed the first time. A reconciling write uses the original call id and the original request. An undo first checks the version the owner returned when it wrote. When an item awaiting reconciliation meets a disabled or replaced original install, the original request is kept, and other items that have receipts can be restored first.
  - When a second blueprint in the same space still uses the same plugin, Skill state, role, setting layer or content, undoing the first keeps it. A blueprint that was only reused drops only its own link when it is removed.
  - A plugin the person switched off in this space is never switched on by a blueprint, and a plugin that is not on this computer is named, not installed.
  - What the person changed after the adoption stays. Settings, Skills and content are compared by the owner's revision; the role owner decides in its own transaction.
- Run after a change: `node scripts/run-tests.mjs --jobs 1 tests/blueprint-adoption-owners.test.ts tests/blueprint-adoption-service.test.ts tests/blueprint-adoption-contract.test.ts tests/blueprint-saved-setups.test.ts`.
- Related handbooks: [Blueprint contract](../../specs/scene-and-page-contract/spec.md#7-保存与恢复), [Plugin settings adoption](../../specs/onboarding-coverage/spec.md#13-第-38-批--插件配置采用).
