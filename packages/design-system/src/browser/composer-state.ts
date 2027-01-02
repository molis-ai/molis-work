import { isActionRecovery, type ActionRecovery } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentSteerMode } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { ComposerMaterial, ComposerPickItem } from "@molis-ai/molis-work-contracts/platform/composer";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { SearchHit } from "@molis-ai/molis-work-contracts/services/search";
import type { ImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import type { ComposerChoiceMention, ComposerDraftAdapter, ComposerFileFact, ComposerHandle, ComposerHeldMessage, ComposerMention, ComposerOptions, ComposerOutcome, ComposerPut, ComposerReference } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { formatMessage, type MwComposerLabels, type MwComposerStatus } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ComposerMenuSource, Fill } from "../composer-parts.js";
import { composerDeliveries, composerDraft, composerDraftKey, composerGenerations, pickComposerDelivery, staleComposerDrafts } from "../composer-rules.js";
import { editedInput } from "../unsaved-inputs.js";

/**
 * One mounted composer's state, shared by the parts of the page program (browser/composer.ts and its composer-*.ts helpers):
 * what it knows now, the elements it draws into, and the few calls the parts make on each other. One object per mount; a new
 * mount makes a new one, so nothing of an old generation is reached through it once its `signal` is aborted.
 */

export type Request = <T>(url: string, init: { body?: unknown; signal?: AbortSignal }) => Promise<T>;
export interface ComposerPickedMaterial {
  readonly title: string;
  readonly from: string;
  readonly material: ComposerMaterial;
}
export interface ComposerParentPickerRequest {
  readonly mode: "sources" | "mention";
  readonly layer: "ai" | "plain";
  readonly query?: string;
  readonly near?: { readonly kind: string; readonly id: string } | null;
  readonly anchor?: { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
  readonly labels?: { readonly searching?: string; readonly nothing?: string; readonly unavailable?: string; readonly title?: string };
}
export type ComposerParentPicker = (request: ComposerParentPickerRequest, signal?: AbortSignal) => Promise<ComposerPickedMaterial | null>;
/**
 * One row of the strip. `key` names it while it lives, so the row keeps its element through its states (VUX-18); `file` is what was
 * added, kept for 重试 (`retry`: the page could not read it this time, so trying again may help); `thumb` is a picture's own preview.
 */
export type Item = { key: string; title: string; state: "reading" | "attached" | "failed"; reason?: string; material?: ComposerMaterial; from?: string;
  file?: File; reading?: AbortController; release?: () => void; retry?: boolean; thumb?: string; meta?: string; excerpt?: string };
let keys = 0;
/** A new row's key, unique in the document. */
export const itemKey = () => `f${++keys}`;
/** Uploads belong to a row, including while it waits for a receipt. */
export function letGo(items: readonly Item[]) {
  for (const item of items) {
    if (item.thumb) { URL.revokeObjectURL(item.thumb); delete item.thumb; }
    item.reading?.abort();
    const release = item.release;
    delete item.release;
    release?.();
  }
}
export type Source = ComposerMenuSource & { capability_id: string; provider_id: string };
export type Status = MwComposerStatus | undefined;
type AiOptions = Extract<ComposerOptions, { kind: "ai" }>;
type Check = () => Promise<"sent" | "not-sent" | "unknown">;

export interface EditorSnapshot {
  text: string;
  items: Item[];
  selection: [number, number, HTMLTextAreaElement["selectionDirection"]];
  delivery: AgentSteerMode;
  requestId: string;
  failure?: string;
  callId?: string;
  /** The id its words have in the draft owner's `held` list. */
  kept?: string;
}
export interface Composer {
  readonly root: HTMLElement; readonly shell: HTMLElement; readonly box: HTMLElement; readonly field: HTMLTextAreaElement; readonly id: string;
  readonly options: ComposerOptions; readonly labels: MwComposerLabels; readonly ai: AiOptions | null;
  readonly signal: AbortSignal; readonly queries: ReturnType<typeof composerGenerations>; readonly fill: Fill; readonly lang: string | undefined;
  readonly offersSources: boolean;
  readonly toolsInAdd: boolean;
  requirement?: HTMLElement;
  delivery: AgentSteerMode; running: boolean; phase: "" | "sending" | "failed" | "unknown"; failure: string; callId?: string; recovery?: ActionRecovery; check: Check | null; requestId: string;
  heldDrafts: EditorSnapshot[]; items: Item[]; note: Status; unsaved: boolean; restored: string; stopping: boolean; pausing: boolean;
  /** The person is dictating (composer-voice.ts): nothing is sent until the words are in or let go. */
  dictating?: true;
  /** Why the page holds the composer now (`hold`), or "". */
  held: string;
  sources: Source[] | "unavailable" | undefined; picking: { source: Source; query: string; found?: ComposerPickItem[] | string } | null;
  /**
   * `@` typed at `at` in the text: what the system search, or the page's own `mentions`, found for the words after it; `taking` while a
   * chosen row of the page's own is being taken (`ComposerMention.take`).
   */
  mention: { at: number; query: string; found?: readonly (SearchHit | ComposerMention | ComposerChoiceMention)[] | string; taking?: true } | null;
  shownCommands?: ComposerOptions["commands"];
  typed: string; open: HTMLElement | null; painted: string; paintedStrip?: string;
  /** Draws the parts again (composer-view.ts). */
  paint(controls?: boolean): void;
  /** Closes the open menu (composer-menus.ts). */
  close(refocus?: boolean): void;
  /** Draws an open ＋ menu's rows again, for the controls the page has now. */
  redrawAdd(): void;
}

export const mac = /Mac|iP(hone|ad|od)/.test(navigator.platform);
export const http = () => (globalThis as { molisWorkRequest?: Request & { text?: (error: unknown, fallback?: string) => string } }).molisWorkRequest;
const requestErrorText = (error: unknown, fallback: string): string => http()?.text?.(error, fallback) || fallback;
const errorCallId = (error: unknown): string | null => {
  const id = (error as { callId?: unknown } | null)?.callId;
  return typeof id === "string" && id !== "" ? id : null;
};
const errorCode = (error: unknown): string | null => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code !== "" ? code : null;
};
export const route = (path: string) => (document.body.dataset.routePrefix || "") + path;
export const parentPicker = () => (globalThis as { molisComposerSourcePicker?: ComposerParentPicker }).molisComposerSourcePicker;
export const storage = () => localStorage;

