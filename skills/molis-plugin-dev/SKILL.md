---
name: molis-plugin-dev
description: The single standard for building Molis Work plugins, hand-written or authored in Plugin Studio—hard security and Manifest/SDK wire contracts, unique UUID identity (versionless, same-name AI disambiguation), uniform independent partition DBs, single ExtensionHost process, lazy srcdoc iframe UI, actions and five effect classes, opt-in S01..S22 collaboration scenarios, permanent-by-default permissions, soft craft guidance, and monorepo wiring. Use when creating or changing a plugin, Studio plugin, integration, actions, MCP exposure, action_scenes, UI views, or plugin platform contracts.
---

# How to Build a Molis Work Plugin

Start from **what the person is looking at** and **what they can do in that moment**, then declare the Manifest and connect to the unified Plugin Runtime. Official built-in, personal, third-party, and Plugin Studio plugins share **one identical runtime**: independent per-partition WAL SQLite libraries, one confined `ExtensionHost` process, one lazy `srcdoc` iframe host (mounting only visible split panes), one shared action directory, and one `UnifiedPermissionService`. At most an optional display-only `official` badge distinguishes bundled plugins — zero runtime origin branching, zero signing, and zero publisher trust tiers.

| What you are shipping | First step |
| --- | --- |
| Local JS app or integration | Run `molis-work plugin create` (allocates a UUID), develop with `plugin dev`, then `pack` / `install`. [authoring.md](authoring.md#installed-cli-workflow) |
| External service / OAuth / MCP | Declare `connection_services` & `integrations` via `definePollingIntegrationPlugin`. [integrations.md](integrations.md) |
| Skills-only content pack | Import a `SKILL.md` folder in Settings or pack `pack-content.json` + `skills/`. [skills-and-kits.md](skills-and-kits.md) |
| Plugin Studio (Coding Agent) | Write standard code plugins guided by soft **Advanced Settings**, verified in the Isolated Test Sandbox. [generated-design.md](generated-design.md) · [generated-code.md](generated-code.md) |
| Built-in plugin (monorepo) | Follow [host.md](host.md) and [Monorepo Contributor Notes](#3-monorepo-contributor-notes). |

## Where to Read

| Topic | File |
| --- | --- |
| 8-step delivery workflow & reference plugin families | [process.md](process.md) · [examples.md](examples.md) |
| Manifest, `S01..S22`, `refresh`, `file_handlers`, `ui.icon`, `toolbar_actions` | [elements.md](elements.md) |
| Five effect classes, callers, delegation, acceptance | [capabilities.md](capabilities.md) |
| Partition SQLite DBs, overview, due reminders, attention, push | [partitions.md](partitions.md) |
| Views, slots, `client.mjs` ESM, `srcdoc`, drafts, sidebar tabs | [ui.md](ui.md) · [molis-design-ui](../molis-design-ui/SKILL.md) |
| UI copy, `ui.locales`, single-source English prompts, attachments | [text-and-appearance.md](text-and-appearance.md) |
| SDK, CLI, packaging, isolated testing | [authoring.md](authoring.md) |
| Continuity: subject readers, 3-way merge, undo, Assistant handoffs | [continuity.md](continuity.md) |
| Search, sidebar Files, placement, contextual entry points | [search.md](search.md) · [files.md](files.md) · [placement.md](placement.md) · [contextual.md](contextual.md) |
| Personal-space sync (Postel tolerant reads, unknown-field preservation) | [sync.md](sync.md) |
| Integrations, OAuth, remote MCP annotations, shared accounts | [integrations.md](integrations.md) |
| Skills (`methods`), Kits, opt-in state machines | [skills-and-kits.md](skills-and-kits.md) · [state-machine.md](state-machine.md) |
| Plugin Studio: design, experience, AI, implementation | [generated-design.md](generated-design.md) · [generated-experience.md](generated-experience.md) · [generated-ai.md](generated-ai.md) · [generated-code.md](generated-code.md) |
| Prologue models & Agents · Built-in Host wiring | [molis-prologue-ai](../molis-prologue-ai/SKILL.md) · [host.md](host.md) |

---

## 1. Hard Contract (`C-01..C-12` & Manifest / SDK Wire Protocol)

Only the 12 hard security floors (`C-01..C-12`), real physical/DoS floors (`[L5]`), and the Manifest/SDK wire protocol block runtime execution or packaging:

1. **UUID identity (versionless, unsigned)**: Identify every plugin by a lowercase `plugin_uuid` (reserved Host UUIDs and `system.` prefix cannot be claimed). Omit `version`, `upgrade_compatibility`, and `publisher.signature`. Changed bytes under the same UUID prompt replacement confirmation; DB schema changes ship as a new UUID (optional `supersedes` + `services.predecessor` read-only migration). Colliding `name` values return all visible candidates (`plugin_uuid`, name, `official`, summary, capabilities) sorted by `provider_id` so AI disambiguates in context.
2. **Security vs. evolution Manifest blocks**: Top-level Manifest and security blocks (`databases`, `owner_files`, `permissions`, `local_access`) are **fail-closed** on unknown keys. Evolution blocks (`agent`, `sync`, `refresh`, `file_handlers`, action inputs) ignore unknown keys at runtime with non-blocking `manifestAdvisories` at build/pack time. Outputs validate declared fields only and never veto completed effects or paid AI results.
3. **Single `UnifiedPermissionService`, permanent-by-default & `scope_default`**:
   - Install/Enable, `local_access`, `terminal:run`, `vcs:run`, default port wiring, and site grants are action-as-grant and **permanent by default** across restarts, replacements, and uninstall/reinstall until `once` expires or manual revocation (`C-09`, stopping writes immediately). Never build private `*-authority.ts` or TTL tables.
   - Same-partition enabled plugins invoke sibling plugins, tools, platform services, Skills, and connected MCPs by default (`via: "scope_default"`) without `capabilities.consumes` allowlists — **except** `C-01..C-12` floors and **external private-account Feed items** (which require an explicit Feed read permission declaration).
   - Non-human plugins are **forbidden from creating new paid image-generation endpoints**.
   - External code packages may install into Personal Space (`<home>/projects/personal/`) with an "across all projects" install warning.
4. **Trusted identity & `C-09` write fences**: Read actor/project/installation strictly from `ActionCallContext` (never JSON input). Actions awaiting models or external services declare `scheduling: "concurrent"` and call `await caller.beforeEffect()` right before writing (`C-09` cancellation/revocation fence, not single-user 409 CAS). Never auto-replay unknown external outcomes (`C-08`).
5. **Single owner & partition isolation**: Declare `databases.partition` (`<partition>/libraries/<plugin_uuid>.db`, WAL SQLite, `CREATE TABLE IF NOT EXISTS`) and `owner_files` (`<partition>/plugin-files/<plugin_uuid>/`). Never import another plugin's internals or touch foreign DBs; call owners' public actions.
6. **Actions, five effect classes & MCP**: Define every action once via `defineAction` with a truthful `effect` (`read` | `local_write` | `exec` | `external_send` | `destructive`). Add `"mcp"` to `audiences` for external MCP exposure (no version suffix, no separate MCP block). Declare `action_scenes` with real bindings/consumers (never Host allowlists).
7. **Single-source English prompts & Skills**: Package roles (`agent`) read single-source English `prompts/<prompt_id>.md`; `methods` read versionless `skills/<skill_id>/SKILL.md`. Host injects `reply_language` once — never split per-language prompt files or hardcode reply language. Text declarations grant zero authority.
8. **Opt-In `S01..S22`, Refresh & Limit Sovereignty**: Omit unused blocks (zero wakeups). Opt into `refresh` (`manual` | `event` | `interval` | `push`), `host.onRefresh`, targeted `invalidate(target)`, `file_handlers`, `ui.icon` (`C-05`-sanitized SVG rendered via `<img src="data:image/svg+xml;...">`), and `toolbar_actions` on `ui.views[]`. Page with `readPages`/`collectPages`/`subjectContextPage` (passing `AbortSignal` and `next_cursor` until `null`, reauthorizing each page), stream via `BlobHandle`, and own all business limits outside `[L5]` technical/DoS bounds (e.g. 16 KiB IPC payload) with zero silent truncation.
9. **Observation, executors & context reads**: Observation reports carry all owner facts/evidence; partition membership applies atomically; executors own modes/windows and image providers own prompt lengths; exact selections retain every distinct `(provider, capability)`; workspace/knowledge/acceptance reads return complete authorized content within runtime bounds; questionnaires optionally declare `max_length`/`max_count`.

---

## 2. Soft Craft Guidance (Non-Blocking)

These engineering and UX standards guide hand-written plugins and Studio's configurable **Advanced Settings** — advisories never block builds, trials, or installation:

- **Start from 4 design questions**: (1) What object is the person looking at? (2) At what moment? (3) What happens on click? (4) Who else calls it (human, Agent, MCP, judgment, peer events)? Pick one reference family ([examples.md](examples.md)) rather than mixing patterns.
- **Non-Interference & zero nannying**: Never refuse unfinished drafts, demand mandatory reason fields, block single-user edits on CAS, or stack confirmation dialogs onto reversible edits. Save immediately with Undo + `.mw-toast`; reserve `host.confirm(..., { tone: "danger" })` for truly irreversible deletes and external sends.
- **Bounded queries & responsive `srcdoc` views**: Index SQLite filters, paginate lists, propagate `AbortSignal`, wire drafts to `formDraft` / `saveOnDraftFlush`, and style views with `mw-*` primitives, semantic tokens, `@container plugin-stage`, and plain-language `ui.locales` ([ui.md](ui.md), [text-and-appearance.md](text-and-appearance.md)).
- **Word lists guard floors, never business flow (decision 90)**: Keyword arrays, natural-language regexes, and "starts with / contains this sentence" branches may only (1) make a `C-01..C-12` guard stricter, (2) classify text a third party gives without a structured code, or (3) be a one-way veto that only makes the plugin do less. Comment each one with which of the three it is. Everything else goes to the model with a structured output (enum, list, JSON; code still does the arithmetic) or to a structured field written when the fact happens — never write a sentence and read it back with a regex. A person's choice is a control (checkbox, select), not a word typed into a field; "none" in model output is `[]` / `null`, not a word to strip. Test the behaviour plus a look-alike that must not count, never the list itself ([Code quality §4.6](../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#46-词表类逻辑只守安全底线与必要兜底决定-90)).
- **Never alter what the person typed (decision 91)**: What they wrote is stored, sent and shown back as "what you said" exactly as written — no cutting (`slice`, `cutHead`, first line only, `maxlength` that eats a paste), no stripping prefixes or Markdown, no collapsing whitespace or changing case; only invisible leading/trailing whitespace may go. Too long for a model call? Hand the full text over as an on-demand material instead of cutting it; refuse only at a real `L5` limit and say why. A title is a separate AI-written, editable field, never a cut of their words. Lists may show a shortened line if the full text is one click away. Only a `C-01..C-12` guard may change an outgoing copy (secret placeholders, escaping), and the original is kept ([Code quality §4.7](../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#47-不改不截用户输入决定-91)).
- **Opt-in state machines**: Omit `state_machines` for simple CRUD; declare only when multi-actor transitions require protection ([state-machine.md](state-machine.md)).

---

## 3. Monorepo Contributor Notes

For maintainers modifying Molis Work platform packages or built-in plugins inside this repository:

- **3-Question Runtime Restriction Gate**: Never add a runtime block, kill, confirm modal, read-only lock, or precondition unless it (1) directly enforces `C-01..C-12` or prevents irreversible external loss, (2) cannot shift left into docs/Skills/build advisories, and (3) cannot be replaced by direct action + Undo/notice.
- **Zero Dead Code & Zero Migrations**: When removing a lock or changing a contract, delete dead branches, glue, config switches, error codes, orphan 3-locale keys, obsolete `S-*` docs, and stale tests in the same PR (pre-release zero-migration rule). Never hardcode plugin names or 1-of-20 hooks in platform code.
- **Decision Boundary**: Coordinators and subagents cannot approve user red-line decisions on the user's behalf; any PR changing a security test from deny to allow must cite the user decision and include an explicit deny-to-allow comparison table.
- **Isolated Testing & Sync**: Default built-in plugin unit tests to `createIsolatedPluginHarness` (`T0` while coding, `T1` once before PR; [authoring.md](authoring.md#testing)), click through visible UI changes in Chrome, and update this Skill + `docs/platform/PLUGIN-DEVELOPMENT.md` in the same PR as contract changes.

## Install (External Agents)

```bash
ln -snf "$HOME/.molis-work/<release>/skills/molis-plugin-dev" "$HOME/.cursor/skills/molis-plugin-dev"
```

Read `<release>` from `release_path` in `~/.molis-work/config/installation.json` (or `node_modules/@molis-ai/molis-work/skills/molis-plugin-dev`).
