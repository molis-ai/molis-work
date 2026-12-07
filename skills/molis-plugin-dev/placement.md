# Placement: Location, Associations, Moves & Completion Notices

Users need to know where an item lives, what work it relates to, who can read it, and where to find it later. The placement service (`horizontal/placement`, [spec](../../specs/archive/work-placement/spec.md)) unifies these rules; plugins implement only a few small contracts.

## Four Concepts

| Concept | Meaning | Owner |
| --- | --- | --- |
| Location | Exactly one partition: **Personal Space (`personal`)** or a **project** | Your plugin reads/writes its current partition library |
| Visibility scope | Which workspaces can read it | **Decision 70**: ordinary projects stay isolated (`scope_default` within the project); **Personal Space (`personal`)** is the sole space with an explicit **Cross-space access** toggle + allowed-spaces checklist in Space Settings (`UnifiedPermissionService`) |
| Associations | Related project, Goal material, origin ("copied from", "from") | Placement service (Context Ledger edges); Goal material links belong to Goals |
| Entry points | Plugin directory, Home related materials, Goal materials, search, completion toasts | Navigation only — never implies ownership |

Keep the five operations distinct in UI copy: **Move** (same ID, keeps edges), **Copy** (new ID, records "Copied from"), **Convert** (hands to another plugin as a new object recording "From"), **Pin version** (immutable Artifact), and **Attach / Link** (unchanged location).

## What Your Plugin Provides

1. **Object reader**: Expose `<plugin>.subject.read` ([continuity.md](continuity.md)) returning `open: { surface, id }` and throwing `<plugin>.not_found` when deleted.
2. **Move & copy primitives (`user` audience only)**: Partition plugins declare three actions (`@molis-ai/molis-work-plugin-sdk` / `@molis-ai/molis-work-contracts/platform/actions`):

   ```ts
   import { defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, sameCarriedRecord } from "@molis-ai/molis-work-contracts/platform/actions";
   placementExport: defineObjectExportAction("pages.placement.export", 1, ["pages_document"], "Document", ["pages:read"]),
   placementPut: defineObjectPutAction("pages.placement.put", 1, ["pages_document"], "Document", ["pages:read", "pages:write"]),
   placementRemove: defineObjectRemoveAction("pages.placement.remove", 1, ["pages_document"], "Document", ["pages:read", "pages:write"]),
   ```

   `export` strips partition-local links (folders, Goal bindings, pinned versions) and refuses if a publish is in flight; `put` preserves ID on move (accepting exact `sameCarriedRecord` retries, refusing differing collisions) or creates a new ID on copy (`request_id` idempotent); `remove` deletes only on matching `revision`. Omit these declarations for non-movable objects (external bindings, cross-DB items).
3. **Conversion targets (Workflow content stations)**: Implement `defineWorkflowContentActions` (`receive`, optional `create`) with `request_id` idempotency; export handlers separately (`create<Plugin>ContentHandlers`) and merge at Host registration.
4. **Page context & location slots**: Set `data-assistant-context` on the root and reserve workbench-filled location slots instead of hard-coding "Belongs to current project":

   ```html
   <span data-placement-slot data-placement-saved="off"></span>   <!-- omit save status if you render your own -->
   <span data-placement-slot></span>                              <!-- standard partition location slot -->
   <p data-placement-target></p>                                  <!-- beside New button: filled as "Saves to …" -->
   ```

5. **Report completion & request shared dialogs**:

   ```js
   window.dispatchEvent(new CustomEvent("molis:placement-result", { detail: {
     verb: "created" /* imported | generated | versioned | exported | printed */, title, object: { kind, id },
     note /* optional */, file: { name, format } /* on export */ } }));
   ```

   Trigger shared dialogs via `molis:placement-request` (`{ action: "use-in-project" | "move" | "copy", object }`) or `molis:placement-convert` (`{ source, station | goal: true, payload?, note? }`). Listen for `molis:placement-changed` (`{ mode, from, to }`) to refresh lists and close moved-away editors.

## Avoid

- Never store private "used in project" or "copied from" tables — placement owns those edges.
- Never label internal steps ("Save Artifact") ambiguously — state plainly where the output lives and who can access it.
- Never silently widen visibility scope: move and project-sharing are strictly local-human actions.

## Attachment Candidates & Resume Progress

- Implement `candidates` taking `{ subject, cursor?, page_size? }` and returning `{ items, next_cursor }` with a unique tie-broken ordering key (use SDK `pageByKey` for in-memory lists or ordered range queries for SQLite).
- For resume summaries, compute focus, suggestions, and progress totals over the full collection while paging `progress.items` + `progress.next_cursor` so summary-only callers need one read and itemized callers page until `null`.

References: Pages, PPT, Forms, Dataset, Lingguang, Shelf, `tests/work-placement.test.ts`.
