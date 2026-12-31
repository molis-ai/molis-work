import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ACTION_ERROR_TEXT_KEYS, ActionError, type ActionSchema, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginDefinition, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTarget } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { stageContributionId, stageDataAction, stageObjectAction, stageOpeningView } from "@molis-ai/molis-work-app-workbench";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { pluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { actionErrorKind, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { type SandboxDraftRef, STUDIO_BUILD_MAP, type StudioRehearsal, type StudioSandboxCall, type StudioSandboxPort, type StudioSandboxPreview, type StudioSandboxProblem, type StudioSandboxRef, type StudioSandboxReport } from "@molis-ai/molis-work-plugin-studio";
import { describeSqliteBaseline, describeSqliteSchema, pluginLibraryFile, readSnapshotFile, readSqliteStore } from "@molis-ai/molis-work-storage";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { type ExtensionHost, homeExtensionHost } from "../extension-host/extension-host.js";
import { pluginFramesOf } from "../extension-host/marshal.js";
import { codePackageDefinition, installedLocalePacks } from "../installed-code-definition.js";
import { homeInstallationDirectory } from "../effective-plugin-manifests.js";
import { pluginHomeFor } from "../home-side.js";
import { type InstalledRelease, isAvailableInstallState } from "../installed-release.js";
import { openReads, outOfSight, type Shown, shownIn } from "../plugin-holdings.js";
import { PluginPackageStore } from "../plugin-package-store.js";
import { packagedBodies } from "../preinstalled-packages.js";
import { actionErrorTextArgs, homeBinding, homeTablesKey, hostLog, pluginRefusalWords, readWorkbenchText, secretMatches } from "@molis-ai/molis-work-host-base";
import { settledInvalidation } from "../plugin-route-operations.js";
import { stageReadInput, stageRequest } from "../plugin-stage-data-http.js";
import { type InstalledPackageRef, type RoomPlugin, SandboxRoom } from "./sandbox-room.js";
import { type SandboxPlugin, SandboxSpace, sandboxStopped as stopped, STUDIO_SANDBOX_PARTITION, studioSandboxLibraryScope } from "./sandbox-space.js";

/**
 * The folder under `plugin-packages/` where the Studio's sandbox stages a draft's build (`plugin-studio/sandbox.ts`). It is inside the
 * ExtensionHost's code root, so no root is widened; every reader of the Home's kept packages skips it by this name, so a sandboxed build
 * is never taken for an installed plugin.
 */
export const STUDIO_SANDBOX_DIRECTORY = ".studio-sandbox";

export interface StudioSandboxOptions {
  /** The Home's ExtensionHost; tests may hand another. */
  extensionHost?(): Promise<ExtensionHost>;
  /** Where the temporary partitions go; the system's temporary folder unless given. */
  dataRoot?: string;
}

/** Per-Host process secret for sandbox preview URLs and `client.mjs` module keys (C-01); never written down. */
const STUDIO_SANDBOX_PREVIEW_SECRET = randomBytes(32);
const MAX_STAGED_FILE_BYTES = 64 * 1024 * 1024;
/** How long all reads of one version may take as an update is tried. */
const REHEARSED_READS_MS = 30_000;

export function studioSandboxPreviewKey(buildUuid: string, instanceId: string): string {
  return createHmac("sha256", STUDIO_SANDBOX_PREVIEW_SECRET).update(`studio-preview\0${buildUuid}\0${instanceId}`).digest("hex");
}

/** One key for each file: a script's never opens a stylesheet. */
export function studioSandboxClientKey(buildUuid: string, instanceId: string, sha256: string, file: SandboxPageFile = PLUGIN_PACKAGE_FILES.client): string {
  return createHmac("sha256", STUDIO_SANDBOX_PREVIEW_SECRET).update(`studio-${file}\0${buildUuid}\0${instanceId}\0${sha256}`).digest("hex");
}

export interface StudioSandboxPreviewMeta {
  readonly build_uuid: string;
  readonly plugin_uuid: string;
  readonly instance_id: string;
  readonly title: string;
  readonly client_url?: string;
  /** The draft's own stylesheet (`client.css`), which its pages have after installing. */
  readonly style_url?: string;
  readonly manifest: PluginManifest;
  readonly contributions: readonly UiPageContribution[];
  /** The draft's own language files; null when it declares none. */
  readonly words: PluginTextReader | null;
}

/** One call of the preview's page. `page` names that page, so a change it made itself is not sent back to it (as on an installed page). */
export interface StudioSandboxPageCall {
  readonly capability_id: string;
  readonly provider_id?: string;
  readonly input: unknown;
  readonly page?: string;
}

export interface StudioSandboxPreviewHandle {
  readPreviewFile(file: SandboxPageFile, buildUuid: string, instanceId: string | null, version: string | null, key: string | null): Buffer | null;
  readPreviewMeta(buildUuid: string, instanceId: string | null, key: string | null): StudioSandboxPreviewMeta | null;
  invokePreview(
    buildUuid: string,
    instanceId: string | null,
    key: string | null,
    locale: string | null,
    call: StudioSandboxPageCall,
    signal?: AbortSignal,
  ): Promise<StudioSandboxCall | null>;
  /** The draft's `stage_data` read, as `GET /api/stage/<plugin_uuid>` answers it for an installed page; `address` is that address. */
  readPreviewStage(buildUuid: string, instanceId: string | null, key: string | null, locale: string | null, address: URL, signal?: AbortSignal): Promise<StudioSandboxCall | null>;
  /** The changes this sandbox announces, until `stop` or the sandbox's own end (`ended`). */
  followPreview(buildUuid: string, instanceId: string | null, key: string | null, changed: (frame: ShellEventFrame) => void): { readonly ended: AbortSignal; stop(): void } | null;
}

interface DraftQueue { tail: Promise<unknown> }

interface Running {
  /** Which sandbox this is (`sandboxKey`). */
  readonly key: string;
  readonly buildUuid: string;
  readonly instanceId: string;
  readonly buildDigest: string;
  /** The build's own version (`StudioBuildResult.version`). */
  readonly version: string;
  readonly files: SandboxPageFiles;
  readonly title: string;
  readonly code: string;
  readonly data: string;
  readonly definition: PluginDefinition;
  readonly space: SandboxSpace;
  /** The draft's plugin, once it started. */
  plugin?: SandboxPlugin;
  /** The plugins it works with, each in this sandbox's own project of the room; and how that project is left. */
  beside: readonly RoomPlugin[];
  leaveRoom?: () => void;
  readonly followers: Set<(frame: ShellEventFrame) => void>;
  readonly ended: AbortController;
  /** The preview page whose call is under way; one draft's calls run one at a time. */
  page?: string;
  /** Scoped to one control check. Only calls begun and completed during it can count. */
  observed?: (action: string) => void;
  active: boolean;
}

/** Tell the open previews what went stale, in the frame an installed page's shell gets. */
function announceChange(running: Running, plugin_uuid: string, { topics, subjects, revision }: InvalidateTarget): void {
  const frame: ShellEventFrame = {
    seq: 0, kind: "invalidate", partition_id: STUDIO_SANDBOX_PARTITION, plugin_uuid, topics: topics ?? ["self"],
    ...(subjects ? { subjects } : {}), ...(revision !== undefined ? { revision } : {}), ...(running.page ? { origin_page: running.page } : {}),
  };
  for (const changed of running.followers) changed(frame);
}

/** The draft's own sandbox, or that of one member's conversation about it: what one of them tests never clears another's. */
const sandboxKey = ({ build_uuid, conversation }: StudioSandboxRef): string => conversation === undefined ? build_uuid : `${build_uuid}/${conversation}`;

const homeKey = (home: string) => createHash("sha256").update(home).digest("hex").slice(0, 16);

/** What went wrong and where in the draft's own files. The platform's own lines are never given: they say nothing to whoever writes the plugin, and name folders of this computer. */
function traceOf(error: unknown, staged: string | undefined): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const frames = staged === undefined ? [] : pluginFramesOf(error);
  let map: SourceMap | undefined;
  try { map = frames.length ? new SourceMap(JSON.parse(readFileSync(join(staged!, STUDIO_BUILD_MAP), "utf8"))) : undefined; } catch { /* Without it the built file's own lines are named. */ }
  return [`${error.name}: ${error.message}`, ...frames.map(({ name, line, column }) => {
    const from = map?.findEntry(line - 1, column - 1);
    const place = from && "originalSource" in from ? `${from.originalSource}:${from.originalLine + 1}:${from.originalColumn + 1}` : `${PLUGIN_PACKAGE_FILES.entry}:${line}:${column}`;
    return `    at ${name ? `${name} (${place})` : place}`;
  })].join("\n");
}

/** The report is read immediately in the caller's language. The builder's diagnostic stack stays separate from the preview text. `staged`: the folder the draft's build runs from. */
function problemOf(code: string, text_key: string, locale: string | null, error?: unknown, owner?: PluginDefinition, staged?: string) {
  const stack = traceOf(error, staged), trace = stack === undefined ? {} : { stack };
  if (owner && error instanceof ActionError) {
    // A draft can name only shared words or its own staged dictionary, never arbitrary workbench keys.
    const text = pluginRefusalWords(error, installedLocalePacks(owner), locale);
    if (text !== null) return { code, text, text_key: error.text_key, ...(error.text_args ? { text_args: error.text_args } : {}), ...trace };
    text_key = error.code === "plugin.grant_denied" ? "workbench.plugin-studio.error.permission-missing" : ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)];
  }
  return { code, text_key, text: readWorkbenchText(text_key, locale), ...trace };
}

