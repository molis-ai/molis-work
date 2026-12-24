import { capabilityStepName, isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { FailureFacts } from "../words.js";
import type { AgentRunView, AgentToolActivity } from "@molis-ai/molis-work-contracts/services/agent-host";
import { activeUiLocale, dateArg, escapeHtml, listArg, renderRoundReportCard, type MwRoundReportCheck, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
/**
 * How one round reads in the conversation: each tool call is a row that says what it touched and how it
 * ended, consecutive calls fold into one summary, and a round closes with what actually happened.
 *
 * Everything it shows comes from the run projection. It never infers success the projection does not state.
 */
import { childStepLabel, materialLabel } from "../words.js";
import { completedCommand, lastSuccessfulCheck } from "../rounds.js";
import type { codingTimelineWords } from "./timeline-words.js";

/** Runs in the browser only; the plugin build has no DOM library, so elements are typed structurally. */
export interface TimelineElement {
  tagName?: string;
  className?: string;
  innerHTML: string;
  textContent: string | null;
  hidden?: boolean;
  open?: boolean;
  readonly isConnected?: boolean;
  readonly dataset?: Record<string, string | undefined>;
  readonly firstChild?: unknown;
  readonly firstElementChild?: TimelineElement | null;
  readonly lastElementChild?: TimelineElement | null;
  readonly children?: ArrayLike<TimelineElement>;
  setAttribute(name: string, value: string): void;
  toggleAttribute?(name: string, force?: boolean): boolean;
  remove?(): void;
  addEventListener?(type: string, listener: () => void): void;
  append?(...nodes: unknown[]): void;
  insertBefore?(node: unknown, child: unknown): unknown;
  replaceWith?(...nodes: unknown[]): void;
  querySelector(selector: string): TimelineElement | null;
  querySelectorAll(selector: string): { forEach(callback: (node: TimelineElement) => void): void };
  closest?(selector: string): TimelineElement | null;
}
interface TimelineDocument {
  createElement(tagName: string): TimelineElement;
}
declare const document: TimelineDocument;

const dataOf = (node: TimelineElement): Record<string, string | undefined> => node.dataset ?? {};

export interface TimelineActivity {
  call_id: string;
  name: string;
  activity_kind?: AgentToolActivity["activity_kind"];
  capability?: AgentToolActivity["capability"];
  surface?: AgentToolActivity["surface"];
  target: string;
  /** The round's material this step read, once it did. */
  read_material_id?: string;
  state: string;
  output?: string;
  compaction?: AgentToolActivity["compaction"];
  error_code?: AgentToolActivity["error_code"];
  ended_by?: AgentToolActivity["ended_by"];
  command_end?: AgentToolActivity["command_end"];
  output_truncated?: boolean;
  /** Lines the Host left out of a display copy of the output; the timeline never shows them either. */
  output_hidden_lines?: number;
  at?: string | null;
  sequence?: number;
}
export interface TimelineRun {
  ref: { run_id: string };
  phase: string;
  started_at?: string | null;
  ended_at?: string | null;
  activity: TimelineActivity[];
  usage?: { tokens?: { input?: number; output?: number } };
  stop_reason?: string | null;
  error_code?: string;
  /** What kind of end the round had and, for a model call the provider failed, why, as the Host recorded them (AgentRunView). */
  stop_category?: FailureFacts["stop_category"];
  model_failure?: FailureFacts["model_failure"];
  frozen?: { readonly execution?: string; readonly text_materials?: readonly { readonly material_id: string; readonly title?: string }[] };
  step_board?: { terminal: boolean; nodes: Array<{ id?: string; parent_id?: string; state: string; skipped?: boolean; scope_removed?: boolean; unknown_outcome?: boolean }> };
  turns?: Array<{ kind: string; text: string; at?: string | null }>;
  turn_changes?: readonly TimelineTurnChanges[];
  code_revision?: string | null;
  /** The after-write checks whose receipts the round holds, by the write's call id; absent when the reader did not look. */
  write_checks?: readonly TimelineWriteCheck[];
  /** What the round does between its steps, while it runs: a call being written, a command's newest output, a model call to be tried again. */
  tool_previews?: AgentRunView["tool_previews"];
  command_preview?: AgentRunView["command_preview"];
  retry_wait?: AgentRunView["retry_wait"];
}
/** One write's after-write check as its receipt has it (CodingWriteCheck); a receipt that could not be read says so. */
export interface TimelineWriteCheck {
  call_id: string;
  checker?: string | null;
  exit_code?: number | null;
  timed_out?: boolean;
  cancelled?: boolean;
  unreadable?: boolean;
}
/** What one turn wrote, from the runtime's write receipts (AgentRunView.turn_changes). */
export interface TimelineTurnChanges {
  turn: number;
  sequence: number;
  files: ReadonlyArray<{ path: string; byte_length: number; digest: string; checkpoint_id: string }>;
}

/** The words and tables the timeline reads with. */
export type TimelineWords = ReturnType<typeof codingTimelineWords>;
/** A finished command's end: its exit code, or why it has none. */
type CommandEnd = number | "cancelled" | "timed-out" | "signal" | "unknown";

/** A wait the round sleeps in names its end as its object, said in this machine's time. */
const sleepsUntil = (item: { readonly name: string; readonly target: string }) => item.name === "sleep-wait" && Number.isFinite(Date.parse(item.target)) ? item.target : "";
const waitingUntil = (at: string) => uiText.text("coding.timeline.until", { time: dateArg(at, "time-with-seconds") });

/** Compaction facts worded in the page's current language from `common.agent.compaction.*` (decision 97). */
function compactionTarget(item: Pick<TimelineActivity, "name" | "target">): string {
  return item.name === "compaction" ? item.target || uiText.text("common.agent.compaction.target") : item.target;
}

/** What a step worked on, in the person's terms: a material of the round by its label, a capability by its title and whose it is, anything else as the step names it. */
function stepTarget(item: TimelineActivity, run: Pick<TimelineRun, "frozen">): string {
  const material = item.read_material_id === undefined ? undefined : run.frozen?.text_materials?.find(one => one.material_id === item.read_material_id);
  return material && materialLabel(material) || (capabilityStepName(item) ?? compactionTarget(item));
}

function compactionOutput(item: Pick<TimelineActivity, "name" | "output" | "compaction">): string {
  if (item.name !== "compaction" || !item.compaction) return item.output ?? "";
  const { outcome, replaced } = item.compaction;
  if (outcome === "started") return uiText.text("common.agent.compaction.working");
  if (outcome === "updated") {
    return typeof replaced === "number" && Number.isSafeInteger(replaced)
      ? uiText.text("common.agent.compaction.replaced", { count: replaced })
      : uiText.text("common.agent.compaction.updated");
  }
  if (outcome === "skipped") return uiText.text("common.agent.compaction.skipped");
  if (outcome === "cancelled") return uiText.text("common.agent.compaction.cancelled");
  return uiText.text("common.agent.compaction.failed");
}

/**
 * A finished command's verified receipt end. Display output cannot prove an exit code (BL-222).
 * Null when the item is not a finished command.
 */
function commandEnd(item: TimelineActivity): CommandEnd | null {
  if (!completedCommand(item)) return null;
  return item.command_end ?? "unknown";
}
const endLabel = (end: CommandEnd): string => typeof end === "number"
  ? end === 0 ? uiText.text("coding.timeline.end.ok") : uiText.text("coding.timeline.end.exit", { code: end })
  : { cancelled: uiText.text("coding.timeline.end.cancelled"), "timed-out": uiText.text("coding.timeline.end.timed-out"),
    signal: uiText.text("coding.timeline.end.signal"), unknown: uiText.text("coding.timeline.end.unknown") }[end];
const endTone = (end: CommandEnd) => end === 0 ? "ok" : end === "cancelled" ? "quiet" : end === "unknown" || end === "signal" ? "unknown" : "failed";

const isCommand = (item: TimelineActivity) => item.activity_kind === "command", isWrite = (item: TimelineActivity) => item.activity_kind === "file-change";

/** One thing the round's commands and after-write checks came to; `redBefore`: that command already failed before the round's first edit. */
interface Verdict { readonly text: string; readonly tone: string; readonly state: MwRoundReportCheck["state"]; readonly redBefore?: true }

/**
 * What the round's commands and after-write checks came to, for its closing line and the card under it alike. A command is judged by its
 * newest run that came to a result, a file by the check of its newest write. One that failed is said until it has run again, whatever ran
 * after it, and as the state before the last change when that is what it was; so is a success nothing has confirmed since. Changed files are
 * never left without a word on what ran. `stale`: that success to run again, when it can be named.
 */
function verdictsOf(run: TimelineRun, edited: ReadonlySet<string>, doubtful: number): { verdicts: Verdict[]; stale?: string } {
  const writes = run.activity.flatMap((item, at) => isWrite(item) && item.state === "completed" ? [{ item, at }] : []), firstWrite = writes[0]?.at ?? -1, lastWrite = writes.at(-1)?.at ?? -1;
  const commands = run.activity.flatMap((item, at) => { const end = commandEnd(item); return end === null ? [] : [{ item, at, end, tone: endTone(end), key: item.target && !item.target.endsWith("…") ? item.target : item.call_id }]; });
  type Ran = (typeof commands)[number];
  const settled = commands.filter(one => one.tone === "ok" || one.tone === "failed"), last = settled.at(-1), since = commands.filter(one => one.at > lastWrite);
  const failing = [...new Map(settled.map(one => [one.key, one])).values()].filter(one => one.tone === "failed").sort((a, b) => a.at - b.at).reverse();
  const passed = lastSuccessfulCheck(run.activity), unconfirmed = passed && passed.index < lastWrite ? commands.find(one => one.at === passed.index) : undefined;
  const say = (one: Ran, key = "") => {
    const rerun = since.filter(later => later.key === one.key).at(-1), said = { command: one.item.target || uiText.text("coding.round.command"), end: endLabel(one.end) };
    return key ? uiText.text(key, said) : one.at >= lastWrite ? uiText.text("coding.round.command-ended", said)
      : rerun ? uiText.text("coding.round.rerun-ended", { ...said, rerun: endLabel(rerun.end) }) : uiText.text("coding.round.before-change", said);
  };
  const newest = new Map(writes.map(({ item }) => [item.target || item.call_id, item.call_id])), all = run.write_checks ?? [], checks = all.filter(check => [...newest.values()].includes(check.call_id));
  const failedChecks = checks.filter(check => check.timed_out || typeof check.exit_code === "number" && check.exit_code !== 0).length, unknownChecks = checks.filter(check => !check.timed_out && typeof check.exit_code !== "number").length;
  const failed = (text: string): Verdict => ({ text, tone: "failed", state: "failed" }), open = (text: string, state: Verdict["state"] = "verify"): Verdict => ({ text, tone: "unknown", state });
  const verdicts: Verdict[] = [
    ...failing.slice(0, 1).map(one => ({ ...failed(say(one)), ...(commands.some(run => run.key === one.key && run.tone === "failed" && run.at < firstWrite) ? { redBefore: true as const } : {}) })),
    ...(failing.length > 1 ? [failed(uiText.text("coding.round.more-failed", { count: failing.length - 1 }))] : []),
    ...(failedChecks ? [failed(uiText.text("coding.round.write-checks-failed", { count: failedChecks }))] : []),
    ...(doubtful + unknownChecks ? [open(uiText.text("coding.process.unknown", { count: doubtful + unknownChecks }))] : []),
    ...(!edited.size ? [] : unconfirmed && !failing.some(one => one.key === unconfirmed.key) ? [open(say(unconfirmed), "stale")] : last ? last.tone === "ok" ? [{ text: say(last, "coding.round.last-command"), tone: "ok", state: "done" as const }] : []
      // One that ran since and came to nothing is not the same as none: in doubt it is already counted, else it is named with how it ended.
      : since.length ? since.some(one => one.tone === "unknown") ? [] : [open(say(since.at(-1)!))]
      : all.length ? newest.size > checks.length ? [open(uiText.text("coding.round.unchecked-files", { count: newest.size - checks.length }))] : [] : [open(uiText.text("coding.round.no-check"), "idle")]),
  ];
  return { verdicts, stale: unconfirmed && passed!.receipt?.call_id };
}

function endedRoundExtras(run: TimelineRun, edited: ReadonlySet<string>, left: number, stoppedAtLabel: string) {
  const unknownCmds = run.activity.filter(item => isCommand(item)
    && (item.state === "unknown" || item.state === "started" || (item.state === "completed" && (commandEnd(item) === "unknown" || commandEnd(item) === "signal")))).length;
  const firstEdit = run.activity.findIndex(item => isWrite(item) && item.state === "completed");
  // A command that failed before the first edit, and went well since or was not run again: the round did not break it. Only a receipt proves
  // that: a step that is itself `failed` has none (declined, blocked by policy, refused as written, not startable) and says nothing about the files.
  const redBefore = run.activity.slice(0, Math.max(0, firstEdit)).some(item => { const end = commandEnd(item); return end !== null && endTone(end) === "failed"; });
  const tone = run.phase === "completed" ? left || unknownCmds > 0 ? "partial" : "done" : run.phase === "failed" || run.phase === "reconcile-required" ? "failed" : "stopped";
  const titles = {
    done: uiText.text("coding.round.done"),
    partial: left ? uiText.text("coding.round.plan-left", { count: left }) : uiText.text("coding.round.done-unknown-cmd", { count: unknownCmds }),
    failed: run.phase === "reconcile-required" ? uiText.text("coding.round.reconcile") : uiText.text("coding.round.failed"),
    stopped: uiText.text("coding.round.stopped"),
  }, title = titles[tone];
  // The title already counts the commands in doubt when that is what the round ended with.
  const { verdicts, stale } = verdictsOf(run, edited, tone === "partial" && !left ? 0 : unknownCmds);
  // A round that ended with something failing is not marked as one where all went well.
  const look = tone === "done" && verdicts.some(one => one.tone === "failed") ? "partial" : tone;
  const lastCommand = run.activity.filter(completedCommand).at(-1), codeRevision = run.code_revision || undefined;
  const showDigest = edited.size > 0 || lastCommand !== undefined || unknownCmds > 0 || left > 0 || run.phase === "reconcile-required";
  const remainingText = left > 0
    ? uiText.text("coding.round.plan-left", { count: left })
    : unknownCmds > 0 || run.phase === "reconcile-required"
      ? uiText.text("coding.round.card.reconcile-left")
      : uiText.text("coding.round.card.interrupted-left");
  const lastCheckpoint = run.turn_changes?.at(-1)?.files?.at(-1)?.checkpoint_id;
  const whereText = lastCheckpoint
    ? uiText.text("coding.round.card.where-checkpoint", { count: edited.size })
    : edited.size
      ? uiText.text("coding.round.card.where-dirty", { count: edited.size })
      : uiText.text("coding.round.card.where-clean");
  const delivered: MwRoundReportCheck[] = [
    { state: edited.size > 0 ? "done" : "idle", text: edited.size ? uiText.text("coding.round.card.delivered-files", { count: edited.size }) : uiText.text("coding.round.no-edits"), quiet: !edited.size },
    { state: lastCheckpoint ? "done" : edited.size > 0 ? "partial" : "idle", text: whereText, quiet: !edited.size },
  ];
  // The same words as the closing line; a round with nothing to say there still says here what its checks came to.
  const found: Verdict[] = verdicts.length ? verdicts : unknownCmds ? [{ text: uiText.text("coding.process.unknown", { count: unknownCmds }), tone: "unknown", state: "verify" }]
    : lastCommand ? [{ text: uiText.text("coding.round.last-command", { command: lastCommand.target || uiText.text("coding.round.command"), end: endLabel(commandEnd(lastCommand) ?? "unknown") }), tone: "ok", state: "done" }]
      : run.write_checks?.length ? [{ text: uiText.text("coding.round.write-checks-passed", { count: edited.size }), tone: "ok", state: "done" }] : [{ text: uiText.text("coding.round.no-check"), tone: "quiet", state: "idle" }];
  const verified: MwRoundReportCheck[] = found.map((one, at) => ({ state: one.state, text: one.text, ...(at === 0 && codeRevision && one.state !== "idle" ? { codeRevision } : {}), ...(one.state === "idle" ? { quiet: true } : {}),
    ...(one.state === "stale" ? { status: { label: uiText.text("coding.round.card.result-stale"), tone: "attention" as const } } : {}),
    ...(one.redBefore ? { badge: { label: uiText.text("coding.round.pre-existing-fail"), tone: "neutral" as const } } : {}) }));
  if (redBefore && !found.some(one => one.redBefore)) verified.push({ state: "idle", text: uiText.text("coding.round.pre-existing-fail"), quiet: true });
  // Nothing left over is not worth a line.
  const remaining: MwRoundReportCheck[] = left > 0 || unknownCmds > 0 || run.phase !== "completed" ? [{ state: "verify", text: remainingText }] : [];
  const statusTone = run.phase === "reconcile-required" || unknownCmds > 0 || look !== tone
    ? "attention"
    : tone === "done"
      ? "done"
      : tone === "partial"
        ? "progress"
        : tone === "failed"
          ? "blocked"
          : "quiet";
  const digestGrid = showDigest
    ? renderRoundReportCard({
        statusLabel: title,
        statusTone,
        finishedAtLabel: stoppedAtLabel,
        headings: {
          delivered: uiText.text("coding.round.card.delivered"),
          verified: uiText.text("coding.round.card.verified"),
          remaining: uiText.text("coding.round.card.remaining"),
        },
        codeRevisionTitle: uiText.text("coding.round.card.code-version-title"),
        delivered,
        verified,
        remaining,
        attrs: { "data-coding-round-digest": "" },
      })
    : "";
  const ringState = run.phase === "reconcile-required" || unknownCmds > 0 ? "verify" : look === "done" ? "round-ended" : look === "partial" ? "partial" : look === "failed" ? "failed" : "stopped";
  return { tone, look, title, ringState, digestGrid, verdicts, stale };
}

const svg = (name: string) => `<svg aria-hidden="true"><use href="#icon-${name}"></use></svg>`;

/** What a round changed, in one phrase: how many files, and the lines added and removed once the page has read them. */
const editedPhrase = (files: string, lines: { readonly added: number; readonly removed: number } | null) =>
  `${escapeHtml(files)}${lines ? ` <span class="coding-change-counts"><ins>+${lines.added}</ins><del>−${lines.removed}</del></span>` : ""}`;

/**
 * The end of an ended round's line and what folds under it (POLISH-24, screen-polish §6.3). The one filled button of the
 * card is what to do next: pick the round up again when it did not finish (`resume`), otherwise look at what it changed; checks
 * older than the last edit are run again from here too (`rerun`). The line says what went wrong itself, so its digest, files and
 * commit stay under it, behind the chevron at its end (`showRoundDetails` opens them).
 */
function endedRoundParts(run: TimelineRun, edited: ReadonlySet<string>, resume: string, digestGrid: string, rerun: string, canCommitDraft: boolean): { actions: string; more: string } {
  const id = escapeHtml(run.ref.run_id);
  const files = edited.size ? `<ul class="coding-run-files">${[...edited].slice(0, 8).map(path => `<li>${svg("edit")}<code>${escapeHtml(path)}</code></li>`).join("")}${edited.size > 8 ? `<li>${escapeHtml(uiText.text("coding.round.more-files", { count: edited.size - 8 }))}</li>` : ""}</ul>` : "";
  const unavailableTitle = canCommitDraft ? "" : ` disabled aria-disabled="true" title="${escapeHtml(uiText.text("coding.commit.git-unavailable"))}"`;
  const commit = edited.size && run.phase === "completed" ? `<button class="mw-btn mw-btn--ghost" type="button" data-coding-commit-round="${id}"${unavailableTitle}>${svg("git-branch")}${escapeHtml(uiText.text("coding.round.commit"))}</button>` : "";
  const changes = edited.size ? `<button class="mw-btn${resume ? "" : " mw-btn--primary"}" type="button" data-coding-change-open="${id}" data-coding-card-open>${svg("columns")}${escapeHtml(uiText.text("coding.round.changes"))}</button>` : "";
  const report = `<button class="mw-btn mw-btn--ghost" type="button" data-coding-report-open="${id}" data-coding-card-open>${svg("file")}${escapeHtml(uiText.text("coding.report.label"))}</button>`;
  const detail = `${digestGrid}${files}${commit ? `<div class="coding-run-more-actions">${commit}</div>` : ""}`;
  const label = escapeHtml(uiText.text("coding.round.more"));
  const toggle = detail ? `<button class="mw-btn mw-btn--ghost mw-btn--icon-only coding-run-more-toggle" type="button" data-coding-run-more aria-expanded="false" aria-controls="coding-run-more-${id}" aria-label="${label}" title="${label}">${svg("chevron-down")}</button>` : "";
  return { actions: `${report}${rerun}${resume}${changes}${toggle}`, more: detail ? `<div class="coding-run-more" id="coding-run-more-${id}" hidden="until-found">${detail}</div>` : "" };
}

/**
 * Opens or closes an ended round's details under its line; closed, the browser's own find still reaches them. The footer remembers it (`data-more`), so a later draw of the
 * round leaves them as the person left them; a card with nothing to open has no chevron.
 */
export function showRoundDetails(footer: TimelineElement, open: boolean): void {
  const toggle = footer.querySelector("[data-coding-run-more]");
  if (!toggle) return;
  const dataset = dataOf(footer);
  if (open) dataset.more = "open"; else delete dataset.more;
  toggle.setAttribute("aria-expanded", String(open));
  const more = footer.querySelector(".coding-run-more");
  if (open) more?.toggleAttribute?.("hidden", false); else more?.setAttribute("hidden", "until-found");
}

/** A round's added and removed lines, once the page has read its changes; null until then. */
/** The files a round wrote, each once, in the order they were first written. */
export function editedPaths(run: Pick<TimelineRun, "activity">): string[] {
  return [...new Set(run.activity.flatMap(item => item.activity_kind === "file-change" && item.state === "completed" && item.target ? [item.target] : []))];
}

export type CodingChangeTally = (runId: string) => { readonly added: number; readonly removed: number } | null;

export function createCodingTimeline(
  words: TimelineWords,
  changeTally: CodingChangeTally = () => null,
  options?: { readonly canCommitDraft?: boolean },
) {
  const canCommitDraft = options?.canCommitDraft ?? true;
  const { KIND, kindOf, explainFailure: explainStructuredFailure, toolHint: hintFor, tally } = words;
  /**
   * A board-report that fails with TASKBOARD_CONFLICT is a version-conflict retry, not a real failure, when a later
   * board-report in the same group lands successfully. The host records board-report's target as empty (it only
   * pulls path/file_path/command/pattern/query from tool args, none of which board-report sets), so "later success"
   * cannot be matched on target and is matched by state alone.
   */
  const wasRetry = (item: TimelineActivity, items: TimelineActivity[]) => {
    if (item.name !== "board-report" || item.state !== "failed") return false;
    if (item.error_code !== "TASKBOARD_CONFLICT") return false;
    const self = items.indexOf(item);
    if (self < 0) return false;
    for (let i = self + 1; i < items.length; i += 1) {
      const later = items[i]!;
      if (later.name === "board-report" && later.state === "completed") return true;
    }
    return false;
  };
  /** Only side effects go through review; a read started alongside one is merely held until the round resumes. */
  const REVIEWED = new Set(["edit", "write", "run-command", "start-command", "dispatch-subagent", "delegate-work", "steer-subagent", "change-capability", "surface-act"]);
  const outcome = (item: TimelineActivity, ended: boolean, waiting = false, items?: TimelineActivity[]) => {
    const end = commandEnd(item);
    if (item.state === "started") return ended ? { tone: "unknown", label: uiText.text("coding.timeline.no-result") }
      : waiting ? (REVIEWED.has(item.name) ? { tone: "waiting", label: uiText.text("coding.timeline.approve") } : { tone: "held", label: uiText.text("coding.timeline.held") })
      : { tone: "running", label: uiText.text("coding.filter.running") };
    if (item.name === "subagent") {
      if (item.state === "queued") return { tone: "held", label: uiText.text("coding.timeline.queued") };
      if (item.state === "running") return { tone: "running", label: uiText.text("coding.subtask.phase.running") };
      const tone = item.state === "completed" ? "ok" : item.state !== "failed" ? "unknown"
        : item.error_code === "CANCELLED" ? "quiet" : "failed";
      return { tone, label: childStepLabel(item) };
    }
    if (item.state === "failed") {
      // The person's own decision, not something that went wrong: it is not counted among what did not succeed.
      if (item.ended_by === "person-declined") return { tone: "quiet", label: uiText.text("coding.timeline.declined") };
      if (items && wasRetry(item, items)) return { tone: "retry", label: uiText.text("coding.timeline.retried") };
      return { tone: "failed", label: uiText.text("coding.timeline.failed") };
    }
    if (item.state === "unknown") return { tone: "unknown", label: uiText.text("coding.recovery.unknown") };
    // While the round goes on, a command that just finished has its receipt still on the way: that is not a result in doubt.
    if (end !== null && !ended && item.command_end === undefined) return { tone: "quiet", label: "" };
    if (end !== null) return { tone: endTone(end), label: endLabel(end) };
    return { tone: "ok", label: "" };
  };
  /**
   * A finished write says what the person's check of it came to, from the check's receipt alone: the checker and its exit
   * code as they are (never "passed" or "failed"). That nothing was checked is said once, at the round's end.
   */
  const checkOf = (item: TimelineActivity, checks?: readonly TimelineWriteCheck[]) => {
    if (!checks || item.activity_kind !== "file-change" || item.state !== "completed") return "";
    const check = checks.find(entry => entry.call_id === item.call_id);
    if (!check) return "";
    if (check.unreadable) return uiText.text("coding.timeline.check.unreadable");
    const how = check.timed_out ? uiText.text("coding.commands.timed-out") : check.cancelled ? uiText.text("coding.state.cancelled")
      : typeof check.exit_code === "number" ? `exit ${check.exit_code}` : uiText.text("coding.commands.exit-unknown");
    return uiText.text("coding.timeline.check.ran", { checker: check.checker || uiText.text("coding.timeline.check.unnamed"), result: how });
  };
  const mark = (tone: string) => tone === "quiet" ? "" : '<span aria-hidden="true" data-mw-state="'
    + (tone === "running" ? "running" : tone === "waiting" ? "approval" : tone === "held" ? "waiting" : tone === "ok" ? "done" : tone === "failed" ? "failed" : tone === "retry" ? "stale" : "verify") + '"></span>';
  const lines = (text: string, limit: number) => {
    const all = text.replace(/\n$/, "").split("\n");
    return all.length <= limit ? { text: all.join("\n"), hidden: 0 } : { text: all.slice(0, limit).join("\n"), hidden: all.length - limit };
  };
  /** A step's one line (operation, object, result) and what came back behind it: the refusal in words over the raw output. */
  const drawRow = (item: TimelineActivity, run: TimelineRun, ended: boolean, waiting: boolean, items: TimelineActivity[]) => {
    const kind = kindOf(item), result = outcome(item, ended, waiting, items), target = stepTarget(item, run);
    const until = sleepsUntil(item), what = until ? `<span class="coding-tool-preview" data-coding-wait-until="${escapeHtml(until)}">${escapeHtml(waitingUntil(until))}</span>`
      : target ? `<code>${escapeHtml(target)}</code>` : "";
    const output = compactionOutput(item).trim(), shown = output ? lines(output, 24) : null;
    const hidden = (shown?.hidden ?? 0) + (item.output_hidden_lines ?? 0);
    const text = shown ? `${shown.text}${hidden ? `\n${uiText.text("coding.timeline.more-lines", { count: hidden })}` : ""}${item.output_truncated ? `\n${uiText.text("coding.timeline.truncated")}` : ""}` : "";
    const checked = checkOf(item, run.write_checks);
    const head = `<span class="coding-tool-icon">${svg(kind.icon)}</span><span class="coding-tool-verb">${escapeHtml(kind.verb)}</span>${what}${checked ? `<span class="coding-tool-check" data-coding-write-check>${escapeHtml(checked)}</span>` : ""}<span class="coding-tool-state" data-tone="${result.tone}">${mark(result.tone)}${result.label ? `<span>${escapeHtml(result.label)}</span>` : ""}</span>`;
    // A command still running shows the last lines it printed; once it ends, all of its output is behind its row.
    const tail = item.state === "started" && run.command_preview?.call_id === item.call_id ? run.command_preview.tail.join("\n") : "";
    return { head, tail, text, hint: shown && item.state === "failed" ? hintFor(item.error_code) : "", tone: result.tone };
  };
  /**
   * A step that did not succeed and was done again with success: the same call on the same object. Only a file, a folder or a whole command
   * line names the object; a step that names none, or the action it called, is not made good by another.
   */
  const recovered = (item: TimelineActivity, items: readonly TimelineActivity[], ended: boolean) =>
    item.target !== "" && !item.target.endsWith("…") && (isCommand(item) || kindOf(item).tally === "targets") && items.slice(items.indexOf(item) + 1).some(later => later.name === item.name && later.target === item.target && outcome(later, ended).tone === "ok");
  /** How many steps did not succeed, how many did on another try, and how many end in an unknown result. */
  const facts = (items: TimelineActivity[], run: TimelineRun) => {
    const ended = isTerminalOrReconcilingAgentPhase(run.phase), tones = items.map(item => outcome(item, ended, false, items).tone);
    const failures = items.filter((_, at) => tones[at] === "failed"), again = failures.filter(item => recovered(item, items, ended)).length;
    return { failed: failures.length - again, again: again + tones.filter(tone => tone === "retry").length, unknown: tones.filter(tone => tone === "unknown").length, steps: items.length };
  };
  /** The one line a reply's steps fold into: what was done, and beside it, never covered by it, what went wrong. What is happening now is the live line's. */
  const processLine = (items: TimelineActivity[], run: TimelineRun) => {
    const found = facts(items, run), only = items.length === 1 ? items[0]! : undefined;
    const mark = found.failed ? "failed" : found.unknown ? "verify" : isTerminalOrReconcilingAgentPhase(run.phase) ? "round-ended" : "idle";
    if (only) return { ...found, mark, text: [kindOf(only).verb, sleepsUntil(only) ? "" : stepTarget(only, run)].filter(Boolean).join(" ") };
    const counts = new Map<string, { kind: ReturnType<typeof kindOf>; targets: Set<string>; calls: number }>();
    for (const item of items) {
      const kind = kindOf(item), key = kind.key === "other" ? `other:${item.name}` : kind.key;
      if (kind.tally === "aside" || item.name === "subagent") continue;
      const entry = counts.get(key) ?? { kind, targets: new Set<string>(), calls: 0 };
      entry.calls += 1; if (item.target) entry.targets.add(item.target); counts.set(key, entry);
    }
    return { ...found, mark, text: [...counts.values()].map(({ kind, targets, calls }) => tally(kind, kind.tally === "targets" ? targets.size || calls : calls)).join(" · ") };
  };
  /**
   * The line at the reading end of an active round: the step under way (the round's own first: how a subtask is getting on is on the task
   * board), or what it does between steps — waiting to try the model again, writing out its next call, or just working.
   */
  const liveLine = (run: TimelineRun) => {
    const steps = run.activity.filter(item => item.name !== "reasoning"), started = steps.filter(item => item.state === "started"), step = started.filter(item => item.name !== "subagent").at(-1) ?? started.at(-1);
    const draft = run.phase === "running" ? run.tool_previews?.at(-1) : undefined, kind = step ? kindOf(step) : draft && kindOf(draft);
    const until = step ? sleepsUntil(step) : "", on = until ? waitingUntil(until) : step ? step.name === "subagent" ? "" : stepTarget(step, run) : draft?.target;
    const text = !step && run.retry_wait ? uiText.text(RETRY[run.retry_wait.reason], { time: dateArg(run.retry_wait.until, "time-with-seconds") })
      : kind ? [kind.doing, on].filter(Boolean).join(" ") : uiText.text(LIVE_TEXT[run.phase] ?? LIVE_TEXT.running!);
    return { ...facts(steps, run), text };
  };
  // VUX-13: only the person opens or closes a fold, never a round streaming in or ending. Their choice is kept by group key and by
  // step ("tool:" + call id), so a fold drawn again (another session and back) opens as they left it; `put` touches a node only when its words change.
  const opened = new Map<string, boolean>(), drawn = new WeakMap<TimelineElement, string>(), rowsOf = new WeakMap<TimelineElement, Map<string, TimelineElement>>();
  const remember = (node: TimelineElement, key: string) => { node.open = opened.get(key) ?? false; node.addEventListener?.("toggle", () => opened.set(key, Boolean(node.open))); };
  const put = (node: TimelineElement | null | undefined, value: string, write: (node: TimelineElement) => void) => { if (node && drawn.get(node) !== value) { drawn.set(node, value); write(node); } };
  /** A step keeps one node by call id and changes in place (line, tone, output in the same <pre>), so what the person opened
   * stays open, focused and scrolled; a step with nothing behind it is a plain line until something comes back. */
  const placeRow = (known: Map<string, TimelineElement>, item: TimelineActivity, run: TimelineRun, ended: boolean, waiting: boolean, items: TimelineActivity[]) => {
    const row = drawRow(item, run, ended, waiting, items), fold = Boolean(row.text);
    let node = known.get(item.call_id);
    if (!node || (node.tagName === "DETAILS") !== fold) {
      const fresh = document.createElement(fold ? "details" : "div"); fresh.className = "coding-tool"; dataOf(fresh).tool = item.call_id; dataOf(fresh).mwStep = ""; if (fold) remember(fresh, "tool:" + item.call_id);
      fresh.innerHTML = fold ? '<summary></summary><div class="coding-tool-body"><p class="coding-tool-hint" hidden></p><pre class="coding-tool-output"></pre></div>' : '<div class="coding-tool-head"></div><pre class="coding-tool-tail" hidden></pre>';
      node?.replaceWith?.(fresh); known.set(item.call_id, node = fresh);
    }
    dataOf(node).tone = row.tone; dataOf(node).kind = item.name; put(node.firstElementChild, row.head, line => { line.innerHTML = row.head; });
    if (fold) { put(node.querySelector(".coding-tool-hint"), row.hint, hint => { hint.textContent = row.hint; hint.hidden = !row.hint; }); put(node.querySelector(".coding-tool-output"), row.text, pre => { pre.textContent = row.text; }); }
    else put(node.querySelector(".coding-tool-tail"), row.tail, pre => { pre.textContent = row.tail; pre.hidden = !row.tail; });
    return node;
  };
  const notDone = (count: number) => count ? uiText.text("coding.timeline.not-succeeded", { count }) : "", inDoubt = (count: number) => count ? uiText.text("coding.process.unknown", { count }) : "";
  const part = (name: string, className = "") => `<span data-part="${name}"${className ? ` class="${className}"` : ""} hidden></span>`;
  const putWords = (node: TimelineElement, name: string, text: string) => put(node.querySelector(`[data-part=${name}]`), text, one => { one.textContent = text; one.hidden = !text; });
  /**
   * A reply's steps in `detail`: the one line, whose mark is one node from the first step to the end, and the steps behind it. What belongs among
   * the steps (the files a turn wrote, a notice the round was handed) stands at its own place between them; nodes are kept across redraws.
   */
  const renderProcess = (detail: TimelineElement, items: TimelineActivity[], run: TimelineRun, latest: boolean, between: ReadonlyArray<{ readonly sequence: number; readonly node: TimelineElement }> = []) => {
    const ended = isTerminalOrReconcilingAgentPhase(run.phase), waiting = latest && run.phase === "awaiting-review";
    const detailData = dataOf(detail);
    if (!detailData.bound) { detailData.bound = "true"; remember(detail, detailData.codingActivity ?? ""); }
    const signature = JSON.stringify([activeUiLocale(), run.phase, latest, run.command_preview?.bytes, between.map(item => item.sequence), items.map(item => [item.call_id, item.state, item.error_code, item.target, item.capability?.title, item.compaction?.outcome, item.compaction?.replaced, (item.output ?? "").length, item.output_hidden_lines ?? 0, item.command_end, checkOf(item, run.write_checks)])]);
    if (detailData.signature === signature && between.every(item => item.node.isConnected)) return; detailData.signature = signature;
    const line = processLine(items, run);
    let summary = detail.querySelector(":scope > summary");
    if (!summary) {
      summary = document.createElement("summary");
      summary.innerHTML = `<span class="coding-process-line"><span class="coding-process-mark" aria-hidden="true"></span>${part("text", "coding-process-text")}${part("failed", "coding-process-failed")}${part("unknown", "coding-process-unknown")}${part("again")}${part("steps", "mw-num")}</span>`;
      detail.insertBefore?.(summary, detail.firstChild ?? null);
    }
    const mark = summary.querySelector(".coding-process-mark");
    if (mark && dataOf(mark).mwState !== line.mark) dataOf(mark).mwState = line.mark;
    putWords(summary, "text", line.text || uiText.text("coding.process.steps", { count: line.steps }));
    putWords(summary, "failed", notDone(line.failed));
    putWords(summary, "unknown", inDoubt(line.unknown));
    putWords(summary, "again", line.again ? uiText.text("coding.process.recovered", { count: line.again }) : "");
    putWords(summary, "steps", line.text && line.steps > 1 ? uiText.text("coding.process.steps", { count: line.steps }) : "");
    let list = detail.querySelector(":scope > .coding-tool-list"); if (!list) { list = document.createElement("div"); list.className = "coding-tool-list"; detail.append?.(list); }
    const known = rowsOf.get(detail) ?? new Map<string, TimelineElement>(); rowsOf.set(detail, known);
    const rows = [...items.map((item, at) => ({ sequence: item.sequence ?? at, node: placeRow(known, item, run, ended, waiting, items) })), ...between].sort((a, b) => a.sequence - b.sequence).map(row => row.node);
    // New steps go after the ones standing; a node already in its place is never moved (moving it would drop its focus).
    const listChildren = list.children;
    rows.forEach((row, at) => { if (listChildren && listChildren[at] !== row) list.insertBefore?.(row, listChildren[at] ?? null); });
    while (listChildren && listChildren.length > rows.length) list.lastElementChild?.remove?.(); for (const [id, node] of known) if (!node.isConnected) known.delete(id);
  };
  /**
   * The model's thinking, apart from what it did: one light fold for the round. While it thinks, its latest sentence and for how long;
   * afterwards only how long. The seconds are counted from the moment before each thought to its last word, as the round recorded them.
   */
  const renderThinking = (detail: TimelineElement, thoughts: TimelineActivity[], run: TimelineRun) => {
    const detailData = dataOf(detail), moments = [run.started_at, ...run.activity.map(item => item.at), ...(run.turns ?? []).map(turn => turn.at)].flatMap(at => at ? [Date.parse(at)] : []);
    if (!detailData.bound) { detailData.bound = "true"; remember(detail, detailData.codingThinking ?? ""); detail.innerHTML = `<summary><span class="coding-thinking-text"></span><span class="mw-num" data-coding-elapsed hidden></span></summary><div class="coding-tool-list coding-thinking-body"></div>`; }
    const since = (item: TimelineActivity) => { const end = item.at ? Date.parse(item.at) : NaN; return Math.max(...moments.filter(at => at < end)); };
    const live = isTerminalOrReconcilingAgentPhase(run.phase) ? undefined : thoughts.find(item => item.state === "started"), from = live ? Math.max(...moments.filter(at => at !== Date.parse(live.at ?? ""))) : NaN;
    const spent = thoughts.reduce((sum, item) => { const start = since(item); return Number.isFinite(start) ? sum + Date.parse(item.at!) - start : sum; }, 0);
    // Past what the Host keeps of a thought nothing newer is here to show: better no sentence than one that stands still.
    const latest = live?.output_truncated ? "" : live?.output?.trim().split(/\n+/u).at(-1) ?? "", text = detail.querySelector(".coding-thinking-text"), time = detail.querySelector("[data-coding-elapsed]");
    const said = live ? latest || kindOf(live).doing : spent >= 1000 ? uiText.text("coding.thinking.took", { duration: spell(spent) }) : uiText.text("coding.thinking.done");
    put(text, said, node => { node.textContent = said; });
    if (time) { time.hidden = !live || !Number.isFinite(from); dataOf(time).started = live && Number.isFinite(from) ? new Date(from).toISOString() : ""; }
    const words = thoughts.map(item => [item.output_hidden_lines ? uiText.text("coding.timeline.earlier-lines", { count: item.output_hidden_lines }) : "", (item.output ?? "").trim(), item.output_truncated ? uiText.text("coding.timeline.truncated") : ""]
      .filter(Boolean).join("\n")).filter(Boolean).join("\n\n");
    put(detail.querySelector(".coding-thinking-body"), words, node => { node.textContent = words; });
  };
  const spell = (ms: number) => {
    const seconds = Math.max(0, Math.round(ms / 1000));
    return seconds < 60 ? uiText.text("coding.timeline.seconds", { seconds }) : seconds < 3600 ? uiText.text("coding.timeline.minutes", { minutes: Math.floor(seconds / 60), seconds: seconds % 60 }) : uiText.text("coding.timeline.hours", { hours: Math.floor(seconds / 3600), minutes: Math.floor(seconds / 60) % 60 });
  };
  const duration = (from?: string | null, to?: string | null) => from ? spell((to ? Date.parse(to) : Date.now()) - Date.parse(from)) : "";
  /** A failure explained in the user's words from its structured fields, with what to do next. */
  const explainFailure = (input: FailureFacts) => {
    const matched = explainStructuredFailure(input);
    return matched ? { title: matched.title, hint: matched.hint } : null;
  };
  const RETRY = { "rate-limited": "coding.live.retry-limited", unavailable: "coding.live.retry-unavailable", "not-sent": "coding.live.retry-not-sent" } as const;
  const LIVE_TEXT: Record<string, string> = {
    starting: "coding.phase.starting", running: "coding.live.running", compacting: "coding.phase.compacting", pausing: "coding.live.pausing", paused: "coding.live.paused",
  };
  /**
   * The live line at the reading end of an active round, the one place that says what it is doing, or the closing card of a finished one. A round
   * that waits for the person says so on the card it waits with.
   * `planOpen`: an earlier round whose unfinished graph is still the session's latest plan; only "continue the plan" is offered.
   */
  const renderFooter = (block: TimelineElement, run: TimelineRun, index: number, latest = false, planOpen = false) => {
    let footer = block.querySelector(":scope > .coding-run-footer");
    if (!footer) { footer = document.createElement("div"); footer.className = "coding-run-footer"; }
    // Re-inserting a node restarts its entrance animation, so it only moves when something follows it.
    if (block.lastElementChild !== footer) block.append?.(footer);
    const footerData = dataOf(footer);
    const ended = isTerminalOrReconcilingAgentPhase(run.phase);
    if (!ended) {
      footerData.state = ["awaiting-review", "awaiting-input", "paused"].includes(run.phase) ? "waiting" : "live";
      const line = liveLine(run);
      // Anything new from the round (a tool, a state change, more text) counts as hearing from it.
      const progress = [run.activity.length, ...run.activity.map(item => `${item.state}:${item.compaction?.outcome ?? ""}:${(item.output ?? "").length}`), ...(run.turns ?? []).map(turn => turn.text.length)].join(",");
      if (footerData.progress !== progress) { footerData.progress = progress; footerData.heard = String(Date.now()); }
      // Only a round waiting on the model can go quiet; a running command or test is allowed to take its time.
      footerData.quietable = String(run.phase === "running" && !run.retry_wait && !run.activity.some(item => item.state === "started" && item.name !== "reasoning"));
      // Built once: the ring keeps turning while the words change from step to step.
      const built = `live:${activeUiLocale() ?? ""}`;
      if (footerData.html !== built) { footerData.html = built;
        footer.innerHTML = `<div class="coding-live"><span class="coding-live-mark" aria-hidden="true"></span>${part("text", "coding-live-text")}${part("failed", "coding-process-failed")}${part("unknown", "coding-process-unknown")}<span class="coding-live-time mw-num" data-coding-elapsed></span></div><p class="coding-live-quiet" data-coding-quiet role="status" hidden></p>`; }
      const live = footer.querySelector(".coding-live")!, mark = dataOf(live.querySelector(".coding-live-mark")!), state = run.phase === "paused" ? "paused" : "running";
      live.toggleAttribute?.("hidden", run.phase === "awaiting-input" || run.phase === "awaiting-review");
      if (mark.mwState !== state) mark.mwState = state;
      putWords(live, "text", line.text); putWords(live, "failed", notDone(line.failed)); putWords(live, "unknown", inDoubt(line.unknown));
      dataOf(live.querySelector("[data-coding-elapsed]")!).started = run.started_at ?? "";
      tick(block);
      return;
    }
    const edited = new Set(editedPaths(run));
    const boardNodes = run.step_board?.nodes ?? [], parentIds = new Set(boardNodes.flatMap(n => n.parent_id ? [n.parent_id] : [])), activeNodes = boardNodes.filter(node => (!node.id || !parentIds.has(node.id)) && !node.skipped && !node.scope_removed);
    const left = run.step_board && !run.step_board.terminal ? activeNodes.filter(node => node.unknown_outcome || !["succeeded", "cancelled"].includes(node.state)).length : 0;
    const completedFraction = activeNodes.length ? activeNodes.filter(node => node.state === "succeeded" && !node.unknown_outcome).length / activeNodes.length : undefined;
    // A round cut off by a restart has no end time. Its last recorded moment is when it stopped; measuring to now
    // would keep the card changing every second, and each redraw replaces its buttons under the pointer. A recovered
    // round may have kept no moment after its start at all, and then it shows no duration rather than "0 s".
    const stoppedAt = run.ended_at ?? [...run.activity.map(item => item.at), ...(run.turns ?? []).map(turn => turn.at)]
      .filter((at): at is string => typeof at === "string" && (!run.started_at || at > run.started_at)).sort().at(-1);
    const took = stoppedAt && duration(run.started_at, stoppedAt) ? uiText.text("coding.round.took", { duration: duration(run.started_at, stoppedAt) }) : "";
    const { tone, look, title, ringState, digestGrid, verdicts, stale } = endedRoundExtras(run, edited, left, took);
    // Which files, by name, as far as the line has room for them; a round that could not write has nothing to say about files.
    const names = [...edited].map(path => path.split("/").at(-1)!), changedFiles = names.length > 3 ? tally(KIND.edit!, names.length) : uiText.text("coding.round.edited-named", { files: listArg(names) });
    const editedFact = edited.size ? editedPhrase(changedFiles, changeTally(run.ref.run_id)) : run.frozen?.execution === "read-only" ? "" : escapeHtml(uiText.text("coding.round.no-edits"));
    const facts = [escapeHtml(took), editedFact, ...verdicts.map(one => `<span data-tone="${one.tone}">${escapeHtml(one.text)}</span>`)].filter(Boolean);
    // A plain stop or cancel only restates the title: the category says which it was. The run's `stop_reason` is for developers.
    const restates = run.stop_category === "stopped" || run.stop_category === "cancelled";
    const explained = tone !== "done" && !restates ? explainFailure(run) : null;
    const reason = explained
      ? `<p class="coding-run-reason"><strong>${escapeHtml(explained.title)}</strong>${escapeHtml(uiText.text("coding.timeline.colon"))}${escapeHtml(explained.hint)}</p>`
      : "";
    // Only the newest unfinished round can be picked up again; an interrupted one is checked first.
    const resume = !latest ? (planOpen && left ? `<button class="mw-btn mw-btn--primary" type="button" data-coding-continue="${escapeHtml(run.ref.run_id)}">${svg("play")}${escapeHtml(uiText.text("coding.round.continue-plan"))}</button>` : "") : run.phase === "reconcile-required"
      ? `<button class="mw-btn mw-btn--primary" type="button" data-coding-recover-continue="${escapeHtml(run.ref.run_id)}">${svg("play")}${escapeHtml(uiText.text("coding.round.check-continue"))}</button>`
      : ["failed", "stopped", "cancelled"].includes(run.phase) || left
        ? `<button class="mw-btn mw-btn--primary" type="button" data-coding-continue="${escapeHtml(run.ref.run_id)}">${svg("play")}${escapeHtml(left ? uiText.text("coding.round.continue-plan") : uiText.text("coding.round.resume"))}</button>`
        : "";
    const rerun = stale ? `<button class="mw-btn mw-btn--secondary" type="button" data-coding-rerun-checks="${escapeHtml(run.ref.run_id)}" data-coding-check-call="${escapeHtml(stale)}">${svg("refresh")}${escapeHtml(uiText.text("coding.round.card.rerun-check"))}</button>` : "";
    const { actions, more } = endedRoundParts(run, edited, resume, digestGrid, rerun, canCommitDraft);
    const html = `<div class="coding-run-card" data-tone="${look}">
      <header><span class="coding-run-mark" aria-hidden="true" data-mw-state="${ringState}"${completedFraction === undefined ? "" : ` data-ring-progress="${completedFraction}"`}></span><strong>${escapeHtml(title)}</strong><span class="coding-run-round mw-sr-only">${escapeHtml(uiText.text("coding.turn.number", { number: index + 1 }))} </span><span class="coding-run-facts">${facts.join(" · ")}</span><span class="coding-run-actions">${actions}</span></header>${reason}${more}
    </div>`;
    if (footerData.html !== html) { const again = Boolean(footerData.html); footer.innerHTML = html; if (again) footer.firstElementChild?.setAttribute("data-settled", ""); footerData.html = html; footerData.state = "ended"; showRoundDetails(footer, footerData.more === "open"); }
  };
  /** Keep elapsed times honest without re-rendering the transcript. */
  const QUIET_AFTER_SECONDS = 20;
  function tick(scope: TimelineElement) {
    scope.querySelectorAll("[data-coding-elapsed]").forEach((node: TimelineElement) => { if (!node.hidden) node.textContent = duration(dataOf(node).started); });
    // Say so when the model has gone quiet, instead of a timer that keeps counting as if all were well.
    scope.querySelectorAll(".coding-run-footer [data-coding-quiet]").forEach((node: TimelineElement) => {
      const footer = node.closest?.(".coding-run-footer");
      if (!footer) return;
      const footerData = dataOf(footer), nodeData = dataOf(node);
      const quiet = Math.floor((Date.now() - Number(footerData.heard ?? Date.now())) / 1000);
      const show = footerData.state === "live" && footerData.quietable === "true" && quiet >= QUIET_AFTER_SECONDS;
      if (node.hidden === !show && (!show || nodeData.seconds === String(quiet))) return;
      node.hidden = !show; nodeData.seconds = String(quiet);
      node.textContent = show ? uiText.text("coding.live.quiet", { seconds: quiet }) : "";
    });
  }
  return { processLine, liveLine, renderProcess, renderThinking, renderFooter, tick, explainFailure };
}
