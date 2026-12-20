import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { preparePrompt, promptRequest } from "./agent-definitions/instructions.js";
import { TEAM_AI_REPLY } from "./agent-definitions/system-prompts.js";
import { configuredModelChoices } from "./configured-models.js";
import { hostTextGeneration, textModelRequired, type HostTextReceipt } from "./host-complete-text.js";
import { hostTextOrigin, observeHostTextUsage } from "./host-text-observation.js";
import { resolvePrologueInference } from "./prologue-inference-host.js";
import { invokeManaged, managedTeamReceipt, memberModelHome, readTeamAiAccess, recordTeamInference, type TeamAiAuthority } from "./team-ai.js";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "./ui-error-words.js";
import { readLocalWebBody, requestAbortSignal, sendLocalWebJson, sendMethodNotAllowed } from "./web-http.js";

export function teamAiInput(body: Record<string, unknown>) {
  if (Object.keys(body).some(key => !["track", "requestId", "prompt"].includes(key))
    || (body.track !== "managed" && body.track !== "byok") || typeof body.prompt !== "string" || !body.prompt.trim()
    || typeof body.requestId !== "string" || !/^[a-z\d_-]{1,128}$/i.test(body.requestId)) {
    throw new ActionError("actions.input_invalid", "Invalid team AI request", { text_key: "common.error.invalid" });
  }
  return {track: body.track, requestId: body.requestId, prompt: body.prompt} as const;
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
  const {track, requestId, prompt} = teamAiInput(input);
  if (track === "managed") {
    const result = await invokeManaged(authority, {requestId, prompt}, signal);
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
  const generate = hostTextGeneration({homeDirectory: directory, selection: choice,
    resolveInference: () => resolvePrologueInference(teamHome)});
  if (!generate) throw textModelRequired();
  const sent = preparePrompt(teamHome, { ...TEAM_AI_REPLY, data: prompt });
  const accept = sent.holdForRecipient();
  const receipts: HostTextReceipt[] = [];
  const answer = await generate(sent.user, promptRequest(sent, { signal,
    beforeDispatch: async () => { await check(); }, timeoutMs: "until-cancelled",
    onReceipt: receipt => { receipts.push(receipt); } }));
  await check();
  assertRecipient(authority, signal);
  answer.validateResult();
  const actor = typeof identity.displayName === "string" && identity.displayName ? identity.displayName : authority.lease.userId;
  const label = readWorkbenchText("workbench.team-ai.initiator-label", undefined, textArgs({ actor }));
  // Team use waits until the member still has access to the answer.
  accept();
  recordTeamInference(teamHome, authority.lease.userId, label, requestId, track);
  const observe = observeHostTextUsage(teamHome, hostTextOrigin({ actor_id: authority.lease.userId, project_id: null, call_id: requestId }), TEAM_AI_REPLY.prompt_id);
  for (const receipt of receipts) observe?.(receipt);
  return {requestId, text:answer.value, actorUserId: authority.lease.userId, teamId: authority.teamId, label};
}
