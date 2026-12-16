import { type Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { ActionError, collectPages } from "@molis-ai/molis-work-plugin-sdk";
import { type ActionDefinition, type ActionView, type BoundActionClient, type WorkflowContentBinding,
  type WorkflowContentRole, type WorkflowItemRef, type WorkflowPayload, type WorkflowStartItem } from "@molis-ai/molis-work-contracts/platform/actions";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { WorkflowStepItem, WorkflowStationInfo } from "./model.js";
import type { WorkflowContentPorts } from "./actions.js";
import { refusalReason, workflowsErrors } from "./error.js";

const ROLE_KEYS: Record<WorkflowContentRole, string> = {
  list: "workflows.content-client.role-list",
  read: "workflows.content-client.role-read",
  receive: "workflows.content-client.role-receive",
  create: "workflows.content-client.role-create",
};
const roleLabel = (role: WorkflowContentRole) => tryUiText(ROLE_KEYS[role]) ?? role;

// A station that declares it only starts a run (`receives: false`) has no receive; where it may stand is the chain's rule.
const requiredFor = (views: readonly ActionView[]): readonly WorkflowContentRole[] =>
  views.some(view => view.action.workflow_content!.receives === false) ? ["list", "read"] : ["list", "read", "receive"];
const key = (view: ActionView) => `${view.provider.provider_id}\0${view.action.workflow_content!.id}`;
const definition = (view: ActionView): ActionDefinition => ({ ...view, provider_id: view.provider.provider_id });

/**
 * The request id of one handoff: this instance's delivery at this step. A retry after a crash and a second concurrent advance send the
 * same id, so a receiver makes one object for it. "Instance" and "step" are the workflow's own words; a receiver only sees the id.
 */
export const workflowRequestId = (instanceId: string, step: number): string => `workflow:${instanceId}:${step}`;

/** The consumer understands the content protocol, never a provider's plugin ID or implementation. */
export function createWorkflowContentPorts(actions: BoundActionClient): WorkflowContentPorts {
  // These ports live for one action call (the caller's scoped authority), so the directory is read once per call, like
  // `reachFor` does for action steps; a list of N workflows no longer re-discovers every capability for each station.
  // Every invocation is still checked by the kernel, and a failed read is not kept.
  let views: Promise<readonly ActionView[]> | undefined;
  const directory = () => views ??= actions.discover()
    .then(all => all.filter(view => view.action.workflow_content?.protocol === 1))
    .catch(error => { views = undefined; throw error; });
  const group = (views: readonly ActionView[]) => {
    const groups = new Map<string, ActionView[]>();
    for (const view of views) groups.set(key(view), [...(groups.get(key(view)) ?? []), view]);
    return [...groups.values()];
  };
  const bindingFor = (views: readonly ActionView[]): WorkflowContentBinding => {
    const roles: Partial<Record<WorkflowContentRole, ActionView>> = {};
    for (const view of views) {
      const role = view.action.workflow_content!.role;
      // A single role must resolve to one action on this provider.
      if (roles[role]) throw workflowsErrors.ambiguous("Multiple actions serve the same station role", { key: "workflows.content-client.multiple-actions" });
      roles[role] = view;
    }
    for (const role of requiredFor(views)) if (!roles[role]) throw workflowsErrors.unavailable("Required station role is not authorized",
      { key: "workflows.content-client.missing-role", args: { role: roleLabel(role) } });
    return { provider_id: views[0]!.provider.provider_id,
      actions: Object.fromEntries(Object.entries(roles).map(([role, view]) => [role, { capability_id: view.capability_id }])) };
  };
  const stationViews = (all: readonly ActionView[], plugin: string): ActionView[] => {
    const byId = all.filter(view => view.action.workflow_content!.id === plugin);
    return byId.length ? byId : all.filter(view => view.provider.plugin_id === plugin);
  };
  const resolve = async (plugin: string, saved?: WorkflowContentBinding): Promise<WorkflowContentBinding> => {
    const views = await directory();
    const matching = stationViews(views, plugin);
    if (saved) {
      const station = matching.filter(view => view.provider.provider_id === saved.provider_id);
      for (const role of requiredFor(station)) if (!saved.actions[role]) throw workflowsErrors.unavailable("Saved station lacks a required role",
        { key: "workflows.content-client.saved-missing-role", args: { role: roleLabel(role) } });
      for (const [role, ref] of Object.entries(saved.actions)) {
        const view = matching.find(view => view.provider.provider_id === saved.provider_id && view.capability_id === ref.capability_id
          && view.action.workflow_content!.role === role);
        if (!view) throw workflowsErrors.unavailable("Saved station action not found",
          { key: "workflows.content-client.saved-role-unavailable", args: { role: roleLabel(role as WorkflowContentRole) } });
        // Optional blank creation does not disable existing content handoffs.
        if (role !== "create" && !view.availability.available) throw workflowsErrors.unavailable("Saved station action is unavailable",
          { key: "workflows.content-client.saved-role-unavailable", args: { role: roleLabel(role as WorkflowContentRole) } });
      }
      return saved;
    }
    const matches = group(matching);
    if (!matches.length) throw workflowsErrors.unavailable("No authorized station provider found", { key: "workflows.content-client.plugin-unauthorized" });
    if (matches.length !== 1) throw workflowsErrors.ambiguous("Multiple providers match the station", { key: "workflows.content-client.duplicate-station" });
    const binding = bindingFor(matches[0]!);
    return resolve(plugin, binding);
  };
  const invoke = async <T>(plugin: string, role: WorkflowContentRole, input: unknown, binding?: WorkflowContentBinding): Promise<T> => {
    const saved = await resolve(plugin, binding);
    const ref = saved.actions[role];
    if (!ref) throw workflowsErrors.unavailable("Station does not support the requested role",
      { key: role === "receive" ? "workflows.content-client.first-only" : "workflows.content-client.no-blank-start" });
    const view = (await directory()).find(view => view.provider.provider_id === saved.provider_id
      && view.capability_id === ref.capability_id);
    if (!view) throw workflowsErrors.unavailable("Station action disappeared before invocation",
      { key: "workflows.content-client.saved-role-unavailable", args: { role: roleLabel(role) } });
    const result = await actions.invoke(definition(view), input);
    if (role === "create" || role === "receive") {
      // The station's object is of the kind it declares; anything else is not this station's.
      const made = result as WorkflowItemRef;
      if (made.subject.kind !== view.action.subject_kinds[0]) throw workflowsErrors.invalid_result("Station returned an unexpected subject kind", { key: "common.error.invalid" });
      const pluginUuid = view.provider.plugin_id;
      return { plugin, ...(pluginUuid ? { plugin_uuid: pluginUuid } : {}), item_id: made.subject.id, title: made.title } satisfies WorkflowStepItem as T;
    }
    return result as T;
  };
  return {
    stations: async () => {
      const views = await directory();
      const groups = group(views);
      return groups.map(entries => {
        const { action, provider } = entries[0]!;
        const station = action.workflow_content!;
        const info: WorkflowStationInfo = { plugin: station.id, ...(provider.plugin_id ? { plugin_uuid: provider.plugin_id } : {}), label: station.title, icon: station.icon, supported: true,
          provider: { kind: provider.kind, provider_id: provider.provider_id, ...(provider.plugin_id && { plugin_id: provider.plugin_id }),
            ...(provider.title_text && { title_text: provider.title_text }) },
          can_start_blank: entries.some(view => view.action.workflow_content!.role === "create" && view.availability.available),
          receives: !entries.some(view => view.action.workflow_content!.receives === false) };
        try {
          if (groups.filter(other => other[0]!.action.workflow_content!.id === station.id).length > 1) throw workflowsErrors.ambiguous("Duplicate workflow station", { key: "workflows.content-client.duplicate-station" });
          bindingFor(entries);
          const unavailable = entries.find(view => view.action.workflow_content!.role !== "create" && !view.availability.available);
          if (unavailable && !unavailable.availability.available) throw workflowsErrors.unavailable("Required station action is unavailable", { key: "workflows.content-client.station-unavailable" });
          return info;
        } catch (error) {
          return { ...info, supported: false, reason: refusalReason(error instanceof ActionError ? error : undefined, "workflows.content-client.station-unavailable") };
        }
      });
    },
    resolveStation: async station => ({ ...station, content: await resolve(station.plugin, station.content) }),
    listStartItems: (plugin, signal) => collectPages(request => invoke<Page<WorkflowStartItem>>(plugin, "list", request), signal),
    createBlank: (plugin, title, content) => invoke<WorkflowStepItem>(plugin, "create", { title }, content),
    read: (item, content) => invoke<WorkflowPayload>(item.plugin, "read", { item_id: item.item_id }, content),
    receive: (plugin, payload, requestId, content) => invoke<WorkflowStepItem>(plugin, "receive", { ...payload, request_id: requestId }, content),
  };
}
