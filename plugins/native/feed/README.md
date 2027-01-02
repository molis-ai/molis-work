# Feed use cases and native UI

Connects source configuration, sync, Signals, Feed handling, and Attention into one information-handling flow (`@molis-ai/molis-work-plugin-feed`, one partition instance per project via `createFeedPlugin`).

## Page model & where to read the code

`src/browser/factory.ts` mounts the main list/reader (side-by-side; narrow pane shows one side), source details (`source-workbench`), and message reader inside isolated `srcdoc` frames. Initial data comes from `host.view.initial` / `host.view.readData` (`stage_data.frame_assets` pages metadata for cold-start content picking without stuffing bodies into the page snapshot). Opening marks read immediately; rows with a destination carry `data-dimmed`; "Ignore" takes effect immediately with Host toast undo (`host.showToast`, only for Feed-only items) and `molisReflow` focus handoff; search debounces 250 ms; navigation cancels reads only while writes run to completion.

Public entry: [src/index.ts](src/index.ts) (assembler: [src/plugin.ts](src/plugin.ts); contracts: `./contract`, `./store`).

| File | Purpose |
| --- | --- |
| [src/application.ts](src/application.ts) | `FeedApplication` composition |
| [src/source-service.ts](src/source-service.ts) | Source lifecycle & configuration operations |
| [src/connector-sync.ts](src/connector-sync.ts) | Connector sync & `pullDueSource` |
| [src/new-mail.ts](src/new-mail.ts) | "New messages" batch notification (`feed_new_mail`) |
| [src/goal-promotion.ts](src/goal-promotion.ts) | Promote item to Goal via `goals.attach.create` |
| [src/rule-actions.ts](src/rule-actions.ts) | `feed.rules.*` CRUD, keyword preview & judgment rules |
| [src/route-handlers.ts](src/route-handlers.ts) | HTTP use-case adapters |

## Integration, boundaries & bounded reads

- **Goal promotion & placement**: `promoteFeedItemToGoal` calls Goals' `goals.attach.create` (discovered via `goal` object reader; hidden when Goals is absent) with only the item title (external text stays fenced material) and records Feed's link. MCP callers need `goals.subject.read`, `goals.attach.create`, and a stable Session (`authorship: "session"`); Goals confirms immediately only when `personAsked` (S-99) and skips archived/trashed goals. "Turn into…" uses `molis:placement-convert`.
- **Rules & pending judgments (`src/judgments.ts`, `src/waiting-judgments.ts`)**: `feed.rules.*` (`feed:read` / `feed:write`) manages capture rules in `feed_out_rules` (last-write-wins partial updates, no local name/keyword length cap) for the `feed.capture` judgment use. Keyword preview reads the 5 newest messages with zero model calls or writes; `preview-judgment` previews without saving; `evaluateItems` reruns on at most the 20 newest messages. Unanswered capture/home/Inbox questions persist in `feed_judgments_waiting` inside the message commit transaction (`flushPendingJudgments` after pull; single-item actions ask only their own queued items). If message or rule changed during model wait, paid judgments still record with prior basis without admitting to Inbox; disabled/replaced rules record nothing; `feed.rules.recommendations` withdraws stale suggestions while keeping history. Capture rules support opt-in personal sync (disabled by default on receiving devices; credentials/cursors/leases never sync).
- **Scheduled pulls, accounts & web queries**: automatic pulls register repeating entries in `services.due` (`source:<source_id>` → `feed.sources.wake`), passing over missed sleep times; failed scheduled pulls record interruption and consume that slot. Account sources bind per source via platform `connectors.plugin_slot.record.bind` (Feed stores zero credentials; changing account disconnects first via `feed.sources.disconnect`; `feed.sources.add_account` reads `kind: "source"` integrations). No-account sources use `services.sourcePull.connector`. Web queries use the person's default web-search source with Feed-declared `read_pages: 3` (no silent source fallback; surfaces proxy hints). Deleting a source with history kept ignores its unclosed failure Inbox items; re-adding restores under the original ID. `new-mail` notifications (`feed_new_mail`) fire once per unread batch on scheduled pulls (never on first pull or manual `feed.sources.sync`).
- **Evidence holds & concurrency (`S-98`)**: bodies live content-addressed in Home (`molis-work-evidence/sha256/<hash>`); holds live in `packages/storage` `home/home.db` `evidence_holds` via `services.evidence` (`hold` before write; `release` after delete commit; `reclaim` cleans failed/cancelled pulls in batches of `FEED_CONTENT_LEDGER_BATCH = 5000`; `evidence:collect` restricted to `feed.sources.delete`). Startup background job `feed-reconcile` (`src/runtime-reconcile.ts`) idempotently re-holds all local bodies and reconciles account state (`host.connection.changed@1`). Pulls and judgments run outside the project queue under a shared per-source lease; config change, cancel, or revocation blocks stale commits.
- **Bounded reads & refresh**: `feed.snapshot` / `feed.stage.read` default to 200 items with `cursor` / `page_size` and JSON `filter` (`item_id`, `source_id`, `search`, `status`, `unread`, `since`, `provider`, `source_label`, `sort`). `feed.sources.list` tells the Assistant every source followed here, fetched by itself or not, with its last fetch (never the account or address; `feed.sources.running` lists only the automatic ones); `feed.items.reader` pages materials separately; `feed.rules.{list,recommendations,judgments}` use the same cursor contract; history cleanup and background holds page at most 200 refs per call. Commands invalidate `["self", "home"]` (plus changed objects) after commit; the page refreshes on visibility/connection/object notice while preserving scroll, depth, and drafts.

## Storage layer (`src/store/`)

