# Reference Plugins to Model After

Pick the closest existing plugin family rather than mixing patterns.

Keep the three "event" mechanisms distinct before copying: judgment scenes (`action_scenes`) drive Home/Inbox/Feed suggestions; plugin `events` are the runtime pub/sub bus between plugins; Integration Signals ingest external items into Feed.

## Feed: Triaging Incoming Items

Focus object: `feed_item`. Four competing dispositions: send to Inbox, save, promote to Goal, ignore.

- **UI**: Article list + reading view inside `plugin-stage` (sources menu at list top, timeline + All / Unread / Saved filters, right reading pane).
- **HTTP & Actions**: Manifest `routes` at `/api/plugins/<plugin_uuid>/items/:item_id/:action`; actions `feed.*` and content protocol `feed.content.*`.
- **Scenes**: `feed.capture` (`feed.open` maps only to "Keep in Feed", not a footer button). Excluded from the judgment pool: mark read, restore, source settings, tokens, plans.
- **Search**: `feed.search.entries` returns summaries only (`content: "summary"`: title, excerpt, source, tags) keeping encrypted bodies out of the index; sources are indexed entries too.

## Inbox: Attention References

Focus object: `inbox_entry`. Dispositions: Complete / Dismiss (never deletes the original object; "Open source" is navigation).

- Never queries Feed or Goals tables; titles come from the Host.
- **Scenes**: `inbox.next` in `action_scenes` (`prepare` / `bind` / `consume` / `failed`), shared across manual runs and automatic Feed events.
- **Search**: `inbox.search.entries` lists pending items only (summaries); completed/dismissed items leave the index automatically.

## Pages / Forms / Dataset / PPT: Local Authoring

Focus object: an active document, table, form, or deck.

- Independent partition DB (`databases.partition`), enabled per partition; `plugin-stage` list + editor + `CLIENT_FACTORY_SCRIPT`.
- MCP actions (`list`/`get`/`create`/`update`) run in project scope with Host-injected `project_id`.
- `pages.promote` feeds Agents via MCP/UI, not the Feed/Inbox judgment pool.
- **Search**: One object reader (`<plugin>.subject.read`) + `<plugin>.search.entries` (`content: "context"`). Reference `plugins/native/form/src/search.ts` (form submissions stay out of search). See [search.md](search.md).

## Judgment Rules (Platform Module, Not a Plugin)

Owned by `modules/judgment-rules` with its editor under Capabilities (`apps/workbench/src/judgment-rules`): edits take effect immediately on save (no draft/published version lock). Plugins holding management permission may create, modify, or disable rules, while permanent deletion is restricted to direct human UI actions (`#103`/`#131`) and modifying an already-active rule into an incomplete state is refused (`#129`). Do not copy it as a plugin template; consume judgments via [host.md](host.md#connecting-to-unified-judgment-scenes).

## Lingguang: Persistent Island

Focus object: quick unstructured note. Uses `slot: "island"`, enabled per partition like every other plugin, no `action_scenes`, search indexes active notes only.

## Schedule: Timed Wakeups

Focus object: scheduled tasks. Uses `services.due` + `PluginDefinition.onDue` (no legacy `services.scheduler`), has an `agent` block and Manifest `routes` at `/api/plugins/<plugin_uuid>/`. Never copy Coding's `workspace-write` role here. Missed runs while offline are never backfilled (D14).

## Platform Services: Sessions, Shelf, Artifacts & Goals

- **Sessions**: Platform service `horizontal/sessions` (legacy Sessions plugin retired).
- **Shelf**: Fixed in-memory platform part `modules/shelf` (`system.shelf`), managing Shelf files and clippings (separate `"user"`-only `shelf.clipboard.search.entries` so clipboard history never widens beyond its owner).
- **Artifacts**: Platform Artifact library (`system.artifacts`); search indexes each Artifact's latest pinned version.
- **Goals**: Tree, canvas, proposals, decisions; Adopt/Reject are object dispositions, not Feed/Inbox scenes.

## Minimal Port Consumer Fixture

`tests/fixtures/snapshot-reader-plugin.ts` (`kind: "app"`, 1 required input port with `default_source`, 1 read action, no UI/storage/events/search) shows the smallest valid port consumer; `examples/plugin-sample` shows a full standalone plugin (including opt-in `state_machines` checked by `molis-work plugin pack`).

## Diff / Git

- **Diff**: Three optional `input_groups` (two snapshots / Run diff / Git diff); activates cleanly when unbound.
- **Git**: Reads project folders via `projects.directories.get` (defaulting to the project's default working directory) and writes only in read-write folders (refusing read-only folders with `projects.directory_read_only` and offering `host.workspaces.setReadWrite`). Subscribes to Coding's contract event ID (`file-changed`) with explicit `from_plugin_ids`, never importing Coding. Neither Diff nor Git declares a search source (snapshots are already searchable through Artifacts).

## Coding: Agent-Driven App

`kind: "app"` with 3 Artifact/process-item output ports (`changeset`, `report`, `diagram`), zero input ports (materials come from `system.materials`), events, and `agent` roles. Calls Goals and peer capabilities through the unified action catalog by `plugin_uuid` under `scope_default` (no `consumes` allowlist, no plugin versions, no direct Goals imports). Search source `coding.search.entries` uses Opt-In Manifest + cursor pagination.

## GitHub / Gmail / Catalog Integrations

Connector + Signal + settings view (`whoami`, connect, disconnect stay out of `feed.capture`). Use `secret:*` references (never write OAuth tokens into private storage). Official integrations live in `plugins/official-integrations/catalog`.

## Anti-Pattern: Do Not Invent Unwired Scenes

Object dispositions like Goals "Adopt / Reject" or Lingguang "Discard / Copy" do not have an arrival-triggered judgment workflow — do not create hollow `action_scenes` for them.
