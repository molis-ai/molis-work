import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { projectGuidanceActions as a, type AddProjectGuidanceInput, type DecideProjectGuidanceProposalInput, type UpdateProjectGuidanceInput } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { entryUserAction, webEntryMessage } from "./entry-user-action.js";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import { bindLocalWebActions } from "./local-web-actions.js";
import { dispatchNativePluginJsonHttp } from "./native-plugin-http.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { localizeWebErrorMessage, readWorkbenchText } from "@molis-ai/molis-work-host-base";

const PREFIX = "/api/project-guidance";
const CONFIRMATION_KEYS: Record<string, string> = {
  edit: "workbench.project-guidance.confirmation.edit",
  deactivate: "workbench.project-guidance.confirmation.deactivate",
  restore: "workbench.project-guidance.confirmation.restore",
};
const strings = (value: unknown) => Array.isArray(value) ? value.map(String) : undefined;

/**
 * The project settings' guidance section (contract-design §9): read it, add an entry (`POST /api/project-guidance`), edit, stop or
 * restore one (`POST /api/project-guidance/<id>`), or accept or dismiss a proposal (`POST /api/project-guidance/proposals/<id>`), as the
 * person at this machine. The page request is the `user_action`; a plugin's page cannot write the person's guidance.
 */
export async function handleProjectGuidanceHttp(request: IncomingMessage, response: ServerResponse, url: URL,
  host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, reference: LocalHostProjectReference): Promise<boolean> {
  return await dispatchNativePluginJsonHttp(request, response, url, { prefix: PREFIX, async handle({ method, pathname, body }) {
    let rest = pathname.slice(PREFIX.length);
    const proposal = rest.startsWith("/proposals/");
    if (proposal) rest = rest.slice("/proposals".length);
    let guidanceId = "";
    if (rest.startsWith("/")) {
      try {
        guidanceId = decodeURIComponent(rest.slice(1));
      } catch {
        throw new ActionError("actions.input_invalid", "Malformed project guidance id", { text_key: "common.error.invalid" });
      }
    }
    if (rest && (!guidanceId || guidanceId.includes("/"))) return null;
    if (proposal && !guidanceId) return null;
    const actions = bindLocalWebActions(host, reference, LOCAL_OWNER_PERMISSIONS,
      { user_action: () => entryUserAction("web", reference.project_id, webEntryMessage(request)) });
    if (method === "GET") return rest ? null : { status: 200, body: await actions.invoke(a.read, {}) };
    if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot edit project guidance", { text_key: "workbench.project.error.guidance-owner" });
    if (proposal) {
      const decided = await actions.invoke(a.decide, { proposal_id: guidanceId, decision: String(body.decision ?? "") as DecideProjectGuidanceProposalInput["decision"] });
      return { status: 200, body: { ...decided, ...await afterWrite(actions) } };
    }
    const common = { source_refs: strings(body.source_refs), reason: String(body.reason ?? "") };
    const result = guidanceId
      ? await actions.invoke(a.update, { ...common, guidance_id: guidanceId, action: String(body.action ?? "") as UpdateProjectGuidanceInput["action"],
        kind: body.kind == null ? undefined : String(body.kind) as UpdateProjectGuidanceInput["kind"],
        content: body.content == null ? undefined : String(body.content),
        confirmation_summary: readWorkbenchText(CONFIRMATION_KEYS[String(body.action ?? "")] ?? CONFIRMATION_KEYS.restore!),
        idempotency_key: String(body.idempotency_key ?? `web-project-guidance-update-${randomUUID()}`) })
      : await actions.invoke(a.add, { ...common, source_refs: common.source_refs ?? [], kind: String(body.kind ?? "") as AddProjectGuidanceInput["kind"],
        content: String(body.content ?? ""), confirmation_summary: readWorkbenchText("workbench.project-guidance.confirmation.add"),
        idempotency_key: String(body.idempotency_key ?? `web-project-guidance-${randomUUID()}`) });
    return { status: 200, body: { ...result, ...await afterWrite(actions) } };
  } });
}

/** Saving has committed; a separately refused re-read must not falsify its receipt. */
async function afterWrite(actions: BoundActionClient) {
  try { return { project_guidance: await actions.invoke(a.read, {}) }; }
  catch (error) { return { project_guidance: null, project_guidance_error: localizeWebErrorMessage(error, "common.error.unavailable") }; }
}
