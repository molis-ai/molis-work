# Sidebar Files Tab: Surfacing Your Plugin's Files

The right sidebar's **Files** tab gathers files across plugins in one place for listing, filtering, previewing, and jumping back to edit (`specs/archive/side-panel`). Plugins write zero sidebar UI — simply **declare a file source**. Listing and preview run through the shared action catalog under the caller's grants, disappearing cleanly when the plugin is disabled.

Protocol types live in `@molis-ai/molis-work-contracts/platform/actions` (`platform/file-sources.ts`) and are re-exported by `@molis-ai/molis-work-plugin-sdk`, mirroring [search sources](search.md).

## Steps

1. **Entries listing action**: Return current readable files; the platform handles paging.

   ```ts
   import { bindFileEntriesHandler, defineFileEntriesAction } from "@molis-ai/molis-work-plugin-sdk";

   export const notesFiles = defineFileEntriesAction("notes.files.entries", 1,
     [{ kind: "note", title: "Notes", surface: "notes" }], "Notes", ["notes:read"]);

   bindFileEntriesHandler(notesFiles, caller => store.list(caller.project_id!).map(note => ({
     subject: { kind: "note", id: note.id },
     revision: String(note.version),          // changes whenever content or title changes
     title: note.title,
     folder: note.folder ? [note.folder] : [], // optional grouping path
     media_type: "text/markdown",             // drives preview: text, Markdown, image, PDF
     size: null, updated_at: note.updated_at,
     open: { surface: "notes", id: note.id }, // matches search jump target
   })));
   ```

2. **Preview** (choose one):
   - If you already expose an object reader (`<plugin>.subject.read`, see [continuity.md](continuity.md)), nothing extra is needed — the sidebar renders its text according to `media_type`.
   - To preview raw binary or full original files (images, PDFs, verbatim text), declare `defineFileContentAction("<plugin>.files.content", 1, kinds, title, permissions)` returning `fileContentOf({ subject, revision, title, media_type, text | bytes })`. Under **Decision 70 (`SLIM-20`)**, legacy 8 MiB / silent text truncation and 1,001-entry caps are removed: use cursor pagination, binary streaming, and `BlobHandle`, letting each plugin own its own paging and display limits.

3. **Record jump**: `open.surface` matches search; the workbench opens via `openPluginRecord` (supporting `molis-work:select-item`, or declaring `record_kinds` on the view and handling `host.onOpenRecord`).

## Boundaries

- Default audience is local user only (`FILE_SOURCE_AUDIENCES = ["user"]`); widen explicitly if offering to Agents/MCP and never exceed the underlying read permission.
- List only current, readable files — omit deleted or archived records.
- Project-scoped sources appear only in their project; `"home"`-scoped sources appear in Personal Space.
- Never duplicate file bodies for the sidebar or call sidebar internals from an action. Each file belongs to one owner (`system.materials` lists project folders; Artifacts lists pinned Coding outputs).

## Reference & Verification

- References: `system.materials` (`materials.files.entries` / `materials.files.content`), Pages (`pages.files.entries` via `pages.subject.read`), Artifacts (`artifacts.files.entries`).
- Verification: `inspectActionDeclarations` validates protocol shape; integration test `tests/side-panel-platform.test.ts`.
