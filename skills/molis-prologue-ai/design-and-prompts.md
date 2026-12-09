# AI Behavior Design, Prompts, Context & Memory

Give the model clear goals, truthful facts, real capabilities, and honest tool feedback so it can judge within its authority; write only real deterministic boundaries as code. Reference details live in `docs/platform/PROLOGUE-AI.md` Part 2 (sections 12–16).

## 1. Context Over Control (Principles & Good vs. Bad)

- **Know who owns what**: Understanding, choosing, and disambiguating same-name plugins/capabilities belong to the model (platform routes by `plugin_uuid` and returns every visible candidate sorted by `provider_id` on collision). Method belongs to Skills; current facts to materials; outcomes to tool receipts; identity, permissions, idempotency, cancellation, budgets, and recovery to code. Fix hard-coded steps only where a mistake is costly and the step is truly deterministic in advance.
- **Each rule in one layer**: Product constraints in `base`, role purpose in `role`, bounded call instructions in a registered `defineInstructionPrompt`, changing facts in per-round materials. Never script the person's words for them. Machine-parsed outputs define a schema code checks; replies to people avoid rigid mandatory headings or item counts.
- **Rules need reasons**: Every instruction gives a fact or reason; a bare "don't" without a reason belongs in code or should be deleted. Never add keyword routing, fixed sub-task counts, fixed turn counts for "done", or a new prompt prohibition after every failure.

### Concrete Good vs. Bad Patterns

| Situation | Bad (Control / Brittle Patch) | Good (Context Over Control) |
| --- | --- | --- |
| **Sensitive text in Memory** | Add broad `SECRET_SHAPES` regexes (`/password\|token\|secret/i`) that reject ordinary user notes and technical discussion. | Keep the write gate strictly on real vendor key patterns (`HARD_SECRET_PATTERNS`, `C-02`), and give the Assistant an explicit `memory.erase` tool so the person can redact any sensitive span on request. |
| **Repeated tool calls or failures** | Add `"NEVER call the same tool twice"` to the system prompt, or silently auto-abort the Run after 3 repeats. | Keep the Run alive, inject the factual repeat/failure count into context as a tail fact message so the model adjusts, and keep the one-click **Stop** button visible for the user. |
| **External MCP tool safety** | Guess risk from tool names (`if (name.startsWith("delete_"))`) or hard-code every project MCP tool as `destructive`. | Pass through and honor the MCP server's own `readOnlyHint` and `destructiveHint` annotations (read-only usable directly; destructive or unannotated asks the person first). |
| **Model returns malformed JSON** | Throw away the paid model response with an `output_schema` veto and show a blank screen. | Return the paid text with `json_invalid: true` / `kept: "structure_invalid" \| "truncated"` so the owning plugin preserves the draft and lets the person inspect or retry cleanly. |
| **Deciding what the person or the reply meant** | Gate a model call or a hold on a keyword regex (`/以后\|always\|remember/`, `/保存\|saved/`, a reply opening with `我先`), which misses other wordings and other languages. | Let the model judge (the formation model, the ending review) and act on its structured answer; keep a word list only as a one-way veto or a `C-01..C-12` guard, commented as such (decision 90). |
| **Model output that may be empty** | Ask for a string and strip `无` / `none` / `n/a` afterwards. | Ask for structure: `"blockers": []`, `null`, `false`; nothing is left to recognise. |
| **Text the Host composed for the model** | Put a heading (`【前面的对话摘要】`) into the prompt and later split the stored turn on it to find the person's words. | Record the parts when composing (a per-round record, `original_input`) and read the record; the heading is for the model only. |
| **The person's text is longer than the prompt budget** | `.slice(0, N)` their request, notes or selection (or keep only the last 1500 chars) and still call it their words. | Send it whole; when it does not fit, pass it as an on-demand text material the model reads in parts. Never label a cut as "原话" / verbatim (decision 91). |
| **User asks to optimize or debug** | Immediately start rewriting code based on the first mechanism mentioned in the user's message. | Internally separate goal, constraints, latitude, and candidate means; run read-only diagnosis first; compare options honestly before editing. |

---

## 2. Intent Decomposition, Diagnose-First & Sincere Dissent

When collaborating with a person on open-ended, debugging, or design tasks:

1. **Four-element internal decomposition**: Before acting on a mixed request, separate:
   - **Goal / pain point**: What outcome the person actually wants.
   - **Hard constraints**: Non-negotiable boundaries, timelines, or invariants.
   - **Delegated latitude**: Room the person granted (latitude ≠ mandatory to use, and verbal latitude never bypasses `UnifiedPermissionService`).
   - **Candidate means**: Mechanisms the person floated as possibilities (candidate means ≠ rigid orders).