/** What a mount knows before anything is drawn: its options and how it words things. */
export type ComposerBasics = Pick<Composer, "options" | "labels" | "ai" | "fill" | "lang" | "offersSources" | "toolsInAdd">;
export function composerBasics(options: ComposerOptions, toolsInAdd = false): ComposerBasics {
  const lang = document.documentElement.lang || undefined;
  const fill: Fill = (text, values) => formatMessage(text, Object.entries(values).map(([name, value]) => ({ name, kind: "text", text: value })), lang);
  const ai = options.kind === "ai" ? options : null;
  return { options, labels: options.labels, ai, fill, lang, offersSources: options.sources ?? Boolean(ai), toolsInAdd };
}

/** The state a new mount starts with; the parts fill in `paint` and `close`. */
export function composerState(basics: ComposerBasics, root: HTMLElement, signal: AbortSignal, id: string): Composer {
  const shell = root.querySelector<HTMLElement>(".mw-composer")!;
  return {
    ...basics, root, shell, box: shell.querySelector<HTMLElement>(".mw-composer__box")!, field: shell.querySelector<HTMLTextAreaElement>(".mw-composer__input")!, id,
    signal, queries: composerGenerations(),
    delivery: "next-boundary", running: false, phase: "", failure: "", check: null, requestId: "", heldDrafts: [], items: [], note: undefined, unsaved: false, restored: "", stopping: false, pausing: false, held: "",
    sources: undefined, picking: null, mention: null, typed: "", open: null, painted: "",
    paint: () => undefined, close: () => undefined, redrawAdd: () => undefined,
  };
}

export const attached = (c: Composer) => c.items.filter((item) => item.state === "attached" && item.material).map((item) => item.material!);
export const blocked = (c: Composer) => c.items.some((item) => item.state !== "attached");
export const busy = (c: Composer) => c.phase === "sending" || c.phase === "unknown";
/** Words, a read attachment, what the page itself sends along, or a command chip (its prompt is the task, even with nothing typed after it). */
export const sendable = (c: Composer) => !c.held && !c.dictating && !busy(c) && !blocked(c) && (c.field.value.trim() !== "" || attached(c).length > 0 || Boolean(c.options.carries?.()) || Boolean(c.options.chip?.()));

function owner(root: HTMLElement, options: ComposerOptions) {
  const { draft } = options;
  return !draft ? null : "adapter" in draft ? draft.adapter : composerDraftKey({
    project: document.body.dataset.projectId || "home",
    install: root.closest<HTMLElement>("[data-plugin-owner]")?.dataset.pluginOwner || document.body.dataset.pluginId || "workbench",
    entry: options.entry, conversation: draft.conversation,
  });
}

/** One pending edit and one timer for the first screen and the loaded editor.
 * Mounting the program must never re-save an older edit over another window's. */
