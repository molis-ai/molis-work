import { MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { WEB_SEARCH_QUOTA_EXHAUSTED } from "@molis-ai/molis-work-contracts/services/web-search";
import type { AssistantActivity } from "@molis-ai/molis-work-contracts/services/assistant";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { formatClock, type setText } from "./stage.js";
import type { Round } from "./types.js";

// Each step's verb in the three forms a line takes (bare, under way, done), each its own key so each language says it whole.
type StepDisplay = readonly [icon: PluginIconName, bare: string, started: string, completed: string];
const VERBS: Readonly<Record<string, StepDisplay>> = {
  child: ["circle", "workbench.assistant-island.sub-task", "workbench.assistant-process.child.started", "workbench.assistant-process.child.completed"],
  lookup: ["search", "workbench.assistant-process.lookup.bare", "workbench.assistant-process.lookup.started", "workbench.assistant-process.lookup.completed"],
  read: ["note", "workbench.assistant-process.read.bare", "workbench.assistant-process.read.started", "workbench.assistant-process.read.completed"],
  change: ["edit", "workbench.assistant-process.change.bare", "workbench.assistant-process.change.started", "workbench.assistant-process.change.completed"],
  suggest: ["zap", "workbench.assistant-process.suggest.bare", "workbench.assistant-process.suggest.started", "workbench.assistant-process.suggest.completed"],
  ask: ["question", "workbench.assistant-process.ask.bare", "workbench.assistant-process.ask.started", "workbench.assistant-process.ask.completed"],
  "lookup-tools": ["search", "workbench.assistant-process.lookup-tools.bare", "workbench.assistant-process.lookup-tools.started", "workbench.assistant-process.lookup-tools.completed"],
  delegate: ["workflow", "workbench.assistant-process.delegate.bare", "workbench.assistant-process.delegate.started", "workbench.assistant-process.delegate.completed"],
  "delegate-check": ["workflow", "workbench.assistant-process.delegate-check.bare", "workbench.assistant-process.delegate-check.started", "workbench.assistant-process.delegate-check.completed"],
  "delegate-follow-up": ["workflow", "workbench.assistant-process.delegate-follow-up.bare", "workbench.assistant-process.delegate-follow-up.started", "workbench.assistant-process.delegate-follow-up.completed"],
  "delegate-stop": ["workflow", "workbench.assistant-process.delegate-stop.bare", "workbench.assistant-process.delegate-stop.started", "workbench.assistant-process.delegate-stop.completed"],
  deliver: ["list", "workbench.assistant-process.deliver.bare", "workbench.assistant-process.deliver.started", "workbench.assistant-process.deliver.completed"],
  "memory-keep": ["sparkles", "workbench.assistant-process.memory-keep.bare", "workbench.assistant-process.memory-keep.started", "workbench.assistant-process.memory-keep.completed"],
  "memory-list": ["sparkles", "workbench.assistant-process.memory-list.bare", "workbench.assistant-process.memory-list.started", "workbench.assistant-process.memory-list.completed"],
  "memory-forget": ["sparkles", "workbench.assistant-process.memory-forget.bare", "workbench.assistant-process.memory-forget.started", "workbench.assistant-process.memory-forget.completed"],
  "memory-erase": ["sparkles", "workbench.assistant-process.memory-erase.bare", "workbench.assistant-process.memory-erase.started", "workbench.assistant-process.memory-erase.completed"],
  "memory-suggest": ["sparkles", "workbench.assistant-process.memory-suggest.bare", "workbench.assistant-process.memory-suggest.started", "workbench.assistant-process.memory-suggest.completed"],
  "file-read": ["file", "workbench.assistant-process.file-read.bare", "workbench.assistant-process.file-read.started", "workbench.assistant-process.file-read.completed"],
  "file-list": ["list", "workbench.assistant-process.file-list.bare", "workbench.assistant-process.file-list.started", "workbench.assistant-process.file-list.completed"],
  "file-search": ["search", "workbench.assistant-process.file-search.bare", "workbench.assistant-process.file-search.started", "workbench.assistant-process.file-search.completed"],
  "file-change": ["code", "workbench.assistant-process.file-change.bare", "workbench.assistant-process.file-change.started", "workbench.assistant-process.file-change.completed"],
  command: ["terminal", "workbench.assistant-process.command.bare", "workbench.assistant-process.command.started", "workbench.assistant-process.command.completed"],
  "start-command": ["terminal", "workbench.assistant-process.start-command.bare", "workbench.assistant-process.start-command.started", "workbench.assistant-process.start-command.completed"],
  "await-commands": ["terminal", "workbench.assistant-process.await-commands.bare", "workbench.assistant-process.await-commands.started", "workbench.assistant-process.await-commands.completed"],
  "command-stop": ["terminal", "workbench.assistant-process.command-stop.bare", "workbench.assistant-process.command-stop.started", "workbench.assistant-process.command-stop.completed"],
  "command-output": ["terminal", "workbench.assistant-process.command-output.bare", "workbench.assistant-process.command-output.started", "workbench.assistant-process.command-output.completed"],
  compact: ["refresh", "workbench.assistant-process.compact.bare", "workbench.assistant-process.compact.started", "workbench.assistant-process.compact.completed"],
  "browser-list": ["globe", "workbench.assistant-process.browser-list.bare", "workbench.assistant-process.browser-list.started", "workbench.assistant-process.browser-list.completed"],
  "browser-look": ["globe", "workbench.assistant-process.browser-look.bare", "workbench.assistant-process.browser-look.started", "workbench.assistant-process.browser-look.completed"],
  "browser-act": ["globe", "workbench.assistant-process.browser-act.bare", "workbench.assistant-process.browser-act.started", "workbench.assistant-process.browser-act.completed"],
  "computer-list": ["system", "workbench.assistant-process.computer-list.bare", "workbench.assistant-process.computer-list.started", "workbench.assistant-process.computer-list.completed"],
  "computer-look": ["system", "workbench.assistant-process.computer-look.bare", "workbench.assistant-process.computer-look.started", "workbench.assistant-process.computer-look.completed"],
  "computer-act": ["system", "workbench.assistant-process.computer-act.bare", "workbench.assistant-process.computer-act.started", "workbench.assistant-process.computer-act.completed"],
  approval: ["alert", "workbench.assistant-process.approval.bare", "workbench.assistant-process.approval.started", "workbench.assistant-process.approval.completed"],
};
const OTHER: StepDisplay = ["circle", "workbench.assistant-process.other.bare", "workbench.assistant-process.other.started", "workbench.assistant-process.other.completed"];
const REASONS = { "not-authorized": "workbench.assistant-process.not-authorized-nothing-done", declined: "workbench.assistant-process.declined-nothing-done", interrupted: "workbench.assistant-process.turn-stopped-did-not-run", unavailable: "workbench.assistant-process.switched-off-no-longer-available-nothing-done" };
const ERROR_REASONS: Record<string, string> = { "agent.approval_mirror_failed": "workbench.assistant-process.approval-mirror-failed" };
const FAILURES: Record<string, string> = { invalid: "workbench.assistant-process.input-did-not-match-capability-s-contract", forbidden: "workbench.assistant-process.not-permitted-do", not_found: "workbench.assistant-process.what-needed-gone", conflict: "workbench.assistant-process.changed-meantime-needs-reading-again", too_large: "workbench.assistant-process.too-large",
  rate_limited: "workbench.assistant-process.too-many-requests-rate-limited", cancelled: "workbench.assistant-process.cancelled", timeout: "workbench.assistant-process.timed-out", unavailable: "workbench.assistant-process.capability-not-available-now", upstream: "workbench.assistant-process.service-relies-did-not-answer-completely", internal: "workbench.assistant-process.failed-while-running" };
/** Refusals whose sort alone would not tell the person what to do: what the step says. */
const FAILURE_CODES: Record<string, string> = { [WEB_SEARCH_QUOTA_EXHAUSTED]: "workbench.connectors.error.search-free-quota" };

const display = (item: AssistantActivity) => VERBS[item.verb] ?? OTHER;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
function activityParts(item: AssistantActivity): [string, string] {
  const [, bare, started, completed] = display(item);
  const what = item.target ? (item.verb === "ask" ? globalThis.t.text("workbench.assistant-process.target-named", { target: item.target }) : " " + item.target) : "";
  if (item.verb === "child" && item.state === "failed") return [globalThis.t.text(item.error_code === "CANCELLED"
    ? "workbench.assistant-process.child.cancelled" : "workbench.assistant-process.child.failed") + what, ""];
  if (item.verb === "child" && item.state === "unknown") return [globalThis.t.text("workbench.assistant-process.child.unknown") + what, ""];
  if (item.state === "started") return [globalThis.t.text(started) + what, ""];
  if (item.state === "completed") {
    if (item.answered_by_parent && item.answer) return [globalThis.t.text("workbench.assistant-process.parent-answer", { answer: item.answer }) + what, ""];
    const answer = item.verb === "ask" && item.answer ? " · " + globalThis.t.text("workbench.assistant-process.answer-named", { answer: item.answer }) : "";
    return [globalThis.t.text(completed) + what + answer, ""];
  }
  const reason = item.state === "failed"
    ? REASONS[item.reason!] ?? ERROR_REASONS[item.error_code!] ?? "workbench.assistant-process.not-finished"
    : "workbench.assistant-process.result-unconfirmed";
  return [capital(globalThis.t.text(bare)) + what, " — " + globalThis.t.text(reason)];
}

export const memoryPlace = (spaces: readonly string[]) => globalThis.t.text(spaces.includes(MEMORY_EVERYWHERE) ? "workbench.settings-memory.where-everywhere" : spaces.includes(PERSONAL_SPACE_PROJECT_ID) ? "workbench.assistant-process.personal" : "workbench.assistant-process.project");
/** Why a step did not happen, in the person's words: from what was recorded with it, never from the owner's own message, which is for its developers. */
export function failureWords(item: AssistantActivity): string {
  const kind = item.failure?.kind, reason = REASONS[item.reason!];
  if (reason) return globalThis.t.text(reason);
  if (item.verb === "read" || item.verb === "file-read") {
    if (kind === "not_found") return globalThis.t.text("workbench.assistant-process.missing-source");
    if (kind === "forbidden") return globalThis.t.text("workbench.assistant-process.denied-source");
  }
  return globalThis.t.text(FAILURE_CODES[item.error_code!] ?? ERROR_REASONS[item.error_code!] ?? FAILURES[kind!] ?? "workbench.assistant-process.not-finished");
}

export const activityLine = (item: AssistantActivity) => activityParts(item).join("");
/** A step by name, whatever became of it. */
export const stepName = (item: AssistantActivity) => capital(globalThis.t.text(display(item)[1])) + (item.target ? " " + item.target : "");
export const stepIcon = (item: AssistantActivity) => display(item)[0];

const SURFACE_WAIT = {
  browser: { person: "workbench.assistant-process.wait-browser-person", pause: "workbench.assistant-process.wait-browser-pause", turn: "workbench.assistant-process.wait-browser-turn" },
  desktop: { person: "workbench.assistant-process.wait-desktop-person", pause: "workbench.assistant-process.wait-desktop-pause", turn: "workbench.assistant-process.wait-desktop-turn" },
} as const;
/** What a round needs that the person or another round has, and that it goes on by itself; empty when it waits for neither. */
export const surfaceWaitWords = (wait: Round["surface_wait"]): string => wait ? globalThis.t.text(SURFACE_WAIT[wait.surface][wait.for]) : "";

export const createRetries = (input: { root: HTMLElement; setText: typeof setText }) => {
  let timer = 0;
  const line = (status: HTMLElement) => {
    if (status.dataset.modelWait) {
      const elapsed = Math.max(0, Math.floor((Date.now() - Date.parse(status.dataset.modelWait)) / 1000));
      // D-41: a quiet, in-place clock only after 20 s without a reply.
      if (elapsed < 20 || !Number.isFinite(elapsed)) return "";
      return globalThis.t.text("workbench.assistant-process.waiting", { time: formatClock(elapsed) });
    }
    const left = Math.max(0, Math.ceil((Date.parse(status.dataset.retryUntil!) - Date.now()) / 1000));
    if (!left) return globalThis.t.text("workbench.assistant-process.retrying");
    const time = formatClock(left), reason = status.dataset.retryReason;
    return reason === "rate-limited" ? globalThis.t.text("workbench.assistant-process.rate-limited-retrying-time", { time }) : reason === "not-sent" ? globalThis.t.text("workbench.assistant-process.request-wasn-t-sent-retrying-time", { time }) : globalThis.t.text("workbench.assistant-process.model-service-unavailable-retrying-time", { time });
  };
  const tick = () => {
    const waiting = input.root.querySelectorAll<HTMLElement>("[data-retry-until], [data-model-wait]");
    waiting.forEach((status: HTMLElement) => {
      const text = line(status); input.setText(status, text);
      // The line is out of sight while it has nothing to say, and nothing redraws it when the 20 s are over.
      status.closest<HTMLElement>(".assistant-round-status")?.toggleAttribute("hidden", !text);
    });
    if (!waiting.length) { clearInterval(timer); timer = 0; }
  };
  return {
    /** Marks a round's status line as waiting (or not), and starts the count when it is the first. */
    mark: (status: HTMLElement, wait: Round["retry_wait"] | null, since?: string) => {
      if (wait) { status.dataset.retryUntil = wait.until; status.dataset.retryReason = wait.reason; }
      else { delete status.dataset.retryUntil; delete status.dataset.retryReason; }
      if (since && !wait) status.dataset.modelWait = since;
      else delete status.dataset.modelWait;
      if (!wait && !since) return;
      if (!timer) timer = window.setInterval(tick, 1000);
    },
    line,
    stop: () => { clearInterval(timer); timer = 0; },
  };
};
