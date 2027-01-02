import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { DiffOp } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { compareTexts } from "@molis-ai/molis-work-plugin-sdk";
import { changedFiles, personalSupplement, stepsInOrder, type AgentCommandOutput, type AgentRunRef, type AgentRunView, type AgentTextMaterial, type CommandEnd } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentDeeperLook, AgentLookActivity, AgentLookAngle, AgentLookAnswer, AgentLookAsked, AgentLookFinding, AgentLookLine, AgentLookPart, AgentLookResult, AgentLookWish, AgentLookedFile, AgentRefuteResult, AgentReviewResult, AgentSecondLook } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import { isProtectedWorkspacePath } from "../adapters/prologue-common.js";
import { keptEnd } from "../adapters/whole-keys.js";
import { insideOf } from "./command-line.js";
import { goesOn, helpedAfter, pieceFrom, readPiece, unseenBefore, type ListedRound, type ReadRound, type WorkPorts } from "./work-rounds.js";

/**
 * The second look at a piece of work (115-8): once the records show nothing unsettled any more, another AI looks over what was changed since the person
 * last wrote, without having seen how it was done. What it finds is told to the round once; what the round changes for it is looked at once more, and
 * that is the end of it, whatever is left.
 */

/**
 * As it is kept. `before`: what was known when the person asked for this one. It stands again where this one is cut off: nothing may be written by then (C-09), so it
 * is kept from the start. Nobody outside is shown it (`shownLook`).
 */
export type KeptLook = AgentSecondLook & { readonly before?: AgentSecondLook };
export const shownLook = ({ before: _before, ...look }: KeptLook): AgentSecondLook => look;

export interface LookPorts {
  readonly rounds: WorkPorts;
  /** What is kept of the looks at a conversation's work, by the round each is kept with, oldest first; and a change to one: undefined takes it away. */
  looks(session_id: string): Promise<ReadonlyMap<string, KeptLook>>;
  keep(run: AgentRunRef, look: KeptLook | undefined): Promise<void>;
  /** Whether another look, kept with that round, goes on right now: the conversation it is made in is taken. */
  goesOn(run_id: string): boolean;
  /** What these rounds wrote, oldest first, by the records of the writes: each file by its whole path, with its text before (null: it was not there). */
  written(by: (run: AgentRunRef) => boolean): readonly { readonly path: string; readonly before: string | null }[];
  now(): string;
}

/** Lines beside a change that are shown with it and may be pointed at. */
const AROUND = 3;
/** A text longer than this is named and not compared: the look reads it itself. */
const COMPARED_CHARS = 1_000_000;

export interface FileChange { readonly path: string; readonly text: string; /** The lines of the file as it is now that were changed or stand beside one. Undefined: not known, so any is taken. */ readonly lines?: ReadonlySet<number>; /** It is as it was before. */ readonly same?: true;
  /** The line of the file as it is now, with those beside it. */ around?(line: number): readonly AgentLookLine[] }

/** How much of a file is kept with a finding, so that it can be read without opening the file: the line, and this many on either side. */
const SHOWN_AROUND = 2;
const sideBySide = (ops: readonly DiffOp[]) => (line: number): AgentLookLine[] => {
  const at = ops.findIndex(op => lineNow(op) === line);
  return at < 0 ? [] : ops.slice(Math.max(0, at - SHOWN_AROUND), at + SHOWN_AROUND + 1).map(op => ({ kind: op.kind === "equal" ? "same" : op.kind === "insert" ? "added" : "removed", text: op.line.text }));
};

/** Where a line of the comparison is in the file as it is now; nowhere for one that went. */
const lineNow = (op: DiffOp) => op.kind === "delete" ? undefined : op.after;

/** What became of a file, as a patch is written, and which of its lines may be pointed at. `null`: it was, or is, not there; undefined: there is no text of it to give. */
export function fileChange(path: string, before: string | null | undefined, after: string | null | undefined): FileChange {
  if (before !== undefined && before === after) return { path, text: `--- ${path}\n(as it was before the work)`, same: true };
  if (after === null || after === undefined) return { path, text: `--- ${path}\n(${after === null ? "it is not there any more" : "it cannot be given as text"})` };
  if (before === undefined || (before?.length ?? 0) + after.length > COMPARED_CHARS) return { path, text: `--- ${path}\n(${before === undefined ? "its text before the change is not on record" : "too long to compare here"}: read the file)`,
    around: line => after.split("\n").slice(Math.max(0, line - 1 - SHOWN_AROUND), line + SHOWN_AROUND).map(text => ({ kind: "same", text })) };
  const { ops } = compareTexts(before ?? "", after), near = new Set<number>(), lines = new Set<number>();
  ops.forEach((op, at) => { if (op.kind !== "equal") for (let one = at - AROUND; one <= at + AROUND; one++) near.add(one); });
  const shown: string[] = [`--- ${before === null ? "(new file)" : path}`, `+++ ${path}`];
  let last = -2;
  ops.forEach((op, at) => {
    if (!near.has(at)) return;
    if (at !== last + 1) shown.push(`@@ line ${ops.slice(at).map(lineNow).find(one => one !== undefined) ?? "end"} @@`);
    last = at;
    const line = lineNow(op);
    if (line !== undefined) lines.add(line);
    shown.push(`${op.kind === "equal" ? " " : op.kind === "insert" ? "+" : "-"}${op.line.text}`);
  });
  // Where only the end of a file went, its last line is what stands beside that.
  if (!lines.size) lines.add(Math.max(1, ...ops.flatMap(op => lineNow(op) ?? [])));
  return { path, text: shown.join("\n"), lines, around: sideBySide(ops) };
}

