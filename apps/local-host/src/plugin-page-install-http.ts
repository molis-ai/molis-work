import type { PluginMemoryPreview } from "./memory/memory-cards.js";
import { randomUUID } from "node:crypto";
import { spaceName } from "./personal-space.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { type ActionCallContext, ActionError, type BoundActionClient, defineErrorCodes, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, pinProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { SKILL_LIMITS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { ClosedPluginPermission, PluginArtifactReadView, PluginEarlierKept, PluginInstallDetails, PluginInUseBy, PluginReplaceEffects, PluginUninstallTarget } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { skillAuthoringActions, skillImportActions } from "@molis-ai/molis-work-contracts/services/skills";
import { activeLocale, dropHomeTable, dropHomeTablesWhere, existingHomeTable, homeSlot, homeTable, localizeActionErrorResponse, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { onHeldHomeSqliteReleased } from "@molis-ai/molis-work-storage";
import { PLUGIN_CONSENT_PERMISSIONS, pluginConsentActions } from "./installed-plugin-consent-actions.js";
import { currentInstalledPluginHost } from "./installed-plugin-host.js";
import { LOCAL_OWNER_PERMISSIONS } from "./local-web-actions.js";
import { localWebActionContext } from "./local-web-actions.js";
import { dispatchNativePluginJsonHttp, matchesNativePluginPrefix } from "./native-plugin-http.js";
import { perPartitionPlugins } from "./partition-plugin-host.js";
import { pageOwnerClient, trustedPluginPage } from "./plugin-connection-slots-http.js";
import { directoryForHome } from "./plugin-directory-service.js";
import { PLUGIN_INSTALL_PERMISSIONS, PLUGIN_INSTALL_PROVIDER_ID, pluginControlActions, pluginInstallActions } from "./plugin-install-actions.js";
import type { SkillInstallPreview } from "@molis-ai/molis-work-contracts/services/skills";
import type { PluginInstallConfirmResult, PluginRequirementPreview } from "./plugin-install-service.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { parsePluginPackage, pluginPackageDigest } from "@molis-ai/molis-work-plugin-runtime";
import { BUILDER_PLUGIN_ID, isNote, PLUGIN_STUDIO_PROVIDER_ID, pluginStudioActions, saidAlready, stopsReplacement, studioDraftOf, type StudioRehearsalView } from "@molis-ai/molis-work-plugin-studio";
import { pluginUsagesBySpace } from "./plugin-studio/installed.js";
import { studioSandboxPreviewHandle } from "./plugin-studio/sandbox.js";
import type { TrialPreview } from "./plugin-trial.js";
import type { HostPersonEntry } from "./project-host-ports.js";
import { homePluginPermissionSettingsDoor, pluginConsentSettingsDoor, pluginPermissionSettingsDoor } from "./board-permission.js";
import { readLocalWebBody, requestAbortSignal, sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";
import type { WebRequestContext } from "./web-routing.js";

async function withRequestAbort<T>(request: IncomingMessage, response: ServerResponse, message: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const abort = requestAbortSignal(request, response, message);
  try { return await run(abort.signal); }
  finally { abort.dispose(); }
}

/** The Host settings transport has already passed the shared local control guard. It dispatches only these original actions: the person's agreements. */
export async function handlePluginConsentSettingsHttp({ request, response, url, localHost }: WebRequestContext, project?: LocalHostProjectReference): Promise<boolean> {
  const definition = url.pathname === "/api/settings/plugin-consents/list" ? pluginConsentActions.list
    : url.pathname === "/api/settings/plugin-consents/revoke" ? pluginConsentActions.revoke
    : url.pathname === "/api/settings/plugin-consents/grant-default-source" ? pluginConsentActions.grantDefaultSource : undefined;
  if (request.method !== "POST" || !definition) return false;
  await withRequestAbort(request, response, "Settings request ended", async signal => {
    try {
      if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot manage personal consent", { text_key: "common.error.forbidden" });
      if (project) throw new ActionError("actions.forbidden", "Plugin consent settings cannot be scoped to a project", { text_key: "common.error.forbidden" });
      const input = await readLocalWebBody(request);
      const caller = await localWebActionContext(localHost, project, PLUGIN_CONSENT_PERMISSIONS, signal);
      sendLocalWebJson(response, 200, await pluginConsentSettingsDoor.enter(caller, null, entry => localHost.homeActionClient().invoke(entry, definition, input)));
    } catch (error) { sendLocalWebRefusal(response, error); }
  });
  return true;
}

const GRANTS = "/api/host/directory-grants";

/** No filesystem path or trusted identity comes from the page. The OS chooser is the person's authorization. */
export async function handleDirectoryGrantHttp(context: WebRequestContext, project?: LocalHostProjectReference): Promise<boolean> {
  const { request, response, url } = context;
  if (url.pathname === GRANTS && request.method === "POST") { await selectDirectory(context, project); return true; }
  // Settings › 本机目录 is the platform's page, on the Home's own address: no plugin page and no project page lists or takes back grants.
  if (!project && (url.pathname === GRANTS && request.method === "GET" || url.pathname.startsWith(GRANTS + "/") && request.method === "DELETE")) {
    try {
      if (!context.serverOptions.homeDirectory) throw new ActionError("actions.unavailable", "Directory grant management requires a Home", { text_key: "common.error.unavailable" });
      if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot inspect or revoke directory grants", { text_key: "common.error.forbidden" });
      const service = directoryForHome(context.serverOptions.homeDirectory);
      if (request.method === "GET") { sendLocalWebJson(response, 200, { grants: await listGrants(context, await service.list()) }); return true; }
      const [kind, id] = url.pathname.slice(GRANTS.length + 1).split("/").map(decodeURIComponent);
      if (!id || !["grant", "plugin"].includes(kind!)) throw new ActionError("actions.input_invalid", "Invalid directory grant revocation target", { text_key: "common.error.invalid" });
      sendLocalWebJson(response, 200, { revoked: service.revoke(kind === "grant" ? { grant_id: id } : { plugin_id: id },
        { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }) });
    } catch (error) {
      sendLocalWebRefusal(response, error);
    }
    return true;
  }
  return false;
}

/**
 * Each grant as the person reads it: which plugin, which folder, in which project, and what read it lately. `every_space`: a grant of a
 * plugin that runs in each partition, which is the person's and serves it in every space (batch 108); a Home-level plugin's grant holds no
 * project either, but serves only calls outside one.
 */
async function listGrants(context: WebRequestContext, grants: Awaited<ReturnType<ReturnType<typeof directoryForHome>["list"]>>) {
  const names = grants.some(grant => grant.project_id) ? new Map(await context.composition.withCatalog({ homeDirectory: context.serverOptions.homeDirectory },
    catalog => catalog.listPartitions().map(project => [project.project_id, spaceName(project)] as const))) : new Map<string, string>();
  const perPartition = perPartitionPlugins(context.serverOptions.homeDirectory!);
  return grants.map(({ actor_id: _actor, ...grant }) => ({ ...grant,
    project_name: grant.project_id ? names.get(grant.project_id) ?? grant.project_id : null, every_space: grant.project_id === null && perPartition.has(grant.plugin_id) }));
}

async function selectDirectory(context: WebRequestContext, project?: LocalHostProjectReference): Promise<void> {
  const { request, response, serverOptions, localHost } = context;
  await withRequestAbort(request, response, "Directory selection was cancelled", async signal => {
    try {
      if (!serverOptions.homeDirectory) throw new ActionError("actions.unavailable", "Directory authorization requires a Home", { text_key: "common.error.unavailable" });
      const body = await readLocalWebBody(request);
      if (!body || Object.keys(body).some(key => key !== "plugin_id") || !isPluginUuid(body.plugin_id))
        throw new ActionError("actions.input_invalid", "Invalid plugin directory picker request", { text_key: "common.error.invalid" });
      const page = pluginPageRequest(request);
      if (page && (page.plugin_id !== body.plugin_id || page.project_id !== (project?.project_id ?? null))) throw new ActionError("actions.forbidden", "Page requested a directory for another plugin or project", { text_key: "common.error.forbidden" });
      await localHost.shelf?.ready();
      if (project) await localHost.withProject(project, async () => {});
      const grant = await directoryForHome(serverOptions.homeDirectory).select({ plugin_id: body.plugin_id,
        project_id: project?.project_id ?? null, actor_id: LOCAL_PERSON_ACTOR_ID }, serverOptions.chooseDirectory, page ? AbortSignal.any([signal, page.signal]) : signal);
      sendLocalWebJson(response, 200, grant ? { status: "picked", ...grant } : { status: "cancelled" });
    } catch (error) { sendLocalWebRefusal(response, error); }
  });
}

// 原处的安装单的宿主路由 (specs/plugin-builder-upgrade/spec.md §7.0, S-package-install-sheet). Only the trusted shell calls it, with the outer
// document's `x-molis-context-page` (the transport guard refuses the child's `x-molis-plugin-page`). A page hands the shell a package;
// the shell asks here what installing it means and, on the person's own press in the sheet, installs it. Both are the install provider's
// own actions (`plugins.install.preview@1`, `plugins.install.confirm@1`, S-84) made as the person: the package is verified there, and
// nothing a page says is taken for what it may do. The page's authority fences every call; a page that has closed installs nothing.

/** [L5-02] The package travels base64 inside the JSON body, so this body limit (`SKILL_LIMITS.packageBytes`, 64 MiB) is what bounds it. */
export const PAGE_INSTALL_MAX_BYTES = SKILL_LIMITS.packageBytes;

export const pageInstallErrors = defineErrorCodes("host.package_install", {
  preview_unknown: "not_found",
});

const MAX_SHEETS = 64;

/** What takes longer than this is said before it is begun. */
const LONG_START_MS = 10_000;

const studioChecks = pinProvider({
  updateTold: pluginStudioActions.updateTold,
  package: pluginStudioActions.package,
}, PLUGIN_STUDIO_PROVIDER_ID);

/** Show rehearsal findings only for the exact package on the installation sheet. */
function triedOnCopies(
  { told, said: words }: { told: StudioRehearsalView | null; said: readonly string[] },
  latest: { bundle: unknown },
  bundle: unknown,
  replacing: boolean,
): PageInstallTried | undefined {
  const { payload } = parsePluginPackage(bundle), has = new Set(payload.manifest.actions?.map(({ capability_id }) => capability_id));
  // What wrote the data that was kept is gone, and there is nothing to hold this version against: it goes in over it like any package.
  if (!told && !replacing) return undefined;
  if (!told || pluginPackageDigest(parsePluginPackage(latest.bundle).payload) !== pluginPackageDigest(payload)) {
    return { said: [], spaces: [], found: [], stops: [{ space: "", text: readWorkbenchText("workbench.plugin-update.found.not-tried", activeLocale()) }], way_back: false };
  }
  const spaces = told.spaces.filter(({ held_back }) => !held_back), all = spaces.flatMap(({ name, findings }) => findings.filter(one => !isNote(one) && !saidAlready(one, findings, id => !has.has(id))).map(one => ({ space: name, one })));
  const said = (stops: boolean) => all.filter(({ one }) => stopsReplacement(one) === stops).map(({ space, one }) => ({ space, text: one.text! })), slow = Math.max(0, ...spaces.map(({ started_ms = 0 }) => started_ms));
  return {
    said: words,
    spaces: spaces.map(({ name, entries }) => ({ name, ...(entries ? { before: entries.before, ...(entries.after === undefined ? {} : { after: entries.after }) } : {}) })),
    found: said(false), stops: said(true), way_back: spaces.length > 0 && spaces.every(one => one.way_back === true), ...(slow > LONG_START_MS ? { minutes: Math.max(1, Math.round(slow / 60_000)) } : {}),
  };
}

const isTrialRef = (value: unknown): value is { ref: string } =>
  isRecord(value) && Object.keys(value).join() === "ref" && typeof value.ref === "string" && value.ref.length > 0 && value.ref.length <= 200;

/** What the route remembers of a preview it made: the page and project whose sheet asked (per-Home 64-entry FIFO, no wall-clock TTL under Decision 70). */
interface Sheet {
  page_id: string;
  project_id: string;
  home: boolean;
  /** It marked what the person had turned off, so agreeing on it turns that on again. */
  marks_closed: boolean;
  /** It said why this version cannot take the installed one's place, and had no press for it. */
  stopped?: true;
}

/** How a draft of the person's own did in the place of their plugin on copies of what it keeps (S-studio-sandbox-contained), for the sheet that asks them. */
export interface PageInstallTried {
  /** What they said they wanted, build by build since the installed one, the latest first. */
  said: readonly string[];
  /** Each space it was tried for, with how many entries it shows now and then. */
  spaces: readonly { name: string; before?: number; after?: number }[];
  /** What is otherwise or could not be told, in the space it was found in; with any of `stops` there is no putting it in. */
  found: readonly { space: string; text: string }[];
  stops: readonly { space: string; text: string }[];
  /** Going back to the installed one worked there too. */
  way_back: boolean;
  /** About how many minutes the plugin is not there for, where that is long enough to be said. */
  minutes?: number;
}
const homeSheets = homeSlot("plugin-install-sheets", () => new Map<string, Sheet>());
const homelessSheets = new WeakMap<object, Map<string, Sheet>>();
onHeldHomeSqliteReleased(covers => dropHomeTablesWhere(homeSheets, covers));

function sheetsForContext(context: WebRequestContext, create: boolean): { sheets: Map<string, Sheet> | undefined; dropIfEmpty(): void } {
  const configuredHome = context.serverOptions.homeDirectory;
  if (configuredHome) {
    const bucket = create ? homeTable(configuredHome, homeSheets) : existingHomeTable(configuredHome, homeSheets);
    return {
      sheets: bucket,
      dropIfEmpty: () => { if (bucket?.size === 0) dropHomeTable(configuredHome, homeSheets, bucket); },
    };
  }
  let bucket = homelessSheets.get(context.localHost);
  if (!bucket && create) {
    bucket = new Map();
    homelessSheets.set(context.localHost, bucket);
  }
  return { sheets: bucket, dropIfEmpty: () => {} };
}

/** One permission as the sheet draws it: what the package asks, and whether this version is the first to ask. Confirming grants every one (install means grant). */
export interface PageInstallPermission {
  permission: string;
  reason: string;
  fresh: boolean;
}

/** What only the trusted shell reads (never the frame): the package as the Host verified it, and how it stands against what is installed. */
export interface PageInstallView extends PluginInstallDetails {
  project_id: string;
  preview_id: string;
  plugin_id: string;
  name: string;
  /** Other content of this UUID is installed: confirming replaces it. */
  replacing: boolean;
  replacing_author?: string;
  /** An earlier uninstall of this UUID left kept data or agreements in force that this other content takes over. */
  takes_over_uninstalled?: { data_kept: boolean; agreements_kept: boolean };
  /** The same bytes are installed in another space: confirming adds that installation here, and agrees to `asks_here` in this space. */
  installed_elsewhere?: true;
  asks_here?: readonly string[];
  runtime_scope: "home" | "project";
  /** Author display text from the Manifest. */
  publisher: { label: string };
  already_installed: boolean;
  /** It is in place here and does not start. */
  stopped?: true;
  permissions: PageInstallPermission[];
  artifact_reads?: readonly PluginArtifactReadView[];
  jobs: Array<{ reason: string; fresh?: true }>;
  /** The package's own code reads and writes this computer's files or goes online by itself, and why (Manifest `local_access`). */
  local_access?: { files: boolean; network: boolean; reason: string };
  /** The categories of the person's memories it brings, and those of others its AI asks to read. */
  memory?: PluginMemoryPreview;
  /** Present when the Manifest declares `supersedes` pointing at an existing installed predecessor (P1-08). */
  predecessor?: { plugin_id: string; name: string | null; can_inherit_grants: boolean };
  /** What the person had turned off for this plugin: the sheet marks each, and agreeing turns it on again. */
  closed_permissions?: readonly ClosedPluginPermission[];
  /** What installing it does to a trial: starts one, carries it on, or ends the one that stands. */
  trial?: TrialPreview;
  /** A draft of the person's own, as the Host found it: only then does the sheet say that they made it. */
  own_work?: true;
  /** What it changes besides, where it takes the installed one's place. */
  effects?: PluginReplaceEffects;
  /** It is the version before the installed one, kept for the person to go back to. */
  goes_back?: { replaced_at: string; untried?: true };
  tried?: PageInstallTried;
  /** The Skills it brings, which AI may use by itself once installed; `runs_scripts` ones run code of the package. */
  skills?: Pick<SkillInstallPreview, "skill_id" | "name" | "description" | "runs_scripts" | "change">[];
  /** The capabilities it needs that this project does not offer now. */
  requires?: Pick<PluginRequirementPreview, "capability_id" | "reason" | "provider">[];
  /** The other plugins agreeing turns on in this project with it, by name. */
  turns_on?: readonly string[];
  /** Parallel plugin UUIDs for `turns_on`, so UI surfaces deduplicate companions by UUID rather than display name. */
  turns_on_ids?: readonly string[];
  /** An integration package's services off the platform's request table, by name, with the exact addresses each reaches with the
   * person's connected account and in an upgrade the ones it adds (C7): the same the settings page's sheet lists. */
  origins?: Array<{ title: string; origins: string[]; added?: string[] }>;
  auth_pins?: Array<{ title: string; method: string; addresses: string[]; added?: string[] }>;
  /** The Agent prompts the package brings, by title with the opening of each body, and in an upgrade each one's change: the same the
   * settings page's sheet lists under 带来的角色说明. Publisher text. */
  agent_prompts?: Array<{ prompt_id: string; title: string; excerpt: string; body?: string; change?: "added" | "body_changed" | "removed" }>;
}

/** The person's own action client for one press in the sheet: stamped as theirs (S-58), fenced by the page at every authority check and effect. */
const sheetClient = (
  context: WebRequestContext,
  project: LocalHostProjectReference,
  page: ReturnType<typeof trustedPluginPage>["page"],
): Promise<BoundActionClient> =>
  pageOwnerClient(context, project, page, {
    user_action: {
      source: "web",
      conversation_ref: `web:${project.project_id}`,
      message_ref: `web:request:${randomUUID()}`,
    },
  });

/** The preview this page's sheet showed the person, in this project and Home; another Home's, another page's, or one that has lapsed, installs nothing. */
function heldSheet(context: WebRequestContext, previewId: string, pageId: string, projectId: string): Sheet {
  const sheet = sheetsForContext(context, false).sheets?.get(previewId);
  if (!sheet || sheet.page_id !== pageId || sheet.project_id !== projectId)
    throw pageInstallErrors.preview_unknown("Install preview expired or belongs to a different page or project", { key: "workbench.plugin-page.error.preview-expired" });
  return sheet;
}

/** `POST /api/host/plugin-page-install`: preview the package a page handed the shell, or install the one the person just confirmed in the sheet. */
export async function pagePackageInstall(
  context: WebRequestContext,
  reference: LocalHostProjectReference | undefined,
  body: Record<string, unknown>,
): Promise<PageInstallView | (PluginInstallConfirmResult & { open_surface?: string }) | { plugin_id: string; name: string; target: PluginUninstallTarget; shut_out?: readonly string[]; kept?: PluginEarlierKept } | { in_use: readonly PluginInUseBy[] }> {
  const { page, project } = trustedPluginPage(context, reference);
  const pageId = String(context.request.headers["x-molis-context-page"]);
  const keys = Object.keys(body ?? {});
  await page.beforeEffect();
  if (body?.operation === "earlier" && typeof body.plugin_id === "string" && keys.every((key) => ["operation", "plugin_id"].includes(key))) {
    const sheetActions = await sheetClient(context, project, page), { plugins } = await sheetActions.invoke(pluginInstallActions.installed, {});
    const row = plugins.find((one) => one.plugin_id === body.plugin_id && one.uninstall_target && one.state !== "uninstalled");
    if (!row) throw new ActionError("actions.provider_changed", "The plugin is not installed here", { text_key: "workbench.installed.error.changed" });
    return { plugin_id: row.plugin_id, name: row.name, target: row.uninstall_target!, kept: await sheetActions.invoke(pluginControlActions.earlier, { plugin_id: row.plugin_id, target: row.uninstall_target! }) };
  }
  if (body?.operation === "wait" && typeof body.preview_id === "string" && keys.every((key) => ["operation", "preview_id"].includes(key))) {
    heldSheet(context, body.preview_id, pageId, project.project_id);
    return (await sheetClient(context, project, page)).invoke(pluginInstallActions.wait, { preview_id: body.preview_id });
  }
  // The version before comes from the platform's own store, by the installation the sheet showed: nobody hands it in.
  const back = body?.operation === "back" && typeof body.plugin_id === "string" && isRecord(body.target) && keys.every((key) => ["operation", "plugin_id", "target"].includes(key));
  if (
    back || body?.operation === "preview" &&
    keys.every((key) => ["operation", "bundle", "trial"].includes(key)) &&
    isRecord(body.bundle) &&
    (body.trial === undefined || isTrialRef(body.trial))
  ) {
    const trial = !back && isTrialRef(body.trial) ? body.trial : undefined;
    const sheetActions = await sheetClient(context, project, page);
    const shown = await sheetActions.invoke(pluginInstallActions.preview, back ? { previous: { plugin_id: body.plugin_id as string, target: body.target as unknown as PluginUninstallTarget } } : { bundle: body.bundle as Record<string, unknown>,
      // Whose work it is comes from the page the Host opened; the page only names which of its own pieces of work this is.
      ...(trial ? { trial: { plugin_id: page.plugin_id, ref: trial.ref } } : {}) });
    const personHome = context.serverOptions.homeDirectory, draft = !back && personHome !== undefined && page.plugin_id === BUILDER_PLUGIN_ID ? studioDraftOf(personHome, shown.preview.plugin_id) : null;
    const own = draft !== null && (trial === undefined || trial.ref === draft);
    let tried: PageInstallTried | undefined;
    if (own && (shown.replacing || shown.takes_over_uninstalled?.data_kept)) {
      const findings = await sheetActions.invoke(studioChecks.updateTold, { build_uuid: draft });
      const latest = await sheetActions.invoke(studioChecks.package, { build_uuid: draft });
      tried = triedOnCopies(findings, latest, body.bundle, shown.replacing);
    }
    const home = shown.runtime_scope === "home";
    const { plugins } = home
      ? await sheetActions.invoke(pluginInstallActions.homeInstalled, {})
      : await sheetActions.invoke(pluginInstallActions.installed, {});
    const installed = plugins.find(
      (row) =>
        row.plugin_id === shown.preview.plugin_id &&
        row.state !== "uninstalled",
    );
    const missing = (shown.requires ?? []).filter(item => !item.satisfied);
    // The sheet that only adds what is installed elsewhere lists no permission, so it can turn none on again.
    const elsewhere = shown.already_installed && !installed, closed_permissions = elsewhere ? [] : shown.closed_permissions ?? [];
    const { sheets } = sheetsForContext(context, true);
    if (sheets!.size >= MAX_SHEETS) sheets!.delete(sheets!.keys().next().value!);
    // With something left behind there is nothing to put in: what the Host holds of it is named to nobody, so that no other way takes it either.
    const preview_id = tried?.stops.length ? randomUUID() : shown.preview_id;
    sheets!.set(preview_id, {
      page_id: pageId,
      project_id: project.project_id,
      home,
      marks_closed: closed_permissions.length > 0 && !shown.replacing,
      ...(tried?.stops.length ? { stopped: true as const } : {}),
    });
    return {
      preview_id,
      project_id: project.project_id,
      already_installed: shown.already_installed && Boolean(installed),
      ...(shown.stopped ? { stopped: true as const } : {}),
      plugin_id: shown.preview.plugin_id,
      ...(shown.preview.dependencies ? { dependencies: shown.preview.dependencies } : {}),
      ...(shown.preview.state_machines ? { state_machines: shown.preview.state_machines } : {}),
      name: shown.name,
      replacing: shown.replacing,
      ...(shown.replacing_author !== undefined ? { replacing_author: shown.replacing_author } : {}),
      ...(shown.takes_over_uninstalled ? { takes_over_uninstalled: shown.takes_over_uninstalled } : {}),
      ...(elsewhere ? { installed_elsewhere: true as const, ...(shown.asks_here?.length ? { asks_here: shown.asks_here } : {}) } : {}),
      runtime_scope: shown.runtime_scope,
      publisher: { label: shown.publisher.publisher_id },
      permissions: shown.preview.permissions.map((row) => ({
        permission: row.permission,
        reason: row.reason,
        // Agreed on already only where somebody did so in this space; what takes another's place from elsewhere asks for all of it.
        fresh: shown.asks_here ? shown.asks_here.includes(row.permission) : installed ? !installed.permissions.some((item) => item.permission === row.permission) : shown.replacing,
      })),
      // The package's own use of this computer's files and network is agreed on the same sheet (spec §3.4), one row each.
      ...(shown.local_access ? { local_access: shown.local_access } : {}),
      ...(shown.memory ? { memory: shown.memory } : {}),
      ...(closed_permissions.length ? { closed_permissions } : {}),
      ...(shown.trial ? { trial: shown.trial } : {}),
      ...(own ? { own_work: true as const } : {}),
      ...(shown.effects ? { effects: shown.effects } : {}), ...(shown.goes_back ? { goes_back: shown.goes_back } : {}), ...(tried ? { tried } : {}),
      ...(shown.predecessor ? { predecessor: shown.predecessor } : {}),
      // The addresses an integration reaches with the person's account are on this sheet too, by service name (never its id).
      ...(shown.auth_pins?.length ? { auth_pins: shown.auth_pins } : {}),
      ...(shown.origins?.length ? { origins: shown.origins.map(({ title, origins, added }) => ({ title, origins, ...(added ? { added } : {}) })) } : {}),
      artifact_reads: shown.preview.artifact_reads,
      jobs: shown.preview.jobs.map((job) => ({ reason: job.reason, ...(shown.effects?.more.jobs.includes(job.job_id) ? { fresh: true as const } : {}) })),
      ...(shown.skills?.length ? { skills: shown.skills.map(({ skill_id, name, description, runs_scripts, change }) => ({ skill_id, name, description, runs_scripts, ...(change ? { change } : {}) })) } : {}),
      ...(missing.length ? { requires: missing.map(({ capability_id, reason, provider }) => ({ capability_id, reason, ...(provider ? { provider } : {}) })) } : {}),
      ...(shown.turns_on?.length ? { turns_on: shown.turns_on, ...(shown.turns_on_ids?.length ? { turns_on_ids: shown.turns_on_ids } : {}) } : {}),
      // What its Agent prompts tell the AI is on this sheet too, as on the settings page's (title and the opening of each body).
      ...(shown.agent_prompts?.length ? { agent_prompts: shown.agent_prompts.map(({ prompt_id, title, excerpt, body, change }) => ({ prompt_id, title, excerpt, body, ...(change ? { change } : {}) })) } : {}),
    };
  }
  if (
    body?.operation === "confirm" &&
    typeof body.preview_id === "string" &&
    (body.inherit_predecessor_grants === undefined || typeof body.inherit_predecessor_grants === "boolean") &&
    (body.now === undefined || body.now === true) &&
    keys.every((key) => ["operation", "preview_id", "inherit_predecessor_grants", "now"].includes(key))
  ) {
    const { sheets, dropIfEmpty } = sheetsForContext(context, false), sheet = heldSheet(context, body.preview_id, pageId, project.project_id);
    if (sheet.stopped) throw new ActionError("actions.precondition_failed", "This version would leave something behind", { text_key: "workbench.plugin-studio.error.data-left-behind" });
    if (sheet.home && sheet.project_id !== PERSONAL_SPACE_PROJECT_ID)
      throw new ActionError("actions.scope_mismatch", "Personal-space plugins must be installed from Settings", { text_key: "workbench.install-review.unavailable" });
    const preview_id = body.preview_id;
    const sheetActions = await sheetClient(context, project, page);
    await page.beforeEffect();
    const done = await sheetActions.invoke(pluginInstallActions.confirm, {
      preview_id,
      consent: true,
      ...(body.inherit_predecessor_grants === true ? { inherit_predecessor_grants: true } : {}),
      ...(sheet.marks_closed ? { reopen_permissions: true } : {}),
      // Somebody is in the middle of something with the version that is there: the sheet stands, and says who.
      ...(body.now === true ? {} : { unless_in_use: true }),
    });
    if (done.in_use) return done;
    sheets?.delete(preview_id);
    dropIfEmpty();
    // Where the installed plugin opens, for the sheet's own 「打开」: the shell's, never told to the page.
    const release = sheet.home
      ? undefined
      : await context.localHost
          .withProject(project, (runtime) =>
            currentInstalledPluginHost(runtime.store, runtime.project_id)?.releaseFor(done.plugin_id),
          )
          .catch(() => undefined);
    return {
      ...done,
      ...(release ? { open_surface: release.pluginId } : {}),
    };
  }
  if (body?.operation === "trial" && typeof body.plugin_id === "string" && keys.every((key) => ["operation", "plugin_id"].includes(key))) {
    const { plugins } = await (await sheetClient(context, project, page)).invoke(pluginInstallActions.installed, {});
    const tried = plugins.find((one) => one.plugin_id === body.plugin_id && one.trial && one.uninstall_target);
    if (!tried) throw new ActionError("actions.provider_changed", "The plugin is not on trial here", { text_key: "workbench.installed.error.changed" });
    // Told before they keep it, and nothing that holds them up: where it cannot be found out, the sheet asks without it.
    const home = context.serverOptions.homeDirectory, shut_out = await (home === undefined ? undefined : studioSandboxPreviewHandle(home))?.shutOut(tried.plugin_id, page.signal).catch(() => { page.signal.throwIfAborted(); return []; });
    return { plugin_id: tried.plugin_id, name: tried.name, target: tried.uninstall_target, ...(shut_out?.length ? { shut_out } : {}) };
  }
  if (
    body?.operation === "keep" &&
    typeof body.plugin_id === "string" &&
    isRecord(body.target) &&
    keys.every((key) => ["operation", "plugin_id", "target"].includes(key))
  ) {
    const sheetActions = await sheetClient(context, project, page);
    await page.beforeEffect();
    return sheetActions.invoke(pluginControlActions.keepTrial, { plugin_id: body.plugin_id, target: body.target as unknown as PluginUninstallTarget });
  }
  throw new ActionError("actions.input_invalid", "Invalid install sheet request", { text_key: "common.error.invalid" });
}

const DOOR: Readonly<Record<string, { capability_id: string }>> = {
  "/api/settings/plugin-permissions/list": pluginInstallActions.homeInstalled,
};

/**
 * The Host settings door for the plugins that run as the Home's own instance (BL-700, S-94), shared by every project: what they hold. Installing
 * is the one consent for every declared permission (install means grant), so there is nothing to switch here. A package is installed in a
 * partition (batch 109-3): it is switched off, on and taken off at that partition's settings door, never here. The Host settings transport has
 * already passed the shared local control guard. The person's act has no project, and a plugin's page is refused.
 */
export async function handlePluginPermissionSettingsHttp({ request, response, url, localHost }: WebRequestContext): Promise<boolean> {
  const definition = Object.hasOwn(DOOR, url.pathname) ? DOOR[url.pathname] : undefined;
  if (request.method !== "POST" || !definition) return false;
  await withRequestAbort(request, response, "Permission settings request ended", async signal => {
    try {
      if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot inspect permissions on behalf of the user", { text_key: "workbench.plugin-page.error.permissions" });
      const input = await readLocalWebBody(request);
      const caller = await localWebActionContext(localHost, undefined, PLUGIN_INSTALL_PERMISSIONS, signal);
      const target = { capability_id: definition.capability_id, provider_id: PLUGIN_INSTALL_PROVIDER_ID };
      sendLocalWebJson(response, 200, await homePluginPermissionSettingsDoor.enter(caller, null, entry => localHost.homeActionClient().invoke(entry, target, input)));
    } catch (error) { sendLocalWebRefusal(response, error); }
  });
  return true;
}

/**
 * The workbench's door to a project's plugins (ac-trust T7): what is installed here with its permissions and agreements, installing a
 * package (preview, then confirm; a newer package of an installed plugin is its upgrade), switching it off and on, taking it off. Each route invokes the shared actions as the person, and says so itself: the entry stamps the
 * person's own page request (`user_action`, S-58) and nothing in the request body is read for it. Taking an agreement back is not here:
 * `plugins.consents.revoke@1` takes only the Host's settings door (`/api/settings/plugin-consents/revoke`, S-77), so the page calls that.
 * Installing is the one consent for every permission a package declares (install means grant): there is no switch per permission after it.
 * Taking a plugin off or repairing it is the person's own act in this project's settings: the project is the route's, the credential is the
 * entry's own (a different one from the consent door's), and a plugin's page is refused (S-94, BL-915).
 */
export async function handlePluginTrustHttp(request: IncomingMessage, response: ServerResponse, url: URL,
  ports: { localHost: HostPersonEntry; projectRef: LocalHostProjectReference }): Promise<boolean> {
  const prefix = "/api/plugin-trust";
  if (!matchesNativePluginPrefix(url.pathname, prefix)) return false;
  return withRequestAbort(request, response, "Plugin management request ended", signal => dispatchNativePluginJsonHttp(request, response, url, {
    prefix, maxBodyBytes: PAGE_INSTALL_MAX_BYTES,
    async handle({ method, pathname, body }) {
      const client = ports.localHost.actionClient(ports.projectRef);
      const installCaller = () => localWebActionContext(ports.localHost, ports.projectRef, PLUGIN_INSTALL_PERMISSIONS, signal);
      const route = pathname.slice("/api/plugin-trust/".length);
      // N42: build the person's context only once a route is known to call an action. An unknown route, or a body the route refuses,
      // answers without taking the project directory and permissions apart.
      let person: Promise<ActionCallContext> | undefined;
      const personContext = () => person ??= localWebActionContext(ports.localHost, ports.projectRef, LOCAL_OWNER_PERMISSIONS, signal)
        .then(context => ({ ...context, user_action: { source: "web", conversation_ref: `web:${ports.projectRef.project_id}`, message_ref: `web:request:${randomUUID()}` } }));
      const call = async (provider_id: string, definition: { capability_id: string }, input: unknown) =>
        client.invoke(await personContext(), { capability_id: definition.capability_id, provider_id }, input);
      if (method === "GET" && route === "overview") return { status: 200, body: await call(PLUGIN_INSTALL_PROVIDER_ID, pluginInstallActions.installed, {}) as object };
      if (method !== "POST") return null;
      if (route === "skills/import/preview" || route === "skills/import/confirm" || route === "skills/import/directory") {
        if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot import skills for the person", { text_key: "workbench.skill-catalog.error.personal" });
        return { status: 200, body: await call(PLUGIN_INSTALL_PROVIDER_ID, route.endsWith("/directory") ? skillImportActions.selectDirectory : route.endsWith("/preview") ? skillImportActions.preview : skillImportActions.confirm, body) };
      }
      // Writing and saving a Skill of one's own (batch 41): the person's page alone, as importing is. Removing asks the settings door's entry, since
      // taking the last one away takes the package off (S-94).
      if (route === "skills/authored/save" || route === "skills/authored/draft" || route === "skills/authored/remove") {
        if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot edit or remove skills for the person", { text_key: "workbench.skill-catalog.error.personal" });
        if (route.endsWith("/remove")) {
          const { capability_id } = skillAuthoringActions.remove, entered = await personContext();
          return { status: 200, body: await pluginPermissionSettingsDoor.enter(entered, null, entry =>
            client.invoke(entry, { capability_id, provider_id: PLUGIN_INSTALL_PROVIDER_ID }, body)) as object };
        }
        return { status: 200, body: await call(PLUGIN_INSTALL_PROVIDER_ID, route.endsWith("/save") ? skillAuthoringActions.save : skillAuthoringActions.draft, body) };
      }
      if (route === "bundled/list") return { status: 200, body: await call(PLUGIN_INSTALL_PROVIDER_ID, pluginInstallActions.bundled, {}) };
      if (route === "install/preview") {
        try { return { status: 200, body: await call(PLUGIN_INSTALL_PROVIDER_ID, pluginInstallActions.preview, body) }; }
        catch (error) {
          // The Host owns this refusal. The generic plugin route only resolves shared words.
          if (error instanceof ActionError && error.text_key) return localizeActionErrorResponse(error);
          throw error;
        }
      }
      if (route === "install/confirm") {
        if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot confirm an installation", { text_key: "workbench.plugin-install.error.person-required" });
        return { status: 200, body: await call(PLUGIN_INSTALL_PROVIDER_ID, pluginInstallActions.confirm, body) };
      }
      if (route === "install/wait") return { status: 200, body: await call(PLUGIN_INSTALL_PROVIDER_ID, pluginInstallActions.wait, body) };
      if (route === "installed/disable") return { status: 200, body: await call(PLUGIN_INSTALL_PROVIDER_ID, pluginControlActions.disable, body) };
      if (route === "installed/enable") return { status: 200, body: await call(PLUGIN_INSTALL_PROVIDER_ID, pluginControlActions.enable, body) };
      // Told before it is turned off or taken off: the person's own places in every space, never a plugin's page (`actions.usages.plugin`).
      if (route === "installed/usages") {
        if (pluginPageRequest(request) || !isRecord(body) || typeof body.plugin_id !== "string") throw new ActionError("actions.forbidden", "Only the person reads who uses a plugin", { text_key: "common.error.forbidden" });
        const locale = activeLocale();
        return { status: 200, body: await pluginUsagesBySpace(ports.localHost, body.plugin_id, { signal, ...(locale ? { locale } : {}) }) };
      }
      if (route === "installed/earlier") return { status: 200, body: await call(PLUGIN_INSTALL_PROVIDER_ID, pluginControlActions.earlier, body) };
      if (route === "installed/uninstall" || route === "installed/repair" || route === "installed/restore" || route === "installed/permissions" || route === "installed/earlier/rows" || route === "installed/earlier/clear") {
        // Taking a plugin off is the project settings door's (S-94, BL-915): a plugin's own page cannot.
        if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot repair, restore or uninstall plugins or turn permissions on", { text_key: "workbench.plugin-trust.error.manage-in-settings" });
        const caller = await installCaller();
        const { capability_id } = route.endsWith("/restore") ? pluginControlActions.restore
          : route.endsWith("/permissions") ? pluginControlActions.permissions
          : route.endsWith("/rows") ? pluginControlActions.earlierRows
          : route.endsWith("/clear") ? pluginControlActions.clearEarlier
          : route.endsWith("/repair") ? pluginControlActions.repair : pluginControlActions.uninstall;
        return { status: 200, body: await pluginPermissionSettingsDoor.enter(caller, null, entry =>
          client.invoke(entry, { capability_id, provider_id: PLUGIN_INSTALL_PROVIDER_ID }, body)) as object };
      }
      return null;
    },
  }));
}
