# Reference Plugin Families

Layer: Guidance. Pick the closest existing plugin as a structural template rather than inventing a new dialect. The references after the samples are built-in plugins in the molis-work repository; read them as patterns, not as rules for your plugin.

| Family | Closest Reference | Pattern |
| --- | --- | --- |
| Independent side tool | [`examples/plugin-sample`](../../examples/plugin-sample/README.md) · `client.mjs`, `mountList` | Open `checklist` from the main view. Mark a note handled, filter by `host.placeKey` and add a note to see the visible list refresh. |
| Side view following an object | [`examples/plugin-sample/client.mjs`](../../examples/plugin-sample/client.mjs) · `mountDetail` | Open `detail` and select A → B → A in the main view. Compare object, `context_epoch` and request before showing a result. |
| Agent that works until something is done | [`examples/plugin-sample`](../../examples/plugin-sample/README.md) · `helper.run`, `helper.write`, `helper.check` | One `services.agents.run` with a `goal` and a `report_action`. The plugin's own check sends back a reply that only claims the note. |
| Object inside a page | [Workflows](../../plugins/native/workflows/src/browser/run.ts) | [Mount a target](ui.md#objects-and-host-controls-in-your-page) with `host.view.embed`. Keep the placeholder while loading and handle a failure only if the same target is still there. |
| Structured project tracker + Schedule reviews + links | `plugins/native/risk` | Partition SQLite, `InferActionInput` + `bindActionHandler`, `pageCursor`, `actions:delegate`, `srcdoc` overview + full/side record |
| Lightweight tasks + quick capture + AI organize | `plugins/native/todo` | Rapid inline creation, optional AI organize keeping partial results |
| Rich documents / tables / forms / slides | `plugins/native/{pages,dataset,form,ppt}` | Last-write-wins / 3-way merge / cell merge, `formDraft` flush, artifact export |
| Scheduled reminders & background turns | `plugins/native/schedule` | `services.due` + `PluginDefinition.onDue` (no legacy `services.scheduler`; no offline backfill), single-source English agent roles |
| Workspace code / VCS / diff | `plugins/native/{coding,git,diff}` | Restricted platform execution service (no direct `child_process`), reviewed writes |
| Service readers, actions & OAuth | [worker](../../plugins/official-integrations/catalog/src/plugin.ts) · [registration](../../plugins/official-integrations/catalog/src/registration.ts) | `pollingSource`, `control.account.request`, declarative OAuth/MCP |

> **Platform judgment rules (Contract)**: The platform's judgment rules are a platform module, not a plugin template. Edits take effect immediately on save, plugins with management permission may create, modify and disable rules, permanent deletion is only available to a person directly in the UI, and saving an already-active rule into an incomplete state is refused.
