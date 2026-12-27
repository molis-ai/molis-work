import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { ManifestSettingsViewDescriptor, WebSettingsProject } from "@molis-ai/molis-work-app-workbench";
import { characterErrors, characterRefKey, type PluginCharacterRef } from "@molis-ai/molis-work-contracts/modules/characters";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { type PluginDefinition, pluginErrors, type PluginInstanceRecord, type PluginLocalToolsClient, type PluginLocalToolsDeclaration, type PluginManifest, type PluginMaterialsClient, type PluginProjectsClient, type PluginRuntimeRepository, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { matchPluginConnectionSlot, PLUGIN_CONNECTIONS_PERMISSION, type PluginConnectionsClient, type PluginConnectionsDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type { SettingsPageContext, TextRef, UiSettingsOverview } from "@molis-ai/molis-work-contracts/platform/ui";
import { materialExtractors } from "@molis-ai/molis-work-contracts/services/materials";
import type { PluginRoleSource } from "@molis-ai/molis-work-module-characters";
import { createPluginConnectionsClient, createPluginLocalToolsClient, createPluginMaterialsClient, createPluginProjectsClient, type PluginLocalToolsPort, type PluginProjectsPort } from "@molis-ai/molis-work-plugin-runtime";
import { pluginTextOwner, resolveManifestText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { HOST_SEARCH_PATH_ENV, hostSearchPathNow } from "@molis-ai/molis-work-service-runtime-host";
import type { OfferedRoleView } from "./agent-definitions/agent-definitions.js";
import { homeAgentDefinitions } from "./agent-definitions/instructions.js";
import { createPluginConnectionsPort } from "@molis-ai/molis-work-service-connectors";
import { effectivePluginManifests, installedPluginDeclarations } from "./effective-plugin-manifests.js";
import { pluginCatalogFor, type PluginPlatformHome } from "./home-side.js";
import { hostLog, readText } from "@molis-ai/molis-work-host-base";
import { homeIntegrationRegistry } from "./integration-registry.js";
import { attachConversationFile, readConversationAttachment, readMaterialUploads, extractHomeMaterial, readMaterialLocalPage, materialImageTextAvailable, materialOcrLanguages, readOriginalFile, readOriginalRange, registerOriginalFile, releaseOriginalFile, readMaterialSource } from "@molis-ai/molis-work-service-materials";
import { homeSiteReaders } from "./material-site-readers.js";
import { readPartitionReachSync } from "./partition-plugin-scope.js";
import { pluginMaterialSource } from "./plugin-material-handle.js";
import { isRoutedMaterialLink } from "./material-entry.js";
import { manifestWordResolver, pluginDisplayName } from "./ui-text-provider.js";

/** A trusted picker or bind action resolves a catalog slot in its own Home, including packages installed since activation. */
export async function homeConnectionSlot(home: string | undefined, declaration: PluginConnectionsDeclaration | undefined, slotId: string) {
  const slot = matchPluginConnectionSlot(declaration, slotId);
  if (slot?.service_kind !== "source") return slot;
  return home && (await homeIntegrationRegistry(home)).hasSource(slot.service_id) ? slot : undefined;
}

/**
 * `services.connections` (S0b-2, S-57): only when the Manifest declares `connections:use` with its slots, on a platform that reaches a Home.
 * A sandboxed plugin gets the same client and reaches it through the broker (S-60). The grant is read again on every request (`context.requireGrant`).
 */
export function pluginConnectionsFor(home: PluginPlatformHome | null | undefined, definition: PluginDefinition, context: PluginStartContext,
  assertActive: () => void): PluginConnectionsClient | undefined {
  const { manifest } = definition;
  if (!home || !manifest.connections?.slots.length
    || !manifest.permissions.some(item => item.permission === PLUGIN_CONNECTIONS_PERMISSION)) return undefined;
  return createPluginConnectionsClient(manifest, createPluginConnectionsPort(home.directory), {
    install_id: context.install_id, installation_generation: context.installation_generation, ...(context.project_id ? { project_id: context.project_id } : {}), assertActive, requireGrant: permission => context.requireGrant(permission),
  });
}

/**
 * What a Home instance is given of a service its Manifest declares: nothing when it declares none; what the Host's start list holds
 * for this definition object when it does. A definition that declares one and is not on the list (installed beside it) is refused
 * to start, with its own code, not started without the service.
 */
export function givenService<Given>(definition: PluginDefinition, declared: unknown, given: Given | undefined, service: string): Given | undefined {
  if (declared === undefined) return undefined;
  if (given === undefined) {
    throw pluginErrors.declaration_invalid(`Plugin ${definition.manifest.plugin_uuid} was not given its declared ${service} service`, { key: "common.error.invalid" });
  }
  return given;
}

const HOME_ONLY = ["owner_files", "local_tools"] as const;

/**
 * Files and local tools are a Home instance's or a per-partition instance's: any other project plugin that declares one is refused. Image
 * generation is not on this list: every plugin in a project may declare it (user decision 2026-11-28, batch 109).
 */
export function assertHomeOnlyDeclarations(projectEntries: readonly { definition: PluginDefinition }[]): void {
  for (const { definition } of projectEntries) {
    const id = definition.manifest.plugin_uuid;
    // A per-partition instance is given its own files and this machine's tools in its partition (batch 108, §4.2③), whoever built it
    // (总规范 §5.9 item 69).
    if (definition.manifest.databases?.partition) continue;
    for (const field of HOME_ONLY) {
      // An installed code package's files use its installation-scoped port in either scope, never the native Home root: this branch is
      // C-04's (path traversal and the Home's own files stay out of a package's reach), not an exception to the platform's equal treatment.
      if (field === "owner_files" && definition.execution === "sandbox") continue;
      if (definition.manifest[field] !== undefined) throw pluginErrors.declaration_invalid(`Project plugin ${id} cannot declare ${field}`, { key: "common.error.invalid" });
    }
  }
}

/** `off` finds nothing. */
export const LOCAL_TOOLS_SWITCH_ENV = "MOLIS_WORK_LOCAL_TOOLS";
/** A found tool stays found, and a missing one missing, for this long unless the plugin asks again (`refresh`). */
const ANSWER_MS = 30_000;

/**
 * What a plugin that declares `local_tools` is given (PG-112): the Host looks for the declared file names in `PATH` and the declared
 * directories, with file-system queries only. It starts no process and reads no file. An installed code package is given it
 * the same way (总规范 §5.9 item 69): its Manifest declares it, and installing grants `local-tools:read` (with the person's stored
 * allow, `service:local-tools:read`, which they can turn off).
 */
export function pluginLocalToolsFor(definition: PluginDefinition, context: PluginStartContext, assertActive: () => void): PluginLocalToolsClient | undefined {
  const declaration = definition.manifest.local_tools;
  if (!declaration) return undefined;
  // `local-tools:read` is asked of the Host's one permission service at every call (`requireGrant`, batch 113 P3): it passes only on the
  // person's stored allow, so turning it off refuses the very next call (C-09) and a plugin that never had the agreement is refused (C-11).
  return createPluginLocalToolsClient(definition.manifest, createPluginLocalToolsPort(), { assertActive, requireGrant: permission => context.requireGrant(permission) }, declaration);
}

type Found = readonly { readonly tool_id: string; readonly executable: string | null }[];

export function createPluginLocalToolsPort(now: () => number = Date.now): PluginLocalToolsPort {
  let answer: { key: string; at: number; found: Promise<Found> } | undefined;
  return {
    async find(declaration, options) {
      const switched = process.env[LOCAL_TOOLS_SWITCH_ENV] === "off";
      const pinned = process.env[HOST_SEARCH_PATH_ENV];
      const key = JSON.stringify([switched, hostSearchPathNow(), declaration]);
      if (!answer || answer.key !== key || now() - answer.at > ANSWER_MS) {
        const found = switched ? Promise.resolve(declaration.tools.map(tool => ({ tool_id: tool.tool_id, executable: null })))
          : search(declaration, searchDirectories(declaration, pinned));
        const entry = { key, at: now(), found };
        answer = entry;
        // A failed or abandoned search is not kept: the next call looks again.
        found.catch(() => { if (answer === entry) answer = undefined; });
      }
      const pending = answer.found;
      if (!options.signal) return pending;
      const signal = options.signal;
      signal.throwIfAborted();
      let rejectAbort!: (reason: unknown) => void;
      const cancelled = new Promise<never>((_, reject) => { rejectAbort = reject; });
      const onAbort = () => rejectAbort(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      try { return await Promise.race([pending, cancelled]); }
      finally { signal.removeEventListener("abort", onAbort); }
    },
    async isExecutable(candidate) {
      if (process.env[LOCAL_TOOLS_SWITCH_ENV] === "off") return false;
      return runnableFile(candidate);
    },
    refresh() { answer = undefined; },
  };
}

/** Where the Host finds every program (`hostSearchPathNow`), then, unless that is pinned, the declared directories (`~/` is the person's home). Only absolute directories count. */
function searchDirectories(declaration: PluginLocalToolsDeclaration, pinned: string | undefined): string[] {
  const home = homedir(), found = hostSearchPathNow().split(path.delimiter);
  const listed = pinned !== undefined ? found
    : [...found, ...(declaration.directories ?? []).map(directory => directory.startsWith("~/") ? path.join(home, directory.slice(2)) : directory)];
  return [...new Set(listed.filter(directory => path.isAbsolute(directory)))];
}

async function search(declaration: PluginLocalToolsDeclaration, directories: readonly string[]): Promise<Found> {
  const found: { tool_id: string; executable: string | null }[] = [];
  for (const tool of declaration.tools) {
    let executable: string | null = null;
    find: for (const directory of directories) {
      for (const binary of tool.binaries) {
        const candidate = path.join(directory, binary);
        if (await runnableFile(candidate)) { executable = candidate; break find; }
      }
    }
    found.push({ tool_id: tool.tool_id, executable });
  }
  return found;
}

async function runnableFile(candidate: string): Promise<boolean> {
  try {
    if (!(await stat(candidate)).isFile()) return false;
    await access(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The material service of a plugin that declares a material permission; a platform without a Home has none. Every plugin, built in or
 * installed, gets the same client (decision 70): a network page goes through the public-address check (C-04) and the hosts the plugin
 * passes itself. `project_id` is the project the Host started this activation for (`null` for a Home-level one): original-file
 * registrations are kept per project.
 */
export function pluginMaterialsFor(home: PluginPlatformHome | null | undefined, definition: PluginDefinition, context: PluginStartContext,
  assertActive: () => void, project_id: string | null): PluginMaterialsClient | undefined {
  if (!home) return undefined;
  return createPluginMaterialsClient(definition.manifest, {
    extractors: file => materialExtractors(effectivePluginManifests(project_id, home.directory), file),
    extract: (source, options) => extractHomeMaterial(pluginMaterialSource(source), options),
    readDocuments: (files, options) => readMaterialUploads(files, { signal: options.signal, timeoutMs: options.timeoutMs }),
    // The same passive check the Host's own screens use; it starts no helper.
    ocrLanguages: materialOcrLanguages,
    imageTextAvailable: () => materialImageTextAvailable(),
    readSource: (url, options, caller) => readMaterialSource(url, { siteReader: homeSiteReaders(home.directory, project_id ?? undefined), signal: options.signal,
      pastedLink: isRoutedMaterialLink(caller, context.install_id, url) ? url : undefined,
      beforeEffect: options.beforeEffect,
      ...(options.allowedDomains ? { allowed_hosts: options.allowedDomains } : {}) }),
    readLocalPage: (url, options) => readMaterialLocalPage(url, { signal: options.signal, beforeDispatch: options.beforeEffect }),
    claimOriginal: (key, offered, options) => registerOriginalFile(home.directory, key, offered, options.beforeEffect),
    readOriginal: (key, options) => readOriginalFile(home.directory, key, { maxBytes: options.maxBytes, signal: options.signal }),
    readOriginalRange: (key, options) => readOriginalRange(home.directory, key, { offset: options.offset, length: options.length, revision: options.revision, signal: options.signal }),
    releaseOriginal: (key, options) => releaseOriginalFile(home.directory, key, options.beforeEffect),
    attach: (owner, upload, options) => attachConversationFile(home.directory, owner, upload, options),
    readAttachment: (owner, ref, request, options) => readConversationAttachment(home.directory, owner, ref, { ...request, signal: options.signal }),
  }, { install_id: context.install_id, installation_generation: context.installation_generation, project_id, assertActive, requireGrant: permission => context.requireGrant(permission) });
}

/**
 * `services.projects` (BL-680, S-96; 用户 2026-10-26 弹窗决定): a plugin the permission service lets use `projects:exist` (a read service, batch 113 P3) is told,
 * for the project ids it passes in, whether each is still a project of this Home. It is read from the Home's project catalog on every
 * call and kept nowhere; a sandbox activation uses this same client through its broker (S-60).
 * `port` stands in for the catalog in a test that has no Home.
 */
export function pluginProjectsFor(context: PluginStartContext, home: string | null | undefined, assertActive: () => void,
  port?: PluginProjectsPort): PluginProjectsClient | undefined {
  const source = port ?? (home ? pluginProjectsPort(home) : undefined);
  if (!source) return undefined;
  return createPluginProjectsClient(source, { assertActive, requireGrant: permission => context.requireGrant(permission) });
}

/** A catalog that cannot be read says nothing: an id is never reported gone because the Host could not look. */
export function pluginProjectsPort(home: string): PluginProjectsPort {
  return {
    async existing(ids) {
      const catalog = pluginCatalogFor(home);
      if (!catalog) throw new ActionError("actions.unavailable", "Project catalog service is unavailable", { text_key: "workbench.chooser.can-t-read-project-list-right-now" });
      try {
        return await catalog({ homeDirectory: home }, projects => projects.existingPartitionIds(ids));
      } catch (error) {
        // The preflight diagnostic carries internal schema details. Treat it like an unreadable database and keep it in the Host log.
        if (error instanceof ActionError && error.code !== "catalog.database_invalid") throw error;
        hostLog.warn("plugins", "projects_catalog_unreadable", error);
        throw new ActionError("actions.unavailable", "Cannot read the project catalog", { text_key: "workbench.chooser.can-t-read-project-list-right-now" });
      }
    },
  };
}

/**
 * An offered role in one scope: its installation is one of the project's or the Home's running install rows. `assertCurrent` holds
 * while that row still runs the same Plugin.
 */
export interface ScopedRole { role: OfferedRoleView; project_id: string | null; assertCurrent(): void }

/** The roles among `roles` whose installations run in this scope, with one read of each record source whatever the count. */
export function scopedRoles(projectId: string | null, projectRows: PluginRuntimeRepository | undefined, homeRows: () => readonly PluginInstanceRecord[],
  roles: readonly OfferedRoleView[], gone: () => Error): ScopedRole[] {
  if (!roles.length) return [];
  const projectRecords = new Map(projectRows?.list().map(row => [row.install_id, row]));
  const homeRecords = new Map(homeRows().map(row => [row.install_id, row]));
  return roles.flatMap(role => {
    const inProject = projectRecords.has(role.install_id);
    const runs = (row: PluginInstanceRecord | null | undefined) => row?.state === "running" && row.plugin_id === role.owner_id;
    if (!runs(projectRecords.get(role.install_id) ?? homeRecords.get(role.install_id))) return [];
    const assertCurrent = () => {
      if (!runs(inProject ? projectRows!.get(role.install_id) : homeRows().find(row => row.install_id === role.install_id))) throw gone();
    };
    return [{ role, project_id: inProject ? projectId : null, assertCurrent }];
  });
}

/**
 * The one offered role a Plugin id (its `plugin_uuid`) and role id name in this scope. The same role offered twice, as when the Plugin
 * runs both in the project and in the Home, is one identity found twice and refused; a role of the same id from another Plugin is
 * another role, listed beside it for the person or the Assistant to choose.
 */
export function pickScopedRole<T extends ScopedRole>(scoped: readonly T[], pluginId: string, roleId: string, refusals: { gone(): Error; twice(): Error }): T {
  const found = scoped.filter(item => item.role.owner_id === pluginId && item.role.role_id === roleId);
  if (found.length > 1) throw refusals.twice();
  const [only] = found;
  if (!only) throw refusals.gone();
  return only;
}

/** The title a role's Plugin shows with it. */
export const pluginTitleOf = (role: OfferedRoleView): string => role.source.kind === "plugin" ? role.source.title : role.owner_id;

/**
 * The roles the plugins of one project bring, for Characters (`PluginRoleSource`): one entry per plugin id and role id, read from the
 * declarations, the install rows and the project's own plugin list at every call. A plugin this project has and that does not run keeps its
 * entry, with the reason; one the project never added, or that was uninstalled, has none. A round already running asks `read` before each
 * dispatch, and the project may have gone to sleep meanwhile: a plugin that is on here still answers then, one turned off or removed does not.
 */
export function projectPluginRoles(home: string, project: string, rows: PluginRuntimeRepository, homeRows: () => readonly PluginInstanceRecord[]): PluginRoleSource {
  type Found = { role: OfferedRoleView; standing: "running" | "asleep" | "stopped"; twice: boolean };
  const find = (only?: string) => {
    const definitions = homeAgentDefinitions(home), found = new Map<string, Found>();
    const roles = definitions.offeredRoles(undefined, true).filter(role => only === undefined || characterRefKey(refOf(role)) === only);
    if (!roles.length) return { definitions, found };
    const records = new Map([...homeRows(), ...rows.list()].map(row => [row.install_id, row])), reach = readPartitionReachSync(home, project);
    const standingOf = (role: OfferedRoleView): Found["standing"] | null => {
      const row = records.get(role.install_id);
      if (row?.plugin_id !== role.owner_id || row.state === "uninstalled" || reach === null || reach?.recycled) return null;
      if (reach?.disabled.has(role.owner_id)) return "stopped";
      if (row.state === "running") return role.offered ? "running" : "stopped";
      // Without a catalog (a development run) the rows are the project's own.
      if (!reach) return "stopped";
      return reach.reachable.has(role.owner_id) ? row.state === "installed" ? "asleep" : "stopped" : null;
    };
    const STANDING_RANK = { stopped: 0, asleep: 1, running: 2 } as const;
    for (const role of roles) {
      const standing = standingOf(role), key = characterRefKey(refOf(role)), held = found.get(key);
      if (!standing) continue;
      if (!held || STANDING_RANK[standing] > STANDING_RANK[held.standing]) found.set(key, { role, standing, twice: false });
      else if (standing === held.standing && standing !== "stopped") held.twice = true;
    }
    return { definitions, found };
  };
  return {
    project_id: project,
    list() {
      const { found } = find();
      if (!found.size) return [];
      const names = new Map(installedPluginDeclarations(home).flatMap(({ manifest }) => manifest ? [[manifest.plugin_uuid, manifest] as const] : []));
      return [...found.values()].map(({ role, standing, twice }) => {
        const manifest = names.get(role.owner_id);
        return { ref: refOf(role), title: role.name, purpose: role.purpose, ...(role.host_tools ? { host_tools: role.host_tools } : {}), plugin_title: manifest ? pluginDisplayName(manifest, null) : pluginTitleOf(role),
          ...(standing !== "running" ? { unavailable: "plugin_stopped" as const } : twice ? { unavailable: "plugin_duplicate" as const } : {}) };
      });
    },
    read(ref) {
      const key = characterRefKey(ref), { definitions, found } = find(key), held = found.get(key);
      if (!held || held.standing === "stopped") return null;
      if (held.twice) throw characterErrors.conflict("Multiple installations offer the same role", { key: "workbench.plugin-role-offers.error.duplicate" });
      const { body, prompt_id, brings } = definitions.roleMaterial(held.role.install_id, ref.plugin_id, ref.role_id, "effective", held.standing === "asleep");
      return { title: held.role.name, instructions: body, ...brings, internal: definitions.prompts.isInternal(`${ref.plugin_id}/${prompt_id}`) };
    },
  };
}

const refOf = (role: OfferedRoleView): PluginCharacterRef => ({ kind: "plugin", plugin_id: role.owner_id, role_id: role.role_id });

type Project = Pick<WebSettingsProject, "project_id" | "display_name">;

/** Public display fields only. A disabled page has no project, account list or page grant. */
export function pluginSettingsContext(manifest: PluginManifest, view: ManifestSettingsViewDescriptor,
  words: Parameters<typeof manifestWordResolver>[0], projects: readonly Project[],
  current: Project | null, runtimes: SettingsPageContext["runtimes"]): SettingsPageContext {
  const context: SettingsPageContext = {
    projects: projects.map(({ project_id, display_name }) => ({ project_id, name: display_name })),
    project: current ? { project_id: current.project_id, name: current.display_name, href: "/projects/" + encodeURIComponent(current.project_id) + "/" } : null,
    runtimes,
  };
  const definition = manifest.ui.views?.find(item => item.slot === "settings" && item.view_id === view.view_id)?.settings_overview;
  if (!definition) return context;
  const owner = pluginTextOwner(manifest), resolve = manifestWordResolver(words);
  const text = (ref: TextRef) => resolveManifestText(owner, "", ref, resolve);
  const sections: UiSettingsOverview["sections"][number][] = definition.sections.map(section => ({
    title: text(section.title),
    ...(section.label ? { label: text(section.label) } : {}),
    ...(section.note ? { note: text(section.note) } : {}),
    rows: section.rows.map(row => ({ name: text(row.name), hint: text(row.hint) })),
  }));
  if (view.settings_runtimes) sections.push({
    title: readText("workbench.plugin-settings.runtimes"),
    ...(runtimes.length ? {} : { note: readText("workbench.plugin-settings.no-runtimes") }),
    rows: runtimes.map(({ display_name, capabilities }) => {
      const execution = capabilities["text-edit"] === "unsupported" ? readText("workbench.plugin-settings.runtime.read-only")
        : capabilities.command === "unsupported" ? readText("workbench.plugin-settings.runtime.write")
        : readText("workbench.plugin-settings.runtime.write-command");
      const skills = capabilities.skills === "partial" ? readText("workbench.plugin-settings.runtime.methods-partial")
        : capabilities.skills === "supported" ? readText("workbench.plugin-settings.runtime.methods-supported")
        : readText("workbench.plugin-settings.runtime.methods-none");
      return { name: display_name, hint: execution + " " + skills };
    }),
  });
  return { ...context, overview: {
    section_id: view.section_id, title: view.label, description: text(definition.description), sections,
    ...(definition.projects ? { projects: { title: text(definition.projects.title), hint: text(definition.projects.hint) } } : {}),
  } };
}
