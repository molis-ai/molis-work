import { constants as bufferConstants, isUtf8 } from "node:buffer";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { lstat, mkdtemp, open, realpath, rm, stat, writeFile } from "node:fs/promises";
import { constants, type BigIntStats } from "node:fs";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { inheritableEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import { pluginErrors, type PluginManifest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginReviewDocument } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import {
  PLUGIN_VCS_PERMISSION, type PluginVcsClient, type PluginVcsDirectory, type PluginVcsFile, type PluginVcsProgram,
  type PluginVcsReviewedFile, type PluginVcsRunInput, type PluginVcsRunResult, type PluginVcsScratch, type PluginVcsScratchIndex, type PluginVcsSourceRun,
  type PluginVcsWriteClient,
} from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { ObservationBackgroundOrigin, ObservationRecorder } from "@molis-ai/molis-work-contracts/services/observation";
import { LOCAL_SEARCH_PATH_SYNTAX } from "@molis-ai/molis-work-service-runtime-host";
import { assertCapturedPluginActionCurrent, currentPluginInvocation, inPluginInstance, platformClient, pluginInvocationOpen } from "@molis-ai/molis-work-plugin-runtime";
import { pluginCatalogFor } from "./home-side.js";
import { activePermissionService } from "./permission-host.js";
import { whileStoredServiceAllowed, type StoredServiceAllowsOf } from "./plugin-service-allow.js";
import { liveObservation } from "./observation-live.js";
import {
  DERIVED_NAME, VCS_GIT_PREFIX, VCS_LIMITS, checkIndexInfo, planVcsRun, validRemoteName, validRepoPath, validScratchName, type VcsMode, type VcsPlan,
} from "./plugin-vcs-arguments.js";
import { vcsErrors } from "./plugin-vcs-errors.js";
import {
  allocateDerived, assertNoPopulatedSubmodules, derivedDirectory, derivedNamespace, indexBytes, indexLocked, isCredentialPlaceFile, readPlaceFile, replaceIndex, repositoryOf, sameRealDirectory, vcsFingerprint,
  writeReviewedFiles as writeFiles, type VcsPlace,
} from "./plugin-vcs-files.js";

/**
 * `services.vcs` (batch 109-2, `specs/unified-partition-plugins/git-plugin-contract-design.md` §2(a), S-git-plugin-command-scope): the only
 * way a plugin runs `git` or `gh`. Given only to a plugin the Host runs itself with host trust, whose Manifest declares `vcs` and `vcs:run`.
 *
 * - Reading (`PluginVcsClient`, `services.vcs`) is bound to the running action call of that plugin: its signal, its authority and its
 *   `beforeEffect` are the call's, read here from the Runtime, never from the plugin.
 * - Writing (`PluginVcsWriteClient`) exists only inside one execution of one person-approved review: the reviews service builds it with
 *   `createVcsWriteClient` for that execution and closes it when the execution ends.
 *
 * Before every process start and every write the executor checks that the installation still runs and holds `vcs:run`, that the call is not
 * cancelled or revoked, that `beforeEffect` passes and that the directory is still the one it resolved (S-103 ②).
 */

// L5-16: bound the child-process output buffered in memory.
export const VCS_OUTPUT_LIMIT = 8 * 1024 * 1024;
// L5-11: upper UTF-8 byte ceiling matching one V8 string for explicit full-file reads (e.g. 3-way conflict merges).
const VCS_MAX_FILE_BYTES = bufferConstants.MAX_STRING_LENGTH * 3;
const KILL_GRACE_MS = 2_000;
/** The first git that reads `--end-of-options` in every subcommand of the allow-list (`rev-parse` learned it in 2.31). */
export const VCS_GIT_MINIMUM = Object.freeze([2, 31] as const);

// ── Ports ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface VcsProcessRequest {
  readonly program: PluginVcsProgram;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly stdin?: string;
  /** Optional caller deadline; omitted waits until the process exits, exceeds `output_limit`, or `signal` aborts (Decision 88 / D8). */
  readonly timeout_ms?: number;
  /** Bytes of standard output and error together before the run is stopped; `VCS_OUTPUT_LIMIT` when not given. */
  readonly output_limit?: number;
  /** An already opened scratch file when the caller streams stdout instead of buffering it. */
  readonly stdout_fd?: number;
  readonly signal?: AbortSignal;
  /** `probe`: the platform's own read (version, top level, remotes, filters, object format); `run`: what the plugin asked for. */
  readonly purpose: "probe" | "run";
}
export interface VcsProcessResult { readonly stdout_utf8_invalid?: true; readonly exit_code: number; readonly stdout: string; readonly stderr: string }
/** Starts one program, without a shell; the default is `spawnVcsProcess`. Tests count what starts through this port. */
export type VcsProcessPort = (request: VcsProcessRequest) => Promise<VcsProcessResult>;

/** The project's directories from the directory library, read now (S-directory-read-only). */
export interface VcsDirectoryPort {
  /**
   * The folder `workspace_id` of the project: verified real path and state `ok`, or refused. With `mode: "write"` a folder the person set
   * read-only is refused with the library's own code (`projects.directory_read_only`). `writable` says whether it is read-write now.
   */
  workspace(projectId: string, workspaceId: string, mode: "read" | "write"): Promise<{ readonly path: string; readonly writable: boolean }>;
}

/** The plugin installation that called the running action, as the Host issued its caller (S-15); never anything a plugin wrote. */
export interface VcsCallingPlugin {
  readonly plugin_id: string;
  readonly install_id: string;
}

/** Who asks for a run's frozen place: the platform's identity of the calling installation, never anything the plugin wrote. */
export interface VcsSourceRunCaller {
  readonly plugin_id: string;
  readonly install_id: string;
  readonly project_id: string | null;
}

/**
 * The agent host's frozen run place (design §2(a) `{source_run}`, the same checks as a review's `source_run`): the session belongs to the
 * calling installation, the run and the session's latest run ended, no child still runs or awaits reconciling. Throws when any fails.
 */
export interface VcsSourceRunPort {
  resolveSourceRun(caller: VcsSourceRunCaller, source_run: PluginVcsSourceRun): Promise<{ readonly directory: string }>;
}

export interface VcsInstallOptions {
  readonly plugin_id: string;
  readonly install_id: string;
  /** The project (partition) the activation runs in; a read call's own project wins when it has one. */
  readonly project_id: string | null;
  readonly programs: readonly PluginVcsProgram[];
  /** Throws unless the installation still runs and holds `vcs:run`. */
  readonly assertInstall: () => void;
  /** Optional Home path for UPS C-03 checks on derived/source_run file reads. */
  readonly home?: string;
  /** Registers a revocation watcher for the duration of a spawned child process. */
  readonly watchInstall?: (onRevoked: () => void) => () => void;
  readonly directories: VcsDirectoryPort;
  /** Not given: `{ source_run }` is refused as unavailable. */
  readonly sourceRuns?: VcsSourceRunPort;
  readonly process?: VcsProcessPort;
  /** Where scratch areas are made; the system's temporary directory when not given. */
  readonly tempRoot?: string;
  /** The `vcs.run` record of each plugin run (never its arguments or output). */
  readonly observe?: (origin: ActionCallContext | ObservationBackgroundOrigin) => ObservationRecorder | undefined;
  /** The environment the platform starts from; `process.env` when not given. */
  readonly environment?: NodeJS.ProcessEnv;
}

// ── Process and environment ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** `child_process.spawn` without a shell: output capped (`output_limit`, 8 MiB by default), SIGTERM on `signal` (or optional caller deadline), SIGKILL after a grace. */
export const spawnVcsProcess: VcsProcessPort = request => new Promise((resolve, reject) => {
  let settled = false;
  const settle = (done: () => void) => { if (!settled) {
    settled = true;
    clearTimeout(deadline);
    clearTimeout(kill);
    request.signal?.removeEventListener("abort", onAbort);
    done();
  } };
  let stopped: "timeout" | "size" | "cancelled" | undefined, kill: NodeJS.Timeout | undefined;
  const child = spawn(request.program, [...request.argv], { cwd: request.cwd, env: { ...request.env }, shell: false, windowsHide: true,
    stdio: ["pipe", request.stdout_fd ?? "pipe", "pipe"] });
  const stop = (why: NonNullable<typeof stopped>) => {
    if (stopped) return;
    stopped = why;
    child.kill("SIGTERM");
    kill = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
    kill.unref();
  };
  const deadline = request.timeout_ms === undefined ? undefined : setTimeout(() => stop("timeout"), request.timeout_ms);
  deadline?.unref();
  const onAbort = () => stop("cancelled");
  request.signal?.addEventListener("abort", onAbort, { once: true });
  if (request.signal?.aborted) onAbort();
  const out: Buffer[] = [], err: Buffer[] = [];
  let size = 0;
  const limit = request.output_limit ?? VCS_OUTPUT_LIMIT;
  const collect = (into: Buffer[]) => (chunk: Buffer) => {
    size += chunk.length;
    if (size > limit) stop("size"); else into.push(chunk);
  };
  child.stdout?.on("data", collect(out));
  child.stderr!.on("data", collect(err));
  child.stdin!.on("error", () => undefined);
  child.on("error", error => settle(() => reject((error as NodeJS.ErrnoException).code === "ENOENT" ? vcsErrors.unavailable("VCS executable was not found", { key: "workbench.plugin-vcs.error.program-unavailable", args: { program: request.program } }) : error)));
  child.on("close", exitCode => settle(() => {
    if (stopped === "timeout") return reject(vcsErrors.timeout("VCS process stopped at its deadline", { key: "workbench.plugin-vcs.error.timeout" }));
    if (stopped === "size") return reject(vcsErrors.output_too_large("VCS process exceeded the output buffer limit", { key: "workbench.plugin-vcs.error.output-too-large", args: { limit } }, { max_bytes: limit }));
    if (stopped === "cancelled") return reject(vcsErrors.cancelled("VCS process stopped on cancellation", { key: "common.error.cancelled" }));
    const stdout = Buffer.concat(out);
    resolve({ exit_code: exitCode ?? -1, stdout: stdout.toString("utf8"), ...(!isUtf8(stdout) ? { stdout_utf8_invalid: true as const } : {}), stderr: Buffer.concat(err).toString("utf8") });
  }));
  child.stdin!.end(request.stdin ?? "");
});

