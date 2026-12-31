import type { MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codingText } from "./words.js";
import type { ReaskRef } from "./interaction-data.js";
import type { AgentImageMaterial, AgentPickedMaterial, AgentRunView, AgentStepOutcome, AgentToolActivity } from "@molis-ai/molis-work-contracts/services/agent-host";

/**
 * How Coding put a round's text together, kept when the round starts (decision 90). The model reads one text, the
 * round's own request; the files, folders and definitions named with @ are picks of the round, read by the platform. Every reader that needs one of those parts reads this record, never the markers inside the text.
 */
export interface CodingRound {
  /** What this round was asked. */
  readonly request: string;
  /** The person's task this round serves: its own request, or the one a continuation, a nudge or a plan carries on. */
  readonly origin_task: string;
  /** Exact dispatch text for a later continuation. The task and request above are always for people. */
  readonly model_origin?: MaterialText;
  /** Repeating this round can require more than the task it serves. Never use display wording as a dispatch. */
  readonly replay?: {
    readonly opening?: MaterialText;
    readonly reask?: ReaskRef;
    /** The Host round that requested a read-only check. A call identifies the one earlier command to inspect. */
    readonly read_check?: { readonly run_id: string; readonly command?: Pick<AgentToolActivity, "call_id" | "name" | "target"> };
    /** The round went on from where this earlier round of its session stopped (`resume: "from-stop"`); a repeat does the same. */
    readonly resume_from?: string;
    readonly images?: readonly AgentImageMaterial[];
    /** One-time composer picks that would otherwise disappear when only the session's picks are sent. */
    readonly required_materials?: readonly string[];
    /**
     * What the person named with @ for this round (`changed: "read-latest"`): a repeat or a continuation from where it stopped takes them
     * again with the session's picks, each read as it is then; a read-only check and a reask take none.
     */
    readonly mentions?: readonly AgentPickedMaterial[];
    readonly unavailable?: true;
  };
  readonly resumes?: "wait" | "parked_question_answered";
  /** The round runs in a Host worktree of its folder: what is named with @ is read there by the round itself, at its start and in a supplement. */
  readonly in_worktree?: true;
  /** The round goes on from an unfinished one; `line` is what the continuation says it picks up. */
  readonly continues?: { readonly line: string };
  /** The linked Goal had changed since the conversation last used it: this round goes by its content as it was when the round started. */
  readonly goal_changed?: true;
  /** The linked Goal had changed as this round began by itself, and not by the person last: it goes by what the round before had. */
  readonly goal_passed_over?: true;
  /** Original reply when the Host could not validate the title drafted during this round. */
  readonly title_draft_reply?: string;
  readonly title_draft_truncated?: boolean;
}

/** Use the same completed activity for the report card and the subsequent check. */
export const completedCommand = (item: { readonly activity_kind?: AgentToolActivity["activity_kind"]; readonly state: string }) =>
  item.state === "completed" && item.activity_kind === "command";

type CheckActivity = Pick<AgentToolActivity, "name" | "activity_kind" | "call_id" | "target" | "command_end"> & { readonly state: string };

/** A successful receipt can be stale even if it can no longer be identified for a rerun.
 * Never substitute a later unknown or failed command, or fall back to an older successful one. */
export function lastSuccessfulCheck(activity: readonly CheckActivity[]) {
  for (let index = activity.length - 1; index >= 0; index--) {
    const row = activity[index]!;
    if (!completedCommand(row) || row.command_end !== 0) continue;
    const identified = row.call_id?.trim() && row.target?.trim()
      && !activity.some((other, at) => at !== index && other.call_id === row.call_id);
    return { index, receipt: identified ? row : undefined };
  }
  return undefined;
}

/** A person's assessment of the recorded text writes alone. Never an approval to execute them. */
export interface FileReview {
  readonly revision: number;
  readonly status: "accepted" | "needs-work";
  readonly at: string;
}

/** A run as the Agent Host returned it, with Coding's record of how its text was put together when Coding started it. */
export type CodingRunView = AgentRunView & { readonly round?: CodingRound; readonly file_review?: FileReview };

/** What became of a round's steps that ended without a known result, each by its own receipt (`GET …/runs/<run>/outcomes`). */
export interface RoundOutcomes { readonly steps: readonly AgentStepOutcome[] }

/** The commits a round's folder gained while the round ran, whoever made them; the newest of them by name. */
export interface RoundCommits { readonly from: string; readonly to: string; readonly count: number; readonly commits: readonly { readonly commit: string; readonly subject: string }[] }

/** The commit a round's folder stood at when it started, and the branch it was on; none on a detached HEAD. */
export interface RoundStand { readonly commit: string; readonly branch?: string }

/** Where the round's folder stood when it started, and what that branch gained by its end: written by the round's start and by its follower, never worked out later. */
const startedAt = (ref: AgentRunView["ref"]) => `code-revision:${ref.session_id}:${ref.run_id}`, gainedKey = (ref: AgentRunView["ref"]) => `round-commits:${ref.session_id}:${ref.run_id}`;
export const saveRoundStand = (storage: Storage, ref: AgentRunView["ref"], stand: RoundStand): void => storage.set(startedAt(ref), JSON.stringify(stand));
export function readRoundStand(storage: Storage | undefined, ref: AgentRunView["ref"]): RoundStand | undefined {
  const saved = storage?.get(startedAt(ref));
  return saved ? JSON.parse(saved) as RoundStand : undefined;
}
export const saveRoundCommits = (storage: Storage, ref: AgentRunView["ref"], gained: RoundCommits): void => storage.set(gainedKey(ref), JSON.stringify(gained));
export function roundRevision(storage: Storage | undefined, ref: AgentRunView["ref"]): { code_revision?: string; commits?: RoundCommits } {
  const stand = readRoundStand(storage, ref), commits = storage?.get(gainedKey(ref));
  return { ...(stand ? { code_revision: stand.commit } : {}), ...(commits ? { commits: JSON.parse(commits) as RoundCommits } : {}) };
}

