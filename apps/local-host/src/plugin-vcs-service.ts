import { realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors, type PluginManifest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  PLUGIN_VCS_PERMISSION, type PluginVcsClient, type PluginVcsDirectory, type PluginVcsFile, type PluginVcsProgram,
  type PluginVcsRunInput, type PluginVcsRunResult, type PluginVcsScratch, type PluginVcsSigningKeys, type PluginVcsWriteClient,
} from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import { assertCapturedPluginActionCurrent, currentPluginInvocation, inPluginInstance, pluginInvocationOpen } from "@molis-ai/molis-work-plugin-runtime";
import { pluginCatalogFor } from "./home-side.js";
import { liveObservation } from "./observation-live.js";
import { whileStoredServiceAllowed, type StoredServiceAllowsOf } from "./plugin-callers.js";
import { validRepoPath, validScratchName, vcsErrors } from "./plugin-vcs-arguments.js";
import {
  allocateVcsDerived, checkCredentialFile, createScratchArea, executeVcsRun, publishVcsIndex, readIndexState, readVcsFile,
  writeVcsReviewedFiles,
} from "./plugin-vcs-operations.js";
import {
  agentSigningKeys, commitIdentity, type CallVetting, type ConfigLocations, exactKeys, GIT, plain, probeVcsVersion, type ScratchArea, spawnVcsProcess,
  VCS_GIT_MINIMUM, VCS_OUTPUT_LIMIT, type VcsCall, type VcsCallingPlugin, type VcsDirectoryPort, vcsEnvironment, type VcsInstall,
  type VcsInstallOptions, type VcsProcessPort, type VcsProcessRequest, type VcsProcessResult, type VcsReadCall,
  type VcsReviewBinding, type VcsRunFact, type VcsRuntimeCore, type VcsSourceRunCaller, type VcsSourceRunPort,
  type VcsWriteClientInput,
} from "./plugin-vcs-process.js";
import { refusedPluginWorkspacePath, workspacePathRefusal } from "./workspace-path-permission.js";

/**
 * `services.vcs` (batch 109-2, `specs/unified-partition-plugins/git-plugin-contract-design.md` §2(a), S-git-plugin-command-scope): the only
 * way a plugin runs `git`. Given only to a plugin the Host runs itself with host trust, whose Manifest declares `vcs` and `vcs:run`.
 *
 * - Reading (`PluginVcsClient`, `services.vcs`) is bound to the running action call of that plugin: its signal, its authority and its
 *   `beforeEffect` are the call's, read here from the Runtime, never from the plugin.
 * - Writing (`PluginVcsWriteClient`) exists only inside one execution of one person-approved review: the reviews service builds it with
 *   `createVcsWriteClient` for that execution and closes it when the execution ends.
 *
 * Before every process start and every write the executor checks that the installation still runs and holds `vcs:run`, that the call is not
 * cancelled or revoked, that `beforeEffect` passes and that the directory is still the one it resolved (S-103 ②).
 */

export {
  GIT, VCS_GIT_MINIMUM, VCS_OUTPUT_LIMIT, spawnVcsProcess, vcsEnvironment,
  type VcsCallingPlugin, type VcsDirectoryPort, type VcsInstall, type VcsInstallOptions, type VcsProcessPort, type VcsProcessRequest,
  type VcsProcessResult, type VcsReadCall, type VcsReviewBinding, type VcsSourceRunCaller, type VcsSourceRunPort,
  type VcsWriteClientInput,
};

// ── The installation ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const installs = new WeakMap<VcsInstall, VcsExecutor>();

/** Builds the executor of one installation; `pluginVcsFor` does this for a running plugin, tests do it with their own ports. */
export function createVcsInstall(options: VcsInstallOptions): VcsInstall {
  const executor = new VcsExecutor(options);
  const install: VcsInstall = Object.freeze({ plugin_id: options.plugin_id, install_id: options.install_id, project_id: options.project_id, dispose: () => executor.dispose() });
  installs.set(install, executor);
  return install;
}