const inFolder = (folder: string, path: string) => isAbsolute(path) ? insideOf(folder, path) : insideOf(folder, join(folder, path));
/**
 * A changed file's bytes, for what is sent to a model: read by the Host itself, so held to what the round's own tools may read. A link that leads out of
 * the folder, or to what is kept from AI, is not followed. `null`: nothing is there.
 */
async function bytesOf(folder: string, path: string): Promise<Buffer | null | undefined> {
  try {
    const real = await realpath(join(folder, path)), at = insideOf(await realpath(folder), real);
    return at === undefined || isProtectedWorkspacePath(at) || isProtectedWorkspacePath(path) ? undefined : await readFile(real);
  } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined; }
}
const textOf = async (folder: string, path: string) => { const bytes = await bytesOf(folder, path); return !bytes ? bytes : bytes.includes(0) ? undefined : bytes.toString("utf8"); };
const digestOf = async (folder: string, path: string): Promise<AgentLookedFile> => { const bytes = await bytesOf(folder, path); return { path, ...(bytes ? { digest: createHash("sha256").update(bytes).digest("hex") } : {}) }; };
/** Which of the files a look was about are not as it saw them any more. */
export async function movedSince(folder: string, { files }: Pick<AgentSecondLook, "files">): Promise<string[]> {
  return changedSince(files, await Promise.all(files.map(({ path }) => digestOf(folder, path))));
}
const changedSince = (then: readonly AgentLookedFile[], now: readonly AgentLookedFile[]) =>
  now.filter(one => { const was = then.find(({ path }) => path === one.path); return !was || was.digest !== one.digest; }).map(({ path }) => path);

interface Asked { readonly from: "person" | "handed-over"; readonly text: string; readonly question?: string }
/**
 * What was asked for in a round, in order: what opened it, what the person added, and what they answered. A round nobody opened in their own words (a
 * plugin's, or what another conversation handed over) was opened by its task, which is given as that; one that goes on from another by nothing new, for it
 * carries what that one was asked.
 */
function askedIn(listed: ListedRound, run: AgentRunView, told: Set<string>): Asked[] {
  const person = (text: string, question?: string): Asked => ({ from: "person", text, ...(question === undefined ? {} : { question }) });
  const later = [...run.turns.flatMap((turn, at) => { const text = turn.said ? turn.text : personalSupplement(turn); return text === undefined ? [] : [{ at: turn.sequence ?? at, one: person(text) }]; }),
    ...run.activity.flatMap((item, at) => item.answers?.length && !item.answered_by_parent ? [{ at: item.sequence ?? at, one: person(item.answers.flatMap(({ values }) => values).join("\n"), item.target) }] : [])];
  const { original_input: original } = run, known = original !== undefined && told.has(original.ref.input_id);
  if (original) told.add(original.ref.input_id);
  const typed = original?.written_by === "person" ? original.text : undefined;
  const task = typed === undefined && !goesOn(listed) && !run.frozen.continued_from && !run.turns.some(turn => turn.said) ? original?.text ?? run.turns.find(turn => turn.kind === "user" && !turn.steer)?.text : undefined;
  return [...(known ? [] : typed !== undefined ? [person(typed)] : task !== undefined ? [{ from: "handed-over" as const, text: task }] : []), ...later.sort((a, b) => a.at - b.at).map(({ one }) => one)];
}

/** How each command of the piece ended when it last ran, and whether a file changed after that; and what the person's checks came to. */
function ranSoFar(piece: readonly ReadRound[]) {
  const steps = piece.flatMap(round => stepsInOrder(round).map(({ step }) => step)), last = steps.map(step => step.kind).lastIndexOf("change");
  const commands = new Map<string, { command: string; end: CommandEnd; changed_since?: true }>();
  steps.forEach((step, at) => { if (step.kind === "command" && step.command) { commands.delete(step.command); commands.set(step.command, { command: step.command, end: step.end, ...(at < last ? { changed_since: true as const } : {}) }); } });
  const checks = new Map(piece.flatMap(({ run, children = [] }) => [run, ...children.map(child => child.run)]).flatMap(run => run.checks?.runs ?? []).filter(one => one.when === "after-changes" && one.state !== "running").map(one => [one.check_id, { name: one.display_name, state: one.state }]));
  return { commands: [...commands.values()], checks: [...checks.values()] };
}

/** Packages and dependencies the work added, as the Host noted them while it went on; `since`: those it noted after that alone. What was only taken out adds nothing to how the project is put together. */
const structure = (piece: readonly ReadRound[], since?: string) => piece.flatMap(({ run }) => run.turns.flatMap(({ reminder, at }) => reminder?.kind !== "macro" || since !== undefined && at !== null && Date.parse(at) <= Date.parse(since) ? []
  : reminder.changes.filter(change => change.change === "new-module" || change.added.length > 0)));

/** Earlier words of the conversation that are given along: what this piece answers often leans on them ("do the same for the other page"). */
const EARLIER_ROUNDS = 6;