const resetProblem = (locale: string | null) => problemOf("reset", "workbench.plugin-studio.error.sandbox-reset", locale);

/** Copies the build, regular files and folders only: a link or anything else in it is not staged (C-03, S-studio-sandbox-contained). */
export function stageStudioBuild(from: string, to: string): void {
  mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(from)) {
    const source = join(from, name), target = join(to, name), stat = lstatSync(source);
    if (stat.isDirectory()) stageStudioBuild(source, target);
    else if (stat.isFile()) writeFileSync(target, readFileSync(source), { mode: 0o600, flag: "wx" });
  }
}

/** The whole staged build's digest (every file's path and bytes, in path order): the identity a sandbox start's release carries. */
function stagedBuildDigest(root: string): string {
  const hash = createHash("sha256");
  const walk = (directory: string, prefix: string): void => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name), rel = prefix ? `${prefix}/${name}` : name;
      if (lstatSync(path).isDirectory()) walk(path, rel);
      else hash.update(rel).update("\0").update(readFileSync(path)).update("\0");
    }
  };
  walk(root, "");
  return hash.digest("hex");
}

const DATA_PREFIX = "molis-work-studio-sandbox-";
const cancelled = () => new ActionError("actions.cancelled", "Sandbox call cancelled", { kind: "cancelled", text_key: "common.error.cancelled" });

/** The caller's own wait on `work`: cancelling ends it at once, whatever `work` is still waiting on (the queue, a start that hangs). */
function raced<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) { work.catch(() => undefined); return Promise.reject(cancelled()); }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(cancelled());
    signal.addEventListener("abort", abort, { once: true });
    work.then(value => { signal.removeEventListener("abort", abort); resolve(value); },
      error => { signal.removeEventListener("abort", abort); reject(error); });
  });
}

