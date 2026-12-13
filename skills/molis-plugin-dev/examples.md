# Reference Plugin Families

Pick the closest existing plugin as a structural template rather than inventing a new dialect:

| Family | Closest Reference | Pattern |
| --- | --- | --- |
| Structured project tracker + Schedule reviews + links | `plugins/native/risk` | Partition SQLite, `InferActionInput` + `bindActionHandler`, `pageCursor`, `actions:delegate`, `srcdoc` overview + full/side record |
| Lightweight tasks + quick capture + AI organize | `plugins/native/todo` | Rapid inline creation, optional AI organize keeping partial results |
| Rich documents / tables / forms / slides | `plugins/native/{pages,dataset,form,ppt}` | D6 LWW / 3-way merge / cell merge, `formDraft` flush, artifact export |
| Scheduled reminders & background turns | `plugins/native/schedule` | `services.due` + `PluginDefinition.onDue` (no legacy `services.scheduler`; no offline backfill, D14), single-source English agent roles |
| Workspace code / VCS / diff | `plugins/native/{coding,git,diff}` | Restricted platform execution service (no direct `child_process`), reviewed writes |
| Service readers, actions & OAuth | [worker](../../plugins/official-integrations/catalog/src/plugin.ts) · [registration](../../plugins/official-integrations/catalog/src/registration.ts) | `pollingSource`, `control.account.request`, declarative OAuth/MCP |

> **Platform module note (`modules/judgment-rules`)**: Not a plugin template; edits take effect immediately on save, management-permitted plugins may create/modify/disable rules, permanent deletion is direct human UI only (`#103`/`#131`), and saving an already-active rule into an incomplete state is refused (`#129`).
