import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { ImMessage, ImMessagePage } from "@molis-ai/molis-work-contracts/services/im";
import type { Drafts, NoteDraft, NoteSource } from "./drafts.js";
import { sourceOf, type NoteActions, type Recorder } from "./notes.js";
import {
  drawNoteForm,
  holdMessageInView,
  ROOMY_PX,
  showNotePart,
  syncNoteTicks,
  unmarkNote,
  wordsIn,
  type OpenNote,
} from "./note-form.js";
import { conversationKey, imApi, type DiscussionState } from "./room-state.js";
import { atRest, drawerFor, focusBox, pane, uncover } from "./steps.js";

interface NoteLifecycle {
  drafts: Drafts;
  actions: NoteActions;
  getOpen(): OpenNote | null;
  here(mine: OpenNote | null): boolean;
  ready(note: NoteDraft): boolean;
  keep(mine: OpenNote): boolean;
  vacant(kept: string, name: string): string;
  attended(): boolean;
  clear(): void;
  ticks(mine: OpenNote): void;
  showStatus(): void;
}

async function saveNote(mine: OpenNote, life: NoteLifecycle): Promise<void> {
  const { t } = globalThis,
    { drafts, actions, getOpen, here, ready, keep, vacant, attended, clear, ticks, showStatus } = life,
    { note } = mine;
  if (mine.busy || !ready(note) || !here(mine)) return;
  const id = note.sent || crypto.randomUUID();
  let taken = false;
  mine.busy = true;
  mine.error = "";
  mine.paint();
  ticks(mine);
  showStatus();
  const out = await actions.submit(
    { kind: "conclusion", note: { text: note.text, open: note.open, sources: note.sources, revises: note.revises } },
    id,
    {
      watched: () => here(mine),
      taken: () => {
        taken = true;
        drafts.writeNote(mine.kept, mine.name, null);
      },
      refused: (error) => {
        // The same words again go under the same receipt; changed ones are another conclusion.
        note.sent = id;
        drafts.noteReasons.set(id, error);
        if (getOpen() === mine) {
          keep(mine);
          mine.error = { cause: error };
        } else {
          drafts.writeNote(mine.kept, vacant(mine.kept, mine.name), note);
          actions.paintNotices();
        }
        return true;
      },
      landed: ({ message }, made) => {
        if (message) actions.saved(message);
        const from = message?.conclusion?.revises;
        if (from && message.conclusion!.version > from.version + 1)
          window.molisToast?.(t.text("workbench.discussion.conclusion-both-kept", { version: message.conclusion!.version - 1 }));
        if (getOpen() !== mine) return false;
        const staying = here(mine) && attended();
        clear();
        // They have gone on somewhere else: the line beside the box says it, and nothing moves under their hands.
        if (!staying || !made) return false;
        actions.setError("");
        void actions.selectTarget(made.threadId, made.messageId);
        focusBox();
        return true;
      },
    },
  );
  mine.busy = false;
  if (getOpen() !== mine) return;
  if (out.state === "failed" && !mine.error) {
    if (taken) {
      // Nobody knows yet whether it arrived: that is settled beside the messages, and the form does not offer it again.
      const staying = here(mine) && attended();
      clear();
      if (staying) pane()?.querySelector<HTMLElement>("[data-discussion-notices] button")?.focus();
      return;
    }
    // What holds the next one up is said beside the messages, for as long as it does.
    if (out.feedback !== "page") mine.error = out.message;
  }
  mine.paint();
  if (!here(mine)) return;
  ticks(mine);
  if (mine.error && attended()) showStatus();
}

function discardNote(
  mine: OpenNote,
  state: DiscussionState,
  drafts: Drafts,
  actions: NoteActions,
  getOpen: () => OpenNote | null,
  vacant: (kept: string, name: string) => string,
  clear: () => void,
  resume: (name: string) => void,
): void {
  const { kept, name, note } = mine,
    changed = wordsIn(note) !== mine.first;
  drafts.writeNote(kept, name, null);
  clear();
  focusBox();
  if (!changed) return;
  window.molisToast?.(globalThis.t.text("workbench.discussion.conclusion-discarded"), {
    undo: () => {
      const back = vacant(kept, name);
      drafts.writeNote(kept, back, note);
      actions.paintNotices();
      if (getOpen() || mine.conversation !== conversationKey(state) || !state.booted) return;
      actions.leaveStep();
      resume(back);
    },
  });
}

function openForMessage(
  drafts: Drafts,
  message: ImMessage,
  start: (name: string, note: NoteDraft, first: string, message?: ImMessage) => void,
): void {
  const source = sourceOf(message),
    before = drafts.readNotes(drafts.notesKey()).new;
  if (!before) {
    const note: NoteDraft = { text: "", open: false, sources: [source], revises: null, sent: "" };
    return start("new", note, wordsIn(note), message);
  }
  // One was begun already: this message joins what it rests on.
  const sources = before.sources.some(({ id }) => id === source.id) ? before.sources : [...before.sources, source];
  start("new", { ...before, sources, sent: sources === before.sources ? before.sent : "" }, "", message);
}

