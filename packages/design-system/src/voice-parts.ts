import type { VoiceProblem, VoiceRoute, VoiceServiceChoice } from "@molis-ai/molis-work-contracts/services/voice";
import { escapeHtml, renderButton, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderMenu, renderMenuGroup, renderMenuItem } from "./primitives/index.js";

/**
 * What the person sees of a dictation (120-2, the approved sample `mic-first`…`voice-fail`): while they speak, one row in place of the
 * input's words; afterwards one line above them; and a small card where something has to be said or chosen first. The shared input, the
 * strip over a plugin's field and the component board draw the same functions.
 */

export type VoiceCard =
  /** The first time on this computer: what happens to what they say, before the system asks about the microphone. */
  | { readonly kind: "first"; readonly route: { readonly kind: "device" } | ({ readonly kind: "service" } & VoiceServiceChoice); readonly services: number }
  | { readonly kind: "services"; readonly services: readonly VoiceServiceChoice[]; readonly device: boolean }
  /** One service, with the address recordings would go to: agreeing here is the person's lasting choice. */
  | { readonly kind: "service"; readonly service: VoiceServiceChoice; readonly device: boolean }
  | { readonly kind: "denied" }
  | { readonly kind: "unavailable"; readonly problem: VoiceProblem; readonly services: number; readonly device: boolean };

export type VoiceView =
  | { readonly kind: "card"; readonly card: VoiceCard }
  | { readonly kind: "preparing"; readonly route: VoiceRoute | null; readonly fetching: boolean }
  | { readonly kind: "recording"; readonly route: VoiceRoute; readonly seconds: number; readonly levels: readonly number[]; readonly seconds_left?: number }
  | { readonly kind: "transcribing" }
  | { readonly kind: "failed"; readonly message: string; readonly retry: boolean }
  /** The words arrived after the draft was changed, or without the person having said they were done: they put them in. */
  | { readonly kind: "ready"; readonly text: string };

/** What a control asks for (`data-voice-act`); a service is named by its place in the list. */
export type VoiceAct = "begin" | "services" | `service:${number}` | "agree" | "device" | "settings" | "allow" | "again" | "dismiss" | "cancel" | "finish" | "retry" | "insert";

/** The bars of the last moments; a phone shows the newest third. */
export const VOICE_BARS = 18;

const act = (name: VoiceAct, label: string, look: { variant?: "primary" | "ghost" } = {}) =>
  renderButton({ label, size: "sm", variant: look.variant ?? "secondary", attrs: { "data-voice-act": name } });

const clock = (seconds: number) => [Math.floor(seconds / 60), Math.floor(seconds % 60)].map(part => String(part).padStart(2, "0")).join(":");
const routeName = (route: VoiceRoute) => route.kind === "device" ? t.text("common.voice.device") : t.text("common.voice.remote");
const barHeight = (level: number) => `${Math.round(4 + level * 18)}px`;

/** The row in place of the words. `data-voice-*` parts are what `paintVoiceLevel` changes ten times a second. */
export function renderVoiceRow(view: Extract<VoiceView, { kind: "preparing" | "recording" }>): string {
  if (view.kind === "preparing") return `<span class="mw-voice__state" role="status">${t(!view.route ? "common.voice.checking" : view.fetching ? "common.voice.fetching-language" : "common.voice.preparing")}</span>
    <span class="mw-voice__acts">${act("cancel", t.text("common.control.cancel"), { variant: "ghost" })}</span>`;
  const bars = Array.from({ length: VOICE_BARS }, (_, index) => `<i style="height:${barHeight(view.levels.at(index - VOICE_BARS) ?? 0)}"></i>`).join("");
  return `<strong class="mw-voice__route" role="timer" aria-label="${t("common.voice.recording", { route: routeName(view.route) })}">${escapeHtml(routeName(view.route))} <time data-voice-time>${clock(view.seconds)}</time></strong>
    <span class="mw-voice__bars" data-voice-bars aria-hidden="true">${bars}</span>
    <span class="mw-voice__note" data-voice-note${view.seconds_left === undefined ? "" : ` data-ending role="status"`}>${escapeHtml(recordingNote(view))}</span>
    <span class="mw-voice__acts">${act("cancel", t.text("common.control.cancel"), { variant: "ghost" })}${act("finish", t.text("common.voice.finish"))}</span>`;
}

function recordingNote(view: Extract<VoiceView, { kind: "recording" }>): string {
  if (view.seconds_left !== undefined) return t.text("common.voice.seconds-left", { seconds: view.seconds_left });
  return view.route.kind === "device" ? t.text("common.voice.kept-nowhere") : view.route.host;
}

