import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ActionError, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  PluginVcsDirectory, PluginVcsFile, PluginVcsReviewedFile, PluginVcsRunResult, PluginVcsScratch, PluginVcsScratchIndex,
} from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { platformClient } from "@molis-ai/molis-work-plugin-runtime";
import {
  DERIVED_NAME, VCS_GIT_PREFIX, VCS_LIMITS, type VcsPlan, checkIndexInfo, planVcsRun, validRemoteName, validRepoPath, validScratchName, vcsErrors,
} from "./plugin-vcs-arguments.js";
import {
  allocateDerived, assertNoPopulatedSubmodules, derivedDirectory, derivedNamespace, indexBytes, indexLocked, isCredentialPlaceFile,
  readPlaceFile, replaceIndex, repositoryOf, type VcsPlace, vcsFingerprint, writeReviewedFiles as writeFiles,
} from "./plugin-vcs-files.js";
import {
  GIT, NO_HOOKS, NO_SIGNATURES, VCS_MAX_FILE_BYTES, VCS_OUTPUT_LIMIT, type VcsCall, type VcsProcessResult, type VcsRuntimeCore,
  NO_INVENTED_IDENTITY, agentSigningKeys, exactKeys, gitIndexEntries, gitObjectFormat, gitPinnedRemote, gitRemotes, remoteReadConfiguration, identityConfiguration, isVettingCurrent, plain, probeGit,
  recheckVcsPlace, resolveVcsPlace, reusableVetting, topLevelOnlyVetting, vcsEnvironment, vetPlace, withVettingEffect,
} from "./plugin-vcs-process.js";
import { credentialPathForbidden } from "./workspace-path-permission.js";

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

const MAKES_COMMITS: ReadonlySet<string> = new Set(["commit", "merge", "pull"]);
/**
 * Who a commit is by and how it is signed, as the approved review says (`commit_as`) and otherwise as the person configured it, for the
 * subcommands that make one. Signing or not is written on the command line, which goes before `branch.<name>.mergeOptions`; an author too, or a
 * picked commit keeps its first one. The key must be one the agent holds at this moment: one taken out since the review is refused before anything
 * runs. `ssh-keygen` is named, so a repository's own `gpg.ssh.program` does not sign.
 */
async function applyAuthorship(core: VcsRuntimeCore, call: VcsCall, place: VcsPlace, plan: VcsPlan, argv: string[], configuration: Array<readonly [string, string]>): Promise<void> {
  if (plan.mode !== "write" || !MAKES_COMMITS.has(plan.subcommand)) return;
  const { signature, identity } = call.review?.commit_as ?? {};
  configuration.push(...NO_INVENTED_IDENTITY, ...(identity ? identityConfiguration(identity) : []));
  if (typeof signature === "object") {
    if (!(await agentSigningKeys(core)).keys.some(key => key.public_key === signature.ssh)) throw vcsErrors.signing_key_missing("The ssh-agent does not hold the reviewed signing key", { key: "workbench.plugin-vcs.error.signing-key-missing" });
    configuration.push(["gpg.format", "ssh"], ["gpg.ssh.program", "ssh-keygen"], ["user.signingKey", `key::${signature.ssh}`]);
  }
  const signs = signature === undefined ? (await probeGit(core, call, place, ["config", "--bool", "--get", "commit.gpgsign"])).stdout.trim() === "true" : signature !== "none";
  argv.splice(1, 0, signs ? "--gpg-sign" : "--no-gpg-sign", ...(identity && plan.subcommand === "commit" ? [`--author=${identity.name} <${identity.email}>`] : []));
}

/** `branch.<b>.molisWorkOrigin`: exactly `{version:1, owner:<the read-write folder's real path>, base:<object id>}`. */
function validOrigin(value: string, output: string): boolean {
  try {
    const origin: unknown = JSON.parse(value);
    return plain(origin) && Object.keys(origin).length === 3 && origin.version === 1 && origin.owner === output
      && typeof origin.base === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(origin.base);
  } catch { return false; }
}