function composerEdits(document: Document, key: ReturnType<typeof owner>, state: Kept) {
  const local = typeof key === "string" ? composerDraft(() => localStorage, key) : null;
  const adapter = typeof key === "string" ? null : key;
  let timer = 0, pending: string | undefined, edited = false;
  // Save status belongs to this draft even if its editor is no longer mounted when the receipt arrives.
  const refused = (failed: boolean) => { state.unsaved = failed; state.saveStatus?.(failed); };
  const track = (save: Promise<void>) => {
    // Only the latest write owns the indicator. Each caller still needs its own receipt.
    const finish = (saved: boolean): boolean => {
      if (state.writing === current) {
        state.writing = undefined;
        refused(!saved);
      }
      return saved;
    };
    const current = save.then(() => finish(true), () => finish(false));
    state.writing = current;
    return current;
  };
  const write = (text: string, sent = false) => {
    if (local) { refused(!local.write(text)); return; }
    if (!adapter) return;
    const send = async () => sent && adapter.sent ? adapter.sent() : adapter.write(text);
    // An owner with its own queue must see the submitted edit before submit captures its revision.
    const prior = state.writing;
    return track(prior && !adapter.serializesWrites ? prior.then(send) : send());
  };
  const flush = () => {
    clearTimeout(timer);
    if (pending === undefined) return state.writing;
    const text = pending; pending = undefined;
    return write(text);
  };
  const discard = () => { clearTimeout(timer); pending = undefined; };
  // Reconnection or a Send receipt may arrive before the interrupted write has finished failing.
  const retry = async (signal: AbortSignal) => {
    await state.writing;
    if (signal.aborted || pending !== undefined || state.writing) return;
    const save = adapter?.retryWrite?.();
    if (save) track(save);
  };
  return {
    local, adapter, flush, discard, retry,
    get edited() { return edited; },
    observe(signal: AbortSignal, update: (failed: boolean) => void) {
      state.saveStatus = update;
      signal.addEventListener("abort", () => { if (state.saveStatus === update) delete state.saveStatus; }, { once: true });
      window.addEventListener("pagehide", flush, { signal });
      if (adapter?.retryWrite || adapter?.onReconnect) {
        const resume = () => void retry(signal);
        window.addEventListener("online", resume, { signal });
        adapter.onReconnect?.(resume, signal);
      }
      saveOnDraftFlush(document, flush, signal);
      if (state.unsaved) update(true);
    },
    save(text: string) {
      edited = true; pending = text; clearTimeout(timer);
      timer = window.setTimeout(flush, 500);
    },
    clear(sent: boolean) { edited = true; discard(); void write("", sent); },
  };
}

export type Submitted = EditorSnapshot & { revision: number };
export type Kept = Pick<Composer, "heldDrafts" | "recovery" | "delivery" | "items" | "phase" | "failure" | "callId" | "check" | "requestId"> & {
  revision: number; submitted?: Submitted; selection?: { text: string; range: EditorSnapshot["selection"] };
  recoveredText?: string; save?: () => void;
  unsaved?: boolean; saveStatus?: (failed: boolean) => void;
  current?: Composer; waitingFiles?: File[]; writing?: Promise<boolean>; heldRead?: true;
};
const roots = new WeakMap<HTMLElement, { local: Map<string, Kept>; owned: WeakMap<ComposerDraftAdapter, Kept> }>();

/** The loader owns the slot from the first edit. The lazy program receives
 * this exact slot. Files and selection never enter persistent storage. */
export function composerMemory(root: HTMLElement, options: ComposerOptions, field: HTMLTextAreaElement | null) {
  let here = roots.get(root);
  const first = !here;
  if (!here) roots.set(root, here = { local: new Map(), owned: new WeakMap() });
  const key = owner(root, options);
  const prior = typeof key === "string" ? here.local.get(key) : key && here.owned.get(key);
  const state: Kept = prior ?? { delivery: "next-boundary", heldDrafts: [], items: [], phase: "", failure: "", check: null, requestId: "", revision: 0 };
  if (!prior) {
    if (typeof key === "string") here.local.set(key, state);
    else if (key) here.owned.set(key, state);
  }
  const { local } = here, document = root.ownerDocument;
  const edits = composerEdits(document, key, state);
  // Only the first mount owns edits made in the server-rendered field. A later
  // mount of this root can be a different conversation or a different recipient.
  if (first && key && field && editedInput(field)) edits.save(field.value);
  // The document sweep removes stored drafts. Retire their in-memory owners
  // before teardown can flush a pending edit back into the removed installation.
  function onRemoval(signal: AbortSignal, close: () => void) {
    if (typeof key !== "string") return;
    document.addEventListener("molis-work:plugins-changed", (event) => {
      const project = document.body.dataset.projectId || "home";
      for (const install of (event as CustomEvent<{ gone?: string[] }>).detail?.gone ?? []) {
        const removed = staleComposerDrafts(local.keys(), { project, install });
        for (const old of removed) {
          local.get(old)!.submitted = undefined;
          local.delete(old);
        }
        if (removed.includes(key)) { edits.discard(); close(); }
      }
    }, { capture: true, signal });
  }
  return { state, edits, onRemoval };
}