function reviseForMessage(
  drafts: Drafts,
  known: Map<string, ImMessage | null>,
  getOpen: () => OpenNote | null,
  message: ImMessage,
  settle: boolean,
  start: (name: string, note: NoteDraft, first: string, message?: ImMessage) => void,
): void {
  const { conclusion } = message;
  if (!conclusion) return;
  const before = drafts.readNotes(drafts.notesKey())[message.id];
  const note: NoteDraft = before ?? {
    text: message.body,
    open: conclusion.open && !settle,
    sources: conclusion.sources.map(sourceOf),
    revises: { id: message.id, version: conclusion.version },
    sent: "",
  };
  start(message.id, note, before ? "" : wordsIn(note), message);
  for (const source of conclusion.sources) known.set(source.id, source);
  getOpen()?.paint();
}

async function lookUpNoteSource(
  source: NoteSource,
  actions: NoteActions,
  known: Map<string, ImMessage | null>,
  asking: Set<string>,
  getOpen: () => OpenNote | null,
): Promise<void> {
  if (asking.has(source.id)) return;
  asking.add(source.id);
  try {
    const page = await imApi<ImMessagePage>(actions.roomPath(source.threadId) + "/messages?limit=1&before=" + (source.sequence + 1));
    known.set(source.id, page.messages.find((message) => message.id === source.id) ?? null);
    getOpen()?.paint();
  } catch {
    /* Still said to be unread, and asked again the next time it is drawn. */
  } finally {
    asking.delete(source.id);
  }
}

function paintOpenNote(
  state: DiscussionState,
  mine: OpenNote | null,
  room: ResizeObserver,
  formHost: Parameters<typeof drawNoteForm>[3],
  clear: () => void,
  ticks: (open: OpenNote) => void,
): void {
  if (!mine) return;
  // Access that ended, another project or account: other people's words leave with it. What was written is kept.
  if (!state.booted) return clear();
  const shown = mine.conversation === conversationKey(state);
  // Back past where it was opened from: what is followed from here on leads away from it, and back to it.
  if (shown) mine.depth = Math.min(mine.depth, state.trail.length);
  // Gone to look at a source, it waits for the way back; gone elsewhere, it is put away.
  if (!shown && state.trail.length <= mine.depth) return clear();
  const container = pane(),
    host = container?.querySelector<HTMLElement>("[data-discussion-note]");
  if (!container || !host) return;
  if (!shown) return unmarkNote(container);
  container.toggleAttribute("data-recording", true);
  if (host.firstElementChild) mine.paint();
  else {
    drawNoteForm(mine, host, container.clientHeight >= ROOMY_PX, formHost);
    room.observe(container);
  }
  ticks(mine);
}

function bindNoteEscape(
  state: DiscussionState,
  getOpen: () => OpenNote | null,
  here: (mine: OpenNote | null) => boolean,
  leave: () => void,
): void {
  pane()?.addEventListener(
    "keydown",
    (event) => {
      const current = getOpen();
      if (event.key !== "Escape" || composing(event) || !here(current)) return;
      const target = event.target as Element;
      // What is open over the messages, and the lists beside them, close first.
      if (target.closest("dialog[open], [popover]:popover-open, .mw-presentation__more[open]")) return;
      if (drawerFor()) return;
      // Among the messages it goes back first where they followed something. In what is being written, it is that which closes.
      if (state.trail.length > current!.depth && !target.closest("[data-discussion-note], [data-discussion-tick]")) return;
      event.preventDefault();
      event.stopPropagation();
      leave();
    },
    true,
  );
}