/** Replaces what the plan names by the platform's own values, after checking them against the repository and the call. */
async function substituteRunPlan(
  core: VcsRuntimeCore,
  call: VcsCall,
  plan: VcsPlan,
  place: VcsPlace,
  argv: string[],
  pinned: string | undefined,
  configuration: Array<readonly [string, string]>,
): Promise<void> {
  if (plan.subcommand === "worktree remove") {
    const removal = call.review?.remove_derived;
    if (!removal || removal.name !== plan.derived?.name || (plan.argv.includes("--force") && !removal.discard_changes)) {
      throw vcsErrors.outside_review("Worktree removal or discard was not approved", { key: "workbench.plugin-vcs.error.removal-unapproved" });
    }
  }
  if (plan.derived) {
    if (place.kind !== "workspace" || !place.output) throw vcsErrors.directory_denied("Worktree changes require a writable workspace", { key: "workbench.plugin-vcs.error.writable-folder" });
    if (plan.derived.allocated) {
      if (!call.allocated.has(plan.derived.name)) throw vcsErrors.directory_denied("Derived directory was not allocated in this review", { key: "common.error.forbidden" });
      argv[plan.derived.index] = path.join(derivedNamespace(place.output, core.options.install_id), plan.derived.name);
    } else argv[plan.derived.index] = await derivedDirectory(place.output, core.options.install_id, plan.derived.name);
  }
  for (const file of plan.scratchFiles ?? []) {
    const area = core.scratchOf(call, file.scratch_id);
    argv[file.index] = path.join(area.directory, file.name);
  }
  if (plan.asksRemote) {
    if (!call.reconciling) throw vcsErrors.remote_refused("A remote is asked only while the person checks an uncertain operation", { key: "common.error.forbidden" });
    if (pinned === undefined || pinned !== plan.pushRemote?.name) throw vcsErrors.remote_refused("ls-remote requires the pinned remote", { key: "common.error.forbidden" });
  }
  if (pinned !== undefined && plan.pushRemote?.name !== pinned) throw vcsErrors.remote_refused("Pinned remote does not match the push target", { key: "common.error.forbidden" });
  if (plan.pushRemote) {
    configuration.push(...await remoteReadConfiguration(core, call, place, plan.pushRemote.name));
    if (pinned !== undefined) {
      const { alias, configuration: pinning } = await gitPinnedRemote(core, call, place, pinned, call.review?.pushes_to);
      configuration.push(...pinning);
      argv[plan.pushRemote.index] = alias;
    } else if (!(await gitRemotes(core, call, place)).includes(plan.pushRemote.name)) throw vcsErrors.remote_refused("Push remote is not configured", { key: "workbench.plugin-vcs.error.remote-missing" });
  }
  if (plan.configWrite) {
    const { key, value } = plan.configWrite;
    if (place.kind !== "workspace" || !place.output) throw vcsErrors.config_refused("Config writes require a writable workspace", { key: "workbench.plugin-vcs.error.writable-folder" });
    if (key.endsWith(".remote") && !(await gitRemotes(core, call, place)).includes(value)) throw vcsErrors.config_refused("Branch remote is not configured", { key: "workbench.plugin-vcs.error.remote-missing" });
    if (key.endsWith(".molisWorkOrigin") && !validOrigin(value, place.output)) throw vcsErrors.config_refused("Invalid branch origin record", { key: "common.error.forbidden" });
  }
}

/** Under way in the repository: the next commit would conclude it, with parents or an author no review of a few files says. */
const UNDER_WAY = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"];
/**
 * The index of a commit that takes only the reviewed files (S-git-plugin-command-scope ⑨, 115-9): the last commit, and over it every file of
 * the approved `file-changes` review exactly as the review shows it, and nothing else. What is checked is a copy no run can name, and the commit is
 * made from that copy.
 */