/**
 * The hand-over between the composer's two scripts: `composer-loader.ts` (in every page's own script, the public
 * `window.molisComposer`) fetches the program from `COMPOSER_ASSET`, and the program (`composer.ts`) leaves its mount here.
 * Nothing else reads it; pages call `window.molisComposer`.
 */

export const COMPOSER_ASSET = "/assets/molis-work-composer.js";

export type ComposerMount = (root: HTMLElement, options: ComposerOptions, memory: ReturnType<typeof composerMemory>, composition?: ImeGuard) => { handle: ComposerHandle; send(mode?: "after-run"): Promise<void> };

/** A framed page can return file facts instead of the original File object. */
export const replacesFile = (file: File, replacing: readonly ComposerFileFact[]) =>
  replacing.some(one => one === file || (one.name === file.name && one.size === file.size && one.type === file.type && one.lastModified === file.lastModified));

/**
 * Files off one draft again (`attach`'s `replacing`), also while the box is another receiver's. A message on its way keeps its own; one
 * that came back unsent, and was put aside for newer words, lets go of the very files that were given.
 */
export function takeOff(state: Kept, replacing: readonly ComposerFileFact[]): void {
  const off = (item: Item, given: (file: File) => boolean) => Boolean(item.file && given(item.file)) && !state.submitted?.items.includes(item);
  const gone = [...state.items.filter(item => off(item, file => replacesFile(file, replacing))),
    ...state.heldDrafts.flatMap(({ items }) => items.filter(item => off(item, file => replacing.includes(file))))];
  if (!gone.length) return;
  letGo(gone);
  for (const draft of [state, ...state.heldDrafts]) draft.items = draft.items.filter(item => !gone.includes(item));
  state.requestId = "";
  state.current?.paint();
}

/** Clipboard and drop data are readable only during the event, even when the
 * shared program has not arrived. Text-only paste keeps its native undo. */
export function composerFileEvents(box: HTMLElement, field: HTMLTextAreaElement, signal: AbortSignal, take: (files: File[]) => void) {
  const receive = (event: Event, data: DataTransfer | null) => {
    if (!data?.files.length) return;
    event.preventDefault();
    if (!field.disabled) take([...data.files]);
  };
  box.addEventListener("dragover", event => { if (event.dataTransfer?.types.includes("Files")) event.preventDefault(); }, { signal });
  box.addEventListener("drop", event => receive(event, event.dataTransfer), { signal });
  field.addEventListener("paste", event => receive(event, event.clipboardData), { signal });
}

declare global {
  /** The composer's program, once `/assets/molis-work-composer.js` has run in this document. */
  var molisComposerProgram: ComposerMount | undefined;
  /** The program's picture dialog (`picture.ts`), which `window.molisPicture` opens once the program is in. */
  var molisPictureProgram: ((opener: HTMLElement, picture: { src: string; title: string; close?: string }) => void) | undefined;
  /** The program's dictation strip (`voice-strip.ts`), which `window.molisDictate` opens once the program is in. */
  var molisVoiceStripProgram: ((field: import("../voice-port.js").VoiceStripField) => import("../voice-port.js").VoiceStrip | null) | undefined;
}

