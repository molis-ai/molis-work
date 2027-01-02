# Third-party plugins: install and run model

Status: local package import, install preview, confirmed replacement, unified `ExtensionHost` sandbox execution (macOS + Linux) and the settings page entry are implemented. A remote marketplace catalog is planned separately.

Background: this started as a proposal for people installing plugins themselves. It has since shipped, as section 1 describes, as a run model in which official and external plugins are fully alike. Decision 70 abolished runtime signature trust tiers and plugin version numbers (section 4).

## In plain words

Authors produce a distribution package with `plugin-cli`, or Plugin Studio produces a code package of the same shape. The person confirms the first install and any content replacement from the plugin settings, the CLI or the workbench install sheet. Official built-in plugins, plugins created by you, Studio output and external code packages all run in the tiered `ExtensionHost` extension processes (up to 4 processes per Home by `local_access`, A9, and one more for copies of the person's data; `execution: "sandbox"`) and are bound by the Unified Permission Service (`home/home.db`).

## 1. What is implemented today and what is still planned

**Implemented (production)**:

- **The four `tooling/plugin-cli` commands**: only `create`, `dev`, `pack` and `install` (`tooling/plugin-cli/src/cli.ts`). There are no separate `validate`, `sign`, `pack-content` or `pack-bundled` commands any more; validation happens inside `pack`, which prints non-blocking advice. Packing refuses symbolic links, paths that escape the package and oversized packages, and runs no globs or npm lifecycle scripts (`tooling/plugin-cli/src/pack.ts`).
- **Unique UUID identity and unified permission records**: installs are registered by plugin UUID in the `plugin_runtime_installs` table of `<Home>/home/home.db` (there is no longer a separate `plugin-runtime.db`, `plugin_publishers` or install table in a project database). The person's consent to declarations and all long-lived grants live in `permission_grants` of the Unified Permission Service in `<Home>/home/home.db` (`plugin:consent:*` and others). **Uninstalling and reinstalling never clears long-lived grants already given**, so reinstalling the same UUID carries on smoothly.
- **Install, replace and open to the personal space**: install and repair go through `apps/local-host/src/plugin-install-service.ts`. The shell shows the permissions, the scope and the package to be replaced, and passes the choice to the resident Host. External packages with code can also be installed into the personal space (`projects/personal/`, the same shape as an ordinary project); the install sheet for the personal space warns explicitly: “Installing in Personal Space activates this plugin across all your projects.”
- **Unified `ExtensionHost` sandbox execution (macOS + Linux)**: official built-in plugins, plugins created by you, Studio-generated packages and external code packages (`manifest.json`, `index.mjs`, optional `client.mjs` and `client.css`, `locales/`, `prompts/`, `skills/`) all run in the tiered `ExtensionHost` (up to 4 processes per Home by `local_access`, A9, and one more for copies of the person's data), under the unified `execution: "sandbox"`, with one worker per plugin (`apps/local-host/src/extension-host/`):
  - **macOS (`darwin`)**: Seatbelt `sandbox-exec` + Node `--permission` + `--no-addons` + an empty environment (double isolation).
  - **Linux (`linux`)**: outer isolation (every tier uses `bwrap --unshare-net`; `unshare -rn` is no longer accepted since 2026-12-12; the `local:files` tier requires `bwrap` to mask credential folders, the Home and the specific real `.env` files) + Node `--permission` + `--no-addons` + an empty environment. A missing isolation tool always fails closed (`extension_host.runtime_unavailable`).
  - **Other platforms (such as `win32`)**: fail closed and refuse to start (`extension_host.unsupported_platform`).
  - The `srcdoc` frame loads the installed package's `client.mjs` and `client.css`. The CSP allows only those exact paths for package resources. CSS can load images only from `data:`, `blob:` and the Host's `/assets/`, fonts only from `/assets/`, and `@import` only from `/assets/` and the sheet's own keyed path. Storage always goes through `databases.partition` to `<partition>/libraries/<plugin_uuid>.db` (WAL). Calls out to Host services go through the isolated channel and keep `beforeEffect()` (`C-09`).
- **One confirmation, long-lived grants (#9)**: external plugins and built-in plugins follow the same rules, with no permission privilege branch by source or official mark. When a plugin needs direct use of local files or the network (`local_access`), the terminal (`terminal:run` / `local-tools:read`), Git (`vcs:run`), an install into the personal space or default port wiring (`ports.inputs[].default_source` / `ports.input_groups[].default`), the install sheet explains each in one plain line and asks the person's consent once. After consent the grant is long-lived by default (it survives sessions, restarts, upgrades and reinstalling the same UUID). The person can revoke it by hand on the settings page at any time, which stops writes immediately (`C-09`). `C-03`/`C-04`/`C-06`/`C-08` are never relaxed.
- **Replacement without version numbers, and predecessor migration**: plugins have no version number and no upgrade compatibility declaration at all. Reinstalling the same UUID with the same content asks nothing; different content replaces the install after the person previews and confirms. When the `databases` declaration changes on replacement, the install is handled by the replacement flow (`plugin-install-service.ts`, decision 11: same-UUID replacement is allowed without blocking purely on changed `databases`; a new plugin may also use a new UUID with `supersedes` and read-only `services.predecessor` to migrate old data).
- **Local development trial-run exception**: `molis-work plugin dev` is only for trial runs from an isolated development folder. Plugin Runtime's `inProcess.admit` guards the very few in-process exceptions (only the one just loaded from the development folder and test fixtures, admitted by object identity; every other in-process request gets `plugin.in_process_denied`).
- **Distribution packages that ship with the app**: recognized by the official UUID and content digest in the app's list (used only for an optional official label in the display layer; no source branches at runtime).

**Still planned (not implemented)**:

- **Remote catalog index and official listing review**: the plugin marketplace currently shows the built-in catalog and locally installed packages. A separate remote plugin marketplace and a signing/review service are planned later under `BL-058` and do not enter the local runtime.
- **Native Windows isolation sandbox**: AppContainer / Job Object isolation for Windows (`win32`) belongs to later cross-platform planning (today `win32` is refused explicitly with `extension_host.unsupported_platform`).

## 2. Principles

1. **Plugin code is always isolated in `ExtensionHost` (`execution: "sandbox"`) and a `srcdoc` iframe.** Built-in and external plugins share the same isolated execution model. Business code never enters the Host's main process, which holds secrets and write rights, and never enters the Host's browser page directly (only `molis-work plugin dev` and test fixtures use the `inProcess.admit` exception that the Host explicitly allows, S-75 ⑥).
2. **Identity = the unique plugin UUID.** Reinstalling the same content under the same UUID asks nothing. Different content replaces the install only after the person confirms; before the replacement, the sheet states what changed in the author's words and which data, grants and connections the new content takes over. Plugins with different UUIDs may share a name. Action discovery returns every candidate's UUID, display name, summary and actions to the model. The official label appears only in the UI.
3. **Behavior is the grant: long-lived, revocable at any time.** At install, the permissions and their reasons are shown item by item in plain words (the package's own three-language `ui.locales` dictionaries and `permissions[].reason_text`, `read_groups[].title_text/description_text`, `actions[].action.title_text/description_text` are supported). The person's confirmation is recorded as a long-lived grant. Within one partition, calls across actions of enabled plugins pass on `scope_default` by default (except Feed entries from external private accounts, which need an explicitly declared Feed read permission). The person can revoke by hand at any time, and writes stop immediately (`C-09`).
4. **One execution process per Home.** The `molis-work plugin install` command does not install by itself; it always forwards to the resident Host.
5. **No silent replacement, no silent widening of permissions.** Content changes under the same UUID happen only after the person has seen the preview and confirmed. New permissions, external connections or changes to default wiring must be marked explicitly in the preview and need consent.

## 3. Install command and flow

Run `molis-work plugin install <source folder or bundle.json> [<project-id>]` (pass `personal` to install into the personal space). The resident Host validates, previews for confirmation and activates in one step, through the same install service. The UI runs the same path from “Install a plugin package” on the settings page or from the in-place install sheet.

## 4. Package content, replacement and the unique identity boundary

The plugin UUID identifies the install. The Host validates the Manifest copy, the paths inside the package, entry points, language files and declared resources. The install record (`plugin_runtime_installs` in `<Home>/home/home.db`) stores `package_digest`, the whole-package digest the person confirmed. At runtime and at install time there is **no publisher signature check, no trust tier and no version number**. Author fields in the package are display text only (the source has only three states: created by you / built into Molis Work / installed from a package; the author name is only a secondary note and earns no badge).

### 4.1 Identity boundaries the Host reserves (S-34 / S-75)

Install has a single path: gather and validate, preview, the person confirms, install, start. There is no behavior branch by source or official mark. The Host only protects the identifiers it preinstalls with the app from being used by external packages (`PluginOwners.preinstalled`, judged by the UUID and package digest in the release's preinstall list):

| Dimension | Plugins the Host ships with the app | External packages / created by you / Studio output |
| --- | --- | --- |
| Identity and reserved prefixes | Use the official UUIDs registered with the app; only the display layer shows the official badge | Must not take an official UUID registered with the app, the `system.` prefix, another owner's default rule keys or reserved key prefixes (`plugin.id_namespace_conflict` / `plugin.rule_key_reserved`, S-75, S-reserved-host-prefix) |
| Execution model | Unified `ExtensionHost` (`execution: "sandbox"`) | Same: unified `ExtensionHost` (`execution: "sandbox"`); only `plugin dev` and test fixtures use the `inProcess.admit` exception |
| First confirmation and special access | Consent by default for the list that ships with the app | The person consents once on the install sheet (including `local_access`, `terminal:run`, `vcs:run`, the personal space warning that it runs across all your projects, and default port wiring); consent is long-lived and revocable at any time |
| Action provider identity | Bare `plugin_id` (`resolveActionProviderId`) | Same: bare `plugin_id` |

Two kinds of Manifest declarations change the default wiring between plugins. The install preview lists them separately and asks the person's consent once:

| Declaration | What the consent covers |
| --- | --- |
| `ports.inputs[].default_source` | The default wiring records the source plugin UUID and port; other plugins cannot take it over on their own |
| `ports.input_groups[].default` | Use this group's inputs by default |

Consent records all go into `permission_grants` of the Unified Permission Service in `<Home>/home/home.db` (owned by `horizontal/permissions`; the former `plugin-runtime/plugin-runtime.db` and `plugin_publishers` are deleted, see [HOME-DATA.md](HOME-DATA.md) §3.2). A changed declaration needs a new confirmation. The person can revoke on the settings page at any time; revocation takes effect immediately and the old consent no longer counts (`C-09`).

### 4.2 State machine metadata

`state_machines` is a voluntary, as-needed declaration (declare it only for objects with multi-party collaboration or transitions that must not overstep authority; simple models may leave it out). Validation and packing read only the static declaration and include it in the Manifest digest. What the install dry run shows and the state machine's runtime boundaries are in [PLUGIN-PLATFORM.md](../platform/PLUGIN-PLATFORM.md#state-machine-declarations).

## 5. Isolation boundaries

- **Unified `execution: "sandbox"`**: official built-in packages, Studio-generated packages and external code packages all run in the tiered `ExtensionHost` (up to 4 processes per Home by `local_access`, A9, and one more, apart, while a plugin is tried on a copy of what the person keeps, `copiesExtensionHost`, beside which the plugins a draft works with run in a process of the copy's own; `apps/local-host/src/extension-host/`), with one worker per plugin. The old two-track branch ("built-in plugins run inside the Host process, installed packages run in the sandbox") is gone.
- **Process and page boundaries (`S-extension-host-isolation`)**: `index.mjs` starts in an `ExtensionHost` worker and registers actions, views and declarations from the Manifest; `client.mjs` loads in a `srcdoc` iframe. Storage, network, models and cross-plugin actions all go through the Host's isolated channel, and every call re-checks the caller, the Unified Permission Service and `beforeEffect()` (`C-09`). Plugin code must not run in the Host's main process, must not write to disk on its own or read files outside its code root, must not bypass `services.connections` to trigger SSRF (`C-04`), and must not load another plugin's code or arbitrary inline scripts in the `srcdoc` frame (`C-05`). Plugins of one tier share a process and are not fully separated from one another (a known gap recorded in `S-extension-host-isolation`); installing a package from elsewhere says so.
- **Platform support**: macOS (Seatbelt `sandbox-exec` + Node `--permission`) and Linux (`bwrap` outer isolation + Node `--permission`; a missing tool fails closed with `extension_host.runtime_unavailable`) both run the same tiered `ExtensionHost` (up to 4 processes per Home by `local_access`, A9, and one more for copies of the person's data). Other, unsupported platforms (such as Windows) are refused at start with `extension_host.unsupported_platform`.
- **`methods` (Skills) and `agent` prompts**: `methods` declared by external packages (`skills/<id>/SKILL.md`) follow the same registration, freezing and revocation path as those of built-in plugins. Skill version numbers and hard business caps on counts are removed entirely (only the `[L5]` physical/DoS protection remains).
- **Services and sources.** One code package may declare `connection_services`, `integrations` and `actions` together; at startup it returns `sources[integration_id]` and the action handlers. An account source requests authorized addresses through the `control.account` of the current pull; the Host attaches the credentials. Plugin and service IDs that ship with the app are reserved, and an installed package's connections are pinned to the original declarer.

## 6. Marketplace entry and future evolution

- **Today**: the built-in catalog shows the plugins that ship with the app. Plugins created locally, Studio output and external packages are installed by local sideloading, “Install a plugin package” on the settings page or `molis-work plugin install`.
- **Future separate marketplace service (`BL-058`)**: a remote marketplace index, listing review and release signing belong to a future separate marketplace service, connected through an outer package envelope. They do not change the local runtime's model of no signatures, unique UUID identity and unified permissions.

## 7. Where it lives and status

| Feature | Location | Status |
| --- | --- | --- |
| Four-command CLI (`create` / `dev` / `pack` / `install`) | `tooling/plugin-cli/src/cli.ts`, `apps/desktop/launchers/cli/main.ts` | Implemented (`dev`/`install` forward to the resident Host) |
| Install and replace service | `apps/local-host/src/plugin-install-service.ts`, `plugin-install-composition.ts` | Implemented (including personal space install and the grant for `supersedes` predecessor migration) |
| Unified permission and consent storage | `horizontal/permissions` (`permission_grants` in `<Home>/home/home.db`) + `packages/plugin-runtime` | Consolidated in `home/home.db` (see [HOME-DATA.md](HOME-DATA.md) §3.2) |
| Unified `ExtensionHost` execution and code package loading | `apps/local-host/src/extension-host/`, `installed-code-definition.ts`, `code-package.ts` | Implemented (unified `execution: "sandbox"` on macOS + Linux) |
| Install confirmation sheet, “Install a plugin package” on the settings page and the in-place install sheet | `apps/workbench/src/settings-plugins.ts`, `package-install-card.ts` | Implemented |
| Remote marketplace catalog and review service | `BL-058` | Planned (separate external service) |
| Windows sandbox isolation and third-party custom `service_id` sources for Feed | `apps/local-host/src/extension-host/launch.ts` / V-BASE-01 | Planned |
