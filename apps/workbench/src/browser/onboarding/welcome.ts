import type { ArrivalMotion } from "../arrival/chooser.js";
import { esc, miniWorkbench, pick, picks, primary, say, spoken, type Step } from "./parts.js";

export type Intro = "opening" | "language" | "appearance" | "meet" | null;
const introKey = "molis-work:onboarding-intro";
const stored = (store: () => Storage) => { try { return store().getItem(introKey); } catch { return null; } };

/** The opening ends the arrival; the two questions after it are the round's first steps and need nothing from the Host. */
export function createWelcome(app: HTMLElement, arrival: ArrivalMotion, firstRun: boolean, meet: { open(ends: { back(): void; done(): void }, atEnd: boolean): void }) {
  let intro: Intro = null, met = false, typing: ReturnType<ArrivalMotion["typeWordmark"]> = null;
  if (firstRun && stored(() => localStorage) !== "done") {
    const left = stored(() => sessionStorage);
    intro = left === "appearance" || left === "language" || left === "meet" ? left : "opening";
  }
  const go = (next: Intro) => {
    intro = next;
    try {
      if (next) sessionStorage.setItem(introKey, next);
      else { sessionStorage.removeItem(introKey); localStorage.setItem(introKey, "done"); }
    } catch { /* Private windows keep no place; the questions are only asked again. */ }
  };
  const ready = () => app.querySelector(".opening")?.classList.add("is-done", "is-ready");

  const opening = (): Step => ({ id: null, view: "opening", left: "",
    whole: `<div class="stage-single"><div class="stage-sheet opening" data-ob-view="opening"><div class="opening-glow" aria-hidden="true"></div><div class="opening-copy"><div class="opening-caption">${
      document.getElementById("cx-caption")?.innerHTML ?? ""}</div><h1 class="ob-greeting-wordmark" id="ob-title" tabindex="-1">${document.getElementById("cx-wordmark")?.innerHTML ?? ""}</h1></div></div></div>`,
    actions: primary(say("workbench.arrange.start"), "intro-next") });

  function language(): Step {
    const current = document.documentElement.dataset.uiLanguageTag, next = encodeURIComponent(location.pathname + location.search);
    const rows = globalThis.molisWorkLanguageCatalog?.().languages ?? [];
    // Links, so the choice also works where the page's own switch cannot load the words.
    const options = rows.map(row => `<a class="mw-choice ob-pick" data-slot="choice" data-ui-language="${row.tag}" href="/locale?lang=${row.tag}&next=${next}" lang="${row.html_lang}" hreflang="${row.html_lang}"${
      current === row.tag ? ' aria-current="true"' : ""}><span class="mw-choice__label">${esc(row.name)}</span><span class="mw-choice__check" aria-hidden="true"><svg><use href="#icon-check"></use></svg></span></a>`);
    return { id: "language", view: "language", deco: true,
      left: spoken(esc(say("workbench.arrange.language.ask")).replace("\n", "<br>"), say("workbench.arrange.language.sub"), picks(say("workbench.arrange.step.language"), options)),
      right: `<div class="ob-greeting"><strong>${esc(say("workbench.context-onboarding.greeting"))}</strong><span>Molis Work</span></div>`,
      actions: primary(say("workbench.arrange.language.go"), "intro-next") };
  }

  function appearance(): Step {
    const chosen = globalThis.molisWorkPreferences?.theme() ?? document.documentElement.dataset.theme;
    const option = (value: string, icon: string, label: string) => pick({ label, icon, on: chosen === value, attrs: { "data-theme-option": value } });
    return { id: "appearance", view: "appearance", deco: true, back: true,
      left: spoken(esc(say("workbench.arrange.look.ask")), say("workbench.arrange.look.sub"), picks(say("workbench.arrange.step.appearance"), [
        option("light", "sun", say("workbench.context-onboarding.light")), option("dark", "moon", say("workbench.context-onboarding.dark")), option("system", "system", say("workbench.context-onboarding.follow-system"))])),
      right: miniWorkbench(), actions: primary(say("workbench.arrange.look.go"), "intro-next") };
  }

  /** The first meeting is a layer of its own over the whole page (`browser/meet/entry.ts`); beneath it there is nothing to see. */
  const meeting = (): Step => ({ id: "meet", view: "meet", left: spoken(esc(say("workbench.arrange.step.meet"))) });

  return {
    get at() { return intro; },
    go,
    view: () => intro === "opening" ? opening() : intro === "language" ? language() : intro === "meet" ? meeting() : appearance(),
    /** `render` draws what comes after it, or the step before. */
    meet: (render: () => void) => meet.open({ back: () => { go("appearance"); render(); }, done: () => { met = true; go(null); render(); } }, met),
    startOpening() {
      const small = document.querySelector<HTMLElement>(".arrival-titlebar [data-wordmark]");
      if (small) small.style.visibility = "hidden";
      arrival.mountCaption(app.querySelector(".opening-caption [data-caption]"));
      typing = arrival.typeWordmark(app.querySelector<HTMLElement>(".ob-greeting-wordmark [data-wordmark]"), { pace: "ritual", onDone: () => { ready(); } });
    },
    /** Any key or press ends the typing at once, and the way on is there. False when it had already ended. */
    endTyping() {
      if (intro !== "opening" || app.querySelector(".opening.is-ready")) return false;
      typing?.skip?.(); ready();
      return true;
    },
    /** The opening ends by settling its wordmark into the title bar. */
    async leaveOpening() {
      const big = app.querySelector<HTMLElement>(".ob-greeting-wordmark [data-wordmark]"), small = document.querySelector<HTMLElement>(".arrival-titlebar [data-wordmark]");
      typing?.skip?.();
      if (small) { small.style.visibility = "visible"; small.dataset.state = "done"; }
      if (big && small && !arrival.still()) { small.style.visibility = "hidden"; await arrival.flyTo(big, small); small.style.visibility = "visible"; }
      go("language");
    },
  };
}
export type Welcome = ReturnType<typeof createWelcome>;
