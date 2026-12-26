# Projects and catalog facts (`@molis-ai/molis-work-module-projects`)

Owns project catalog records, lifecycle operations, project guidance, and workspace-scoped project lookups.

Contract: `@molis-ai/molis-work-contracts/services/projects` and `@molis-ai/molis-work-contracts/modules/projects`.

## Typical call

`apps/local-host` mounts this module against the single Home SQLite catalog database. Workbench routes, MCP context tools (`context_resolve`, `context_list_projects`, `context_create_and_bind`, `project_delete`), and plugin actions read or mutate project metadata solely through its public entry.

## Where to read the code

Public entry: [src/index.ts](src/index.ts). Never deep-import into `src/`.

| Path | Responsibility |
| --- | --- |
| [src/index.ts](src/index.ts) | Public module exports and `ProjectsModule` composition root |
| [src/project-service.ts](src/project-service.ts) | Project catalog records, plugin membership/versioning, removal history, and default plugin IDs |
| [src/workspace.ts](src/workspace.ts) | Project directory records, memberships, access checks, repair, and source links |
| [src/project-guidance.ts](src/project-guidance.ts) | Project guidance entries, revisions, proposals, and device-to-device replica sync |
| [src/runtime-settings.ts](src/runtime-settings.ts) | Which Agent runtime a project uses, with the receipt of each change (`project_runtime_settings`, `project_runtime_setting_receipts`) |
| [src/replication.ts](src/replication.ts) | Portable project and partition enablement sync owners and journal triggers |
| [src/recycle.ts](src/recycle.ts) | Project recycle bin state machine and idempotency receipts |
| [src/deletions.ts](src/deletions.ts) | Project deletion receipts and per-owner clean-up steps |
| [src/repository.ts](src/repository.ts) | Catalog schema DDL, repository port interfaces, and team project title drafts |
| [src/project-paths.ts](src/project-paths.ts) | Partition/project path derivation, reserved `personal` guard, and `project_root` helpers |
| [src/project-output.ts](src/project-output.ts) | Default output directory helpers and read-only catalog inspection queries |
| [src/sqlite.ts](src/sqlite.ts) | SQLite database interface, row decoders, transaction wrappers, and shared validation/event helpers |

## Integration and boundaries

- **Single write owner**: Project catalog identity, names, workspace references, and deletion tombstones belong here; plugins and UI hold only stable `project_id` references.
- **No fabricated personal fallback**: Team projects are never silently converted to personal scope (`D0002`).
- **Action authorization**: Deletions and irreversible changes flow through `UnifiedPermissionService` (`C-08`) and trusted actor identity injected by the Host (`C-01`).
- **Words & errors**: Errors expose stable `code` and `text_key` dictionary keys with English developer `message` (Decision 97).

## Local development

```bash
pnpm --filter @molis-ai/molis-work-module-projects typecheck
pnpm --filter @molis-ai/molis-work-module-projects build
node scripts/run-tests.mjs tests/project-guidance-store.test.ts tests/project-guidance-actions.test.ts tests/project-guidance-sync.test.ts
```

## Development requirements

- Owns: project catalog records, project guidance state, the Agent runtime each project uses, and project-level directory/reference metadata.
- Does not own: plugin databases, model runtime state, permission grants, or UI shell rendering.
- Public entry: `@molis-ai/molis-work-module-projects` (`dist/`).
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-sync-journal` per [docs/system/PACKAGE-BOUNDARIES.md](../../docs/system/PACKAGE-BOUNDARIES.md).
- Invariants:
  - Single write owner for project catalog identity, names, workspace references, and deletion tombstones.
  - Team projects are never silently converted to personal scope (`D0002`).
  - Deletions and irreversible changes flow through `UnifiedPermissionService` (`C-08`) and Host-injected caller identity (`C-01`).
  - Errors expose stable `code` and `text_key` dictionary keys with English developer `message` (Decision 97).
- Run after a change: `node scripts/run-tests.mjs tests/project-guidance-store.test.ts tests/project-guidance-actions.test.ts tests/project-guidance-sync.test.ts`
- Related handbooks: [docs/SSOT-MATRIX.md](../../docs/SSOT-MATRIX.md), [docs/system/HOME-DATA.md](../../docs/system/HOME-DATA.md).
