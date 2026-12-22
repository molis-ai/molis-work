import { paintVoiceLevel, renderVoiceCard, renderVoiceLine, renderVoiceRow, type VoiceView } from "../voice-parts.js";
import { voiceField } from "../voice-field.js";
import type { Composer } from "./composer-state.js";
import { bindVoiceActs, createDictation, voicePort } from "./voice.js";

/**
 * Dictation in the shared input (120-2): the row that stands in for the words while the person speaks, the line above them afterwards,
 * and the card over the microphone. The draft it was begun in is the only one it writes to: letting the mount go lets the recording go.
 */
export function composerVoice(c: Composer): { press(): void; escape(): boolean } {
  const port = voicePort(), { shell, box, field, signal } = c;
  if (!port) return { press: () => window.molisDictate?.(field), escape: () => false };
  let at: ReturnType<typeof voiceField> | undefined, begun: AbortController | undefined;
  const dictation = createDictation(port, {
    draft: () => at?.draft() ?? "",
    insert: (text, here) => at?.insert(text, here),
    draw,
  });
  signal.addEventListener("abort", () => { dictation.close(); place(null); }, { once: true });
  bindVoiceActs(shell, dictation, signal);
  document.addEventListener("pointerdown", event => {
    if (dictation.view?.kind === "card" && !shell.contains(event.target as Node)) dictation.act("dismiss");
  }, { capture: true, signal });

  /** The one element a dictation has in the input; a card hangs from the composer, a row or line stands in its box. */
  function place(kind: "card" | "row" | "line" | null): HTMLElement | null {
    const old = shell.querySelector<HTMLElement>("[data-voice]");
    if (old?.dataset.voice === kind) return old;
    old?.remove();
    if (!kind) return null;
    const element = document.createElement("div");
    element.dataset.voice = kind;
    element.className = kind === "card" ? "mw-voice mw-voice--card" : `mw-voice mw-voice--${kind}`;
    if (kind === "card") { element.setAttribute("role", "dialog"); element.setAttribute("aria-labelledby", "mw-voice-title"); shell.append(element); }
    else shell.querySelector(".mw-composer__text")!.before(element);
    return element;
  }

  function draw(view: VoiceView | null) {
    const kind = !view ? null : view.kind === "card" ? "card" : view.kind === "recording" || view.kind === "preparing" ? "row" : "line";
    const before = shell.querySelector<HTMLElement>("[data-voice]"), held = before?.contains(document.activeElement);
    if (kind === "row" || kind === "line") c.dictating = true; else delete c.dictating;
    const element = place(kind);
    if (element && view) {
      if (view.kind === "recording" && paintVoiceLevel(element, view)) return;
      element.innerHTML = view.kind === "card" ? renderVoiceCard(view.card) : view.kind === "recording" || view.kind === "preparing" ? renderVoiceRow(view) : renderVoiceLine(view);
    }
    box.toggleAttribute("data-dictating", kind === "row");
    c.paint();
    // The keyboard follows: the card's or the row's main control, then the words again.
    if (kind === "card" || kind === "row" && before !== element) element!.querySelector<HTMLElement>(".mw-btn--primary, [data-voice-act=finish], [role^=menuitem], button")?.focus({ preventScroll: true });
    else if (kind === "row") { if (held) element!.querySelector<HTMLElement>("[data-voice-act=finish], button")?.focus({ preventScroll: true }); }
    else if (held || document.activeElement === document.body) field.focus({ preventScroll: true });
  }

  return {
    press() {
      if (!dictation.view) { begun?.abort(); begun = new AbortController(); at = voiceField(field, AbortSignal.any([signal, begun.signal])); }
      dictation.press();
    },
    escape() { if (!dictation.view) return false; dictation.act("cancel"); field.focus({ preventScroll: true }); return true; },
  };
}