/** The subcommands the records may name; anything else is recorded as `other`, never as what the plugin wrote. */
const RECORDED = new Set(["rev-parse", "cat-file", "ls-files", "ls-tree", "status", "diff", "log", "for-each-ref", "config", "check-attr", "symbolic-ref", "name-rev",
  "check-ref-format", "remote", "worktree", "hash-object", "read-tree", "update-index", "merge-file", "commit", "reset", "switch", "branch", "merge", "pull", "push", "ls-remote", "apply",
  "--version", "auth", "pr"]);

class VcsExecutor implements VcsRuntimeCore {
  readonly process: VcsProcessPort;
  readonly programs: ReadonlySet<PluginVcsProgram>;
  readonly scratches = new Map<string, ScratchArea>();
  private readonly versions = new Map<PluginVcsProgram, Promise<boolean>>();
  readonly vettings = new WeakMap<VcsCall, CallVetting>();
  readonly activeAborts = new Set<() => void>();
  locations: Promise<ConfigLocations> | undefined;
  private sweeper: NodeJS.Timeout | undefined;
  private disposed = false;

  constructor(readonly options: VcsInstallOptions) {
    this.process = options.process ?? spawnVcsProcess;
    this.programs = new Set(options.programs);
  }

  /** Every check before a process starts or a write lands, in the order S-103 ② gives them. */
  async gate(call: VcsCall): Promise<void> {
    this.alive(call);
    await call.beforeEffect();
    this.alive(call);
  }

  alive(call: VcsCall): void {
    if (this.disposed) throw vcsErrors.not_given("VCS installation was disposed", { key: "workbench.plugins.error.access-lost" });
    this.options.assertInstall();
    if (call.signal?.aborted) throw vcsErrors.cancelled("VCS call was cancelled", { key: "common.error.cancelled" });
    if (!call.open()) throw vcsErrors.call_unbound("VCS call has ended", { key: "workbench.plugin-vcs.error.call-ended" });
    call.check();
  }

  record(call: VcsCall, fact: VcsRunFact): void {
    try {
      const first = Array.isArray(fact.args) && typeof fact.args[0] === "string" ? fact.args[0] : "";
      const recorder = this.options.observe ? this.options.observe(call.origin) : undefined;
      if (!recorder) return;
      recorder.record({
        fact: "vcs.run",
        outcome: fact.outcome,
        detail: {
          program: fact.program === "git" ? fact.program : "other",
          subcommand: RECORDED.has(first) ? first : "other",
          mode: fact.mode,
          exit_code: fact.exit_code ?? -1,
          refusal: fact.refusal ?? "",
        },
      });
    } catch { /* A record never changes or delays the run. */ }
  }

  async available(program: PluginVcsProgram): Promise<boolean> {
    if (program !== "git") return false;
    if (!this.programs.has(program)) return false;
    let known = this.versions.get(program);
    if (!known) {
      // Only a program found is remembered: one missing is asked again, so installing it (as the page says to) needs no restart.
      known = probeVcsVersion(this, program);
      this.versions.set(program, known);
      void known.then(found => { if (!found && this.versions.get(program) === known) this.versions.delete(program); });
    }
    return known;
  }

  environment(): NodeJS.ProcessEnv { return this.options.environment ?? process.env; }
  async tempRoot(): Promise<string> { return realpath(this.options.tempRoot ?? tmpdir()); }

  scratchOf(call: VcsCall, scratchId: unknown): ScratchArea {
    const area = typeof scratchId === "string" ? this.scratches.get(scratchId) : undefined;
    if (!area || area.call !== call) throw vcsErrors.scratch_invalid("Scratch area does not belong to this call", { key: "common.error.invalid" });
    return area;
  }

