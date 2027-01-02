import { constants as bufferConstants, isUtf8 } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { lstat, realpath, stat } from "node:fs/promises";
import { devNull } from "node:os";
import path from "node:path";
import { ActionError, type ActionCallContext, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { inheritableEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import { repositoryKey } from "@molis-ai/molis-work-contracts/platform/repository-key";
import type { PluginReviewCommitAs, PluginReviewDocument } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { PluginVcsIdentity, PluginVcsProgram, PluginVcsSigningKeys, PluginVcsSourceRun } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { ObservationBackgroundOrigin, ObservationRecorder } from "@molis-ai/molis-work-contracts/services/observation";
import { ProgramStopped, runProgram } from "@molis-ai/molis-work-host-base";
import { LOCAL_SEARCH_PATH_SYNTAX } from "@molis-ai/molis-work-service-runtime-host";
import { DERIVED_NAME, VCS_GIT_PREFIX, type VcsMode, vcsErrors } from "./plugin-vcs-arguments.js";
import { derivedDirectory, repositoryOf, sameRealDirectory, type VcsPlace } from "./plugin-vcs-files.js";

// L5-16: bound the child-process output buffered in memory.
export const VCS_OUTPUT_LIMIT = 8 * 1024 * 1024;
// L5-11: upper UTF-8 byte ceiling matching one V8 string for explicit full-file reads (e.g. 3-way conflict merges).
export const VCS_MAX_FILE_BYTES = bufferConstants.MAX_STRING_LENGTH * 3;
/** The first git that reads `--end-of-options` in every subcommand of the allow-list (`rev-parse` learned it in 2.31). */
export const VCS_GIT_MINIMUM = Object.freeze([2, 31] as const);

// ── Ports ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface VcsProcessRequest {
  /** What a plugin asked for, or `ssh-add`, which only the platform runs, to list the agent's public keys. */
  readonly program: PluginVcsProgram | "ssh-add";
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

/** The review a write client is bound to: its project directory, and the paths its approved document names. */
export interface VcsReviewBinding {
  readonly remove_derived?: { readonly name: string; readonly discard_changes: boolean };
  readonly commit_as?: PluginReviewCommitAs;
  /** Approved by the person's press, no card read: only staging, committing and taking a commit back (`assertPressAllows`). */
  readonly local_press?: true;
  /** The one repository the review pushes to. */
  readonly pushes_to?: { readonly remote: string; readonly repository: string };
  readonly workspace_id: string;
  /** Paths the approved review names, beside the document's own files: the only ones `--index-info`, `publishIndex` and `writeReviewedFiles` touch. */
  readonly paths: readonly string[];
  readonly document: PluginReviewDocument;
}

/** One installation's executor: the ports it was given and the scratch areas its calls hold. Handed to `createVcsWriteClient`. */
export interface VcsInstall {
  readonly plugin_id: string;
  readonly install_id: string;
  readonly project_id: string | null;
  /** Removes every scratch area left and refuses every later call. */
  dispose(): Promise<void>;
}

/** How a read client finds the call it is bound to; `pluginVcsFor` reads it from the Runtime, tests hand their own. */
export interface VcsReadCall {
  readonly signal?: AbortSignal;
  readonly project_id: string | null;
  readonly origin: ActionCallContext | ObservationBackgroundOrigin;
  /** The plugin that called the running action, as the Host issued its caller; absent when no plugin did. */
  readonly calling?: VcsCallingPlugin | null;
  /** The person is checking an operation of this installation whose outcome is unknown (`whileCheckingOutcome`): only then may a read ask a remote. */
  readonly reconciling?: boolean;
  /** Synchronous: the call is not cancelled or revoked. Throws otherwise. */
  check(): void;
  beforeEffect(): Promise<void>;
  open(): boolean;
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

// ── Shared internal state & helpers ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface VcsCall {
  readonly mode: VcsMode;
  readonly signal: AbortSignal | undefined;
  readonly project_id: string | null;
  readonly origin: ActionCallContext | ObservationBackgroundOrigin;
  /** Whose finished run a `{source_run}` may name: the plugin that called the action (design §2(b) B3), null when no plugin did. */
  readonly calling: VcsCallingPlugin | null;
  readonly reconciling?: boolean;
  /** Synchronous: the installation runs and holds `vcs:run`, the call is open, not cancelled, not revoked. */
  check(): void;
  beforeEffect(): Promise<void>;
  open(): boolean;
  readonly review?: VcsReviewBinding & { readonly reviewed: ReadonlySet<string> };
  readonly allocated: Set<string>;
}

export interface ScratchArea { readonly id: string; readonly directory: string; readonly call: VcsCall }

export type ConfigPair = readonly [string, string];

/**
 * What the two S-53 checks of a place found in one call (`vetPlace`): the real top level is the place itself, and the overrides that
 * turn every configured content filter off. Reused by the later runs of the same call in the same place only while `fingerprint` (every
 * configuration file Git read, and those it would read once they exist: each path's link and its target) and the call's write generation
 * are unchanged, both checked again right before each process starts.
 */
export interface Vetting {
  readonly filters: readonly ConfigPair[];
  /** Null: never reused (the configuration includes other files, a file changed while it was read, or only the top level was checked). */
  readonly fingerprint: string | null;
  readonly watched: readonly string[];
  readonly generation: number;
}

/** One call's vettings by place, and its write generation: raised around every write of the call that may change configuration or work tree. */
export interface CallVetting { generation: number; readonly places: Map<string, Promise<Vetting>> }

/**
 * Where this machine's Git reads system and global configuration, asked once per executor (`git var`, Git 2.42 and later). `known: false`
 * when either question failed (an older Git): then no place's checks are reused, since a file Git would read could appear unseen.
 * Answered but empty is known: that Git reads no such file.
 */
export interface ConfigLocations { readonly known: boolean; readonly system: readonly string[]; readonly global: readonly string[] }

export interface VcsRunFact {
  readonly program: unknown;
  readonly args: unknown;
  readonly mode: VcsMode;
  readonly outcome: "succeeded" | "failed" | "refused" | "cancelled" | "unknown";
  readonly exit_code?: number;
  readonly refusal?: string;
}

/** Executor runtime core shared with place vetting and operation helpers. */
export interface VcsRuntimeCore {
  readonly options: VcsInstallOptions;
  readonly process: VcsProcessPort;
  readonly programs: ReadonlySet<PluginVcsProgram>;
  readonly scratches: Map<string, ScratchArea>;
  readonly vettings: WeakMap<VcsCall, CallVetting>;
  readonly activeAborts: Set<() => void>;
  locations: Promise<ConfigLocations> | undefined;
  alive(call: VcsCall): void;
  gate(call: VcsCall): Promise<void>;
  record(call: VcsCall, fact: VcsRunFact): void;
  available(program: PluginVcsProgram): Promise<boolean>;
  environment(): NodeJS.ProcessEnv;
  tempRoot(): Promise<string>;
  scratchOf(call: VcsCall, scratchId: unknown): ScratchArea;
  scratchIndexPath(call: VcsCall, index: unknown): string | undefined;
  sweep(): void;
}

export const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

export const exactKeys = (value: Record<string, unknown>, allowed: readonly string[]): boolean =>
  Object.keys(value).every(key => allowed.includes(key));

// ── Process and environment ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** One run of `git` (`runProgram`: no shell, a group of its own), its stops said in this service's words. */
export const spawnVcsProcess: VcsProcessPort = async request => {
  const limit = request.output_limit ?? VCS_OUTPUT_LIMIT;
  try {
    const { exit_code, stdout, stderr } = await runProgram({ ...request, output_limit: limit });
    return { exit_code, stdout: stdout.toString("utf8"), ...(!isUtf8(stdout) ? { stdout_utf8_invalid: true as const } : {}), stderr: stderr.toString("utf8") };
  } catch (error) {
    if (error instanceof ProgramStopped) {
      if (error.reason === "timeout") throw vcsErrors.timeout("VCS process stopped at its deadline", { key: "workbench.plugin-vcs.error.timeout" });
      if (error.reason === "cancelled") throw vcsErrors.cancelled("VCS process stopped on cancellation", { key: "common.error.cancelled" });
      throw vcsErrors.output_too_large("VCS process exceeded the output buffer limit", { key: "workbench.plugin-vcs.error.output-too-large", args: { limit } }, { max_bytes: limit });
    }
    if (errorCode(error) === "ENOENT") throw vcsErrors.unavailable("VCS executable was not found", { key: "workbench.plugin-vcs.error.program-unavailable", args: { program: request.program } });
    throw error;
  }
};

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

/** The first git that takes a key of the agent by its public half (`key::`); signing with a key file came one version earlier. */
const GIT_SSH_SIGNING = [2, 35] as const;
/** A plain public key as an agent lists it, without its comment. Certificates are not offered: GitHub does not verify them. */
const SSH_PUBLIC_KEY = /^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/]{40,16000}={0,2}$/u;
export const validSshPublicKey = (value: unknown): value is string => typeof value === "string" && SSH_PUBLIC_KEY.test(value);

/** What the person's ssh-agent holds, asked through `ssh-add -L`. The platform reads no key file, and the agent never gives a private key. */
export async function agentSigningKeys(core: VcsRuntimeCore): Promise<PluginVcsSigningKeys> {
  const cwd = await core.tempRoot(), env = vcsEnvironment(core.environment(), { ceiling: cwd, configuration: [] });
  const ask = async (program: "git" | "ssh-add", argv: readonly string[]) => {
    try { return await core.process({ program, argv, cwd, env, purpose: "probe" }); }
    catch (error) { if (error instanceof ActionError && error.code === "vcs.unavailable") return null; throw error; }
  };
  const version = /git version (\d+)\.(\d+)/u.exec((await ask("git", ["--version"]))?.stdout ?? ""), [major, minor] = [Number(version?.[1] ?? 0), Number(version?.[2] ?? 0)];
  if (major < GIT_SSH_SIGNING[0] || major === GIT_SSH_SIGNING[0] && minor < GIT_SSH_SIGNING[1]) return { keys: [], missing: "git-too-old" };
  // 0: keys; 1: an agent with none; 2: no agent.
  const listed = await ask("ssh-add", ["-L"]);
  if (!listed || listed.exit_code !== 0 && listed.exit_code !== 1) return { keys: [], missing: "no-agent" };
  return { keys: listed.exit_code !== 0 ? [] : listed.stdout.split("\n").flatMap(line => {
    const [type, blob, ...name] = line.trim().split(" "), public_key = `${type} ${blob}`;
    return validSshPublicKey(public_key) ? [{ public_key, name: name.join(" "), fingerprint: `SHA256:${createHash("sha256").update(Buffer.from(blob!, "base64")).digest("base64").replace(/=+$/u, "")}` }] : [];
  }) };
}

/** Git makes up a name and address from the computer when none is configured; with this it says so and stops instead. */
export const NO_INVENTED_IDENTITY: ReadonlyArray<readonly [string, string]> = [["user.useConfigOnly", "true"]];
/** `author.*` and `committer.*` go before `user.*`, so all three are named. */
export const identityConfiguration = ({ name, email }: PluginVcsIdentity): Array<readonly [string, string]> =>
  ["user", "author", "committer"].flatMap(who => [[`${who}.name`, name], [`${who}.email`, email]] as const);

/** Characters that are not seen and can make a line read as another. The two joiners stay: names are written with them. */
const UNSEEN = /(?![\u200c\u200d])[\p{Cc}\p{Cf}]/u;
export const plainIdentity = (value: unknown): value is PluginVcsIdentity => plain(value) && Object.keys(value).length === 2 && typeof value.name === "string" && typeof value.email === "string" && !UNSEEN.test(value.name + value.email);
/** What Git itself would write, so nothing here repeats its rules for the characters it drops. */
export async function commitIdentity(core: VcsRuntimeCore, call: VcsCall, input: unknown): Promise<{ readonly author: PluginVcsIdentity; readonly committer: PluginVcsIdentity } | null> {
  const identity = plain(input) ? input.identity : undefined;
  if (!plain(input) || !exactKeys(input, ["directory", "identity"]) || identity !== undefined && !plainIdentity(identity)) throw vcsErrors.value_invalid("Invalid commit identity request", { key: "common.error.invalid" });
  const place = await resolveVcsPlace(core, call, input.directory, false);
  const ask = async (who: "AUTHOR" | "COMMITTER"): Promise<PluginVcsIdentity | null> => {
    const said = await probeGit(core, call, place, ["var", `GIT_${who}_IDENT`], { configuration: [...NO_INVENTED_IDENTITY, ...(identity ? identityConfiguration(identity) : [])] });
    const [, name, email] = /^(.*) <(.*)> \d+ [+-]\d{4}$/u.exec(said.stdout.trim()) ?? [];
    return said.exit_code === 0 && name && email ? { name, email } : null;
  };
  const [author, committer] = await Promise.all([ask("AUTHOR"), ask("COMMITTER")]);
  return author && committer ? { author, committer } : null;
}

export const NO_HOOKS: ReadonlyArray<readonly [string, string]> = [["core.hooksPath", "/dev/null"]];
export const NO_SIGNATURES: ReadonlyArray<readonly [string, string]> = [["gpg.program", "false"], ["gpg.ssh.program", "false"], ["gpg.x509.program", "false"]];

// ── Places and probes ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

export async function probeVcsVersion(core: VcsRuntimeCore, program: PluginVcsProgram): Promise<boolean> {
  try {
    const cwd = await core.tempRoot();
    const result = await core.process({
      program, argv: ["--version"], cwd,
      env: vcsEnvironment(core.environment(), { ceiling: cwd, configuration: [] }),
      purpose: "probe",
    });
    if (result.exit_code !== 0) return false;
    const match = /git version (\d+)\.(\d+)/u.exec(result.stdout);
    if (!match) return false;
    const [major, minor] = [Number(match[1]), Number(match[2])];
    return major > VCS_GIT_MINIMUM[0] || (major === VCS_GIT_MINIMUM[0] && minor >= VCS_GIT_MINIMUM[1]);
  } catch { return false; }
}

function sourceRunOf(value: unknown): PluginVcsSourceRun {
  const token = (item: unknown) => typeof item === "string" && /^[A-Za-z0-9_.:-]{1,200}$/u.test(item);
  if (!plain(value) || !exactKeys(value, ["session_id", "run_id"]) || !token(value.session_id) || !token(value.run_id)) throw vcsErrors.directory_denied("Invalid source run reference", { key: "common.error.forbidden" });
  return Object.freeze({ session_id: value.session_id as string, run_id: value.run_id as string });
}

/** Resolves a directory form to a place, from the library and the files, every time it is used (design §2(a)「目录与父仓库」). */
export async function resolveVcsPlace(core: VcsRuntimeCore, call: VcsCall, directory: unknown, writing: boolean): Promise<VcsPlace> {
  if (!plain(directory)) throw vcsErrors.directory_denied("Invalid VCS directory descriptor", { key: "common.error.forbidden" });
  if ("source_run" in directory) {
    if (!exactKeys(directory, ["source_run"])) throw vcsErrors.directory_denied("Source run cannot be combined with other directory fields", { key: "common.error.forbidden" });
    if (writing) throw vcsErrors.directory_denied("Source run directory is read-only", { key: "workbench.plugin-vcs.error.source-read-only" });
    const run = sourceRunOf(directory.source_run);
    const port = core.options.sourceRuns;
    if (!port) throw vcsErrors.unavailable("Source run resolver is unavailable", { key: "common.error.unavailable" });
    // The run's session must be the calling plugin's (plugin and installation, from the call), never the executor's own installation.
    if (!call.calling) throw vcsErrors.source_foreign("Reading a source run requires its owning plugin as caller", { key: "workbench.plugin-reviews.error.other-plugin" }, { reason: "installation" });
    const { directory: frozen } = await port.resolveSourceRun({ plugin_id: call.calling.plugin_id, install_id: call.calling.install_id, project_id: call.project_id }, run);
    core.alive(call);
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
  const folder = await core.options.directories.workspace(call.project_id, workspaceId, writing ? "write" : "read");
  core.alive(call);
  const root = await sameRealDirectory(folder.path);
  if (derived === undefined) {
    const { gitdir } = await repositoryOf(root, { kind: "workspace", output: root });
    return { kind: "workspace", root, gitdir, output: folder.writable ? root : null, workspace_id: workspaceId, derived: null };
  }
  if (!folder.writable) throw vcsErrors.directory_denied("Derived directories require a writable workspace", { key: "workbench.plugin-vcs.error.writable-folder" });
  const place = await derivedDirectory(root, core.options.install_id, derived);
  const { gitdir } = await repositoryOf(place, { kind: "derived", output: root });
  return { kind: "derived", root: place, gitdir, output: root, workspace_id: workspaceId, derived };
}

export async function recheckVcsPlace(place: VcsPlace): Promise<void> {
  await sameRealDirectory(place.root);
  const again = await repositoryOf(place.root, { kind: place.kind, output: place.output });
  if (again.gitdir !== place.gitdir) throw vcsErrors.parent_repository("Repository directory changed before execution", { key: "workbench.plugin-vcs.error.repository-changed" });
}

/** The platform's own read in a place: hooks off, no signatures, the same environment and prefix as a run. */
export async function probeGit(
  core: VcsRuntimeCore,
  call: VcsCall,
  place: Pick<VcsPlace, "root">,
  args: readonly string[],
  options: { indexFile?: string; configuration?: ReadonlyArray<readonly [string, string]> } = {},
): Promise<VcsProcessResult> {
  core.alive(call);
  return core.process({
    program: GIT, argv: [...VCS_GIT_PREFIX, ...args], cwd: place.root,
    env: vcsEnvironment(core.environment(), { ceiling: path.dirname(place.root), configuration: [...NO_HOOKS, ...NO_SIGNATURES, ...(options.configuration ?? [])], ...(options.indexFile ? { indexFile: options.indexFile } : {}) }),
    ...(call.signal ? { signal: call.signal } : {}), purpose: "probe",
  });
}

/** The real top level is the place itself: a repository found above it, or one whose configuration moves the work tree, is refused. */
async function checkTopLevel(core: VcsRuntimeCore, call: VcsCall, place: VcsPlace): Promise<void> {
  const result = await probeGit(core, call, place, ["rev-parse", "--show-toplevel"]);
  if (result.exit_code !== 0) throw vcsErrors.not_a_repository("Git could not resolve the repository root", { key: "workbench.plugin-vcs.error.not-repository" });
  const top = await realpath(result.stdout.replace(/\n$/u, "")).catch(() => null);
  if (top !== place.root) throw vcsErrors.parent_repository("Repository root differs from the authorized folder", { key: "workbench.plugin-vcs.error.repository-root" });
}

// ── The S-53 checks of a place, once per call ───────────────────────────────────────────────────────────────────────────────────────

/** A place as the checks see it: its real path, its repository and the form it was named by. */
const placeKey = (place: VcsPlace): string => [place.kind, place.root, place.gitdir, place.workspace_id ?? "", place.derived ?? ""].join("\0");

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
      const code = errorCode(error);
      return code === "ENOENT" || code === "ENOTDIR" ? "absent" : `unreadable:${code ?? "unknown"}`;
    }
  };
  return Promise.all(files.map(async file => `${await of(() => lstat(file, { bigint: true }))}|${await of(() => stat(file, { bigint: true }))}`));
}

