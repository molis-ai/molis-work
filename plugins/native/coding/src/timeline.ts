import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentToolActivity } from "@molis-ai/molis-work-contracts/services/agent-host";
import { activeUiLocale, dateArg, escapeHtml, renderRoundReportCard, type MwRoundReportCheck, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
/**
 * How one round reads in the conversation: each tool call is a row that says what it touched and how it
 * ended, consecutive calls fold into one summary, and a round closes with what actually happened.
 *
 * Everything it shows comes from the run projection. It never infers success the projection does not state.
 */
import { childStepLabel } from "./words.js";
import { completedCommand, lastSuccessfulCheck } from "./rounds.js";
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
  target: string;
  state: string;
  output?: string;
  error_code?: AgentToolActivity["error_code"];
  command_end?: AgentToolActivity["command_end"];
  output_truncated?: boolean;
  /** Lines the Host left out of a display copy of the output; the timeline never shows them either. */
  output_hidden_lines?: number;
  at?: string | null;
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
  /** The Host's finding that the round only said what it would do and then called nothing (AgentRunView). */
  ended_without_acting?: boolean;
  /** What kind of end `stop_reason` describes, as the Host recorded it (AgentRunView). */
  stop_category?: string;
  step_board?: { terminal: boolean; nodes: Array<{ id?: string; parent_id?: string; state: string; skipped?: boolean; scope_removed?: boolean; unknown_outcome?: boolean }> };
  turns?: Array<{ kind: string; text: string; at?: string | null }>;
  turn_changes?: TimelineTurnChanges[];
  code_revision?: string | null;
  /** The after-write checks whose receipts the round holds, by the write's call id; absent when the reader did not look. */
  write_checks?: TimelineWriteCheck[];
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
  files: Array<{ path: string; byte_length: number; digest: string; checkpoint_id: string }>;
}

/** The words and tables the timeline reads with. */
export type TimelineWords = ReturnType<typeof codingTimelineWords>;
/** A finished command's end: its exit code, or why it has none. */
type CommandEnd = number | "cancelled" | "timed-out" | "signal" | "unknown";

const waitingUntil = (at: string) => uiText.text("coding.timeline.until", { time: dateArg(at, "time-with-seconds") });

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

