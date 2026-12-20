# Projects and catalog facts (`@molis-ai/molis-work-module-projects`)

Owns project catalog records, lifecycle operations, project guidance, and workspace-scoped project lookups.

Contract: `@molis-ai/molis-work-contracts/services/projects` and `@molis-ai/molis-work-contracts/modules/projects`.

## Typical call

`apps/local-host` mounts this module against the single Home SQLite catalog database. Workbench routes, MCP context tools (`context_resolve`, `context_list_projects`, `context_create_and_bind`, `project_delete`), and plugin actions read or mutate project metadata solely through its public entry.

## Where to read the code

Public entry: [src/index.ts](src/index.ts). Never deep-import into `src/`.

| Path | Responsibility |
| --- | --- |
| [src/index.ts](src/index.ts) | Public module exports and service factories |
| [src/project-guidance.ts](src/project-guidance.ts) | Reading, drafting, and confirming project guidance |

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

- Owns: project catalog records, project guidance state, and project-level directory/reference metadata.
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
