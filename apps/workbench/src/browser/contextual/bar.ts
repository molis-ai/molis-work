import type { ContextualJudgeResponse, ContextualLayoutPlan } from "@molis-ai/molis-work-contracts/services/contextual";
import type { ToPane } from "./pane.js";
import type { ActiveFocus, ContextHost } from "./types.js";
import { anchorFor, coarse, failedBasis, viewOf, type Hold, type MakeToolbar, type RankStage, type ToolbarView } from "./view.js";

const COVERS = "[data-assistant-panel], [data-side-panel]";
export const SELECTION_PAUSE_MS = 350;

interface BarActions {
  current(): ActiveFocus | null;
  choose(key: string): void;
  assistant(): void;
  dismiss(): void;
  leave(): void;
  hint(keys: readonly string[], plan: ContextualLayoutPlan | null): void;
}

export function tell(frame: HTMLIFrameElement, message: ToPane) {
  frame.contentWindow?.postMessage(message, location.origin);
}

/** Owns the last published plan for Assistant starters even after Esc puts the toolbar away. */
export function createBar(host: ContextHost, makeToolbar: MakeToolbar, actions: BarActions) {
  let plan: ContextualLayoutPlan | null = null, published: ContextualLayoutPlan | null = null;
  let view: ToolbarView | null = null, frame: HTMLIFrameElement | null = null;
  let paneHold: Hold = { interacting: false, pinned: [] };
  let covered = false, summoned = "", recorded = "", announced = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const toolbar = makeToolbar({
    translate: host.translate, inset: { top: 54, bottom: 100 }, width: () => host.width ? host.width() : innerWidth,
    choose: actions.choose, assistant: actions.assistant, dismiss: actions.dismiss,
    hold: () => { actions.leave(); actions.hint(toolbar.pointed(), plan); }, settled: actions.leave,
  });

  function idle() {
    clearTimeout(timer);
    const previous = frame;
    plan = view = frame = null;
    summoned = "";
    paneHold = { interacting: false, pinned: [] };
    toolbar.hide();
    if (previous) tell(previous, { type: "workbench-context-view", op: "idle" });
  }

  function record() {
    const records = host.records;
    if (!records || !plan) return;
    const key = plan.context_id + "\n" + plan.primary.join("\n");
    if (key === recorded) return;
    recorded = key;
    records.record({
      fact: "ui.candidates", stage: "presented", work: { work_ref: "ui:context:" + plan.context_id.slice(0, 200) },
      subjects: plan.primary.slice(0, 16).map(item => records.subject("context_action", item)),
      detail: { list: "context", count: plan.primary.length },
    });
  }

  function push(summon?: boolean) {
    const current = actions.current();
    if (!view || !current) return;
    frame = current.source.frame;
    if (frame) {
      tell(frame, { type: "workbench-context-view", op: "render", view, summon });
      record();
      return;
    }
    const anchor = anchorFor(() => actions.current()?.focus ?? null);
    // On a phone, a covering panel hides the passage. Restore the toolbar when the panel closes.
    const at = anchor.rect(), hit = at && document.elementFromPoint((at.left + at.right) / 2, (at.top + at.bottom) / 2);
    const cover = hit?.closest(COVERS);
    covered = Boolean(cover && !cover.contains(current.source.element));
    if (covered) { toolbar.hide(); return; }
    toolbar.show({ ...view, touch: coarse(), anchor });
    record();
  }

  function render(out: ContextualJudgeResponse, current: ActiveFocus, stage: RankStage) {
    if (!out.plan.candidates.some(item => item.available)) { idle(); return; }
    plan = published = out.plan;
    view = viewOf(out, stage, current.focus.plugin_id, globalThis.t.text);
    const titles = view.actions.map(action => action.label).filter(Boolean);
    const words = titles.length ? globalThis.t.text("workbench.context-bar.can", { actions: globalThis.listArg(titles) }) : "";
    if (stage === "judged" && words && words !== announced) {
      announced = words;
      window.molisAnnounce?.(words);
    }
    clearTimeout(timer);
    if (current.focus.activity === "editing" && summoned !== plan.context_id) return;
    // The visibility delay overlaps the judgment delay. It never restarts on a response.
    const wait = Math.max(0, SELECTION_PAUSE_MS - (Date.now() - current.at));
    if (wait) timer = setTimeout(() => { if (actions.current() === current) push(); }, wait);
    else push();
  }

  function judgeFailed(current: ActiveFocus) {
    if (!view || view.context_id !== current.focus.context_id) return;
    view.basis = failedBasis(globalThis.t.text);
    if (current.focus.activity !== "editing" || summoned === view.context_id) push();
  }

  function summon(fromPane = false) {
    if (!view || actions.current()?.focus.activity !== "editing" || (!fromPane && !toolbar.hidden())) return false;
    summoned = view.context_id;
    push(true);
    if (!fromPane) toolbar.focus();
    return true;
  }

  document.addEventListener("keydown", event => {
    if ((event.metaKey || event.ctrlKey) && event.key === "." && summon()) event.preventDefault();
  });
  const uncover = new MutationObserver(() => { if (view && !frame && (covered || !toolbar.hidden())) push(); });
  document.querySelectorAll(COVERS).forEach(node => uncover.observe(node, { attributes: true, attributeFilter: ["hidden"] }));

  return {
    get plan() { return plan; },
    get published() { return published; },
    idle, render, judgeFailed, summon,
    pinned: () => frame ? paneHold.pinned : toolbar.pinned(),
    interacting: () => frame ? paneHold.interacting : toolbar.busy(),
    reanchor() { if (!frame) toolbar.place(); },
    hold(state: Hold, pointed: string[]) {
      paneHold = state;
      actions.leave();
      actions.hint(pointed, plan);
    },
  };
}

export type Bar = ReturnType<typeof createBar>;
