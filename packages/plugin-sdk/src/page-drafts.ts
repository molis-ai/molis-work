/// <reference lib="dom" />

import type { UiPageDrafts } from "@molis-ai/molis-work-contracts/platform/ui";
import { messageOf } from "./browser.js";
import { dateArg } from "./ui/text-ref.js";
import { t } from "./ui/text.js";

/**
 * A page's drafts: what the person typed and has not submitted yet, kept at the platform (`host.drafts`) so a reload (a language
 * switch, a crash) gives it back. The one way a page keeps drafts: `DraftStore` for a value of the page's own shape, `formDraft`
 * on top of it for the fields of a form that is saved only when submitted. No private queue or timer: every write is handed to
 * `UiPageDrafts` while the edit happens, so the platform's flush before a reload waits for it.
 */

export type DraftSaveState = "ready" | "saving" | "failed";
export interface DraftEntry<T> { readonly key: string; value: T | null; saved: Promise<void> | null }

/** Another view of the same page wrote the key after this store read or wrote it, so this write was not made. */
class DraftChanged extends Error {
  constructor() { super(t.text("common.form-draft.changed-elsewhere")); }
}
/** Before it, a key's base is unknown: never this store's to write over. */
const STALE = Symbol("stale");
type Base = string | null | typeof STALE;
/** What the module's own `formDraft` needs of a store besides its public face: each key's base, and who hears a key's save settle. */
interface Inside { readonly bases: Map<string, Base>; readonly settled: Map<string, Set<(kept: boolean) => void>> }
const inside = new WeakMap<DraftStore, Inside>();
/**
 * How many times in a row `update` reads the key again and redoes its change on what another view wrote. Each redo follows a write
 * that found the key changed, so a page alone never needs one; past the limit the change counts as not saved, like a failed write.
 */
const REDO_LIMIT = 3;

/**
 * One page's draft values by key: what each key holds, whether a write is on its way or failed, and retry. A write is made only over
 * the text this store last read or wrote for the key (`UiPageDrafts.compareAndSwap`), so two open views of one page never write over
 * each other unseen: the later one is told its write was not made (state `failed`), and only its `retry` — the person's choice —
 * writes its value over the other's.
 */
