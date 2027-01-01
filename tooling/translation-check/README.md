# Translation check

The repository gate and plugin author commands supply a list of relative paths and a synchronous text reader. See [the gate policies](../gates/README.md#interface-words-health-8-guardrail-10).

## Development requirements

- Owns: parsing the word-lookup calls in source, and checking key ownership and the dictionary of each language.
- Does not own: reading the work tree, packaging, running plugin code, or translating at runtime.
- Public entry: `@molis-ai/molis-work-translation-check`: `scanTree` (repository snapshot), `repositoryProblems` (repository blockers), `summarise` (statistics), `checkPluginTranslations` (one plugin), `scanFile` (one file), and `isProductSource`, `isSourceFile`, `isSourceDirectory` (scan scope).
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk` and TypeScript.
- Invariants:
  - When a neighbour exports a translator typed by an indexed access such as `Renderers["t"]`, trace the renderer type to the SDK UI module through type aliases, separate export lists and property-preserving utilities such as `Readonly<Pick<…>>`. A local object with a property of the same name must not turn an ordinary ID into a missing dictionary word.
  - Both the calls and the dictionaries are read only from the snapshot the caller provides. The SDK defines language file syntax, arguments and plural rules.
  - For the repository, translation problems, dynamic calls and unused keys all block the pre-build check. A plugin is refused only for missing words or mismatched arguments; missing words that were only inferred are reported as a hint. The two policies and what is recognized are in the gate description above.
- Run after a change: `node scripts/run-tests.mjs tests/translation-check.test.ts tests/ui-text-locale-files.test.ts`
- Related handbooks: [UI text ownership](../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#9-ui-text-ownership-decision-97).
