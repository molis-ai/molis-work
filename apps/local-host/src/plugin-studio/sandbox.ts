import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { ACTION_ERROR_TEXT_KEYS, ActionError, type ActionExecutionContext, type ActionSchema, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginContribution, type PluginDefinition, pluginErrors, type PluginManifest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTarget } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { stageContributionId, stageDataAction, stageObjectAction, stageOpeningView } from "@molis-ai/molis-work-app-workbench";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { pluginHoldsNow, pluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { actionErrorKind, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import type { StudioSandboxCall, StudioSandboxPort, StudioSandboxPreview, StudioSandboxProblem, StudioSandboxRef, StudioSandboxReport } from "@molis-ai/molis-work-plugin-studio";
import { readSnapshotFile, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { createPluginUiClient, type PluginTextReader, UiHost } from "@molis-ai/molis-work-ui-host";
import { type ExtensionHost, homeExtensionHost } from "../extension-host/extension-host.js";
import { codePackageDefinition, installedLocalePacks } from "../installed-code-definition.js";
import type { InstalledRelease } from "../installed-release.js";
import { carriedPermissions } from "../plugin-callers.js";
import { PartitionPrivateStorage } from "../partition-private-storage.js";
import { pluginInteraction } from "../plugin-agent-service.js";
import { openPartitionPluginDatabase } from "../plugin-home-database-client.js";
import { pluginRetrieval } from "../plugin-host-services.js";
import { actionErrorTextArgs, homeBinding, homeTablesKey, hostLog, pluginRefusalWords, readWorkbenchText, runWithLocale } from "@molis-ai/molis-work-host-base";
import { settledInvalidation } from "../plugin-route-operations.js";
import { stageReadInput, stageRequest } from "../plugin-stage-data-http.js";
import { invalidationTarget } from "../shell-events.js";
import { isWebLocale } from "../web-locale.js";

/**
 * The folder under `plugin-packages/` where the Studio's sandbox stages a draft's build (`plugin-studio/sandbox.ts`). It is inside the
 * ExtensionHost's code root, so no root is widened; every reader of the Home's kept packages skips it by this name, so a sandboxed build
 * is never taken for an installed plugin.
 */
export const STUDIO_SANDBOX_DIRECTORY = ".studio-sandbox";
export const isStudioSandboxEntry = (name: string): boolean => name === STUDIO_SANDBOX_DIRECTORY;

/** The sandbox's own partition id: no real partition has it (a real one is a project id or `personal`). */
export const STUDIO_SANDBOX_PARTITION = "studio-sandbox";

export interface StudioSandboxOptions {
  /** The Home's ExtensionHost; tests may hand another. */
  extensionHost?(): Promise<ExtensionHost>;
  /** Where the temporary partitions go; the system's temporary folder unless given. */
  dataRoot?: string;
}

/** Per-Host process secret for sandbox preview URLs and `client.mjs` module keys (C-01); never written down. */
const STUDIO_SANDBOX_PREVIEW_SECRET = randomBytes(32);
const MAX_STAGED_FILE_BYTES = 64 * 1024 * 1024;

export function studioSandboxPreviewKey(buildUuid: string, instanceId: string): string {
  return createHmac("sha256", STUDIO_SANDBOX_PREVIEW_SECRET).update(`studio-preview\0${buildUuid}\0${instanceId}`).digest("hex");
}

/** One key for each file: a script's never opens a stylesheet. */
export function studioSandboxClientKey(buildUuid: string, instanceId: string, sha256: string, file: SandboxPageFile = PLUGIN_PACKAGE_FILES.client): string {
  return createHmac("sha256", STUDIO_SANDBOX_PREVIEW_SECRET).update(`studio-${file}\0${buildUuid}\0${instanceId}\0${sha256}`).digest("hex");
}

function sameSecretHex(expected: string, given: string | null): boolean {
  if (!given) return false;
  const a = Buffer.from(expected), b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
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
  readonly context: PluginStartContext;
  readonly contribution: PluginContribution | undefined;
  readonly invalidated: unknown[];
  readonly followers: Set<(frame: ShellEventFrame) => void>;
  readonly ended: AbortController;
  readonly release: () => void;
  /** The preview page whose call is under way; one draft's calls run one at a time. */
  page?: string;
  active: boolean;
}

/** Tell the open previews what went stale, in the frame an installed page's shell gets. */
function announceChange(running: Running, { topics, subjects, revision }: InvalidateTarget): void {
  const frame: ShellEventFrame = {
    seq: 0, kind: "invalidate", partition_id: STUDIO_SANDBOX_PARTITION, plugin_uuid: running.context.plugin_id, topics: topics ?? ["self"],
    ...(subjects ? { subjects } : {}), ...(revision !== undefined ? { revision } : {}), ...(running.page ? { origin_page: running.page } : {}),
  };
  for (const changed of running.followers) changed(frame);
}

/** The draft's own sandbox, or that of one member's conversation about it: what one of them tests never clears another's. */
const sandboxKey = ({ build_uuid, conversation }: StudioSandboxRef): string => conversation === undefined ? build_uuid : `${build_uuid}/${conversation}`;

const homeKey = (home: string) => createHash("sha256").update(home).digest("hex").slice(0, 16);

/** The report is read immediately in the caller's language. The builder's diagnostic stack stays separate from the preview text. */
function problemOf(code: string, text_key: string, locale: string | null, error?: unknown, owner?: PluginDefinition) {
  const trace = error instanceof Error && typeof error.stack === "string" && error.stack ? { stack: error.stack } : {};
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

/**
 * The sandbox library's scope in its temporary partition `data`: the library is `libraries/<plugin_uuid>.db` there, and any path the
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

const DATA_PREFIX = "molis-work-studio-sandbox-";
const stopped = () => pluginErrors.state_invalid("Studio sandbox stopped", { key: "workbench.plugin-studio.error.sandbox-stopped" });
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
  try { await running.definition.stop?.(running.context); }
  catch { /* stopping is best effort: the worker ends either way */ }
  finally { running.release(); }
}

function parseDraftBuildManifest(draft: Parameters<StudioSandboxPort["start"]>[0]): { ok: true; manifest: PluginManifest; version: string } | { ok: false; report: StudioSandboxReport } {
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
  const localePacks = pluginLocaleReader(manifest, path => {
    try { return readSnapshotFile(join(code, path), MAX_STAGED_FILE_BYTES).toString("utf8"); } catch { return null; }
  });
  const release: InstalledRelease = {
    pluginId: manifest.plugin_uuid, digest: stagedBuildDigest(code), directory: code, publishedAt: new Date().toISOString(),
    packaged: { manifest, localePacks, code: { entrySha256: createHash("sha256").update(readFileSync(join(code, PLUGIN_PACKAGE_FILES.entry))).digest("hex"), ...(clientSha256 ? { clientSha256 } : {}), ...(styleSha256 ? { styleSha256 } : {}) } },
  };
  return { definition: codePackageDefinition(release, { host: extensionHost }), files };
}

function createSandboxRunning(
  draft: Parameters<StudioSandboxPort["start"]>[0], { manifest, version }: { manifest: PluginManifest; version: string }, code: string, data: string, buildDigest: string,
  staged: { definition: PluginDefinition; files: SandboxPageFiles },
): { running: Running; attachServices: () => void } {
  const install_id = `${STUDIO_SANDBOX_PARTITION}:${draft.build_uuid}`, installation_generation = randomUUID();
  // The Manifest's own permissions, in memory for this sandbox only: never the person's grants, never written anywhere.
  const grants = [...new Set(manifest.permissions.map(item => item.permission))];
  const releases: Array<() => void> = [];
  let running: Running | undefined;
  const context: PluginStartContext = {
    install_id, installation_generation, provider_id: manifest.plugin_uuid, plugin_id: manifest.plugin_uuid,
    deployment: "local", grants, project_id: STUDIO_SANDBOX_PARTITION, actor_id: LOCAL_PERSON_ACTOR_ID,
    requireGrant: (permission: string) => {
      if (!running?.active) throw stopped();
      if (!grants.includes(permission)) throw pluginErrors.grant_denied(`Sandbox plugin did not declare ${permission}`, { key: "workbench.plugin-studio.error.permission-missing" });
    },
  };
  running = {
    key: sandboxKey(draft), buildUuid: draft.build_uuid, instanceId: randomUUID(), buildDigest, version, files: staged.files,
    title: manifest.name || draft.plugin_uuid, code, data, definition: staged.definition, context, contribution: undefined, invalidated: [], followers: new Set(), ended: new AbortController(), active: true,
    release: () => { running!.active = false; running!.ended.abort(); for (const item of releases.splice(0)) { try { item(); } catch { /* released with the sandbox */ } } },
  };
  const current = running;
  const attachServices = () => {
    // Only services that stay inside, the same implementations an installed plugin gets: no connection, secret, model, sync or real partition.
    // Its private values are in this process's memory and go with the sandbox.
    const storage = new PartitionPrivateStorage({ homeDirectory: null, partitionRoot: null });
    releases.push(() => storage.close());
    const services: Record<string, unknown> = { storage: storage.forPlugin(context, manifest), interaction: pluginInteraction,
      retrieval: pluginRetrieval(() => { if (!current.active) throw stopped(); }) };
    if (grants.includes("ui:register")) {
      const ui = createPluginUiClient(new UiHost(), context, manifest, { invalidate: target => {
        if (!current.active) return;
        const checked = invalidationTarget(target);
        current.invalidated.push(target ?? null);
        announceChange(current, checked);
      }, active: () => current.active });
      services.ui = ui.client;
      releases.push(() => ui.dispose());
    }
    if (manifest.databases?.partition) {
      let database: ReturnType<typeof openPartitionPluginDatabase> | undefined;
      releases.push(() => { database?.close(); releaseHeldHomeSqlite(data); });
      database = openPartitionPluginDatabase(studioSandboxLibraryScope(data, manifest.plugin_uuid, install_id), data, manifest, context.requireGrant, { install_id, installation_generation });
      services.database = database.client;
    }
    Object.assign(context, { services });
  };
  return { running: current, attachServices };
}

/** What the draft's Manifest declares the action takes. The extension process offers no action the Manifest does not declare. */
const declaredInput = (manifest: PluginManifest, capabilityId: string): ActionSchema =>
  manifest.actions?.find(action => action.capability_id === capabilityId)?.action?.input_schema ?? {};

async function invokeRunningSandbox(running: Running, locale: string | null, call: StudioSandboxPageCall, signal?: AbortSignal): Promise<StudioSandboxCall> {
  if (call.provider_id !== undefined && call.provider_id !== running.context.provider_id) return { ok: false, error: problemOf("actions.forbidden", "common.error.forbidden", locale), invalidated: [] };
  const handler = (running.contribution?.actions ?? []).find(item => item.capability_id === call.capability_id);
  if (!handler) return { ok: false, error: problemOf("action-missing", "common.error.not-found", locale), invalidated: [] };
  // The input is held to the action's own contract as an installed call's is (kernel `assertActionInput`): what it refuses after installing it refuses here.
  let input: unknown;
  try { input = assertActionInput(declaredInput(running.definition.manifest, call.capability_id), call.input); }
  catch (error) { return { ok: false, error: problemOf(error instanceof ActionError ? error.code : "action-failed", "common.error.invalid", locale, error, running.definition), invalidated: [] }; }
  const from = running.invalidated.length;
  const context: ActionExecutionContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID, project_id: STUDIO_SANDBOX_PARTITION, audience: "user", principal: { kind: "system" },
    permissions: carriedPermissions(running.context.grants, permission => pluginHoldsNow(running.context, permission)), call_id: randomUUID(),
    ...(locale ? { locale } : {}), ...(signal ? { signal } : {}),
    current_action: { provider_id: running.context.provider_id, capability_id: handler.capability_id },
    beforeEffect: async () => { signal?.throwIfAborted(); if (!running.active) throw stopped(); },
  };
  running.page = call.page;
  try {
    const handled = async () => handler.handle(context, input);
    const output = await raced(isWebLocale(locale) ? runWithLocale(locale, handled) : handled(), signal);
    const settled = settledInvalidation(running.definition.manifest, handler.capability_id, input, output);
    if (settled && running.active) announceChange(running, settled.target);
    return { ok: true, output, invalidated: running.invalidated.slice(from) };
  } catch (error) {
    return { ok: false, error: problemOf(error instanceof ActionError ? error.code : "action-failed", "common.error.internal", locale, error, running.definition), invalidated: running.invalidated.slice(from) };
  } finally { running.page = undefined; }
}

/** The contribution that draws the draft's stage, or its first one: what opens in the preview. */
export const previewContribution = (manifest: PluginManifest, contributions: readonly UiPageContribution[]): UiPageContribution | undefined =>
  contributions.find(item => item.descriptor.contribution_id === stageContributionId(manifest)) ?? contributions[0];

/** One stage or object read, by the rules and in the shape of `handlePluginStageDataHttp`. A sandbox has no artifacts and no other plugins. */
async function readRunningStage(running: Running, locale: string | null, address: URL, signal?: AbortSignal): Promise<StudioSandboxCall> {
  const { manifest } = running.definition, view = previewContribution(manifest, running.contribution?.views ?? []);
  const target = stageRequest(address), object = target?.object;
  const action = target?.plugin === manifest.plugin_uuid ? object ? stageObjectAction(manifest) : stageDataAction(manifest) : undefined;
  if (!action || !view) throw new ActionError("actions.missing", "Draft did not declare this stage read", { text_key: "common.error.not-found" });
  const input = stageReadInput(manifest, view, address, object);
  const read = await invokeRunningSandbox(running, locale, { capability_id: action.capability_id, input: object ? { ...input, object_id: object.id } : input }, signal);
  if (!read.ok) return read;
  const facts = object ? undefined : stageOpeningView(manifest)?.stage_data?.context;
  return { ...read, output: { producer: running.instanceId, page: { data: read.output, request: input, object, ...(facts ? { context: { creatable_kinds: [] } } : {}) } } };
}

class StudioSandbox implements StudioSandboxPort {
  readonly #home: string;
  readonly #codeRoot: string;
  readonly #tempParent: string;
  readonly #prefix: string;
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

  start(draft: Parameters<StudioSandboxPort["start"]>[0], signal?: AbortSignal): Promise<StudioSandboxReport> {
    return raced(this.#queued(draft, queue => this.#start(draft, queue, signal)), signal);
  }

  invoke(draft: Parameters<StudioSandboxPort["invoke"]>[0], call: Parameters<StudioSandboxPort["invoke"]>[1], signal?: AbortSignal): Promise<StudioSandboxCall> {
    const key = sandboxKey(draft);
    return raced(this.#queued(draft, async queue => {
      signal?.throwIfAborted();
      if (this.#queues.get(key) !== queue || !this.#running.get(key)?.contribution) {
        const report = await this.#start(draft, queue, signal);
        if (!report.ok) return { ok: false, error: report.problems[0] ?? problemOf("not-started", "workbench.plugin-studio.error.start-failed", draft.locale), invalidated: [] };
      }
      signal?.throwIfAborted();
      const running = this.#running.get(key);
      if (!running?.contribution) return { ok: false, error: resetProblem(draft.locale), invalidated: [] };
      return invokeRunningSandbox(running, draft.locale, call, signal);
    }), signal);
  }

  preview(draft: Parameters<StudioSandboxPort["preview"]>[0], signal?: AbortSignal): Promise<StudioSandboxPreview> {
    const key = sandboxKey(draft);
    return raced(this.#queued(draft, async queue => {
      signal?.throwIfAborted();
      let current = this.#queues.get(key) === queue ? this.#running.get(key) : undefined;
      const nextDigest = existsSync(draft.build) ? stagedBuildDigest(draft.build) : null;
      if (!current?.contribution || !current.active || nextDigest === null || current.buildDigest !== nextDigest) {
        const report = await this.#start(draft, queue, signal);
        if (!report.ok) return failedSandboxPreview(draft, report.problems);
        current = this.#running.get(key);
      }
      signal?.throwIfAborted();
      if (!current?.contribution || !current.active) return failedSandboxPreview(draft, [resetProblem(draft.locale)]);
      const preview_url = `/studio-sandbox/${encodeURIComponent(draft.build_uuid)}?i=${encodeURIComponent(current.instanceId)}&k=${studioSandboxPreviewKey(draft.build_uuid, current.instanceId)}`;
      const client_url = sandboxFileUrl(current, PLUGIN_PACKAGE_FILES.client);
      return {
        ok: true, problems: [], build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid,
        version: current.version, instance_id: current.instanceId, has_client: client_url !== undefined, preview_url,
        ...(client_url ? { client_url } : {}),
        actions: (current.contribution.actions ?? []).map(({ capability_id }) => ({ capability_id })),
        views: (current.contribution.views ?? []).map(view => view.descriptor.contribution_id),
      };
    }), signal);
  }

  readPreviewFile(file: SandboxPageFile, buildUuid: string, instanceId: string | null, version: string | null, key: string | null): Buffer | null {
    if (!isUuid(buildUuid) || !instanceId || !version || !key) return null;
    const running = this.#instance(buildUuid, instanceId);
    if (!running?.active || running.files[file] !== version) return null;
    if (!sameSecretHex(studioSandboxClientKey(buildUuid, instanceId, version, file), key)) return null;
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
    if (!isUuid(buildUuid) || !instanceId || !key || !sameSecretHex(studioSandboxPreviewKey(buildUuid, instanceId), key)) return null;
    const running = this.#instance(buildUuid, instanceId);
    return running?.active && running.contribution ? running : null;
  }

  readPreviewMeta(buildUuid: string, instanceId: string | null, key: string | null): StudioSandboxPreviewMeta | null {
    const running = this.#previewed(buildUuid, instanceId, key);
    if (!running) return null;
    const client_url = sandboxFileUrl(running, PLUGIN_PACKAGE_FILES.client), style_url = sandboxFileUrl(running, PLUGIN_PACKAGE_FILES.style);
    return {
      build_uuid: buildUuid, plugin_uuid: running.context.plugin_id, instance_id: running.instanceId, title: running.title,
      ...(client_url ? { client_url } : {}), ...(style_url ? { style_url } : {}), manifest: running.definition.manifest,
      contributions: running.contribution!.views ?? [], words: installedLocalePacks(running.definition),
    };
  }

  invokePreview(
    buildUuid: string, instanceId: string | null, key: string | null, locale: string | null,
    call: StudioSandboxPageCall, signal?: AbortSignal,
  ): Promise<StudioSandboxCall | null> {
    return this.#onPreviewed(buildUuid, instanceId, key, running => invokeRunningSandbox(running, locale, call, signal), signal);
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

  running(sandbox: StudioSandboxRef): string | null {
    const running = this.#running.get(sandboxKey(sandbox));
    return running?.active && running.contribution ? running.version : null;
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

  async #start(draft: Parameters<StudioSandboxPort["start"]>[0], queue: DraftQueue, signal?: AbortSignal): Promise<StudioSandboxReport> {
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
    try { staged = stageDraftDefinition(draft.build, code, parsed.manifest, this.options.extensionHost ?? (() => homeExtensionHost(this.#home))); }
    catch (error) { discardSandboxDirs({ code, data }); return failed(problemOf("stage-failed", "workbench.plugin-studio.error.stage-failed", draft.locale, error)); }
    const { running: current, attachServices } = createSandboxRunning(draft, parsed, code, data, buildDigest, staged);
    this.#running.set(key, current);
    try {
      attachServices();
      const contribution = await staged.definition.start(current.context);
      if (this.#running.get(key) !== current) {
        await this.#remove(current);
        return reset();
      }
      Object.assign(current, { contribution });
      return {
        ok: true, version: parsed.version, problems: [],
        actions: (contribution.actions ?? []).map(({ capability_id }) => ({ capability_id })),
        views: (contribution.views ?? []).map(view => view.descriptor.contribution_id),
      };
    } catch (error) {
      try { return failed(problemOf("start-failed", "workbench.plugin-studio.error.start-failed", draft.locale, error, staged.definition)); }
      finally { await this.#remove(current); }
    }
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
