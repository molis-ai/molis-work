import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { join, posix } from "node:path";
import { createKeyedQueue, isRecord, parseJson } from "@molis-ai/molis-work-plugin-sdk";
import { AGENT_CHECK_LIMITS, MOLIS_HOOKS_FILE, type AgentCheck, type AgentCheckLast, type AgentCheckReason, type AgentCheckRun, type AgentRoundChecks } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { fillPrompt } from "@molis-ai/molis-work-service-prompts";
import { WORKSPACE_COMMAND_KIND, type BatchCheckContext, type CheckCommand, type ExactRef, type HookContext, type HookVerdict, type ModelEvent, type ResolveBatchChecks, type Runtime } from "@prologue/sdk";
import { checkInput, checkProgram, runsPackageScript, scriptPathsNow } from "../checks/command-line.js";
import { checkIsOn, checkOfRevoked, checkPermission, createFolderChecksStore, repositoryChecks, repositoryChecksNow, seenAndOn, unseenHooks, type FolderChecksStore, type KeptChecks, type SeenCheck } from "../checks/folder-checks.js";
import { hookToolName, looksAtStep } from "../checks/hooks-file.js";
import { createLandedLook, leftStanding } from "../checks/landed-look.js";
import { TOOL_PROMPTS, toolReply } from "../gateway-prompts.js";
import type { ReviewPermission } from "../review-decisions.js";
import { CHECKS_CHANGED_FILES, CHECKS_KEPT_FILE, CHECKS_NOT_PASSED, ERRORS_STAND, hostNote } from "../run-prompts.js";
import type { ProloguePendingRef } from "./prologue-approvals.js";
import type { PrologueCheckPorts } from "./prologue-checkers.js";
import { readResource, type NodeHost, type RoundState } from "./prologue-node-kit.js";
import { onStopping } from "./prologue-common.js";
import type { SessionIndexStore } from "./prologue-session-index.js";

/**
 * The person's checks at work (115-3, decision 135): one path for every moment. A check's command goes through the runtime's own command review
 * and effect chain like any other command; what it reads arrives on its standard input, and that input is how the Host knows its own check again
 * at the review and at the start of the process. There it is given its turn in the folder, its time limit and its stop when the person turns it off,
 * and there its result is written down. Nothing here starts a process.
 */

type CommandRequest = Parameters<NodeHost["runCommand"]>[0];
type CommandReceipt = Awaited<ReturnType<NodeHost["runCommand"]>>;
type FolderState = ReadonlyMap<string, string>;

/** Where one round works, as the project authorizes it now. */
interface Place {
  readonly project: string;
  readonly workspace: string;
  /** The folder the round works in: the project's, or its worktree of it. */
  readonly folder: string;
  readonly session: string;
  /** None: outside a round, by the person's own hand or at a conversation's end. */
  readonly run?: string;
  /** What works there was handed to the Assistant by a plugin: the person sees every change, and is asked about every check too (`S-assistant-round-folder`). */
  readonly each?: true;
  /** The round that handed this one its work: what this one changed while checks wait to be seen is asked about there. */
  readonly parent?: { readonly session_id: string; readonly run_id: string };
}

/** One run of one check, from before it is reviewed until its result is written down. */
interface Held {
  readonly id: string;
  readonly place: Place;
  readonly check: AgentCheck;
  readonly files: readonly string[];
  readonly call_id?: string;
  readonly batch?: Batch;
  readonly loosened_by?: readonly string[];
  /** The person pressed a button for this very run: it need not be on. */
  readonly asked?: true;
  /** Started beside the round's own steps, by nothing the round has authority for. */
  readonly apart?: true;
  /** Ends this run when the person stops it or leaves the page they started it from. */
  readonly signal?: AbortSignal;
  /** Aborted once the step it looks at is stopped. The runtime then waits for no answer, so what was still being read for this one goes on alone. */
  readonly step?: AbortSignal;
  readonly at: string;
  command?: string;
  stopped?: AgentCheckReason;
  /** Set while it waits for its turn in the folder: gives the turn up. */
  leave?: () => void;
  /** Set while it waits for the person's word: ends that wait as a no. */
  refuse?: () => Promise<unknown>;
  /** The script wants the person asked before this step, in its own words. */
  asks?: string;
  over?: AgentCheckRun;
}

/** The checks of one reply, which run one after another. `before`: the reply's files as they stand; `state`: the whole folder, for a check that looks at all of it; `untold`: what they changed and the model has not heard of. */
interface Batch { readonly place: Place; readonly held: Held[]; readonly before: Map<string, string | undefined>; state?: FolderState; readonly untold: Set<string>; closed: boolean }

/**
 * What a round keeps between its replies. `by_commands`: of what was touched, what only the folder told; `by_checks`: what its checks changed, as they
 * left it; `background`: it started a command that goes on beside its replies; `attended`: the sub-tasks it waits for, by the call that sent each and
 * its own name for it; `stopping`: it is being stopped, and nothing more is looked at for it; `unread`: said once that the hooks file cannot be read;
 * `told`: what the model has been told once, a check that did not pass or a file that is kept from it.
 */
interface RoundMemory {
  state?: Promise<FolderState | "no-git" | undefined>; stale: boolean; batch?: Batch; readonly touched: Set<string>; readonly by_commands: Set<string>; readonly by_checks: Map<string, string | undefined>; background?: true; stopping?: true; unread?: true; readonly told: Set<string>; readonly attended: Map<string, string>;
  /** The steps of the reply under way as the model asked for them, by call; those a check held back; and the commands that were checks. */
  readonly calls: Map<string, { readonly name: string; readonly input: unknown }>; readonly held: Set<string>; readonly commands: Set<string>;
  /** The language server's look at what the round wrote, from its first change on. */
  landed?: ReturnType<typeof createLandedLook>;
}

export interface RoundCheckDeps {
  readonly runtime: () => Runtime;
  readonly node: Pick<NodeHost, "runCommand" | "cancelCommand">;
  readonly state: Pick<RoundState, "activeRuns" | "runRoots" | "checkListeners" | "askedSteps" | "landedLooks">;
  readonly index: Pick<SessionIndexStore, "read" | "update">;
  readonly permissions: UnifiedPermissionService;
  readonly ports: Pick<PrologueCheckPorts, "workspaceAt" | "foldersOf" | "folderState"> | undefined;
  readonly sandboxed: () => boolean;
  /** Puts a command a check waits for in front of the person, or has their standing allow answer it. */
  readonly mirror: (pending: ProloguePendingRef, session: string, run: string) => Promise<unknown>;
  /** Ends the wait for the person's word on a command that is not to run any more, and takes its card away. */
  readonly refuse: (pending: ProloguePendingRef) => Promise<void>;
  /** The Host's own authority for a command no live round starts: asked before the process and in the tick it is started in. */
  readonly dispatch: <T>(assertCurrent: () => void, work: () => Promise<T>) => Promise<T>;
}

const MARK = "check_run";
/** The Host's own name for a run of a check, from the input it gave the command: the model has no way to give a command an input. */
export function checkRunOf(stdin: unknown): string | undefined {
  if (typeof stdin !== "string") return undefined;
  const facts = parseJson<unknown>(stdin.slice(stdin.indexOf("\0") + 1), undefined), mine = isRecord(facts) ? facts.molis : undefined;
  return isRecord(mine) && typeof mine[MARK] === "string" ? mine[MARK] : undefined;
}

const EVENT: Readonly<Record<AgentCheck["when"], string>> = { "before-step": "PreToolUse", "after-changes": "PostToolUse", "step-failed": "PostToolUseFailure", conversation: "SessionStart", stopped: "StopFailure" };
/** What `timeout(1)` ends with, so a script around it reads the same. */
const TIMED_OUT = 124;
/** The longest a timer can wait; past it Node fires at once. */
const LONGEST_TIMER = 2 ** 31 - 1;
const CANNOT_RUN = 126, NOT_FOUND = 127, STOPS = 2;

