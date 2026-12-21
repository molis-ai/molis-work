import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { TEAM_ID_HEADER } from "@molis-ai/molis-work-contracts/platform/storage";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PrologueInferenceError, type PrologueAttemptReceipt, type PrologueUsageReceipt } from "@molis-ai/molis-work-service-agent-host";
import { readStorageSpace } from "@molis-ai/molis-work-storage";
import { preparePrompt, promptRequest } from "./agent-definitions/instructions.js";
import { TEAM_AI_REPLY } from "./agent-definitions/system-prompts.js";
import { cloudServiceEndpoint } from "./cloud-im-client.js";
import { configuredModelChoices } from "./configured-models.js";
import { hostTextGeneration, isModelCallFailureCode, textModelRequired, type HostTextGeneration, type HostTextReceipt } from "./host-complete-text.js";
import { hostLog } from "./host-log.js";
import { hostTextOrigin, observeHostTextUsage, promptIdFromKey } from "./host-complete-text.js";
import { liveObservation } from "./observation-live.js";
import type { PersonalAccountLease } from "./personal-auth.js";
import { resolvePrologueInference } from "./prologue-inference-host.js";
import { accountReplicaHome, accountSpace, requestTeamJson } from "./team-spaces.js";
import { readWorkbenchText } from "./ui-error-words.js";
import { readLocalWebBody, requestAbortSignal, sendLocalWebJson, sendMethodNotAllowed } from "./web-http.js";

export function recordTeamInference(home: string, user: string, label: string, requestId: string, track: "byok" | "managed") {
  liveObservation(home)?.sink("agent").bind({ kind: "background", entry: "agent", actor_id: user, project_id: null, call_id: requestId })
    .record({ fact: "agent.inference", outcome: "succeeded", stage: "inference", work: { run_id: requestId }, detail: { initiator: user, label, track } });
}

export interface TeamAiAuthority {
  lease: PersonalAccountLease;
  teamId: string;
  assertCurrent(): void;
}

function teamAiEndpoint(operation: "access" | "invoke") {
  const endpoint = cloudServiceEndpoint()?.endpoint;
  if (!endpoint) throw new ActionError("actions.unavailable", "Team AI endpoint not configured", { text_key: "common.error.unavailable" });
  return new URL("/v1/team/ai/" + operation, endpoint);
}

function postTeamAi(endpoint: URL, token: string, teamId: string, body: string, signal: AbortSignal) {
  return fetch(endpoint, {
    method: "POST", redirect: "error", signal,
    headers: { Authorization: "Bearer " + token, [TEAM_ID_HEADER]: teamId, "Content-Type": "application/json" },
    body,
  });
}

async function teamAiRequest(authority: TeamAiAuthority, endpoint: URL, body: Record<string, unknown>,
  signal: AbortSignal, onDispatch?: () => void) {
  const { lease, teamId } = authority;
  const requestId = body.requestId;
  const payload = JSON.stringify(body);
  const reply = await requestTeamJson(lease, signal, token => {
    onDispatch?.();
    return postTeamAi(endpoint, token, teamId, payload, signal);
  }, authority.assertCurrent);
  const data = reply.data;
  if (!reply.ok || !data) {
    throw new ActionError(reply.status === 403 ? "actions.forbidden" : "actions.unavailable",
      "Team AI request failed", { text_key: reply.status === 403 ? "common.error.forbidden" : "common.error.unavailable" });
  }
  const actor = requestId === undefined ? data.userId : data.actorUserId;
  if (actor !== lease.userId || data.teamId !== teamId || (requestId !== undefined && data.requestId !== requestId)) {
    throw new ActionError("actions.forbidden", "Team AI response actor mismatch", { text_key: "common.error.forbidden" });
  }
  return data;
}

export function readTeamAiAccess(authority: TeamAiAuthority, signal: AbortSignal) {
  return teamAiRequest(authority, teamAiEndpoint("access"), {}, AbortSignal.any([authority.lease.signal, signal]));
}

// Auth selects the account's model directory. No application request names a Home or credential.
export function memberModelHome(installation: string, authority: TeamAiAuthority) {
  authority.assertCurrent();
  const personal = accountSpace(authority.lease);
  const directory = accountReplicaHome(realpathSync(installation), authority.lease, personal);
  if (realpathSync(directory) !== directory || readStorageSpace(directory)?.spaceId !== personal.spaceId) {
    throw new ActionError("actions.forbidden", "Cannot verify member model directory", { text_key: "common.error.forbidden" });
  }
  return directory;
}

// The selected account owns the binding. A retained team directory alone cannot start a call.
const owners = new Map<string, { installation: string; authority: TeamAiAuthority }>();
export function bindTeamAi(home: string, installation: string, authority: TeamAiAuthority) {
  const owner = { installation, authority };
  owners.set(home, owner);
  return () => { if (owners.get(home) === owner) owners.delete(home); };
}