/** A name cut short that still says something; one cut to nothing is like every other. */
const cutShort = (name: string) => name.length > 1 && name.endsWith("…");
const spaced = (command: string) => command.replace(/\s+/gu, " ").trim();
/** A command line as the look names it, by a part of it, against how the record has it: that one may be cut, and carries the shell it ran in. */
const sameCommand = (said: string, kept: string) => { const one = spaced(said), other = spaced(kept); return other.includes(one) || cutShort(other) && one.startsWith(other.slice(0, -1)); };
/** The command of the look's that it names: of several with that in them the one that has least beside it, and of the same one run again the newest, which is what it came to. */
const ranBy = (command: string, activity: readonly AgentLookActivity[]) => activity.filter(item => item.activity_kind === "command" && item.command_end !== undefined && sameCommand(command, item.target))
  .reduce<AgentLookActivity | undefined>((best, item) => best && spaced(best.target).length < spaced(item.target).length ? best : item, undefined);

/** Why a result does not stand: a finding that points past the changes, or names a command the look never ran. `findings`: how many it answers to, the second time. */
export function lookProblem({ findings }: AgentLookResult, changes: readonly FileChange[], activity: readonly AgentLookActivity[], earlier = 0): string | undefined {
  const problems = findings.flatMap(({ file, line, command, earlier: still }, at) => {
    const change = changes.find(({ path }) => path === file), of = `Finding ${at + 1}`;
    return [
      ...(!change ? [`${of}: ${file} is not one of the changed files. Point at the changed line that brings it about, or leave it out. Changed: ${changes.map(({ path }) => path).join(", ")}`]
        : change.lines && !change.lines.has(line) ? [`${of}: line ${line} of ${file} is neither changed nor beside a change. Point at the one that brings it about, or leave it out.`] : []),
      ...(command !== undefined && !ranBy(command, activity) ? [noSuchCommand(at, command)] : []),
      ...(still !== undefined && still > earlier ? [`${of}: there is no earlier finding ${still}.`] : []),
    ];
  });
  return problems.length ? problems.join("\n") : undefined;
}

const noSuchCommand = (at: number, command: string) => `Finding ${at + 1}: no command of yours is on record as "${command}". Run it, or leave \`command\` out and say what in the code shows it.`;

/**
 * What a round that was asked to review hands in (`AgentRoleDeclaration.reviews`), as it is kept: about the files it names, as they are now. Or why it does not
 * stand. A file somebody changed after the round began counts as changed since: nobody can tell which of the two it read.
 */
export async function reviewedBy(folder: string, { files: named, committed, findings, covered, unverified }: AgentReviewResult, { started_at, activity: steps }: Pick<AgentRunView, "started_at"> & { readonly activity: readonly AgentLookActivity[] }, printed: ReadPrinted, ended_at: string): Promise<{ readonly problem: string } | { readonly look: AgentSecondLook }> {
  const at = (path: string) => inFolder(folder, path) ?? path, shows = shownBy(findings, steps);
  // What git lists is read for the files it names, and a long list names some of them at its end.
  const activity = await withPrinted(steps, item => shows(item) || /\bgit\b/u.test(item.target), printed);
  const commands = activity.filter(item => item.activity_kind === "command" && item.command_end !== undefined);
  /** A file the changes took away is not there to be read: git names it. One that is there and may not be read is no such file. */
  const gone = (path: string) => [...commands, ...steps].some(({ activity_kind, command_end, target, output = "" }) => activity_kind === "command" && command_end !== undefined && /\bgit\b/u.test(target) && output.includes(path));
  const files = await Promise.all([...new Set(named.map(at))].map(async (path): Promise<FileChange & { readonly file: AgentLookedFile; readonly there: boolean; readonly gone: boolean; readonly length?: number }> => {
    const bytes = await bytesOf(folder, path), text = bytes && !bytes.includes(0) ? bytes.toString("utf8").split("\n") : undefined;
    const since = bytes ? (await stat(join(folder, path)).catch(() => undefined))?.mtimeMs : undefined;
    return { path, text: "", there: Boolean(bytes), gone: bytes === null && inFolder(folder, path) !== undefined && gone(path), ...(text ? { length: text.length, around: (line: number) => text.slice(Math.max(0, line - 1 - SHOWN_AROUND), line + SHOWN_AROUND).map((one): AgentLookLine => ({ kind: "same", text: one })) } : {}),
      file: bytes && since !== undefined && since <= Date.parse(started_at) ? { path, digest: createHash("sha256").update(bytes).digest("hex") } : { path } };
  }));
  const problems = [...files.flatMap(({ path, there, gone }) => there || gone ? [] : [`\`files\`: nothing to read at ${path}. Name only files of this folder that are there now.`]),
    ...(committed !== undefined && !commands.some(({ target, command_end }) => command_end === 0 && /\bgit\b[^|;&]*\b(?:status|diff|log|show|ls-files)\b/u.test(target)) ? ["`committed`: no git command of yours that shows it is on record. Run `git status --short`, or leave it out."] : []),
    ...findings.flatMap(({ file, line, command }, n) => {
      const one = files.find(({ path }) => path === at(file));
      return [...(!one ? [`Finding ${n + 1}: ${file} is not in \`files\`.`] : !one.there ? [`Finding ${n + 1}: ${file} is not there any more. Point at a line that is.`] : one.length !== undefined && line > one.length ? [`Finding ${n + 1}: ${file} has no line ${line}, only ${one.length}.`] : []),
        ...(command !== undefined && !ranBy(command, activity) ? [noSuchCommand(n, command)] : [])];
    })];
  if (problems.length) return { problem: problems.join("\n") };
  const changed = files.flatMap(({ path, file, there }) => there && file.digest === undefined ? [path] : []);
  return { look: { state: "done", review: committed === undefined ? {} : { committed }, looks: [], started_at, ended_at, files: files.map(({ file }) => file), findings: findings.map(one => keptFinding({ ...one, file: at(one.file) }, "left", activity, files)), covered, unverified, ...(changed.length ? { changed_since: changed } : {}) } };
}

