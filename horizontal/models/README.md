# Models

The models the person set up: the providers and their keys, which model a call uses, the backup model, the judgment model and how long a silent model is waited for, prices, connection checks, and the single text call with its checks before and after sending. The package is `@molis-ai/molis-work-service-models`. How a request is actually sent, retried and moved to the backup is Prologue's, through [`horizontal/agent-host`](../agent-host/README.md); the whole path is in [Prologue and AI](../../docs/platform/PROLOGUE-AI.md).

## Integration and boundaries

The Host hands itself over once, when its entry loads (`provideModelHost` in `apps/local-host/src/model-host.ts`, `ModelHost` in `src/model-host.ts`): the project catalog's file that holds the provider tables, whether this release may take a key from the environment, where the platform's own models are served, a platform instruction with the person's own wording, and the running observation layer. Until then `modelHost()` throws; a process that does not load the Host's entry imports `model-host.js` itself, as an evaluation's question does (`evaluation/bench-process.ts`). The package imports nothing of the Host, and nothing of the Assistant: whoever keeps something made from the providers hears of a change (`onModelProvidersChanged`).

**Providers** (`model-provider-store.ts`, `model-provider-setup.ts`, `model-provider-test.ts`). The saved providers and templates, saving with a check first, the key that follows an address only by the person's hand, prices, and which connection a provider uses.

**The platform's own models** (`managed-models.ts`). The models paid for with the person's account: the choice between them and the person's own keys, the account they are billed to, and their retries.

**The choice** (`configured-models.ts`, `model-settings.ts`, `model-setting-actions.ts`, `judgment-choice.ts`). One order says which model is used when none is named (`textModelCandidates`), for an Agent's round (`configuredRunModel`) and a single call (`selectConfiguredTextModel`) alike: the first whose connection can be used. While platform credits are on that is the platform's model, and none when it cannot be used; a model the person named stays the one they named. `configuredModelChoices` lists what may be named, a call that takes the default names nothing, so that it may go on to the backup the person confirmed (`hostTextGeneration`). One comparison says whether a send still rests on what it started with (`modelSendBinding`), for text, dictation and judgments alike.

**Image models** (`image-models.ts`). The saved services that speak an image format, for whatever makes a picture: which models there are, which one is used when none is named (the person's pick, else the first that can be used), and one model as a generation reaches it (`imageModelAccess`: the revision a request is sent by, and the use of the key it runs under). Only a keyed service at an https address is ever usable.

**The single text call** (`host-complete-text.ts`, `prologue-inference-host.ts`). `hostTextGeneration` and what is built on it, over the inference service bound to the Home.

What stays with the Host: the settings routes and pages (`web-model-settings.ts`), what a plugin is given of the models (`plugin-model-service.ts`, `plugin-image-generation-service.ts`), team AI (`team-ai.ts`), asking a judgment and reading its answer (`judgment-model.ts`), and the choice of a transcription service (`voice/voice-transcription.ts`).

## Development requirements

- Owns: the tables `model_providers` and `model_preferences` in `projects/catalog.db`, `model_settings` and `model_setting_receipts` in `home.db`; the actions `models.preferences.read` and `models.preferences.write`; the choice and the send comparison named above; the port to the Host (`ModelHost`).
- Does not own: the catalog's file and version, pages, permissions, prompts (`apps/local-host`, `horizontal/permissions`, `horizontal/prompts`); connections and their secrets (`horizontal/connectors`, `packages/storage`); the runtime and its retries (`horizontal/agent-host`).
- Public entry: `@molis-ai/molis-work-service-models` (`src/index.ts`) and, for tests that check one rule, template or price, `@molis-ai/molis-work-service-models/testing` (`src/testing.ts`), both exported through `dist`; contract `@molis-ai/molis-work-contracts/services/models`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-host-base`, `@molis-ai/molis-work-kernel`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-service-agent-host`, `@molis-ai/molis-work-service-connectors`, `@molis-ai/molis-work-service-prompts`, `@molis-ai/molis-work-storage`. Direction: a Horizontal Service; `apps/local-host` depends on it, and it depends on no app, module or plugin ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md), section 1).
- Invariants:
  - A key is read only at the send that carries it, and never reaches a page, a log or a plugin (S-12).
  - A saved key follows a provider to a new address only when the person changes the address by hand (S-model-key-follows).
  - A connection disabled, replaced or re-keyed while a call is under way ends that call, even when it comes back (C-09).
  - Only the person at this computer changes the model settings; the backup model is used only with the receiving address they confirmed.
- Run after a change: `node scripts/run-tests.mjs --jobs 2 tests/model-provider-store.test.ts tests/host-configured-text.test.ts tests/host-model-fallback.test.ts tests/assistant-model-idle-setting.test.ts tests/connector-model-evidence.test.ts tests/managed-models-dual-track.test.ts tests/managed-models-t12.test.ts tests/security-invariants-model-key-follows.test.ts tests/plugin-image-generation.test.ts tests/security-invariants-sandbox-home-image-port.test.ts`.
- Related handbooks: [Prologue and AI](../../docs/platform/PROLOGUE-AI.md), [Service connections](../../docs/horizontal/connector-host.md), [Security invariants](../../docs/system/SECURITY-INVARIANTS.md).