export function retainComposer(c: Composer, state: Kept) {
  const pictures = (mount: Composer) => {
    for (const item of state.items) if (!item.thumb && item.file?.type.startsWith("image/") && (item.state === "attached" || mount.options.attachments?.pictures)) {
      item.thumb = URL.createObjectURL(item.file);
    }
  };
  state.current = c;
  pictures(c);
  // A send that failed while this draft was not mounted keeps its text here so returning restores it even if the draft was cleared.
  let recovered = false;
  if (state.recoveredText !== undefined) {
    const text = state.recoveredText;
    delete state.recoveredText;
    if (!c.field.value) {
      c.field.value = text;
      if (state.selection?.text === text) { c.field.setSelectionRange(...state.selection.range); state.selection = undefined; }
      window.molisFit?.(c.field);
      recovered = true;
    }
  }
  const retain = <Key extends keyof Kept>(name: Key) => Object.defineProperty(c, name, { get: () => state[name], set: (value: Kept[Key]) => { state[name] = value; } });
  for (const name of ["heldDrafts", "delivery", "items", "phase", "failure", "callId", "recovery", "check", "requestId"] as const) retain(name);
  return {
    recovered,
    current: () => state.current,
    submitted: () => state.submitted,
    /** The owner's held messages join this document's own once, on the draft's first mount. */
    readHeld(read: () => Promise<readonly ComposerHeldMessage[]>, failed: () => void) {
      if (state.heldRead) return;
      state.heldRead = true;
      void read().then((messages) => {
        const found = messages.filter(({ id }) => ![state.submitted, ...state.heldDrafts].some((one) => one?.kept === id));
        // Files went with the page they were in. What is left is a new message, not a retry of that send.
        state.heldDrafts.unshift(...found.map(({ id, text }): EditorSnapshot => ({ text, items: [], selection: [text.length, text.length, "none"], delivery: "next-boundary", requestId: "", kept: id })));
        if (found.length) state.current?.paint();
      }, () => { delete state.heldRead; failed(); });
    },
    restore(text: string) {
      if (state.selection?.text === text) c.field.setSelectionRange(...state.selection.range);
      state.selection = undefined;
    },
    recover(saved: EditorSnapshot) {
      state.items = saved.items; state.delivery = saved.delivery; state.requestId = saved.requestId;
      const current = state.current;
      if (!current) {
        state.recoveredText = saved.text;
        state.selection = { text: saved.text, range: saved.selection };
        return;
      }
      delete state.recoveredText;
      pictures(current);
      current.field.value = saved.text; current.field.setSelectionRange(...saved.selection);
      window.molisFit?.(current.field);
    },
    revision: () => state.revision,
    edit: () => { state.revision += 1; },
    save: () => { state.save?.(); },
    remember: (submitted?: Submitted) => { state.submitted = submitted; },
    release() {
      if (state.current !== c) return;
      state.current = undefined;
      delete state.save;
      // Blob URLs are scoped to the visible mount. A retained File can create
      // another on return without keeping a global URL for a closed view.
      const held = new Set([...state.items, ...(state.submitted?.items ?? []), ...state.heldDrafts.flatMap(saved => saved.items)]);
      if (!c.options.draft) {
        state.submitted = undefined;
        letGo([...held]);
        return;
      }
      for (const item of held) if (item.thumb) { URL.revokeObjectURL(item.thumb); delete item.thumb; }
      const { value, selectionStart, selectionEnd, selectionDirection } = c.field;
      state.selection = value ? { text: value, range: [selectionStart, selectionEnd, selectionDirection] } : undefined;
      for (const item of held) if (item.state === "reading") Object.assign(item, { state: "failed", retry: true, reason: c.fill(c.labels.retryFile, { name: item.title }) });
    },
  };
}
export type ComposerRetained = ReturnType<typeof retainComposer>;

/** What a reference names: the same one is not put on a strip twice. */
export const referenceKey = ({ subject, pin, range }: MaterialRef) => JSON.stringify([subject.kind, subject.id, pin, range ?? null]);

/**
 * References from elsewhere in the workbench, onto the strip of one draft (`ComposerHandle.put`). It works on the draft's own state, so
 * it lands there also while the box is another receiver's; `refused` says why the draft takes nothing now.
 */
export function putReferences(state: Kept, references: readonly ComposerReference[], refused?: string): ComposerPut {
  const added: Item[] = [], there = new Set(state.items.flatMap(({ material }) => material && material.kind !== "attachment" ? [referenceKey(material.ref)] : []));
  if (!refused) for (const { from, ...material } of references) {
    const key = referenceKey(material.ref);
    if (there.has(key)) continue;
    there.add(key);
    added.push({ key: itemKey(), title: material.title, state: "attached", ...(from ? { from } : {}), material });
  }
  const change = () => { state.requestId = ""; state.current?.paint(); };
  if (added.length) { state.items = [...state.items, ...added]; change(); }
  return {
    added: added.length, ...(refused ? { refused } : {}),
    undo() {
      const mine = (item: Item) => added.includes(item) && !state.submitted?.items.includes(item);
      if (![state, ...state.heldDrafts].some(({ items }) => items.some(mine))) return;
      state.items = state.items.filter(item => !mine(item));
      // A message that came back unsent, and was put aside for newer words, still carries them.
      for (const held of state.heldDrafts) held.items = held.items.filter(item => !mine(item));
      change();
    },
  };
}

/**
 * Drafts (specs/unified-input-voice/implementation-plan.md §3.4): the platform's on this machine, keyed by project, installation,
 * entry and conversation and written at most every 500ms, or the owner's own through its adapter. A draft is put back only into an
 * empty box, with a line saying when it was written; storage that refuses is said in the status line and the text stays.
 */

