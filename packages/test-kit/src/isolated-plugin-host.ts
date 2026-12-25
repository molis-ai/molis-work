import { callFieldsFor } from "@molis-ai/molis-work-contracts/platform/action-call-fields";
import { isDeepStrictEqual } from "node:util";
import {
  ActionError,
  actionErrorFromAvailability,
  actionReachesAudience,
  actionViewFor,
  bindActionClient,
  isReadOnlyEffects,
  LOCAL_PERSON_ACTOR_ID,
  type ActionCallContext,
  type ActionClient,
  type ActionReference,
  type ActionView,
  type BoundActionClient,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_CONTEXT_ITEM_IDS, PLUGIN_CONTEXT_PROVIDER_ID, pluginContextActions, pluginTurnAction, type PluginContextItem, type PluginContextValue, type PluginTurnFacts } from "@molis-ai/molis-work-contracts/platform/plugin-context";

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

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function resolveJsonPointer(root: unknown, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined;
  const segments = ref.slice(2).split("/").map(part => part.replace(/~1/g, "/").replace(/~0/g, "~"));
  let current: unknown = root;
  for (const segment of segments) {
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) return undefined;
      current = current[index];
    } else if (isPlainObject(current) && Object.hasOwn(current, segment)) {
      current = current[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

function matchesSchemaType(type: string, value: unknown): boolean {
  switch (type) {
    case "string": return typeof value === "string";
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "integer": return typeof value === "number" && Number.isInteger(value);
    case "boolean": return typeof value === "boolean";
    case "null": return value === null;
    case "array": return Array.isArray(value);
    case "object": return isPlainObject(value);
    default: return true;
  }
}

function validateSchemaNode(
  schema: unknown,
  value: unknown,
  root: unknown,
  path: string,
  seen: WeakMap<object, WeakSet<object>>,
): string | null {
  if (schema === true || schema === undefined) return null;
  if (schema === false) return `${path} is disallowed`;
  if (!isPlainObject(schema)) return null;

  if (typeof schema.$ref === "string") {
    const target = resolveJsonPointer(root, schema.$ref);
    if (target !== undefined) {
      if (isPlainObject(value) || Array.isArray(value)) {
        const active = seen.get(schema) ?? new WeakSet<object>();
        if (active.has(value)) return null;
        active.add(value);
        seen.set(schema, active);
        try {
          const refError = validateSchemaNode(target, value, root, path, seen);
          if (refError) return refError;
        } finally {
          active.delete(value);
        }
      } else {
        const refError = validateSchemaNode(target, value, root, path, seen);
        if (refError) return refError;
      }
    }
  }

  if (schema.nullable === true && value === null) return null;

  if (Array.isArray(schema.allOf)) {
    for (const branch of schema.allOf) {
      const error = validateSchemaNode(branch, value, root, path, seen);
      if (error) return error;
    }
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    if (!schema.anyOf.some(branch => validateSchemaNode(branch, value, root, path, seen) === null)) {
      return `${path} does not match any allowed schema`;
    }
  }
  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    const matches = schema.oneOf.filter(branch => validateSchemaNode(branch, value, root, path, seen) === null).length;
    if (matches !== 1) return `${path} must match exactly one allowed schema (matched ${matches})`;
  }
  if (schema.not !== undefined && validateSchemaNode(schema.not, value, root, path, seen) === null) {
    return `${path} matches a disallowed schema`;
  }
  if (schema.if !== undefined) {
    const cond = validateSchemaNode(schema.if, value, root, path, seen) === null;
    if (cond && schema.then !== undefined) {
      const error = validateSchemaNode(schema.then, value, root, path, seen);
      if (error) return error;
    } else if (!cond && schema.else !== undefined) {
      const error = validateSchemaNode(schema.else, value, root, path, seen);
      if (error) return error;
    }
  }

  if (Object.hasOwn(schema, "const") && !isDeepStrictEqual(schema.const, value)) {
    return `${path} must equal ${JSON.stringify(schema.const)}`;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some(entry => isDeepStrictEqual(entry, value))) {
    return `${path} must be one of the declared enum values`;
  }

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some(type => typeof type === "string" && matchesSchemaType(type, value))) {
      return `${path} must match type ${types.join("|")}`;
    }
  }

  if (typeof value === "string") {
    const length = Array.from(value).length;
    if (typeof schema.minLength === "number" && length < schema.minLength) return `${path} is shorter than minLength ${schema.minLength}`;
    if (typeof schema.maxLength === "number" && length > schema.maxLength) return `${path} exceeds maxLength ${schema.maxLength}`;
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value)) return `${path} does not match pattern ${schema.pattern}`;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    if (typeof schema.minimum === "number") {
      if (schema.exclusiveMinimum === true ? value <= schema.minimum : value < schema.minimum) {
        return `${path} must be ${schema.exclusiveMinimum === true ? ">" : ">="} ${schema.minimum}`;
      }
    }
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
      return `${path} must be > ${schema.exclusiveMinimum}`;
    }
    if (typeof schema.maximum === "number") {
      if (schema.exclusiveMaximum === true ? value >= schema.maximum : value > schema.maximum) {
        return `${path} must be ${schema.exclusiveMaximum === true ? "<" : "<="} ${schema.maximum}`;
      }
    }
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) {
      return `${path} must be < ${schema.exclusiveMaximum}`;
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) return `${path} has fewer than minItems ${schema.minItems}`;
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) return `${path} exceeds maxItems ${schema.maxItems}`;
    const prefixItems = Array.isArray(schema.prefixItems) ? schema.prefixItems : Array.isArray(schema.items) ? schema.items : undefined;
    const restSchema = prefixItems
      ? (Array.isArray(schema.prefixItems) ? schema.items : schema.additionalItems)
      : schema.items;
    for (let i = 0; i < value.length; i++) {
      const itemSchema = prefixItems && i < prefixItems.length ? prefixItems[i] : restSchema;
      if (itemSchema !== undefined) {
        const error = validateSchemaNode(itemSchema, value[i], root, `${path}[${i}]`, seen);
        if (error) return error;
      }
    }
  }

  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (typeof schema.minProperties === "number" && keys.length < schema.minProperties) return `${path} has fewer than minProperties ${schema.minProperties}`;
    if (typeof schema.maxProperties === "number" && keys.length > schema.maxProperties) return `${path} exceeds maxProperties ${schema.maxProperties}`;
    if (Array.isArray(schema.required)) {
      for (const req of schema.required) {
        if (typeof req === "string" && !Object.hasOwn(value, req)) {
          return `${path} is missing required property "${req}"`;
        }
      }
    }
    const properties = isPlainObject(schema.properties) ? schema.properties : {};
    const patternProperties = isPlainObject(schema.patternProperties)
      ? Object.entries(schema.patternProperties).map(([pattern, sub]) => [new RegExp(pattern), sub] as const)
      : [];
    for (const key of keys) {
      const childPath = path === "$" ? `$.${key}` : `${path}.${key}`;
      let matched = false;
      if (Object.hasOwn(properties, key)) {
        matched = true;
        const error = validateSchemaNode(properties[key], value[key], root, childPath, seen);
        if (error) return error;
      }
      for (const [regex, sub] of patternProperties) {
        if (regex.test(key)) {
          matched = true;
          const error = validateSchemaNode(sub, value[key], root, childPath, seen);
          if (error) return error;
        }
      }
      if (!matched && schema.additionalProperties !== undefined) {
        const error = validateSchemaNode(schema.additionalProperties, value[key], root, childPath, seen);
        if (error) return error;
      }
    }
  }

  return null;
}

