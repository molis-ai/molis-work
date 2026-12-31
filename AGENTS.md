# Working in Molis Work

Local-first Agent OS, collaborative workbench, and multi-plugin platform (`docs/SSOT-MATRIX.md`).

## Red Lines (Ask User First)

- **Real Home (`~/.molis-work`)**: Never read, list, or modify the live Home (checking existence only is allowed; when explicitly instructed to rebuild it, wipe and recreate cleanly). Use isolated `MOLIS_WORK_HOME` or `pnpm dev` for testing/preview.
- **External / irreversible / governance actions**: Never modify `vendor/prologue-sdk/` or upstream dependencies, push, open PRs, release, bump versions, alter CI/guardrails, overturn recorded product decisions (`specs/post-anticorruption-roadmap/reference/decisions.md`, a task's `spec.md`), or weaken `S-*` security invariants without explicit user approval. Subagents and coordinators never decide on the user's behalf.
- **Pre-1.0 zero-migration rule**: Before `1.0.0`, there is no legacy user data. Update schemas, contracts, and all consumers in place; never add compatibility shims, migration code, or old-Home patchups.

## Runtime & Verification

- **Toolchain**: `Node 24.15.x` + `pnpm@11.9.0` (`pnpm install --frozen-lockfile --offline`).
- **T0 (fast loop)**: `pnpm --filter <pkg> run build` + `node --test <test-file>` (write new unit tests with `createIsolatedPluginHarness` from `@molis-ai/molis-work-test-kit`; no hardcoded `>500ms` sleeps; no brittle regex/literal-copy self-tests).
- **T1 (pre-PR)**: `pnpm t1` (`build`, `affected-tests`, `health:check`, `check-spec-coverage --strict-refs`, `boundary:check`, `lint:ci`, `secrets:check`, `typecheck:tests`). Never run the full 14-shard `T2` suite locally.
- **Anti-regression gates**: The G1–G5 gates (decision 66, decision 88 D13) block merges; they are listed in [`tooling/gates/README.md`](tooling/gates/README.md). For shared UI, check [pane, style and document contracts](tooling/gates/README.md#pane-and-document-checks) and exercise the actual callers.
- **Isolation**: Always work in a dedicated git worktree (`pnpm worktree:new <lane>`) unless already inside one; never edit the main checkout directly; stop processes by `pid` only (never `pkill` / `killall`).
- **Source of truth**: Read TypeScript contracts, `pnpm health:check`, `pnpm boundary:check`, `pnpm lint:ci`, `docs/SSOT-MATRIX.md`, `docs/system/SECURITY-INVARIANTS.md`, and neighboring files in the package you are editing.
- **Where to read**: `docs/README.md` routes by task: commands and dev setup in `docs/cli-and-development.md`; plugins in `skills/molis-plugin-dev/SKILL.md` and `docs/platform/PLUGIN-DEVELOPMENT.md`; model calls and Agents in `skills/molis-prologue-ai/SKILL.md`; UI, components and interactions in `docs/design/DESIGN.md` (task guidance in `skills/molis-design-ui/SKILL.md`); tasks and next steps in `specs/README.md` and `specs/BACKLOG.md`.

## Product Rules (User Decisions)

- **Keep fallbacks rare.** Before adding or requesting one, ask [what the person would lose without it](docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#when-a-fallback-is-needed). Preserve required safeguards. Distinguish a valid empty result from a failed request.
- **Word lists guard floors only (decision 90)**: Keyword lists and natural-language regexes may only make a `C-01..C-12` guard stricter, classify third-party text that has no structured code, or act as a one-way veto; comment each one. Intent, content and matching go to the model as structured output; unambiguous zh/en/ja date/time syntax counts as structured format parsing rather than a banned word list (decision 146 ④); text the system wrote itself is never read back with a regex, store a structured field instead (`docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md` §6).
- **Never alter what the person typed (decision 91)**: Store, send and show it exactly as written (only trimming leading/trailing whitespace). Too long for a model call means passing it whole as an on-demand material; refuse only at an `L5` limit and say why. Titles are separate, AI-written and editable (§7).
- **Words belong to their owner (decision 97)**: Every sentence a person reads lives in its owner's dictionary: platform sentences name a plugin only through a `{plugin}` slot filled from that plugin's own `name_text`, used for display only; errors show dictionary words (`text_key` or `common.error.*`), while the message stays English, for developers to debug (people, MCP clients and the built-in AI get the dictionary sentence); keys are written in full, lists and dates go through the SDK, and removing a reference removes the key in every language (`docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md` §9).
- **Model language.** Write platform and official plugin instructions, tool descriptions and Skill text for models in English. Preserve the person’s own words. For calls marked `follow`, the platform adds the reply language matching the person’s current input, falling back to the UI language when there is no natural-language input (decision 146 ③; pending implementation PR).