  scratchIndexPath(call: VcsCall, index: unknown): string | undefined {
    if (index === undefined) return undefined;
    if (!plain(index) || !exactKeys(index, ["scratch_id", "name"]) || !validScratchName(index.name)) throw vcsErrors.scratch_invalid("Invalid scratch index reference", { key: "common.error.invalid" });
    return path.join(this.scratchOf(call, index.scratch_id).directory, index.name);
  }

  /** Removes the scratch areas of calls that ended; runs while any is held. */
  sweep(): void {
    if (this.sweeper || !this.scratches.size) return;
    this.sweeper = setInterval(() => {
      for (const area of [...this.scratches.values()]) if (!area.call.open() || area.call.signal?.aborted) void this.dropScratch(area.id);
      if (!this.scratches.size) {
        clearInterval(this.sweeper);
        this.sweeper = undefined;
      }
    }, 250);
    this.sweeper.unref();
  }

  async dropScratches(call: VcsCall): Promise<void> {
    await Promise.all([...this.scratches.values()].filter(area => area.call === call).map(area => this.dropScratch(area.id)));
  }

  private async dropScratch(id: string): Promise<void> {
    const area = this.scratches.get(id);
    if (!area) return;
    this.scratches.delete(id);
    await rm(area.directory, { recursive: true, force: true }).catch(() => undefined);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const stop of [...this.activeAborts]) stop();
    this.activeAborts.clear();
    if (this.sweeper) {
      clearInterval(this.sweeper);
      this.sweeper = undefined;
    }
    await Promise.all([...this.scratches.keys()].map(id => this.dropScratch(id)));
  }

  run(call: VcsCall, input: unknown): Promise<PluginVcsRunResult> { return executeVcsRun(this, call, input); }
  scratch(call: VcsCall): Promise<PluginVcsScratch> { return createScratchArea(this, call); }
  readFile(call: VcsCall, input: unknown): Promise<PluginVcsFile> { return readVcsFile(this, call, input); }
  isCredentialFile(call: VcsCall, input: unknown): Promise<boolean> { return checkCredentialFile(this, call, input); }
  async signingKeys(call: VcsCall): Promise<PluginVcsSigningKeys> { this.alive(call); const found = await agentSigningKeys(this); this.alive(call); return Object.freeze(found); }
  commitIdentity(call: VcsCall, input: unknown): ReturnType<PluginVcsClient["commitIdentity"]> { return commitIdentity(this, call, input); }
  indexState(call: VcsCall, input: unknown): Promise<{ readonly checksum: string | null; readonly locked: boolean }> { return readIndexState(this, call, input); }
  publishIndex(call: VcsCall, input: unknown): Promise<void> { return publishVcsIndex(this, call, input); }
  writeReviewedFiles(call: VcsCall, input: unknown): Promise<void> { return writeVcsReviewedFiles(this, call, input); }
  allocate(call: VcsCall, input: unknown): Promise<PluginVcsDirectory> { return allocateVcsDerived(this, call, input); }
}

// ── Clients ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

function executorOf(install: VcsInstall): VcsExecutor {
  const executor = installs.get(install);
  if (!executor) throw vcsErrors.not_given("VCS installation has no platform executor", { key: "common.error.forbidden" });
  return executor;
}

/** `services.vcs` for reading: each method finds its call with `bind` and refuses when there is none. */
export function createVcsReadClient(install: VcsInstall, bind: () => VcsReadCall): PluginVcsClient {
  const executor = executorOf(install);
  const calls = new WeakMap<VcsReadCall, VcsCall>();
  const call = (): VcsCall => {
    const read = bind();
    let bound = calls.get(read);
    if (!bound) {
      bound = Object.freeze({ mode: "read" as const, signal: read.signal, project_id: read.project_id ?? install.project_id, origin: read.origin, calling: read.calling ?? null,
        ...(read.reconciling ? { reconciling: true } : {}),
        check: () => read.check(), beforeEffect: () => read.beforeEffect(), open: () => read.open(), allocated: new Set<string>() });
      calls.set(read, bound);
    }
    return bound;
  };
  return Object.freeze<PluginVcsClient>({
    available: program => executor.available(program),
    run: input => executor.run(call(), input),
    scratch: () => executor.scratch(call()),
    readFile: input => executor.readFile(call(), input),
    isCredentialFile: input => executor.isCredentialFile(call(), input),
    indexState: input => executor.indexState(call(), input),
    signingKeys: () => executor.signingKeys(call()),
    commitIdentity: input => executor.commitIdentity(call(), input),
  });
}