function assertMatchesSchema(schema: unknown, value: unknown, side: "input" | "output"): void {
  if (schema === undefined) return;
  const error = validateSchemaNode(schema, value, schema, "$", new WeakMap());
  if (!error) return;
  throw new ActionError(`actions.${side}_invalid`, `Action ${side} failed validation: ${error}`, {
    text_key: side === "input" ? "common.error.invalid" : "common.error.internal",
  });
}

function isQueryOnlyAllowed(view: ActionView): boolean {
  return view.operation === "query" && view.action.effect === "read" && view.action.execution?.cost !== "metered";
}

function matchesAllowedAction(list: readonly ActionReference[], view: ActionView): boolean {
  const providerId = viewProviderId(view);
  const system = view.provider?.kind === "system";
  return list.some(ref => ref.capability_id === view.capability_id && (ref.provider_id ? ref.provider_id === providerId : system));
}

function assertAllowedEffects(caller: ActionCallContext, view: ActionView): void {
  const allowed = caller.allowed_effects;
  if (!allowed) return;
  const effect = view.action.effect;
  if (!effect || !allowed.includes(effect) || (isReadOnlyEffects(allowed) && view.action.execution?.cost === "metered")) {
    throw new ActionError("actions.forbidden", "Read-only callback attempted a write or a metered action", { text_key: "common.error.forbidden" });
  }
}

function isVisibleToCaller(view: ActionView, caller: ActionCallContext): boolean {
  if (!caller.actor_id) return false;
  if (view.provider?.project_id && view.provider.project_id !== caller.project_id) return false;
  if (!actionReachesAudience(view.action, caller.audience)) return false;
  if ((view.action.permissions ?? []).some(permission => !caller.permissions.includes(permission))) return false;
  if (caller.query_only && !isQueryOnlyAllowed(view)) return false;
  if (caller.allowed_actions && !matchesAllowedAction(caller.allowed_actions, view)) return false;
  return true;
}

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

