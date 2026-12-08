---
name: molis-prologue-ai
description: How to add or change an AI capability in Molis Work — anything that calls a model (text, structured output, images, TypeSafe judgments) or runs an Agent (tools, workspace, review) — through the Home's Prologue Runtime, and how to design what the model receives (prompts, methods/Skills, context, tool descriptions) and prove it works on real tasks. Use when touching model calls, prompts, Agent roles or runs, methods, model materials, tool descriptions, model settings or credentials, AI budgets or usage, Agent side-effect review, or horizontal/agent-host, or when AI behavior falls short.
---

# AI Capabilities in Molis Work

Working manual for every AI capability built on Molis Work's single Home Prologue Runtime. Full call chains and reference architecture live in [`docs/platform/PROLOGUE-AI.md`](../../docs/platform/PROLOGUE-AI.md) (source repo only). General plugin authoring lives in [`molis-plugin-dev`](../molis-plugin-dev/SKILL.md) (Studio plugins use the same `services.model` and `services.agents` contracts; see [generated-ai.md](../molis-plugin-dev/generated-ai.md)).

## When to Read This

- An action or page calls a model, generates images, or runs a TypeSafe judgment.
- A plugin runs an Agent (Manifest `agent` block, roles, prompts, Host tools, action tools).
- You change model settings, credential resolution, budgets, usage, review queues, or `horizontal/agent-host`.
- You author or tune a prompt, role, method (Skill), model material, or tool description, or diagnose weak AI behavior.

Skip this Skill for pure UI or storage work that never calls a model.

## Read First & Ownership

1. Handbook sections 1–3 (ownership and call chains) and [`specs/action-architecture/spec.md`](../../specs/action-architecture/spec.md) §3 (identity, `beforeEffect`, budgets, handovers).
2. Closest reference: single call → `plugins/native/lingguang/src/{actions,plugin}.ts`; Agent → `plugins/native/schedule/src/{roles,runtime-wakeups}.ts`; complex multi-step → Coding.

| The logic is… | It goes in |
| --- | --- |
| Prompt text, materials, write-back, what is kept on failure | The owning plugin or module |
| Model choice, credentials, identity, authority, call records | Local Host |
| Inference, Agent turns, role freezing, review, budgets, MCP, task board | `horizontal/agent-host` (sole package depending on `@prologue/sdk`) |
| Business-free, needed by multiple products, stable contract | Upstream `@prologue/sdk` (vendored tarball updates require explicit user approval per [`vendor/prologue-sdk/README.md`](../../vendor/prologue-sdk/README.md)) |

---

## Read by Task (Progressive Disclosure)

| What you are working on | Read |
| --- | --- |
| **Context over control** (with Good-vs-Bad cases), intent 4-element decomposition & sincere dissent, anti-form-filling, **KV-Cache** static/dynamic/tail layout, short-term compaction vs long-term memory, English prompt registration & `taskboard.md` | [design-and-prompts.md](design-and-prompts.md) |
| Choosing single call vs Agent, `services.model`, `hostTextGeneration`, `agent.draft-text`, `evaluateTypeSafe`, Agent roles & Characters, `BUSINESS_HOST_TOOLS`, `services.agents.run`, model URL/key binding & image-gen endpoint boundary | [model-and-agents.md](model-and-agents.md) |
| Four shared AI interaction paths (`ask-user`, object references, `suggest-action` cards, `needs_input`), single-shot approval "Deny", image & attachment rules, "no model" page round-trip (`molis-work:model-ready` / `host.returns.go`) | [interaction-and-cards.md](interaction-and-cards.md) |
| `UnifiedPermissionService`, `scope_default` & Feed read boundary, read-only web/search/transcribe (`C-04`), MCP `readOnlyHint`/`destructiveHint`, `memory.erase` (no `SECRET_SHAPES`), no wall-clock/repeat kills, subagent `reconcile-required` tree pause & roleless inheritance, waits/continuations, Shelf, comment threads, supplements, materials & budgets | [boundaries-and-recovery.md](boundaries-and-recovery.md) |
| Tiered verification (`T0`/`T1`/`T2`), 3-question gate, Zero Dead Code, test "three don'ts", Boy Scout migration, brittle-test PR justification, `F-TEST-03` ban, real-model & prompt comparisons | [verification.md](verification.md) |

---

## Ten Non-Negotiable AI Engineering Rules

1. **Single Runtime, single authority**: Every model call and Agent turn flows through Local Host → `horizontal/agent-host` → `@prologue/sdk`. Never import `@prologue/sdk` outside `horizontal/agent-host`, never construct raw provider HTTP clients in plugins, and never store private `*-authority` / TTL tables outside `UnifiedPermissionService`.
2. **Context over control**: Give the model clear goals, truthful facts, structured receipts, and explicit tools rather than keyword routing, broad regex blocks (`SECRET_SHAPES`), or stacking prompt prohibitions after failures ([design-and-prompts.md](design-and-prompts.md)).
3. **Single-source English prompts & KV-Cache hygiene**: Every model-facing prompt is registered (no bare strings) and authored in single-source English; Host injects `reply_language` once at the tail of `Dynamic system`. Freeze stable tools and `Static system`, deliver mid-run reminders as tail incremental fact messages, and never mutate the static prefix mid-conversation.
4. **Separate `C-09` write fences from single-user saves**: Concurrent model actions call `await caller.beforeEffect()` right before writing to enforce `C-09` cancellation and revocation stop-writes — never turn it into blanket single-user CAS save rejections or discard paid AI output (preserve `json_invalid: true` / `kept: "structure_invalid" | "truncated"` and merge/retain concurrent edits).
5. **Respect hard security & billing floors (`C-01..C-12`)**: Keep credentials out of JS/context/logs (`C-02`), honor MCP server `readOnlyHint`/`destructiveHint` rather than guessing from names, enforce explicit Feed read declarations for external private-account Feed items (not `scope_default`), and **forbid non-human plugins from creating new paid image-generation endpoints**.
6. **Never kill healthy work mechanically**: Do not impose business wall-clock kills on AI runs/commands/queries or auto-abort Runs on repeated calls/consecutive failures (inject factual repeat counts into context and offer one-click Stop; mid-stream disconnect retries default to `≤ 2`; persisted artifacts live outside the 512 MiB memory pool).
7. **Single-shot Deny & permanent-by-default Allow**: Approval "Deny" rejects only the current request (never writes a persistent deny rule); permanent grants persist across restarts and reinstalls until `once` expires or the person revokes manually in **Settings › Permissions & Grants** (`C-09`). Public web fetch, web search, and speech transcription are `read` effects with no approval popup (still enforcing `C-04`).
8. **Pause the tree on unknown external writes**: When any subagent hits `reconcile-required`, immediately pause all non-read-only writes and new dispatches across the entire session tree until the person resolves the root reconciliation card; roleless subagents inherit assistant memory/preferences without widening parent authority.
9. **3-question gate & Zero Dead Code**: Any new runtime restriction must pass all 3 questions (`C-01..C-12` or irreversible external loss, cannot shift left, cannot be replaced by direct action + Undo/notice). Removing a lock deletes all dead branches, switches, error codes, orphan locale keys, and stale tests in the same PR.
10. **Prove on real tasks, never with brittle regex tests**: Follow `T0` → `T1`, keep evidence levels honest (never hardcode personal machine model configs), respect the test "three don'ts", never use 2-argument string `assert.throws` (`F-TEST-03`), and never weaken `C-01..C-12` assertions without explicit user approval ([verification.md](verification.md)).
