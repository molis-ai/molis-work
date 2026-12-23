import { createHash } from "node:crypto";
import type { Effect } from "@prologue/sdk";
import type { ReviewReference } from "@molis-ai/molis-work-contracts/services/agent-host";
import { REVIEW_DECISION_SCHEMA_VERSION, ReviewDecisionStore, reviewProposalVersion, type ReviewDecisionStorage } from "../review-decisions.js";
import { agentErrors } from "../errors.js";
import type { PrologueEffects } from "./prologue-effects.js";

const FIRST_COMMIT = 1; // A decision is written once, against an absent record.

/** SDK ledger revisions advance when answered; only original identity and frozen proposal participate. */
export function prologueReviewReference(owner: Omit<ReviewReference["owner"], "kind">, id: string, effect: Effect, scope?: unknown, pendingId = effect.pending?.ref.id): ReviewReference {
  if (!pendingId) throw agentErrors.review_unreadable("Missing approval pending ID", { key: "common.error.unavailable" });
  const { kind, subject, reviewRef, inputFingerprint, origin } = effect.proposal;
  let input = subject.what === "tool" ? subject.input : undefined;
  if (typeof input === "string") {
    try { input = JSON.parse(input); } catch { /* Non-JSON original tool input remains exact text. */ }
  }
  const fixedOwner = { kind: "agent-review" as const, project_id: owner.project_id, plugin_id: owner.plugin_id, install_id: owner.install_id };
  return { owner: fixedOwner, id, version: reviewProposalVersion({ owner: fixedOwner, id,
    effect_id: effect.ref.id, pending_id: pendingId,
    proposal: { kind, subject: subject.what === "tool" ? { ...subject, input } : subject, reviewRef, inputFingerprint, origin }, scope }) };
}

/** Separate from the SDK session index and Git recovery projections; no historical format is rewritten. */
export function createPrologueReviewDecisions(effects: PrologueEffects, appId: string): ReviewDecisionStore {
  const kind = `molis-review-decision-${createHash("sha256").update(appId).digest("hex").slice(0, 24)}`;
  const { storage } = effects.host;
  const createMany: NonNullable<ReviewDecisionStorage["createMany"]> = async (entries, control) => {
    const inputs = entries.map(({ id, value }) => ({ kind, id, expectedVersion: 0, metadata: { schema: REVIEW_DECISION_SCHEMA_VERSION },
      secureBody: new TextEncoder().encode(JSON.stringify(value)) }));
    try {
      await effects.call({ beforeEffect: control.beforeEffect, assert_current: control.assertCurrent }, async () => {
        if (!storage.commitGuarded) throw agentErrors.capability_unavailable("Decision storage requires guarded commits", { key: "common.error.invalid" });
        await storage.commitGuarded(inputs, control.assertCurrent);
      });
    } finally { for (const input of inputs) input.secureBody.fill(0); }
  };
  return new ReviewDecisionStore({
    withControl: (control, work) => effects.call({ beforeEffect: control.beforeEffect, assert_current: control.assertCurrent }, work),
    async read(id) {
      const record = await storage.get({ kind, id });
      if (!record) return undefined;
      if (record.tombstoned || record.version !== FIRST_COMMIT || record.metadata.schema !== REVIEW_DECISION_SCHEMA_VERSION) throw agentErrors.review_unreadable("Cannot read the stored approval decision", { key: "workbench.agent-review.owner-unreadable" });
      const bytes = await storage.readSecure({ kind, id });
      try { return JSON.parse(new TextDecoder().decode(bytes)); }
      finally { bytes.fill(0); }
    },
    create: (id, value, control) => createMany([{ id, value }], control),
    createMany,
  });
}