const tail = (text: string) => text.length > AGENT_CHECK_LIMITS.output ? `…${text.slice(-AGENT_CHECK_LIMITS.output)}` : text;
const outputOf = ({ stdout, stderr }: Pick<CommandReceipt, "stdout" | "stderr">) => tail([stderr.trim(), stdout.trim()].filter(Boolean).join("\n"));
const shellWord = (value: string) => /^[A-Za-z0-9_./:=@%+,-]+$/u.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;

/** What a hook's own answer on standard output decides, in Claude Code's form. An answer that asks for something Molis Work does not do is not passed over. */
function saidByHook(stdout: string): { readonly stops?: string; readonly asks?: string; readonly rewrites?: true } {
  const said = parseJson<unknown>(stdout.trim(), undefined);
  if (!isRecord(said)) return {};
  const own = isRecord(said.hookSpecificOutput) ? said.hookSpecificOutput : {}, reason = [own.permissionDecisionReason, said.reason, said.stopReason].find(one => typeof one === "string") as string | undefined;
  if (own.updatedInput !== undefined) return { rewrites: true };
  if (own.permissionDecision === "deny" || said.decision === "block" || said.continue === false) return { stops: reason ?? "" };
  return own.permissionDecision === "ask" ? { asks: reason ?? "" } : {};
}

