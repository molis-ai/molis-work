# Agent Host

`@molis-ai/molis-work-service-agent-host` is the **only package in Molis Work that depends on `@prologue/sdk`**. It owns Agent Runtime registration, the capability matrix, the frozen start authority (`AgentStartAuthority`), the Host review queue (`AgentReviewQueue`), the sub-task collaboration boundary, what conversations hand to each other (`src/dispatch/`), and the Prologue inference and memory adapters.

## Core duties and boundaries

### What it owns

- **A single Prologue adapter boundary**: only this package ([src/adapters/prologue.ts](src/adapters/prologue.ts) and `src/adapters/*`) connects to `@prologue/sdk` in the whole repository. No other package (`contracts`, `plugin-sdk`, `local-host`, `workbench`, plugins) may import `@prologue/sdk`. The Node adapter requires an absolute `storageRoot`. It acquires or borrows the current Home's only execution ownership through Storage's exclusive write lock, and a conflict is reported explicitly as `agent.storage_busy`.
- **Run terminal states and the capability matrix**: terminal states are decided with `isTerminalAgentPhase` and `isTerminalOrReconcilingAgentPhase` of `@molis-ai/molis-work-contracts/services/agent-host` (`reconcile-required` means an external write side effect was dispatched and its receipt is truly unknown, and the person has to reconcile it before the run continues). The adapter declares the capability matrix truthfully, and a capability it does not support returns a real `unsupported`, with no disguise and no silent downgrade. The kind of stop goes through `stop_category` (set by `runtimeStopCategory` wherever an SDK event or error code is available). When the model provider makes a model call fail, it is `model-failed` plus `model_failure`, sharing `modelFailureReason` with a single call. `stop_reason` is a diagnostic for developers, and the UI looks up words only by kind and reason (decisions 90, 97).
- **The person's decisions on plan steps**: skip, remove from scope, re-estimate points, update progress, check completion and re-run are recorded by the Host in this turn's `step_facts`, and metrics and reconciliation both read from that record. The text in a step report is for people to read only, and whatever the model that holds the step writes is never taken as the person's decision (the `decision` on a report is marked only by the Host).
- **The frozen start authority (`AgentStartAuthority`)**: before a turn opens, it checks three hard conditions: the role is declared in the Manifest; the tools the role needs are in [src/tool-catalog.ts](src/tool-catalog.ts) (`AGENT_TOOLS`) and the Runtime really supports them; and the folder is verified by the Host's `realpath`. Folders follow the two-layer light model: `RunDirectories` distinguishes read-write from read-only folders (a read-only folder refuses writes and forbids starting processes, `projects.directory_read_only`); repository instructions such as `AGENTS.md` are trusted only in the default working folder or the Host worktree. The `call_id`, `reply_language`, role permissions and tool set frozen after start come only from what the Host issued and never from the business request body. If the Runtime returns a role with expanded permissions, the Run is cancelled at once.
- **A single review queue and one-time approval**: [src/reviews.ts](src/reviews.ts) owns `AgentReviewQueue`, and `UnifiedPermissionService` is injected by force at construction (`AgentHost`, `createPrologueNodeAdapter` and `createPrologueDelegations` likewise depend on UPS strongly, with zero privately built in-memory fallbacks). **Approval is deliberately not an action a plugin can call**: only the person can decide on the Host review surface, each approval is consumed once, and there is no countdown TTL for manual approval. A refusal, cancel, disable or uninstall withdraws the matching pending card at once and releases the execution callback (`C-09`). When the result of an external action that was already dispatched is unknown, it enters the reconciling state and is never replayed automatically (`C-08`).

### What it does not own

The business meaning of Coding or the assistant, the content of a plugin's own roles and prompts (except the `prompts/taskboard.md` hint on how to use the system task board), model selection and key storage, and the person's approval decision itself.

## Key runtime rules

### The sub-task reconciliation tree and inheritance for role-less stand-ins