/**
 * The inherited `GIT_*` a run keeps: this machine's own credential settings, and which global and system configuration files the person's
 * login environment names (decision 96). Inherited only: no plugin, AI or call argument sets them, since a run's environment is built here.
 */
const KEPT_GIT_VARIABLES = new Set(["GIT_SSH_COMMAND", "GIT_ASKPASS", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM"]);

/**
 * The environment of every run, built by the platform from the inheritable environment (`inheritableEnvironment`: the host's own variables
 * and the C-06 launch group gone, `PATH` absolute only): the inherited `GIT_*` cleared except `KEPT_GIT_VARIABLES`, `GH_REPO` and `GH_HOST`
 * cleared, the fixed variables set, configuration only through `GIT_CONFIG_*` (so the programs' own nested git calls carry it),
 * `GIT_INDEX_FILE` only for a scratch index.
 */
export function vcsEnvironment(base: NodeJS.ProcessEnv, input: { readonly ceiling: string; readonly configuration: readonly (readonly [string, string])[]; readonly indexFile?: string }): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(inheritableEnvironment(base, LOCAL_SEARCH_PATH_SYNTAX))) {
    const upper = key.toUpperCase();
    if (upper === "GH_REPO" || upper === "GH_HOST" || (upper.startsWith("GIT_") && !KEPT_GIT_VARIABLES.has(upper))) continue;
    env[key] = value;
  }
  Object.assign(env, {
    LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never", GH_PROMPT_DISABLED: "1", GIT_EDITOR: "true", GIT_PAGER: "cat", GH_PAGER: "cat",
    GIT_OPTIONAL_LOCKS: "0", GIT_CEILING_DIRECTORIES: input.ceiling, GIT_TEST_DISALLOW_ABBREVIATED_OPTIONS: "1",
  });
  if (input.indexFile) env.GIT_INDEX_FILE = input.indexFile;
  if (input.configuration.length) {
    env.GIT_CONFIG_COUNT = String(input.configuration.length);
    input.configuration.forEach(([key, value], index) => {
      env[`GIT_CONFIG_KEY_${index}`] = key;
      env[`GIT_CONFIG_VALUE_${index}`] = value;
    });
  }
  return env;
}

/** The version-control program the platform's own probes run, and the one every run's fixed prefix and filters are for. */
export const GIT: PluginVcsProgram = "git";

const NO_HOOKS: ReadonlyArray<readonly [string, string]> = [["core.hooksPath", "/dev/null"]];
const NO_SIGNATURES: ReadonlyArray<readonly [string, string]> = [["gpg.program", "false"], ["gpg.ssh.program", "false"], ["gpg.x509.program", "false"]];

// ── The installation ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The review a write client is bound to: its project directory, and the paths its approved document names. */
export interface VcsReviewBinding {
  readonly remove_derived?: { readonly name: string; readonly discard_changes: boolean };
  readonly workspace_id: string;
  /** Paths the approved review names, beside the document's own files: the only ones `--index-info`, `publishIndex` and `writeReviewedFiles` touch. */
  readonly paths: readonly string[];
  readonly document: PluginReviewDocument;
}

interface VcsCall {
  readonly mode: VcsMode;
  readonly signal: AbortSignal | undefined;
  readonly project_id: string | null;
  readonly origin: ActionCallContext | ObservationBackgroundOrigin;
  /** Whose finished run a `{source_run}` may name: the plugin that called the action (design §2(b) B3), null when no plugin did. */
  readonly calling: VcsCallingPlugin | null;
  /** Synchronous: the installation runs and holds `vcs:run`, the call is open, not cancelled, not revoked. */
  check(): void;
  beforeEffect(): Promise<void>;
  open(): boolean;
  readonly review?: VcsReviewBinding & { readonly reviewed: ReadonlySet<string> };
  readonly allocated: Set<string>;
}

interface ScratchArea { readonly id: string; readonly directory: string; readonly call: VcsCall }

type ConfigPair = readonly [string, string];

/**
 * What the two S-53 checks of a place found in one call (`VcsExecutor.vet`): the real top level is the place itself, and the overrides that
 * turn every configured content filter off. Reused by the later runs of the same call in the same place only while `fingerprint` (every
 * configuration file Git read, and those it would read once they exist: each path's link and its target) and the call's write generation
 * are unchanged, both checked again right before each process starts.
 */
interface Vetting {
  readonly filters: readonly ConfigPair[];
  /** Null: never reused (the configuration includes other files, a file changed while it was read, or only the top level was checked). */
  readonly fingerprint: string | null;
  readonly watched: readonly string[];
  readonly generation: number;
}

/** One call's vettings by place, and its write generation: raised around every write of the call that may change configuration or work tree. */
interface CallVetting { generation: number; readonly places: Map<string, Promise<Vetting>> }

/**
 * Where this machine's Git reads system and global configuration, asked once per executor (`git var`, Git 2.42 and later). `known: false`
 * when either question failed (an older Git): then no place's checks are reused, since a file Git would read could appear unseen.
 * Answered but empty is known: that Git reads no such file.
 */
interface ConfigLocations { readonly known: boolean; readonly system: readonly string[]; readonly global: readonly string[] }

/** One installation's executor: the ports it was given and the scratch areas its calls hold. Handed to `createVcsWriteClient`. */
export interface VcsInstall {
  readonly plugin_id: string;
  readonly install_id: string;
  readonly project_id: string | null;
  /** Removes every scratch area left and refuses every later call. */
  dispose(): Promise<void>;
}

const installs = new WeakMap<VcsInstall, VcsExecutor>();

/** Builds the executor of one installation; `pluginVcsFor` does this for a running plugin, tests do it with their own ports. */
export function createVcsInstall(options: VcsInstallOptions): VcsInstall {
  const executor = new VcsExecutor(options);
  const install: VcsInstall = Object.freeze({ plugin_id: options.plugin_id, install_id: options.install_id, project_id: options.project_id, dispose: () => executor.dispose() });
  installs.set(install, executor);
  return install;
}

const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const exactKeys = (value: Record<string, unknown>, allowed: readonly string[]) => Object.keys(value).every(key => allowed.includes(key));

/** The subcommands the records may name; anything else is recorded as `other`, never as what the plugin wrote. */
const RECORDED = new Set(["rev-parse", "cat-file", "ls-files", "ls-tree", "status", "diff", "log", "for-each-ref", "config", "check-attr", "symbolic-ref", "name-rev",
  "check-ref-format", "remote", "worktree", "hash-object", "read-tree", "update-index", "merge-file", "commit", "switch", "branch", "merge", "pull", "push", "apply",
  "--version", "auth", "pr"]);

class VcsExecutor {
  private readonly process: VcsProcessPort;
  private readonly programs: ReadonlySet<PluginVcsProgram>;
  private readonly scratches = new Map<string, ScratchArea>();
  private readonly versions = new Map<PluginVcsProgram, Promise<boolean>>();
  private readonly vettings = new WeakMap<VcsCall, CallVetting>();
  private readonly activeAborts = new Set<() => void>();
  private locations: Promise<ConfigLocations> | undefined;
  private sweeper: NodeJS.Timeout | undefined;
  private disposed = false;

  constructor(readonly options: VcsInstallOptions) {
    this.process = options.process ?? spawnVcsProcess;
    this.programs = new Set(options.programs);
  }

  // ── Calls ──

  /** Every check before a process starts or a write lands, in the order S-103 ② gives them. */
  private async gate(call: VcsCall): Promise<void> {
    this.alive(call);
    await call.beforeEffect();
    this.alive(call);
  }

  private alive(call: VcsCall): void {
    if (this.disposed) throw vcsErrors.not_given("VCS installation was disposed", { key: "workbench.plugins.error.access-lost" });
    this.options.assertInstall();
    if (call.signal?.aborted) throw vcsErrors.cancelled("VCS call was cancelled", { key: "common.error.cancelled" });
    if (!call.open()) throw vcsErrors.call_unbound("VCS call has ended", { key: "workbench.plugin-vcs.error.call-ended" });
    call.check();
  }