Declared in `FEED_DATABASE` (per-partition WAL library; 13 tables in `src/store/` + `feed_out_rules`, `feed_judgments_waiting`, `feed_new_mail`):

| File | Contents | Tables |
| --- | --- | --- |
| `store/items*.ts` | `FeedModule` (`query` / `commands` / `events`), import/materials, handling/read/promotion/delete, replication, Goal link port | `feed_items`, `feed_materials`, `feed_item_events` |
| `store/attachments.ts` | Message attachment metadata and lazy fetch queue | `feed_attachments`, `feed_attachment_fetches` |
| `store/sources.ts` | `SourcesModule`: source identity, listening state, scope, schedule, provider binding ref | `feed_sources`, `source_events` |
| `store/signals.ts` | `SignalsModule`: normalized events, dedupe identity, revisions | `signals`, `signal_revisions`, `signal_events` |
| `store/listener.ts` | `ListenerHost`: durable cursors, leases, retries, quarantine, raw delivery, run receipts | `listener_instances`, `listener_deliveries`, `feed_source_runs` |

Access runs solely through synchronous `FeedSql` (`store/sql.ts`: `fromPluginReader` read-only / `fromPluginTransaction` write tx in `runtime-ports.ts`; `fromProjectConnection` is test-only; zero direct storage driver imports; constructors store references only with zero DDL). Public contracts: `@molis-ai/molis-work-plugin-feed/contract` (`src/contract/`), `./store` (`sourceErrors`, `listenerErrors`), and `@molis-ai/molis-work-contracts/platform/plugin-source-pull` (`RawEventAdapter`, `RssFetchReceipt`).

## Development requirements

- Owns: Feed navigation, the source workbench, the UI, handling, and module composition, plus the tables and access of Feed Item, Source, Signal, and Listener (`src/store/`).
- Does not own: Attention facts (a platform service), Provider implementations (GitHub, Gmail, RSS protocols), or Goal facts.
- Public entry: `@molis-ai/molis-work-plugin-feed` (`src/index.ts`, exported through `dist`; do not import from `src/`); contracts `@molis-ai/molis-work-plugin-feed/contract`, `./store`, and `@molis-ai/molis-work-contracts/platform/plugin`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk` (`/rich-text`, `redactSecrets`). Direction: depend only on contracts, the SDK, and declared Module/Service/UI packages; never import another plugin's implementation ([package boundary rules](../../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - Judging (`createFeedJudgments` in `src/judgments.ts`) and waiting judgments (`src/waiting-judgments.ts`) live in this package (`tests/feed-inbox-judgments.test.ts`, `tests/feed-runtime-plugin.test.ts`).
  - Owns the 13 tables in `src/store/` (including `feed_attachments` and `feed_attachment_fetches`) plus `feed_out_rules`, `feed_judgments_waiting`, and `feed_new_mail`; `FeedModule` is the sole writer of `feed_items`/`feed_materials` (no package outside `src/store/` touches `feed_materials`, enforced by `scripts/gates/table-owners.mjs`; never re-exports Storage's evidence body library, RAC-170).
  - Every failure is an `ActionError` (`feed.<reason>` via `feedErrors` in `./contract`, plus `rss.*`, `youtube.*`, `actions.input_invalid`; provider failures wrap as `feed.connector_failed` with `details.error_code`); no local error class or status table.
  - A Provider failure, partial receipt, and retry never merge into success; a specified source must belong to the current project; credential bodies never enter Source records; Listener advances cursors only after Signals receipt, isolates failing events with raw payload, and never replays terminal states (`feed_source_runs` owned solely by `store/listener.ts`, cleared via `deleteListenerSourceState`).
  - Keyword preview reads the 5 newest original messages with zero model calls, rule saves, or Inbox moves.
  - An ignored (archived) item must be restored first before entering Inbox or reopening; deleting a source with local history deletes only unreferenced encrypted bodies (keeps all if references cannot be counted).
  - Suggestions withdraw on rule disable/rebind, content change, or revocation while keeping history; external titles, bodies, and links remain untrusted data (`redactSecrets` before model context; never create Goals directly).
  - Read boundary for Feed items of an external private account (A2 `U-01`): when another plugin in the same partition reads Feed items of an external private account, **the same-domain default allow (`scope_default`) does not apply**; the plugin must declare the Feed read permission explicitly in its Manifest and be allowed through `UnifiedPermissionService`.
- Run after a change: `node scripts/run-tests.mjs tests/feed-contract.test.ts tests/feed-item-actions.test.ts tests/feed-capture-judgments.test.ts tests/feed-connectors.test.ts tests/feed-goal-promotion.test.ts tests/feed-goal-promotion-authority.test.ts tests/feed-promote-mcp.test.ts tests/feed-promote-reader.test.ts tests/feed-native-plugin.test.ts tests/mcp-action-settings.test.ts tests/feed-inbox-lifecycle.test.ts tests/feed-local-history-delete.test.ts tests/feed-inbox-pages-loop.test.ts tests/local-web-actions.test.ts tests/feed-source-actions.test.ts tests/feed-inbox-judgments.test.ts tests/feed-inbox-schedule-error-model.test.ts tests/security-invariants-plugin-installations.test.ts tests/feed-store-declaration.test.ts tests/feed-module-repositories.test.ts tests/feed-goal-query.test.ts tests/feed-receive-chain.test.ts tests/feed-sources.test.ts tests/plugin-runtime-integration.test.ts tests/plugin-contract-ownership.test.ts`
- Related handbooks: [docs/modules/feed.md](../../../docs/modules/feed.md), [docs/SSOT-MATRIX.md](../../../docs/SSOT-MATRIX.md), [skills/molis-plugin-dev/integrations.md](../../../skills/molis-plugin-dev/integrations.md); for general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md).
