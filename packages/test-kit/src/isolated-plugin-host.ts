import {
  bindActionClient,
  LOCAL_PERSON_ACTOR_ID,
  type ActionCallContext,
  type ActionClient,
  type ActionReference,
  type ActionView,
  type BoundActionClient,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { actionViewFor, fakeActionClient } from "./action-fakes.js";

/** A lightweight plugin definition mounted inside `createIsolatedPluginHarness` with zero unrelated built-in plugins. */
export interface IsolatedPluginDefinition {
  /** Stable plugin identifier (UUID or package plugin id). */
  readonly id: string;
  /** Actions declared by this plugin (provider_id defaults to `id` when omitted). */
  readonly actions: readonly ActionView[];
  /** Action handler invoked when one of this plugin's actions is called. */
  readonly invoke: (
    reference: ActionReference,
    input: unknown,
    caller: ActionCallContext,
    runtime: IsolatedPluginRuntime,
  ) => unknown | Promise<unknown>;
}

/** Isolated per-plugin storage and event emission surface provided to mounted plugins. */
export interface IsolatedPluginRuntime {
  readonly pluginId: string;
  readonly storage: Map<string, unknown>;
  readonly emit: (event: string, payload?: unknown) => void;
  readonly actions: BoundActionClient;
}

/** Explicit cross-plugin stub for tests that intentionally exercise one mocked boundary call. */
export interface IsolatedActionStub {
  readonly view: ActionView;
  readonly invoke: (input: unknown, caller: ActionCallContext) => unknown | Promise<unknown>;
}

export interface IsolatedPluginHarnessOptions {
  /** Plugins to mount. Defaults to empty — zero unrelated built-in plugins are ever auto-loaded. */
  readonly plugins?: readonly IsolatedPluginDefinition[];
  /** Optional explicit stubs for external/platform actions needed by the plugin under test. */
  readonly stubs?: readonly IsolatedActionStub[];
  /** Default caller context used by `harness.boundActions`. */
  readonly defaultCaller?: ActionCallContext;
}

export interface IsolatedPluginHarness {
  /** Mounted plugin ids (strictly the plugins explicitly passed in options). */
  readonly mountedPluginIds: readonly string[];
  /** ActionClient enforcing physical cross-plugin isolation (throws `ISOLATED_HOST_CROSS_PLUGIN_DENIED` for unmounted targets). */
  readonly actions: ActionClient;
  /** BoundActionClient bound to `defaultCaller`. */
  readonly boundActions: BoundActionClient;
  /** Isolated in-memory key-value store per mounted plugin id. */
  readonly storageOf: (pluginId: string) => Map<string, unknown>;
  /** Emitted events log (`{ pluginId, event, payload }`). */
  readonly events: readonly { readonly pluginId: string; readonly event: string; readonly payload: unknown }[];
  /** Clears recorded events and per-plugin in-memory stores between subtests. */
  readonly reset: () => void;
}

export class IsolatedHostBoundaryError extends Error {
  readonly code = "ISOLATED_HOST_CROSS_PLUGIN_DENIED";
  constructor(message: string) {
    super(message);
    this.name = "IsolatedHostBoundaryError";
  }
}

const baseKey = (ref: Pick<ActionReference, "capability_id">) => `${ref.capability_id}`;
const exactKey = (ref: ActionReference) => (ref.provider_id ? `${ref.provider_id}:${baseKey(ref)}` : baseKey(ref));
const viewProviderId = (view: ActionView): string | undefined => view.provider?.provider_id ?? view.provider_id;
const exactKeyForView = (view: ActionView) => {
  const providerId = viewProviderId(view);
  return providerId ? `${providerId}:${baseKey(view)}` : baseKey(view);
};

const DEFAULT_CALLER: ActionCallContext = {
  actor_id: LOCAL_PERSON_ACTOR_ID,
  principal: { kind: "human", entry: "workbench" },
  project_id: "isolated-test-project",
  audience: "user",
  permissions: [],
};

/**
 * Decision 85 zero-builtin-plugin in-memory host harness for fast, physically isolated plugin & module unit tests.
 *
 * Mounts ONLY the plugins explicitly supplied in `options.plugins` (never boots `local-host` or unrelated built-in plugins).
 * Any invocation targeting an unmounted plugin or unstubbed action fails immediately with `ISOLATED_HOST_CROSS_PLUGIN_DENIED`,
 * preventing cross-plugin test breakage ("edit A breaks B").
 */
export function createIsolatedPluginHarness(options: IsolatedPluginHarnessOptions = {}): IsolatedPluginHarness {
  const plugins = options.plugins ?? [];
  const stubs = options.stubs ?? [];
  const defaultCaller = options.defaultCaller ?? DEFAULT_CALLER;

  const mountedIds = new Set<string>();
  const stores = new Map<string, Map<string, unknown>>();
  const emitted: Array<{ readonly pluginId: string; readonly event: string; readonly payload: unknown }> = [];
  const views: ActionView[] = [];
  const pluginHandlers = new Map<string, { plugin: IsolatedPluginDefinition; view: ActionView }>();
  const stubHandlers = new Map<string, IsolatedActionStub>();

  for (const plugin of plugins) {
    if (mountedIds.has(plugin.id)) {
      throw new Error(`Duplicate isolated plugin id: ${plugin.id}`);
    }
    mountedIds.add(plugin.id);
    stores.set(plugin.id, new Map<string, unknown>());
    for (const rawView of plugin.actions) {
      const providerId = viewProviderId(rawView) ?? plugin.id;
      const view: ActionView = rawView.provider?.provider_id
        ? rawView
        : { ...rawView, provider: { provider_id: providerId, title: providerId, kind: "plugin", plugin_id: plugin.id } };
      views.push(view);
      pluginHandlers.set(exactKeyForView(view), { plugin, view });
      if (!pluginHandlers.has(baseKey(view))) {
        pluginHandlers.set(baseKey(view), { plugin, view });
      }
    }
  }

  for (const stub of stubs) {
    const kExact = exactKeyForView(stub.view);
    if (pluginHandlers.has(kExact) || stubHandlers.has(kExact)) {
      throw new Error(`Duplicate isolated action view: ${kExact}`);
    }
    views.push(stub.view);
    stubHandlers.set(kExact, stub);
    if (!stubHandlers.has(baseKey(stub.view))) {
      stubHandlers.set(baseKey(stub.view), stub);
    }
  }

  const actions: ActionClient = fakeActionClient({
    discover: async () => views.map((view) => ({ ...view })),
    invoke: async (caller, reference, input) => {
      const kExact = exactKey(reference);
      const kBase = reference.provider_id ? kExact : baseKey(reference);
      const mounted = pluginHandlers.get(kExact) ?? pluginHandlers.get(kBase);
      if (mounted && (!reference.provider_id || viewProviderId(mounted.view) === reference.provider_id)) {
        const runtime = runtimeFor(mounted.plugin.id, caller);
        return await mounted.plugin.invoke(reference, input, caller, runtime);
      }
      const stub = stubHandlers.get(kExact) ?? stubHandlers.get(kBase);
      if (stub && (!reference.provider_id || viewProviderId(stub.view) === reference.provider_id)) {
        return await stub.invoke(input, caller);
      }
      throw new IsolatedHostBoundaryError(
        `Isolated plugin harness refused unmounted action ${kExact}. Mounted plugins: [${[...mountedIds].join(", ")}]. ` +
          `Pass an explicit stub in createIsolatedPluginHarness({ stubs }) if this boundary call is intentional.`,
      );
    },
  });

  const runtimeFor = (pluginId: string, caller: ActionCallContext): IsolatedPluginRuntime => ({
    pluginId,
    storage: stores.get(pluginId)!,
    emit: (event, payload) => {
      emitted.push({ pluginId, event, payload });
    },
    actions: bindActionClient(actions, () => caller),
  });

  const boundActions: BoundActionClient = bindActionClient(actions, () => defaultCaller);

  return {
    get mountedPluginIds() {
      return [...mountedIds];
    },
    actions,
    boundActions,
    storageOf(pluginId: string) {
      const store = stores.get(pluginId);
      if (!store) {
        throw new IsolatedHostBoundaryError(`Plugin "${pluginId}" is not mounted in this isolated harness.`);
      }
      return store;
    },
    get events() {
      return emitted;
    },
    reset() {
      emitted.length = 0;
      for (const store of stores.values()) store.clear();
    },
  };
}

export { actionViewFor };