  private record(call: VcsCall, fact: { program: unknown; args: unknown; mode: VcsMode; outcome: "succeeded" | "failed" | "refused" | "cancelled" | "unknown"; exit_code?: number; refusal?: string }) {
    try {
      const first = Array.isArray(fact.args) && typeof fact.args[0] === "string" ? fact.args[0] : "";
      this.options.observe?.(call.origin)?.record({ fact: "vcs.run", outcome: fact.outcome, detail: {
        program: fact.program === "git" || fact.program === "gh" ? fact.program : "other", subcommand: RECORDED.has(first) ? first : "other", mode: fact.mode,
        exit_code: fact.exit_code ?? -1, refusal: fact.refusal ?? "",
      } });
    } catch { /* A record never changes or delays the run. */ }
  }

  async available(program: PluginVcsProgram): Promise<boolean> {
    if (program !== "git" && program !== "gh") return false;
    if (!this.programs.has(program)) return false;
    let known = this.versions.get(program);
    if (!known) {
      // Only a program found is remembered: one missing is asked again, so installing it (as the page says to) needs no restart.
      known = this.probeVersion(program);
      this.versions.set(program, known);
      void known.then(found => { if (!found && this.versions.get(program) === known) this.versions.delete(program); });
    }
    return known;
  }

  private async probeVersion(program: PluginVcsProgram): Promise<boolean> {
    try {
      const cwd = await this.tempRoot();
      const result = await this.process({ program, argv: ["--version"], cwd, env: vcsEnvironment(this.environment(), { ceiling: cwd, configuration: [] }),
        purpose: "probe" });
      if (result.exit_code !== 0) return false;
      if (program === "gh") return true;
      const match = /git version (\d+)\.(\d+)/u.exec(result.stdout);
      if (!match) return false;
      const [major, minor] = [Number(match[1]), Number(match[2])];
      return major > VCS_GIT_MINIMUM[0] || (major === VCS_GIT_MINIMUM[0] && minor >= VCS_GIT_MINIMUM[1]);
    } catch { return false; }
  }

  private environment(): NodeJS.ProcessEnv { return this.options.environment ?? process.env; }
  private async tempRoot(): Promise<string> { return realpath(this.options.tempRoot ?? tmpdir()); }

  // ── Places ──

  /** Resolves a directory form to a place, from the library and the files, every time it is used (design §2(a)「目录与父仓库」). */
  private async place(call: VcsCall, directory: unknown, writing: boolean): Promise<VcsPlace> {
    if (!plain(directory)) throw vcsErrors.directory_denied("Invalid VCS directory descriptor", { key: "common.error.forbidden" });
    if ("source_run" in directory) {
      if (!exactKeys(directory, ["source_run"])) throw vcsErrors.directory_denied("Source run cannot be combined with other directory fields", { key: "common.error.forbidden" });
      if (writing) throw vcsErrors.directory_denied("Source run directory is read-only", { key: "workbench.plugin-vcs.error.source-read-only" });
      const run = sourceRunOf(directory.source_run);
      const port = this.options.sourceRuns;
      if (!port) throw vcsErrors.unavailable("Source run resolver is unavailable", { key: "common.error.unavailable" });
      // The run's session must be the calling plugin's (plugin and installation, from the call), never the executor's own installation.
      if (!call.calling) throw vcsErrors.source_foreign("Reading a source run requires its owning plugin as caller", { key: "workbench.plugin-reviews.error.other-plugin" }, { reason: "installation" });
      const { directory: frozen } = await port.resolveSourceRun({ plugin_id: call.calling.plugin_id, install_id: call.calling.install_id, project_id: call.project_id }, run);
      this.alive(call);
      const root = await sameRealDirectory(frozen);
      const { gitdir, output } = await repositoryOf(root, { kind: "source_run", output: null });
      return { kind: "source_run", root, gitdir, output, workspace_id: null, derived: null };
    }
    if (!exactKeys(directory, ["workspace_id", "derived"]) || typeof directory.workspace_id !== "string" || !directory.workspace_id || directory.workspace_id.length > 200) {
      throw vcsErrors.directory_denied("Invalid workspace directory descriptor", { key: "common.error.forbidden" });
    }
    const derived = directory.derived;
    if (derived !== undefined && (typeof derived !== "string" || !DERIVED_NAME.test(derived))) throw vcsErrors.directory_denied("Invalid derived directory name", { key: "common.error.forbidden" });
    const workspaceId = directory.workspace_id;
    if (writing && call.review?.workspace_id !== workspaceId) throw vcsErrors.directory_denied("Write targets a workspace outside the review", { key: "workbench.plugin-vcs.error.review-folder" });
    if (!call.project_id) throw vcsErrors.directory_denied("Workspace directory requires a project call", { key: "common.error.forbidden" });
    const folder = await this.options.directories.workspace(call.project_id, workspaceId, writing ? "write" : "read");
    this.alive(call);
    const root = await sameRealDirectory(folder.path);
    if (derived === undefined) {
      const { gitdir } = await repositoryOf(root, { kind: "workspace", output: root });
      return { kind: "workspace", root, gitdir, output: folder.writable ? root : null, workspace_id: workspaceId, derived: null };
    }
    if (!folder.writable) throw vcsErrors.directory_denied("Derived directories require a writable workspace", { key: "workbench.plugin-vcs.error.writable-folder" });
    const place = await derivedDirectory(root, this.options.install_id, derived as string);
    const { gitdir } = await repositoryOf(place, { kind: "derived", output: root });
    return { kind: "derived", root: place, gitdir, output: root, workspace_id: workspaceId, derived: derived as string };
  }

  /** The platform's own read in a place: hooks off, no signatures, the same environment and prefix as a run. */
  private async probe(call: VcsCall, place: Pick<VcsPlace, "root">, args: readonly string[], options: { indexFile?: string; configuration?: ReadonlyArray<readonly [string, string]> } = {}) {
    this.alive(call);
    return this.process({ program: GIT, argv: [...VCS_GIT_PREFIX, ...args], cwd: place.root,
      env: vcsEnvironment(this.environment(), { ceiling: path.dirname(place.root), configuration: [...NO_HOOKS, ...NO_SIGNATURES, ...(options.configuration ?? [])], ...(options.indexFile ? { indexFile: options.indexFile } : {}) }),
      ...(call.signal ? { signal: call.signal } : {}), purpose: "probe" });
  }

  /** The real top level is the place itself: a repository found above it, or one whose configuration moves the work tree, is refused. */
  private async topLevel(call: VcsCall, place: VcsPlace): Promise<void> {
    const result = await this.probe(call, place, ["rev-parse", "--show-toplevel"]);
    if (result.exit_code !== 0) throw vcsErrors.not_a_repository("Git could not resolve the repository root", { key: "workbench.plugin-vcs.error.not-repository" });
    const top = await realpath(result.stdout.replace(/\n$/u, "")).catch(() => null);
    if (top !== place.root) throw vcsErrors.parent_repository("Repository root differs from the authorized folder", { key: "workbench.plugin-vcs.error.repository-root" });
  }

  // ── The S-53 checks of a place, once per call ──

  private callVetting(call: VcsCall): CallVetting {
    let state = this.vettings.get(call);
    if (!state) {
      state = { generation: 0, places: new Map() };
      this.vettings.set(call, state);
    }
    return state;
  }

  /**
   * Both checks of a place for this call: reused from an earlier run of the same call in the same place when there is one of this write
   * generation, made now otherwise (`fresh`: made now even when one is stored, and stored in its place). Concurrent runs of the call share
   * one making.
   */
  private async vet(call: VcsCall, place: VcsPlace, fresh = false): Promise<Vetting> {
    const state = this.callVetting(call);
    const key = placeKey(place);
    for (let existing = fresh ? undefined : state.places.get(key); existing; existing = state.places.get(key)) {
      const vetting = await existing.catch(() => undefined);
      if (vetting && vetting.fingerprint !== null && vetting.generation === state.generation) return vetting;
      if (state.places.get(key) === existing) state.places.delete(key);
    }
    // No await between finding none and storing this one: a run started meanwhile waits for it.
    const making = this.inspect(call, place, state.generation);
    state.places.set(key, making);
    making.then(vetting => { if (vetting.fingerprint === null && state.places.get(key) === making) state.places.delete(key); },
      () => { if (state.places.get(key) === making) state.places.delete(key); });
    return making;
  }

  /** The vetting of this place an earlier run of this call made, when it may be reused (checked again before the process starts: `current`). */
  private async reusable(call: VcsCall, place: VcsPlace): Promise<Vetting | undefined> {
    const state = this.callVetting(call);
    const vetting = await state.places.get(placeKey(place))?.catch(() => undefined);
    return vetting && vetting.fingerprint !== null && vetting.generation === state.generation ? vetting : undefined;
  }

