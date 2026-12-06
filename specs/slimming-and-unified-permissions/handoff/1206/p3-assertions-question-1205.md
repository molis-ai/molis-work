# P3: assertions that still encode the removed "not declared, no service" rule (question for the coordinator, 12-05)

After rulings 1 and 5, these assertions fail. Each one tests a refusal that the rulings removed on purpose. I have **not** changed them.

| Test | What it asserts | What happens now | Why |
| --- | --- | --- | --- |
| `security-invariants-plugin-lifecycle` BL623-01 (2nd test) | "A package that doesn't declare `storage:private` can't write" | It writes | Ruling 5: read and local_write services go to every enabled plugin in the same space; `storage:private` is local_write |
| same file, S-84 X-2a (a)–(d) | "Until the upgrade is confirmed, the extra `storage:private` doesn't take effect" | It is already in effect | Same reason. The guarantee itself ("an upgrade's extra permission waits for the person's confirmation") only still means something for exec and external_send |
| `security-invariants-plugin-materials` RAC-25 | "A package that only declares `materials:read` gets exactly 5 material methods" | It gets all 11 | Ruling 5: the method is always issued, and each call asks the permission service. An undeclared exec or external_send method (`readSource`, `readLocalPage`) is refused when called, because nobody agreed to it and there is no stored allow |
| `security-invariants-plugin-model-metadata` S-18 RAC-39 (last step) | "Re-granted without `model:invoke`, availability says `plugin_permission`" | It says `connection_required` (the model is disconnected) | `model:invoke` is local_write and passes on the space default |
| `security-invariants-plugin-pages` SYS-15 S-47 (line 63) | "A page whose plugin doesn't declare `directory:read` can't open the folder chooser" (403) | 200: the OS chooser opens | Ruling 5: `directory:read` is read, so the directory service goes to every enabled plugin in the space. The person still picks the folder in the OS chooser, which is the authorization (行为即授权); the page cannot pick a path, cannot act for another plugin or project, and cannot list or revoke grants. Those refusals still pass in the same test |
| same file, SYS-15-U8 "ungranted" (line 359) | "The page plugin calls B, which requires C's action; without C's own permission string, it is refused with `plugin_permission`" | 200 | The probe's actions declare `scope: "home"`, and before P3 the only refusal came from the Home-action gate (the caller had to hold every permission string the action names). Ruling 4 removed that gate. C's permission is C's own string, not a platform service, so it is asked as `action:<C>` in the caller's space and passes on scope_default. AGENTS.md scope_default also abolishes "目标权限重复申报". For a project-scope action this was already allowed before P3 |

## Recommendation (rewrite the tests; no loosening)

- **Lifecycle, both tests:** change the newer package's extra permission from `storage:private` to a held one (`connections:use`). Assert that:
  - while the upgrade is declined, only previewed, confirmed from the wrong entry, or replayed by the management upgrade, the permission service has no stored allow for it;
  - after the person's confirmation, it does.
- **Materials RAC-25:** change the assertion to "an undeclared `readSource` or `readLocalPage` is refused when called".
- **Model metadata:** change the last step to the person turning off this plugin's model use in the permission service (C-09), and assert that availability becomes `plugin_permission`.

- **Pages line 63:** change the assertion to the refusals that remain: a page asking for another plugin or project gets 403, and listing or revoking grants from a page gets 403 (both are already asserted next to it), or delete the line.
- **Pages U8 "ungranted":** make the ungranted case the person turning off the page plugin's `action:<C>` in its space (C-09), and keep `actions.plugin_permission` as the expected code. The test comment already says it is "the permission service's refusal".

All of these test a refusal that still exists. The 由拒变放 rows cite rulings 1 and 5 and AGENTS.md "scope_default".