function endedRoundExtras(
  run: TimelineRun,
  editedSize: number,
  commandsCount: number,
  lastCommand: TimelineActivity | undefined,
  lastEnd: CommandEnd | null,
  left: number,
  stalled: boolean,
  stoppedAtLabel: string,
) {
  const unknownCmds = run.activity.filter(item => (item.name === "run-command" || item.name === "start-command")
    && (item.state === "unknown" || item.state === "started" || (item.state === "completed" && (commandEnd(item) === "unknown" || commandEnd(item) === "signal")))).length;
  const passed = lastSuccessfulCheck(run.activity);
  let firstEditAt = -1, lastEditAt = -1, failBeforeEdit = false;
  run.activity.forEach((item, idx) => {
    if (["edit", "write"].includes(item.name) && item.state === "completed") { if (firstEditAt < 0) firstEditAt = idx; lastEditAt = idx; }
    const end = commandEnd(item);
    if ((typeof end === "number" && end !== 0 || end === "timed-out" || item.state === "failed" && (item.name === "run-command" || item.name === "start-command")) && firstEditAt < 0) failBeforeEdit = true;
  });
  const staleCheck = passed !== undefined && lastEditAt > passed.index;
  const tone = run.phase === "completed" ? left || stalled || unknownCmds > 0 ? "partial" : "done" : run.phase === "failed" || run.phase === "reconcile-required" ? "failed" : "stopped";
  const title = {
    done: uiText.text("coding.round.done"),
    partial: stalled ? uiText.text("coding.round.stalled") : left ? uiText.text("coding.round.plan-left", { count: left }) : uiText.text("coding.round.done-unknown-cmd", { count: unknownCmds }),
    failed: run.phase === "reconcile-required" ? uiText.text("coding.round.reconcile") : uiText.text("coding.round.failed"),
    stopped: uiText.text("coding.round.stopped"),
  }[tone];
  const extraFacts = [
    unknownCmds > 0 ? uiText.text("coding.round.unknown-cmd-note", { count: unknownCmds }) : "",
    staleCheck ? uiText.text("coding.round.stale-check") : "",
    failBeforeEdit && editedSize > 0 ? uiText.text("coding.round.pre-existing-fail") : "",
  ];
  const showDigest = editedSize > 0 || commandsCount > 0 || unknownCmds > 0 || left > 0 || run.phase === "reconcile-required";
  const deliveredText = editedSize ? uiText.text("coding.round.card.delivered-files", { count: editedSize }) : uiText.text("coding.round.no-edits");
  const verifiedText = staleCheck
    ? uiText.text("coding.round.stale-check")
    : unknownCmds > 0
      ? uiText.text("coding.round.unknown-cmd-note", { count: unknownCmds })
      : lastCommand
        ? uiText.text("coding.round.last-command", { command: lastCommand.target || uiText.text("coding.round.command"), end: endLabel(lastEnd ?? "unknown") })
        : uiText.text("coding.round.card.no-verify");
  const remainingText = left > 0
    ? uiText.text("coding.round.plan-left", { count: left })
    : unknownCmds > 0 || run.phase === "reconcile-required"
      ? uiText.text("coding.round.card.reconcile-left")
      : run.phase !== "completed"
        ? uiText.text("coding.round.card.interrupted-left")
        : uiText.text("coding.round.card.nothing-left");
  const lastCheckpoint = run.turn_changes?.at(-1)?.files?.at(-1)?.checkpoint_id;
  const whereText = lastCheckpoint
    ? uiText.text("coding.round.card.where-checkpoint", { count: editedSize })
    : editedSize
      ? uiText.text("coding.round.card.where-dirty", { count: editedSize })
      : uiText.text("coding.round.card.where-clean");
  const codeRevision = run.code_revision || undefined;
  const delivered: MwRoundReportCheck[] = [
    { state: editedSize > 0 ? "done" : "idle", text: deliveredText, quiet: !editedSize },
    { state: lastCheckpoint ? "done" : editedSize > 0 ? "partial" : "idle", text: whereText, quiet: !editedSize },
  ];
  const verified: MwRoundReportCheck[] = staleCheck
    ? [{
        state: "stale",
        text: verifiedText,
        ...(codeRevision ? { codeRevision } : {}),
        status: { label: uiText.text("coding.round.card.result-stale"), tone: "attention" },
        ...(passed?.receipt ? { action: { label: uiText.text("coding.round.card.rerun-check"), variant: "secondary",
          attrs: { "data-coding-rerun-checks": run.ref.run_id, "data-coding-check-call": passed.receipt.call_id } } } : {}),
      }]
    : unknownCmds > 0
      ? [{ state: "verify", text: verifiedText, ...(codeRevision ? { codeRevision } : {}) }]
      : lastCommand
        ? [{
            state: lastEnd === 0 ? "done" : "failed",
            text: verifiedText,
            ...(codeRevision ? { codeRevision } : {}),
            ...(failBeforeEdit && editedSize > 0 ? { badge: { label: uiText.text("coding.round.pre-existing-fail"), tone: "neutral" } } : {}),
          }]
        : [{ state: "idle", text: verifiedText, quiet: true }];
  const remaining: MwRoundReportCheck[] = [
    {
      state: left > 0 || unknownCmds > 0 || run.phase !== "completed" ? "verify" : "done",
      text: remainingText,
      quiet: left === 0 && unknownCmds === 0 && run.phase === "completed",
    },
  ];
  const cleanup: MwRoundReportCheck[] | undefined = commandsCount > 0
    ? [{ state: "done", text: uiText.text("coding.round.card.cleanup-commands", { count: commandsCount }), quiet: true }]
    : undefined;
  const statusTone = run.phase === "reconcile-required" || unknownCmds > 0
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
          ...(commandsCount > 0 ? { cleanup: uiText.text("coding.round.card.cleanup") } : {}),
        },
        codeRevisionTitle: uiText.text("coding.round.card.code-version-title"),
        delivered,
        verified,
        remaining,
        ...(cleanup ? { cleanup } : {}),
        attrs: { "data-coding-round-digest": "" },
      })
    : "";
  const ringState = run.phase === "reconcile-required" || unknownCmds > 0 ? "verify" : tone === "done" ? "round-ended" : tone === "partial" && !stalled ? "partial" : tone === "failed" ? "failed" : "stopped";
  // A round that ended cleanly keeps its digest folded under its one line; one that left something to check shows it.
  const quiet = tone === "done" && !staleCheck;
  return { tone, title, ringState, digestGrid, extraFacts, quiet };
}

