# Molis Work

> **Decision 70 (2026-11-28) Transition Notice**: All new code and reviews follow [`AGENTS.md`](AGENTS.md), [Decision 70](specs/post-anticorruption-roadmap/reference/decisions.md#decision-70), and the [Slimming & Unified Permissions Spec](specs/slimming-and-unified-permissions/spec.md).
> Core target: enforce only the 12 Bucket C hard security floors (`C-01..C-12`) under the Non-Interference Principle; unify all plugins on unique UUIDs, per-partition SQLite databases, a single ExtensionHost, and lazy `srcdoc` iframes (zero runtime signing or plugin semver); consolidate default-permanent grants and same-scope cross-capability access (`scope_default`) in `UnifiedPermissionService`; and rebuild Plugin Studio as a specialized Coding Agent.
> Any pre-113 notes below describing legacy database-version refusal, Home-level plugin DBs, publisher signing, Seatbelt sandboxing, or `tooling/versions.json` are transition-era records and will be updated or retired with code in Batches `113-2`–`113-8`.

**English** | [简体中文](README.zh.md)

Molis Work is a local-first **Agent OS**, **human-AI and team collaboration workbench**, and **multi-plugin platform**: you, the built-in Assistant, and external AI Runtimes work together across projects and mainlines on goals, sessions, feeds, code, documents and calendar, with every fact kept by the plugin or module that owns it (currently local single-Home collaboration, evolving toward shared team projects and team memory).

The platform provides one resident host per Home, a shared action catalog with grant guardrails, the plugin runtime, the workbench shell, one Prologue AI runtime (Assistant, sub-agents, background tasks, memory, work records, skills and capability kits), and platform collaboration capabilities including project guidance, external AI session integration, work mainlines, trusted user decisions, itemized acceptance and object work terminals. Choose [which plugins each project uses](#one-base-plugins-as-you-need-them). Shelf is built into the workbench side panel. Each plugin registers its capabilities once in the action catalog, where pages, the Assistant, workflows and external MCP clients call them as granted.

The Goals plugin is for a boring way long-running work fails: a new Session cannot see the last one, the original outcome drifts as local decisions pile up, and “done” is a sentence with nothing to check. What is missing is not a smarter model. It is one project record every Runtime can read: the accepted Goal, how it was split, what is blocked, and what counts as done.

Molis Work keeps that record locally. Codex, Claude Code, OpenCode, or another connected Harness updates the same Goal. You confirm material changes. You can see how far the work has got without asking the model to recap.

It does not ship a model: you configure models and keys in Settings, and the Assistant and plugins such as Coding, Schedule and the plugin studio run through the Home's one Prologue Runtime. External Harnesses still read and write through MCP; Molis Work does not dispatch work for you.

The longer derivation (WeChat article, link forthcoming): *[placeholder — 公众号文章待发布]*. Draft: [From conversational facts to ledger facts](https://github.com/adeptify/article/blob/main/AI%E9%95%BF%E7%A8%8B%E4%BB%BB%E5%8A%A1-%E4%BB%8E%E5%AF%B9%E8%AF%9D%E6%80%81%E4%BA%8B%E5%AE%9E%E5%88%B0%E8%B4%A6%E6%9C%AC%E6%80%81%E4%BA%8B%E5%AE%9E.md).

## Three ways to use it

Same project, three surfaces.

### Desktop

A native macOS window: focus one Goal, then open a terminal that stays bound to it.

<p align="center">
  <img src="docs/screenshots/showcase/desktop-focus-en-dark.jpg" width="32%" alt="Molis Work Desktop: focus one Goal beside the Goal Navigator">
  <img src="docs/screenshots/showcase/harness-runtime-en-dark.jpg" width="32%" alt="Molis Work: a terminal bound to the selected Goal">
</p>

<p align="center">
  <sub><b>Goal workspace</b> · historical Goal-around-the-tree surface, not the current event document &nbsp;·&nbsp; <b>Goal-bound TUI</b> · the terminal belongs to this Goal</sub>
</p>

### Inside a Harness

Open Molis Work in the Harness side browser and keep working in the same window. Narrow: the Goal list. Wider: the current Goal and its TUI.

<p align="center">
  <a href="docs/screenshots/showcase/harness-narrow-en-dark.jpg"><img src="docs/screenshots/showcase/harness-narrow-en-dark.jpg" width="32%" alt="Harness side panel: Goal list"></a>
  <a href="docs/screenshots/showcase/harness-runtime-en-dark.jpg"><img src="docs/screenshots/showcase/harness-runtime-en-dark.jpg" width="65%" alt="Harness side panel: current Goal and bound TUI"></a>
</p>

<p align="center">
  <sub><b>Narrow</b> · Goal list beside the conversation &nbsp;·&nbsp; <b>Wide</b> · current Goal and a TUI bound to it</sub>
</p>

### Web

The same local project in a browser. Desktop and Web share data under `~/.molis-work`.

![Molis Work Web: Goal Tree (historical workspace surface)](docs/screenshots/showcase/web-workspace-en-dark.jpg)

These images show the workspace, Goal list, Goal-bound terminal, and macOS status item. They are historical product surfaces, not the current Goal event document. The current Goal opens as a document: title, outcome, the current status callout, requirements and the timeline, whose events expand in place; the terminal is one switch away in the header.

Built-in Runtime recipes cover Codex, Claude Code, OpenCode, Pi Agent, and Grok Build. Other Harnesses can use the same project through Molis Work's MCP server and authorized action tools.

### The workbench today

<p align="center">
  <img src="docs/screenshots/soft-workbench/home-en.jpg" width="49%" alt="Project home: today's work, a day strip, the Goal in progress and the day's events, with a note and things at hand in the margin">
  <img src="docs/screenshots/soft-workbench/goals-en.jpg" width="49%" alt="Goals: a Goal opens as a document beside the Goal tree; the terminal is one switch away">
</p>
<p align="center">
  <img src="docs/screenshots/soft-workbench/feed-en.jpg" width="49%" alt="Feed: a column of article cards beside a reading page">
  <img src="docs/screenshots/soft-workbench/onboarding-en.jpg" width="49%" alt="First run: one window with the question on the left and a live preview on the right">
</p>
<p align="center">
  <img src="docs/screenshots/soft-workbench/home-dark-en.jpg" width="66%" alt="Project home in Dark">
  <img src="docs/screenshots/soft-workbench/phone-en.jpg" width="22%" alt="Project home at phone width with the two-row bottom bar">
</p>
<p align="center">
  <sub>Captured from the current source with demo data. A mist-blue desk holds one continuous work surface; global navigation and the unified conversation live in the bottom bar. Every page shares one icon set, one type scale, four motion durations and a three-layer Dark mode. Visual spec: <a href="DESIGN.md">DESIGN.md</a>.</sub>
</p>

## Core features

Plain use, and the problem each one is for.

### One base, plugins as you need them

In your personal space or a project, use the plugin switcher to add or remove built-in plugins, including Goals, Inbox, Feed, Schedule and the Coding family (new projects do not install Goals by default, and removing a plugin keeps its data). You can enable Jelly (calendar and notes), Todo, Pages, Lingguang and Cognia separately in your personal space and in each project. Each keeps its own content there. Shelf is always available in the workbench side panel. Each plugin's capabilities are registered once in the shared action catalog, where pages, the Assistant, workflows and external MCP clients call them as granted. Project guidance, trusted user decisions, itemized acceptance, object work terminals and the artifact library are provided by the platform. The sections below describe the optional Goals plugin.

### See the Goal, what is done, and what to do next

Open a Goal. The page should answer three questions without reading the chat: what we are trying to get, what is already done, and what to do next. A parent Goal can record its own integration or acceptance. The number of child Goals does not prove the parent is complete.

### See who depends on whom

The Graph is for when the list is no longer enough. Parent/child describes structure. If B needs A's result, that dependency matters when B is formally completed; B can still record preparation and partial work. When a requirement changes, you can see which downstream work is affected instead of re-explaining the whole tree.

### You confirm material changes

A Runtime can propose new work or a new dependency as a structure proposal and can record a concern that blocks completion. It cannot quietly replace an agreed outcome or weaken its requirements, and it cannot fill in a user identity. Trusted user decisions are recorded in Host Web or the management entry. Each decision card shows the question, why a decision is needed, the evidence behind the recommendation, and what each choice would change.

### Keep the terminal on the work object

Open Codex, Claude Code, or a custom command from any plugin object that declares `work_terminals` (such as a Goal). That terminal stays owned by that object — switching Focus later does not silently reassign it, and Molis Work does not auto-send. A parent Goal can still record integration work; it does not become “done” just because its children exist.

On macOS, the menu bar status item offers quick open and quit actions for the local workbench.

### Treat “done” as something you can check

Completion is not a sentence in chat. Ordinary reports save partial results and sources. Support, counter-evidence, or unknown only update the related requirements; ordinary support does not complete the Goal. An explicit close-out checks the current agreement, real support, and applicable blockers. Recorded is not the same as completion applied. Work can continue with no requirements yet; it cannot claim done.

Requirements can optionally require human acceptance. A Runtime report cannot replace that decision. Completed or cancelled work can explicitly resume with a reason; adding an unrelated note does not silently reopen it.

If something new shows up while you work, attach an ordinary note with **Add entry**. Changes to promises, authorization, or completion requirements go through the event form or a trusted user decision, not a silent rewrite.

### Tell the Runtime how this project should be split

A new intent can be saved without a plan or type, then followed by an ordinary note. Register local types when structured results help. Built-in planning skills live in the platform skill catalog for the Assistant to pick when decomposing work, while Goals focuses on Goal relationships, graph impact checks and proposals. Tree changes are still a proposal you confirm.

### Connect a Runtime on purpose

With no Runtime connected Molis Work is still a full workbench: plugins work as usual and Goals can be advanced by hand. Connect Codex, Claude Code, or another tool only when it should read and advance project work directly. Integration configuration changes are previewed and applied after confirmation; a failed apply rolls back. Ordinary Goal notes and reports follow your existing work authorization. After connecting, open a **new Session** — tools load at Session start.

## Try it in 3 minutes

### macOS Desktop (not yet publicly released)

As of 2026-11-07, the product and built-in plugin versions have been reset to 0.1.0 for the new development baseline. The real Home on the development machine has been rebuilt clean from this baseline; this candidate has still not been published. The earlier v0.3.0 candidate remains a historical record; the published GoalBoard v0.2.0 has source only and does not represent the development features described here. To try them now, run from source as described below. Release scope and validation gaps are in the [0.1.0 candidate record](docs/releases/v0.1.0.md).

Once a public installer is released, choose a DMG for your Mac from the actual assets on [GitHub Releases](https://github.com/molis-ai/molis-work/releases):

- Apple Silicon (M1/M2/M3/M4…): `macos-arm64`
- Intel Mac: `macos-x64`

Open the DMG, drag Molis Work into Applications, and launch it. Desktop includes Node and the Molis Work Runtime. On first launch it installs Core into `~/.molis-work` and starts the same local workbench, without requiring Node, pnpm, or a repository checkout. App upgrades do not rewrite existing projects or history.

Development builds that are not signed with Developer ID and notarized by Apple still trigger Gatekeeper and require explicit approval in System Settings → Privacy & Security. The release workflow produces signed and notarized artifacts once the repository has the Apple credentials.

### Run from source

You need Node.js 24.15.x (the exact version is pinned in `.nvmrc`), pnpm, and macOS (the persistent Web service currently uses LaunchAgent; other platforms can run Web in the foreground).

```bash
git clone https://github.com/molis-ai/molis-work.git
cd molis-work
pnpm install --frozen-lockfile

# Build and install into ~/.molis-work
pnpm install:local

# macOS: install the persistent Web service
"$HOME/.molis-work/bin/molis-work" service install --home "$HOME/.molis-work" --confirm

# Create a rebuildable demo kept separate from user data
"$HOME/.molis-work/bin/molis-work" demo create --confirm
```

Open `http://127.0.0.1:4173` and enter the demo project. In “Settings → AI & execution tools,” preview and confirm an integration, then **open a new Runtime Session**:

> Use Molis Work to connect to the demo project, open a Goal, and tell me the current judgment, what is already done, the next step, and the completion requirements.

Runtimes read MCP and Skill manifests at Session startup, so a newly connected Runtime needs a new Session.

### One-command start (development)

`Start.sh` in the repository root launches the local Work Host against an explicitly selected account environment (`dev` or `test`) on `http://127.0.0.1:4207` using its isolated Home (`~/.molis-work-environments/<env>`). Build the workspace first (`pnpm install --frozen-lockfile && pnpm build`), or run `pnpm dev` as shorthand for `--env dev`.

```bash
./Start.sh --env dev            # local Auth (http://127.0.0.1:8787) + dev Home
./Start.sh --env dev --desktop  # same, and also launch the Tauri desktop shell
./Start.sh --env test           # remote test Auth (https://auth.test.molis.ai) + test Home
pnpm dev                        # shorthand for ./Start.sh --env dev
```

### Build, install, and start macOS Desktop

```bash
# Run the development app from source
pnpm desktop

# Build a DMG and App zip for the current architecture
pnpm desktop:build:macos

# Install the freshly built DMG into ~/Applications and launch it
pnpm desktop:install:macos

# Start the installed app later
pnpm desktop:start:macos
```

Each architecture ships separately because Molis Work's PTY native addon must match both the bundled Node runtime and the Mac CPU. The release workflow is currently manual-only (the automatic `v*` tag trigger is paused); it builds Apple Silicon and Intel DMGs separately, and the public Release is published only after signing and notarization succeed. Credentials are read only from GitHub Secrets and never committed to the repository.

## Product boundaries

- Content is stored in local SQLite under the Home (each partition has a main database and independent per-plugin SQLite databases; under [Decision 70](specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) all stateful plugins converge onto uniform per-partition databases with `WAL + NORMAL` and lazy connections); Molis Work does not bundle a model.
- Opening a page does not bind a Session, start a Runtime, or send a command.
- Runtime integration, terminal launch, and accepted Goal changes require explicit action or confirmation.
- All current work uses event records. Pre-1.0 development keeps a clean baseline with zero legacy migrations or dormant upgrade chains (old Claim/Run/Evidence/Review history and V3 import have been removed; Batches `113-2`–`113-8` retire remaining version locks and unify plugin storage, ExtensionHost execution, lazy `srcdoc` rendering, and `UnifiedPermissionService`).
- Molis Work is a plugin base and its plugins: each plugin manages its own facts (Goals manages Goals and their closure); it does not replace a Harness or Agent Orchestration.
- v0.2.0 introduced the event workflow and retired the legacy Runtime write protocol ([release notes](docs/releases/v0.2.0.md)); main has since removed the old-database upgrade path, so a project database at another version is refused and those upgrade steps no longer apply. Public macOS installers remain pending Developer ID signing and Apple notarization.

## Further reading

- [Documentation by task (Chinese)](docs/README.md): use the product, develop plugins, change the platform, release and maintain, or resume a task.
- [Architecture SSOT and migration ownership](docs/SSOT-MATRIX.md)
- [Install & Maintenance](docs/installation.en.md)
- [Runtime Protocol](docs/runtime.en.md)
- [MCP Integration](docs/mcp.en.md)
- [CLI & Development](docs/cli-and-development.en.md)
- [Plugin 开发 Skill](skills/molis-plugin-dev/SKILL.md)

For ongoing requirements and remaining work, see the [spec index](specs/README.md) and [backlog](specs/BACKLOG.md) (Chinese). The [0.1.x Bug Card Ledger](docs/molis-work-bug-cards.md) is historical; its workflows have been retired.

## License

Molis Work uses the proprietary **Molis AI Cooperation Source License**, see [LICENSE](LICENSE). Lawfully obtained copies may be used for personal or internal business purposes; authorized partners may read and modify source within the agreed cooperation scope. Selling or distributing the software or derivatives, providing paid services based on them, or sublicensing requires **prior express written authorization** from the actual rights holders or their duly authorized representative.

Molis AI is currently a project/organization name; its company has not yet been established. A future company must obtain the relevant rights or authority before granting licenses. Contributions do not automatically transfer ownership. Third-party licenses, independently created user outputs, and rights already lawfully granted under earlier licenses remain unaffected. This is source access for cooperation, not an OSI open-source license.