/** Plugin Runtime supplies the page/action authority separately through `beforeDispatch` and its signal. */
export function teamPluginModelHome(home: string) {
  const space = readStorageSpace(home);
  if (space?.kind !== "team") return undefined;
  const binding = owners.get(home);
  if (!binding || binding.authority.teamId !== space.teamId) throw new ActionError("actions.forbidden", "Cannot verify team model authority", { text_key: "common.error.forbidden" });
  const { lease, teamId } = binding.authority;
  const authority = {
    lease, teamId,
    assertCurrent() {
      lease.assertCurrent();
      if (owners.get(home) !== binding) throw new ActionError("actions.forbidden", "Team model binding expired", { text_key: "common.error.forbidden" });
    },
  };
  return { directory: memberModelHome(binding.installation, authority), authority };
}

const UNKNOWN_TOKEN_COUNT = { source: "unknown", tokens: undefined } as const;
const UNKNOWN_MANAGED_USAGE: PrologueUsageReceipt = {
  input: UNKNOWN_TOKEN_COUNT,
  output: UNKNOWN_TOKEN_COUNT,
  cacheRead: UNKNOWN_TOKEN_COUNT,
  cacheWrite: UNKNOWN_TOKEN_COUNT,
  cost: { source: "unknown", amount: undefined, currency: undefined },
};

/** One completed Team Managed AI receipt with a real attempt entry and unknown usage fields kept `unknown` (never `0`). */
export function managedTeamReceipt(requestId: string, configuredModel: string): HostTextReceipt {
  const run_ref = { kind: "run" as const, id: requestId, revision: 1 };
  const model = configuredModel.trim() || "managed";
  const attempt: PrologueAttemptReceipt = {
    run_ref,
    callId: requestId,
    sequence: 1,
    kind: "first",
    protocol: "team-managed",
    model,
    outcome: "completed",
    target: "primary",
    usage: UNKNOWN_MANAGED_USAGE,
  };
  return {
    run_ref,
    state: "completed",
    configuredModel: model,
    reportedModels: [],
    usage: [UNKNOWN_MANAGED_USAGE],
    attempts: [attempt],
    protocol: "team-managed",
    prompt_includes_cache: false,
  };
}

export function managedTeamText(home: string): HostTextGeneration | undefined {
  const authority = owners.get(home)?.authority;
  if (!authority) return undefined;
  return async (prompt, options = {}) => {
    if (options.images?.length || options.structured) throw new ActionError("actions.unavailable", "Managed team AI accepts only plain text", { text_key: "workbench.team-ai.error.text-only" });
    await options.beforeDispatch?.();
    const requestId = randomUUID();
    const signal = typeof options.timeoutMs === "number" ? AbortSignal.timeout(options.timeoutMs) : authority.lease.signal;
    const reply = await invokeManaged(authority, {
      requestId, prompt, ...(options.system ? { system: options.system } : {}),
      ...(typeof options.maxOutputTokens === "number" ? { maxOutputTokens: options.maxOutputTokens } : {}),
    }, AbortSignal.any([signal, options.signal ?? authority.lease.signal]));
    authority.assertCurrent();
    await options.beforeDispatch?.();
    const fullReceipt = managedTeamReceipt(requestId, typeof reply.configuredModel === "string" ? reply.configuredModel : "managed");
    const receipt = {
      run_ref: fullReceipt.run_ref, state: "completed" as const,
      configuredModel: fullReceipt.configuredModel,
      reportedModels: fullReceipt.reportedModels, usage: fullReceipt.usage, attempts: fullReceipt.attempts,
      actorUserId: authority.lease.userId, label: reply.label,
    };
    recordTeamInference(home, authority.lease.userId, reply.label, requestId, "managed");
    if (options.onReceipt) {
      options.onReceipt(fullReceipt);
    } else {
      observeHostTextUsage(
        home,
        hostTextOrigin({ actor_id: authority.lease.userId, project_id: null, call_id: requestId }),
        options.prepared ? promptIdFromKey(options.prepared.use.key) : "team-ai.managed",
      )?.(fullReceipt);
    }
    return { ...receipt, value: reply.text, validateResult: authority.assertCurrent };
  };
}

export async function invokeManaged(authority: TeamAiAuthority, input: { prompt: string; requestId: string; system?: string; maxOutputTokens?: number }, signal: AbortSignal) {
  const { lease, teamId } = authority;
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
    const payload = JSON.stringify({ requestId });
    void requestTeamJson(lease, cancelSignal, token =>
      postTeamAi(new URL("cancel", endpoint), token, teamId, payload, cancelSignal),
    ).catch(() => {});
  };
  invokeSignal.addEventListener("abort", cancel, { once: true });
  try {
    const reply = await teamAiRequest(authority, endpoint, input, invokeSignal, () => { dispatched = true; });
    if (typeof reply.text !== "string" || typeof reply.label !== "string") throw new ActionError("actions.unavailable", "Invalid team AI response", { text_key: "common.error.unavailable" });
    return { ...reply, configuredModel: reply.configuredModel, text: reply.text, label: reply.label };
  } finally { invokeSignal.removeEventListener("abort", cancel); }
}

