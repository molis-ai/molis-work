import { saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import type { ComposerDraftAdapter, ComposerOptions } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { composerDraft, composerDraftKey, staleComposerDrafts } from "../composer-rules.js";
import { editedInput } from "../unsaved-inputs.js";
import type { Composer, EditorSnapshot } from "./composer-state.js";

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
  let timer = 0, pending: string | undefined, edited = false, unsaved = false;
  let status: (failed: boolean) => void;
  const refused = (failed: boolean) => { unsaved = failed; status(failed); };
  const write = (text: string, sent = false) => {
    if (local) { refused(!local.write(text)); return; }
    if (!adapter) return;
    const send = async () => sent && adapter.sent ? adapter.sent() : adapter.write(text);
    // An owner with its own queue must see the submitted edit before submit captures its revision.
    const prior = state.writing;
    const current = (prior && !adapter.serializesWrites ? prior.then(send) : send()).then(() => refused(false), () => refused(true));
    state.writing = current;
    void current.then(() => { if (state.writing === current) state.writing = undefined; });
    return current;
  };
  const flush = () => {
    clearTimeout(timer);
    if (pending === undefined) return state.writing;
    const text = pending; pending = undefined;
    return write(text);
  };
  const discard = () => { clearTimeout(timer); pending = undefined; };
  return {
    local, adapter, flush, discard,
    get edited() { return edited; },
    observe(signal: AbortSignal, update: (failed: boolean) => void) {
      status = update;
      window.addEventListener("pagehide", flush, { signal });
      saveOnDraftFlush(document, flush, signal);
      if (unsaved) status(true);
    },
    save(text: string) {
      edited = true; pending = text; clearTimeout(timer);
      timer = window.setTimeout(flush, 500);
    },
    clear(sent: boolean) { edited = true; discard(); void write("", sent); },
  };
}

export type Submitted = EditorSnapshot & { revision: number };
export type Kept = Pick<Composer, "heldDrafts" | "recovery" | "delivery" | "items" | "phase" | "failure" | "check" | "requestId"> & {
  revision: number; submitted?: Submitted; selection?: { text: string; range: EditorSnapshot["selection"] };
  recoveredText?: string; save?: () => void;
  current?: Composer; waitingFiles?: File[]; writing?: Promise<void>;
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