- **The whole session tree stops writes for reconciliation (`C-08`)**: when any sub-task has an external write side effect with an unknown result (`reconcile-required`), all non-read-only writes and new dispatches in the same session tree pause at once (reads continue). The root session's reconciliation card asks the person to rule "it happened / it did not happen", and then work resumes.
- **A sub-task without a role is the platform's helper**: every role that holds the hand-out tools gets it, and no plugin declares it (`frozenSubagents` in [src/run-start.ts](src/run-start.ts)). It works in the round's folder with the round's own memory and tools, without handing out, waiting for what was handed out, or keeping a memory; what a child may hold is decided in one place, [src/tool-catalog.ts](src/tool-catalog.ts). A folder the person lent to one round alone is not passed on (`folder_for_round_only`), and a role whose children each write in a directory of their own names the child instead.

### Model-address key rebinding, same-origin reuse and the A2 `U-03` guard (`C-02`)

- Only when the person edits the address of an exclusive model configuration by hand on the settings page does that configuration's original key migrate to the new address (a key shared in several places refuses to migrate).
- When the runtime switches to a fallback model that has no key of its own, the start key is reused only if the fallback endpoint is strictly the same origin as the start endpoint (protocol + host + port); across origins the key is never carried.
- **A2 `U-03` (restores `#108`)**: AI and non-person plugins must never change a model address or create a paid image-generation endpoint.

### External MCP tools are ruled by each service's annotations

- The model and MCP each resolve the original Work credential reference from their own account. A credential handed to Prologue is marked `model:` or `mcp:` by use, and the handoff result of the same reference is reused only inside the same channel.
- The `readOnlyHint` and `destructiveHint` annotations of an external MCP service are passed through. A tool with an explicit `readOnlyHint: true` is read-only and can be called directly. A tool marked destructive or not annotated asks the person before the call, and **guessing risk from tool-name keywords (such as `get_` / `delete_`) is strictly forbidden**.
- Before every network dispatch and every result delivery, an MCP tool call rechecks the current workspace grant, the config version and the `assertCurrent` closure; a catalog query does not bring up a disconnected connection on its own.

### No business hard limits, no mechanical kill, and image input

- When the model needs a preview of a piece of material, call `truncateForModel(text, maxContentCharacters, readRef)`. The caller gives the number of code points of original text that can be shown, and the reference this turn may use to read the full text back. If it fits, it is returned as it is; if not, an English marker appended at the end of the preview states the number of omitted code points and the reference. The person's own input is delivered whole or read on demand under decision 91.
- **Images have no business limit on count or on the total per turn**: PNG/JPEG/GIF/WebP are queued through the Host's private path and released after the run ends or is cancelled. There is no hardcoded per-turn image count, and only the physical memory guard on the Prologue/Work side stays (`RUN_MATERIAL_BYTES`, `L5`).
- **No mechanical wall-clock kill and no repeated-call breaker**: commands and AI runs have no business wall-clock kill by default (a manual stop at any time and a long-run reminder stay). Repeated tool calls and consecutive failures do not abort a Run automatically; the objective counts are injected into the model's context for the model to judge, and the person may stop it with one click. A stream disconnect retries at most 2 times by default. Products saved to disk that can be looked back at do not take the 512 MiB runtime memory pool, and when a project is deleted they are cleared with the conversation through `removeProject` (`src/adapters/prologue-recovery.ts`).

### What the model reads of a refusal

A refused action gives the model its code, the kind its owner declared, and the sentence the person and an MCP client read for it (decision 144), read by `ownRefusalWords` from the refusing owner's dictionary. The developer's message stays out, and so does a kind's shared sentence, which adds nothing to the kind. An owner that wants the model to correct a value therefore says so in its own sentence. The exits are `modelActionFailure` and `codeForModel` in [src/adapters/prologue-action-invocation.ts](src/adapters/prologue-action-invocation.ts).

### A read refused for lack of access

After a query is dispatched, a generic access denial carries the original error code and the registered `readDenied` feedback. The assistant should stop that lookup until access changes, explain the gap and leave dependent actions undone. It can keep working with independent sources. A refusal alone says nothing about a source's contents or configuration. Specific platform errors, requests for account review, explicit recovery steps and a provider's public explanation keep their own handling. No denial is cached. A later call still checks the current authority.

### A link copied with a slip

