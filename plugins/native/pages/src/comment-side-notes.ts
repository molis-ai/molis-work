import type { UiSideContext } from "@molis-ai/molis-work-contracts/platform/ui";
import { readStoredJson, writeStoredJson } from "@molis-ai/molis-work-plugin-sdk/browser";
import { keepDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { icon, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { make, type PagesHost } from "./browser/dom.js";
import { fieldText } from "./whole-characters.js";
import type { CommentCommandResult, CommentDraft } from "./comment-side-client.js";

// Only unsent top-level comments are resumable by target. Replies always belong to a posted thread.
export type CommentSelection = { pending: Record<string, string | null>; notes: string[] };

export interface CommentDraftStoreOptions {
  readonly teamDrafts: PagesHost["drafts"] | undefined;
  readonly projectId: () => string;
  readonly getContext: () => UiSideContext | null;
  readonly getActive: () => string;
  readonly getDraftInput: () => HTMLTextAreaElement;
  readonly onDraftFailed: () => void;
}

export function createCommentDraftStore(opts: CommentDraftStoreOptions) {
  const { teamDrafts, projectId, getContext, getActive, getDraftInput, onDraftFailed } = opts;
  const keyFor = () => "molis.pages.comments:" + projectId();
  let saved: Record<string, unknown> = {};
  if (!teamDrafts) {
    const stored = readStoredJson<unknown>(keyFor(), {});
    if (stored && typeof stored === "object" && !Array.isArray(stored)) saved = stored as Record<string, unknown>;
  }
  const activePages = (saved.__active ||= {}) as Record<string, string>;
  const selections = (saved.__selections ||= {}) as Record<string, CommentSelection>;
  const savedDraft = (key: string) => saved[key] as CommentDraft | undefined;
  const selectionKey = (id: string) => `pages-comment-selection:${id}`;
  const commentKey = (id: string) => `form-draft:pages-comment:${id}`;
  const draftKey = () => getContext()?.object_ref.id + ":" + getActive();
  const draft = (): CommentDraft => savedDraft(draftKey()) ?? (saved[draftKey()] = { body: "", ai: false, reply_to: null, request_id: crypto.randomUUID() });

  const persist = () => {
    if (!teamDrafts && !writeStoredJson(keyFor(), saved)) onDraftFailed();
  };
  const remember = (id: string) => {
    if (teamDrafts) void teamDrafts.write(selectionKey(id), JSON.stringify({ active: activePages[id], ...selections[id] })).catch(onDraftFailed);
    else persist();
  };
  const serialize = ({ body, ...rest }: CommentDraft) => JSON.stringify({ fields: { body }, original: { body: "" }, draft: rest });
  const persistComment = () => {
    if (!teamDrafts) { persist(); return; }
    if (!getContext() || !getActive()) return;
    const id = draftKey(), value = serialize(draft()), area = getDraftInput();
    keepDraft([area], false);
    void teamDrafts.write(commentKey(id), value).then(() => {
      if (id === draftKey() && value === serialize(draft())) keepDraft([area], true);
    }, onDraftFailed);
  };
  const restoreComment = async (key: string) => {
    if (!teamDrafts || savedDraft(key)) return;
    const raw = await teamDrafts.read(commentKey(key));
    if (!raw || savedDraft(key)) return;
    const value = JSON.parse(raw) as { fields?: { body?: string }; draft?: Omit<CommentDraft, "body"> };
    if (typeof value.fields?.body !== "string" || typeof value.draft?.request_id !== "string") throw new Error(uiText.text("pages.comments.draft-unsaved"));
    saved[key] = { ...value.draft, body: value.fields.body };
  };
  // A second opening or refresh must wait for the same selection AND its body, never expose an empty substitute.
  const restoring = new Map<string, Promise<void>>();
  const restoreSelection = (id: string) => {
    if (selections[id]) return;
    const pending = restoring.get(id);
    if (pending) return pending;
    const read = async () => {
      const raw = await teamDrafts?.read(selectionKey(id));
      const { active, pending: pendingMap, notes }: CommentSelection & { active?: string } = raw ? JSON.parse(raw) : { pending: {}, notes: [] };
      if (active) {
        await restoreComment(id + ":" + active);
        activePages[id] = active;
      }
      selections[id] = { pending: pendingMap, notes };
    };
    const work = read().finally(() => restoring.delete(id));
    restoring.set(id, work);
    return work;
  };
  const readNote = (noteKey: string) => saved[noteKey] as string | undefined;
  const writeNote = (noteKey: string, value: string | undefined) => {
    if (value === undefined) delete saved[noteKey];
    else saved[noteKey] = value;
  };
  const setDraft = (key: string, value: CommentDraft) => { saved[key] = value; };
  const deleteDraft = (key: string) => { delete saved[key]; };

  return {
    teamDrafts,
    activePages,
    selections,
    savedDraft,
    setDraft,
    deleteDraft,
    commentKey,
    draftKey,
    draft,
    persist,
    remember,
    serialize,
    persistComment,
    restoreComment,
    restoreSelection,
    readNote,
    writeNote,
  };
}

export type CommentDraftStore = ReturnType<typeof createCommentDraftStore>;

export interface NotesPanelOptions {
  readonly container: HTMLElement;
  readonly drafts: CommentDraftStore;
  readonly getContext: () => UiSideContext | null;
  readonly getMode: () => string;
  readonly command: (value: object) => Promise<CommentCommandResult>;
  readonly button: (label: string, fn: () => void) => HTMLButtonElement;
  readonly error: (text: string) => void;
  readonly showFailure: (cause: unknown, retry?: () => void) => void;
  readonly onDraftFailed: () => void;
}

interface BlockNoteRowDeps {
  readonly id: string;
  readonly version: number;
  readonly note: CommentCommandResult["notes"][number];
  readonly noteKey: string;
  readonly value: string;
  readonly selection: CommentSelection;
  readonly savingNotes: Set<string>;
  readonly opts: NotesPanelOptions;
  readonly reloadNotes: () => Promise<void>;
}

function createBlockNoteRow({ id, version, note, noteKey, value, selection, savingNotes, opts, reloadNotes }: BlockNoteRowDeps): HTMLElement {
  const { drafts, getContext, getMode, command, button, error, showFailure, onDraftFailed } = opts;
  const row = document.createElement("article"), label = document.createElement("label");
  const title = document.createElement("span"), area = make("textarea", "mw-input");
  title.textContent = note.text || uiText.text("pages.comments.blank-block");
  area.rows = 2;
  area.dataset.fit = "";
  area.dataset.blockId = note.blockId;
  area.value = value;
  // Clearing a note can finish while the person is already writing its replacement.
  const trackDraft = (keep: boolean) => {
    if (selection.notes.includes(note.blockId) === keep) return;
    if (keep) selection.notes.push(note.blockId);
    else selection.notes = selection.notes.filter(blockId => blockId !== note.blockId);
    drafts.remember(id);
  };
  const target = { index: note.index, blockId: note.blockId, version };
  const discuss = button(uiText.text("pages.comments.discuss"), () => {
    void command({ kind: "discuss-note", ...target })
      .catch(e => { if (getContext()?.object_ref.id === id) showFailure(e); });
  });
  const saveNote = async () => {
    if (savingNotes.has(noteKey)) return;
    const submitted = fieldText(area.value, value);
    error("");
    savingNotes.add(noteKey);
    try {
      const result = await command({ kind: "save-note", ...target, note: submitted });
      if (!result.saved) throw new Error(uiText.text("pages.comments.doc-changed"));
      if (drafts.readNote(noteKey) === submitted) drafts.writeNote(noteKey, undefined);
      if (drafts.teamDrafts) await drafts.teamDrafts.compareAndSwap(noteKey, submitted, null);
      else drafts.persist();
      // The old field still compares against the pre-save value until its replacement is painted.
      if (getContext()?.object_ref.id === id && getMode() === "notes") await reloadNotes();
      if (drafts.readNote(noteKey) === undefined) trackDraft(false);
    } finally {
      savingNotes.delete(noteKey);
    }
  };
  const save = button(uiText.text("pages.comments.save-note"), () => {
    const work = window.molisBusy ? window.molisBusy(save, saveNote) : saveNote();
    void work.catch(e => { if (getContext()?.object_ref.id === id) showFailure(e); });
  });
  save.className = "mw-btn mw-btn--secondary mw-btn--sm";
  save.disabled = fieldText(area.value, note.note) === note.note;
  area.addEventListener("input", () => {
    const text = fieldText(area.value, note.note);
    const changed = text !== note.note;
    save.disabled = !changed || save.hasAttribute("aria-busy");
    // Reverting to the old text while a different value is being saved is itself a new edit.
    const keep = changed || savingNotes.has(noteKey);
    drafts.writeNote(noteKey, keep ? text : undefined);
    trackDraft(keep);
    if (!drafts.teamDrafts) { drafts.persist(); return; }
    keepDraft([area], false);
    void drafts.teamDrafts.write(noteKey, keep ? text : null).then(() => {
      if (fieldText(area.value, text) === text) keepDraft([area], true);
    }, onDraftFailed);
  });
  const actions = document.createElement("footer");
  actions.append(discuss, save);
  label.append(title, area);
  row.append(label, actions);
  return row;
}

/** Block-level notes panel controller: manages async team draft recovery, versioned note saves, and focus preservation. */
export function createNotesPanel(opts: NotesPanelOptions) {
  const { container, drafts, getContext, getMode, command, error, showFailure } = opts;
  const savingNotes = new Set<string>();
  let notesSeq = 0;

  const load = async (signal?: AbortSignal, preserveDrafts = false): Promise<void> => {
    const id = getContext()?.object_ref.id;
    if (!id) return;
    // A save owns the read-back. A background refresh that skips a focused field must not
    // invalidate that read or leave the next Save button bound to the previous version.
    const background = preserveDrafts || Boolean(signal);
    const yieldingToSave = () => background && [...savingNotes].some(key => key.startsWith("note:" + id + ":"));
    if (yieldingToSave()) return;
    const seq = ++notesSeq;
    const current = () => !signal?.aborted && seq === notesSeq && getContext()?.object_ref.id === id && getMode() === "notes" && !yieldingToSave();
    try {
      await drafts.restoreSelection(id);
      if (!current()) return;
      const selection = drafts.selections[id]!;
      const data = await command({ kind: "notes", draftBlocks: selection.notes });
      if (!current()) return;
      // A save advances the version of the entire document. Other drafts belong to their own top-level blocks.
      const noteKeys = data.notes.map(note => `note:${id}:${note.blockId}`);
      const stored = drafts.teamDrafts ? await Promise.all(noteKeys.map(key => drafts.teamDrafts!.read(key))) : [];
      if (!current()) return;
      const focused = container.querySelector("textarea:focus");
      if (background && focused) return;
      const editing = focused instanceof HTMLTextAreaElement ? focused : null;
      const top = container.scrollTop;
      container.replaceChildren();
      const values = data.notes.map((note, index) => drafts.readNote(noteKeys[index]!) ?? stored[index] ?? note.note);
      if (!data.notes.some((note, index) => note.note || values[index])) {
        const empty = make("div", "pages-comment-empty");
        empty.innerHTML = icon("note");
        const title = document.createElement("strong"), hint = document.createElement("p");
        title.textContent = uiText.text("pages.comments.no-notes");
        hint.textContent = uiText.text("pages.comments.note-hint");
        empty.append(title, hint);
        container.append(empty);
      }
      for (const [index, note] of data.notes.entries()) {
        if (!note.note && !values[index]) continue;
        const row = createBlockNoteRow({
          id, version: data.version, note, noteKey: noteKeys[index]!, value: values[index]!,
          selection, savingNotes, opts, reloadNotes: () => load(),
        });
        container.append(row);
        if (editing?.dataset.blockId === note.blockId) {
          const area = row.querySelector("textarea");
          if (area) {
            area.focus({ preventScroll: true });
            area.setSelectionRange(editing.selectionStart, editing.selectionEnd, editing.selectionDirection);
          }
        }
      }
      container.scrollTop = top;
    } catch (e) {
      if (current()) showFailure(e, () => { error(""); void load(); });
    }
  };

  return {
    load,
    reset: () => {
      notesSeq++;
      container.replaceChildren();
    },
  };
}
