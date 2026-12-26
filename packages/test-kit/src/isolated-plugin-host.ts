import { callFieldsFor } from "@molis-ai/molis-work-contracts/platform/action-call-fields";
import {
  ActionError,
  actionViewFor,
  bindActionClient,
  LOCAL_PERSON_ACTOR_ID,
  type ActionAvailability,
  type ActionCallContext,
  type ActionClient,
  type ActionProvider,
  type ActionReference,
  type ActionView,
  type BoundActionClient,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_CONTEXT_ITEM_IDS, PLUGIN_CONTEXT_PROVIDER_ID, pluginContextActions, pluginTurnAction, type PluginContextItem, type PluginContextValue, type PluginTurnFacts } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import { ActionService, compileActionSchema } from "@molis-ai/molis-work-kernel";

/** A lightweight plugin definition mounted inside `createIsolatedPluginHarness` with zero unrelated built-in plugins. */
export interface IsolatedPluginDefinition {
  /** Stable plugin identifier (UUID or package plugin id). */
  readonly id: string;
  /** Host-trusted owner actor for actions declaring `owner_only: true`. */
  readonly ownerActorId?: string;
  /** Permissions explicitly granted to this plugin when invoking other actions through `runtime.actions` (defaults to none). */
  readonly permissions?: readonly string[];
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

/** What the person is working on, for the plugin's `readPluginContext`: an item left out is not there (`null`), `"off"` is one the person turned off. `turn`: the turn's model, language and time zone. */
export type IsolatedPluginContext = { readonly [K in PluginContextItem]?: PluginContextValue<K> | "off" } & { readonly turn?: PluginTurnFacts };

// Who may read an item is the permission service's answer in a Host, not the caller's list: here `"off"` stands for it.
const contextView = (definition: Pick<ActionView, "capability_id" | "operation" | "action">): ActionView => ({ ...definition, action: { ...definition.action, permissions: [] }, availability: { available: true },
  provider: { provider_id: PLUGIN_CONTEXT_PROVIDER_ID, title: "Context", kind: "system" } });
const contextStubs = (context: IsolatedPluginContext): IsolatedActionStub[] => [...PLUGIN_CONTEXT_ITEM_IDS.map(id => ({
  view: contextView(pluginContextActions[id]),
  invoke: () => {
    const value = context[id] ?? null;
    if (value === "off") throw new ActionError("actions.plugin_permission", "The person keeps this item from plugins", { text_key: "common.error.forbidden" });
    return { value };
  },
})), { view: contextView(pluginTurnAction), invoke: () => ({ value: context.turn ?? null }) }];

export interface IsolatedPluginHarnessOptions {
  /** Plugins to mount. Defaults to empty — zero unrelated built-in plugins are ever auto-loaded. */
  readonly plugins?: readonly IsolatedPluginDefinition[];
  /** Optional explicit stubs for external/platform actions needed by the plugin under test. */
  readonly stubs?: readonly IsolatedActionStub[];
  /** Mounts `context.*` (`{}`: no turn). Absent, reading it is refused like any other call that was not stubbed. */
  readonly context?: IsolatedPluginContext;
  /** Default caller context used by `harness.boundActions`. */
  readonly defaultCaller?: ActionCallContext;
  /** Default owner actor id used when enforcing `owner_only: true` actions without a plugin-specific `ownerActorId`. */
  readonly ownerActorId?: string;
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

const providerIdOf = (view: ActionView): string | undefined => view.provider?.provider_id ?? view.provider_id;
const keyOf = (provider_id: string | undefined, capability_id: string) => (provider_id ? `${provider_id}:${capability_id}` : capability_id);

const DEFAULT_CALLER: ActionCallContext = {
  actor_id: LOCAL_PERSON_ACTOR_ID,
  principal: { kind: "human", entry: "workbench" },
  project_id: "isolated-test-project",
  audience: "user",
  permissions: [],
};

function derivePluginCaller(plugin: IsolatedPluginDefinition, caller: ActionCallContext): ActionCallContext {
  // The plugin calls as itself, with its own declared permissions: what the Host proved about the person's own act stays behind,
  // like everything the call-field table keeps from a further call. So does which actions the outer call was pinned to, as in the Host.
  const { user_action: _userAction, delegated_from_person: _delegatedFromPerson, allowed_actions: _allowedActions, ...kept } = callFieldsFor(caller, "nested");
  return {
    ...kept,
    audience: "plugin",
    principal: { kind: "plugin", plugin_uuid: plugin.id },
    delegated_by: plugin.id,
    permissions: plugin.permissions ? [...plugin.permissions] : [],
  };
}

/** One action as it is offered here: whose it is, and what runs when it is called. */
interface MountedAction {
  readonly view: ActionView & { readonly provider: ActionProvider };
  readonly availability: (caller: ActionCallContext) => ActionAvailability;
  readonly run: (input: unknown, caller: ActionCallContext) => unknown;
}

const OWNER_MISMATCH: ActionAvailability = {
  available: false, code: "actions.owner_mismatch", reason: "Caller is not the owner of this plugin's local data", text_key: "common.error.owner-only",
};

/**
 * The Host hands on an answer that does not fit its `output_schema` and only notes it in its call log: the work is done and may have been
 * paid for (decision 70). Nobody reads that log in a test, so here the same check, by the Host's own compiler, fails the call.
 */
function assertFitsOutput(view: ActionView, output: unknown): void {
  const schema = view.action.output_schema;
  if (!schema) return;
  const fits = compileActionSchema(schema);
  if (fits(output)) return;
  const detail = (fits.errors ?? []).map(error => `${error.instancePath || "/"} ${error.keyword}`).join(", ");
  throw new ActionError("actions.output_invalid", `Action output failed validation: ${view.capability_id}: ${detail}`, { text_key: "common.error.internal" });
}

/**
 * Decision 85 zero-builtin-plugin in-memory host harness for fast, physically isolated plugin & module unit tests.
 *
 * Mounts ONLY the plugins explicitly supplied in `options.plugins` (never boots `local-host` or unrelated built-in plugins).
 * Any invocation targeting an unmounted plugin or unstubbed action fails immediately with `ISOLATED_HOST_CROSS_PLUGIN_DENIED`,
 * preventing cross-plugin test breakage ("edit A breaks B").
 *
 * What is mounted runs on the Host's own `ActionService` (`packages/kernel`), so declarations, visibility, audiences, permissions, read-only
 * calls, availability, project scope and input are judged by the code that judges them in the app, and a green test means the same there.
 * Three things stand in for parts of the Host that are not here: the plugin's `permissions` for the permission service, `ownerActorId` for the
 * person who installed it, and a call to anything not mounted, which this harness refuses itself.
 */
export function createIsolatedPluginHarness(options: IsolatedPluginHarnessOptions = {}): IsolatedPluginHarness {
  const plugins = options.plugins ?? [];
  const stubs = [...options.stubs ?? [], ...(options.context ? contextStubs(options.context) : [])];
  const defaultCaller = options.defaultCaller ?? DEFAULT_CALLER;

  const mountedIds = new Set<string>();
  const stores = new Map<string, Map<string, unknown>>();
  const emitted: Array<{ readonly pluginId: string; readonly event: string; readonly payload: unknown }> = [];
  const mounted = new Map<string, MountedAction>();
  const views: ActionView[] = [];

  const mount = (action: MountedAction) => {
    const key = keyOf(action.view.provider.provider_id, action.view.capability_id);
    if (mounted.has(key)) throw new Error(`Duplicate isolated action view: ${key}`);
    mounted.set(key, action);
    views.push(action.view);
  };
  const availabilityOf = (view: ActionView): ActionAvailability => view.availability ?? { available: true };

  for (const plugin of plugins) {
    if (mountedIds.has(plugin.id)) {
      throw new Error(`Duplicate isolated plugin id: ${plugin.id}`);
    }
    mountedIds.add(plugin.id);
    stores.set(plugin.id, new Map<string, unknown>());
    const ownerActorId = plugin.ownerActorId ?? options.ownerActorId;
    for (const declared of plugin.actions) {
      const provider_id = providerIdOf(declared) ?? plugin.id;
      const view = { ...declared, provider: declared.provider?.provider_id ? declared.provider : { provider_id, title: provider_id, kind: "plugin" as const, plugin_id: plugin.id } };
      mount({ view,
        availability: caller => view.action.owner_only && (!ownerActorId || caller.actor_id !== ownerActorId) ? OWNER_MISMATCH : availabilityOf(view),
        run: (input, caller) => plugin.invoke({ capability_id: view.capability_id, provider_id }, input, callFieldsFor(caller, "plugin"), runtimeFor(plugin, caller)) });
    }
  }
  for (const stub of stubs) {
    mount({ view: stub.view, availability: () => availabilityOf(stub.view), run: (input, caller) => stub.invoke(input, caller) });
  }

  // In the app the permission service answers whether a plugin may call an action; here the permissions its test gave it do.
  const service = new ActionService(undefined, {
    pluginPermits: (caller, definition) => definition.action.permissions.every(permission => caller.permissions.includes(permission)),
  });
  for (const providerId of new Set(views.map(view => view.provider.provider_id))) {
    const actions = [...mounted.values()].filter(action => action.view.provider.provider_id === providerId);
    service.registerProvider({
      provider: actions[0]!.view.provider,
      definitions: actions.map(({ view }) => ({ capability_id: view.capability_id, operation: view.operation, action: view.action })),
      handlers: actions.map(({ view, availability, run }) => ({ capability_id: view.capability_id, availability,
        handle: async (caller, input) => {
          const output = await run(input, caller);
          assertFitsOutput(view, output);
          return output;
        } })),
    });
  }

  const actions: ActionClient = {
    discover: async caller => service.discoverAsync(caller),
    discoverOne: async (caller, reference) => service.discoverOneAsync(caller, reference),
    invoke: async (caller, reference, input) => {
      if (!actionViewFor(views, reference)) {
        throw new IsolatedHostBoundaryError(
          `Isolated plugin harness refused unmounted action ${keyOf(reference.provider_id, reference.capability_id)}. Mounted plugins: [${[...mountedIds].join(", ")}]. ` +
            `Pass an explicit stub in createIsolatedPluginHarness({ stubs }) if this boundary call is intentional.`,
        );
      }
      return service.invoke(caller, reference, input);
    },
  };

  const runtimeFor = (plugin: IsolatedPluginDefinition, caller: ActionCallContext): IsolatedPluginRuntime => {
    const pluginCaller = derivePluginCaller(plugin, caller);
    return {
      pluginId: plugin.id,
      storage: stores.get(plugin.id)!,
      emit: (event, payload) => {
        emitted.push({ pluginId: plugin.id, event, payload });
      },
      actions: bindActionClient(actions, () => pluginCaller),
    };
  };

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

/** A test double of `ActionClient` written with `discover` and `invoke` only: `discoverOne` reads its own `discover`. */
export function fakeActionClient(client: Omit<ActionClient, "discoverOne"> & Partial<Pick<ActionClient, "discoverOne">>): ActionClient {
  return { ...client, discoverOne: client.discoverOne
    ?? (async (caller: ActionCallContext, reference: ActionReference) => actionViewFor(await client.discover(caller), reference)) };
}

/** A test double of `BoundActionClient` written with `discover` and `invoke` only: `discoverOne` reads its own `discover`. */
export function fakeBoundActionClient(client: Omit<BoundActionClient, "discoverOne"> & Partial<Pick<BoundActionClient, "discoverOne">>): BoundActionClient {
  return { ...client, discoverOne: client.discoverOne ?? (async reference => actionViewFor(await client.discover(), reference)) };
}

export { actionViewFor };