export function teamAiInput(body: Record<string, unknown>) {
  if (Object.keys(body).some(key => !["track", "requestId", "prompt"].includes(key))
    || (body.track !== "managed" && body.track !== "byok") || typeof body.prompt !== "string" || !body.prompt.trim()
    || typeof body.requestId !== "string" || !/^[a-z\d_-]{1,128}$/i.test(body.requestId)) {
    throw new ActionError("actions.input_invalid", "Invalid team AI request", { text_key: "common.error.invalid" });
  }
  return { track: body.track, requestId: body.requestId, prompt: body.prompt } as const;
}

// The page, connection or account can close after a cloud check, before its caller resumes.
function assertRecipient(authority: TeamAiAuthority, signal: AbortSignal) {
  authority.lease.assertCurrent();
  authority.assertCurrent();
  signal.throwIfAborted();
}

export async function handleTeamAiHttp(req: IncomingMessage, res: ServerResponse, authority: TeamAiAuthority,
  installation: string, teamHome: string, pageSignal: AbortSignal) {
  if (req.method !== "POST") { sendMethodNotAllowed(res, ["POST"]); return; }
  const connection = requestAbortSignal(req, res);
  const signal = AbortSignal.any([authority.lease.signal, pageSignal, connection.signal]);
  try {
    const reply = await runTeamAi(await readLocalWebBody(req), authority, installation, teamHome, signal);
    assertRecipient(authority, signal);
    sendLocalWebJson(res, 200, reply);
  } finally { connection.dispose(); }
}

export async function runTeamAi(input: Record<string, unknown>, authority: TeamAiAuthority, installation: string, teamHome: string, signal: AbortSignal) {
  const { track, requestId, prompt } = teamAiInput(input);
  if (track === "managed") {
    const result = await invokeManaged(authority, { requestId, prompt }, signal);
    assertRecipient(authority, signal);
    recordTeamInference(teamHome, authority.lease.userId, result.label, requestId, track);
    const receipt = managedTeamReceipt(requestId, typeof result.configuredModel === "string" ? result.configuredModel : "managed");
    observeHostTextUsage(teamHome, hostTextOrigin({ actor_id: authority.lease.userId, project_id: null, call_id: requestId }), TEAM_AI_REPLY.prompt_id)?.(receipt);
    return result;
  }
  const check = async () => {
    signal.throwIfAborted();
    return readTeamAiAccess(authority, signal);
  };
  const identity = await check();
  const directory = memberModelHome(installation, authority);
  // An explicit stored selection prevents fallback to process-wide development credentials.
  const choice = configuredModelChoices(directory)[0];
  if (!choice) throw textModelRequired();
  const generate = hostTextGeneration({ homeDirectory: directory, selection: choice, resolveInference: () => resolvePrologueInference(teamHome) });
  if (!generate) throw textModelRequired();
  const sent = preparePrompt(teamHome, { ...TEAM_AI_REPLY, data: prompt });
  const accept = sent.holdForRecipient();
  const receipts: HostTextReceipt[] = [];
  let recorded = false;
  let settled = false;
  const recordTeamUsage = () => {
    assertRecipient(authority, signal);
    if (recorded || !receipts.length) return;
    recorded = true;
    try {
      const observe = observeHostTextUsage(teamHome, hostTextOrigin({ actor_id: authority.lease.userId, project_id: null, call_id: requestId }), TEAM_AI_REPLY.prompt_id);
      for (const receipt of receipts) observe?.(receipt);
    } catch {
      hostLog.warn("observation", "host_text_receipt_unrecorded");
    }
  };
  let answer;
  try {
    answer = await generate(sent.user, promptRequest(sent, {
      signal,
      beforeDispatch: async () => { await check(); },
      timeoutMs: "until-cancelled",
      onReceipt: receipt => { if (!settled) receipts.push(receipt); },
    }));
  } catch (error) {
    settled = true;
    // A failed provider call or post-dispatch model config change still incurred billable usage.
    // Recheck team membership and recipient authority before writing usage to the team Home (104-1a, C-09).
    if (receipts.length && (error instanceof PrologueInferenceError || (error instanceof ActionError && (
      isModelCallFailureCode(error.code) || error.code === "actions.configuration_changed"
      || error.code === "actions.service_unavailable" || error.code === "actions.timeout"
    )))) {
      signal.throwIfAborted();
      await check();
      recordTeamUsage();
    }
    throw error;
  } finally {
    settled = true;
  }
  await check();
  recordTeamUsage();
  answer.validateResult();
  const actor = typeof identity.displayName === "string" && identity.displayName ? identity.displayName : authority.lease.userId;
  const label = readWorkbenchText("workbench.team-ai.initiator-label", undefined, textArgs({ actor }));
  // Team use waits until the member still has access to the answer.
  accept();
  recordTeamInference(teamHome, authority.lease.userId, label, requestId, track);
  return { requestId, text: answer.value, actorUserId: authority.lease.userId, teamId: authority.teamId, label };
}
