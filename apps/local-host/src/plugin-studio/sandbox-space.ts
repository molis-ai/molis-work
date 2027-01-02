import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { type ActionCallContext, ActionError, type ActionExecutionContext, type ActionMetadata, type ActionProviderRegistration, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { type PluginContribution, type PluginDefinition, pluginErrors, type PluginInstanceRecord, type PluginManifest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTarget } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { releaseHomeTables, runWithLocale, runWithRegisteredText, withBareLog } from "@molis-ai/molis-work-host-base";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { noticeWords } from "@molis-ai/molis-work-service-notifications";
import { openDueRegistry } from "@molis-ai/molis-work-service-scheduler";
import { assertContributionMatchesManifest, outsidePluginAction, platformClient, platformRefusal, pluginActionProvider } from "@molis-ai/molis-work-plugin-runtime";
import { pluginTextOwner, say } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { StudioSandboxKept } from "@molis-ai/molis-work-plugin-studio";
import { releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { createPluginUiClient, UiHost } from "@molis-ai/molis-work-ui-host";
import { watchServices } from "../extension-host/host-adapters.js";
import type { PluginPlatformHome } from "../home-side.js";
import { installedLocalePacks } from "../installed-code-definition.js";
import type { HostActionClient } from "../local-host-project-line.js";
import { pluginNotificationsFor } from "../notifications/plugins.js";
import { withPersonNotices } from "../notifications/person-notices.js";
import { pluginDueFor, pluginPersonSettingsFor } from "../partition-platform-services.js";
import { type PartitionPluginScope, partitionPluginScope } from "../partition-plugin-scope.js";
import { PartitionPrivateStorage } from "../partition-private-storage.js";
import { actionPermission, createHostPermissions, type EnabledPlugins, recordInstallConsent } from "../permission-host.js";
import { pluginHostActions, pluginPageActions } from "../plugin-actions-client.js";
import { pluginInteraction } from "../plugin-agent-service.js";
import { heldPermissions, issuePluginCaller } from "../plugin-callers.js";
import { openPartitionPluginDatabase } from "../plugin-home-database-client.js";
import { pluginRetrieval, vouchOwnerFiles } from "../plugin-host-services.js";
import { registerPluginAgentDefinitions } from "../plugin-instructions.js";
import { pluginModelFor } from "../plugin-model-service.js";
import { pluginOwnerFilesFor } from "../plugin-owner-files.js";
import { invalidationTarget } from "../shell-events.js";
import { withoutTextProblems } from "../ui-text-provider.js";
import { isWebLocale } from "../web-locale.js";
import { packageWords } from "./package-words.js";
import type { RoomPlatform, RoomPlugin } from "./sandbox-room.js";

/** The sandbox's own partition id: no real partition has it (a real one is a project id or `personal`). */
export const STUDIO_SANDBOX_PARTITION = "studio-sandbox";

export const sandboxStopped = () => pluginErrors.state_invalid("Studio sandbox stopped", { key: "workbench.plugin-studio.error.sandbox-stopped" });
/**
 * A sandbox library's scope in its temporary partition `data`: the library is `libraries/<plugin_uuid>.db` there, and any path the
 * library client is about to use is resolved as far as it exists and refused unless it stays inside `data` (C-03, S-studio-sandbox-contained).
 */
export function studioSandboxLibraryScope(data: string, pluginUuid: string, installId: string) {
  return {
    partition_id: STUDIO_SANDBOX_PARTITION, plugin_id: pluginUuid, install_id: installId, root: data,
    libraryPath: () => join(data, "libraries", `${pluginUuid}.db`),
    assertOwnPath: (candidate: string) => {
      let existing = candidate;
      while (lstatSync(existing, { throwIfNoEntry: false }) === undefined) existing = dirname(existing);
      const real = join(realpathSync(existing), relative(existing, candidate));
      if (real !== data && !real.startsWith(data + sep)) throw pluginErrors.declaration_invalid("Sandbox library path escapes its temporary partition", { key: "common.error.invalid" });
      return real;
    },
  };
}

const PERSON: PermissionCaller = { principal: { kind: "human", entry: "workbench" }, project_id: STUDIO_SANDBOX_PARTITION };

export const cancelled = () => new ActionError("actions.cancelled", "Sandbox call cancelled", { kind: "cancelled", text_key: "common.error.cancelled" });

/**
 * An action of the platform's with what a call of it goes by, and without what it says of the actions around it (how it is taken back, who shows what
 * it changed): those are not here. Everything in a sandbox is in its one project.
 */
const calledAlone = ({ title, description, kind, effect, audiences, permissions, explicit_plugin_permissions, subject_kinds, input_schema, output_schema, plugin, deletes, scheduling }: ActionMetadata): ActionMetadata =>
  ({ title, description, kind, effect, scope: "project", audiences, permissions, subject_kinds, input_schema, output_schema, ...(explicit_plugin_permissions ? { explicit_plugin_permissions } : {}),
    ...(plugin === undefined ? {} : { plugin }), ...(deletes === undefined ? {} : { deletes }), ...(scheduling ? { scheduling } : {}) });

/** What is done on a copy of the person's data is told nobody: neither a word that is missing nor, in the Host's log, what went wrong. */
export const quietly = <T>(work: () => T): T => withoutTextProblems(() => withBareLog(work));

/** The caller's own wait on `work`: cancelling ends it at once, whatever `work` is still waiting on (the queue, a start that hangs). */
export function raced<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) { work.catch(() => undefined); return Promise.reject(cancelled()); }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(cancelled());
    signal.addEventListener("abort", abort, { once: true });
    work.then(value => { signal.removeEventListener("abort", abort); resolve(value); },
      error => { signal.removeEventListener("abort", abort); reject(error); });
  });
}