const removeEmpty = (folder: string) => { try { rmdirSync(folder); } catch { /* not empty, or gone */ } };

/** The id must be a UUID before it is a path segment (C-03). */
function checkSandboxBuildUuid(buildUuid: string): void {
  if (!isUuid(buildUuid)) throw new ActionError("plugin_builder.draft_missing", "Invalid Studio draft UUID", { kind: "not_found", text_key: "workbench.plugin-studio.error.draft-missing" });
}

/** The page files of a build that has them, each with its digest. */
export type SandboxPageFile = typeof PLUGIN_PACKAGE_FILES.client | typeof PLUGIN_PACKAGE_FILES.style;
type SandboxPageFiles = Readonly<Partial<Record<SandboxPageFile, string>>>;

function sandboxFileUrl({ buildUuid, instanceId, files }: Pick<Running, "buildUuid" | "instanceId" | "files">, file: SandboxPageFile): string | undefined {
  const sha256 = files[file];
  return sha256 ? `/studio-sandbox/${encodeURIComponent(buildUuid)}/${file}?i=${encodeURIComponent(instanceId)}&v=${sha256}&k=${studioSandboxClientKey(buildUuid, instanceId, sha256, file)}` : undefined;
}

function failedSandboxPreview(draft: { readonly build_uuid: string; readonly plugin_uuid: string }, problems: readonly StudioSandboxProblem[]): StudioSandboxPreview {
  return { ok: false, problems: [...problems], build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, has_client: false, actions: [], views: [] };
}

function discardSandboxDirs(running: Pick<Running, "code" | "data">): void {
  rmSync(running.code, { recursive: true, force: true });
  rmSync(running.data, { recursive: true, force: true });
}

async function stopRunningSandbox(running: Running): Promise<void> {
  running.active = false;
  running.ended.abort();
  try { await running.space.close(); } finally { running.leaveRoom?.(); }
}

function parseDraftBuildManifest(draft: SandboxDraftRef): { ok: true; manifest: PluginManifest; version: string } | { ok: false; report: StudioSandboxReport } {
  const failed = (problem: StudioSandboxProblem): { ok: false; report: StudioSandboxReport } => ({ ok: false, report: { ok: false, problems: [problem], actions: [], views: [] } });
  let result: { ok?: unknown; version?: unknown } | undefined;
  try { result = JSON.parse(readFileSync(join(draft.build, "build-result.json"), "utf8")) as { ok?: unknown; version?: unknown }; }
  catch { return failed(problemOf("build-missing", "workbench.plugin-studio.error.build-required", draft.locale)); }
  if (result?.ok !== true) return failed(problemOf("build-failed", "workbench.plugin-studio.error.build-failed", draft.locale));
  let manifest: PluginManifest;
  try { manifest = parsePluginManifest(JSON.parse(readFileSync(join(draft.build, "manifest.json"), "utf8"))); }
  catch (error) {
    const problems = error instanceof ActionError && Array.isArray(error.details?.problems)
      ? (error.details.problems as readonly { code?: unknown; path?: unknown; reason?: unknown; text_key?: unknown; text_args?: unknown }[])
        .filter(item => item && typeof item.reason === "string")
        .map(item => ({
          code: typeof item.code === "string" ? item.code : "manifest-invalid",
          text: typeof item.text_key === "string"
            ? readWorkbenchText(item.text_key, draft.locale, actionErrorTextArgs(item.text_args))
            : typeof item.path === "string" ? `${item.path}: ${item.reason}` : String(item.reason),
        }))
      : [];
    return problems.length ? { ok: false, report: { ok: false, problems, actions: [], views: [] } }
      : failed(problemOf("manifest-invalid", "workbench.plugin-studio.error.description-invalid", draft.locale, error));
  }
  if (manifest.plugin_uuid !== draft.plugin_uuid) return failed(problemOf("plugin-uuid-changed", "workbench.plugin-studio.error.wrong-draft", draft.locale));
  return { ok: true, manifest, version: String(result.version) };
}

function stageDraftDefinition(draftBuild: string, code: string, manifest: PluginManifest, extensionHost: () => Promise<ExtensionHost>): { definition: PluginDefinition; files: SandboxPageFiles } {
  stageStudioBuild(draftBuild, code);
  const files: SandboxPageFiles = Object.fromEntries([PLUGIN_PACKAGE_FILES.client, PLUGIN_PACKAGE_FILES.style].filter(file => existsSync(join(code, file)))
    .map(file => [file, createHash("sha256").update(readFileSync(join(code, file))).digest("hex")]));
  const { [PLUGIN_PACKAGE_FILES.client]: clientSha256, [PLUGIN_PACKAGE_FILES.style]: styleSha256 } = files;
  const read = (path: string) => { try { return readSnapshotFile(join(code, path), MAX_STAGED_FILE_BYTES); } catch { return null; } };
  const localePacks = pluginLocaleReader(manifest, path => read(path)?.toString("utf8") ?? null);
  const release: InstalledRelease = {
    pluginId: manifest.plugin_uuid, digest: stagedBuildDigest(code), directory: code, publishedAt: new Date().toISOString(),
    packaged: { manifest, localePacks, ...packagedBodies(manifest, read), code: { entrySha256: createHash("sha256").update(readFileSync(join(code, PLUGIN_PACKAGE_FILES.entry))).digest("hex"), ...(clientSha256 ? { clientSha256 } : {}), ...(styleSha256 ? { styleSha256 } : {}) } },
  };
  return { definition: codePackageDefinition(release, { host: extensionHost, traced: true }), files };
}

