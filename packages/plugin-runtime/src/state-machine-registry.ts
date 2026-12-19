import { bindActionHandler, requireSynchronous, type ActionCallContext, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  STATE_MACHINES_PROVIDER_ID, stateMachineActions,
  type PluginInstanceRecord, type PluginManifest, type StateMachineDeclaration, type StateMachineListResult, type StateMachineRegistryEntry,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { inspectStateMachineDeclarations } from "@molis-ai/molis-work-plugin-sdk/state-machine";
import { PLUGIN_LIFECYCLE_MACHINE } from "./lifecycle-machine.js";
/** Read-only installation metadata from the Host's declaration directory, including unavailable Manifests. */
export interface StateMachinePluginSource {
  readonly plugin_id: string;
  readonly source: "builtin" | "installed";
  /**
   * A package the release preinstalls (129-6 ②): an installed plugin, still projected as `builtin`, as the application's own plugins were,
   * until 129-6 ⑦ settles the field.
   */
  readonly preinstalled?: boolean;
  readonly manifest?: PluginManifest;
  readonly record?: Pick<PluginInstanceRecord, "install_id" | "state">;
}
/** Optional single-key lookup hint so `state_machines.get` and plugin-filtered `list` avoid scanning every installed plugin. */
export interface StateMachineSourceFilter {
  /** Target plugin UUID, or `""` when only platform machines can match. */
  readonly plugin_id?: string;
  readonly install_id?: string;
}
type ReadSources = (projectId: string | undefined, assertCurrent: () => void, filter?: StateMachineSourceFilter) => Promise<readonly StateMachinePluginSource[]>;

const PLATFORM_ENTRIES: readonly StateMachineRegistryEntry[] = Object.freeze([Object.freeze({
  owner: "platform", owner_id: "platform.plugin-runtime", scope: "platform", source: "platform",
  install_id: null, installation_state: null, machines: Object.freeze([PLUGIN_LIFECYCLE_MACHINE.describe()]),
} satisfies StateMachineRegistryEntry)]);

/** What a Manifest declares, copied field by field after the declaration check: a stored Manifest is data, and only these five fields leave. */
function declaredMachines(manifest: PluginManifest): { machines: readonly StateMachineDeclaration[]; unknown?: "declaration_invalid" } {
  try { inspectStateMachineDeclarations(manifest.state_machines, manifest.plugin_uuid); }
  catch { return { machines: [], unknown: "declaration_invalid" }; }
  return { machines: (manifest.state_machines ?? []).map(machine => ({
    machine_id: machine.machine_id, version: machine.version, states: { ...machine.states }, initial: machine.initial, terminal: [...machine.terminal],
  })) };
}

/**
 * The registry: a projection of definitions and stored Manifests, never a table of its own. An installation whose Manifest cannot be
 * read is listed as unknown with the reason; an uninstalled one leaves no entry. A built-in plugin is read from the definition this
 * host ships, with the state of its installation in the caller's scope when it has one.
 */
export function projectStateMachines(sources: readonly StateMachinePluginSource[]): StateMachineRegistryEntry[] {
  return [...PLATFORM_ENTRIES, ...sources.map(({ plugin_id, source, preinstalled, record, manifest }): StateMachineRegistryEntry => ({
    owner: "plugin", owner_id: plugin_id, scope: manifest?.runtime?.scope ?? "project", source: preinstalled ? "builtin" : source,
    install_id: record?.install_id ?? null, installation_state: record?.state ?? null,
    ...(manifest?.plugin_uuid === plugin_id ? declaredMachines(manifest) : { machines: [], unknown: "manifest_unavailable" }),
  }))];
}

/**
 * `system.state-machines`: the read-only registry. It stays registered on a host without a Home and answers an empty list with the reason.
 * A query reads stored Manifests only: it starts no plugin, runs no plugin code and grants nothing.
 */
export function stateMachineActionProvider(readSources?: ReadSources): ActionProviderRegistration {
  const read = async (caller: ActionCallContext, filter?: StateMachineSourceFilter) => {
    const assertCurrent = () => {
      caller.signal?.throwIfAborted();
      requireSynchronous(caller.assert_authority_current?.(), "State machine registry authority check must be synchronous");
    };
    assertCurrent();
    // The project is the caller's own, never one named in the input (MCP and Agents get it from their connection).
    const entries = readSources ? projectStateMachines(await readSources(caller.project_id ?? undefined, assertCurrent, filter)) : [];
    assertCurrent();
    return entries;
  };
  return {
    provider: { provider_id: STATE_MACHINES_PROVIDER_ID, title: "状态机登记", title_text: { owner: "workbench", key: "workbench.provider.state-machines" }, kind: "system" },
    definitions: [stateMachineActions.list, stateMachineActions.get],
    handlers: [
      bindActionHandler(stateMachineActions.list, async (input, caller): Promise<StateMachineListResult> => {
        const all = await read(caller, input.plugin_id ? { plugin_id: input.plugin_id } : undefined);
        const entries = input.plugin_id ? all.filter(entry => entry.owner === "plugin" && entry.owner_id === input.plugin_id) : all;
        if (!readSources) return { entries, empty_reason: "no_home" };
        return entries.some(entry => entry.owner === "plugin") ? { entries } : { entries, empty_reason: "no_plugins_in_scope" };
      }),
      bindActionHandler(stateMachineActions.get, async (input, caller) => {
        const split = input.machine_id.lastIndexOf(".");
        const isPlatform = PLATFORM_ENTRIES.some(entry => entry.machines.some(machine => machine.machine_id === input.machine_id));
        const owner = isPlatform || split <= 0 ? "" : input.machine_id.slice(0, split);
        const all = await read(caller, { plugin_id: owner, ...(input.install_id ? { install_id: input.install_id } : {}) });
        const found = all.find(entry => (!input.install_id || entry.install_id === input.install_id)
          && entry.machines.some(machine => machine.machine_id === input.machine_id));
        return { entry: found ? { ...found, machines: found.machines.filter(machine => machine.machine_id === input.machine_id) } : null };
      }),
    ],
  };
}
