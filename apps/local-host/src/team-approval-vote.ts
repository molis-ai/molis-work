import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { TEAM_ID_HEADER } from "@molis-ai/molis-work-contracts/platform/storage";
import { cloudServiceEndpoint } from "./cloud-service-endpoint.js";
import { requestTeamJson } from "./team-cloud-request.js";
import type { PersonalAccountLease } from "./personal-auth.js";

export interface TeamApprovalBallot {
  readonly projectId: string;
  readonly reviewId: string;
  readonly version: string;
  readonly choice: string;
}

/** Called only by the protected Workbench review door after resolving the original owner and option. */
export async function castTeamApproval(lease: PersonalAccountLease, teamId: string, ballot: TeamApprovalBallot,
  assertCurrent: () => void, signal?: AbortSignal): Promise<number> {
  const origin = cloudServiceEndpoint()?.endpoint;
  if (!origin) throw new ActionError("actions.unavailable", "Team approval service unavailable", { text_key: "common.error.unavailable" });
  // Signal-driven only (D8): no wall-clock kill on explicit human approval votes.
  const lifetime = signal ? AbortSignal.any([lease.signal, signal]) : lease.signal;
  const body = JSON.stringify(ballot);
  const response = await requestTeamJson(lease, lifetime, token => fetch(new URL("/v1/team/approvals/vote", origin), {
    method: "POST", redirect: "error", signal: lifetime,
    headers: { Authorization: "Bearer " + token, [TEAM_ID_HEADER]: teamId, "Content-Type": "application/json" },
    body,
  }), assertCurrent);
  const receipt = response.data;
  if (response.status === 409) throw new ActionError("actions.conflict", "Team or vote options changed", { text_key: "workbench.team-approval.error.changed" });
  if (response.status === 403 || response.status === 401) throw new ActionError("actions.forbidden", "Member lacks vote permission", { text_key: "workbench.team-approval.error.forbidden" });
  if (!response.ok || receipt?.userId !== lease.userId || typeof receipt.votes !== "number" || !Number.isSafeInteger(receipt.votes) || receipt.votes < 1)
    throw new ActionError("actions.unavailable", "Missing personal team approval receipt", { text_key: "workbench.team-approval.error.receipt-missing" });
  return receipt.votes;
}