/**
 * The writing client handed to a review's `execute` (`PluginReviewExecution.vcs`), bound to that one execution: writing runs, `publishIndex`,
 * `writeReviewedFiles` and `allocate`, only in the review's directory and its derived directories, only for the review's paths. The reviews
 * service calls `close()` when the execution ends: its scratch areas are removed and every later call is refused.
 */
export function createVcsWriteClient(input: VcsWriteClientInput): PluginVcsWriteClient & { close(): Promise<void> } {
  const executor = executorOf(input.install);
  const { review } = input;
  if (!plain(review) || typeof review.workspace_id !== "string" || !Array.isArray(review.paths) || !plain(review.document)) throw vcsErrors.value_invalid("Incomplete VCS review binding", { key: "common.error.invalid" });
  const reviewed = new Set<string>([...review.paths, ...(review.document.shape === "file-changes" ? review.document.files.map(file => file.path) : [])]);
  if (![...reviewed].every(validRepoPath)) throw vcsErrors.path_invalid("Review contains an invalid repository path", { key: "common.error.invalid" });
  let closed = false;
  const call: VcsCall = Object.freeze({
    mode: "write" as const, signal: input.signal, project_id: input.install.project_id,
    origin: input.origin ?? { kind: "background" as const, entry: "background" as const, actor_id: `plugin:${input.install.plugin_id}`, project_id: input.install.project_id, install_id: input.install.install_id },
    calling: input.calling ?? null,
    check: () => {
      input.signal.throwIfAborted();
      if (input.check) input.check();
    },
    beforeEffect: () => input.beforeEffect(),
    open: () => !closed && !input.signal.aborted,
    review: Object.freeze({ ...review, ...(review.remove_derived ? { remove_derived: Object.freeze({ ...review.remove_derived }) } : {}), ...(review.commit_as ? { commit_as: Object.freeze(structuredClone(review.commit_as)) } : {}), reviewed }),
    allocated: new Set<string>(),
  });
  return Object.freeze({
    available: (program: PluginVcsProgram) => executor.available(program),
    run: (run: PluginVcsRunInput) => executor.run(call, run),
    scratch: () => executor.scratch(call),
    readFile: (read: Parameters<PluginVcsClient["readFile"]>[0]) => executor.readFile(call, read),
    isCredentialFile: (file: Parameters<PluginVcsClient["isCredentialFile"]>[0]) => executor.isCredentialFile(call, file),
    indexState: (state: { readonly directory: PluginVcsDirectory }) => executor.indexState(call, state),
    signingKeys: () => executor.signingKeys(call),
    commitIdentity: (asked: Parameters<PluginVcsClient["commitIdentity"]>[0]) => executor.commitIdentity(call, asked),
    publishIndex: (publish: Parameters<PluginVcsWriteClient["publishIndex"]>[0]) => executor.publishIndex(call, publish),
    writeReviewedFiles: (write: Parameters<PluginVcsWriteClient["writeReviewedFiles"]>[0]) => executor.writeReviewedFiles(call, write),
    allocate: (allocate: Parameters<PluginVcsWriteClient["allocate"]>[0]) => executor.allocate(call, allocate),
    async close() {
      closed = true;
      await executor.dropScratches(call);
    },
  });
}

