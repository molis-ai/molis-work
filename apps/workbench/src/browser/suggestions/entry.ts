import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProactiveProjectOffer, ProactiveSuggestion } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { SUGGESTION_STYLES } from "../../styles/suggestions.js";
import type { StackObject } from "../work-line-layout.js";
import { renderProjectOffer, renderSuggestion } from "../../suggestion-parts.js";
import type { SpokenLine, SuggestionStage } from "./loader.js";
import { readMarkdown } from "../settings/markdown.js";
import { createSpeaker } from "./speak-up.js";

export interface SuggestionPorts {
  /** Each kind of object's icon, as its plugin declares it. */
  kinds(): Promise<Readonly<Record<string, string>>>;
  openObject(subject: ActionSubject): Promise<boolean>;
  suggestion(id: string): ProactiveSuggestion | undefined;
  start(one: ProactiveSuggestion): Promise<void>;
  skip(one: ProactiveSuggestion): Promise<void>;
  mute(one: ProactiveSuggestion): Promise<void>;
  /** Which of these this window may say: of several windows one does, and none in a quiet time. */
  speak(lines: readonly SpokenLine[]): Promise<readonly string[]>;
  /** The project's own suggestions are ticked on their card, in their conversation. */
  openProject(offer: ProactiveProjectOffer): void;
  skipProject(offer: ProactiveProjectOffer): Promise<void>;
}
export interface SuggestionProgram {
  mount(slot: HTMLElement, one: ProactiveSuggestion | ProactiveProjectOffer): StackObject;
  say(lines: readonly SpokenLine[], stage: SuggestionStage): void;
  /** The person has the list open: nothing is left to announce. */
  quiet(): void;
}

function addStyles(): void {
  if (document.querySelector("style[data-suggestion-styles]")) return;
  const style = document.createElement("style");
  style.dataset.suggestionStyles = ""; style.textContent = SUGGESTION_STYLES; document.head.append(style);
}

/** A correction shows the old wording struck through above the new. Who copies it wants the new one. Undefined: nothing is struck through, and the draft goes as it was written. */
const withoutOld = (shown: HTMLElement | null): string | undefined => {
  if (!shown?.querySelector("del")) return undefined;
  const left = shown.cloneNode(true) as HTMLElement;
  for (const old of left.querySelectorAll("del")) old.remove();
  return [...left.children].map(part => part.textContent.trim()).filter(Boolean).join("\n\n") || undefined;
};

/** How long a draft takes to fold open or to arrive (`--dur-move`), and a little over. */
const FOLDS_MS = 400;
/**
 * The list stands on its lower edge and grows upward, so what is under a draft that arrives stays where it is. Once the list is as tall as it gets it scrolls
 * instead: by as much as was added, so that no button slips from under the pointer.
 */
function holdBelow(slot: HTMLElement, change: () => void): void {
  const list = slot.closest<HTMLElement>(".work-pop");
  if (!list) { change(); return; }
  const over = () => list.scrollHeight - list.clientHeight, before = over(), at = list.scrollTop, until = performance.now() + FOLDS_MS;
  const hold = () => { if (!list.isConnected) return; list.scrollTop = at + Math.max(0, over() - before); if (performance.now() < until) requestAnimationFrame(hold); };
  change(); hold();
}

/** It stands in another project: that project opens with it, as from a line of the overview. */
function openElsewhere(id: string, { project_id, surface }: { readonly project_id: string; readonly surface: string }): void {
  const url = new URL("/projects/" + encodeURIComponent(project_id) + "/", location.origin);
  url.searchParams.set("openPlugin", surface); url.searchParams.set("openItem", id);
  location.assign(url.pathname + url.search);
}

export function createSuggestionProgram(ports: SuggestionPorts): SuggestionProgram {
  addStyles();
  const speaker = createSpeaker(ports.speak);
  let glyphs: Readonly<Record<string, string>> = {}, asked: Promise<void> | undefined;
  return {
    say: speaker.say, quiet: speaker.quiet,
    mount(slot, one) {
      const life = new AbortController();
      /** Whether the person has the draft open: it stays so through what is drawn again. */
      let reading = false;
      const draftOf = () => "card_id" in one ? undefined : one.draft;
      /** The text is set only once someone opens it. */
      const readDraft = () => { const text = slot.querySelector<HTMLElement>("[data-suggestion-draft-text]"), draft = draftOf(); if (text && draft && !text.textContent) void readMarkdown(text, draft.text); };
      const draw = () => {
        const held = slot.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.suggestion : undefined;
        slot.innerHTML = "card_id" in one ? renderProjectOffer(one) : renderSuggestion(one, glyphs, reading);
        if (reading) readDraft();
        if (held) slot.querySelector<HTMLElement>(`[data-suggestion="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
      };
      slot.classList.add("suggestion-slot"); draw();
      asked ??= ports.kinds().then(found => { glyphs = found; });
      void asked.then(() => { if (!life.signal.aborted) draw(); });
      slot.addEventListener("click", event => {
        const button = (event.target as Element).closest<HTMLButtonElement>("button[data-suggestion]"), what = button?.dataset.suggestion, draft = draftOf();
        if (!button || !what || slot.getAttribute("aria-busy") === "true") return;
        if (what === "copy") { if (draft) void window.molisCopy?.(button, withoutOld(slot.querySelector("[data-suggestion-draft-text]")) ?? draft.text); return; }
        if (what === "draft") {
          reading = !reading;
          slot.querySelector("[data-suggestion-draft]")?.toggleAttribute("data-open", reading); button.ariaExpanded = String(reading);
          const fold = slot.querySelector<HTMLElement>(".suggestion-draft-fold");
          if (fold) fold.inert = !reading;
          if (reading) readDraft();
          return;
        }
        if ("card_id" in one && what !== "skip") { ports.openProject(one); return; }
        if (!("card_id" in one) && what.startsWith("open:")) { const source = one.sources[Number(what.slice(5))]; if (source?.elsewhere) openElsewhere(source.subject.id, source.elsewhere); else if (source) void ports.openObject(source.subject); return; }
        const press = () => "card_id" in one ? ports.skipProject(one) : what === "start" ? ports.start(one) : what === "skip" ? ports.skip(one) : ports.mute(one);
        slot.setAttribute("aria-busy", "true");
        // A disabled button lets go of the focus, and with it the person's place in the list: the card keeps it meanwhile.
        const held = slot.contains(document.activeElement);
        if (held) { slot.tabIndex = -1; slot.focus({ preventScroll: true }); }
        for (const each of slot.querySelectorAll<HTMLButtonElement>("footer button")) each.disabled = true;
        const status = slot.querySelector<HTMLElement>("[data-checking]");
        if (what === "start" && status) status.textContent = status.dataset.checking!;
        void press().finally(() => { if (life.signal.aborted) return; slot.removeAttribute("aria-busy"); draw(); if (held && document.activeElement === slot) slot.querySelector<HTMLElement>(`[data-suggestion="${CSS.escape(what)}"]`)?.focus({ preventScroll: true }); });
      }, { signal: life.signal });
      return {
        update() {
          if ("card_id" in one) return;
          const next = ports.suggestion(one.suggestion_id);
          if (!next || next.resume === one.resume && JSON.stringify(next.draft) === JSON.stringify(one.draft)) return;
          const arrives = !one.draft && next.draft !== undefined;
          one = next;
          holdBelow(slot, () => { draw(); if (arrives) slot.querySelector("[data-suggestion-draft]")?.setAttribute("data-arrives", ""); });
        },
        destroy: () => life.abort(),
      };
    },
  };
}