/** What a command printed, by its receipt. */
export type ReadPrinted = (call_id: string) => Promise<Pick<AgentCommandOutput, "stdout" | "stderr">>;
/**
 * With all that the commands `of` printed: of a long output the round's steps keep the first part only, or what the runtime gave the model, and what a failing
 * check says stands at its end. One whose receipt cannot be read has no output then, for its first part would be taken for the end.
 */
export const withPrinted = (activity: readonly AgentLookActivity[], of: (item: AgentLookActivity) => boolean, read: ReadPrinted): Promise<readonly AgentLookActivity[]> =>
  Promise.all(activity.map(async (item): Promise<AgentLookActivity> => {
    if (item.activity_kind !== "command" || !of(item)) return item;
    const { output: _part, ...step } = item, all = await read(item.call_id).then(({ stdout, stderr }) => [stdout, stderr].map(one => one.trimEnd()).filter(Boolean).join("\n"), () => "");
    return all ? { ...step, output: all } : step;
  }));
/** Whether a finding names this command as what shows it. */
export const shownBy = (findings: readonly { readonly command?: string | undefined }[], activity: readonly AgentLookActivity[]) => {
  const named = new Set(findings.flatMap(({ command }) => command === undefined ? [] : ranBy(command, activity)?.call_id ?? []));
  return ({ call_id }: AgentLookActivity) => named.has(call_id);
};

/** How much of what a command printed is kept with a finding: a failing check says what failed at its end. */
const PRINTED_LINES = 20, PRINTED_CHARS = 4_000;
/** "Fix this" puts it into the next round's task, which other devices read: where it is cut, no key may be cut (C-02). */
function endOf(output: string): string {
  const all = output.trimEnd(), end = all.split("\n").slice(-PRINTED_LINES).join("\n").slice(-PRINTED_CHARS);
  return end.length < all.length ? keptEnd(all, end.length) : all;
}

/** As it is kept: its command as the record of the look has it, with what shows it, so that the person can read it where it is told. `id`: it was found before. */
function keptFinding({ earlier: _earlier, command, ...finding }: AgentLookResult["findings"][number], stands: AgentLookFinding["stands"], activity: readonly AgentLookActivity[], changes: readonly FileChange[], id: string = randomUUID()): AgentLookFinding {
  const ran = command === undefined ? undefined : ranBy(command, activity), output = ran?.output ? endOf(ran.output) : "", lines = ran ? [] : changes.find(({ path }) => path === finding.file)?.around?.(finding.line) ?? [];
  return { id, ...finding, ...(ran ? { command: ran.target } : {}), ...(output ? { output } : {}), ...(lines.length ? { lines } : {}), stands };
}

/** What a model is told of the findings: what shows them on the page it reads for itself. */
export const toldFindings = (findings: readonly AgentLookFinding[]) => findings.map(({ id: _id, stands: _stands, output: _output, lines: _lines, ...finding }, at) => ({ number: at + 1, ...finding }));

const leftAsItIs = (look: AgentSecondLook): AgentSecondLook => look.findings.some(one => one.stands === "open") ? { ...look, findings: look.findings.map(one => one.stands === "open" ? { ...one, stands: "left" } : one) } : look;
/** A look that came to nothing. Where it was the one at the answer to what was found, the first stands, and so does what it found. */
const cameToNothing = (look: AgentSecondLook, why: Partial<Pick<AgentSecondLook, "missing" | "stop_category">>, ended_at?: string): AgentSecondLook =>
  ({ ...leftAsItIs(look), state: look.again ? "done" : "not-done", ...why, ...(ended_at === undefined ? {} : { ended_at }) });
/** As it reads once the work it is about is over, or the Host was gone meanwhile: what was going on then is not any more. */
export function settledLook(look: KeptLook): AgentSecondLook {
  if (look.state === "looking") return look.before ? settledLook(look.before) : cameToNothing(shownLook(look), { missing: "stopped" });
  // A deeper one that was cut off leaves what was known before.
  if (look.deeper?.state === "looking" && look.before) return settledLook(look.before);
  const { deeper, ...rest } = shownLook(look);
  return leftAsItIs(deeper?.state === "looking" ? rest : shownLook(look));
}

const material = (material_id: string, title: string, text: string): AgentTextMaterial => ({ material_id, title, text, told_once: true });

/** What the round is to be told. `untold`: it could not be, so what was found is left for the person as it is. */
export interface LookToTell { readonly findings: readonly AgentLookFinding[]; untold(): Promise<void> }

/**
 * Whether the round is still to read something the person added, or what was found: it goes on with that, and is looked at again as it ends. One that is
 * `applied` was read: the reply it was made with is the one the round would end with, and is only kept as it does.
 */
const unreadIn = (run: AgentRunView | undefined) => run?.turns.some(turn => turn.steer?.state === "received" && (turn.reminder?.kind === "second-look" || personalSupplement(turn) !== undefined)) === true;
/** Whether what was found in this piece of work was read by the AI that did it. */
const heardIn = (piece: readonly ReadRound[]) => { const state = piece.flatMap(({ run }) => run.turns.filter(turn => turn.reminder?.kind === "second-look")).at(-1)?.steer?.state; return state === "read" || state === "applied"; };
/** Whether the person added something to the work after this time: what that brought about is work of its own. */
const addedSince = (piece: readonly ReadRound[], then: string) => piece.some(({ run }) => run.turns.some(turn => personalSupplement(turn) !== undefined && turn.at !== null && Date.parse(turn.at) > Date.parse(then)));

