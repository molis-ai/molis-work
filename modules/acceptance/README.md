# Requirements, evidence and acceptance

Attaches the requirements a piece of work must meet to an object of any plugin (an assistant's background task, a to-do, a Goal, ...). It records the exact version of each delivery, the check report and objective evidence references for each requirement, and the person's own acceptance or return. From these records it computes the current state of each item. This package is a platform-neutral capability and does not know Goals; a project without Goals is still fully usable ([proactive assistant](../../specs/proactive-assistant/spec.md) §7.3.1; [authorization requirements](../../specs/archive/agent-approval/spec.md) §3.5).

Package name: `@molis-ai/molis-work-module-acceptance`. The Host assembles it into the eight actions of `system.acceptance`: `acceptance.requirements.set`, `acceptance.deliveries.record`, `acceptance.reports.submit`, `acceptance.evidence.attach`, `acceptance.evidence.withdraw`, `acceptance.read`, `acceptance.review`, `acceptance.decide`. `acceptance.read` reads the `subjects` the caller names in one call and returns `views` in the original order. `acceptance.decide` declares `requires_trusted_decision: true`. The protected trusted-decision entry point (the workbench page) freezes the review snapshot through `acceptance.review`, then writes the per-item decisions and an immutable `ProjectTrustedDecision` in the same transaction of the project database.

## Acceptance evidence has no grades

**Acceptance evidence has no grades; the person accepts it with its context in view.** The platform no longer has the three trust levels `self_reported` / `peer_reviewed` / `machine_checked`, and `weigh()` no longer rates evidence automatically or rejects it. It records and shows three objective facts as they are:

1. **Who reported** (the reporter's identity and source session);
2. **What was run** (the check method, the command receipt or artifact version cited);
3. **What the result was** (the objective pass/fail result, the command exit code or the gap observed).

Every validly submitted report is kept and shown to the person according to these objective facts. The final say on accepting or returning always belongs to the person.

The person can also attach evidence of their own to a requirement (user decision, 2026-12-23): one exact version from the Artifacts library, or an object whose owner fixes the version it is at now. It is there to look at when they decide. It is not a check and not a decision, so the requirement still waits for them; it belongs to that version of the requirement, and taking it off leaves both steps in the record.

## A typical call

When the assistant hands a task to background execution, it attaches the item-by-item requirements through `acceptance.requirements.set` (items that need the person's acceptance can be marked). When the task comes back as version 3, `acceptance.deliveries.record` records the delivered version and the source turn. Then `acceptance.reports.submit` records, as they are, each requirement's check report, the checks that were run and the evidence references.

The requirements column shows each requirement and its expected result. When editing a requirement, the page sets `merge: true` and sends the `base_version` from the start of the edit. Independent changes are combined. The latest save wins conflicting edits, and the previous wording can be restored from history as a new revision. A withdrawn item stays withdrawn, and the draft remains available to copy. Adding a requirement and setting the initial list do not depend on an existing item.

The person accepts or returns each item in the requirements column (a reason may be added). The page hands this choice, together with the requirement version and delivery version it showed, to `acceptance.decide`. If any item changed after it was shown, the whole decision does not take effect. When rework comes back as version 4 and marks the items that changed, untouched items keep their earlier checks and acceptance, and changed items go back to “to check, undecided”.

A single decision presents only the selected requirement with its evidence. The target still binds the state of the entire delivery. A whole-delivery choice must list every open item, and fits alongside at most 29 individual shortcuts. The column works one item at a time even when no whole-delivery card fits.

## How plugins and pages use it

- **A plugin attaches requirements to its own objects**: declare `acceptance:report` in the Manifest permissions (add `acceptance:read` to read the state back), then call `acceptance.requirements.set`, `acceptance.deliveries.record` and `acceptance.reports.submit` through the action service, with `subject` set to `{ provider_id, subject: { kind, id } }`. Accepting and returning are for the person only; `acceptance.decide` is not open to plugins.
- **The assistant's background tasks**: when the assistant delegates, it writes the requirements along with `delegate-work`, and the task hands in through `report-delivery`. The Host fixes the object to the task itself (`assistant_work` in `system.assistant.rules`), so the model cannot point at anyone else's object (`S-assistant-delivery-own-object`). The implementation is in `horizontal/assistant/src/assistant-delegation.ts` and the verification in `tests/assistant-delegation-acceptance.test.ts`.
- **Workbench pages**: the event card overview and the requirements column go through the protected person-only entry `/api/acceptance/{read,decide,requirements,attach,withdraw}` (`apps/local-host/src/acceptance-http.ts`). Drawing is in `apps/workbench/src/work-acceptance-parts.ts`, and behavior is in the [work line requirements](../../specs/work-line/spec.md) §6.5.

## Where to read the code

| File | Purpose |
| --- | --- |
| [src/index.ts](src/index.ts) | Public entry, operation rules, evidence fact records, and `openAcceptance` (`AcceptanceCaller` is injected by the Host) |
| [src/store.ts](src/store.ts) | Append and read implementation (not exported) and `acceptanceView`, which computes each requirement's state, turn facts and progress (a pure function) |
| [src/voucher.ts](src/voucher.ts) | Checks the trusted journal for the exact actor, subject, requirement, delivery revision and disposition supporting each decision |
| [src/replica.ts](src/replica.ts) | The six platform acceptance tables in the project database, append-only except the object table, and cross-device sync (requirements and deliveries move forward; reports, decisions and the person's evidence take the union) |

The contract is in `@molis-ai/molis-work-contracts/modules/acceptance`; the Host assembly is in `apps/local-host/src/acceptance-review.ts`. In the same transaction of the project database, the Host writes the per-item decisions first and then the `ProjectTrustedDecision` (`apps/local-host/src/acceptance-review.ts`). The view counts only a decision that has a trusted decision record in this database as the person's acceptance.

## Local development

Run in the repository root with Node.js 24.15.x and pnpm 11.9.0.

```bash
pnpm --filter @molis-ai/molis-work-module-acceptance typecheck
pnpm --filter @molis-ai/molis-work-module-acceptance build
node scripts/run-tests.mjs tests/acceptance-requirements.test.ts tests/security-invariants-acceptance.test.ts tests/acceptance-many-requirements.e2e.test.ts
```

## Development requirements

- Owns: an object's requirements and their versions, delivery versions and the scope of changes, objective fact records of check reports (who reported, what was run, the result and evidence references), the person's own acceptance and return, the records of each turn, and computing the view state from the records.
- Does not own: the business object itself (owned by the matching plugin), the evidence body (Artifacts library versions and Agent Host command receipts are stored only as references and read from their original owner with the caller's permissions), UI display (owned by the workbench), action registration and grants (owned by Host assembly).
- Public entry: `@molis-ai/molis-work-module-acceptance` (`src/index.ts`, exported through `dist`); contract `@molis-ai/molis-work-contracts/modules/acceptance`; the review shape reuses the shared contract `platform/reviews`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`, `@molis-ai/molis-work-sync-journal`. It does not depend on Goals, the assistant or any plugin package.
- Invariants:
  - Acceptance evidence has no grades: the platform does not grade acceptance reports (there is no `self_reported` / `peer_reviewed` / `machine_checked` threshold or automatic downgrade and rejection). It records and shows the reporter, the checks run and the objective result as they are, and the person decides whether to accept with the context in view.
  - The person's protected decision (`S-acceptance-person-decides`): only the person, through the protected trusted-decision entry point, can accept or return. `acceptance.decide` is bound to `requires_trusted_decision: true` and `acceptance.review`. Any direct call that bypasses the protected entry point, and any call from an Agent, workflow, MCP, plugin or hand-off, is refused with zero writes (`C-05` / `C-09`).
  - Atomic commit in the same database: the per-item decisions and the `ProjectTrustedDecision` commit in the same transaction of the project database. If either fails, neither is saved, and a retry with the same idempotency key returns the original decision.
  - Object owner and project isolation (`S-acceptance-subject-owner`, `C-11`): `set` is limited to the object's provider, the proxy Host or the person. `deliver`, `report` and `read` must be able to read the object through the object owner's read action. Nothing is visible across projects.
  - Changes after delivery and append-only history: after delivery only the person can change the requirements, which produces a new version. Old checks and acceptance do not carry over automatically to the new requirements or to changed items. Except for the object table, records are append-only and are never rewritten or deleted. Execution done, check reports and the person's acceptance are counted separately and do not replace each other.
- Run after a change: `node scripts/run-tests.mjs tests/acceptance-requirements.test.ts tests/security-invariants-acceptance.test.ts tests/acceptance-many-requirements.e2e.test.ts`
- Related handbooks: [specs/proactive-assistant/spec.md](../../specs/proactive-assistant/spec.md) §7.3.1, [specs/archive/agent-approval/spec.md](../../specs/archive/agent-approval/spec.md) §3.5, [docs/system/SECURITY-INVARIANTS.md](../../docs/system/SECURITY-INVARIANTS.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).