/** Writes a conclusion under the messages it rests on. They stay in view and are ticked where they stand. */
function createRecorder(state: DiscussionState, drafts: Drafts, actions: NoteActions): Recorder {
  const { t } = globalThis;
  let open: OpenNote | null = null;
  /** What a source said, read with today's access; null when it can no longer be read. */
  const known = new Map<string, ImMessage | null>(),
    asking = new Set<string>();
  const getOpen = () => open;
  const here = (mine: OpenNote | null) => mine !== null && open === mine && state.booted && mine.conversation === conversationKey(state);
  /** Whether the person is still at the form, not writing somewhere else while it is on its way. */
  const attended = () => {
    const active = document.activeElement;
    return atRest(active) || Boolean(pane()?.querySelector("[data-discussion-note]")?.contains(active));
  };
  // It has more room a moment after it opened, where the box below was, and less with the phone turned.
  const room = new ResizeObserver(() => {
    const active = document.activeElement;
    if (here(open) && attended()) showNotePart(active?.closest("[data-discussion-note]") && active);
  });
  /** How the saving goes is said under the form. */
  const showStatus = () => showNotePart(pane()?.querySelector("[data-discussion-note] .mw-disc-step-status"));

  const read = (id: string): ImMessage | null | undefined =>
    state.messages.find((message) => message.id === id) ?? (state.sourceMessage?.id === id ? state.sourceMessage : known.get(id));
  const lookUp = (source: NoteSource) => lookUpNoteSource(source, actions, known, asking, getOpen);

  /** Enough to save, and nothing says the discussion cannot be reached right now. */
  const ready = ({ text, sources }: NoteDraft) => Boolean(text.trim() && sources.length && !state.retryRefresh);
  const keep = (mine: OpenNote): boolean => {
    const { text, sources } = mine.note,
      worth = wordsIn(mine.note) !== mine.first && (text.trim() || sources.length);
    return drafts.writeNote(mine.kept, mine.name, worth ? mine.note : null);
  };
  /** A free name for a draft that comes back: one begun meanwhile under the same name stays, each with a line of its own. */
  const vacant = (kept: string, name: string) =>
    drafts.readNotes(kept)[name] || state.note === kept + name ? name + ":" + Date.now() : name;
  /** Takes it off the page. Its draft was kept as it was written. */
  const clear = () => {
    open = null;
    state.note = "";
    known.clear();
    unmarkNote(pane());
    actions.paintNotices();
  };
  const leave = () => {
    if (!open) return;
    const held = pane()?.contains(document.activeElement);
    clear();
    if (!held) return;
    // The next step back, while there is one, is taken from where the focus is now: in the box, Escape would close the discussion.
    const back = state.trail.length ? pane()?.querySelector<HTMLElement>("[data-discussion-back]") : null;
    if (back?.checkVisibility()) back.focus({ preventScroll: true });
    else focusBox();
  };

  const ticks = (mine: OpenNote) => syncNoteTicks(state, mine, getOpen, here, cite);
  const change = (mine: OpenNote, what: Partial<NoteDraft>) => {
    Object.assign(mine.note, what, { sent: "" });
    mine.onlyHere = !keep(mine);
    mine.error = mine.onlyHere ? t.text("workbench.discussion.draft-only-here") : "";
    mine.paint();
    ticks(mine);
  };
  const cite = (mine: OpenNote, source: NoteSource, on: boolean) => {
    const others = mine.note.sources.filter(({ id }) => id !== source.id);
    change(mine, { sources: on ? [...others, source] : others });
  };
  const life: NoteLifecycle = { drafts, actions, getOpen, here, ready, keep, vacant, attended, clear, ticks, showStatus };
  const save = (mine: OpenNote) => saveNote(mine, life);
  const discard = (mine: OpenNote) => discardNote(mine, state, drafts, actions, getOpen, vacant, clear, resume);
  const formHost = { state, actions, ready, read, lookUp, change, cite, save, discard, leave };

  const paint = () => paintOpenNote(state, open, room, formHost, clear, ticks);
  const reveal = (focus = false) => {
    if (!here(open)) return;
    const field = pane()?.querySelector<HTMLElement>("[data-discussion-note-text]");
    if (focus) field?.focus({ preventScroll: true });
    showNotePart(field);
  };
  const start = (name: string, note: NoteDraft, first: string, message?: ImMessage) => {
    clear();
    const why = drafts.noteReasons.get(note.sent);
    open = {
      conversation: conversationKey(state),
      kept: drafts.notesKey(),
      name,
      note,
      first,
      depth: state.trail.length,
      busy: false,
      onlyHere: false,
      // It came back refused and has not been changed since.
      error: why ? { cause: why } : note.sent ? t.text("workbench.discussion.conclusion-not-saved") : "",
      paint: () => {},
    };
    // It goes on from a draft: kept once more, which says whether it will outlive this window.
    if (!first) open.onlyHere = !keep(open);
    if (open.onlyHere) open.error ||= t.text("workbench.discussion.draft-only-here");
    state.note = open.kept + name;
    uncover();
    paint();
    actions.paintNotices();
    actions.yieldPrimary();
    reveal(true);
    if (message) holdMessageInView(actions, message);
    // Begun while live updates are down: whether it can be saved is found out now.
    if (state.lost) actions.recheck();
  };
  const resume = (name: string) => {
    const note = drafts.readNotes(drafts.notesKey())[name];
    // It was worth keeping before, and still is when nothing more is done to it.
    if (note) start(name, note, "");
  };

  bindNoteEscape(state, getOpen, here, leave);

  return {
    paint,
    reveal,
    leave,
    resume,
    away: () => (open && !here(open) ? open.depth + 1 : 0),
    record: (message) => openForMessage(drafts, message, start),
    revise: (message, settle = false) => reviseForMessage(drafts, known, getOpen, message, settle, start),
  };
}
globalThis.molisWorkNote = { createRecorder };