const svg = (name: string) => `<svg aria-hidden="true"><use href="#icon-${name}"></use></svg>`;

/** What a round changed, in one phrase: how many files, and the lines added and removed once the page has read them. */
const editedPhrase = (files: string, lines: { readonly added: number; readonly removed: number } | null) =>
  `${escapeHtml(files)}${lines ? ` <span class="coding-change-counts"><ins>+${lines.added}</ins><del>−${lines.removed}</del></span>` : ""}`;

/**
 * The end of an ended round's line and what folds under it (POLISH-24, screen-polish §6.3). The one filled button of the
 * card is what to do next: pick the round up again when it did not finish (`resume`), otherwise look at what it changed.
 * A round that ended cleanly (`quiet`) keeps its digest, files and commit under the line, behind the chevron at its end
 * (`showRoundDetails` opens them).
 */
function endedRoundParts(run: TimelineRun, edited: ReadonlySet<string>, resume: string, digestGrid: string, quiet: boolean, canCommitDraft: boolean): { actions: string; more: string } {
  const id = escapeHtml(run.ref.run_id);
  const files = edited.size ? `<ul class="coding-run-files">${[...edited].slice(0, 8).map(path => `<li>${svg("edit")}<code>${escapeHtml(path)}</code></li>`).join("")}${edited.size > 8 ? `<li>${escapeHtml(uiText.text("coding.round.more-files", { count: edited.size - 8 }))}</li>` : ""}</ul>` : "";
  const unavailableTitle = canCommitDraft ? "" : ` disabled aria-disabled="true" title="${escapeHtml(uiText.text("coding.commit.git-unavailable"))}"`;
  const commit = edited.size && run.phase === "completed" ? `<button class="mw-btn mw-btn--ghost" type="button" data-coding-commit-round="${id}"${unavailableTitle}>${svg("git-branch")}${escapeHtml(uiText.text("coding.round.commit"))}</button>` : "";
  const changes = edited.size ? `<button class="mw-btn${resume ? "" : " mw-btn--primary"}" type="button" data-coding-change-open="${id}" data-coding-card-open>${svg("columns")}${escapeHtml(uiText.text("coding.round.changes"))}</button>` : "";
  const report = `<button class="mw-btn mw-btn--ghost" type="button" data-coding-report-open="${id}" data-coding-card-open>${svg("file")}${escapeHtml(uiText.text("coding.report.label"))}</button>`;
  const detail = `${digestGrid}${files}${commit ? `<div class="coding-run-more-actions">${commit}</div>` : ""}`;
  const label = escapeHtml(uiText.text("coding.round.more"));
  const toggle = detail && quiet ? `<button class="mw-btn mw-btn--ghost mw-btn--icon-only coding-run-more-toggle" type="button" data-coding-run-more aria-expanded="false" aria-controls="coding-run-more-${id}" aria-label="${label}" title="${label}">${svg("chevron-down")}</button>` : "";
  return { actions: `${report}${resume}${changes}${toggle}`, more: detail ? `<div class="coding-run-more" id="coding-run-more-${id}"${quiet ? " hidden" : ""}>${detail}</div>` : "" };
}

/**
 * Opens or closes an ended round's details under its line. The footer remembers it (`data-more`), so a later draw of the
 * round leaves them as the person left them; a card with no chevron (its details always on show) is left alone.
 */
export function showRoundDetails(footer: TimelineElement, open: boolean): void {
  const toggle = footer.querySelector("[data-coding-run-more]");
  if (!toggle) return;
  const dataset = dataOf(footer);
  if (open) dataset.more = "open"; else delete dataset.more;
  toggle.setAttribute("aria-expanded", String(open));
  footer.querySelector(".coding-run-more")?.toggleAttribute?.("hidden", !open);
}

/** A round's added and removed lines, once the page has read its changes; null until then. */
/** The files a round wrote, each once, in the order they were first written. */
export function editedPaths(run: Pick<TimelineRun, "activity">): string[] {
  return [...new Set(run.activity.flatMap(item => ["edit", "write"].includes(item.name) && item.state === "completed" && item.target ? [item.target] : []))];
}

