# Home appearance

The Local Host assembles one appearance service for each Home. Appearance reads and writes go through the two Home actions of `system.appearance` (`appearance.selection.get`, `appearance.selection.apply`). The service reads the built-in version through the Design System's resource registry, and validates it and builds the effective projection through the Plugin SDK.

## Development requirements

- Owns: the Home's appearance selection (one `appearance_selection` row in `home.db`), and the most recently used language that work without a page reads.
- Does not own: workbench drawing, page language, device theme and density, web fonts, and models.
- Public entry: `@molis-ai/molis-work-service-appearance`. The action contract is in `@molis-ai/molis-work-contracts/platform/ui`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-design-system`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`, `@molis-ai/molis-work-sync-journal`.
- Invariants:
  - Setting a value is idempotent and the last write wins. There is no revision number, receipt or undo ledger (113 ⑩); undoing means setting the original value again. `selection_json` and the personal-space sync log `sync_json` are replaced in the same transaction.
  - A write runs inside a transaction. After it reads the current row, it checks again that the call is not cancelled, the grant is not revoked and the Home is still open. A cancelled or revoked call writes nothing (C-09).
  - A value that cannot be read is shown as the baseline and reported as `appearance.state_unreadable`; it is not rewritten. The next write overwrites it and repairs it. A selection whose definition is unavailable falls back to the baseline and reports a problem; the selection in the database is left alone.
  - `config/ui-locale.json` records only the language the person used last. The entry point provides the available languages and the default, and decides when to update the record.
- Run after a change: `node scripts/run-tests.mjs tests/appearance-owner.test.ts`.
- Related handbooks: [Batch 16 B/C runtime wiring contract](../../specs/font-and-skin-system/bc-runtime-contract.md).
