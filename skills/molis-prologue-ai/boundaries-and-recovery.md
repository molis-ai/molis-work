# Permissions, Execution Resilience, Recovery & Runtime Boundaries

## 1. Unified Permissions, `scope_default` & Explicit Boundaries

- **Long-lived grants via `UnifiedPermissionService`**: Record grants from the person's actions exclusively through `UnifiedPermissionService`. Remembered rules, MCP connections, and directory grants survive runs, restarts, upgrades, and reinstalls until `once` expires or the person manually revokes them (`C-09`); environment or inode changes never invalidate grants. Scheduled tasks, background jobs, workflows, and Coding all share the same permission service across time — **never build a private `*-authority.ts`, grant, approval, or TTL table**.
- **Same-partition `scope_default` & Feed exception**: Within one partition, enabled plugins, tools, platform services, Skills, and connected MCP capabilities are allowed by default under the plugin's grants (`via: "scope_default"`), gated only by `C-01..C-12`. Subagents and background jobs inherit their parent's enabled capability set without ever widening it. **Explicit exception**: Reading external private-account Feed items is **not** covered by `scope_default` — same-partition plugins must explicitly declare Feed read permission.
- **Public web fetch, web search & speech transcription are read-only**: Classify public web fetch (`web_fetch` / `materials:fetch`), web search (`web_search`), and speech transcription as `read` effects with **zero per-call approval popups**, while strictly enforcing `C-04` SSRF protections (blocking private/intranet/cloud-metadata destinations and validating redirects) and the network toggle. A human-pasted intranet URL authorizes only the exact URL in that direct human import; nested actions or model tools make fresh public-address requests. Surface localized proxy remedies when search reports a proxy error; model calls use the SDK's system proxy configuration and machine resolver.
- **External MCP tool annotations & revocation**:
  - Pass through and honor the external MCP server's own `readOnlyHint` and `destructiveHint` annotations: tools explicitly annotated read-only are callable directly by AI, while destructive or unannotated tools ask the person before invoking. **Never guess risk from tool names** (such as `get_*` or `delete_*`).
  - When Host resolves an MCP account, it attaches a trusted synchronous `assertCurrent` tied to `UnifiedPermissionService`'s revocation listener (`C-09`, never serialized into SDK config). `AgentHost` enforces `assertCurrent` across the credential bridge wait, connect/refresh, tool-call setup, workspace reads, caller waits, SDK dispatch, and result delivery. After revocation or removal, already-sent external calls are not rolled back, and late results are never delivered or marked succeeded. Compatible upgrades, new optional parameters, and restarts never invalidate a long-lived MCP grant.

---

## 2. Memory Write Gate & `memory.erase`

- **No `SECRET_SHAPES` broad regex**: The deterministic memory write gate rejects **only** real vendor key hard patterns (`HARD_SECRET_PATTERNS`, `C-02`). Never block ordinary user notes or technical text with broad regexes matching words like `password`, `token`, or `secret`.
- **Explicit redaction via `memory.erase`**: Expose `memory.erase` to the Assistant during **direct human conversation turns** so the person can ask to scrub any sensitive span on demand (saves a sanitized replacement record and physically purges the prior entry's history and index). Host-initiated turns and delegated sub-tasks do **not** receive `memory.erase`.
- **Paged lookup & open formation defaults**: Consume `list-memories` as cursor-paged complete entries (`next_cursor` → `cursor`). Upstream Prologue removed hardcoded memory extraction caps; callers configure `policy.formation.{maxDrafts, maxDraftChars, maxQuoteChars}` and `policy.limits.maxEvidenceText` as needed (unlimited by default), while `[L5]` physical/DoS `contentLimits` and `C-05` trust boundaries hold (models never self-approve formal memory writes).

---

## 3. Execution Resilience, Retries, Memory Pool & Subagent Trees

- **No mechanical business wall-clock kills**: Do not impose arbitrary wall-clock or memory SIGKILL limits on AI runs, commands, or plugin queries. Keep manual **Stop** and calm long-running notices available at all times (retain only the `30s` `[L5]` guard when the host thread synchronously awaits a plugin response, preventing main-thread deadlock).
- **No auto-abort on repeats or consecutive failures**: Never silently kill a Run because a model repeated tool calls or hit consecutive failures. Inject the factual repeat/failure count into context as a tail fact message so the model can adjust, and show the user a one-click Stop option.
- **Stream disconnect retries**: Automatic retry after mid-stream disconnect defaults to **≤ 2 retries** (configurable).
- **Persisted artifacts stay outside the 512 MiB memory pool**: Inspectable artifacts written to disk do not consume the `512 MiB` runtime in-memory pool and are cleaned up cleanly when the owning project is deleted.
- **Subagent `reconcile-required` pauses the entire session tree**: When **any** subagent incurs an unknown external write outcome (`reconcile-required`, `C-08`), immediately pause all non-read-only writes and new dispatches across the **entire session tree** (read-only operations may continue) until the person resolves the root session's reconciliation card ("Happened / Did not happen").
- **Roleless subagent dispatch inherits Assistant memory**: Dispatching a subagent without specifying a role is valid — it acts as an Assistant extension and automatically inherits the person's assistant memory, preferences, and facts (while permissions never exceed the parent's set).

---

## 4. Cancellation, Waits, Continuations & Result Notifications