type Storage = NonNullable<NonNullable<PluginStartContext["services"]>["storage"]>;
const key = (ref: AgentRunView["ref"]) => `round:${ref.session_id}:${ref.run_id}`;

export function saveRound(storage: Storage, ref: AgentRunView["ref"], round: CodingRound): void {
  storage.set(key(ref), JSON.stringify(round));
}

export function readRound(storage: Storage | undefined, ref: AgentRunView["ref"]): CodingRound | undefined {
  const saved = storage?.get(key(ref));
  if (saved) try { return JSON.parse(saved) as CodingRound; } catch { /* Unreadable record. */ }
  return undefined;
}

/**
 * What is kept of a round the platform started (`frozen.goes_on`), as its own record and what is kept of the round before say it: written down once Coding takes it in
 * (`takeInRounds`), and read so until then. The task it serves is that of the round before. Asking a question again was one operation, which nothing repeats.
 */
export function goneOn(storage: Storage | undefined, { frozen, turns }: AgentRunView): CodingRound | undefined {
  const { goes_on, continued_from: from, directories } = frozen, before = from && readRound(storage, from), answered = goes_on === "answer";
  if (!goes_on) return undefined;
  const words = codingText(answered ? "coding.turn.answer-received" : "coding.turn.wait-ended"), served = before?.replay?.reask ? undefined : before;
  const opening = turns.find(turn => turn.kind === "user" && !turn.steer)?.text;
  return { request: served?.origin_task || words, origin_task: served?.origin_task || words, ...(served?.model_origin ? { model_origin: served.model_origin } : {}), resumes: answered ? "parked_question_answered" : "wait",
    ...(directories?.execution.kind === "worktree" ? { in_worktree: true as const } : {}), replay: {
      ...(answered || !opening ? { unavailable: true as const } : { opening: { text: opening } }),
      ...(served?.replay?.read_check ? { read_check: served.replay.read_check } : {}),
    } };
}

export const fileReviewKey = (ref: AgentRunView["ref"]) => `file-review:${ref.session_id}:${ref.run_id}`;
export function fileReviewOf(storage: Storage | undefined, ref: AgentRunView["ref"]): FileReview | undefined {
  const saved = storage?.get(fileReviewKey(ref));
  if (!saved) return undefined;
  const { revision, status, at } = JSON.parse(saved);
  return { revision, status, at };
}

/** The run with its Coding records attached. */
export function withRound(context: Pick<PluginStartContext, "services">, run: AgentRunView): CodingRunView {
  const storage = context.services?.storage, round = readRound(storage, run.ref) ?? goneOn(storage, run);
  const review = run.phase === "completed" ? fileReviewOf(storage, run.ref) : undefined;
  return round || review ? { ...run, ...(round ? { round } : {}), ...(review ? { file_review: review } : {}) } : run;
}

/** Host input is a safe fallback when a run was accepted but its Coding receipt was cancelled.
 * A user-channel turn may instead be the complete model input, including an attachment. */
type RoundRun = { readonly round?: CodingRound; readonly original_input?: { readonly text: string; readonly written_by: string } };
export const roundRequest = (run: RoundRun): string => run.round?.request
  ?? (run.original_input?.written_by === "person" ? run.original_input.text : "");

/** The person's task the round serves (a continuation's original task, not its own wording). */
export const roundTask = (run: RoundRun): string => run.round?.origin_task ?? roundRequest(run);

/** Preserve marked evidence when the next round carries a request or quotes an earlier one. */
export const roundTaskText = (run: RoundRun): MaterialText => run.round?.model_origin ?? { text: roundTask(run) };

/** Routed attachments and long supplements can arrive on the app channel. Only the Host's
 * original establishes personal authorship there. Never reclassify an ordinary host note. */
export function personalSupplement(turn: AgentRunView["turns"][number]): string | undefined {
  const input = turn.steer;
  if (!input || turn.kind !== "user" && turn.kind !== "notice") return undefined;
  if (input.original?.source === "person") return input.original.text;
  return turn.kind === "user" && (input.source === undefined || input.source === "person") ? turn.text : undefined;
}

/** A model transcript is neither the display task nor text the person can resubmit as their own.
 * Keep the dispatch copy in the local round record. Render views from the independent receipt. */
export function visibleRun<T extends CodingRunView>(run: T): T {
  const first = run.turns.find(turn => turn.kind === "user" && !turn.steer);
  const turns = run.turns.map(turn => {
    // One that goes on from another has the words of that one on record, which are shown there: with no request of its own it opens with none.
    if (turn === first) return { ...turn, text: run.round || !run.frozen.continued_from ? roundRequest(run) : "" };
    const original = personalSupplement(turn);
    return original === undefined ? turn : { ...turn, kind: "user" as const, text: original };
  });
  if (!run.round) return { ...run, turns };
  const { model_origin: _private, replay: _replay, ...round } = run.round;
  return { ...run, turns, round };
}
