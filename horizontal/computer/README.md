# @molis-ai/molis-work-service-computer

Computer use the Host offers. The desk takes the person's or the Assistant's desktop actions and hands them to the native helper, through its driver, rounds and records. It also knows which applications are off limits, and refuses an action that leaves its target. It was split out of `apps/local-host` in `62-4B-2e`.

## Integration and boundaries

`ComputerDesk` is made by the Host's assembly (`installComputerDesk` in `apps/local-host/src/computer/computer-http.ts`), which hands it everything that is the Host's:
- the connection to the native helper (`HelperConnection`, on the shared `NativeHelperConnection` of `packages/host-base`), whose program stays in `apps/local-host/native/computer` and is found by the Host;
- the person's settings, through `ComputerSettingsView` (the settings themselves are grants in the Host's permission service, `apps/local-host/src/computer/computer-settings.ts`);
- the model-backed risk assessor (`DesktopActionRiskAssessor`; the Host's `createDesktopActionRiskAssessor` calls the protected `COMPUTER_ACTION_RISK` prompt).

The parts of the risk judgement that need no model live here: `preAssessDesktopAction` (what needs no model) and `isDesktopRiskWithdrawalError` (C-09).

Two facts about the running process come from `@molis-ai/molis-work-host-base` (`hostProcess()`):
- the application's own bundle identifier, so the desk never acts on the application itself;
- the Home of the call being served (`resolveConfiguredHome()`: the Home the request or background work runs in, else the configured one), so an upload or download never reads from or writes into it.

The Host provides both when its Home resolution loads. Dates and collation follow the request's language (`requestDateTimeLocale`).

What stays with the Host: the computer HTTP routes, the WebSocket and the assembly (`computer-http.ts`) and the records as a file source of the Assistant with their unscoped files route (`computer-record-source.ts`), which belong to the Host's web entry; the settings and the risk assessor named above.

## Development requirements

- Owns: the desk and its driver; the queue of the rounds that wait for the computer, when the one that has it gives way, and the person's “go first” and “not needed” (Decision 138); rounds, targets, input, OCR, windows and zoom (`ComputerDesk`, `ComputerDriver`); computer records (`ComputerRecords`, `COMPUTER_RECORD_FILE`); the applications a person can pick to forbid (`listVerifiableComputerApps`); application tiers (`tierOf`) and the policy checks around an action (`refuseSelfApproval`, `refuseLanding`, `refuseCapture`, `refuseDespiteWindowText`, `reviewProjectFor`); the helper connection (`HelperConnection`); computer error codes (`computerErrors`); the model-free part of the risk judgement.
- Does not own: the HTTP routes, socket, assembly, settings grants and model-backed risk assessor (`apps/local-host/src/computer/`); the native helper (`apps/local-host/native/computer`); the process facts and the request's language (`@molis-ai/molis-work-host-base`).
- Public entry: `@molis-ai/molis-work-service-computer` (`src/index.ts`) and, for tests that drive the driver or a single refusal directly, `@molis-ai/molis-work-service-computer/testing` (`src/testing.ts`), both exported through `dist`; contract `@molis-ai/molis-work-contracts/services/computer`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-host-base`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`. Direction: a Horizontal Service; `apps/local-host` depends on it, and it depends on no app, module or plugin ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md), section 1).
- Invariants:
  - Irreversibility is judged without keyword lists. File transfers are always irreversible, and anything the model does not clear is treated as irreversible and asked for each time (S-computer-action-risk).
  - Leases, targets, observations and records are bound to the original turn; once it is revoked, the target or the handback changes, or the application is forbidden, later sends and business records are refused (S-surface-computer-round).
  - The desk never acts on the application itself and never uploads from or downloads into a Home: `~/.molis-work` and the one `hostProcess().configuredHome()` answers for the call (C-03, S-25).
- Run after a change: `node scripts/run-tests.mjs --jobs 2 tests/security-invariants-computer-driver.test.ts tests/security-invariants-computer-round.test.ts tests/computer-use-gaps.test.ts tests/helper-connection.test.ts tests/computer-use-task-done.test.ts`.
- Related handbooks: [Local Host](../../docs/platform/LOCAL-HOST.md), [Security invariants](../../docs/system/SECURITY-INVARIANTS.md).
