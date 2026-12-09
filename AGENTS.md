# Working in Molis Work

Local-first Agent OS, collaborative workbench, and multi-plugin platform (`docs/SSOT-MATRIX.md`).

## Red Lines (Ask User First)

- **Real Home (`~/.molis-work`)**: Never read, list, or modify the live Home (checking existence only is allowed; when explicitly instructed to rebuild it, wipe and recreate cleanly). Use isolated `MOLIS_WORK_HOME` or `pnpm dev` for testing/preview.
- **External / irreversible / governance actions**: Never modify `vendor/prologue-sdk/` or upstream dependencies, push, open PRs, release, bump versions, alter CI/guardrails, overturn recorded product decisions (`decisions.md` / `spec.md`), or weaken `S-*` security invariants without explicit user approval. Subagents and coordinators never decide on the user's behalf.
- **Pre-1.0 zero-migration rule**: Before `1.0.0`, there is no legacy user data. Update schemas, contracts, and all consumers in place; never add compatibility shims, migration code, or old-Home patchups.

## Runtime & Verification

- **Toolchain**: `Node 24.15.x` + `pnpm@11.9.0` (`pnpm install --frozen-lockfile --offline`).
- **T0 (fast loop)**: `pnpm --filter <pkg> run build` + `node --test <test-file>` (write new unit tests with `createIsolatedPluginHarness` from `@molis-ai/molis-work-test-kit`; no hardcoded `>500ms` sleeps; no brittle regex/literal-copy self-tests).
- **T1 (pre-PR)**: `pnpm t1` (`build`, `affected-tests`, `health:check`, `boundary:check`, `lint:ci`, `secrets:check`). Never run the full 14-shard `T2` suite locally.
- **Isolation**: Always work in a dedicated git worktree (`pnpm worktree:new <lane>`) unless already inside one; never edit the main checkout directly; stop processes by `pid` only (never `pkill` / `killall`).
- **Source of truth**: Read TypeScript contracts, `pnpm health:check`, `pnpm boundary:check`, `pnpm lint:ci`, `docs/SSOT-MATRIX.md`, `docs/system/SECURITY-INVARIANTS.md`, and neighboring files in the package you are editing.
