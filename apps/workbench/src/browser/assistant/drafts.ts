import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ComposerDraftAdapter, ComposerHeldMessage, InteractionValues } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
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
  return error instanceof Error ? error : new Error(readText("workbench.subtask-conversation.draft-unsaved"));
}

type Change = { value: string | null; typedBase?: string; expected?: string | null };
type Saved = { value: string | null; swapped?: boolean };
export interface Draft extends Omit<ComposerDraftAdapter, "write"> {
  write(text: string): Promise<unknown>;
  savedEdit?: string;
  /** What the box last held for this draft: words not sent yet, without those of a send on its way. */
  left?: string;
  /** Set until the stored words have been read or the person writes here: an empty box does not yet mean that there are none. */
  reading?: object;
  /** A message left from here: this window's words are in `left`, and the shared draft may hold another window's. Set until that is read again. */
  asked?: "waiting" | "answered";
  /** The held messages this window kept or showed. Every window's are in the one list. */
  ownHeld?(): Promise<ComposerHeldMessage[]>;
  /** The held messages a new conversation brought along have left the shared list. */
  heldMoved?: Promise<unknown>;
  capture?(text: string, before?: string): Promise<unknown> | void;
  prepare?(text: string): Promise<number>;
  settle?(revision: number): Promise<void>;
}
export interface Flight { text: string; mount: string | null }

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
  host: Host;
  api: Api;
  session: Session;
  getDraft: () => Draft | null;
  input: HTMLTextAreaElement;
}

function createNewLocalDraft(key: string, store: Store): Draft {
  type Typed = { edit: string; text: string };
  // Compare the edit we actually read or wrote. Another window may
  // have started a new draft with exactly the same words.
  let saved: Typed | null = null, recovered = false;
  const stored = (): Partial<Typed> & { held?: ComposerHeldMessage[] } => JSON.parse(store.get(key) || "null") ?? {};
  const typedIn = ({ edit, text }: Partial<Typed>) => edit && text ? { edit, text } : null;
  const put = (typed: Typed | null, held: readonly ComposerHeldMessage[] = []) => {
    const next = typed || held.length ? JSON.stringify({ ...typed, ...(held.length ? { held } : {}) }) : null;
    store.set(key, next);
    if (store.get(key) !== next) throw Object.assign(new Error("Assistant draft storage rejected the edit"), { text_key: "workbench.assistant.draft-save-failed" });
  };
  return {
    async read() {
      // A refused send stays with this window's attachments across conversation switches.
      if (!recovered) saved = typedIn(stored());
      this.savedEdit = saved?.edit;
      return saved?.text ?? "";
    },
    async write(text) {
      // Restoring an edit must not overwrite a newer draft in another window.
      // Fresh input clears savedEdit, even when the person retypes the same words.
      recovered = !!this.savedEdit && saved?.edit === this.savedEdit && saved.text === text;
      if (recovered) return;
      saved = text ? { edit: crypto.randomUUID(), text } : null;
      put(saved, stored().held);
      this.savedEdit = saved?.edit;
    },
    async sent() {
      recovered = false;
      const now = stored();
      if (saved && saved.edit === now.edit) put(null, now.held);
    },
    held: {
      read: async () => stored().held ?? [],
      async keep(message) { const now = stored(); put(typedIn(now), [...without(now.held, message.id), message]); },
      async drop(id) { const now = stored(); put(typedIn(now), without(now.held, id)); },
    },
  };
}

const without = (held: readonly ComposerHeldMessage[] = [], id: string) => held.filter(one => one.id !== id);

/** Runs one owner's writes in the order they were asked for. */
function ordered(after: Promise<unknown> = Promise.resolve()) {
  after.catch(() => undefined);
  return <T>(job: () => Promise<T>): Promise<T> => {
    const next = after.then(job, job);
    after = next;
    return next;
  };
}