/** The draft's plugin as it runs in a sandbox. */
export interface SandboxPlugin {
  readonly definition: PluginDefinition;
  readonly context: PluginStartContext;
  readonly contribution: PluginContribution;
}

interface Member extends EnabledPlugins {
  readonly definition: PluginDefinition;
  readonly context: PluginStartContext;
  contribution?: PluginContribution;
  page?: ReturnType<typeof pluginPageActions>;
  /** What a call of this plugin's went stale with, in the order it said so. */
  readonly invalidated: unknown[];
  readonly releases: Array<() => void>;
}

export interface SandboxSpaceOptions {
  /** The sandbox's own folder in the temporary partition: its libraries, and the notices nobody is told. */
  readonly data: string;
  readonly buildUuid: string;
  /** Whose model the sandboxed plugins ask; none leaves them without one, as on a computer where no model is set up. */
  readonly home?: PluginPlatformHome;
  /** A plugin said what went stale. */
  changed(pluginUuid: string, target: InvalidateTarget): void;
  /**
   * `data` is a copy of what the plugin keeps in this space of the person's (`sandbox-copy.ts`): it runs there as that space's, since what it
   * keeps names the space and the installation. Such a sandbox has no `home`, and so no model, but where the person tries the draft on a copy of
   * one of their spaces.
   */
  readonly copyOf?: { readonly partition_id: string; readonly install_id: string };
}

/**
 * One sandbox: the draft's plugin and what it can reach, apart from everything else (S-studio-sandbox-contained). Its calls go through an action
 * service of the sandbox's own, under the platform's own permission rules on a store in memory, where it holds what its Manifest declares as if
 * the person had agreed to its install sheet. So what a call is refused here it is refused once installed, and the other way round; and nothing
 * registered with the Host can be reached, because this service has never heard of it: only the draft's actions, and those of the plugins it
 * works with, which run in the sandbox's room (`SandboxRoom`).
 */
export class SandboxSpace {
  readonly #members = new Map<string, Member>();
  readonly #partition: string;
  readonly #permissions = createHostPermissions(undefined, { partition: id => id === this.#partition ? [...this.#members.values()] : [], home: () => undefined });
  readonly #actions = new ActionService(undefined, { pluginPermits: actionPermission(() => this.#permissions.service) });
  /** As the Host's own clients find an action: a plugin's availability runs in its worker, so a lookup waits for it. */
  readonly #client: HostActionClient = {
    // Asked for its own, it is told of all there are. Of what others offer, the list is short.
    discover: caller => { if (caller.allowed_actions === undefined) this.#lacked.add("actions"); return this.#actions.discoverAsync(caller); }, discoverOne: async (caller, reference) => this.#here(await this.#actions.discoverOneAsync(caller, reference)),
    resolveForCall: async (caller, reference) => this.#here(await this.#actions.lookupOneAsync(caller, reference, "call")), invoke: (caller, reference, input) => this.#actions.invoke(caller, reference, input),
  };
  readonly #storage: PartitionPrivateStorage;
  readonly #kept: StudioSandboxKept[] = [];
  readonly #beside: PluginManifest[] = [];
  /** The codes the plugins beside the draft refused with. */
  readonly #refusedBeside = new Set<string>();
  readonly #releases: Array<() => void> = [];
  #active = true;
  readonly #lacked = new Set<string>();

