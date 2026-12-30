import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProactiveSuggestion } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { SUGGESTION_STYLES } from "../../styles/suggestions.js";
import type { StackObject } from "../work-line-layout.js";
import { renderSuggestion } from "./card.js";
import type { SuggestionStage } from "./loader.js";
import { createSpeaker } from "./speak-up.js";

export interface SuggestionPorts {
  /** Each kind of object's icon, as its plugin declares it. */
  kinds(): Promise<Readonly<Record<string, string>>>;
  openObject(subject: ActionSubject): Promise<boolean>;
  start(one: ProactiveSuggestion): Promise<void>;
  skip(one: ProactiveSuggestion): Promise<void>;
  mute(one: ProactiveSuggestion): Promise<void>;
  /** Which of these this window may say: of several windows one does, and none in a quiet time. */
  speak(ids: readonly string[]): Promise<readonly string[]>;
}
export interface SuggestionProgram {
  mount(slot: HTMLElement, one: ProactiveSuggestion): StackObject;
  say(list: readonly ProactiveSuggestion[], stage: SuggestionStage): void;
  /** The person has the list open: nothing is left to announce. */
  quiet(): void;
}

function addStyles(): void {
  if (document.querySelector("style[data-suggestion-styles]")) return;
  const style = document.createElement("style");
  style.dataset.suggestionStyles = ""; style.textContent = SUGGESTION_STYLES; document.head.append(style);
}

export function createSuggestionProgram(ports: SuggestionPorts): SuggestionProgram {
  addStyles();
  const speaker = createSpeaker(ports.speak);
  let glyphs: Readonly<Record<string, string>> = {}, asked: Promise<void> | undefined;
  return {
    say: speaker.say, quiet: speaker.quiet,
    mount(slot, one) {
      const life = new AbortController();
      const draw = () => {
        const held = slot.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.suggestion : undefined;
        slot.innerHTML = renderSuggestion(one, glyphs);
        if (held) slot.querySelector<HTMLElement>(`[data-suggestion="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
      };
      slot.classList.add("suggestion-slot"); draw();
      asked ??= ports.kinds().then(found => { glyphs = found; });
      void asked.then(() => { if (!life.signal.aborted) draw(); });
      slot.addEventListener("click", event => {
        const button = (event.target as Element).closest<HTMLButtonElement>("button[data-suggestion]"), what = button?.dataset.suggestion;
        if (!button || !what || slot.getAttribute("aria-busy") === "true") return;
        if (what.startsWith("open:")) { const source = one.sources[Number(what.slice(5))]; if (source) void ports.openObject(source.subject); return; }
        const press = what === "start" ? ports.start : what === "skip" ? ports.skip : ports.mute;
        slot.setAttribute("aria-busy", "true");
        for (const each of slot.querySelectorAll<HTMLButtonElement>("footer button")) each.disabled = true;
        if (what === "start") slot.querySelector("[role=status]")!.textContent = slot.querySelector<HTMLElement>("[role=status]")!.dataset.checking!;
        void press(one).finally(() => { if (life.signal.aborted) return; slot.removeAttribute("aria-busy"); draw(); });
      }, { signal: life.signal });
      return { update() { /* The list draws it anew when it changed. */ }, destroy: () => life.abort() };
    },
  };
}