// ── The Host's wiring ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

const activations = new WeakMap<object, VcsInstall>();

/** Installations of which an uncertain operation is being checked now, by what the platform asked: how many at once. */
const outcomeChecks = new Map<string, number>();
/** Runs the platform's own question to a kind's `reconcile_action` about an operation whose outcome is unknown; a remote may be asked only within it. */
export async function whileCheckingOutcome<T>(installId: string, ask: () => Promise<T>): Promise<T> {
  outcomeChecks.set(installId, (outcomeChecks.get(installId) ?? 0) + 1);
  try { return await ask(); }
  finally { const left = outcomeChecks.get(installId)! - 1; if (left) outcomeChecks.set(installId, left); else outcomeChecks.delete(installId); }
}

/** The executor of a running installation, for the reviews service to bind a write client to (`createVcsWriteClient`); none without `vcs:run`. */
export function pluginVcsInstall(activation: PluginStartContext): VcsInstall | undefined {
  return activations.get(activation);
}

/** The project's directories through the directory library this Home's catalog keeps. */
export function catalogVcsDirectories(home: string, pluginUuid: string): VcsDirectoryPort {
  return {
    async workspace(projectId, workspaceId, mode) {
      const catalog = pluginCatalogFor(home);
      if (!catalog) throw vcsErrors.unavailable("Project directory catalog is unavailable", { key: "common.error.unavailable" });
      return catalog({ homeDirectory: home }, projects => {
        const folder = projects.projectDirectories(projectId).directories.find(item => item.workspace_id === workspaceId);
        if (!folder || !folder.realpath_verified || folder.state !== "ok") throw vcsErrors.directory_denied("Workspace is missing or unverified", { key: "workbench.plugin-reviews.error.folder-missing" });
        const writable = folder.access === "read_write";
        // Writing only in a read-write folder (S-directory-read-only): a read-only one is refused with the library's own code.
        if (mode === "write" && !writable) projects.prepareWorkspaceDirectory(projectId, workspaceId, "write");
        // Git tells a refused folder from a run whose outcome is unknown by the `vcs.` code, so the refusal keeps it.
        const refused = refusedPluginWorkspacePath(home, { pluginUuid, projectId, workspaceId, resourcePath: folder.canonical_path, writing: mode === "write" });
        if (refused) throw vcsErrors.directory_denied("Plugin cannot open this workspace", { key: "workbench.agent-host.error.folder-unauthorized" }, workspacePathRefusal(refused));
        return { path: folder.canonical_path, writable };
      });
    },
  };
}

/**
 * `services.vcs` for a plugin (`openHostSession`): given by the Manifest's `vcs` with the permission `vcs:run` and what the person granted,
 * never by where the plugin came from or where its code runs (§7.1).
 */
