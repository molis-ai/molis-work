# Capabilities: Five Effect Classes & Who Can Call

The unified action service (`ActionService`) is the sole directory of system capabilities, plugin actions, MCP tools, and connectors. Never create a second capability table or tool list for a plugin.

[Package identity and replacement consent](authoring.md#package-and-install)

## Fields Describing Each Action

State transitions always flow through write actions, authorization, and pre-write checks; action references in a state machine are static declarations ([state-machine.md](state-machine.md)).

| Field | Meaning |
| --- | --- |
| `audiences` | Who can discover and call it: `user`, `agent`, `workflow`, `mcp`, `plugin`. |
| `effect` | Required. Real consequence of calling it: `read` (read-only), `local_write` (reversible/rebuildable local change), `exec` (spawns a local process), `external_send` (leaves the Home irreversibly), or `destructive` (unrecoverable deletion). |
| `plugin: false` | Exclude from plugin-to-plugin discovery even if offered to `agent`. |
| `space` | Optional. `personal`: touches personal-space data (allowed by default only for plugins enabled in Personal Space). `home`: touches Home-wide data such as connected accounts or Shelf (allowed only for Home-enabled surfaces; project plugins are refused). Decided by `UnifiedPermissionService`, so do not also write `plugin: false`. |

The platform never infers `effect` from a name — a missing or unknown value is a Manifest error. In `createActionDefinition(id, shape, ...)`, `shape` is `"query"` or one of the five effect classes. Match the real consequence: removing a tag or moving to recoverable trash is `local_write`; permanent deletion is `destructive`. `destructive` and `external_send` actions cannot declare `undo`. `external: true` (content leaves the Home) is distinct from `external_send`.

Actions with the `agent` audience are visible to plugins except `external_send`, `destructive`, or `plugin: false`.

## Authoring Rules (All Plugins)

- Register new actions once with SDK `defineAction` so UI, workflows, Agents, and authorized MCP share one handler ([SDK guide](../../packages/plugin-sdk/README.md), [Host wiring](host.md)).
- Declare truthful `effect` and complete input/output schemas (omitted fields are invisible to callers; runtime `output_schema` never vetoes completed effects or paid AI results, and `additionalProperties: false` locks are retired).
- Read trusted actor, project, and installation identity from `ActionCallContext` — never from business input.
- Writes credited to a Runtime session declare `authorship: "session"` and read `caller.audit_actor_id`.
- Handlers waiting on models or external services declare `scheduling: "concurrent"`, call `await caller.beforeEffect()` after waiting, and commit against the originally read revision.
- **Same-partition `scope_default` & permanent grants**: Enabled plugins in a partition call other enabled plugins, tools, platform services, and connected MCPs by default (`via: "scope_default"`) under their existing authority outside `C-01..C-12` floors (no `capabilities.consumes` allowlist). Grants persist permanently under `plugin:<plugin_uuid>` across uninstall/reinstall and stop immediately only on `once` or manual revocation (`C-09`).
- **Platform services**: The Host checks `service:<Manifest permission>` against its single service table (`apps/local-host/src/plugin-service-permissions.ts`). Reads and ordinary local writes (including `model:invoke`, `agent:run`, image generation) pass via `scope_default`; services running local processes (`exec`) or sending externally (`external_send`: `sources:*`, `connections:use`, `materials:fetch`) require the calling plugin itself to declare and hold that install-time grant. Calling another plugin's action that exercises such a service requires the caller to hold the grant too (otherwise `actions.plugin_permission`).
- **Single-action disable**: A person can disable one specific foreign action for a plugin in a space (stored as an explicit deny for `action:<capability_id>` returning `actions.plugin_permission` without revoking sibling actions). Reinstalling or re-enabling does not clear an explicit deny — handle it like any unavailable action.

<a id="declare-bounded-delegation-scope"></a>
## Declare Bounded Delegation Scope

Actions that cannot fix a target or verify ownership before writes declare `action.delegation: "confirmation-only"`, forbidding reusable auto-delegation while still permitting direct human confirmation (outer actions wrapping them must also declare it). Only an `undeclared` extraction enters exact full-argument authorization; `confirmation-only` and bounded-declaration failures stay on confirmation.

For bounded auto-delegation, declare finite string targets, individual side effects, and version/idempotency `control_fields` in `action.delegation`. Top-level business fields map cleanly to single operations; move/relation fields are both target and side effect and cannot hide in `control_fields`. Omitting a target requires an explicit constant `default_value` (never dynamic lookups). Display titles (`title_text`, `empty_title`) must be non-literal `TextRef` values from the provider's locale pack.

Call SDK `extractActionDelegation` after input schema validation; field presence (including `false` and `""`) activates an operation, and every active operation must fall inside the granted row. Extraction never substitutes for pre-write ownership, project, revision, and currency checks. Display titles reuse `presentation.values` in owner batches without reading bodies. See [bounded delegation contract](../../specs/agent-approval/delegation-contract-design.md).

## Sandbox & Paid Calls

- In the Isolated Test Sandbox, foreign writes never touch real project data; only installed plugins invoke live project actions.
- Keep paid or quota-limited calls (models, external APIs) behind explicit user-triggered operations — never trigger them automatically on page load.

## Invocation Identity & Limits

A plugin invokes as `plugin:<plugin_uuid>`, displayed by name in history. Grants persist permanently across uninstall/reinstall and halt immediately on manual revocation (`C-09`), with zero artificial platform micro-caps or version-fingerprint invalidation.

Published operations register once as public actions; `execution.cost` reflects real effects without measuring usage or granting authority.

## Bounded Model Calls & Cancellation

Follow the [Prologue AI Skill](../molis-prologue-ai/SKILL.md). Plugins use `services.model` / `services.agents`; Host code uses `hostTextGeneration`. Never copy test adapter setup into a handler.

Capability calls can narrow execution with `{ signal, before_effect }` without overriding `plugin_caller`. Use SDK `createExecutionLifetime` for cooperative cancellation, deadlines, and repeated ownership checks (`monitor.check()` cancels on synchronous throw; pass its signal to async waits; call `assertActive()` before committing; dispose in `finally`). Never turn cancellation/closure into an ordinary error, and never auto-replay a paid call with an unknown outcome.

### Make Action Results Readable

Declare `action.result_view` beside the action: `summary` describes the real outcome, `title_pointer` and `text_pointer` extract title/text via JSON Pointers, and `link: { label, href_template }` links to the object (substituting URL-encoded `{project_id}` and `{/output/field}` only). See [public SDK guide](../../packages/plugin-sdk/README.md#展示动作结果). Never mutate business outputs solely for UI or branch on plugin IDs in Host code.
