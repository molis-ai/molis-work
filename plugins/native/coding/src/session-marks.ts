import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { CodingSessionState } from "./projection.js";

const SESSION_WORD = {
  idle: "coding.state.idle",
  running: "coding.state.running",
  paused: "coding.state.paused",
  "waiting-answer": "coding.state.waiting-answer",
  "waiting-approval": "coding.state.waiting-approval",
  failed: "coding.state.failed",
  stopped: "coding.phase.stopped",
  cancelled: "coding.state.cancelled",
  "reconcile-required": "coding.session.reconcile",
  queued: "coding.state.queued",
  done: "coding.state.done",
} as const;
export const sessionLabel = (state: CodingSessionState) => t.text(SESSION_WORD[state]);

/**
 * How a session's state reads in the directory: its words (a message key) and its state ring (`data-mw-state`). One table for
 * the Host's first paint (ui.ts) and the page's live list (client.ts), so the row the page draws over the first paint is the
 * same row (specs/visual-ui-experience VUX-31, VUX-39).
 */
export const CODING_SESSION_MARKS: Record<CodingSessionState, { readonly label: string; readonly ring: string }> = {
  "idle": { label: SESSION_WORD.idle, ring: "idle" },
  "running": { label: SESSION_WORD.running, ring: "running" },
  "paused": { label: SESSION_WORD.paused, ring: "paused" },
  "waiting-answer": { label: SESSION_WORD["waiting-answer"], ring: "answer" },
  "waiting-approval": { label: SESSION_WORD["waiting-approval"], ring: "approval" },
  "failed": { label: SESSION_WORD.failed, ring: "failed" },
  "stopped": { label: SESSION_WORD.stopped, ring: "stopped" },
  "cancelled": { label: SESSION_WORD.cancelled, ring: "cancelled" },
  "reconcile-required": { label: SESSION_WORD["reconcile-required"], ring: "verify" },
  "queued": { label: SESSION_WORD.queued, ring: "idle" },
  "done": { label: SESSION_WORD.done, ring: "idle" },
};

/**
 * The states that ask something of the person: waiting on them, or failed. In the directory only these say so, in the short
 * word given here (a message key); every other state is its ring alone, so the session's name has the line (screen-polish
 * §6.1, POLISH-23). The state's full words stay the chip's title and what a screen reader hears.
 */
export const CODING_SESSION_ASKS: Readonly<Record<string, string>> = {
  "paused": "coding.session.short.paused",
  "waiting-answer": "coding.session.short.waiting",
  "waiting-approval": "coding.session.short.waiting",
  "failed": "coding.session.short.failed",
  "reconcile-required": "coding.session.short.reconcile",
};

export const sessionAsk = (state: CodingSessionState) => CODING_SESSION_ASKS[state] ? t.text(CODING_SESSION_ASKS[state]!) : "";
