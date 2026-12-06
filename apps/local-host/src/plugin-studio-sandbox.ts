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
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, pluginErrors, type PluginAppContribution, type PluginDefinition, type PluginManifest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import type { StudioSandboxCall, StudioSandboxPort, StudioSandboxProblem, StudioSandboxReport } from "@molis-ai/molis-work-plugin-studio";
import { createPluginUiClient, UiHost } from "@molis-ai/molis-work-ui-host";
import type { ExtensionHost } from "./extension-host/extension-host.js";
import { homeExtensionHost } from "./extension-host/home-extension-host.js";
import { codePackageDefinition } from "./installed-code-definition.js";
import type { InstalledRelease } from "./installed-release.js";
import { openPartitionPluginDatabase } from "./plugin-home-database-client.js";
import { runWithPluginText } from "./web-locale.js";
import { STUDIO_SANDBOX_DIRECTORY } from "./plugin-studio-sandbox-folder.js";

/** The sandbox's own partition id: no real partition has it (a real one is a project id or `personal`). */
export const STUDIO_SANDBOX_PARTITION = "studio-sandbox";
const BUILD_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export interface StudioSandboxOptions {
  /** The Home's ExtensionHost; tests may hand another. */
  extensionHost?(): Promise<ExtensionHost>;
  /** Where the temporary partitions go; the system's temporary folder unless given. */
  dataRoot?: string;
}

interface Running {
  /** This start's own staged code and temporary partition: a reset removes these and nothing a later start made. */
  readonly code: string;
  readonly data: string;
  readonly definition: PluginDefinition;
  readonly context: PluginStartContext;
  /** Undefined while the build is still starting. */
  readonly contribution: PluginAppContribution | undefined;
  readonly invalidated: unknown[];
  readonly release: () => void;
  active: boolean;
}

const homeKey = (home: string) => createHash("sha256").update(home).digest("hex").slice(0, 16);
const problemOf = (code: string, error: unknown): StudioSandboxProblem => {
  const text = error instanceof Error ? error.message : String(error);
  const stack = error instanceof Error && typeof error.stack === "string" ? error.stack : undefined;
  return { code, text, ...(stack ? { stack } : {}) };
};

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
      if (real !== data && !real.startsWith(data + sep)) throw pluginErrors.declaration_invalid("沙箱的库只能在它自己的临时分区里");
      return real;
    } };
}

