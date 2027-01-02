import { isDeepStrictEqual } from "node:util";
import { ACCEPTANCE_PROVIDER_ID, acceptanceRequestId } from "@molis-ai/molis-work-contracts/modules/acceptance";
import type { ReviewTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ProjectTrustedDecision } from "@molis-ai/molis-work-contracts/services/project-approvals";
import type { DecisionVoucher } from "./store.js";

/** A carried requirement stands on its own delivery, even when the subject has since been delivered again. */
export function acceptanceRequirementTarget(projectId: string, requestId: string, id: string, version: number, standsOn: string | null): ReviewTarget {
  return {
    owner: { kind: "system", scope: "project", project_id: projectId, provider_id: ACCEPTANCE_PROVIDER_ID },
    subject: { kind: "acceptance_requirement", id: `${requestId}:${id}` },
    version: `r${version}@${standsOn ?? "none"}`,
  };
}

/** The approval journal and the acceptance journal arrive independently. Only the exact choice in the former backs the latter. */
export function projectDecisionVoucher(projectId: string, find: (id: string) => ProjectTrustedDecision | null): DecisionVoucher {
  return (id, subject, row, decision) => {
    const record = find(id);
    if (!record || record.decision_id !== id || decision.origin_ref !== id || record.actor_id !== decision.actor_id) return false;
    const requestId = acceptanceRequestId(subject);
    const target = acceptanceRequirementTarget(projectId, requestId, row.requirement_id, row.version, decision.version);
    const reviewed = record.review.target;
    if (!isDeepStrictEqual(reviewed.owner, target.owner) || reviewed.subject.kind !== "acceptance_subject" || reviewed.subject.id !== requestId) return false;
    if (!record.review.requirements.some(item => item.id === row.requirement_id && item.version === String(row.version)
      && item.disposition === decision.decision && isDeepStrictEqual(item.target, target))) return false;
    return !record.presentation || record.presentation.requirements.some(item => item.id === row.requirement_id
      && item.statement === row.statement && item.requires_person === row.requires_person);
  };
}
