# P3: three real ways to turn a plugin on still record no consent (question for the coordinator, 12-05)

After P3, exec and external_send services (running Git, sending out, account use) pass only on a stored allow. That allow is written by the
install sheet and by the membership actions (`projects.plugins.set@1` / `partitions.plugins.set@1`, `recordEnabledConsent`). Three other
paths call `catalog.addProjectPlugin` directly and write none:

| Path | Who decides | What breaks after P3 |
| --- | --- | --- |
| Onboarding adoption (`context-onboarding-service.ts:655-667`): documents taker, drafter, code-folder taker | The person picks them on the onboarding page | If the code-folder taker is Git, Git does not start at all (its `start()` asks for every declared permission, `vcs:run` included) |
| Personal sync (`personal-plugin-sync.ts:59`) | The person turned the plugin on on another device; the stored allow lives in that device's Home | The same plugin on this device loses exec/external_send |
| Demo project (`demo-plugin-seed.ts:21`) | The app, when it makes the demo | Same; already reported as A1/A2 |

Found by `security-invariants-review-kinds` (12 cases, Git does not start). Its fixture now records consent the way the membership action does.

Options:
- A (recommended): onboarding and sync also record consent for what they turn on (the same `recordEnabledConsent`). Onboarding is the
  person's own choice on the page (行为即授权). Sync replays the person's own choice. Demo follows the A1/A2 answer.
- B: only onboarding records consent. A synced plugin waits for the person to switch it on again on this device.
- C: none record it. The person turns those services on by hand afterwards.
