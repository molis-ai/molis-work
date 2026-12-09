import { randomUUID } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { TEAM_ID_HEADER } from "@molis-ai/molis-work-contracts/platform/storage";
import type { PersonalAccountLease } from "./personal-auth.js";
import type { HostTextGeneration } from "./host-complete-text.js";
import { cloudServiceEndpoint } from "./cloud-service-endpoint.js";
import { liveObservation } from "./observation-live.js";

export function recordTeamInference(home: string, user: string, label: string, requestId: string, track: "byok" | "managed") {
  liveObservation(home)?.sink("agent").bind({kind:"background", entry:"agent", actor_id:user, project_id:null, call_id:requestId})
    .record({fact:"agent.inference", outcome:"succeeded", stage:"inference", work:{run_id:requestId}, detail:{initiator:user, label, track}});
}

export interface TeamAiAuthority {
  lease: PersonalAccountLease;
  teamId: string;
  assertCurrent(): void;
}

export async function teamAiRequest(authority: TeamAiAuthority, operation: "access" | "invoke" | "cancel",
  body: Record<string, unknown>, signal: AbortSignal) {
  const {lease, teamId} = authority;
  const endpoint = cloudServiceEndpoint();
  if (!endpoint) throw new ActionError("actions.unavailable", "团队 AI 服务未配置");
  authority.assertCurrent();
  const token = await lease.accessToken();
  authority.assertCurrent();
  const reply = await fetch(new URL("/v1/team/ai/" + operation, endpoint), {
    method: "POST", redirect: "error", signal: AbortSignal.any([lease.signal, signal]),
    headers: {Authorization: "Bearer " + token, [TEAM_ID_HEADER]: teamId, "Content-Type": "application/json"},
    body: JSON.stringify(body),
  });
  const data = await reply.json() as Record<string, unknown>;
  authority.assertCurrent();
  if (!reply.ok) throw new ActionError(reply.status === 403 ? "actions.forbidden" : "actions.unavailable",
    typeof data.error === "string" ? data.error : "团队 AI 调用失败");
  const actor = operation === "access" ? data.userId : data.actorUserId;
  if (actor !== lease.userId || data.teamId !== teamId || (operation !== "access" && data.requestId !== body.requestId)) {
    throw new ActionError("actions.forbidden", "团队 AI 回执与发起人不匹配");
  }
  return data;
}

// The selected account owns the binding. A retained team directory alone cannot start a call.
const owners = new Map<string, TeamAiAuthority>();
export function bindTeamAi(home: string, authority: TeamAiAuthority) {
  owners.set(home, authority);
  return () => { if (owners.get(home) === authority) owners.delete(home); };
}

export function managedTeamText(home: string): HostTextGeneration | undefined {
  const authority = owners.get(home);
  if (!authority) return undefined;
  return async (prompt, options = {}) => {
    if (options.images?.length || options.structured) throw new ActionError("actions.unavailable", "托管网关当前只接受文字请求");
    await options.beforeDispatch?.();
    const requestId = randomUUID();
    const signal = typeof options.timeoutMs === "number" ? AbortSignal.timeout(options.timeoutMs) : authority.lease.signal;
    const reply = await invokeManaged(authority, {requestId, prompt, ...(options.system ? {system: options.system} : {}),
      ...(typeof options.maxOutputTokens === "number" ? {maxOutputTokens: options.maxOutputTokens} : {})},
      AbortSignal.any([signal, options.signal ?? authority.lease.signal]));
    authority.assertCurrent();
    await options.beforeDispatch?.();
    const receipt = {run_ref: {kind: "run" as const, id: requestId, revision: 1}, state: "completed" as const,
      configuredModel: typeof reply.configuredModel === "string" ? reply.configuredModel : "managed",
      reportedModels: [], usage: [], actorUserId: authority.lease.userId, label: reply.label};
    recordTeamInference(home, authority.lease.userId, reply.label, requestId, "managed");
    options.onReceipt?.({...receipt, protocol: "team-managed", prompt_includes_cache: false});
    return {...receipt, value: reply.text, validateResult: authority.assertCurrent};
  };
}

export async function invokeManaged(authority: TeamAiAuthority, input: {prompt: string; requestId: string; system?: string; maxOutputTokens?: number}, signal: AbortSignal) {
  signal.throwIfAborted();
  const cancel = () => { void teamAiRequest(authority, "cancel", {requestId: input.requestId}, AbortSignal.timeout(15000)).catch(() => {}); };
  signal.addEventListener("abort", cancel, {once:true});
  try {
    const reply = await teamAiRequest(authority, "invoke", input, signal);
    if (typeof reply.text !== "string" || typeof reply.label !== "string") throw new ActionError("actions.unavailable", "团队 AI 回执无效");
    return {...reply, configuredModel: reply.configuredModel, text: reply.text, label: reply.label};
  } finally { signal.removeEventListener("abort", cancel); }
}