A model copies an address by writing it again, and a digit can slip. [src/adapters/prologue-source-links.ts](src/adapters/prologue-source-links.ts) keeps the web addresses a session was given (its prompts and what its tools answered). Before an action that changes something is reviewed or runs, each address in its input is compared with them. One that was never given and differs by at most three characters from one that was is handed back, with nothing run and nobody asked, naming both addresses. Sent again unchanged it goes ahead, and nothing is ever rewritten.

It covers every capability a round changes things through, a sub-task's own included. It does not look at files or commands, at the reply itself, or at an address close to none that was given. What a session was given is kept in memory, so after a Host restart only what it reads from then on counts.

### The task board prompt, action suggestions and evidence checks

- **A single English task board usage text**: `prompts/taskboard.md` ([src/run-prompts.ts](src/run-prompts.ts)) is registered as `system:agent-host/taskboard` (`protected`) and is injected automatically into turns that have plan / dispatch / task board tools and into sub-tasks, so each role's prompt no longer repeats it.
- **Action suggestions and execution**: `suggest-action` (`molis-suggest-<scope>`) only records suggestions that pass schema validation, and neither executes nor queues a review. A plugin executes through `agent.offers.run` by the exact `action_digest` and the original session ownership (`S-28`, `S-29`).
- **Command evidence check**: `agent.evidence.check` in [src/agent-actions.ts](src/agent-actions.ts) checks command receipt facts and later file changes (`mayWriteFiles` / `mayKeepWriting`) only by the Host-bound `runtime_session_id` (`hostBoundSession`), and does not trust a session id that an external party reports itself (`S-agent-evidence-own-session`).
- **A queued round starts at most once and only while it is queued (`C-09`)**: a start that carries `queued_wait_id` takes the round out of the project's queue (`takeQueued` in `src/adapters/prologue-conversation-board.ts`) before its intent is recorded. Giving the wait up takes it out the same way, one after another, so only one of them has it: a start whose entry is gone is refused with `agent.queue_given_up` before the round reaches a model or a tool, and giving up a round that already started is refused as not found.
- **Observation hooks**: through `observeRun` and `onModelRequest`, redacted events and the bytes of the actual model request are written to `horizontal/observation`, and a recorder failure does not affect the run.

## Where to read the code

The public entry is [src/index.ts](src/index.ts) (the integration-test stand-in entry is `@molis-ai/molis-work-service-agent-host/testing`).

| File | Purpose |
| --- | --- |
| [src/index.ts](src/index.ts) | `AgentHost` registration, the capability matrix and the frozen start authority |
| [src/run-launch.ts](src/run-launch.ts) | Staged run preparation, capability/prompt freezing and runtime launch (`launchAgentRun`) |
| [src/reviews.ts](src/reviews.ts) | The `AgentReviewQueue` review queue, one-time consumption and receipts |
| [src/adapters/prologue-later-steps.ts](src/adapters/prologue-later-steps.ts) | What a round's reply asks for further on, and what the person answered to it on the card of the first |
| [src/capability-registration.ts](src/capability-registration.ts) | The public Agent actions a plugin can call and the grant boundary |
| [src/agent-actions.ts](src/agent-actions.ts) | Continuing a session turn, supplementary input (`agent.inputs.send` / `withdraw`), `agent.evidence.check` and recovery queries |
| [src/tool-catalog.ts](src/tool-catalog.ts) | The full `AGENT_TOOLS` set, Host/SDK tool name mapping, and child role tool narrowing |
| [src/run-prompts.ts](src/run-prompts.ts) | The single English protected prompt `system:agent-host/taskboard` and shared run prompts |
| [src/adapters/prologue.ts](src/adapters/prologue.ts) | The only `@prologue/sdk` runtime adapter entry |

## Local development

Run from the repository root (Node.js 24+ and pnpm):

```bash
pnpm --filter @molis-ai/molis-work-service-agent-host typecheck
pnpm --filter @molis-ai/molis-work-service-agent-host build
```

## Development requirements