  /**
   * Makes both checks: the configuration's files fingerprinted before, the configuration listed (one process: which filters to turn off,
   * whether it includes other files, which files Git read), the real top level read (one process), the files fingerprinted again. Only the
   * keys and the origins of the listing are kept: no configuration value leaves this function (C-02).
   */
  private async inspect(call: VcsCall, place: VcsPlace, generation: number): Promise<Vetting> {
    const locations = await this.configLocations();
    const fixed = configFiles(place, locations);
    const before = await fingerprintOf(fixed);
    const listing = await this.probe(call, place, ["config", "--null", "--list", "--show-origin"]);
    if (listing.exit_code !== 0 && listing.exit_code !== 1) throw vcsErrors.unavailable("Failed to list repository filters", { key: "workbench.plugin-vcs.error.settings-unreadable" });
    const facts = configFacts(listing.stdout, place.root);
    await this.topLevel(call, place);
    const watched = [...fixed, ...facts.files.filter(file => !fixed.includes(file))];
    const after = await fingerprintOf(watched);
    // Reused only when every file Git read was fingerprinted before the listing too: one known only from it (an include, or a system file
    // this Git did not say where it keeps) could have changed between the listing and its fingerprint.
    const steady = watched.length === fixed.length && after.every((value, index) => value === before[index]);
    const filters = facts.drivers.flatMap(driver => [[`${driver}.clean`, ""], [`${driver}.smudge`, ""], [`${driver}.process`, ""], [`${driver}.required`, "false"]] as const);
    const reusable = steady && !facts.includes && locations.known;
    return Object.freeze({ filters, fingerprint: reusable ? after.join("\n") : null, watched, generation });
  }

  /** Only the top level, never stored: a write that changes the repository anyway and turns no filter off checks just this, as before. */
  private async topLevelOnly(call: VcsCall, place: VcsPlace): Promise<Vetting> {
    await this.topLevel(call, place);
    return Object.freeze({ filters: [], fingerprint: null, watched: [], generation: this.callVetting(call).generation });
  }

  /** Right before a process starts: a reused vetting is still this generation's and every file it watched is the same (link and target). */
  private async current(call: VcsCall, place: VcsPlace, vetting: Vetting): Promise<boolean> {
    if (vetting.fingerprint === null) return true;
    const state = this.callVetting(call);
    if (vetting.generation === state.generation && (await fingerprintOf(vetting.watched)).join("\n") === vetting.fingerprint) return true;
    const key = placeKey(place), stored = state.places.get(key);
    if (stored && await stored.catch(() => undefined) === vetting && state.places.get(key) === stored) state.places.delete(key);
    return false;
  }

  /** A write of this call that may change the configuration, the work tree or HEAD: what the call vetted before it is vetted again after. */
  private async effect<T>(call: VcsCall, write: () => Promise<T>): Promise<T> {
    const state = this.callVetting(call);
    state.generation++;
    state.places.clear();
    try { return await write(); }
    finally {
      state.generation++;
      state.places.clear();
    }
  }

  private configLocations(): Promise<ConfigLocations> {
    if (!this.locations) {
      const asking = this.askConfigLocations();
      this.locations = asking;
      // A question that could not be asked (a deadline, a missing program, no temporary directory) is asked again next time; a Git that
      // answered keeps its answer. A failure still reaches the run that awaited it (`inspect`); this branch only forgets it.
      const forget = () => { if (this.locations === asking) this.locations = undefined; };
      void asking.then(({ asked }) => { if (!asked) forget(); }, forget);
    }
    return this.locations;
  }

  private async askConfigLocations(): Promise<ConfigLocations & { readonly asked: boolean }> {
    const environment = this.environment(), cwd = await this.tempRoot();
    let asked = true;
    /** The files Git names; null when it did not answer (an older Git has no such variable, or the question could not be asked). */
    const ask = async (name: string): Promise<string[] | null> => {
      try {
        const result = await this.process({ program: GIT, argv: ["var", name], cwd, env: vcsEnvironment(environment, { ceiling: cwd, configuration: [] }),
          purpose: "probe" });
        return result.exit_code === 0 ? result.stdout.split("\n").filter(Boolean).map(file => path.resolve(cwd, file)) : null;
      } catch {
        asked = false;
        return null;
      }
    };
    const [system, global] = await Promise.all([ask("GIT_CONFIG_SYSTEM"), ask("GIT_CONFIG_GLOBAL")]);
    if (system === null || global === null) {
      return Object.freeze({ known: false, system: system ?? [], global: global ?? [], asked });
    }
    // Some distributions (e.g. Apple Git on macOS) also compile in a vendor gitconfig outside `GIT_CONFIG_SYSTEM`, reported with scope
    // `unknown`. Probe once with system and global diverted to `devNull` so any vendor config files are fingerprinted before and after
    // every `inspect()` (S-53) without ever retaining or logging configuration values (C-02).
    const vendor = await this.askVendorConfigFiles(environment, cwd);
    if (vendor === null) {
      return Object.freeze({ known: false, system, global, asked: false });
    }
    return Object.freeze({ known: true, system: [...new Set([...system, ...vendor])], global, asked });
  }

  private async askVendorConfigFiles(environment: NodeJS.ProcessEnv, cwd: string): Promise<string[] | null> {
    const env = vcsEnvironment(environment, { ceiling: cwd, configuration: [] });
    for (const key of Object.keys(env)) {
      const upper = key.toUpperCase();
      if (upper === "GIT_CONFIG_GLOBAL" || upper === "GIT_CONFIG_SYSTEM") delete env[key];
    }
    env.GIT_CONFIG_GLOBAL = devNull;
    env.GIT_CONFIG_SYSTEM = devNull;
    try {
      const result = await this.process({ program: GIT, argv: ["config", "--null", "--list", "--show-origin", "--show-scope"], cwd, env,
        purpose: "probe" });
      if (result.exit_code !== 0 && result.exit_code !== 1) return [];
      const tokens = result.stdout.split("\0"), files = new Set<string>();
      for (let index = 0; index + 2 < tokens.length; index += 3) {
        const scope = tokens[index]!, origin = tokens[index + 1]!;
        if (scope === "unknown" && origin.startsWith("file:")) files.add(path.resolve(cwd, origin.slice("file:".length)));
      }
      return [...files];
    } catch {
      return null;
    }
  }

  private async remotes(call: VcsCall, place: VcsPlace): Promise<string[]> {
    const result = await this.probe(call, place, ["remote"]);
    if (result.exit_code !== 0) throw vcsErrors.unavailable("Failed to list repository remotes", { key: "workbench.plugin-vcs.error.remotes-unreadable" });
    return result.stdout.split("\n").filter(Boolean);
  }

  private async configured(call: VcsCall, place: VcsPlace, key: string): Promise<string[]> {
    const result = await this.probe(call, place, ["config", "--get-all", key]);
    if (result.exit_code === 1) return [];
    if (result.exit_code !== 0) throw vcsErrors.unavailable("Failed to read repository configuration", { key: "workbench.plugin-vcs.error.settings-unreadable" });
    return result.stdout.split("\n").filter(Boolean);
  }

  /**
   * `pinned_push_remote`: a fresh alias pinning the URLs this remote resolves to now (each through its own `insteadOf` marker, so a URL that
   * matches another rewrite stays as resolved), with the remote's own fetch rules and transport settings (`workspace-git-operations.ts`'s push).
   */
  private async pinnedRemote(call: VcsCall, place: VcsPlace, remote: string): Promise<{ alias: string; configuration: Array<readonly [string, string]> }> {
    if (!(await this.remotes(call, place)).includes(remote)) throw vcsErrors.remote_refused("Pinned push remote is not configured", { key: "workbench.plugin-vcs.error.remote-missing" });
    const urls = await this.probe(call, place, ["remote", "get-url", "--push", "--all", "--", remote]);
    const targets = urls.exit_code === 0 ? urls.stdout.split("\n").filter(Boolean) : [];
    if (!targets.length) throw vcsErrors.remote_refused("Remote has no usable push URL", { key: "workbench.plugin-vcs.error.remote-address" });
    const alias = `molis-reviewed-${randomUUID()}`;
    const configuration: Array<readonly [string, string]> = [];
    targets.forEach((url, index) => {
      const marker = `${alias}-${index}:`;
      configuration.push([`url.${url}.insteadOf`, marker], [`remote.${alias}.${index ? "pushurl" : "url"}`, marker]);
      if (index === 0) configuration.push([`remote.${alias}.pushurl`, marker]);
    });
    for (const rule of await this.configured(call, place, `remote.${remote}.fetch`)) configuration.push([`remote.${alias}.fetch`, rule]);
    for (const setting of ["proxy", "proxyAuthMethod", "receivepack", "vcs", "pushOption"]) {
      for (const value of await this.configured(call, place, `remote.${remote}.${setting}`)) configuration.push([`remote.${alias}.${setting}`, value]);
    }
    return { alias, configuration };
  }

  private async objectFormat(call: VcsCall, place: VcsPlace): Promise<40 | 64> {
    const result = await this.probe(call, place, ["rev-parse", "--show-object-format"]);
    if (result.exit_code !== 0) throw vcsErrors.not_a_repository("Could not read the repository object format", { key: "common.error.unavailable" });
    return result.stdout.trim() === "sha256" ? 64 : 40;
  }

  private scratchOf(call: VcsCall, scratchId: unknown): ScratchArea {
    const area = typeof scratchId === "string" ? this.scratches.get(scratchId) : undefined;
    if (!area || area.call !== call) throw vcsErrors.scratch_invalid("Scratch area does not belong to this call", { key: "common.error.invalid" });
    return area;
  }

