import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ComposerDraftAdapter, InteractionValues } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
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

type Change = { value: string | null; typedBase?: string; expected?: string };
type Saved = { value: string | null; swapped?: boolean };
export interface Draft extends Omit<ComposerDraftAdapter, "write"> {
  write(text: string): Promise<unknown>;
  savedEdit?: string;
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

export function createDrafts({ newDraftKey, workAddress, store, host, api, session, getDraft, input }: Options) {
  let worksArrived!: () => void; const worksIn = new Promise<void>((resolve) => { worksArrived = resolve; });
  /* A work's Send (going), edits made meanwhile (later), and each pending draft's text + save promise (writing).
     Edits persist immediately; the Host settles only the draft generation captured before the Send (B10-R3). */
  const going = new Map<string, Flight>(), later = new Map<string, string>(), writing = new Map<string, { text: string; promise: Promise<number> }>();
  const draftAdapters = new Map<string, Draft>();
  // The attachments live on the adapter, never in storage. A list refresh can release
  // it before the archive receipt arrives. Keep its identity only for a local restore.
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
  const draftFor = (id: string | null) => {
    const key = id || newDraftKey();
    if (!draftAdapters.has(key)) draftAdapters.set(key, makeDraft(id));
    return draftAdapters.get(key)!;
  };
  const makeDraft = (id: string | null): Draft => {
    if (!id) {
      const key = newDraftKey();
      if (!host.teamComposerDrafts) {
        // Compare the version we actually read or wrote. Another window may
        // have started a new draft with exactly the same words.
        let saved: string | null = null, recovered = false;
        const snapshot = (edit: string, text: string) => JSON.stringify({ edit, text });
        return {
          async read() {
            // A refused send stays with this window's attachments across conversation switches.
            if (!recovered) saved = store.get(key);
            const value = saved && JSON.parse(saved);
            this.savedEdit = value?.edit;
            return value?.text ?? "";
          },
          async write(text) {
            // Restoring an edit must not overwrite a newer draft in another window.
            // Fresh input clears savedEdit, even when the person retypes the same words.
            recovered = !!this.savedEdit && saved === snapshot(this.savedEdit, text);
            if (recovered) return;
            const edit = text ? crypto.randomUUID() : undefined;
            saved = edit ? snapshot(edit, text) : null;
            store.set(key, saved);
            if (store.get(key) !== saved) throw Object.assign(new Error("Assistant draft storage rejected the edit"), { text_key: "workbench.assistant.draft-save-failed" });
            this.savedEdit = edit;
          },
          async sent() {
            recovered = false;
            if (saved && saved === store.get(key)) store.set(key, null);
          },
        };
      }
      const route = host.route("/api/assistant/composer-draft");
      const change = (draft: Partial<Change>) => api<Saved>("", "POST", { key, ...draft }, route);
      let pending: Promise<Saved> | undefined, queued: { draft: Change } | undefined;
      let current: Change | undefined, typed: { value: string; base: string } | undefined;
      // Keep the latest edit while a save is in flight. Intermediate snapshots need no separate requests.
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
      return { write,
        capture(text, before) {
          if (before !== undefined) typed = { value: text, base: typed?.value === before ? typed.base : before };
          else if (typed?.value !== text) typed = undefined;
          return write(text);
        },
        async read() {
          const loading = current;
          await pending?.catch(() => undefined);
          const { value } = await change({});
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
    const path = "/works/" + encodeURIComponent(id) + "/draft";
    // Promotion, autosave and Send may all request the same edit. Only a fresh
    // input (including retyping identical words) or a failed write needs a new save.
    let edited = false;
    const write = (text: string) => {
      const pending = writing.get(id), work = session.works.find(row => row.work_id === id);
      if (!edited) {
        if (pending?.text === text) return pending.promise;
        if (!pending && work?.draft === text) return Promise.resolve(work.draft_revision);
      }
      edited = false;
      if (going.has(id)) later.set(id, text);
      if (work) work.draft = text;
      // A transition locks new requests immediately after draft-flush.
      const route = workAddress(path);
      const save = () => api("", "POST", { draft: text }, route);
      const run = (pending ? pending.promise.then(save, save) : save()).then(result => {
        const saved = savedDraft(result, id, host.translate);
        const cached = session.works.find(row => row.work_id === id);
        if (writing.get(id)?.promise === run && cached && cached.draft_revision <= saved.draft_revision) {
          cached.draft = saved.draft;
          cached.draft_revision = saved.draft_revision;
          cached.revision = Math.max(cached.revision, saved.revision);
        }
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
    return {
      serializesWrites: true,
      sent: async () => {}, // The Host settles the persistent draft together with the accepted input.
      // A work's draft comes with the list of works. While a Send is on its way the box holds only what was written after it: the
      // Host's draft is the Send's own words, or older ones, and is cleared when the Send lands.
      read: () => later.has(id) ? Promise.resolve(later.get(id)!) : going.has(id) ? Promise.resolve("")
        : worksIn.then(() => writing.get(id)?.text ?? session.works.find((work) => work.work_id === id)?.draft ?? ""),
      async settle(revision: number) {
        const saved = savedDraft(await api("", "POST", { draft: "", expected_draft_revision: revision }, workAddress(path)), id, host.translate);
        const cached = session.works.find(row => row.work_id === id);
        if (cached && !writing.has(id) && cached.draft_revision <= saved.draft_revision) {
          cached.draft = saved.draft;
          cached.draft_revision = saved.draft_revision;
          cached.revision = Math.max(cached.revision, saved.revision);
        }
      },
      capture() { edited = true; },
      prepare: write,
      write,
    };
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
    if (owner) delete owner.savedEdit;
    void owner?.capture?.(input.value, base)?.catch(() => undefined);
  }, { signal: session.signal });

  // Keep the editor, its selection and its file references alive across the first receipt.
  // Subsequent saves belong to the new work. Flush only the draft we just moved.
  const promote = (id: string, onFailure: (error: unknown) => void) => {
    const key = newDraftKey(), adapter = draftAdapters.get(key);
    if (!adapter || adapter !== getDraft() || draftAdapters.has(id)) return;
    const next = input.value;
    const saved = adapter.sent;
    draftAdapters.delete(key);
    delete adapter.capture;
    delete adapter.savedEdit;
    Object.assign(adapter, makeDraft(id));
    draftAdapters.set(id, adapter);
    // Keep the local recovery copy if the destination cannot save the newer text.
    void (next ? adapter.write(next) : Promise.resolve()).then(() => saved?.()).catch(onFailure);
  };

  return { writing, draftFor, retainForRestore, restore, promote, going, later, draftAdapters, worksArrived };
}
