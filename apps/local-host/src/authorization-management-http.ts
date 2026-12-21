import { reviewSourceSummary } from "./agent-review-http.js";
import { ActionError, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { say, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { projectReviewDecisions } from "@molis-ai/molis-work-service-permissions";
import type { ProjectTrustedDecision } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { agentAuthorizationActions } from "@molis-ai/molis-work-contracts/services/agent-host";
import { authorizationOwnerTitles } from "./authorization-action-owners.js";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import { commandSandbox, commandSandboxConsent, commandTierCall, type CommandTier } from "./command-tier-entry.js";
import { invokeAuthorizationManagement, type AuthorizationManagementPorts } from "./authorization-management.js";
import type { WebRequestContext } from "./web-route-table.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { webManagementAuthenticated } from "./web-sessions.js";
import { readLocalWebBody, sendLocalWebJson, sendLocalWebRefusal, sendMethodNotAllowed } from "./web-http.js";
import { projectRulesFromSettings } from "./project-review-entry.js";

const historyPageSize = 100;

function projectDecisionSource(project: string, record: ProjectTrustedDecision): ReturnType<typeof reviewSourceSummary> {
  const chosen = record.presentation?.choices.find(row => row.id === record.decision);
  return { id: record.decision_id, project_id: project, title: record.presentation?.summary ?? record.review.target.subject.id,
    phase: t.text("workbench.authorization.project-review-recorded"), decision: chosen ? say.text(chosen.label) : record.decision,
    source: t.text("workbench.agent-review.source-person"), person: record.actor_id, at: record.decided_at,
    detail: record.note };
}

export async function handleAuthorizationManagementHttp(context: WebRequestContext): Promise<boolean> {
  const { request, response, url, serverOptions, localHost: host } = context;
  const history = url.pathname === "/api/settings/authorizations/reviews";
  const rules = url.pathname === "/api/settings/authorizations/project-rules";
  const tier = url.pathname === "/api/settings/authorizations/command-tier";
  if (!rules && !history && !tier && url.pathname !== "/api/settings/authorizations") return false;
  const home = serverOptions.homeDirectory, assistant = host.assistantStore;
  const control = authorizationSettingsControl(request, response, host, serverOptions.assertAccountCurrent);
  try {
    control.assertCurrent();
    if (!webManagementAuthenticated(request)) {
      throw new ActionError("actions.forbidden", "Management entry required for permissions", { text_key: "workbench.authorization.error.personal" });
    }
    if (!home) throw new ActionError("actions.service_unavailable", "Permission service unavailable", { text_key: "workbench.authorization.failed" });
    const list = await context.composition.withCatalog({ homeDirectory: home }, catalog => catalog.listPartitions());
    const projects = new Map(list.map(project => [project.project_id, molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path })]));
    const projectId = url.searchParams.get("project") || null;
    if (tier) {
      if (request.method !== "GET" && request.method !== "POST") { sendMethodNotAllowed(response, ["GET", "POST"]); return true; }
      if (!projectId) throw new ActionError("actions.project_required", "Missing permission space", { text_key: "workbench.authorization.error.space-required" });
      const permissions = host.permissions?.service;
      if (!permissions) throw new ActionError("actions.service_unavailable", "Permission service unavailable", { text_key: "workbench.authorization.failed" });
      // A space that is gone reads as gone rather than failing the page; only a space the catalog has can be changed.
      const entry = { partitionId: projectId, exists: projects.has(projectId), permissions, sandbox: () => commandSandbox(context.agentHost, context.agentReady),
        consent: (approved: boolean) => commandSandboxConsent(context.agentHost, context.agentReady, approved) };
      const body = request.method === "POST" ? await readLocalWebBody(request) : undefined;
      const change = body === undefined ? undefined : typeof body.unsandboxed === "boolean" ? { unsandboxed: body.unsandboxed } : { tier: body.tier as CommandTier };
      const answer = await commandTierCall({ host, request, entry, assertCurrent: control.assertCurrent }, change);
      control.assertCurrent();
      sendLocalWebJson(response, 200, answer);
      return true;
    }
    if (projectId && !projects.has(projectId)) throw new ActionError("actions.missing", "Grant project not found", { text_key: "workbench.mcp-access.project-gone" });
    if (rules) {
      if (request.method !== "GET" && request.method !== "POST") { sendMethodNotAllowed(response, ["GET", "POST"]); return true; }
      const project = projectId ? projects.get(projectId) : undefined;
      if (!project) throw new ActionError("actions.project_required", "Project selection required", { text_key: "workbench.authorization.error.project-required" });
      const id = url.searchParams.get("before_id"), order = url.searchParams.get("before_order");
      const cursor = id === null && order === null ? undefined : { id, order: Number(order) };
      if (cursor && (!cursor.id?.trim() || !order || !/^[1-9]\d*$/u.test(order) || !Number.isSafeInteger(cursor.order))) {
        throw new ActionError("actions.input_invalid", "Invalid approval rule cursor", { text_key: "common.error.invalid" });
      }
      const answer = await projectRulesFromSettings({ host, project, request, assertCurrent: control.assertCurrent },
        request.method === "POST" ? await readLocalWebBody(request) : undefined, cursor?.id ? { id: cursor.id, order: cursor.order } : undefined);
      const names = await authorizationOwnerTitles(host, project);
      const rulesWithTitles = answer.rules.map(rule => {
        const owner = rule.scope.owner, id = owner ? ("plugin_id" in owner ? owner.plugin_id : owner.provider_id) : undefined;
        const owner_title = id ? (names.get(id) ?? id) : undefined;
        return owner_title ? { ...rule, owner_title } : rule;
      });
      control.assertCurrent();
      sendLocalWebJson(response, 200, { ...answer, rules: rulesWithTitles });
      return true;
    }
    if (history) {
      if (request.method !== "GET") { sendMethodNotAllowed(response, ["GET"]); return true; }
      await context.agentReady();
      const historyLimit = Number(url.searchParams.get("take") ?? historyPageSize);
      if (!Number.isSafeInteger(historyLimit) || historyLimit <= 0) throw new ActionError("actions.input_invalid", "Invalid approval record limit", { text_key: "common.error.invalid" });
      const queue = context.agentHost.reviews;
      // An empty filter selects the person layer. Both review owners store their rows by partition.
      const targetProjects = projectId ? [projects.get(projectId)!] : url.searchParams.has("project") ? [] : [...projects.values()];
      const scopes = targetProjects.map(project => project.project_id);
      await Promise.all(scopes.map(scope => queue.refresh(scope).catch(() => undefined)));
      const seenReviews = new Set<string>();
      const candidates = scopes.flatMap(scope => queue.list(scope)).filter(review => !seenReviews.has(review.review_id) && Boolean(seenReviews.add(review.review_id)));
      let platformTotal = 0;
      const platformRows: ReturnType<typeof reviewSourceSummary>[] = [];
      for (const project of targetProjects) {
        const part = await host.withProject(project, runtime => {
          const decisions = projectReviewDecisions(runtime.store.db, project.project_id);
          const total = decisions.count();
          return { rows: decisions.recent(Math.min(total, historyLimit)).map(record => projectDecisionSource(project.project_id, record)), total };
        });
        platformTotal += part.total;
        platformRows.push(...part.rows);
      }
      const rows = [...candidates.map(review => reviewSourceSummary({
        request: review, receipt: queue.receipt(review.review_id) ?? undefined,
      })), ...platformRows]
        .sort((a, b) => b.at.localeCompare(a.at)).slice(0, historyLimit);
      control.assertCurrent();
      sendLocalWebJson(response, 200, { rows, omitted: Math.max(candidates.length + platformTotal - rows.length, 0) });
      return true;
    }
    if (!assistant) throw new ActionError("actions.service_unavailable", "Permission service unavailable", { text_key: "workbench.authorization.failed" });
    const ports: AuthorizationManagementPorts = { host, home, assistant, projects, contextProject: projectId,
      clientNames: context.runtimeIntegrations.clientDescriptors(), agents: async () => { await context.agentReady(); return context.agentHost; } };
    const run = async <Input, Output>(definition: ActionDefinition<Input, Output>, input: unknown) => {
      const answer = await invokeAuthorizationManagement({ host, request, entry: ports, assertCurrent: control.assertCurrent }, definition, input as Input);
      control.assertCurrent();
      sendLocalWebJson(response, 200, answer);
    };
    if (request.method === "POST") await run(agentAuthorizationActions.change, await readLocalWebBody(request));
    else if (request.method === "GET" && url.searchParams.has("id")) await run(agentAuthorizationActions.read, {
      owner: url.searchParams.get("owner"), id: url.searchParams.get("id"),
    });
    else if (request.method === "GET") {
      const owners = url.searchParams.getAll("owner"), client = url.searchParams.get("client");
      await run(agentAuthorizationActions.list, { ...(owners.length ? { owners } : {}), ...(client ? { client_id: client } : {}),
        ...(url.searchParams.has("project") ? { project_id: projectId } : {}) });
    } else { sendMethodNotAllowed(response, ["GET", "POST"]); }
  } catch (error) {
    if (!response.destroyed) sendLocalWebRefusal(response, error);
  }
  return true;
}
