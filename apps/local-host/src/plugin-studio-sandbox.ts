/**
 * The Studio's Isolated Test Sandbox (spec §5.5 pillar three): a draft's build runs the way an installed code package runs, through the same
 * definition (`codePackageDefinition`) in the Home's one ExtensionHost, a worker of its own, with the same start contract and the same
 * library client (`openPartitionPluginDatabase`). Only where it runs differs:
 *
 * - its code is a copy of the build staged under `plugin-packages/.studio-sandbox/<build_uuid>/`, inside the ExtensionHost's own code root,
 *   so no root is widened; the package store, install lists, updates and repair read only `plugin-packages/<edition>/bundle.json` and skip
 *   this folder by name (`isStudioSandboxEntry`), so a sandboxed build is never taken for an installed plugin;
 * - its data is a temporary partition of its own outside the Home (`<tmp>/molis-work-studio-sandbox/<home>/<build_uuid>/`, with its
 *   `libraries/<plugin_uuid>.db`), never a real partition;
 * - its permissions are the ones its Manifest asks for, granted in this process's memory only: nothing is written to the unified
 *   permission service or the consent ledger, and it gets no connection, secret, model, sync or real partition (C-02, C-11);
 * - reset, the draft's deletion, the Host closing and the Host starting all remove it, staged code and data alike.
 *
 * Its reports are feedback; nothing here can refuse a trial install or an install.
 */
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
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
  readonly definition: PluginDefinition;
  readonly context: PluginStartContext;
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

/** Copies the build, regular files and folders only: a link or anything else in it is not staged (C-03). */
function stage(from: string, to: string): void {
  mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(from)) {
    const source = join(from, name), target = join(to, name), stat = lstatSync(source);
    if (stat.isDirectory()) stage(source, target);
    else if (stat.isFile()) writeFileSync(target, readFileSync(source), { mode: 0o600, flag: "wx" });
  }
}

class StudioSandbox implements StudioSandboxPort {
  readonly #home: string;
  readonly #codeRoot: string;
  readonly #dataRoot: string;
  readonly #running = new Map<string, Running>();
  /** One start, reset or call order per draft: concurrent calls on one draft queue, other drafts run beside them. */
  readonly #queues = new Map<string, Promise<unknown>>();

  constructor(home: string, private readonly options: StudioSandboxOptions) {
    this.#home = realpathSync(home);
    this.#codeRoot = join(this.#home, "plugin-packages", STUDIO_SANDBOX_DIRECTORY);
    this.#dataRoot = join(realpathSync(options.dataRoot ?? tmpdir()), "molis-work-studio-sandbox", homeKey(this.#home));
  }

