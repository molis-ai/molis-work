# L5 handoff (2026-12-06)

All three branches are pushed and match their remotes; nothing is uncommitted. Nothing went into `batch/113-final`.

| Branch | Commit | PR | What it does |
| --- | --- | --- | --- |
| `claude/113-l5c-model-connections` | `b8a0942cad` | #2693 (draft) | BLIND-16/18 models: saving no longer waits for a connection check, providers can be saved without a key, `auth_mode: "none"` for keyless models (D-30), `prompt_cache` defaults to best-effort (D-53), Gemini/Ollama/LM Studio templates, connection check uses Prologue `probeModel`. `main` merged in. |
| `claude/113-l5d-thinking-budget` | `33cde5ed45` | #2704 (draft) | BLIND-19: thinking supports `{ type: "enabled", budget_tokens }` in the contract, storage, settings page and agent-host; `adaptive` kept. |
| `claude/113-l5e-onboarding-materials` | `9c26a86dc5` | #2705 (draft) | BLIND-16: files and folders can be dragged into the onboarding materials step. |

## Not done

1. **#2693 review fixes (asked by the coordinator; not started):**
   - Delete dead code: `model-provider-checks.ts:55` matches 「模型返回了空内容」, and `model-provider-setup.ts:157` matches it too. Nothing produces that text any more now that the probe doesn't read the reply. Also check whether the `/超时/` match at :54 can still be hit: the upstream timeout message is English, so it probably can't.
   - Add two tests:
     - A keyless provider pointed at a non-loopback address is refused by the runtime.
     - The probe's temporary key (`credentials.write` label `molis-model-check`) is destroyed after success, failure and timeout, and stays in no store.
   - When the runtime refuses because keyless requests may only reach loopback or app-named hosts, show a clear message (e.g. 「不填 Key 的服务只能连本机地址」) in all three languages. Saving still isn't blocked.
     - Where to put it: when `horizontal/agent-host/src/adapters/prologue-inference.ts` `probeModel` sees `why` contain "needs a credential", map it to its own code, then give `modelCheckProblem` and `modelCheckReason` in `model-provider-setup.ts` / `model-provider-checks.ts` a branch for it.
2. **draftWords:** handed to the X lane (to change together with the removal of `installation_generation`). Not done here.
3. **Conflicts:** #2693 and #2704 both branch from `main` and conflict in three small places:
   - `apps/workbench/src/scripts/settings-models.ts`
   - one paragraph in `docs/platform/PROLOGUE-AI.md`
   - `horizontal/agent-host/src/model-configuration.ts`

   Resolve them when merging.

## Tests

- Passed locally on the respective branches:
  - #2693: model-provider-store, model-first-setup-http, model-provider-list, model-prompt-cache, model-settings-http, model-settings-plan-a, model-providers, host-configured-text, consumer-model-configuration, security-invariants-model-key-follows, model-released-key, connector-model-evidence, prologue-inference-native, model-protocol-mapping, context-onboarding, context-onboarding-action-copy.e2e, model-first-setup.e2e.
  - #2704: model-thinking, prologue-model-controls, agent-budget-prologue, model-settings-plan-a, model-settings-http, model-first-setup-http, model-provider-store, assistant-diagnostics.
  - #2705: context-onboarding-recovery.e2e (includes the new drag-and-drop test), context-onboarding, context-onboarding-action-copy.e2e.
  - `health:check` and `secrets:check` passed on all three.
- Not run: the full suite and the security review on any branch. The #2693 review fixes are unwritten, so there are no tests for them yet.
