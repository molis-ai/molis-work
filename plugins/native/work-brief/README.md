# Work Brief

The reading index follows the sections of the version on screen. The current brief has five sections. An earlier version offers only sources and the state of the project. Selecting a section scrolls the panel under the header and leaves any edit in place.

The brief owns its layout. Its citation, attention, change and next-step slots accept object rows rendered by the workbench from other plugins' presentation declarations. The brief itself offers chip, row, card and peek presentations to other surfaces.

You can publish a home brief or a topic brief. Saving a copy in a project creates a separate topic and leaves the project’s home brief intact. The copy keeps the text of the brief, attention items and proposed steps. It excludes source identifiers, permissions and executable actions. Each brief and edition has a unique ID. Independently created home briefs use the same sync key so that conflicting edits can be resolved. The pinned mark matches the `source_revision` in the version service by the `edition_id` that syncs with the body, so two devices that write a version with the same number do not share the mark.

Pinning, publishing and comparing use the caller’s current access to citations and attention items. The platform reuses the latest active pin if the visible content still matches. If access changes, publishing again omits hidden citation details and attention items. Earlier pins keep their original content. Save retries return the same edition with the caller’s current access applied. Edits, proposal decisions and step marks also filter the returned content.

The home page shows the opening sentences and their sources through the plugin overview’s `lede`. Open Work Brief to edit the text, compare versions or review proposed actions. Removing Work Brief also removes its sentences from the home page. Each project and the personal space contribute one `brief` row to the platform overview when their home brief has text. The first sentence supplies the title if none was provided. The personal overview collects these rows through `overview.read`.

Package name: `@molis-ai/molis-work-plugin-work-brief`. An internal workspace package, one instance per partition that enables it (`createWorkBriefPlugin()`, the factory declared by `registration` in `src/registration.ts`; the page entry is the `workbench` export of the same file). The database is the partition database `<partition>/libraries/<plugin_uuid>.db` (`databases.partition`), and nothing is assembled by hand in the Host. For the requirements see [specs/work-brief/spec.md](../../../specs/work-brief/spec.md), for the contract design see [contract-design.md](../../../specs/work-brief/contract-design.md), and for the layout see [docs/design/archive/work-brief-core/](../../../docs/design/archive/work-brief-core/README.md).

## Scheduled issues

A space keeps any number of rhythms (`brief_rhythms`): when, three sentences or one page, and an optional line of the person's own words. Each time writes one brief of its own (`scope: "issue"`), told from the end of that rhythm's last issue, so the main brief and what the person changed in an earlier issue stay as they are. The page opens on the newest issue; the main brief is one press from there. The home page shows the newest issue as one line under the opening sentences (`lede.latest`), the directory one line for each rhythm.

- **The clock is the platform's.** `services.due` keeps one repeating entry for each rhythm that is on. A time nobody was running for is said on the page and in one notice, never made up. While the person holds back all that runs by itself, the page says when the next one really comes, and one that is being written is heard of as it ends.
- Picking a next step opens its linked item when available. Otherwise a new conversation shows just that step and its reason as removable material. The person writes and sends the message.
- **The Assistant writes.** `assistant.scheduled.run` opens a conversation whose round only reads, names the `work-report` Skill and hands in once with `work-brief.issues.hand-in`. The platform fills in which run it is for; the round is not told. The hand-in writes the draft and nothing else.
- **What it stands on is looked up afterwards.** When the round is over the platform wakes Work Brief (`services.due.watch`). It reads the cited objects itself, and goes by the round's recorded look-ups and by what each plugin offers an Agent to read for how the sources stood, then keeps the issue. A source that could not be read is named in the issue. The next one goes back to when it was last read, however many issues ago, and it counts as made up for only once a round has looked it up.
- **Nothing late is kept.** Stopping, turning the rhythm off, deleting it, leaving a kind of content alone, turning Work Brief off, or taking back something the round reads by ends the run; what comes in after that is refused, and it is asked once more as the issue is written. An answer that was never handed in is kept whole instead, marked as having no sources, unless something was taken back.
- **Nothing stands in the way of the next one.** Whoever pressed for an issue may leave before its conversation is known: a minute later it is found again, or said to have been cut off, and never asked for twice (C-09). A time that comes while an earlier issue is really being written is told of by the next; one whose conversation the person paused, or that is over without having said so, is given up for the new one. What was said of a missed or lost time is taken down once an issue tells of it or its rhythm is deleted.
- **Private content** (`feed:read`, `sessions:history`, `work-records:read`, `workspace:read`, `connections:use`) is the same as the Schedule plugin reads. Each kind has a switch on the page (`brief_reads_off`, `work-brief.reads.save`), shown before the first rhythm is turned on and the same for every rhythm of the space. Only the person sets it. It says what issues are written from, and is no permission of the plugin's: that comes with the install (S-94). What is off is named in the issue. With any kind off, work records tell only what was done and not their text, which may hold it. Conversations with an AI take in those of Coding as well as those of outside tools, and mail is left alone in a connected mailbox as in a feed (`tells_of`); of a mailbox its service says so, whichever way the account is connected. What an MCP server the person added gives is a connected account's, mail or not, for nobody can tell. What a plugin made of such content goes with it, in the library and in a search too. The issues themselves do not: the next one goes on from the last, whatever that was read from. A conversation is read whole or not at all: with only the project's files off, what it quotes of a file stays part of the conversation.
- **Other plugins** may set a rhythm, change it, turn it on or have one written. They are kept with it (`for_plugins`), the page names them, and those issues are read from only what they may read too. The person's next issue goes on from their own last one, so nothing that was left out for a plugin is lost (`IssueFacts.for`). The platform holds the round to that and to the switches (`for_plugins` and `without` of `assistant.scheduled.run`).

