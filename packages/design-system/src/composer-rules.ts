/// <reference lib="dom" />
import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { AgentSteerMode } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { ComposerDelivery } from "@molis-ai/molis-work-plugin-sdk/page-globals";

/**
 * The unified input's rules (specs/unified-input-voice/implementation-plan.md §3.1–3.5, slice K2), kept apart from the page
 * program (`browser/composer.ts`) so each is one function a test can call: the draft keys and their sweep, the delivery choice
 * and the generation that drops a late result. Nothing here touches the page. The keys and the input-method guard are the SDK's
 * (`composerKey`, `composing` in `@molis-ai/molis-work-plugin-sdk/browser`), so a plugin's own input reads the same ones.
 */

/** The platform draft's key prefix (§3.4); the key has no version: a changed shape goes through CONTRACT-CHANGES, never an old key read. */
export const COMPOSER_SWEEP_LIMIT = 500;
export const COMPOSER_DRAFT_PREFIX = "mw.composer.draft:";

export interface ComposerDraftPlace {
  /** The project, or `home` outside one (a Home plugin, an Assistant conversation outside a project). */
  readonly project: string;
  /** The installation: the page context gives it, never the plugin. */
  readonly install: string;
  readonly entry: string;
  readonly conversation: string;
}

/** `mw.composer.draft:<project|home>:<install>:<entry>:<conversation>`, each part encoded so a `:` inside one cannot shift the rest. */
export function composerDraftKey(place: ComposerDraftPlace): string {
  return COMPOSER_DRAFT_PREFIX + [place.project || "home", place.install, place.entry, place.conversation].map(encodeURIComponent).join(":");
}

export function parseComposerDraftKey(key: string): ComposerDraftPlace | null {
  if (!key.startsWith(COMPOSER_DRAFT_PREFIX)) return null;
  const parts = key.slice(COMPOSER_DRAFT_PREFIX.length).split(":");
  if (parts.length !== 4) return null;
  try {
    const [project, install, entry, conversation] = parts.map(decodeURIComponent) as [string, string, string, string];
    return { project, install, entry, conversation };
  } catch { return null; }
}

/**
 * The draft keys a deleted project or an uninstalled plugin leaves (UIC-10): every key of `gone.project`, or only its
 * installation's when `gone.install` is named. A key the composer did not write is never touched.
 */
export function staleComposerDrafts(keys: Iterable<string>, gone: { project: string; install?: string }): string[] {
  return [...keys].filter((key) => {
    const place = parseComposerDraftKey(composerDraftInner(key) ?? "");
    return place !== null && place.project === (gone.project || "home") && (gone.install === undefined || place.install === gone.install);
  });
}

/**
 * The platform draft a stored key holds: the key itself, or, in a framed plugin's storage (the parent prefixes it per installation:
 * `molis-plugin-page:<home>:<install>:<project>:`), the part after that prefix. Any other key is not a draft.
 */
export function composerDraftInner(key: string): string | null {
  if (key.startsWith(COMPOSER_DRAFT_PREFIX)) return key;
  const at = key.indexOf(COMPOSER_DRAFT_PREFIX);
  return key.startsWith("molis-plugin-page:") && at > 0 ? key.slice(at) : null;
}

/** Storage as the page has it; any call may throw (full, disabled, a private window). */
export interface ComposerStorage { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }

/**
 * A platform draft on this machine (UIC-11): the text and when it was written. A failed read or write says so (`false`) and never
 * throws, so the text in the box is never lost to storage; an empty draft is removed, not kept as "". A value that is not one of
 * this shape reads as no draft (it is not the composer's).
 */
export function composerDraft(storage: () => ComposerStorage, key: string) {
  return {
    read(): { text: string; at: string } | null | false {
      let raw: string | null;
      try { raw = storage().getItem(key); } catch { return false; }
      try {
        const value: unknown = raw === null ? null : JSON.parse(raw);
        const draft = value as { text?: unknown; at?: unknown } | null;
        return draft && typeof draft.text === "string" && typeof draft.at === "string" && draft.text.trim() ? { text: draft.text, at: draft.at } : null;
      } catch { return null; }
    },
    write(text: string, at = new Date().toISOString()): boolean {
      try { if (text.trim()) storage().setItem(key, JSON.stringify({ text, at })); else storage().removeItem(key); return true; } catch { return false; }
    },
  };
}

export type ComposerChoice = { available: true } | { available: false; reason: string };

/**
 * Which deliveries are offered now (UIC-08, RC-03; 2026-11-09 audit fix, user decision: idle queue). Outside a running turn a send
 * starts the turn and takes no supplement or interrupt; the target's own word (`delivery()`) may still take 下一轮再做 for a work
 * that has run before — a queue the next turn the person begins carries, without starting one. While a turn runs, the target's
 * own word decides every mode; without one only the default supplement is offered. Interrupting is never offered while nothing
 * runs, whatever the target says.
 */
export function composerDeliveries(running: boolean, offered: ComposerDelivery | undefined, unsupported: string): Readonly<Record<AgentSteerMode, ComposerChoice>> {
  const no: ComposerChoice = { available: false, reason: unsupported };
  if (!running) return { "next-boundary": { available: true }, interrupt: no, "after-run": offered?.["after-run"] ?? no };
  if (!offered) return { "next-boundary": { available: true }, interrupt: no, "after-run": no };
  return { "next-boundary": offered["next-boundary"], interrupt: offered.interrupt, "after-run": offered["after-run"] };
}

