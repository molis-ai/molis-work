# Localizing plugin UI

For product tone and visual choices, see the design guide (Skill `design-system`) and the interface design Skill (Skill `interface-design`). For an installed plugin, provide complete messages for every supported locale. Use your plugin’s text owner and the SDK’s formatters. Rules are grouped by layer: what the Host and the CLI enforce, guidance they do not check, and rules for code in the molis-work repository.

## Contract: what the Host enforces

- Keep user-facing messages in the plugin's language files, one `locales/<language>.json` for each language declared in `ui.locales`. They go by the workbench's names, `zh`, `en` and `ja`: with one called `zh-CN` alone, an interface in `zh` does not find the plugin's own errors. Words a person reads go through the `*_text` fields; attach action text through `localizeManifestActions(ACTIONS, ACTION_TEXT)`. Keep keys and `{args}` aligned: `molis-work plugin dev` and `plugin pack` refuse missing words in any declared language and mismatched argument names.
- Every refusal carries a `text_key`, as [Reporting a failed action](#reporting-a-failed-action) describes.

## Guidance: how to build it well

- Write each key in full at the call site (a lookup table is fine; a helper that adds a prefix is not), so no key is built at runtime. Translate complete messages and write whole sentences; never concatenate fragments. Pass lists with `listArg` (or show one with `format.list`) and dates and numbers with `dateArg` / `numberArg`, never `.join("、")`. Avoid binary language branches, hardcoded punctuation and logic that reads back a translation. When the last reference to a key goes, delete the key in every language.
- Keep user text intact. Store structured states and error codes, then translate at display time. Explain what failed and how to continue. Only promise that work is safe when the state proves it. Name the actual effect on confirmation buttons.
- Check native phrasing on the rendered page, including long labels. Keep specialist vocabulary on specialist surfaces. Look for language leakage in English and Japanese. Use the frame's theme variables for readable foregrounds and backgrounds.
- Take today from SDK `localDate()`, relative dates from `addLocalDays()` and week start from `firstDayOfWeek(activeUiIntlLocale())`. A UTC date slice can be a different calendar day.

## Reporting a failed action

This section is Contract, except the last paragraph, which is testing guidance.

Declare each reason once with `defineErrorCodes` from `@molis-ai/molis-work-plugin-sdk`. In a [CLI sample project](authoring.md), follow `errors.note_blank` in `index.mjs`. The action code is `notes.note_blank` and its kind is `invalid`. The CLI writes the full message key using the project's own `ui.locales.text_prefix` in both the handler and the locale files. The Host resolves it against the installed plugin that handled the call.

Call it as `(message, { key, args }, details?, recovery?)`: an English diagnostic, the words the person reads (required), safe caller details if needed, and the next step when this one failure needs a different one from its code. When a code always implies the next step (only save again, check the result first), declare it with the code; the page offers just that step. Arguments are data: text, a number, `listArg(items)`, `numberArg(...)` or `dateArg(...)` from `@molis-ai/molis-work-plugin-sdk/ui`. They are formatted where the words are shown, in the reader's language, so never format them at the raise. For a shared refusal use the exact published key, such as `common.error.not-found`. Never build it from the kind. Choose the `ActionErrorKind` that describes the failure, such as `not_found` or `rate_limited`. The SDK maps it to an HTTP status.

Try the same failure in each declared language. Verify the code stays the same, the right explanation appears and any unsent edits remain. If a write lost its reply, check what was saved before offering to repeat it.

<!-- end-public-skill -->

## In this repository

- Official plugins ship `locales/{zh,en,ja}.json`.
- Platform sentences never name a plugin: a platform sentence that needs a plugin's name leaves a `{plugin}` slot filled from that plugin's own `name_text`, for display only.
- The person may have named their Assistant: write `{assistant}` where its name goes and pass nothing for it; the platform fills it in.
- Run `pnpm health:check` for locale structure; unused keys fail the merge gate. Run `node scripts/audit-ui-copy.mjs --strict --owner plugins/<your-plugin>/` for wording hints. Inspect findings in context. A wording hint is advisory.
- For product terms, see `docs/system/GLOSSARY.md`.
