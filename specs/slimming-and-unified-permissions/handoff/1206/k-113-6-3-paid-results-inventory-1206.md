# 113-6 ③ Inventory: paid AI and image results discarded (K line, 2026-12-06)

Baseline: origin/main `ea48f96147`. The inventory is read-only and nothing was edited. Worktree: `.claude/worktrees/k-113-6-paid-results` (branch `claude/k-113-6-paid-results`, no commits).
Method: one grep pass over platform code and one over plugins (two subagents). I re-read the deciding code for the key rows (marked ✔ in the Evidence column).
In-flight PR coverage was checked by grepping each open PR's diff (#2654 #2658 #2664 #2669 #2670 #2677 #2680) for the deciding line. "Not covered" means none of those diffs changes that line.

**Out of scope (C-09, kept):** results dropped after a cancel, a permission revoke, a disable or an account unbind. Examples: cognia `ai.ts:39`, lingguang `actions.ts:146`, images before dispatch, pages `generate.ts:34-37`, plugin-runtime returning nothing after a cancel. Places where a timeout or a plain edit is **lumped in with C-09** are listed separately below.

Columns: Fixed = fixed on main. In-flight = an open PR covers it.

## A. Shared choke points (fixing these covers many callers)

| # | Path | Trigger | Evidence | Fixed | In-flight |
|---|---|---|---|---|---|
| A1 | `packages/kernel/src/action-registered-execution.ts:102` `checkedActionResult` | Runtime output_schema check. All 444 action output_schemas are checked on every call. When a committed command fails the check, the caller gets `output_invalid_after_effect` and loses the return value. | ✔ Decision 70 principle 8 says to remove runtime output_schema checks. In practice agent-host's output_schemas are open shapes, so no paid result is known to be lost here (subagent check). This is the general root. | No | Not covered |
| A2 | `packages/plugin-runtime/src/model-service.ts:176-178` | JSON-parse. With `output:"json"`, an unparseable reply throws `model_output_invalid` "结果未交给插件", and the text is not handed over. This hits issues naming and feed's information plan. | ✔ | No | Not covered. #2677 only changes the README wording. |
| A3 | `packages/plugin-runtime/src/model-service.ts:203-210` + `packages/contracts/src/platform/plugin-model.ts:10` | Timeout / cap. Default 120 s, max 600 s, max 12,000 output tokens. | ✔ | No | **#2677 covers it** (D-30: no ceilings, and no clock unless the caller sets one). |
| A4 | `apps/local-host/src/host-complete-text.ts:119-124,161` | CAS-like check. The whole provider+model+credential snapshot is compared with `JSON.stringify`. Any edit made during generation, a display name included, drops the result ("生成期间模型或连接已变化，结果未提交"). Only a credential change counts as C-09. | ✔ | No | Not covered |
| A5 | `apps/local-host/src/host-complete-text.ts:232,240,269,283` | Timeout. Default `timeoutMs ?? 120_000`. If the clock fires during the post-checks, a finished answer is also dropped. "模型请求失败或超时" lumps timeout with failure. | subagent | No | Partly: #2677 stops the plugin path from passing a default, but the default here stays for other callers. |
| A6 | `horizontal/agent-host/src/adapters/prologue-inference.ts:20-21,36` | Timeout **lumped with cancel**. `AbortSignal.any([cancel, AbortSignal.timeout])` shares one signal, so a timeout that fires after completion makes `throwIfAborted` drop the answer. | subagent | No | Not covered |
| A7 | `prologue-inference.ts:50,57` | Cap. Output over 180,000 chars cancels the run and drops the partial text (`agent.inference.truncated`). | ✔ | No | Not covered |
| A8 | `prologue-inference.ts:58-66` + `host-complete-text.ts:286` | Schema. In structured mode, SDK `MODEL_STRUCTURED_INVALID` drops the whole answer. A JSON.parse failure becomes the generic `inference.failed` and the receipt is lost too. | subagent | No | Not covered |
| A9 | `prologue-inference.ts:84-89` | Cap. A single image over 20 MiB, or a batch over count/total limits, refuses the whole batch. | subagent | No | **#2680 partly covers it**: count and total size are removed. The 20 MiB-per-image rule still needs checking. |
| A10 | `apps/local-host/src/plugin-image-generation-service.ts:102-117` + `packages/plugin-runtime/src/image-generation.ts:91` | CAS. The connection revision includes `updated_at`, so editing a display name after the vendor has the request drops the images. | ✔ | No | **#2654 covers it** (binding identity replaces revision; a rename keeps the images, an unbind still drops them per C-09). |
| A11 | `plugin-image-generation-service.ts:14` `IMAGE_TIMEOUT_MS` 180 s | Timeout. The code itself says the vendor may still bill. | subagent | No | Not covered |
| A12 | `apps/local-host/src/plugin-agent-service.ts:49,101,116,124` | Timeout **lumped with C-09**. Plugin Agent runs get a 600 s default and maximum, sharing one lifetime with the revoke monitor. On timeout, or when the run waits for input, it is cancelled and the plugin gets nothing (affects schedule). | subagent | No | Not covered |

