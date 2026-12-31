# Platform

Molis Work is a local-first plugin base plus many plugins. The platform is this base: one Host per Home, the unified action catalog and grants, the Plugin Runtime, the workbench shell and the shared Prologue AI Runtime. It provides the mechanisms that every Module, service, plugin and app share, but it owns no business facts such as Goals, artifacts, Feed items, actions or sessions: content and facts belong to the plugins, and every fact has exactly one owner.

- [Plugin Platform](PLUGIN-PLATFORM.md): the Kernel, Plugin Runtime, SDK, installation identity and digest checks, grants and provider binding.
- [Plugin development](PLUGIN-DEVELOPMENT.md): to write a complete plugin, see the official Skill [`skills/molis-plugin-dev/`](../../skills/molis-plugin-dev/SKILL.md) (including Host wiring, CLI and integration). This handbook covers running local source, MCP contributions, admitting actions, and creating, developing, packing and installing (`create`, `dev`, `pack`, `install`); packages are identified by UUID and content digest.
- [Prologue AI handbook](PROLOGUE-AI.md): the only AI handbook, covering bounded single model calls, Agent turns, prompt governance, context design, and evaluation and diagnosis.
- [Local Host and Host Client](LOCAL-HOST.md): the resident Host process boundary, the serial queue, concurrency declarations, multilingual error output and source partitions.
- [Project settings and folder ownership](PROJECT-SETTINGS.md): the ownership boundaries of project folders (read-only / read-write, default working folder), the choice of Agent Runtime and plugins' private preferences.
- Public state vocabulary and state ring families (`@molis-ai/molis-work-contracts/platform/state-vocabulary` and `@molis-ai/molis-work-contracts/platform/ui`): the platform's 29 public states, 21 state ring families and the seven-meaning mapping.
- [Storage and Exchange](STORAGE-AND-EXCHANGE.md): local storage, reliable exchange, the division of sync work and the Server boundary.
- [UI Platform](UI-PLATFORM.md): the workbench, UI Host, design system, slots and embedding.
- [Desktop app and Tauri](DESKTOP.md): the macOS shell, panels, menu bar, native adapters and the release boundary.
- [Contracts and Operations](CONTRACTS-AND-OPERATIONS.md): contracts, observability, Test Kit and boundary guardrails.
- [Where Molis Work connects to](NETWORK.md): every class of outbound network request Molis Work makes itself, with where it goes, what is sent and what limits apply. “Settings › External connections” links to it.
- [Service matrix](service-matrix.md): the 46 connector directory entries, their sign-in methods, declared uses, skill categories and project hints (verified against `homeConnectorDirectory` by `tests/service-matrix-doc.test.ts`).

**How these docs are layered.** The docs in `docs/platform/` and the plugin-development Skills (starting at [`skills/molis-plugin-dev/`](../../skills/molis-plugin-dev/SKILL.md)) sort every rule into one of three layers. **Contract** is what the Host enforces or refuses: the safety floors `C-01..C-12`, Manifest fields and shapes, the SDK and wire protocol, and what `dev`, `pack` and install refuse; these rules say "must" or "the Host refuses". **Guidance** is craft advice the platform does not enforce; these rules say "prefer", "we recommend" or "avoid". **In this repository** covers rules that bind only code inside the molis-work repository, such as built-in plugins, CI and merge guardrails, and repository test commands; each file collects them in a final "In this repository" section, which plugin authors outside the repository can skip. The safety floors `C-01..C-12` are defined in [Plugin Platform › Safety floors](PLUGIN-PLATFORM.md#safety-floors-c-01c-12).

## In this repository

Use the [ownership matrix](../SSOT-MATRIX.md) to find the owner of a fact.

- When you change a platform contract, update [Plugin development](PLUGIN-DEVELOPMENT.md) and the [`molis-plugin-dev`](../../skills/molis-plugin-dev/SKILL.md) Skill together.
- Any new outbound request needs an entry in [Where Molis Work connects to](NETWORK.md) first.
- The full per-package contract of the foundation packages is in section 19 of the architecture spec; the current package list and status are in [`docs/SSOT-MATRIX.md`](../SSOT-MATRIX.md).
