# Computer use (desktop desk and driver)

**In plain words:** the desk that takes the person's or the Assistant's desktop actions and hands them to the macOS native helper, enforcing target locks, forbidden-application rules and irreversibility checks around every round.

**Authoritative package description:** [`horizontal/computer/README.md`](../../horizontal/computer/README.md) (package name `@molis-ai/molis-work-service-computer`).

## Provides

- **Desk, driver and rounds (`ComputerDesk`, `ComputerDriver`)**: manages desktop observation, OCR, window/zoom state, target binding and round leases over `@molis-ai/molis-work-contracts/services/computer` and `services/ui-surfaces`.
- **One computer, a queue (Decision 138)**: rounds have it in the order they came. One that has done something else for a minute, its thinking and its waits for the person's answer not counted, gives way to the next. The person can let one go first (`ComputerDesk.first`) or have it do without (`ComputerDesk.skip`). While the person has the computer nothing changes hands.
- **Policy and risk checks**: application tiers (`tierOf`), forbidden-app listings (`listVerifiableComputerApps`), self-approval/landing/capture/window-text refusals, and the model-free part of irreversibility judgement (`preAssessDesktopAction`, `isDesktopRiskWithdrawalError`). Never acts on Molis Work itself or transfers files into/out of a Home (`C-03`, `S-25`).
- **Native helper connection and records (`HelperConnection`, `ComputerRecords`)**: drives the native helper over `NativeHelperConnection` (`packages/host-base`) and records observations and actions per round.

## Does not own

The `/computer` WebSocket, HTTP routes and assembly (`apps/local-host/src/computer/computer-http.ts`), the person's permission grants (`computer-settings.ts`), the model-backed risk assessor (`computer-action-risk.ts`), Assistant file-source wiring (`computer-record-source.ts`), and the native Swift helper (`apps/local-host/native/computer`).

## Current source and requirements

`horizontal/computer` + Host wiring in `apps/local-host/src/computer/`. Security invariants: [S-surface-computer-round](../system/security-invariants/S-surface-computer-round.md), [S-computer-action-risk](../system/security-invariants/S-computer-action-risk.md), [S-04](../system/security-invariants/S-04.md).
