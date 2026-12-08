# Skills and Capability Packs (Kits)

Read this chapter to ship reusable practices (Skills) for Agents, or to understand how your plugin appears under **Settings › Capability packs**. For full CLI flags, bundle layout, and limits see `docs/platform/PLUGIN-DEVELOPMENT.md`; specifications live in `specs/skill-packs/contract-design.md` (Skills) and `specs/capability-pack/contract-design.md` (Kits).

## What a Skill Is

A Skill is an on-demand written procedure: a name, when to apply it, a markdown body, and optional supporting files. A Skill **grants zero permissions**—its `tools` list is advisory only, and what a round can actually call is strictly bounded by the role's tool set and `UnifiedPermissionService`. Every Skill uses one declaration shape (`PluginMethodDeclaration` in `packages/contracts/src/platform/plugin-agent.ts`) inside Manifest `methods`; built-in plugins, code packages, Studio plugins, and Skill-only content packages all pass through the same `parsePluginManifest` check.

**Skills are completely versionless** (no SemVer, no integer `version` field, and no monotonic version-bump install gate): only the latest saved Skill exists, and edits take effect immediately. Who may modify a Skill is governed by `UnifiedPermissionService` (`asset:edit:skill:<id>`) rather than multi-version publish or rollback locks.

## Skills-Only Content Packages

For personal Skills, use **Settings › Capability packs › Import from this computer**. The Host reads the selected folders, displays a preview, and packages the chosen Skills on confirmation through the same UUID and preview flow used for all other packages.

To distribute a Skill-only pack, package it as a content plugin (`kind: "content"`). The packer builds the manifest from the Skill folders and files:

1. **Directory layout.** One folder per Skill; the folder name is `skill_id` (lowercase letters, digits, hyphens). The body is single-source English `SKILL.md`; supporting files live under `references/`, `scripts/`, or `assets/`. There is **no arbitrary business count cap** on how many Skills a pack may contain (only real `[L5]` technical/DoS per-file size, path, and bundle guards apply):

   ```text
   my-skills/
     weekly-review/
       SKILL.md
       references/checklist.md
   ```

