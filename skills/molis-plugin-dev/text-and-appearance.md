# Localizing plugin UI

For product tone and visual choices in a checkout, see [the design guide](../../docs/design/DESIGN.md) and the [glossary](../../docs/system/GLOSSARY.md). Installed authors can use the following checks directly.

- Keep user-facing messages in the plugin's `locales/{zh,en,ja}.json` and declare them in `ui.locales`. Attach action text through `localizeManifestActions(ACTIONS, ACTION_TEXT)`. Keep keys and `{args}` aligned. Translate complete messages and format lists and numbers by locale. Avoid binary language branches, hardcoded punctuation and logic that reads back a translation.
- Keep user text intact. Store structured states and error codes, then translate at display time. Explain what failed and how to continue. Only promise that work is safe when the state proves it. Name the actual effect on confirmation buttons.
- Check native phrasing on the rendered page, including long labels. Keep specialist vocabulary on specialist surfaces. Look for language leakage in English and Japanese. Use the frame's theme variables for readable foregrounds and backgrounds.
- Take today from SDK `localDate()`, relative dates from `addLocalDays()` and week start from `firstDayOfWeek(activeUiIntlLocale())`. A UTC date slice can be a different calendar day.

In the repository run `pnpm health:check` for locale structure and `node scripts/audit-ui-copy.mjs --strict --owner plugins/<your-plugin>/` for wording hints. Inspect findings in context. A wording hint is advisory.
