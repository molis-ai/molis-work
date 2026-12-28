import { sameVoiceChoice, type VoiceServerMessage, type VoiceServiceChoice, type VoiceSettings } from "@molis-ai/molis-work-contracts/services/voice";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { VOICE_BARS, type VoiceAct, type VoiceCard, type VoiceView } from "../voice-parts.js";
import type { VoicePort, VoiceStripField } from "../voice-port.js";

/**
 * One input's dictation (120-2): what the person's presses do and what the Host answers, turned into what is shown (`VoiceView`) and, at
 * the end, into words put where the caret was. The shared input (composer-voice.ts) and the strip over a plugin's field (voice-strip.ts)
 * each draw it in their own place; neither knows how sound becomes text.
 */

export const voicePort = () => (globalThis as { molisVoicePort?: VoicePort }).molisVoicePort;

/** What the dictation needs of the input it is for. */
export interface VoiceTarget extends Pick<VoiceStripField, "mark" | "insert"> {
  draw(view: VoiceView | null): void;
}

export interface Dictation {
  readonly view: VoiceView | null;
  /** The person's own press on the microphone. */
  press(): void;
  act(name: VoiceAct): void;
  /** The input goes away, or belongs to another conversation: the recording is let go and nothing arrives any more. */
  close(): void;
}

/** This computer's person has read what dictation does with what they say. */
const INTRODUCED = "molis:voice-introduced";
const introduced = () => { try { return localStorage.getItem(INTRODUCED) === "1"; } catch { return false; } };
const introduce = () => { try { localStorage.setItem(INTRODUCED, "1"); } catch { /* it is said again next time */ } };

