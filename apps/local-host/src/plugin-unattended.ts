import { CHARACTER_PLUGIN_ID, characterRoleActions } from "@molis-ai/molis-work-contracts/modules/characters";
import { ActionError, requireSynchronous, type ActionCallContext, type ActionClient, type ActionDefinition, type ActionReference, type RetainedActionAuthority } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginContextReader, PluginContextValue } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import { capability, permissionScopeKey, subjectKeyOf, unattendedWorkId, type PermissionGrantRecord, type PermissionScope, type PermissionSubject } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginManifest, PluginStartContext, PluginUnattendedClient, UnattendedCoverage } from "@molis-ai/molis-work-contracts/platform/plugin";
import { currentPluginInvocation, outsidePluginAction, workBehind } from "@molis-ai/molis-work-plugin-runtime";
import type { LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import { runBackgroundWorkIn } from "./product-home.js";
import { type openForReading, type ProjectReading, readingCaller, readKey } from "./unattended-reading.js";

// Work with nobody there (decision 119, S-unattended-work): what a person let run by itself is one grant under `workflow:<plugin_uuid>:<id>`,
// written from the platform's own card (`plugin-grant-card-http.ts`) and by nothing else. The Host then calls the plugin's own command as that work. Everything it
// does goes through the ordinary chain, as a caller of the `workflow` audience that is no person: the kernel refuses it deletions and sends
// (S-irreversible-callers), and its background work asks this grant again for every target (S-43).

const off = () => new ActionError("actions.forbidden", "This work is not turned on to run by itself", { text_key: "workbench.unattended.error.off" });
const narrow = () => new ActionError("actions.forbidden", "Work with nobody there cannot list what other plugins offer", { text_key: "workbench.unattended.error.narrow", recovery: "ask_person" });
const beyond = () => new ActionError("actions.forbidden", "This work was not turned on for that action", { text_key: "workbench.unattended.error.beyond", recovery: "ask_person" });

/** Whom such work is to the permission service, by its full name (`unattendedWorkId`). */
export const unattendedSubject = (workId: string): PermissionSubject => ({ kind: "workflow", workflowId: workId });
const scopeOf = (projectId: string): PermissionScope => ({ kind: "partition", partitionId: projectId });

/** The allow that stands in this project for the work of this full name, when it is this plugin's. */
export function unattendedGrant(service: Pick<LocalPermissionService, "listGrantsSync">, projectId: string, pluginUuid: string, workId: string): (PermissionGrantRecord & { readonly coverage: Readonly<Record<string, unknown>> & UnattendedCoverage }) | undefined {
  const rows = service.listGrantsSync({ scopeKey: permissionScopeKey(scopeOf(projectId)), subjectKey: subjectKeyOf(unattendedSubject(workId)), capabilityPrefix: capability.runsByItself });
  if (rows.some(row => row.effect === "deny")) return undefined;
  const found = rows.find(row => row.effect === "allow" && row.capability === capability.runsByItself), coverage = found?.coverage as UnattendedCoverage | undefined;
  return found && coverage?.plugin_uuid === pluginUuid ? { ...found, coverage: coverage as never } : undefined;
}

/** Aborts once what the person let run under this full name here is taken back, whoever does its work by then (C-09); `ended` lets go of the watch. */
export const unattendedTakenBack = (service: Pick<LocalPermissionService, "revocationSignal">, projectId: string, workId: string, ended: AbortSignal): AbortSignal =>
  service.revocationSignal({ scopeKey: permissionScopeKey(scopeOf(projectId)), subjectKey: subjectKeyOf(unattendedSubject(workId)), capability: capability.runsByItself }, ended);

export interface UnattendedOptions {
  /** The Home, whose language last used is the one such work speaks: nobody has a page open. */
  readonly home: string;
  readonly client: ActionClient;
  readonly project_id: string;
  readonly permissions: () => LocalPermissionService | undefined;
  assertActive(): void;
  /** Keeps a plugin of this partition running until released, starting it when it is asleep. */
  startPeer?(pluginId: string): Promise<{ release(): void } | undefined>;
  /** Whether a plugin that is on in this partition declares it, up or not (`declaredHere`). */
  declared?(reference: ActionReference): Promise<boolean>;
  /** Keeps up what there is to read in this partition (`openForReading`); none where nothing runs per partition. */
  openForReading?(granted: ProjectReading, offered: Parameters<typeof openForReading>[3]): ReturnType<typeof openForReading>;
  /** Current project's working folder, resolved lazily when a plugin inside this workflow run reads `context.workspace.read`. */
  workspace?(): PluginContextValue<"workspace"> | null | Promise<PluginContextValue<"workspace"> | null>;
}

/** `services.unattended`; none for a plugin that declares nothing a person could let run by itself. */
export function pluginUnattendedFor(manifest: PluginManifest, context: PluginStartContext, options: UnattendedOptions): PluginUnattendedClient | undefined {
  if (!manifest.actions?.some(({ action }) => action.trusted_grant)) return undefined;
  const grantOf = (id: string) => { const service = options.permissions(); return service && unattendedGrant(service, options.project_id, manifest.plugin_uuid, unattendedWorkId(manifest.plugin_uuid, id)); };
  return Object.freeze<PluginUnattendedClient>({
    standing: id => {
      options.assertActive();
      const grant = grantOf(id);
      return grant ? { version: grant.coverage.version, since: grant.createdAt } : null;
    },
    async run<Input, Output>(id: string, version: string, command: ActionDefinition<Input, Output>, input: Input) {
      options.assertActive();
      const own = manifest.actions?.find(action => action.capability_id === command.capability_id && action.operation === "command");
      const service = options.permissions(), grant = grantOf(id);
      if (!own) throw beyond();
      if (!service || !grant || grant.coverage.version !== version) throw off();
      const reference = { capability_id: own.capability_id, provider_id: context.provider_id };
      const name = unattendedWorkId(manifest.plugin_uuid, id), outer = currentPluginInvocation()?.caller;
      const caller = unattendedCaller({ ...options, id: name, grant, own: { reference, effect: own.action.effect, permissions: own.action.permissions }, service, current: () => grantOf(id) });
      // What set it off goes on with it: it is asked for outside every call from here on. Begun again as its last time ends, it is not set off by what
      // had set that off: something else may have changed since, the person's own hand included.
      const behind = outer?.principal.kind === "workflow" && outer.principal.workflow_id === name ? {} : workBehind(outer);
      // Its own instance stays up for as long as the call runs, and whatever work the call accepted.
      const held = await options.startPeer?.(manifest.plugin_uuid);
      caller.hold(held);
      try { return await outsidePluginAction(() => runBackgroundWorkIn(options.home, locale => options.client.invoke({ ...caller.context, ...behind, locale }, reference, input))) as Output; }
      finally { caller.answered(); }
    },
    withdraw: async id => {
      options.assertActive();
      const grant = grantOf(id);
      if (grant) await options.permissions()!.endUnattended(grant.grantId);
    },
  });
}

interface UnattendedCall extends UnattendedOptions {
  /** Its full name. */
  readonly id: string;
  readonly grant: PermissionGrantRecord & { readonly coverage: UnattendedCoverage };
  readonly own: { readonly reference: Required<Pick<ActionReference, "capability_id">> & { readonly provider_id: string }; readonly effect: string; readonly permissions: readonly string[] };
  readonly service: LocalPermissionService;
  current(): (PermissionGrantRecord & { readonly coverage: UnattendedCoverage }) | undefined;
}

/** The one caller such work has: the grant's actions and the command itself, as they were agreed to, for as long as the grant stands. */
function unattendedCaller(call: UnattendedCall) {
  const { grant, own, service } = call, { uses, asks } = grant.coverage;
  const reached = [{ action: own.reference, effect: own.effect, permissions: own.permissions }, ...uses];
  const permissions = Object.freeze([...new Set(reached.flatMap(use => use.permissions))]);
  // What it stops at for the person can be seen, so that its step can say what waits; `useOf` answers for none of it.
  const allowed_actions = Object.freeze([...reached, ...asks.map(action => ({ action }))].map(({ action }) => Object.freeze({ capability_id: action.capability_id, provider_id: action.provider_id })));
  const useOf = (reference: ActionReference) => reached.find(({ action }) => action.capability_id === reference.capability_id && (!reference.provider_id || action.provider_id === reference.provider_id)) ?? (() => { throw beyond(); })();
  // Taken back and given again at once is still taken back for what was under way (C-09).
  const epoch = service.revocationEpoch(), scopeKey = permissionScopeKey(grant.scope);
  const standing = () => {
    call.assertActive();
    const now = call.current();
    if (!now || service.revokedSince(epoch, scopeKey, grant.subjectKey, capability.runsByItself) || now.coverage.version !== grant.coverage.version) throw off();
  };
  /** An action that does more now than the card said is not the one the person agreed to. */
  const asAgreed = async (reference: ActionReference) => {
    const use = useOf(reference), view = await call.client.discoverOne(context, use.action);
    if (view && (view.action.effect !== use.effect || !view.action.permissions.every(permission => use.permissions.includes(permission)))) throw beyond();
  };
  let lease: { release(): void } | undefined, users = 1;
  const done = () => { if (--users === 0) { lease?.release(); lease = undefined; } };
  const retain = (references: readonly ActionReference[], additional: readonly string[] = []): RetainedActionAuthority => {
    if (!additional.every(permission => permissions.includes(permission))) throw beyond();
    references.forEach(useOf);
    standing();
    const ended = new AbortController(), revoked = service.revocationSignal({ scopeKey, subjectKey: grant.subjectKey, capability: capability.runsByItself }, ended.signal);
    const stopped = new AbortController(), stop = () => stopped.abort(off());
    revoked.addEventListener("abort", stop, { once: true });
    users++;
    let disposed = false;
    const check = () => { stopped.signal.throwIfAborted(); standing(); };
    return Object.assign(async () => { check(); for (const reference of references) await asAgreed(reference); check(); }, {
      assertCurrent: check, signal: stopped.signal,
      dispose: () => { if (disposed) return; disposed = true; ended.abort(); revoked.removeEventListener("abort", stop); done(); },
      forTargets: (targets: readonly ActionReference[], options?: { readonly permissions?: readonly string[] }) => { check(); return retain(targets, options?.permissions); },
    });
  };
  const context_reader: PluginContextReader | undefined = call.workspace ? { workspace: () => call.workspace!() } : undefined;
  const context: ActionCallContext = {
    actor_id: subjectKeyOf(unattendedSubject(call.id)), project_id: call.project_id, audience: "workflow", principal: { kind: "workflow", workflow_id: call.id },
    permissions, allowed_actions,
    ...(context_reader ? { context_reader } : {}),
    // The accounts the card named for that exact action, and no other the person has connected since.
    account_visible: (account, action) => !!action && uses.some(use => use.account === account && readKey(use.action) === readKey(action)),
    kept_to_grant: { own: own.reference.provider_id, ...(call.declared ? { declared: call.declared } : {}), refusal: narrow },
    reads_through: async (caller, target, offered) => {
      const use = uses.find(({ action, reads_project }) => reads_project && readKey(action) === readKey(target)), { reads: granted, apart } = grant.coverage;
      if (!use || !granted || !call.openForReading) return undefined;
      const { reads, release } = await call.openForReading({ reads: granted, ...(apart ? { apart } : {}) }, offered);
      return { release, caller: readingCaller({ caller, target: use.action, permissions: use.permissions, reads }, beyond) };
    },
    // Nor another role than the ones its steps read through `characters.content.read`.
    role_visible: role => uses.some(use => use.action.capability_id === characterRoleActions.content.capability_id && use.action.provider_id === CHARACTER_PLUGIN_ID && use.role === role),
    validate_authority: async reference => { standing(); await asAgreed(reference); standing(); },
    validate_permissions: async required => { standing(); if (!required.every(permission => permissions.includes(permission))) throw beyond(); },
    assert_authority_current: (reference, required = []) => {
      requireSynchronous(standing());
      // What was agreed to for one action is not lent to another.
      const asked = reference ? useOf(reference).permissions : permissions;
      if (!required.every(permission => asked.includes(permission))) throw beyond();
    },
    retain_background_authority: retain,
  };
  return { context, hold: (held: { release(): void } | undefined) => { lease = held; }, answered: done };
}
