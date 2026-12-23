# Package development requirements

The `README.md` of every workspace package must contain a `## Development requirements` section. `scripts/package-dev-requirements.mjs` checks it in `pnpm boundary:check`, and `scripts/affected-tests.mjs` reads the test list from it. For the repository rules see [`AGENTS.md`](../../AGENTS.md). For engineering taste and the registry of platform constants see [`CODE-QUALITY-AND-ANTICORRUPTION.md`](CODE-QUALITY-AND-ANTICORRUPTION.md). For the automated guardrails see [`tooling/gates/README.md`](../../tooling/gates/README.md).

## Required lines (checked by machine)

| Line | Requirement |
| --- | --- |
| `- Owns:` | The one fact or responsibility the package alone owns (one sentence) |
| `- Does not own:` | The out-of-bounds responsibilities most likely to be put here by mistake |
| `- Public entry:` | Must include the package name (`@molis-ai/molis-work-*`) and the public subpaths |
| `- Depends on:` | Must match the workspace dependencies in `package.json` exactly (a composition root writes "composition root") |
| `- Invariants:` | At least one nested `  - ` item: a long-lived architecture or security invariant (never paste a PR log or a diary of one fix; a package README stays `<= 20 KB`) |
| `- Run after a change:` | `node scripts/run-tests.mjs …` (the paths must exist; `affected-tests` always selects them) |
| `- Also run for UI changes:` | Optional. The tests before the words "also run" are selected only for UI changes; the label may carry a note in parentheses before the colon, as in `- Also run for UI changes (needs local Chrome):` |
| `- Related handbooks:` | Points to current handbooks, Skills or specs (relative links must exist) |

Any other labelled line (`- <Label>: <body>`, with one ASCII colon after the label and none inside it) may list more tests. The `affected-tests` selector treats its tests as extras. In a labelled line, text after "also run" applies only to the area named just before it, as in `; for the settings page, also run tests/x.test.ts`. Do not write "also run" anywhere else in a labelled line, or the tests before it become conditional too.

## Writing rules and limits

When you add or change a platform capability, a plugin or a background task, and its work result, evidence or use changes, use the [work records integration guide](../horizontal/observation.md#integration) to decide whether the existing facts are enough. The platform records the shared process once; the business owner confirms the specific result. When a change alters what a record means, update the affected consumers in the same change and verify them against the [real usage scenarios](../../specs/observation-collection/spec.md#platform-requirements). This adds no required line to a package README.

- Write facts and long-lived rules. Do not copy other handbooks, and do not record a log of one fix.
- `horizontal/permissions` belongs to the platform product services (it may hold policy and approval records, and owns no business facts). `tooling/*` does not enter the production payload (`tooling/design-board` is only a development-time `devDependency`).
- Register every cross-module DOM `CustomEvent` in `packages/contracts/src/platform/dom-events.ts` in the same change.
- What an action accepts is written only in its schema. Handlers, storage and routes read their input types from the schema (`InferActionInput` + `bindActionHandler`). Do not write `input as X`, do not write a second interface of the same shape, and do not repeat a check the schema already does. There are only two exceptions: the public contracts in `packages/contracts` keep hand-written interfaces, checked against the schema by `inputSchemaFor`; and input whose shape is known only at runtime stays `unknown` and is forwarded as it is. For how to write it, see the [plugin author guide](../../skills/molis-plugin-dev/authoring.md#one-schema-per-action-input).