2. **`SKILL.md` frontmatter.** Supports standard single-line and multi-line YAML values (`description`, booleans, integers, lists) and normalizes common hyphenated community keys automatically (for example `user-invocable` → `user_invocable`):

   ```markdown
   ---
   name: weekly-review
   description: Run every Friday to summarize completed work and plan next week
   applies_to: both
   when_not_to_use: When only checking the status of a single task
   ---

   # Weekly Review

   1. Read tasks closed this week.
   2. Group by project and write a three-sentence summary.
   3. Propose the top three priorities for next week and confirm with the person.
   ```

   - **Required:** `description` (non-empty plain summary of when to use) and `applies_to` (`assistant`, a plugin's declared `memory_scene` such as `coding`, or `both`).
   - **Optional:** `summary` (defaults to the opening of `description`), `when_to_use`, `when_not_to_use`, `user_invocable` (`false` hides it from manual `/` invocation), `argument_hint`, `tools`, `connector_categories` (for placeholders like `~~project tracker`), and `native_only_reason`.
   - **Body:** strict UTF-8, non-empty, authored in single-source English (Host injects `reply_language`), with no arbitrary per-package skill/resource business count caps (bounded only by `[L5]` technical/context-budget guards: `500` lines / `20,000` chars per `SKILL.md` body and per-file byte limits). Describe steps and boundaries without hardcoding object IDs; data changes still go through `change-capability` with user confirmation.

3. **Package the folder.** Place Skill folders under `skills/` and add `pack-content.json` beside it with a unique `plugin_uuid`, `name`, and `publisher_id` label (`"scope": "home"` for personal packs, `"project"` default for project packs). Content packs are **versionless**—rejecting `version` and `upgrade_compatibility` keys—and updating under the same UUID replaces the pack on user confirmation:

   ```bash
   cat > my-pack/pack-content.json <<JSON
   { "plugin_uuid": "$PLUGIN_UUID", "name": "Weekly review", "publisher_id": "$PUBLISHER_ID", "scope": "home" }
   JSON
   molis-work plugin pack my-pack weekly.bundle.json
   ```

   The packer records byte size and SHA-256 for every declared resource, and the installer verifies those resources before writing the package (no runtime signing or trust tiers). See the [Skill pack spec](../../specs/skill-packs/spec.md).

4. **Install the pack.** Pick the bundle in **Settings › Plugins** or run `molis-work plugin install weekly.bundle.json [<project-id>]` (`install my-pack` packs the folder in memory first). Settings displays a preview of contents and requested permissions before confirmation; local folder import uses the exact same install service.

**`scripts/` are never executed today:** the Host flags them as executable artifacts without running them (pending OS sandboxing; see `specs/backlog/BL-skill-scripts-sandbox.md`). Do not write Skill instructions that assume a script in `scripts/` will run.

## Plugins Shipping Skills Alongside Code

Any code plugin (built-in, Studio-authored, or installed) can share domain practices with the assistant and Coding (for example, Pages' meeting-minutes Skill):

- Declare them in Manifest `methods` (`skill_id`, `name`, `summary`, `tools`) and supply bodies in `PluginDefinition.methods` or `skills/<skill_id>/SKILL.md`.
- Startup registers them; disabling or uninstalling withdraws runtime registration **without** clearing long-term `UnifiedPermissionService` grants or the user's Skill mode preferences.
- `tools` may list only names from `SKILL_TOOLS` (capability gateways and non-directory business tools). It never expands a role's tool set: at round start, the Host intersects `skill.tools ∩ role.tools`.
- `agent.skills` is private to your plugin's own Agent; `methods` exposes Skills to other Agents.

## After Installation: Who Uses Them

- **Catalog identity.** A Skill is identified by `(plugin_uuid, skill_id)`. `SkillSelection` adds only the installation ID to its `SkillRef` and always points to the current (latest) Skill body. Local editing recognizes personal authored work from the scoped authored-pack UUID and locally authored installation; importing an external bundle sharing that UUID never grants edit access.
- **Default-on and pack-level switch.** Newly installed or imported Skill packs default to **enabled**. Under **Settings › Capability packs**, the person can toggle the entire pack at once or tune individual Skills across three modes: **Auto** (assistant/Coding sees name + description each round and loads the body on demand), **Manual only** (loaded only when explicitly invoked via `/` in Assistant or "Choose method" in Coding), or **Off**. Disabling, uninstalling, and reinstalling the same plugin UUID preserves the user's mode choices and long-term grants.
- **Per-round body budget.** Auto-selected Skills are admitted by character budget derived from the active model's context window (`skillAutoChars`), with no arbitrary Skill count cap. Measured on actual delivered body text in relevance order, the first Skill that exceeds remaining budget stops further auto-loading (`over_limit`), and the tool reply's `cut` field reports how many were omitted. Rounds with an unknown context window skip auto-loaded Skills. Coding supports both manual external Skills and shared planning Skills. At round start, the Host resolves `SkillSelection` and freezes the bodies; delegating from Assistant to Coding carries that round's selected Skills along.
- **Usage records.** Usage is logged only after a round accepts the Skill body, storing the reference and display name so history remains readable even after uninstall.

## Kits: How Your Plugin Appears

**Capability packs (Kits)** group everything used for a domain in Settings: Skills, MCP servers, tools, roles, and role prompts. Kit aggregation (`gatherKit`) reads live from each owner with **no caching** so edits, installs, and toggles appear immediately.

Each instruction's `used_by` renders in the reader's language using your plugin's locale key + args (or `{ literal }` for untranslated text). Provider display names come from Manifest `name_text`, falling back to `name`.

- **Every plugin is a kit.** Identified by its unique `plugin_uuid` with zero extra Manifest keys. Owners report contents automatically: roles (`agent.roles`), prompts (`agent.prompts` and registered instruction prompts), Skills (`methods`, `agent.skills`), role `host_tools`, and MCP servers attached to connections from your connector driver. Two built-in non-plugin kits also exist: "Built into Molis Work" and "Your characters".
- **Usually no report action needed.** Only write `defineKitReportAction` (`@molis-ai/molis-work-contracts/platform/kit-report`) if your plugin stores extra prompts, roles, or MCP servers outside Agent Definitions and Agent Host's MCP registry. It must be read-only, make no network calls, and report only `prompt`, `role`, or `mcp` items; the aggregator stamps ownership from your `plugin_uuid` and ignores self-claimed sources, Skills, tools, or kit headers.
- **Prompt ownership.** `agent.prompts` attaches to roles via `role.prompts` (omitted = all roles of this plugin). Direct model instructions (`defineInstructionPrompt`) may optionally set `role_id` to one of your declared `agent.roles` (unknown IDs fail with `agent_definitions.instruction_role_unknown`); omitted defaults to the personal assistant.
- **Tolerant `agent` fields.** The SDK reads recognized fields on `agent`, its roles/prompts, and `agent.subagents`, reporting unknown field paths as non-blocking build/validation warnings (shown in Studio build warnings) while ignoring them at runtime. Separate `databases` and `owner_files` declarations continue rejecting unknown fields.
- **Kit status.** Derived live from entries, never stored separately. Missing capabilities, unbound connections, or `native_only_reason` surface as actionable status lines—keep `requires`, `connector_categories`, and `native_only_reason` truthful.
- **Export & import (`format: "molis.kit-pack"`).** Exports the Host's retained content package, the user's prompt overrides, and references to roles, tools, and MCP servers (never connection config, URLs, or credentials). Import routes each piece to its owner: content packages install normally, prompt overrides apply only after user confirmation, and references check local availability.
- **Why content packs never carry prompt overrides.** Installing a pack must never silently alter a user's prompts. Prompt overrides belong solely to the person.

## Self-Check

- [ ] Locally imported Skills appear in Settings; CLI-packed content bundles preview, install, and export cleanly.
- [ ] Invoke once via `/` in Assistant and once via "Choose method" in Coding (when `applies_to: both`).
- [ ] `tools` contains only `SKILL_TOOLS` entries; instructions never depend on executing `scripts/`.
- [ ] Every plugin prompt sets `role_id` or `role.prompts` when targeting a specific role, leaving only assistant prompts unassigned.