export interface ComposerDrafts {
  load(): void; save(): void; clear(): void; stop(): void; sent(revision: number): boolean;
  /** Keeps a message the box no longer holds with its draft's owner, and lets it go once it was sent. */
  keep(message: EditorSnapshot): void; drop(message: EditorSnapshot): void;
  /** A held message is in the box again: it is saved as the draft before the held list lets it go. */
  takenBack(message: EditorSnapshot): void;
}

export function composerDrafts(c: Composer, retained: ComposerRetained, edits: ReturnType<typeof composerMemory>["edits"]): ComposerDrafts {
  const { options, signal, field } = c;
  const loadedAt = retained.revision();
  const restore = (text: string, at?: string) => {
    if (signal.aborted || edits.edited || retained.revision() !== loadedAt || !text.trim() || field.value.trim()) return;
    if (options.newDraftOnSend && retained.submitted()?.revision === loadedAt) return;
    field.value = text;
    retained.restore(text);
    window.molisFit?.(field);
    c.restored = at ? formatMessage("{time}", [{ name: "time", kind: "date", at, style: "relative" }], c.lang) : "";
    c.paint();
    field.dispatchEvent(new CustomEvent("molis-work:composer-draft-restored"));
  };
  // A box whose draft is kept is not text a page reload would lose (language switch, `unsaved-inputs.ts`), until its storage refuses.
  // Held messages count with it: one its owner cannot keep would be lost too.
  const mark = () => { if (!signal.aborted) field.toggleAttribute("data-draft-kept", !!options.draft && !c.unsaved && c.heldDrafts.every((one) => one.kept || !one.text.trim())); };
  const refused = (now: boolean) => { if (!signal.aborted && c.unsaved !== now) { c.unsaved = now; mark(); c.paint(); } };
  const { local, adapter } = edits;
  const held = options.newDraftOnSend ? adapter?.held : undefined;
  mark();
  edits.observe(signal, refused);
  const clear = (sent = false) => {
    c.restored = ""; retained.edit(); edits.clear(sent);
  };
  const keep = (message: EditorSnapshot) => {
    if (held && !message.kept && message.text.trim()) {
      const id = message.kept = message.requestId || crypto.randomUUID();
      held.keep({ id, text: message.text }).catch(() => { message.kept = undefined; refused(true); mark(); });
    }
    mark();
  };
  const drop = (message: EditorSnapshot) => {
    if (held && message.kept) { held.drop(message.kept).catch(() => refused(true)); message.kept = undefined; }
    mark();
  };
  const save = () => {
    // These words take the draft's place: a message still on its way moves to the held list until its answer.
    const sending = options.newDraftOnSend && retained.submitted();
    if (sending) keep(sending);
    retained.edit(); edits.save(field.value);
  };
  return {
    save, keep, drop,
    takenBack(message) {
      save();
      void edits.flush()?.then(saved => { if (saved) drop(message); });
    },
    load() {
      if (held) retained.readHeld(held.read, () => refused(true));
      if (edits.edited) { retained.edit(); window.molisFit?.(field); return; }
      if (local) { const draft = local.read(); if (draft === false) refused(true); else if (draft) restore(draft.text, draft.at); }
      else adapter?.read(signal).then((text) => restore(text), () => refused(true));
    },
    /** The text was sent or thrown away: the draft goes too. */
    clear: () => clear(),
    sent(revision) {
      if (retained.revision() !== revision) { void edits.retry(signal); return false; }
      clear(true); return true;
    },
    stop: edits.flush,
  };
}

/**
 * Sending (§3.2, §3.5): one send per request. It locks the button until it settles and carries one `request_id`, kept for a retry
 * of the same text and dropped once the text changes. Only `sent` clears the box, of what that Send carried (words typed and files
 * added while it was on its way stay); `failed` keeps everything and marks the
 * materials the target could not read; `unknown` offers 查一下 instead of another send. An outcome settles only its original draft and selections.
 * Attachments go to the page's own upload; each row says how it went.
 */

export interface ComposerSender {
  restore(): void;
  send(mode?: AgentSteerMode): Promise<void>; confirm(): Promise<void>; upload(files: Iterable<File>): Promise<void>;
  /** Reads a row that failed in a way trying again may mend, in the same row. */
  retry(key: string): Promise<void>;
}

