import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { paintVoiceLevel, renderVoiceCard, renderVoiceLine, renderVoiceRow, type VoiceView } from "../voice-parts.js";
import type { VoiceStrip, VoiceStripField } from "../voice-port.js";
import { bindVoiceActs, createDictation, voicePort } from "./voice.js";

const GAP = 8;

/**
 * Dictation for any other text field (`window.molisDictate`): the same row, line and card in a small strip of the Workbench's own page,
 * beside the field. A plugin's field is in a frame, so the strip is outside the plugin's reach: it sees the words once the person puts
 * them in, and has no way to finish a recording or to hide that there is one (S-voice-input).
 */
export function voiceStrip(field: VoiceStripField): VoiceStrip | null {
  const port = voicePort();
  if (!port) return null;
  const life = new AbortController(), strip = document.createElement("div");
  strip.className = "mw-voice mw-voice--strip";
  strip.setAttribute("role", "dialog");
  strip.popover = "manual";
  let over = false;
  const dictation = createDictation(port, { mark: field.mark, insert: field.insert, draw });
  function finish() {
    if (over) return;
    over = true; life.abort(); dictation.close(); strip.remove(); field.done();
  }
  function draw(view: VoiceView | null) {
    if (!view) { finish(); return; }
    if (view.kind === "recording" && paintVoiceLevel(strip, view)) return;
    const row = view.kind === "recording" || view.kind === "preparing";
    strip.dataset.voice = view.kind === "card" ? "card" : row ? "row" : "line";
    if (view.kind === "card") { strip.removeAttribute("aria-label"); strip.setAttribute("aria-labelledby", "mw-voice-title"); }
    else { strip.removeAttribute("aria-labelledby"); strip.setAttribute("aria-label", t.text("common.voice.input")); }
    strip.innerHTML = view.kind === "card" ? renderVoiceCard(view.card) : row ? renderVoiceRow(view) : renderVoiceLine(view);
    if (!strip.isConnected) { document.body.append(strip); strip.showPopover(); }
    settle();
    strip.querySelector<HTMLElement>(".mw-btn--primary, [data-voice-act=finish], [role^=menuitem], button")?.focus({ preventScroll: true });
  }
  /** Above the field where there is room, else under it, always inside the window: while there is a recording, it can be seen and ended. */
  function settle() {
    const at = field.place();
    if (!at) return;
    const { offsetWidth: width, offsetHeight: height } = strip;
    const top = at.top - GAP - height >= GAP ? at.top - GAP - height : Math.min(at.top + at.height + GAP, innerHeight - height - GAP);
    strip.style.left = `${Math.round(Math.max(GAP, Math.min(at.left, innerWidth - width - GAP)))}px`;
    strip.style.top = `${Math.round(Math.max(GAP, top))}px`;
  }
  const { signal } = life;
  bindVoiceActs(strip, dictation, signal);
  strip.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing) return;
    event.preventDefault(); event.stopPropagation(); dictation.act("cancel");
  }, { signal });
  window.addEventListener("resize", settle, { signal });
  window.addEventListener("scroll", settle, { capture: true, passive: true, signal });
  dictation.press();
  return { close: finish, settle };
}
