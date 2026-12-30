import { EventEmitter } from "node:events";
import type { HostPersonEntry } from "./project-host-ports.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ActionError, LOCAL_PERSON_ACTOR_ID, requireSynchronous, retainActionAuthority,
  type ActionCallContext, type ActionClient, type ActionDefinition, type ActionExecutionContext,
  type BoundActionClient, type ExactActionReference,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AdoptsDeclaration } from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { SettingsDeclaration, SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import type { AgentRuntimeDescriptor } from "@molis-ai/molis-work-contracts/services/agent-host";
import { blueprintActions as a, blueprintsErrors, type BlueprintAdoptionApplyResult, type BlueprintAdoptionTarget } from "@molis-ai/molis-work-contracts/services/blueprints";
import { resolveActionProviderId } from "@molis-ai/molis-work-plugin-runtime";
import { blueprintInWords, resolveEffectiveSetting } from "@molis-ai/molis-work-plugin-sdk";
import { blueprintProvider, type AdoptionAccess, type AdoptionProgress, type ContentOwner, type DiscoveredSetting, type SceneSnapshot, type SettingBinding } from "@molis-ai/molis-work-service-blueprints";
import { systemSkillPacks } from "./agent-definitions/host-methods.js";
import { homeCategoryAccounts } from "./agent-definitions/skill-catalog.js";
import { projectOrNull } from "./catalog-lookup.js";
import { installedProjectPlugins, partitionReachesPlugin } from "./effective-plugin-manifests.js";
import { isAvailableInstallState } from "./installed-release.js";
import { LOCAL_OWNER_PERMISSIONS, bindLocalWebActions, restrictLocalCallerToHome } from "./local-web-actions.js";
import { readPartitionReachSync } from "./partition-plugin-scope.js";
import { installedPackage, PluginPackageStore } from "./plugin-package-store.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { appearanceLocale, captureWebSessionAuthority, hostLog, webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { projectRuntimeSettingOwner, runtimeSettingSnapshot } from "./project-guidance-actions.js";
import { systemSettingOwners } from "./platform-identities.js";
import { manifestWordResolver, pluginDisplayName, pluginIdText, pluginPackageText, projectTextPacks } from "./ui-text-provider.js";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import type { LocalWebComposition } from "./web-composition.js";
import { responseAbortSignal } from "./web-entry-actions.js";
import { readLocalWebBody, refuseLocalWebRequest, sendLocalWebJson, sendLocalWebRefusal, sendMethodNotAllowed } from "./web-http.js";
import { currentLocale } from "./web-locale.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

// ---- Blueprint host provider & progress events ----

const changes = new WeakMap<object, EventEmitter>();

export function onBlueprintProgress(host: HostPersonEntry, actor: string, previewId: string, notify: (progress: AdoptionProgress) => void) {
  const events = changes.get(host);
  if (!events) throw blueprintsErrors.dependency_unmet("Scene service not configured", { key: "common.error.unavailable" });
  const key = JSON.stringify([actor, previewId]);
  events.on(key, notify);
  return () => events.off(key, notify);
}

function binding(providerId: string, projectScoped: boolean, declaration: SettingsDeclaration, install?: { install_id: string; installation_generation: string }): SettingBinding {
  return { provider_id: providerId, project_scoped: projectScoped,
    read: { ...declaration.read, provider_id: providerId }, write: { ...declaration.write, provider_id: providerId },
    ...(install && { install_id: install.install_id, generation: install.installation_generation }) };
}

function validateCaller(caller: ActionExecutionContext) {
  requireSynchronous(caller.assert_authority_current?.(), "Final blueprint authority check must be synchronous");
  caller.signal?.throwIfAborted();
}

/** One declared content type bound to the installation that answers for it: the same one has to be asked when it is read back or undone. */
function contentOwner(declared: AdoptsDeclaration, provider_id: string, project_scoped: boolean, plugin_id: string | undefined,
  install: { install_id: string; installation_generation: string } | null | undefined, unavailable: ContentOwner["unavailable"]): ContentOwner {
  const owner = plugin_id ?? "workbench", exact = ({ capability_id }: { capability_id: string }) => ({ capability_id, provider_id });
  // The plugin may not be open in this space, or on the page this is read on: its name for the content is read from its own package here.
  const said = "literal" in declared.title || !plugin_id ? undefined : manifestWordResolver(pluginIdText(plugin_id))?.({ ...declared.title, owner }, declared.title.fallback ?? "");
  return { type: declared.type, ...(declared.offer && { offer: exact(declared.offer) }), title: "literal" in declared.title ? declared.title : said ? { literal: said } : { ...declared.title, owner }, schema: declared.schema, ...(unavailable && { unavailable }),
    binding: { provider_id, project_scoped, text_owner: owner, adopt: exact(declared.adopt), read: exact(declared.read), ...(declared.revert && { revert: exact(declared.revert) }),
      ...(install && { install_id: install.install_id, generation: install.installation_generation }) } };
}

/** The scenes that come with the application and those an installed content package carries, said in the reader's language. */
export function scenePacks(home: string, locale: string): SceneSnapshot[] {
  const carried = [
    ...systemSkillPacks().map(({ manifest, blueprint, localePacks }) => ({ manifest, blueprint, localePacks })),
    ...installedProjectPlugins(home).flatMap(({ record, manifest }) => {
      if (!record || !manifest?.blueprint || !isAvailableInstallState(record)) return [];
      try { const { blueprint, localePacks } = installedPackage(record, { home }).packaged; return [{ manifest, blueprint, localePacks }]; }
      catch (error) { hostLog.warn("blueprints", "scene_package_unreadable", error, { plugin_id: record.plugin_id }); return []; }
    }),
  ];
  return carried.flatMap(({ manifest, blueprint, localePacks }) => {
    if (!blueprint) return [];
    const say = manifestWordResolver(localePacks ?? null, locale), translated = blueprint.others.find(item => item.locale === locale);
    return [{ source: { kind: "package" as const, plugin_id: manifest.plugin_uuid }, locale: translated ? locale : manifest.ui?.locales?.default ?? locale,
      blueprint: blueprintInWords(translated?.blueprint ?? blueprint.default, ref => "literal" in ref ? ref.literal : say?.({ ...ref, owner: manifest.plugin_uuid }, ref.key) ?? ref.key) }];
  });
}

export function hostBlueprints(home: string, host: HostPersonEntry, catalog: () => LocalWebCatalogRunner | undefined,
  clientFor: (caller: ActionCallContext) => ActionClient, runtimes: () => Promise<readonly AgentRuntimeDescriptor[]>) {
  const events = new EventEmitter();
  changes.set(host, events);
  async function access(caller: ActionExecutionContext, project: string | null, preview?: BlueprintAdoptionTarget): Promise<AdoptionAccess> {
    if (project && project !== caller.project_id) throw new ActionError("actions.scope_mismatch", "Project does not match adoption target", { text_key: "workbench.blueprints.error.target" });
    const origin = retainActionAuthority(caller, caller.current_action!);
    const nested: ActionCallContext = !project && caller.project_id ? await restrictLocalCallerToHome(host, origin)
      : { ...origin, project_id: project, user_action: undefined };
    const client = clientFor(nested);
    const reference = project ? host.projects().find(item => item.project_id === project) : undefined;
    const directory = await client.discover(nested);
    const state = reference && await host.projectActionInstallations(reference);
    const installation = (candidate: SettingBinding) => {
      const id = candidate.install_id;
      return id ? candidate.project_scoped ? state?.get(id) : host.shelf?.installation(id) : undefined;
    };
    const assertOwner = (candidate: SettingBinding) => {
      validateCaller(caller);
      if (!candidate.install_id) return;
      const current = installation(candidate);
      if (!current || current.state !== "running" || current.installation_generation !== candidate.generation)
        throw blueprintsErrors.dependency_unmet("Original settings provider no longer supports adoption", { key: "workbench.blueprints.error.owner-unavailable" });
    };
    const discovered: DiscoveredSetting[] = [];
    const add = (owner: SettingBinding, declaration: SettingsDeclaration, text_owner: string, unavailable?: string, unavailable_reason?: DiscoveredSetting["unavailable_reason"]) => {
      for (const entry of declaration.entries) discovered.push({ entry, binding: owner, text_owner, ...(unavailable && { unavailable, unavailable_reason }) });
    };
    const listed = new Set<string>();
    for (const view of directory) {
      const { provider } = view, id = provider.provider_id;
      const providerKey = JSON.stringify([id, provider.project_id ?? null]);
      if (provider.project_id && provider.project_id !== project || listed.has(providerKey)) continue;
      listed.add(providerKey);
      let declaration: SettingsDeclaration | undefined, owner: SettingBinding | undefined;
      if (provider.kind === "system") {
        declaration = systemSettingOwners.find(record => record.provider_id === id)?.settings_entries;
        if (declaration) owner = binding(id, Boolean(provider.project_id), declaration);
      } else if (provider.kind === "plugin" && provider.plugin_install_id && provider.plugin_id) {
        const projectScoped = !!provider.project_id;
        const install = projectScoped ? state?.get(provider.plugin_install_id) : host.shelf?.installation(provider.plugin_install_id);
        const manifest = projectScoped ? state?.manifest(provider.plugin_install_id) : host.shelf?.manifestOf(provider.plugin_id);
        declaration = manifest?.settings_entries;
        const declaredRead = declaration?.read;
        const readScope = declaredRead && manifest?.actions?.find(action => action.capability_id === declaredRead.capability_id)?.action.scope;
        if (declaration && readScope !== (projectScoped ? "project" : "home")) continue;
        if (install?.state === "running" && install.plugin_id === provider.plugin_id && declaration)
          owner = binding(id, projectScoped, declaration, install);
      }
      if (!declaration || !owner) continue;
      const unavailable = (action: ExactActionReference) => {
        const found = directory.find(v => v.provider.provider_id === id && v.provider.project_id === provider.project_id
          && v.capability_id === action.capability_id);
        if (!found) return "actions.unavailable";
        return found.availability.available ? undefined : found.availability.code;
      };
      add(owner, declaration, provider.plugin_id ?? "workbench", unavailable(owner.read) ?? unavailable(owner.write));
    }
    if (preview) {
      const inactive = (records: ReturnType<NonNullable<typeof state>["list"]>, projectScoped: boolean) => {
        for (const install of records) {
          if (install.state === "uninstalled" || install.state === "running") continue;
          const manifest = projectScoped ? state?.manifest(install.install_id) : host.shelf?.manifestOf(install.plugin_id);
          const declaration = manifest?.settings_entries;
          if (!declaration) continue;
          const { capability_id } = declaration.read;
          const read = manifest?.actions?.find(action => action.capability_id === capability_id);
          if (read?.action.scope !== (projectScoped ? "project" : "home")) continue;
          const provider = resolveActionProviderId(install);
          const reason = "owner_disabled";
          add(binding(provider, projectScoped, declaration, install), declaration, install.plugin_id, reason, reason);
        }
      };
      if (host.shelf && !host.shelf.records().length) {
        inactive([{ ...host.shelf.record, state: "disabled" }], false);
      }
      if (state) inactive(state.list(), true);
    }
    // A scene can open a plugin and set it up in one go, so what an installed plugin declares is offered before this space has opened it, and is
    // known to be on its way while the call that opened it cannot reach it yet.
    const installed = installedProjectPlugins(home).flatMap(({ record, manifest }) => record && manifest && isAvailableInstallState(record) ? [{ record, manifest }] : []);
    const switchedOff = project ? readPartitionReachSync(home, project)?.disabled ?? new Set<string>() : new Set<string>();
    const closed = installed.filter(({ manifest }) => !discovered.some(item => item.text_owner === manifest.plugin_uuid)
      && !directory.some(({ provider }) => provider.plugin_id === manifest.plugin_uuid));
    for (const { record, manifest } of closed) {
      const declaration = manifest.settings_entries;
      const scope = declaration && manifest.actions?.find(action => action.capability_id === declaration.read.capability_id)?.action.scope;
      if (declaration) add(binding(resolveActionProviderId(record), scope === "project", declaration, record), declaration, manifest.plugin_uuid, "owner_disabled", "owner_disabled");
    }
    const defaults = preview?.kind === "new_project" ? await runtimes() : null;
    if (defaults) add(binding(projectRuntimeSettingOwner.provider_id, true, projectRuntimeSettingOwner.settings_entries), projectRuntimeSettingOwner.settings_entries, "workbench");
    const invoke = async (candidate: SettingBinding, action: ExactActionReference, input: unknown): Promise<SettingsValues> => {
      assertOwner(candidate);
      const guarded = { ...nested, assert_authority_current: (ref?: Parameters<NonNullable<ActionCallContext["assert_authority_current"]>>[0], required?: readonly string[]) => {
        nested.assert_authority_current?.(ref, required); assertOwner(candidate);
      } };
      const result = await client.invoke(guarded, action, input) as SettingsValues;
      assertOwner(candidate);
      return result;
    };
    /** What the owners here take, one entry for each kind of content. */
    const openOwners = (wanted: (entry: AdoptsDeclaration) => boolean): ContentOwner[] => directory.flatMap((view): ContentOwner[] => {
      const { provider } = view;
      if (provider.project_id && provider.project_id !== project) return [];
      return (provider.adopts ?? []).filter(wanted).map(declared => {
        const install = provider.plugin_install_id ? provider.project_id ? state?.get(provider.plugin_install_id) : host.shelf?.installation(provider.plugin_install_id) : undefined;
        return contentOwner(declared, provider.provider_id, Boolean(provider.project_id), provider.plugin_id, install, view.availability.available ? undefined : "owner_unavailable");
      });
    });
    const contentOwners = (type: string): ContentOwner[] => {
      return [...openOwners(entry => entry.type === type), ...closed.flatMap(({ record, manifest }) => (manifest.adopts ?? []).filter(entry => entry.type === type)
        .map(entry => contentOwner(entry, resolveActionProviderId(record), true, manifest.plugin_uuid, record, "owner_disabled")))];
    };
    return {
      installedPlugins: () => new Map(installed.map(({ manifest }) => {
        const { summary } = pluginNameWords(manifest, manifestWordResolver(pluginPackageText(manifest)));
        return [manifest.plugin_uuid, { title: { literal: pluginDisplayName(manifest, null) }, ...(summary && { summary: { literal: summary } }), switched_off: switchedOff.has(manifest.plugin_uuid) }];
      })),
      contentOwners,
      offeringOwners: () => openOwners(entry => entry.offer !== undefined),
      connected: async category => Boolean((await homeCategoryAccounts(home)).get(category)?.length),
      async invoke<Input, Output>(action: ActionDefinition<Input, Output> & { provider_id: string }, input: Input, at?: "home") {
        validateCaller(caller);
        const as = at === "home" && project ? await restrictLocalCallerToHome(host, origin) : nested;
        const result = await (as === nested ? client : clientFor(as)).invoke(as, action, input);
        validateCaller(caller);
        return result as Output;
      },
      discover: async () => discovered,
      read: async (owner, keys) => defaults && owner.provider_id === projectRuntimeSettingOwner.provider_id
        ? keys.map(key => resolveEffectiveSetting(runtimeSettingSnapshot(key, undefined, defaults))) : (await invoke(owner, owner.read, { keys })).values,
      write: async (owner, input) => (await invoke(owner, owner.write, input)).values[0]!,
    };
  }
  return blueprintProvider({ home, locale: () => appearanceLocale().tag, access,
    packs: caller => scenePacks(home, caller.locale ?? appearanceLocale().tag),
    notify: (actor, progress) => {
      events.emit(JSON.stringify([actor, progress.preview_id]), progress);
      events.emit(JSON.stringify([actor, progress.adoption_id]), progress);
    },
    projectExists: async id => {
      const run = catalog();
      if (!run) throw blueprintsErrors.dependency_unmet("Project directory unavailable", { key: "common.error.unavailable" });
      return run({ homeDirectory: home }, db => projectOrNull(db, id) !== null);
    },
    ensureProject: async (caller, id, displayName) => {
      const run = catalog();
      if (!run) throw blueprintsErrors.dependency_unmet("Project directory unavailable", { key: "common.error.unavailable" });
      await run({ homeDirectory: home }, db => db.createProject({ project_id: id, display_name: displayName, actor_id: caller.actor_id }, () => validateCaller(caller), caller));
    },
  });
}

// ---- Blueprint HTTP routes ----

function installedSettingOwners(home: string, project: string | undefined) {
  const reach = project === undefined ? undefined : readPartitionReachSync(home, project);
  if (project !== undefined && (!reach || reach.recycled)) return [];
  const packages = new PluginPackageStore(home), locale = currentLocale();
  return installedProjectPlugins(home).flatMap(({ source, record, manifest }) => {
    if (source !== "installed" || !record || !isAvailableInstallState(record) || !manifest?.settings_entries?.entries.length
      || (reach && !partitionReachesPlugin(record.plugin_id, manifest, reach.reachable, reach.disabled))) return [];
    const release = packages.installedDeclaration(record), reader = release?.localePacks;
    return release && reader ? [{ manifest: release.manifest, packs: projectTextPacks(reader, locale, reader.available.includes(locale)) }] : [];
  });
}

/** Baseline and subsequent events share the same actor, preview and page session. Listener setup precedes the asynchronous read. */
async function progress(host: HostPersonEntry, client: BoundActionClient, response: ServerResponse, previewId: string, project: string | null,
  assertCurrent: () => void, opening: string | null) {
  let ready = false, changed = false;
  const send = (event: string, value: unknown) => {
    if (response.destroyed || response.writableEnded) return;
    try { assertCurrent(); response.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`); }
    catch { response.end(); }
  };
  const stop = onBlueprintProgress(host, LOCAL_PERSON_ACTOR_ID, previewId, event => {
    if (!ready) { changed = true; return; }
    if (event.project_id && event.project_id !== project) {
      send("target", { adoption_id: event.adoption_id, project_id: event.project_id, target_created: event.kind !== "accepted" });
    } else send("progress", event);
  });
  response.once("close", stop);
  try {
    do {
      changed = false;
      const library = await client.invoke(a.library, opening === "adoption" ? { adoption_id: previewId } : { preview_id: previewId });
      const record = library.adoptions[0];
      const inTarget = record?.target.kind === "personal" || record?.target.kind === "project" && record.target.project_id === project;
      const status = record && inTarget ? await client.invoke(a.read, { adoption_id: record.adoption_id }) : null;
      const source = library.preview?.source;
      const draft = opening && !record && source?.kind === "draft" ? (await client.invoke(a.draftRead, { draft_id: source.draft_id })).draft : undefined;
      if (response.destroyed) { stop(); return; }
      if (changed) continue;
      assertCurrent();
      response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" });
      response.flushHeaders();
      send("snapshot", { record: record ?? null, target_created: library.target_created, status, ...(opening && { preview: library.preview, draft }) });
      ready = true;
    } while (!ready);
  } catch (error) {
    response.off("close", stop);
    stop();
    throw error;
  }
}

const leftInSpace = ({ target, steps }: BlueprintAdoptionApplyResult, space: string): boolean =>
  target.kind === "project" && target.project_id === space && steps.some(step => step.state === "not_started");

/** Home and project pages use the same actions, with authority derived from the actual request route. */
export async function handleBlueprintHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: HostPersonEntry,
  pageProof: string, composition: LocalWebComposition, reference?: LocalHostProjectReference, assertAccount?: () => void, homeDirectory?: string): Promise<boolean> {
  if (request.method === "GET" && url.pathname === "/onboarding" && url.searchParams.has("scene")) {
    if (pluginPageRequest(request)) { refuseLocalWebRequest(response); return true; }
    const settingOwners = homeDirectory ? installedSettingOwners(homeDirectory, reference?.project_id) : [];
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": composition.PAGE_CSP, "x-content-type-options": "nosniff", "referrer-policy": "same-origin" });
    response.end(composition.workbenchRenderer.renderMolisWorkOnboarding({ mode: "scene", currentVersion: null,
      controlToken: pageProof, projectId: reference?.project_id, settingOwners }));
    return true;
  }
  const prefix = "/api/blueprints/";
  if (!url.pathname.startsWith(prefix)) return false;
  if (pluginPageRequest(request) || !webManagementAuthenticated(request)) { refuseLocalWebRequest(response); return true; }
  const session = captureWebSessionAuthority();
  const assertCurrent = () => { session(); assertAccount?.(); };
  // One client is one call's authority, settled when it is first used.
  const enter = () => bindLocalWebActions(host, reference, LOCAL_OWNER_PERMISSIONS, { signal: responseAbortSignal(response), assertCurrent }), client = enter();
  const path = url.pathname.slice(prefix.length);
  try {
    assertCurrent();
    if (request.method === "GET") {
      const id = url.searchParams.get("id");
      const previewId = url.searchParams.get("preview");
      if (path === "library") {
        const page = { drafts_cursor: url.searchParams.get("drafts_cursor"), adoptions_cursor: url.searchParams.get("adoptions_cursor") };
        sendLocalWebJson(response, 200, await client.invoke(a.library, id ? { adoption_id: id } : previewId ? { preview_id: previewId } : page));
      }
      else if (path === "setup") sendLocalWebJson(response, 200, id ? await client.invoke(a.setupRead, { setup_id: id }) : await client.invoke(a.setupCapture, {}));
      else if (path === "draft" && id) sendLocalWebJson(response, 200, await client.invoke(a.draftRead, { draft_id: id }));
      else if (path === "events" && id) await progress(host, client, response, id, reference?.project_id ?? null, assertCurrent, url.searchParams.get("open"));
      else sendLocalWebJson(response, 404, {});
    } else if (request.method === "POST") {
      const input = await readLocalWebBody(request);
      const actions: readonly ActionDefinition[] = [a.preview, a.apply, a.revert, a.remove, a.setupSave, a.setupDelete];
      const action = actions.find(({ capability_id }) => capability_id === "blueprints.adoption." + path || capability_id === "blueprints.setups." + path);
      if (!action) sendLocalWebJson(response, 404, {});
      else {
        let result = await client.invoke(action, input);
        // A plugin opened by this adoption is reached by a call made after it opened: the same press, asked once more, does what is left.
        if (action === a.apply && reference && leftInSpace(result as BlueprintAdoptionApplyResult, reference.project_id)) result = await enter().invoke(action, input);
        if (!response.destroyed) sendLocalWebJson(response, 200, result);
        else if (!response.writableEnded) {
          response.statusCode = 200;
          response.end();
        }
      }
    } else sendMethodNotAllowed(response, ["GET", "POST"]);
  } catch (error) {
    if (!response.destroyed && !response.headersSent) sendLocalWebRefusal(response, error);
  }
  return true;
}
