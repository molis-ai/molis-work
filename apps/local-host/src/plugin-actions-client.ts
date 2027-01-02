import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { type ActionAudience, type ActionAvailability, type ActionCallContext, type ActionClient, type ActionDefinition, ActionError, type ActionInvokeTransport, type ActionNamedSkills, type ActionReference, bindActionClient, type HostOfferedOriginalFile, type HostOfferedOriginalInput, requireSynchronous, type RetainedActionAuthority } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller, LocalHostProjectClient } from "@molis-ai/molis-work-contracts/platform/app-host";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginActionClient, PluginExecutionControl, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { assertCapturedPluginActionCurrent, assertPluginRoutePermissions, currentPluginInvocation, enclosingPluginsOf, forModelOf, inPluginInstance, insideOpenPluginCall, markPluginActionChecked, pluginHoldsNow, pluginInvocationReadOnly, withPluginPermissionChecks, workBehind } from "@molis-ai/molis-work-plugin-runtime";
import { type EntryMessage, entryUserAction } from "./entry-user-action.js";
import { type HostActionClient, matchingActions, resolveForCall } from "./local-host-project-line.js";
import { routedMaterialLinks } from "./material-entry.js";
import { declaresActionDelegation, pluginActionDirectory } from "./plugin-action-delegation.js";
import type { PluginContextReader, PluginContextValue } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import { activeLocale, captureWebSessionAuthority } from "@molis-ai/molis-work-host-base";
import { checkedReference, invokePluginQuery, pluginActionDependencies, pluginActionProvider, pluginActionView } from "./plugin-action-query.js";
import { ACTIONS_DELEGATE_PERMISSION, artifactReadCallers, carriedPermissions, notePageCommand, routedPluginCaller } from "./plugin-callers.js";
import { requestHost } from "./web-http.js";

type CommandPage = { readonly plugin_id: string; readonly origin_page?: string; readonly pressed?: boolean };
const pageCommands = new WeakMap<NonNullable<ActionCallContext["validate_authority"]>, CommandPage>();

/** Only the direct invocation through this routed client owns the page echo. Nested calls get their own control. */
function pageCommandClient(client: HostActionClient, page: CommandPage): HostActionClient {
  return {
    discover: caller => client.discover(caller),
    discoverOne: (caller, reference) => client.discoverOne(caller, reference),
    resolveForCall: (caller, reference) => resolveForCall(client, caller, reference),
    async invoke(caller, reference, input) {
      const guard = caller.validate_authority;
      if (!guard) return client.invoke(caller, reference, input);
      pageCommands.set(guard, { plugin_id: page.plugin_id, origin_page: page.origin_page });
      try { return await client.invoke(caller, reference, input); }
      finally { pageCommands.delete(guard); }
    },
  };
}

export function commandFromPluginPage(caller: Pick<ActionCallContext, "validate_authority">, plugin: string | undefined): CommandPage | undefined {
  const page = caller.validate_authority && pageCommands.get(caller.validate_authority);
  return page?.plugin_id === plugin ? page : undefined;
}

/** Controls issued to the plugin by this Host expire with their original request. */
const routedControls = new WeakMap<PluginExecutionControl, { readonly client: ActionClient; readonly caller?: ActionCallContext; readonly context_reader?: PluginContextReader; ended: boolean; original_file?: HostOfferedOriginalFile; original_input?: Omit<HostOfferedOriginalInput, "action">; named_skills?: readonly SkillSelection[]; original_action?: ActionReference; sent_by_page?: ActionCallContext["sent_by_page"] }>();
/** Whether `value` is a Host-issued routed request control (`projectRouteControl`), used to preserve identity across the ExtensionHost IPC bridge. */
export const isRoutedControl = (value: unknown): value is PluginExecutionControl =>
  typeof value === "object" && value !== null && routedControls.has(value as PluginExecutionControl);
const ended = () => new ActionError("actions.cancelled", "The project request has ended", { text_key: "common.error.cancelled" });

/**
 * Notes on the control the Host made for a route request the one original file the person gave the Host's entry in it. Only the entry
 * that dispatched the route calls this, with a file it read from the request itself; a control the Host did not make (a plugin's own,
 * a copy of one) is not in the table and takes nothing, and nothing a plugin passes in a body, query or action input can reach here.
 */
export function offerRoutedOriginalFile(control: PluginExecutionControl, file: HostOfferedOriginalFile | undefined): void {
  const routed = routedControls.get(control);
  if (routed && file) routed.original_file = file;
}