const DATA_PREFIX = "molis-work-studio-sandbox-";
const stopped = () => pluginErrors.state_invalid("沙箱已经停下");
const cancelled = () => new ActionError("actions.cancelled", "这次调用已取消", { kind: "cancelled" });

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
  /** Starts and calls queue per draft; reset and close never wait in this queue. */
  readonly #queues = new Map<string, Promise<unknown>>();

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

  /** Where one draft's staged code and temporary partition are. The id is a UUID before it is a path segment (C-03). */
  folders(buildUuid: string): { code: string; data: string } {
    if (!BUILD_UUID.test(buildUuid)) throw new ActionError("plugin_builder.draft_missing", "没有这份草稿", { kind: "not_found" });
    return { code: join(this.#codeRoot, buildUuid), data: join(this.#data(), buildUuid) };
  }

  #queued<T>(buildUuid: string, work: () => Promise<T>): Promise<T> {
    const previous = this.#queues.get(buildUuid) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(work);
    this.#queues.set(buildUuid, next);
    void next.finally(() => { if (this.#queues.get(buildUuid) === next) this.#queues.delete(buildUuid); }).catch(() => undefined);
    return next;
  }

  start(draft: Parameters<StudioSandboxPort["start"]>[0], signal?: AbortSignal): Promise<StudioSandboxReport> {
    this.folders(draft.build_uuid);
    return raced(this.#queued(draft.build_uuid, () => this.#start(draft)), signal);
  }

  invoke(draft: Parameters<StudioSandboxPort["invoke"]>[0], call: Parameters<StudioSandboxPort["invoke"]>[1], signal?: AbortSignal): Promise<StudioSandboxCall> {
    this.folders(draft.build_uuid);
    return raced(this.#queued(draft.build_uuid, async () => {
      signal?.throwIfAborted();
      if (!this.#running.get(draft.build_uuid)?.contribution) {
        const report = await this.#start(draft);
        if (!report.ok) return { ok: false, error: report.problems[0] ?? { code: "not-started", text: "The build did not start in the sandbox." }, invalidated: [] };
      }
      signal?.throwIfAborted();
      const running = this.#running.get(draft.build_uuid);
      if (!running?.contribution) return { ok: false, error: { code: "reset", text: "The sandbox was reset before the call." }, invalidated: [] };
      return this.#invoke(running, draft.locale, call, signal);
    }), signal);
  }

  /**
   * Stops the draft's sandbox now, without waiting behind its queue: a start or a call that never returns is cut off (its worker ends once
   * the stop hook's wait is over, and what was waiting on it fails), then the staged code and data of the instance it stopped are removed:
   * only those, so a start that began while this reset waited keeps its own.
   */
  async reset(buildUuid: string): Promise<void> {
    const { code, data } = this.folders(buildUuid);
    const running = this.#running.get(buildUuid);
    if (!running) return;
    this.#running.delete(buildUuid);
    await this.#stop(running);
    this.#discard(running);
    removeEmpty(code);
    removeEmpty(data);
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
    await Promise.all([...this.#running.keys()].map(id => this.reset(id).catch(() => undefined)));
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

  async #start(draft: Parameters<StudioSandboxPort["start"]>[0]): Promise<StudioSandboxReport> {
    await this.reset(draft.build_uuid);
    const base = this.folders(draft.build_uuid);
    const failed = (problem: StudioSandboxProblem): StudioSandboxReport => ({ ok: false, problems: [problem], actions: [], views: [] });
    let result: { ok?: unknown } | undefined;
    try { result = JSON.parse(readFileSync(join(draft.build, "build-result.json"), "utf8")) as { ok?: unknown }; }
    catch { return failed({ code: "build-missing", text: "There is no build to start yet: build the draft first." }); }
    if (result?.ok !== true) return failed({ code: "build-failed", text: "The last build had errors: fix them and build again." });
    let manifest: PluginManifest;
    try { manifest = parsePluginManifest(JSON.parse(readFileSync(join(draft.build, "manifest.json"), "utf8"))); }
    catch (error) { return failed(problemOf("manifest-invalid", error)); }
    if (manifest.plugin_uuid !== draft.plugin_uuid) return failed({ code: "plugin-uuid-changed", text: "manifest.json names another plugin_uuid than this draft's." });
    // This start's own folders, fresh and unguessable, under the draft's: a reset of an earlier instance never reaches them.
    mkdirSync(base.code, { recursive: true, mode: 0o700 });
    mkdirSync(base.data, { recursive: true, mode: 0o700 });
    const code = mkdtempSync(join(base.code, "s-")), data = realpathSync(mkdtempSync(join(base.data, "s-")));
    let definition: PluginDefinition;
    try {
      stageStudioBuild(draft.build, code);
      const release: InstalledRelease = { pluginId: manifest.plugin_uuid, digest: stagedBuildDigest(code), directory: code, publishedAt: new Date().toISOString(), packaged: {
        manifest, code: { entrySha256: createHash("sha256").update(readFileSync(join(code, PLUGIN_PACKAGE_FILES.entry))).digest("hex") } } };
      definition = codePackageDefinition(release, { host: this.options.extensionHost ?? (() => homeExtensionHost(this.#home)) });
    } catch (error) {
      this.#discard({ code, data });
      return failed(problemOf("stage-failed", error));
    }
    const install_id = `${STUDIO_SANDBOX_PARTITION}:${draft.build_uuid}`, installation_generation = randomUUID();
    // The Manifest's own permissions, in memory for this sandbox only: never the person's grants, never written anywhere.
    const grants = [...new Set(manifest.permissions.map(item => item.permission))];
    const releases: Array<() => void> = [];
    let running: Running | undefined;
    const context: PluginStartContext = { install_id, installation_generation, provider_id: manifest.plugin_uuid, plugin_id: manifest.plugin_uuid, version: manifest.version,
      deployment: "local", grants, project_id: STUDIO_SANDBOX_PARTITION, actor_id: LOCAL_PERSON_ACTOR_ID, requireGrant: (permission: string) => {
        if (!running?.active) throw stopped();
        if (!grants.includes(permission)) throw pluginErrors.grant_denied(`沙箱里的插件没有申报 ${permission}`);
      } };
    running = { code, data, definition, context, contribution: undefined, invalidated: [], active: true,
      release: () => { running!.active = false; for (const item of releases.splice(0)) { try { item(); } catch { /* released with the sandbox */ } } } };
    const current = running;
    // Known to reset from here on, so a start that never returns can be stopped.
    this.#running.set(draft.build_uuid, current);
    try {
      // Only these two services, the same implementations an installed plugin gets: no connection, secret, model, sync or real partition.
      const services: Record<string, unknown> = {};
      if (grants.includes("ui:register")) {
        const ui = createPluginUiClient(new UiHost(), context, manifest, { invalidate: target => { if (current.active) current.invalidated.push(target ?? null); },
          active: () => current.active, draw: draw => runWithPluginText(context, draw) });
        services.ui = ui.client;
        releases.push(() => ui.dispose());
      }
      if (manifest.databases?.partition) {
        const database = openPartitionPluginDatabase(studioSandboxLibraryScope(data, manifest.plugin_uuid, install_id), data, manifest, context.requireGrant,
          { install_id, installation_generation });
        services.database = database.client;
        releases.push(() => database.close());
      }
      Object.assign(context, { services });
      const contribution = await definition.start(context);
      // Reset while it was starting: what it started is stopped and nothing of it is kept.
      if (this.#running.get(draft.build_uuid) !== current) {
        await this.#stop(current);
        this.#discard(current);
        return failed({ code: "reset", text: "The sandbox was reset while the build was starting." });
      }
      const app = contribution.kind === "app" ? contribution : undefined;
      Object.assign(current, { contribution: app ?? { kind: "app" } });
      return { ok: true, problems: [], actions: (app?.actions ?? []).map(({ capability_id, version }) => ({ capability_id, version })),
        views: (app?.views ?? []).map(view => view.descriptor.contribution_id) };
    } catch (error) {
      if (this.#running.get(draft.build_uuid) === current) this.#running.delete(draft.build_uuid);
      await this.#stop(current);
      this.#discard(current);
      return failed(problemOf("start-failed", error));
    }
  }

  async #invoke(running: Running, locale: string | null, call: Parameters<StudioSandboxPort["invoke"]>[1], signal?: AbortSignal): Promise<StudioSandboxCall> {
    const handlers = running.contribution?.actions ?? [];
    const handler = handlers.find(item => item.capability_id === call.capability_id && (call.version === undefined || item.version === call.version));
    if (!handler) return { ok: false, error: { code: "action-missing", text: `The plugin did not contribute ${call.capability_id}.` }, invalidated: [] };
    const from = running.invalidated.length;
    const context: ActionExecutionContext = {
      actor_id: LOCAL_PERSON_ACTOR_ID, project_id: STUDIO_SANDBOX_PARTITION, audience: "user", principal: { kind: "system" },
      permissions: [...running.context.grants], call_id: randomUUID(), ...(locale ? { locale } : {}), ...(signal ? { signal } : {}),
      current_action: { provider_id: running.context.provider_id, capability_id: handler.capability_id, version: handler.version },
      beforeEffect: async () => { signal?.throwIfAborted(); if (!running.active) throw stopped(); },
    };
    // The caller's cancellation also ends this call's turn in the draft's queue, so the calls behind it are not held up by a call nobody waits
    // for; the plugin's own call ends with its worker when the sandbox is reset.
    try {
      const output = await raced(Promise.resolve(handler.handle(context, call.input)), signal);
      return { ok: true, output, invalidated: running.invalidated.slice(from) };
    } catch (error) {
      return { ok: false, error: problemOf(error instanceof ActionError ? error.code : "action-failed", error), invalidated: running.invalidated.slice(from) };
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