  private scratchIndexPath(call: VcsCall, index: unknown): string | undefined {
    if (index === undefined) return undefined;
    if (!plain(index) || !exactKeys(index, ["scratch_id", "name"]) || !validScratchName(index.name)) throw vcsErrors.scratch_invalid("Invalid scratch index reference", { key: "common.error.invalid" });
    return path.join(this.scratchOf(call, index.scratch_id).directory, index.name);
  }

  // ── Runs ──

  async run(call: VcsCall, input: unknown): Promise<PluginVcsRunResult> {
    const record = plain(input) ? input : {};
    let plan: VcsPlan | undefined, started = false;
    try {
      this.alive(call);
      if (!plain(input) || !exactKeys(input, ["program", "args", "directory", "stdin", "presets", "scratch_index", "stdout_to"])) throw vcsErrors.value_invalid("Invalid VCS run fields", { key: "common.error.invalid" });
      const document = call.review?.document, stdin = input.stdin;
      // Hashing a large conflict resolution is limited to the exact bytes of a file the person approved in this execution.
      const reviewedBlob = typeof stdin === "string" && stdin.length > VCS_LIMITS.stdin
        && document?.shape === "file-changes" && document.files.some(file => file.after_text === stdin);
      plan = planVcsRun({ program: input.program, args: input.args, stdin, hasScratchIndex: input.scratch_index !== undefined, reviewedBlob }, call.mode, this.programs);
      const stdout = input.stdout_to;
      let stdoutPath: string | undefined;
      if (stdout !== undefined) {
        // S-git-plugin-command-scope: only these read commands may stream, and only into a file owned by this call.
        if (plan.subcommand !== "merge-file" && !(plan.subcommand === "cat-file" && plan.argv[1] === "blob"))
          throw vcsErrors.value_invalid("stdout_to requires cat-file blob or merge-file -p", { key: "common.error.invalid" });
        if (!plain(stdout) || !exactKeys(stdout, ["scratch_id", "name"]) || !validScratchName(stdout.name))
          throw vcsErrors.scratch_invalid("Invalid stdout scratch file reference", { key: "common.error.invalid" });
        stdoutPath = path.join(this.scratchOf(call, stdout.scratch_id).directory, stdout.name);
      }
      if (!(await this.available(plan.program))) throw vcsErrors.unavailable("VCS program is unavailable or too old", { key: "workbench.plugin-vcs.error.program-unavailable", args: { program: plan.program } });
      const writing = plan.mode === "write";
      const place = await this.place(call, input.directory, writing);
      if (plan.program === "gh" && place.kind !== "workspace") throw vcsErrors.directory_denied("gh requires a project workspace", { key: "common.error.forbidden" });
      const indexFile = this.scratchIndexPath(call, input.scratch_index);
      const argv = [...plan.argv];
      const configuration: Array<readonly [string, string]> = [];
      const presets = presetsOf(input.presets);
      // Reading never runs a program the repository configures: hooks, content filters and signature programs are off (S-53).
      if (!writing) configuration.push(...NO_HOOKS, ...NO_SIGNATURES);
      else if (presets.hooks) configuration.push(...NO_HOOKS);
      const filtersOff = plan.program === GIT && (!writing || presets.filters);
      // A write that may change configuration, work tree or HEAD; the three that only fill a scratch index and the object store change none.
      const effecting = writing && plan.scratchIndex !== "required";
      await this.substitute(call, plan, place, argv, presets.pinned, configuration);
      if (plan.stdin === "index-info") checkIndexInfo(stdin as string, await this.objectFormat(call, place), call.review?.reviewed ?? new Set());
      // The two S-53 checks (real top level, configured filters), once per call and place; a run that turns no filter off (gh, a write
      // without the preset) checks only the top level when nothing is vetted yet, as it always did.
      const vet = (fresh: boolean) => filtersOff ? this.vet(call, place, fresh)
        : (fresh ? Promise.resolve(undefined) : this.reusable(call, place)).then(known => known ?? this.topLevelOnly(call, place));
      let vetting = await vet(false);
      await this.gate(call);
      // The directory is still the one resolved: same real path and the same repository, read as files again after the wait.
      await this.recheck(place);
      // What was vetted still holds: no write of this call since, every configuration file the same. Otherwise both checks again, now.
      if (!(await this.current(call, place, vetting))) {
        vetting = await vet(true);
        await this.gate(call);
        await this.recheck(place);
      }
      if (plan.subcommand === "worktree remove" && plan.derived && argv.includes("--force")) {
        const target = argv[plan.derived.index]!;
        const { gitdir } = await repositoryOf(target, { kind: "derived", output: place.output });
        const index = await this.probe(call, { root: target }, ["ls-files", "--stage", "-z"]);
        if (index.exit_code !== 0) throw vcsErrors.directory_denied("Could not check the worktree for submodules", { key: "workbench.plugin-vcs.error.submodules-unverified" });
        await assertNoPopulatedSubmodules(target, gitdir, index.stdout);
        await this.gate(call);
      }
      if (filtersOff) configuration.push(...vetting.filters);
      const env = vcsEnvironment(this.environment(), { ceiling: path.dirname(place.root), configuration, ...(indexFile ? { indexFile } : {}) });
      const program = plan.program;
      const start = async () => {
        const stream = stdoutPath === undefined ? undefined : await open(stdoutPath,
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        const runAbort = new AbortController();
        const stopRun = () => runAbort.abort();
        let unwatch: (() => void) | undefined;
        try {
          if (this.options.watchInstall) {
            try {
              unwatch = this.options.watchInstall(stopRun);
            } catch (error) {
              throw error instanceof ActionError && error.code.startsWith("vcs.")
                ? error
                : vcsErrors.not_given("Plugin stopped or lost vcs:run", { key: "workbench.plugins.error.access-lost" });
            }
          }
          this.activeAborts.add(stopRun);
          this.alive(call);
          started = true;
          const processSignal = call.signal ? AbortSignal.any([call.signal, runAbort.signal]) : runAbort.signal;
          const result = await this.process({ program, argv: program === GIT ? [...VCS_GIT_PREFIX, ...argv] : argv, cwd: place.root, env,
            ...(typeof stdin === "string" ? { stdin } : {}), ...(stream ? { stdout_fd: stream.fd } : {}),
            signal: processSignal, purpose: "run" });
          if (plan?.mode === "write" && runAbort.signal.aborted) {
            throw vcsErrors.cancelled("VCS write was revoked while running", { key: "common.error.cancelled" });
          }
          return result;
        } finally {
          unwatch?.();
          this.activeAborts.delete(stopRun);
          await stream?.close();
        }
      };
      const result = effecting ? await this.effect(call, start) : await start();
      this.record(call, { program: plan.program, args: argv, mode: plan.mode, outcome: result.exit_code === 0 ? "succeeded" : "failed", exit_code: result.exit_code });
      return Object.freeze({ exit_code: result.exit_code, stdout: result.stdout, ...(result.stdout_utf8_invalid ? { stdout_utf8_invalid: true as const } : {}), stderr: result.stderr });
    } catch (error) {
      const mode = plan?.mode ?? call.mode;
      // A writing run stopped after it started (deadline, size, revocation, or cancelled call) may have changed the repository: its outcome is uncertain.
      if (
        started
        && plan?.mode === "write"
        && (
          (error instanceof ActionError && ["vcs.timeout", "vcs.cancelled", "vcs.output_too_large", "vcs.not_given"].includes(error.code))
          || call.signal?.aborted
        )
      ) {
        this.record(call, { program: record.program, args: record.args, mode, outcome: "unknown", refusal: error instanceof ActionError ? error.code : "vcs.cancelled" });
        throw vcsErrors.uncertain("VCS write was interrupted after dispatch", { key: "workbench.plugin-vcs.error.write-uncertain" });
      }
      const refusal = error instanceof ActionError ? error.code : "internal";
      this.record(call, { program: record.program, args: record.args, mode, outcome: refusal === "vcs.cancelled" || call.signal?.aborted ? "cancelled" : "refused", refusal });
      throw error;
    }
  }

  private async recheck(place: VcsPlace): Promise<void> {
    await sameRealDirectory(place.root);
    const again = await repositoryOf(place.root, { kind: place.kind, output: place.output });
    if (again.gitdir !== place.gitdir) throw vcsErrors.parent_repository("Repository directory changed before execution", { key: "workbench.plugin-vcs.error.repository-changed" });
  }

  /** Replaces what the plan names by the platform's own values, after checking them against the repository and the call. */
  private async substitute(call: VcsCall, plan: VcsPlan, place: VcsPlace, argv: string[], pinned: string | undefined, configuration: Array<readonly [string, string]>) {
    if (plan.subcommand === "worktree remove") {
      const removal = call.review?.remove_derived;
      if (!removal || removal.name !== plan.derived?.name || plan.argv.includes("--force") && !removal.discard_changes)
        throw vcsErrors.outside_review("Worktree removal or discard was not approved", { key: "workbench.plugin-vcs.error.removal-unapproved" });
    }
    if (plan.derived) {
      if (place.kind !== "workspace" || !place.output) throw vcsErrors.directory_denied("Worktree changes require a writable workspace", { key: "workbench.plugin-vcs.error.writable-folder" });
      if (plan.derived.allocated) {
        if (!call.allocated.has(plan.derived.name)) throw vcsErrors.directory_denied("Derived directory was not allocated in this review", { key: "common.error.forbidden" });
        argv[plan.derived.index] = path.join(derivedNamespace(place.output, this.options.install_id), plan.derived.name);
      } else argv[plan.derived.index] = await derivedDirectory(place.output, this.options.install_id, plan.derived.name);
    }
    for (const file of plan.scratchFiles ?? []) {
      const area = this.scratchOf(call, file.scratch_id);
      argv[file.index] = path.join(area.directory, file.name);
    }
    if (pinned !== undefined && plan.pushRemote?.name !== pinned) throw vcsErrors.remote_refused("Pinned remote does not match the push target", { key: "common.error.forbidden" });
    if (plan.pushRemote) {
      if (pinned !== undefined) {
        const { alias, configuration: pinning } = await this.pinnedRemote(call, place, pinned);
        configuration.push(...pinning);
        argv[plan.pushRemote.index] = alias;
      } else if (!(await this.remotes(call, place)).includes(plan.pushRemote.name)) throw vcsErrors.remote_refused("Push remote is not configured", { key: "workbench.plugin-vcs.error.remote-missing" });
    }
    if (plan.configWrite) {
      const { key, value } = plan.configWrite;
      if (place.kind !== "workspace" || !place.output) throw vcsErrors.config_refused("Config writes require a writable workspace", { key: "workbench.plugin-vcs.error.writable-folder" });
      if (key.endsWith(".remote") && !(await this.remotes(call, place)).includes(value)) throw vcsErrors.config_refused("Branch remote is not configured", { key: "workbench.plugin-vcs.error.remote-missing" });
      if (key.endsWith(".molisWorkOrigin") && !validOrigin(value, place.output)) throw vcsErrors.config_refused("Invalid branch origin record", { key: "common.error.forbidden" });
    }
  }

  // ── Scratch ──

  async scratch(call: VcsCall): Promise<PluginVcsScratch> {
    this.alive(call);
    const root = await this.tempRoot();
    const directory = await mkdtemp(path.join(root, "molis-vcs-"));
    const id = randomBytes(12).toString("hex");
    this.scratches.set(id, { id, directory, call });
    this.sweep();
    const executor = this;
    const area = () => this.scratchOf(call, id);
    return platformClient<PluginVcsScratch>({
      scratch_id: id,
      async write(name: string, text: string) {
        executor.alive(call);
        if (!validScratchName(name) || typeof text !== "string") throw vcsErrors.scratch_invalid("Invalid scratch file name or non-string content", { key: "common.error.invalid" });
        const handle = await open(path.join(area().directory, name), constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
        try { await handle.writeFile(text); } finally { await handle.close(); }
      },
      async read(name: string) {
        executor.alive(call);
        if (!validScratchName(name)) throw vcsErrors.scratch_invalid("Invalid scratch file name", { key: "common.error.invalid" });
        const handle = await open(path.join(area().directory, name), constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => { throw vcsErrors.scratch_invalid("Could not open the scratch file", { key: "common.error.invalid" }); });
        try {
          return await handle.readFile({ encoding: "utf8" });
        } catch (error) {
          // L5-11: Node must be able to represent the entire scratch file as one string.
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "ERR_FS_FILE_TOO_LARGE" || code === "ERR_STRING_TOO_LONG")
            throw vcsErrors.output_too_large("Scratch file exceeds the single string read limit", { key: "workbench.plugin-owner-files.error.too-large" });
          throw error;
        } finally { await handle.close(); }
      },
      async index(input: { readonly directory: PluginVcsDirectory; readonly from: "live" | "empty"; readonly name: string }): Promise<PluginVcsScratchIndex> {
        executor.alive(call);
        if (!plain(input) || !exactKeys(input, ["directory", "from", "name"]) || !validScratchName(input.name) || (input.from !== "live" && input.from !== "empty")) {
          throw vcsErrors.scratch_invalid("Invalid scratch index request", { key: "common.error.invalid" });
        }
        const place = await executor.place(call, input.directory, false);
        const target = path.join(area().directory, input.name);
        if (input.from === "live") {
          const bytes = await indexBytes(path.join(place.gitdir, "index"));
          if (bytes) await writeFile(target, bytes, { mode: 0o600, flag: "w" });
          else await executor.emptyIndex(call, place, target);
        } else await executor.emptyIndex(call, place, target);
        return Object.freeze({ scratch_id: id, name: input.name });
      },
    });
  }

  private async emptyIndex(call: VcsCall, place: VcsPlace, target: string) {
    const result = await this.probe(call, place, ["read-tree", "--empty"], { indexFile: target });
    if (result.exit_code !== 0) throw vcsErrors.not_a_repository("Failed to create an empty scratch index", { key: "common.error.unavailable" });
  }

  /** Removes the scratch areas of calls that ended; runs while any is held. */
  private sweep() {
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

  async dropScratches(call: VcsCall) {
    await Promise.all([...this.scratches.values()].filter(area => area.call === call).map(area => this.dropScratch(area.id)));
  }

  private async dropScratch(id: string) {
    const area = this.scratches.get(id);
    if (!area) return;
    this.scratches.delete(id);
    await rm(area.directory, { recursive: true, force: true }).catch(() => undefined);
  }

  async dispose() {
    this.disposed = true;
    for (const stop of [...this.activeAborts]) stop();
    this.activeAborts.clear();
    if (this.sweeper) {
      clearInterval(this.sweeper);
      this.sweeper = undefined;
    }
    await Promise.all([...this.scratches.keys()].map(id => this.dropScratch(id)));
  }

  // ── Files ──

  async readFile(call: VcsCall, input: unknown): Promise<PluginVcsFile> {
    this.alive(call);
    if (!plain(input) || !exactKeys(input, ["directory", "path", "max_bytes"])) throw vcsErrors.value_invalid("Invalid readFile request", { key: "common.error.invalid" });
    // L5-16 / L5-11: omitted max_bytes uses the 8 MiB VCS output budget; explicit max_bytes is clamped to the single-string UTF-8 ceiling.
    const requestedMax = input.max_bytes === undefined ? VCS_OUTPUT_LIMIT : input.max_bytes;
    if (typeof requestedMax !== "number" || !Number.isSafeInteger(requestedMax) || requestedMax < 1) throw vcsErrors.value_invalid("max_bytes must be a positive safe integer", { key: "common.error.invalid" });
    const maxBytes = Math.min(requestedMax, VCS_MAX_FILE_BYTES);
    const place = await this.place(call, input.directory, false);
    // A project directory is read through `projects.workspace.files.read`, which answers the same fingerprint.
    if (place.kind === "workspace") throw vcsErrors.directory_denied("Workspace files must go through projects.workspace.files.read", { key: "common.error.forbidden" });
    const file = input.path;
    if (typeof file !== "string" || !validRepoPath(file)) throw vcsErrors.path_invalid("Invalid repository-relative path", { key: "workbench.plugin-vcs.error.repository-path" });
    if (isCredentialPlaceFile(place, file)) {
      throw new ActionError("actions.forbidden", "Credential file cannot be read", {
        kind: "forbidden",
        text_key: "workbench.agent-host.error.folder-unauthorized",
        details: { floor: "C-03" },
      });
    }
    const permissions = this.options.home ? activePermissionService(this.options.home) : undefined;
    if (permissions && place.workspace_id && call.project_id) {
      const decision = permissions.check({
        scope: { kind: "partition", partitionId: call.project_id },
        subject: { kind: "plugin", pluginUuid: this.options.plugin_id },
        caller: { principal: { kind: "plugin", plugin_uuid: this.options.plugin_id }, project_id: call.project_id },
        capability: capability.dirRead(place.workspace_id),
        effect: "read",
        resourcePath: path.join(place.root, file),
      });
      if (decision.verdict === "deny" && decision.floorId === "C-03") {
        throw new ActionError("actions.forbidden", "Credential file cannot be read", {
          kind: "forbidden",
          text_key: "workbench.agent-host.error.folder-unauthorized",
          details: { floor: "C-03" },
        });
      }
    }
    await this.gate(call);
    return Object.freeze(await readPlaceFile(place.root, file, maxBytes));
  }

  async isCredentialFile(call: VcsCall, input: unknown): Promise<boolean> {
    this.alive(call);
    if (!plain(input) || !exactKeys(input, ["directory", "path"])) throw vcsErrors.value_invalid("Invalid isCredentialFile request", { key: "common.error.invalid" });
    if (!validRepoPath(input.path)) throw vcsErrors.path_invalid("Invalid repository-relative path", { key: "workbench.plugin-vcs.error.repository-path" });
    return isCredentialPlaceFile(await this.place(call, input.directory, false), input.path);
  }

  async indexState(call: VcsCall, input: unknown): Promise<{ readonly checksum: string | null; readonly locked: boolean }> {
    this.alive(call);
    if (!plain(input) || !exactKeys(input, ["directory"])) throw vcsErrors.value_invalid("Invalid indexState request", { key: "common.error.invalid" });
    const place = await this.place(call, input.directory, false);
    await this.gate(call);
    const bytes = await indexBytes(path.join(place.gitdir, "index"));
    return Object.freeze({ checksum: bytes === null ? null : vcsFingerprint(bytes), locked: await indexLocked(path.join(place.gitdir, "index")) });
  }

  /**
   * `publishIndex` (S-git-plugin-command-scope ⑨): the live index replaced by a scratch index that differs from it only in reviewed paths,
   * each new value a stage-0 regular file (100644, 100755) or gone, and only when the live index is still the reviewed one.
   */
  async publishIndex(call: VcsCall, input: unknown): Promise<void> {
    this.alive(call);
    if (!plain(input) || !exactKeys(input, ["directory", "scratch_index", "expected"]) || (input.expected !== null && typeof input.expected !== "string")) {
      throw vcsErrors.value_invalid("Invalid publishIndex request", { key: "common.error.invalid" });
    }
    const place = await this.place(call, input.directory, true);
    const scratchIndex = this.scratchIndexPath(call, input.scratch_index)!;
    const live = path.join(place.gitdir, "index");
    const liveBytes = await indexBytes(live);
    const expected = input.expected;
    if ((liveBytes === null ? null : vcsFingerprint(liveBytes)) !== expected) throw vcsErrors.index_changed("Index checksum changed after review", { key: "workbench.plugin-vcs.error.index-changed" });
    const next = await indexBytes(scratchIndex);
    if (!next) throw vcsErrors.scratch_invalid("Prepared scratch index is missing", { key: "common.error.invalid" });
    // The bytes that are published are the ones checked: a copy no run can name, so another run of this execution writing the scratch index
    // between the check and the replace cannot slip an unreviewed path in.
    const copy = await mkdtemp(path.join(tmpdir(), "molis-vcs-index-"));
    try {
      const checked = path.join(copy, "index");
      await writeFile(checked, next, { flag: "wx", mode: 0o600 });
      const [before, after] = await Promise.all([this.entries(call, place, live, liveBytes !== null), this.entries(call, place, checked, true)]);
      const reviewed = call.review?.reviewed ?? new Set<string>();
      for (const file of new Set([...before.keys(), ...after.keys()])) {
        const was = before.get(file) ?? [], now = after.get(file) ?? [];
        if (was.join("\n") === now.join("\n")) continue;
        if (!reviewed.has(file)) throw vcsErrors.outside_review("Prepared index changes an unreviewed path", { key: "workbench.plugin-vcs.error.unreviewed-file" }, { path: file.slice(0, 256) });
        if (now.length > 1 || (now.length === 1 && !/^(?:100644|100755) [0-9a-f]+ 0$/u.test(now[0]!))) throw vcsErrors.file_invalid("Reviewed index entry must be a regular file or a deletion", { key: "workbench.plugin-vcs.error.regular-file-only" });
      }
    } finally { await rm(copy, { recursive: true, force: true }); }
    await this.effect(call, () => replaceIndex(live, next, expected, async () => {
      await this.gate(call);
      await this.recheck(place);
    }));
  }

  private async entries(call: VcsCall, place: VcsPlace, indexFile: string, exists: boolean): Promise<Map<string, string[]>> {
    const map = new Map<string, string[]>();
    if (!exists) return map;
    const result = await this.probe(call, place, ["ls-files", "--stage", "-z"], { indexFile });
    if (result.exit_code !== 0) throw vcsErrors.file_invalid("Failed to read index entries", { key: "workbench.plugin-vcs.error.index-unreadable" });
    for (const record of result.stdout.split("\0").filter(Boolean)) {
      const tab = record.indexOf("\t");
      const file = record.slice(tab + 1);
      map.set(file, [...(map.get(file) ?? []), record.slice(0, tab)].sort());
    }
    return map;
  }

  /**
   * `writeReviewedFiles` (S-git-plugin-command-scope ⑨, S-11): only the read-write directory of the review, only the document's files, each with
   * exactly the reviewed text and mode; the path rules and fingerprints are checked for every file before the first one is written.
   */
  async writeReviewedFiles(call: VcsCall, input: unknown): Promise<void> {
    this.alive(call);
    if (!plain(input) || !exactKeys(input, ["directory", "files"]) || !Array.isArray(input.files) || !input.files.length || input.files.length > 2048) {
      throw vcsErrors.value_invalid("Invalid writeReviewedFiles request", { key: "common.error.invalid" });
    }
    const place = await this.place(call, input.directory, true);
    if (place.kind !== "workspace" || !place.output) throw vcsErrors.directory_denied("Reviewed writes require the approved writable workspace", { key: "workbench.plugin-vcs.error.review-folder" });
    const document = call.review?.document;
    const reviewedFiles = document?.shape === "file-changes" ? document.files : [];
    const seen = new Set<string>();
    const files = (input.files as unknown[]).map(item => {
      if (!plain(item) || !exactKeys(item, ["path", "before_fingerprint", "after_text", "after_mode"])) throw vcsErrors.value_invalid("Invalid reviewed file fields", { key: "common.error.invalid" });
      const { path: name, before_fingerprint: before, after_text: text, after_mode: mode } = item;
      if (!validRepoPath(name) || seen.has(name)) throw vcsErrors.path_invalid("Invalid or duplicate reviewed file path", { key: "common.error.invalid" });
      seen.add(name);
      const reviewed = reviewedFiles.find(entry => entry.path === name);
      if (!reviewed) throw vcsErrors.outside_review("File path was not approved in this review", { key: "workbench.plugin-vcs.error.unreviewed-file" });
      if (before !== null && (typeof before !== "string" || !/^[0-9a-f]{64}$/u.test(before))) throw vcsErrors.value_invalid("Invalid before_fingerprint", { key: "common.error.invalid" });
      if (text !== null && typeof text !== "string") throw vcsErrors.value_invalid("after_text must be a string or null", { key: "common.error.invalid" });
      const afterMode = mode === "100644" || mode === "100755" ? mode : mode === null ? null : undefined;
      if (afterMode === undefined || (text === null ? afterMode !== null || before === null : afterMode === null)) throw vcsErrors.value_invalid("Invalid after_mode for the reviewed file change", { key: "common.error.invalid" });
      // Exactly what the person saw: the same text (by fingerprint) and the same mode.
      const same = reviewed.after_text === null ? text === null : text !== null && vcsFingerprint(reviewed.after_text) === vcsFingerprint(text);
      if (!same || reviewed.after_mode !== afterMode) throw vcsErrors.outside_review("File content or mode differs from the approved review", { key: "workbench.plugin-vcs.error.review-mismatch" });
      const file: PluginVcsReviewedFile = { path: name, before_fingerprint: before, after_text: text, after_mode: afterMode };
      return file;
    });
    await this.effect(call, () => writeFiles(place.root, files, async () => {
      await this.gate(call);
      await this.recheck(place);
    }));
  }

  async allocate(call: VcsCall, input: unknown): Promise<PluginVcsDirectory> {
    this.alive(call);
    if (!plain(input) || !exactKeys(input, ["workspace_id", "name"]) || typeof input.name !== "string" || !DERIVED_NAME.test(input.name)) throw vcsErrors.value_invalid("Invalid workspace or derived directory name for allocation", { key: "common.error.invalid" });
    const place = await this.place(call, { workspace_id: input.workspace_id }, true);
    if (place.kind !== "workspace" || !place.output) throw vcsErrors.directory_denied("Derived directories require a writable workspace", { key: "workbench.plugin-vcs.error.writable-folder" });
    await this.gate(call);
    const name = input.name, output = place.output;
    await this.effect(call, () => allocateDerived(output, this.options.install_id, name, () => this.alive(call)));
    call.allocated.add(name);
    return Object.freeze({ workspace_id: place.workspace_id!, derived: name });
  }
}

/** A place as the checks see it: its real path, its repository and the form it was named by. */
const placeKey = (place: VcsPlace) => [place.kind, place.root, place.gitdir, place.workspace_id ?? "", place.derived ?? ""].join("\0");

/**
 * The configuration files Git reads for this place, or would read once they exist: the repository's own (shared and per work tree), and
 * this machine's global and system files where this Git says they are. `<gitdir>/commondir` is watched too: Git honors it in a main
 * repository's `.git` as well, and one that appears moves where the shared configuration is read from (then the listing names a file
 * outside these, and the place is not reused).
 */
function configFiles(place: VcsPlace, locations: ConfigLocations): string[] {
  const common = path.basename(path.dirname(place.gitdir)) === "worktrees" ? path.dirname(path.dirname(place.gitdir)) : place.gitdir;
  return [...new Set([path.join(common, "config"), path.join(common, "config.worktree"), path.join(place.gitdir, "config.worktree"),
    path.join(place.gitdir, "commondir"), ...locations.global, ...locations.system])];
}

/**
 * From `git config --null --list --show-origin`: the filter drivers configured, whether any file includes another, and every file read. Only
 * keys and origins are looked at; a value (a URL with a token, a helper's arguments) is never kept, logged or put in an error (C-02).
 */
function configFacts(listing: string, root: string): { drivers: string[]; includes: boolean; files: string[] } {
  const tokens = listing.split("\0"), drivers = new Set<string>(), files = new Set<string>();
  let includes = false;
  for (let index = 0; index + 1 < tokens.length; index += 2) {
    const origin = tokens[index]!, entry = tokens[index + 1]!, newline = entry.indexOf("\n");
    const key = newline < 0 ? entry : entry.slice(0, newline);
    if (origin.startsWith("file:")) files.add(path.resolve(root, origin.slice("file:".length)));
    const driver = /^(filter\..+)\.(?:clean|smudge|process|required)$/iu.exec(key)?.[1];
    if (driver) drivers.add(driver);
    if (/^include(?:if\..*)?\.path$/iu.test(key)) includes = true;
  }
  return { drivers: [...drivers], includes, files: [...files] };
}

/** Each file as the path itself (`lstat`: a link) and as what it leads to (`stat`: the target), absent ones included. */
async function fingerprintOf(files: readonly string[]): Promise<string[]> {
  const of = async (read: () => Promise<BigIntStats>) => {
    try {
      const found = await read();
      return `${found.dev}:${found.ino}:${found.mode}:${found.size}:${found.mtimeNs}:${found.ctimeNs}`;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return code === "ENOENT" || code === "ENOTDIR" ? "absent" : `unreadable:${code ?? "unknown"}`;
    }
  };
  return Promise.all(files.map(async file => `${await of(() => lstat(file, { bigint: true }))}|${await of(() => stat(file, { bigint: true }))}`));
}

function sourceRunOf(value: unknown): PluginVcsSourceRun {
  const token = (item: unknown) => typeof item === "string" && /^[A-Za-z0-9_.:-]{1,200}$/u.test(item);
  if (!plain(value) || !exactKeys(value, ["session_id", "run_id", "subagent_id"]) || !token(value.session_id) || !token(value.run_id)
    || (value.subagent_id !== undefined && !token(value.subagent_id))) throw vcsErrors.directory_denied("Invalid source run reference", { key: "common.error.forbidden" });
  return Object.freeze({ session_id: value.session_id as string, run_id: value.run_id as string, ...(value.subagent_id === undefined ? {} : { subagent_id: value.subagent_id as string }) });
}

/** The presets the plugin may name; it never writes configuration itself. */
function presetsOf(value: unknown): { hooks: boolean; filters: boolean; pinned: string | undefined } {
  const chosen = { hooks: false, filters: false, pinned: undefined as string | undefined };
  if (value === undefined) return chosen;
  if (!Array.isArray(value) || value.length > 3) throw vcsErrors.value_invalid("Invalid VCS preset list", { key: "common.error.invalid" });
  for (const preset of value as unknown[]) {
    if (preset === "no-hooks") chosen.hooks = true;
    else if (preset === "no-content-filters") chosen.filters = true;
    else if (plain(preset) && exactKeys(preset, ["pinned_push_remote"]) && typeof preset.pinned_push_remote === "string" && validRemoteName(preset.pinned_push_remote) && chosen.pinned === undefined) {
      chosen.pinned = preset.pinned_push_remote;
    } else throw vcsErrors.value_invalid("Unsupported VCS preset", { key: "common.error.invalid" });
  }
  return chosen;
}

/** `branch.<b>.molisWorkOrigin`: exactly `{version:1, owner:<the read-write folder's real path>, base:<object id>}`. */
function validOrigin(value: string, output: string): boolean {
  try {
    const origin: unknown = JSON.parse(value);
    return plain(origin) && Object.keys(origin).length === 3 && origin.version === 1 && origin.owner === output
      && typeof origin.base === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(origin.base);
  } catch { return false; }
}

// ── Clients ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** How a read client finds the call it is bound to; `pluginVcsFor` reads it from the Runtime, tests hand their own. */
export interface VcsReadCall {
  readonly signal?: AbortSignal;
  readonly project_id: string | null;
  readonly origin: ActionCallContext | ObservationBackgroundOrigin;
  /** The plugin that called the running action, as the Host issued its caller; absent when no plugin did. */
  readonly calling?: VcsCallingPlugin | null;
  /** Synchronous: the call is not cancelled or revoked. Throws otherwise. */
  check(): void;
  beforeEffect(): Promise<void>;
  open(): boolean;
}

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
  });
}

