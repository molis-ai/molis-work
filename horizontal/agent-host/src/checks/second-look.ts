import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import type { DiffOp } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { compareTexts } from "@molis-ai/molis-work-plugin-sdk";
import { personalSupplement, stepsInOrder, type AgentRunRef, type AgentRunView, type AgentTextMaterial, type CommandEnd, type TrailActivity } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentLookAnswer, AgentLookAsked, AgentLookFinding, AgentLookMissing, AgentLookResult, AgentLookedFile, AgentSecondLook } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import { pieceFrom, readPiece, type ListedRound, type ReadRound, type WorkPorts } from "./work-rounds.js";

/**
 * The second look at a piece of work (115-8): once the records show nothing unsettled any more, another AI looks over what was changed since the person
 * last wrote, without having seen how it was done. What it finds is told to the round once; what the round changes for it is looked at once more, and
 * that is the end of it, whatever is left.
 */

export interface LookPorts {
  readonly rounds: WorkPorts;
  /** The record kept with a round, and a change to it. */
  kept(run: AgentRunRef): Promise<AgentSecondLook | undefined>;
  keep(run: AgentRunRef, look: AgentSecondLook): Promise<void>;
  /** A file's text before these rounds first wrote it: null where it was not there. Undefined: not on record. */
  textBefore(runs: readonly AgentRunRef[], path: string): string | null | undefined;
  now(): string;
}

/** Lines beside a change that are shown with it and may be pointed at. */
const AROUND = 3;
/** A text longer than this is named and not compared: the look reads it itself. */
const COMPARED_CHARS = 1_000_000;

export interface FileChange { readonly path: string; readonly text: string; /** The lines of the file as it is now that were changed or stand beside one. Undefined: not known, so any is taken. */ readonly lines?: ReadonlySet<number> }

/** Where a line of the comparison is in the file as it is now; nowhere for one that went. */
const lineNow = (op: DiffOp) => op.kind === "delete" ? undefined : op.after;

/** What became of a file, as a patch is written, and which of its lines may be pointed at. */
export function fileChange(path: string, before: string | null | undefined, after: string | undefined): FileChange {
  if (after === undefined) return { path, text: `--- ${path}\n(it is not there now, or cannot be read as text)` };
  if (before === undefined || (before?.length ?? 0) + after.length > COMPARED_CHARS) return { path, text: `--- ${path}\n(${before === undefined ? "its text before the change is not on record" : "too long to compare here"}: read the file)` };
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
  return { path, text: shown.join("\n"), lines };
}

const inside = (folder: string, path: string) => { const at = isAbsolute(path) ? relative(folder, path) : path; return at !== "" && !at.startsWith("..") && !isAbsolute(at) ? at : undefined; };
const textOf = (folder: string, path: string) => readFile(join(folder, path)).then(bytes => bytes.includes(0) ? undefined : bytes.toString("utf8"), () => undefined);
const digestOf = async (folder: string, path: string): Promise<AgentLookedFile> =>
  readFile(join(folder, path)).then(bytes => ({ path, digest: createHash("sha256").update(bytes).digest("hex") }), () => ({ path }));
const changedSince = (then: readonly AgentLookedFile[], now: readonly AgentLookedFile[]) =>
  now.filter(one => { const was = then.find(({ path }) => path === one.path); return !was || was.digest !== one.digest; }).map(({ path }) => path);

/** What the person asked for, in their own words, oldest first: `now` is what this piece of work answers. */
const asked = (earlier: readonly AgentRunView[], piece: readonly ReadRound[]) => {
  const words = (run: AgentRunView) => [...run.original_input?.written_by === "person" ? [run.original_input.text] : [], ...run.turns.flatMap(turn => { const said = personalSupplement(turn); return said === undefined ? [] : [said]; })];
  return [...earlier.flatMap(run => words(run).map(text => ({ text }))), ...piece.flatMap(({ run }) => words(run).map(text => ({ text, now: true as const })))];
};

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
/** A command line as the look names it, by how it begins, against how the record has it: that one may be cut, or carry the shell it ran in. */
const sameCommand = (said: string, kept: string) => { const one = spaced(said), other = spaced(kept); return other.includes(one) || other.endsWith("…") && one.startsWith(other.slice(0, -1)); };
const ranBy = (command: string, activity: readonly TrailActivity[]) => activity.find(item => item.activity_kind === "command" && item.command_end !== undefined && sameCommand(command, item.target));