/**
 * Decision 85 zero-builtin-plugin in-memory host harness for fast, physically isolated plugin & module unit tests.
 *
 * Mounts ONLY the plugins explicitly supplied in `options.plugins` (never boots `local-host` or unrelated built-in plugins).
 * Any invocation targeting an unmounted plugin or unstubbed action fails immediately with `ISOLATED_HOST_CROSS_PLUGIN_DENIED`,
 * preventing cross-plugin test breakage ("edit A breaks B").
 *
 * Enforces ActionService contract checks by default: caller identity, availability, project scope, audiences, permissions,
 * `owner_only`, input/output schemas, construct-time duplicate action view rejection, and Host-derived plugin principal on `runtime.actions`.
 */
export function createIsolatedPluginHarness(options: IsolatedPluginHarnessOptions = {}): IsolatedPluginHarness {
  const plugins = options.plugins ?? [];
  const stubs = [...options.stubs ?? [], ...(options.context ? contextStubs(options.context) : [])];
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
      const kExact = exactKeyForView(view);
      if (pluginHandlers.has(kExact) || stubHandlers.has(kExact)) {
        throw new Error(`Duplicate isolated action view: ${kExact}`);
      }
      views.push(view);
      pluginHandlers.set(kExact, { plugin, view });
    }
  }

  for (const stub of stubs) {
    const kExact = exactKeyForView(stub.view);
    if (pluginHandlers.has(kExact) || stubHandlers.has(kExact)) {
      throw new Error(`Duplicate isolated action view: ${kExact}`);
    }
    views.push(stub.view);
    stubHandlers.set(kExact, stub);
  }

  const actions: ActionClient = fakeActionClient({
    discover: async caller => views.filter(view => isVisibleToCaller(view, caller)).map(view => ({ ...view })),
    invoke: async (caller, reference, input) => {
      caller.signal?.throwIfAborted();
      const selected = actionViewFor(views, reference);
      const kExact = selected ? exactKeyForView(selected) : exactKey(reference);
      const mounted = selected && pluginHandlers.get(kExact);
      const stub = selected && stubHandlers.get(kExact);
      if (!selected || (!mounted && !stub)) {
        throw new IsolatedHostBoundaryError(
          `Isolated plugin harness refused unmounted action ${kExact}. Mounted plugins: [${[...mountedIds].join(", ")}]. ` +
            `Pass an explicit stub in createIsolatedPluginHarness({ stubs }) if this boundary call is intentional.`,
        );
      }

      if (!caller.actor_id) {
        throw new ActionError("actions.unauthenticated", "Missing trusted caller identity", { text_key: "common.error.forbidden" });
      }
      if (selected.availability && !selected.availability.available) {
        throw actionErrorFromAvailability(selected.availability);
      }
      if (selected.provider?.project_id && selected.provider.project_id !== caller.project_id) {
        throw new ActionError("actions.scope_mismatch", "Action outside the current project scope", { text_key: "common.error.forbidden" });
      }
      if (!actionReachesAudience(selected.action, caller.audience)) {
        throw new ActionError("actions.forbidden", "Action not visible to caller", { text_key: "common.error.forbidden" });
      }
      if ((selected.action.permissions ?? []).some(permission => !caller.permissions.includes(permission))) {
        throw new ActionError("actions.forbidden", "Caller lacks required permissions", { text_key: "common.error.forbidden" });
      }
      if (caller.query_only && !isQueryOnlyAllowed(selected)) {
        throw new ActionError("actions.forbidden", "Action not visible to caller", { text_key: "common.error.forbidden" });
      }
      if (caller.allowed_actions && !matchesAllowedAction(caller.allowed_actions, selected)) {
        throw new ActionError("actions.forbidden", "Action not visible to caller", { text_key: "common.error.forbidden" });
      }
      assertAllowedEffects(caller, selected);
      if (selected.action.scope === "project" && !caller.project_id) {
        throw new ActionError("actions.project_required", "Project scope required", {
          text_key: "workbench.project-navigation.choose-molis-work-project-first",
        });
      }
      if (selected.action.owner_only) {
        const ownerActorId = mounted?.plugin.ownerActorId ?? options.ownerActorId;
        if (!ownerActorId || caller.actor_id !== ownerActorId) {
          throw new ActionError("actions.owner_mismatch", "Caller is not the owner of this plugin's local data", {
            text_key: "common.error.owner-only",
          });
        }
      }

      assertMatchesSchema(selected.action.input_schema, input, "input");
      caller.signal?.throwIfAborted();

      const output = mounted
        ? await mounted.plugin.invoke(reference, input, caller, runtimeFor(mounted.plugin, caller))
        : await stub!.invoke(input, caller);

      assertMatchesSchema(selected.action.output_schema, output, "output");
      return output;
    },
  });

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
