/**
 * The Studio's Isolated Test Sandbox (spec §5.5 pillar three): a draft's build runs the way an installed code package runs, through the same
 * definition (`codePackageDefinition`) in the Home's one ExtensionHost, a worker of its own, with the same start contract and the same
 * library client (`openPartitionPluginDatabase`). Only where it runs differs:
 *
 * - its code is a copy of the build staged under `plugin-packages/.studio-sandbox/<build_uuid>/`, inside the ExtensionHost's own code root,
 *   so no root is widened; the package store, install lists, updates and repair read only `plugin-packages/<edition>/bundle.json` and skip
 *   this folder by name (`isStudioSandboxEntry`), so a sandboxed build is never taken for an installed plugin;
 * - its data is a temporary partition of its own outside the Home, in a fresh folder only this user can open
 *   (`mkdtemp` of `<tmp>/molis-work-studio-sandbox-<home>-…/<build_uuid>/`, with its `libraries/<plugin_uuid>.db`), never a real partition;
 * - its permissions are the ones its Manifest asks for, granted in this process's memory only: nothing is written to the unified
 *   permission service or the consent ledger, and it gets no connection, secret, model, sync or real partition (C-02, C-11);
 * - reset, the draft's deletion, the Host closing and the Host starting all remove it, staged code and data alike; reset and close never
 *   wait behind a start or a call that does not return.
 *
 * Its reports are feedback; nothing here can refuse a trial install or an install.
 */
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { pluginHoldsNow, pluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { carriedPermissions } from "./plugin-service-permissions.js";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { ACTION_ERROR_TEXT_KEYS, ActionError, LOCAL_PERSON_ACTOR_ID, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, pluginErrors, type PluginContribution, type PluginDefinition, type PluginManifest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { actionErrorKind, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import type { StudioSandboxCall, StudioSandboxPort, StudioSandboxPreview, StudioSandboxProblem, StudioSandboxReport } from "@molis-ai/molis-work-plugin-studio";
import { readSnapshotFile, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { createPluginUiClient, UiHost } from "@molis-ai/molis-work-ui-host";
import type { ExtensionHost } from "./extension-host/extension-host.js";
import { homeExtensionHost } from "./extension-host/home-extension-host.js";
import { codePackageDefinition, installedLocalePacks } from "./installed-code-definition.js";
import type { InstalledRelease } from "./installed-release.js";
import { openPartitionPluginDatabase } from "./plugin-home-database-client.js";
import { actionErrorTextArgs, pluginRefusalWords, readWorkbenchText } from "./ui-error-words.js";
import { STUDIO_SANDBOX_DIRECTORY } from "./plugin-studio-sandbox-folder.js";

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

export function studioSandboxClientKey(buildUuid: string, instanceId: string, sha256: string): string {
  return createHmac("sha256", STUDIO_SANDBOX_PREVIEW_SECRET).update(`studio-client.mjs\0${buildUuid}\0${instanceId}\0${sha256}`).digest("hex");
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
  readonly has_client: boolean;
  readonly client_url?: string;
  readonly actions: readonly { readonly capability_id: string }[];
  readonly views: readonly string[];
}

export interface StudioSandboxPreviewHandle {
  readPreviewClient(buildUuid: string, instanceId: string | null, version: string | null, key: string | null): Buffer | null;
  readPreviewMeta(buildUuid: string, instanceId: string | null, key: string | null): StudioSandboxPreviewMeta | null;
  invokePreview(
    buildUuid: string,
    instanceId: string | null,
    key: string | null,
    locale: string | null,
    call: { readonly capability_id: string; readonly input: unknown },
    signal?: AbortSignal,
  ): Promise<StudioSandboxCall | null>;
}

interface DraftQueue { tail: Promise<unknown> }

interface Running {
  /** This start's own staged code and temporary partition: a reset removes these and nothing a later start made. */
  readonly instanceId: string;
  readonly buildDigest: string;
  readonly clientSha256?: string;
  readonly title: string;
  readonly code: string;
  readonly data: string;
  readonly definition: PluginDefinition;
  readonly context: PluginStartContext;
  /** Undefined while the build is still starting. */
  readonly contribution: PluginContribution | undefined;
  readonly invalidated: unknown[];
  readonly release: () => void;
  active: boolean;
}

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
      const path = join(directory, name), relative = prefix ? `${prefix}/${name}` : name;
      if (lstatSync(path).isDirectory()) walk(path, relative);
      else hash.update(relative).update("\0").update(readFileSync(path)).update("\0");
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
  return { partition_id: STUDIO_SANDBOX_PARTITION, plugin_id: pluginUuid, install_id: installId, root: data,
    libraryPath: () => join(data, "libraries", `${pluginUuid}.db`),
    assertOwnPath: (candidate: string) => {
      let existing = candidate;
      while (lstatSync(existing, { throwIfNoEntry: false }) === undefined) existing = dirname(existing);
      const real = join(realpathSync(existing), relative(existing, candidate));
      if (real !== data && !real.startsWith(data + sep)) throw pluginErrors.declaration_invalid("Sandbox library path escapes its temporary partition", { key: "common.error.invalid" });
      return real;
    } };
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

class StudioSandbox implements StudioSandboxPort {
  readonly #home: string;
  readonly #codeRoot: string;
  readonly #tempParent: string;
  readonly #prefix: string;
  #dataRoot: string | undefined;
  /** A draft's sandbox from the moment its start begins: reset and close reach a start or a call that never returns. */
  readonly #running = new Map<string, Running>();
  /** A reset or replacement may still hold its folders after leaving #running. */
  readonly #stopping = new Set<Promise<void>>();
  /** Starts and calls queue per draft; reset and close never wait in this queue. */
  readonly #queues = new Map<string, DraftQueue>();
  #closed = false;

  constructor(home: string, private readonly options: StudioSandboxOptions) {
    this.#home = realpathSync(home);
    this.#codeRoot = join(this.#home, "plugin-packages", STUDIO_SANDBOX_DIRECTORY);
    this.#tempParent = realpathSync(options.dataRoot ?? tmpdir());
    this.#prefix = `${DATA_PREFIX}${homeKey(this.#home)}-`;
  }

  /** This run's temporary root: a fresh, unguessable folder only this user can open, made on first use and resolved after it is made. */
  #data(): string {
    return this.#dataRoot ??= realpathSync(mkdtempSync(join(this.#tempParent, this.#prefix)));
  }

  /** The id must be a UUID before it is a path segment (C-03). */
  #checkBuildUuid(buildUuid: string): void {
    if (!isUuid(buildUuid)) throw new ActionError("plugin_builder.draft_missing", "Invalid Studio draft UUID", { kind: "not_found", text_key: "workbench.plugin-studio.error.draft-missing" });
  }

  #queued<T>(buildUuid: string, work: (queue: DraftQueue) => Promise<T>): Promise<T> {
    if (this.#closed) return Promise.reject(stopped());
    this.#checkBuildUuid(buildUuid);
    const queue = this.#queues.get(buildUuid) ?? { tail: Promise.resolve() };
    const next = queue.tail.catch(() => undefined).then(() => work(queue));
    queue.tail = next;
    this.#queues.set(buildUuid, queue);
    void next.finally(() => { if (this.#queues.get(buildUuid)?.tail === next) this.#queues.delete(buildUuid); }).catch(() => undefined);
    return next;
  }

  start(draft: Parameters<StudioSandboxPort["start"]>[0], signal?: AbortSignal): Promise<StudioSandboxReport> {
    return raced(this.#queued(draft.build_uuid, queue => this.#start(draft, queue, signal)), signal);
  }

  invoke(draft: Parameters<StudioSandboxPort["invoke"]>[0], call: Parameters<StudioSandboxPort["invoke"]>[1], signal?: AbortSignal): Promise<StudioSandboxCall> {
    return raced(this.#queued(draft.build_uuid, async queue => {
      signal?.throwIfAborted();
      if (this.#queues.get(draft.build_uuid) !== queue || !this.#running.get(draft.build_uuid)?.contribution) {
        const report = await this.#start(draft, queue, signal);
        if (!report.ok) return { ok: false, error: report.problems[0] ?? problemOf("not-started", "workbench.plugin-studio.error.start-failed", draft.locale), invalidated: [] };
      }
      signal?.throwIfAborted();
      const running = this.#running.get(draft.build_uuid);
      if (!running?.contribution) return { ok: false, error: resetProblem(draft.locale), invalidated: [] };
      return this.#invoke(running, draft.locale, call, signal);
    }), signal);
  }

  preview(draft: Parameters<StudioSandboxPort["preview"]>[0], signal?: AbortSignal): Promise<StudioSandboxPreview> {
    return raced(this.#queued(draft.build_uuid, async queue => {
      signal?.throwIfAborted();
      let current = this.#queues.get(draft.build_uuid) === queue ? this.#running.get(draft.build_uuid) : undefined;
      const nextDigest = existsSync(draft.build) ? stagedBuildDigest(draft.build) : null;
      if (!current?.contribution || !current.active || nextDigest === null || current.buildDigest !== nextDigest) {
        const report = await this.#start(draft, queue, signal);
        if (!report.ok) {
          return {
            ok: false,
            problems: report.problems,
            build_uuid: draft.build_uuid,
            plugin_uuid: draft.plugin_uuid,
            has_client: false,
            actions: [],
            views: [],
          };
        }
        current = this.#running.get(draft.build_uuid);
      }
      signal?.throwIfAborted();
      if (!current?.contribution || !current.active) {
        return {
          ok: false,
          problems: [resetProblem(draft.locale)],
          build_uuid: draft.build_uuid,
          plugin_uuid: draft.plugin_uuid,
          has_client: false,
          actions: [],
          views: [],
        };
      }
      const actions = (current.contribution.actions ?? []).map(({ capability_id }) => ({ capability_id }));
      const views = (current.contribution.views ?? []).map(view => view.descriptor.contribution_id);
      const preview_url = `/studio-sandbox/${encodeURIComponent(draft.build_uuid)}?i=${encodeURIComponent(current.instanceId)}&k=${studioSandboxPreviewKey(draft.build_uuid, current.instanceId)}`;
      const client_url = current.clientSha256
        ? `/studio-sandbox/${encodeURIComponent(draft.build_uuid)}/client.mjs?i=${encodeURIComponent(current.instanceId)}&v=${current.clientSha256}&k=${studioSandboxClientKey(draft.build_uuid, current.instanceId, current.clientSha256)}`
        : undefined;
      return {
        ok: true,
        problems: [],
        build_uuid: draft.build_uuid,
        plugin_uuid: draft.plugin_uuid,
        instance_id: current.instanceId,
        has_client: Boolean(current.clientSha256),
        preview_url,
        ...(client_url ? { client_url } : {}),
        actions,
        views,
      };
    }), signal);
  }

  readPreviewClient(buildUuid: string, instanceId: string | null, version: string | null, key: string | null): Buffer | null {
    if (!isUuid(buildUuid) || !instanceId || !version || !key) return null;
    const running = this.#running.get(buildUuid);
    if (!running || !running.active || running.instanceId !== instanceId || running.clientSha256 !== version) return null;
    if (!sameSecretHex(studioSandboxClientKey(buildUuid, instanceId, version), key)) return null;
    try {
      const bytes = readSnapshotFile(join(running.code, PLUGIN_PACKAGE_FILES.client), MAX_STAGED_FILE_BYTES);
      return createHash("sha256").update(bytes).digest("hex") === version ? bytes : null;
    } catch {
      return null;
    }
  }

  readPreviewMeta(buildUuid: string, instanceId: string | null, key: string | null): StudioSandboxPreviewMeta | null {
    if (!isUuid(buildUuid) || !instanceId || !key) return null;
    const running = this.#running.get(buildUuid);
    if (!running || !running.active || !running.contribution || running.instanceId !== instanceId) return null;
    if (!sameSecretHex(studioSandboxPreviewKey(buildUuid, instanceId), key)) return null;
    const client_url = running.clientSha256
      ? `/studio-sandbox/${encodeURIComponent(buildUuid)}/client.mjs?i=${encodeURIComponent(running.instanceId)}&v=${running.clientSha256}&k=${studioSandboxClientKey(buildUuid, running.instanceId, running.clientSha256)}`
      : undefined;
    return {
      build_uuid: buildUuid,
      plugin_uuid: running.context.plugin_id,
      instance_id: running.instanceId,
      title: running.title,
      has_client: Boolean(running.clientSha256),
      ...(client_url ? { client_url } : {}),
      actions: (running.contribution.actions ?? []).map(({ capability_id }) => ({ capability_id })),
      views: (running.contribution.views ?? []).map(view => view.descriptor.contribution_id),
    };
  }

  invokePreview(
    buildUuid: string,
    instanceId: string | null,
    key: string | null,
    locale: string | null,
    call: { readonly capability_id: string; readonly input: unknown },
    signal?: AbortSignal,
  ): Promise<StudioSandboxCall | null> {
    if (!isUuid(buildUuid) || !instanceId || !key) return Promise.resolve(null);
    if (!sameSecretHex(studioSandboxPreviewKey(buildUuid, instanceId), key)) return Promise.resolve(null);
    return raced(this.#queued(buildUuid, async () => {
      signal?.throwIfAborted();
      const running = this.#running.get(buildUuid);
      if (!running || !running.active || !running.contribution || running.instanceId !== instanceId) return null;
      return this.#invoke(running, locale, call, signal);
    }), signal);
  }

  /**
   * Stops the draft's sandbox now, without waiting behind its queue: a start or a call that never returns is cut off (its worker ends once
   * the stop hook's wait is over, and what was waiting on it fails), then the staged code and data of the instance it stopped are removed:
   * only those, so a start that began while this reset waited keeps its own.
   */
  async reset(buildUuid: string): Promise<void> {
    this.#checkBuildUuid(buildUuid);
    // A later start gets its own queue even if an old call has not returned.
    this.#queues.delete(buildUuid);
    const running = this.#running.get(buildUuid);
    if (running) await this.#remove(buildUuid, running);
  }

  async #remove(buildUuid: string, running: Running): Promise<void> {
    if (this.#running.get(buildUuid) === running) this.#running.delete(buildUuid);
    const stopping = this.#stop(running);
    this.#stopping.add(stopping);
    try { await stopping; }
    finally { this.#stopping.delete(stopping); }
    this.#discard(running);
    removeEmpty(dirname(running.code));
    removeEmpty(dirname(running.data));
  }

  #discard(running: Pick<Running, "code" | "data">): void {
    rmSync(running.code, { recursive: true, force: true });
    rmSync(running.data, { recursive: true, force: true });
  }

  async #stop(running: Running): Promise<void> {
    running.active = false;
    try { await running.definition.stop?.(running.context); }
    catch { /* stopping is best effort: the worker ends either way */ }
    finally { running.release(); }
  }

  /** Stops every sandbox and removes everything they left: the Host is closing. */
  async close(): Promise<void> {
    this.#closed = true;
    this.#queues.clear();
    await Promise.allSettled([...this.#stopping, ...Array.from(this.#running.keys(), id => this.reset(id))]);
    this.clearLeftovers();
  }

  /**
   * Removes what this Home's sandboxes left: the staged code, and the temporary roots of this run and of earlier runs that ended without
   * closing (this Home's prefix, folders only, never a link, only this user's).
   */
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
    signal?.throwIfAborted();
    if (this.#queues.get(draft.build_uuid) !== queue) return reset();
    const previous = this.#running.get(draft.build_uuid);
    if (previous) {
      await this.#remove(draft.build_uuid, previous);
      signal?.throwIfAborted();
      if (this.#queues.get(draft.build_uuid) !== queue) return reset();
    }
    const base = { code: join(this.#codeRoot, draft.build_uuid), data: join(this.#data(), draft.build_uuid) };
    let result: { ok?: unknown } | undefined;
    try { result = JSON.parse(readFileSync(join(draft.build, "build-result.json"), "utf8")) as { ok?: unknown }; }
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
      return problems.length ? { ok: false, problems, actions: [], views: [] }
        : failed(problemOf("manifest-invalid", "workbench.plugin-studio.error.description-invalid", draft.locale, error));
    }
    if (manifest.plugin_uuid !== draft.plugin_uuid) return failed(problemOf("plugin-uuid-changed", "workbench.plugin-studio.error.wrong-draft", draft.locale));
    // This start's own folders, fresh and unguessable, under the draft's: a reset of an earlier instance never reaches them.
    mkdirSync(base.code, { recursive: true, mode: 0o700 });
    mkdirSync(base.data, { recursive: true, mode: 0o700 });
    const code = mkdtempSync(join(base.code, "s-")), data = realpathSync(mkdtempSync(join(base.data, "s-")));
    const buildDigest = stagedBuildDigest(draft.build);
    let definition: PluginDefinition;
    let clientSha256: string | undefined;
    try {
      stageStudioBuild(draft.build, code);
      const clientPath = join(code, PLUGIN_PACKAGE_FILES.client);
      if (existsSync(clientPath)) clientSha256 = createHash("sha256").update(readFileSync(clientPath)).digest("hex");
      const localePacks = pluginLocaleReader(manifest, path => {
        try { return readSnapshotFile(join(code, path), MAX_STAGED_FILE_BYTES).toString("utf8"); }
        catch { return null; }
      });
      const release: InstalledRelease = { pluginId: manifest.plugin_uuid, digest: stagedBuildDigest(code), directory: code, publishedAt: new Date().toISOString(), packaged: {
        manifest, localePacks, code: { entrySha256: createHash("sha256").update(readFileSync(join(code, PLUGIN_PACKAGE_FILES.entry))).digest("hex"), ...(clientSha256 ? { clientSha256 } : {}) } } };
      definition = codePackageDefinition(release, { host: this.options.extensionHost ?? (() => homeExtensionHost(this.#home)) });
    } catch (error) {
      this.#discard({ code, data });
      return failed(problemOf("stage-failed", "workbench.plugin-studio.error.stage-failed", draft.locale, error));
    }
    const install_id = `${STUDIO_SANDBOX_PARTITION}:${draft.build_uuid}`, installation_generation = randomUUID();
    const instanceId = randomUUID();
    // The Manifest's own permissions, in memory for this sandbox only: never the person's grants, never written anywhere.
    const grants = [...new Set(manifest.permissions.map(item => item.permission))];
    const releases: Array<() => void> = [];
    let running: Running | undefined;
    const context: PluginStartContext = { install_id, installation_generation, provider_id: manifest.plugin_uuid, plugin_id: manifest.plugin_uuid,
      deployment: "local", grants, project_id: STUDIO_SANDBOX_PARTITION, actor_id: LOCAL_PERSON_ACTOR_ID, requireGrant: (permission: string) => {
        if (!running?.active) throw stopped();
        if (!grants.includes(permission)) throw pluginErrors.grant_denied(`Sandbox plugin did not declare ${permission}`, { key: "workbench.plugin-studio.error.permission-missing" });
      } };
    running = { instanceId, buildDigest, ...(clientSha256 ? { clientSha256 } : {}), title: manifest.name || draft.plugin_uuid, code, data, definition, context, contribution: undefined, invalidated: [], active: true,
      release: () => { running!.active = false; for (const item of releases.splice(0)) { try { item(); } catch { /* released with the sandbox */ } } } };
    const current = running;
    // Known to reset from here on, so a start that never returns can be stopped.
    this.#running.set(draft.build_uuid, current);
    try {
      // Only these two services, the same implementations an installed plugin gets: no connection, secret, model, sync or real partition.
      const services: Record<string, unknown> = {};
      if (grants.includes("ui:register")) {
        const ui = createPluginUiClient(new UiHost(), context, manifest, { invalidate: target => { if (current.active) current.invalidated.push(target ?? null); },
          active: () => current.active });
        services.ui = ui.client;
        releases.push(() => ui.dispose());
      }
      if (manifest.databases?.partition) {
        // Register pool release before opening so a failed schema baseline never leaks the sandbox's Home pool.
        let database: ReturnType<typeof openPartitionPluginDatabase> | undefined;
        releases.push(() => {
          database?.close();
          releaseHeldHomeSqlite(data);
        });
        database = openPartitionPluginDatabase(studioSandboxLibraryScope(data, manifest.plugin_uuid, install_id), data, manifest, context.requireGrant,
          { install_id, installation_generation });
        services.database = database.client;
      }
      Object.assign(context, { services });
      const contribution = await definition.start(context);
      // Reset while it was starting: what it started is stopped and nothing of it is kept.
      if (this.#running.get(draft.build_uuid) !== current) {
        await this.#remove(draft.build_uuid, current);
        return reset();
      }
      Object.assign(current, { contribution });
      return { ok: true, problems: [], actions: (contribution.actions ?? []).map(({ capability_id }) => ({ capability_id })),
        views: (contribution.views ?? []).map(view => view.descriptor.contribution_id) };
    } catch (error) {
      try { return failed(problemOf("start-failed", "workbench.plugin-studio.error.start-failed", draft.locale, error, definition)); }
      finally { await this.#remove(draft.build_uuid, current); }
    }
  }

  async #invoke(running: Running, locale: string | null, call: Parameters<StudioSandboxPort["invoke"]>[1], signal?: AbortSignal): Promise<StudioSandboxCall> {
    const handlers = running.contribution?.actions ?? [];
    const handler = handlers.find(item => item.capability_id === call.capability_id);
    if (!handler) return { ok: false, error: problemOf("action-missing", "common.error.not-found", locale), invalidated: [] };
    const from = running.invalidated.length;
    const context: ActionExecutionContext = {
      actor_id: LOCAL_PERSON_ACTOR_ID, project_id: STUDIO_SANDBOX_PARTITION, audience: "user", principal: { kind: "system" },
      permissions: carriedPermissions(running.context.grants, permission => pluginHoldsNow(running.context, permission)), call_id: randomUUID(), ...(locale ? { locale } : {}), ...(signal ? { signal } : {}),
      current_action: { provider_id: running.context.provider_id, capability_id: handler.capability_id },
      beforeEffect: async () => { signal?.throwIfAborted(); if (!running.active) throw stopped(); },
    };
    // The caller's cancellation also ends this call's turn in the draft's queue, so the calls behind it are not held up by a call nobody waits
    // for; the plugin's own call ends with its worker when the sandbox is reset.
    try {
      const output = await raced(Promise.resolve(handler.handle(context, call.input)), signal);
      return { ok: true, output, invalidated: running.invalidated.slice(from) };
    } catch (error) {
      return { ok: false, error: problemOf(error instanceof ActionError ? error.code : "action-failed", "common.error.internal", locale, error, running.definition),
        invalidated: running.invalidated.slice(from) };
    }
  }
}

/** Each Home's sandbox, by the Home's path as given (resolved) and by its real path, so closing finds it even once the Home is gone. */
const sandboxes = new Map<string, StudioSandbox>();

/**
 * The Home's sandbox. The first call in a Host (its start) removes what an earlier run left; `closePluginStudioSandbox` removes it all
 * when the Host closes.
 */
export function pluginStudioSandboxFor(home: string, options: StudioSandboxOptions = {}): StudioSandboxPort {
  const given = resolve(home);
  let sandbox = sandboxes.get(given);
  if (!sandbox) {
    const real = realpathSync(home);
    sandbox = sandboxes.get(real);
    if (!sandbox) {
      sandbox = new StudioSandbox(real, options);
      sandbox.clearLeftovers();
      sandboxes.set(real, sandbox);
    }
    sandboxes.set(given, sandbox);
  }
  return sandbox;
}

/** Returns the active sandbox preview handle for a Home (if a sandbox has been created), without mutating or creating one. */
export function studioSandboxPreviewHandle(home: string): StudioSandboxPreviewHandle | undefined {
  const direct = sandboxes.get(resolve(home));
  if (direct) return direct;
  try { return sandboxes.get(realpathSync(home)); }
  catch { return undefined; }
}

/**
 * Stops the Home's sandboxes and removes what they left, as the Host closes. A Home whose folder is already gone has nothing of its own
 * left to remove: closing never fails for that (the temporary partitions outside it are still removed). Any other error is the caller's.
 */
export async function closePluginStudioSandbox(home: string): Promise<void> {
  let sandbox = sandboxes.get(resolve(home));
  if (!sandbox) {
    let real: string;
    try { real = realpathSync(home); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    sandbox = sandboxes.get(real);
  }
  if (!sandbox) return;
  for (const [key, value] of sandboxes) if (value === sandbox) sandboxes.delete(key);
  await sandbox.close();
}