/** Why a result does not stand: a finding that points past the changes, or names a command the look never ran. `findings`: how many it answers to, the second time. */
export function lookProblem({ findings }: AgentLookResult, changes: readonly FileChange[], activity: readonly TrailActivity[], earlier = 0): string | undefined {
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

/** As it is kept: its command as the record of the look has it. */
const keptFinding = ({ earlier: _earlier, command, ...finding }: AgentLookResult["findings"][number], stands: AgentLookFinding["stands"], activity: readonly TrailActivity[]): AgentLookFinding => {
  const ran = command === undefined ? undefined : ranBy(command, activity);
  return { ...finding, ...(ran ? { command: ran.target } : {}), stands };
};

/** What the round is told of the findings. */
export const toldFindings = (findings: readonly AgentLookFinding[]) => findings.map(({ stands: _stands, ...finding }, at) => ({ number: at + 1, ...finding }));

/** A look that came to nothing. What was found before stands: nobody has looked at the answer to it. */
const cameToNothing = (look: AgentSecondLook, missing: AgentLookMissing, ended_at?: string): AgentSecondLook =>
  ({ ...look, state: look.findings.length ? "done" : "not-done", missing, ...(ended_at === undefined ? {} : { ended_at }), findings: look.findings.map(one => one.stands === "open" ? { ...one, stands: "left" } : one) });
export const cutOff = (look: AgentSecondLook) => cameToNothing(look, "stopped");

const material = (material_id: string, title: string, text: string): AgentTextMaterial => ({ material_id, title, text, told_once: true });

/**
 * Looks at the piece of work this round is about to end, where that is still to be done. Answers the findings the round is to be told of; undefined: it
 * may end. `look`: asks the other AI.
 */
export async function secondLook(ports: LookPorts, { session_id, run_id }: AgentRunRef, look: (asked: AgentLookAsked) => Promise<AgentLookAnswer>, signal: AbortSignal): Promise<readonly AgentLookFinding[] | undefined> {
  const rounds: readonly ListedRound[] = (await ports.rounds.rounds(session_id)).filter(one => !one.refused), at = rounds.findIndex(one => one.run_id === run_id);
  if (at < 0) return undefined;
  const from = pieceFrom(rounds, at), piece = await readPiece(ports.rounds, session_id, rounds.slice(from, at + 1)), folder = piece.at(-1)?.run.frozen.directory?.canonical_path;
  // What the person stopped is theirs: nobody looks over what it left.
  if (!folder || piece.some(one => one.stopped)) return undefined;
  const paths = [...new Set(piece.flatMap(round => stepsInOrder(round).flatMap(({ step }) => step.kind === "change" ? inside(folder, step.path) ?? [] : [])))];
  if (!paths.length) return undefined;
  let held: { readonly run: AgentRunRef; readonly look: AgentSecondLook } | undefined;
  for (const { run } of piece) { const kept = await ports.kept(run.ref); if (kept) held = { run: run.ref, look: kept }; }
  const files = await Promise.all(paths.map(path => digestOf(folder, path)));
  const before = held?.look, open = before?.findings.filter(one => one.stands === "open") ?? [];
  // Once for a piece of work, and once more for what was put right.
  if (before && (before.state !== "done" || !open.length || before.run_ids.length > 1)) return undefined;
  const run = held?.run ?? { session_id, run_id };
  if (before && !changedSince(before.files, files).length) {
    await ports.keep(run, { ...before, findings: before.findings.map(one => ({ ...one, stands: "left" })) });
    return undefined;
  }

  const runs = piece.flatMap(({ run, children = [] }) => [run.ref, ...(children.length ? run.activity.flatMap(item => item.child_run ? [item.child_run] : []) : [])]);
  const changes = await Promise.all(paths.map(async path => fileChange(path, ports.textBefore(runs, path), await textOf(folder, path))));
  const shape = structure(piece), earlier = before ? [] : await Promise.all(rounds.slice(Math.max(0, from - EARLIER_ROUNDS), from).flatMap(one => one.run_id ? [ports.rounds.read({ session_id, run_id: one.run_id })] : []));
  const materials = [
    ...(before ? [material("findings", "Your findings", JSON.stringify(toldFindings(open)))] : [material("asked", "What the person asked for", JSON.stringify(asked(earlier, piece)))]),
    material("changes", "The changes", changes.map(change => change.text).join("\n\n")),
    material("ran", "What was run", JSON.stringify(ranSoFar(piece))),
    ...(shape.length && !before ? [material("structure", "Packages and dependencies the changes added", JSON.stringify(shape))] : []),
  ];

  let record: AgentSecondLook = before ? { ...before, state: "looking", files } : { state: "looking", run_ids: [], started_at: ports.now(), files, findings: [], unverified: [] };
  await ports.keep(run, record);
  const answer = await look({ ...(before?.session_id ? { again: before.session_id } : {}), materials, signal, refuse: (result, activity) => lookProblem(result, changes, activity, open.length),
    began: async ref => { record = { ...record, session_id: ref.session_id, run_ids: [...record.run_ids, ref.run_id] }; await ports.keep(run, record); } });
  const ended_at = ports.now();
  if ("missing" in answer) {
    await ports.keep(run, cameToNothing(record, answer.missing, ended_at));
    return undefined;
  }
  const { result, activity } = answer, meanwhile = changedSince(files, await Promise.all(paths.map(path => digestOf(folder, path))));
  const still = new Map(result.findings.flatMap(one => one.earlier === undefined ? [] : [[one.earlier, one] as const]));
  const findings = before
    ? [...open.map((one, n): AgentLookFinding => { const now = still.get(n + 1); return now ? keptFinding(now, "left", activity) : { ...one, stands: "fixed" }; }),
      ...result.findings.filter(one => one.earlier === undefined).map(one => keptFinding(one, "left", activity))]
    : result.findings.map(one => keptFinding(one, "open", activity));
  const { missing: _missing, changed_meanwhile: _changed, ...rest } = record;
  await ports.keep(run, { ...rest, state: "done", ended_at, findings, covered: result.covered, unverified: result.unverified, ...(meanwhile.length ? { changed_meanwhile: meanwhile } : {}) });
  return before || !findings.length ? undefined : findings;
}