function createTeamNewDraft(key: string, route: string, api: Api): Draft {
  const change = (draft: Partial<Change> & { key?: string }) => api<Saved>("", "POST", { key, ...draft }, route);
  let pending: Promise<Saved> | undefined, queued: { draft: Change } | undefined;
  let current: Change | undefined, typed: { value: string; base: string } | undefined;
  const queue = (draft: Change) => {
    if (queued) { queued.draft = draft; return pending!; }
    const next = queued = { draft };
    const saved = (pending ?? Promise.resolve()).catch(() => undefined).then(() => {
      queued = undefined;
      return change(next.draft);
    });
    pending = saved;
    void saved.catch(() => { if (pending === saved) pending = undefined; });
    return saved;
  };
  const write = (text: string) => {
    const value = text || null, typedBase = value !== null && typed?.value === value ? typed.base : undefined;
    if (current?.value === value && current.typedBase === typedBase && pending) return pending;
    return queue(current = { value, ...(typedBase === undefined ? {} : { typedBase }) });
  };
  // The held messages are a row of their own beside the draft: its compare-and-swap is about one text.
  const heldKey = key + ":held", inOrder = ordered();
  const parse = (value: string | null): ComposerHeldMessage[] => JSON.parse(value ?? "[]");
  const rewrite = (next: (now: ComposerHeldMessage[]) => ComposerHeldMessage[]) => inOrder(async () => {
    for (let swapped: boolean | undefined = false; swapped === false;) {
      const { value: expected } = await change({ key: heldKey }), list = next(parse(expected));
      ({ swapped } = await change({ key: heldKey, expected, value: list.length ? JSON.stringify(list) : null }));
    }
  });
  return { write,
    held: { read: () => inOrder(async () => parse((await change({ key: heldKey })).value)), keep: message => rewrite(now => [...without(now, message.id), message]), drop: id => rewrite(now => without(now, id)) },
    capture(text, before) {
      if (before !== undefined) typed = { value: text, base: typed?.value === before ? typed.base : before };
      else if (typed?.value !== text) typed = undefined;
      return write(text);
    },
    async read() {
      const loading = current, reading = this.reading = {};
      await pending?.catch(() => undefined);
      const { value } = await change({});
      if (this.reading === reading) delete this.reading;
      if (current === loading && value !== current?.value) {
        current = { value };
        typed = undefined;
        pending = undefined;
      }
      return value ?? "";
    },
    async sent() {
      const snapshot = current;
      if (!snapshot?.value) return;
      await pending?.catch(() => undefined);
      if (current !== snapshot) return;
      current = { value: null };
      typed = undefined;
      const clearing = queue({ expected: snapshot.value, value: null });
      const { swapped } = await clearing;
      if (!swapped && pending === clearing) pending = undefined;
    },
  };
}

/**
 * Every window writes its new conversation in one shared draft. While this window's message is on its way it takes nothing in from there,
 * nor afterwards over words it still has. `handedOver`: the draft before this one is still leaving the store for its conversation.
 */
function sharedDraft(draft: Draft, handedOver?: Promise<unknown>): Draft {
  const { read, held } = draft, own = new Set<string>();
  const keepsOwn = () => draft.asked === "waiting" || Boolean(draft.asked && draft.left);
  return Object.assign(draft, {
    async read(signal: AbortSignal) {
      if (handedOver && !keepsOwn()) await handedOver;
      if (keepsOwn()) return draft.left ?? "";
      delete draft.asked;
      return read.call(draft, signal);
    },
  }, held && {
    ownHeld: async () => (await held.read()).filter(one => own.has(one.id)),
    held: {
      async read() { await handedOver; const all = await held.read(); for (const { id } of all) own.add(id); return all; },
      keep(message: ComposerHeldMessage) { own.add(message.id); return held.keep(message); },
      drop: held.drop,
    },
  });
}