/** What the draft calls of other plugins: what its Manifest requires and what its plan names, less its own actions. */
function neededActions(draft: SandboxDraftRef, manifest: PluginManifest): ReadonlySet<string> {
  const own = new Set(manifest.actions?.map(({ capability_id }) => capability_id));
  return new Set([...(manifest.requires ?? []).map(({ capability_id }) => capability_id), ...draft.needs ?? []].filter(id => !own.has(id)));
}

/** The plugins the Home has installed that offer one of `needed`. */
const installedPackages = (home: string, needed: ReadonlySet<string>): InstalledPackageRef[] => [...homeInstallationDirectory(home).values()].flatMap(({ manifest, record }) =>
  record?.package_digest && isAvailableInstallState(record) && manifest?.actions?.some(({ capability_id }) => needed.has(capability_id)) ? [{ manifest, package_digest: record.package_digest }] : []);

/** The copy of the draft's plugin the Home has installed. */
function installedCopy(home: string, pluginUuid: string): InstalledRelease | undefined {
  const { record } = homeInstallationDirectory(home).get(pluginUuid) ?? {};
  return record?.package_digest && record.state !== "uninstalled" ? new PluginPackageStore(home).installed(record) : undefined;
}

/**
 * What the library does not have as this version's schema declares it. Nobody changes a table that is there, the platform no more than the
 * plugin: a version that counts on a changed one would fail on the person's data, and only there.
 */
function schemaLeftUndone(library: string, manifest: PluginManifest): string[] {
  const declared = manifest.databases?.partition;
  if (!declared || !existsSync(library)) return [];
  return readSqliteStore(library, db => {
    const { tables: has } = describeSqliteSchema(db), wants = describeSqliteBaseline(declared).tables;
    return Object.entries(wants).flatMap(([table, { columns }]) => {
      // One that is not there yet is made as it is declared.
      if (!has[table]) return [];
      const here = has[table].columns, named = new Set(here.map(({ name }) => name)), wanted = new Set(columns.map(({ name }) => name));
      return [...columns.filter(({ name }) => !named.has(name)).map(({ name }) => `${table}.${name} is not there`),
        ...here.filter(({ name, notnull, default: fallback, pk }) => !wanted.has(name) && notnull && fallback === null && !pk).map(({ name }) => `${table}.${name} must still be filled`)];
    });
  });
}

/** What the draft's Manifest declares the action takes. The extension process offers no action the Manifest does not declare. */
const declaredInput = (manifest: PluginManifest, capabilityId: string): ActionSchema =>
  manifest.actions?.find(action => action.capability_id === capabilityId)?.action?.input_schema ?? {};

/** `from`: the draft's page, which reaches what its plugin may; whoever tests the draft may also call a plugin beside it, to give it something to work with. */
async function invokeRunningSandbox(running: Running, locale: string | null, call: StudioSandboxPageCall, from: "page" | "tester", signal?: AbortSignal): Promise<StudioSandboxCall> {
  const { space } = running, draft = running.plugin!, asked = call.provider_id ?? draft.context.provider_id;
  const owner = asked === draft.context.provider_id ? draft.definition : undefined, manifest = owner?.manifest ?? running.beside.find(plugin => plugin.manifest.plugin_uuid === asked && plugin.problem === undefined)?.manifest;
  const refused = (code: string, key: string, error?: unknown, owner?: PluginDefinition): StudioSandboxCall => ({ ok: false, error: problemOf(code, key, locale, error, owner, owner && running.code), invalidated: [], ...keptOf() });
  const keptOf = () => { const kept = space.kept(locale); return kept.length ? { kept } : {}; };
  if (!manifest) return refused("actions.forbidden", "common.error.forbidden");
  if (!manifest.actions?.some(({ capability_id }) => capability_id === call.capability_id)) return refused("action-missing", "common.error.not-found");
  // The input is held to the action's own contract as an installed call's is (kernel `assertActionInput`): what it refuses after installing it refuses here.
  let input: unknown;
  try { input = assertActionInput(declaredInput(manifest, call.capability_id), call.input); }
  catch (error) { return refused(error instanceof ActionError ? error.code : "action-failed", "common.error.invalid", error, owner); }
  const stale = space.invalidated(draft), before = stale.length;
  const observed = from === "page" && owner ? running.observed : undefined;
  running.page = call.page;
  try {
    const output = await raced(from === "page" ? space.pageCall(draft, { ...call, provider_id: asked, input }, locale, signal) : space.call(manifest, { capability_id: call.capability_id, input }, locale, signal), signal);
    if (running.active && observed && running.observed === observed) observed(call.capability_id);
    const settled = settledInvalidation(manifest, call.capability_id, input, output);
    if (settled && running.active) announceChange(running, manifest.plugin_uuid, settled.target);
    return { ok: true, output, invalidated: stale.slice(before), ...keptOf() };
  } catch (error) {
    return { ...refused(error instanceof ActionError ? error.code : "action-failed", "common.error.internal", error, owner), invalidated: stale.slice(before) };
  } finally { running.page = undefined; }
}

/** The contribution that draws the draft's stage, or its first one: what opens in the preview. */
export const previewContribution = (manifest: PluginManifest, contributions: readonly UiPageContribution[]): UiPageContribution | undefined =>
  contributions.find(item => item.descriptor.contribution_id === stageContributionId(manifest)) ?? contributions[0];