export function pluginVcsFor(options: {
  readonly home: string; readonly manifest: PluginManifest; readonly context: PluginStartContext; readonly project_id: string | null;
  readonly assertActive: () => void;
  /** The person's lasting allows on the Host's permission service: `vcs:run` is asked there at each run (user decision 130). */
  readonly storedAllows: StoredServiceAllowsOf;
  readonly sourceRuns?: VcsSourceRunPort; readonly process?: VcsProcessPort;
}): { client: PluginVcsClient; install: VcsInstall; dispose(): Promise<void> } | undefined {
  const { manifest, context } = options;
  const holds = manifest.permissions.some(item => item.permission === PLUGIN_VCS_PERMISSION);
  // `vcs:run` alone lets the plugin drive actions that run git, and gives it no service of its own; the programs it runs itself are
  // its `vcs` declaration, which needs `vcs:run` (batch 113 #2627, coordinator ruling 12-05, not the user's words).
  if (manifest.vcs === undefined) return undefined;
  if (!holds) throw pluginErrors.declaration_invalid(`Plugin ${manifest.plugin_uuid} declared vcs without ${PLUGIN_VCS_PERMISSION}`, { key: "common.error.invalid" });
  const assertInstall = () => {
    try {
      options.assertActive();
      context.requireGrant(PLUGIN_VCS_PERMISSION);
      // The lasting allow the person's install or enable recorded, asked at each run: taken back, the next run is refused (user decision 130).
      whileStoredServiceAllowed(options.storedAllows, manifest.plugin_uuid, options.project_id, PLUGIN_VCS_PERMISSION, "exec", () => {})();
    } catch (error) {
      throw error instanceof ActionError && error.code.startsWith("vcs.")
        ? error
        : vcsErrors.not_given("Plugin stopped or lost vcs:run", { key: "workbench.plugins.error.access-lost" });
    }
  };
  const reconciles = new Set((manifest.reviews?.kinds ?? []).flatMap(kind => kind.reconcile_action?.capability_id ?? []));
  const sourceRuns = options.sourceRuns;
  const install = createVcsInstall({
    plugin_id: manifest.plugin_uuid, install_id: context.install_id, project_id: options.project_id, programs: manifest.vcs.programs, assertInstall,
    watchInstall: onRevoked => whileStoredServiceAllowed(options.storedAllows, manifest.plugin_uuid, options.project_id, PLUGIN_VCS_PERMISSION, "exec", onRevoked),
    directories: catalogVcsDirectories(options.home, manifest.plugin_uuid), ...(sourceRuns ? { sourceRuns } : {}), ...(options.process ? { process: options.process } : {}),
    observe: origin => liveObservation(options.home)?.sink("vcs").bind(origin),
  });
  activations.set(context, install);
  /** Reading belongs to one of this instance's own running actions: its signal, authority and `beforeEffect`. */
  const bind = (): VcsReadCall => {
    const scope = currentPluginInvocation();
    if (!scope || !inPluginInstance(scope, context) || !("definition" in scope) || !pluginInvocationOpen(scope)) {
      throw vcsErrors.call_unbound("VCS client requires an active action of its plugin", { key: "common.error.forbidden" });
    }
    // The running action names vcs:run itself, so whoever calls it must hold it too: no caller runs a program on the provider's holding
    // (总规范 §5.9 统筹口径二十四; 统筹 12-05 security review), as `terminal:run`, the materials and the source pulls already ask.
    if (!scope.definition.action.permissions.includes(PLUGIN_VCS_PERMISSION)) {
      throw vcsErrors.not_given(`Action ${scope.definition.capability_id} did not declare ${PLUGIN_VCS_PERMISSION}`, { key: "common.error.forbidden" });
    }
    return {
      ...(scope.signal ? { signal: scope.signal } : {}), project_id: scope.caller.project_id ?? options.project_id, origin: scope.caller,
      calling: scope.caller.host_plugin ? { plugin_id: scope.caller.host_plugin.plugin_id, install_id: scope.caller.host_plugin.install_id } : null,
      reconciling: reconciles.has(scope.definition.capability_id) && outcomeChecks.has(context.install_id) && isDirectHuman(scope.caller) && !scope.caller.host_plugin,
      check: () => assertCapturedPluginActionCurrent(scope, context), beforeEffect: () => scope.caller.beforeEffect(), open: () => pluginInvocationOpen(scope),
    };
  };
  const bound = new WeakMap<object, VcsReadCall>();
  const client = createVcsReadClient(install, () => {
    const scope = currentPluginInvocation() as object | undefined;
    const known = scope ? bound.get(scope) : undefined;
    if (known) {
      if (!known.open()) throw vcsErrors.call_unbound("VCS call has ended", { key: "workbench.plugin-vcs.error.call-ended" });
      return known;
    }
    const read = bind();
    bound.set(scope!, read);
    return read;
  });
  return {
    client,
    install,
    async dispose() {
      activations.delete(context);
      await install.dispose();
    },
  };
}