  constructor(private readonly options: SandboxSpaceOptions) {
    const { copyOf, data } = options;
    this.#partition = copyOf?.partition_id ?? STUDIO_SANDBOX_PARTITION;
    this.#storage = new PartitionPrivateStorage(copyOf ? { homeDirectory: data, partitionRoot: partitionRoot(data, copyOf.partition_id) } : { homeDirectory: null, partitionRoot: null });
  }

  /** Starts one plugin here, on a library of its own: an empty one, unless it takes the place of another version of itself. */
  async start(definition: PluginDefinition): Promise<SandboxPlugin> {
    const { manifest } = definition;
    const member = this.#member(definition);
    this.#members.set(manifest.plugin_uuid, member);
    try {
      await recordInstallConsent(this.#permissions.service, manifest, this.#partition, PERSON);
      // Its prompts are registered as an installed plugin's are, in a register that ends with the sandbox: the person's own never lists a draft.
      if (this.options.home && manifest.prompts?.length) {
        const withdraw = registerPluginAgentDefinitions({ ...this.options.home, directory: this.options.data }, definition, member.context.install_id);
        if (withdraw) member.releases.push(withdraw);
      }
      Object.assign(member.context, { services: this.#services(member) });
      const contribution = await this.#in(null, () => outsidePluginAction(() => definition.start(member.context)));
      if (!this.#active) throw sandboxStopped();
      // An installed plugin whose code does not deliver what its Manifest declares does not start; neither does this one.
      assertContributionMatchesManifest(manifest, contribution);
      member.contribution = contribution;
      member.releases.push(this.#actions.registerProvider(this.#provider(member, contribution)));
      return { definition, context: member.context, contribution };
    } catch (error) {
      // Closing stops whatever is here, one still starting included; a start that failed on its own is stopped here.
      if (this.#members.get(manifest.plugin_uuid) === member) { this.#members.delete(manifest.plugin_uuid); await end(member); }
      throw error;
    }
  }

  /** Another version of a plugin takes its place, or the same one starts again, on the library and the private values it left, as with an installed one. `meanwhile`: neither runs. */
  async replace(plugin: SandboxPlugin, definition: PluginDefinition, meanwhile?: () => void): Promise<SandboxPlugin> {
    const member = this.#members.get(plugin.context.plugin_id);
    this.#members.delete(plugin.context.plugin_id);
    if (member) await end(member);
    this.#assertActive();
    meanwhile?.();
    return this.start(definition);
  }

  /** The actions of a plugin that runs in the room: the draft finds them here as it would find them installed, and each call is handed on, until the answer is called. */
  offer({ manifest, call }: RoomPlugin): () => void {
    const { plugin_uuid } = manifest;
    this.#beside.push(manifest);
    const withdraw = this.#actions.registerProvider({
      provider: { provider_id: plugin_uuid, plugin_id: plugin_uuid, title: manifest.name, text_prefix: pluginTextOwner(manifest).prefix, kind: "plugin", project_id: this.#partition },
      // What it needs of others is there or not in the room, which answers for it on the call.
      definitions: (manifest.actions ?? []).map(definition => ({ ...definition, action: { ...definition.action, required_actions: undefined, required_roles: undefined } })),
      handlers: (manifest.actions ?? []).map(({ capability_id, action }) => action.effect === "external_send" ? { capability_id, handle: this.#keepSend(plugin_uuid, capability_id) }
        : { capability_id, handle: this.#handsOn((input, signal) => call(capability_id, input, signal)) }),
    });
    this.#releases.push(withdraw);
    return () => { withdraw(); this.#beside.splice(this.#beside.indexOf(manifest), 1); };
  }

  /** What the draft calls of the platform's own actions: found here under the platform's names and by its rules, and done by the platform of the room, never by the person's. */
  offerPlatform({ provider_id, title, actions }: RoomPlatform): void {
    const wanted = actions.filter(one => one.wanted);
    this.#releases.push(this.#actions.registerProvider({
      provider: { provider_id, title, kind: "system", project_id: this.#partition },
      definitions: wanted.map(({ capability_id, operation, action }) => ({ capability_id, operation, action: calledAlone(action) })),
      handlers: wanted.map(({ capability_id, call }) => ({ capability_id, handle: this.#handsOn((input, signal) => call(input, signal)) })),
    }));
  }

  /** A call that somebody in the room answers: what it is refused with there is theirs, and the draft that gives it only hands it on. */
  #handsOn(call: (input: unknown, signal?: AbortSignal) => Promise<unknown>) {
    return async (caller: ActionExecutionContext, input: unknown): Promise<unknown> => {
      await caller.beforeEffect();
      try { return await call(input, caller.signal); }
      catch (error) { if (error instanceof ActionError) this.#refusedBeside.add(error.code); throw error; }
    };
  }

  /** Whether a plugin beside the draft, or the platform, refused with this code: the draft that gives it only hands it on. */
  refusedBeside(code: string): boolean { return this.#refusedBeside.has(code); }

  /**
   * What a plugin here looked for since this was last asked and did not find, though the person's own space may have it: a service by its name (on a copy
   * alone), `actions` for what other plugins and the platform offer, `""` for a look at which services there are.
   */
  lacked(): readonly string[] { const said = [...this.#lacked]; this.#lacked.clear(); return said; }
  #here<T>(found: T | undefined): T | undefined { if (found === undefined) this.#lacked.add("actions"); return found; }

  /** One action, run as whoever tests the draft: `manifest` is that of the plugin whose action it is. */
  call(manifest: PluginManifest, call: { readonly capability_id: string; readonly input: unknown }, locale: string | null, signal?: AbortSignal): Promise<unknown> {
    return this.#in(locale, () => this.#actions.invoke(this.#tester(locale, signal), { capability_id: call.capability_id, provider_id: manifest.plugin_uuid }, call.input));
  }

  /** Whoever tests the draft, who may do here what the person may once it is installed: all that runs in this sandbox, and nothing else is in it. */
  #tester(locale: string | null, signal?: AbortSignal): ActionCallContext {
    const manifests = [...[...this.#members.values()].map(({ definition }) => definition.manifest), ...this.#beside];
    return {
      actor_id: LOCAL_PERSON_ACTOR_ID, project_id: this.#partition, audience: "user", principal: PERSON.principal,
      permissions: [...new Set(manifests.flatMap(({ permissions, actions }) => [...permissions.map(({ permission }) => permission), ...(actions ?? []).flatMap(({ action }) => action.permissions)]))], call_id: randomUUID(),
      ...(locale ? { locale } : {}), ...(signal ? { signal } : {}), assert_authority_current: () => this.#assertActive(),
    };
  }

  /** One call the draft's own page made, by the rules an installed page's call goes by. */
  pageCall(plugin: SandboxPlugin, call: { readonly capability_id: string; readonly provider_id?: string; readonly input: unknown }, locale: string | null, signal?: AbortSignal): Promise<unknown> {
    const { page } = this.#members.get(plugin.context.plugin_id)!;
    const current = async () => { signal?.throwIfAborted(); this.#assertActive(); };
    return this.#in(locale, () => page!({
      reference: { capability_id: call.capability_id, ...(call.provider_id === undefined ? {} : { provider_id: call.provider_id }) }, input: call.input,
      project_id: this.#partition, signal: signal ?? new AbortController().signal, assertCurrent: () => this.#assertActive(), beforeEffect: current, beforeBackgroundEffect: current,
      person: async () => this.#tester(locale, signal),
    }));
  }

  /** What went stale since `from`, for one plugin. */
  invalidated(plugin: SandboxPlugin): readonly unknown[] {
    return this.#members.get(plugin.context.plugin_id)?.invalidated ?? [];
  }

  /** What would have gone out or told the person something, in the words they would have read. */
  kept(locale: string | null): readonly StudioSandboxKept[] {
    const registry = openDueRegistry(this.options.data);
    let due: StudioSandboxKept[];
    try { due = registry.entries({ partition_id: this.#partition }).items.map(({ plugin_id, entry_key, due_at }) => ({ kind: "due", plugin_uuid: plugin_id, entry_key, due_at })); }
    finally { registry.close(); }
    const notices = withPersonNotices(this.options.data, false, ({ all }) => all.current()) ?? [];
    return [...this.#kept, ...due, ...[...notices].reverse().map(({ owner_id, content }): StudioSandboxKept => {
      const { text, detail } = noticeWords(content);
      return this.#in(locale, () => ({ kind: "notice", plugin_uuid: owner_id, title: this.#words(owner_id, text), ...(detail ? { body: this.#words(owner_id, detail) } : {}) }));
    })];
  }

  /** What a plugin here can do, each named as the person reads it. */
  offered(plugin: SandboxPlugin, locale: string | null): readonly { readonly capability_id: string; readonly title: string }[] {
    const { definition } = this.#members.get(plugin.context.plugin_id)!, words = packageWords(definition.manifest, installedLocalePacks(definition), locale);
    return (definition.manifest.actions ?? []).map(({ capability_id, action }) => ({ capability_id, title: words(action?.title ?? capability_id, action?.title_text) }));
  }

  /** One sentence of a plugin here, from the language files of its own package. */
  #words(pluginId: string, ref: OwnedTextRef): string {
    const reader = installedLocalePacks(this.#members.get(pluginId)!.definition);
    return "literal" in ref || !reader ? say.text(ref) : runWithRegisteredText(reader, () => say.text(ref));
  }

  /** Every plugin here loses its services at once (C-09), then its code stops, the draft's first; one that has not finished starting stops too. */
  async close(): Promise<void> {
    if (!this.#active) return;
    this.#active = false;
    const members = [...this.#members.values()].reverse();
    this.#members.clear();
    try { for (const member of members) await end(member); }
    finally {
      for (const item of this.#releases.splice(0)) item();
      this.#storage.close();
      this.#permissions.close();
      releaseHeldHomeSqlite(this.options.data);
      releaseHomeTables(this.options.data);
    }
  }

  /** Where a plugin's library is here, and the check that a path stays there. */
  #scope({ plugin_id, install_id }: PluginStartContext): PartitionPluginScope {
    const { copyOf, data } = this.options;
    return copyOf ? partitionPluginScope(data, copyOf.partition_id, plugin_id, install_id) : studioSandboxLibraryScope(data, plugin_id, install_id);
  }

  #assertActive(): void { if (!this.#active) throw platformRefusal(sandboxStopped()); }

  #in<T>(locale: string | null, run: () => T): T {
    const said = () => isWebLocale(locale) ? runWithLocale(locale, run) : run();
    return this.options.copyOf ? quietly(said) : said();
  }

  #member(definition: PluginDefinition): Member {
    const { manifest } = definition;
    const install_id = this.options.copyOf?.install_id ?? `${this.#partition}:${this.options.buildUuid}:${manifest.plugin_uuid}`, installation_generation = randomUUID();
    // The Manifest's own permissions, in memory for this sandbox only: never the person's grants, never written anywhere.
    const grants = [...new Set(manifest.permissions.map(item => item.permission))];
    const context: PluginStartContext = {
      install_id, installation_generation, provider_id: manifest.plugin_uuid, plugin_id: manifest.plugin_uuid,
      deployment: "local", grants, project_id: this.#partition, actor_id: LOCAL_PERSON_ACTOR_ID,
      requireGrant: permission => {
        this.#assertActive();
        if (!grants.includes(permission)) throw platformRefusal(pluginErrors.grant_denied(`Sandbox plugin did not declare ${permission}`, { key: "workbench.plugin-studio.error.permission-missing" }));
      },
    };
    const self = (id: string) => this.#active && id === manifest.plugin_uuid;
    return { definition, context, invalidated: [], releases: [],
      enabledPluginIds: () => this.#active ? [manifest.plugin_uuid] : [], manifest: id => self(id) ? manifest : undefined, grantsOf: id => self(id) ? grants : undefined };
  }

  /** The install record the platform's services ask for: this one is running until the sandbox ends. */
  #record({ context }: Member): PluginInstanceRecord {
    return { install_id: context.install_id, installation_generation: context.installation_generation, plugin_id: context.plugin_id,
      state: this.#active ? "running" : "disabled", grants: [...context.grants] } as unknown as PluginInstanceRecord;
  }

  /**
   * Only services that stay inside, each made by the function that makes an installed plugin's: no connection, secret, sync or real partition.
   * The model is the person's own, which sees what these plugins hold: nothing but what the person gave this draft.
   */
  #services(member: Member): Record<string, unknown> {
    const { definition, context } = member, { manifest } = definition, assertActive = () => this.#assertActive();
    const lifetime = new AbortController();
    const caller: HostPluginCaller = Object.freeze({ plugin_id: manifest.plugin_uuid, install_id: context.install_id, actor_id: LOCAL_PERSON_ACTOR_ID, project_id: this.#partition,
      declaration: { manifest, ...(definition.prompt_bodies ? { prompt_bodies: definition.prompt_bodies } : {}) }, signal: lifetime.signal, assertActive });
    const withdraw = issuePluginCaller(caller, heldPermissions(manifest, context.grants), permission => context.grants.includes(permission) && this.#active, true);
    member.releases.push(() => { withdraw(); lifetime.abort(); });
    const actions = pluginHostActions(context, manifest, { client: this.#client, actor_id: LOCAL_PERSON_ACTOR_ID, project_id: this.#partition, assertActive, pluginCaller: caller,
      dependencyCheck: reference => this.#here(this.#actions.registry.descriptor(reference, this.#partition, () => true)) ? { available: true }
        : { available: false, code: "actions.dependency_missing", reason: "Not in this sandbox", text_key: "common.error.unavailable" } });
    member.page = pluginPageActions(manifest, context, { client: this.#client, actions, caller, provider: context.provider_id });
    const services: Record<string, unknown> = { actions, storage: this.#storage.forPlugin(context, manifest), interaction: pluginInteraction, retrieval: pluginRetrieval(assertActive) };
    // The notices go to a store of the sandbox's own, which no page and no system banner reads.
    const notifications = pluginNotificationsFor(manifest, context, this.options.data, this.#partition, assertActive, () => this.#record(member));
    if (notifications) services.notifications = platformClient(notifications);
    // Nor does a time it sets ever come: the entry is kept, and nothing here waits for it.
    const due = pluginDueFor(this.options.data, this.#scope(context), manifest, context, assertActive);
    if (due) services.due = platformClient(due);
    const personSettings = pluginPersonSettingsFor(this.options.data, manifest, context, assertActive, lifetime.signal);
    if (personSettings) services.personSettings = platformClient(personSettings);
    if (manifest.owner_files) {
      mkdirSync(partitionRoot(this.options.data, this.#partition), { recursive: true, mode: 0o700 });
      services.ownerFiles = vouchOwnerFiles(pluginOwnerFilesFor({ home: { directory: this.options.data }, project_id: this.#partition }, definition, context, assertActive)!.client);
    }
    const model = context.grants.some(permission => permission === "model:invoke" || permission === "model:read") ? pluginModelFor(this.options.home, definition, context, assertActive, this.options.data) : undefined;
    if (model) services.model = model;
    if (context.grants.includes("ui:register")) {
      const ui = createPluginUiClient(new UiHost(), context, manifest, { invalidate: target => {
        if (!this.#active) return;
        const checked = invalidationTarget(target);
        member.invalidated.push(target ?? null);
        this.options.changed(manifest.plugin_uuid, checked);
      }, active: () => this.#active });
      services.ui = ui.client;
      member.releases.push(() => ui.dispose());
    }
    if (manifest.databases?.partition) {
      const database = openPartitionPluginDatabase(this.#scope(context), this.options.data, manifest,
        permission => context.requireGrant(permission), context);
      services.database = database.client;
      member.releases.push(() => database.close());
    }
    if (this.options.copyOf) watchServices(services, name => { this.#lacked.add(name); });
    return services;
  }

  #provider(member: Member, contribution: PluginContribution): ActionProviderRegistration {
    const { definition: { manifest }, context } = member;
    const provided = pluginActionProvider(manifest, contribution, context, context.provider_id, this.#partition,
      { record: () => this.#record(member), live: () => this.#active, checkGrant: permission => context.requireGrant(permission), ownerActorId: LOCAL_PERSON_ACTOR_ID });
    const sends = new Set((manifest.actions ?? []).filter(({ action }) => action.effect === "external_send").map(({ capability_id }) => capability_id));
    return { ...provided, handlers: provided.handlers.map(({ capability_id, ...handler }) => !sends.has(capability_id) ? { capability_id, ...handler } : {
      capability_id, ...(handler.availability ? { availability: handler.availability } : {}),
      handle: this.#keepSend(manifest.plugin_uuid, capability_id),
    }) };
  }

  /** What would go out is written down instead, whoever's action sends it, and the caller is told that it did not go. */
  #keepSend(plugin_uuid: string, capability_id: string): (caller: ActionCallContext, input: unknown) => never {
    return (_caller, input) => {
      this.#kept.push({ kind: "send", plugin_uuid, capability_id, input });
      throw platformRefusal(new ActionError("plugin_builder.sandbox_not_sent", "The sandbox kept what would have been sent and sent nothing", { kind: "unavailable", text_key: "workbench.plugin-studio.error.sandbox-not-sent" }));
    };
  }
}

async function end({ definition, context, releases }: Member): Promise<void> {
  try { await definition.stop?.(context); }
  catch { /* stopping is best effort: the worker ends either way */ }
  for (const item of releases.splice(0)) { try { item(); } catch { /* released with the sandbox */ } }
}
