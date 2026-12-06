# Capabilities: five effect classes and who can call

The unified action service (`ActionService`) is the only directory of system capabilities, installed plugins' actions, MCP and connectors. Do not create a second capability table or tool list for a plugin.

[Package identity and replacement consent](authoring.md#package-and-install)

## Three fields describe each action

State transitions still go through write actions, authorization, and pre-write checks. Action references in a state machine are static declarations; see [state and transitions](state-machine.md).

| Field | Meaning |
|---|---|
| `audiences` | Who can see and call it: `user`, `agent`, `workflow`, `mcp`, `plugin`. |
| `effect` | Required. What calling it does: `read` (read only), `local_write` (changes local data that can be changed back or rebuilt), `exec` (starts a process on this computer), `external_send` (sends something out of the Home; cannot be taken back) or `destructive` (deletes what cannot be recovered). |
| `plugin: false` | Do not offer it to generated plugins, even if it is available to an agent. |
| `space` | Optional. `personal`: reads or writes the person's own things (kept in the personal space); a plugin passes by default only if it is enabled in the personal space. `home`: reads or writes the person's Home-wide things (connected accounts, the Shelf, and so on); a plugin passes only if it is enabled in the Home, and a project's plugin is refused. The unified permission service decides it, so you do not also write `plugin: false`. |

The platform never infers `effect` from a name: a missing or unknown value is a Manifest problem. In `createActionDefinition(id, shape, …)`, `shape` is `"query"` or one of the five classes above. Write the real consequence: removing a tag or moving to a recoverable trash is `local_write`; a real delete with no way back in the product is `destructive`. `destructive` and `external_send` actions cannot declare `undo`. `external: true` (content leaves the Home) is a separate field and does not mean `external_send`.

An action with the `agent` audience is also offered to generated plugins, except if it is `external_send` or `destructive`, or specifies `plugin: false`. Those two classes are never offered to plugins.

## First-party plugins

- Register new actions in the shared directory. UI, workflows, agents and MCP use the same handler. Define the action with SDK `defineAction`; see the [SDK guide](../../packages/plugin-sdk/README.md) and step 12 of [Host wiring](host.md).
- Declare the `effect` for actions that change data. Use `plugin: false` or omit the `agent` audience for actions that should not be automated.
- Complete the input and output schemas. Generated plugins, agents and MCP all use them to call and validate; a field absent from the schema is unavailable to those callers.
- Read trusted actor, project and installation identity from the context, never business input.
- A write credited to a Runtime session declares `authorship: "session"`. MCP calls must carry a stable session; read authorship from `caller.audit_actor_id`.
- Handlers that wait for a model or another service declare `scheduling: "concurrent"`. After the wait, `await caller.beforeEffect()` and commit against the version originally read.
- Decision 70 target (`113-3`/`113-5`): within an enabled partition, plugins invoking other enabled plugins, tools, platform services, or connected MCPs default to allow (`via: "scope_default"`) under the caller's existing authority outside Bucket C floors (no `consumes`/micro-permission allowlists); grants persist permanently under `plugin:<plugin_uuid>` across uninstall/reinstall, and runtime `output_invalid_after_effect`, `additionalProperties: false` locks, and version/fingerprint revocations are retired.
- Platform services (batch 113 P3): the Host asks `service:<Manifest permission>` with the effect its one service table gives (`apps/local-host/src/plugin-service-permissions.ts`). Reading and ordinary local writes (`model:invoke`, `agent:run`, image generation included) pass on `scope_default`; a service that runs a command or local tool (`exec`) or sends out (`external_send`, such as `sources:*`, `connections:use`, `materials:fetch`) passes only on what your plugin holds: declared in the Manifest and granted at install, never asked mid-run. One general step records it in the unified permission service: the person installing, enabling or adding the plugin in a space; a Home-level plugin, shipped or installed alike, by its own Manifest in the Home scope when this Home first turns it on. One the person turned off stays off, and enabling again does not reopen it. Calling another plugin's action that names such a permission likewise needs your plugin to hold it; without it the action shows as unavailable and the call is refused with `actions.plugin_permission`. Billed services do not ask the caller again: the action's declaration is what the gateway shows and checks for people, Agents and clients.
- One action the person turned off (batch 113 P3, U8): the person can turn off a single action of another plugin for your plugin in a space. That is stored as a deny for `action:<capability_id>` under your plugin; the call is refused with `actions.plugin_permission` and the provider never runs, while every other action in the space still passes on `scope_default`. Reinstalling or re-enabling does not clear it; only the person turning it back on does. Treat that refusal like any other unavailable action.

## Declare bounded delegation scope

Actions that cannot fix a target or verify ownership before business writes declare `action.delegation: "confirmation-only"`. This forbids reusable auto-delegation without blocking calls confirmed by a person; outer actions that indirectly invoke such entries must also declare it. Only an `undeclared` extraction result can enter exact full-argument authorization; `confirmation-only` and other bounded-declaration failures stay on confirmation. Preparation, granting, and execution handle this consistently without guessing by plugin name.

A plugin can declare finite string targets, individual side effects, and version/idempotency `control_fields` in `action.delegation`. The input must be a closed top-level object where each business field belongs to only one operation; move or relation fields are both target and side effect and cannot hide in `control_fields`. Omitting a target is allowed only with a constant `default_value` explicitly declared by the owner; dynamically read current associations cannot serve as authorization. Display names use the provider's locale pack: target/operation `title_text` and empty-string target `empty_title` must be non-literal `TextRef` values, and an empty label never substitutes for allowed values.

Run SDK `extractActionDelegation` only after original schema validation; field presence activates an operation (including `false` and `""`), and every active operation must fall within the granted row. Extraction is not authorization: execution still checks the owner's object, project, version, installation, and pre-write currency. If declared but the call omits a target or passes an unsupported value, keep confirmation instead of falling back to full-argument matching. Display titles reuse `presentation.values` in owner batches without reading bodies and never replace pre-write owner checks. Pages' non-empty Goal currently lacks final owner validation and supports auto-scope only for explicit unlinked `""`; see [bounded delegation contract](../../specs/agent-approval/delegation-contract-design.md).

## Generated plugins

- Use only directory capabilities approved at installation. Installation grants the reads; it lists writes individually. Irreversible actions do not appear.
- A design can use a plugin the catalog marks not yet enabled. The platform asks for approval before build. If the person declines, the lead designer revises without it. Prefer an enabled provider that can do the same job.
- In trial and acceptance, all foreign writes return a valid stand-in matching the output schema; they do not touch real data. Only installed plugins make those real calls. Examples and acceptance assert structures or data the plugin itself retains, not another owner's live results.
- Reads in examples also return stand-in data; assert a subset rather than an exact result. The stand-in creates one list record, strings are `示例`, numbers use their minimum and enums use their first value.
- Keep paid or quota-limited calls, such as models, behind a user-triggered operation. Never put them in a query that automatically runs when a page opens.

## Invocation identity and limits

A plugin calls as itself (`plugin:<plugin_uuid>`), identified by display name in history. Grants persist permanently across uninstall/reinstall and stop immediately only on manual revocation (`C-09`), with no platform micro-caps or version-fingerprint invalidation.

Published `contract.operations` register once as public actions; do not maintain a separate MCP or action list. The Host reflects `execution.cost` from real effects and dependencies. A cost declaration neither measures usage nor grants authority. Same-partition reads and local writes follow `scope_default` without version/fingerprint re-grants; only Bucket C external/destructive effects prompt.

## Bounded model calls and cancellation

Use the [Prologue AI Skill](../molis-prologue-ai/SKILL.md). Business code takes only the port the Host provides; the Host uses `hostTextGeneration` for structured output, progress and receipts. Coding's short drafting and Cognia's knowledge generation use the same Home Runtime. Do not copy adapter construction from tests into a button handler.

A Host Capability call can narrow execution with `{ signal, before_effect }`. The SDK preserves the signal; the Host exposes it in the invocation and keeps checking the original identity. These options cannot override `plugin_caller`. After any external wait, still check the business revision and permission to commit. Progress is not a verified result. Unreported usage is not zero.

For cancellation, deadlines and repeated ownership checks within one process, use SDK `createExecutionLifetime`. A synchronous error from `monitor.check()` cancels the operation. Pass its signal to the external wait, call `assertActive()` before the business transaction or compare-and-set, and dispose in `finally`. A lifetime grants no permission, does not replace `beforeEffect`, and owns neither durable state nor retry policy. Images' cancellation monitor is a real example. Cancellation, closure and lost leases do not become ordinary failures. Never replay a paid request whose outcome is unknown.

### Make action results readable

Declare `action.result_view` beside the action. `summary` states the actual business result; `title_pointer` and `text_pointer` read the original result's title and text using JSON Pointers. `link: { label, href_template }` points to the original object on this site. The template replaces only `{project_id}` and `{/output/field}`; each substituted value is URL-encoded separately. The [public SDK guide](../../packages/plugin-sdk/README.md#展示动作结果) describes examples, long results, history and missing values. Do not change a business result for the UI or create Host branches for individual plugin IDs.