## Where to read the code

The public entry point is [src/index.ts](src/index.ts).

| File | Purpose |
| --- | --- |
| [src/plugin.ts](src/plugin.ts) | The partition instance: connects the database and the action catalog to the handlers, and writes the `brief` row of the overview table |
| [src/briefs.ts](src/briefs.ts) | Reads each source's overview and each basis as the caller (`actions:delegate`), saves/refreshes/edits briefs and merges proposals, runs or marks next steps, and pins a version as an artifact |
| [src/issue-actions.ts](src/issue-actions.ts) | The actions and answers of scheduled issues: rhythms, writing, stopping, the round's hand-in and the plugin's own wake |
| [src/issues.ts](src/issues.ts) | `IssueWriter`: keeps the times, has one issue written, takes and checks what was handed in, stops, and puts things right after a restart |
| [src/issue-store.ts](src/issue-store.ts), [src/rhythm.ts](src/rhythm.ts) | The rows of rhythms and runs; which kind a timing is and where a first issue begins |
| [src/model.ts](src/model.ts) | The plugin identity constants and view/slot IDs, the shapes of the brief, version, basis and next step, and the comparison between two versions |
| [src/presentation.ts](src/presentation.ts) | The presentation declaration and the home page overview (the opening sentences are handed to the home page through `lede`) |
| [src/store.ts](src/store.ts) | Work Brief's error codes, action contract (list, read, save, refresh, change, handle a proposal, pin, next step), partition database schema and reads/writes (`work-brief`), overview projection helper, and sync/replication validation |
| [src/manifest.ts](src/manifest.ts) | The plugin manifest and its action text bindings |
| [src/ui.ts](src/ui.ts) | Declares the workbench main view and the four object references: basis, pending, change and next step |
| [src/browser/](src/browser/) | `factory.ts` exports the page entry, `client.ts` builds the reading area on the isolated frame's `host.root`, reads versions and connects actions, `brief.ts` holds browser types, shared parts and draws the body of each version, and `issues.ts` with `issues-view.ts` are the scheduled issues |
| [src/styles.ts](src/styles.ts) | The page layout, arranged by pane width (`@container plugin-stage`). In a narrow pane, the version, refresh and help operations in the page header wrap by available width. |

## Development requirements

