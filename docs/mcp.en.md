# MCP Integration

> Synced with [`docs/mcp.md`](mcp.md).

Each confirmed client connection has its own credential. Removing a connection revokes its credential. The Home control token alone cannot select a client identity. Snapshots include encrypted client records. The master key is kept separately. When the same Home can decrypt those records, a restore returns the client list to the snapshot date. Clients present then can connect again. Clients added later must reconnect. A client revoked after the snapshot may regain access. Review the connections in Settings after restoring and remove any clients you no longer trust.

Runtimes connect to Molis Work projects through MCP. The Runtime consumes the public status, project identity and connection returned by `molis_work_v1_context_resolve`; it does not inspect the catalog/database or infer a project from a repository name. A bound Session or one exact, verified workspace membership can recover read-only; a suggestion alone does not authorize binding.

## Runtime work-entry binding (recommended)

The Runtime host only provides a Session ID when it can guarantee stability; it is not a Git URL, directory name, repository structure, or a string inferred from conversation. Molis Work supports any MCP Runtime providing a Session ID in `_meta.threadId`, `_meta.sessionId`, or `_meta["molis-work/sessionId"]` on each `tools/call`, and also supports stable environment signals from adapters like Claude Code; ordinary tool arguments are never treated as host identity. When the same long-lived MCP process receives a different Session ID, it clears the previous Session's connection. Without a Session ID, Molis Work can still use the canonical workspace to find historical candidates, but never pretends a directory or MCP process is a Session. One workspace can associate multiple `project_id`s; a normal selection does not set a default automatically.

The install itself never writes Runtime configuration. Codex and Claude Code should use the stable launcher after the user confirms the integration preview; other Runtime hosts can explicitly provide the same set of environment values:

```bash
MOLIS_WORK_HOME="$HOME/.molis-work" \
MOLIS_WORK_RUNTIME_ID="<runtime-id>" \
MOLIS_WORK_WORK_CONTEXT_ID="<host-provided stable work-entry ID>" \
MOLIS_WORK_WORK_CONTEXT_STABLE="true" \
MOLIS_WORK_WEB_URL="http://127.0.0.1:4173" \
MOLIS_WORK_MCP_AUDIENCE="runtime" \
"$HOME/.molis-work/bin/molis-work-mcp"
```

This MCP process starts "not connected to a project" and does not automatically open any project or plugin state. The Runtime calls `molis_work_v1_context_resolve` first:

> **Host identity**: Molis Work reads per-call `_meta["molis-work/sessionId"]`, `_meta.threadId`, then `_meta.sessionId` before falling back to the host's startup identity. Availability is host-dependent; do not assume every Runtime version supplies these fields. Without a Session signal, one exact verified workspace membership may still recover read-only; otherwise follow the returned suggested/unbound state.