/**
 * A piece of work as it is to be looked over: its rounds, its folder, the files it changed as they are now, and the looks the conversation has on record.
 * With it goes what stands before it and nobody has seen (`unseenBefore`): work that was cut off, and what sub-tasks of earlier rounds did when they were sent
 * on. `asked`: the person asks for it. Unasked, nobody looks where the piece changed nothing itself: an answer is not kept waiting for what was there before.
 */
async function workOf(ports: LookPorts, { session_id, run_id }: AgentRunRef, asked: boolean) {
  const rounds: readonly ListedRound[] = (await ports.rounds.rounds(session_id)).filter(one => !one.refused), at = rounds.findIndex(one => one.run_id === run_id);
  if (at < 0) return undefined;
  const own = pieceFrom(rounds, at), mine = await readPiece(ports.rounds, session_id, rounds.slice(own, at + 1)), last = mine.at(-1), folder = last?.run.frozen.directory?.canonical_path;
  if (!last || !folder) return undefined;
  // Where the platform goes on once a sub-task is back, what that did is what it goes on with; otherwise only one this work sent on itself is its own.
  if (!asked && !changedFiles(mine) && !(await helpedAfter(ports.rounds, session_id, rounds.slice(0, own), mine[0]!.run.started_at, folder, own < at ? "worked" : "sent")).length) return undefined;
  const looks = await ports.looks(session_id), { before, helped } = await unseenBefore(ports.rounds, session_id, rounds, own, folder, id => { const look = looks.get(id); return look && (ports.goesOn(id) ? look : settledLook(look)); }, asked), from = before.length ? rounds.findIndex(one => one.run_id === before[0]!.run.ref.run_id) : own;
  // What a sub-task did that an earlier round had first sent off stands at the end: no step of these rounds names it.
  const piece = [...before, ...mine.slice(0, -1), helped.length ? { ...last, children: [...last.children ?? [], ...helped] } : last];
  // A sub-task answers for all its attempts (`childWork`), and the step that names it has only one of them.
  const runs = new Set([...piece.map(({ run }) => run.ref.run_id), ...helped.flatMap(({ attempts = [] }) => attempts.map(one => one.run_id))]), helpers = new Set([...before, ...mine].flatMap(({ children = [] }) => children.map(child => child.session_id)));
  const written = ports.written(run => runs.has(run.run_id) || helpers.has(run.session_id)).flatMap(({ path, before }) => { const within = inFolder(folder, path); return within === undefined ? [] : [{ path: within, before }]; });
  /** A sub-task's step names a long path cut short; the record of the write has all of it. */
  const whole = (path: string) => cutShort(path) ? written.find(one => one.path.startsWith(path.slice(0, -1)))?.path ?? path : path;
  const paths = [...new Set(piece.flatMap(round => stepsInOrder(round).flatMap(({ step }) => step.kind === "change" ? inFolder(folder, whole(step.path)) ?? [] : [])))];
  if (!paths.length) return undefined;
  const lookIn = (rounds: readonly ReadRound[]) => rounds.flatMap(({ run }) => { const kept = looks.get(run.ref.run_id); return kept && !kept.review ? [{ run: run.ref, look: kept.before ? settledLook(kept) : kept as AgentSecondLook }] : []; }).at(-1);
  // That nobody had begun to look says nothing of what was found before that.
  const cut = lookIn(before.filter(({ run }) => looks.get(run.ref.run_id)?.missing !== "not-begun"))?.look;
  return { session_id, piece, mine, folder, paths, looks, last: lookIn(mine), shape: structure(piece),
    /** What had been found before the work was cut off and is not put right: it is asked about again, and where it still holds, whoever goes on with the work hears of it. */
    due: (cut?.findings ?? []).filter(one => one.stands === "open" || one.stands === "left"), there: cut?.session_id,
    /** Those nobody has looked at for that alone yet. */
    shapeSince: (look: AgentSecondLook | undefined) => structure(piece, look?.looks.filter(one => one.part === "structure" && one.found !== undefined).at(-1)?.started_at),
    now: () => Promise.all(paths.map(path => digestOf(folder, path))),
    /** What became of each file, of these alone where only these are asked about. */
    changes: (only?: readonly string[]) => Promise.all(paths.filter(path => !only || only.includes(path)).map(async path => fileChange(path, written.find(one => one.path === path)?.before, await textOf(folder, path)))),
    /** What was asked for, oldest first; `now` is what this piece of work answers. A round that goes on from another carries the same words: they are given once. */
    async asked() {
      const heard = rounds.slice(Math.max(0, from - EARLIER_ROUNDS), at + 1).flatMap((one, n) => one.run_id ? [{ one, run_id: one.run_id, now: n >= Math.min(from, EARLIER_ROUNDS) }] : []), told = new Set<string>();
      const views = await Promise.all(heard.map(async ({ run_id }) => piece.find(({ run }) => run.ref.run_id === run_id)?.run ?? await ports.rounds.read({ session_id, run_id })));
      return heard.flatMap(({ one, now }, n) => askedIn(one, views[n]!, told).map(said => ({ ...said, ...(now ? { now: true as const } : {}) })));
    },
    waived: [...looks.values()].flatMap(({ findings }) => findings.filter(one => one.stands === "waived")).map(({ file, problem }) => ({ file, problem })) };
}
type Work = NonNullable<Awaited<ReturnType<typeof workOf>>>;
const waivedIn = ({ waived }: Work) => waived.length ? [material("waived", "Findings the person said to leave", JSON.stringify(waived))] : [];
const changesIn = (work: Work, changes: readonly FileChange[]) => [material("changes", "The changes", changes.map(change => change.text).join("\n\n")), material("ran", "What was run", JSON.stringify(ranSoFar(work.piece)))];
const structureIn = ({ shape }: Pick<Work, "shape">) => shape.length ? [material("structure", "Packages and dependencies the changes added", JSON.stringify(shape))] : [];