export function composerSender(c: Composer, drafts: ComposerDrafts, retained: ComposerRetained): ComposerSender {
  const { options, labels, signal, field } = c;
  const values = () => Object.fromEntries((options.controls ?? []).flatMap((control) => {
    const node = c.shell.querySelector<HTMLElement>(`[data-composer-control="${CSS.escape(control.id)}"]`);
    if (control.kind === "select") return [[control.id, (node as HTMLSelectElement | null)?.value ?? control.value]];
    if (control.kind === "toggle") return [[control.id, (node?.getAttribute("aria-pressed") ?? String(control.on)) === "true" ? "on" : "off"]];
    return [];
  }));
  // What the last Send carried: words and files added while it was on its way are not its, and stay.
  const snapshot = (): EditorSnapshot => ({
    text: field.value, items: c.items.slice(), selection: [field.selectionStart, field.selectionEnd, field.selectionDirection],
    delivery: c.delivery, requestId: c.requestId,
  });
  function settle(outcome: ComposerOutcome, submitted: NonNullable<ReturnType<typeof retained.submitted>>) {
    if (retained.submitted() !== submitted) return;
    if (outcome.state !== "unknown") retained.remember();
    const current = retained.current();
    c.phase = ""; c.check = null; c.callId = undefined;
    if (!options.newDraftOnSend && outcome.state !== "sent" && current && !current.field.value && retained.revision() === submitted.revision) {
      current.field.value = submitted.text; window.molisFit?.(current.field);
    }
    if (outcome.state === "sent") {
      letGo(options.newDraftOnSend ? submitted.items : c.items.filter((item) => submitted.items.includes(item)));
      c.items = c.items.filter((item) => !submitted.items.includes(item));
      if (retained.revision() === submitted.revision) { c.requestId = ""; c.delivery = "next-boundary"; }
      drafts.drop(submitted);
      const cleared = drafts.sent(submitted.revision);
      if (cleared && current?.field.value === submitted.text) { current.field.value = ""; window.molisFit?.(current.field); }
      const receipt = outcome.receipt, ai = c.ai;
      if (current) current.note = receipt && ai ? receipt.replayed ? { caption: labels.notice, text: ai.labels.replayed }
        : receipt.delivered === "queued" ? { caption: labels.notice, text: ai.labels.queued } : undefined : undefined;
    } else if (outcome.state === "failed") {
      c.phase = "failed"; c.failure = outcome.message; c.callId = outcome.call_id; c.recovery = outcome.recovery;
      for (const { index, reason } of outcome.unreadable ?? []) {
        const item = submitted.items[index];
        if (item && (options.newDraftOnSend || c.items.includes(item))) Object.assign(item, { state: "failed", reason });
      }
      if (options.newDraftOnSend) {
        if (retained.revision() === submitted.revision && !c.items.length) { retained.recover(submitted); retained.save(); }
        else {
          submitted.failure = outcome.feedback === "page" ? labels.notSent : outcome.message || labels.notSent;
          submitted.callId = outcome.feedback === "page" ? undefined : outcome.call_id;
          c.heldDrafts.push(submitted); drafts.keep(submitted); c.phase = "";
        }
      }
      if (outcome.feedback === "page" || outcome.unreadable?.length) c.phase = "";
    } else { c.phase = "unknown"; c.check = outcome.check; }
    current?.paint();
  }
  return {
    restore() {
      if (busy(c) || !c.heldDrafts.length || signal.aborted) return;
      const previous = c.heldDrafts.pop()!;
      if (field.value || c.items.length) {
        const now = snapshot();
        c.heldDrafts.unshift(now); drafts.keep(now);
      }
      retained.recover(previous);
      c.phase = ""; c.note = undefined;
      drafts.takenBack(previous); c.paint(); field.focus({ preventScroll: true });
    },
    async send(mode) {
      if (signal.aborted || busy(c) || mode && !c.ai) return;
      c.note = undefined;
      if (blocked(c)) return c.paint();
      if (!sendable(c)) return;
      const missing = options.required?.();
      if (missing) {
        if (typeof missing === "string") c.note = { caption: labels.notice, text: missing, tone: "attention" };
        c.paint();
        if (typeof missing !== "string") c.requirement?.querySelector("button")?.focus({ preventScroll: true });
        return;
      }
      let delivery: AgentSteerMode | undefined;
      if (c.ai && (c.running || mode || c.delivery !== "next-boundary")) {
        const chosen = pickComposerDelivery(mode ?? c.delivery, composerDeliveries(c.running, c.ai.delivery?.(), c.ai.labels.unsupported));
        if ("refused" in chosen) { c.note = { caption: labels.notice, text: chosen.refused, tone: "attention" }; return c.paint(); }
        delivery = chosen.mode;
      }
      c.requestId ||= crypto.randomUUID();
      const submitted = { ...snapshot(), delivery: delivery ?? c.delivery, revision: retained.revision() };
      retained.remember(submitted);
      const payload = { text: submitted.text, materials: attached(c), ...(delivery ? { delivery } : {}), controls: values(), request_id: submitted.requestId };
      let acknowledged = false;
      const acknowledge = () => { if (!acknowledged) { acknowledged = true; settle({ state: "sent" }, submitted); } };
      drafts.stop(); // Flush the submitted edit before subsequent edits acquire their own draft generation.
      c.phase = "sending"; c.close();
      // Disabling a focused Send drops keyboard focus to the page body.
      if (c.shell.contains(document.activeElement)) field.focus({ preventScroll: true });
      if (options.newDraftOnSend) {
        field.value = ""; c.items = []; c.delivery = "next-boundary"; c.requestId = ""; c.restored = "";
      } else c.paint();
      let outcome: ComposerOutcome;
      try {
        const sending = options.submit(payload, signal, acknowledge);
        if (options.newDraftOnSend && !acknowledged && !signal.aborted) { window.molisFit?.(field); c.paint(); }
        outcome = await sending;
      }
      catch (error) {
        const recovery = (error as { recovery?: unknown } | null)?.recovery;
        const callId = errorCallId(error);
        outcome = { state: "failed", message: requestErrorText(error, labels.notSent), ...(isActionRecovery(recovery) ? { recovery } : {}), ...(callId ? { call_id: callId } : {}) };
      }
      if (!acknowledged) { if (outcome.state === "sent") acknowledged = true; settle(outcome, submitted); }
    },
    async confirm() {
      const submitted = retained.submitted();
      if (!c.check || !submitted || c.phase === "sending") return;
      const asked = c.check; c.phase = "sending"; c.paint();
      let answer: "sent" | "not-sent" | "unknown";
      try { answer = await asked(); } catch { answer = "unknown"; }
      if (retained.submitted() !== submitted || c.check !== asked) return;
      if (answer === "sent") settle({ state: "sent" }, submitted);
      else if (answer === "not-sent") {
        if (options.newDraftOnSend) settle({ state: "failed", message: labels.notSent }, submitted);
        else {
          retained.remember(); c.phase = ""; c.check = null; c.requestId = "";
          const current = retained.current();
          if (current) { current.note = { caption: labels.notice, text: labels.notSent }; current.paint(); }
        }
      }
      else { c.phase = "unknown"; c.check = asked; retained.current()?.paint(); }
    },
    async upload(files) {
      if (!options.attachments) return;
      // Every file has its row at once (VUX-18) and is read on its own: one waiting on the Host holds up none of the others, and
      // one let go while it is read is simply not brought back.
      const added: Item[] = Array.from(files, (file) => ({ key: itemKey(), title: file.name, state: "reading", file }));
      c.items = [...c.items, ...added]; c.requestId = ""; c.paint();
      await Promise.all(added.map(read));
    },
    async retry(key) {
      const item = c.items.find((one) => one.key === key);
      if (!item?.file || item.state !== "failed" || !item.retry) return;
      Object.assign(item, { state: "reading", title: item.file.name, reason: undefined, retry: undefined }); c.requestId = ""; c.paint();
      await read(item);
    },
  };

  /**
   * One row's read, kept in the same row: read (a picture with its own preview), or why not. A failure the page rejected with may
   * pass on a second try, so its row offers 重试; one it answered with will not, so only ×.
   */
  async function read(item: Item) {
    const take = options.attachments!, file = item.file!;
    let done: Awaited<ReturnType<typeof take.upload>>, retry = false;
    const reading = item.reading = new AbortController();
    try { done = await take.upload(file, AbortSignal.any([signal, reading.signal])); }
    catch (error) {
      const recovery = (error as { recovery?: unknown } | null)?.recovery;
      done = { state: "failed", reason: requestErrorText(error, labels.notSent) };
      retry = recovery !== "check_result" && errorCode(error) !== "actions.input_too_large";
    }
    finally { if (item.reading === reading) delete item.reading; }
    // Reading continues while the person checks a previous unsent message.
    // A temporarily parked draft still owns its upload.
    const visible = c.items.includes(item);
    if (signal.aborted || reading.signal.aborted || item.state !== "reading" ||
        (!visible && !c.heldDrafts.some(saved => saved.items.includes(item)))) {
      if (done.state === "attached") take.release?.(done.ref);
      return;
    }
    if (done.state === "attached") {
      const { ref } = done;
      if (take.release) item.release = () => take.release!(ref);
      Object.assign(item, { state: "attached", title: done.title, excerpt: done.excerpt, material: { kind: "attachment", ref: done.ref, title: done.title }, ...(done.meta ? { meta: done.meta } : {}) });
      if (file.type.startsWith("image/")) item.thumb ??= URL.createObjectURL(file);
    } else {
      Object.assign(item, { state: "failed", reason: done.reason, retry });
      // A row of pictures shows a refused one too, so the person sees which picture it is (scheme A's 「超过 5 MB」 row).
      if (take.pictures && file.type.startsWith("image/")) item.thumb ??= URL.createObjectURL(file);
    }
    if (visible) c.paint();
  }
}
