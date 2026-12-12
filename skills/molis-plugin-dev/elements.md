# Manifest Opt-In Blocks & Refresh Sovereignty

Read exact field types in `packages/contracts/src/platform/plugin-manifest.ts` and `packages/contracts/src/platform/refresh.ts` rather than copying schemas from prose.

## Core Design Rules

- **Opt-In only**: Omit every block you do not use so an idle plugin causes zero wakeups and zero overhead. The optional blocks are the `?` fields of `PluginManifest` in `plugin-manifest.ts` (for example `sync`, `agent`, `methods`, `file_handlers`, `state_machines`, `read_groups`, `background`, `observation`, `dependencies`, `overview_projection`, `person_settings`, `local_tools`, `image_generation`, `vcs`, `attention`, `presentation`, `memory_scene`, `push`, `market`); read each one's type there.
- **Security vs. evolution blocks**: Top-level Manifest and security blocks (`databases`, `owner_files`, `permissions`, `local_access`) are fail-closed on unknown keys (retired keys like `version`, `consumes`, `signature` are refused, A1). Evolution blocks ignore unknown keys at runtime and emit non-blocking `manifestAdvisories` at pack time.
- **Refresh & targeted invalidation**: Never write fixed `setInterval` polling or `location.reload()`. Declare `invalidates` targets on write actions (e.g., `["view:overview", "view:record", "home", "search"]`), declare `refresh` (`manual` | `event` | `interval` | `push` / `revalidate_on_visible`) on views, and reconcile in place on `host.onRefresh`.
- **Cursor pagination & streaming**: List queries accept `{ page_size, cursor }` and return `Page<T>` — `{ items, next_cursor: string | null, omitted? }` using `pageCursor(...)` bound to caller + filter. Never silently truncate results or enforce arbitrary small ceilings on batch/list inputs. Stream large binaries via `BlobHandle`.
- **Due reminders (`services.due`, S08 / D14)**: Register wakeups via `services.due.register({ entry_key, due_at })` (paged via `services.due.list`) and handle deliveries in `PluginDefinition.onDue(entries, context)`. Legacy `services.scheduler.join` / `background.wakeups` are retired; missed runs while offline are not backfilled.
- **UI views, custom icons & toolbars (`S07`/`S11`/`D17`)**:
  - `file_handlers`: declare matching `extensions`/`mime_types` with `preview_view`/`import_action`/`export_action`.
  - `ui.icon`: named platform icon or package-relative `.svg` (`C-03` root containment + `C-05` sanitizer, rendered via `<img>` data URI only).
  - `ui.views[].toolbar_actions`: workbench-rendered header buttons dispatched via `action_id` or `host.onToolbarAction`.
  - **Lazy frame mounting (`#127`/`D17`)**: each plugin view renders in its own isolated `srcdoc` frame (`C-10`, no cross-plugin embedding); no per-page pane ceiling — only visible frames mount.
- **Public web access (`materials:fetch`, `#90`)**: Once the user consents to network reading, plugins may read any public web page without per-site allowlist prompts; `C-04` blocks private/intranet/metadata destinations unconditionally.
- **Read groups & database (D11)**: Declare `read_groups` with `title_text`/`description_text` to expose safe reads to background tasks. Declare `databases.partition` (`CREATE TABLE IF NOT EXISTS` only, WAL SQLite; same-UUID replacement does not lock schema — add incremental tables/columns on open). Never touch foreign tables or attempt cross-DB transactions.

## Work records

With work recording active, the Host records ordinary action calls at the gateway. A successful call can mean a job was accepted. Only the owner knows when the job actually delivered. Add a record if a consumer needs that distinction and existing receipts cannot supply it.

Use the same public contract for bundled, Studio and installed plugins. Declare a plugin-owned fact in the Manifest's optional `observation.coverage` (S22). The declaration describes coverage. Only reporting writes a fact. Use the Manifest's lowercase `plugin_uuid` as the prefix. The Host supplies the project, actor and installation.

For example, an external TypeScript plugin can use the following fragment. Supply your existing `PLUGIN_UUID`, include `observation` in the Manifest and run the reporting block inside the authorized command after a successful commit. Here `deliveryId` identifies one delivery across retries, and `revision` is the version the owner actually saved.

```ts
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";

const fact = `${PLUGIN_UUID}.delivery`;
const observation = { coverage: [{ fact, entries: ["plugin"], state: "complete" }] } as const;

// Inside the command, after the owner has confirmed this delivery
try {
  await context.services?.actions?.invoke(observationActions.report, {
    facts: [{
      fact, stage: "completed", outcome: "succeeded",
      work: { work_ref: deliveryId },
      subjects: [{ kind: "document", id: documentId, version: revision }],
    }],
  });
} catch {
  // A reporting failure leaves the committed result intact.
}
```

Use the installation's action client directly. Keep business writes and errors outside the reporting block. A failed attempt stays a failure. A later undo refers to the original delivery. Do not send a completion after cancellation or retry a business write when reporting fails. Keep draft text and credentials out of reports. Use `detail` for small codes or counts and `evidence` for an authorized version reference, snapshot input or missing reason.

When checking a new fact, use an isolated Home and a permitted reader. Compare `observation.records.query` with the saved revision. Check `observation.coverage.get` for gaps. For a retry, look for separate attempts and one effective delivery. A declaration or an accepted report alone cannot prove this. See the [platform guide](../../docs/horizontal/observation.md#integration) for shared capture and counting rules.

## Publishing a fixed version to a project

Declare the artifact type in `artifacts.produces`. In `push.kinds`, list each object `kind` once and name three of your own actions by `capability_id`.

| Field | Action | Purpose |
| --- | --- | --- |
| `pin_action` | `defineArtifactPinAction` | Fix the current version. Include the object `kind` in `subject_kinds`. |
| `preview_action` | `defineArtifactPreviewAction` | Open that version read-only. |
| `continue_action` | `defineArtifactContinueAction` | Start a new object from that version. |

Only `local_refs` is optional. Use entries such as `{ path: "/folder_id", on_push: "strip" }` for a field that only means something in the personal space: the platform leaves it out when the version is fixed, so fix JSON content. `strip` is the only choice. Unknown fields are refused.

For moves and copies, use `defineObjectExportAction` and `defineObjectPutAction` (`molis.placement.export.*` and `molis.placement.put.*`). Keep them out of `push`.
