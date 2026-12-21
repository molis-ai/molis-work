import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "../project-host-ports.js";
import { LOCAL_JSON_CONTROL_BYTES } from "../native-plugin-http.js";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { SKILLS_PERMISSIONS, skillAuthoringActions, skillCatalogActions, skillWorkshopActions } from "@molis-ai/molis-work-contracts/services/skills";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { dispatchNativePluginJsonHttp } from "../native-plugin-http.js";
import { localWebActionContext } from "../local-web-actions.js";
import { pluginPageRequest } from "../plugin-page-authority.js";

/** A Skill's known answers, trying, 「告诉助理怎么改」 and source; saving is under `/api/plugin-trust/skills/authored/save`. */
const WORKSHOP_ROUTES = new Map<string, ActionDefinition>([
  ["/api/skills/cases/list", skillWorkshopActions.listCases], ["/api/skills/cases/put", skillWorkshopActions.putCase], ["/api/skills/cases/remove", skillWorkshopActions.removeCase],
  ["/api/skills/trial", skillWorkshopActions.runTrial], ["/api/skills/revise", skillWorkshopActions.revise], ["/api/skills/sources/read", skillWorkshopActions.readSource],
] as Array<[string, ActionDefinition]>);
/** The routes that carry the form or a known answer: use the same physical JSON limit as the editor. */
const FORM_ROUTES = new Set(["/api/skills/trial", "/api/skills/revise", "/api/skills/cases/put"]);

/** The partition URL (including personal space) supplies the caller's project; the global URL supplies no project. */
export async function handleSkillSettingsHttp(request: IncomingMessage, response: ServerResponse, url: URL,
  host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, project?: LocalHostProjectReference): Promise<boolean> {
  if (!url.pathname.startsWith("/api/skills/")) return false;
  const controller = new AbortController(), cancel = () => controller.abort(new ActionError("actions.cancelled", "Request cancelled", { text_key: "common.error.cancelled" }));
  const disconnected = () => { if (!response.writableEnded) cancel(); };
  request.once("aborted", cancel); response.once("close", disconnected);
  // Every other skills request names Skills and states, and gets no room the form needs (MR21-13).
  const maxBodyBytes = FORM_ROUTES.has(url.pathname) ? LOCAL_JSON_CONTROL_BYTES : 64_000;
  try { return await dispatchNativePluginJsonHttp(request, response, url, { prefix: "/api/skills", maxBodyBytes,
    async handle({ method, pathname, body }) {
      const definition = pathname === "/api/skills/list" ? skillCatalogActions.list : pathname === "/api/skills/set" ? skillCatalogActions.setState : pathname === "/api/skills/body" ? skillCatalogActions.readBodies
        : pathname === "/api/skills/source" ? skillAuthoringActions.read : WORKSHOP_ROUTES.get(pathname);
      if (!definition || method !== "POST") return null;
      if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot manage skills", { text_key: "workbench.skill-catalog.error.personal" });
      const caller = { ...await localWebActionContext(host, project, [...new Set([...SKILLS_PERMISSIONS, ...definition.action.permissions])], controller.signal),
        user_action: { source: "web" as const, conversation_ref: `web:${project?.project_id ?? "home"}`, message_ref: `web:${randomUUID()}` } };
      const client = project ? host.actionClient(project) : host.homeActionClient();
      const invoke = (context = caller) => client.invoke(context, { capability_id: definition.capability_id }, body);
      if (definition === skillCatalogActions.readBodies && Array.isArray(body.refs) && body.refs.length === 1) {
        // The person's protected click names exactly this Skill, so the Host freezes it as the named list of this one read (§2.3): a
        // `manual` Skill's body can be shown in one catalog snapshot without listing first. It is not a round: nothing is enabled and no use is recorded.
        return { status: 200, body: await invoke({ ...caller, skill_round: { named: [body.refs[0] as SkillSelection] } }) };
      }
      return { status: 200, body: await invoke() };
    } });
  } finally { request.off("aborted", cancel); response.off("close", disconnected); }
}