export function createRoundChecks(deps: RoundCheckDeps) {
  const { state, index, permissions, ports } = deps;
  let store: FolderChecksStore | undefined;
  const kept = () => store ??= createFolderChecksStore(deps.runtime());
  let closed = false;
  const waiting = new Map<string, Held>(), rounds = new Map<string, RoundMemory>(), folders = createKeyedQueue();
  const memory = (run: string) => { let held = rounds.get(run); if (!held) rounds.set(run, held = { stale: false, touched: new Set(), by_commands: new Set(), by_checks: new Map(), calls: new Map(), held: new Set(), commands: new Set(), told: new Set(), attended: new Map() }); return held; };
  const isOn = (place: Pick<Place, "project" | "workspace">, id: string) => checkIsOn(permissions, place.project, place.workspace, id);

  /** Asked again every time: a folder taken back from the project is checked by nothing any more. */
  const placeOf = async (session: string, run: string): Promise<Place | undefined> => {
    const saved = await index.read(session), attempt = saved?.attempts.find(item => item.run_id === run) ?? saved?.attempts.at(-1);
    const folder = attempt?.frozen.directory?.canonical_path, project = saved?.owner.project_id;
    const workspace = folder && project ? await ports?.workspaceAt?.(project, folder) : undefined;
    return workspace ? { project: project!, workspace, folder: folder!, session, run, ...(attempt!.frozen.directories?.review_each_change ? { each: true as const } : {}), ...(saved!.parent_run ? { parent: saved!.parent_run } : {}) } : undefined;
  };

  /** The folder's checks as they stand now: those that are on by their moment, and how many of the repository's around a step or a change wait for the person. */
  const checksOf = async (place: Place) => {
    const [known, repository] = await Promise.all([kept().read(place.project, place.workspace), repositoryChecks(place.folder)]);
    const all = new Map([...known.own, ...repository.hooks.flatMap(({ check, problem }) => problem ? [] : [check])].map(check => [check.check_id, check]));
    const on = (when: AgentCheck["when"]): AgentCheck[] => [...all.values()].filter(check => check.when === when && isOn(place, check.check_id));
    // Those of the repository that are on while its file cannot be read: what they would do is not known, so each says so where it would have run.
    const lost = (event: "PreToolUse" | "PostToolUse") => repository.broken ? seenAndOn(known, event, id => isOn(place, id)) : [];
    return { on, lost, waits: unseenHooks(repository, known, id => isOn(place, id)).filter(({ check }) => check.when === "before-step" || check.when === "after-changes").length };
  };
  /** A check of the repository by what the person saw of it, while its file cannot be read. */
  const seenCheck = ({ place: _place, ...seen }: SeenCheck): AgentCheck => ({ ...seen, origin: "repository" });

  const factsOf = (held: Pick<Held, "id" | "place" | "check">, more: Readonly<Record<string, unknown>>) => ({
    session_id: held.place.session, cwd: held.place.folder, hook_event_name: EVENT[held.check.when], permission_mode: "default", ...more, molis: { [MARK]: held.id, check: held.check.display_name } });

  const hold = (place: Place, check: AgentCheck, more: Pick<Held, "files"> & Partial<Pick<Held, "call_id" | "batch" | "loosened_by" | "asked" | "apart" | "signal" | "step">>): Held =>
    ({ id: randomUUID(), place, check, at: new Date().toISOString(), ...more });

  /** Written once when it starts and once when it is over; a check nobody has started yet is not on the record. */
  const write = async (held: Held, run: AgentCheckRun) => {
    const { place } = held;
    if (run.state !== "running" && (place.run || !held.asked)) await kept().ran(place.project, place.workspace, run.check_id, lastOf(run)).catch(() => undefined);
    await writeDown(place, run);
  };
  const writeDown = async (place: Pick<Place, "session" | "run">, run: AgentCheckRun) => {
    if (!place.run) return;
    let now: AgentRoundChecks | undefined;
    await index.update(place.session, saved => {
      const attempt = saved.attempts.find(item => item.run_id === place.run);
      if (!attempt) return;
      const checks = attempt.checks ??= { runs: [] }, at = checks.runs.findIndex(one => one.run_id === run.run_id);
      attempt.checks = { ...checks, runs: boundOutputs(at < 0 ? [...checks.runs, run] : checks.runs.map(one => one.run_id === run.run_id ? run : one)) };
      now = structuredClone(attempt.checks);
    });
    if (now) for (const listen of state.checkListeners) listen(place.run, now);
  };

  const recordOf = (held: Held, over: Pick<AgentCheckRun, "state"> & Partial<AgentCheckRun>): AgentCheckRun => ({
    run_id: held.id, check_id: held.check.check_id, display_name: held.check.display_name, when: held.check.when, origin: held.check.origin, ...(held.check.when === "after-changes" ? { pace: held.check.pace ?? "batch", ...(held.check.files?.length ? { endings: held.check.files } : {}) } : {}), files: held.files.slice(0, FILES_NAMED),
    ...(held.call_id ? { call_id: held.call_id } : {}), ...(held.loosened_by?.length ? { loosened_by: held.loosened_by } : {}), at: held.at, ...over });

  const finish = async (held: Held, over: Pick<AgentCheckRun, "state"> & Partial<AgentCheckRun>) => {
    if (held.over) return held.over;
    const run = held.over = recordOf(held, over);
    await write(held, run);
    if (held.batch?.held.every(one => one.over) && held.place.run) rounds.get(held.place.run)?.landed?.look();
    return run;
  };

  const resultOf = (held: Held, receipt: CommandReceipt): Pick<AgentCheckRun, "state"> & Partial<AgentCheckRun> => {
    const output = outputOf(receipt), said = { ...(output ? { output } : {}), ...(receipt.exitCode === undefined ? {} : { exit_code: receipt.exitCode }) };
    if (held.stopped) return { state: "not-run", reason: held.stopped, ...said };
    if (receipt.timedOut) return { state: "not-run", reason: "timed-out", ...said };
    if (receipt.cancelled) return { state: "not-run", reason: "cancelled", ...said };
    if (receipt.exitCode === undefined) return { state: "not-run", reason: "not-started", ...said };
    if (receipt.exitCode === NOT_FOUND || receipt.exitCode === CANNOT_RUN) return { state: "not-run", reason: "program-missing", ...said };
    const answer = receipt.exitCode === 0 && (held.check.when === "before-step" || held.check.when === "after-changes") ? saidByHook(receipt.stdout) : {};
    // Claude Code's scripts may end with 0 and say in their answer that it did not pass: then the number says nothing.
    if (held.check.when === "after-changes" && answer.stops !== undefined) return { state: "failed", ...(answer.stops || output ? { output: tail(answer.stops || output) } : {}) };
    if (held.check.when !== "before-step") return { state: receipt.exitCode === 0 ? "passed" : "failed", ...said };
    if (answer.rewrites) return { state: "not-run", reason: "asks-to-rewrite", ...said };
    if (answer.asks !== undefined) held.asks = answer.asks;
    if (answer.stops !== undefined) return { state: "stopped-step", ...said, ...(answer.stops ? { output: tail(answer.stops) } : {}) };
    // Claude Code's rule: only 2 stops the step; any other failure is the script's own and the step goes on.
    return { state: receipt.exitCode === STOPS ? "stopped-step" : receipt.exitCode === 0 ? "passed" : "failed", ...said };
  };

  /** How a command of the round ended; none when it did not end by itself, or cannot be read. */
  const commandEnd = async (ref: ExactRef<"resource">): Promise<number | undefined> => {
    const record = await readResource(deps.runtime(), ref).catch(() => undefined) as { readonly receipt?: Partial<CommandReceipt> } | undefined;
    return record?.receipt?.exitCode;
  };

  const digestOf = async (folder: string, file: string) => { try { return createHash("sha256").update(await readFile(join(folder, file))).digest("hex"); } catch { return undefined; } };

  /** Ends one: a check that waits for its turn gives it up at once, one the person is asked about is asked about no more, one that runs is stopped. */
  const stop = async (held: Held, reason: AgentCheckReason): Promise<boolean> => {
    held.stopped ??= reason;
    if (held.leave) { held.leave(); return true; }
    if (held.refuse && await held.refuse().then(() => true, () => false)) { await finish(held, { state: "not-run", reason: held.stopped }); return true; }
    return held.command !== undefined && await deps.node.cancelCommand(held.command).catch(() => false);
  };
  const NOT_RUN: CommandReceipt = { exitCode: undefined, stdout: "", stderr: "", truncated: false, timedOut: false, cancelled: true };
  /** What looks at changes takes its turn in the folder, or one would read what another is half through writing. Whoever waits is on the record as waiting. */
  const inTurn = (held: Held, work: () => Promise<CommandReceipt>) => new Promise<CommandReceipt>((resolve, reject) => {
    const { folder } = held.place;
    let left = false;
    held.leave = () => { left = true; held.leave = undefined; finish(held, resultOf(held, NOT_RUN)).then(() => resolve(NOT_RUN), reject); };
    if (folders.busy(folder)) void write(held, recordOf(held, { state: "running", waiting: true })).catch(() => undefined);
    void folders.run(folder, async () => {
      if (left) return;
      held.leave = undefined;
      try { resolve(await work()); } catch (error) { reject(error); }
    });
  });

  /** Nothing else the Host knows of changes the folder meanwhile: no command of the round in the background, and no other round. */
  const byItself = (place: Place) => !(place.run && rounds.get(place.run)?.background) && ![...guards].some(([run, one]) => run !== place.run && one.folder === place.folder);
  /** The folder right before a check runs: what changed while it waited for its turn, or for the person, is not its doing. */
  const asItStands = async ({ batch, place, check, files }: Held) => {
    if (!batch) return;
    for (const file of check.pace === "file" ? files : batch.before.keys()) batch.before.set(file, await digestOf(place.folder, file));
    const state = check.pace !== "file" && byItself(place) ? await ports?.folderState?.(place.folder).catch(() => undefined) : undefined;
    batch.state = state instanceof Map ? state : undefined;
  };
  /**
   * The files a check of a reply left other than it found them. One that looks at the whole folder may change any of it, which can be told only while
   * nothing else works there; else only the files it was given are looked at. One of one file, that file.
   */
  const changedBy = async (held: Held): Promise<readonly string[]> => {
    const { batch, place, check } = held;
    if (!batch) return [];
    const now = check.pace !== "file" && batch.state && byItself(place) ? await ports?.folderState?.(place.folder).catch(() => undefined) : undefined, changed: string[] = [];
    const looked = now instanceof Map ? new Set([...batch.before.keys(), ...differences(batch.state!, now)]) : check.pace === "file" ? held.files : batch.before.keys();
    for (const file of looked) {
      const digest = await digestOf(place.folder, file);
      if (batch.before.has(file) && batch.before.get(file) === digest) continue;
      batch.before.set(file, digest); changed.push(file); batch.untold.add(file);
      if (place.run) rounds.get(place.run)?.by_checks.set(file, digest);
    }
    return changed;
  };

  /** The Host's word to the model of a round under way, read with the result of the step it is about. */
  const tell = async (run: string | undefined, prompt: OwnedPrompt, facts: Readonly<Record<string, unknown>>, forRound: { readonly this_round?: true } = {}) => {
    const active = run === undefined ? undefined : state.activeRuns.get(run);
    if (!active || !active.live() || !active.selectPrompt) return;
    await active.steer(hostNote(prompt, { source: "checks", ...facts }), prompt, { note: { notice: "host-note" }, ...forRound }).catch(() => undefined);
  };
  /** Said once a round, and to no later one: by then the person may have turned the check off, or put it right. */
  const tellOnce = async (run: string | undefined, about: string, prompt: OwnedPrompt, facts: Readonly<Record<string, unknown>>) => {
    const told = run === undefined ? undefined : rounds.get(run)?.told;
    if (!told || told.has(about)) return;
    told.add(about);
    await tell(run, prompt, facts, { this_round: true });
  };

  /** The process itself, within its own limit, and stopped when it is turned off. */
  const start = async (held: Held, request: CommandRequest, onProgress: Parameters<NodeHost["runCommand"]>[1]): Promise<CommandReceipt> => {
    held.command = request.commandId;
    held.refuse = undefined;
    if (held.place.run && request.commandId) rounds.get(held.place.run)?.commands.add(request.commandId);
    const launch = async (): Promise<CommandReceipt> => {
      if (!held.stopped && !held.asked && !isOn(held.place, held.check.check_id)) held.stopped = "turned-off";
      if (closed) held.stopped ??= "cancelled";
      if (!held.stopped) { await write(held, recordOf(held, { state: "running" })); await asItStands(held); }
      // Asked again after everything that takes time: what was turned off meanwhile had no process to stop yet.
      if (held.stopped) { await finish(held, resultOf(held, NOT_RUN)); return NOT_RUN; }
      const limit = held.check.timeout_ms, from = Date.now();
      let late = false;
      const timer = limit === undefined ? undefined : setTimeout(() => { late = true; if (request.commandId) void deps.node.cancelCommand(request.commandId).catch(() => undefined); }, Math.min(limit, LONGEST_TIMER));
      let receipt: CommandReceipt;
      try { receipt = await deps.node.runCommand(request, onProgress); }
      finally { clearTimeout(timer); }
      const ended: CommandReceipt = late && !held.stopped ? { ...receipt, exitCode: undefined, cancelled: false, timedOut: true } : receipt;
      const ms = Date.now() - from, changed = await changedBy(held), result = resultOf(held, ended);
      await finish(held, { ...result, ...(changed.length ? { changed: changed.slice(0, FILES_NAMED) } : {}), ms });
      if (result.state === "failed" && held.batch) await tellOnce(held.place.run, `check:${held.check.check_id}`, CHECKS_NOT_PASSED, { check: held.check.display_name, command: held.check.command });
      await tellChanged(held);
      // The runtime goes by the number alone, and what goes back to the model has to say the same as the record.
      if (result.state === "failed" && receipt.exitCode === 0) return { ...receipt, exitCode: STOPS };
      // The model reads the limit as the check's own; the runtime's words for its own limit would name another number.
      return late && !held.stopped ? { ...receipt, exitCode: TIMED_OUT, cancelled: false, timedOut: false,
        stderr: [receipt.stderr, fillPrompt(TOOL_PROMPTS.checksLate.body, { seconds: Math.round(limit! / 100) / 10 })].filter(Boolean).join("\n") } : receipt;
    };
    // One the person tries by hand is theirs to stop, and keeps nobody's work waiting for it.
    return held.check.when === "after-changes" && !held.asked ? inTurn(held, launch) : launch();
  };

  const commandOf = (held: Held, facts: Readonly<Record<string, unknown>>, file?: string) => {
    const stdin = checkInput(held.check, factsOf(held, facts), file);
    waiting.set(held.id, held);
    return { ...checkProgram(held.check), argv: [...checkProgram(held.check).argv], cwd: ".", stdin };
  };

  /** The model is told of files its checks changed under it: once for each check, when it has gone over all its files, and before the next one is asked about. */
  const tellChanged = async ({ batch, check }: Pick<Held, "batch" | "check">, whole = false) => {
    if (!batch?.untold.size || !whole && batch.held.some(one => one.check === check && !one.over)) return;
    const files = [...batch.untold];
    batch.untold.clear();
    await tell(batch.place.run, CHECKS_CHANGED_FILES, { files });
  };

  /** What of a finished reply's checks never started was refused or let go. */
  const closeBatch = async (memo: RoundMemory) => {
    const batch = memo.batch;
    if (!batch || batch.closed) return;
    batch.closed = true;
    memo.batch = undefined;
    for (const held of batch.held) { waiting.delete(held.id); if (!held.over) await finish(held, { state: "not-run", reason: held.stopped ?? "not-started" }); }
    if (batch.held.length) await tellChanged({ batch, check: batch.held[0]!.check }, true);
  };

  const loosened = (check: AgentCheck, manifests: readonly string[]) => manifests.length && runsPackageScript(check.command) ? { loosened_by: manifests } : {};
  const matches = (check: AgentCheck, file: string) => !check.files?.length || check.files.some(ending => file.endsWith(ending));

  /** What commands of this reply changed, by the folder before and after them, or why this folder cannot be compared. */
  const changedByCommands = async (place: Place, memo: RoundMemory): Promise<readonly string[] | "no-git" | "unknown"> => {
    const before = await memo.state, now = before === "no-git" ? before : await ports?.folderState?.(place.folder).catch(() => undefined);
    // A command in the background goes on changing files: what it does before the next look counts from here.
    memo.state = Promise.resolve(now); memo.stale = !memo.background;
    if (now === "no-git") return "no-git";
    if (!before || before === "no-git" || !now) return "unknown";
    const changed: string[] = [];
    // What a check left as it stands is the check's doing and sets off no other.
    for (const file of differences(before, now)) if (!memo.by_checks.has(file) || memo.by_checks.get(file) !== await digestOf(place.folder, file)) changed.push(file);
    return changed;
  };

  /** What was found of a file that is no longer there is about nothing any more. */
  const letGo = async (place: Place, files: readonly string[]) => {
    const missing = new Set((await Promise.all(files.map(async file => await lstat(join(place.folder, file)).then(() => [], () => [file])))).flat());
    if (!missing.size || !place.run) return;
    await index.update(place.session, saved => {
      const attempt = saved.attempts.find(item => item.run_id === place.run);
      if (attempt?.checks?.runs.some(one => one.pace === "file" && !one.gone && missing.has(one.files[0] ?? ""))) attempt.checks = { ...attempt.checks, runs: attempt.checks.runs.map(one => one.pace === "file" && missing.has(one.files[0] ?? "") ? { ...one, gone: true as const } : one) };
    });
  };

  const landedLook = ({ session, run, folder }: Place) => createLandedLook({ lookOf: id => state.landedLooks.get(id), record: one => writeDown({ session, run }, one),
    left: async () => { const all = (await index.read(session))?.attempts ?? []; return leftStanding(all.slice(0, all.findIndex(one => one.run_id === run)).flatMap(one => one.looked_at && one.frozen.directory?.canonical_path === folder ? [one.looked_at] : [])); },
    keep: now => index.update(session, saved => { const attempt = saved.attempts.find(one => one.run_id === run); if (attempt) attempt.looked_at = now; }),
    tell: facts => tell(run, ERRORS_STAND, facts, { this_round: true }) }, session);

  const resolver = (given: { readonly beforeDispatch?: () => void | Promise<void> }): ResolveBatchChecks => async about => {
    const checks = await resolve(given, about);
    // With none of the person's to wait for, what the reply left is looked at now.
    if (!("length" in checks && checks.length) && about.run) rounds.get(about.run.id)?.landed?.look();
    return checks;
  };
  const resolve = async (given: { readonly beforeDispatch?: () => void | Promise<void> }, about: BatchCheckContext): ReturnType<ResolveBatchChecks> => {
    const session = about.session?.id, run = about.run?.id;
    if (!session || !run) return [];
    const memo = memory(run), select = state.activeRuns.get(run)?.selectPrompt;
    await closeBatch(memo);
    try { await given.beforeDispatch?.(); } catch { return { unchecked: toolReply(TOOL_PROMPTS.checksRound, select) }; }
    const place = await placeOf(session, run);
    if (!place) return await hadChecks(session) ? { unchecked: toolReply(TOOL_PROMPTS.checksWorkspace, select) } : [];
    const callId = about.receiptKeyOf(0).replace(/:checks:\d+$/u, "");
    if (about.changes.length || about.commands) (memo.landed ??= landedLook(place)).landed(callId);
    const { on, lost, waits } = await checksOf(place), checks = on("after-changes"), unread = lost("PostToolUse");
    // The folder is gone through only where something looks at it, or waits for the person to say it may.
    const told = !about.commands && !memo.background || !checks.length && !waits && !unread.length ? [] : await changedByCommands(place, memo), byCommands = typeof told === "string" ? [] : told, blind = typeof told === "string" ? told : undefined;
    const files = [...new Set([...about.changes.map(change => posix.normalize(change.path)), ...byCommands])];
    for (const file of files) memo.touched.add(file);
    for (const file of byCommands) memo.by_commands.add(file);
    await letGo(place, byCommands);
    // Asked for as long as the round has changed anything, or may have, and not only by the reply that did.
    const unseen = memo.touched.size || blind ? waits : 0;
    await mark(place, { unseen, blind, by_commands: [...memo.by_commands] });
    await markAbove(place, { unseen, blind, by_commands: [...memo.touched] });
    if (unread.length && !memo.unread && (files.length || blind)) {
      memo.unread = true;
      for (const one of unread) await finish(hold(place, seenCheck(one), { files }), { state: "not-run", reason: "file-unreadable" });
    }
    if (!files.length || !checks.length) return [];
    about.signal.throwIfAborted();
    const batch: Batch = { place, held: [], before: new Map(await Promise.all(files.map(async file => [file, await digestOf(place.folder, file)] as const))), untold: new Set(), closed: false };
    memo.batch = batch;
    const manifests = [...memo.touched].filter(file => posix.basename(file) === "package.json"), commands: CheckCommand[] = [];
    const add = (check: AgentCheck, looked: readonly string[], file?: string) => {
      const held = hold(place, check, { files: looked, batch, ...loosened(check, manifests) });
      const command = commandOf(held, { tool_name: "Edit", tool_input: file === undefined ? {} : { file_path: join(place.folder, file) }, files: looked.map(one => join(place.folder, one)) }, file);
      batch.held.push(Object.assign(held, { call_id: about.receiptKeyOf(commands.length).replace(/:checks:\d+$/u, "") }));
      commands.push(command);
    };
    for (const check of checks) {
      const looked = files.filter(file => matches(check, file));
      if (check.pace !== "file") { if (looked.length) add(check, looked); continue; }
      // A file that is gone again is nothing a check of one file can read.
      for (const file of looked) if (batch.before.get(file) !== undefined) add(check, [file], file);
    }
    return commands;
  };

  /** A command in the background changed files after the last reply that was checked. There is no reply left to check them with, and that is said. */
  const leftBehind = async (place: Place, memo: RoundMemory) => {
    const { on, lost, waits } = await checksOf(place), looks = on("after-changes").length > 0 || lost("PostToolUse").length > 0;
    if (!looks && !waits) return;
    const told = await changedByCommands(place, memo);
    if (typeof told !== "string" && !told.length) return;
    for (const file of typeof told === "string" ? [] : told) { memo.touched.add(file); memo.by_commands.add(file); }
    const said = { unseen: waits, ...(typeof told === "string" ? { blind: told } : looks ? { blind: "background" as const } : {}) };
    await mark(place, { ...said, by_commands: [...memo.by_commands] });
    await markAbove(place, { ...said, by_commands: [...memo.touched] });
  };

  /** Whether a round that has lost its folder had anything looking at it: only then is there something to tell the model. */
  const hadChecks = async (session: string) => Boolean((await index.read(session))?.attempts.at(-1)?.checks?.runs.length);

  type Said = { readonly unseen: number; readonly blind?: AgentRoundChecks["blind"]; readonly by_commands: readonly string[] };
  const mark = async (place: Pick<Place, "session" | "run">, said: Said) => {
    if (!place.run) return;
    // Kept only while there is something to make up for. More than can be named is said to be unknown, never left out in silence.
    const { unseen } = said, by_commands = unseen ? said.by_commands.slice(0, COMMAND_FILES_KEPT) : [], blind = said.blind ?? (unseen && said.by_commands.length > COMMAND_FILES_KEPT ? "unknown" : undefined);
    let now: AgentRoundChecks | undefined;
    await index.update(place.session, saved => {
      const attempt = saved.attempts.find(item => item.run_id === place.run), checks = attempt?.checks;
      if (!attempt || (checks?.unseen ?? 0) === unseen && (!blind || checks?.blind) && (checks?.by_commands?.length ?? 0) === by_commands.length) return;
      // The same record says both what ran and what did not, so it is written only when it says something else.
      const { unseen: _was, by_commands: _files, ...held } = checks ?? { runs: [] };
      attempt.checks = { ...held, ...(unseen ? { unseen } : {}), ...(blind && !held.blind ? { blind } : {}), ...(by_commands.length ? { by_commands } : {}) };
      now = structuredClone(attempt.checks);
    });
    if (now) for (const listen of state.checkListeners) listen(place.run, now);
  };
  /** The same for the round that handed the work out, whose page is the one the person looks at: what a sub-task of it changed is part of what it changed. */
  const markAbove = async (place: Place, said: Said) => {
    if (!place.parent || !said.unseen && !said.blind) return;
    const { session_id: session, run_id: run } = place.parent, memo = rounds.get(run), saved = await index.read(session), checks = saved?.attempts.find(item => item.run_id === run)?.checks;
    const by_commands = [...new Set([...checks?.by_commands ?? [], ...said.by_commands])];
    for (const file of said.by_commands) { memo?.touched.add(file); memo?.by_commands.add(file); }
    await mark({ session, run }, { unseen: Math.max(checks?.unseen ?? 0, said.unseen), blind: said.blind, by_commands });
    if (saved?.parent_run) await markAbove({ ...place, session, run, parent: saved.parent_run }, { ...said, by_commands });
  };

  /** One check outside a reply's own checks, through the same review and chain. Answers what it came to; it never throws for the command's sake. */
  const runAlone = async (held: Held, root: ExactRef<"authorized-root">, facts: Readonly<Record<string, unknown>>, file?: string): Promise<AgentCheckRun> => {
    const runtime = deps.runtime(), { place } = held;
    try {
      // One beside the round has its own end: the round may be over before it is. Only where each run is asked does it need the round, whose card asks.
      const unasked = deps.sandboxed() && !place.each;
      const live = !(held.apart && unasked) && place.run !== undefined && state.activeRuns.get(place.run)?.live() === true;
      const { signal } = held;
      // It may have been stopped while the folder was still being read for this one.
      if (signal?.aborted || held.step?.aborted || !held.apart && place.run && rounds.get(place.run)?.stopping) held.stopped ??= "cancelled";
      // With no live round there is no card: only a working sandbox without per-change review can answer from the standing toggle (S-42, D-28).
      // Beside a live round there is: only that it is still on and the round still going is asked again here.
      const allowed = () => !held.stopped && (held.asked === true || (live ? state.activeRuns.get(place.run!)?.live() === true : unasked) && isOn(place, held.check.check_id));
      const assertAllowed = () => { if (!allowed()) { held.stopped ??= live || unasked ? "turned-off" : deps.sandboxed() ? "nobody-to-ask" : "no-sandbox"; throw new Error("The check may not run now"); } };
      if (!live || held.apart) assertAllowed();
      const mutator = runtime.createMutator({ rootRef: root, mode: "build", ...(live ? { sessionId: place.session, runId: () => place.run } : {}) });
      const plan = mutator.prepareCommand({ ...commandOf(held, facts, file), operationKey: `molis-check:${held.id}` });
      const ended = () => { void stop(held, "cancelled"); void mutator.cancelCommand(plan.commandId).catch(() => undefined); };
      signal?.addEventListener("abort", ended, { once: true });
      const go = async () => mutator.runCommand(plan, await runtime.readClock(), { awaitApproval: async effect => {
        const pending = effect.pending;
        if (!pending) throw new Error("A check's command waits for nobody");
        if (held.stopped) throw new Error("The check may not run now");
        if (live) await deps.mirror({ ...pending.ref }, place.session, place.run!);
        else await runtime.effects.answer(pending.ref, { kind: "effect-approval", answer: "allow" }, { assertBeforeAnswer: assertAllowed });
        return runtime.effects.waitForDecision(effect.ref, signal);
      } });
      try {
        if (live && !held.apart) await go();
        else { assertAllowed(); await deps.dispatch(assertAllowed, go); }
      } finally { signal?.removeEventListener("abort", ended); }
      return held.over ?? await finish(held, { state: "not-run", reason: held.stopped ?? "not-started" });
    } catch {
      return held.over ?? await finish(held, { state: "not-run", reason: held.stopped ?? "not-started" });
    } finally { waiting.delete(held.id); }
  };

  /** The step as Claude Code's hooks know it: a file by its whole path, a command as one line. */
  const stepFacts = (place: Place, tool: string, input: unknown) => {
    const given = isRecord(input) ? input : {}, name = hookToolName(tool)!;
    if (name === "Bash") {
      const words = [given.executable, ...Array.isArray(given.argv) ? given.argv : []].filter((word): word is string => typeof word === "string");
      return { facts: { tool_name: name, tool_input: { command: words.map(shellWord).join(" ") } }, files: [] };
    }
    const file = typeof given.path === "string" ? posix.normalize(given.path) : undefined, file_path = file === undefined ? undefined : posix.isAbsolute(file) ? file : join(place.folder, file);
    return { file, files: file === undefined ? [] : [file], facts: { tool_name: name, tool_input: name === "Write" ? { file_path, content: given.text } : { file_path, old_string: given.find, new_string: given.replace } } };
  };

  /** The runtime refuses the write of a kept file by itself and says no more than that: why, and who can change it, is said here, ahead of the refusal. */
  const tellKept = async ({ project, folder }: Place, run: string, file: string, whole: string) => {
    const at = (path: string, kept: string) => path === kept || path.startsWith(`${kept}/`);
    // Of this folder alone: what is kept in another is no business of this conversation, and the runtime refuses that for being outside.
    const paths = [whole, await realpath(whole).catch(() => whole)].filter(path => at(path, folder));
    // As the runtime compares them: a kept link stands for what it leads to as well.
    const files = await Promise.all([...keptFiles()].map(async ([one, checks]) => [[one, await realpath(one).catch(() => one)], checks] as const));
    const kept = files.filter(([places]) => paths.some(path => places.some(one => at(path, one)))), by = kept.flatMap(([, checks]) => checks);
    if (kept.length) await tellOnce(run, `file:${whole}`, CHECKS_KEPT_FILE, { file, checks: [...new Set(by.flatMap(one => one.project === project ? [one.name] : []))], ...(by.some(one => one.project !== project) ? { another_project: true } : {}) });
  };

  const beforeStep = async (context: HookContext): Promise<HookVerdict> => {
    const { toolName, origin, input, signal } = context, allow = { kind: "allow" as const };
    if (!origin?.session || !origin.run || !hookToolName(toolName)) return allow;
    const memo = memory(origin.run);
    await closeBatch(memo);
    const place = await placeOf(origin.session, origin.run), prompts = state.activeRuns.get(origin.run)?.selectPrompt;
    if (!place) {
      // The folder was taken back while the round goes on. What looked at such steps there can no longer say anything of this one, so it is held.
      const was = guards.get(origin.run);
      if (!was || !(await checksOf(was)).on("before-step").some(check => looksAtStep(check, toolName!))) return allow;
      if (origin.toolCall) memo.held.add(origin.toolCall);
      return { kind: "deny", why: toolReply(TOOL_PROMPTS.checksWorkspace, prompts) };
    }
    // Nothing is changed before it is known what may not be: a round whose start could not read that asks again here, and is refused while it cannot.
    await guard(place, origin.run);
    if (toolName === "start-command") memo.background = true;
    const first = await checksOf(place), { on, waits, lost } = first;
    if (hookToolName(toolName) === "Bash" && ports?.folderState && (memo.stale || !memo.state) && (waits || on("after-changes").length || lost("PostToolUse").length)) {
      // What this command changes is read off the folder as it stands before it.
      memo.stale = false;
      await (memo.state = ports.folderState(place.folder).catch(() => undefined));
    }
    const { facts, files, file } = stepFacts(place, toolName!, input), select = prompts;
    if (file !== undefined) await tellKept(place, origin.run, file, facts.tool_input.file_path!);
    const about = { files, ...(origin.toolCall ? { call_id: origin.toolCall } : {}), ...(signal ? { step: signal } : {}) }, holds = ({ display_name }: Pick<AgentCheck, "display_name">, reason: AgentCheckReason): HookVerdict => {
      if (origin.toolCall) memo.held.add(origin.toolCall);
      return { kind: "deny", why: fillPrompt(toolReply(TOOL_PROMPTS.checksHeld, select), { name: display_name, reason }) };
    };
    let asks: string | undefined;
    // Read before each, for the person may turn one off, or make another of it, while an earlier one runs or is asked about: the step goes by those that are
    // on once all of them have looked. One turned off holds nothing, wherever it had got to.
    const looked = new Set<string>();
    for (let now = first; ; now = await checksOf(place)) {
      const unread = now.lost("PreToolUse").find(one => looksAtStep(one, toolName!)), check = now.on("before-step").find(one => !looked.has(one.check_id) && looksAtStep(one, toolName!));
      // A guard the person turned on does not stop guarding because its file cannot be read: whether the step may go on is what nobody can say now (S-42).
      if (unread) {
        const guard = seenCheck(unread);
        await finish(hold(place, guard, about), { state: "not-run", reason: "file-unreadable" });
        return holds(guard, "file-unreadable");
      }
      if (!check) break;
      looked.add(check.check_id);
      const held = hold(place, check, about), root = state.runRoots.get(origin.run), run = await (root ? runAlone(held, root, facts, file) : atOwnRoot(place, own => runAlone(held, own, facts, file)));
      if (origin.toolCall && run.state === "stopped-step") memo.held.add(origin.toolCall);
      if (run.state === "stopped-step") return { kind: "deny", why: fillPrompt(toolReply(TOOL_PROMPTS.checksStopped, select), { name: check.display_name, said: run.output ?? "" }) };
      // Turned on again by the time the others have looked, it is asked after all.
      if (run.state === "not-run" && run.reason === "turned-off") { looked.delete(check.check_id); continue; }
      if (run.state === "not-run") return holds(check, run.reason ?? "not-started");
      if (held.asks !== undefined) asks ??= held.asks || check.display_name;
    }
    if (asks === undefined) return allow;
    // The person is asked even where the folder or a standing allow would have answered: that is what the script asked for.
    if (origin.toolCall) state.askedSteps.add(`${origin.run}\0${origin.toolCall}`);
    return { kind: "ask", why: asks };
  };

  /** Roots taken for checks outside a round's own, and whom what runs there answers to: the network asks by the root. */
  const roots = new Map<string, Place>();
  const atOwnRoot = async <T>(place: Place, work: (root: ExactRef<"authorized-root">) => Promise<T>): Promise<T> => {
    const root = (await deps.runtime().workspace.authorize({ path: place.folder })).ref;
    roots.set(root.id, place);
    try { return await work(root); } finally { roots.delete(root.id); }
  };

  /** Runs what the person has at a moment the AI is not held to; nothing waits for it and nothing comes of it for the model. */
  const onlyRun = async (place: Place, when: "step-failed" | "conversation" | "stopped", facts: Readonly<Record<string, unknown>>, fits: (check: AgentCheck) => boolean = () => true) => {
    const checks = (await checksOf(place)).on(when).filter(fits);
    // Another AI that looks over the work of a conversation is none the person has: what becomes of it is no moment of theirs.
    if (!checks.length || (await index.read(place.session))?.looks_over) return;
    // At a root of its own, for a round whose role only reads was given one nothing may be started at.
    await atOwnRoot(place, async root => {
      for (const check of checks) {
        // Asked before each: the folder may be taken back from the project while an earlier one runs.
        if (closed || ports?.workspaceAt && await ports.workspaceAt(place.project, place.folder).catch(() => undefined) !== place.workspace) return;
        if (isOn(place, check.check_id)) await runAlone(hold(place, check, { files: [], apart: true }), root, facts);
      }
    });
  };
  /** The folders of live rounds, and every folder the person keeps checks of with what each project keeps there: what may not change is asked for in one tick. */
  const guards = new Map<string, Place>();
  interface Watched { readonly folders: Set<string>; readonly projects: Map<string, KeptChecks> }
  let watched = new Map<string, Watched>(), known: Promise<void> | undefined, edits = 0;
  /** Read again at each round's start, for folders come and go. What the person changes meanwhile is read over again, never written over. */
  const learn = () => known ??= (async () => {
    for (let from = -1; from !== edits;) {
      from = edits;
      const next = new Map<string, Watched>(), places = new Map<string, ReadonlyMap<string, string>>();
      for (const { project, workspace, kept: held } of await kept().all()) {
        // Another project whose folders cannot be listed now keeps those known of it: it does not stop the work here.
        if (!places.has(project)) places.set(project, new Map((await Promise.resolve(ports?.foldersOf?.(project)).catch(() => undefined) ?? []).map(one => [one.workspace_id, one.canonical_path])));
        const one = next.get(workspace) ?? { folders: new Set(watched.get(workspace)?.folders), projects: new Map() }, folder = places.get(project)!.get(workspace);
        if (folder) { one.folders.clear(); one.folders.add(folder); }
        one.projects.set(project, held);
        next.set(workspace, one);
      }
      if (from === edits) watched = next;
    }
  })().catch(error => { known = undefined; throw error; });
  interface KeptFor { readonly project: string; readonly name: string }
  /**
   * What no tool and no command of an AI may change, each with the checks it is kept for: the `hooks.json` of every folder a round works in or the
   * person keeps checks of, and the scripts the checks that are on there name. Not only of the folder a round works in: it may reach one that stands
   * inside, or one it asks to write.
   */
  const keptFiles = (): ReadonlyMap<string, readonly KeptFor[]> => {
    const files = new Map<string, KeptFor[]>(), places = new Map<string, Set<string>>([...watched].map(([workspace, { folders }]) => [workspace, new Set(folders)]));
    const keep = (path: string, ...by: KeptFor[]) => { files.set(path, [...files.get(path) ?? [], ...by]); };
    for (const { workspace, folder } of guards.values()) places.set(workspace, (places.get(workspace) ?? new Set()).add(folder));
    for (const [workspace, folders] of places) for (const folder of folders) {
      keep(join(folder, MOLIS_HOOKS_FILE));
      const there = repositoryChecksNow(folder).hooks.map(hook => hook.check);
      // The allow is each project's own, and the script is the same file for all of them. What was seen counts too: its file may be broken right now.
      for (const [project, { own, seen }] of watched.get(workspace)?.projects ?? []) for (const check of [...own, ...seen, ...there]) {
        if (isOn({ project, workspace }, check.check_id)) for (const script of scriptPathsNow(check.command, folder)) keep(script, { project, name: check.display_name });
      }
    }
    return files;
  };
  const guard = async (place: Place, run: string) => {
    if (rounds.has(run)) guards.set(run, place);
    await learn();
  };
  /** Runs under way that make up for what a round had changed before the person turned its checks on. */
  const catching = new Map<string, { readonly checks: ReadonlySet<string>; readonly done: Promise<void> }>();
  const alone = new Set<Promise<unknown>>();
  const aside = (work: Promise<unknown>) => { const done = work.catch(() => undefined).finally(() => alone.delete(done)); alone.add(done); };

  /** Whether the reply of a round waits for this one. A sub-task it does not wait for, sent to the background or still in line, goes on where only the reply is stopped. */
  const waitedFor = (above: string, run: string) => {
    const child = deps.runtime().subagents.list().find(one => one.run.id === run), under = `${child?.parent}.`;
    return child !== undefined && [...rounds.get(above)?.attended.values() ?? []].includes(child.key.startsWith(under) ? child.key.slice(under.length) : child.key);
  };
  const worksFor = (run: string, above: string, replyOnly: boolean): boolean => {
    const parent = guards.get(run)?.parent?.run_id;
    return parent !== undefined && (parent === above ? !replyOnly || waitedFor(above, run) : worksFor(parent, above, replyOnly));
  };
  /** What looks at a round's changes and steps ends with it, and with what works for it; what only runs beside a round goes on to its own end. */
  const endFor = (over: (run: string) => boolean) => { for (const held of waiting.values()) if (held.place.run && over(held.place.run) && !held.apart && !held.over) void stop(held, "cancelled"); };
  const stopped = (run: string, replyOnly: boolean) => {
    const over = new Set([...rounds.keys()].filter(one => one === run || worksFor(one, run, replyOnly)));
    for (const one of over) rounds.get(one)!.stopping = true;
    endFor(one => one === run || over.has(one));
  };
  const deaf = onStopping(stopped);
  const unwatch = permissions.onRevoked((event, waitUntil) => {
    const gone = checkOfRevoked(event);
    if (!gone) return;
    for (const held of waiting.values()) if (held.place.workspace === gone.workspaceId && gone.of(held.place.project) && held.check.check_id === gone.check_id && !held.asked && !held.over) {
      const ended = stop(held, "turned-off").then(() => undefined);
      waitUntil?.(ended);
    }
  });

  return {
    get store() { return kept(); },
    async worksIn(session: string, run: string) { const place = await placeOf(session, run); return place && { workspace_id: place.workspace, folder: place.folder }; },
    register(runtime: Runtime) {
      runtime.hooks.register({ id: "molis-checks-before", event: "tool-before", blocking: true, timeoutMs: Infinity, handler: beforeStep });
      runtime.hooks.register({ id: "molis-checks-stopped", event: "session-stop-failed", handler: ({ origin, input }) => {
        const code = isRecord(input) ? input.code : undefined;
        if (origin?.session && origin.run) aside(placeOf(origin.session, origin.run).then(place => place && onlyRun(place, "stopped", { error: typeof code === "string" ? code : "" })));
        return { kind: "allow" };
      } });
    },
    /** The round's own stream, for the steps that did not come off: one that came back as a failure, or a command that ended with anything but 0. */
    observe(session: string, run: string, event: ModelEvent) {
      const memo = rounds.get(run);
      if (!memo) return;
      // Out of time it is over at once, and the runtime ends every sub-task of it by itself: whatever still looks at their steps ends too.
      if (event.type === "failed" && event.error.budgetKind === "duration") stopped(run, false);
      if (event.type === "tool-call" && event.call.name === "dispatch-subagent" && isRecord(event.call.input) && event.call.input.background !== true && event.call.input.yield !== true && typeof event.call.input.idempotencyKey === "string") memo.attended.set(event.call.id, event.call.input.idempotencyKey);
      if (event.type === "tool-result") memo.attended.delete(event.callId);
      if (event.type === "tool-call") { if (hookToolName(event.call.name)) memo.calls.set(event.call.id, { name: event.call.name, input: event.call.input }); return; }
      // What came off is asked about no more; what a command came to is told by its receipt.
      if (event.type === "tool-result" && event.outcome !== "failed" && hookToolName(memo.calls.get(event.callId)?.name) !== "Bash") memo.calls.delete(event.callId);
      const callId = event.type === "tool-result" && event.outcome === "failed" && !event.deniedBy || event.type === "command-receipt" && !memo.commands.has(event.commandId) ? event.callId : undefined;
      const step = callId === undefined ? undefined : memo.calls.get(callId);
      if (!step || memo.held.has(callId!)) return;
      memo.calls.delete(callId!);
      aside((async () => {
        const ended = event.type === "command-receipt" ? await commandEnd(event.receiptRef) : undefined;
        if (ended === 0 || event.type === "command-receipt" && ended === undefined) return;
        const place = await placeOf(session, run);
        if (!place) return;
        await onlyRun(place, "step-failed", { ...stepFacts(place, step.name, step.input).facts, tool_use_id: callId, error: event.type === "tool-result" ? event.errorCode ?? "" : `exit ${ended}` }, check => looksAtStep(check, step.name));
      })());
    },
    /** The runtime's commands with the person's checks among them known again by what they read. */
    host: {
      runCommand(request: CommandRequest, onProgress: Parameters<NodeHost["runCommand"]>[1]) {
        const id = checkRunOf(request.stdin), held = id === undefined ? undefined : waiting.get(id);
        return held ? start(held, request, onProgress) : deps.node.runCommand(request, onProgress);
      },
      async cancelCommand(commandId: string) {
        for (const held of waiting.values()) if (held.command === commandId && !held.over) return stop(held, "cancelled");
        return deps.node.cancelCommand(commandId);
      },
    },
    /** Given to the runtime for a round that works in a folder, and to the children it hands work to. */
    resolver,
    /**
     * Whether a command the person is about to be asked about is a check that is not to run any more: turned off by now, or of a round being stopped. Then
     * its wait is over here, and nobody is asked. While they are asked about any other, turning it off or stopping the round ends the wait the same way.
     */
    async withdrawn(pending: ProloguePendingRef, stdin: unknown): Promise<boolean> {
      const id = checkRunOf(stdin), held = id === undefined ? undefined : waiting.get(id);
      if (!held || held.over) return false;
      if (!held.apart && held.place.run && rounds.get(held.place.run)?.stopping) held.stopped ??= "cancelled";
      if (!held.asked && !isOn(held.place, held.check.check_id)) held.stopped ??= "turned-off";
      held.refuse = () => deps.refuse(pending);
      return held.stopped !== undefined && stop(held, held.stopped);
    },
    /** The check a command under review is, and what the person allowed by turning it on: read from the plan the runtime published. */
    async review(review: { readonly kind?: unknown; readonly stdin?: unknown; readonly executable?: unknown; readonly argv?: unknown; readonly cwd?: unknown; readonly escalate?: unknown; readonly grants?: unknown }, mayKeep: boolean): Promise<{ readonly check: Pick<AgentCheck, "display_name" | "command" | "when">; readonly permission?: ReviewPermission } | undefined> {
      const id = checkRunOf(review.stdin), held = id === undefined ? undefined : waiting.get(id);
      if (!held || review.kind !== WORKSPACE_COMMAND_KIND) return undefined;
      const { check, place } = held, program = checkProgram(check);
      const same = review.executable === program.executable && JSON.stringify(review.argv) === JSON.stringify(program.argv) && review.cwd === "." && review.escalate === false && review.grants === undefined;
      return same ? { check, ...(mayKeep ? { permission: checkPermission(place.project, place.workspace, place.folder, check) } : {}) } : undefined;
    },
    readOnlyPaths: (): readonly string[] => [...keptFiles().keys()],
    /** What a project keeps of a folder changed: every round goes by it from now on. */
    changed({ project_id, workspace_id, folder }: { readonly project_id: string; readonly workspace_id: string; readonly folder: string }, now: KeptChecks) {
      edits += 1;
      const one = watched.get(workspace_id) ?? { folders: new Set([folder]), projects: new Map() };
      one.projects.set(project_id, now);
      watched.set(workspace_id, one);
    },
    /** Whom what runs at a root taken for a check answers to. */
    rootFor: (rootId: string): Pick<Place, "project" | "session"> | undefined => roots.get(rootId),
    catching: (run: string): boolean => catching.has(run),
    /** Whom a check's own command answers to: its conversation, or, run by hand, only the project. */
    startedFor(commandId: string | undefined): Pick<Place, "project" | "session"> | undefined {
      for (const held of waiting.values()) if (commandId !== undefined && held.command === commandId) return held.place;
      return undefined;
    },
    /** A round begins: from here on its folder's hooks are kept from it, and the first of a conversation runs what the person has for that. */
    async roundStarted(session: string, run: string) {
      // Known before anything is waited for, so nothing of its stream goes unheard.
      memory(run);
      const saved = await index.read(session), first = saved?.attempts.length === 1 && !saved.parent_run && !saved.continues && !saved.forked_from;
      const place = await placeOf(session, run);
      if (!place) return;
      known = undefined;
      await guard(place, run);
      if (first) aside(onlyRun(place, "conversation", { source: "startup" }, check => check.edge !== "end"));
    },
    async roundEnded(run: string) {
      const memo = rounds.get(run);
      rounds.delete(run);
      memo?.landed?.close();
      for (const step of state.askedSteps) if (step.startsWith(`${run}\0`)) state.askedSteps.delete(step);
      const place = guards.get(run);
      guards.delete(run);
      if (memo) await closeBatch(memo);
      if (memo?.background && place) aside(leftBehind(place, memo));
    },
    /** Waits until what the round wrote has been looked at where it landed. Whether the model was told of an error just now, and so goes on. */
    async looked(run: string): Promise<boolean> { return await rounds.get(run)?.landed?.settled() ?? false; },
    /** A conversation ended: its last tab was closed, or it was archived or deleted. Said once, until it is taken up again. */
    async conversationEnded(session: string) {
      const saved = await index.read(session), rounds = saved?.attempts.length ?? 0, last = saved?.attempts.at(-1);
      const place = last?.run_id && saved!.checks_ended !== rounds ? await placeOf(session, last.run_id) : undefined;
      if (!place) return;
      await index.update(session, now => { now.checks_ended = rounds; });
      const { run: _run, ...at } = place;
      aside(onlyRun(at, "conversation", { hook_event_name: "SessionEnd", reason: "other" }, check => check.edge !== "start"));
    },
    /** The person runs one now, on or not: their press is the yes for this one run. */
    async tryOnce(place: Omit<Place, "session" | "run">, check: AgentCheck, files: readonly string[], signal?: AbortSignal): Promise<AgentCheckRun> {
      const file = files[0], looked = check.pace === "file" ? files.slice(0, 1) : files, at: Place = { ...place, session: "" };
      const facts = check.when === "before-step" ? { tool_name: "Write", tool_input: { file_path: join(place.folder, file ?? "README.md"), content: "" } }
        : check.when === "after-changes" ? { tool_name: "Edit", tool_input: file === undefined ? {} : { file_path: join(place.folder, file) }, files: looked.map(one => join(place.folder, one)) } : {};
      return atOwnRoot(at, root => runAlone(hold(at, check, { files: looked, asked: true, ...(signal ? { signal } : {}) }), root, facts, check.pace === "file" ? file : undefined));
    },
    /**
     * What a finished round changed, looked at by the checks the person just turned on. Written to that round. Without a working sandbox or where
     * each change asks the person, no process is auto-approved silently: each records `not-run` (`no-sandbox` / `nobody-to-ask`, S-42, D-28).
     * A second ask waits for the first.
     */
    async catchUp(session: string, run: string, files: readonly string[], turnedOn: readonly string[]): Promise<void> {
      let ids = turnedOn;
      for (let going = catching.get(run); going; going = catching.get(run)) { const { checks, done } = going; await done.catch(() => undefined); ids = ids.filter(id => !checks.has(id)); }
      if (!ids.length) return;
      const work = async () => {
        const place = await placeOf(session, run);
        if (!place) return;
        const manifests = files.filter(file => posix.basename(file) === "package.json"), checks = files.length ? (await checksOf(place)).on("after-changes").filter(check => ids.includes(check.check_id)) : [];
        if (checks.length) await atOwnRoot(place, async root => {
          for (const check of checks) {
            const looked = files.filter(file => matches(check, file)), there = check.pace === "file" ? (await Promise.all(looked.map(async file => await digestOf(place.folder, file) === undefined ? [] : [[file]]))).flat() : looked.length ? [looked] : [];
            for (const some of there) {
              // Asked before each: the folder may be taken back from the project while an earlier one runs.
              if (closed || !await placeOf(session, run)) return;
              const file = check.pace === "file" ? some[0] : undefined;
              await runAlone(hold(place, check, { files: some, ...loosened(check, manifests) }), root, { tool_name: "Edit", tool_input: file === undefined ? {} : { file_path: join(place.folder, file) }, files: some.map(one => join(place.folder, one)) }, file);
            }
          }
        });
        // Said last: a page that reads the round meanwhile would take the question for answered and look no further for what came of it.
        if (!closed) await mark(place, { unseen: 0, by_commands: [] });
      };
      const done = work().finally(() => catching.delete(run));
      catching.set(run, { checks: new Set(ids), done });
      await done;
    },
    async close() {
      closed = true;
      unwatch();
      deaf();
      for (const held of waiting.values()) if (!held.over) void stop(held, "cancelled");
      await Promise.all(alone);
    },
  };
}