async function reviewedCommitIndex(core: VcsRuntimeCore, call: VcsCall, place: VcsPlace, scratchIndex: string, directory: string): Promise<string> {
  const document = call.review?.document;
  if (document?.shape !== "file-changes") throw vcsErrors.outside_review("A commit from a scratch index requires a review of its files", { key: "workbench.agent-review.error.approval-required" });
  for (const name of UNDER_WAY) {
    // Asked of Git, since a repository need not keep its references as files.
    if ((await probeGit(core, call, place, ["rev-parse", "-q", "--verify", name])).exit_code === 0) {
      throw vcsErrors.outside_review("A merge, pick or revert is under way", { key: "workbench.plugin-vcs.error.commit-under-way" });
    }
  }
  const bytes = await indexBytes(scratchIndex);
  if (!bytes) throw vcsErrors.scratch_invalid("Prepared scratch index is missing", { key: "common.error.invalid" });
  const checked = path.join(directory, "index"), last = path.join(directory, "head");
  await writeFile(checked, bytes, { flag: "wx", mode: 0o600 });
  await headScratchIndex(core, call, place, last);
  const [length, before, after] = await Promise.all([gitObjectFormat(core, call, place), gitIndexEntries(core, call, place, last, true), gitIndexEntries(core, call, place, checked, true)]);
  const reviewed = new Map(document.files.map(file => [file.path, file]));
  for (const file of new Set([...before.keys(), ...after.keys(), ...reviewed.keys()])) {
    const now = (after.get(file) ?? []).join("\n"), shown = reviewed.get(file);
    if (!shown && now !== (before.get(file) ?? []).join("\n")) throw vcsErrors.outside_review("Prepared commit changes an unreviewed path", { key: "workbench.plugin-vcs.error.unreviewed-file" }, { path: file.slice(0, 256) });
    if (shown && now !== (shown.after_text === null ? "" : `${shown.after_mode} ${blobName(shown.after_text, length)} 0`)) {
      throw vcsErrors.outside_review("Prepared commit does not hold a file as reviewed", { key: "workbench.plugin-vcs.error.unreviewed-file" }, { path: file.slice(0, 256) });
    }
  }
  return checked;
}
/** The object name Git gives a file with this content. */
function blobName(text: string, length: 40 | 64): string {
  const content = Buffer.from(text);
  return createHash(length === 64 ? "sha256" : "sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

async function startVcsRunProcess(
  core: VcsRuntimeCore,
  call: VcsCall,
  params: {
    readonly plan: VcsPlan;
    readonly argv: readonly string[];
    readonly place: VcsPlace;
    readonly env: Record<string, string>;
    readonly stdin: unknown;
    readonly stdoutPath: string | undefined;
    readonly timeout_ms: number | undefined;
    readonly markStarted: () => void;
  },
): Promise<VcsProcessResult> {
  const { plan, argv, place, env, stdin, stdoutPath, timeout_ms, markStarted } = params;
  const stream = stdoutPath === undefined ? undefined : await open(stdoutPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  const runAbort = new AbortController();
  const stopRun = () => runAbort.abort();
  let unwatch: (() => void) | undefined;
  try {
    if (core.options.watchInstall) {
      try {
        unwatch = core.options.watchInstall(stopRun);
      } catch (error) {
        throw error instanceof ActionError && error.code.startsWith("vcs.")
          ? error
          : vcsErrors.not_given("Plugin stopped or lost vcs:run", { key: "workbench.plugins.error.access-lost" });
      }
    }
    core.activeAborts.add(stopRun);
    core.alive(call);
    markStarted();
    const processSignal = call.signal ? AbortSignal.any([call.signal, runAbort.signal]) : runAbort.signal;
    const result = await core.process({
      program: plan.program,
      argv: plan.program === GIT ? [...VCS_GIT_PREFIX, ...argv] : argv,
      cwd: place.root,
      env,
      ...(typeof stdin === "string" ? { stdin } : {}),
      ...(stream ? { stdout_fd: stream.fd } : {}),
      ...(timeout_ms === undefined ? {} : { timeout_ms }),
      signal: processSignal,
      purpose: "run",
    });
    if (plan.mode === "write" && runAbort.signal.aborted) {
      throw vcsErrors.cancelled("VCS write was revoked while running", { key: "common.error.cancelled" });
    }
    return result;
  } finally {
    if (unwatch) unwatch();
    core.activeAborts.delete(stopRun);
    if (stream) await stream.close();
  }
}

/** The writes one press approves: what fills and publishes the staging area, a commit, and taking the last one back. Everything else needs its card read. */
const PRESS_WRITES: ReadonlySet<string> = new Set(["hash-object -w", "read-tree", "update-index --index-info", "update-index --refresh", "commit", "reset --soft"]);
function assertPressAllows(call: VcsCall, write: string): void {
  if (call.review?.local_press && !PRESS_WRITES.has(write)) throw vcsErrors.call_unbound(`${write} requires a review the person read`, { key: "workbench.agent-review.error.approval-required" });
}

// ── Runs ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export async function executeVcsRun(core: VcsRuntimeCore, call: VcsCall, input: unknown): Promise<PluginVcsRunResult> {
  const record = plain(input) ? input : {};
  let commitArea: string | undefined;
  let plan: VcsPlan | undefined, started = false;
  try {
    core.alive(call);
    if (!plain(input) || !exactKeys(input, ["program", "args", "directory", "stdin", "presets", "scratch_index", "stdout_to", "timeout_ms"])) throw vcsErrors.value_invalid("Invalid VCS run fields", { key: "common.error.invalid" });
    const document = call.review?.document, stdin = input.stdin;
    // Hashing a large conflict resolution is limited to the exact bytes of a file the person approved in this execution.
    const reviewedBlob = typeof stdin === "string" && stdin.length > VCS_LIMITS.stdin
      && document?.shape === "file-changes" && document.files.some(file => file.after_text === stdin);
    plan = planVcsRun({ program: input.program, args: input.args, stdin, hasScratchIndex: input.scratch_index !== undefined, reviewedBlob }, call.mode, core.programs);
    if (plan.mode === "write") assertPressAllows(call, plan.subcommand);
    const { timeout_ms } = input;
    if (timeout_ms !== undefined && !(plan.asksRemote && Number.isInteger(timeout_ms) && Number(timeout_ms) >= 1000 && Number(timeout_ms) <= 60_000)) throw vcsErrors.value_invalid("timeout_ms is for ls-remote, 1 to 60 seconds", { key: "common.error.invalid" });
    const stdout = input.stdout_to;
    let stdoutPath: string | undefined;
    if (stdout !== undefined) {
      // S-git-plugin-command-scope: only these read commands may stream, and only into a file owned by this call.
      if (plan.subcommand !== "merge-file" && !(plan.subcommand === "cat-file" && plan.argv[1] === "blob")) {
        throw vcsErrors.value_invalid("stdout_to requires cat-file blob or merge-file -p", { key: "common.error.invalid" });
      }
      if (!plain(stdout) || !exactKeys(stdout, ["scratch_id", "name"]) || !validScratchName(stdout.name)) {
        throw vcsErrors.scratch_invalid("Invalid stdout scratch file reference", { key: "common.error.invalid" });
      }
      stdoutPath = path.join(core.scratchOf(call, stdout.scratch_id).directory, stdout.name);
    }
    if (!(await core.available(plan.program))) throw vcsErrors.unavailable("VCS program is unavailable or too old", { key: "workbench.plugin-vcs.error.program-unavailable", args: { program: plan.program } });
    const writing = plan.mode === "write";
    const place = await resolveVcsPlace(core, call, input.directory, writing);
    let indexFile = core.scratchIndexPath(call, input.scratch_index);
    const argv = [...plan.argv];
    const configuration: Array<readonly [string, string]> = [];
    const presets = presetsOf(input.presets);
    // Reading never runs a program the repository configures: hooks, content filters and signature programs are off (S-53).
    if (!writing) configuration.push(...NO_HOOKS, ...NO_SIGNATURES);
    else if (presets.hooks) configuration.push(...NO_HOOKS);
    const filtersOff = plan.program === GIT && (!writing || presets.filters);
    // A write that may change configuration, work tree or HEAD; the three that only fill a scratch index and the object store change none.
    const effecting = writing && plan.scratchIndex !== "required";
    await substituteRunPlan(core, call, plan, place, argv, presets.pinned, configuration);
    await applyAuthorship(core, call, place, plan, argv, configuration);
    if (plan.subcommand === "commit" && indexFile) {
      commitArea = await mkdtemp(path.join(tmpdir(), "molis-vcs-index-"));
      indexFile = await reviewedCommitIndex(core, call, place, indexFile, commitArea);
    }
    if (plan.stdin === "index-info") checkIndexInfo(stdin as string, await gitObjectFormat(core, call, place), call.review?.reviewed ?? new Set());
    // The two S-53 checks (real top level, configured filters), once per call and place; a run that turns no filter off (a write
    // without the preset) checks only the top level when nothing is vetted yet, as it always did.
    const vet = (fresh: boolean) => filtersOff ? vetPlace(core, call, place, fresh)
      : (fresh ? Promise.resolve(undefined) : reusableVetting(core, call, place)).then(known => known ?? topLevelOnlyVetting(core, call, place));
    let vetting = await vet(false);
    await core.gate(call);
    // The directory is still the one resolved: same real path and the same repository, read as files again after the wait.
    await recheckVcsPlace(place);
    // What was vetted still holds: no write of this call since, every configuration file the same. Otherwise both checks again, now.
    if (!(await isVettingCurrent(core, call, place, vetting))) {
      vetting = await vet(true);
      await core.gate(call);
      await recheckVcsPlace(place);
    }
    if (plan.subcommand === "worktree remove" && plan.derived && argv.includes("--force")) {
      const target = argv[plan.derived.index]!;
      const { gitdir } = await repositoryOf(target, { kind: "derived", output: place.output });
      const index = await probeGit(core, call, { root: target }, ["ls-files", "--stage", "-z"]);
      if (index.exit_code !== 0) throw vcsErrors.directory_denied("Could not check the worktree for submodules", { key: "workbench.plugin-vcs.error.submodules-unverified" });
      await assertNoPopulatedSubmodules(target, gitdir, index.stdout);
      await core.gate(call);
    }
    if (filtersOff) configuration.push(...vetting.filters);
    const env = vcsEnvironment(core.environment(), { ceiling: path.dirname(place.root), configuration, ...(indexFile ? { indexFile } : {}) });
    const runPlan = plan;
    const start = () => startVcsRunProcess(core, call, {
      plan: runPlan, argv, place, env, stdin, stdoutPath, timeout_ms: timeout_ms as number | undefined, markStarted: () => { started = true; },
    });
    const result = effecting ? await withVettingEffect(core, call, start) : await start();
    core.record(call, { program: plan.program, args: argv, mode: plan.mode, outcome: result.exit_code === 0 ? "succeeded" : "failed", exit_code: result.exit_code });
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
      core.record(call, { program: record.program, args: record.args, mode, outcome: "unknown", refusal: error instanceof ActionError ? error.code : "vcs.cancelled" });
      throw vcsErrors.uncertain("VCS write was interrupted after dispatch", { key: "workbench.plugin-vcs.error.write-uncertain" });
    }
    const refusal = error instanceof ActionError ? error.code : "internal";
    core.record(call, { program: record.program, args: record.args, mode, outcome: refusal === "vcs.cancelled" || call.signal?.aborted ? "cancelled" : "refused", refusal });
    throw error;
  } finally { if (commitArea) await rm(commitArea, { recursive: true, force: true }); }
}

// ── Scratch ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the last commit holds; a branch with no commit yet holds nothing. */
async function headScratchIndex(core: VcsRuntimeCore, call: VcsCall, place: VcsPlace, target: string): Promise<void> {
  if ((await probeGit(core, call, place, ["rev-parse", "-q", "--verify", "HEAD"])).exit_code !== 0) return emptyScratchIndex(core, call, place, target);
  const result = await probeGit(core, call, place, ["read-tree", "HEAD"], { indexFile: target });
  if (result.exit_code !== 0) throw vcsErrors.not_a_repository("Failed to read the last commit into a scratch index", { key: "common.error.unavailable" });
}

async function emptyScratchIndex(core: VcsRuntimeCore, call: VcsCall, place: VcsPlace, target: string): Promise<void> {
  const result = await probeGit(core, call, place, ["read-tree", "--empty"], { indexFile: target });
  if (result.exit_code !== 0) throw vcsErrors.not_a_repository("Failed to create an empty scratch index", { key: "common.error.unavailable" });
}

export async function createScratchArea(core: VcsRuntimeCore, call: VcsCall): Promise<PluginVcsScratch> {
  core.alive(call);
  const root = await core.tempRoot();
  const directory = await mkdtemp(path.join(root, "molis-vcs-"));
  const id = randomBytes(12).toString("hex");
  core.scratches.set(id, { id, directory, call });
  core.sweep();
  const area = () => core.scratchOf(call, id);
  return platformClient<PluginVcsScratch>({
    scratch_id: id,
    async write(name: string, text: string) {
      core.alive(call);
      if (!validScratchName(name) || typeof text !== "string") throw vcsErrors.scratch_invalid("Invalid scratch file name or non-string content", { key: "common.error.invalid" });
      const handle = await open(path.join(area().directory, name), constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
      try { await handle.writeFile(text); } finally { await handle.close(); }
    },
    async read(name: string) {
      core.alive(call);
      if (!validScratchName(name)) throw vcsErrors.scratch_invalid("Invalid scratch file name", { key: "common.error.invalid" });
      const handle = await open(path.join(area().directory, name), constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => { throw vcsErrors.scratch_invalid("Could not open the scratch file", { key: "common.error.invalid" }); });
      try {
        return await handle.readFile({ encoding: "utf8" });
      } catch (error) {
        // L5-11: Node must be able to represent the entire scratch file as one string.
        const code = errorCode(error);
        if (code === "ERR_FS_FILE_TOO_LARGE" || code === "ERR_STRING_TOO_LONG") {
          throw vcsErrors.output_too_large("Scratch file exceeds the single string read limit", { key: "workbench.plugin-owner-files.error.too-large" });
        }
        throw error;
      } finally { await handle.close(); }
    },
    async index(input: { readonly directory: PluginVcsDirectory; readonly from: "live" | "head" | "empty"; readonly name: string }): Promise<PluginVcsScratchIndex> {
      core.alive(call);
      if (!plain(input) || !exactKeys(input, ["directory", "from", "name"]) || !validScratchName(input.name) || !["live", "head", "empty"].includes(input.from)) {
        throw vcsErrors.scratch_invalid("Invalid scratch index request", { key: "common.error.invalid" });
      }
      const place = await resolveVcsPlace(core, call, input.directory, false);
      const target = path.join(area().directory, input.name);
      if (input.from === "live") {
        const bytes = await indexBytes(path.join(place.gitdir, "index"));
        if (bytes) await writeFile(target, bytes, { mode: 0o600, flag: "w" });
        else await emptyScratchIndex(core, call, place, target);
      } else await (input.from === "head" ? headScratchIndex : emptyScratchIndex)(core, call, place, target);
      return Object.freeze({ scratch_id: id, name: input.name });
    },
  });
}

// ── Files and reviewed writes ───────────────────────────────────────────────────────────────────────────────────────────────────────

export async function readVcsFile(core: VcsRuntimeCore, call: VcsCall, input: unknown): Promise<PluginVcsFile> {
  core.alive(call);
  if (!plain(input) || !exactKeys(input, ["directory", "path", "max_bytes"])) throw vcsErrors.value_invalid("Invalid readFile request", { key: "common.error.invalid" });
  // L5-16 / L5-11: omitted max_bytes uses the 8 MiB VCS output budget; explicit max_bytes is clamped to the single-string UTF-8 ceiling.
  const requestedMax = input.max_bytes === undefined ? VCS_OUTPUT_LIMIT : input.max_bytes;
  if (typeof requestedMax !== "number" || !Number.isSafeInteger(requestedMax) || requestedMax < 1) throw vcsErrors.value_invalid("max_bytes must be a positive safe integer", { key: "common.error.invalid" });
  const maxBytes = Math.min(requestedMax, VCS_MAX_FILE_BYTES);
  const place = await resolveVcsPlace(core, call, input.directory, false);
  // A project directory is read through `projects.workspace.files.read`, which answers the same fingerprint.
  if (place.kind === "workspace") throw vcsErrors.directory_denied("Workspace files must go through projects.workspace.files.read", { key: "common.error.forbidden" });
  const file = input.path;
  if (typeof file !== "string" || !validRepoPath(file)) throw vcsErrors.path_invalid("Invalid repository-relative path", { key: "workbench.plugin-vcs.error.repository-path" });
  if (isCredentialPlaceFile(place, file)) {
    throw credentialPathForbidden("workbench.agent-host.error.folder-unauthorized");
  }
  await core.gate(call);
  return Object.freeze(await readPlaceFile(place.root, file, maxBytes));
}

export async function checkCredentialFile(core: VcsRuntimeCore, call: VcsCall, input: unknown): Promise<boolean> {
  core.alive(call);
  if (!plain(input) || !exactKeys(input, ["directory", "path"])) throw vcsErrors.value_invalid("Invalid isCredentialFile request", { key: "common.error.invalid" });
  if (!validRepoPath(input.path)) throw vcsErrors.path_invalid("Invalid repository-relative path", { key: "workbench.plugin-vcs.error.repository-path" });
  return isCredentialPlaceFile(await resolveVcsPlace(core, call, input.directory, false), input.path);
}

export async function readIndexState(core: VcsRuntimeCore, call: VcsCall, input: unknown): Promise<{ readonly checksum: string | null; readonly locked: boolean }> {
  core.alive(call);
  if (!plain(input) || !exactKeys(input, ["directory"])) throw vcsErrors.value_invalid("Invalid indexState request", { key: "common.error.invalid" });
  const place = await resolveVcsPlace(core, call, input.directory, false);
  await core.gate(call);
  const bytes = await indexBytes(path.join(place.gitdir, "index"));
  return Object.freeze({ checksum: bytes === null ? null : vcsFingerprint(bytes), locked: await indexLocked(path.join(place.gitdir, "index")) });
}

/**
 * `publishIndex` (S-git-plugin-command-scope ⑨): the live index replaced by a scratch index that differs from it only in reviewed paths,
 * each new value a stage-0 regular file (100644, 100755) or gone, and only when the live index is still the reviewed one.
 */
export async function publishVcsIndex(core: VcsRuntimeCore, call: VcsCall, input: unknown): Promise<void> {
  core.alive(call);
  if (!plain(input) || !exactKeys(input, ["directory", "scratch_index", "expected"]) || (input.expected !== null && typeof input.expected !== "string")) {
    throw vcsErrors.value_invalid("Invalid publishIndex request", { key: "common.error.invalid" });
  }
  const place = await resolveVcsPlace(core, call, input.directory, true);
  const scratchIndex = core.scratchIndexPath(call, input.scratch_index)!;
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
    const [before, after] = await Promise.all([gitIndexEntries(core, call, place, live, liveBytes !== null), gitIndexEntries(core, call, place, checked, true)]);
    const reviewed = call.review?.reviewed ?? new Set<string>();
    for (const file of new Set([...before.keys(), ...after.keys()])) {
      const was = before.get(file) ?? [], now = after.get(file) ?? [];
      if (was.join("\n") === now.join("\n")) continue;
      if (!reviewed.has(file)) throw vcsErrors.outside_review("Prepared index changes an unreviewed path", { key: "workbench.plugin-vcs.error.unreviewed-file" }, { path: file.slice(0, 256) });
      if (now.length > 1 || (now.length === 1 && !/^(?:100644|100755) [0-9a-f]+ 0$/u.test(now[0]!))) throw vcsErrors.file_invalid("Reviewed index entry must be a regular file or a deletion", { key: "workbench.plugin-vcs.error.regular-file-only" });
    }
  } finally { await rm(copy, { recursive: true, force: true }); }
  await withVettingEffect(core, call, () => replaceIndex(live, next, expected, async () => {
    await core.gate(call);
    await recheckVcsPlace(place);
  }));
}

/**
 * `writeReviewedFiles` (S-git-plugin-command-scope ⑨, S-11): only the read-write directory of the review, only the document's files, each with
 * exactly the reviewed text and mode; the path rules and fingerprints are checked for every file before the first one is written.
 */
export async function writeVcsReviewedFiles(core: VcsRuntimeCore, call: VcsCall, input: unknown): Promise<void> {
  core.alive(call);
  assertPressAllows(call, "Writing reviewed files");
  if (!plain(input) || !exactKeys(input, ["directory", "files"]) || !Array.isArray(input.files) || !input.files.length || input.files.length > 2048) {
    throw vcsErrors.value_invalid("Invalid writeReviewedFiles request", { key: "common.error.invalid" });
  }
  const place = await resolveVcsPlace(core, call, input.directory, true);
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
  await withVettingEffect(core, call, () => writeFiles(place.root, files, async () => {
    await core.gate(call);
    await recheckVcsPlace(place);
  }));
}

export async function allocateVcsDerived(core: VcsRuntimeCore, call: VcsCall, input: unknown): Promise<PluginVcsDirectory> {
  core.alive(call);
  assertPressAllows(call, "Allocating a directory");
  if (!plain(input) || !exactKeys(input, ["workspace_id", "name"]) || typeof input.name !== "string" || !DERIVED_NAME.test(input.name)) throw vcsErrors.value_invalid("Invalid workspace or derived directory name for allocation", { key: "common.error.invalid" });
  const place = await resolveVcsPlace(core, call, { workspace_id: input.workspace_id }, true);
  if (place.kind !== "workspace" || !place.output) throw vcsErrors.directory_denied("Derived directories require a writable workspace", { key: "workbench.plugin-vcs.error.writable-folder" });
  await core.gate(call);
  const name = input.name, output = place.output;
  await withVettingEffect(core, call, () => allocateDerived(output, core.options.install_id, name, () => core.alive(call)));
  call.allocated.add(name);
  return Object.freeze({ workspace_id: place.workspace_id!, derived: name });
}
