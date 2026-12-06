# P3: personal sync "counts as consent" cannot meet boundaries 2 and 3 without syncing grants (question, 12-05)

What the code does today (`apps/local-host/src/personal-plugin-sync.ts` `prepare()`):
- Same account is already enforced (personal space owner must equal the sync user, else `SYNC_PERSONAL_SPACE_REQUIRED`), so boundary 1 (C-11) holds.
- Synced data for a project this device does not have yet → the device creates the project and turns the plugin on (`addProjectPlugin`).
- Turning a plugin on/off is NOT synced afterwards. Permission records (allow / deny, who granted) are NOT synced either
  (not in `platform-sync-catalog.ts`; `horizontal/permissions` only replicates approvals).

So if B just records an allow when synced data arrives:
- Boundary 2 fails: B cannot tell whether A's plugin was turned on by the person or by AI/plugin/MCP/workflow; the data looks the same.
- Boundary 3 fails: if A later revokes or disables, nothing reaches B; B keeps running commands / sending out.

Options:
- (a) Record the allow on B when sync turns the plugin on. Small. Boundaries 2 and 3 not met.
- (b) Add a sync collection for permission rows that came from the person (source ui_toggle / approval_card / os_picker / install_consent
  by a human, allow AND deny), applied on B through the permission service: same account only (C-11), only person-sourced rows
  (AI-written rows never exist as allows for exec/external_send, and are not sent), a revoke/deny/disable on A lands on B as a deny or
  removal with zero writes afterwards (C-09). Meets all three. Touches the sync protocol; sizeable (new collection, conflict rule
  "deny wins", tests for each boundary).
- (c) Recommended for P3: P3 wires onboarding only. A plugin that arrives by sync works for reading and writing locally right away
  (space default); running commands / sending out waits until the person turns it on once on B. Do (b) as its own follow-up PR, which
  then delivers "A 上点的允许让 B 直接用" with all three boundaries.

Onboarding adoption is wired and records consent for the plugins the person picked on the onboarding page (behind the onboarding page
door; AI/plugin/MCP/workflow cannot reach it).
