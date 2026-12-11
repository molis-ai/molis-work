import { realpathSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { readStorageSpace } from "@molis-ai/molis-work-storage";
import { instructed } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { resolveModelPrompt } from "./agent-definitions/instructions.js";
import { TEAM_AI_REPLY } from "./agent-definitions/system-prompts.js";
import { configuredModelChoices } from "./configured-models.js";
import { hostTextGeneration, textModelRequired } from "./host-complete-text.js";
import { resolvePrologueInference } from "./prologue-inference-host.js";
import { accountSpace, accountReplicaHome } from "./team-spaces.js";
import { invokeManaged, readTeamAiAccess, recordTeamInference, type TeamAiAuthority } from "./team-ai.js";
import { readLocalWebBody, requestAbortSignal, sendLocalWebJson } from "./web-http.js";

export function teamAiInput(body: Record<string, unknown>) {
  if (Object.keys(body).some(key => !["track", "requestId", "prompt"].includes(key))
    || (body.track !== "managed" && body.track !== "byok") || typeof body.prompt !== "string" || !body.prompt.trim()
    || typeof body.requestId !== "string" || !/^[a-z\d_-]{1,128}$/i.test(body.requestId)) {
    throw new ActionError("actions.input_invalid", "团队 AI 请求无效");
  }
  return {track: body.track, requestId: body.requestId, prompt: body.prompt} as const;
}

// Resolve from the installation's live Auth lease. No input may name an account, Home, credential or tool.
export function memberModelHome(installation: string, authority: TeamAiAuthority) {
  authority.assertCurrent();
  const personal = accountSpace(authority.lease);
  const directory = accountReplicaHome(realpathSync(installation), authority.lease, personal);
  if (realpathSync(directory) !== directory || readStorageSpace(directory)?.spaceId !== personal.spaceId) {
    throw new ActionError("actions.forbidden", "无法验证发起人的本机模型目录");
  }
  return directory;
}

export async function handleTeamAiHttp(req: IncomingMessage, res: ServerResponse, authority: TeamAiAuthority,
  installation: string, teamHome: string, pageSignal: AbortSignal) {
  if (req.method !== "POST") { sendLocalWebJson(res, 405, {error:"METHOD_NOT_ALLOWED"}); return; }
  const connection = requestAbortSignal(req, res);
  const signal = AbortSignal.any([authority.lease.signal, pageSignal, connection.signal]);
  try {
    sendLocalWebJson(res, 200, await runTeamAi(await readLocalWebBody(req), authority, installation, teamHome, signal));
  } finally { connection.dispose(); }
}

export async function runTeamAi(input: Record<string, unknown>, authority: TeamAiAuthority, installation: string, teamHome: string, signal: AbortSignal) {
  const {track, requestId, prompt} = teamAiInput(input);
  if (track === "managed") {
    const result = await invokeManaged(authority, {requestId, prompt}, signal);
    recordTeamInference(teamHome, authority.lease.userId, result.label, requestId, track);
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
  const generate = hostTextGeneration({homeDirectory: directory, selection: choice,
    resolveInference: () => resolvePrologueInference(teamHome)});
  if (!generate) throw textModelRequired();
  let recordUse: (() => void) | undefined;
  const request = resolveModelPrompt(teamHome, instructed(TEAM_AI_REPLY, prompt), TEAM_AI_REPLY.prompt_id,
    { onDispatch: record => { recordUse = record; } });
  const answer = await generate(request, { signal, beforeDispatch: async () => { await check(); recordUse?.(); }, timeoutMs: "until-cancelled" });
  await check();
  answer.validateResult();
  const label = `AI（${identity.displayName ?? authority.lease.userId}发起）`;
  recordTeamInference(teamHome, authority.lease.userId, label, requestId, track);
  return {requestId, text:answer.value, actorUserId: authority.lease.userId, teamId: authority.teamId, label};
}
