import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { createBrowserHandback } from "./browser-handback.js";
import type { createConversation } from "./conversation.js";
import type { createLayout } from "./layout.js";
import { clip } from "./shared.js";
import type { createSideKit } from "./side-kit.js";
import type { ReadText, Session, Display } from "./types.js";

interface Options {
  handback: ReturnType<typeof createBrowserHandback>;
  kit: ReturnType<typeof createSideKit>;
  readText: ReadText;
  when: (iso: string) => string;
  conversation: ReturnType<typeof createConversation>;
  thread: HTMLElement;
  island: HTMLElement;
  getWork: () => AssistantWork | null;
  display: Display;
  session: Session;
  isLive: (state: string) => boolean;
  panel: HTMLElement;
  layout: ReturnType<typeof createLayout>;
  WAITING: Set<string>;
  workLabel: (work: AssistantWork) => string;
  ringState: (state: string) => string;
}

export function createStrip({
  handback, kit, readText, when, conversation, thread, island, getWork, display, session, isLive, panel, layout,
  WAITING, workLabel, ringState,
}: Options) {
  /* 概况: the work's state and what it is doing now, where it belongs, who carries it, and what can be done to it now. */
  const nowLine = (work: AssistantWork | null) => {
    if (!work) return readText("workbench.assistant-strip.starts-first-message-choose-who-does-where-lives");
    if (handback.browserHeld.has(work.work_id)) return readText("workbench.assistant-strip.have-browser-hand-back-side-panel-assistant-will");
    const rounds = session.view && session.view.work.work_id === work.work_id ? session.view.rounds : [];
    const last = rounds[rounds.length - 1];
    const reviews = session.view && session.view.work.work_id === work.work_id ? session.view.reviews : [];
    // The state above already says it waits on the person; this line says on what.
    if (reviews.length) return reviews[0].summary + (reviews.length > 1 ? " · +" + (reviews.length - 1) : "");
    const question = last?.awaiting_input.find(item => item.answerable !== false);
    if (question) return clip(question.prompt, 80);
    if (work.pending_control) return "";
    if (work.state === "running") { const live = last && [...last.activity].reverse().find((item) => item.state === "started"); return live ? kit.activityLine(live) : readText("workbench.assistant-strip.working"); }
    const ready = (session.view && session.view.cards ? session.view.cards : []).filter((card) => card.status === "ready" || card.status === "needs-input").length;
    if (ready) return ready + " " + readText("workbench.assistant-strip.actions-waiting");
    if (work.state === "paused") return readText("workbench.assistant-strip.paused-click-continue-go");
    if (work.state === "needs-check") return readText("workbench.assistant-strip.operation-s-outcome-unconfirmed-check-first");
    if (work.state === "unreadable") return readText("workbench.assistant-strip.state-unreadable");
    if ((work.state === "failed" || work.state === "stopped") && last && last.stop_reason && last.stop_reason_code !== "person") return last.stop_reason;
    if (work.state === "completed" && last && last.ended_at) return readText("workbench.assistant-strip.finished") + " " + when(last.ended_at);
    return "";
  };
  /** Scrolls the conversation to what waits on the person and marks it for a moment; a drawer steps aside first. */
  const jumpTo = (target: string | HTMLElement) => {
    const node = typeof target === "string" ? thread.querySelector<HTMLElement>(target) : target;
    if (!node) return;
    if (!layout.spacious() && display.drawerOpen) { display.drawerOpen = false; layout.paintLayout(); }
    const still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    conversation.scrollOwner()?.release(); thread.scrollTo({ top: node.getBoundingClientRect().top - thread.getBoundingClientRect().top + thread.scrollTop - 16, behavior: still ? "auto" : "smooth" });
    node.removeAttribute("data-flash"); void node.offsetWidth; node.setAttribute("data-flash", "");
    setTimeout(() => node.removeAttribute("data-flash"), 700);
    // The card's own decision first (允许执行, 回答, the action), not a copy button inside the code it shows.
    (node.querySelector<HTMLElement>('.assistant-card-actions button:not([disabled]), [data-ix-action]:not([disabled]), [data-ix-focus]')
      || node.querySelector<HTMLElement>("button:not([disabled]):not(.assistant-code-copy):not(.assistant-code-more), input, select, textarea"))?.focus({ preventScroll: true });
  };
  // Something in this work waits on the person; what to press is in the row above the input.
  const waitsOn = (work: AssistantWork | null) => Boolean(work && session.view && session.view.work.work_id === work.work_id && session.view.next_html && (WAITING.has(work.state) || session.view.has_waiting_step));
  const strip = island.querySelector<HTMLElement>("[data-assistant-strip]");
  /* Plain progress already belongs to the thread. Keep the compact top line
     for decisions and controls that the editor cannot offer. */
  function paintStrip() {
    if (!strip || !panel) return;
    const work = session.view && session.view.work.work_id === session.curId ? session.view.work : getWork();
    display.stepRow?.paint();
    const state = work ? work.state : "idle", next = waitsOn(work);
    const liveChildren = work && session.view && session.view.delegated ? session.view.delegated.filter((child) => isLive(child.state)).length : 0;
    strip.hidden = !work || panel.hidden || layout.sideOpen() || !(next || work.pending_control || state === "paused"
      || handback.browserHeld.has(work.work_id) || (liveChildren && !isLive(state)));
    const stateNode = strip.querySelector<HTMLElement>("[data-assistant-strip-state]")!, nowNode = strip.querySelector<HTMLElement>("[data-assistant-strip-now]")!;
    if (strip.hidden) {
      if (nowNode.textContent) { nowNode.textContent = ""; nowNode.removeAttribute("title"); }
      return;
    }
    strip.dataset.tone = WAITING.has(state) ? "waiting" : state === "running" ? "running" : "";
    stateNode.textContent = workLabel(work!); stateNode.dataset.state = state; stateNode.dataset.mwState = ringState(state);
    nowNode.textContent = nowLine(work); nowNode.title = nowNode.textContent;
  }

  return { paintStrip, waitsOn, jumpTo, nowLine };
}
