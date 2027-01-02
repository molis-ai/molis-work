import { composerComposition } from "../composer-rules.js";
import { composerKey, composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { canDictateInto, voiceField } from "../voice-field.js";
import { composerMemory } from "./composer-state.js";
import type { ComposerHandle, ComposerOptions } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { COMPOSER_ASSET, composerFileEvents, replacesFile, type ComposerMount } from "./composer-state.js";

/**
 * `window.molisComposer`, as every page has it (in `workbench.js` and in the plugin frame's own script): the composer's program is
 * one shared file, `/assets/molis-work-composer.js`, that the browser fetches once and keeps, on the first mount of a document.
 *
 * - The call gives its handle at once, as the SDK says. Until the program is in, the page's first screen (`renderComposer()`)
 *   stays as drawn; `hold` locks it immediately and `focus` acts now. `attach` belongs to the same draft as a paste. Other calls wait and then run in order, and
 *   `destroy` before then means it never mounts. Once the program is in, a mount is the program's own, with nothing in between.
 * - A program that cannot be fetched leaves the first screen and says so in its status line, with send held; the page goes on.
 *   The next mount or explicit `ready()` call tries again.
 */

let program: Promise<ComposerMount> | undefined;
const pending = new WeakMap<HTMLElement, () => void>();

function load(): Promise<ComposerMount> {
  return program ??= new Promise<ComposerMount>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = new URL(COMPOSER_ASSET, document.baseURI).href;
    script.onload = () => globalThis.molisComposerProgram ? resolve(globalThis.molisComposerProgram) : reject();
    script.onerror = () => reject();
    document.head.append(script);
  }).catch(() => { program = undefined; throw COMPOSER_ASSET; });
}

function statusLine(root: HTMLElement, message: string) {
  const box = root.querySelector(".mw-composer__box") ?? root, line = document.createElement("div"), words = document.createElement("span");
  line.className = "mw-composer__status"; line.setAttribute("role", "status");
  words.textContent = message;
  line.append(words);
  box.querySelector(".mw-composer__status")?.remove();
  box.insertBefore(line, box.querySelector(".mw-composer__foot"));
  return line;
}

