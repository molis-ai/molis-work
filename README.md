# Molis Work

**English** | [简体中文](README.zh.md)

Molis Work is a local-first **Agent OS**, **human-AI and team collaboration workbench**, and **multi-plugin platform**: you, the built-in Assistant, and external AI Runtimes work together across projects and mainlines on goals, sessions, feeds, code, documents and calendar, with every fact kept by the plugin or module that owns it (currently local single-Home collaboration, evolving toward shared team projects and team memory).

The platform provides one resident host per Home, a shared action catalog with grant guardrails, the plugin runtime, the workbench shell, one Prologue AI runtime (Assistant, sub-agents, background tasks, memory, work records, skills and capability kits), and platform collaboration capabilities including project guidance, external AI session integration, work mainlines, trusted user decisions, and itemized acceptance. Choose [which plugins each project uses](#one-base-plugins-as-you-need-them). Shelf is built into the workbench side panel. Each plugin registers its capabilities once in the action catalog, where pages, the Assistant, workflows and external MCP clients call them as granted.

The Goals plugin is for a boring way long-running work fails: a new Session cannot see the last one, the original outcome drifts as local decisions pile up, and “done” is a sentence with nothing to check. What is missing is not a smarter model. It is one project record every Runtime can read: the accepted Goal, how it was split, what is blocked, and what counts as done.

Molis Work keeps that record locally. Codex, Claude Code, OpenCode, or another connected Harness updates the same Goal. You confirm material changes. You can see how far the work has got without asking the model to recap.

Configure models and keys in Settings. The Assistant, Plugin Studio and plugins such as Coding and Schedule share a single Prologue Runtime in each Home. External Harnesses read and write through MCP and handle their own task dispatch.

## Where you use it

**In the app or a browser.** The macOS app and a browser on this machine open the same workbench on the same data (`~/.molis-work`). It needs an account: the first start signs in, and that needs the network.

**From an external AI tool.** Codex, Claude Code, OpenCode, Pi Agent and Grok Build can be connected under Settings › External AI tools. Each reads and changes only the spaces you turn on for it there. Other tools have no connection entry yet.

### The workbench today

Use the bottom bar to switch projects, open plugins or message the Assistant. On desktop, use the top bar for the directory, tabs and split panes. Both views below show the same project with sample data.

<p align="center">
  <img src="docs/screenshots/soft-workbench/home-en.jpg" width="74%" alt="Outdoor film night project home with a brief, to-dos and documents">
  <img src="docs/screenshots/soft-workbench/phone-en.jpg" width="23%" alt="The same project brief and to-dos in a narrow window">
</p>

## Core features

Plain use, and the problem each one is for.

### One base, plugins as you need them

In your personal space or a project, use the plugin switcher to add or remove built-in plugins, including Goals, Inbox, Feed, Schedule and the Coding family (new projects do not install Goals by default, and removing a plugin keeps its data). You can enable Jelly (calendar and notes), Todo, Pages, Lingguang and Cognia separately in your personal space and in each project. Each keeps its own content there. Shelf is always available in the workbench side panel. Each plugin's capabilities are registered once in the shared action catalog, where pages, the Assistant, workflows and external MCP clients call them as granted. Project guidance, trusted user decisions, itemized acceptance and the artifact library are provided by the platform. The sections below describe the optional Goals plugin.

### See the Goal, what is done, and what to do next

Open a Goal. The page should answer three questions without reading the chat: what we are trying to get, what is already done, and what to do next. A parent Goal can record its own integration or acceptance. The number of child Goals does not prove the parent is complete.

### See who depends on whom

The Graph is for when the list is no longer enough. Parent/child describes structure. If B needs A's result, that dependency matters when B is formally completed; B can still record preparation and partial work. When a requirement changes, you can see which downstream work is affected instead of re-explaining the whole tree.

### You confirm material changes

A Runtime can propose new work or a new dependency as a structure proposal and can record a concern that blocks completion. It cannot quietly replace an agreed outcome or weaken its requirements, and it cannot fill in a user identity. Trusted user decisions are recorded in the workbench only. Each decision card shows the question, why a decision is needed, the evidence behind the recommendation, and what each choice would change.

### A parent Goal is not done because its children exist

A parent Goal can still record its own integration work; it does not become “done” just because its children exist.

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

To try the features in this checkout, run from source. See [installation and maintenance](docs/installation.en.md) for desktop packages, updates and signing, and the [0.1.0 candidate record](docs/releases/v0.1.0.md) for scope and verification gaps.

### Run from source

You need Node.js 24.15.x (the exact version is pinned in `.nvmrc`), pnpm, and macOS (the persistent Web service currently uses LaunchAgent; other platforms can run Web in the foreground).

```bash
git clone https://github.com/molis-ai/molis-work.git
cd molis-work
pnpm install --frozen-lockfile

pnpm build

# Connect to the chosen account environment and start, with its own separate Home
./Start.sh --env dev
```

The workbench needs a sign-in, so running from source needs an account environment: `dev` uses a local Auth (`http://127.0.0.1:8787`) and `test` the test Auth. Before the first start, fill in the configuration described in [Account environment startup](docs/cli-and-development.md#account-environment-startup). `pnpm install:local` installs only the commands and pages; it carries no account configuration, so a workbench installed that way stops at the sign-in page.

Open `http://127.0.0.1:4207` and sign in.

### Save your first to-do

In **My Workbench**, choose **Todo** from the menu beside **Quick note**. This enables Todo if needed. Type “Call Sam by Thursday” in the box and press Enter. You’ll see **Saved to Todo**. To revise it, click **Undo** to remove the to-do and put the text back in the box.

For a larger task, such as organizing a film screening, choose **New project**. Describe the project, pick a template, or create an empty project.

To use an external AI tool, open **Settings → External AI tools**, review and confirm the connection, and choose the spaces it can use. Start a new session in the tool so it can load the MCP and Skill manifests.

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

- Content is stored in local SQLite under the Home (each partition has a main database and independent per-plugin SQLite databases with `WAL + synchronous=NORMAL` and lazy connections); Molis Work does not bundle a model.
- Opening a page does not bind a Session, start a Runtime, or send a command.
- Runtime integration, terminal launch, and accepted Goal changes require explicit action or confirmation.
- All current work uses event records. Pre-1.0 development keeps a clean v1 baseline with zero legacy migrations, zero dormant upgrade chains, and zero historical format compatibility: only the single-Home exclusive write lock, idempotent `CREATE TABLE IF NOT EXISTS`, and multi-device conflict exits (`C-12`) remain; schema changes during pre-release development rebuild the local dev Home cleanly, and old Claim/Run/Evidence/Review history and V3 import have been removed.
- Molis Work is a plugin base and its plugins: each plugin manages its own facts (Goals manages Goals and their closure); it does not replace a Harness or Agent Orchestration.
- v0.2.0 introduced the event workflow and retired the legacy Runtime write protocol ([release notes](docs/releases/v0.2.0.md)); main has since removed the old-database upgrade path under the pre-release Clean v1 baseline, so those historical upgrade steps no longer apply. Public macOS installers remain pending Developer ID signing and Apple notarization.

## Further reading

- [Documentation by task (Chinese)](docs/README.md): use the product, develop plugins, change the platform, release and maintain, or resume a task.
- [Architecture SSOT and migration ownership](docs/SSOT-MATRIX.md)
- [Install & Maintenance](docs/installation.en.md)
- [Runtime Protocol](docs/runtime.en.md)
- [MCP Integration](docs/mcp.en.md)
- [CLI & Development](docs/cli-and-development.md)
- [Plugin Development Skill](skills/molis-plugin-dev/SKILL.md)

For ongoing requirements and remaining work, see the [spec index](specs/README.md) and [backlog](specs/BACKLOG.md) (Chinese).

## License

Molis Work uses the proprietary **Molis AI Cooperation Source License**, see [LICENSE](LICENSE). Lawfully obtained copies may be used for personal or internal business purposes; authorized partners may read and modify source within the agreed cooperation scope. Selling or distributing the software or derivatives, providing paid services based on them, or sublicensing requires **prior express written authorization** from the actual rights holders or their duly authorized representative.

Molis AI is currently a project/organization name; its company has not yet been established. A future company must obtain the relevant rights or authority before granting licenses. Contributions do not automatically transfer ownership. Third-party licenses, independently created user outputs, and rights already lawfully granted under earlier licenses remain unaffected. This is source access for cooperation, not an OSI open-source license.
