import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { TEAM_ID_HEADER } from "@molis-ai/molis-work-contracts/platform/storage";
import { cloudServiceEndpoint } from "./cloud-service-endpoint.js";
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
  if (!origin) throw new ActionError("actions.unavailable", "团队审批服务暂不可用");
  const token = await lease.accessToken();
  assertCurrent();
  lease.assertCurrent();
  const response = await fetch(new URL("/v1/team/approvals/vote", origin), {
    method: "POST", redirect: "error", signal: AbortSignal.any([lease.signal, ...(signal ? [signal] : []), AbortSignal.timeout(15000)]),
    headers: { Authorization: "Bearer " + token, [TEAM_ID_HEADER]: teamId, "Content-Type": "application/json" },
    body: JSON.stringify(ballot),
  });
  const receipt = await response.json() as { userId?: string; votes?: number };
  assertCurrent();
  lease.assertCurrent();
  if (response.status === 409) throw new ActionError("actions.conflict", "当前团队或选项已变化");
  if (response.status === 403 || response.status === 401) throw new ActionError("actions.forbidden", "当前成员没有团队投票权限");
  if (!response.ok || receipt.userId !== lease.userId || !Number.isSafeInteger(receipt.votes) || receipt.votes! < 1)
    throw new ActionError("actions.unavailable", "未取得本人的团队审批回执");
  return receipt.votes!;
}