/** Only the trusted paste request binds a URL. The action and plugin receive no token they can reuse. */
export function offerRoutedMaterialLink(control: PluginExecutionControl, installId: string, url: string): void {
  if (!/^https?:\/\//iu.test(url)) return;
  const route = routedControls.get(control);
  const caller = route?.caller;
  if (route && !route.ended && caller?.user_action && caller.audience === "user" && isDirectHuman(caller) && caller.principal.kind === "human" && ["workbench", "desktop"].includes(caller.principal.entry)) {
    routedMaterialLinks.set(Object.freeze(caller.user_action), { installId, url });
  }
}

/** The protected HTTP entry alone offers original text; plugin-created/copied controls cannot carry it. */
export function offerRoutedOriginalInput(control: PluginExecutionControl, input: Omit<HostOfferedOriginalInput, "action">): void {
  const routed = routedControls.get(control);
  if (routed && !routed.ended) routed.original_input = Object.freeze({ ...input });
}

/**
 * What the person's page sent in this request, as the Host read it: the plugin's own actions it calls can be asked whether some words were in it.
 * `pressed`: the shell saw the person press or type in that page for it. Without that it may be the page's own doing, and nobody's words.
 */
export function offerRoutedBody(control: PluginExecutionControl, body: unknown, pressed: boolean): void {
  const routed = routedControls.get(control);
  if (routed && !routed.ended && pressed) routed.sent_by_page = words => hasValue(body, words.trim());
}
const hasValue = (body: unknown, words: string): boolean => typeof body === "string" ? words !== "" && body.trim() === words
  : typeof body === "object" && body !== null && Object.values(body).some(one => hasValue(one, words));

/**
 * The protected HTTP entry alone offers the page's named Skills (§2.3), already narrowed to the routed installation's own; like the
 * original text, they go only to the first own action the route calls, and a control the Host did not make takes nothing.
 */
export function offerRoutedNamedSkills(control: PluginExecutionControl, refs: readonly SkillSelection[]): void {
  const routed = routedControls.get(control);
  if (routed && !routed.ended) routed.named_skills = Object.freeze(structuredClone([...refs]));
}

/**
 * A Home instance's route called in a project: the Host resolved and checked the project from the page's path before this, `client` is
 * the Host's action client for that project (the Home client refuses a caller that names one), and `current` checks again, before
 * each write, that the project is still there and still shows the plugin. The project lasts as long as the request: once `end` is called,
 * a call with this control is refused, never run as the person's own.
 * With the person's `caller`, this is the page's entry (PG-029): the plugin's own actions it calls carry `user_action` with source `web`,
 * one message per request, given here and nowhere else; what the caller or the route's body says about it is not read.
 */
export function projectRouteControl(control: Omit<PluginExecutionControl, "project_id">, projectId: string | null, client: ActionClient,
  current: () => Promise<void>, caller: ActionCallContext | undefined, message: EntryMessage, page?: CommandPage,
  options?: { readonly skipCurrentInBeforeEffect?: boolean; readonly context_reader?: PluginContextReader }): { control: PluginExecutionControl; end(): void } {
  // The page's entry is the person (a human principal, as the Host's own `/api` exits sign it) and the act it names is the one message
  // this request carries: a retry with the same one-time key reports the same act, and only the whole-confirmation control flags the
  // whole being confirmed. Plugins' bodies, queries and own callers never decide this.
  const context_reader = options?.context_reader ?? caller?.context_reader;
  const state = { client: page ? pageCommandClient(client, page) : client, caller: caller && { ...caller, ...(context_reader ? { context_reader } : {}), user_action: entryUserAction("web", projectId ?? "home", message) },
    ...(context_reader ? { context_reader } : {}), ended: false };
  const asked = page && state.caller?.user_action?.message_ref;
  const unnote = asked ? notePageCommand(asked, page.plugin_id, page.pressed === true) : undefined;
  const routed: PluginExecutionControl = Object.freeze({ ...control, ...(projectId ? { project_id: projectId } : {}),
    beforeEffect: async () => {
      if (state.ended) throw ended();
      await control.beforeEffect();
      if (!options?.skipCurrentInBeforeEffect) await current();
      if (state.ended) throw ended();
    },
    assert_authority_current: () => {
      if (state.ended) throw ended();
      control.assert_authority_current?.();
    },
    retainBackgroundAuthority: control.retainBackgroundAuthority ? () => {
      if (state.ended) throw ended();
      return kept(control.retainBackgroundAuthority!(), current);
    } : undefined });
  routedControls.set(routed, state);
  const end = () => {
    state.ended = true;
    if (state.caller) routedMaterialLinks.delete(state.caller.user_action);
    unnote?.();
  };
  return { control: routed, end };
}

/**
 * The project a call runs in: the instance's own, or, for a Home instance, the one the Host put on the route's control. A project on
 * any other control is not the Host's word and is not read: plugins pass their caller on as the control, and it names a project too.
 */
function callScope(instanceProject: string | undefined, instanceClient: ActionClient, control: PluginExecutionControl | undefined)
  : { project_id: string | null; client: ActionClient; caller?: ActionCallContext; context_reader?: PluginContextReader; original_file?: HostOfferedOriginalFile; originalInput?(action: ActionReference): HostOfferedOriginalInput | undefined;
    namedSkills?(action: ActionReference): readonly SkillSelection[] | undefined; sent_by_page?: ActionCallContext["sent_by_page"] } {
  const routed = control ? routedControls.get(control) : undefined;
  if (!routed) return { project_id: instanceProject ?? null, client: instanceClient };
  if (routed.ended) throw ended();
  if (instanceProject !== undefined && instanceProject !== control?.project_id) throw new ActionError("actions.forbidden", "Call project does not match the plugin instance", { text_key: "common.error.forbidden" });
  // Both envelopes bind to the first own action the route calls with either one present; every other call gets neither.
  const bound = (action: ActionReference) => {
    if (routed.ended) throw ended();
    routed.original_action ??= Object.freeze({ ...action });
    return JSON.stringify(routed.original_action) === JSON.stringify(action);
  };
  return { project_id: control?.project_id ?? null, client: routed.client, caller: routed.caller, context_reader: routed.context_reader, original_file: routed.original_file,
    originalInput: action => {
      if (routed.ended) throw ended();
      if (!routed.original_input || !bound(action)) return undefined;
      return Object.freeze({ ...routed.original_input, action: routed.original_action! });
    },
    namedSkills: action => routed.named_skills && bound(action) ? routed.named_skills : undefined, ...(routed.sent_by_page ? { sent_by_page: routed.sent_by_page } : {}) };
}

/**
 * The Host's synchronous check whether an action is registered and ready in the activation's project, asked for a plugin
 * (`LocalHostProjectClient.availability` with `consumer: "plugin"`). A Home activation has none.
 */
export type PluginDependencyCheck = (reference: ActionReference) => ActionAvailability;

/** The project client's check, asked for a plugin. */
export function hostDependencyCheck(client: Pick<LocalHostProjectClient, "availability">): PluginDependencyCheck {
  return reference => client.availability(reference, { consumer: "plugin" });
}

type HostActionsOptions = {
  /** Keeps another plugin of this partition running until released, starting it when it is asleep. */
  startPeer?(pluginId: string): Promise<{ release(): void } | undefined>;
  projectReaders?: import("./action-words.js").ActionLocaleReaders;
  client: ActionClient; actor_id: string; project_id?: string; assertActive(): void; pluginCaller: HostPluginCaller;
  dependencyCheck?: PluginDependencyCheck;
};

const sameCapability = (left: ActionReference, right: ActionReference) => left.capability_id === right.capability_id;

function buildOwnActionCaller(
  context: PluginStartContext,
  manifest: PluginManifest,
  options: HostActionsOptions,
  required: readonly ActionReference[],
  projectId: string | null,
  outer?: ReturnType<typeof currentPluginInvocation>,
): ActionCallContext {
  options.assertActive();
  const assertAuthority = (reference?: ActionReference, requiredPermissions?: readonly string[]) => {
    options.assertActive();
    for (const permission of requiredPermissions ?? []) context.requireGrant(permission);
    if (reference) {
      const action = manifest.actions?.find(item => sameCapability(item, reference));
      if (!action) throw new ActionError("actions.forbidden", "Plugin did not declare this action", { text_key: "common.error.forbidden" });
      for (const permission of action.action.permissions) context.requireGrant(permission);
    }
    assertCapturedPluginActionCurrent(outer, context);
  };
  return {
    actor_id: outer?.caller.actor_id ?? options.actor_id, project_id: projectId,
    ...(outer ? { audit_actor_id: outer.caller.audit_actor_id, runtime_session_id: outer.caller.runtime_session_id, runtime_memory: outer.caller.runtime_memory, context_reader: outer.caller.context_reader, sent_by_page: outer.caller.sent_by_page } : {}),
    // How the outer call came stays with it (C-05): a delegated or judgment call that passes through the plugin's own action is still
    // delegated or a judgment call, never the person acting directly (`isDirectHuman`).
    ...(outer?.caller.delegated_by !== undefined ? { delegated_by: outer.caller.delegated_by } : {}),
    ...(outer?.caller.delegated_audience !== undefined ? { delegated_audience: outer.caller.delegated_audience } : {}),
    // So do the plugins it came through (C-11, 统筹 12-05 security review): the plugin's own action, run as this plugin inside another
    // plugin's call, still answers to that plugin and to those before it.
    ...enclosingPluginsOf(outer?.caller, options.pluginCaller.plugin_id), ...workBehind(outer?.caller), ...forModelOf(outer?.caller),
    ...(outer?.caller.judgment_use !== undefined ? { judgment_use: outer.caller.judgment_use } : {}),
    // The principal follows the outer call like its audience (113 W1-e); with none, the plugin's own code made the call.
    audience: outer?.caller.audience ?? "user", principal: outer?.caller.principal ?? { kind: "plugin", plugin_uuid: options.pluginCaller.plugin_id }, permissions: carriedPermissions(context.grants, permission => pluginHoldsNow(context, permission)), query_only: pluginInvocationReadOnly(outer), signal: outer?.signal, locale: activeLocale() ?? undefined,
    allowed_actions: [...(manifest.actions ?? []).map(action => ({ ...action, provider_id: context.provider_id })), ...required],
    validate_authority: assertAuthority, assert_authority_current: assertAuthority,
  };
}

function buildDependencyActionCaller(
  context: PluginStartContext,
  options: HostActionsOptions,
  projectId: string | null,
  outer: ReturnType<typeof currentPluginInvocation>,
  pin?: ActionReference,
): ActionCallContext {
  options.assertActive();
  // Another plugin whose call this plugin's running action serves stays in the question (C-11, 统筹 12-05 security review): what that action
  // names is asked of it too, so this plugin's holding is not lent to it one call deeper. A person's, Agent's or workflow's call adds none.
  const enclosing = enclosingPluginsOf(outer?.caller, options.pluginCaller.plugin_id);
  const assertAuthority = () => { options.assertActive(); assertCapturedPluginActionCurrent(outer, context); };
  return {
    // Background work its command accepted belongs to that operation still, though the call itself has answered (OCL-08).
    ...(outer?.caller.call_id ? { call_id: outer.caller.call_id } : {}),
    actor_id: options.actor_id, project_id: projectId, audience: "plugin", principal: { kind: "plugin", plugin_uuid: options.pluginCaller.plugin_id }, permissions: carriedPermissions(context.grants, permission => pluginHoldsNow(context, permission)),
    host_plugin: routedPluginCaller(options.pluginCaller, projectId), plugin_install_id: context.install_id, query_only: pluginInvocationReadOnly(outer), signal: outer?.signal, locale: activeLocale() ?? undefined,
    ...(pin ? { allowed_actions: [pin] } : {}),
    ...enclosing, ...workBehind(outer?.caller), ...forModelOf(outer?.caller), ...artifactReadCallers(outer?.caller, options.pluginCaller),
    validate_authority: assertAuthority, assert_authority_current: assertAuthority,
  };
}

// An original file reaches only this installation's own actions, from the route that carried it; the original text and the named
// Skills only the exact own action they were bound to.
function buildOfferedActionEnvelope(
  context: PluginStartContext,
  scope: Pick<ReturnType<typeof callScope>, "original_file" | "originalInput" | "namedSkills" | "sent_by_page">,
  action?: ActionReference,
) {
  const input = action && scope.originalInput?.(action);
  const refs = action && scope.namedSkills?.(action);
  const named: ActionNamedSkills | undefined = action?.provider_id !== undefined && refs ? Object.freeze({ install_id: context.install_id,
    action: Object.freeze({ capability_id: action.capability_id, provider_id: action.provider_id }), from: "page" as const, refs }) : undefined;
  return { ...(scope.original_file?.install_id === context.install_id ? { original_file: scope.original_file } : {}),
    original_input: input?.install_id === context.install_id ? input : undefined, named_skills: named, ...(scope.sent_by_page ? { sent_by_page: scope.sent_by_page } : {}) };
}

function buildRoutedActionsClient(
  context: PluginStartContext,
  manifest: PluginManifest,
  options: HostActionsOptions,
  required: readonly ActionReference[],
  scope: ReturnType<typeof callScope>,
  definition: ActionDefinition,
  outer: ReturnType<typeof currentPluginInvocation>,
) {
  const actionRef = { capability_id: definition.capability_id, provider_id: context.provider_id };
  if (!scope.caller) {
    return bindActionClient(scope.client, () => {
      const ownCaller = buildOwnActionCaller(context, manifest, options, required, scope.project_id, outer);
      return { ...ownCaller, ...(ownCaller.context_reader === undefined && scope.context_reader ? { context_reader: scope.context_reader } : {}),
        ...artifactReadCallers(outer?.caller, options.pluginCaller), ...buildOfferedActionEnvelope(context, scope, actionRef) };
    });
  }
  const caller = scope.caller;
  // The plugin answers for its own action's permissions. What a nested call adds is the person's to hold, checked by the person's own
  // caller, only when the plugin holds `actions:delegate`: it reaches those targets as the person through its directory anyway (user
  // decision 2026-10-20). Without it, every permission a nested call carries must be the plugin's too.
  const delegates = declaresActionDelegation(manifest) && pluginHoldsNow(context, ACTIONS_DELEGATE_PERMISSION);
  const check = (permissions: readonly string[] = []) => {
    options.assertActive();
    for (const permission of [...definition.action.permissions, ...(delegates ? [] : permissions)]) context.requireGrant(permission);
    assertCapturedPluginActionCurrent(outer, context);
  };
  return bindActionClient(scope.client, () => ({ ...caller, ...(caller.context_reader === undefined && scope.context_reader ? { context_reader: scope.context_reader } : {}), ...artifactReadCallers(caller, options.pluginCaller), ...buildOfferedActionEnvelope(context, scope, actionRef), query_only: pluginInvocationReadOnly(outer) ?? caller.query_only,
    validate_authority: async reference => {
      check();
      if (definition.action.scope === "project" && !caller.project_id) throw new ActionError("actions.project_required", "Action requires a project", { text_key: "workbench.project-navigation.choose-molis-work-project-first" });
      await caller.validate_authority?.(reference); check();
    },
    assert_authority_current: (reference, permissions) => { check(permissions); requireSynchronous(caller.assert_authority_current?.(reference, permissions)); },
  }));
}

/** One action binding for project and Home activations; identity and authority come from the Host. */
export function pluginHostActions(context: PluginStartContext, manifest: PluginManifest, options: HostActionsOptions): PluginActionClient {
  const required = (manifest.actions ?? []).flatMap(action => action.action.required_actions ?? [])
    .map(reference => ({ capability_id: reference.capability_id, ...(reference.provider_id ? { provider_id: reference.provider_id } : {}) }));
  const ownProvider = context.provider_id;
  // A command that returned passed every check of the call it was made in: from then on that call may keep a job (PG-038).
  const passed = <Output>(outer: ReturnType<typeof currentPluginInvocation>, definition: ActionDefinition, output: Output): Output => {
    if (definition.operation === "command") markPluginActionChecked(outer);
    return output;
  };
  /**
   * Whose call the plugin's call to its own action is (PG-028): the route's, when the Host routed it; the outer action's, inside one;
   * the person's page request inside a route; the installation's own (`plugin`) anywhere else, `start` and a timer a call left behind.
   */
  const ownAudience = (outer: ReturnType<typeof currentPluginInvocation>): ActionAudience =>
    outer ? outer.caller.audience : insideOpenPluginCall() ? "user" : "plugin";
  const ownActions = (scope: { project_id: string | null; client: ActionClient; original_file?: HostOfferedOriginalFile }, outer?: ReturnType<typeof currentPluginInvocation>) =>
    bindActionClient(scope.client, () => ({ ...buildOwnActionCaller(context, manifest, options, required, scope.project_id, outer), ...artifactReadCallers(outer?.caller, options.pluginCaller), ...buildOfferedActionEnvelope(context, scope),
      ...(outer?.caller.audience === "plugin" && inPluginInstance(outer, context)
        // Carrying this plugin's issued caller, the call is this plugin's: its principal is this plugin (113 W1-e, checked with the caller).
        ? { host_plugin: routedPluginCaller(options.pluginCaller, scope.project_id), plugin_install_id: context.install_id,
          principal: { kind: "plugin" as const, plugin_uuid: options.pluginCaller.plugin_id } } : {}) }));
  return {
    availability: reference => {
      const check = options.dependencyCheck;
      if (!check) return { available: false, code: "actions.dependency_unknown", reason: "Dependency check is not configured", text_key: "common.error.unavailable" };
      try { options.assertActive(); } catch { return { available: false, code: "actions.provider_stopped", reason: "Plugin instance stopped", text_key: "common.error.plugin-unavailable" }; }
      return check(reference);
    },
    discover: async () => {
      const outer = currentPluginInvocation();
      const own = outer && inPluginInstance(outer, context) ? outer : undefined, plugin = own?.caller.audience === "plugin" ? own : undefined;
      // A Home instance answers each call in the caller's project, so its own actions are found there, not in the Home catalog.
      return (await ownActions({ project_id: own?.caller.project_id ?? options.project_id ?? null, client: options.client }, plugin).discover())
        .filter(view => view.provider.plugin_install_id === context.install_id);
    },
    discoverOne: async reference => {
      const outer = currentPluginInvocation();
      const own = outer && inPluginInstance(outer, context) ? outer : undefined, plugin = own?.caller.audience === "plugin" ? own : undefined;
      const actions = ownActions({ project_id: own?.caller.project_id ?? options.project_id ?? null, client: options.client }, plugin);
      const view = await actions.discoverOne({ ...reference, provider_id: reference.provider_id ?? ownProvider });
      return view && view.provider.plugin_install_id === context.install_id ? view : undefined;
    },
    invokeQuery: (reference, input) => invokePluginQuery(context, manifest, options, reference, input),
    ...(declaresActionDelegation(manifest) ? { directory: pluginActionDirectory(context, manifest, options) } : {}),
    dependencies: pluginActionDependencies(context, manifest, options),
    invoke: <Input, Output>(definition: ActionDefinition<Input, Output>, input: Input, control?: PluginExecutionControl, transport?: ActionInvokeTransport) => withPluginPermissionChecks(context, async () => {
      const outer = currentPluginInvocation(), job = outer && "job" in outer ? outer : undefined;
      // A job's calls are the installation's own, in the job's project (PG-038): never a request's, whose control names its person.
      if (job && control && routedControls.has(control)) throw new ActionError("actions.forbidden", "Background job cannot use request controls", { text_key: "common.error.forbidden" });
      // A nested call keeps the captured project and actor, while its grants and allowed actions remain the plugin's own.
      const scope = job ? { project_id: job.caller.project_id, client: options.client } : outer
        ? { project_id: outer.caller.project_id, client: options.client }
        : callScope(options.project_id, options.client, control), projectId = scope.project_id;
      const own = manifest.actions?.find(action => sameCapability(action, definition));
      options.assertActive();
      for (const permission of own?.action.permissions ?? []) context.requireGrant(permission);
      // A call whose audience is `plugin` (the outer call is a plugin's, or there is none) goes the way a job's does, below: with the Host's
      // issued caller, as the installation itself, never as a caller shaped here to look like the person. A control the Host routed is the
      // person's request (a route, or a page action, whose control names no caller); `callScope` has already refused one whose request ended.
      const ownCaller = (control !== undefined && routedControls.has(control)) || ownAudience(outer) !== "plugin";
      // A caller can forward cancellation and checks. Only the live Host scope supplies language.
      const trustedControl = control && { ...control, locale: activeLocale() ?? undefined };
      if (own && !job && ownCaller) return passed(outer, own, await buildRoutedActionsClient(context, manifest, options, required, scope, own, outer).invoke(own, input, trustedControl, transport) as Output);
      // Inside a job the installation's own actions too are reached as the plugin audience, not as the person who kept the job.
      const providerId = own ? ownProvider : await pluginActionProvider(scope.client, { ...buildDependencyActionCaller(context, options, projectId, outer), ...(control?.signal ? { signal: control.signal } : {}) }, definition);
      options.assertActive();
      const pinned = { ...definition, provider_id: providerId };
      // What the person is working on stays readable for what this call causes (`context.*`): from the action it is made in, or the page request.
      const context_reader = outer ? outer.caller.context_reader : ("context_reader" in scope ? scope.context_reader : undefined) ?? ("caller" in scope ? scope.caller?.context_reader : undefined);
      return passed(outer, definition, await bindActionClient(scope.client, () => ({ ...buildDependencyActionCaller(context, options, projectId, outer,
        own ? { capability_id: own.capability_id, provider_id: providerId } : undefined), context_reader })).invoke(pinned, input, trustedControl, transport));
    }),
  };
}

/** Lazily prepare system providers before either read-only discovery or execution. */
export function withPreparedActions(client: HostActionClient, prepare: (caller: ActionCallContext) => Promise<void>,
  refuse: (caller: ActionCallContext, reference: ActionReference, error: unknown) => Promise<never>): HostActionClient {
  const ready = async (caller: ActionCallContext) => { caller.signal?.throwIfAborted(); await prepare(caller); caller.signal?.throwIfAborted(); };
  return {
    discover: async caller => { await ready(caller); return client.discover(caller); },
    discoverMatching: async (caller, select) => { await ready(caller); return matchingActions(client, caller, select); },
    discoverOne: async (caller, reference) => {
      await ready(caller);
      return client.discoverOne(caller, reference);
    },
    resolveForCall: async (caller, reference) => { await ready(caller); return resolveForCall(client, caller, reference); },
    invoke: async (caller, capability, input) => {
      try { await ready(caller); }
      catch (error) { return refuse(caller, capability, error); }
      return client.invoke(caller, capability, input);
    },
  };
}

/** Use the raw Host clients: preparing Home plugins here would make discovery during start wait on its own startup. */
export function homePluginActions(host: Pick<import("./local-host.js").LocalHost<unknown>, "projects" | "actionClient" | "homeActionClient">): HostActionClient {
  const client = (caller: ActionCallContext) => {
    if (!caller.project_id) return host.homeActionClient();
    const project = host.projects().find(row => row.project_id === caller.project_id && row.state !== "closing");
    if (!project) throw new ActionError("actions.scope_mismatch", "Delegated query has no open project runtime", { text_key: "common.error.forbidden" });
    return host.actionClient(project);
  };
  return {
    discover: caller => client(caller).discover(caller),
    discoverOne: (caller, reference) => client(caller).discoverOne(caller, reference),
    resolveForCall: (caller, reference) => resolveForCall(client(caller), caller, reference),
    invoke: (caller, reference, input) => client(caller).invoke(caller, reference, input),
  };
}

/** A route's kept authority, and any reached from it, with the plugin's own route check. */
function kept(authority: RetainedActionAuthority, current: () => void | Promise<void>): RetainedActionAuthority {
  return Object.assign(async () => { await authority(); await current(); authority.assertCurrent(); }, {
    assertCurrent: authority.assertCurrent,
    ...(authority.signal ? { signal: authority.signal } : {}),
    ...(authority.dispose ? { dispose: authority.dispose } : {}),
    ...(authority.forTargets ? { forTargets: (...asked: Parameters<NonNullable<RetainedActionAuthority["forTargets"]>>) => kept(authority.forTargets!(...asked), current) } : {}),
  });
}

/** HTTP binds the local owner, page language and request lifetime; accepted background work retains installation authority. */
export function pluginRouteControl(signal: AbortSignal, assertCurrent: () => void, assertRequestCurrent?: () => void): PluginExecutionControl {
  const sessionCurrent = captureWebSessionAuthority();
  const check = () => { requireSynchronous(assertCurrent(), "Final route authorization must be synchronous"); assertPluginRoutePermissions(); };
  const request = () => { sessionCurrent(); signal.throwIfAborted(); check(); requireSynchronous(assertRequestCurrent?.(), "Request authorization must be synchronous"); };
  // What it says holds for whatever the accepted work calls: which targets the person reaches is their own caller's to answer (`boundBackgroundAuthority`).
  const background = (): RetainedActionAuthority => Object.assign(async () => { check(); }, { assertCurrent: check, forTargets: () => { check(); return background(); } });
  return { signal, locale: activeLocale() ?? undefined, beforeEffect: async () => { request(); }, assert_authority_current: request,
    retainBackgroundAuthority: () => { request(); return background(); } };
}

/** Whether a same-origin workbench URL points at `pluginId`'s own stage, side panel, block on the home or opened surface. */
export function isPluginPageUrl(page: URL, pluginId: string): boolean {
  const encoded = encodeURIComponent(pluginId);
  const pathname = page.pathname.replace(/^\/projects\/[^/]+(?=\/|$)/u, "") || "/";
  return pathname === `/plugins/${pluginId}`
    || pathname === `/plugins/${encoded}`
    || ["side", "home-view"].some(place => pathname.startsWith(`/${place}/${pluginId}/`) || pathname.startsWith(`/${place}/${encoded}/`))
    || page.searchParams.get("openPlugin") === pluginId
    || page.searchParams.get("openSurface") === pluginId;
}

export type PageContextReaderOptions =
  | ((page: URL) => string | null)
  | {
      readonly titleOf?: (page: URL) => string | null;
      /** Current project's working folder, resolved lazily on read. */
      readonly workspace?: PluginContextReader["workspace"];
      /** Fallback page fact when `Referer` is absent or cross-origin, only when the Host directly knows the bound plugin page. */
      readonly fallbackPage?: PluginContextReader["page"];
      readonly selection?: PluginContextReader["selection"];
      readonly object?: PluginContextReader["object"];
      readonly work?: PluginContextReader["work"];
    };

/**
 * The page a route was called from, as the browser's same-origin Referer reports it: a client report that does not prove what was on
 * screen. Home and project routes report it alike (a plugin that moved into partitions in batch 108 still records where an entry came from).
 * Also carries optional live project workspace and other request-scoped context facts without retaining `IncomingMessage` in closures.
 */
export function pageContextReader(request: IncomingMessage, url: URL, options: PageContextReaderOptions = () => null): PluginContextReader | undefined {
  const titleOf = typeof options === "function" ? options : (options.titleOf ?? (() => null));
  const workspace = typeof options === "function" ? undefined : options.workspace;
  const fallbackPage = typeof options === "function" ? undefined : options.fallbackPage;
  const selection = typeof options === "function" ? undefined : options.selection;
  const object = typeof options === "function" ? undefined : options.object;
  const work = typeof options === "function" ? undefined : options.work;
  let refererPage: PluginContextValue<"page"> | undefined;
  if (typeof request.headers.referer === "string") {
    try {
      const parsed = new URL(request.headers.referer);
      if (parsed.protocol === url.protocol && parsed.host === requestHost(request)) {
        refererPage = { url: parsed.pathname, title: titleOf(parsed), provenance: "client_reported" };
      }
    } catch { /* A Referer that is not a URL names no page. */ }
  }
  const page: PluginContextReader["page"] | undefined = refererPage ? () => refererPage : fallbackPage;
  if (!page && !workspace && !selection && !object && !work) return undefined;
  return {
    ...(page ? { page } : {}),
    ...(workspace ? { workspace } : {}),
    ...(selection ? { selection } : {}),
    ...(object ? { object } : {}),
    ...(work ? { work } : {}),
  };
}

export type PageActionRequest = {
  origin_page?: string;
  /** The shell saw the person press or type in the page for this. It tells only whose words the input holds; it approves nothing. */
  pressed?: boolean;
  reference: ActionReference;
  input: unknown;
  mode?: "availability";
  project_id: string | null;
  signal: AbortSignal;
  assertCurrent(): void;
  beforeEffect(): Promise<void>;
  beforeBackgroundEffect(): Promise<void>;
  /** The person whose page this is, as the Host's own local entry builds them. Read only for a plugin that holds `actions:delegate` (S-43). */
  person?(): Promise<ActionCallContext>;
  /** Request-scoped `system.context` facts (`page`, `workspace`, etc.) from the Host entry (`S-plugin-context`). */
  readonly context_reader?: PluginContextReader;
  /** It was a query, which can write nothing (`pluginInvocationReadOnly`): no reason to sync. */
  changedNothing?(): void;
};

type PageActionOptions = {
  client: ActionClient;
  actions: PluginActionClient | undefined;
  caller: HostPluginCaller;
  provider: string;
  /** Optional fallback project working-folder lookup when `request.context_reader` omits `workspace`. */
  workspace?(projectId: string): PluginContextValue<"workspace"> | null | Promise<PluginContextValue<"workspace"> | null>;
};

/** Resolve public metadata under the installation's grants, then use its existing Runtime action client. */
export function pluginPageActions(manifest: PluginManifest, context: PluginStartContext, options: PageActionOptions) {
  return async (request: PageActionRequest): Promise<unknown> => {
    const reference = checkedReference(request.reference);
    const own = manifest.actions?.find(action => action.capability_id === reference.capability_id);
    if (own && reference.provider_id && reference.provider_id !== options.provider)
      throw new ActionError("actions.forbidden", "Action does not belong to this plugin", { text_key: "common.error.forbidden" });
    if (!options.actions) throw new ActionError("actions.unavailable", "Plugin action service is unavailable", { text_key: "common.error.unavailable" });
    const check = (_reference?: ActionReference, permissions: readonly string[] = []) => {
      request.assertCurrent();
      for (const permission of permissions) context.requireGrant(permission);
    };
    const roleRefs: ActionReference[] = own?.action.required_roles?.length
      ? (await options.client.discover({ actor_id: options.caller.actor_id, project_id: request.project_id, permissions: carriedPermissions(context.grants, permission => pluginHoldsNow(context, permission)), audience: "user", principal: { kind: "plugin", plugin_uuid: options.caller.plugin_id }, signal: request.signal }))
        .filter(candidate => own.action.required_roles!.some(role => candidate.action.input_type === role.input_type && candidate.action.output_type === role.output_type))
        .map(candidate => actionReferenceOf(candidate))
      : [];
    const caller: ActionCallContext = { actor_id: options.caller.actor_id, project_id: request.project_id, permissions: carriedPermissions(context.grants, permission => pluginHoldsNow(context, permission)),
      // The page is the plugin's own script, so the Host cannot prove a person clicked: the principal is always the plugin (113 W1-e).
      // Calling its own action keeps the person's audience (what the action is offered to); another plugin's is a plugin call (P3).
      audience: own ? "user" : "plugin", principal: { kind: "plugin", plugin_uuid: options.caller.plugin_id }, signal: request.signal, locale: activeLocale() ?? undefined,
      ...(!own ? { host_plugin: routedPluginCaller(options.caller, request.project_id), plugin_install_id: context.install_id } : {}),
      // Another provider's action is the permission service's answer for this plugin (batch 113 P 0a). Finding it names no list: an entry with
      // no provider matches only the Host's own (system) providers; the call below is pinned to the exact provider found.
      ...(own ? { allowed_actions: [{ ...reference, provider_id: options.provider }, ...(own.action.required_actions ?? []), ...roleRefs] } : {}),
      validate_authority: async () => { await request.beforeEffect(); check(); }, assert_authority_current: check };
    await request.beforeEffect();
    const view = await pluginActionView(options.client, caller, { ...reference, ...(own ? { provider_id: options.provider } : {}) });
    await request.beforeEffect();
    check(undefined, own ? view.action.permissions : []);
    if (request.mode === "availability") return view.availability;
    // The page's call of this installation's own action is the person's, as it is on the plugin's own routes: what the action then
    // reaches through its directory is checked against the person, never against the page. Only for an installation the person granted
    // `actions:delegate` (user decision 2026-11-14, S-43); any other page keeps running with the installation's grants alone.
    const person = own && request.person && declaresActionDelegation(manifest) && pluginHoldsNow(context, ACTIONS_DELEGATE_PERMISSION)
      ? await request.person() : undefined;
    if (person) { await request.beforeEffect(); check(undefined, view.action.permissions); }
    const fallbackWorkspace: PluginContextReader["workspace"] | undefined = request.project_id && options.workspace
      ? () => options.workspace!(request.project_id!) : undefined;
    const context_reader: PluginContextReader | undefined = request.context_reader
      ? (fallbackWorkspace && !request.context_reader.workspace ? { ...request.context_reader, workspace: fallbackWorkspace } : request.context_reader)
      : fallbackWorkspace ? { workspace: fallbackWorkspace } : undefined;
    const routedPerson = person && context_reader ? { ...person, context_reader } : person;
    const pageControl = pluginRouteControl(request.signal, options.caller.assertActive, request.assertCurrent);
    const route = projectRouteControl({ ...pageControl, beforeEffect: async () => {
      await request.beforeEffect();
      await pageControl.beforeEffect();
    } },
      request.project_id, options.client, request.beforeBackgroundEffect, routedPerson, { id: randomUUID() }, { plugin_id: manifest.plugin_uuid, origin_page: request.origin_page },
      { skipCurrentInBeforeEffect: true, ...(context_reader ? { context_reader } : {}) });
    offerRoutedBody(route.control, request.input, request.pressed === true);
    try {
      const result = await options.actions.invoke({ capability_id: view.capability_id, provider_id: view.provider.provider_id,
        operation: view.operation, action: view.action }, request.input, route.control);
      await request.beforeEffect();
      if (view.operation === "query") request.changedNothing?.();
      return result;
    } finally { route.end(); }
  };
}
