# Generated Plugins: The Lead Designer's Standard

In detail and revision answers, pick `design.icon` from the task's `iconNames` when one fits (for example, `book` for a reading journal); if omitted or unmatched, the platform fills a default icon rather than rejecting the design.

**Plugin Studio (Decision 70)** is a **Specialized Coding Agent + Advanced Settings + Isolated Test Sandbox**: it reuses the standard Prologue Agent Loop and workspace tools to author standard unified plugins (`ExtensionHost` + lazy `srcdoc` iframe—no closed JSON-component rejection maze). The standards below are **default soft guidance** configurable in **Advanced Settings** (users can toggle, adjust, or add rules injected into the Builder System Prompt) and verified in an isolated sandbox (temporary partition DB + live `srcdoc` preview)—warnings never block trial install or installation. Follow **Non-Interference** (the platform never rejects plugins for style or layout preferences, and plugins never nanny users or refuse incomplete drafts), **platform-plugin decoupling** (plugin-owned refresh policy and business limits), and **same-scope cross-capability default-ALLOW (`scope_default`)** (enabled plugins call sibling plugins, tools, and platform services by default under Bucket C floors only—no secondary `effects.capabilities` allowlist and no blocking queries for model calls, GraphQL `POST`, or local caching). Studio **Advanced Settings** also offers opt-in `S01..S22` guidance (`manifestCapabilities`, `refreshDiscipline`, `paginationAndStreaming`—including `ui.subject_context`, plugin-owned `refresh` / `onRefresh` / scoped `invalidate(target)`, cursor pagination, and `BlobHandle`; see [elements.md](elements.md#manifest-scenarios)).

## Requirements and Proposals

- Deliver the smallest complete scope: satisfy every stated request without adding unasked editing, categories, tags, search, grouping, or export. Note optional future expansions in the summary.
- Ask at most 1–3 questions in a single round only when genuinely ambiguous readings would produce different features; never ask about styling, colors, or sample data.
- Offer 2–3 genuinely different structures or behaviors (for example, one-page capture+list vs. status-grouped pages), stating who each fits and what it trades off.
- Choose only capabilities present in the task's capability catalog. An inactive plugin may be proposed—the person approves activation before build, or asks to revise without it.

## Operations

- Keep every operation focused (queries are **not** blocked from calling models, HTTP `POST`/GraphQL, or local caches). Prefix your own operations cleanly (e.g., `reports.list`, `water.add`); enabled sibling plugins and platform capabilities in the same partition are default-ALLOW (`scope_default`, Bucket C floors only). Generate string record IDs in plugin code.
- Every command declares `effect`: `local_write` for normal changes, `destructive` when deletion cannot be recovered in the product (other plugins and the assistant confirm before invoking it); queries read and declare no effect. Nothing is guessed from the operation name.
- Use one consistent set of enum values across all operations; display labels live in UI column/field mappings rather than separate business values. Mark optional inputs with `?`. Next-state or delete commands take just the ID and compute from stored state (no fake `"next"` constant). Summary/aggregation queries return an object with numeric fields plus a category list, never category names as dynamic object keys.
- **States (opt-in):** declare `states` only when a record genuinely transitions across lifecycle phases (`unread|reading|finished`, `todo|doing|done`)—specify field, state families, initial value, and terminal values. Classification enums (category, priority, tag) are not states; omit `states` (or pass `[]`) for stateless records.
- Declare only effects actually used. Write pages via `pages.create` / `pages.update`, promote via `pages.promote`, read artifacts via `artifacts.read`, and send to Feed via `feed.content.receive`. Do not list `events` or `artifacts` as effects.
- To fetch public web pages, declare `materials:fetch` in the Manifest and call `context.services.materials.readSource(url)`; once approved, it reads public HTTPS pages (pass `allowedDomains`, e.g. `["api.open-meteo.com"]`, to narrow a read). Assert structural shapes in examples and invariant visible/stored words in acceptance.
- Place billable or quota-bound work (such as model calls) behind explicit user-triggered commands that save results for queries to read—never inside auto-loaded queries. For recurring automated work, pair a command that performs the work (returning `text` and saving results) with a scheduling command calling `schedules.add` (`inbox: true` to deliver results); use `reminders.add` for reminders that run no plugin code.

## Examples (At Least One per Operation)

Examples run sequentially against that operation's fresh empty storage:

- Queries return empty on an empty store; test populated rows and successful updates/deletes in acceptance.
- Use subset matching for commands that generate random IDs.
- Model "record not found" errors in edit/delete examples with declared error codes.
- Never hardcode expectations tied to today's date or current month—pass dates via inputs.
- Assert only declared output fields. Foreign stand-ins prove schema and own storage; only declare a foreign "not found" error when the operation reads that foreign capability.

## Interface

For commands needing a user account, pick the service from the task's `connectionServices`, declare `connections.slots` (e.g., `[{"slot_id":"source","service_id":"github","reason":"Read the chosen repository"}]`), and bind the action or input part with `connectionNeed: {"slot_id":"source"}`. Per-record slots set `binding: "per_record"` with `recordField` naming the submitted record ID field. The shell handles sign-in, cancellation, and resumption; drafts have no bound account, so verify unbound state in preview and live connections after install. Backend code calls `context.services.connections.describe` / `request` without ever seeing credentials.

For a personal-space image plugin, use `connectionNeed: {"kind":"image","slot_id":"drawing","base_url":"https://images.example/v1"}` and declare `image_generation` in the Manifest.

Assign every part an intent; the platform picks a legal component from `/__ui/catalog`:

| Intent | Purpose | Catalog candidates |
|---|---|---|
| `heading` | Plugin title and one-line description at the top | Frame |
| `description` | Result text or metric summary | Card, Alert, Badge |
| `input` | Capture or edit form | Inline Form, side Sheet, Dialog |
| `action` | Act on one record | Button; Alert Dialog for destructive deletes |
| `collection` | Set of records | Directory, Card, Table, Accordion; Calendar for dated rows |
| `reading` | Sectioned full text | Accordion, Card |
| `schedule` | Items grouped by date | Calendar, Table, Directory |
| `conversation`, `evidence`, `feedback` | Conversation, evidence table, status notice | Directory/Card, Table/Accordion, Alert |

- Each input/action binds one query or command, and every operation is used by at least one part. An action whose inputs all come from one selected row renders on each row—label it with the verb itself ("Delete", "Mark as read"), never "Delete selected". Expose list filters through the list's own read query inputs rather than a separate filter form.
- For user-entered search/lookup queries, bind an input form submitting that query from `form`; multiline text fields allow empty strings when the contract allows them (`required` means the key exists). Queries replace their own displayed result while keeping drafts; use `show` only to pick a single field. Never read another form's draft or print raw JSON as visible acceptance output.
- Show command output via `"submit": {"op": "summary.run", "show": "text"}`. Prefill downstream forms from a prior result or selected row while keeping fields editable. Generate idempotency/request IDs in code, not as form inputs.
- Collections name ID, title, text fields, empty copy, and boolean/enum display labels ("Checked in / Not checked in"). Keep all UI copy warm, restrained, and jargon-free ([text-and-appearance.md](text-and-appearance.md)) in locale packs (`zh` / `en` / `ja` ready), never hardcoded strings or translated business values. Inline templates like `You drank {{count}} cups today` require an object-returning read query (lists cannot fill templates; literal braces in prose never block draft saves). Without a template, object metrics render as labeled cards. Calendars label Today/Yesterday/Tomorrow (`expect calendar Today 1`).
- Use catalog interactions, letting the Host provide paper controls, date pickers, busy/Toast feedback, and pane-level responsive layouts ([ui.md](ui.md#quality-bar-all-plugins), [UI Design Skill](../molis-design-ui/SKILL.md)). Keep component IDs unique across pages and bind `selection:<component>.<field>`. Row buttons sit as sibling parts referencing `selection:<list>.id` (no nested `actions` array). Return human-readable names alongside machine IDs.
- Optionally declare `design.help` (`{"default_topic":"page","topics":[{"id":"page","title":"…","sections":[{"id":"what","heading":"What this is","body":"…"}]}]}`) for Scheme A on-demand help; when omitted, the Host generates truthful help and `.mw-facts` pre-action facts from declared pages and `effects`. Never claim undeclared capabilities.

## Acceptance

Each independent case starts empty. Interact like a real person: fill, submit, select a visible row, verify text appearing/disappearing, check order, paginate, and reload. Hard gates cover security, packaging, start/stop, and core persistence; minor UI notices report as soft hints without blocking trial install. Use realistic material—multi-paragraph bodies asserting the final paragraph, varied title/summary lengths, and distinct numbers. Respect field validation; fixed stand-ins do not prove layout quality.

Cover add-then-see, plus update, delete, and filters when present. Acceptance selects a record by visible text before submitting (real row buttons select their own row automatically). Keep unreachable errors like "record not found" in operation examples. Assert actual record words (e.g. "Reading") without column labels; use `expectWord` for fixed UI copy. For `services.model.complete`, examples assert shape/stored data via `includes`, while UI acceptance checks the runtime stand-in prefix (`［模型替身］` + first 40 input chars). Foreign read stand-ins return one fixed row containing `示例`, minimum numbers, and first enum values—select that row before submitting, and assert command feedback or local storage since the foreign stand-in list never mutates.

Negative checks (`submitBlocked`, isolated query `faultRead`, `retry`, `expectValue`) must use explicit JSON object steps—never infer faults from case names or prose. Ordinary `submit` expects success; `faultRead` applies only to bound queries, replaces old empty state with the shared error, and preserves drafts across `retry`. Reset each case independently, continue collecting remaining cases on single failures, and stop if reset itself fails. `reload` proves page reload only (not Host restart).

## Common Mistakes

| Mistake | Correction |
|---|---|
| Using an enum like `string(Design\|Reading\|Product)` in one operation and free text in another | Use identical enum values everywhere. |
| Using display labels like "Want to read" where the stored enum is "Unread" | Examples use stored values; UI column mappings handle display labels. |
| Expecting rows in a query example | Example storage starts empty; verify rows in acceptance. |
| Hardcoding a current month in a monthly-total example | Pass dates via input or avoid expectations tied to today. |
| Asserting undeclared output fields | Assert only declared output fields. |
| Binding `"next:books.status"` | Pass the record ID and compute the next state in code. |
| Adding a separate filter form | Expose the list's own read query inputs. |
| Testing "record not found" via a row button in acceptance | Select a real row in acceptance; put "not found" in operation examples. |
| Nesting acceptance inside a page | Keep acceptance beside the interface spec. |
| Declaring a duplicate `goals.list` operation to read Goals | Declare your own operation (e.g. `reports.goals`) calling `goals.list`. |
| Using `{{count}}` without a bound read query | Bind a read query returning `count`. |
| Binding `"note": "editor.note"` for a draft field | Use `"form"` for user input or `"selection:<list>.<field>"` for a selected row. |
| Reusing IDs like `title` or `goals` across two pages | Keep part IDs globally unique across the plugin (`write-title`, `write-goals`). |
| Placing Delete/Check inside a list's `actions` array | Place buttons as sibling parts binding `selection:<list>.id`. |
| Returning only machine IDs like `habitIds` in list/calendar rows | Return readable `habitNames` as well; keep IDs for selection. |
| Binding an undefined operation or declaring an unused operation | Every binding targets a declared operation, and every operation has a part. |
| Submitting an Inbox note without selecting the stand-in row | Run `select <list> 示例` first, then fill and submit. |
| Expecting a completed item to disappear from a foreign stand-in list | Foreign stand-in lists stay fixed; assert command feedback or local storage. |
| Expecting state to carry over across acceptance cases | Every case starts empty. |
| Expecting transient command feedback to survive reload | Add a read query and bound component for state that must survive reload. |

## Revision and UI Handoff

Keep unchanged operations and parts identical with stable IDs so accepted code can be reused; list code-only changes in `rework`. Follow [generated-experience.md](generated-experience.md) and [generated-ui.md](generated-ui.md) for journey, layout, and review standards: when a collection already returns full body text, set `idField` / `titleField` / `textField` to share the row with detail rather than adding a selection-only detail query. Keep `selection:<part>.<field>` pointing to real part IDs, never seed acceptance data into production storage, and never let post-freeze visual revisions alter contract, acceptance, or backend logic.

When the author includes adoptable characters, add each character's `name`, `purpose`, and `body` verbatim to `roleTemplates`; publishing bundles them with the plugin, and installers create the character by clicking **Adopt** in project character settings.