/** What the reviews service gives `createVcsWriteClient` for one execution of one approved review. */
export interface VcsWriteClientInput {
  /** The executor of the installation that asked for the review (`pluginVcsInstall(activation)`). */
  readonly install: VcsInstall;
  /** The execution's signal: aborted when the execution is cancelled or the person's approval is withdrawn. */
  readonly signal: AbortSignal;
  /** The execution's own fence, awaited before every process start and every write. */
  readonly beforeEffect: () => Promise<void>;
  readonly review: VcsReviewBinding;
  /** A synchronous check of the execution itself (still current, not settled), run beside the platform's own before each step. */
  readonly check?: () => void;
  /** Whose work the `vcs.run` records belong to; the installation in the background when not given. */
  readonly origin?: ActionCallContext | ObservationBackgroundOrigin;
  /** The plugin that called the action the review was asked from, as the Host issued its caller: whose finished run a `{source_run}` may name. */
  readonly calling?: VcsCallingPlugin | null;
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
      input.check?.();
    },
    beforeEffect: () => input.beforeEffect(),
    open: () => !closed && !input.signal.aborted,
    review: Object.freeze({ ...review, ...(review.remove_derived ? { remove_derived: Object.freeze({ ...review.remove_derived }) } : {}), reviewed }),
    allocated: new Set<string>(),
  });
  return Object.freeze({
    available: (program: PluginVcsProgram) => executor.available(program),
    run: (run: PluginVcsRunInput) => executor.run(call, run),
    scratch: () => executor.scratch(call),
    readFile: (read: Parameters<PluginVcsClient["readFile"]>[0]) => executor.readFile(call, read),
    isCredentialFile: (file: Parameters<PluginVcsClient["isCredentialFile"]>[0]) => executor.isCredentialFile(call, file),
    indexState: (state: { readonly directory: PluginVcsDirectory }) => executor.indexState(call, state),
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

/** The executor of a running installation, for the reviews service to bind a write client to (`createVcsWriteClient`); none without `vcs:run`. */
export function pluginVcsInstall(activation: PluginStartContext): VcsInstall | undefined {
  return activations.get(activation);
}

/** The project's directories through the directory library this Home's catalog keeps. */
export function catalogVcsDirectories(home: string, pluginUuid?: string): VcsDirectoryPort {
  return {
    async workspace(projectId, workspaceId, mode) {
      const catalog = pluginCatalogFor(home);
      if (!catalog) throw vcsErrors.unavailable("Project directory catalog is unavailable", { key: "common.error.unavailable" });
      return catalog({ homeDirectory: home }, projects => {
        const folder = projects.projectDirectories(projectId).directories.find(item => item.workspace_id === workspaceId);
        if (!folder || !folder.realpath_verified || folder.state !== "ok") throw vcsErrors.directory_denied("Workspace is missing or unverified", { key: "workbench.plugin-reviews.error.folder-missing" });
        const permissions = activePermissionService(home);
        if (permissions && pluginUuid) {
          const explicitMode = permissions.directoryAccess(projectId, workspaceId);
          const checkCap = mode === "write" && explicitMode !== undefined ? capability.dirWrite(workspaceId) : capability.dirRead(workspaceId);
          const decision = permissions.check({
            scope: { kind: "partition", partitionId: projectId },
            subject: { kind: "plugin", pluginUuid },
            caller: { principal: { kind: "plugin", plugin_uuid: pluginUuid }, project_id: projectId },
            capability: checkCap,
            effect: mode === "write" && explicitMode !== undefined ? "local_write" : "read",
            resourcePath: folder.canonical_path,
          });
          if (decision.verdict === "deny" && decision.floorId === "C-03") throw vcsErrors.directory_denied("Workspace failed the C-03 path check", { key: "workbench.agent-host.error.folder-unauthorized" });
        }
        const writable = folder.access === "read_write";
        // Writing only in a read-write folder (S-directory-read-only): a read-only one is refused with the library's own code.
        if (mode === "write" && !writable) projects.prepareWorkspaceDirectory(projectId, workspaceId, "write");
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
  // `vcs:run` alone lets the plugin drive actions that run git or gh, and gives it no service of its own; the programs it runs itself are
  // its `vcs` declaration, which needs `vcs:run` (batch 113 #2627, coordinator ruling 12-05, not the user's words).
  if (manifest.vcs === undefined) return undefined;
  if (!holds) throw pluginErrors.declaration_invalid(`Plugin ${manifest.plugin_uuid} declared vcs without ${PLUGIN_VCS_PERMISSION}`, { key: "common.error.invalid" });
  const assertInstall = () => {
    try {
      options.assertActive();
      context.requireGrant(PLUGIN_VCS_PERMISSION);
      // The lasting allow the person's install or enable recorded, asked at each run: taken back, the next run is refused (user decision 130).
      whileStoredServiceAllowed(options.storedAllows, manifest.plugin_uuid, options.project_id, PLUGIN_VCS_PERMISSION, "exec", () => {})();
    }
    catch (error) { throw error instanceof ActionError && error.code.startsWith("vcs.") ? error : vcsErrors.not_given("Plugin stopped or lost vcs:run", { key: "workbench.plugins.error.access-lost" }); }
  };
  const sourceRuns = options.sourceRuns;
  const install = createVcsInstall({
    plugin_id: manifest.plugin_uuid, install_id: context.install_id, project_id: options.project_id, programs: manifest.vcs.programs, assertInstall,
    home: options.home,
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
  return { client, install, async dispose() {
    activations.delete(context);
    await install.dispose();
  } };
}
