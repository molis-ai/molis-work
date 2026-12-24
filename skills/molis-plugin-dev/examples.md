# Reference Plugin Families

Use the closest example as a guide to the pattern you need. The judgment rule below the table is a platform requirement.

| Family | Closest Reference | Pattern |
| --- | --- | --- |
| Independent side tool | [`examples/plugin-sample`](../../examples/plugin-sample/README.md) · `client.mjs`, `mountList` | Open `checklist` from the main view. Mark a note handled, filter by `host.placeKey` and add a note to see the visible list refresh. |
| Side view following an object | [`examples/plugin-sample/client.mjs`](../../examples/plugin-sample/client.mjs) · `mountDetail` | Open `detail` and select A → B → A in the main view. Compare object, `context_epoch` and request before showing a result. |
| Agent that works until something is done | [`examples/plugin-sample`](../../examples/plugin-sample/README.md) · `helper.run`, `helper.write`, `helper.check` | One `services.agents.run` with a `goal` and a `report_action`. The plugin's own check sends back a reply that only claims the note. |
| Telling the person when something is done | [`examples/plugin-sample`](../../examples/plugin-sample/README.md) · `helper.run`, `notes.clear` | One declared kind (`helper-done`), `services.notifications.send` once the run answered with its report, keyed by the note, and `settle` once the notes are gone. |
| Reading a person's file (PDF, Office, web page, picture) | [`examples/plugin-sample`](../../examples/plugin-sample/README.md) · `notes.from-file` | Ask `services.materials.extractors` whether the format is readable, `extract` through a handle in a concurrent action that lists `materials:read`, and tell when only part was read. |
| Object inside a page | Workflows | [Mount a target](ui.md#objects-and-host-controls-in-your-page) with `host.view.embed`. Keep the placeholder while loading and handle a failure only if the same target is still there. |
| Structured project tracker + Schedule reviews + links | Risk | Partition SQLite, `InferActionInput` + `bindActionHandler`, `pageCursor`, `actions:delegate`, `srcdoc` overview + full/side record |
| Lightweight tasks + quick capture + AI organize | Todo | Rapid inline creation, optional AI organize keeping partial results |
| Rich documents / tables / forms / slides | Pages, Dataset, Form and Slides | Last-write-wins / 3-way merge / cell merge, `formDraft` flush, artifact export |
| Things done at a time, once or repeating | Schedule | `services.due.register` / `.repeat` + `PluginDefinition.onDue` (no timer of its own, no offline backfill), `assistant.scheduled.run` for an unattended conversation (declare `agent:run`; `assistant.scheduled.read` answers only about the ones the plugin opened) |
| Workspace code / VCS / diff | Coding, Git and Diff | Restricted platform execution service (no direct `child_process`), reviewed writes |
| Service readers, actions & OAuth | Service integrations | `pollingSource`, `control.account.request`, declarative OAuth/MCP |

> **Platform judgment rules (Contract)**: The platform's judgment rules are a platform module, not a plugin template. Edits take effect immediately on save, plugins with management permission may create, modify and disable rules, permanent deletion is only available to a person directly in the UI, and saving an already-active rule into an incomplete state is refused.
