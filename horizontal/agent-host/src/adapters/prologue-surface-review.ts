import { isDeepStrictEqual } from "node:util";
import type { Runtime } from "@prologue/sdk";
import type { AgentReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import type { ReviewDecisionControl } from "../review-decisions.js";
import { reviewField, reviewText } from "../review-decisions.js";
import type { ProloguePending } from "./prologue-approvals.js";
import type { RoundState } from "./prologue-node-kit.js";
import { readResourceText } from "./prologue-node-kit.js";
import { desktopActionCard, type PrologueSurfaces, type SurfaceReviewTarget } from "./prologue-surfaces.js";
import { describeBrowserAction, surfaceActionWords, type SurfaceReviewDetail } from "./prologue-surface-review-words.js";

type Effect = NonNullable<ReturnType<Runtime["effects"]["get"]>>;
type Subject = Extract<Effect["proposal"]["subject"], { what: "surface" }>;

/** Ephemeral proof for this one card, not a second permission or persisted execution fact. */
export interface SurfaceReview {
  readonly document: AgentReviewDocument;
  readonly control: ReviewDecisionControl & { beforeAnswer?(): void };
  present(): AgentReviewDocument;
  /** The driver described this very action, and it still stands: only then can the card offer more than this once. */
  reviewable(): boolean;
  /** Whether the step could land on another site shown inside this page (`SurfaceReviewTarget.showsOtherSites`). */
  showsOtherSites(): Promise<boolean>;
}

function browserCard(subject: Subject, detail: SurfaceReviewDetail): AgentReviewDocument {
  const site = subject.scope === "about:blank" ? reviewText("workbench.assistant-review.surface.blank-page") : subject.scope;
  const action = surfaceActionWords(subject.action, "browser");
  return { kind: "tool-operation", tool: "surface-act", summary_text: [reviewText("workbench.assistant-review.surface.on-site"), " ", site, " · ", ...action], fields: [
    reviewField("site", { value: subject.scope, value_text: [site] }), reviewField("action", { value_text: action }),
    reviewField("detail", { value_text: detail.words }),
    ...(subject.action === "upload" ? [reviewField("warning", { value_text: [reviewText("workbench.assistant-review.surface.site-upload-warning")] })] : []),
  ] };
}

/** Snapshot the exact pending, effect and binding; loss of readability is permanent for this frozen card. */
export async function createSurfaceReview(runtime: Runtime, state: RoundState, surfaces: PrologueSurfaces | undefined,
  pending: ProloguePending, effect: Effect, subject: Subject): Promise<SurfaceReview> {
  const runId = pending.origin?.run ?? "", sessionId = pending.origin?.session ?? "", run = state.activeRuns.get(runId);
  const assertPending = () => {
    const question = runtime.effects.pendings.get(pending.ref), latest = runtime.effects.get(effect.ref);
    if (!run?.live() || state.activeRuns.get(runId) !== run || state.runSessions.get(runId) !== sessionId
      || question?.state !== "open" || question.origin?.run !== runId || question.origin.session !== sessionId
      || question.effectRef?.kind !== effect.ref.kind || question.effectRef.id !== effect.ref.id || question.effectRef.revision !== effect.ref.revision
      || latest?.state !== "awaiting-approval" || latest.pending?.ref.id !== pending.ref.id || latest.pending.ref.revision !== pending.ref.revision
      || !isDeepStrictEqual(latest.proposal, effect.proposal)) throw agentErrors.pending_not_open("Surface action no longer awaits this decision", { key: "workbench.agent-review.no-waiter" });
  };
  let binding: SurfaceReviewTarget | undefined, readable = false;
  try { binding = surfaces?.review(runId, sessionId, effect.ref, subject); } catch { /* A saved summary can still be refused by the original waiter. */ }
  const assertAuthority = () => {
    if (!run?.live() || state.activeRuns.get(runId) !== run || !binding) throw agentErrors.review_not_permitted("Original round surface unavailable", { key: "workbench.prologue.error.surface-released" });
    run.assertAuthority(); binding.assertCurrent();
  };
  const current = () => { try { assertPending(); assertAuthority(); return true; } catch { return false; } };
  const label = effect.proposal.summary.replace(/^On this \w+: /u, "").replace(/\.$/u, "");
  const fallback = subject.surface === "desktop"
    ? (await desktopActionCard(undefined, subject.action, subject.scope, label, undefined, effect.proposal.kind, effect.proposal.uiProposal)).document
    : browserCard(subject, await describeBrowserAction(undefined, subject.action, label, undefined, effect.proposal.uiProposal));
  let document = fallback;
  let focus: string | undefined;
  const typed = current() && subject.action === "text" && effect.proposal.reviewRef
    ? await readResourceText(runtime, effect.proposal.reviewRef).catch(() => undefined) : undefined;
  if (current() && (subject.action !== "text" || typed !== undefined)) {
    try {
      await binding!.beforeEffect();
      assertPending();
      assertAuthority();
      if (subject.surface === "desktop") {
        const candidate = await desktopActionCard(binding, subject.action, subject.scope, label, typed, effect.proposal.kind, effect.proposal.uiProposal);
        if (current() && candidate.reviewable) { document = candidate.document; readable = true; focus = candidate.focus; }
      } else {
        const detail = await binding!.describe(subject.action, label, typed, effect.proposal.uiProposal);
        if (current() && detail.reviewable && (subject.action !== "text" || detail.focus)) {
          document = browserCard(subject, detail); readable = true; focus = detail.focus;
        }
      }
    } catch { /* Incomplete content or focus may be shown only as a refusal-only original summary. */ }
  }
  const assertApproval = () => {
    if (!readable) throw agentErrors.review_not_permitted("Incomplete surface review", { key: "workbench.prologue.error.review-incomplete" });
    assertAuthority();
  };
  const beforeApproval = async () => {
    assertApproval();
    try {
      await binding!.beforeEffect();
      if (subject.action === "text" || subject.action === "pointer") {
        const latest = subject.surface === "desktop"
          ? await desktopActionCard(binding, subject.action, subject.scope, label, typed, effect.proposal.kind, effect.proposal.uiProposal)
          : await binding!.describe(subject.action, label, typed, effect.proposal.uiProposal).then(detail => ({ reviewable: detail.reviewable, focus: detail.focus, document: browserCard(subject, detail) }));
        if (!latest.reviewable || latest.focus !== focus || !isDeepStrictEqual(latest.document, document)) {
          throw agentErrors.review_not_permitted("Review target or input focus changed", { key: "workbench.prologue.error.focus-changed" });
        }
      }
      assertApproval();
    } catch (error) {
      readable = false;
      throw error;
    }
  };
  const body = subject.surface === "browser" && subject.action === "text" ? effect.proposal.reviewRef : undefined;
  return { document,
    control: { assertCurrent: assertApproval, beforeEffect: beforeApproval, ...(body && focus ? {
      beforeAnswer() { assertApproval(); binding!.retainTextApproval(body, focus!); },
    } : {}) },
    present() {
      assertPending();
      if (readable && current()) return document;
      readable = false;
      return fallback;
    },
    reviewable: () => readable && current(),
    showsOtherSites: async () => binding ? binding.showsOtherSites() : true,
  };
}
