# Plugin development and packaging commands

Four zero-ceremony commands for plugin authors: `create`, `dev`, `pack` and `install`. `dev` and `install` run through the Host.

`create` writes one plugin, the smallest that is of use: a page with a list of notes, a read action, an add action, one permission and three language files. An author reads all of it before changing any of it, so a capability is not added there to show that it exists; [examples/plugin-sample](../../examples/plugin-sample/README.md) demonstrates the rest. The project passes `dev` and `pack` and installs as it is. When you need judgment scenes, declare real targets, bindings and consumption as the [SDK contract](../../packages/plugin-sdk/README.md#subpath-exports-packagejson) describes.

## A typical call

`runPluginCli` dispatches the commands. `pack` checks while it packs: it checks the manifest with the public SDK's `parsePluginManifest` and shares the translation check with `dev`. Missing words or arguments that differ between languages make it fail. Invalid numbers, out-of-range word lookups, unreferenced words and dynamic lookups in the source are put into `locale_notes`. It produces a JSON bundle with an explicit file list; the declared language files are included automatically and do not need to be written into `files`. If the same rules do not pass, no output is written. A directory that has `pack-content.json` and `skills/` is packed into a Skill-only content package, and the declared language files are checked in the same way. `dev` uses the real Local Host through the injected `PluginCliHost`; the standalone `molis-work-plugin` has no Host, and `dev` and `install` report `plugin.host_required`.

The checker reads `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs` and `.cjs` files in the plugin directory recursively. It skips type declaration files, `*.test.*`, `*.spec.*`, `*.story.*`, `*.stories.*`, and hidden directories, `test`, `tests`, `__tests__`, `spec`, `specs`, `story`, `stories`, `fixtures`, `dist` and `node_modules`. The source scan does not follow symbolic links and counts a separate 64 MiB limit; a file that exceeds the remaining quota is skipped and its path is listed in `locale_notes`.

`dev` allows the manifest and language files to be symbolic links that point to files inside the project. Word lookups are traced starting from the `t` imported from the SDK `/ui`. A declaration-only plugin and a content package do not scan the source.

Author tools can pass a callback to `validatePluginManifestFile(file, report)` and `packPluginProject(directory, output, report)` to receive the SDK’s refresh advisories. The callback receives the list separately from the validated manifest or the written bundle. [Author checks](../../skills/molis-plugin-dev/elements.md#core-design-rules)

## Integration and boundaries

These rules are enforced by the commands themselves (contract). `create` requires that the target does not exist or is an empty directory, and checks the Manifest before it writes anything. `pack` does not overwrite its output, and refuses symlinks, out-of-range paths and a package larger than 64 MiB. Distributed files must be listed explicitly in the `files` of `package.json`; no glob and no lifecycle script is run. Install and repair use the same package and its content digest.

## Packing and installing

`create <directory> [--name <name>]` creates a plugin with a new UUID in a new or empty directory. `pack <directory> [<output.json>]` checks and assembles its manifest, entry point, client and language files; without an output it writes `<directory-name>.json` in the current directory. It refuses links and existing output files.

A directory with `pack-content.json` (`plugin_uuid`, `name`, `publisher_id`, optional `summary`, `locales`, `scope`) and `skills/` packs into a content package. Each Skill folder provides one `SKILL.md` and its resources. Use [the SDK frontmatter fields](../../docs/platform/PLUGIN-DEVELOPMENT.md#skill-frontmatter). Put translated display words in the package locale files. The CLI rejects alternate bodies.

`install <directory | package.json> [<project-id>]` installs in one step through the resident Host (the command is the person's intent; without a project it installs into the personal space). A source directory is packed in memory first. Identical content under the same UUID reuses the installation. Changed content uses the ordinary confirmation and carries over data, permissions and existing connections. The package supplies the displayed author label. Before it installs, the command prints on stderr the sentence the install sheet shows for every package from elsewhere (plugins are not fully separated from one another); stdout carries only the JSON answer, and a refusal's JSON is the last line of stderr.

A successful pack exits with status 0 and reports the plugin UUID and output file. We recommend running `molis-work plugin dev` to try the plugin, and `molis-work plugin install` to install it.

Other rules of the commands (contract):

- `pack` only reads the source directory and does not start the plugin; there is no separate `validate` command.
- `dev` without `--state` uses a new temporary state directory and grants all the permissions the Manifest declares.
- `dev` and `install` run only through the injected `PluginCliHost`. The standalone `molis-work-plugin` has no Host, so these two report `plugin.host_required` (`unavailable`) before any state directory is created. Help lists commands by entry, and the standalone tool writes these two as `molis-work plugin …`.

## In this repository

These notes bind only code inside the molis-work repository.

### Where to read the code

The public entry point is [src/index.ts](src/index.ts). Production calls use the package name or the subpaths that `package.json` declares; the links below only help you find the implementation and are not deep-import examples.

| File | Purpose |
| --- | --- |
| [src/cli.ts](src/cli.ts) | Commands and output |
| [src/create.ts](src/create.ts) | Writing a new project: its UUID, name and files |
| [src/sample-source.ts](src/sample-source.ts) | What a new project contains |
| [src/bundle.ts](src/bundle.ts) | `bundlePluginEntry`: one entry of a plugin into the module its package carries, and what it may import. The Studio's build uses it through `@molis-ai/molis-work-plugin-cli/bundle` |
| [src/pack.ts](src/pack.ts) | Validation, file packing, and content/bundled packs |

For how it is assembled, read the existing caller [apps/desktop/launchers/cli/main.ts](../../apps/desktop/launchers/cli/main.ts).

### Package and bundled packs

Package name: `@molis-ai/molis-work-plugin-cli`. An internal workspace package, used through the repository build and Host assembly. Build first, then run the bin.

Workspace dependencies: `@molis-ai/molis-work-plugin-runtime`, `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-translation-check`. For other runtime dependencies see [package.json](package.json).

Packs shipped with the app are built by `packBundledContent` from the same `pack-content.json`; the release lists the UUID and digest.

### Local development

Run the commands below from the **repository root**, with Node.js 24+ and the pnpm configured by the repository. For the first setup run `pnpm install --frozen-lockfile` and `pnpm build`; after that you can check this package alone.

```bash
pnpm --filter @molis-ai/molis-work-plugin-cli typecheck
pnpm --filter @molis-ai/molis-work-plugin-cli build
```

Examples of existing behavior and regressions: [plugin-package.test.ts](../../tests/plugin-package.test.ts), [plugin-authoring.test.ts](../../tests/plugin-authoring.test.ts). After the build above, run:

```bash
node scripts/run-tests.mjs tests/plugin-package.test.ts tests/plugin-authoring.test.ts
```

Reading the inputs and assertions in the tests shows the integration, the results and the error branches.

Pack once with the sample shipped in the repository (the output is written to `plugin-sample.json` in the current directory):

```bash
node tooling/plugin-cli/dist/main.js pack examples/plugin-sample
```

### Further reading

- [Responsibilities and integration notes](../../docs/platform/PLUGIN-DEVELOPMENT.md)
- [Architecture and current implementation index](../../docs/SSOT-MATRIX.md)

## Development requirements

- Owns: the commands for creating, local debugging, packing (including Manifest and contract validation) and installing a plugin.
- Does not own: the implementation of the SDK and the plugin lifecycle.
- Public entry: `@molis-ai/molis-work-plugin-cli` (`src/index.ts`) and `@molis-ai/molis-work-plugin-cli/bundle` (`src/bundle.ts`), exported through `dist`; do not import deeply into `src/`; contract `@molis-ai/molis-work-contracts/platform/tooling`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-runtime`, `@molis-ai/molis-work-plugin-sdk` (Manifest parsing), `@molis-ai/molis-work-translation-check` (word lookup and language-file checks). Direction: the tooling layer uses contracts, the SDK and the plugin runtime ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - `create` requires the target not to exist or to be an empty directory, and writes nothing when the Manifest is refused; `pack` does not overwrite its output, and refuses symlinks, out-of-range paths and a package over 64 MiB; distributed files must be listed explicitly in the `files` of `package.json`, and no glob or lifecycle script is run.
  - `pack` only reads the source directory and does not start the plugin; there is no separate `validate` command.
  - `dev` without `--state` uses a new temporary state directory and grants all the permissions the Manifest declares.
  - `dev` and `install` run only through the injected `PluginCliHost`; the standalone `molis-work-plugin` has no Host, and these two report `plugin.host_required` (`unavailable`), before any state directory is created. Help lists commands by entry, and the standalone tool writes these two as `molis-work plugin …`.
  - The generated project declares only what its one page uses.
- Run after a change: `node scripts/run-tests.mjs tests/plugin-authoring.test.ts tests/plugin-package.test.ts tests/npm-package.test.ts tests/plugin-declaration-rules.test.ts tests/action-artifact-references.test.ts`
- Additional tests: `node scripts/run-tests.mjs tests/plugin-sample.e2e.test.ts` (opens the generated page in a browser, needs `pnpm pack` plus an offline npm install, and runs only on the local machine, not in CI; see BL-124)
- Related handbooks: [skills/molis-plugin-dev/SKILL.md](../../skills/molis-plugin-dev/SKILL.md), [docs/platform/PLUGIN-DEVELOPMENT.md](../../docs/platform/PLUGIN-DEVELOPMENT.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).