/** Follows the voice without drawing the row again, so its buttons stay under the pointer. False when the row is not there. */
export function paintVoiceLevel(row: Element, view: Extract<VoiceView, { kind: "recording" }>): boolean {
  const time = row.querySelector("[data-voice-time]"), bars = row.querySelector("[data-voice-bars]"), note = row.querySelector("[data-voice-note]");
  if (!time || !bars || !note || note.hasAttribute("data-ending") !== (view.seconds_left !== undefined)) return false;
  time.textContent = clock(view.seconds);
  for (const [index, bar] of [...bars.children].entries()) (bar as HTMLElement).style.height = barHeight(view.levels.at(index - VOICE_BARS) ?? 0);
  if (view.seconds_left !== undefined) note.textContent = recordingNote(view);
  return true;
}

/** The line above the words: the recording is being turned into text, was not, or its text waits for the person. */
export function renderVoiceLine(view: Extract<VoiceView, { kind: "transcribing" | "failed" | "ready" }>): string {
  const discard = act("cancel", t.text("common.voice.discard"), { variant: "ghost" });
  if (view.kind === "transcribing") return `<span class="mw-voice__state" role="status">${t("common.voice.transcribing")}</span>${act("cancel", t.text("common.control.cancel"))}`;
  if (view.kind === "ready") return `<span class="mw-voice__state" role="status">${escapeHtml(view.text)}</span>${act("insert", t.text("common.voice.insert"))}${discard}`;
  return `<span class="mw-voice__state" role="alert">${escapeHtml(view.message)}${view.retry ? ` ${t("common.voice.kept")}` : ""}</span>${view.retry ? act("retry", t.text("common.control.retry")) + discard : act("dismiss", t.text("common.control.close"), { variant: "ghost" })}`;
}

function problemText(problem: VoiceProblem): string {
  switch (problem) {
    case "unsupported": return t.text("common.voice.problem-unsupported");
    case "missing": return t.text("common.voice.problem-missing");
    case "service_required": return t.text("common.voice.problem-service-required");
    case "service_unavailable": return t.text("common.voice.problem-service-unavailable");
  }
}

const cardOf = (title: string, text: string, acts: string) => `<strong class="mw-voice__title" id="mw-voice-title">${escapeHtml(title)}</strong><p>${escapeHtml(text)}</p><div class="mw-voice__acts">${acts}</div>`;

export function renderVoiceCard(card: VoiceCard): string {
  const typing = act("dismiss", t.text("common.voice.keep-typing"));
  const others = (services: number) => services ? act("services", t.text("common.voice.other-service")) : "";
  switch (card.kind) {
    case "first": return card.route.kind === "device"
      ? cardOf(t.text("common.voice.first-title"), t.text("common.voice.first-text"), act("begin", t.text("common.voice.begin"), { variant: "primary" }) + others(card.services))
      : cardOf(t.text("common.voice.service-title"), t.text("common.voice.service-text", { service: card.route.title, address: card.route.origin }), act("begin", t.text("common.voice.begin"), { variant: "primary" }) + others(card.services));
    case "services": return `<strong class="mw-voice__title" id="mw-voice-title">${t("common.voice.services-title")}</strong>${renderMenu({ items: renderMenuGroup({ items:
      (card.device ? renderMenuItem({ label: t.text("common.voice.this-computer"), iconName: "mic", attrs: { "data-voice-act": "device" } }) : "")
      + card.services.map((service, index) => renderMenuItem({ label: service.title, description: service.origin, attrs: { "data-voice-act": `service:${index}` } })).join("") }) })}`;
    case "service": return cardOf(t.text("common.voice.service-title"), t.text("common.voice.service-text", { service: card.service.title, address: card.service.origin }),
      act("agree", t.text("common.voice.use-service"), { variant: "primary" }) + (card.device ? act("device", t.text("common.voice.use-this-computer")) : typing));
    case "denied": return cardOf(t.text("common.voice.denied-title"), t.text("common.voice.denied-text"),
      act("allow", t.text("common.voice.open-settings"), { variant: "primary" }) + act("again", t.text("common.voice.allowed-again")) + act("dismiss", t.text("common.voice.keep-typing"), { variant: "ghost" }));
    case "unavailable": {
      if (card.problem === "unsupported" || card.problem === "missing") return cardOf(t.text("common.voice.unavailable-title"), problemText(card.problem), typing);
      const ways = [...(card.device ? [["device", t.text("common.voice.use-this-computer")] as const] : []),
        card.services ? ["services", t.text("common.voice.choose-service")] as const : ["settings", t.text("common.recovery.open-model-settings")] as const];
      return cardOf(t.text("common.voice.unavailable-title"), problemText(card.problem),
        ways.map(([name, label], index) => act(name, label, index ? {} : { variant: "primary" })).join("") + act("dismiss", t.text("common.voice.keep-typing"), { variant: "ghost" }));
    }
  }
}