- **Zero business writes after cancel/revoke/stop (`C-09`)**: Cancelled, revoked, or stopped calls write zero business records (a call refused before its handler starts leaves one content-free diagnostic line). Long tasks combine a durable record with `request_id` idempotency so retries never double-call models.
- **Waits and continuations**: Waits belong solely to the SDK task graph (plugins keep no shadow copy). Contract: `packages/contracts/src/services/agent-collaboration.ts` (`agent.collaboration.read`, `agent.collaboration.control`). When a wait settles, Host sends the host event `host.agent.continuation.ready` (`type_version: 1`, subscribe via Manifest `events.subscribes` and handle in `onEvent`; never append `@1` to `event_type_id`). On activation, read `agent.collaboration.read` once to recover waits settled while stopped, then launch the next turn with the continuation's `request_key` (leaving it intact if start is refused).
- **External read-only checkers (`board-wait`)**: Roles with `board-wait` may register `{ kind: "external", checker, params }` using Host-registered read-only checkers:
  - `molis.action-query` (v1): polls a read-only query action from the round's `action_tools` (`params.tool` = model-visible tool name). Judgment commands and `model:invoke` queries are refused.
  - `molis.file-present` (v1): watches a relative path + completion/failure markers inside an authorized directory.
  - `molis.connector-setup` (v1): watches `{ authorization_id }` from `connectors.setup.prepare` (restored narrowly after restart; once satisfied, the task still invokes the real capability).
- **Node Runtime assembly**: Hold the init handle from `createPrologueNodeAdapter`; on refused init, retry cleanup explicitly through `close()`, releasing storage ownership only after full cleanup.
- **Execution-result notifications**: Derive notifications strictly from Agent Host run projections or Prologue Effect/dispatch receipts — approval is not success, and `reconcile-required` or `unknown` is not success. Coding/Git refresh notices never replay models or side effects, and restoring historical receipts after an SDK restart never publishes a fake "new execution". Subscriptions use the active installation's own identity, recheck after async waits, and release on stop.

---

## 5. Discovery, Materials, Surfaces & Per-Request Budgets

- **Capability & Skill discovery**:
  - Page `find-capabilities` with the same query and `next_cursor` until `null` (`page_size` optional). When `provider_id` is omitted and multiple providers match, the kernel returns `actions.provider_ambiguous` listing every visible candidate's UUID, name, and summary sorted by `provider_id` (`official` badges never affect ordering).
  - Identify plugins by `plugin_uuid` (no version numbers, signatures, or trust tiers). Accept evolving tool schemas without shape-drift errors, permanent tombstones, keyword allowlists, or mandatory `additionalProperties: false`. Output schemas guide the model and never veto completed operations or paid results.
  - Identify Skills by `(plugin_uuid, skill_id)` (versionless; `SkillSelection` reads the current body at round freeze; edits check `asset:edit:skill:<id>`). Explicitly selected skills carry **no shared count cap**; auto-selected skills budget dynamically against the model context window.
- **No platform business ceilings**: Size, count, and length bounds on materials or outputs belong to the owning plugin (only `[L5]` physical/DoS bounds apply; zero silent truncation). Direct text inference forwards full prompts/system messages and sizes output from the selected model's context window.
- **Text & round materials**:
  - Send round materials in order: catalogs → current situation → dynamic materials → plugin roles (each plugin role delivered as one complete resource; each text resource and Skill gets its own identity/handle).
  - Object readers return full current text by default, or Unicode code-point pages via `subjectContextPage` (reauthorizing every page and passing `next_cursor` unchanged). Text materials carry `{ title, material_id }` or real pinned `{ title, artifact_id, version }` within `AGENT_TEXT_MATERIAL_CHARS` (half/invalid sources fail pre-dispatch; never substitute Work/Session/Question/live Page IDs as fake artifact refs).
  - Paged handoffs (`progress.next_cursor`) let resume views read page 1 for focus/suggestions and walk pages for itemized history.
- **Shelf (`system.shelf`)**: Automatic recipes register fixed instructions in `modules/shelf/src/surface/prompts.ts`; `shelf.jobs.generate` declares `model:invoke` + `metered`, while local `shelf.jobs.extract` uses no model (`cost: "none"`). Preserve full receipt usage, decode JSON through SDK, validate domain constraints, and recheck original call, material hash, and model config before commit.
- **Comment-thread Assistant summoning**: Reuses Host's thread reply service (`apps/local-host/src/assistant/assistant-threads.ts`) on the same Prologue Runtime. Ordinary comments never invoke a model; if model completion succeeded but delivery failed, retry delivery only; unsaved text travels as `AssistantThreadDraft` marked as a draft and never auto-saved.
- **Supplements & conversation continuation**:
  - `agent.inputs.send` / `coding.runs.control` take no self-declared `original` or `source: person`; Host proves human sends with `use: supplement` bound to install, action, and `send.<input_id>` (distinct from initial-input proofs).
  - Formal `agent.run.start` carries canonical drafts and source refs (never actor/project/install/frozen role). Continuing checks the unique opening fact via SDK's opening reader rather than fabricating a new digest/session; sub-tasks use exact `continuation_task` (`task` is display-only). An in-process `beforeDispatch` may return a synchronous narrowing closure passed to Node's transport fence.
- **Questionnaires, context actions & delegation**: Standalone plugin questionnaires honor the owner's optional `max_length` / `max_count` (omitted = caller-sized). Context actions read every selected fragment preserving verbatim user text. Delegation forwards complete requirements, delivery reports carry all checks and evidence references, and Host verifies the delivered version.