- Owns: the application identity registered with Prologue (`PROLOGUE_APP_ID`), Agent Runtime registration, the capability matrix, the frozen start authority, the Host review queue, the sub-task collaboration and reconciliation boundary, and the only `@prologue/sdk` inference and memory wiring.
- Does not own: the business meaning of Coding and the assistant, business roles and the body text of people's prompts (except `prompts/taskboard.md`), model selection and key storage, and the person's approval decision itself.
- Public entry: `@molis-ai/molis-work-service-agent-host` (`src/index.ts`) and `@molis-ai/molis-work-service-agent-host/testing` (`src/testing.ts`), both exported through `dist`; do not deep-import into `src/`; contract `@molis-ai/molis-work-contracts/services/agent-host`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-host-base` (the system's address records, and the words of the plugin a review is about), `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-service-code-intelligence`, `@molis-ai/molis-work-service-prompts`, `@molis-ai/molis-work-storage`; the third-party dependencies include the only `@prologue/sdk` (see [package.json](package.json)). For the direction see the [package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md) section 1.
- Invariants:
  - The only package in the repository that depends on `@prologue/sdk`. All model inference, the Agent loop, the low-level memory bridge and session clearing go through this package's adapter layer as a single chain, and no second execution core is built.
  - Start authority and the acceptance boundary: before a turn opens it synchronously checks the role, the full tool set (`AGENT_TOOLS`) and the two-layer folder permissions (a read-only folder refuses writes and forbids processes). At the moment of acceptance it synchronously calls `AgentStartAuthority.handing` (any loss of contact after acceptance counts as an unknown result awaiting a check and is never replayed automatically). `call_id` and `reply_language` come only from Host-frozen values and are not read from request input.
  - The review queue and one-time approval (`C-08` / `C-09`): approval is never exposed as a plugin action, each approval is consumed once with no countdown TTL; a disable, uninstall or revoke withdraws the pending card at once and ends dispatch (a refusal in the recheck before dispatch keeps the original `isDispatchRefusal` error and does not falsely report a network error).
  - The sub-task reconciliation tree and role-less stand-ins: when any sub-task's external write result is unknown, the whole session tree pauses non-read-only writes and new dispatches until the root reconciles. A role-less sub-task inherits the person's memory and preferences and does not exceed its parent's authority.
  - Same-origin keys and A2 `U-03` (`C-02`): a model key never enters a JS return value or the model context. A key migrates only when the person edits an exclusive configuration's address by hand, and a fallback model reuses the key only when strictly the same origin. Non-person plugins must never change a model address or create a paid image-generation endpoint.
  - External MCP is ruled by annotations, with no business kill: the MCP `readOnlyHint` / `destructiveHint` annotations are passed through strictly and risk is not guessed from tool names. Images have no business limit on count, and a run has no business wall-clock kill and no automatic breaker on repeated calls.
  - Project deletion clears conversations and evidence thoroughly, and evidence cannot be forged: `removeProject` previews by page and clears the project's conversations, command receipts and review material through `sessions.purgeMany`. `agent.evidence.check` accepts only the Host-bound session (`hostBoundSession`), and trusting a session id that an external party reports itself is strictly forbidden.
- Run after a change: `node scripts/run-tests.mjs tests/agent-host.test.ts tests/agent-host-composition.test.ts tests/agent-host-wiring.test.ts tests/agent-start-authority.test.ts tests/agent-host-tool-catalog.test.ts tests/agent-sdk-effects.test.ts tests/agent-budget-prologue.test.ts tests/agent-action-tools-prologue.test.ts tests/agent-host-offers.test.ts tests/agent-source-links.test.ts tests/prologue-images.test.ts tests/prologue-inference-images.test.ts tests/prologue-subagents.test.ts tests/prologue-conversation-removal.test.ts tests/security-invariants-agent-evidence.test.ts tests/security-invariants-agent-suggestions.test.ts tests/security-invariants-agent-offer-runs.test.ts tests/security-invariants-home-storage-sdk.test.ts tests/security-invariants-run-dispatch.test.ts tests/observation-agent-runs.test.ts`
- Related handbooks: [docs/horizontal/agent-host.md](../../docs/horizontal/agent-host.md), [docs/platform/PROLOGUE-AI.md](../../docs/platform/PROLOGUE-AI.md), [skills/molis-prologue-ai/SKILL.md](../../skills/molis-prologue-ai/SKILL.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).