## B. Platform services (single callers)

| # | Path | Trigger | Fixed | In-flight |
|---|---|---|---|---|
| B1 | `apps/local-host/src/model-draft.ts:28,44` | 120 s lifetime. `assertActive` after the answer drops a finished draft. | No | Not covered |
| B2 | `apps/local-host/src/context-onboarding-service.ts:464` | 180 s timeout on every call. | No | Not covered |
| B3 | `context-onboarding-service.ts:345,482,521-523` | Shape. The answer must have a `# title` and `[S#]` citations, and the body is capped at 100,000 chars. A failing batch note or final proposal is dropped. | No | Not covered |
| B4 | `context-onboarding-service.ts:496-504` | Heuristic. A note that is not shorter than its input is deleted. | No | Not covered |
| B5 | `context-onboarding-service.ts:343,361-372` | Epoch: the person changed the sources or the model. Borderline, this is the person's own change. | No | Leave as is, unless the coordinator decides otherwise |
| B6 | `apps/local-host/src/memory/memory-extractor.ts:65-73` | Cap + schema. 1,500 output tokens, so cut-off JSON loses the whole extraction. Single drafts over 200 chars are dropped silently, then `slice(max_drafts)` cuts the rest. | No | Not covered. #2669 only removes the "looks like a password" refusal. |
| B7 | `horizontal/memory/src/learning.ts:96-113,186-196` | CAS. If any referenced memory or candidate changed version during extraction, every draft is refused. | ✔ | No | Not covered |
| B8 | `apps/local-host/src/memory/memory-upkeep.ts:21-42` | Schema (20 items / 200 chars) + 1,200 tokens + 120 s. The tidy-up result is lost. | No | Not covered |
| B9 | `apps/local-host/src/sessions-ports.ts:409-417` | Schema (at most 3 items) + 30 s + 1,200 tokens. The session ownership suggestion is lost. | No | Not covered |
| B10 | `apps/local-host/src/knowledge-actions.ts:89-93` | 120 s + 4,000 tokens. Cut-off JSON marks the card as failed. | No | Not covered |
| B11 | `horizontal/knowledge/src/organize.ts:346,356` | Stale: the source content really changed, so the card is skipped and paid for again. Defensible. | No | Leave as is, unless the coordinator decides otherwise |
| B12 | `apps/local-host/src/drafting/draft-service.ts:86-96,126-128` | Schema. If the structured answer, or the result merged into the target action, fails the schema, **all** model values are dropped. | No | Not covered |
| B13 | `apps/local-host/src/skill-authoring.ts:226-229` | Parse / shape: `draft_unreadable`. `cutHead` also truncates. | No | Not covered (U wave 4 #2665 changes Skill drafting into save-takes-effect; this line still needs checking) |
| B14 | `apps/local-host/src/agent-definitions/skill-workshop.ts:265,311-318,352-364` | Parse + CAS. A revise drops the answer on `expected_revision` conflict. A trial replay drops all outputs and the judge call when the draft changed. Outputs are also cut to `SKILL_TRIAL_OUTPUT_CHARS`. | No | Not covered |
| B15 | `horizontal/agent-host/src/adapters/prologue-compaction.ts:93-97,123,127` | Cap + parse. Over 64 KiB, a 4,096-token stop or a failed repair drops it (two paid calls). Cancel is reported as `invalid` (**cancel lumped with invalid**). | No | Not covered |
| B16 | `horizontal/agent-host/src/adapters/prologue-run.ts:63,468`, `prologue-node-port.ts:571` | 180 s per model call (or the round budget). What happens to the partial turn depends on the SDK (unclear). | No | Not covered |
| B17 | `apps/local-host/src/typesafe-prologue.ts:25` + `contextual/contextual-http.ts:162` | 30 s + config JSON compare. Low impact. | No | Not covered |
| B18 | `horizontal/agent-host/src/adapters/ending-review.ts:38,56-66` | 30 s / 8,000 chars; the review is ignored. Low impact. | No | Not covered |
| B19 | `assistant-subtask-reports.ts:71`, `assistant-delegated-delivery.ts:109` | The reply passed to the parent is cut to 1,400 / 1,200 chars; the full text stays in the child session. Low impact. | No | Not covered |
| B20 | `horizontal/evaluation/src/service.ts:276-280` | The result is dropped when the sample was replaced or removed. Low impact / unclear. | No | Not covered |

## C. Plugins (`plugins/native`)

| # | Path | Trigger | Evidence | Fixed | In-flight |
|---|---|---|---|---|---|
| C1 | lingguang `src/store.ts:286-287` (`actions.ts:148`) | **Single-machine CAS**. The whole conversation snapshot is compared with `JSON.stringify`; any change drops the reply ("生成回复期间灵光或对话已变化"). | ✔ | No | Not covered (#2658 refresh does not touch it) |
| C2 | workflows `src/handoff.ts:106-110` → `store.ts:198` | **CAS** (`WHERE … updated_at = ?`). The AI handoff answer is dropped. | ✔ | No | Not covered (#2664 does not touch it) |
| C3 | schedule `src/wakeup.ts:61-67,91` | Edit **lumped with pause/archive**. Editing the title, instructions, time, notify flag or subject drops the Agent's answer ("本轮结果未保存"). | ✔ | No | Not covered |
| C4 | pages `src/ai-run.ts:26-27` | A "concise" rewrite that is not shorter is dropped; paid again. | ✔ | No | Not covered |
| C5 | pages `src/generate.ts:60` | Cap. Over 100,000 chars the generated document is dropped. | subagent | No | Not covered |
| C6 | pages `src/store-generations.ts:41-42,57` | 180 s lease + CAS: after a retry takes over, the first answer is refused and the retry is billed again. Unlikely. | subagent | No | Not covered |
| C7 | cognia `src/ai.ts:41-44` | Shape: no `# title`, no `[Sn]` citation, or title over 500 / body over 100,000 chars drops the whole draft. | ✔ | No | Not covered |
| C8 | cognia `src/plugin.ts:28` | 180 s timeout. | ✔ | No | Not covered |
| C9 | form `src/drafting.ts:41-84,130-139` | JSON / shape. One bad question drops the whole set; follow-up questions are cut to 4 and text is truncated. | subagent | No | Not covered (#2670 touches form's error handling, not this logic) |
| C10 | issues `src/naming.ts:15,29-35,53` | Shape (title over 200 / newline / unknown type) + 90 s + A2. | subagent | No | Not covered |
| C11 | issues `src/capture.ts:65,87` | The 2 h draft expiry passes during generation and the answer is dropped. Unlikely. | subagent | No | Not covered |
| C12 | todo `src/organize-actions.ts:140-150` | A failed parse **re-asks once (billed twice)**; if that also fails, the part is marked failed. | subagent | No | Not covered |
| C13 | todo `src/organize-model.ts:193` | Silent truncation: candidates over 80 are dropped, titles cut to 200, evidence to 5. | subagent | No | Not covered |
| C14 | ppt `src/content-actions.ts:48,53` | Silent truncation: bullets to 200 / 12 per slide, titles to 80, notes to 2,000. | subagent | No | Not covered |
| C15 | images `src/providers.ts:8,38,43,45` | One image over 20 MiB, or one MIME mismatch, drops the whole batch. | subagent | No | Not covered |
| C16 | images `src/service-job.ts:39` | Revision compare. | ✔ | No | **#2654 covers it** (binding identity) |
| C17 | workflows `src/model.ts:434` | The handoff title is cut to 200; the body is kept. Low impact. | subagent | No | Not covered |
| C18 | coding `src/history-digest.ts:29,163` | The history summary is cut to 12,000 chars. | subagent | No | **To be retired** by 62-1A (spec D-62; `history-digest.ts` retires as a whole) |

Saving cleanly: dataset `actions.ts:111`, form `actions.ts:121-124` (append), ppt `actions.ts:97,180` (a version mismatch turns replace into append), feed `information-plan.ts:136-147` and `scene-runtime.ts:120-124`, inbox `scene-runtime.ts:117`, coding commit-message draft `routes-changesets.ts:176-178`, the assistant comment reply (kept in the run, retry re-delivers it), onboarding adopt (re-reads the latest revision). goals, work-brief, risk, jelly, git and diff make no model or image calls in src.

## Suggested fixes (for the coordinator; not started)

One rule throughout. Once a paid answer has come back, a timeout, a failed shape check, a cap or a single-machine version change must not discard it. The answer is saved as is: kept as a draft or kept as-is with a gentle note, or merged onto the latest state. Only cancel, revoke, disable and unbind stay as drops (C-09), and timeouts are taken out of the C-09 signal.

1. **Shared choke points (X/H, one PR)**:
   - A1: remove runtime output validation and log a diagnostic line instead.
   - A2: on a JSON parse failure, still return `text` and set `value` to undefined with a flag.
   - A4: drop the result only when the credential changes.
   - A5/A6: separate the timeout signal from cancel; no default clock.
   - A7: keep the partial text.
   - A8: on a structured-output failure, return the raw text.
   - A11/A12: per D-30, no default wall clock.
2. **Platform services (A line, split by module)**: B1–B4, B6–B10, B12–B15. Shape failures go to the draft or raw-text path, and caps derive from the model window.
3. **Plugins (B line, split by plugin)**:
   - C1/C2: commit onto the latest state, no single-machine CAS.
   - C3: an edit no longer drops the answer; only pause or archive does.
   - C4–C15: shape failures are kept as drafts plus a note, and silent truncation is removed.
4. Leave as is unless the coordinator decides otherwise: B5, B11, B20 (triggered by the person's own change, or by content that really changed).
