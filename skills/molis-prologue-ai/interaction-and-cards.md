# AI Interaction Paths, Approvals, Attachments & Model Return Trips

## 1. Four Shared Interaction Paths

When the AI needs clarification, a confirmation, or an object from the person, use the four shared platform paths ([`specs/ai-interaction-experience/spec.md`](../../specs/ai-interaction-experience/spec.md)). Never list numbered options in prose for the user to type back, never render a bespoke card, and never keep a shadow copy of waits: waits belong to the Runtime, cards to the Host, and validation rules to the Plugin SDK. All card copy (`why`, `note`, action card titles, refusal explanations) follows [`molis-plugin-dev/text-and-appearance.md`](../molis-plugin-dev/text-and-appearance.md) — plain everyday wording with zero internal field names, error enums, or AI jargon.

1. **Mid-round Agent questions (`ask-user`)**:
   - Include `ask-user` in the role's `host_tools`. Supported types come from `hostQuestionTypes()` (choice, text, number, date, date-time, object reference) and can mix in one card.
   - The run pauses at `awaiting_input` (with **no artificial deadline** — keep the request open for the person). Host renders pending questions as one card via `agentQuestionHtml` (`apps/local-host/src/agent-question-card.ts`), client extracts answers via SDK `questionAnswer`, and the run's control action submits them.
   - Runtime validates every question: invalid fields return `agent.answer_invalid` and render inline lines via `questionErrors` (with bounds and units) while keeping the question open without waking the model; once fixed, the original run resumes.
2. **Object references**:
   - An object kind is referenceable only if searchable: expose a subject reader and list the kind with a display name in `defineSearchEntriesAction` ([`molis-plugin-dev/search.md`](../molis-plugin-dev/search.md)).
   - Host computes `hostReferenceKinds()` for Prologue's `askUserReferenceKinds` and refuses unknown kinds before display. Cards query `search.references` on demand as the person types.
   - Before delivering the answer to the run, Host rereads every selected object from its owner as the session owner and uses the owner's live title (never page text), returning `reference-unavailable` if unreadable.
3. **Suggesting a step (`suggest-action` action card)**:
   - Roles with `suggest-action` receive a suggestion tool scoped strictly to that round's frozen `action_tools`. Suggestions store in `AgentRunView.offers` without executing anything.
   - Use SDK `draftActionCard`, `runActionCard`, and `sweepActionCard`; store cards under the run's owner (`assistant-offers.ts`, `coding/src/action-cards.ts`) and execute exclusively through `agent.offers.run`.
   - Nothing executes until the person clicks; a mutated object, elapsed window, or withdrawn action expires the card instead of running it.
4. **Non-Agent single continuation (`needs_input`)**:
   - When an ordinary action lacks required choices, return `{ status: "needs_input", interaction }` (`InteractionRequestResult`) instead of guessing, retaining the asked questions.
   - Host renders the shared card on the plugin route (`plugin-interaction-answer.ts`). Validate questions with `questionSetFlaw` and answers with `questionProblems` (same rules as Runtime), attaching field errors in `details.problems` on refusal.

| Example | Path | Verification tests |
| --- | --- | --- |
| Assistant asks time, duration, and related Goal in one card; out-of-range duration errors inline and resumes once fixed | Questions + object reference | `tests/interaction-examples.test.ts`, `tests/agent-typed-questions.test.ts`, `tests/coding-question-card.e2e.test.ts` |
| Assistant suggests "move to Friday"; executes only on click and expires if object changes | Action card | `tests/action-cards.test.ts`, `tests/agent-host-offers.test.ts` |
| Form "AI generate questions" asks audience and count before generating | Single continuation | `plugins/native/form/src/drafting.ts`, `tests/form-draft-questions.test.ts`, `tests/plugin-interaction-answer.test.ts` |

After changing any of these four paths, run:
```bash
node scripts/run-tests.mjs \
  tests/interaction-examples.test.ts tests/agent-question-types.test.ts \
  tests/agent-reference-questions.test.ts tests/action-cards.test.ts \
  tests/form-draft-questions.test.ts tests/security-invariants-object-references.test.ts
```

---

## 2. Approval Card Semantics ("Deny" Is Single-Shot)

- **Clicking "Deny / Not allowed" rejects ONLY the current pending request**: Never write a persistent deny rule that silently blocks future similar calls.
- **Permanent revocation has one home**: To revoke an existing long-lived grant, the person goes to **Settings › Permissions & Grants** (which offers one-click revocation only, never "narrowing" edits).
- **No artificial deadlines**: Leave approval and `ask-user` waits open until the person responds. Ending a plugin activation withdraws all of its pending reviews; revoking a review grant withdraws only that plugin's matching pending reviews (`C-09`). Always recheck authority at dispatch and right before each effect.

---

## 3. Image & Document Attachment Rules

- **No business count or per-turn total cap on images**: Molis Work does not cap how many images a person attaches in a turn or impose an arbitrary combined-bytes business limit.
- **Client-side compression past 5 MiB**: When a single image exceeds `5 MiB`, compress it proportionally in the browser first. If it still exceeds a real physical or upstream model limit, explain plainly whether **image count**, **combined size**, or a **single image** exceeded the limit (never surface raw `413` or provider error dumps).
- **Empty MIME fallback**: When the operating system or browser reports an empty MIME type, detect the file type from its extension (including `HEIC` where supported).
- **Plain-language advice for unsupported document types**: When a target does not directly support a document format (such as `.xlsx` or `.pptx`), explain calmly in everyday words and recommend saving as a supported format (spreadsheets → CSV or PDF; slide decks → PDF or plain text) rather than showing `UNSUPPORTED_MIME`.

---

## 4. The "No Model" State & Return Trip on Pages

- A page displaying a "no model configured" state listens for `molis-work:model-ready` on `document` (forwarded into split-pane `srcdoc` frames through the host bridge) and rereads availability instead of caching its load-time failure.
- Links to `/settings/models` stay ordinary in-app links (never launching the external system browser on desktop).
- A blocked step that should offer resumption uses `host.returns.go({ kind: "model" }, { draft_key, step })`, reads the rebuilt carry on `arrived()`, and renders `renderResumePrompt` to ask before continuing (`packages/contracts/src/platform/ui-returns.ts`, example `plugins/native/coding/src/browser/main/returns.ts`).
- Close any modal `<dialog>` when clicking through to Settings. Reopen a dialog from `molis-work:model-ready` **only** when the page is actually visible (`root.getClientRects().length && getComputedStyle(root).visibility === "visible"`, since pages behind the settings layer keep layout boxes with `visibility: hidden` where `showModal()` locks the page). Always consume the "went to settings" flag on the first event even if hidden so a later save does not pop an unexpected dialog.
