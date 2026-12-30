import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { createKeyedQueue, isRecord, parseJson } from "@molis-ai/molis-work-plugin-sdk";
import { AGENT_CHECK_LIMITS, MOLIS_HOOKS_FILE, type AgentCheck, type AgentCheckLast, type AgentCheckReason, type AgentCheckRun, type AgentRoundChecks } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { fillPrompt } from "@molis-ai/molis-work-service-prompts";
import { WORKSPACE_COMMAND_KIND, type BatchCheckContext, type CheckCommand, type ExactRef, type HookContext, type HookVerdict, type ModelEvent, type ResolveBatchChecks, type Runtime } from "@prologue/sdk";
import { checkInput, checkProgram, runsPackageScript, scriptPathsNow } from "../checks/command-line.js";
import { checkIsOn, checkOfRevoked, checkPermission, createFolderChecksStore, repositoryChecks, repositoryChecksNow, seenAndOn, unseenHooks, type FolderChecksStore, type KeptChecks, type SeenCheck } from "../checks/folder-checks.js";
import { hookToolName, looksAtStep } from "../checks/hooks-file.js";
import { TOOL_PROMPTS, toolReply } from "../gateway-prompts.js";
import type { ReviewPermission } from "../review-decisions.js";
import { CHECKS_CHANGED_FILES, hostNote } from "../run-prompts.js";
import type { ProloguePendingRef } from "./prologue-approvals.js";
import type { PrologueCheckPorts } from "./prologue-checkers.js";
import { readResource, type NodeHost, type RoundState } from "./prologue-node-kit.js";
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
  /** The conversation has the person see every change, and is asked about every check too (`S-assistant-round-folder`). */
  readonly each?: true;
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
  /** The person turned the checks on for what is already changed: that press answers for it, for as long as it stays on. */
  readonly pressed?: true;
  /** Started beside the round's own steps, by nothing the round has authority for. */
  readonly apart?: true;
  readonly at: string;
  command?: string;
  stopped?: AgentCheckReason;
  /** The script wants the person asked before this step, in its own words. */
  asks?: string;
  over?: AgentCheckRun;
}

/** The checks of one reply, which run one after another. */
interface Batch { readonly place: Place; readonly held: Held[]; readonly before: Map<string, string | undefined>; closed: boolean }

/** What a round keeps between its replies. `by_commands`: of what was touched, what only the folder told; `unread`: said once that the hooks file cannot be read. */
interface RoundMemory {
  state?: Promise<FolderState | "no-git" | undefined>; stale: boolean; batch?: Batch; readonly touched: Set<string>; readonly by_commands: Set<string>; unread?: true;
  /** The steps of the reply under way as the model asked for them, by call; those a check held back; and the commands that were checks. */
  readonly calls: Map<string, { readonly name: string; readonly input: unknown }>; readonly held: Set<string>; readonly commands: Set<string>;
}

export interface RoundCheckDeps {
  readonly runtime: () => Runtime;
  readonly node: Pick<NodeHost, "runCommand" | "cancelCommand">;
  readonly state: Pick<RoundState, "activeRuns" | "runRoots" | "checkListeners" | "askedSteps">;
  readonly index: Pick<SessionIndexStore, "read" | "update">;
  readonly permissions: UnifiedPermissionService;
  readonly ports: Pick<PrologueCheckPorts, "workspaceAt" | "folderState"> | undefined;
  readonly sandboxed: () => boolean;
  /** Puts a command a check waits for in front of the person, or has their standing allow answer it. */
  readonly mirror: (pending: ProloguePendingRef, session: string, run: string) => Promise<unknown>;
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
  const memory = (run: string) => { let held = rounds.get(run); if (!held) rounds.set(run, held = { stale: false, touched: new Set(), by_commands: new Set(), calls: new Map(), held: new Set(), commands: new Set() }); return held; };
  const isOn = (place: Pick<Place, "project" | "workspace">, id: string) => checkIsOn(permissions, place.project, place.workspace, id);