function molisComposer(root: HTMLElement, options: ComposerOptions): ComposerHandle {
  pending.get(root)?.();
  const ready = globalThis.molisComposerProgram;
  const field = root.querySelector<HTMLTextAreaElement>(".mw-composer__input");
  const memory = composerMemory(root, options, field);
  if (ready) return ready(root, options, memory).handle;
  const { state, edits } = memory;
  let handle: ComposerHandle | null = null, gone = false, edited = edits.edited ? field?.value : undefined;
  const first = new AbortController(), listener = { signal: first.signal };
  const composition = field ? composerComposition(field, first.signal) : undefined;
  // Keep a press with the visible edit until the ordinary sender can check it.
  // A different edit, destination or mount must never inherit that press.
  const button = root.querySelector<HTMLButtonElement>("[data-composer-send]");
  type Key = NonNullable<ReturnType<typeof composerKey>>;
  let intent: { key: Key; context?: string } | null = null, line: HTMLElement | undefined, running = false, failed = false;
  edits.observe(first.signal, refused => {
    if (first.signal.aborted || !field) return;
    field.toggleAttribute("data-draft-kept", !refused);
    if (refused && !failed && !intent) line = statusLine(root, options.labels.unsaved);
  });
  const reset = () => {
    intent = null; line?.remove(); line = undefined;
    if (button) button.disabled = failed || !edited?.trim() || !!field?.disabled || !!state.waitingFiles?.length;
  };
  if (edited !== undefined) reset();
  const press = (key: Key) => {
    if (!button || button.disabled || !edited || field?.disabled) return;
    intent = { key, context: options.sendContext?.() };
    if (document.activeElement === button) field?.focus({ preventScroll: true });
    button.disabled = true;
    line = statusLine(root, options.labels.sendingText);
  };
  window.addEventListener("pagehide", reset, listener);
  field?.addEventListener("input", () => { edited = field.value; edits.save(edited); reset(); }, listener);
  field?.addEventListener("keydown", event => {
    if (composing(event)) return;
    if (composition?.enter(event)) return event.preventDefault();
    const key = composerKey(event, options.submitKeys !== false);
    if (key) { event.preventDefault(); press(key); }
  }, listener);
  button?.addEventListener("click", () => press("send"), listener);
  const attach: ComposerHandle["attach"] = (files, replacing) => {
    if (!options.attachments) return;
    // A box that has turned to another receiver takes nothing more; what it was given can still be taken off its draft.
    const given = gone ? [] : files;
    if (handle) return handle.attach(given, replacing);
    if (replacing?.length) state.waitingFiles = state.waitingFiles?.filter(file => !replacesFile(file, replacing));
    if (gone) return;
    (state.waitingFiles ??= []).push(...given);
    reset();
  };
  if (field && options.attachments) composerFileEvents(root.querySelector(".mw-composer__box") ?? root, field, first.signal, attach);
  const waiting: (() => void)[] = [];
  let loading: Promise<void> | undefined;
  let cancel!: () => void;
  const closed = new Promise<never>((_resolve, reject) => { cancel = () => reject(new DOMException("Input closed", "AbortError")); });
  void closed.catch(() => {});
  const prepare = (): Promise<void> => {
    if (gone) return closed;
    if (handle) return handle.ready();
    return loading ??= Promise.race([load().then((mount) => {
      if (gone) throw new DOMException("Input closed", "AbortError");
      first.abort(); pending.delete(root);
      const range = field && [field.selectionStart, field.selectionEnd, field.selectionDirection] as const;
      const mounted = mount(root, options, memory, composition);
      handle = mounted.handle;
      if (edited !== undefined && field && range) field.setSelectionRange(...range);
      for (const call of waiting.splice(0)) call();
      const pressed = intent; intent = null;
      if (pressed && root.isConnected && field?.value === edited && pressed.context === options.sendContext?.()) {
        void mounted.send(pressed.key === "after-run" ? pressed.key : undefined);
      }
    }), closed]).catch(error => {
      if (!gone) {
        failed = true; reset();
        statusLine(root, options.labels.unavailable.split("{name}").join(options.labels.input));
      }
      throw error;
    }).finally(() => { loading = undefined; });
  };
  void prepare().catch(() => {});
  const later = <Name extends Exclude<keyof ComposerHandle, "landed" | "put">>(name: Name) => (...args: Parameters<ComposerHandle[Name]>) => {
    const run = () => (handle![name] as (...given: typeof args) => void)(...args);
    if (handle) return run();
    if (intent && (name === "insert" || name === "hold" || (name === "refresh" && args[0] !== "lines") ||
        (name === "setRunning" && args[0] !== running))) reset();
    if (name === "setRunning") running = Boolean(args[0]);
    waiting.push(run);
  };
  const destroy = () => {
    if (gone) return;
    gone = true; cancel();
    if (handle) { handle.destroy(); return; }
    waiting.length = 0; void edits.flush(); first.abort(); line?.remove();
    if (pending.get(root) === destroy) pending.delete(root);
    if (edited !== undefined && field) state.selection = { text: edited, range: [field.selectionStart, field.selectionEnd, field.selectionDirection] };
    if (field) { field.value = ""; field.disabled = false; }
  };
  memory.onRemoval(first.signal, destroy);
  pending.set(root, destroy);
  return {
    ready: prepare,
    setRunning: later("setRunning"), refresh: later("refresh"), insert: later("insert"), attach,
    hold(reason) {
      if (gone) return;
      if (!handle) {
        if (field) field.disabled = Boolean(reason);
        if (reason) root.querySelectorAll<HTMLButtonElement | HTMLSelectElement>("button, select").forEach(control => { control.disabled = true; });
      }
      later("hold")(reason);
    },
    // Called after `ready()`, so the program is in.
    ...(options.sources ?? options.kind === "ai" ? { put: (references) => handle!.put!(references) } satisfies Pick<ComposerHandle, "put"> : {}),
    materials: () => handle ? handle.materials() : [],
    files: () => handle ? handle.files() : state.waitingFiles ?? [],
    focus: () => { if (handle) handle.focus(); else root.querySelector<HTMLElement>(".mw-composer__input")?.focus(); },
    // Only the program holds messages, and it draws the line this is answered from.
    landed: (id) => handle?.landed?.(id),
    destroy,
  };
}

export function installComposerLoader() {
  window.molisComposer ??= molisComposer;
  // A picture larger (`window.molisPicture`) is drawn by the composer's program; a page or frame that shows sent pictures without a
  // composer of its own (the composer of a plugin's frame lives in the parent) fetches the program first. Nothing opens if it cannot.
  window.molisPicture ??= (opener, picture) => { void load().then(() => globalThis.molisPictureProgram?.(opener, picture), () => undefined); };
  // Dictation into a field that is not the shared input (120-2): the strip is part of the composer's program too. A plugin's frame has its
  // own `molisDictate`, which asks this document for the strip.
  window.molisVoiceStrip ??= field => load().then(() => globalThis.molisVoiceStripProgram?.(field) ?? null, () => { field.done(); return null; });
  window.molisDictate ??= (field, { signal } = {}) => {
    if (!canDictateInto(field) || signal?.aborted) return;
    const life = new AbortController(), done = () => life.abort(), { mark, insert } = voiceField(field, life.signal, done);
    signal?.addEventListener("abort", done, { once: true, signal: life.signal });
    void window.molisVoiceStrip?.({ mark, insert, done, place: () => field.getBoundingClientRect() }).then(strip => {
      if (life.signal.aborted) strip?.close(); else life.signal.addEventListener("abort", () => strip?.close(), { once: true });
    });
  };
  // A picture drawn as `[data-mw-picture]` (a file preview's) opens larger by the same dialog, named by its image's text.
  document.addEventListener("click", (event) => {
    const opener = (event.target as Element).closest?.<HTMLElement>("[data-mw-picture]"), image = opener?.querySelector("img");
    if (image) window.molisPicture?.(opener!, { src: image.currentSrc || image.src, title: image.alt });
  });
}
