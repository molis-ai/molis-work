import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { DiffOp } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { compareTexts } from "@molis-ai/molis-work-plugin-sdk";
import { personalSupplement, stepsInOrder, type AgentRunRef, type AgentRunView, type AgentTextMaterial, type CommandEnd } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentLookActivity, AgentLookAnswer, AgentLookAsked, AgentLookFinding, AgentLookLine, AgentLookResult, AgentLookWish, AgentLookedFile, AgentSecondLook } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import { isProtectedWorkspacePath } from "../adapters/prologue-common.js";
import { insideOf } from "./command-line.js";
import { goesOn, pieceFrom, readPiece, type ListedRound, type ReadRound, type WorkPorts } from "./work-rounds.js";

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
  written(runs: readonly AgentRunRef[]): readonly { readonly path: string; readonly before: string | null }[];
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

/** Packages and dependencies the work added, as the Host noted them while it went on. */
const structure = (piece: readonly ReadRound[]) => piece.flatMap(({ run }) => run.turns.flatMap(({ reminder }) => reminder?.kind === "macro" ? reminder.changes : []));

/** Earlier words of the conversation that are given along: what this piece answers often leans on them ("do the same for the other page"). */
const EARLIER_ROUNDS = 6;

const spaced = (command: string) => command.replace(/\s+/gu, " ").trim();
/** A command line as the look names it, by a part of it, against how the record has it: that one may be cut, and carries the shell it ran in. */
const sameCommand = (said: string, kept: string) => { const one = spaced(said), other = spaced(kept); return other.includes(one) || other.endsWith("…") && one.startsWith(other.slice(0, -1)); };
const ranBy = (command: string, activity: readonly AgentLookActivity[]) => activity.find(item => item.activity_kind === "command" && item.command_end !== undefined && sameCommand(command, item.target));

/** Why a result does not stand: a finding that points past the changes, or names a command the look never ran. `findings`: how many it answers to, the second time. */
export function lookProblem({ findings }: AgentLookResult, changes: readonly FileChange[], activity: readonly AgentLookActivity[], earlier = 0): string | undefined {
  const problems = findings.flatMap(({ file, line, command, earlier: still }, at) => {
    const change = changes.find(({ path }) => path === file), of = `Finding ${at + 1}`;
    return [
      ...(!change ? [`${of}: ${file} is not one of the changed files (${changes.map(({ path }) => path).join(", ")}). Point at the changed line that brings it about, or leave the finding out.`]
        : change.lines && !change.lines.has(line) ? [`${of}: line ${line} of ${file} is neither changed nor beside a change. Point at the changed line that brings it about, or leave the finding out.`] : []),
      ...(command !== undefined && !ranBy(command, activity) ? [`${of}: no command of yours in this look is on record as "${command}". Run it, or leave \`command\` out and say what in the code shows it.`] : []),
      ...(still !== undefined && still > earlier ? [`${of}: there is no earlier finding ${still}.`] : []),
    ];
  });
  return problems.length ? problems.join("\n") : undefined;
}

/** How much of what a command printed is kept with a finding: a failing check says what failed at its end. */
const PRINTED_LINES = 20, PRINTED_CHARS = 4_000;
const endOf = (output: string) => output.trimEnd().split("\n").slice(-PRINTED_LINES).join("\n").slice(-PRINTED_CHARS);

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
  ({ ...leftAsItIs(look), state: look.again ? "done" : "not-done", ...why, ...(ended_at === undefined ? {} : { ended_at, looks: overAt(look.looks, ended_at) }) });
const overAt = (looks: AgentSecondLook["looks"], ended_at: string, found?: number): AgentSecondLook["looks"] =>
  looks.map((one, at) => at === looks.length - 1 && one.ended_at === undefined ? { ...one, ended_at, ...(found === undefined ? {} : { found }) } : one);
/** As it reads once the work it is about is over, or the Host was gone meanwhile: what was going on then is not any more. */
export const settledLook = (look: KeptLook): AgentSecondLook => look.state !== "looking" ? leftAsItIs(shownLook(look)) : look.before ? leftAsItIs(look.before) : cameToNothing(shownLook(look), { missing: "stopped" });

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
 * Looks at the piece of work this round is about to end, where that is still to be done. `looker`: asks the other AI. Answers what the round is to be told;
 * `"waits"`: it has something to read yet, so it goes on; undefined: it may end. Nothing is written once `signal` is aborted (C-09): a record left in
 * the middle reads as one that was stopped (`settledLook`). `wish`: the person asks for it, of work that is over, so nobody is told and what is found is theirs.
 */
