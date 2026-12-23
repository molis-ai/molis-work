# System judgment editor

Reach it at `/settings/judgment-rules` through “Settings › AI kits › All capabilities → Edit judgment rules”. Definitions, samples and trial runs are written to the original Functions store, and a save takes effect at once (D-16). A judgment is no longer an installable plugin.

This directory owns only the UI, browser interaction, styles and translations. The business logic and the action contract are in [modules/judgment-rules](../../../../modules/judgment-rules/README.md), and the HTTP adapter is in [Local Host](../../../local-host/src/judgment-rules-http.ts). Editing requires `functions:manage`, and a trial run also requires `functions:invoke`. Both go through the same Host action client. Credentials are managed by service connections, and the editor stores no secrets.

`project` names the project of the scene being used, and `rule` opens a stable record ID. `desktop` keeps the desktop shell. Old Functions page links and the HTTP plugin prefix only redirect to this same system entry. After a rule is closed or deleted, the detail URL is cleared. After a delete, the page shows a “Deleted · Undo” bar. Undo creates the rule again through the create action, carrying the deleted rule's `definition` and samples under the original key, and the places that used the rule connect to it again. A stale reference shows an error and does not pretend to have opened another rule.

The current editing flow is "choose a use → judgment rule → trial run and use". There is only one copy of a rule: a save takes effect at once and the later save wins. There is no draft/publish pair and no version number. A trial run is optional. If a rule was never tried, saving gives only a soft reminder and neither blocks nor asks for confirmation. A rule appears in the action catalog only when its content is complete (`isReadyToEvaluate`). Consumption scenes and configuration places are discovered from the shared service. Home, Inbox, Feed and unknown plugins share the generic enable/disable entry, and configuration is written back to the owner at the original revision. A use saves the exact scene version and provider. Several versions with the same name are chosen separately. After a plugin is disabled, the original reference and mapping are kept, and scene compatibility is checked at binding time. Where a rule is used is shown from the real bindings, and the right to configure is independent of the right to run. When a binding points to a deleted rule, the page says so: “This rule was deleted”. Agent options are also generated from the current authorized action catalog. Choice and Noul can pick the exact action version for a result, or return only the judgment. A stale mapping is kept and rechecked at call time. A recommendation does not run an action.

Verification:

```sh
pnpm --filter @molis-ai/molis-work-app-workbench build
pnpm --filter @molis-ai/molis-work-app-local-host build
node --import tsx --test tests/functions-plugin.test.ts tests/functions-authoring-actions.test.ts tests/functions-draft-retention.test.ts tests/functions-agent-references.test.ts tests/capabilities-page.test.ts
```

`scripts/preview-functions.mts` is a standalone debug page for the editor only. It is not a product composition root.

For the full scope and the open items, see [unified action architecture](../../../../specs/action-architecture/spec.md).