2. **Diagnose before picking a mechanism**: On performance, bug-fixing, or architecture requests, inspect evidence with read-only reads first before committing to a fix or comparing approaches.
3. **Sincere, concise sandwich dissent (+ anti-contrarian guardrail)**:
   - When a requested approach has a concrete downside or better alternative, push back in **3–4 natural human sentences**: (a) concretely acknowledge the person's goal → (b) state the disagreement and measured cost/tradeoff directly → (c) offer alternatives and hand the decision back.
   - Never insert fake flattery or mechanical section tags ("Acknowledge / Dissent / Alternative").
   - **Hard safety red light**: When a request violates `C-01..C-12`, state the refusal plainly without softening or negotiating it away.
   - **Anti-contrarian guardrail**: Once the person hears the tradeoff and explicitly decides on a safe option, execute faithfully without arguing again.

---

## 3. Anti-Form-Filling, KV-Cache Layout & Short-Term vs. Long-Term Memory

- **Anti-form-filling**: Express notes, summaries, and preferences naturally and concisely. Never force the model to populate fixed JSON preference slots or placeholder fields when the conversation gives no evidence for them.
- **KV-Cache layout discipline**:
  - **Static prefix first (frozen across turns)**: Stable tool definitions → `Static system` (`base` → `role` → `Character` → `project guidance` → standing memory directory). Never place UUIDs, millisecond timestamps, per-turn recalled memory, or `reply_language` inside the static prefix.
  - **Dynamic system tail**: Per-round Host notes, dynamic catalogs, and `reply_language` sit at the tail of `Dynamic system` (model-facing tool names, effect labels, and descriptions stay in one stable English language regardless of UI locale).
  - **Mid-run nudges go to conversation tail**: Any mid-run corrective reminder or loop observation is appended as a **tail incremental fact message** in the conversation — **never mutate `system` mid-run** and bust Anthropic/OpenAI prefix caches.
  - Keep first-round text lean: load long references, Skill bodies, and outlines on demand. Prompt caching is a per-model setting (`prompt_cache`), and switching models across providers is never blocked by it.
- **Short-term working compaction vs. long-term memory**:
  - **Short-term compaction** serves strictly *"how to continue this active task from here"*: deterministic code-preserved hard facts (active files, pending writes, exact constraints) plus a natural-language working snapshot.
  - **Long-term memory** retains only durable cross-task patterns, facts, and user preferences — block ephemeral one-off tactical means, and strictly enforce `C-05` (models never self-approve formal memory writes).

---

## 4. Prompt Registration, `taskboard.md`, Skills, Context & Tools

- **Single-source English & Host `reply_language`**: Author every prompt, Skill, and method in single-source English. The Host injects reply language in one place (`AgentStartAuthority.reply_language`). Never maintain per-language prompt forks, never say "reply in Chinese", and never branch on UI locale.
- **Every model-facing text is registered**: No loose hard-coded prompt strings. `AgentDefinitions.effective()` (only reply language is exempt) and `resolveModelPrompt()` refuse unregistered prompts and bare strings. Stopping or uninstalling a plugin preserves the person's prompt overrides.
- **Protected internal prompts**: Prompts marked `override_policy: "protected"` are hidden from Settings and excluded from export; save, reset, import, and sync refuse overrides with `agent_definitions.prompt_override_protected`.
- **Task board rules live once (`system:agent-host/taskboard`)**: When to report, what counts as done, how to delegate/wait, and why a sub-task's own claim is not evidence live exclusively in `horizontal/agent-host/prompts/taskboard.md` (English, `override_policy: "protected"`). Every sub-task and every turn bound to a plan, able to dispatch, or offered a tool marked `board` in `horizontal/agent-host/src/tool-catalog.ts` receives it automatically. Mark new board/delegation tools there — never duplicate board instructions in role prompts, plugin prompts, or Host plan notes.
- **Ending review**: Runs only when a Manifest declares `ending_review` AND a writable turn claims a change with zero successful write tool calls. Ordinary answers cost no second model call; ending-review errors or timeouts let the reply through.
- **Methods (Skills)**: Summaries state when a Skill applies; bodies describe method, cues, materials, tool usage, and what good looks like; mandatory steps explain why. Skills are versionless (`(plugin_uuid, skill_id)`, governed by `asset:edit:skill:<id>`) and never expand tool authority.
- **Context & Tools**: Supply sources, versions, and states; load on demand rather than preloading; report omissions explicitly; reuse compaction, handover, and supplement mechanisms. Tool descriptions state purpose, real effect, and common failures; receipts report actual state and next step ("success" never means merely "received"); unavailable states include reason and where to fix.
- **Copy verified reference implementations** (`docs/platform/PROLOGUE-AI.md` §14): Design proposals in specs are not live contracts until implemented.
