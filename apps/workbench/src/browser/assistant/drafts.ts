import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ComposerDraftAdapter, ComposerHeldMessage, InteractionValues } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { codeOf, statusOf, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { workApiPath } from "./stage.js";
import type { Host, Session, Api, Store, ReadText } from "./types.js";

/** Only a saved revision of this work can guard a subsequent Send. */
export function savedDraft(result: { work: AssistantWork }, id: string, readText: ReadText): AssistantWork {
  const work = result?.work;
  if (work?.work_id !== id || !Number.isSafeInteger(work.draft_revision) || typeof work.draft !== "string") {
    throw Object.assign(new Error(readText("workbench.assistant-send.draft-unconfirmed")), {
      code: UI_HOST_CLIENT_CODES.invalidResponse, recovery: "check_result",
    });
  }
  return work;
}

/** The draft write can lose its acknowledgement before the Send has even started. */
export function beforeSendFailure(error: unknown, readText: ReadText): Error {
  if (stepOf(error) === "check_result") return new Error(readText("workbench.assistant-send.draft-unconfirmed"));
  return error instanceof Error ? error : new Error(readText("common.conversation.draft-unsaved"));
}

interface HeldMessage extends ComposerHeldMessage {
  /** In a team space: what the box held before the person typed this held message. */
  readonly base?: string;
}

/** One whole text of a new conversation, exactly as written, and the window it belongs to: that window's `draft`, or a held message. */
interface Entry extends HeldMessage {
  /** The window that wrote it. Once that one is gone the next window takes it over. */
  readonly from: string;
  /** The tab that window was in: loaded again, it comes back to its own draft first. */
  readonly tab: string;
  readonly draft?: true;
}
/** The one list every window keeps its new conversation's entries in. Changes are applied in the order they were asked for. */
interface EntryList {
  read(): Promise<readonly Entry[]>;
  /** `next` may run again when another window changed the list meanwhile. The same list back changes nothing. */
  change(next: (now: readonly Entry[]) => readonly Entry[]): Promise<readonly Entry[]>;
}
/** Which windows are open now. */
export interface OpenWindows { readonly id: string; readonly tab: string; others(): Promise<ReadonlySet<string>> }

export interface Draft extends Omit<ComposerDraftAdapter, "write"> {
  write(text: string): Promise<unknown>;
  reconnected?(): void;
  savedEdit?: string;
  /** What the box last held for this draft: words not sent yet, without those of a send on its way. */
  left?: string;
  /** Set until the stored words have been read or the person writes here: an empty box does not yet mean that there are none. */
  reading?: object;
  /** Its message is on its way, and is still in the list: until the answer, the words not sent yet are in `left`. */
  sending?: true;
  /** Records the current draft's recovery base before an in-flight send allows subsequent edits to overwrite it. */
  beginSend?(): void;
  /** Recovery base for `text` in a team space, so `promote()` carries it onto the new work's draft. */
  baseOf?(text: string): string | undefined;
  /** Writes a promoted new-conversation draft with its explicit team recovery base. */
  promoteWrite?(text: string, base: string | undefined): Promise<unknown>;
  /** The held messages this window kept or showed. */
  ownHeld?(): Promise<HeldMessage[]>;
  /** The held messages a new conversation brought along have left the shared list. */
  heldMoved?: Promise<unknown>;
  capture?(text: string, before?: string): Promise<unknown> | void;
  prepare?(text: string): Promise<number>;
  cleared?(revision: number): void;
  settle?(revision: number): Promise<void>;
}
export interface Flight { text: string; mount: string | null }
type DraftResult = { work: AssistantWork; saved: boolean };

/** Start the first card save synchronously for page flush. Keep later edits in submission order. */
export function questionDraft(path: string, target: { run_id: string; pending_id: string; pending_revision?: number }, post: (path: string, body: unknown) => Promise<{ ok: true }>) {
  let writing: Promise<{ ok: true }> | undefined;
  return {
    write(values: InteractionValues) {
      const save = () => post(path + "/question-draft", { ...target, values });
      const next = writing ? writing.then(save, save) : save();
      writing = next;
      const done = () => { if (writing === next) writing = undefined; };
      void next.then(done, done);
      return next;
    },
    pending: () => writing,
  };
}

interface Options {
  newDraftKey: () => string;
  workAddress(path: string): string;
  store: Store;
  windows: OpenWindows;
  host: Host;
  api: Api;
  session: Session;
  getDraft: () => Draft | null;
  input: HTMLTextAreaElement;
}

/** On this machine. A change is stored before `change` returns: the page may be closing. */
function localList(key: string, store: Store): EntryList {
  const stored = (): readonly Entry[] => JSON.parse(store.get(key) || "[]");
  return {
    read: async () => stored(),
    async change(next) {
      const now = stored(), list = next(now);
      if (list === now) return now;
      const value = list.length ? JSON.stringify(list) : null;
      store.set(key, value);
      if (store.get(key) !== value) throw Object.assign(new Error("Assistant draft storage rejected the edit"), { text_key: "workbench.assistant.draft-save-failed" });
      return list;
    },
  };
}

const without = (list: readonly Entry[], id: string) => list.some(one => one.id === id) ? list.filter(one => one.id !== id) : list;
const lastDraft = (list: readonly Entry[], of: (one: Entry) => boolean = () => true) => list.filter(one => one.draft && of(one)).at(-1);

/** Runs one owner's writes in the order they were asked for. */
function ordered(after: Promise<unknown> = Promise.resolve()) {
  after.catch(() => undefined);
  return <T>(job: () => Promise<T>): Promise<T> => {
    const next = after.then(job, job);
    after = next;
    return next;
  };
}

/** In a team space, with this member's replica of it. */
function teamList(key: string, route: string, api: Api): EntryList {
  const ask = (change: { value?: string | null; expected?: string | null }) => api<{ value: string | null; swapped?: boolean }>("", "POST", { key, ...change }, route);
  const inOrder = ordered(), parse = (value: string | null): readonly Entry[] => JSON.parse(value ?? "[]");
  // What the list was when last seen here. Undefined: not known, so it is read before it is changed.
  let seen: string | null | undefined;
  const look = async () => seen = (await ask({})).value;
  return {
    read: () => inOrder(async () => parse(await look())),
    change: next => inOrder(async () => {
      for (;;) {
        const expected = seen === undefined ? await look() : seen, now = parse(expected), list = next(now);
        if (list === now) return now;
        const value = list.length ? JSON.stringify(list) : null;
        seen = undefined;
        if ((await ask({ expected, value })).swapped) { seen = value; return list; }
      }
    }),
  };
}

/**
 * The new conversation as this window writes it. Every open window has its own draft and its own messages on their way. What a closed one
 * left waits for the next box: its last draft in an empty one, the rest offered beside it. A window just opened also shows the draft another
 * open one has: what is written over that is a draft of its own.
 * `handedOver`: the draft before this one is still leaving the list for its conversation.
 */
function createNewDraft(list: EntryList, windows: OpenWindows, evidence: boolean, handedOver?: Promise<unknown>): Draft {
  // What the box was last given or saved, and what it had before that.
  let saved: Entry | undefined, previous: Entry | undefined;
  /** The entries that are this draft, older versions included: nothing else is ever replaced or removed, the next new conversation's draft neither. */
  const versions = new Set<string>();
  // `unsaved`: the list does not have `saved` yet. `looked`: the box had words or was read, so another open window's draft stays out of it.
  let unsaved = false, unchanged = false, looked = false, queued = false, pending: Promise<unknown> | undefined;
  let typed: { value: string; base: string } | undefined;
  /** The messages kept or offered here. */
  const known = new Map<string, Entry>();
  /** In-flight send's recovery base, kept until held, sent, or superseded after the send finishes even if new typing overwrites `saved` and `previous`. */
  let sendingBase: { text: string; base: string | undefined } | undefined;
  const mine = (one: Entry) => Boolean(one.draft) && one.from === windows.id;
  const owner = { from: windows.id, tab: windows.tab };
  /** What the box shows of the list: its own words before any older draft of this window that could not leave the list. */
  const shown = (now: readonly Entry[], others: ReadonlySet<string>) => {
    const left = now.filter(one => !others.has(one.from) && !known.has(one.id));
    return now.find(one => one.id === saved?.id) ?? now.find(mine) ?? lastDraft(left, one => one.tab === windows.tab) ?? lastDraft(left) ?? (looked ? undefined : lastDraft(now));
  };
  /** What was typed over: text put back without an input event is still what it was. */
  const baseOf = (text: string) => {
    if (typed?.value === text) return typed.base;
    if (saved?.text === text) return saved.base;
    if (previous?.text === text) return previous.base;
    if (sendingBase?.text === text) return sendingBase.base;
    return [...known.values()].find(one => one.text === text)?.base;
  };
  /** A closed window's draft that is in the box now is this window's, unless another one was first. */
  const takeOver = (left: Entry) => list.change(now => now.some(one => one.id === left.id && one.from === left.from)
    ? now.map(one => one.id === left.id ? { ...one, ...owner } : one) : now)
    .then(now => { if (now.some(one => one.id === left.id && mine(one))) versions.add(left.id); });
  const save = (text: string) => {
    const base = evidence ? baseOf(text) : undefined;
    previous = saved;
    const edit = saved = text ? { id: crypto.randomUUID(), text, ...owner, draft: true, ...(base === undefined ? {} : { base }) } : undefined;
    draft.savedEdit = saved?.id;
    if (saved) versions.add(saved.id);
    looked = unsaved = true;
    const written = () => { if (saved === edit) unsaved = false; };
    // Only the last of the edits made during a slow write is written after it.
    if (queued) { void pending!.then(written, () => undefined); return pending!; }
    queued = true;
    const writing = pending = list.change(now => {
      queued = false;
      const rest = now.filter(one => !versions.has(one.id));
      return saved && mine(saved) ? [...rest, saved] : rest.length === now.length ? now : rest;
    });
    writing.then(written, () => { queued = false; if (pending === writing) pending = undefined; });
    return writing;
  };
  let restoring: Promise<string> | undefined;
  const restore = async () => {
    if (handedOver && !draft.sending) await handedOver;
    if (draft.sending) return draft.left ?? "";
    // A refused send stays with this window's attachments across conversation switches, and words that could not be saved are only here.
    if (!unchanged && !unsaved) {
      const reading = draft.reading = {};
      const now = await list.read(), others = await windows.others();
      // Another one when the person wrote here meanwhile, or came back again.
      if (draft.reading === reading) {
        delete draft.reading;
        saved = shown(now, others);
        // Not waited for: from here on what the person writes comes after these words, not instead of them.
        if (saved && mine(saved)) versions.add(saved.id);
        else if (saved && !others.has(saved.from)) takeOver(saved).catch(() => undefined);
        typed = saved?.base === undefined ? undefined : { value: saved.text, base: saved.base };
        looked = true;
      }
    }
    draft.savedEdit = saved?.id;
    return saved?.text ?? "";
  };
  const draft: Draft = {
    read() {
      // Mount and the first suggested message must see the same words. An edit or a new mount ends that read.
      if (restoring && draft.reading && !draft.sending) return restoring;
      const reading = restoring = restore().finally(() => { if (restoring === reading) restoring = undefined; });
      return reading;
    },
    async write(text) {
      if (evidence && pending && saved?.text === text) return pending;
      // Putting an edit back is not a new one. Fresh input clears savedEdit, even when the person retypes the same words.
      unchanged = !unsaved && Boolean(draft.savedEdit) && saved?.id === draft.savedEdit && saved?.text === text;
      if (!unchanged) await save(text);
    },
    async sent() {
      const sent = saved;
      unchanged = unsaved = false;
      saved = typed = undefined;
      sendingBase = undefined;
      // An older version of it goes too, when the last one could not be saved. Words written since then stay.
      if (sent) await list.change(now => now.filter(one => one.id !== sent.id && (one.id === saved?.id || !versions.has(one.id))));
    },
    beginSend() {
      if (!evidence) return;
      const current = saved ?? (typed ? { text: typed.value, base: typed.base } : undefined);
      sendingBase = current ? { text: current.text, base: typed?.value === current.text ? typed.base : current.base } : undefined;
    },
    baseOf(text) {
      return evidence ? baseOf(text) : undefined;
    },
    // A closed window's draft is still a draft of a new conversation: it waits for the next one.
    async ownHeld() {
      const now = await list.read(), others = await windows.others();
      return now.filter(one => known.has(one.id) && !one.draft && !others.has(one.from)).map(one => evidence ? asHeld(one) : asMessage(one));
    },
    held: {
      async read() {
        await handedOver;
        const now = await list.read(), others = await windows.others(), inBox = shown(now, others);
        const held = now.filter(one => one !== inBox && !mine(one) && !others.has(one.from));
        for (const one of held) known.set(one.id, one);
        return held.map(asMessage);
      },
      keep(message) {
        const base = evidence ? (sendingBase?.text === message.text ? sendingBase.base : baseOf(message.text)) : undefined;
        const one = { ...asMessage(message), ...owner, ...(base === undefined ? {} : { base }) };
        if (sendingBase?.text === message.text) sendingBase = undefined;
        known.set(one.id, one);
        return list.change(now => [...without(now, one.id), one]);
      },
      drop: id => list.change(now => without(now, id)),
    },
    ...(evidence ? { capture(text: string, before?: string) {
      if (!draft.sending) sendingBase = undefined;
      if (before !== undefined) typed = { value: text, base: baseOf(before) ?? before };
      else if (typed?.value !== text) typed = undefined;
      return save(text);
    } } : {}),
  };
  return draft;
}
const asMessage = ({ id, text }: ComposerHeldMessage): ComposerHeldMessage => ({ id, text });
const asHeld = ({ id, text, base }: HeldMessage): HeldMessage => ({ id, text, ...(base === undefined ? {} : { base }) });

/** The Host kept a different draft. An explicit Send may consume only the submitted version. */
class DraftChanged extends Error {
  constructor(readonly revision: number) { super(globalThis.t.text("workbench.assistant-send.draft-unconfirmed")); }
}

function createWorkDraft(
  id: string, options: Options, worksIn: Promise<void>,
  going: Map<string, Flight>, later: Map<string, string>, writing: Map<string, { text: string; base?: string; promise: Promise<number> }>,
  before?: { read(): Promise<HeldMessage[]>; drop(id: string): Promise<unknown> }, delivered?: string,
): Draft {
  const { workAddress, host, api, session } = options;
  const evidence = Boolean(host.teamComposerDrafts);
  const path = workApiPath(id, "/draft");
  let edited = false;
  const current = () => session.works.find(row => row.work_id === id);
  // A rejected draft must survive a list refresh, but only an interrupted save can resume on reconnect.
  let unsaved: { text: string; reason: "lost" } | { text: string; reason: "refused"; receipt: Promise<number> }
    | { text: string; reason: "conflict"; revision: number } | undefined;
  // Keep the base through the edit timer, queued writes, a conflict and Send's prepare/restore.
  let protectedRevision: number | undefined;
  // Only receipts from this writer can advance a queued edit past the version it started from.
  let confirmed = 0;
  let unowned: { text: string; revision: number } | undefined;
  let saved: { text: string; base: string | undefined } | undefined;
  let previous: { text: string; base: string | undefined } | undefined;
  let typed: { value: string; base: string } | undefined;
  let sendingBase: { text: string; base: string | undefined } | undefined;
  const known = new Map<string, HeldMessage>();
  const protect = (revision: number | undefined) => {
    if (protectedRevision === undefined && revision !== undefined) protectedRevision = Math.max(revision, confirmed);
  };
  const cleared = (revision: number) => {
    confirmed = Math.max(confirmed, revision);
    if (protectedRevision !== undefined) protectedRevision = Math.max(protectedRevision, confirmed);
  };
  const baseOf = (text: string): string | undefined => {
    if (typed?.value === text) return typed.base;
    if (saved?.text === text) return saved.base;
    if (previous?.text === text) return previous.base;
    if (sendingBase?.text === text) return sendingBase.base;
    const fromKnown = [...known.values()].find(one => one.text === text)?.base;
    if (fromKnown !== undefined) return fromKnown;
    const cached = current()?.held_drafts as readonly HeldMessage[] | undefined;
    return cached?.find(one => one.text === text)?.base;
  };
  const syncCached = (savedWork: AssistantWork, guard: boolean) => {
    const cached = current();
    if (cached && guard && cached.draft_revision <= savedWork.draft_revision) {
      cached.draft = savedWork.draft;
      cached.draft_revision = savedWork.draft_revision;
      cached.revision = Math.max(cached.revision, savedWork.revision);
    }
  };
  const writeText = (text: string, fixed?: { readonly base: string | undefined }) => {
    const base = evidence ? (fixed ? fixed.base : baseOf(text)) : undefined;
    const pending = writing.get(id), work = current();
    if (!edited && !fixed) {
      if (pending?.text === text && (!evidence || pending.base === base)) return pending.promise;
      if (!pending && unowned?.text === text && (!evidence || (saved ? saved.text === text && saved.base === base : base === undefined))) return Promise.resolve(unowned.revision);
      if (!pending && work?.draft === text && (!evidence || (saved ? saved.text === text && saved.base === base : base === undefined))) return Promise.resolve(work.draft_revision);
    }
    edited = false;
    unsaved = undefined;
    if (evidence) {
      previous = saved;
      saved = text ? { text, base } : undefined;
    }
    if (going.has(id)) later.set(id, text);
    if (work) work.draft = text;
    const route = workAddress(path);
    const offline = globalThis.navigator?.onLine === false;
    const baseRevision = work?.draft_revision;
    if (offline) protect(baseRevision);
    const save = async () => {
      // A preceding write can lose its acknowledgement while this edit waits in the queue.
      const expected = protectedRevision;
      const result = await api<DraftResult>("", "POST", { draft: text, ...(expected === undefined ? {} : { expected_draft_revision: expected }), ...(base === undefined ? {} : { base }) }, route);
      const savedWork = savedDraft(result, id, host.translate);
      if (expected !== undefined && savedWork.draft !== text) throw new DraftChanged(expected);
      // Identical text confirms durability, never ownership. The next Send must not consume another window's edit.
      unowned = !result.saved && expected !== undefined ? { text, revision: expected } : undefined;
      if (result.saved) cleared(savedWork.draft_revision);
      syncCached(savedWork, writing.get(id)?.promise === run);
      return unowned?.revision ?? savedWork.draft_revision;
    };
    const run: Promise<number> = pending ? pending.promise.then(save, save) : save();
    const done = (failed: boolean, error?: unknown) => {
      // Protect the whole queue even if a newer edit already owns its last position.
      const lost = failed && (statusOf(error) === 0 && codeOf(error) === UI_HOST_CLIENT_CODES.outcomeUnknown
        || (!codeOf(error) && (offline || globalThis.navigator?.onLine === false)));
      if (lost) protect(baseRevision);
      if (writing.get(id)?.promise !== run) return;
      if (failed) {
        if (!edited) unsaved = error instanceof DraftChanged
          ? { text, reason: "conflict", revision: error.revision }
          : lost && protectedRevision !== undefined ? { text, reason: "lost" }
          : { text, reason: "refused", receipt: run };
        edited = true;
      } else if (!edited) protectedRevision = undefined;
      writing.delete(id);
    };
    writing.set(id, { text, ...(base === undefined ? {} : { base }), promise: run });
    void run.then(() => done(false), error => done(true, error));
    return run;
  };
  // The delayed composer save can outlive a team capture's refusal. A new edit clears it; Send uses prepare.
  const write = (text: string) => evidence && unsaved?.reason === "refused" && unsaved.text === text
    ? unsaved.receipt : writeText(text);
  const changeHeld = async (held: { keep: HeldMessage } | { drop: string }) => {
    const savedWork = savedDraft(await api("", "POST", { held }, workAddress(workApiPath(id, "/held-draft"))), id, host.translate);
    const cached = session.works.find(row => row.work_id === id);
    if (cached) cached.held_drafts = savedWork.held_drafts;
  };
  // A new conversation's held messages move here with its draft, before anything else is said about them. The one that was
  // delivered, and so began this conversation, is no longer waiting for anything.
  const heldMoved = before?.read().then(async messages => {
    for (const keep of messages) {
      if (keep.id !== delivered) {
        if (evidence) known.set(keep.id, keep);
        await changeHeld({ keep });
      }
      await before.drop(keep.id);
    }
  });
  const inOrder = ordered(heldMoved);
  return {
    serializesWrites: true,
    heldMoved,
    held: {
      read: () => inOrder(async () => {
        await worksIn;
        const list = (session.works.find(row => row.work_id === id)?.held_drafts ?? []) as readonly HeldMessage[];
        if (evidence) for (const one of list) known.set(one.id, one);
        return list.map(asMessage);
      }),
      keep: message => {
        const base = evidence ? (sendingBase?.text === message.text ? sendingBase.base : baseOf(message.text)) : undefined;
        const one: HeldMessage = { ...asMessage(message), ...(base === undefined ? {} : { base }) };
        if (sendingBase?.text === message.text) sendingBase = undefined;
        if (evidence) known.set(one.id, one);
        return inOrder(() => changeHeld({ keep: one }));
      },
      // One offered here from a closed window's draft is still in the new conversation's list.
      drop: drop => {
        known.delete(drop);
        return inOrder(async () => { await before?.drop(drop); await changeHeld({ drop }); });
      },
    },
    async sent() {
      unsaved = undefined; protectedRevision = undefined; unowned = undefined; edited = false;
      if (!evidence) return;
      const was = sendingBase?.text;
      sendingBase = undefined;
      if (!later.has(id) && (was === undefined || saved?.text === was)) saved = typed = undefined;
    },
    cleared,
    retryWrite() {
      if (!unsaved || unsaved.reason === "refused" || writing.has(id)) return;
      // Reconnect can precede our own Send receipt. Only that confirmed clear can advance the failed edit's base.
      if (unsaved.reason === "conflict" && (protectedRevision === undefined || protectedRevision <= unsaved.revision)) return;
      return write(unsaved.text).then(() => undefined);
    },
    read: () => later.has(id) ? Promise.resolve(later.get(id)!) : going.has(id) ? Promise.resolve("")
      : worksIn.then(() => writing.get(id)?.text ?? unsaved?.text ?? current()?.draft ?? ""),
    async settle(revision: number) {
      sendingBase = undefined;
      const result = await api<DraftResult>("", "POST", { draft: "", expected_draft_revision: revision }, workAddress(path));
      const savedWork = savedDraft(result, id, host.translate);
      if (result.saved) cleared(savedWork.draft_revision);
      syncCached(savedWork, !writing.has(id));
    },
    capture(text?: string, beforeText?: string) {
      edited = true; unsaved = undefined;
      if (globalThis.navigator?.onLine === false) protect(current()?.draft_revision);
      if (!evidence || text === undefined) return;
      if (!going.has(id)) sendingBase = undefined;
      if (beforeText !== undefined) typed = { value: text, base: baseOf(beforeText) ?? beforeText };
      else if (typed?.value !== text) typed = undefined;
      return writeText(text);
    },
    async prepare(text: string) {
      if (evidence) sendingBase = { text, base: baseOf(text) };
      try { return await writeText(text); }
      catch (error) { if (error instanceof DraftChanged) return error.revision; throw error; }
    },
    promoteWrite: (text, base) => writeText(text, { base }),
    write,
  };
}

export function createDrafts(options: Options) {
  const { newDraftKey, store, host, api, session, getDraft, input } = options;
  let worksArrived!: () => void; const worksIn = new Promise<void>((resolve) => { worksArrived = resolve; });
  const going = new Map<string, Flight>(), later = new Map<string, string>(), writing = new Map<string, { text: string; base?: string; promise: Promise<number> }>();
  const draftAdapters = new Map<string, Draft>();
  const archived = new Map<string, Draft>();
  const retainForRestore = (id: string) => {
    const draft = draftAdapters.get(id);
    return () => { if (draft) archived.set(id, draft); };
  };
  const restore = (id: string) => {
    const draft = archived.get(id);
    if (draft) draftAdapters.set(id, draft);
    archived.delete(id);
  };
  let handedOver: Promise<unknown> | undefined;
  const makeDraft = (id: string | null, before?: { read(): Promise<HeldMessage[]>; drop(id: string): Promise<unknown> }, delivered?: string): Draft => id
    ? createWorkDraft(id, options, worksIn, going, later, writing, before, delivered)
    : createNewDraft(host.teamComposerDrafts ? teamList(newDraftKey(), host.route("/api/assistant/composer-draft"), api) : localList(newDraftKey(), store),
      options.windows, Boolean(host.teamComposerDrafts), handedOver);
  const draftFor = (id: string | null) => {
    const key = id || newDraftKey();
    const existing = draftAdapters.get(key);
    if (existing) return existing;
    const draft = makeDraft(id);
    // The first Send promotes this object in place. Its editor and subscription stay mounted.
    draft.onReconnect = (retry, signal) => {
      draft.reconnected = retry;
      signal.addEventListener("abort", () => { if (draft.reconnected === retry) delete draft.reconnected; }, { once: true });
    };
    draftAdapters.set(key, draft);
    return draft;
  };
  // Capture the person's edit before the view can close. A programmatic fill alone carries no recovery evidence.
  let beforeEdit: { draft: Draft | null; value: string } | undefined;
  input.addEventListener("beforeinput", event => {
    beforeEdit = event.isTrusted && getDraft()?.capture ? { draft: getDraft(), value: input.value } : undefined;
  }, { signal: session.signal });
  input.addEventListener("input", event => {
    const base = event.isTrusted && beforeEdit?.draft === getDraft() ? beforeEdit?.value : undefined;
    beforeEdit = undefined;
    const owner = getDraft();
    if (owner) { delete owner.savedEdit; delete owner.reading; owner.left = input.value; }
    void owner?.capture?.(input.value, base)?.catch(() => undefined);
  }, { signal: session.signal });
  /** Before the box turns to another receiver, or its new conversation gets a name. */
  const noteLeft = () => {
    const draft = getDraft();
    if (!draft) return;
    if (input.value || !draft.reading) draft.left = input.value;
    delete draft.reading;
  };
  /** The box has handed over this new conversation's message; call the result once its answer is known. */
  const sending = (draft: Draft) => {
    draft.beginSend?.();
    draft.left = "";
    draft.sending = true;
    return () => { delete draft.sending; };
  };
  /** The new conversation has become `id`: its draft goes along, also while the box is another receiver's. `delivered` is the message that began it. */
  const promote = (id: string, delivered: string | undefined, onFailure: (error: unknown) => void) => {
    const key = newDraftKey(), adapter = draftAdapters.get(key);
    if (!adapter || draftAdapters.has(id)) return;
    if (adapter === getDraft()) noteLeft();
    const next = adapter.left, nextBase = next ? adapter.baseOf?.(next) : undefined, saved = adapter.sent, { held, ownHeld } = adapter;
    draftAdapters.delete(key);
    delete adapter.capture;
    delete adapter.beginSend;
    delete adapter.baseOf;
    delete adapter.promoteWrite;
    delete adapter.savedEdit;
    delete adapter.left;
    delete adapter.sending;
    delete adapter.ownHeld;
    const work = makeDraft(id, held && { ...held, read: ownHeld! }, delivered);
    // A mounted editor keeps hold of `held` itself: what it lets go of later must leave the conversation's list.
    Object.assign(adapter, work, held && { held: Object.assign(held, work.held) });
    draftAdapters.set(id, adapter);
    const moved = (next ? (work.promoteWrite ? work.promoteWrite(next, nextBase) : adapter.write(next)) : Promise.resolve()).then(() => saved?.()).catch(onFailure);
    handedOver = Promise.all([moved, work.heldMoved?.catch(() => undefined)]);
  };
  return { writing, draftFor, retainForRestore, restore, noteLeft, sending, promote, going, later, draftAdapters, worksArrived };
}
