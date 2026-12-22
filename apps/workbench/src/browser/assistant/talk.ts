import { motionCurve, motionDuration } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { createStarters } from "./catalog.js";
import { problemAction } from "./render.js";
import { el } from "./stage.js";
import type { Display, Problem, ReadText, Session } from "./types.js";

interface Options {
  island: HTMLElement; panel: HTMLElement; workspace: HTMLElement; session: Session; display: Display; signal: AbortSignal;
  starters: Pick<ReturnType<typeof createStarters>, "startersFor" | "useStarter">; input: HTMLTextAreaElement;
  say: ReadText; glyph(name: string): HTMLElement; restore(): void; paintSide(): void;
}

/** The plane of the approved specimen, folded from the skin's own accent. */
const PLANE = `<svg viewBox="0 0 240 96" aria-hidden="true"><path class="talk-trail" d="M4 67C30 80 70 80 77 62C83 45 53 51 64 70C74 88 104 79 120 57"/>
<path data-fold="light" d="M86 37 167 10 111 48Z"/><path data-fold="deep" d="M111 48 167 10 114 71Z"/><path data-fold="light" d="M114 71 123 52 167 10Z"/><path d="M119 51 167 10 145 67Z"/>
<path d="M179 39c.9 7.8 2.1 9 9.5 10-7.4.9-8.6 2.1-9.5 10-.9-7.9-2.1-9.1-9.5-10 7.4-1 8.6-2.2 9.5-10Z"/><path data-fold="light" d="M94 10c.6 5.8 1.6 6.6 7 7.4-5.4.8-6.4 1.7-7 7.4-.7-5.7-1.6-6.6-7-7.4 5.4-.8 6.3-1.6 7-7.4Z"/></svg>`;

function greeting(say: ReadText) {
  const hour = new Date().getHours();
  const words = hour < 5 ? say("workbench.chooser.working-late") : hour < 11 ? say("workbench.chooser.good-morning") : hour < 13 ? say("workbench.chooser.good-midday")
    : hour < 18 ? say("workbench.chooser.good-afternoon") : say("workbench.chooser.good-evening");
  // The account names the person in the shell. An address stands in until they give a name, and is no way to greet anyone.
  const name = document.querySelector<HTMLElement>('[data-personal-name][translate="no"]')?.textContent?.trim();
  return name && !name.includes("@") ? say("workbench.assistant-talk.greeting", { greeting: words, name }) : words;
}

/**
 * The maximized conversation: the input stands in the reading column, in the middle while nothing has been said and at the
 * foot from the first accepted message on. It is the floating sheet's own editor; only its place changes here.
 */
