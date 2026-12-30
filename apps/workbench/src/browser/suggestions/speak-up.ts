import { escapeHtml, icon, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { SpokenLine, SuggestionStage } from "./loader.js";

/** How long it stays by itself, and once the person has looked away from it. */
const STAYS_MS = 7000, LINGERS_MS = 2600;
/** Its height while it is only the mark that leaves the circle: what it unfolds from and folds back into. */
const SEED = 42;
const EASE = "cubic-bezier(.2,.8,.2,1)";

/**
 * A new suggestion comes out of the circle, says its one line above the input and goes back where it can be found again: once, without a sound,
 * and never while the person is in the middle of something. Several at once say the first and how many more.
 */
export function createSpeaker(speak: (lines: readonly SpokenLine[]) => Promise<readonly string[]>) {
  let waiting: { list: readonly SpokenLine[]; stage: SuggestionStage } | undefined, timer: ReturnType<typeof setInterval> | undefined, wasFree = false;
  let shown: { readonly node: HTMLElement; readonly stage: SuggestionStage; readonly life: AbortController } | undefined, leaves: ReturnType<typeof setTimeout> | undefined;

  const free = (stage: SuggestionStage) => !document.hidden && document.hasFocus() && stage.free() && !document.querySelector("dialog[open]");
  const rest = () => { clearInterval(timer); timer = undefined; wasFree = false; };
  /** Free now and a moment ago: a pause between two words is not the end of them. */
  const look = () => {
    if (!waiting) { rest(); return; }
    const now = free(waiting.stage), steady = now && wasFree;
    wasFree = now;
    if (!steady || shown) return;
    const { list, stage } = waiting;
    waiting = undefined; rest();
    void speak(list).then(ids => { const mine = list.filter(one => ids.includes(one.id)); if (mine.length && free(stage)) rise(mine, stage); });
  };
  const remove = () => { clearTimeout(leaves); shown?.life.abort(); shown?.node.remove(); shown = undefined; };
  /** From the circle's middle to where it stands. */
  const fromCircle = (node: HTMLElement, circle: HTMLElement) => {
    const from = circle.getBoundingClientRect(), to = node.getBoundingClientRect();
    return `translate(${from.left + from.width / 2 - to.left - SEED / 2}px,${from.top + from.height / 2 - to.bottom + SEED / 2}px) scale(.55)`;
  };
  const touch = (circle: HTMLElement) => circle.animate([{ scale: "1" }, { scale: "1.12" }, { scale: "1" }], { duration: 320, easing: EASE });
  const words = (node: HTMLElement) => node.querySelectorAll<HTMLElement>("[data-suggestion-words]");

  function rise(list: readonly SpokenLine[], stage: SuggestionStage): void {
    remove();
    const [first] = list, more = list.length - 1, node = document.createElement("div"), life = new AbortController(), { signal } = life;
    node.className = "suggestion-up"; node.setAttribute("role", "status");
    node.innerHTML = `<button type="button" class="suggestion-up-line" data-suggestion-see>${icon("sparkles")}<span data-suggestion-words><small>${t("workbench.suggestions.noticed")}</small>${escapeHtml(first!.words)}</span>${
      more ? `<small data-suggestion-words>${t("workbench.suggestions.more", { n: more })}</small>` : ""}</button><button type="button" class="suggestion-up-away" data-suggestion-words data-suggestion-away aria-label="${t("workbench.suggestions.away")}" title="${t("workbench.suggestions.away")}">${icon("x")}</button>`;
    stage.input.append(node);
    // What stands above the input keeps its place: the way back to where the person came from and, in a narrow window, the circles and the tools.
    const top = stage.input.getBoundingClientRect().top, over = [...stage.input.closest("[data-work-bar]")?.querySelectorAll<HTMLElement>("[data-return-bar]:not([inert]), .mw-bar-circles, .mw-bar-tools") ?? []]
      .map(one => one.getBoundingClientRect()).filter(one => one.height > 0 && one.bottom <= top + 1);
    if (over.length) node.style.setProperty("--suggestion-above", `${top - Math.min(...over.map(one => one.top))}px`);
    shown = { node, stage, life };
    if (isCraftStill()) node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
    else {
      const width = `${node.offsetWidth}px`;
      touch(stage.circle);
      node.animate([{ transform: fromCircle(node, stage.circle), width: `${SEED}px`, opacity: 0 }, { transform: "none", width: `${SEED}px`, opacity: 1, offset: .42, easing: EASE }, { transform: "none", width, opacity: 1 }], { duration: 620, easing: EASE });
      for (const part of words(node)) part.animate([{ opacity: 0 }, { opacity: 0, offset: .55 }, { opacity: 1 }], { duration: 720 });
    }
    const stay = (ms: number) => { clearTimeout(leaves); leaves = setTimeout(() => sink(), ms); }, held = () => clearTimeout(leaves);
    stay(STAYS_MS);
    node.addEventListener("pointerenter", held, { signal }); node.addEventListener("focusin", held, { signal });
    node.addEventListener("pointerleave", () => { if (!node.contains(document.activeElement)) stay(LINGERS_MS); }, { signal });
    node.addEventListener("focusout", event => { if (!node.contains(event.relatedTarget as Node | null)) stay(LINGERS_MS); }, { signal });
    node.addEventListener("click", event => {
      if ((event.target as Element).closest("[data-suggestion-see]")) sink(() => stage.show(first!.id));
      else if ((event.target as Element).closest("[data-suggestion-away]")) sink(() => stage.circle.focus({ preventScroll: true }));
    }, { signal });
    node.addEventListener("keydown", event => { if (event.key === "Escape" && !event.isComposing) { event.preventDefault(); event.stopPropagation(); sink(() => stage.circle.focus({ preventScroll: true })); } }, { signal });
    // The person begins to write, or opens something: it makes way at once.
    document.addEventListener("input", event => { if (event.target instanceof Node && stage.input.contains(event.target)) sink(); }, { signal, capture: true });
    document.addEventListener("click", event => { if (event.target instanceof Node && !node.contains(event.target)) queueMicrotask(() => { if (shown?.node === node && !stage.free()) sink(); }); }, { signal });
    window.addEventListener("resize", () => sink(), { signal });
  }

  function sink(then?: () => void): void {
    clearTimeout(leaves);
    if (!shown) { then?.(); return; }
    const { node, stage, life } = shown;
    if (life.signal.aborted) return;
    life.abort();
    const end = () => { node.remove(); if (shown?.node === node) shown = undefined; then?.(); };
    if (isCraftStill()) { end(); return; }
    for (const part of words(node)) part.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 110, fill: "forwards" });
    const width = `${node.offsetWidth}px`;
    node.animate([{ width, transform: "none", opacity: 1 }, { width: `${SEED}px`, transform: "none", opacity: 1, offset: .55, easing: "cubic-bezier(.5,0,.8,.4)" }, { width: `${SEED}px`, transform: fromCircle(node, stage.circle), opacity: 0 }], { duration: 460, easing: EASE, fill: "forwards" })
      .finished.then(() => { touch(stage.circle); end(); }, end);
  }

  return {
    say(list: readonly SpokenLine[], stage: SuggestionStage): void {
      if (!list.length) return;
      waiting = { list, stage };
      timer ??= setInterval(look, 700);
    },
    quiet(): void { waiting = undefined; rest(); if (shown) sink(); },
  };
}
