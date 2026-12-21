import { EventEmitter } from "node:events";
import type { HostPersonEntry } from "./project-host-ports.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ActionError, LOCAL_PERSON_ACTOR_ID, requireSynchronous, retainActionAuthority,
  type ActionCallContext, type ActionClient, type ActionDefinition, type ActionExecutionContext,
  type BoundActionClient, type ExactActionReference,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { SettingsDeclaration, SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import type { AgentRuntimeDescriptor } from "@molis-ai/molis-work-contracts/services/agent-host";
import { blueprintActions as a, blueprintsErrors, type BlueprintAdoptionTarget } from "@molis-ai/molis-work-contracts/services/blueprints";
import { resolveActionProviderId } from "@molis-ai/molis-work-plugin-runtime";
import { resolveEffectiveSetting } from "@molis-ai/molis-work-plugin-sdk";
import { blueprintProvider, type AdoptionProgress, type DiscoveredSetting, type SettingBinding, type SettingsAccess } from "@molis-ai/molis-work-service-blueprints";
import { projectOrNull } from "./catalog-lookup.js";
import { installedProjectPlugins, partitionReachesPlugin } from "./effective-plugin-manifests.js";
import { isAvailableInstallState } from "./installed-release.js";
import { LOCAL_OWNER_PERMISSIONS, bindLocalWebActions, restrictLocalCallerToHome } from "./local-web-actions.js";
import { readPartitionReachSync } from "./partition-plugin-scope.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { appearanceLocale, captureWebSessionAuthority, webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { projectRuntimeSettingOwner, runtimeSettingSnapshot } from "./project-guidance-actions.js";
import { systemSettingOwners } from "./platform-identities.js";
import { projectTextPacks } from "./ui-text-provider.js";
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

export function hostBlueprints(home: string, host: HostPersonEntry, catalog: () => LocalWebCatalogRunner | undefined,
  clientFor: (caller: ActionCallContext) => ActionClient, runtimes: () => Promise<readonly AgentRuntimeDescriptor[]>) {
  const events = new EventEmitter();
  changes.set(host, events);
  async function access(caller: ActionExecutionContext, project: string | null, preview?: BlueprintAdoptionTarget): Promise<SettingsAccess> {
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
    return {
      discover: async () => discovered,
      read: async (owner, keys) => defaults && owner.provider_id === projectRuntimeSettingOwner.provider_id
        ? keys.map(key => resolveEffectiveSetting(runtimeSettingSnapshot(key, undefined, defaults))) : (await invoke(owner, owner.read, { keys })).values,
      write: async (owner, input) => (await invoke(owner, owner.write, input)).values[0]!,
    };
  }
  return blueprintProvider({ home, locale: () => appearanceLocale().tag, access,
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
      await run({ homeDirectory: home }, db => db.createProject({ project_id: id, display_name: displayName, actor_id: caller.actor_id }, () => validateCaller(caller)));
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
  const client = bindLocalWebActions(host, reference, LOCAL_OWNER_PERMISSIONS, { signal: responseAbortSignal(response), assertCurrent });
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
      else if (path === "draft" && id) sendLocalWebJson(response, 200, await client.invoke(a.draftRead, { draft_id: id }));
      else if (path === "events" && id) await progress(host, client, response, id, reference?.project_id ?? null, assertCurrent, url.searchParams.get("open"));
      else sendLocalWebJson(response, 404, {});
    } else if (request.method === "POST") {
      const input = await readLocalWebBody(request);
      const actions: readonly ActionDefinition[] = [a.preview, a.apply, a.revert, a.remove];
      const action = actions.find(item => item.capability_id === "blueprints.adoption." + path);
      if (!action) sendLocalWebJson(response, 404, {});
      else {
        const result = await client.invoke(action, input);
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