  /** Where one draft's staged code and temporary partition are. The id is a UUID before it is a path segment (C-03). */
  folders(buildUuid: string): { code: string; data: string } {
    if (!BUILD_UUID.test(buildUuid)) throw new ActionError("plugin_builder.draft_missing", "没有这份草稿", { kind: "not_found" });
    return { code: join(this.#codeRoot, buildUuid), data: join(this.#dataRoot, buildUuid) };
  }

  #queued<T>(buildUuid: string, work: () => Promise<T>): Promise<T> {
    const previous = this.#queues.get(buildUuid) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(work);
    this.#queues.set(buildUuid, next);
    void next.finally(() => { if (this.#queues.get(buildUuid) === next) this.#queues.delete(buildUuid); }).catch(() => undefined);
    return next;
  }

  start(draft: Parameters<StudioSandboxPort["start"]>[0]): Promise<StudioSandboxReport> {
    return this.#queued(draft.build_uuid, () => this.#start(draft));
  }

  invoke(draft: Parameters<StudioSandboxPort["invoke"]>[0], call: Parameters<StudioSandboxPort["invoke"]>[1]): Promise<StudioSandboxCall> {
    return this.#queued(draft.build_uuid, async () => {
      if (!this.#running.has(draft.build_uuid)) {
        const report = await this.#start(draft);
        if (!report.ok) return { ok: false, error: report.problems[0] ?? { code: "not-started", text: "The build did not start in the sandbox." }, invalidated: [] };
      }
      return this.#invoke(this.#running.get(draft.build_uuid)!, draft.locale, call);
    });
  }

  reset(buildUuid: string): Promise<void> {
    return this.#queued(buildUuid, () => this.#reset(buildUuid));
  }

  /** Stops every sandbox and removes everything they left: the Host is closing. */
  async close(): Promise<void> {
    await Promise.all([...this.#running.keys()].map(id => this.reset(id).catch(() => undefined)));
    this.clearLeftovers();
  }

  /** Removes what any earlier run of this Home left (a Host that ended without closing): staged code and temporary partitions. */
  clearLeftovers(): void {
    rmSync(this.#codeRoot, { recursive: true, force: true });
    rmSync(this.#dataRoot, { recursive: true, force: true });
  }

  async #reset(buildUuid: string): Promise<void> {
    const { code, data } = this.folders(buildUuid);
    const running = this.#running.get(buildUuid);
    this.#running.delete(buildUuid);
    if (running) {
      running.active = false;
      try { await running.definition.stop?.(running.context); }
      finally { running.release(); }
    }
    rmSync(code, { recursive: true, force: true });
    rmSync(data, { recursive: true, force: true });
  }

  async #start(draft: Parameters<StudioSandboxPort["start"]>[0]): Promise<StudioSandboxReport> {
    await this.#reset(draft.build_uuid);
    const { code, data } = this.folders(draft.build_uuid);
    const failed = (problem: StudioSandboxProblem): StudioSandboxReport => ({ ok: false, problems: [problem], actions: [], views: [] });
    let result: { ok?: unknown } | undefined;
    try { result = JSON.parse(readFileSync(join(draft.build, "build-result.json"), "utf8")) as { ok?: unknown }; }
    catch { return failed({ code: "build-missing", text: "There is no build to start yet: build the draft first." }); }
    if (result?.ok !== true) return failed({ code: "build-failed", text: "The last build had errors: fix them and build again." });
    let manifest: PluginManifest;
    try { manifest = parsePluginManifest(JSON.parse(readFileSync(join(draft.build, "manifest.json"), "utf8"))); }
    catch (error) { return failed(problemOf("manifest-invalid", error)); }
    if (manifest.plugin_uuid !== draft.plugin_uuid) return failed({ code: "plugin-uuid-changed", text: "manifest.json names another plugin_uuid than this draft's." });
    stage(draft.build, code);
    mkdirSync(data, { recursive: true, mode: 0o700 });

    const release: InstalledRelease = { pluginId: manifest.plugin_uuid, directory: code, publishedAt: new Date().toISOString(), packaged: {
      manifest, code: { entrySha256: createHash("sha256").update(readFileSync(join(code, PLUGIN_PACKAGE_FILES.entry))).digest("hex") } } };
    const definition = codePackageDefinition(release, { host: this.options.extensionHost ?? (() => homeExtensionHost(this.#home)) });
    const install_id = `${STUDIO_SANDBOX_PARTITION}:${draft.build_uuid}`, installation_generation = randomUUID();
    // The Manifest's own permissions, in memory for this sandbox only: never the person's grants, never written anywhere.
    const grants = [...new Set(manifest.permissions.map(item => item.permission))];
    const state: { active: boolean } = { active: true };
    const invalidated: unknown[] = [];
    const releases: Array<() => void> = [];
    const requireGrant = (permission: string) => {
      if (!state.active) throw pluginErrors.state_invalid("沙箱已经停下");
      if (!grants.includes(permission)) throw pluginErrors.grant_denied(`沙箱里的插件没有申报 ${permission}`);
    };
    const context = { install_id, installation_generation, provider_id: manifest.plugin_uuid, plugin_id: manifest.plugin_uuid, version: manifest.version,
      deployment: "local", grants, project_id: STUDIO_SANDBOX_PARTITION, actor_id: LOCAL_PERSON_ACTOR_ID, requireGrant } as PluginStartContext;
    try {
      const services: Record<string, unknown> = {};
      if (grants.includes("ui:register")) {
        const ui = createPluginUiClient(new UiHost(), context, manifest, { invalidate: target => { if (state.active) invalidated.push(target ?? null); },
          active: () => state.active, draw: draw => runWithPluginText(context, draw) });
        services.ui = ui.client;
        releases.push(() => ui.dispose());
      }
      if (manifest.databases?.partition) {
        const scope = { partition_id: STUDIO_SANDBOX_PARTITION, plugin_id: manifest.plugin_uuid, install_id, root: data,
          libraryPath: () => join(data, "libraries", `${manifest.plugin_uuid}.db`),
          assertOwnPath: (candidate: string) => {
            // Resolved as far as it exists: nothing of the sandbox's library may land outside its own temporary partition.
            let existing = candidate;
            while (lstatSync(existing, { throwIfNoEntry: false }) === undefined) existing = dirname(existing);
            const real = join(realpathSync(existing), relative(existing, candidate));
            if (real !== data && !real.startsWith(data + sep)) throw pluginErrors.declaration_invalid("沙箱的库只能在它自己的临时分区里");
            return real;
          } };
        const database = openPartitionPluginDatabase(scope, data, manifest, requireGrant, { install_id, installation_generation });
        services.database = database.client;
        releases.push(() => database.close());
      }
      Object.assign(context, { services });
      const contribution = await definition.start(context);
      const app = contribution.kind === "app" ? contribution : undefined;
      const running: Running = { definition, context, contribution: app, invalidated, active: true,
        release: () => { state.active = false; for (const item of releases.splice(0)) { try { item(); } catch { /* released with the sandbox */ } } } };
      this.#running.set(draft.build_uuid, running);
      return { ok: true, problems: [], actions: (app?.actions ?? []).map(({ capability_id, version }) => ({ capability_id, version })),
        views: (app?.views ?? []).map(view => view.descriptor.contribution_id) };
    } catch (error) {
      state.active = false;
      for (const item of releases.splice(0)) { try { item(); } catch { /* the start failed */ } }
      rmSync(code, { recursive: true, force: true });
      rmSync(data, { recursive: true, force: true });
      return failed(problemOf("start-failed", error));
    }
  }

  async #invoke(running: Running, locale: string | null, call: Parameters<StudioSandboxPort["invoke"]>[1]): Promise<StudioSandboxCall> {
    const handlers = running.contribution?.actions ?? [];
    const handler = handlers.find(item => item.capability_id === call.capability_id && (call.version === undefined || item.version === call.version));
    if (!handler) return { ok: false, error: { code: "action-missing", text: `The plugin did not contribute ${call.capability_id}.` }, invalidated: [] };
    const from = running.invalidated.length;
    const context = {
      actor_id: LOCAL_PERSON_ACTOR_ID, project_id: STUDIO_SANDBOX_PARTITION, audience: "user", principal: { kind: "system" },
      permissions: [...running.context.grants], call_id: randomUUID(), ...(locale ? { locale } : {}),
      current_action: { provider_id: running.context.provider_id, capability_id: handler.capability_id, version: handler.version },
      beforeEffect: async () => { if (!running.active) throw pluginErrors.state_invalid("沙箱已经停下"); },
    } as unknown as ActionExecutionContext;
    try {
      const output = await handler.handle(context, call.input);
      return { ok: true, output, invalidated: running.invalidated.slice(from) };
    } catch (error) {
      return { ok: false, error: problemOf(error instanceof ActionError ? error.code : "action-failed", error), invalidated: running.invalidated.slice(from) };
    }
  }
}

const sandboxes = new Map<string, StudioSandbox>();

/**
 * The Home's sandbox. The first call in a Host (its start) removes what an earlier run left; `closePluginStudioSandbox` removes it all
 * when the Host closes.
 */
export function pluginStudioSandboxFor(home: string, options: StudioSandboxOptions = {}): StudioSandboxPort {
  const key = realpathSync(home);
  let sandbox = sandboxes.get(key);
  if (!sandbox) {
    sandbox = new StudioSandbox(key, options);
    sandbox.clearLeftovers();
    sandboxes.set(key, sandbox);
  }
  return sandbox;
}

export async function closePluginStudioSandbox(home: string): Promise<void> {
  const key = realpathSync(home), sandbox = sandboxes.get(key);
  if (!sandbox) return;
  sandboxes.delete(key);
  await sandbox.close();
}
