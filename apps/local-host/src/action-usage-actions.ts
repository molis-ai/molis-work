import { ActionError, bindActionHandler, ACTION_REFERENCE_SCHEMA, ACTION_USAGE_SCHEMA, ACTION_USAGES_INPUT_SCHEMA, ACTION_USAGES_INPUT_TYPE, ACTION_USAGES_OUTPUT_TYPE, defineActionUsagesAction,
  type ActionCallContext, type ActionClient, type ActionDefinition, type ActionHandlerBinding, type ActionProviderRegistration, type ActionReference, type ActionUsage, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, mcpActionReference, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { grantClientId, grantProjectId, listClientGrants } from "./mcp-client-calls.js";

interface ReportedActionUsage extends ActionUsage { source: ActionReference; reporter: string }
export interface ActionUsagesResult { usages: ReportedActionUsage[]; issues: string[] }

const readDefinition: ActionDefinition<InferActionInput<typeof ACTION_USAGES_INPUT_SCHEMA>, ActionUsagesResult> = { capability_id: "actions.usages.read", operation: "query", action: {
  title: "能力的使用位置", description: "Find saved references to this capability across plugins, including workflow steps, role scopes and external grants. Do not invoke the capability.", kind: "query", effect: "read", scope: "home", scheduling: "concurrent",
  audiences: ["user", "agent", "mcp"], space: "home", permissions: [], subject_kinds: [], input_schema: ACTION_USAGES_INPUT_SCHEMA,
  output_schema: { type: "object", properties: { usages: { type: "array", items: { ...ACTION_USAGE_SCHEMA, properties: { ...ACTION_USAGE_SCHEMA.properties, source: ACTION_REFERENCE_SCHEMA, reporter: { type: "string" } },
    required: [...ACTION_USAGE_SCHEMA.required, "source", "reporter"] } }, issues: { type: "array", items: { type: "string" } } }, required: ["usages", "issues"] } } };

/**
 * Reporters are found by their contract type in the caller's own directory (its project, or Home). Owners the caller
 * may not read are not in that directory; one that is listed but refuses this caller is named in `issues`.
 * Registered once at Home, so every project sees the same query.
 */
export function actionUsagesProvider(clientFor: (caller: ActionCallContext) => ActionClient, permissions?: () => UnifiedPermissionService | undefined): ActionProviderRegistration {
  const read = readDefinition;
  const grants = defineActionUsagesAction("mcp.grants.usages", "对外接入的授权", [], "home");
  // Which clients may call what is the owner's own configuration; other clients never read it.
  const grantReporter: typeof grants = { ...grants, action: { ...grants.action, audiences: ["user"] } };
  const handlers: ActionHandlerBinding[] = [bindActionHandler(read, async (input, caller) => {
    const client = clientFor(caller);
    const directory = await client.discover(caller);
    const reporters = directory.filter(view => view.action.input_type === ACTION_USAGES_INPUT_TYPE && view.action.output_type === ACTION_USAGES_OUTPUT_TYPE);
    const usages: ReportedActionUsage[] = [], issues: string[] = [];
    for (const reporter of reporters) {
      if (!reporter.availability.available) { issues.push(`${reporter.provider.title}：${reporter.availability.reason}`); continue; }
      const source = { capability_id: reporter.capability_id, provider_id: reporter.provider.provider_id };
      try {
        const result = await client.invoke(caller, source, { action: input.action }) as { usages: ActionUsage[] };
        const ids = new Set<string>();
        for (const usage of result.usages) {
          if (ids.has(usage.usage_id)) throw new ActionError("actions.usage_invalid", "插件返回了重复的使用位置");
          ids.add(usage.usage_id);
        }
        usages.push(...result.usages.map(usage => ({ ...usage, source, reporter: reporter.provider.title })));
      } catch (error) {
        issues.push(`${reporter.provider.title}：${error instanceof ActionError ? error.message : "暂时无法读取使用位置"}`);
      }
    }
    return { usages, issues };
  })];
  // Each client's decision belongs to one provider and capability, whatever its version.
  if (permissions) handlers.push(bindActionHandler(grantReporter, async (input, caller) => {
    const service = permissions();
    const { capability_id, provider_id } = input.action;
    const key = provider_id ? capability.mcpAction(provider_id, capability_id) : capability.action("");
    const saved = service ? await listClientGrants(service, caller, key) : [];
    return { usages: saved.flatMap(grant => {
      const target = mcpActionReference(grant.capability);
      if (target?.capability_id !== capability_id || (provider_id && target.provider_id !== provider_id)
        || grantProjectId(grant) !== caller.project_id) return [];
      const client = grantClientId(grant), project = grantProjectId(grant), enabled = grant.effect === "allow";
      return [{ usage_id: JSON.stringify([client, project, target.provider_id]), title: client === "agent:prologue" ? "内置 AI（Prologue）" : `MCP 客户端「${client}」`,
        detail: enabled ? "已允许调用" : "已关闭", enabled,
        href: `/settings/runtimes?${new URLSearchParams({ client, ...(project ? { project } : {}) })}` }];
    }) };
  }));
  return {
    provider: { provider_id: "system.action-usages", title: "能力", title_text: { owner: "workbench", key: "workbench.provider.action-usages" }, kind: "system" },
    definitions: permissions ? [read, grantReporter] : [read], handlers,
  };
}
export const actionUsageActions = { read: readDefinition };