export type CodingChangeTally = (runId: string) => { readonly added: number; readonly removed: number } | null;

export function createCodingTimeline(
  words: TimelineWords,
  changeTally: CodingChangeTally = () => null,
  options?: { readonly canCommitDraft?: boolean },
) {
  const canCommitDraft = options?.canCommitDraft ?? true;
  const { KIND, explainFailure: explainStructuredFailure, toolHint: hintFor, named, tally } = words;
  const kindOf = (item: TimelineActivity) => KIND[item.name] ?? named(item.name);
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
  const REVIEWED = new Set(["edit", "write", "run-command", "start-command", "dispatch-subagent", "steer-subagent"]);
  const outcome = (item: TimelineActivity, ended: boolean, waiting = false, items?: TimelineActivity[]) => {
    const end = commandEnd(item);
    if (item.state === "started") return ended ? { tone: "unknown", label: uiText.text("coding.timeline.no-result") }
      : waiting ? (REVIEWED.has(item.name) ? { tone: "waiting", label: uiText.text("coding.timeline.approve") } : { tone: "held", label: uiText.text("coding.timeline.held") })
      : { tone: "running", label: uiText.text("coding.filter.running") };
    if (item.name === "subagent") {
      const tone = item.state === "completed" ? "ok" : item.state !== "failed" ? "unknown"
        : item.error_code === "CANCELLED" ? "quiet" : "failed";
      return { tone, label: childStepLabel(item) };
    }
    if (item.name === "reasoning" && item.state === "completed") return { tone: "quiet", label: "" };
    if (item.state === "failed") {
      if (items && wasRetry(item, items)) return { tone: "retry", label: uiText.text("coding.timeline.retried") };
      return { tone: "failed", label: uiText.text("coding.timeline.failed") };
    }
    if (item.state === "unknown") return { tone: "unknown", label: uiText.text("coding.recovery.unknown") };
    if (end !== null) return { tone: endTone(end), label: endLabel(end) };
    return { tone: "ok", label: "" };
  };
  /**
   * A finished write says what the person's check of it came to, from the check's receipt alone: the checker and its exit
   * code as they are (never "passed" or "failed"), or that no check ran. Nothing is said when the reader did not look.
   */
  const WRITES = new Set(["edit", "write"]);
  const checkOf = (item: TimelineActivity, checks?: TimelineWriteCheck[]) => {
    if (!checks || !WRITES.has(item.name) || item.state !== "completed") return "";
    const check = checks.find(entry => entry.call_id === item.call_id);
    if (!check) return uiText.text("coding.timeline.check.none");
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
  const drawRow = (item: TimelineActivity, ended: boolean, waiting: boolean, items: TimelineActivity[], checks?: TimelineWriteCheck[]) => {
    const kind = kindOf(item), result = outcome(item, ended, waiting, items);
    // Reasoning is prose, so its row previews the first line as text rather than as a code target.
    const first = item.name === "reasoning" ? (item.output ?? "").trim().split("\n")[0]!.slice(0, 140) : "";
    // A wait the Run sleeps in says until when, in this machine's time.
    const until = item.name === "sleep-wait" && Number.isFinite(Date.parse(item.target)) ? item.target : "";
    const what = until ? `<span class="coding-tool-preview" data-coding-wait-until="${escapeHtml(until)}">${escapeHtml(waitingUntil(until))}</span>`
      : item.target ? `<code>${escapeHtml(item.target)}</code>` : first ? `<span class="coding-tool-preview">${escapeHtml(first)}</span>` : "";
    const output = (item.output ?? "").trim(), shown = output ? lines(output, item.name === "reasoning" ? 120 : 24) : null;
    const hidden = (shown?.hidden ?? 0) + (item.output_hidden_lines ?? 0);
    const text = shown ? `${shown.text}${hidden ? `\n${uiText.text("coding.timeline.more-lines", { count: hidden })}` : ""}${item.output_truncated ? `\n${uiText.text("coding.timeline.truncated")}` : ""}` : "";
    const checked = checkOf(item, checks);
    const head = `<span class="coding-tool-icon">${svg(kind.icon)}</span><span class="coding-tool-verb">${escapeHtml(kind.verb)}</span>${what}${checked ? `<span class="coding-tool-check" data-coding-write-check>${escapeHtml(checked)}</span>` : ""}<span class="coding-tool-state" data-tone="${result.tone}">${mark(result.tone)}${result.label ? `<span>${escapeHtml(result.label)}</span>` : ""}</span>`;
    return { head, text, hint: shown && item.state === "failed" ? hintFor(item.error_code) : "", tone: result.tone };
  };
  /** "Read 4 files · Ran 3 commands", or what is happening right now. */
  const sumText = (items: TimelineActivity[], ended: boolean, waiting: boolean) => {
    const started = ended ? [] : [...items].reverse().filter(item => item.state === "started");
    const running = (waiting ? started.find(item => REVIEWED.has(item.name)) : undefined) ?? started[0];
    if (running) {
      const kind = kindOf(running), on = running.target ? " " + running.target : "", what = kind.verb + on;
      return waiting ? { live: false, waiting: true, text: uiText.text(REVIEWED.has(running.name) ? "coding.timeline.approve-action" : "coding.timeline.held-action", { action: what }) }
        : { live: true, waiting: false, text: kind.doing + on };
    }
    if (items.length === 1 && items[0]!.name === "subagent") {
      const child = items[0]!;
      return { live: false, waiting: false, text: kindOf(child).verb + " · " + outcome(child, ended, waiting).label };
    }
    const counts = new Map<string, { kind: ReturnType<typeof kindOf>; targets: Set<string>; calls: number }>();
    for (const item of items) {
      const kind = kindOf(item), key = kind.key === "other" ? `other:${item.name}` : kind.key;
      const entry = counts.get(key) ?? { kind, targets: new Set<string>(), calls: 0 };
      entry.calls += 1; if (item.target) entry.targets.add(item.target); counts.set(key, entry);
    }
    const parts = [...counts.values()].map(({ kind, targets, calls }) => tally(kind, kind.tally === "targets" ? targets.size || calls : calls));
    const failed = items.filter(item => outcome(item, ended, waiting, items).tone === "failed").length;
    return { live: false, waiting: false, text: parts.join(" · ") + (failed ? ` · ${uiText.text("coding.timeline.not-succeeded", { count: failed })}` : "") };
  };
  // VUX-13: only the person opens or closes a fold, never a round streaming in or ending. Their choice is kept by group key and by
  // step ("tool:" + call id), so a fold drawn again (another session and back) opens as they left it; `put` touches a node only when its words change.
  const opened = new Map<string, boolean>(), drawn = new WeakMap<TimelineElement, string>(), rowsOf = new WeakMap<TimelineElement, Map<string, TimelineElement>>();
  const remember = (node: TimelineElement, key: string) => { node.open = opened.get(key) ?? false; node.addEventListener?.("toggle", () => opened.set(key, Boolean(node.open))); };
  const put = (node: TimelineElement | null | undefined, value: string, write: (node: TimelineElement) => void) => { if (node && drawn.get(node) !== value) { drawn.set(node, value); write(node); } };
  /** A step keeps one node by call id and changes in place (line, tone, output in the same <pre>), so what the person opened
   * stays open, focused and scrolled; a step with nothing behind it is a plain line until something comes back. */
  const placeRow = (known: Map<string, TimelineElement>, item: TimelineActivity, ended: boolean, waiting: boolean, items: TimelineActivity[], checks?: TimelineWriteCheck[]) => {
    const row = drawRow(item, ended, waiting, items, checks), fold = Boolean(row.text);
    let node = known.get(item.call_id);
    if (!node || (node.tagName === "DETAILS") !== fold) {
      const fresh = document.createElement(fold ? "details" : "div"); fresh.className = "coding-tool"; dataOf(fresh).tool = item.call_id; if (fold) remember(fresh, "tool:" + item.call_id);
      fresh.innerHTML = fold ? '<summary></summary><div class="coding-tool-body"><p class="coding-tool-hint" hidden></p><pre class="coding-tool-output"></pre></div>' : '<div class="coding-tool-head"></div>';
      node?.replaceWith?.(fresh); known.set(item.call_id, node = fresh);
    }
    dataOf(node).tone = row.tone; dataOf(node).kind = item.name; put(node.firstElementChild, row.head, line => { line.innerHTML = row.head; });
    if (fold) { put(node.querySelector(".coding-tool-hint"), row.hint, hint => { hint.textContent = row.hint; hint.hidden = !row.hint; }); put(node.querySelector(".coding-tool-output"), row.text, pre => { pre.textContent = row.text; }); } return node;
  };
  /** Render a run of consecutive calls into `detail`: one summary line, the steps behind it, each node kept across polls. */
  const renderGroup = (detail: TimelineElement, items: TimelineActivity[], run: TimelineRun, latest: boolean) => {
    const ended = isTerminalOrReconcilingAgentPhase(run.phase), waiting = latest && run.phase === "awaiting-review";
    const detailData = dataOf(detail);
    if (!detailData.bound) { detailData.bound = "true"; remember(detail, detailData.codingActivity ?? ""); }
    const signature = JSON.stringify([activeUiLocale(), run.phase, latest, items.map(item => [item.call_id, item.state, item.error_code, item.target, (item.output ?? "").length, item.output_hidden_lines ?? 0, checkOf(item, run.write_checks)])]);
    if (detailData.signature === signature) return; detailData.signature = signature;
    const summary = sumText(items, ended, waiting);
    const head = `<span class="coding-tools-summary${summary.live ? " is-live" : summary.waiting ? " is-waiting" : ""}">${summary.live ? '<span class="mw-spinner" aria-hidden="true"></span>' : summary.waiting ? '<span data-mw-state="waiting" aria-hidden="true"></span>' : ""}<span>${escapeHtml(summary.text)}</span></span>`;
    let summaryNode = detail.querySelector(":scope > summary");
    if (!summaryNode) { summaryNode = document.createElement("summary"); detail.insertBefore?.(summaryNode, detail.firstChild ?? null); }
    put(summaryNode, head, node => { node.innerHTML = head; });
    let list = detail.querySelector(":scope > .coding-tool-list"); if (!list) { list = document.createElement("div"); list.className = "coding-tool-list"; detail.append?.(list); }
    const known = rowsOf.get(detail) ?? new Map<string, TimelineElement>(), rows = items.map(item => placeRow(known, item, ended, waiting, items, run.write_checks)); rowsOf.set(detail, known);
    // New steps go after the ones standing; a node already in its place is never moved (moving it would drop its focus).
    const listChildren = list.children;
    rows.forEach((row, at) => { if (listChildren && listChildren[at] !== row) list.insertBefore?.(row, listChildren[at] ?? null); });
    while (listChildren && listChildren.length > rows.length) list.lastElementChild?.remove?.(); for (const [id, node] of known) if (!node.isConnected) known.delete(id);
    // The group's words take the colour of a step that did not succeed, as the Assistant's do.
    const tones = rows.map(row => dataOf(row).tone); detailData.state = tones.includes("failed") ? "failed" : tones.includes("unknown") ? "unknown" : "";
  };
  const duration = (from?: string | null, to?: string | null) => {
    if (!from) return "";
    const seconds = Math.max(0, Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 1000));
    return seconds < 60 ? uiText.text("coding.timeline.seconds", { seconds }) : seconds < 3600 ? uiText.text("coding.timeline.minutes", { minutes: Math.floor(seconds / 60), seconds: seconds % 60 }) : uiText.text("coding.timeline.hours", { hours: Math.floor(seconds / 3600), minutes: Math.floor(seconds / 60) % 60 });
  };
  /**
   * A failure explained in the user's words from its structured `error_code` and `stop_category` fields, with what to do next.
   * The original reason stays visible below so the explanation never replaces the fact it explains.
   */
  const explainFailure = (input: { readonly error_code?: string; readonly stop_category?: string }) => {
    const matched = explainStructuredFailure(input);
    return matched ? { title: matched.title, hint: matched.hint } : null;
  };
  const LIVE_TEXT: Record<string, string> = {
    starting: "coding.phase.starting", running: "coding.live.running", compacting: "coding.phase.compacting", pausing: "coding.live.pausing", paused: "coding.live.paused",
    "awaiting-input": "coding.live.awaiting-input", "awaiting-review": "coding.live.awaiting-review",
  };
  /** The live line at the bottom of an active round, or the closing card of a finished one. */
  /** `planOpen`: an earlier round whose unfinished graph is still the session's latest plan; only "continue the plan" is offered. */
  const renderFooter = (block: TimelineElement, run: TimelineRun, index: number, latest = false, planOpen = false) => {
    let footer = block.querySelector(":scope > .coding-run-footer");
    if (!footer) { footer = document.createElement("div"); footer.className = "coding-run-footer"; }
    // Re-inserting a node restarts its entrance animation, so it only moves when something follows it.
    if (block.lastElementChild !== footer) block.append?.(footer);
    const footerData = dataOf(footer);
    const ended = isTerminalOrReconcilingAgentPhase(run.phase);
    if (!ended) {
      footerData.state = ["awaiting-review", "awaiting-input", "paused"].includes(run.phase) ? "waiting" : "live";
      footerData.started = run.started_at ?? "";
      const text = uiText.text(LIVE_TEXT[run.phase] ? LIVE_TEXT[run.phase]! : LIVE_TEXT.running!);
      // Anything new from the round (a tool, a state change, more text) counts as hearing from it.
      const progress = [run.activity.length, ...run.activity.map(item => `${item.state}:${(item.output ?? "").length}`), ...(run.turns ?? []).map(turn => turn.text.length)].join(",");
      if (footerData.progress !== progress) { footerData.progress = progress; footerData.heard = String(Date.now()); }
      // Only a round waiting on the model can go quiet; a running command or test is allowed to take its time.
      footerData.quietable = String(run.phase === "running" && !run.activity.some(item => item.state === "started" && item.name !== "reasoning"));
      const html = `<div class="coding-live"><span data-mw-state="${run.phase === "paused" ? "paused" : run.phase === "awaiting-input" ? "answer" : run.phase === "awaiting-review" ? "approval" : "running"}" aria-hidden="true"></span><span class="coding-live-text">${escapeHtml(text)}</span><span class="coding-live-time mw-num" data-num-ghost="${escapeHtml(uiText.text("coding.timeline.hours", { hours: 99, minutes: 59 }))}" data-coding-elapsed>${escapeHtml(duration(run.started_at))}</span></div><p class="coding-live-quiet" data-coding-quiet role="status" hidden></p>`;
      const liveKey = `${activeUiLocale() ?? ""}:${text}:${footerData.state}`;
      if (footerData.html !== liveKey) { footer.innerHTML = html; footerData.html = liveKey; }
      tick(block);
      return;
    }
    const edited = new Set(editedPaths(run));
    const commands = run.activity.filter(completedCommand), dispatched = run.activity.filter(item => item.name === "dispatch-subagent" && item.state === "completed").length;
    const lastCommand = commands.at(-1), lastEnd = lastCommand ? commandEnd(lastCommand) : null;
    const boardNodes = run.step_board?.nodes ?? [], parentIds = new Set(boardNodes.flatMap(n => n.parent_id ? [n.parent_id] : [])), activeNodes = boardNodes.filter(node => (!node.id || !parentIds.has(node.id)) && !node.skipped && !node.scope_removed);
    const left = run.step_board && !run.step_board.terminal ? activeNodes.filter(node => node.unknown_outcome || !["succeeded", "cancelled"].includes(node.state)).length : 0;
    const completedFraction = activeNodes.length ? activeNodes.filter(node => node.state === "succeeded" && !node.unknown_outcome).length / activeNodes.length : undefined;
    // A round that only announced what it would do and then called nothing did nothing; it says so plainly. That is the
    // Host's finding from the round's facts and its ending review, in any language, never a guess from the reply's opening.
    const stalled = latest && run.phase === "completed" && run.ended_without_acting === true;
    // A round cut off by a restart has no end time. Its last recorded moment is when it stopped; measuring to now
    // would keep the card changing every second, and each redraw replaces its buttons under the pointer. A recovered
    // round may have kept no moment after its start at all, and then it shows no duration rather than "0 s".
    const stoppedAt = run.ended_at ?? [...run.activity.map(item => item.at), ...(run.turns ?? []).map(turn => turn.at)]
      .filter((at): at is string => typeof at === "string" && (!run.started_at || at > run.started_at)).sort().at(-1);
    const took = stoppedAt && duration(run.started_at, stoppedAt) ? uiText.text("coding.round.took", { duration: duration(run.started_at, stoppedAt) }) : "";
    const extra = endedRoundExtras(run, edited.size, commands.length, lastCommand, lastEnd, left, stalled, took);
    const { tone, title, ringState, digestGrid, quiet } = extra;
    const editedFact = edited.size ? editedPhrase(tally(KIND.edit!, edited.size), changeTally(run.ref.run_id)) : escapeHtml(uiText.text("coding.round.no-edits"));
    const facts = [escapeHtml(took), editedFact, ...[dispatched ? tally(KIND["dispatch-subagent"]!, dispatched) : "", commands.length ? tally(KIND["run-command"]!, commands.length) : "", lastCommand ? uiText.text("coding.round.last-command", { command: lastCommand.target || uiText.text("coding.round.command"), end: endLabel(lastEnd ?? "unknown") }) : "", ...extra.extraFacts].map(escapeHtml)].filter(Boolean);
    // A plain stop or cancel only restates the title, whatever words its reason has: the category says which it was.
    const stated = (run.stop_reason ?? "").trim(), restates = run.stop_category === "stopped" || run.stop_category === "cancelled";
    const explained = run.phase === "failed" && !restates ? explainFailure(run) : null;
    const reason = tone !== "done" && !restates && (explained || stated)
      ? explained ? `<p class="coding-run-reason"><strong>${escapeHtml(explained.title)}</strong>${escapeHtml(uiText.text("coding.timeline.colon"))}${escapeHtml(explained.hint)}${stated ? `<br><small>${escapeHtml(stated)}</small>` : ""}</p>` : `<p class="coding-run-reason">${escapeHtml(stated)}</p>`
      : "";
    // Only the newest unfinished round can be picked up again; an interrupted one is checked first.
    const resume = !latest ? (planOpen && left ? `<button class="mw-btn mw-btn--primary" type="button" data-coding-continue="${escapeHtml(run.ref.run_id)}">${svg("play")}${escapeHtml(uiText.text("coding.round.continue-plan"))}</button>` : "") : run.phase === "reconcile-required"
      ? `<button class="mw-btn mw-btn--primary" type="button" data-coding-recover-continue="${escapeHtml(run.ref.run_id)}">${svg("play")}${escapeHtml(uiText.text("coding.round.check-continue"))}</button>`
      : ["failed", "stopped", "cancelled"].includes(run.phase) || left
        ? `<button class="mw-btn mw-btn--primary" type="button" data-coding-continue="${escapeHtml(run.ref.run_id)}">${svg("play")}${escapeHtml(left ? uiText.text("coding.round.continue-plan") : uiText.text("coding.round.resume"))}</button>`
      : stalled ? `<button class="mw-btn mw-btn--primary" type="button" data-coding-nudge="${escapeHtml(run.ref.run_id)}">${svg("play")}${escapeHtml(uiText.text("coding.round.nudge"))}</button>` : "";
    const { actions, more } = endedRoundParts(run, edited, resume, digestGrid, quiet, canCommitDraft);
    const html = `<div class="coding-run-card" data-tone="${tone}">
      <header><span class="coding-run-mark" aria-hidden="true" data-mw-state="${ringState}"${completedFraction === undefined ? "" : ` data-ring-progress="${completedFraction}"`}></span><strong>${escapeHtml(title)}</strong><span class="coding-run-round mw-sr-only">${escapeHtml(uiText.text("coding.turn.number", { number: index + 1 }))} </span><span class="coding-run-facts">${facts.join(" · ")}</span><span class="coding-run-actions">${actions}</span></header>${stalled ? `<p class="coding-run-reason">${escapeHtml(uiText.text("coding.round.stalled-why"))}</p>` : reason}${more}
    </div>`;
    if (footerData.html !== html) { const again = Boolean(footerData.html); footer.innerHTML = html; if (again) footer.firstElementChild?.setAttribute("data-settled", ""); footerData.html = html; footerData.state = "ended"; showRoundDetails(footer, footerData.more === "open"); }
  };
  /** Keep elapsed times honest without re-rendering the transcript. */
  const QUIET_AFTER_SECONDS = 20;
  function tick(scope: TimelineElement) {
    scope.querySelectorAll(".coding-run-footer[data-state=live] [data-coding-elapsed], .coding-run-footer[data-state=waiting] [data-coding-elapsed]").forEach((node: TimelineElement) => {
      const footer = node.closest?.(".coding-run-footer");
      if (!footer) return;
      node.textContent = duration(dataOf(footer).started);
    });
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
  return { renderGroup, renderFooter, tick, explainFailure };
}
