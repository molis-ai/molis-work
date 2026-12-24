# Public types and protocols

`@molis-ai/molis-work-contracts` defines the shared public types, schemas and pure parsing rules for Modules, Services and the Platform. It has zero workspace dependencies, no database or network clients, and no business implementations.

Public subpaths are defined by `exports` in [package.json](package.json). Rules here are contract (enforced by the Host) unless marked as guidance. Repository-internal rules live under [In this repository](#in-this-repository).

## Key subpaths

| Path | Purpose |
| --- | --- |
| [src/modules/artifacts.ts](src/modules/artifacts.ts) | Artifact record and reference contracts |
| [src/services/work-line.ts](src/services/work-line.ts) | Pure work-line task indexing, event grouping and ordering (shared by browser and server `services/mainline`) |
| [src/services/account.ts](src/services/account.ts) | Central account DTOs and `AccountView` generated from the Auth schema (see [central account service](../../docs/horizontal/account.md)) |
| [src/services/material-formats.ts](src/services/material-formats.ts), [src/services/conversation-attachments.ts](src/services/conversation-attachments.ts) | Shared file extension tables and picker size hints (server still validates actual files) |
| [src/platform/actions.ts](src/platform/actions.ts), [src/platform/action-errors-and-client.ts](src/platform/action-errors-and-client.ts) | Action protocol, catalog queries, client binding and nested authorization checks |
| [src/platform/action-types-meta.ts](src/platform/action-types-meta.ts) | `InferActionInput`, `FlatUnion`, `bindActionHandler`, `inputSchemaFor` |
| [src/platform/action-errors-and-client.ts](src/platform/action-errors-and-client.ts) | `ActionError`, `ACTION_ERROR_KINDS`, `defineErrorCodes`, `platformErrorKind` |
| [src/platform/plugin.ts](src/platform/plugin.ts), [src/platform/plugin-core-specs.ts](src/platform/plugin-core-specs.ts) | Plugin run protocol, `PluginHostServices`, Manifest declarations, `PluginDatabase`, `PluginOwnerFiles*`, `PluginActionClient` |
| [src/platform/plugin-capability-specs.ts](src/platform/plugin-capability-specs.ts), [src/platform/plugin-core-specs.ts](src/platform/plugin-core-specs.ts) | Plugin route contracts and `PLUGIN_PACKAGE_FILES` / `CONTENT_PACKAGE_FILES` (no version numbers or runtime signatures) |
| [src/platform/json.ts](src/platform/json.ts) | `JsonValue` and `JsonSchema` |
| [src/platform/app-host.ts](src/platform/app-host.ts) | Host client and `HostPluginCaller` (`project_id: string | null`) |
| [src/platform/loopback.ts](src/platform/loopback.ts) | Single source of loopback and LAN-only hostname checks/constructors (`isLoopbackHostname`, `isLocalOnlyHostname`, `loopbackOrigin`, `DEFAULT_HOST_PORT`) |
| [src/platform/local-process.ts](src/platform/local-process.ts) | C-06 `launch` / `redirect` environment lists and `hostChildEnvironment` / `inheritableEnvironment` / `absoluteSearchPath` |
| [src/platform/refresh.ts](src/platform/refresh.ts) | Shared `PageRequest` and `Page<T>` (`next_cursor`, `omitted`) |
| [src/platform/state-vocabulary.ts](src/platform/state-vocabulary.ts), [src/platform/ui-core-types.ts](src/platform/ui-core-types.ts) | Shared state vocabulary and `STATE_RING_FAMILIES` |
| [src/platform/ui-surface-types.ts](src/platform/ui-surface-types.ts), [src/platform/ui-core-types.ts](src/platform/ui-core-types.ts) | `TextRef`, `OwnedTextRef`, appearance/language file types (`UI_FORMAT_VERSIONS`) and UI environment snapshot |
| [src/platform/presentation.ts](src/platform/presentation.ts), [src/platform/composer.ts](src/platform/composer.ts), [src/platform/kit-report.ts](src/platform/kit-report.ts) | Presentation declarations, unified composer source schemas and AI kit report protocol |
| [src/platform/notifications.ts](src/platform/notifications.ts) | Kinds of notification a plugin or the platform declares, their four levels, and what a plugin says when something happened or is over |
| [src/platform/plugin-memory.ts](src/platform/plugin-memory.ts) | The memory categories and cards a plugin brings, and the categories of others its AI asks to read |
| [src/platform/settings.ts](src/platform/settings.ts), [src/platform/blueprints.ts](src/platform/blueprints.ts) | Settings read/write contracts and blueprint body types |

Executable validation and helpers live in `@molis-ai/molis-work-plugin-sdk` (`parsePluginManifest`, `inspectActionDeclarations`, text diffing, `bindPluginActionRoute`, `bindOwnerPluginAction`, UI text formatting, presentation and sync declaration parsing).

## A typical call

Import by explicit domain subpath (for example `@molis-ai/molis-work-contracts/modules/artifacts` or `@molis-ai/molis-work-contracts/platform/plugin`). There is no root barrel re-exporting all internals.

## In this repository

### Local development

Run from the repository root (Node.js 24+ and pnpm):

```bash
pnpm --filter @molis-ai/molis-work-contracts typecheck
pnpm --filter @molis-ai/molis-work-contracts build
node scripts/run-tests.mjs tests/plugin-authoring.test.ts
```

## Development requirements

- Owns: public contract subpaths of Modules, Services and the Platform: types, schemas, constants and pure payload rules.
- Does not own: business logic, databases, network clients, App/plugin implementations, manifest parsing, declaration checkers, diff computation or sync error subclasses.
- Public entry: `@molis-ai/molis-work-contracts` (`package.json` `exports`; no deep imports into `src/`).
- Depends on: zero workspace packages ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md) section 2).
- Invariants:
  - Public contract actions keep a hand-written interface pinned with `inputSchemaFor<I>()` (or `inputSchemaFor<FlatUnion<I>>()` for flat discriminated unions). Package-internal actions infer input types from the schema ([one schema per action input](../../skills/molis-plugin-dev/authoring.md#one-schema-per-action-input)). Only four legacy sites omit the wrapper (`platform/intake-file-types` comparison/resume and preview, and `platform/work-schedule-types` `run.control`).
  - Action `effect` is required (`EFFECT_CLASSES`); irreversibility is determined only by `isIrreversible(effect)` (`external_send` or `destructive`), never guessed from IDs.
  - `objectSchema` stays internal (`platform/shared-helpers.ts`). Schema constants consumed for literal types stay literal; check-only schemas may use `ActionSchema`. Update producers, consumers, Skills and handbooks together on contract changes ([CONTRACT-CHANGES.md](../../docs/system/CONTRACT-CHANGES.md)).
  - `ActionError` carries `<code>`, `<message>` and optional `kind` / `details` (`<owner>.<reason>`). Platform codes are listed in `ACTION_ERROR_KINDS` (kind only; HTTP status comes from SDK `actionHttpStatus`). Owner codes use `defineErrorCodes`. `ActionAvailability` refusal branches may carry `kind`.
  - `TextRef` omits `owner` (rejected by `TEXT_REF_SCHEMA`); `OwnedTextRef` adds `owner` bound from a trusted catalog.
  - Closed `expected_*` conflict allowlist (Decision 88 / D6): only **permission grants (`grant`)**, **protected person acceptance decisions (`S-acceptance-person-decides`)** and **concurrent `C-12` cloud multi-device sync conflicts** refuse local writes on stale `expected_version` / `expected_revision` / `expected_content_hash`. All other single-machine writes treat `expected_*` (when present, e.g. `renameProject`'s `expectedDisplayName` or `/platform/settings`) only as an observation or merge baseline; `beforeEffect()` enforces cancel/revoke write fencing (`C-09`).
  - Lists use `PageRequest` and `Page<T>` (`next_cursor: null` on the last page; `omitted` counts rows excluded with no page). `ActionSubjectContext` reports `truncated` and optional code-point `omitted`. `knowledge.locate` honors `max_data_chars` and reports omitted sections.
  - Subject state uses `molis.subject-reference.v1` input and `molis.subject-state.v1` output (`deleted` means the currently authorized owner confirms absence, not a permanent tombstone; no body or read grant).
  - `memory.learning.enqueue/run/form` are plugin-only, concurrent, metered commands exchanging Session/Run/task refs. Passing `permissions: []` does not grant general memory writes: calls still pass caller, registration, grant, frozen Run recipe and policy checks. `assert_memory_sources_current` only tightens sources and never enters JSON or storage.
  - `AgentMemoryRecallFact.retrievals` may include redacted SDK `attempts` and `cost` in snake_case without bodies or paths; absent figures stay absent and `unknown` / `complete: false` never become zero or success.
  - `ActionCallContext.query_only` combines by logical OR across bound clients; the Kernel validates against the currently registered definition.
  - `ActionCallContext.judgment_use` is set only by the Host on a call made to answer a judgment use; such a call is never the person acting directly (`isDirectHuman`).
  - `ActionCallContext.assert_authority_current` is Host-issued and synchronous, never read from business input, MCP `_meta` or run state. `retainBackgroundAuthority(additionalPermissions?)` only narrows existing permissions; what it returns may offer `forTargets(references, options?)`, the same caller's authority over other actions the accepted work calls, asked of the entry that accepted it; `PluginExecutionControl` never strips the parent tail check.
  - `PluginOwnerFiles*` requires action read permission inside actions, or active install + `storage:private` + file grants outside; write callbacks expire on return, throw or settlement.
  - `PluginStartContext.provider_id` separates provider ID from install ID. `services.artifacts` and `services.ownerFiles` may be absent on Home.
  - `PluginConsentRecord` holds only the three declared consents (default wiring, default input group, local folder); there is no cross-space project consent.
  - `services/skills` (`skillCatalogActions` on `system.skills`, `skillImportActions` on `plugin-install`) takes scope and operator strictly from call context. `SkillRef` carries only plugin UUID and Skill ID (no Skill versions, Decision 70); `SkillSelection` adds `install_id`. `ActionCallContext.named_skills` is Host-written.
  - `platform/kit-report` holds its own subpath (avoiding cycles with `services/skills`). `services/kit` (`kit.catalog.list`) reads kits live without storing bodies, credentials, endpoints or paths.
  - `platform/presentation` and `services/surface-composition` define `surfaces.compose`, `surfaces.correct` and `surfaces.candidates`. `UiSlotDescriptor` accepts foreign content only when `accepts_forms` is set. `CONTEXT_RELATION_TYPES` comes from `modules/context-ledger`.
  - Each plugin owns its own `src/contract.ts` (`./contract` subpath); `packages/contracts` does not re-export plugin contracts (`tests/plugin-contract-ownership.test.ts`). `./modules/*` holds only platform facts.
  - `platform/composer` schemas are compared verbatim by the SDK (`S-composer-source-call`).
  - `SyncReplicaAdapter.hasProjectChanges(projectId)` returns read-only unsettled state (returning unavailable/unsupported when attribution is unknown, never `false`). `SyncReplicaAdapter.locate(key)` returns local navigation only (same-origin, never remote auth/paths).
  - `SyncRoundSummary` (format 1) and `SpaceSyncProgress` are read-only hints, never receive receipts. `ProjectReplicaDefinition.beforeClear` validates inside the transaction before clearing rows.
  - `PluginModelClient` copies `images` before waiting, keeps real receipts in `execution`, and binds `validateResult()` to the calling action and `beforeEffect()`.
  - `agent.subagents.list.v1` separates raw `task` from `continuation_task`. `agent.session.{lifecycle.read,archive,unarchive}.v1` take a strict `[AgentSessionRef]` and derive ownership from Host authentication.
  - `subject_state_capture` / `provideSubjectState` and `disposeDispatch` stay in-process and never serialize into requests or history.
  - Pre-1.0 rule: contracts hold only current v1 shapes; change producers and consumers in place with zero migration shims.
- Run after a change: `node scripts/run-tests.mjs tests/action-input-types.test.ts tests/action-error-model.test.ts tests/plugin-manifest.test.ts tests/ui-text-ref-contract.test.ts tests/capability-pack-contract.test.ts tests/presentation-surface-contracts.test.ts`
- Related handbooks: [docs/platform/CONTRACTS-AND-OPERATIONS.md](../../docs/platform/CONTRACTS-AND-OPERATIONS.md), [specs/action-architecture/spec.md](../../specs/action-architecture/spec.md), [docs/system/PACKAGE-BOUNDARIES.md](../../docs/system/PACKAGE-BOUNDARIES.md), [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md), [docs/SSOT-MATRIX.md](../../docs/SSOT-MATRIX.md).
