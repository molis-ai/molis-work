/// <reference lib="dom" />

import type { UiDraftFlushDetail, UiPageDrafts, UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";

/**
 * A page's drafts: what the person typed and has not submitted yet, kept at the platform (`host.drafts`) so a reload (a language
 * switch, a crash) gives it back. The one way a page keeps drafts: one `DraftStore` per page for values of the page's own shape, and
 * `formDraft` on that store for the fields of a form that is saved only when submitted. No private queue or timer: every write is
 * handed to `UiPageDrafts` while the edit happens, so the platform's flush before a reload waits for it.
 */

export type DraftSaveState = "ready" | "saving" | "failed";
/** A key's draft as the page reads it: `value` is what was read or last written (`null` before either), `saved` the latest write. */
export interface DraftEntry<T> { readonly key: string; readonly value: T | null; readonly saved: Promise<void> | null }
/** The store's own copy of an entry, which only the store changes. */
interface Slot<T> { readonly key: string; value: T | null; saved: Promise<void> | null }

export interface DraftStoreOptions {
  /** Hears every change of the saving state, with the original failure for the page’s failure view. */
  readonly changed?: (state: DraftSaveState, reason: unknown) => void;
}

export interface DraftUpdateOptions {
  /**
   * When the write is not made, the entry's value goes back to what it held before this change, unless a later edit replaced it. For a
   * value the page shows from the entry (a list of pictures): what failed is not shown as kept. Without it the value stays for `retry`.
   */
  readonly undoOnFailure?: boolean;
}

/**
 * Words from what the page's language entry installs in every Workbench document before its client runs (`globalThis.t`). Read from the
 * page rather than bundling the SDK's own text runtime into each plugin's client: a page keeping drafts already has it. Outside
 * Workbench (an author's own test that installed no `t`, or a `t` without `text`) the key stands in for the words.
 */
const words = (key: string, values?: Parameters<UiTextTool["text"]>[1]): string => {
  const tool = Reflect.get(globalThis, "t") as Partial<UiTextTool> | undefined;
  return typeof tool?.text === "function" ? tool.text(key, values) ?? key : key;
};

/** Another view of the same page wrote the key after this store read or wrote it, so this write was not made. */
class DraftChanged extends Error {
  readonly code = "draft.changed" as const;
  constructor() { super(words("common.form-draft.changed-elsewhere")); }
}

/** Whether a draft write failed because another view of the same page wrote the key since this store last read or wrote it. */
export function isDraftChanged(error: unknown): boolean {
  return error instanceof DraftChanged || (error instanceof Error && (error as { code?: unknown }).code === "draft.changed");
}
/** Before it, a key's base is unknown: never this store's to write over. */
const STALE = Symbol("stale");
type Base = string | null | typeof STALE;
/**
 * How one write settled. `elsewhere`: the key held text this store did not build on. `failed`: the write was not made for a reason of
 * its own (or of the write it built on), and the key holds `back` — `undefined` when that is not known, so the next write reads first.
 */
type Outcome = { readonly kind: "made" } | { readonly kind: "elsewhere" } | { readonly kind: "failed"; readonly error: unknown; readonly back: Base | undefined };
const MADE: Outcome = { kind: "made" }, ELSEWHERE: Outcome = { kind: "elsewhere" };
/**
 * The store and its forms share each key's base, current writes, save listeners and original field values.
 */
interface Inside {
  readonly bases: Map<string, Base>;
  readonly latest: ReadonlyMap<string, unknown>;
  readonly settled: Map<string, Set<(kept: boolean) => void>>;
  readonly baselines: Map<string, Map<string, string>>;
}
const inside = new WeakMap<DraftStore, Inside>();
/**
 * How many times in a row `update` reads the key again and redoes its change on what another view wrote. Each redo follows a write
 * that found the key changed, so a page alone never needs one; past the limit the change counts as not saved, like a failed write.
 */
const REDO_LIMIT = 3;

/** Stored text that is not JSON holds nothing this page can use: it reads as no draft, and the next write replaces it. */
function parsed<T>(raw: string | null): T | null {
  if (raw === null) return null;
  try { return JSON.parse(raw) as T; } catch { return null; }
}

/**
 * One page's draft values by key: what each key holds, whether a write is on its way or failed, and retry. A write is made only over
 * the text this store last read or wrote for the key (`UiPageDrafts.compareAndSwap`), so two open views of one page never write over
 * each other unseen: the later one is told its write was not made (state `failed`), and only its `retry` — the person's choice —
 * writes its value over the other's.
 */
export class DraftStore {
  readonly #storage: UiPageDrafts;
  readonly #changed: (state: DraftSaveState, reason: unknown) => void;
  readonly #entries = new Map<string, Slot<unknown>>();
  readonly #reads = new Map<string, Promise<DraftEntry<unknown>>>();
  readonly #writing = new Set<Promise<void>>();
  readonly #failures = new Map<string, { reason: unknown; write: boolean; retry(): Promise<unknown> }>();
  /** Each key's latest write: its monotonic sequence token, what it wrote, and how it settled. */
  readonly #latest = new Map<string, { token: number; raw: string | null; outcome: Promise<Outcome> }>();
  readonly #inside: Inside = { bases: new Map(), latest: this.#latest, settled: new Map(), baselines: new Map() };
  #writeSeq = 0;
  /** Failed reads never shown to the person, and reads currently on their way. */
  readonly #readFailed = new Set<string>();
  readonly #bringing = new Map<string, Promise<string | null>>();
  constructor(storage: UiPageDrafts, options: DraftStoreOptions = {}) {
    this.#storage = storage;
    this.#changed = options.changed ?? (() => {});
    inside.set(this, this.#inside);
  }
  /** `failed` while a read or the latest write of some key failed; `saving` while a write is on its way. */
  get state(): DraftSaveState { return this.#failures.size ? "failed" : this.#writing.size ? "saving" : "ready"; }
  /**
   * Whether a reload now could lose what the person did: a write is on its way, or the latest write of some key was not made. A read
   * that failed loses nothing, so it does not count; a page asks before leaving only while this holds.
   */
  get teamRecovery(): boolean { return this.#storage.teamRecovery === true; }
  get unsaved(): boolean { return this.#writing.size > 0 || [...this.#failures.values()].some(failure => failure.write); }
  #draw(): void { this.#changed(this.state, this.#failures.values().next().value?.reason); }
  /** The entry of a key, at once: its value is what was read or last written, `null` before either. */
  entry<T>(key: string): DraftEntry<T> { return this.#slot<T>(key); }
  #slot<T>(key: string): Slot<T> {
    let slot = this.#entries.get(key);
    if (!slot) { slot = { key, value: null, saved: null }; this.#entries.set(key, slot); }
    return slot as Slot<T>;
  }
  /** Ask the platform what a key holds, when this store does not know: writes made until the answer comes build on it. */
  #bring(key: string): Promise<string | null> {
    const fetched = this.#storage.read(key);
    this.#bringing.set(key, fetched);
    const done = () => { if (this.#bringing.get(key) === fetched) this.#bringing.delete(key); };
    fetched.then(done, done);
    return fetched;
  }
  /**
   * Read a key once, and again on reopening after a clear found another view's draft. A later edit wins over a pending
   * read. A failed read rejects and shows as `failed`; reading again (or `retry`) tries anew. The page draws the result.
   */
  read<T>(key: string): Promise<DraftEntry<T>> {
    const entry = this.#slot<T>(key), bases = this.#inside.bases;
    const saved = entry.saved;
    // A form can reopen before the previous clear knows whether it left another view's draft in place or failed.
    if (entry.value === null && saved && this.#writing.has(saved)) {
      return saved.then(
        () => entry.saved === saved ? this.read<T>(key) : entry,
        () => {
          if (entry.saved !== saved) return entry;
          this.#reads.delete(key);
          return this.read<T>(key);
        },
      );
    }
    const existing = this.#reads.get(key);
    if (existing) return existing as Promise<DraftEntry<T>>;
    const failedClear = entry.value === null && Boolean(this.#failures.get(key)?.write);
    const reopening = entry.value === null && bases.get(key) === STALE && !this.#failures.get(key)?.write;
    const fetched = bases.has(key) ? this.#storage.read(key) : this.#bringing.get(key) ?? this.#bring(key);
    const reading: Promise<DraftEntry<T>> = fetched.then(raw => {
      if (this.#reads.get(key) !== reading) return entry;
      this.#readFailed.delete(key);
      if (entry.saved === null || ((reopening || failedClear) && entry.saved === saved)) {
        entry.value = parsed<T>(raw);
        bases.set(key, raw);
        this.#latest.delete(key);
        if (failedClear) this.#failures.delete(key);
      }
      if (!this.#failures.get(key)?.write) this.#failures.delete(key);
      this.#draw();
      return entry;
    }).catch((error: unknown) => {
      if (this.#reads.get(key) !== reading) throw error;
      this.#reads.delete(key);
      if (entry.saved !== saved) throw error;
      this.#readFailed.add(key);
      // Losing a read must not discard the unsaved edit or replace its retry with another read.
      if (!this.#failures.get(key)?.write) this.#failures.set(key, { reason: error, write: false, retry: () => this.read(key) });
      this.#draw();
      throw error;
    });
    this.#reads.set(key, reading);
    return reading;
  }
  /**
   * Write `value` over the text the entry was built on; the next write builds on this one. Handed to UiPageDrafts at once, so its flush
   * sees every edit, including edits made while another save waits; the one exception: while this store's read of the key is on its
   * way, writes wait for it and are handed over once it answers, building on what it found, in the order they were made. A key this
   * store never asked for is taken to hold nothing. A key whose base is unknown (`STALE`) is still handed over, as a swap that can only
   * hold if the key already has this very text, so the write is seen and never writes over another view's.
   */
  #put<T>(slot: Slot<T>, value: T | null, forceClear = false): Promise<void> {
    const { key } = slot, bases = this.#inside.bases, raw = value === null ? null : JSON.stringify(value);
    const known = bases.has(key), earlier = this.#latest.get(key);
    const readFailed = !known && this.#readFailed.has(key);
    let expected: Base = known ? bases.get(key)! : null;
    // After a read that failed, or an explicit post-submit force clear, read the current stored value first.
    const reread = () => earlier ? earlier.outcome.then(() => this.#bring(key)) : this.#bring(key);
    const gate = forceClear ? reread() : this.#bringing.get(key) ?? (readFailed ? reread() : undefined);
    slot.value = value; bases.set(key, raw);
    const settle = async (): Promise<Outcome> => {
      if (gate) {
        try {
          const found = await gate;
          if (!known || forceClear) {
            // This window never saw remote content after a failed read: do not silently overwrite another window's non-empty draft.
            if (readFailed && !forceClear && found !== null) return ELSEWHERE;
            expected = found;
          }
        } catch (error) {
          if (!known) this.#readFailed.add(key);
          return { kind: "failed", error, back: undefined };
        }
      }
      let error: unknown, swapped = false;
      try { swapped = await this.#storage.compareAndSwap(key, expected === STALE ? raw : expected, raw); }
      catch (thrown) { error = thrown ?? new Error(String(thrown)); }
      if (swapped) return MADE;
      // Built on a write sent before this one that was not made for a reason of its own: the key did not change elsewhere, that
      // write's reason stands, and the key holds what it found.
      const before = earlier && earlier.raw === expected ? await earlier.outcome : MADE;
      if (before.kind === "failed") return before;
      if (error !== undefined) return { kind: "failed", error, back: expected };
      return ELSEWHERE;
    };
    const token = ++this.#writeSeq;
    const outcome = settle();
    this.#latest.set(key, { token, raw, outcome });
    return outcome.then(result => {
      if (result.kind === "made") { this.#readFailed.delete(key); return; }
      const latest = this.#latest.get(key)?.token === token;
      if (result.kind === "failed") {
        // The write was not made: the next one builds on what the key holds, as it would have without this one.
        if (latest) {
          if (result.back === undefined) bases.delete(key); else bases.set(key, result.back);
          if (value === null) this.#reads.delete(key);
        }
        throw result.error;
      }
      // Taking a draft away leaves another view's text where it is: nothing of this view's is lost, and nothing is known to build on.
      if (value === null) {
        if (latest) { bases.set(key, STALE); this.#reads.delete(key); }
        return;
      }
      if (latest && (readFailed || this.#readFailed.has(key))) bases.set(key, STALE);
      throw new DraftChanged();
    });
  }
  #track(entry: Slot<unknown>, writing: Promise<void>, mode?: "rollback" | "force-clear"): Promise<void> {
    entry.saved = writing; this.#writing.add(writing); this.#draw();
    const settle = (kept: boolean) => { for (const heard of this.#inside.settled.get(entry.key) ?? []) heard(kept); };
    void writing.then(() => {
      if (entry.saved === writing) { this.#failures.delete(entry.key); settle(true); }
      this.#writing.delete(writing); this.#draw();
    }, (error: unknown) => {
      // A reverted change has nothing left to retry. Never offer to write the old value back.
      if (entry.saved === writing && mode !== "rollback") {
        const retry = async () => {
          // An undone update leaves this same failure in place, but it has its own save promise.
          const latest = entry.saved;
          if (!latest || this.#writing.has(latest) || this.#failures.get(entry.key)?.retry !== retry) return;
          // Only a conflict reported to the person allows replacing what another view wrote.
          if (entry.value === null) {
            // A normal clear can only remove its original draft, including on retry.
            this.#latest.delete(entry.key);
            return this.clear(entry.key, { force: mode === "force-clear" });
          }
          if (!(error instanceof DraftChanged)) return this.write(entry.key, entry.value);
          const raw = await this.#storage.read(entry.key);
          if (entry.saved !== latest) return; // The decision covered only the edit that failed.
          this.#inside.bases.set(entry.key, raw);
          this.#readFailed.delete(entry.key);
          this.#latest.delete(entry.key);
          await this.write(entry.key, entry.value);
        };
        this.#failures.set(entry.key, { reason: error, write: true, retry });
        settle(false);
      }
      this.#writing.delete(writing); this.#draw();
    });
    return writing;
  }
  /** Write a key's value (`null` takes the draft away). The entry holds `value` at once, whether or not the write is made. */
  write<T>(key: string, value: T | null): Promise<void> {
    const slot = this.#slot<T>(key);
    return this.#track(slot, this.#put(slot, value));
  }
  /**
   * Take a key's draft away. With `force: true` (for post-submit cleanup after an authoritative server write succeeded), reads and
   * removes any stored draft even when this store's initial read failed; without `force`, leaves unseen cross-window drafts intact.
   */
  clear(key: string, options?: { readonly force?: boolean }): Promise<void> {
    const slot = this.#slot<unknown>(key);
    const force = options?.force === true;
    return this.#track(slot, this.#put(slot, null, force), force ? "force-clear" : undefined);
  }
  /** `write` for input handlers, which show a failure through `state` (`changed`); a caller that needs the write done awaits `write`. */
  edit<T>(key: string, value: T | null): void { void this.write(key, value).catch(() => {}); }
  /**
   * Read a key and apply `change` once its earlier writes settle. No edit lands between applying the change and writing it. If
   * another view wrote the key first, the key is read again and `change` redone on what it holds now, up to `REDO_LIMIT` times. Returns
   * the entry; its `saved` is the write, redos included. A direct edit supersedes unfinished redos. A `change` that throws writes nothing.
   */
  async update<T>(key: string, change: (value: T | null) => T | null, options: DraftUpdateOptions = {}): Promise<DraftEntry<T>> {
    await this.read<T>(key);
    const entry = this.#slot<T>(key), bases = this.#inside.bases;
    // Compose changes on the settled value, including any redo from another window. Direct edits still go out immediately.
    while (entry.saved && this.#writing.has(entry.saved)) await entry.saved.catch(() => {});
    // Replaying only this change on another view would discard an earlier unsaved edit.
    const unsaved = this.#failures.get(key)?.write;
    let before = entry.value, beforeBase = bases.get(key) ?? null;
    const redo = async (attempt: Promise<void>, redone: number): Promise<void> => {
      try { await attempt; } catch (error) {
        if (unsaved || !(error instanceof DraftChanged) || redone >= REDO_LIMIT || entry.saved !== writing) throw error;
        const raw = await this.#storage.read(key);
        if (entry.saved !== writing) throw error;
        before = parsed<T>(raw); beforeBase = raw;
        bases.set(key, raw); entry.value = before;
        await redo(this.#put(entry, change(before)), redone + 1);
      }
    };
    const attempt = redo(this.#put(entry, change(before)), 0);
    const writing: Promise<void> = options.undoOnFailure ? attempt.catch((error: unknown) => {
      if (entry.saved === writing) { entry.value = before; bases.set(key, beforeBase); }
      throw error;
    }) : attempt;
    void this.#track(entry, writing, options.undoOnFailure ? "rollback" : undefined).catch(() => {});
    return entry;
  }
  /**
   * Retry reads and writes, replacing another view's draft only for the conflict shown. A page that holds a retry
   * callback passes the reason it presented. If another conflict is waiting, report it for a separate decision.
   */
  async retry(reported: unknown = this.#failures.values().next().value?.reason): Promise<void> {
    const failures = [...this.#failures.values()];
    const unseen = failures.filter(failure => failure.reason instanceof DraftChanged && failure.reason !== reported);
    await Promise.all(failures.filter(failure => !unseen.includes(failure)).map(failure => failure.retry()));
    const next = this.#failures.values().next().value;
    if (next && unseen.includes(next)) throw next.reason;
  }
}

/**
 * Mark fields whose text a draft keeps: a reload would not lose it, so the platform does not ask before one (`data-draft-kept`,
 * read by the language switch). Take the mark off while the latest save of their draft failed.
 */
export function keepDraft(fields: Iterable<Element>, yes: boolean): void {
  for (const field of fields) field.toggleAttribute("data-draft-kept", yes);
}

/**
 * For a page that saves its own fields after a pause in typing and marks them `data-draft-kept`: when the platform asks before a reload
 * or an account switch (`molis-work:draft-flush` on `document`), save now instead of after the pause, and hand that save to `waitUntil`
 * so the page waits for it before deciding which typed text is not kept. `save` clears the page's own timer, starts the save and returns
 * it, or nothing when there is nothing to save; a save that fails takes the mark off its fields itself. Stops with `signal`.
 */
export function saveOnDraftFlush(document: EventTarget, save: () => Promise<unknown> | null | undefined, signal?: AbortSignal): void {
  document.addEventListener("molis-work:draft-flush", event => {
    const write = save();
    const detail = (event as CustomEvent<Partial<UiDraftFlushDetail> | null>).detail;
    // Reload and account changes detect unsaved text through the field mark. Quit needs the actual failure.
    if (write && typeof detail?.waitUntil === "function") detail.waitUntil(detail.quitting ? write : write.then(() => {}, () => {}));
    else void write?.catch(() => {});
  }, signal ? { signal } : {});
}

type DraftField = HTMLInputElement | HTMLTextAreaElement;
interface SavedForm { readonly at: string; readonly original?: Readonly<Record<string, string>>; readonly fields: Readonly<Record<string, string>> }

/** A form's draft lives under its own prefix, apart from the values a page keeps in the store under keys of its own. */
export const formDraftKey = (key: string): string => "form-draft:" + key;
/** What a form draft holds, or `null` for anything else under its key: what does not have this shape counts as no draft. */
function savedForm(value: unknown): SavedForm | null {
  if (typeof value !== "object" || value === null) return null;
  const { at, fields } = value as Partial<SavedForm>;
  return typeof at === "string" && typeof fields === "object" && fields !== null && !Array.isArray(fields) ? value as SavedForm : null;
}

/** What the person types. Search boxes, passwords, files, hidden values, check boxes and pickers are never kept. */
const TEXT_TYPES = new Set(["", "text", "email", "url", "tel", "number"]);
const isText = (field: DraftField): boolean => field.tagName === "TEXTAREA" || field.tagName === "INPUT" && TEXT_TYPES.has(field.type);

const fieldsOf = (form: ParentNode): DraftField[] =>
  Array.from(form.querySelectorAll<DraftField>("input[name], textarea[name]")).filter(field => !field.disabled && !field.readOnly && isText(field));

export interface FormDraftOptions {
  /** Values this edit starts from. Store each changed field and its original together for merging when reopened. */
  readonly original?: Readonly<Record<string, string>>;
  /** A selector for the form inside the root, for a page that redraws it: its fields are looked up afresh every time. */
  readonly form?: string;
  /** Where the one line saying what came back goes, on a page that does not redraw it. A page that draws its own HTML draws `note`. */
  readonly status?: HTMLElement;
}

export interface FormDraft {
  /**
   * Put the kept draft back, each value only into a field still holding its baseline, and fire `input` on it so the page's own state
   * follows. True when something came back. Never rejects: a draft that cannot be read shows in the store's state, and the form
   * stays as the page drew it.
   */
  restore(): Promise<boolean>;
  /** When the words put back by `restore` were written (ISO time); `null` when nothing came back, or after `clear`. */
  readonly restoredAt: string | null;
  /** Where a draft records original values, only the fields this form actually restored have an original here. */
  readonly restoredOriginal?: Readonly<Record<string, string>>;
  /** The one line saying what came back and when, made afresh on each read; empty when `restoredAt` is `null`. */
  readonly note: string;
  /** Remember the fields now, after the page changed them itself. Typing is remembered without this. */
  save(): void;
  /**
   * The form was submitted or cancelled: its draft goes. Call it after the submit succeeded, so a failed one keeps the text. Never
   * rejects: a draft that cannot be taken away shows in the store's state, and what the page does next goes on.
   */
  clear(): Promise<void>;
  /** Stop listening and keep the draft (the form left the page without being submitted or cancelled). */
  stop(): void;
}

/**
 * The draft of a form that is saved only when submitted, kept in the page's `store`. Named text fields inside the form (text, email,
 * url, tel, number, textarea) are written as they change; `restore` puts them back with one line saying when they were written. `key`
 * names the form and what it is for (`"note:" + recordId`), so two forms never share one. Fields carry `data-draft-kept` while their
 * latest save held, and again once the store's `retry` makes it hold. `root` stays on the page; it is the form itself unless
 * `options.form` names the form inside it.
 *
 * Unless `options.original` sets the baseline explicitly, it is what each field held when a `formDraft` for this key first saw it in this store — at creation, so create it once the page
 * has filled the form (by HTML or by script). The fields differing from it are the draft; when none differs there is none. A page that
 * draws the form again, even drawing what was typed as the field's default, or a later `formDraft` for the same key (the person came
 * back to the same record), keeps that baseline; `clear` lets it go, so the next `formDraft` for the key takes what the page draws then.
 */
export function formDraft(store: DraftStore, key: string, root: HTMLElement, options: FormDraftOptions = {}): FormDraft {
  const storeKey = formDraftKey(key), { bases, latest, settled, baselines } = inside.get(store)!;
  const entry = store.entry<SavedForm>(storeKey), listening = new AbortController();
  // A stable id follows a named control across reorders. Without one, repeated names use form order.
  const keys = new WeakMap<DraftField, string>();
  const fieldKey = (field: DraftField) => keys.get(field)!;
  const current = (): DraftField[] => {
    const form = options.form === undefined ? root : root.querySelector(options.form);
    const fields = form ? fieldsOf(form) : [];
    const occurrences = new Map<string, number>();
    for (const field of fields) {
      const index = occurrences.get(field.name) ?? 0;
      const id = field.id || index;
      keys.set(field, id === 0 && !field.name.startsWith("\0") ? field.name : "\0" + JSON.stringify([field.name, id]));
      if (!field.id) occurrences.set(field.name, index + 1);
    }
    return fields;
  };
  let restoredOriginal: Readonly<Record<string, string>> | undefined;
  let kept = true, restoring = false, restoredAt: string | null = null;
  const withOriginal = options.original !== undefined || store.teamRecovery;
  // An editor can supply a fresh record on each open. Redrawn forms without explicit originals keep their first baseline.
  const first = options.original ? new Map(Object.entries(options.original)) : baselines.get(storeKey) ?? new Map<string, string>();
  if (!options.original) baselines.set(storeKey, first);
  const differs = (field: DraftField): boolean => {
    const name = fieldKey(field), original = first.get(name);
    if (original === undefined) { first.set(name, field.value); return false; }
    // A textarea exposes LF. The merge still needs the original line endings.
    return field.value !== original && !(field.tagName === "TEXTAREA" && original.includes("\r") && field.value === original.replace(/\r\n?/gu, "\n"));
  };
  // Fields the page drew again have lost the mark, so it is put on every edit as well as when a save settles.
  const mark = () => keepDraft(current(), kept);
  const note = () => restoredAt === null ? "" : words("common.form-draft.restored", { time: { kind: "date", at: restoredAt, style: "relative" } });
  const show = () => { if (options.status) { options.status.textContent = note(); options.status.hidden = restoredAt === null; } };
  const write = (value: SavedForm | null): Promise<void> => store.write(storeKey, value);
  // Kept only while the key's latest write held: one that found the key changed by another view, or failed, takes the mark off until a
  // later write holds, which after a change elsewhere is only the person's retry.
  const heard = (yes: boolean) => { kept = yes; mark(); };
  const hearing = settled.get(storeKey) ?? new Set(); hearing.add(heard); settled.set(storeKey, hearing);
  listening.signal.addEventListener("abort", () => hearing.delete(heard));
  // `at` is when the words were written: putting a draft back keeps its time, so a later reload still says when they were typed.
  const keep = (at: string) => {
    const fields = current();
    const changed = fields.filter(differs);
    const saved = withOriginal ? changed : fields;
    const value = changed.length
      ? { at, fields: Object.fromEntries(saved.map(field => [fieldKey(field), field.value])),
        ...(withOriginal ? { original: Object.fromEntries(changed.map(field => [fieldKey(field), first.get(fieldKey(field))!])) } : {}) }
      : null;
    if (value || entry.value !== null) void write(value).catch(() => {});
  };
  const save = () => keep(new Date().toISOString());
  const edited = (event: Event) => {
    if (restoring || !current().some(field => field === event.target)) return;
    mark();
    save();
  };
  for (const field of current()) differs(field);
  root.addEventListener("input", edited, { signal: listening.signal });
  if (options.original) show();
  mark();
  return {
    async restore() {
      let read: unknown;
      try { read = (await store.read<unknown>(storeKey)).value; } catch { return false; }
      const saved = savedForm(read);
      if (!saved || listening.signal.aborted) return false;
      const back: DraftField[] = [];
      let passed = false;
      for (const field of current()) {
        const value = saved.fields[fieldKey(field)];
        if (typeof value !== "string" || value === field.value) continue;
        // Only a field still at its baseline takes the draft: what the person typed since is theirs, even drawn again as its default.
        if (differs(field)) { passed = true; continue; }
        const original = saved.original?.[fieldKey(field)];
        if (withOriginal && typeof original === "string") first.set(fieldKey(field), original);
        field.value = value;
        back.push(field);
      }
      // Words of the kept draft left out are not this view's to write over: its first write is told the key holds other words.
      if (passed && !latest.has(storeKey)) bases.set(storeKey, STALE);
      if (!back.length) return false;
      if (withOriginal) restoredOriginal = Object.fromEntries(back.map(field => [fieldKey(field), first.get(fieldKey(field))!]));
      restoring = true;
      try { for (const field of back) field.dispatchEvent(new Event("input", { bubbles: true })); }
      finally { restoring = false; }
      restoredAt = saved.at;
      show();
      mark();
      const fields = current(), same = fields.every(field => field.value === (saved.fields[fieldKey(field)] ?? first.get(fieldKey(field))));
      if (same) keep(saved.at); else save();
      return true;
    },
    get restoredAt() { return restoredAt; },
    get restoredOriginal() { return restoredOriginal; },
    get note() { return note(); },
    save,
    async clear() {
      restoredAt = null; restoredOriginal = undefined; show();
      baselines.delete(storeKey);
      if (entry.value !== null || entry.saved !== null) await write(null).catch(() => {});
    },
    stop() { listening.abort(); },
  };
}
