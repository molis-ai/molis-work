# Blueprint adoption

Saves a blueprint draft, previews the effect of each setting, and writes to each settings owner within the scope the person picked. After the person reopens it, the adoption can continue, and the person can undo the changes this adoption still holds.

## Development requirements

- Owns: saving drafts, adoption records and per-item progress in `home/home.db` (`BLUEPRINTS_HOME_TABLES`), and coordinating preview, continue and undo.
- Does not own: projects and plugins keep their own settings; install, grant and external publish each go through their original entry.
- Public entry: `blueprintProvider`, `createBlueprintsService`, and `BLUEPRINTS_HOME_TABLES` (including `forgetProject` for project deletion) of `@molis-ai/molis-work-service-blueprints` (internal `AdoptionStore` stays package-private).
- Depends on: `@molis-ai/molis-work-contracts` for the action and settings contracts, `@molis-ai/molis-work-plugin-sdk` to validate blueprints and settings, `@molis-ai/molis-work-storage` to manage the blueprint database, `@molis-ai/molis-work-sync-journal` to record the blueprint's sync changes.
- Invariants:
  - A nested action keeps the caller's identity, project and grants. After it waits for the owner to return, it checks the grants again, then commits the progress of the matching step.
  - One adoption continues only within the scope confirmed the first time. A reconciling write uses the original call id and the original request. An undo first checks the version the owner returned when it wrote. When an item awaiting reconciliation meets a disabled or replaced original install, the original request is kept, and other items that have receipts can be restored first.
  - When a second blueprint has already reused a setting at the same layer, undoing the first keeps that value. A blueprint that was only reused drops only its own link when it is removed.
- Run after a change: `node scripts/run-tests.mjs --jobs 1 tests/blueprint-adoption-service.test.ts tests/blueprint-adoption-contract.test.ts`.
- Related handbooks: [Blueprint contract](../../specs/scene-and-page-contract/spec.md#7-保存与恢复), [Plugin settings adoption](../../specs/onboarding-coverage/spec.md#13-第-38-批--插件配置采用).