export function createDictation(port: VoicePort, target: VoiceTarget): Dictation {
  let view: VoiceView | null = null, settings: VoiceSettings | null = null, offered: VoiceServiceChoice | null = null;
  let line: ReturnType<VoicePort["open"]> | null = null, done = false, levels: number[] = [];
  /** Moves on with every change of course, so an answer that was asked for before it is dropped. */
  let turn = 0;

  const show = (next: VoiceView | null) => { view = next; target.draw(next); };
  const card = (next: VoiceCard) => show({ kind: "card", card: next });
  const hangUp = () => { line?.close(); line = null; };
  const end = () => { turn++; hangUp(); show(null); };
  const failed = (message: string, retry = false) => show({ kind: "failed", message, retry });

  async function asked<T>(ask: () => Promise<T>, then: (value: T) => void) {
    const mine = ++turn;
    // Let the person cancel immediately, even if reading or saving the choice takes time.
    show({ kind: "preparing", route: null, fetching: false });
    try { const value = await ask(); if (mine === turn) then(value); }
    catch (error) { if (mine === turn) failed(error instanceof Error && error.message ? error.message : t.text("common.error.unavailable")); }
  }
  const unavailable = (now: VoiceSettings) => { if (!now.availability.available) card({ kind: "unavailable", problem: now.availability.problem, services: now.services.length, device: now.device }); };

  function press() {
    if (view && view.kind !== "card") return;
    if (view) { end(); return; }
    void asked(() => port.settings(), now => {
      settings = now;
      if (!now.availability.available) unavailable(now);
      else if (introduced()) begin();
      else if (now.availability.route.kind === "device") card({ kind: "first", route: now.availability.route, services: now.services.length });
      else if (now.chosen) card({ kind: "first", route: { kind: "service", ...now.chosen }, services: now.services.length });
      else failed(t.text("common.voice.choice-changed"));
    });
  }

  function begin() {
    hangUp();
    const mine = ++turn;
    target.mark(); done = false; levels = [];
    const connection = line = port.open(message => { if (mine === turn) heard(message, connection); }, () => { if (mine === turn && view && view.kind !== "ready") { line = null; failed(t.text("common.voice.connection-lost")); } });
    if (view?.kind !== "preparing") show({ kind: "preparing", route: null, fetching: false });
  }

  function heard(message: VoiceServerMessage, connection: NonNullable<typeof line>) {
    switch (message.type) {
      case "ready":
        if (!settings || !message.availability.available || !sameVoiceChoice(settings.chosen, message.chosen)) {
          turn++;
          hangUp();
          if (settings && !message.availability.available) unavailable({ ...settings, availability: message.availability });
          else failed(t.text("common.voice.choice-changed"));
          return;
        }
        connection.send({ type: "start", language: document.documentElement.lang || navigator.language });
        return;
      case "preparing": show({ kind: "preparing", route: message.route, fetching: message.fetching_language }); return;
      case "recording":
        // Even a ready connection can be refused if another window changed the choice before recording.
        if (view?.kind !== "recording") introduce();
        levels = [...levels, message.level].slice(-VOICE_BARS);
        show({ kind: "recording", route: message.route, seconds: message.seconds, levels, ...(message.seconds_left === undefined ? {} : { seconds_left: message.seconds_left }) });
        return;
      case "transcribing": show({ kind: "transcribing" }); return;
      case "text":
        hangUp();
        // Put in by itself only when the person said they were done and the draft is still the one it was begun in.
        if (done) void put(message.text, false); else show({ kind: "ready", text: message.text });
        return;
      case "failed":
        if (!message.retry) hangUp();
        if (message.code === "voice.microphone_denied") card({ kind: "denied" }); else failed(message.message, message.retry);
    }
  }

  /** Words that were not taken wait for the person. */
  async function put(text: string, here: boolean) {
    view = null; // one press puts them in once, however long the field takes to answer
    const mine = turn, taken = await target.insert(text, here);
    if (mine !== turn) return;
    if (taken) end(); else show({ kind: "ready", text });
  }

  function act(name: VoiceAct) {
    const services = settings?.services ?? [];
    if (name.startsWith("service:")) {
      offered = services[Number(name.slice("service:".length))] ?? null;
      if (offered) card({ kind: "service", service: offered, device: settings?.device ?? false });
      return;
    }
    switch (name) {
      case "begin": case "again": begin(); return;
      case "services": card({ kind: "services", services, device: settings?.device ?? false }); return;
      case "agree": case "device": {
        const service = name === "agree" ? offered : null;
        void asked(() => port.choose(service), now => {
          settings = now;
          if (!now.availability.available) unavailable(now);
          else if (!sameVoiceChoice(service, now.chosen)) failed(t.text("common.voice.choice-changed"));
          else begin();
        });
        return;
      }
      case "settings": end(); port.openModelSettings(); return;
      case "allow": {
        // The connection that was refused is gone; a new one only carries the wish to open the system's settings.
        const once = port.open(message => { if (message.type === "ready") { once.send({ type: "open_settings" }); once.close(); } }, () => undefined);
        return;
      }
      case "finish": if (view?.kind === "recording") { done = true; line?.send({ type: "finish" }); } return;
      case "retry": if (view?.kind === "failed" && view.retry) { done = true; line?.send({ type: "retry" }); } return;
      case "insert": if (view?.kind === "ready") void put(view.text, true); return;
      case "cancel": case "dismiss": end(); return;
    }
  }

  return { get view() { return view; }, press, act, close: () => { turn++; hangUp(); view = null; } };
}

/** The keyboard on what comes next: the card's main answer, a recording's Done and never its Cancel while there is one. */
export function focusVoiceAct(root: HTMLElement): void {
  const next = ["[data-voice-act=finish]", ".mw-btn--primary", "[role^=menuitem]", "button"].map(one => root.querySelector<HTMLElement>(one)).find(Boolean);
  next?.focus({ preventScroll: true });
}

/** The dictation's own controls inside `root`; only a real press counts (S-voice-input). */
export function bindVoiceActs(root: HTMLElement, dictation: Dictation, signal: AbortSignal): void {
  root.addEventListener("click", event => {
    const control = (event.target as Element).closest<HTMLElement>("[data-voice-act]");
    if (!control || !root.contains(control) || !event.isTrusted) return;
    event.preventDefault(); event.stopPropagation();
    dictation.act(control.dataset.voiceAct as VoiceAct);
  }, { signal });
}
