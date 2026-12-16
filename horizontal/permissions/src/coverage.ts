import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ReviewDecisionReference, ReviewEvidence, ReviewRequirement, ReviewRequest, ReviewTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ProjectReviewCoverage, ProjectTrustedDecision, ReviewPresentation } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { canonicalJsonText, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { PLATFORM_TEXT_OWNER, storedTextRefOf, tryOwnedTextRef, type TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";

const invalid = () => new ActionError("actions.input_invalid", "Review evidence or requirements do not match the target revision", { text_key: "common.error.invalid" });
const key = (value: unknown): value is string => typeof value === "string" && value.length <= 2800 && value.trim().length > 0;
const same = (a: unknown, b: unknown) => canonicalJsonText(a) === canonicalJsonText(b);
type Owner = Extract<ReviewTarget["owner"], { scope: "project" }>;
type ReadDecision = (id: string) => ProjectTrustedDecision | null;

function reviewTarget(value: unknown, owner: Owner): ReviewTarget {
  if (!isRecord(value) || !key(value.version) || !isRecord(value.subject) || !key(value.subject.kind) || !key(value.subject.id)
    || !same(value.owner, owner)) throw invalid();
  return { subject: { kind: value.subject.kind, id: value.subject.id }, version: value.version, owner };
}

function reference(value: unknown, projectId: string): ReviewDecisionReference {
  if (!isRecord(value) || !key(value.decision_id) || !isRecord(value.reference) || !key(value.reference.id) || !key(value.reference.version)
    || !isRecord(value.reference.owner)) throw invalid();
  const { owner, id, version } = value.reference;
  if (owner.project_id !== projectId) throw invalid();
  if (owner.kind === "trusted-decision" && owner.scope === "project" && key(owner.provider_id) && !("plugin_id" in owner)) return {
    decision_id: value.decision_id,
    reference: { owner: { kind: "trusted-decision", scope: "project", project_id: projectId, provider_id: owner.provider_id }, id, version },
  };
  if (!key(owner.plugin_id) || !key(owner.install_id)) throw invalid();
  const base = { project_id: projectId, plugin_id: owner.plugin_id, install_id: owner.install_id };
  if (owner.kind === "trusted-decision" && owner.scope === "project" && key(owner.installation_generation)) return {
    decision_id: value.decision_id, reference: { owner: { ...base, kind: "trusted-decision", scope: "project",
      installation_generation: owner.installation_generation }, id, version },
  };
  if (owner.kind !== "agent-review") throw invalid();
  return { decision_id: value.decision_id, reference: { owner: { ...base, kind: owner.kind }, id, version } };
}

function commandReceipts(values: unknown): readonly { readonly run_id: string; readonly call_id: string }[] {
  if (!Array.isArray(values) || values.length === 0) throw invalid();
  return values.map((entry: unknown) => {
    if (!isRecord(entry) || !key(entry.run_id) || !key(entry.call_id)) throw invalid();
    return { run_id: entry.run_id, call_id: entry.call_id };
  });
}

function reviewEvidence(values: unknown, owner: Owner): ReviewEvidence[] {
  if (!Array.isArray(values) || values.length > 32) throw invalid();
  return values.map((value: unknown) => {
    if (!isRecord(value)) throw invalid();
    const target = reviewTarget(value.target, owner);
    if (value.kind === "check") {
      if (!key(value.reported_by)
        || typeof value.method !== "string" || !value.method.trim()
        || (value.verdict !== "supports" && value.verdict !== "contradicts")
        || (value.gap !== null && !key(value.gap))) throw invalid();
      const receipts = value.command_receipts === undefined ? undefined : commandReceipts(value.command_receipts);
      return {
        kind: "check",
        target,
        reported_by: value.reported_by,
        method: value.method,
        verdict: value.verdict,
        gap: value.gap,
        ...(receipts ? { command_receipts: receipts } : {}),
      };
    }
    if (value.kind !== "person_decision") throw invalid();
    return { kind: "person_decision", target, decision: reference(value.decision, owner.project_id) };
  });
}

function requirement(value: unknown, owner: Owner) {
  if (!isRecord(value) || !key(value.id) || !key(value.version)) throw invalid();
  return { id: value.id, version: value.version, target: reviewTarget(value.target, owner), evidence: reviewEvidence(value.evidence, owner) };
}

function readRequirements(values: unknown, owner: Owner, read?: ReadDecision, actorId?: string): ReviewRequirement[] {
  if (!Array.isArray(values) || values.length > 100) throw invalid();
  const requirements = values.map((value: unknown) => {
    if (!isRecord(value) || typeof value.statement !== "string" || !value.statement.trim() || value.statement.length > 2000
      || typeof value.requires_person !== "boolean") throw invalid();
    const row = requirement(value, owner);
    for (const evidence of row.evidence) if (read && evidence.kind === "person_decision") {
      const original = read(evidence.decision.decision_id);
      if (!original || (actorId !== undefined && original.actor_id !== actorId) || !same(original.reference, evidence.decision.reference) || !original.review.requirements.some(accepted =>
        accepted.disposition === "accepted" && accepted.id === row.id && accepted.version === row.version
        && same(accepted.target, row.target) && (same(accepted.target, evidence.target) ||
          accepted.evidence.some(prior => same(prior.target, evidence.target))))) throw invalid();
    }
    return { ...row, statement: value.statement, requires_person: value.requires_person };
  });
  if (new Set(requirements.map(row => row.id)).size !== requirements.length) throw invalid();
  return requirements;
}

export function assertProjectReviewCoverage(value: unknown, owner: ProjectTrustedDecision["reference"]["owner"]): ProjectReviewCoverage {
  if (!isRecord(value) || !Array.isArray(value.requirements) || value.requirements.length > 100) throw invalid();
  if (!isRecord(value.target) || !isRecord(value.target.owner) || !key(value.target.owner.provider_id)) throw invalid();
  const targetOwner: Owner = "plugin_id" in owner
    ? { ...owner, kind: "plugin", provider_id: value.target.owner.provider_id }
    : { kind: "system", scope: "project", project_id: owner.project_id, provider_id: owner.provider_id };
  const target = reviewTarget(value.target, targetOwner);
  const requirements = value.requirements.map((row: unknown) => {
    if (!isRecord(row) || (row.disposition !== "accepted" && row.disposition !== "returned")) throw invalid();
    return { ...requirement(row, targetOwner), disposition: row.disposition } as const;
  });
  const coverage = { target, requirements };
  if (new Set(requirements.map(row => row.id)).size !== requirements.length || !same(value, coverage)) throw invalid();
  return coverage;
}

export function reviewRequirementCoverage(requirements: readonly ReviewRequirement[], choice: ReviewRequest["choices"][number]): ProjectReviewCoverage["requirements"] {
  return requirements.flatMap(({ id, version, target, evidence }) => {
    const disposition = choice.accepts.includes(id) ? "accepted" : choice.returns.includes(id) ? "returned" : undefined;
    return disposition ? [{ id, version, target, evidence, disposition }] : [];
  });
}

/**
 * A choice's words. A fresh one is bound to the review's owner (`words`, its `TextOwner` from the Host); a stored one was bound then, and is held to
 * the same owner: its own words, or a shared `common.*` one.
 */
function choiceText(value: unknown, owner: Owner, words: TextOwner | null): OwnedTextRef | null {
  return words !== null ? tryOwnedTextRef(value, words) : storedTextRefOf(value, owner.kind === "plugin" ? owner.plugin_id : PLATFORM_TEXT_OWNER);
}

function reviewChoice(value: unknown, owner: Owner, words: TextOwner | null): ReviewRequest["choices"][number] {
  if (!isRecord(value) || !key(value.id) || value.id.length > 240 || !isRecord(value.availability)
    || typeof value.availability.available !== "boolean" || !Array.isArray(value.accepts) || !value.accepts.every(key)
    || !Array.isArray(value.returns) || !value.returns.every(key)) throw invalid();
  const label = choiceText(value.label, owner, words);
  if (!label) throw invalid();
  const base = { id: value.id, label, accepts: value.accepts, returns: value.returns };
  const { available, code, reason } = value.availability;
  if (available) return { ...base, availability: { available: true } };
  const detail = choiceText(reason, owner, words);
  if (!detail || !key(code)) throw invalid();
  return { ...base, availability: { available: false, code, reason: detail } };
}

/**
 * A project command may describe only facts read by its registered review query. `fresh` is a review just read from its owner: its choices'
 * words are bound to `fresh.words`. Without it the value is a stored one, already bound.
 */
export function projectReviewPresentation(value: unknown, owner: Owner, fresh?: { readonly read: ReadDecision; readonly actorId?: string; readonly words: TextOwner }): ReviewPresentation {
  const read = fresh?.read, actorId = fresh?.actorId;
  if (!isRecord(value) || typeof value.summary !== "string" || !value.summary.trim() || value.summary.length > 20_000
    || !Array.isArray(value.choices) || !value.choices.length || value.choices.length > 30
    || !isRecord(value.approver) || value.approver.kind !== "person" || value.approver.actor_id !== undefined && !key(value.approver.actor_id)
    || value.expires_at !== null && (typeof value.expires_at !== "string" || !Number.isFinite(Date.parse(value.expires_at)))) throw invalid();
  const requirements = readRequirements(value.requirements, owner, read, actorId);
  const ids = new Set(requirements.map(row => row.id));
  const choices = value.choices.map(row => reviewChoice(row, owner, fresh?.words ?? null));
  if (new Set(choices.map(row => row.id)).size !== choices.length || choices.some(({ accepts, returns }) => {
    const selected = [...accepts, ...returns];
    return new Set(selected).size !== selected.length || selected.some(id => !ids.has(id));
  })) throw invalid();
  return { summary: value.summary, requirements, approver: { kind: "person",
    ...(typeof value.approver.actor_id === "string" ? { actor_id: value.approver.actor_id } : {}) }, choices, expires_at: value.expires_at };
}

export function assertFrozenProjectReview(value: unknown, coverage: ProjectReviewCoverage, choiceId: string, actorId: string) {
  if (value === undefined) return;
  const { owner } = coverage.target;
  if ((owner.kind !== "plugin" && owner.kind !== "system") || owner.scope !== "project" || (canonicalJsonText(value)?.length ?? 100_001) > 100_000) throw invalid();
  const presentation = projectReviewPresentation(value, owner);
  const choice = presentation.choices.find(item => item.id === choiceId);
  if (!same(value, presentation) || !choice?.availability.available || (presentation.approver.actor_id && presentation.approver.actor_id !== actorId)
    || !same(coverage.requirements, reviewRequirementCoverage(presentation.requirements, choice))) throw invalid();
}
