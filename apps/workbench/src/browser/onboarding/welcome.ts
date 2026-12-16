import type { ArrivalMotion } from "../arrival/motion.js";
import { btn, choice, esc, glyph, primary, title, type Steps } from "./parts.js";
import type { Intro, Page } from "./state.js";
import type { Render } from "./types.js";

export const introKey = "molis-work:onboarding-intro";
export const readIntro = () => {
  try {
    return localStorage.getItem(introKey);
  } catch {
    return null;
  }
};
export const miniRow = (g: string, w: number, s: number) =>
  '<div class="ob-mini-row"><i>' + glyph(g) + '</i><span><b style="width:' + w + '%"></b><s style="width:' + s + '%"></s></span></div>';

export function createWelcome(
  page: Page,
  app: HTMLElement,
  arrival: ArrivalMotion,
  firstRun: boolean,
  { exitButton, stepsBar }: Steps,
  render: Render,
) {
  if (firstRun && readIntro() !== "done") {
    let saved = null;
    try {
      saved = sessionStorage.getItem(introKey);
    } catch {
      /* Ignore unavailable sessionStorage during onboarding intro. */
    }
    page.introStep = saved === "appearance" ? "appearance" : saved === "language" ? "language" : "opening";
  }
  const setIntro = (next: Intro) => {
    page.introStep = next;
    try {
      if (next) sessionStorage.setItem(introKey, next);
      else {
        sessionStorage.removeItem(introKey);
        localStorage.setItem(introKey, "done");
      }
    } catch {
      /* Ignore unavailable web storage while persisting onboarding step. */
    }
  };
  function opening() {
    return {
      kind: "opening",
      view: "opening",
      step: "",
      html:
        '<div class="stage-single"><div class="stage-sheet opening" data-view="opening"><div class="opening-glow" aria-hidden="true"></div><div class="opening-copy"><div class="opening-caption">' +
        (document.getElementById("cx-caption")?.innerHTML || "") +
        '</div><h1 class="ob-greeting-wordmark" id="ob-title" tabindex="-1">' +
        (document.getElementById("cx-wordmark")?.innerHTML || "") +
        "</h1></div></div></div>",
      bar: { start: exitButton(), center: "", end: primary("workbench.context-onboarding.begin", "intro-next") },
    };
  }
  function language() {
    const current = document.documentElement.dataset.uiLanguageTag;
    const catalog = globalThis.molisWorkLanguageCatalog?.().languages || [];
    const next = encodeURIComponent(location.pathname + location.search);
    const option = (row: (typeof catalog)[number]) =>
      '<a class="mw-choice" data-slot="choice" data-ui-language="' +
      row.tag +
      '" href="/locale?lang=' +
      row.tag +
      "&next=" +
      next +
      '" lang="' +
      row.html_lang +
      '" hreflang="' +
      row.html_lang +
      '"' +
      (current === row.tag ? ' aria-current="true"' : "") +
      '><span class="mw-choice__label">' +
      esc(row.name) +
      '</span><span class="mw-choice__check" aria-hidden="true">' +
      glyph("check") +
      "</span></a>";
    return {
      kind: "welcome",
      view: "language",
      step: "language",
      html:
        '<div class="stage-single"><div class="stage-sheet welcome" data-view="welcome" data-step="language"><section class="welcome-q">' +
        title(globalThis.t.text("workbench.context-onboarding.language")) +
        "<p>" +
        globalThis.t.text("workbench.context-onboarding.start-language-know-best-can-change-settings-any") +
        '</p><div class="welcome-options" role="group" aria-label="' +
        globalThis.t.text("workbench.context-onboarding.language-2") +
        '">' +
        catalog.map(option).join("") +
        '</div></section><aside class="welcome-scene" aria-hidden="true"><div class="ob-greeting"><strong>' +
        globalThis.t("workbench.context-onboarding.greeting") +
        "</strong><span>Molis Work</span></div></aside></div></div>",
      bar: { start: exitButton() + stepsBar("language"), center: "", end: primary("workbench.context-onboarding.continue", "intro-next") },
    };
  }
  function miniWorkbench() {
    const row = miniRow;
    return (
      '<div class="ob-mini"><div class="ob-mini-surface"><b class="ob-mini-title"></b>' +
      row("target", 62, 40) +
      row("rss", 48, 58) +
      row("note", 70, 36) +
      '</div><div class="ob-mini-bar"><span class="ob-mini-dock"><i></i><i class="is-on"></i><i></i></span><span class="ob-mini-composer"><i></i><em></em></span><span class="ob-mini-avatar"></span></div></div>'
    );
  }
  function appearance() {
    const prefs = (globalThis as typeof globalThis & { molisWorkPreferences?: { theme(): string; density(): string } }).molisWorkPreferences,
      theme = prefs ? prefs.theme() : "system",
      density = prefs ? prefs.density() : "standard";
    const opt = (attr: string, value: string, label: string, current: string, g: string) =>
      choice({ label: globalThis.t.text(label), icon: g, selected: current === value, attrs: { [attr]: value } });
    return {
      kind: "welcome",
      view: "appearance",
      step: "appearance",
      html:
        '<div class="stage-single"><div class="stage-sheet welcome" data-view="welcome" data-step="appearance"><section class="welcome-q">' +
        title(globalThis.t.text("workbench.context-onboarding.appearance")) +
        "<p>" +
        globalThis.t.text("workbench.context-onboarding.choose-light-dark-follow-system-changes-apply-once") +
        '</p><div class="welcome-options" role="group" aria-label="' +
        globalThis.t.text("workbench.context-onboarding.theme") +
        '">' +
        opt("data-theme-option", "light", "workbench.context-onboarding.light", theme, "sun") +
        opt("data-theme-option", "dark", "workbench.context-onboarding.dark", theme, "moon") +
        opt("data-theme-option", "system", "workbench.context-onboarding.follow-system", theme, "system") +
        '</div><p class="welcome-label">' +
        globalThis.t.text("workbench.context-onboarding.interface-density") +
        '</p><div class="welcome-options" role="group" aria-label="' +
        globalThis.t.text("workbench.context-onboarding.interface-density") +
        '">' +
        opt("data-density-option", "standard", "workbench.context-onboarding.standard", density, "rows") +
        opt("data-density-option", "compact", "workbench.context-onboarding.compact", density, "list") +
        '</div></section><aside class="welcome-scene" aria-hidden="true">' +
        miniWorkbench() +
        "</aside></div></div>",
      bar: {
        start:
          btn({
            variant: "ghost",
            size: "lg",
            label: globalThis.t.text("workbench.context-onboarding.previous"),
            cls: "arrival-back",
            attrs: { "data-action": "intro-back" },
          }) + stepsBar("appearance"),
        center: "",
        end: primary("workbench.context-onboarding.continue", "intro-next"),
      },
    };
  }

  function startOpening(fromLogin = false) {
    const wordmark = app.querySelector<HTMLElement>(".ob-greeting-wordmark [data-wordmark]"),
      titleMark = document.querySelector<HTMLElement>(".arrival-titlebar [data-wordmark]");
    if (titleMark) titleMark.style.visibility = "hidden";
    arrival.mountCaption(app.querySelector(".opening-caption [data-caption]"));
    if (fromLogin) {
      // The name has already expanded into place. Continue it without a blank frame or a second typing sequence.
      wordmark!.dataset.pace = "ritual";
      arrival.settleWordmark(wordmark);
      app.querySelector(".opening")!.classList.add("is-done", "is-ready");
      return;
    }
    const handle = arrival.typeWordmark(wordmark, {
      pace: "ritual",
      delay: 400,
      onDone: () => app.querySelector(".opening")?.classList.add("is-done", "is-ready"),
    });
    const glow = app.querySelector(".opening-glow");
    arrival.arrive(glow, [{ opacity: 0 }, { opacity: 1 }], { duration: 1600 });
    openingHandle = handle;
    // The way on arrives a moment after the name is typed (about 2.9s), not after the caret has finished blinking.
    clearTimeout(readyTimer);
    readyTimer = window.setTimeout(() => app.querySelector(".opening")?.classList.add("is-ready"), 2900);
  }
  let openingHandle: ReturnType<ArrivalMotion["typeWordmark"]> = null,
    readyTimer = 0;
  /** Any key or click ends the typing at once, and the way on is there. */
  function endOpeningTyping() {
    openingHandle?.skip?.();
    clearTimeout(readyTimer);
    app.querySelector(".opening")?.classList.add("is-done", "is-ready");
  }
  /** The opening ends by settling its wordmark into the title bar. */
  async function leaveOpening(next: Intro) {
    const big = app.querySelector<HTMLElement>(".ob-greeting-wordmark [data-wordmark]"),
      small = document.querySelector<HTMLElement>(".arrival-titlebar [data-wordmark]");
    openingHandle?.skip?.();
    clearTimeout(readyTimer);
    if (small) {
      small.style.visibility = "visible";
      small.dataset.state = "done";
    }
    if (big && small && !arrival.still()) {
      small.style.visibility = "hidden";
      app.querySelector(".opening-glow")?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 640, fill: "forwards" });
      app.querySelector(".opening-caption")?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 240, fill: "forwards" });
      await arrival.flyTo(big, small, { duration: 640 });
      small.style.visibility = "visible";
    }
    setIntro(next);
    render();
  }

  function bindKeys(bar: HTMLElement) {
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const target = e.target as HTMLElement;
      if (target !== document.body && target?.id !== "ob-title") return;
      // On the opening the first Enter ends the typing; the way on is there once the name has been typed.
      const opening = page.introStep === "opening" ? app.querySelector(".opening") : null;
      if (opening && !opening.classList.contains("is-ready")) {
        e.preventDefault();
        endOpeningTyping();
        return;
      }
      const next = bar.querySelector<HTMLButtonElement>(".ob-continue:not(:disabled)");
      if (next) {
        e.preventDefault();
        next.click();
      }
    });
    // Any key or click ends the opening's typing early; Enter (or the button) goes on.
    document.addEventListener("keydown", (e) => {
      if (page.introStep === "opening" && e.key !== "Enter" && e.key !== "Tab") endOpeningTyping();
    });
    app.addEventListener("click", (e) => {
      if (page.introStep === "opening" && !(e.target as Element).closest("button")) endOpeningTyping();
    });
  }
  return { opening, language, appearance, startOpening, leaveOpening, setIntro, bindKeys };
}
export type Welcome = ReturnType<typeof createWelcome>;
