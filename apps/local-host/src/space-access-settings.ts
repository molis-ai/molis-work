import { ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { spaceSubjectKey } from "@molis-ai/molis-work-service-permissions";
import type { WebRequestContext } from "./web-route-table.js";
import { readLocalWebBody, sendLocalWebJson } from "./web-http.js";

/** Called only by the authenticated local settings control. Resolve identities and resources on this Home after reading the body. */
export async function spaceAccessSettings(context: WebRequestContext, homeDirectory: string, assertCurrent: () => void) {
  const { request, response, url, localHost } = context;
  if (request.method !== "GET" && request.method !== "POST") {
    sendLocalWebJson(response, 405, { error: "不支持此方法" });
    return;
  }
  const body = request.method === "POST" ? await readLocalWebBody(request) : undefined;
  assertCurrent();
  const service = localHost.permissions?.service;
  if (!service) throw new ActionError("actions.service_unavailable", "授权管理暂时不可用");
  const project = url.searchParams.get("project"), personal = project === PERSONAL_SPACE_PROJECT_ID;
  const result = await context.composition.withCatalog({ homeDirectory }, async catalog => {
    const list = catalog.listPartitions();
    if (!project || !list.some(row => row.project_id === project)) throw new ActionError("actions.missing", "找不到这个空间");
    const targets = personal ? list.filter(row => row.project_id !== project && row.project_id !== "all") : [];
    const folders = catalog.projectDirectories(project).directories;
    const taskRows = async () => (await service.listGrants({ scopeKey: `partition:${project}`, capabilityPrefix: "task:run:" })).items
      .filter(row => row.subjectKey.startsWith("workflow:") || row.subjectKey.startsWith("scheduled_task:"));
    if (body) {
      const { kind, id, enabled } = body;
      const caller: PermissionCaller = { principal: { kind: "human", entry: "workbench" }, project_id: project };
      const invalid = () => new ActionError("actions.input_invalid", "请选择当前空间中的目录或可访问的项目");
      if (typeof enabled !== "boolean" || Object.keys(body).some(key => !["kind", "id", "enabled"].includes(key))) throw invalid();
      assertCurrent();
      if (kind === "folder" && typeof id === "string" && folders.some(row => row.workspace_id === id)) {
        await service.setDirectoryAccess(caller, project, id, enabled ? "read-write" : "read-only");
      } else if (kind === "task" && typeof id === "string") {
        const row = (await taskRows()).find(item => item.grantId === id);
        if (!row || enabled === (row.effect === "allow")) throw invalid();
        assertCurrent();
        if (!enabled) await service.revoke(caller, id);
        else await service.recordActionGrant(caller, { scope: row.scope, subjectKey: row.subjectKey, capability: row.capability,
          source: "ui_toggle", ...(row.subjectLabel && { subjectLabel: row.subjectLabel }) });
      } else if (kind === "trust" && id === undefined) {
        await service.setProjectTrustTier(caller, project, enabled ? "workspace-auto" : "cautious");
      } else if (personal && ((kind === "cross" && id === undefined) ||
        (kind === "target" && typeof id === "string" && targets.some(row => row.project_id === id)))) {
        await service.patchToggle(caller, { scope: { kind: "partition", partitionId: project }, subjectKey: spaceSubjectKey(project),
          capability: typeof id === "string" ? capability.spaceUse(id) : capability.spaceCross, enabled });
      } else throw invalid();
    }
    const allowed = (key: string) => service.spaceGrant(project, key) === "allow";
    return {
      ...(personal && { cross: allowed(capability.spaceCross) }),
      targets: targets.map(row => ({ id: row.project_id, name: row.display_name, enabled: allowed(capability.spaceUse(row.project_id)) })),
      trust: allowed(capability.workspaceAuto),
      tasks: (await taskRows()).map(row => ({ id: row.grantId, enabled: row.effect === "allow",
        name: row.subjectLabel && "literal" in row.subjectLabel ? row.subjectLabel.literal : row.subjectKey.slice(row.subjectKey.indexOf(":") + 1) })),
      folders: folders.map(row => ({ id: row.workspace_id, name: row.display_name,
        enabled: allowed(capability.dirWrite(row.workspace_id)) })),
    };
  });
  assertCurrent();
  sendLocalWebJson(response, 200, result);
}