const differences = (before: FolderState, now: FolderState): string[] => [...new Set([...before.keys(), ...now.keys()])].filter(file => before.get(file) !== now.get(file));

/** What a check that passed wrote is shown nowhere; of the others, the newest keep theirs. The whole of each stands in its receipt. */
function boundOutputs(runs: readonly AgentCheckRun[]): readonly AgentCheckRun[] {
  let left: number = AGENT_CHECK_LIMITS.outputs;
  return [...runs].reverse().map(run => {
    if (run.output === undefined || run.state !== "passed" && left-- > 0) return run;
    const { output: _output, ...rest } = run;
    return rest;
  }).reverse();
}

/** The most files changed by commands a round's record names, against one that grows without end (L5). */
const COMMAND_FILES_KEPT = 500;
/** How many of a check's files its record names; the count is the whole. */
const FILES_NAMED = 50;
const lastOf = ({ state, reason, exit_code, output, changed, at, ms, files }: AgentCheckRun): AgentCheckLast => ({ state, ...(reason ? { reason } : {}), ...(exit_code === undefined ? {} : { exit_code }), ...(output ? { output } : {}), ...(changed ? { changed } : {}), at, ...(ms === undefined ? {} : { ms }), files: files.length });

export type RoundChecks = ReturnType<typeof createRoundChecks>;