/** A record several looks write to at once: one change after the other, each to what the one before it left. */
function recordOf(ports: LookPorts, run: AgentRunRef, signal: AbortSignal, first: KeptLook) {
  let record = first, writing: Promise<void> = Promise.resolve();
  return { now: () => record, change: (made: (record: KeptLook) => KeptLook) => writing = writing.then(async () => { record = made(record); if (!signal.aborted) await ports.keep(run, record); }) };
}
/** Looks made at once end together: where one of them cannot be kept, nobody waits for the others any more. */
async function together<T>(signal: AbortSignal, looks: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const own = new AbortController();
  try { return await looks(AbortSignal.any([signal, own.signal])); } catch (error) { own.abort(); throw error; }
}
/** One of its rounds began, or is over. */
const begunAt = (run_id: string | undefined, started_at: string, part: AgentLookPart) => ({ ...(run_id === undefined ? {} : { run_id }), started_at, ...(part === "again" ? { again: true as const } : part === "whole" ? {} : { part }) });
const overAt = (looks: AgentSecondLook["looks"], run_id: string | undefined, ended_at: string, found?: number): AgentSecondLook["looks"] =>
  looks.map(one => one.run_id === run_id ? { ...one, ended_at, ...(found === undefined ? {} : { found }) } : one);

/**
 * Looks at the piece of work this round is about to end, where that is still to be done. `look`: asks the other AI. Answers what the round is to be told;
 * `"waits"`: it has something to read yet, so it goes on; undefined: it may end. Nothing is written once `signal` is aborted (C-09): a record left in
 * the middle reads as one that was stopped (`settledLook`). `wish`: the person asks for it, of work that is over, so nobody is told and what is found is theirs.
 */
