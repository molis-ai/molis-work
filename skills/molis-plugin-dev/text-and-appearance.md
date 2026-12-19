# Localizing plugin UI

For product tone and visual choices in a checkout, see [the design guide](../../docs/design/DESIGN.md) and the [glossary](../../docs/system/GLOSSARY.md). Installed authors can use the following checks directly.

- Keep user-facing messages in the plugin's `locales/{zh,en,ja}.json` and declare them in `ui.locales`. Attach action text through `localizeManifestActions(ACTIONS, ACTION_TEXT)`. Keep keys and `{args}` aligned and write each key in full at the call site (a lookup table is fine; a helper that adds a prefix is not). Translate complete messages; pass lists with `listArg` (or show one with `format.list`) and dates and numbers with `dateArg` / `numberArg`, never `.join("、")`. Avoid binary language branches, hardcoded punctuation and logic that reads back a translation. When the last reference to a key goes, delete the key in every language.
- Keep user text intact. Store structured states and error codes, then translate at display time. Explain what failed and how to continue. Only promise that work is safe when the state proves it. Name the actual effect on confirmation buttons.
- Check native phrasing on the rendered page, including long labels. Keep specialist vocabulary on specialist surfaces. Look for language leakage in English and Japanese. Use the frame's theme variables for readable foregrounds and backgrounds.
- Take today from SDK `localDate()`, relative dates from `addLocalDays()` and week start from `firstDayOfWeek(activeUiIntlLocale())`. A UTC date slice can be a different calendar day.

## Reporting a failed action

Declare each reason once with `defineErrorCodes` from `@molis-ai/molis-work-plugin-sdk`. In a [CLI sample project](authoring.md), follow `sampleErrors.result_missing` in `index.mjs`. The action code is `sample.result_missing` and its kind is `not_found`. The CLI writes the full message key using the project's own `ui.locales.text_prefix` in both the handler and the locale files. The Host resolves it against the installed plugin that handled the call.

Call it as `(message, { key, args }, details?, recovery?)`: an English diagnostic, the words the person reads (required), safe caller details if needed, and the next step when this one failure needs a different one from its code. When a code always implies the next step (only save again, check the result first), declare it with the code; the page offers just that step. Arguments are data: text, a number, `listArg(items)`, `numberArg(...)` or `dateArg(...)` from `@molis-ai/molis-work-plugin-sdk/ui`. They are formatted where the words are shown, in the reader's language, so never format them at the raise. For a shared refusal use the exact published key, such as `common.error.not-found`. Never build it from the kind. See the [SDK example in the plugin manual](../../docs/platform/PLUGIN-DEVELOPMENT.md#errors-code-kind-and-status).

Try the same failure in each declared language. Verify the code stays the same, the right explanation appears and any unsent edits remain. If a write lost its reply, check what was saved before offering to repeat it.

In the repository run `pnpm health:check` for locale structure and `node scripts/audit-ui-copy.mjs --strict --owner plugins/<your-plugin>/` for wording hints. Inspect findings in context. A wording hint is advisory.