export class DraftStore {
  readonly #entries = new Map<string, DraftEntry<unknown>>();
  readonly #reads = new Map<string, Promise<DraftEntry<unknown>>>();
  readonly #writing = new Set<Promise<void>>();
  readonly #failures = new Map<string, { reason: string; retry(): Promise<unknown> }>();
  readonly #inside: Inside = { bases: new Map(), settled: new Map() };
  /** `changed` hears every change of the saving state; `reload` runs after a failed read was retried. */
  constructor(readonly storage: UiPageDrafts, readonly changed: (state: DraftSaveState, reason: string) => void = () => {}, readonly reload: () => Promise<void> = async () => {}) {
    inside.set(this, this.#inside);
  }
  get state(): DraftSaveState { return this.#failures.size ? "failed" : this.#writing.size ? "saving" : "ready"; }
  #draw(): void { this.changed(this.state, this.#failures.values().next().value?.reason ?? ""); }
  /** The entry of a key, at once: its value is what was read or last written, `null` before either. */
  entry<T>(key: string): DraftEntry<T> {
    let entry = this.#entries.get(key);
    if (!entry) { entry = { key, value: null, saved: null }; this.#entries.set(key, entry); }
    return entry as DraftEntry<T>;
  }
  /** Read a key once; later calls give the same entry. A write made while the read was on its way wins over what it read. */
  read<T>(key: string, restored = this.reload): Promise<DraftEntry<T>> {
    const existing = this.#reads.get(key);
    if (existing) return existing as Promise<DraftEntry<T>>;
    const entry = this.entry<T>(key);
    const reading = this.storage.read(key).then(raw => {
      if (entry.saved === null) { entry.value = raw === null ? null : JSON.parse(raw) as T; this.#inside.bases.set(key, raw); }
      this.#failures.delete(key); this.#draw();
      return entry;
    }).catch((error: unknown) => {
      this.#reads.delete(key);
      this.#failures.set(key, { reason: messageOf(error), retry: async () => { await this.read(key, restored); await restored(); } }); this.#draw();
      throw error;
    });
    this.#reads.set(key, reading);
    return reading;
  }
  /**
   * Write `value` over the text the entry was built on; the next write builds on this one. Handed to UiPageDrafts at once: its flush
   * must see every edit, including edits made while another save waits. A key never read is taken to hold nothing.
   */
  #put<T>(entry: DraftEntry<T>, value: T | null): Promise<void> {
    const raw = value === null ? null : JSON.stringify(value), expected = this.#inside.bases.get(entry.key) ?? null;
    entry.value = value; this.#inside.bases.set(entry.key, raw);
    const swapping = expected === STALE ? Promise.resolve(false) : this.storage.compareAndSwap(entry.key, expected, raw);
    return swapping.then(swapped => {
      if (swapped) return;
      // Taking a draft away leaves another view's text where it is: nothing of this view's is lost, and nothing is known to build on.
      if (value === null) { this.#inside.bases.set(entry.key, STALE); return; }
      throw new DraftChanged();
    }, (error: unknown) => {
      // The write was not made: the next one builds on what the key held before it, as it would have without this one.
      if (this.#inside.bases.get(entry.key) === raw) this.#inside.bases.set(entry.key, expected);
      throw error;
    });
  }
  #track(entry: DraftEntry<unknown>, writing: Promise<void>): Promise<void> {
    entry.saved = writing; this.#writing.add(writing); this.#draw();
    const settle = (kept: boolean) => { for (const heard of this.#inside.settled.get(entry.key) ?? []) heard(kept); };
    void writing.then(() => {
      if (entry.saved === writing) { this.#failures.delete(entry.key); settle(true); }
      this.#writing.delete(writing); this.#draw();
    }, (error: unknown) => {
      // Retrying writes this view's value over whatever the key now holds: the person chose it, having been told.
      if (entry.saved === writing) {
        this.#failures.set(entry.key, { reason: messageOf(error), retry: async () => { this.#inside.bases.set(entry.key, await this.storage.read(entry.key)); await this.write(entry, entry.value); } });
        settle(false);
      }
      this.#writing.delete(writing); this.#draw();
    });
    return writing;
  }
  write<T>(entry: DraftEntry<T>, value: T | null): Promise<void> {
    return this.#track(entry, this.#put(entry, value));
  }
  /**
   * Read a key and write back what `change` makes of its value. Within this store no edit lands between the read and the write; if
   * another view wrote the key first, the key is read again and `change` redone on what it holds now, up to `REDO_LIMIT` times. Returns
   * the entry; its `saved` is the write, redos included. A `change` that throws writes nothing.
   */
  async update<T>(key: string, change: (value: T | null) => T | null): Promise<DraftEntry<T>> {
    const entry = await this.read<T>(key);
    const first = change(entry.value);
    const redo = async (attempt: Promise<void>, redone: number): Promise<void> => {
      try { await attempt; } catch (error) {
        if (!(error instanceof DraftChanged) || redone >= REDO_LIMIT) throw error;
        const raw = await this.storage.read(key);
        this.#inside.bases.set(key, raw); entry.value = raw === null ? null : JSON.parse(raw) as T;
        await redo(this.#put(entry, change(entry.value)), redone + 1);
      }
    };
    void this.#track(entry, redo(this.#put(entry, first), 0)).catch(() => {});
    return entry;
  }
  /** For input handlers that show a failure through `changed`; a caller that needs the write done awaits `write`. */
  edit<T>(entry: DraftEntry<T>, value: T | null): void { void this.write(entry, value).catch(() => {}); }
  async retry(): Promise<void> { await Promise.all([...this.#failures.values()].map(failure => failure.retry())); }
}

/**
 * Mark fields whose text a draft keeps: a reload would not lose it, so the platform does not ask before one (`data-draft-kept`,
 * read by the language switch). Take the mark off while the latest save of their draft failed.
 */
export function keepDraft(fields: Iterable<Element>, yes: boolean): void {
  for (const field of fields) field.toggleAttribute("data-draft-kept", yes);
}

type DraftField = HTMLInputElement | HTMLTextAreaElement;
interface SavedForm { readonly at: string; readonly fields: Readonly<Record<string, string>> }

/** What the person types. Search boxes, passwords, files, hidden values, check boxes and pickers are never kept. */
const TEXT_TYPES = new Set(["", "text", "email", "url", "tel", "number"]);
const isText = (field: DraftField): boolean => field.tagName === "TEXTAREA" || field.tagName === "INPUT" && TEXT_TYPES.has(field.type);

const fieldsOf = (form: ParentNode): DraftField[] =>
  Array.from(form.querySelectorAll<DraftField>("input[name], textarea[name]")).filter(field => !field.disabled && !field.readOnly && isText(field));

export interface FormDraftOptions {
  /** A selector for the form inside the root, for a page that redraws it: its fields are looked up afresh every time. */
  readonly form?: string;
  /** The page's one store, so this form's saves join the page's saving state. Absent, the form has its own. */
  readonly store?: DraftStore;
  /** Where the one line saying what came back goes, on a page that does not redraw it. A page that draws its own HTML draws `note`. */
  readonly status?: HTMLElement;
}

export interface FormDraft {
  /**
   * Put the kept draft back, each value only into a field still as the page drew it, and fire `input` on it so the page's own state
   * follows. True when something came back.
   */
  restore(): Promise<boolean>;
  /** The one line saying what came back and when; empty when nothing did, or after `clear`. */
  readonly note: string;
  /** Remember the fields now, after the page changed them itself. Typing is remembered without this. */
  save(): void;
  /** The form was submitted or cancelled: its draft goes. Call it after the submit succeeded, so a failed one keeps the text. */
  clear(): Promise<void>;
  /** Stop listening and keep the draft (the form left the page without being submitted or cancelled). */
  stop(): void;
}

/**
 * The draft of a form that is saved only when submitted. Named text fields inside the form (text, email, url, tel, number, textarea) are written to
 * `key` as they change; `restore` puts them back with one line saying when they were written. A key names the form and what it is
 * for (`"note:" + recordId`), so two forms never share one. They carry `data-draft-kept` while their latest save held. Writes go to the page drafts as the person types, so the platform's flush before a reload already waits for them.
 * `root` stays on the page; it is the form itself unless `options.form` names the form inside it.
 */
export function formDraft(drafts: UiPageDrafts | DraftStore, key: string, root: HTMLElement, options: FormDraftOptions = {}): FormDraft {
  const store = options.store ?? (drafts instanceof DraftStore ? drafts : new DraftStore(drafts));
  const entry = store.entry<SavedForm>(key), listening = new AbortController();
  const current = (): DraftField[] => {
    const form = options.form === undefined ? root : root.querySelector(options.form);
    return form ? fieldsOf(form) : [];
  };
  let kept = true, restoring = false, note = "";
  // What each field held when first seen. A page that draws the form again draws what was typed as the field's default, so only
  // this first value says whether the person changed anything.
  const first = new Map<string, string>();
  const differs = (field: DraftField): boolean => {
    if (!first.has(field.name)) first.set(field.name, field.defaultValue);
    return field.value !== first.get(field.name);
  };
  // Fields the page drew again have lost the mark, so it is put on every edit as well as when a save settles.
  const mark = () => keepDraft(current(), kept);
  const say = (at: string | null) => {
    note = at === null ? "" : t.text("common.form-draft.restored", { time: dateArg(at, "relative") });
    if (options.status) { options.status.textContent = note; options.status.hidden = !note; }
  };
  const write = (value: SavedForm | null): Promise<void> => store.write(entry, value);
  // Kept only while the key's latest write held: one that found the key changed by another view, or failed, takes the mark off until a
  // later write holds, which after a change elsewhere is only the person's retry.
  const { bases, settled } = inside.get(store)!;
  const heard = (yes: boolean) => { kept = yes; mark(); };
  const hearing = settled.get(key) ?? new Set(); hearing.add(heard); settled.set(key, hearing);
  listening.signal.addEventListener("abort", () => hearing.delete(heard));
  // `at` is when the words were written: putting a draft back keeps its time, so a later reload still says when they were typed.
  const keep = (at: string) => {
    const fields = current();
    const value = fields.map(differs).includes(true)
      ? { at, fields: Object.fromEntries(fields.map(field => [field.name, field.value])) }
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
  mark();
  return {
    async restore() {
      const saved = (await store.read<SavedForm>(key)).value;
      if (!saved || listening.signal.aborted) return false;
      const back: DraftField[] = [];
      let passed = false;
      for (const field of current()) {
        const value = saved.fields[field.name];
        if (typeof value !== "string" || value === field.value) continue;
        // Only a field the person has not changed takes the draft: what they typed since is theirs, even drawn again as its default.
        if (differs(field)) { passed = true; continue; }
        field.value = value;
        back.push(field);
      }
      // Words of the kept draft left out are not this view's to write over: its first write is told the key holds other words.
      if (passed && entry.saved === null) bases.set(key, STALE);
      if (!back.length) return false;
      restoring = true;
      try { for (const field of back) field.dispatchEvent(new Event("input", { bubbles: true })); }
      finally { restoring = false; }
      say(saved.at);
      mark();
      const fields = current(), same = fields.every(field => field.value === (saved.fields[field.name] ?? first.get(field.name)));
      if (same) keep(saved.at); else save();
      return true;
    },
    get note() { return note; },
    save,
    async clear() { say(null); if (entry.value !== null || entry.saved !== null) await write(null); },
    stop() { listening.abort(); },
  };
}
