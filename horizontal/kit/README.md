# AI kit aggregation

Computes the AI kits in this scope (plugin packages, kits built into Molis Work, your roles) on demand. It finds each owner's reporting actions through the caller's own action catalog and calls each one once. It stamps every entry with its source and owning kit from the registry and install records, then reads each kit's status from the entries in the kit. It stores nothing and aggregates again on every call.

Package name: `@molis-ai/molis-work-service-kit`. A workspace-internal package, assembled by the Host into `kit.catalog.list`.

## A typical call

The person opens “AI kits”. The Host's `kit.catalog.list` (`system.kit`) hands the caller and the caller's own client to `gatherKit`. The aggregator lists only reporting actions, by two contract types (`KIT_REPORT_INPUT_TYPE`, `KIT_REPORT_OUTPUT_TYPE`). A Host client passes `discoverMatching`, which projects only those rows and does not list the whole catalog; any other client falls back to one `discover` call and then picks. Every time, it reads who is present and who is available, so disabling a plugin or revoking a grant shows up in the next aggregation right away (C-09; aggregation results are not cached, because the usage and Skill files in the entries have no change signal). It calls each reporter once, in parallel (the platform sets no wall-clock cutoff; the calls cancel with the caller's signal). The plugin install service supplies the kit header. Skills, prompts and roles, Agent tools, Characters, project MCP, connection MCP and external access each report their own entries. A plugin's own reporter reports only the prompts, roles and MCP in its own install. The aggregator stamps the entries and assembles the kits (prompts hang under their role; those with no owning role hang under the “Personal assistant” row; tools are computed from the `host_tools` of the roles in the kit). It then reads whether each kit is in use, needs attention, disabled, uninstalled or unreadable.

## Where to read the code

| File | Purpose |
| --- | --- |
| [src/index.ts](src/index.ts) | `gatherKit`, `KIT_SYSTEM_REPORTERS` (who may speak for another's source and kit), stamping, kit assembly and kit status |

The contracts are in `@molis-ai/molis-work-contracts/platform/kit-report` (the reporting protocol and entry shapes) and `@molis-ai/molis-work-contracts/services/kit` (`kit.catalog.list`, kits and export files). The Host wiring and the Host's own reporters are in [apps/local-host/src/kit-actions.ts](../../apps/local-host/src/kit-actions.ts), [apps/local-host/src/kit-mcp-reports.ts](../../apps/local-host/src/kit-mcp-reports.ts) and [apps/local-host/src/agent-definitions/kit-report.ts](../../apps/local-host/src/agent-definitions/kit-report.ts).

Each reporter owns its list of entries, roles, tools, places and descriptions. The catalog carries the complete declaration and checks that sources and management links belong to the reporting authority.

## Local development

Run these commands from the **repository root**, with Node.js 24+ and the pnpm the repository configures.

```bash
pnpm --filter @molis-ai/molis-work-service-kit typecheck
pnpm --filter @molis-ai/molis-work-service-kit build
```

## Development requirements

- Owns: discovering reporters, calling them in parallel and honoring caller cancellation, stamping from the registry and install records, assembling kits, computing the kit that holds each tool, reading kit status, and writing failures and dropped entries to `issues`.
- Does not own: the facts of any entry (Skills, prompts, roles, tools, MCP and the kit header each belong to their owner), storage, granting permissions, export and import (each part goes through its owner's own actions), and UI.
- Public entry: `@molis-ai/molis-work-service-kit` (`src/index.ts`, exported through `dist`); contracts `@molis-ai/molis-work-contracts/platform/kit-report` and `@molis-ai/molis-work-contracts/services/kit`.
- Depends on: `@molis-ai/molis-work-contracts`. Direction: depends on the contracts only; reads no owner's database or files ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants: (security invariant [S-kit-catalog](../../docs/system/security-invariants/S-kit-catalog.md))
  - It uses only the caller's own client: a reporter the caller cannot see is not called; reporters are discovered by contract type, and no list of names is kept.
  - The aggregator stamps source and owning kit and does not trust what a reporter claims about itself: every entry from a plugin reporter is stamped as that plugin's own install; a system provider is trusted only when `KIT_SYSTEM_REPORTERS` names it and no plugin install stands behind it, and only within the classes, sources and kits allowed for its row.
  - `manage.href` may point only to the reporter's own place: a plugin only to its own `/plugins/<plugin_id>`, a system provider only to Host settings; anything else is dropped.
  - When one reporter fails or times out, only the kits it could be in read as `unknown`; other kits are unaffected.
  - A kit has no switch; its status is read only from plugins and entries. It stores nothing and adds no usage table.
- Run after a change: `node scripts/run-tests.mjs tests/kit-catalog.test.ts tests/kit-export.test.ts tests/security-invariants-kit-catalog.test.ts tests/capability-pack-contract.test.ts`
- Related handbooks: [specs/capability-pack/contract-design.md](../../specs/capability-pack/contract-design.md) section 4; for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).