- `bound` returns one project and a fixed connection. The host checks the Session binding first and then a valid workspace default. Without either, a Session that has not explicitly unbound connects automatically when exactly one project is linked across the working directory and its ancestors. Later calls omit `project_id` and actor fields. Supply `goal_id` when addressing a specific Goal.
- `choose` means that two or more projects are linked across those directories and no earlier binding took precedence. Both `project` and `connection` are `null`. Read `suggested_projects` in nearest-first order, with `linked_exact` or `linked_ancestor` as the reason. Follow `next_action` (`ask_user_to_choose_one_linked_project`), then use `context_bind` with the selected project. Names play no role in finding these links.
- `suggested` can reflect another Session’s confirmed history when there are no linked projects. A Session that explicitly unbound can receive its sole linked project as a suggestion and does not fall back to history. Candidates include reason codes without raw paths. There is no project connection. Use `context_bind` if the current message explicitly selects exactly one matching project. Otherwise ask the user to confirm.
- `unbound`: returns `missing_stable_context` or `unknown_context` and connects to no project. The Runtime likewise reuses an explicit current-message selection of one unambiguous existing project; otherwise it shows the project list and asks the user to select or create one.
- When the user explicitly rejects a `suggested` candidate, the Runtime calls `molis_work_v1_context_reject_suggestion`. It only stops suggesting that candidate in this Session, then may return another candidate or an explicit project list/create path; it never unbinds, deletes, or affects other Sessions.
- After the user explicitly selects an existing project, call `molis_work_v1_context_bind`. Use `binding_scope=session` to bind only the current native Session, or `binding_scope=workspace_default` to save the selected project as the current working directory's default so future Sessions in that directory connect automatically on first call (an explicit `session` binding still overrides it); omitting `binding_scope` binds the current Session when stable and records the workspace association as a candidate. Binding an entry already bound to another project switches it to the new one (it can be switched back).
- After the user explicitly asks to create a named project in the current conversation, the Runtime calls `molis_work_v1_context_create_and_bind` with the project name, an idempotency key, and an optional `binding_scope` (`session` or `workspace_default`). It creates the project DB and binds it only under `~/.molis-work`; a failure leaves no orphan project.
- When the user asks to view projects, the Runtime calls `molis_work_v1_context_list_projects`; it doesn't expose database paths and changes nothing.
- To remove the long-lived association between the current directory and a project, the Runtime calls the same tool with `binding_scope=workspace` and `project_id`. It removes only an association a tool brought in. One the user made stays: the result has `changed=false`, `unbound_project=null` and `kept` (`work.context.person_relation_kept`), and the Runtime tells the user to remove it in the project's settings, without reporting it as removed.
- When the user explicitly asks to unbind only the current work entry, the Runtime calls `molis_work_v1_context_unbind`. It doesn't delete the project, DB, or other Runtimes' bindings.
- Deleting a project and its DB is a separate confirmation: after the user names the project and confirms deletion, the Runtime calls `molis_work_v1_project_delete` with `delete_confirmed=true` and an idempotency key. On success it returns a deletion receipt (with the clean-up step of each owner of plugin data; a step that did not finish is retried with the same idempotency key) and the Runtime can no longer use the old connection. The data plugins keep for the project (documents, forms and their answers, todos, memories, Assistant works and the like) is deleted with it. When Molis Work is running, the stdio MCP hands the deletion to it (the project's terminals and runtime are there): it refuses while one of the project's terminals is running (`catalog.project_terminal_live`: ask the user to close it, then retry with the same idempotency key), otherwise it lets go of the project's runtime first and deletes, and finishes the memory step on the spot. When Molis Work is not running, the MCP process deletes alone (there is no terminal to check): memory lives in the Agent service, which the MCP process does not run, so when the Home has an Agent runtime that step stays pending in the receipt for a Molis Work that runs later (it does so when it starts and every minute while it runs); the data is not gone until the receipt is complete, and while Molis Work is not running, retrying with the same idempotency key gives the same pending step. MCP deletion never deletes files inside the default output directory: `kept_output_directory` in the receipt reports the preserved folder path.

Web is an optional viewing and user-confirmation surface, not a prerequisite for project connection or Goal work. Browsing does not bind the Runtime. Project Settings manages Session associations, workspace memberships, and directory defaults (`workspace_default`). Project creation, Runtime configuration, unlinking and deletion each retain their own authorization.

## Current tools

`molis-work-mcp` exposes two tool classes to Runtimes, plus a third class on the trusted management entrypoint:

- **Connection tools** (platform tools, named with the `molis_work_v1_` prefix): `context_resolve`, `context_list_projects`, `context_reject_suggestion`, `context_bind`, `context_unbind`, `context_create_and_bind`, `project_delete`. The connection tools take no `actor_id`: the Host records the MCP client and the Runtime Session of the call (`runtime:<runtime_id>:<session>`, or `runtime:<runtime_id>` alone when the host declares no stable Session), and an identity field in the arguments is refused with `mcp.unexpected_field` and writes nothing.
- **Action tools**: every action in the system's single capability registry, named `molis_work_v1_action_<action>`, for example `molis_work_v1_action_goals.list`. When two plugins have an action with the same name, only those colliding tools put the provider id before the action (`molis_work_v1_action_<provider>.<action>`) and name the provider in their description; every other name stays as it is. Goals, judgment rules and every plugin reach MCP only this way.
- **Management tools** (`MOLIS_WORK_MCP_AUDIENCE=management`): platform review tools `molis_work_v1_review_request` and `molis_work_v1_review_decide`. Plugins no longer declare management tools (batch 44B removed `management_actions` and Goals' `molis_work_v1_initialize`): clients calling plugin capabilities use granted action tools like any other client. Project approvals deliver the person's decision to the original action provider uniformly across plugins.

Each external MCP client has one switch per space (`client:use`, see [S-08](system/security-invariants/S-08.md)). Once the person turns on that client's switch in a space under **Capabilities → External access**, reads and ordinary writes pass on the space default (`scope_default`), while outbound sends and deletions require an explicit per-action allow (allowing an action that declares `required_actions` allows its dependencies too); permission-free reversible system actions follow the `S-08` `openByDefault` exception. Grants are permanent by default and unified under `UnifiedPermissionService`, binding the exact action id and provider (actions are versionless per Decision 70); discovery and every call check the latest grants, so the next call after a revocation is refused (`C-09`), though a client may need to refresh its own tool list. Binding a project grants no action. In-flight searches and accepted background tasks retain the exact grant generation from acceptance; revoking and re-granting the same entry applies only to newly accepted calls, and unrelated grant edits or idempotent saves do not interrupt valid calls. Malformed grant records are rejected at runtime without silently overwriting (pre-1.0 uses Clean v1 with no offline migration window).

The output of `goals.events.list`, `goals.events.latest` and `goals.events.read` includes the `input_acknowledged` system record.

Common Goals actions:

| Purpose | Actions |
| --- | --- |
| Find, create and read state | `goals.list`, `goals.create`, `goals.state.read` |
| Notes and history | `goals.note`, `goals.events.configure`, `goals.events.report`, `goals.progress.record`, `goals.events.acknowledge` (after reading the person's note, requirement or decision, say how you will treat it; MCP, the Assistant and Agents only), `goals.events.list`, `goals.events.read` |
| Agreement, decisions and closure | `goals.concerns.apply`, `goals.decisions.request`, `goals.decisions.cite`, `goals.agreement.set`, `goals.closure.submit`, `goals.work.resume` |
| Tree proposals | `goals.tree.submit`, `goals.tree.read`, `goals.tree.check` |
| Graph check and impact | `goals.planning.impact`, `goals.planning.graph.check` (planning methods are Skills of the catalog, picked by the assistant and Coding inside Molis Work; the catalog's actions are not MCP tools, so an external Runtime cannot read them) |
| Trash | `goals.trash.set` (`trashed` true moves to trash, false restores), `goals.trash.list` |

Project guidance belongs to the platform, not to Goals: `projects.guidance.read` only. A connected client reads the guidance; it cannot add or change it. Only the person writes guidance, in the project's settings, where they also accept or dismiss what the assistant or a workflow proposed (user 2026-12-06).

When an exactly granted action is temporarily unavailable, `tools/list` hides it; calling the original tool name still reaches the Host, which returns the underlying reason, stable error code (such as `actions.plugin_disabled`), and a queryable diagnostic ID whenever the call is logged. Unknown, ungranted, revoked, or provider-mismatched names are still refused at the MCP boundary without restoring management privileges.

When you modify an existing object and the action schema declares a read version (`expected_version`, `expected_revision`, `expected_revisions`, or `expected_updated_at`), pass the value you read: if the object changed since, its owner rejects the change and nothing is modified; re-read before deciding to submit. The platform does not require a version: where the schema makes it optional, you may omit it. Where a schema explicitly allows `expected_revision: null`, it continues to mean create-if-absent.

Action input holds business fields only: the project, the operator and the creation channel come from the connection and Session, so `project_id`, database paths, Web URLs, `actor_id` / `actor_kind` / `runtime_actor_id` and `source_kind` are not accepted. For a Runtime write, the host records the Session as the audit author (`runtime:<runtime_id>:<session>`); without a stable Session identity the write is refused.

The shortest path is `goals.create` → `goals.note`, with no type or planning. Use `goals.events.configure` / `goals.events.report` for structured results. A report may hold several facts and progress; the batch is saved only when all of it is valid, and the receipt returns current state, gaps and cursors.

A person makes a decision through the protected Web or management entry. With management MCP, call `molis_work_v1_review_request` with the original `action` and `request_id`, or reopen a review using its `reference`. If the owner needs an explicit selection of business effects, supply a `draft` in the read call. After confirming the available choice, call `molis_work_v1_review_decide` with the same `reference`, the `choice_id`, your `request_key` and an optional note. The Host supplies the actor and provenance and rechecks the current project, installation, rules and version at submission. Retrying the same command returns the original receipt. Management tools require `database_path` or `MOLIS_WORK_DATABASE`. A Runtime can request or cite an existing decision.

When the service is unavailable, report the failure; do not switch databases, change URLs or fall back to the CLI. `mcp.context_refresh_required` only asks for a read-only `context_resolve`: when it returns bound, retry with the original idempotency_key; otherwise follow project selection.

Plugins do not register separate MCP tools: the actions a plugin declares in its Manifest are its external capabilities. See [Plugin development](platform/PLUGIN-DEVELOPMENT.md).

## The diagnostic number of a failure

Every `tools/call` is one operation, and Molis Work gives it a number (`call_id`, called the "Diagnostic ID" in the interface): every call the operation causes shares it in the call log. Only Molis Work assigns it; a value in the tool arguments, in `_meta` or in the request is never read. It is not an identity and grants no permission.

- On failure, the entire error response `text` is a single JSON object `{ error, code, details?, call_id? }` shared across action, connection, and management tools (legacy text-prefix / trailing-line JSON and the `message` field are retired). Owner fields such as `current_version`, `fields`, and `recovery` live under `details`; `code` and the logged `call_id` come from the boundary. A command that succeeded and left a call-log row carries `call_id` in `_meta["molis-work/callId"]`.
- The number is given only when the operation left a row in the call log: a command (whether it worked or not), a call turned away before its handler ran (recorded as not run), a read that failed. A read that worked leaves no row and carries nothing; a failure before any action was reached (an action that is not granted, `mcp.tool_unknown`, no resident service) has none either.
- When you report a failure to the user, give the number (the first 6 characters or more) with the error code; the user or a maintainer finds every step of the operation under it in Molis Work's call log (looking a number up in the interface comes in a later release).
- The resident service and the `molis-work-mcp` process must be the same version: an older MCP process sends no number with an action call, and a newer resident service refuses it with `actions.input_invalid`. Restart the MCP process.

Current Goals event rejection codes use `goals.<original_prefix>.<reason>` (for example `goals.event_config.version_conflict`, `goals.event_progress.stale_goal`, `goals.event_http.unexpected_field`), keeping the original message, kind, and `details`; legacy prefixes are neither accepted nor returned.

Current planning `issue.code` enum values use `goals.planning.*`; `goals.planning.impact`, `goals.planning.graph.check`, `goals.tree.check`, and `goals.tree.decide` are versionless current actions (per Decision 70). The MCP tree-check tool name is `molis_work_v1_action_goals.tree.check`, and retired version-suffixed tool names are no longer offered. `semantic_review.review_action` pins `goals.planning.impact`.
