# Reference Plugin Families

Use the closest example as a guide to the pattern you need. The judgment rule below the table is a platform requirement.

| Family | Closest Reference | Pattern |
| --- | --- | --- |
| Independent side tool | [`examples/plugin-sample`](../../examples/plugin-sample/README.md) · `client.mjs`, `mountList` | Open `checklist` from the main view. Mark a note handled, filter by `host.placeKey` and add a note to see the visible list refresh. |
| Side view following an object | [`examples/plugin-sample/client.mjs`](../../examples/plugin-sample/client.mjs) · `mountDetail` | Open `detail` and select A → B → A in the main view. Compare object, `context_epoch` and request before showing a result. |
| A role, a Skill, an action for every AI, and taking work | [`examples/plugin-sample`](../../examples/plugin-sample/README.md) · `build.mjs`, `skills/short-note`, `conversations.mjs` | Declared, with no code that runs, keeps or resumes a conversation; its page lists them and shows one. |
| Work an AI does until it is done | [`examples/plugin-sample`](../../examples/plugin-sample/README.md) · `helper.run`, `helper.read`, `helper.stop`, `helper.check` | One `services.agents.start` with a `goal`, read and stopped by its id. The plugin's own check sends back a reply that only claims the note. |
| Telling the person something at a time they set | [`examples/plugin-sample`](../../examples/plugin-sample/README.md) · `notes.remind`, `onDue` | `services.due.register` keyed by the note, and an `onDue` that answers with one declared kind (`time-came`) and the note to open, or `reminder: null` when the note is gone. `services.notifications.send` and `settle` are in [the manual](../../docs/platform/PLUGIN-DEVELOPMENT.md#telling-the-person-something-notifications); what an AI does for you the platform tells by itself. |
| Reading a person's file (PDF, Office, web page, picture) | [`examples/plugin-sample`](../../examples/plugin-sample/README.md) · `notes.from-file` | Ask `services.materials.extractors` whether the format is readable, `extract` through a handle in a concurrent action that lists `materials:read`, and tell when only part was read. |
| Object inside a page | Workflows | [Mount a target](ui.md#objects-and-host-controls-in-your-page) with `host.view.embed`. Keep the placeholder while loading and handle a failure only if the same target is still there. |
| Structured project tracker + Schedule reviews + links | Risk | Partition SQLite, `InferActionInput` + `bindActionHandler`, `pageCursor`, `actions:delegate`, `srcdoc` overview + full/side record |
| Lightweight tasks + quick capture + AI organize | Todo | Rapid inline creation, optional AI organize keeping partial results |
| Rich documents / tables / forms / slides | Pages, Dataset, Form and Slides | Last-write-wins / 3-way merge / cell merge, `formDraft` flush, artifact export |
| Things done at a time, once or repeating | Schedule | `services.due.register` / `.repeat` + `PluginDefinition.onDue` (no timer of its own, no offline backfill), `assistant.scheduled.run` for an unattended conversation (declare `agent:run`; `assistant.scheduled.read` answers only about the ones the plugin opened) |
| Workspace code / VCS / diff | Coding, Git and Diff | Restricted platform execution service (no direct `child_process`), reviewed writes |
| Service readers, actions & OAuth | Service integrations | `pollingSource`, `control.account.request`, declarative OAuth/MCP |

> **Platform judgment rules (Contract)**: The platform's judgment rules are a platform module, not a plugin template. Edits take effect immediately on save, plugins with management permission may create, modify and disable rules, permanent deletion is only available to a person directly in the UI, and saving an already-active rule into an incomplete state is refused.
