import type { ActionDefinition, ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { FILE_SNAPSHOT_SCHEMA_VERSION, FILE_SNAPSHOT_TYPE } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { PluginAppContribution, PluginDefinition, PluginHostServices, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { bindPluginActionRoute } from "@molis-ai/molis-work-plugin-sdk";
import { testPluginUuid } from "./plugin-uuids.js";

type Answer = { project_id: string | null };
/** Every action answers in what project it ran; a `reach` answers with the answer of the action it called. */
type ProbeAction = ActionDefinition<{ call?: string }, Answer>;
type Share = Omit<PluginAppContribution, "kind">;

/**
 * A partition plugin for probes (batch 109-3 replaced the dual-instance probe): one Manifest, one instance in each partition that runs it.
 * It offers two actions (`project`; `reach`, which only a person reaches), the `project` route, the stage view and the input port's
 * handler, and publishes an event. Every permission is required. `reach` calls the action of its own Manifest that `call` names, the
 * way a plugin calls its own actions (`services.actions`, passing its caller on); without `call` it answers like the other.
 * The instance keeps the services its Host gave it (`services`). `hold()` makes the next call of the `project` action wait in its
 * handler until released, then check its authority again. `inside(run)` makes the next call of the `project` action run `run` with its
 * caller in its handler first, and fail with what it throws. With `writes`, `project` is a command: a query writes nothing
 * (`pluginInvocationReadOnly`), so what `inside` writes needs one.
 */
export function probePlugin(name = "probe", writes = false) {
  const id = testPluginUuid(`com.example.${name}`), read = `${name}:read`, changed = `${id}.changed`, view = `${id}.stage`;
  const action = (suffix: string, audiences: Array<"user" | "mcp" | "workflow">, write = false): ProbeAction => ({ capability_id: `${name}.${suffix}`,
    version: 1, operation: write ? "command" : "query", action: { title: `探针的 ${suffix}`, description: "分区探针", scope: "project", permissions: [read],
      kind: write ? "operation" : "query", effect: write ? "local_write" : "read", audiences, subject_kinds: [], input_schema: { type: "object", properties: { call: { type: "string" } } } } });
  const actions = { project: action("project", ["user", "mcp", "workflow"], writes), reach: action("reach", ["user"]) };
  const own = Object.values(actions);
  const manifest: PluginManifest = { plugin_uuid: id, version: "1.0.0", name, kind: "app",
    publisher: { publisher_id: "example", signature: `probe-${name}` }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: ["storage:private", "artifact:read", read].map(permission => ({ permission, reason: "分区探针" })),
    capabilities: { provides: [], consumes: [] },
    artifacts: { produces: [], consumes: [{ artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: FILE_SNAPSHOT_SCHEMA_VERSION }] },
    ui: { contributions: [view], views: [{ view_id: "stage", slot: "stage", title: "分区探针" }] },
    actions: own, events: { publishes: [{ event_type_id: changed, type_version: 1 }], subscribes: [] },
    ports: { inputs: [{ port: "snapshot", artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: FILE_SNAPSHOT_SCHEMA_VERSION, optional: true }], outputs: [] },
    routes: [{ route_id: "project", method: "GET", path: "/project", permission: read }] };
  const services: { project?: PluginHostServices } = {};
  let held: { entered: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> } | undefined;
  let next: ((caller: ActionExecutionContext) => unknown) | undefined;
  const probe = async (caller: ActionExecutionContext) => { const run = next; next = undefined; await run?.(caller); };
  const target = (call: string) => {
    const found = own.find(item => item.capability_id === call);
    if (!found) throw new Error(`no action ${call} in this Manifest`);
    return found;
  };
  const stage = { descriptor: { contribution_id: view, kind: "embedded" as const, label: name,
    surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }], slots: [] }, render: () => `<section>${name}</section>` };
  /** The instance; `extra` adds to what it offers (an action the test declares in the Manifest). */
  const definition = (extra: (all: typeof actions) => Share = () => ({})): PluginDefinition => ({ manifest,
    event_types: [{ event_type_id: changed, type_version: 1, validate: payload => payload }],
    async start(context) {
      services.project = context.services;
      const answer = (caller: ActionExecutionContext): Answer => ({ project_id: caller.project_id ?? null });
      const own: Share = { actions: [{ ...actions.project, handle: async caller => {
        await probe(caller);
        const gate = held; held = undefined;
        if (gate) { gate.entered.resolve(); await gate.release.promise; await caller.beforeEffect(); }
        return answer(caller);
      } }, { ...actions.reach, handle: (caller: ActionExecutionContext, input: { call?: string }) =>
        input.call ? context.services!.actions!.invoke(target(input.call), {}, caller) : answer(caller) }],
        routes: [bindPluginActionRoute(context, actions.project, () => ({}), "project")], views: [stage], onUpstreamReady: () => {} };
      const more = extra(actions);
      return { kind: "app" as const, ...own, ...more, actions: [...own.actions ?? [], ...more.actions ?? []], routes: [...own.routes ?? [], ...more.routes ?? []],
        views: [...own.views ?? [], ...more.views ?? []] };
    } });
  return { id, read, manifest, actions, services, view, stage, project: definition(), definition,
    inside(run: (caller: ActionExecutionContext) => unknown) { next = run; },
    hold() { held = { entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() }; return held; } };
}

/** A plugin a Home fixture may run (no ports, events or 成果 of a project, PG-025): its stage view and nothing else. */
export function homeProbePlugin(name = "home-probe"): { id: string; definition: PluginDefinition } {
  const base = probePlugin(name);
  const manifest: PluginManifest = { ...base.manifest, actions: [], routes: [], ports: undefined, events: undefined, artifacts: { produces: [], consumes: [] } };
  return { id: base.id, definition: { manifest, start: async () => ({ kind: "app" as const, views: [base.stage] }) } };
}