function callVetting(core: VcsRuntimeCore, call: VcsCall): CallVetting {
  let state = core.vettings.get(call);
  if (!state) {
    state = { generation: 0, places: new Map() };
    core.vettings.set(call, state);
  }
  return state;
}

async function askVendorConfigFiles(core: VcsRuntimeCore, environment: NodeJS.ProcessEnv, cwd: string): Promise<string[] | null> {
  const env = vcsEnvironment(environment, { ceiling: cwd, configuration: [] });
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (upper === "GIT_CONFIG_GLOBAL" || upper === "GIT_CONFIG_SYSTEM") delete env[key];
  }
  env.GIT_CONFIG_GLOBAL = devNull;
  env.GIT_CONFIG_SYSTEM = devNull;
  try {
    const result = await core.process({
      program: GIT, argv: ["config", "--null", "--list", "--show-origin", "--show-scope"], cwd, env,
      purpose: "probe",
    });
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

async function askConfigLocations(core: VcsRuntimeCore): Promise<ConfigLocations & { readonly asked: boolean }> {
  const environment = core.environment(), cwd = await core.tempRoot();
  let asked = true;
  /** The files Git names; null when it did not answer (an older Git has no such variable, or the question could not be asked). */
  const ask = async (name: string): Promise<string[] | null> => {
    try {
      const result = await core.process({
        program: GIT, argv: ["var", name], cwd, env: vcsEnvironment(environment, { ceiling: cwd, configuration: [] }),
        purpose: "probe",
      });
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
  // every `inspectPlace()` (S-53) without ever retaining or logging configuration values (C-02).
  const vendor = await askVendorConfigFiles(core, environment, cwd);
  if (vendor === null) {
    return Object.freeze({ known: false, system, global, asked: false });
  }
  return Object.freeze({ known: true, system: [...new Set([...system, ...vendor])], global, asked });
}

function configLocationsOf(core: VcsRuntimeCore): Promise<ConfigLocations> {
  if (!core.locations) {
    const asking = askConfigLocations(core);
    core.locations = asking;
    // A question that could not be asked (a deadline, a missing program, no temporary directory) is asked again next time; a Git that
    // answered keeps its answer. A failure still reaches the run that awaited it (`inspectPlace`); this branch only forgets it.
    const forget = () => { if (core.locations === asking) core.locations = undefined; };
    void asking.then(({ asked }) => { if (!asked) forget(); }, forget);
  }
  return core.locations;
}

/**
 * Makes both checks: the configuration's files fingerprinted before, the configuration listed (one process: which filters to turn off,
 * whether it includes other files, which files Git read), the real top level read (one process), the files fingerprinted again. Only the
 * keys and the origins of the listing are kept: no configuration value leaves this function (C-02).
 */
async function inspectPlace(core: VcsRuntimeCore, call: VcsCall, place: VcsPlace, generation: number): Promise<Vetting> {
  const locations = await configLocationsOf(core);
  const fixed = configFiles(place, locations);
  const before = await fingerprintOf(fixed);
  const listing = await probeGit(core, call, place, ["config", "--null", "--list", "--show-origin"]);
  if (listing.exit_code !== 0 && listing.exit_code !== 1) throw vcsErrors.unavailable("Failed to list repository filters", { key: "workbench.plugin-vcs.error.settings-unreadable" });
  const facts = configFacts(listing.stdout, place.root);
  await checkTopLevel(core, call, place);
  const watched = [...fixed, ...facts.files.filter(file => !fixed.includes(file))];
  const after = await fingerprintOf(watched);
  // Reused only when every file Git read was fingerprinted before the listing too: one known only from it (an include, or a system file
  // this Git did not say where it keeps) could have changed between the listing and its fingerprint.
  const steady = watched.length === fixed.length && after.every((value, index) => value === before[index]);
  const filters = facts.drivers.flatMap(driver => [[`${driver}.clean`, ""], [`${driver}.smudge`, ""], [`${driver}.process`, ""], [`${driver}.required`, "false"]] as const);
  const reusable = steady && !facts.includes && locations.known;
  return Object.freeze({ filters, fingerprint: reusable ? after.join("\n") : null, watched, generation });
}

/**
 * Both checks of a place for this call: reused from an earlier run of the same call in the same place when there is one of this write
 * generation, made now otherwise (`fresh`: made now even when one is stored, and stored in its place). Concurrent runs of the call share
 * one making.
 */
export async function vetPlace(core: VcsRuntimeCore, call: VcsCall, place: VcsPlace, fresh = false): Promise<Vetting> {
  const state = callVetting(core, call);
  const key = placeKey(place);
  for (let existing = fresh ? undefined : state.places.get(key); existing; existing = state.places.get(key)) {
    const vetting = await existing.catch(() => undefined);
    if (vetting && vetting.fingerprint !== null && vetting.generation === state.generation) return vetting;
    if (state.places.get(key) === existing) state.places.delete(key);
  }
  // No await between finding none and storing this one: a run started meanwhile waits for it.
  const making = inspectPlace(core, call, place, state.generation);
  state.places.set(key, making);
  void making.then(
    vetting => { if (vetting.fingerprint === null && state.places.get(key) === making) state.places.delete(key); },
    () => { if (state.places.get(key) === making) state.places.delete(key); },
  );
  return making;
}

/** The vetting of this place an earlier run of this call made, when it may be reused (checked again before the process starts: `isVettingCurrent`). */
export async function reusableVetting(core: VcsRuntimeCore, call: VcsCall, place: VcsPlace): Promise<Vetting | undefined> {
  const state = callVetting(core, call);
  const vetting = await state.places.get(placeKey(place))?.catch(() => undefined);
  return vetting && vetting.fingerprint !== null && vetting.generation === state.generation ? vetting : undefined;
}

/** Only the top level, never stored: a write that changes the repository anyway and turns no filter off checks just this, as before. */
export async function topLevelOnlyVetting(core: VcsRuntimeCore, call: VcsCall, place: VcsPlace): Promise<Vetting> {
  await checkTopLevel(core, call, place);
  return Object.freeze({ filters: [], fingerprint: null, watched: [], generation: callVetting(core, call).generation });
}

/** Right before a process starts: a reused vetting is still this generation's and every file it watched is the same (link and target). */
export async function isVettingCurrent(core: VcsRuntimeCore, call: VcsCall, place: VcsPlace, vetting: Vetting): Promise<boolean> {
  if (vetting.fingerprint === null) return true;
  const state = callVetting(core, call);
  if (vetting.generation === state.generation && (await fingerprintOf(vetting.watched)).join("\n") === vetting.fingerprint) return true;
  const key = placeKey(place), stored = state.places.get(key);
  if (stored && await stored.catch(() => undefined) === vetting && state.places.get(key) === stored) state.places.delete(key);
  return false;
}

/** A write of this call that may change the configuration, the work tree or HEAD: what the call vetted before it is vetted again after. */
export async function withVettingEffect<T>(core: VcsRuntimeCore, call: VcsCall, write: () => Promise<T>): Promise<T> {
  const state = callVetting(core, call);
  state.generation++;
  state.places.clear();
  try { return await write(); }
  finally {
    state.generation++;
    state.places.clear();
  }
}

// ── Repository probes ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

export async function gitRemotes(core: VcsRuntimeCore, call: VcsCall, place: VcsPlace): Promise<string[]> {
  const result = await probeGit(core, call, place, ["remote"]);
  if (result.exit_code !== 0) throw vcsErrors.unavailable("Failed to list repository remotes", { key: "workbench.plugin-vcs.error.remotes-unreadable" });
  return result.stdout.split("\n").filter(Boolean);
}

async function gitConfigured(core: VcsRuntimeCore, call: VcsCall, place: VcsPlace, key: string): Promise<string[]> {
  const result = await probeGit(core, call, place, ["config", "--get-all", key]);
  if (result.exit_code === 1) return [];
  if (result.exit_code !== 0) throw vcsErrors.unavailable("Failed to read repository configuration", { key: "workbench.plugin-vcs.error.settings-unreadable" });
  return result.stdout.split("\n").filter(Boolean);
}

/**
 * `pinned_push_remote`: a fresh alias pinning the URLs this remote resolves to now (each through its own `insteadOf` marker, so a URL that
 * matches another rewrite stays as resolved), with the remote's own fetch rules and transport settings (`workspace-git-operations.ts`'s push).
 */
export async function gitPinnedRemote(
  core: VcsRuntimeCore,
  call: VcsCall,
  place: VcsPlace,
  remote: string,
  /** The one repository the review was asked and answered for: a remote that goes elsewhere by now is not pushed to. */
  only?: { readonly remote: string; readonly repository: string },
): Promise<{ alias: string; configuration: Array<readonly [string, string]> }> {
  if (!(await gitRemotes(core, call, place)).includes(remote)) throw vcsErrors.remote_refused("Pinned push remote is not configured", { key: "workbench.plugin-vcs.error.remote-missing" });
  const urls = await probeGit(core, call, place, ["remote", "get-url", "--push", "--all", "--", remote]);
  const targets = urls.exit_code === 0 ? urls.stdout.split("\n").filter(Boolean) : [];
  if (!targets.length) throw vcsErrors.remote_refused("Remote has no usable push URL", { key: "workbench.plugin-vcs.error.remote-address" });
  if (only && (remote !== only.remote || targets.length !== 1 || repositoryKey(targets[0]!) !== only.repository)) throw vcsErrors.remote_refused("The remote goes to another repository than the reviewed one", { key: "workbench.plugin-reviews.error.preview-changed" });
  const alias = `molis-reviewed-${randomUUID()}`;
  const configuration: Array<readonly [string, string]> = [];
  targets.forEach((url, index) => {
    const marker = `${alias}-${index}:`;
    configuration.push([`url.${url}.insteadOf`, marker], [`remote.${alias}.${index ? "pushurl" : "url"}`, marker]);
    if (index === 0) configuration.push([`remote.${alias}.pushurl`, marker]);
  });
  for (const rule of await gitConfigured(core, call, place, `remote.${remote}.fetch`)) configuration.push([`remote.${alias}.fetch`, rule]);
  for (const setting of ["proxy", "proxyAuthMethod", "pushOption"]) {
    for (const value of await gitConfigured(core, call, place, `remote.${remote}.${setting}`)) configuration.push([`remote.${alias}.${setting}`, value]);
  }
  return { alias, configuration };
}

/** Whether `remote.<remote>.vcs` is configured (or unreadable — fail closed): such a remote runs a helper program, not a repository address (S-push-standing). */
export async function remoteUsesVcsHelper(directory: string, remote: string, ceiling = ""): Promise<boolean> {
  const done = await spawnVcsProcess({
    program: GIT,
    argv: [...VCS_GIT_PREFIX, "config", "--get-all", `remote.${remote}.vcs`],
    cwd: directory,
    env: vcsEnvironment(process.env, { ceiling, configuration: [...NO_HOOKS, ...NO_SIGNATURES] }),
    timeout_ms: 10_000,
    purpose: "probe",
  }).catch(() => undefined);
  return !done || done.exit_code !== 1;
}

/** Settings that name a program Git starts, or a way to reach one, while it talks to a remote. */
const REMOTE_PROGRAMS = "^(core\\.(sshcommand|gitproxy|askpass)|credential\\.(.*\\.)?helper|remote\\..*\\.(vcs|uploadpack|receivepack))$";
/** An address Git reaches by itself: https, http, ssh or git, a folder, or `host:path`. `<helper>::…` and any other scheme start a program. */
const ownTransport = (url: string): boolean => { const scheme = /^([A-Za-z0-9+.-]+):(:|\/\/)/u.exec(url); return !scheme || scheme[2] === "//" && ["https", "http", "ssh", "git", "file"].includes(scheme[1]!.toLowerCase()); };
/**
 * What a read that asks a remote runs with. Reading never starts a program the repository configures (S-53): one that names its own for the
 * connection is not asked, nor is an address that is reached through a program, whatever the person allows elsewhere. The person's own settings
 * (a proxy, a credential helper, a transport they turned off) serve as they do for a push.
 */
export async function remoteReadConfiguration(core: VcsRuntimeCore, call: VcsCall, place: VcsPlace, remote: string): Promise<Array<readonly [string, string]>> {
  const result = await probeGit(core, call, place, ["config", "--show-scope", "-z", "--name-only", "--get-regexp", REMOTE_PROGRAMS]);
  if (result.exit_code !== 0 && result.exit_code !== 1) throw vcsErrors.unavailable("Failed to read repository configuration", { key: "workbench.plugin-vcs.error.settings-unreadable" });
  // `scope NUL name NUL`. What the platform itself passes has the scope `command`.
  if (result.stdout.split("\0").some((scope, index) => index % 2 === 0 && (scope === "local" || scope === "worktree"))) {
    throw vcsErrors.remote_refused("The repository names its own program for remote connections", { key: "workbench.plugin-vcs.error.remote-program" });
  }
  if (!(await gitRemotes(core, call, place)).includes(remote)) throw vcsErrors.remote_refused("The remote is not configured", { key: "workbench.plugin-vcs.error.remote-missing" });
  const urls = await probeGit(core, call, place, ["remote", "get-url", "--push", "--all", "--", remote]);
  if (urls.exit_code !== 0 || !urls.stdout.split("\n").filter(Boolean).every(ownTransport) || (await gitConfigured(core, call, place, `remote.${remote}.vcs`)).length) {
    throw vcsErrors.remote_refused("The remote is reached through a program", { key: "workbench.plugin-vcs.error.remote-program" });
  }
  return [["protocol.ext.allow", "never"]];
}

export async function gitObjectFormat(core: VcsRuntimeCore, call: VcsCall, place: VcsPlace): Promise<40 | 64> {
  const result = await probeGit(core, call, place, ["rev-parse", "--show-object-format"]);
  if (result.exit_code !== 0) throw vcsErrors.not_a_repository("Could not read the repository object format", { key: "common.error.unavailable" });
  return result.stdout.trim() === "sha256" ? 64 : 40;
}

export async function gitIndexEntries(core: VcsRuntimeCore, call: VcsCall, place: VcsPlace, indexFile: string, exists: boolean): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (!exists) return map;
  const result = await probeGit(core, call, place, ["ls-files", "--stage", "-z"], { indexFile });
  if (result.exit_code !== 0) throw vcsErrors.file_invalid("Failed to read index entries", { key: "workbench.plugin-vcs.error.index-unreadable" });
  for (const record of result.stdout.split("\0").filter(Boolean)) {
    const tab = record.indexOf("\t");
    const file = record.slice(tab + 1);
    map.set(file, [...(map.get(file) ?? []), record.slice(0, tab)].sort());
  }
  return map;
}
