import type {
  ContextualCandidate,
  ContextualJudgeRequest,
  ContextualJudgeResponse,
  ContextualLayoutPlan,
  SurfaceFocus,
  SurfaceLanding,
} from "@molis-ai/molis-work-contracts/services/contextual";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/browser";
import {
  newRequestId,
  visible,
  type ActiveFocus,
  type Chosen,
  type ContextApi,
  type ContextHost,
  type ShowError,
  type Source,
} from "./api.js";
import type { ToPane } from "./pane.js";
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
  let aside = false, covered = false, summoned = "", recorded = "", announced = "";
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

  /** The creation panel stands where the bar was. The plan stays, and later answers wait with it. */
  function stepAside() {
    aside = true;
    clearTimeout(timer);
    toolbar.hide();
    if (frame) tell(frame, { type: "workbench-context-view", op: "idle" });
  }
  /** `again`: the panel was put away and the same words are in hand. Once something was made from them the bar is done here. */
  function stepBack(again: boolean) {
    aside = false;
    if (again) push();
    else idle();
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
    if (!view || !current || aside) return;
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
    idle, render, judgeFailed, summon, stepAside, stepBack,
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

export interface LandingTarget { element: Element; value: SurfaceLanding }

/** The left editor owns the preview. Only its confirmation can spend the frozen choice. */
export function createLanding(api: ContextApi, error: ShowError) {
  let target: LandingTarget | null = null;
  let hinted: readonly string[] = [];

  function available() {
    return target && visible(target.element) && !target.element.closest("[data-side-panel]") ? target : null;
  }

  document.addEventListener("molis:surface-landing", event => {
    const element = event.target instanceof Element ? event.target : null;
    if (element?.closest("[data-side-panel]")) return;
    const detail = (event as CustomEvent<SurfaceLanding | null>).detail;
    if (detail?.object && element) {
      const { screen, ...value } = detail;
      const pane_id = element.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane || value.pane_id || "main";
      target = { element, value: { ...value, pane_id } };
    } else if (target?.element === element) target = null;
  });

  function hint(keys: readonly string[], plan: ContextualLayoutPlan | null) {
    const now = plan ? keys.filter(key => plan.candidates.some(item => item.key === key && item.origin === "attach")) : [];
    if (now.some(key => !hinted.includes(key))) available()?.element.dispatchEvent(new CustomEvent("molis:surface-landing-flash"));
    hinted = now;
  }

  /** `let_go`: where a drag ended, in place of the place reported from the left. */
  async function choose(focus: SurfaceFocus, candidate: ContextualCandidate, let_go?: LandingTarget) {
    const at = let_go ?? available();
    if (!at) { error(new Error(globalThis.t.text("workbench.context-landing.there-no-place-left-put"))); return; }
    const gone = () => error(new Error(globalThis.t.text("workbench.context-landing.what-open-left-has-changed-choose-where-put")));
    const landing = at.value, key = candidate.key;
    const choice = { pane_id: "main", focus, landing, key };
    try {
      const offer = await api.prepare({ ...choice, request_id: newRequestId() });
      if (let_go ? !visible(let_go.element) : available() !== at) { gone(); return; }
      const request_id = newRequestId();
      let run: Promise<unknown> | undefined;
      const event = new CustomEvent<Chosen>("molis:assistant-context-action-chosen", { cancelable: true, detail: {
        plugin_id: landing.plugin_id, context_id: focus.context_id, key, offer_id: candidate.offer_id,
        apply: candidate.apply, intent: candidate.intent, title: candidate.title, object: landing.object,
        landing, _surface: at.element, prepare: async () => offer,
        // Share an in-flight or successful confirmation, but let the person retry after failure.
        run: control => run ??= api.attach({ ...choice, request_id }, control).catch(error => {
          run = undefined;
          throw error;
        }),
      } });
      window.dispatchEvent(event);
      const taken = event.detail.handled ? await event.detail.handled : event.defaultPrevented;
      if (!taken) gone();
    } catch (reason) { error(reason); }
  }

  return {
    hint, choose,
    /** The open object on the left as a place to put something else: never the object it came from. */
    placeFor(focus: SurfaceFocus): LandingTarget | null {
      const at = available(), object = at?.value.object;
      return at && (object!.kind !== focus.object.kind || object!.id !== focus.object.id) ? { element: at.element, value: { ...at.value, aimed: true } } : null;
    },
    forFocus(focus: SurfaceFocus) {
      const at = focus.place && focus.place !== "main" && available();
      return at ? { landing: at.value } : {};
    },
  };
}

export type Landing = ReturnType<typeof createLanding>;

/** Read the current pins, previous row and landing at request time, including the later judgment. */
export function createCandidates(api: ContextApi, bar: Bar, landing: Landing) {
  let recent: string[] = [];
  const dismissed = new Map<string, Set<string>>();

  function request({ source, focus }: ActiveFocus): ContextualJudgeRequest {
    const previous = bar.plan;
    return { pane_id: source.pane, focus, recent: [...recent], pinned: bar.pinned(),
      ...(previous ? { previous: { context_id: previous.context_id, primary: [...previous.primary] } } : {}),
      dismissed: [...(dismissed.get(focus.context_id) ?? [])], ...landing.forFocus(focus) };
  }

  function dismiss({ source, focus }: ActiveFocus) {
    if (!bar.plan?.primary.length) return;
    const keys = dismissed.get(focus.context_id) ?? new Set<string>();
    for (const key of bar.plan.primary) {
      keys.add(key);
      void api.signal(source.pane, focus, key, "ignored");
    }
    dismissed.set(focus.context_id, keys);
    if (dismissed.size > 50) dismissed.delete(dismissed.keys().next().value!);
  }

  return {
    rules: (current: ActiveFocus, signal: AbortSignal) => api.candidates(request(current), signal),
    judge: (current: ActiveFocus, signal: AbortSignal) => api.judge(request(current), signal),
    remember(key: string) { recent = [key, ...recent.filter(item => item !== key)].slice(0, 3); },
    dismiss,
  };
}

export type Candidates = ReturnType<typeof createCandidates>;

/** One lifetime covers the independent rules and judgment requests for this focus. */
export function rank(candidates: Candidates, current: ActiveFocus, bar: Bar, error: ShowError) {
  const controller = new AbortController(), { signal } = controller;
  const writing = current.focus.activity === "editing";
  let rulesTimer: ReturnType<typeof setTimeout> | undefined;
  let judgment: "pending" | "failed" | "done" = "pending";
  const matches = (out: ContextualJudgeResponse) => !signal.aborted && out.plan.context_id === current.focus.context_id;

  function rules() {
    rulesTimer = undefined;
    if (signal.aborted) return;
    void candidates.rules(current, signal).then(out => {
      if (matches(out) && judgment !== "done") bar.render(out, current, judgment === "failed" ? "failed" : "candidates");
    }).catch(reason => { if (!signal.aborted && judgment !== "done") error(reason); });
  }

  async function judge() {
    if (signal.aborted) return;
    try {
      const out = await candidates.judge(current, signal);
      if (!matches(out)) return;
      judgment = "done";
      bar.render(out, current, "judged");
    } catch (reason) {
      if (signal.aborted || isAbortError(reason)) return;
      judgment = "failed";
      bar.judgeFailed(current);
    }
  }

  // A DOM reader has already waited 120 ms. Editors that report directly start here.
  if (writing) rulesTimer = setTimeout(rules, 400);
  else rules();
  const timer = setTimeout(judge, writing ? 900 : SELECTION_PAUSE_MS);
  return {
    cancel() {
      clearTimeout(timer);
      clearTimeout(rulesTimer);
      controller.abort();
    },
    flush() {
      if (rulesTimer === undefined) return;
      clearTimeout(rulesTimer);
      rules();
    },
  };
}

/** The top document assigns the pane and place. A plugin's own place or side tab is never authoritative. */
function located(focus: SurfaceFocus, element: Element | null): SurfaceFocus {
  const cell = element?.closest<HTMLElement>("[data-side-panel] [data-side-body]");
  return { ...focus, place: cell ? "side" : element?.closest("[data-assistant-island]") ? "assistant" : "main",
    side_tab: cell?.dataset.sideBody };
}

export function createBus(api: ContextApi, bar: Bar, landing: Landing, error: ShowError) {
  const candidates = createCandidates(api, bar, landing);
  let current: ActiveFocus | null = null;
  let pending: ReturnType<typeof rank> | undefined;
  let watching: ReturnType<typeof setInterval> | undefined;
  let clearWhenLeft = false;

  function cancel() {
    pending?.cancel();
    pending = undefined;
  }

  /* Writing in a page, the frame around it recedes until the pointer or the focus comes to a part of it
     (docs/design/whole-product, `.quiet`). It starts with the first words written in a page and lasts while that page keeps the
     focus, pauses included; the focus going anywhere else, another pane's page too, ends it. */
  let writingIn: Element | null = null;
  const endWriting = () => {
    if (!writingIn) return;
    writingIn = null;
    document.body.removeAttribute("data-writing");
  };
  const quiet = () => {
    const at = document.activeElement;
    const page = at?.tagName === "IFRAME" && at.closest("[data-plugin-stage]") ? at : null;
    const editing = current?.focus.activity === "editing" && current.focus.place === "main";
    const from = current?.source.element;
    if (!page || page !== writingIn || !editing || !from?.contains(page)) {
      endWriting();
    }
    if (page && !writingIn && editing && from?.contains(page)) {
      writingIn = page;
      document.body.setAttribute("data-writing", "");
    }
  };
  document.addEventListener("focusin", quiet);
  // Leaving for something that takes no focus (a blank part of the frame) moves the focus to the page's body: no focusin says so.
  document.addEventListener("focusout", () => setTimeout(quiet));
  window.addEventListener("blur", () => {
    // Entering a same-page iframe fires `blur` on the top window while `document.hasFocus()` remains true; leaving the window drops it.
    if (typeof document.hasFocus === "function" && document.hasFocus()) quiet();
    else endWriting();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) endWriting();
  });

  function clear() {
    const leaving = current;
    current = null;
    clearWhenLeft = false;
    clearInterval(watching);
    watching = undefined;
    cancel();
    if (leaving) void api.cancel(leaving.source.pane);
    bar.idle();
    quiet();
  }

  function report(source: Source, detail: SurfaceFocus | null) {
    const before = current;
    const samePane = before?.source.pane === source.pane;
    if (!detail) {
      // A late clear from a different surface cannot release this one's selection.
      if (!samePane || (before.source.element && source.element && before.source.element !== source.element)) return;
      if (bar.interacting()) clearWhenLeft = true;
      else clear();
      return;
    }
    if (!detail.context_id || !detail.object || !Array.isArray(detail.targets)) return;
    clearWhenLeft = false;
    const focus = located(detail, source.element);
    if (samePane && before.focus.context_id === focus.context_id && before.source.element === source.element) {
      before.focus = focus;
      bar.reanchor();
      quiet();
      return;
    }

    cancel();
    const active = { source, focus, at: Date.now() };
    current = active;
    if (!source.element) {
      clearInterval(watching);
      watching = undefined;
    } else {
      watching ??= setInterval(() => { if (current?.source.element && !visible(current.source.element)) clear(); }, 800);
    }

    // Leave the existing row steady during consecutive keystrokes on the same object.
    const writing = focus.activity === "editing" && before?.focus.activity === "editing" && before.focus.object.id === focus.object.id;
    if (!writing && bar.plan && (bar.plan.context_id !== focus.context_id || before?.source.element !== source.element)) bar.idle();
    pending = rank(candidates, active, bar, error);
    quiet();
  }

  function dismiss() {
    if (current) candidates.dismiss(current);
    cancel();
    bar.idle();
  }

  document.addEventListener("molis:surface-focus", event => {
    const element = event.target instanceof Element ? event.target : null;
    const detail = (event as CustomEvent<SurfaceFocus | null>).detail;
    const pane = element?.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane || "main";
    report({ pane, element, frame: null }, detail && typeof detail === "object" ? detail : null);
  });
  document.addEventListener("molis-work:place-changed", clear);
  window.addEventListener("pagehide", clear);
  return {
    report, dismiss,
    current: () => current,
    /** What was in hand has been put somewhere: an answer still on its way does not bring the bar back. */
    rest() { cancel(); bar.stepBack(false); },
    leave() { if (clearWhenLeft && !bar.interacting()) clear(); },
    flush() { pending?.flush(); },
    remember: candidates.remember,
  };
}

export type Bus = ReturnType<typeof createBus>;