function createWorkDraft(
  id: string, options: Options, worksIn: Promise<void>,
  going: Map<string, Flight>, later: Map<string, string>, writing: Map<string, { text: string; promise: Promise<number> }>,
  before?: Draft["held"], delivered?: string,
): Draft {
  const { workAddress, host, api, session } = options;
  const path = workApiPath(id, "/draft");
  let edited = false;
  const syncCached = (saved: AssistantWork, guard: boolean) => {
    const cached = session.works.find(row => row.work_id === id);
    if (cached && guard && cached.draft_revision <= saved.draft_revision) {
      cached.draft = saved.draft;
      cached.draft_revision = saved.draft_revision;
      cached.revision = Math.max(cached.revision, saved.revision);
    }
  };
  const write = (text: string) => {
    const pending = writing.get(id), work = session.works.find(row => row.work_id === id);
    if (!edited) {
      if (pending?.text === text) return pending.promise;
      if (!pending && work?.draft === text) return Promise.resolve(work.draft_revision);
    }
    edited = false;
    if (going.has(id)) later.set(id, text);
    if (work) work.draft = text;
    const route = workAddress(path);
    const save = () => api("", "POST", { draft: text }, route);
    const run = (pending ? pending.promise.then(save, save) : save()).then(result => {
      const saved = savedDraft(result, id, host.translate);
      syncCached(saved, writing.get(id)?.promise === run);
      return saved.draft_revision;
    });
    const done = (failed: boolean) => {
      if (writing.get(id)?.promise !== run) return;
      if (failed) edited = true;
      writing.delete(id);
    };
    writing.set(id, { text, promise: run });
    void run.then(() => done(false), () => done(true));
    return run;
  };
  const changeHeld = async (held: { keep: ComposerHeldMessage } | { drop: string }) => {
    const saved = savedDraft(await api("", "POST", { held }, workAddress(workApiPath(id, "/held-draft"))), id, host.translate);
    const cached = session.works.find(row => row.work_id === id);
    if (cached) cached.held_drafts = saved.held_drafts;
  };
  // A new conversation's held messages move here with its draft, before anything else is said about them. The one that was
  // delivered, and so began this conversation, is no longer waiting for anything.
  const heldMoved = before?.read().then(async messages => {
    for (const keep of messages) { if (keep.id !== delivered) await changeHeld({ keep }); await before.drop(keep.id); }
  });
  const inOrder = ordered(heldMoved);
  return {
    serializesWrites: true,
    heldMoved,
    held: {
      read: () => inOrder(async () => { await worksIn; return session.works.find(row => row.work_id === id)?.held_drafts ?? []; }),
      keep: keep => inOrder(() => changeHeld({ keep })),
      drop: drop => inOrder(() => changeHeld({ drop })),
    },
    sent: async () => {},
    read: () => later.has(id) ? Promise.resolve(later.get(id)!) : going.has(id) ? Promise.resolve("")
      : worksIn.then(() => writing.get(id)?.text ?? session.works.find((work) => work.work_id === id)?.draft ?? ""),
    async settle(revision: number) {
      const saved = savedDraft(await api("", "POST", { draft: "", expected_draft_revision: revision }, workAddress(path)), id, host.translate);
      syncCached(saved, !writing.has(id));
    },
    capture() { edited = true; },
    prepare: write,
    write,
  };
}

export function createDrafts(options: Options) {
  const { newDraftKey, store, host, api, session, getDraft, input } = options;
  let worksArrived!: () => void; const worksIn = new Promise<void>((resolve) => { worksArrived = resolve; });
  const going = new Map<string, Flight>(), later = new Map<string, string>(), writing = new Map<string, { text: string; promise: Promise<number> }>();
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
  const makeDraft = (id: string | null, before?: Draft["held"], delivered?: string): Draft => id
    ? createWorkDraft(id, options, worksIn, going, later, writing, before, delivered)
    : sharedDraft(host.teamComposerDrafts
      ? createTeamNewDraft(newDraftKey(), host.route("/api/assistant/composer-draft"), api)
      : createNewLocalDraft(newDraftKey(), store), handedOver);
  const draftFor = (id: string | null) => {
    const key = id || newDraftKey();
    if (!draftAdapters.has(key)) draftAdapters.set(key, makeDraft(id));
    return draftAdapters.get(key)!;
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
    if (draft && (input.value || !draft.reading)) draft.left = input.value;
  };
  /** The box has handed over this new conversation's message; call the result once its answer is known. */
  const sending = (draft: Draft) => {
    draft.left = "";
    draft.asked = "waiting";
    return () => { if (draft.asked) draft.asked = "answered"; };
  };
  /** The box is this new conversation's now, not a discussion's or a page's. */
  const newInBox = () => draftAdapters.get(newDraftKey()) === getDraft();
  /** The new conversation has become `id`: its draft goes along, also while the box is another receiver's. `delivered` is the message that began it. */
  const promote = (id: string, delivered: string | undefined, onFailure: (error: unknown) => void) => {
    const key = newDraftKey(), adapter = draftAdapters.get(key);
    if (!adapter || draftAdapters.has(id)) return;
    if (adapter === getDraft()) noteLeft();
    const next = adapter.left, saved = adapter.sent, { held, ownHeld } = adapter;
    draftAdapters.delete(key);
    delete adapter.capture;
    delete adapter.savedEdit;
    delete adapter.left;
    delete adapter.asked;
    delete adapter.ownHeld;
    const work = makeDraft(id, held && { ...held, read: ownHeld! }, delivered);
    // A mounted editor keeps hold of `held` itself: what it lets go of later must leave the conversation's list.
    Object.assign(adapter, work, held && { held: Object.assign(held, work.held) });
    draftAdapters.set(id, adapter);
    const moved = (next ? adapter.write(next) : Promise.resolve()).then(() => saved?.()).catch(onFailure);
    handedOver = Promise.all([moved, work.heldMoved?.catch(() => undefined)]);
  };
  return { writing, draftFor, retainForRestore, restore, noteLeft, sending, newInBox, promote, going, later, draftAdapters, worksArrived };
}
