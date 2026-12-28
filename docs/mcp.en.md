# MCP Integration

> Synced with [`docs/mcp.md`](mcp.md).

Each confirmed client connection has its own credential. Removing a connection revokes its credential. The Home control token alone cannot select a client identity. Snapshots include encrypted client records. The master key is kept separately. When the same Home can decrypt those records, a restore returns the client list to the snapshot date. Clients present then can connect again. Clients added later must reconnect. A client revoked after the snapshot may regain access. Review the connections in Settings after restoring and remove any clients you no longer trust.

Call `molis_work_v1_context_resolve` to check the connection and identify the project. Avoid opening the project database directly or guessing the project from the repository name. A suggestion alone does not authorize a binding.

## Runtime work-entry binding (recommended)

The Runtime host only provides a Session ID when it can guarantee stability; it is not a Git URL, directory name, repository structure, or a string inferred from conversation. Molis Work supports any MCP Runtime providing a Session ID in `_meta.threadId`, `_meta.sessionId`, or `_meta["molis-work/sessionId"]` on each `tools/call`, and also supports stable environment signals from adapters like Claude Code; ordinary tool arguments are never treated as host identity. When the same long-lived MCP process receives a different Session ID, it clears the previous Session's connection. Without a Session ID, Molis Work can still use the canonical workspace to find historical candidates, but never pretends a directory or MCP process is a Session. One workspace can associate multiple `project_id`s; a normal selection does not set a default automatically.

To connect Codex, Claude Code, OpenCode, Pi Agent or Grok Build, go to Settings › External AI tools. Choose the client, review the proposed changes and confirm. Molis Work creates a credential for that client and writes its MCP launch settings. On the same page, choose which spaces the client may use.

The example below shows the environment variables available at startup. The host supplies the work entry ID and its stability flag. The service address depends on the local installation. Copying the command alone cannot grant access. A client without a credential may receive `actions.connection_required` when listing tools or projects.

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
- When the user explicitly asks to create a named project, call `molis_work_v1_context_create_and_bind` with its name, an idempotency key and an optional `binding_scope` (`session` or `workspace_default`). The project is stored in the current Home. Creation and binding are committed together, so a failed binding leaves no new project.
- When the user asks to view projects, the Runtime calls `molis_work_v1_context_list_projects`; it doesn't expose database paths and changes nothing.
- When the user explicitly asks to unbind only the current work entry, the Runtime calls `molis_work_v1_context_unbind`. It doesn't delete the project, DB, or other Runtimes' bindings.
- To clear the current folder’s default project or remove a link created by a tool, call `molis_work_v1_context_unbind` with `binding_scope=workspace_default` and `project_id`. A link created by the user remains in place. If the result includes `kept` (`work.context.person_relation_kept`), `changed=true` means only the default was cleared and `changed=false` means nothing changed. In both cases, tell the user they can remove the link in Project settings. Check `resolution` for the current connection.
- Permanent deletion of a local project requires separate confirmation. Once the user names the project and confirms deletion of the project and its database, call `molis_work_v1_project_delete` with `project_id`, `delete_confirmed=true` and an idempotency key. This tool cannot delete Personal Space. For a cloud project, ask the user to move it to the trash in Molis Work.
  - The installed MCP launcher sends the request to the local resident service. If the service is stopped, the launcher tries to start it. Report any connection failure. For `catalog.project_terminal_live`, ask the user to close the project's terminal before retrying with the same key.
  - Deletion removes the project's bindings, database and data such as documents, forms, responses, tasks, memories and assistant work. Check the receipt for any `pending` steps before reporting cleanup as complete. Reuse the same key for retries. Stop using the deleted project's connection.
  - Files in the default output directory are preserved. If the receipt includes `kept_output_directory`, tell the user where to find them.

Web is an optional viewing and user-confirmation surface, not a prerequisite for project connection or Goal work. Browsing does not bind the Runtime. Project Settings manages Session associations, workspace memberships, and directory defaults (`workspace_default`). Project creation, Runtime configuration, unlinking and deletion each retain their own authorization.

## Current tools

`molis-work-mcp` exposes two tool classes to Runtimes, plus a third class on the trusted management entrypoint:

