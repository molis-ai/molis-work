# AI Verification, Test Hygiene & Governance Gates

## 1. Tiered Verification Cadence (`T0` / `T1` / `T2`)

Follow the tiered cadence in [`docs/system/PARALLEL-DEVELOPMENT.md`](../../docs/system/PARALLEL-DEVELOPMENT.md):

- **T0 (coding loop, 2–10 s, bypasses global slot)**: `pnpm --filter <pkg> run build` + single-file `node --import tsx --test <file>`. Single-plugin unit tests default to `createIsolatedPluginHarness` from `@molis-ai/molis-work-test-kit` (`<5 ms` startup, zero unrelated built-in plugins).
- **T1 (once before PR handoff)**:
  ```bash
  pnpm build
  node scripts/affected-tests.mjs --run
  pnpm health:check
  pnpm boundary:check
  pnpm secrets:check
  pnpm dev:efficiency --hours 24
  ```
  Run `pnpm dev:efficiency --hours 4` mid-session to spot workflow waste early.
- **T2 (`full-suite.yml`, CI only)**: Nightly `main`, stage gates, and `@prologue/sdk` / core engine swaps (ratified at 14 CI shards + 62 core E2E; observation writes retain only 64 MiB disk / 90-day `[L5]` rolling cleanup with zero 20,000/day hard cap). Never run `full-suite` locally for routine AI/prompt PRs.

## 2. Targeted AI Regression Commands

Run the matching suites whenever you touch model calls, prompts, Agent roles, or `horizontal/agent-host`:

```bash
# Concurrent scheduling for all model-waiting actions
node scripts/run-tests.mjs tests/action-model-scheduling.test.ts

# services.model containment, cancel/stop, and post-return expiration
node scripts/run-tests.mjs tests/plugin-model-service.test.ts

# Registered prompt enforcement (no bare prompt strings)
node scripts/run-tests.mjs tests/prompt-registration.test.ts

# MCP revocation & source withdrawal (C-09)
node scripts/run-tests.mjs tests/connector-mcp.test.ts

# Plugin Agent security regression
node scripts/run-tests.mjs tests/security-invariants-plugin-agents.test.ts
```

- **Cancellation & revocation**: Model new tests after `tests/action-before-effect.test.ts` — revoke, stop, or cancel while awaiting the model and verify zero business writes and clean resumption.
- **Production-seam model doubles**: Inject doubles at `new MolisWorkLocalHost({ homeDirectory, completeText })` or `bindPrologueInference(home, client)` — **never mock global `fetch`**.
- **`horizontal/agent-host` changes**: Run affected `tests/agent-*.test.ts` and `tests/prologue-*.test.ts` (`node scripts/affected-tests.mjs`); when the real SDK path changes, run once against the local double model server (`tests/agent-budget-prologue.test.ts`).

## 3. Real-Model Checks, Prompt Comparisons & Evidence Levels

- **Real-model verification (no hardcoded personal machine config)**: Use whatever provider/model the user has configured and approved in an isolated disposable `MOLIS_WORK_HOME` (never touch `~/.molis-work` and never hardcode a specific personal vendor or model profile in docs or tests). Image generation and TypeSafe judgments require their own configured services; if unavailable, explicitly report `"not verified"`.
- **Prompt & method before/after proof**: Tests prove mechanisms; doubles do not prove model understanding. After changing a prompt or Skill, with the person's consent run the exact same real tasks before and after in an isolated Home, record the comparison per `docs/platform/PROLOGUE-AI.md` §16.3, and when behavior falls short inspect what the model actually received (§16.4) before choosing between better context, a tool fix, a prompt tweak, or a runtime fix.
- **Plugin Studio & UI walkthroughs**: Verify Studio changes in the **Isolated Test Sandbox**; walk visible UI changes end-to-end in a real browser (load, success, failure preserving draft, cancel, no model configured).
- **Keep evidence levels explicit on delivery**: Distinguish *source review*, *double*, *real SDK*, *real model*, *product walkthrough*, and *user acceptance*.

## 4. Engineering Governance & Test Hygiene

- **3-Question Runtime Restriction Gate**: Every PR adding a runtime intercept, timeout kill, confirmation dialog, read-only lock, or precondition must pass all three questions — reject immediately if any fails:
  1. Does it directly enforce `C-01..C-12` or prevent irreversible external loss?
  2. Can it NOT be shifted left into docs, Skills, Studio Advanced Settings, or build-time advisories?
  3. Can it NOT be replaced by direct execution + instant Undo or calm notice?
- **Zero Dead Code**: Whenever you remove a restriction, version/schema lock, or legacy branch, delete its dead code, glue, config flags, error codes, orphan 3-locale keys, obsolete `S-*` docs, and obsolete tests in the same PR.
- **Test "Three Don'ts"**:
  1. **Don't** write regex source-scanning tests or tests locking arbitrary counts, translated wording, or private implementation internals.
  2. **Don't** boot full `local-host` + 20 built-in plugins inside a single-plugin unit test — use `createIsolatedPluginHarness`, and apply the **Boy Scout rule** to migrate legacy full-host unit tests when editing that plugin.
  3. **Don't** open a new one-off micro test file per bugfix — add regression assertions to the owning domain's existing test file.
- **Brittle-test PR justification & `C-01..C-12` boundary**: When editing or deleting a triggered brittle white-box test, document the reason explicitly in the PR body. **Never weaken or remove `C-01..C-12` refusal assertions or public contract assertions**; any PR changing a security test from deny to allow requires explicit user approval (coordinators and subagents cannot approve on the user's behalf) plus a dedicated deny-to-allow comparison table.
- **`F-TEST-03` ban (2-argument string `assert.throws`)**: **Never write `assert.throws(fn, "some message")` or `assert.rejects(fn, "some message")`** — in Node's `assert`, a string second argument is the failure message, NOT an expected error match, so the test silently passes on any error! Always pass a `RegExp`, `Error` subclass, or predicate `(err) => ...`.
- **Keep docs in sync**: Any change to contracts in this Skill updates `docs/platform/PROLOGUE-AI.md` and these Skill files in the same PR.
