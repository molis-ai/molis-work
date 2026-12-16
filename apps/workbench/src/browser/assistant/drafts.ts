import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ComposerDraftAdapter, InteractionValues } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { Host, Session, Api, Store } from "./types.js";

type Change = { value: string | null; typedBase?: string; expected?: string };
type Saved = { value: string | null; swapped?: boolean };
export interface Draft extends Omit<ComposerDraftAdapter, "write"> {
  write(text: string): Promise<unknown>;
  savedEdit?: string;
  capture?(text: string, before?: string): Promise<unknown>;
  prepare?(text: string): Promise<number>;
  settle?(revision: number): Promise<void>;
}
export interface Flight { text: string; mount: string | null }

type SavedQuestion = Pick<AssistantWork, "draft" | "draft_revision">;

/** A card and its composer fill edit the same answers. Start the first save
 * synchronously for page flush and keep later edits in submission order. */
export function questionDraft(path: string, target: { run_id: string; pending_id: string; pending_revision?: number }, post: (path: string, body: unknown) => Promise<SavedQuestion>) {
  let writing: Promise<SavedQuestion> | undefined;
  return {
    write(values: InteractionValues, draft_revision?: number) {
      const save = () => post(path + "/question-draft", { ...target, values, draft_revision });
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
  store: Store;
  host: Host;
  api: Api;
  session: Session;
  getDraft: () => Draft | null;
  input: HTMLTextAreaElement;
}

export function createDrafts({ newDraftKey, store, host, api, session, getDraft, input }: Options) {
  let worksArrived!: () => void; const worksIn = new Promise<void>((resolve) => { worksArrived = resolve; });
  /* A work's Send (going), edits made meanwhile (later), and each pending draft's text + save promise (writing).
     Edits persist immediately; the Host settles only the draft generation captured before the Send (B10-R3). */
  const going = new Map<string, Flight>(), later = new Map<string, string>(), writing = new Map<string, { text: string; promise: Promise<number> }>();
  const draftAdapters = new Map<string, Draft>();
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
        let saved: string | null = null;
        return {
          async read() {
            saved = store.get(key);
            const value = saved && JSON.parse(saved);
            this.savedEdit = value?.edit;
            return value?.text ?? "";
          },
          async write(text) {
            const edit = text ? crypto.randomUUID() : undefined;
            saved = text ? JSON.stringify({ edit, text }) : null;
            store.set(key, saved);
            if (store.get(key) !== saved) throw new Error("Assistant draft storage rejected the edit");
            this.savedEdit = edit;
          },
          async sent() { if (saved && saved === store.get(key)) store.set(key, null); },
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
    const route = host.route("/api/assistant/works/" + encodeURIComponent(id) + "/draft");
    let unsaved = false;
    const workDraft = {
      sent: async () => {}, // The Host settles the persistent draft together with the accepted input.
      // A work's draft comes with the list of works. While a Send is on its way the box holds only what was written after it: the
      // Host's draft is the Send's own words, or older ones, and is cleared when the Send lands.
      read: () => later.has(id) ? Promise.resolve(later.get(id)!) : going.has(id) ? Promise.resolve("")
        : worksIn.then(() => writing.get(id)?.text ?? session.works.find((work) => work.work_id === id)?.draft ?? ""),
      // Sending reuses the saved generation; every real edit below creates a new one, including retyping the same words.
      async settle(revision: number) {
        const { work: saved } = await api("", "POST", { draft: "", expected_draft_revision: revision }, route);
        const cached = session.works.find(row => row.work_id === id);
        if (cached && !writing.has(id) && cached.draft_revision <= saved.draft_revision) {
          cached.draft = saved.draft;
          cached.draft_revision = saved.draft_revision;
          cached.revision = Math.max(cached.revision, saved.revision);
        }
      },
      prepare(text: string) {
        const pending = writing.get(id), work = session.works.find(row => row.work_id === id);
        return pending?.text === text ? pending.promise : !pending && work?.draft === text && !unsaved
          ? Promise.resolve(work.draft_revision) : this.write(text);
      },
      write: (text: string) => {
        const editing = going.has(id), pending = writing.get(id), work = session.works.find((row) => row.work_id === id);
        if (editing) later.set(id, text);
        unsaved = true;
        if (work) work.draft = text;
        // An account transition locks new requests immediately after draft-flush.
        // Start the first write in that dispatch, serialising only behind a real edit.
        const save = () => api("", "POST", { draft: text }, route);
        const run = (pending ? pending.promise.then(save, save) : save()).then(({ work: saved }) => {
          const cached = session.works.find(row => row.work_id === id);
          if (writing.get(id)?.promise === run) { unsaved = false; if (cached && cached.draft_revision <= saved.draft_revision) { cached.draft = saved.draft; cached.draft_revision = saved.draft_revision; cached.revision = Math.max(cached.revision, saved.revision); } }
          return saved.draft_revision;
        }), done = () => { if (writing.get(id)?.promise === run) writing.delete(id); };
        writing.set(id, { text, promise: run }); run.then(done, done);
        return run;
      },
    };
    return workDraft;
  };
  // Capture the person's edit before the view can close. A programmatic fill alone carries no recovery evidence.
  let beforeEdit: { draft: Draft | null; value: string } | undefined;
  input.addEventListener("beforeinput", event => {
    beforeEdit = event.isTrusted && getDraft()?.capture ? { draft: getDraft(), value: input.value } : undefined;
  });
  input.addEventListener("input", event => {
    const base = event.isTrusted && beforeEdit?.draft === getDraft() ? beforeEdit?.value : undefined;
    beforeEdit = undefined;
    const owner = getDraft();
    if (owner) delete owner.savedEdit;
    void owner?.capture?.(input.value, base).catch(() => undefined);
  });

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

  return { writing, draftFor, promote, going, later, draftAdapters, worksArrived };
}