/** One stage or object read, by the rules and in the shape of `handlePluginStageDataHttp`. A sandbox has no artifacts and no other plugins. */
async function readRunningStage(running: Running, locale: string | null, address: URL, signal?: AbortSignal): Promise<StudioSandboxCall> {
  const { manifest } = running.definition, view = previewContribution(manifest, running.plugin?.contribution.views ?? []);
  const target = stageRequest(address), object = target?.object;
  const action = target?.plugin === manifest.plugin_uuid ? object ? stageObjectAction(manifest) : stageDataAction(manifest) : undefined;
  if (!action || !view) throw new ActionError("actions.missing", "Draft did not declare this stage read", { text_key: "common.error.not-found" });
  const input = stageReadInput(manifest, view, address, object);
  const read = await invokeRunningSandbox(running, locale, { capability_id: action.capability_id, input: object ? { ...input, object_id: object.id } : input }, "page", signal);
  if (!read.ok) return read;
  const facts = object ? undefined : stageOpeningView(manifest)?.stage_data?.context;
  return { ...read, output: { producer: running.instanceId, page: { data: read.output, request: input, object, ...(facts ? { context: { creatable_kinds: [] } } : {}) } } };
}

class StudioSandbox implements StudioSandboxPort {
  readonly #home: string;
  readonly #codeRoot: string;
  readonly #tempParent: string;
  readonly #prefix: string;
  readonly #room: SandboxRoom;
  #dataRoot: string | undefined;
  readonly #running = new Map<string, Running>();
  readonly #stopping = new Set<Promise<void>>();
  readonly #queues = new Map<string, DraftQueue>();
  #closed = false;

  constructor(home: string, private readonly options: StudioSandboxOptions) {
    this.#home = realpathSync(home);
    this.#codeRoot = join(this.#home, "plugin-packages", STUDIO_SANDBOX_DIRECTORY);
    this.#tempParent = realpathSync(options.dataRoot ?? tmpdir());
    this.#prefix = `${DATA_PREFIX}${homeKey(this.#home)}-`;
    this.#room = new SandboxRoom(pluginHomeFor(this.#home), () => this.#data());
  }