export const secondLook: typeof lookOnce = (ports, of, look, signal, wish) => together(signal, signal => lookOnce(ports, of, look, signal, wish));
async function lookOnce(ports: LookPorts, of: AgentRunRef, look: (asked: AgentLookAsked) => Promise<AgentLookAnswer>, signal: AbortSignal, wish?: Pick<AgentLookWish, "only">): Promise<LookToTell | "waits" | undefined> {
  const work = await workOf(ports, of, wish !== undefined);
  // What the person stopped is theirs: nobody looks over what it left, unless they ask for it.
  if (!work || !wish && work.mine.some(one => one.stopped)) return undefined;
  const { mine, last } = work, keep = async (run: AgentRunRef, kept: AgentSecondLook | undefined) => { if (!signal.aborted) await ports.keep(run, kept); };
  /** Nobody has looked yet, whatever is on record: the round was to go on first. */
  const unbegun = last?.look.missing === "not-begun", held = unbegun ? undefined : last;
  if (!wish && unreadIn(mine.at(-1)?.run)) {
    // Should it have no reply left to go on with, it ends here: then it is on record that nobody looked.
    if (!last) await keep(of, notBegun(ports.now()));
    return "waits";
  }
  const files = await work.now(), moved = held ? changedSince(held.look.files, files) : [];
  // One that reads as going on, and with nothing known before it, was cut off with the Host.
  const anew = wish !== undefined || !held || held.look.state === "looking" || moved.length > 0 && addedSince(mine, held.look.started_at), before = anew ? undefined : held?.look, open = before?.findings.some(one => one.stands === "open") === true;
  // Once for what was asked, and once more for what was put right.
  if (held && before) {
    if (before.state !== "done") return undefined;
    if (!open || before.again) {
      // One that goes on with that round meanwhile says at its end what has changed since.
      if (moved.length && !ports.goesOn(held.run.run_id) && JSON.stringify(moved) !== JSON.stringify(before.changed_since)) await keep(held.run, { ...before, changed_since: moved });
      return undefined;
    }
    if (!heardIn(mine) || !moved.length) { await keep(held.run, leftAsItIs(before)); return undefined; }
  }
  const run = before ? held!.run : of, only = wish?.only === "changed" && held ? moved : undefined;
  // What was found before and is not put right is asked about by number, also where more was asked for since: none of it may drop out of sight.
  const isDue = (one: AgentLookFinding) => (one.stands === "open" || one.stands === "left") && (!only || only.includes(one.file)), known: readonly AgentLookFinding[] = held?.look.findings ?? work.due.map(one => ({ ...one, stands: wish ? "left" : "open" })), due = known.filter(isDue), settled = known.filter(one => !isDue(one));
  const changes = (await work.changes(only)).filter(change => before || !change.same);
  // All of it was put back as it was, or nothing of it has changed since.
  if (!changes.length) { if (unbegun) await keep(last!.run, undefined); return undefined; }

  // What was asked for since is looked at in the same place: it has seen the rest.
  const taken = held !== undefined && ports.goesOn(held.run.run_id), there = taken ? undefined : held ? held.look.session_id : work.there, part = before ? "again" as const : "whole" as const, asked = [material("asked", "What was asked for", JSON.stringify(await work.asked()))];
  const { missing: _missing, stop_category: _category, changed_since: _changed, ended_at: _ended, deeper: _deeper, ...was }: AgentSecondLook = before ? { ...before, again: true }
    : { state: "looking", files, looks: taken ? [] : held?.look.looks ?? [], findings: known, unverified: [], started_at: ports.now(), ...(there ? { session_id: there } : {}), ...(wish ? { by_person: true as const } : {}) };
  const record = recordOf(ports, run, signal, { ...was, state: "looking", files, ...(wish && held?.look.state === "done" ? { before: held.look } : {}) });
  await record.change(one => one);
  const one = (part: AgentLookPart, materials: readonly AgentTextMaterial[], earlier: number, session_id?: string) => oneLook({ of, part, materials, signal, ...(session_id ? { session_id } : {}), refuse: (result, activity) => lookProblem(result as AgentLookResult, changes, activity, earlier) }, look, ports.now,
    { ...(part === "structure" ? {} : { opened: session_id => record.change(one => ({ ...one, session_id })) }), began: made => record.change(one => ({ ...one, looks: [...one.looks, made] })), over: (run_id, ended_at, found) => record.change(one => ({ ...one, looks: overAt(one.looks, run_id, ended_at, found) })) });
  // Where a package or a dependency was added, one more looks only at that, beside the first. What it found before is asked about with the rest by number, so it is given only what came since.
  const shape = work.shapeSince(held?.look);
  const [answer, shaped] = await Promise.all([one(part, [...(before ? [] : asked), ...(due.length ? [material("findings", "Your findings", JSON.stringify(toldFindings(due)))] : []), ...waivedIn(work), ...changesIn(work, changes)], due.length, there),
    !shape.length ? undefined : one("structure", [...asked, ...waivedIn(work), ...changesIn(work, changes), ...structureIn({ shape })], 0)]);
  const ended_at = ports.now();
  const besides = (stands: "open" | "left") => !shaped || "missing" in shaped ? [] : (shaped.result as AgentLookResult).findings.map((one): AgentLookFinding => ({ ...keptFinding(one, stands, shaped.activity, changes), angle: "structure" }));
  // One the person asked for that came to nothing takes nothing from what was known. What the one beside it found is the person's then.
  if ("missing" in answer) {
    await record.change(one => { const came = wish && held?.look.state === "done" ? { ...leftAsItIs(held.look), ...answer } : cameToNothing(shownLook(one), answer, ended_at); return { ...came, findings: [...came.findings, ...besides("left")] }; });
    return undefined;
  }
  const { activity } = answer, result = answer.result as AgentLookResult, meanwhile = changedSince(files, await work.now());
  const still = new Map(result.findings.flatMap(one => one.earlier === undefined ? [] : [[one.earlier, one] as const]));
  // One the round has answered already is not told to it again, and where there is no round to tell, it is the person's.
  const next = before || wish ? "left" : "open", fresh = result.findings.filter(one => one.earlier === undefined);
  const findings = [...settled, ...due.map((one, n): AgentLookFinding => { const now = still.get(n + 1); return now ? keptFinding(now, one.stands === "left" || heardIn(mine) ? "left" : next, activity, changes, one.id) : { ...one, stands: "fixed" }; }),
    ...fresh.map(one => keptFinding(one, next, activity, changes)), ...besides(next)], tell = findings.filter(one => one.stands === "open");
  await record.change(one => ({ ...shownLook(one), state: "done", ended_at, findings, covered: result.covered, unverified: result.unverified, ...(meanwhile.length ? { changed_since: meanwhile } : {}) }));
  return !tell.length || signal.aborted ? undefined : { findings: tell, untold: () => record.change(leftAsItIs) };

  function notBegun(started_at: string): AgentSecondLook { return { state: "not-done", missing: "not-begun", looks: [], started_at, files: [], findings: [], unverified: [] }; }
}

/** One look, with its round on the record as it begins and ends. */
async function oneLook(asked: Omit<AgentLookAsked, "opened" | "began">, look: (asked: AgentLookAsked) => Promise<AgentLookAnswer>, now: () => string,
  on: { opened?(session_id: string): Promise<void>; began(made: AgentSecondLook["looks"][number]): Promise<void>; over(run_id: string, ended_at: string, found?: number): Promise<void> }): Promise<AgentLookAnswer> {
  let run_id: string | undefined;
  const asked_at = now(), answer = await look({ ...asked, opened: async id => on.opened?.(id), began: async ref => { run_id = ref.run_id; await on.began(begunAt(run_id, now(), asked.part)); } });
  if (run_id !== undefined) await on.over(run_id, now(), "missing" in answer ? undefined : "verdicts" in answer.result ? answer.result.verdicts.filter(one => one.holds && one.same_as === undefined).length : answer.result.findings.length);
  // That one of several could not begin is on the record with the others, or nobody would know that it did not look.
  else if (asked.part !== "whole" && asked.part !== "again") await on.began({ ...begunAt(undefined, asked_at, asked.part), ended_at: now() });
  return answer;
}

/**
 * Looks more closely at work that is over, as the person asks (115-8): each angle by an AI of its own, all at once, and then one that argues against what they
 * found and what was still left before. What was known stays on the record until this is done; stopped in the middle, it is as it was.
 */
