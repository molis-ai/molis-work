import { randomUUID } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { TEAM_ID_HEADER } from "@molis-ai/molis-work-contracts/platform/storage";
import type { PersonalAccountLease } from "./personal-auth.js";
import type { HostTextGeneration } from "./host-complete-text.js";
import { cloudServiceEndpoint } from "./cloud-service-endpoint.js";
import { liveObservation } from "./observation-live.js";
import { requestTeamJson } from "./team-cloud-request.js";

export function recordTeamInference(home: string, user: string, label: string, requestId: string, track: "byok" | "managed") {
  liveObservation(home)?.sink("agent").bind({kind:"background", entry:"agent", actor_id:user, project_id:null, call_id:requestId})
    .record({fact:"agent.inference", outcome:"succeeded", stage:"inference", work:{run_id:requestId}, detail:{initiator:user, label, track}});
}

export interface TeamAiAuthority {
  lease: PersonalAccountLease;
  teamId: string;
  assertCurrent(): void;
}

function teamAiEndpoint(operation: "access" | "invoke") {
  const endpoint = cloudServiceEndpoint()?.endpoint;
  if (!endpoint) throw new ActionError("actions.unavailable", "团队 AI 服务未配置");
  return new URL("/v1/team/ai/" + operation, endpoint);
}

function postTeamAi(endpoint: URL, token: string, teamId: string, body: string, signal: AbortSignal) {
  return fetch(endpoint, {
    method: "POST", redirect: "error", signal,
    headers: {Authorization: "Bearer " + token, [TEAM_ID_HEADER]: teamId, "Content-Type": "application/json"},
    body,
  });
}

async function teamAiRequest(authority: TeamAiAuthority, endpoint: URL, body: Record<string, unknown>,
  signal: AbortSignal, onDispatch?: () => void) {
  const {lease, teamId} = authority;
  const requestId = body.requestId;
  const payload = JSON.stringify(body);
  const reply = await requestTeamJson(lease, signal, token => {
    onDispatch?.();
    return postTeamAi(endpoint, token, teamId, payload, signal);
  }, authority.assertCurrent);
  const data = reply.data;
  if (!reply.ok || !data) throw new ActionError(reply.status === 403 ? "actions.forbidden" : "actions.unavailable",
    typeof data?.error === "string" ? data.error : "团队 AI 调用失败");
  const actor = requestId === undefined ? data.userId : data.actorUserId;
  if (actor !== lease.userId || data.teamId !== teamId || (requestId !== undefined && data.requestId !== requestId)) {
    throw new ActionError("actions.forbidden", "团队 AI 回执与发起人不匹配");
  }
  return data;
}

export function readTeamAiAccess(authority: TeamAiAuthority, signal: AbortSignal) {
  return teamAiRequest(authority, teamAiEndpoint("access"), {}, AbortSignal.any([authority.lease.signal, signal]));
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
  const {lease, teamId} = authority;
  const invokeSignal = AbortSignal.any([lease.signal, signal]);
  invokeSignal.throwIfAborted();
  const endpoint = teamAiEndpoint("invoke");
  const requestId = input.requestId;
  let dispatched = false;
  const cancel = () => {
    if (!dispatched) return;
    // The page can go away while the same account is still active. Only the
    // cancellation for this dispatched request survives the page's authority.
    const cancelSignal = AbortSignal.any([lease.signal, AbortSignal.timeout(15_000)]);
    const payload = JSON.stringify({requestId});
    void requestTeamJson(lease, cancelSignal, token =>
      postTeamAi(new URL("cancel", endpoint), token, teamId, payload, cancelSignal),
    ).catch(() => {});
  };
  invokeSignal.addEventListener("abort", cancel, {once:true});
  try {
    const reply = await teamAiRequest(authority, endpoint, input, invokeSignal, () => { dispatched = true; });
    if (typeof reply.text !== "string" || typeof reply.label !== "string") throw new ActionError("actions.unavailable", "团队 AI 回执无效");
    return {...reply, configuredModel: reply.configuredModel, text: reply.text, label: reply.label};
  } finally { invokeSignal.removeEventListener("abort", cancel); }
}