export async function secondLook(ports: LookPorts, of: AgentRunRef, look: (asked: AgentLookAsked) => Promise<AgentLookAnswer>, signal: AbortSignal, wish?: AgentLookWish): Promise<LookToTell | "waits" | undefined> {
  const { session_id, run_id } = of, rounds: readonly ListedRound[] = (await ports.rounds.rounds(session_id)).filter(one => !one.refused), at = rounds.findIndex(one => one.run_id === run_id);
  if (at < 0) return undefined;
  const from = pieceFrom(rounds, at), piece = await readPiece(ports.rounds, session_id, rounds.slice(from, at + 1)), folder = piece.at(-1)?.run.frozen.directory?.canonical_path;
  // What the person stopped is theirs: nobody looks over what it left, unless they ask for it.
  if (!folder || !wish && piece.some(one => one.stopped)) return undefined;
  const runs = piece.flatMap(({ run, children = [] }) => [run.ref, ...(children.length ? run.activity.flatMap(item => item.child_run ? [item.child_run] : []) : [])]);
  const written = ports.written(runs).flatMap(({ path, before }) => { const within = inFolder(folder, path); return within === undefined ? [] : [{ path: within, before }]; });
  /** A sub-task's step names a long path cut short; the record of the write has all of it. */
  const whole = (path: string) => path.endsWith("…") ? written.find(one => one.path.startsWith(path.slice(0, -1)))?.path ?? path : path;
  const paths = [...new Set(piece.flatMap(round => stepsInOrder(round).flatMap(({ step }) => step.kind === "change" ? inFolder(folder, whole(step.path)) ?? [] : [])))];
  if (!paths.length) return undefined;
  const keep = async (run: AgentRunRef, kept: AgentSecondLook | undefined) => { if (!signal.aborted) await ports.keep(run, kept); };
  const looks = await ports.looks(session_id), last = piece.flatMap(({ run }) => { const kept = looks.get(run.ref.run_id); return kept ? [{ run: run.ref, look: kept.state === "looking" && kept.before ? settledLook(kept) : kept as AgentSecondLook }] : []; }).at(-1);
  /** Nobody has looked yet, whatever is on record: the round was to go on first. */
  const unbegun = last?.look.missing === "not-begun", held = unbegun ? undefined : last;
  if (!wish && unreadIn(piece.at(-1)?.run)) {
    // Should it have no reply left to go on with, it ends here: then it is on record that nobody looked.
    if (!last) await keep(of, { state: "not-done", missing: "not-begun", looks: [], started_at: ports.now(), files: [], findings: [], unverified: [] });
    return "waits";
  }
  const files = await Promise.all(paths.map(path => digestOf(folder, path))), moved = held ? changedSince(held.look.files, files) : [];
  // One that reads as going on, and with nothing known before it, was cut off with the Host.
  const anew = wish !== undefined || !held || held.look.state === "looking" || moved.length > 0 && addedSince(piece, held.look.started_at), before = anew ? undefined : held?.look, open = before?.findings.some(one => one.stands === "open") === true;
  // Once for what was asked, and once more for what was put right.
  if (held && before) {
    if (before.state !== "done") return undefined;
    if (!open || before.again) {
      // One that goes on with that round meanwhile says at its end what has changed since.
      if (moved.length && !ports.goesOn(held.run.run_id) && JSON.stringify(moved) !== JSON.stringify(before.changed_since)) await keep(held.run, { ...before, changed_since: moved });
      return undefined;
    }
    if (!heardIn(piece) || !moved.length) { await keep(held.run, leftAsItIs(before)); return undefined; }
  }
  const run = before ? held!.run : of, only = wish?.only === "changed" && held ? moved : undefined;
  // What was found before and is not put right is asked about by number, also where more was asked for since: none of it may drop out of sight.
  const isDue = (one: AgentLookFinding) => (one.stands === "open" || one.stands === "left") && (!only || only.includes(one.file)), known = held?.look.findings ?? [], due = known.filter(isDue), settled = known.filter(one => !isDue(one));

  const changes = (await Promise.all(paths.filter(path => !only || only.includes(path)).map(async path => fileChange(path, written.find(one => one.path === path)?.before, await textOf(folder, path))))).filter(change => before || !change.same);
  // All of it was put back as it was, or nothing of it has changed since.
  if (!changes.length) { if (unbegun) await keep(last!.run, undefined); return undefined; }
  const shape = structure(piece), heard = before ? [] : rounds.slice(Math.max(0, from - EARLIER_ROUNDS), at + 1).flatMap((one, n) => one.run_id ? [{ one, run_id: one.run_id, now: n >= Math.min(from, EARLIER_ROUNDS) }] : []);
  // Oldest first; `now` is what this piece of work answers. A round that goes on from another carries the same words: they are given once.
  const views = await Promise.all(heard.map(async ({ run_id }) => piece.find(({ run }) => run.ref.run_id === run_id)?.run ?? await ports.rounds.read({ session_id, run_id }))), told = new Set<string>();
  const asked = heard.flatMap(({ one, now }, n) => askedIn(one, views[n]!, told).map(said => ({ ...said, ...(now ? { now: true as const } : {}) })));
  const waived = [...looks.values()].flatMap(({ findings }) => findings.filter(one => one.stands === "waived")).map(({ file, problem }) => ({ file, problem }));
  const materials = [
    ...(before ? [] : [material("asked", "What was asked for", JSON.stringify(asked))]),
    ...(due.length ? [material("findings", "Your findings", JSON.stringify(toldFindings(due)))] : []),
    ...(waived.length ? [material("waived", "Findings the person said to leave", JSON.stringify(waived))] : []),
    material("changes", "The changes", changes.map(change => change.text).join("\n\n")),
    material("ran", "What was run", JSON.stringify(ranSoFar(piece))),
    ...(shape.length && !before ? [material("structure", "Packages and dependencies the changes added", JSON.stringify(shape))] : []),
  ];

  // What was asked for since is looked at in the same place: it has seen the rest.
  const taken = held !== undefined && ports.goesOn(held.run.run_id), there = taken ? undefined : held?.look.session_id, { missing: _missing, stop_category: _category, changed_since: _changed, ended_at: _ended, ...was }: AgentSecondLook = before ? { ...before, again: true }
    : { state: "looking", files, looks: taken ? [] : held?.look.looks ?? [], findings: known, unverified: [], started_at: ports.now(), ...(there ? { session_id: there } : {}), ...(wish ? { by_person: true as const } : {}) };
  let record: KeptLook = { ...was, state: "looking", files, ...(wish && held?.look.state === "done" ? { before: held.look } : {}) };
  await keep(run, record);
  const answer = await look({ of, ...(there ? { session_id: there } : {}), again: before !== undefined, materials, signal, refuse: (result, activity) => lookProblem(result, changes, activity, due.length),
    opened: async id => { record = { ...record, session_id: id }; await keep(run, record); },
    began: async ref => { record = { ...record, looks: [...record.looks, { run_id: ref.run_id, started_at: ports.now(), ...(before ? { again: true as const } : {}) }] }; await keep(run, record); } });
  const ended_at = ports.now();
  // One the person asked for that came to nothing takes nothing from what was known.
  if ("missing" in answer) { await keep(run, wish && held?.look.state === "done" ? { ...leftAsItIs(held.look), ...answer } : cameToNothing(shownLook(record), answer, ended_at)); return undefined; }
  const { result, activity } = answer, meanwhile = changedSince(files, await Promise.all(paths.map(path => digestOf(folder, path))));
  const still = new Map(result.findings.flatMap(one => one.earlier === undefined ? [] : [[one.earlier, one] as const]));
  // One the round has answered already is not told to it again, and where there is no round to tell, it is the person's.
  const next = before || wish ? "left" : "open";
  const findings = [...settled, ...due.map((one, n): AgentLookFinding => { const now = still.get(n + 1); return now ? keptFinding(now, one.stands === "left" || heardIn(piece) ? "left" : next, activity, changes, one.id) : { ...one, stands: "fixed" }; }),
    ...result.findings.filter(one => one.earlier === undefined).map(one => keptFinding(one, next, activity, changes))], tell = findings.filter(one => one.stands === "open");
  const done: AgentSecondLook = { ...shownLook(record), state: "done", ended_at, looks: overAt(record.looks, ended_at, result.findings.length), findings, covered: result.covered, unverified: result.unverified, ...(meanwhile.length ? { changed_since: meanwhile } : {}) };
  await keep(run, done);
  return !tell.length || signal.aborted ? undefined : { findings: tell, untold: () => keep(run, leftAsItIs(done)) };
}
