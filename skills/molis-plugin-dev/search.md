# System Search: Making Plugin Content Searchable and Openable

Workbench `⌘K`, the personal assistant, workflows, and external MCP clients all find content through the same system action, `search.query`. Plugins never import search service code or write search indexes themselves. You declare a **search source**, and the platform handles initial indexing, revision-based incremental updates, deletion cleanup, retry on failure, caller permission filtering, and pre-open verification. Your tables, business states, and validation rules stay untouched.

Specification and contracts: `specs/archive/system-search/spec.md`; protocol types live in `@molis-ai/molis-work-contracts/platform/actions` (`platform/search-sources.ts`) and are re-exported from `@molis-ai/molis-work-plugin-sdk`.

## Three Things to Provide

1. **Object reader.** Every searchable object kind must have a reader (see [continuity.md](continuity.md#what-your-plugin-provides)). Search indexes body text through that reader, so the assistant and system search always see the exact same authorized text. Throw `<plugin>.not_found` when an object does not exist, was deleted, or was archived—search evicts stale entries on that error and the assistant reports it as gone.

2. **Entries listing action.** One source lists all currently searchable items, and the system compares revisions incrementally:

   ```ts
   import { bindSearchEntriesHandler, defineSearchEntriesAction } from "@molis-ai/molis-work-plugin-sdk";

   export const notesSearchEntries = defineSearchEntriesAction("notes.search.entries", 1,
     [{ kind: "note", title: "Notes", surface: "notes" }],   // object kind, display title, Workbench surface ID
     "Notes", ["notes:read"]);                               // omit the 6th arg for partition/project scope; audience options below

   bindSearchEntriesHandler(notesSearchEntries, caller => store.list(caller.project_id!).map(note => ({
     subject: { kind: "note", id: note.id },
     revision: String(note.version),       // your own revision; MUST change whenever any searchable content changes
     title: note.title,
     summary: "",                          // short plaintext safe for the index (may be empty)
     updated_at: note.updated_at,
     content: "context",                   // index body text via your reader; "summary" indexes title + summary only
     open: { surface: "notes", id: note.id },
   })));
   ```

   `bindSearchEntriesHandler` handles ordering, cursor pagination, and collection versions. Under Decision 70, all plugins declare search sources per active partition (`"personal"` or a project partition) backed by their independent partition library rather than creating dual legacy `"home"` sources. Hardcoded `32,000`-char silent truncation, `400`-candidate caps, and `freshMs = 3,000` blind relists are removed in favor of chunked indexing, cursor pagination, and precomputed slice caching. Declare the source's refresh policy on `search_source.refresh` (or list `"search"` in command `invalidates`); once declared, the index trusts the source revision until invalidated. Omit deleted, discarded, or archived objects from the listing so search removes them automatically.

3. **Open by ID.** `open.surface` is your plugin surface ID and `open.id` is the object ID inside your page. Before opening, Workbench calls `search.open` so your reader verifies the object still exists. Plugins supporting item tabs handle `molis-work:select-item`; plugins opening records in place declare `record_kinds` on the view and handle `host.onOpenRecord` for `open-record { kind, id, text, reason: "search" }`, scrolling to the record and highlighting matched text with SDK `markRecordText` (the shell never reaches into your page DOM to hunt for text). Jumping to a record opens the target surface/project directly without a fragile "page already open" precheck or false "not displayed" toast; when `⌘K` "Everywhere" jumps to another project, Workbench switches to that project first, opens your surface, and delivers the exact same `open-record` event so your page needs no cross-project special-casing.

   **Scope rules:** `search.query` supports `all` (default: current project + personal), `project`, `personal`, and `everywhere` (all open projects + personal, restricted strictly to the local human in Workbench). Plugin pages, plugin actions, Agents, workflows, and MCP callers are always refused `everywhere` (`actions.forbidden`) and cannot open results from other projects.

## What May Enter the Index

- **Index full text (`content: "context"`):** plaintext you already store and display to the person—titles, document bodies, questions, cells, notes.
- **Summary only (`content: "summary"`):** encrypted bodies or private third-party payloads (e.g., encrypted Feed content, session terminal output); expose only safe titles, sources, and summaries.
- **Never index:** secrets, tokens, credentials, binary blobs, third-party form submissions, or runtime logs.
- **No query-time search sources:** content that cannot enter the index uses `"summary"` mode and keeps bodies inside the plugin. System search only lists and reads—it never invokes a plugin query callback during `search.query` (`defineSearchQueryAction` was removed and manifests declaring one are rejected).

## Permissions and Scope

- **Never widen audience beyond existing read permissions.** Content intended only for the local human UI (such as Shelf clipboard history, where every action is `user`-only) declares a separate source passing `["user"]` as the 6th argument. Indexing still runs as the local user, while assistants, workflows, and MCP clients cannot discover or query it (and grants cannot widen it). Every source must include `"user"` in its audience or manifest validation rejects it.
- A caller that cannot see your source cannot see its results; for `"context"` entries, the caller must also be authorized for your object reader. Enforcement comes solely from the action catalog and `UnifiedPermissionService`—do not duplicate permission checks inside your listing handler.
- Partition-scoped sources are searched inside that partition (personal or project).
- Disabling or uninstalling a plugin in a partition deletes its search index entries; re-enabling rebuilds the index from your live data.

## Object Pickers (`search.references`)

When an Agent asks the person to pick an object (e.g., "Which Goal should this attach to?"), candidates come from system action `search.references@1`. It searches the caller's project by object kind, re-reads every candidate through its owner's reader under the caller's permissions, and never accepts model-invented candidates. After the person submits a selection, the Host re-reads the object before passing it to the run; if the reader throws `<plugin>.not_found` or the caller lost read access, the answer is rejected with `reference-unavailable`.

You need no extra code for this: declaring a search source and having an honest object reader is sufficient. Never relax "still exists" checks in your reader—that read is the security verification.

## What Not to Do

- Never create separate search tables, duplicate body text for search, or invoke the search service from your own actions.
- Never let `revision` change when searchable content did not change (causes unnecessary re-reads) or stay unchanged when searchable content changed (leaves stale results).
- Never leak fields in listing entries that callers authorized for the source should not read.

## Examples and Verification

- **Per-partition storage & source:** Todo (`todo.search.entries`, reading personal and project partitions independently).
- **Project content:** Form (`plugins/native/form/src/search.ts`), Pages (`pages.search.entries`), Goals (revision aligned with reader).
- **Summary-only:** Feed (`feed.search.entries`, encrypted body), Inbox, Sessions.
- **Multi-kind partition readers:** Cognia, Jelly (three object kinds, three readers).
- **Local-user-only:** Shelf clipboard (`shelf.clipboard.search.entries`, audience `["user"]`).
- **Host-provided actions:** Characters (`modules/characters/src/action-bindings.ts` `bindCharactersActions`, registered in `apps/local-host/src/characters-host.ts`).
- **Runtime plugin:** Coding (route-backed).
- **Tests:** `tests/system-search.test.ts` (protocol, CJK/short queries, incremental updates, failures, disable/rebuild), `tests/system-search-host.test.ts` (real Host, project isolation, MCP grants, unknown plugin joining via declaration alone), `tests/system-search-lifecycle.test.ts` (disable/enable, restart, MCP process, assistant consumption), `tests/search-references.test.ts`, `tests/security-invariants-object-references.test.ts` (`S-26` pre-submit verification).

## Long Searchable Content

Publish the complete authorized text or use `subjectContextPage(snapshot, request, caller)`. Search follows its opaque `next_cursor` under the original caller, verifies the object and revision on every read, and indexes the joined text. Page sizes count Unicode code points. An owner reporting an incomplete body without a continuation keeps the partial-content flag. Source page size is a caller choice; continue listing until `next_cursor` is `null`.