- Owns: the brief and its versions, the basis of each sentence at save time (object, then-current version number and title), manual changes, pending proposals, the handling of the next step, pinned versions, and this partition's `brief` row in the overview table.
- Does not own: other plugins' content and state (read only through their public overviews, readers and actions; objects on the page are handed to the platform surface slots); the clock (`services.due`); calling a model (the Assistant writes: drafts come through `work-brief.briefs.save`, scheduled issues through `work-brief.issues.hand-in`).
- Public entry: `@molis-ai/molis-work-plugin-work-brief` (`src/index.ts`, exported through `dist`); contract `@molis-ai/molis-work-contracts/platform/plugin`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`. It does not import another plugin's implementation ([package boundary rules](../../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - It reads and writes only its own database; it does not query other plugins' tables and does not copy their state. A source or basis that cannot be read is marked stale, a gap or unauthorized; it is not made up, and not treated as "normal" or zero.
  - A draft is saved anyway and is not refused as a whole because it is incomplete (the non-interference principle of decision 70): a sentence with no basis and no mark that it was spoken is marked "No basis given"; a basis that cannot be read as the caller at save time is marked "Can't be read" (the then-current title is not kept); a next-step action that is unavailable at save time is marked "Next step unavailable" and cannot be run directly. The marks are stored with this version and shown sentence by sentence and step by step on the page.
  - A refresh does not call the model; if nothing differs from the previous version, no new version is saved. Opening the page only reads stored content; it does not refresh and does not start a task.
  - A sentence the person has changed is not directly overwritten by a new draft: when they differ, the draft waits as a proposal for the person to choose place by place. Each choice in `work-brief.proposals.resolve` must carry the `expected_edit_id` from that sentence in `work-brief.briefs.get` → `edits`. A change in another window stops the merge. The page keeps choices for unchanged edits and asks again only where needed, even if an edit restored the same wording. Discarding a draft leaves the current brief intact.
  - When a caller other than the person refreshes, the sources and bases it cannot read are not written as gaps; what is returned to any caller is only the part it can see.
  - A saved step and its receipt retain the readers that supplied the source and the action target. Each read and each run checks the original readers under the caller’s current access. An unavailable original leaves the wording in place, hides the outcome and disables the action until access returns. Another reader with matching object IDs cannot restore access.
  - When the run of a next step has no confirmed result (canceled, revoked, process stopped), it reads as "Result not confirmed", and the person checks and clears it; it is not rerun automatically.
  - It is fully usable in a project without Goals; it recognizes no plugin's own status words, and whose turn a source is on comes only from the content of this brief and its comparison with the previous version.
  - A write lands on the brief's current version at that moment, and the caller does not carry a read version number. A sentence the person changed while waiting for the model or for source reads is compared in the same transaction as the write; a draft that does not match is stored as a proposal and does not overwrite the person's wording (every version stays in the version list). Every failure is an `ActionError` with code `work_brief.<reason>`.
  - UI text goes through the language files (`locales/`), and the text must not contain `<`, `>`, `&`, `"` or `'`.
- Run after a change: `node scripts/run-tests.mjs tests/work-brief-issues.test.ts tests/security-invariants-work-brief-issues.test.ts tests/work-brief-plugin.test.ts tests/security-invariants-plugin-installations.test.ts`; for page changes, run `tests/ui-text-locale-files.test.ts` and `tests/work-brief.e2e.test.ts` as well (the latter uses the separate test browser named by `MOLIS_WORK_TEST_CHROME`).
- Related handbooks: [skills/molis-plugin-dev/SKILL.md](../../../skills/molis-plugin-dev/SKILL.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Refresh and lists

At build time the browser code and styles are bundled into `dist/client.mjs`. The workbench loads this module on demand when a brief is opened. The page first shows a loading hint in its own `srcdoc` frame, then reads the body with `host.invokeAction`. Objects of other plugins are handed to the workbench through `host.view.surfaceSlot` to show. When a brief changes version or is closed, these surface slots are released.

When a brief is opened and when the page becomes visible again, the page reads the saved version and checks references under the current permission. The Host's `onRefresh` also takes this read path. A notification with an object scope affects only the matching brief, and a sentence being edited updates after the edit ends. "Refresh brief" on the page additionally calls `work-brief.briefs.refresh` to re-read the sources, and saves a new version only when something changed.

When the main brief publishes a new version, it updates this page, the home page, search and the personal overview. A topic brief updates the matching entries in the home page and search. Waiting or withdrawing a proposal affects only the brief page. Pinning a version notifies the page and search to update, and the brief's own revision number and modified time stay the same. The handling of a next step is notified to this plugin by the Host through the brief ID that the command returns. The refreshes of the home page, the overview and search all take data from the local partition.

Every brief is an independent object: the home page brief, topic briefs and copies saved as new each have their own number. The directory, search and links elsewhere open one as its own tab by the `brief` number, and the page shows that one through `host.onOpenRecord` and `molis-work:select-item`, so the main view declares `accepts_objects`. The page draws one brief at a time and has no clickable list rows, so it does not declare `record_row` or `search_row`.

Hints on the page (a merged proposal, a pinned version, the result of a next step and so on) go through the workbench's `host.showToast`, failures go through the SDK's failure hint, and the page brings no hint box of its own. After the version menu, the basis popover and the sentence edit box are closed with Escape or "Cancel", focus returns to the button that opened it.

`work-brief.briefs.list` and `work-brief.versions.list` accept `PageRequest` and return `Page<T>`. Omitting the cursor starts at the first page; pass the returned `next_cursor` into the next request until it is `null`. The brief list has the main brief first, and the rest in descending update time, with ties broken by ID. The version list can take `brief_id` and is in descending version number. The body is read through `work-brief.briefs.get`, and the directory is requested when the version menu opens.

## Local development

```bash
pnpm --filter @molis-ai/molis-work-plugin-work-brief typecheck
```

```bash
pnpm --filter @molis-ai/molis-work-plugin-work-brief build
```

## Home opening text

The Home opening preserves every saved claim and its source plugins. Reading another owner’s Home overview follows its cursor before matching references. A citation’s title and the saved opening text retain their complete strings during replication.