  #data(): string {
    return this.#dataRoot ??= realpathSync(mkdtempSync(join(this.#tempParent, this.#prefix)));
  }

  #queued<T>(sandbox: StudioSandboxRef, work: (queue: DraftQueue) => Promise<T>): Promise<T> {
    try { checkSandboxBuildUuid(sandbox.build_uuid); } catch (error) { return Promise.reject(error); }
    return this.#onQueue(sandboxKey(sandbox), work);
  }

  #onQueue<T>(key: string, work: (queue: DraftQueue) => Promise<T>): Promise<T> {
    if (this.#closed) return Promise.reject(stopped());
    const queue = this.#queues.get(key) ?? { tail: Promise.resolve() };
    const next = queue.tail.catch(() => undefined).then(() => work(queue));
    queue.tail = next;
    this.#queues.set(key, queue);
    void next.finally(() => { if (this.#queues.get(key)?.tail === next) this.#queues.delete(key); }).catch(() => undefined);
    return next;
  }

  start(draft: SandboxDraftRef, signal?: AbortSignal): Promise<StudioSandboxReport> {
    return raced(this.#queued(draft, queue => this.#start(draft, queue, signal)), signal);
  }

  invoke(draft: Parameters<StudioSandboxPort["invoke"]>[0], call: Parameters<StudioSandboxPort["invoke"]>[1], signal?: AbortSignal): Promise<StudioSandboxCall> {
    const key = sandboxKey(draft);
    return raced(this.#queued(draft, async queue => {
      signal?.throwIfAborted();
      if (this.#queues.get(key) !== queue || !this.#running.get(key)?.plugin) {
        const report = await this.#start(draft, queue, signal);
        if (!report.ok) return { ok: false, error: report.problems[0] ?? problemOf("not-started", "workbench.plugin-studio.error.start-failed", draft.locale), invalidated: [] };
      }
      signal?.throwIfAborted();
      const running = this.#running.get(key);
      if (!running?.plugin) return { ok: false, error: resetProblem(draft.locale), invalidated: [] };
      return invokeRunningSandbox(running, draft.locale, call, "tester", signal);
    }), signal);
  }

  preview(draft: Parameters<StudioSandboxPort["preview"]>[0], signal?: AbortSignal): Promise<StudioSandboxPreview> {
    const key = sandboxKey(draft);
    return raced(this.#queued(draft, async queue => {
      signal?.throwIfAborted();
      let current = this.#queues.get(key) === queue ? this.#running.get(key) : undefined;
      const nextDigest = existsSync(draft.build) ? stagedBuildDigest(draft.build) : null;
      if (!current?.plugin || !current.active || nextDigest === null || current.buildDigest !== nextDigest) {
        const report = await this.#start(draft, queue, signal);
        if (!report.ok) return failedSandboxPreview(draft, report.problems);
        current = this.#running.get(key);
      }
      signal?.throwIfAborted();
      if (!current?.plugin || !current.active) return failedSandboxPreview(draft, [resetProblem(draft.locale)]);
      const preview_url = `/studio-sandbox/${encodeURIComponent(draft.build_uuid)}?i=${encodeURIComponent(current.instanceId)}&k=${studioSandboxPreviewKey(draft.build_uuid, current.instanceId)}`;
      const client_url = sandboxFileUrl(current, PLUGIN_PACKAGE_FILES.client);
      return {
        ok: true, problems: [], build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid,
        version: current.version, instance_id: current.instanceId, has_client: client_url !== undefined, preview_url,
        ...(client_url ? { client_url } : {}),
        actions: current.space.offered(current.plugin, draft.locale),
        views: (current.plugin.contribution.views ?? []).map(view => view.descriptor.contribution_id),
      };
    }), signal);
  }

  async rehearse(draft: SandboxDraftRef, signal?: AbortSignal): Promise<StudioRehearsal> {
    const own = { ...draft, conversation: `rehearsal-${randomUUID()}` };
    try { return await raced(this.#queued(own, queue => this.#rehearse(own, queue, signal)), signal); }
    finally { await this.#drop(sandboxKey(own)); }
  }

  async #rehearse(draft: SandboxDraftRef, queue: DraftQueue, signal?: AbortSignal): Promise<StudioRehearsal> {
    const problem = (code: string, key: string, error?: unknown) => ({ ok: false, problems: [problemOf(code, key, draft.locale, error)] });
    const installed = installedCopy(this.#home, draft.plugin_uuid);
    if (!installed) return problem("not-installed", "common.error.not-found");
    const report = await this.#start(draft, queue, signal, codePackageDefinition(installed, { host: this.#extensionHost }));
    if (!report.ok) return { ok: false, problems: report.problems };
    const running = this.#running.get(sandboxKey(draft)), manifest = running?.definition.manifest;
    if (!running?.plugin || !manifest) return { ok: false, problems: [resetProblem(draft.locale)] };
    const ask = (capability_id: string, input: unknown = {}, limit?: AbortSignal) => invokeRunningSandbox(running, draft.locale, { capability_id, input }, "tester", limit ? AbortSignal.any([limit, ...(signal ? [signal] : [])]) : signal);
    // A read that comes to no answer is no answer, whichever version it is of: whoever waits for this one hears so.
    const first = AbortSignal.timeout(REHEARSED_READS_MS);
    const answered = new Map<string, Shown>(), answers = new Map<string, Shown>();
    for (const id of openReads(installed.packaged.manifest)) { const { ok, output } = await ask(id, {}, first); if (ok) answered.set(id, shownIn(output)); }
    const before = running.plugin;
    try { running.plugin = await running.space.replace(before, running.definition); } catch (error) { return problem("start-failed", "workbench.plugin-studio.error.data-left-behind", error); }
    const problems: StudioSandboxProblem[] = [];
    const lost = (code: string, detail: string) => problems.push({ ...problemOf(code, "workbench.plugin-studio.error.data-left-behind", draft.locale), detail });
    // The library here was made by the installed version alone; the person's own may still have a table that an earlier one left. Its names are all that is read of it.
    const theirs = pluginLibraryFile(partitionRoot(this.#home, PERSONAL_SPACE_PROJECT_ID), draft.plugin_uuid);
    for (const detail of new Set([studioSandboxLibraryScope(running.data, draft.plugin_uuid, "").libraryPath(), theirs].flatMap(library => schemaLeftUndone(library, manifest)))) lost("schema-undone", detail);
    // What it no longer offers was taken away on purpose; what it still offers has to answer, and to show what was there.
    const then = AbortSignal.timeout(REHEARSED_READS_MS);
    for (const id of openReads(manifest).filter(one => answered.has(one))) {
      const { ok, error, output } = await ask(id, {}, then);
      if (ok) answers.set(id, shownIn(output));
      else lost("read-failed", `${id}: ${error?.text ?? ""} (${error?.code ?? ""})`);
    }
    for (const id of outOfSight(answered, answers)) lost("read-empty", `${id} answered entries with the installed version and answers none of them now: read them from where they are, or copy them in start with moveRows`);
    const refused = await draft.tables?.oneMore(ask, report.placed ?? []);
    if (refused) lost("write-failed", refused);
    return { ok: problems.length === 0, problems };
  }

  readPreviewFile(file: SandboxPageFile, buildUuid: string, instanceId: string | null, version: string | null, key: string | null): Buffer | null {
    if (!isUuid(buildUuid) || !instanceId || !version || !key) return null;
    const running = this.#instance(buildUuid, instanceId);
    if (!running?.active || running.files[file] !== version) return null;
    if (!secretMatches(studioSandboxClientKey(buildUuid, instanceId, version, file), key)) return null;
    try {
      const bytes = readSnapshotFile(join(running.code, file), MAX_STAGED_FILE_BYTES);
      return createHash("sha256").update(bytes).digest("hex") === version ? bytes : null;
    } catch { return null; }
  }

  /** An address names a draft and one instance of it, whichever of the draft's sandboxes that runs in. */
  #instance(buildUuid: string, instanceId: string): Running | undefined {
    return [...this.#running.values()].find(running => running.buildUuid === buildUuid && running.instanceId === instanceId);
  }

  /** The running instance a preview address was signed for; a reset or a new start leaves none (C-09). */
  #previewed(buildUuid: string, instanceId: string | null, key: string | null): Running | null {
    if (!isUuid(buildUuid) || !instanceId || !key || !secretMatches(studioSandboxPreviewKey(buildUuid, instanceId), key)) return null;
    const running = this.#instance(buildUuid, instanceId);
    return running?.active && running.plugin ? running : null;
  }

  readPreviewMeta(buildUuid: string, instanceId: string | null, key: string | null): StudioSandboxPreviewMeta | null {
    const running = this.#previewed(buildUuid, instanceId, key);
    if (!running) return null;
    const client_url = sandboxFileUrl(running, PLUGIN_PACKAGE_FILES.client), style_url = sandboxFileUrl(running, PLUGIN_PACKAGE_FILES.style);
    return {
      build_uuid: buildUuid, plugin_uuid: running.definition.manifest.plugin_uuid, instance_id: running.instanceId, title: running.title,
      ...(client_url ? { client_url } : {}), ...(style_url ? { style_url } : {}), manifest: running.definition.manifest,
      contributions: running.plugin!.contribution.views ?? [], words: installedLocalePacks(running.definition),
    };
  }

  invokePreview(
    buildUuid: string, instanceId: string | null, key: string | null, locale: string | null,
    call: StudioSandboxPageCall, signal?: AbortSignal,
  ): Promise<StudioSandboxCall | null> {
    return this.#onPreviewed(buildUuid, instanceId, key, running => invokeRunningSandbox(running, locale, call, "page", signal), signal);
  }

  readPreviewStage(buildUuid: string, instanceId: string | null, key: string | null, locale: string | null, address: URL, signal?: AbortSignal): Promise<StudioSandboxCall | null> {
    return this.#onPreviewed(buildUuid, instanceId, key, running => readRunningStage(running, locale, address, signal), signal);
  }

  async #onPreviewed<T>(buildUuid: string, instanceId: string | null, key: string | null, work: (running: Running) => Promise<T>, signal?: AbortSignal): Promise<T | null> {
    const shown = this.#previewed(buildUuid, instanceId, key);
    if (!shown) return null;
    return raced(this.#onQueue(shown.key, async () => {
      signal?.throwIfAborted();
      const running = this.#previewed(buildUuid, instanceId, key);
      return running && work(running);
    }), signal);
  }

  followPreview(buildUuid: string, instanceId: string | null, key: string | null, changed: (frame: ShellEventFrame) => void) {
    const running = this.#previewed(buildUuid, instanceId, key);
    if (!running) return null;
    running.followers.add(changed);
    return { ended: running.ended.signal, stop: () => { running.followers.delete(changed); } };
  }

  async reset(sandbox: StudioSandboxRef): Promise<void> {
    checkSandboxBuildUuid(sandbox.build_uuid);
    await this.#drop(sandboxKey(sandbox));
  }

  instance(sandbox: StudioSandboxRef): string | null {
    const current = this.#running.get(sandboxKey(sandbox));
    return current?.active && current.plugin ? current.instanceId : null;
  }

  async observePage(sandbox: StudioSandboxRef, capability: string, check: () => Promise<boolean>) {
    const current = this.#running.get(sandboxKey(sandbox));
    if (!current?.active || !current.plugin || current.observed) return { visible: false, completed: false };
    let completed = false;
    current.observed = id => { if (id === capability) completed = true; };
    try {
      const visible = await check();
      return { visible, completed };
    } finally { delete current.observed; }
  }

  /** Restart just the draft in its room. Unlike reset/start, this keeps the database, peers and seed history. */
  reopen(sandbox: StudioSandboxRef, signal?: AbortSignal): Promise<boolean> {
    const key = sandboxKey(sandbox);
    return raced(this.#queued(sandbox, async queue => {
      signal?.throwIfAborted();
      const current = this.#running.get(key);
      if (this.#queues.get(key) !== queue || !current?.plugin || !current.active) return false;
      const previous = current.plugin;
      delete current.plugin;
      try {
        current.plugin = await current.space.replace(previous, current.definition);
      } catch (error) {
        if (this.#running.get(key) === current) await this.#remove(current);
        throw error;
      }
      return current.active && this.#running.get(key) === current;
    }), signal);
  }

  running(sandbox: StudioSandboxRef): string | null {
    const running = this.#running.get(sandboxKey(sandbox));
    return running?.active && running.plugin ? running.version : null;
  }

  kept(sandbox: StudioSandboxRef, locale: string | null) {
    const running = this.#running.get(sandboxKey(sandbox));
    return running?.active ? running.space.kept(locale) : [];
  }

  async clear(buildUuid: string): Promise<void> {
    checkSandboxBuildUuid(buildUuid);
    const ofDraft = (key: string) => key === buildUuid || key.startsWith(`${buildUuid}/`);
    await Promise.all([...new Set([...this.#running.keys(), ...this.#queues.keys()])].filter(ofDraft).map(key => this.#drop(key)));
  }

  async #drop(key: string): Promise<void> {
    this.#queues.delete(key);
    const running = this.#running.get(key);
    if (running) await this.#remove(running);
  }

  async #remove(running: Running): Promise<void> {
    if (this.#running.get(running.key) === running) this.#running.delete(running.key);
    const stopping = stopRunningSandbox(running);
    this.#stopping.add(stopping);
    try { await stopping; } finally { this.#stopping.delete(stopping); }
    discardSandboxDirs(running);
    removeEmpty(dirname(running.code));
    removeEmpty(dirname(running.data));
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#queues.clear();
    await Promise.allSettled([...this.#stopping, ...Array.from(this.#running.keys(), key => this.#drop(key))]);
    await this.#room.close();
    this.clearLeftovers();
  }

  clearLeftovers(): void {
    rmSync(this.#codeRoot, { recursive: true, force: true });
    for (const name of readdirSync(this.#tempParent)) {
      if (!name.startsWith(this.#prefix)) continue;
      const path = join(this.#tempParent, name), stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat?.isDirectory() && !stat.isSymbolicLink() && (typeof process.getuid !== "function" || stat.uid === process.getuid())) rmSync(path, { recursive: true, force: true });
    }
    this.#dataRoot = undefined;
  }

  readonly #extensionHost = () => (this.options.extensionHost ?? (() => homeExtensionHost(this.#home)))();

  /** `first`: another version of the draft's plugin to start in its stead, whose place the draft's build is to take. */
  async #start(draft: SandboxDraftRef, queue: DraftQueue, signal?: AbortSignal, first?: PluginDefinition): Promise<StudioSandboxReport> {
    const failed = (problem: StudioSandboxProblem): StudioSandboxReport => ({ ok: false, problems: [problem], actions: [], views: [] });
    const reset = () => failed(resetProblem(draft.locale));
    const key = sandboxKey(draft);
    signal?.throwIfAborted();
    if (this.#queues.get(key) !== queue) return reset();
    const previous = this.#running.get(key);
    if (previous) {
      await this.#remove(previous);
      signal?.throwIfAborted();
      if (this.#queues.get(key) !== queue) return reset();
    }
    const parsed = parseDraftBuildManifest(draft);
    if (!parsed.ok) return parsed.report;
    const base = { code: join(this.#codeRoot, draft.build_uuid), data: join(this.#data(), draft.build_uuid) };
    mkdirSync(base.code, { recursive: true, mode: 0o700 });
    mkdirSync(base.data, { recursive: true, mode: 0o700 });
    const code = mkdtempSync(join(base.code, "s-")), data = realpathSync(mkdtempSync(join(base.data, "s-")));
    const buildDigest = stagedBuildDigest(draft.build);
    let staged: { definition: PluginDefinition; files: SandboxPageFiles };
    try { staged = stageDraftDefinition(draft.build, code, parsed.manifest, this.#extensionHost); }
    catch (error) { discardSandboxDirs({ code, data }); return failed(problemOf("stage-failed", "workbench.plugin-studio.error.stage-failed", draft.locale, error)); }
    const { manifest, version } = parsed;
    const current: Running = {
      key, buildUuid: draft.build_uuid, instanceId: randomUUID(), buildDigest, version, files: staged.files, title: manifest.name || draft.plugin_uuid, code, data,
      definition: staged.definition, beside: [], followers: new Set(), ended: new AbortController(), active: true,
      space: new SandboxSpace({ data, buildUuid: draft.build_uuid, home: pluginHomeFor(this.#home), changed: (pluginUuid, target) => announceChange(current, pluginUuid, target) }),
    };
    this.#running.set(key, current);
    const replaced = () => this.#running.get(key) !== current;
    try {
      const needed = neededActions(draft, manifest);
      await this.#bringBeside(current, needed, draft, signal);
      if (!replaced()) current.plugin = await current.space.start(first ?? staged.definition);
      if (replaced()) {
        await this.#remove(current);
        return reset();
      }
      // The person's own tables are in it before anyone looks at it.
      const placed = await draft.tables?.place((capability_id, input) => invokeRunningSandbox(current, draft.locale, { capability_id, input }, "tester", signal), signal) ?? [];
      const { contribution } = current.plugin!, offered = new Set(current.beside.flatMap(({ manifest: { actions }, problem }) => problem === undefined ? (actions ?? []).map(({ capability_id }) => capability_id) : []));
      const absent = [...needed].filter(id => !offered.has(id));
      return {
        ok: true, version, problems: [],
        actions: (contribution.actions ?? []).map(({ capability_id }) => ({ capability_id })),
        views: (contribution.views ?? []).map(view => view.descriptor.contribution_id),
        ...(current.beside.length ? { beside: current.beside.map(({ manifest: { plugin_uuid, name, actions }, problem }) => problem === undefined
          ? { plugin_uuid, name, ok: true, actions: (actions ?? []).map(({ capability_id }) => capability_id) }
          : { plugin_uuid, name, ok: false, actions: [], problem: problemOf("start-failed", "workbench.plugin-studio.error.start-failed", draft.locale, problem) }) } : {}), ...(absent.length ? { absent } : {}), ...(placed.length ? { placed } : {}),
      };
    } catch (error) {
      try { return failed(problemOf("start-failed", "workbench.plugin-studio.error.start-failed", draft.locale, error, staged.definition, code)); }
      finally { await this.#remove(current); }
    }
  }

  /** The plugins the draft works with, in the room. One that does not start there is said to be missing; the draft starts without it, as it would without it installed. */
  async #bringBeside(current: Running, needed: ReadonlySet<string>, draft: SandboxDraftRef, signal?: AbortSignal): Promise<void> {
    if (!needed.size) return;
    const packages = installedPackages(this.#home, needed).filter(({ manifest }) => manifest.plugin_uuid !== draft.plugin_uuid);
    if (!packages.length) return;
    const { plugins, close } = await this.#room.project(packages, signal);
    current.leaveRoom = close;
    current.beside = plugins;
    if (current.active) for (const plugin of plugins) if (plugin.problem === undefined) current.space.offer(plugin);
    if (!current.active) close();
  }
}

/** Each Home's sandbox. The container remembers the Home's real path, so closing finds it even once the Home is gone. */
const sandboxes = homeBinding<StudioSandbox>("studio-sandbox", {
  // Its Host closes it first (`closePluginStudioSandbox`); one left bound when the Home is let go is closed here, not lost.
  release: sandbox => { void sandbox.close().catch(error => hostLog.warn("studio", "sandbox_close_failed", error)); },
});

/** The Home's sandbox. The first call in a Host removes what an earlier run left; `closePluginStudioSandbox` removes it all on close. */
export function pluginStudioSandboxFor(home: string, options: StudioSandboxOptions = {}): StudioSandboxPort {
  const existing = sandboxes.get(home);
  if (existing) return existing;
  const sandbox = new StudioSandbox(homeTablesKey(home), options);
  sandbox.clearLeftovers();
  sandboxes.bind(home, sandbox);
  return sandbox;
}

/** Returns the active sandbox preview handle for a Home (if a sandbox has been created), without mutating or creating one. */
export const studioSandboxPreviewHandle = (home: string): StudioSandboxPreviewHandle | undefined => sandboxes.get(home);

/** Stops the Home's sandboxes and removes what they left, as the Host closes. */
export async function closePluginStudioSandbox(home: string): Promise<void> {
  const sandbox = sandboxes.get(home);
  if (!sandbox) return;
  sandboxes.drop(home, sandbox);
  await sandbox.close();
}
