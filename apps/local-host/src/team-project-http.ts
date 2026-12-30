import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { TEAM_ID_HEADER } from "@molis-ai/molis-work-contracts/platform/storage";
import { cloudServiceEndpoint } from "./cloud-im-client.js";
import type { TeamAiAuthority } from "./team-ai.js";
import { requestTeamJson, teamPolicyDenied } from "./team-spaces.js";
import { readLocalWebBody, requestAbortSignal, sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";

/** Only the authenticated, selected Workbench surface can perform membership changes. */
export async function handleTeamProjects(req: IncomingMessage, res: ServerResponse, url: URL, authority: TeamAiAuthority) {
  const { lease, teamId, assertCurrent } = authority;
  const control = requestAbortSignal(req, res);
  try {
    const origin = cloudServiceEndpoint()?.endpoint;
    if (!origin) throw new Error("SYNC_UNAVAILABLE");
    const dest = new URL("/v1/team/projects", origin);
    const body = req.method === "POST" ? await readLocalWebBody(req, 16384) : undefined;
    if (req.method !== "GET" && !body || (body ? body.teamId : url.searchParams.get("teamId")) !== teamId) throw teamPolicyDenied();
    const project = url.searchParams.get("projectId");
    if (project) dest.searchParams.set("projectId", project);
    const signal = AbortSignal.any([lease.signal, control.signal]);
    const reply = await requestTeamJson(lease, signal, token => fetch(dest, {
      method: req.method, signal, redirect: "error",
      headers: { Authorization: "Bearer " + token, [TEAM_ID_HEADER]: teamId, "Content-Type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
    }), assertCurrent);
    assertCurrent();
    if (!reply.data) throw new Error("Invalid sharing response");
    sendLocalWebJson(res, reply.status, reply.data);
  } catch (error) {
    sendLocalWebRefusal(res, error instanceof ActionError ? error : new ActionError("actions.unavailable", "Team project access unavailable", { text_key: "common.error.unavailable" }));
  } finally { control.dispose(); }
}
