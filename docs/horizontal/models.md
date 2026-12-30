# Models (providers, selection, settings and single text calls)

**In plain words:** stores the person's model providers and preferences, decides which model handles each call (including platform-managed models, backup models and judgment models), checks connectivity and runs single text calls with pre- and post-send authority checks.

**Authoritative package description:** [`horizontal/models/README.md`](../../horizontal/models/README.md) (package name `@molis-ai/molis-work-service-models`).

## Provides

- **Providers and setup (`model-provider-store.ts`, `model-provider-setup.ts`, `model-provider-test.ts`)**: owns `model_providers` and `model_preferences` in `projects/catalog.db`, connectivity checks, pricing metadata, and the same-origin / manual-edit secret movement rules (`S-model-key-follows`).
- **Platform-managed models and settings (`managed-models.ts`, `model-settings.ts`)**: owns `model_settings` and `model_setting_receipts` in `home/home.db`, `models.preferences.{read,write}` actions, account-billed managed model selection, and backup/idle preferences. In the shared local space, platform-credit authorization and model selection are isolated per signed-in Molis account (never spent across accounts, and session loss or revocation never falls back silently to a shared BYOK key).
- **Unified selection and single text call (`configured-models.ts`, `host-complete-text.ts`)**: resolves candidate order (`textModelCandidates`, `configuredRunModel`, `selectConfiguredTextModel`), send-binding comparisons (`modelSendBinding`), and `hostTextGeneration` over the bound Prologue inference service.

## Does not own

Actual model transport, streaming retries and Agent runs (`horizontal/agent-host` and `@prologue/sdk`), secret storage and connections (`packages/storage`, `horizontal/connectors`), prompts (`horizontal/prompts`), or Host settings routes, plugin model clients, team AI and judgment/voice callers (`apps/local-host`).

## Current source and requirements

`horizontal/models` + Host port wiring in `apps/local-host/src/model-host.ts`. See [Prologue and AI](../platform/PROLOGUE-AI.md), [Service connections](connectors.md), and [S-model-key-follows](../system/security-invariants/S-model-key-follows.md).