- **Connection tools** (platform tools, named with the `molis_work_v1_` prefix): `context_resolve`, `context_list_projects`, `context_reject_suggestion`, `context_bind`, `context_unbind`, `context_create_and_bind`, `project_delete`. The connection tools take no `actor_id`: the Host records the MCP client and the Runtime Session of the call (`runtime:<runtime_id>:<session>`, or `runtime:<runtime_id>` alone when the host declares no stable Session), and an identity field in the arguments is refused with `mcp.unexpected_field` and writes nothing.
- **Action tools**: every action in the system's single capability registry, named `molis_work_v1_action_<action>`, for example `molis_work_v1_action_goals.list`. When two plugins have an action with the same name, only those colliding tools put the provider id before the action (`molis_work_v1_action_<provider>.<action>`) and name the provider in their description; every other name stays as it is. Goals, judgment rules and every plugin reach MCP only this way.
- **Management tools** (`MOLIS_WORK_MCP_AUDIENCE=management`): the platform review tool `molis_work_v1_review_request`, which reads an approval request and decides nothing. Plugins no longer declare management tools (batch 44B removed `management_actions` and Goals' `molis_work_v1_initialize`): clients calling plugin capabilities use granted action tools like any other client. The person approves in the workbench, and the platform delivers that decision to the original action provider uniformly across plugins.

Each external MCP client has one switch per space (`client:use`, see [S-08](system/security-invariants/S-08.md)). Once the person turns on that client's switch in a space under **Settings › External AI tools**, reads and ordinary writes pass on the space default (`scope_default`), while outbound sends and deletions require an explicit per-action allow (allowing an action that declares `required_actions` allows its dependencies too); permission-free reversible system actions follow the `S-08` `openByDefault` exception. Grants are permanent by default and unified under `UnifiedPermissionService`, binding the exact action id and provider (actions are versionless per Decision 70); discovery and every call check the latest grants, so the next call after a revocation is refused (`C-09`), though a client may need to refresh its own tool list. Binding a project grants no action. In-flight searches and accepted background tasks retain the exact grant generation from acceptance; revoking and re-granting the same entry applies only to newly accepted calls, and unrelated grant edits or idempotent saves do not interrupt valid calls. Malformed grant records are rejected at runtime without silently overwriting (pre-1.0 uses Clean v1 with no offline migration window).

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

Only the person can approve a request in the workbench. The management MCP tool `molis_work_v1_review_request` reads the request. Supply `project_id` and specify the database with `database_path` or `MOLIS_WORK_DATABASE`. Look up a request by its original `action` and `request_id`, or reopen it with `reference`. Include a `draft` if the request offers several possible actions. Ask the person to review it in the workbench. On submission, the Host verifies the actor, source, project, installation, version and current permissions and rules.

When the service is unavailable, report the failure; do not switch databases, change URLs or fall back to the CLI. `mcp.context_refresh_required` only asks for a read-only `context_resolve`: when it returns bound, retry with the original idempotency_key; otherwise follow project selection.

Plugins do not register separate MCP tools: the actions a plugin declares in its Manifest are its external capabilities. See [Plugin development](platform/PLUGIN-DEVELOPMENT.md).

## The diagnostic number of a failure

Every `tools/call` is one operation, and Molis Work gives it a number (`call_id`, called the "Diagnostic ID" in the interface): every call the operation causes shares it in the call log. Only Molis Work assigns it; a value in the tool arguments, in `_meta` or in the request is never read. It is not an identity and grants no permission.

- On failure, the entire error response `text` is a single JSON object `{ error, code, details?, call_id? }` shared across action, connection, and management tools (legacy text-prefix / trailing-line JSON and the `message` field are retired). Owner fields such as `current_version`, `fields`, and `recovery` live under `details`; `code` and the logged `call_id` come from the boundary. A command that succeeded and left a call-log row carries `call_id` in `_meta["molis-work/callId"]`.
- Only logged operations have an ID. These include commands, requests marked as not run, failed reads and reads whose results did not match the output schema. Other successful reads have no ID. A failure before the request reaches an action, such as an unknown tool or an unavailable resident service, has no ID either.
- Report the error code and the Diagnostic ID when available. In Settings › Diagnostics, enter the full ID or at least its first 6 characters to find recent calls. If several operations match, enter a longer prefix.
- The resident service and the `molis-work-mcp` process must be the same version: an older MCP process sends no number with an action call, and a newer resident service refuses it with `actions.input_invalid`. Restart the MCP process.

Current Goals event rejection codes use `goals.<original_prefix>.<reason>` (for example `goals.event_config.version_conflict`, `goals.event_progress.stale_goal`, `goals.event_http.unexpected_field`), keeping the original message, kind, and `details`; legacy prefixes are neither accepted nor returned.

Current planning `issue.code` enum values use `goals.planning.*`; `goals.planning.impact`, `goals.planning.graph.check`, `goals.tree.check`, and `goals.tree.decide` are versionless current actions (per Decision 70). The MCP tree-check tool name is `molis_work_v1_action_goals.tree.check`, and retired version-suffixed tool names are no longer offered. `semantic_review.review_action` pins `goals.planning.impact`.
