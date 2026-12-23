# Content packages shipped with the installer

This directory holds the sources of the official declaration-only plugins (`entrypoints: []`) that Molis Work ships with the installer but does not install yet. They hold only Skills and publishing choices. They have no code, are not workspace packages and have no built-in `registration`. The rules are in section 3 of the [Skill pack contract draft](../../specs/skill-packs/contract-design.md), and the method is in section 11 of the [Skill pack requirements](../../specs/skill-packs/spec.md), "The 08-10 method".

| Directory | Content |
| --- | --- |
| `design-accessibility/` | Design and accessibility (BL-165): five Skills, `accessibility-review`, `design-critique`, `design-handoff`, `design-system` and `ux-copy` |
| `planning-methods/` | Planning and breakdown (batch 41): 37 breakdown methods split by type of work, domain, industry and extra constraint, for the personal assistant. **Built into the system** (see below) |
| `industry-watch/` | Following a field and writing (118-3): a scene for the personal space. It opens Feed and Pages, makes a researcher and an editor, asks which field, and brings two Skills, `compare-sources` and `write-observation`, which are manual everywhere and automatic where the scene is adopted. **Built into the system** |
| `coding-project/` | Writing code (118-3): a scene for a new project with no Skill or role of its own. It opens Coding, Git, Diff and Todo, and a code hosting account is optional. The setup page asks for the code folder because Coding declares that it works in one, not because the scene says so. **Built into the system** |
| `usual-three/` | The usual three (118-2): a scene with no Skill of its own. Adopting it opens Pages, Todo and Jelly in a space. **Built into the system** |
| `plugin-development/` | Plugin development, covering how to choose a path, the Manifest, the SDK, external services, plugin views, text and appearance, examples and UI design. Its 9 Skills are built into the system and are manual by default. |

The body of `plugin-development/` comes from `skills/` and `docs/design/DESIGN.md`. Each chapter with a maintainer appendix places `<!-- end-public-skill -->` before that appendix. The pack includes all content up to the marker, or the entire body if there is no appendix. At build time, `scripts/build-bundled-drafts.mjs` reads the original text according to `skill-sources.json` in the package, replaces the original file header with the declared header in a temporary directory, and then hands the result to `packSystemPack` to pack.

Two ways to ship (decided by `pack-content.json`, and `scripts/build-bundled-drafts.mjs` in `pnpm build` packs according to it):

- **Shipped with the installer, not installed yet** (the default): packed into `apps/local-host/dist/bundled-plugins/<plugin_uuid>.json`, and the person installs it in settings when needed (not signed, decision 70; rule `S-bundled-packages`). After installation, the Skills are off by default.
- **Built into the system**: `pack-content.json` has `"system": { "default_state": "auto" }` (or `manual`), and it is packed into `apps/local-host/dist/system-skills/<plugin_uuid>.json`. It needs no installation and cannot be uninstalled. Every Home has it in the Skill catalog from the first start, and each Skill is at the state written there by default. The person can change them one by one in settings (turning one off is remembered too). It is the Host's own content and is treated the same as the Skills of built-in plugins (user ruling of 2026-11-14, section 10 of the [Skill strategy](../../specs/prologue-strategies/skill.md)).

Every package directory has:

- `skills/<skill_id>/SKILL.md` (every pack except one that carries only a scene) keeps only one English file. It follows the [SDK file header contract](../../docs/platform/PLUGIN-DEVELOPMENT.md#skill-frontmatter), and attached material goes in `references/`, with the body saying which file to read and when.
- `pack-content.json`: the package identity and metadata (`plugin_uuid`, name, summary, publisher display name and scope, no version number). `name_text` and `summary_text` refer to the bundled language files declared in `locales`. The Host reads the declarations and words in the packed output and does not read this source file directly (packages are not signed, decision 70).
- `blueprint.json` (optional): the scene the pack carries, with every word a key of its own `locales/`. A pack with a scene needs no `skills/`. A scene can also say where it goes (`place`) and ask one thing before the plan (`ask`), see the [plugin development handbook](../../docs/platform/PLUGIN-DEVELOPMENT.md#plugin-package-format-and-installation). `blueprint.<language>.json` is only for a language whose role instructions or content bodies differ.
- `locales/<language>.json`: the display words of the same package. The Skill catalog reads `name`, `description`, `when-to-use`, `when-not-to-use` and `argument-hint` by `<owner>.skill.<skill_id>.<field>`. When there are no matching words, it shows the original text the Skill declares. The group name and introduction reuse the package's display words.

Packing: when the app is built, `packBundledContent` writes every package to `apps/local-host/dist/bundled-plugins/<plugin_uuid>.json`. An author packs one themselves with `molis-work-plugin pack plugins/content/<package>`, which uses the same packing function as importing from this machine (see [plugin-cli](../../tooling/plugin-cli/README.md#packing-and-installing)). Packages are not signed (decision 70).

After changing a body or a resource, edit `SKILL.md` and `pack-content.json` directly (the central version table was retired with `113-2` in batch 113, and Skill version numbers were dropped with `113-6`). After the change, run `node scripts/run-tests.mjs tests/design-accessibility-pack.test.ts tests/system-skill-packs.test.ts tests/security-invariants-bundled-packages.test.ts`.