/** The delivery a send asks for, or why it cannot go: a mode the target does not take is refused with its reason, never sent as another. */
export function pickComposerDelivery(mode: AgentSteerMode, choices: Readonly<Record<AgentSteerMode, ComposerChoice>>): { mode: AgentSteerMode } | { refused: string } {
  const choice = choices[mode];
  return choice.available ? { mode } : { refused: choice.reason };
}

/**
 * One instance's generations (UIC-07): `next()` starts a generation and aborts the previous one; work begun in a generation that
 * is no longer the latest, or was let go, is dropped when it comes back (`apply` is not called). Mounting again, `refresh` and a
 * new query each start one.
 */
export function composerGenerations() {
  let current: AbortController | null = null;
  return {
    next(): AbortSignal { current?.abort(); current = new AbortController(); return current.signal; },
    end(): void { current?.abort(); current = null; },
    /** Runs `work` in a new generation and hands its result to `apply` only while that generation is still the latest. */
    async latest<T>(work: (signal: AbortSignal) => Promise<T>, apply: (value: T) => void, failed?: (error: unknown) => void): Promise<void> {
      const signal = this.next();
      try { const value = await work(signal); if (!signal.aborted) apply(value); }
      catch (error) { if (!signal.aborted) failed?.(error); }
    },
  };
}

/** CUI-03. WebKit may deliver the candidate-confirming Return *after* compositionend,
 * with neither isComposing nor 229. Use the input events' clock, local to this field.
 * An explicit chord, a different key or another edit ends that sequence. */
export function compositionTail() {
  const afterCompositionMs = 500;
  const tailKeys = new Set(["Enter", "Escape", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"]);
  let composing = false;
  let end: number | undefined;
  const recent = (at: number) => end !== undefined && at >= end && at - end < afterCompositionMs;
  return {
    active() { return composing; },
    start() { composing = true; end = undefined; },
    reset() { composing = false; end = undefined; },
    ended(at: number) { composing = false; end = at; },
    recent,
    isComposing(event: Pick<KeyboardEvent, "isComposing" | "keyCode" | "key" | "timeStamp" | "metaKey" | "ctrlKey" | "altKey">) {
      if (composing || event.isComposing || event.keyCode === 229 || event.key === "Process") return true;
      if (!event.metaKey && !event.ctrlKey && !event.altKey && tailKeys.has(event.key) && recent(event.timeStamp)) return true;
      if (end !== undefined && event.key !== "Shift" && event.key !== "Control" && event.key !== "Meta" && event.key !== "Alt" && event.key !== "CapsLock") end = undefined;
      return false;
    },
    enter(event: Pick<KeyboardEvent, "key" | "timeStamp" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">) {
      if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && recent(event.timeStamp)) return true;
      end = undefined;
      return false;
    },
    lineBreak(event: Pick<InputEvent, "inputType" | "timeStamp">) {
      // Some WebViews emit a final insertCompositionText after compositionend.
      if (event.inputType === "insertCompositionText") return false;
      const stop = (event.inputType === "insertParagraph" || event.inputType === "insertLineBreak") && recent(event.timeStamp);
      end = undefined;
      return stop;
    },
    bind(target: { addEventListener(type: string, listener: (event: Event) => void, options?: { signal?: AbortSignal }): void }, signal?: AbortSignal) {
      const options = signal ? { signal } : undefined;
      target.addEventListener("compositionstart", () => { composing = true; end = undefined; }, options);
      target.addEventListener("compositionend", (event) => { composing = false; end = event.timeStamp; }, options);
      target.addEventListener("focusout", () => { composing = false; end = undefined; }, options);
    },
  };
}

// The head script, the loader and the editor run in separate bundles. A field
// has one observer. A mounted field leaves the slot occupied with no handoff.
const guard = Symbol.for("molis-work:composer-composition");
type Field = HTMLTextAreaElement & { [guard]?: { tail: ReturnType<typeof compositionTail>; early: AbortController } | null };

function observe(field: Field, signal: AbortSignal, tail = compositionTail()) {
  field.addEventListener("compositionstart", tail.reset, { signal });
  field.addEventListener("compositionend", event => tail.ended(event.timeStamp), { signal });
  field.addEventListener("blur", tail.reset, { signal });
  field.addEventListener("beforeinput", event => {
    if (!event.isComposing && tail.lineBreak(event)) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, { capture: true, signal });
  return tail;
}

/** Bind during capture so the field itself receives this same compositionend. */
export function firstComposition(event: CompositionEvent) {
  const field = event.target;
  if (!(field instanceof HTMLTextAreaElement) || guard in field || !field.classList.contains("mw-composer__input")) return;
  const early = new AbortController();
  const tail = observe(field, early.signal);
  (field as Field)[guard] = { tail, early };
  field.addEventListener("keydown", key => {
    if (!composing(key) && tail.enter(key)) key.preventDefault();
  }, { signal: early.signal });
}

/** A new mount takes over the field's early events, never a previous recipient's. */
export function composerComposition(field: Field, signal: AbortSignal, tail = field[guard]?.tail) {
  field[guard]?.early.abort();
  field[guard] = null;
  signal.addEventListener("abort", () => { delete field[guard]; }, { once: true });
  return observe(field, signal, tail);
}