  /** Asked again every time: a folder taken back from the project is checked by nothing any more. */
  const placeOf = async (session: string, run: string): Promise<Place | undefined> => {
    const saved = await index.read(session), attempt = saved?.attempts.find(item => item.run_id === run) ?? saved?.attempts.at(-1);
    const folder = attempt?.frozen.directory?.canonical_path, project = saved?.owner.project_id;
    const workspace = folder && project ? await ports?.workspaceAt?.(project, folder) : undefined;
    return workspace ? { project: project!, workspace, folder: folder!, session, run, ...(attempt!.frozen.directories?.review_each_change ? { each: true as const } : {}) } : undefined;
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
  const seenCheck = ({ place: _place, ...seen }: SeenCheck, when: AgentCheck["when"]): AgentCheck => ({ ...seen, when, origin: "repository" });

  const factsOf = (held: Pick<Held, "id" | "place" | "check">, more: Readonly<Record<string, unknown>>) => ({
    session_id: held.place.session, cwd: held.place.folder, hook_event_name: EVENT[held.check.when], permission_mode: "default", ...more, molis: { [MARK]: held.id, check: held.check.display_name } });

  const hold = (place: Place, check: AgentCheck, more: Pick<Held, "files"> & Partial<Pick<Held, "call_id" | "batch" | "loosened_by" | "asked" | "pressed" | "apart">>): Held =>
    ({ id: randomUUID(), place, check, at: new Date().toISOString(), ...more });

  /** Written once when it starts and once when it is over; a check nobody has started yet is not on the record. */
  const write = async (held: Held, run: AgentCheckRun) => {
    const { place } = held;
    if (run.state !== "running" && (place.run || !held.asked)) await kept().ran(place.project, place.workspace, run.check_id, lastOf(run)).catch(() => undefined);
    if (!place.run) return;
    let now: AgentRoundChecks | undefined;
    await index.update(place.session, saved => {
      const attempt = saved.attempts.find(item => item.run_id === place.run);
      if (!attempt) return;
      const checks = attempt.checks ??= { runs: [] }, at = checks.runs.findIndex(one => one.run_id === run.run_id);
      attempt.checks = { ...checks, runs: at < 0 ? [...checks.runs, run] : checks.runs.map(one => one.run_id === run.run_id ? run : one) };
      now = structuredClone(attempt.checks);
    });
    if (now) for (const listen of state.checkListeners) listen(place.run, now);
  };

  const recordOf = (held: Held, over: Pick<AgentCheckRun, "state"> & Partial<AgentCheckRun>): AgentCheckRun => ({
    run_id: held.id, check_id: held.check.check_id, display_name: held.check.display_name, when: held.check.when, origin: held.check.origin, ...(held.check.when === "after-changes" ? { pace: held.check.pace ?? "batch" } : {}), files: held.files.slice(0, FILES_NAMED),
    ...(held.call_id ? { call_id: held.call_id } : {}), ...(held.loosened_by?.length ? { loosened_by: held.loosened_by } : {}), at: held.at, ...over });

  const finish = async (held: Held, over: Pick<AgentCheckRun, "state"> & Partial<AgentCheckRun>) => {
    if (held.over) return held.over;
    const run = held.over = recordOf(held, over);
    await write(held, run);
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

  /** The process itself: one at a time in a folder for what runs after changes, within its own limit, and stopped when it is turned off. */
  const start = async (held: Held, request: CommandRequest, onProgress: Parameters<NodeHost["runCommand"]>[1]): Promise<CommandReceipt> => {
    held.command = request.commandId;
    if (held.place.run && request.commandId) memory(held.place.run).commands.add(request.commandId);
    const idle: CommandReceipt = { exitCode: undefined, stdout: "", stderr: "", truncated: false, timedOut: false, cancelled: true };
    const launch = async (): Promise<CommandReceipt> => {
      if (!held.stopped && !held.asked && !isOn(held.place, held.check.check_id)) held.stopped = "turned-off";
      if (closed) held.stopped ??= "cancelled";
      if (!held.stopped) await write(held, recordOf(held, { state: "running" }));
      // Asked again after the write: what was turned off meanwhile had no process to stop yet.
      if (held.stopped) { await finish(held, resultOf(held, idle)); return idle; }
      const limit = held.check.timeout_ms, from = Date.now();
      let late = false;
      const timer = limit === undefined ? undefined : setTimeout(() => { late = true; if (request.commandId) void deps.node.cancelCommand(request.commandId).catch(() => undefined); }, Math.min(limit, LONGEST_TIMER));
      let receipt: CommandReceipt;
      try { receipt = await deps.node.runCommand(request, onProgress); }
      finally { clearTimeout(timer); }
      const ended: CommandReceipt = late && !held.stopped ? { ...receipt, exitCode: undefined, cancelled: false, timedOut: true } : receipt;
      const changed: string[] = [];
      if (held.batch) for (const [file, digest] of held.batch.before) {
        const now = await digestOf(held.place.folder, file);
        if (now !== digest) { held.batch.before.set(file, now); changed.push(file); }
      }
      const result = resultOf(held, ended);
      await finish(held, { ...result, ...(changed.length ? { changed } : {}), ms: Date.now() - from });
      // The runtime goes by the number alone, and what goes back to the model has to say the same as the record.
      if (result.state === "failed" && receipt.exitCode === 0) return { ...receipt, exitCode: STOPS };
      // The model reads the limit as the check's own; the runtime's words for its own limit would name another number.
      return late && !held.stopped ? { ...receipt, exitCode: TIMED_OUT, cancelled: false, timedOut: false,
        stderr: [receipt.stderr, fillPrompt(TOOL_PROMPTS.checksLate.body, { seconds: Math.round(limit! / 100) / 10 })].filter(Boolean).join("\n") } : receipt;
    };
    return held.check.when === "after-changes" ? folders.run(held.place.folder, launch) : launch();
  };

  const commandOf = (held: Held, facts: Readonly<Record<string, unknown>>, file?: string) => {
    const stdin = checkInput(held.check, factsOf(held, facts), file);
    waiting.set(held.id, held);
    return { ...checkProgram(held.check), argv: [...checkProgram(held.check).argv], cwd: ".", stdin };
  };

  /** What of a finished reply's checks never started was refused or let go; and the model is told of files a check changed under it. */
  const closeBatch = async (memo: RoundMemory) => {
    const batch = memo.batch;
    if (!batch || batch.closed) return;
    batch.closed = true;
    memo.batch = undefined;
    for (const held of batch.held) { waiting.delete(held.id); if (!held.over) await finish(held, { state: "not-run", reason: "not-started" }); }
  };
  const tellChanged = async (batch: Batch) => {
    const files = [...new Set(batch.held.flatMap(({ over }) => over?.changed ?? []))], active = batch.place.run && state.activeRuns.get(batch.place.run);
    if (!files.length || !active || !active.live() || !active.selectPrompt) return;
    await active.steer(hostNote(CHECKS_CHANGED_FILES, { source: "checks", files }), CHECKS_CHANGED_FILES, { note: { notice: "host-note" } }).catch(() => undefined);
  };

  const loosened = (check: AgentCheck, manifests: readonly string[]) => manifests.length && runsPackageScript(check.command) ? { loosened_by: manifests } : {};
  const matches = (check: AgentCheck, file: string) => !check.files?.length || check.files.some(ending => file.endsWith(ending));

  /** What commands of this reply changed, by the folder before and after them, or why this folder cannot be compared. */
  const changedByCommands = async (place: Place, memo: RoundMemory): Promise<readonly string[] | "no-git" | "unknown"> => {
    const before = await memo.state, now = before === "no-git" ? before : await ports?.folderState?.(place.folder).catch(() => undefined);
    memo.state = Promise.resolve(now); memo.stale = true;
    if (now === "no-git") return "no-git";
    if (!before || before === "no-git" || !now) return "unknown";
    return [...new Set([...before.keys(), ...now.keys()])].filter(file => before.get(file) !== now.get(file));
  };

  const resolver = (given: { readonly beforeDispatch?: () => void | Promise<void> }): ResolveBatchChecks => async (about: BatchCheckContext) => {
    const session = about.session?.id, run = about.run?.id;
    if (!session || !run) return [];
    const memo = memory(run), select = state.activeRuns.get(run)?.selectPrompt;
    await closeBatch(memo);
    try { await given.beforeDispatch?.(); } catch { return { unchecked: toolReply(TOOL_PROMPTS.checksRound, select) }; }
    const place = await placeOf(session, run);
    if (!place) return await hadChecks(session) ? { unchecked: toolReply(TOOL_PROMPTS.checksWorkspace, select) } : [];
    const { on, lost, waits } = await checksOf(place), checks = on("after-changes"), unread = lost("PostToolUse");
    // The folder is gone through only where something looks at it, or waits for the person to say it may.
    const told = !about.commands || !checks.length && !waits && !unread.length ? [] : await changedByCommands(place, memo), byCommands = typeof told === "string" ? [] : told, blind = typeof told === "string" ? told : undefined;
    const files = [...new Set([...about.changes.map(change => posix.normalize(change.path)), ...byCommands])];
    for (const file of files) memo.touched.add(file);
    for (const file of byCommands) memo.by_commands.add(file);
    // Asked for as long as the round has changed anything, or may have, and not only by the reply that did.
    await mark(place, { unseen: memo.touched.size || blind ? waits : 0, blind, by_commands: [...memo.by_commands] });
    if (unread.length && !memo.unread && (files.length || blind)) {
      memo.unread = true;
      for (const one of unread) await finish(hold(place, seenCheck(one, "after-changes"), { files }), { state: "not-run", reason: "file-unreadable" });
    }
    if (!files.length || !checks.length) return [];
    about.signal.throwIfAborted();
    const batch: Batch = { place, held: [], before: new Map(await Promise.all(files.map(async file => [file, await digestOf(place.folder, file)] as const))), closed: false };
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

  /** Whether a round that has lost its folder had anything looking at it: only then is there something to tell the model. */
  const hadChecks = async (session: string) => Boolean((await index.read(session))?.attempts.at(-1)?.checks?.runs.length);

  const mark = async (place: Place, said: { readonly unseen: number; readonly blind?: "no-git" | "unknown" | undefined; readonly by_commands: readonly string[] }) => {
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

  /** One check outside a reply's own checks, through the same review and chain. Answers what it came to; it never throws for the command's sake. */
  const runAlone = async (held: Held, root: ExactRef<"authorized-root">, facts: Readonly<Record<string, unknown>>, file?: string): Promise<AgentCheckRun> => {
    const runtime = deps.runtime(), { place } = held;
    try {
      // One beside the round has its own end: the round may be over before it is. Only where each run is asked does it need the round, whose card asks.
      const unasked = deps.sandboxed() && !place.each;
      const live = !held.pressed && !(held.apart && unasked) && place.run !== undefined && state.activeRuns.get(place.run)?.live() === true;
      const mutator = runtime.createMutator({ rootRef: root, mode: "build", ...(live ? { sessionId: place.session, runId: () => place.run } : {}) });
      const plan = mutator.prepareCommand({ ...commandOf(held, facts, file), operationKey: `molis-check:${held.id}` });
      const signal = live ? state.activeRuns.get(place.run!)?.signal : undefined;
      const stop = () => { held.stopped ??= "cancelled"; void mutator.cancelCommand(plan.commandId).catch(() => undefined); };
      signal?.addEventListener("abort", stop, { once: true });
      // With no live round there is no card. The person's own press, or the allow they gave by turning it on inside a working sandbox, is the answer.
      // Beside a live round there is: only that it is still on and the round still going is asked again here.
      const answered = held.pressed === true || unasked;
      const allowed = () => !held.stopped && (held.asked === true || (live ? state.activeRuns.get(place.run!)?.live() === true : answered) && isOn(place, held.check.check_id));
      const assertAllowed = () => { if (!allowed()) { held.stopped ??= live || answered ? "turned-off" : deps.sandboxed() ? "nobody-to-ask" : "no-sandbox"; throw new Error("The check may not run now"); } };
      const go = async () => mutator.runCommand(plan, await runtime.readClock(), { awaitApproval: async effect => {
        const pending = effect.pending;
        if (!pending) throw new Error("A check's command waits for nobody");
        if (live) await deps.mirror({ ...pending.ref }, place.session, place.run!);
        else await runtime.effects.answer(pending.ref, { kind: "effect-approval", answer: "allow" }, { assertBeforeAnswer: assertAllowed });
        return runtime.effects.waitForDecision(effect.ref, signal);
      } });
      try {
        if (live && !held.apart) await go();
        else { assertAllowed(); await deps.dispatch(assertAllowed, go); }
      } finally { signal?.removeEventListener("abort", stop); }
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

  const beforeStep = async (context: HookContext): Promise<HookVerdict> => {
    const { toolName, origin, input } = context, allow = { kind: "allow" as const };
    if (!origin?.session || !origin.run || !hookToolName(toolName)) return allow;
    const memo = memory(origin.run);
    await closeBatch(memo);
    const place = await placeOf(origin.session, origin.run), root = state.runRoots.get(origin.run);
    if (!place || !root) return allow;
    const { on, lost, waits } = await checksOf(place);
    if (hookToolName(toolName) === "Bash" && ports?.folderState && (memo.stale || !memo.state) && (waits || on("after-changes").length || lost("PostToolUse").length)) {
      // What this command changes is read off the folder as it stands before it.
      memo.stale = false;
      await (memo.state = ports.folderState(place.folder).catch(() => undefined));
    }
    const { facts, files, file } = stepFacts(place, toolName!, input), select = state.activeRuns.get(origin.run)?.selectPrompt;
    const about = { files, ...(origin.toolCall ? { call_id: origin.toolCall } : {}) }, holds = ({ display_name }: Pick<AgentCheck, "display_name">, reason: AgentCheckReason): HookVerdict => {
      if (origin.toolCall) memo.held.add(origin.toolCall);
      return { kind: "deny", why: fillPrompt(toolReply(TOOL_PROMPTS.checksHeld, select), { name: display_name, reason }) };
    };
    // A guard the person turned on does not stop guarding because its file cannot be read: whether the step may go on is what nobody can say now (S-42).
    for (const one of lost("PreToolUse")) {
      if (!looksAtStep(one, toolName!)) continue;
      const guard = seenCheck(one, "before-step");
      await finish(hold(place, guard, about), { state: "not-run", reason: "file-unreadable" });
      return holds(guard, "file-unreadable");
    }
    let asks: string | undefined;
    for (const check of on("before-step")) {
      if (!looksAtStep(check, toolName!)) continue;
      const held = hold(place, check, about), run = await runAlone(held, root, facts, file);
      if (origin.toolCall && run.state === "stopped-step") memo.held.add(origin.toolCall);
      if (run.state === "stopped-step") return { kind: "deny", why: fillPrompt(toolReply(TOOL_PROMPTS.checksStopped, select), { name: check.display_name, said: run.output ?? "" }) };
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
  const onlyRun = async (place: Place, root: ExactRef<"authorized-root"> | undefined, when: "step-failed" | "conversation" | "stopped", facts: Readonly<Record<string, unknown>>, fits: (check: AgentCheck) => boolean = () => true) => {
    const checks = (await checksOf(place)).on(when).filter(fits);
    if (!checks.length) return;
    const work = async (at: ExactRef<"authorized-root">) => { for (const check of checks) { if (closed) return; await runAlone(hold(place, check, { files: [], apart: true }), at, facts); } };
    await (root ? work(root) : atOwnRoot(place, work));
  };
  /** The folders of live rounds, and what every project keeps of each as it is now: what may not change is asked for in one tick. */
  const guards = new Map<string, Place>(), keptNow = new Map<string, Map<string, KeptChecks>>();
  /** Runs under way that make up for what a round had changed before the person turned its checks on. */
  const catching = new Map<string, { readonly checks: ReadonlySet<string>; readonly done: Promise<void> }>();
  const alone = new Set<Promise<unknown>>();
  const aside = (work: Promise<unknown>) => { const done = work.catch(() => undefined).finally(() => alone.delete(done)); alone.add(done); };

  const unwatch = permissions.onRevoked((event, waitUntil) => {
    const gone = checkOfRevoked(event);
    if (!gone) return;
    for (const held of waiting.values()) if (held.place.workspace === gone.workspaceId && held.check.check_id === gone.check_id && !held.asked && !held.over) {
      held.stopped = "turned-off";
      if (held.command) waitUntil?.(deps.node.cancelCommand(held.command).then(() => undefined, () => undefined));
    }
  });

  return {
    get store() { return kept(); },
    async worksIn(session: string, run: string) { const place = await placeOf(session, run); return place && { workspace_id: place.workspace, folder: place.folder }; },
    register(runtime: Runtime) {
      runtime.hooks.register({ id: "molis-checks-before", event: "tool-before", blocking: true, timeoutMs: Infinity, handler: beforeStep });
      runtime.hooks.register({ id: "molis-checks-stopped", event: "session-stop-failed", handler: ({ origin, input }) => {
        const code = isRecord(input) ? input.code : undefined;
        if (origin?.session && origin.run) aside(placeOf(origin.session, origin.run).then(place => place && onlyRun({ ...place }, undefined, "stopped", { error: typeof code === "string" ? code : "" })));
        return { kind: "allow" };
      } });
    },
    /** The round's own stream, for the steps that did not come off: one that came back as a failure, or a command that ended with anything but 0. */
    observe(session: string, run: string, event: ModelEvent) {
      const memo = rounds.get(run);
      if (!memo) return;
      if (event.type === "tool-call") { if (hookToolName(event.call.name)) memo.calls.set(event.call.id, { name: event.call.name, input: event.call.input }); return; }
      const callId = event.type === "tool-result" && event.outcome === "failed" && !event.deniedBy || event.type === "command-receipt" && !memo.commands.has(event.commandId) ? event.callId : undefined;
      const step = callId === undefined ? undefined : memo.calls.get(callId);
      if (!step || memo.held.has(callId!)) return;
      memo.calls.delete(callId!);
      aside((async () => {
        const ended = event.type === "command-receipt" ? await commandEnd(event.receiptRef) : undefined;
        if (ended === 0 || event.type === "command-receipt" && ended === undefined) return;
        const place = await placeOf(session, run);
        if (!place) return;
        await onlyRun(place, state.runRoots.get(run), "step-failed", { ...stepFacts(place, step.name, step.input).facts, tool_use_id: callId, error: event.type === "tool-result" ? event.errorCode ?? "" : `exit ${ended}` }, check => looksAtStep(check, step.name));
      })());
    },
    /** The runtime's commands with the person's checks among them known again by what they read. */
    host: {
      runCommand(request: CommandRequest, onProgress: Parameters<NodeHost["runCommand"]>[1]) {
        const id = checkRunOf(request.stdin), held = id === undefined ? undefined : waiting.get(id);
        return held ? start(held, request, onProgress).then(async receipt => {
          const { batch } = held;
          if (batch && !batch.closed && batch.held.at(-1) === held) await tellChanged(batch);
          return receipt;
        }) : deps.node.runCommand(request, onProgress);
      },
      async cancelCommand(commandId: string) {
        for (const held of waiting.values()) if (held.command === commandId && !held.over) held.stopped ??= "cancelled";
        return deps.node.cancelCommand(commandId);
      },
    },
    /** Given to the runtime for a round that works in a folder, and to the children it hands work to. */
    resolver,
    /** The check a command under review is, and what the person allowed by turning it on: read from the plan the runtime published. */
    async review(review: { readonly kind?: unknown; readonly stdin?: unknown; readonly executable?: unknown; readonly argv?: unknown; readonly cwd?: unknown; readonly escalate?: unknown; readonly grants?: unknown }, mayKeep: boolean): Promise<{ readonly check: Pick<AgentCheck, "display_name" | "command" | "when">; readonly permission?: ReviewPermission } | undefined> {
      const id = checkRunOf(review.stdin), held = id === undefined ? undefined : waiting.get(id);
      if (!held || review.kind !== WORKSPACE_COMMAND_KIND) return undefined;
      const { check, place } = held, program = checkProgram(check);
      const same = review.executable === program.executable && JSON.stringify(review.argv) === JSON.stringify(program.argv) && review.cwd === "." && review.escalate === false && review.grants === undefined;
      return same ? { check, ...(mayKeep ? { permission: checkPermission(place.project, place.workspace, place.folder, check) } : {}) } : undefined;
    },
    /** What no tool and no command of an AI may change: every live round's `hooks.json`, and the scripts the checks that are on name. */
    readOnlyPaths(): readonly string[] {
      const paths = new Set<string>();
      for (const { folder, workspace } of new Map([...guards.values()].map(one => [one.folder, one])).values()) {
        paths.add(join(folder, MOLIS_HOOKS_FILE));
        const there = repositoryChecksNow(folder).hooks.map(hook => hook.check);
        // The allow is each project's own, and the script is the same file for all of them. What was seen counts too: its file may be broken right now.
        for (const [project, { own, seen }] of keptNow.get(workspace) ?? []) for (const check of [...own, ...seen, ...there]) {
          if (isOn({ project, workspace }, check.check_id)) for (const script of scriptPathsNow(check.command, folder)) paths.add(script);
        }
      }
      return [...paths];
    },
    /** What a project keeps of a folder changed: the rounds working there go by it from now on. */
    changed(project: string, workspace: string, now: KeptChecks) { keptNow.get(workspace)?.set(project, now); },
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
      const now = keptNow.get(place.workspace) ?? new Map<string, KeptChecks>();
      // Placed first: what is changed while the rest is read finds its place, and is not read over.
      guards.set(run, place); keptNow.set(place.workspace, now);
      for (const [project, held] of await kept().everywhere(place.workspace)) if (!now.has(project)) now.set(project, held);
      if (!now.has(place.project)) now.set(place.project, { own: [], seen: [] });
      if (first) aside(onlyRun(place, state.runRoots.get(run), "conversation", { source: "startup" }, check => check.edge !== "end"));
    },
    async roundEnded(run: string) {
      const memo = rounds.get(run);
      rounds.delete(run);
      for (const step of state.askedSteps) if (step.startsWith(`${run}\0`)) state.askedSteps.delete(step);
      if (memo) await closeBatch(memo);
      const place = guards.get(run);
      guards.delete(run);
      if (place && ![...guards.values()].some(one => one.workspace === place.workspace)) keptNow.delete(place.workspace);
    },
    /** A conversation ended: its last tab was closed, or it was archived or deleted. Said once, until it is taken up again. */
    async conversationEnded(session: string) {
      const saved = await index.read(session), rounds = saved?.attempts.length ?? 0, last = saved?.attempts.at(-1);
      const place = last?.run_id && saved!.checks_ended !== rounds ? await placeOf(session, last.run_id) : undefined;
      if (!place) return;
      await index.update(session, now => { now.checks_ended = rounds; });
      const { run: _run, ...at } = place;
      aside(onlyRun(at, undefined, "conversation", { hook_event_name: "SessionEnd", reason: "other" }, check => check.edge !== "start"));
    },
    /** The person runs one now, on or not: their press is the yes for this one run. */
    async tryOnce(place: Omit<Place, "session" | "run">, check: AgentCheck, files: readonly string[]): Promise<AgentCheckRun> {
      const file = files[0], looked = check.pace === "file" ? files.slice(0, 1) : files, at: Place = { ...place, session: "" };
      const facts = check.when === "before-step" ? { tool_name: "Write", tool_input: { file_path: join(place.folder, file ?? "README.md"), content: "" } }
        : check.when === "after-changes" ? { tool_name: "Edit", tool_input: file === undefined ? {} : { file_path: join(place.folder, file) }, files: looked.map(one => join(place.folder, one)) } : {};
      return atOwnRoot(at, root => runAlone(hold(at, check, { files: looked, asked: true }), root, facts, check.pace === "file" ? file : undefined));
    },
    /**
     * What a finished round changed, looked at by the checks the person just turned on. Written to that round. Their press answers for these and no
     * others: one of their own that is asked each time, or that they refused, is not run by it. A second ask waits for the first.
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
              if (closed) return;
              const file = check.pace === "file" ? some[0] : undefined;
              await runAlone(hold(place, check, { files: some, pressed: true, ...loosened(check, manifests) }), root, { tool_name: "Edit", tool_input: file === undefined ? {} : { file_path: join(place.folder, file) }, files: some.map(one => join(place.folder, one)) }, file);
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
      for (const held of waiting.values()) if (!held.over) { held.stopped ??= "cancelled"; if (held.command) void deps.node.cancelCommand(held.command).catch(() => undefined); }
      await Promise.all(alone);
    },
  };
}

/** The most files changed by commands a round's record names, against one that grows without end (L5). */
const COMMAND_FILES_KEPT = 500;
/** How many of a check's files its record names; the count is the whole. */
const FILES_NAMED = 50;
const lastOf = ({ state, reason, exit_code, output, changed, at, ms, files }: AgentCheckRun): AgentCheckLast => ({ state, ...(reason ? { reason } : {}), ...(exit_code === undefined ? {} : { exit_code }), ...(output ? { output } : {}), ...(changed ? { changed } : {}), at, ...(ms === undefined ? {} : { ms }), files: files.length });

export type RoundChecks = ReturnType<typeof createRoundChecks>;