export function createTalk({ island, panel, workspace, session, display, signal, starters, input, say, glyph, restore, paintSide }: Options) {
  const slot = island.closest<HTMLElement>("[data-work-line-slot]") ?? island;
  const bar = island.closest<HTMLElement>(".workbench-bar"), main = panel.querySelector<HTMLElement>(".assistant-main")!, thread = panel.querySelector<HTMLElement>("[data-assistant-thread]")!;
  const hello = el("div", "talk-hello"), title = el("h2", "talk-greeting"), offers = el("div", "talk-offers"), unsent = el("div", "talk-unsent");
  hello.innerHTML = PLANE; hello.append(title);
  offers.setAttribute("role", "group"); offers.setAttribute("aria-label", say("workbench.assistant-tabs.start-page"));
  let on = false, start = false, shownOffers = "", shownProblem = "", moving: Animation[] = [], changing = false;

  /** Nothing has been said here yet. A work whose first message never started counts: its text is still in the input. */
  const starting = () => {
    if (!on || session.curEvent || display.discussionMode || island.dataset.receiver === "page") return false;
    if (!session.curId) return true;
    if (session.justSent?.work === session.curId) return false;
    const view = session.view?.work.work_id === session.curId ? session.view : null;
    // What another conversation handed on is there to be read before anything is said.
    if (view) return view.work.state === "idle" && !view.rounds.length && !view.cards.length && !view.handoff?.length && !view.handoff_checks?.length;
    // Not read yet: stay where this one was entered from.
    return start && session.works.find(work => work.work_id === session.curId)?.state === "idle";
  };
  const sides = [...bar?.querySelectorAll<HTMLElement>(".mw-bar-circles, .mw-bar-tools, :scope > .bar-start, :scope > .bar-end") ?? []];
  /** The words fade out only on a side that has more of them. */
  const fade = () => {
    if (!on) return;
    const above = thread.scrollTop > 1, below = thread.scrollHeight - thread.clientHeight - thread.scrollTop > 1, more = above && below ? "both" : above ? "start" : below ? "end" : "";
    if ((thread.dataset.more ?? "") === more) return;
    if (more) thread.dataset.more = more; else delete thread.dataset.more;
  };
  const fit = () => {
    fade();
    if (!on || changing || moving.length) return;
    // What must be settled before a send stands over the input, outside it.
    const before = island.previousElementSibling, rise = before instanceof HTMLElement && before.matches(".mw-composer-requirement") ? before.offsetHeight + 9 : 0;
    workspace.style.setProperty("--talk-h", `${island.offsetHeight}px`);
    workspace.style.setProperty("--talk-rise", `${rise}px`);
    workspace.style.setProperty("--talk-note", `${unsent.offsetHeight ? unsent.offsetHeight + 8 : 0}px`);
    // Too little height for a tall draft and the greeting: the draft keeps its place.
    hello.toggleAttribute("data-tight", start && hello.getBoundingClientRect().top < panel.getBoundingClientRect().top);
    // The bar's own keys step back where the input needs their place. They return with the space or the floating sheet.
    const box = slot.getBoundingClientRect();
    for (const side of sides) side.toggleAttribute("data-talk-crowded", !start && [...side.querySelectorAll("button, a")].some(key => {
      const at = key.getBoundingClientRect();
      return at.width > 0 && at.right + 8 > box.left && at.left - 8 < box.right && at.bottom > box.top && at.top < box.bottom;
    }));
  };
  const column = () => main.getBoundingClientRect().left + parseFloat(getComputedStyle(main).paddingLeft);
  /** Runs a change of place, then carries the input and the words from where they were seen. The layout itself is already final. */
  const move = (change: () => void) => {
    if (changing) return change();
    const seen = slot.getBoundingClientRect(), words = on ? column() : null;
    for (const animation of moving) animation.cancel();
    moving = []; changing = true;
    try { change(); } finally { changing = false; }
    fit();
    if (!on || !slot.animate || document.documentElement.hasAttribute("data-craft-still") || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const next = slot.getBoundingClientRect(), timing = { duration: motionDuration(), easing: motionCurve() };
    if (Math.abs(seen.left - next.left) < 1 && Math.abs(seen.width - next.width) < 1 && Math.abs(seen.bottom - next.bottom) < 1) return;
    // A transform would take the fixed panel inside with it, so the input moves by its own offsets.
    const vertical = start ? [{ top: `${seen.top}px` }, { top: `${next.top}px` }]
      : [{ bottom: `${innerHeight - seen.bottom}px` }, { bottom: `${innerHeight - next.bottom}px` }];
    moving.push(slot.animate([{ left: `${seen.left}px`, width: `${seen.width}px`, ...vertical[0] }, { left: `${next.left}px`, width: `${next.width}px`, ...vertical[1] }], timing));
    const shift = words === null ? 0 : words - column();
    if (Math.abs(shift) >= 1) moving.push(main.animate([{ translate: `${shift}px` }, { translate: "0px" }], timing));
    const mine = moving;
    void Promise.allSettled(mine.map(animation => animation.finished)).then(() => { if (moving === mine) { moving = []; fit(); } });
  };
  const paintOffers = () => {
    const rows = start && !shownProblem && !input.value ? starters.startersFor().slice(0, 3) : [];
    const signature = JSON.stringify(rows);
    offers.hidden = !rows.length;
    if (signature === shownOffers) return;
    shownOffers = signature;
    offers.replaceChildren(...rows.map(row => {
      const button = el("button", "mw-btn mw-btn--ghost mw-btn--sm"); button.type = "button";
      button.append(glyph("sparkles"), el("span", "", row.label));
      if (row.hint) button.title = row.hint;
      button.onclick = () => { if (starters.useStarter(row)) input.focus(); };
      return button;
    }));
  };
  const paint = (entering = false) => {
    if (!on) return;
    const next = starting();
    if (next !== start || entering) move(() => {
      start = next; document.body.toggleAttribute("data-assistant-start", start); hello.hidden = !start;
      paintSide(); // The column of another conversation opens or closes in the same move.
    });
    if (start) { const words = greeting(say); if (title.textContent !== words) title.textContent = words; }
    paintOffers();
  };
  /** The reason beside the unsent text. True when it is shown here, so the thread need not repeat it. */
  const problem = (next: Problem | null) => {
    const here = on && next && (next.unsent || starting()) ? next : null;
    // A conversation's own problem is a new object at every read. Redraw only for another reason, so what is open or focused stays.
    const { callId } = (here ?? {}) as { callId?: string }, signature = here ? JSON.stringify([here.message, here.recovery, here.action, callId]) : "";
    if (signature !== shownProblem) {
      shownProblem = signature;
      unsent.hidden = !here; unsent.replaceChildren();
      if (here) {
        const key = el("button", "talk-unsent__key"), words = el("p", ""), label = say("workbench.assistant-talk.show-diagnostics");
        molisWorkRequest.show(words, here, say("common.request-client.can-t-do-that-right-now-try-again"));
        key.type = "button"; key.title = label; key.setAttribute("aria-label", label); key.setAttribute("aria-expanded", "false"); key.append(glyph("circle-alert"));
        key.disabled = !words.querySelector("[data-molis-call-id]");
        key.onclick = () => { key.setAttribute("aria-expanded", String(unsent.toggleAttribute("data-diagnostics"))); fit(); };
        words.addEventListener("click", event => { if ((event.target as Element).closest("a[href]") && !event.metaKey && !event.ctrlKey) restore(); });
        unsent.removeAttribute("data-diagnostics"); unsent.append(key, words); problemAction(unsent, here);
      }
      paintOffers(); fit();
    }
    return Boolean(here);
  };
  const watcher = new ResizeObserver(fit), rows = new MutationObserver(fit);
  const sending = new MutationObserver(() => panel.toggleAttribute("data-posting", thread.hasAttribute("data-posting")));
  const set = (next: boolean) => {
    if (next === on) return;
    on = next;
    if (on) {
      unsent.hidden = !shownProblem; unsent.setAttribute("role", "alert");
      island.append(hello, offers, unsent); for (const node of [island, unsent]) watcher.observe(node);
      watcher.observe(main, { box: "border-box" }); // A column beside it moves the words without changing how wide they are.
      rows.observe(island.parentElement!, { childList: true });
      // The bar settles which of its tools show after the window has its new size.
      for (const side of sides) { watcher.observe(side); rows.observe(side, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"] }); }
      sending.observe(thread, { attributes: true, attributeFilter: ["data-posting"] });
      panel.toggleAttribute("data-posting", thread.hasAttribute("data-posting")); thread.dataset.overflowFade = "block";
      paint(true); fit();
    } else {
      for (const animation of moving) animation.cancel();
      moving = []; start = false; shownProblem = ""; watcher.disconnect(); rows.disconnect(); sending.disconnect();
      panel.removeAttribute("data-posting"); delete thread.dataset.overflowFade; delete thread.dataset.more;
      for (const node of [hello, offers, unsent]) node.remove();
      document.body.removeAttribute("data-assistant-start");
      for (const side of sides) side.removeAttribute("data-talk-crowded");
      for (const name of ["--talk-h", "--talk-rise", "--talk-note"]) workspace.style.removeProperty(name);
    }
  };
  thread.addEventListener("scroll", fade, { passive: true, signal });
  input.addEventListener("input", () => { if (start) paintOffers(); }, { signal });
  window.addEventListener("resize", fit, { passive: true, signal });
  signal.addEventListener("abort", () => { watcher.disconnect(); rows.disconnect(); sending.disconnect(); document.body.removeAttribute("data-assistant-attention"); }, { once: true });
  return { set, paint: () => paint(), move, problem, fit, get start() { return start; } };
}