export const deeperLook: typeof lookFrom = (ports, of, look, signal, angles) => together(signal, signal => lookFrom(ports, of, look, signal, angles));
async function lookFrom(ports: LookPorts, of: AgentRunRef, look: (asked: AgentLookAsked) => Promise<AgentLookAnswer>, signal: AbortSignal, angles: readonly AgentLookAngle[]): Promise<void> {
  const work = await workOf(ports, of, true), changes = work ? (await work.changes()).filter(change => !change.same) : [];
  if (!work || !changes.length) return;
  const { last } = work, files = await work.now(), started_at = ports.now();
  const then = last && settledLook(last.look);
  const record = recordOf(ports, last?.run ?? of, signal, { ...(then ?? { state: "not-done", missing: "not-begun", looks: [], started_at, files, findings: work.due.map(one => ({ ...one, stands: "left" as const })), unverified: [] }), ...(then ? { before: then } : {}), deeper: { state: "looking", started_at, angles, looks: [], refuted: [] } });
  const deeper = (made: (deeper: AgentDeeperLook) => AgentDeeperLook) => record.change(one => ({ ...one, deeper: made(one.deeper!) }));
  await deeper(one => one);
  const asked = [material("asked", "What was asked for", JSON.stringify(await work.asked()))], given = [...asked, ...waivedIn(work), ...changesIn(work, changes), ...structureIn(work)];
  const on = { began: (made: AgentSecondLook["looks"][number]) => deeper(one => ({ ...one, looks: [...one.looks, made] })), over: (run_id: string, ended_at: string, found?: number) => deeper(one => ({ ...one, looks: overAt(one.looks, run_id, ended_at, found) })) };
  const answers = await Promise.all(angles.map(async angle => ({ angle, answer: await oneLook({ of, part: angle, materials: given, signal, refuse: (result, activity) => lookProblem(result as AgentLookResult, changes, activity) }, look, ports.now, on) })));
  if (signal.aborted) return;
  const came = answers.flatMap(({ angle, answer }) => "missing" in answer ? [] : [{ angle, activity: answer.activity, result: answer.result as AgentLookResult }]);
  if (!came.length) { const why = answers.flatMap(({ answer }) => "missing" in answer && answer.stop_category ? [answer.stop_category] : [])[0]; await record.change(one => ({ ...shownLook(one), deeper: { ...one.deeper!, state: "not-done", ended_at: ports.now(), refuted: then?.deeper?.refuted ?? [], ...(why ? { stop_category: why } : {}) } })); return; }
  const known = record.now().findings, due = known.filter(one => one.stands === "left"), found = [...due, ...came.flatMap(({ angle, activity, result }) => result.findings.map((one): AgentLookFinding => ({ ...keptFinding(one, "left", activity, changes), angle })))];
  const argued = found.length ? await oneLook({ of, part: "refute", materials: [...asked, material("findings", "The findings", JSON.stringify(toldFindings(found))), ...changesIn(work, changes)], signal, refuse: result => refuteProblem(result as AgentRefuteResult, found.length) }, look, ports.now, on) : undefined;
  if (signal.aborted) return;
  // Nobody argued against them: they stand as they were found, and the record says that nobody did.
  const unargued = argued !== undefined && "missing" in argued, verdicts = new Map((argued && !("missing" in argued) ? (argued.result as AgentRefuteResult).verdicts : []).map(one => [one.finding, one])), ended_at = ports.now();
  const stands = (n: number) => { const said = verdicts.get(n + 1); return !said || said.holds && said.same_as === undefined; }, held = found.filter((_one, n) => stands(n));
  // What was said to be the same as another is kept too, with which one that is: nothing anybody found goes without a word.
  const refuted = found.flatMap(({ id, problem, file, line }, n) => stands(n) ? [] : [{ id, problem, file, line, why: verdicts.get(n + 1)!.why, ...(verdicts.get(n + 1)!.same_as === undefined ? {} : { same_as: found[verdicts.get(n + 1)!.same_as! - 1]!.id }) }]);
  const meanwhile = changedSince(files, await work.now());
  await record.change(one => { const { missing: _missing, stop_category: _category, covered: _covered, changed_since: _changed, ...was } = shownLook(one); return { ...was, state: "done", by_person: true, ended_at, files, findings: [...known.filter(one => one.stands !== "left"), ...held],
    unverified: [...new Set(came.flatMap(({ result }) => result.unverified))], ...(meanwhile.length ? { changed_since: meanwhile } : {}), deeper: { ...was.deeper!, state: "done", ended_at, refuted, ...(unargued ? { unargued } : {}) } }; });
}

/** Why the verdicts do not stand: each finding has one, and what says the same as another is as good as that one. */
export function refuteProblem({ verdicts }: AgentRefuteResult, findings: number): string | undefined {
  const by = new Map(verdicts.map(one => [one.finding, one])), missing = Array.from({ length: findings }, (_, at) => at + 1).filter(number => !by.has(number));
  const problems = [...(missing.length ? [`No verdict on finding ${missing.join(", ")}.`] : []), ...(by.size < verdicts.length ? ["A finding has more than one verdict."] : []),
    ...verdicts.flatMap(({ finding, same_as }) => [...(finding > findings ? [`There is no finding ${finding}.`] : []), ...(same_as !== undefined && (same_as === finding || !by.get(same_as)?.holds || by.get(same_as)?.same_as !== undefined) ? [`Finding ${finding} is said to be the same as ${same_as}, which is not one that holds by itself.`] : [])])];
  return problems.length ? problems.join("\n") : undefined;
}
