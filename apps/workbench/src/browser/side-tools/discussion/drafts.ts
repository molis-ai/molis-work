import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { composerDraftKey } from "@molis-ai/molis-work-design-system/unsaved-inputs";
import { imApi, projectId, wordsOf, type DiscussionState, type Quote } from "./room.js";
import type { ImExcerptInput, ImExcerptOrigin, ImMessagePage } from "@molis-ai/molis-work-contracts/services/im";

type Range = [start: number, end: number, direction: "forward" | "backward" | "none"];

/** Words from outside the chat, as they were taken, and where they came from; what that is called is read again before it is shown. `id` tells them apart here only. */
export interface DraftExcerpt extends ImExcerptInput {
  id: string;
}
export const isExcerpt = (value: unknown): value is DraftExcerpt => {
  const { id, text, source } = (value ?? {}) as Partial<DraftExcerpt>;
  if (typeof id !== "string" || typeof text !== "string") return false;
  if (source?.kind === "object") return typeof source.subject?.kind === "string" && typeof source.subject.id === "string";
  return source?.kind === "assistant" || source?.kind === "none";
};

/** What the person is writing in one conversation. The quote is kept by identity and read again; its words are not stored. */
export interface Draft {
  text: string;
  subjects: DiscussionState["subjects"];
  excerpts: DraftExcerpt[];
  quote: { id: string; sequence: number } | null;
  range: Range | null;
  /** The send these very contents were refused under. Any change drops it; sending them unchanged goes under it again. */
  sent: string;
}

/** A topic being named, kept apart for each message one is started from. `sent` is the same as in a message's draft. */
export interface TopicDraft {
  title: string;
  text: string;
  sent: string;
}

/** A message a conclusion rests on, by its place; its words are read again before they are shown. */
export interface NoteSource {
  id: string;
  sequence: number;
  threadId: string;
}
/** A conclusion being written. `sent` is the same as in a message's draft. */
export interface NoteDraft {
  text: string;
  /** Not settled yet. */
  open: boolean;
  sources: NoteSource[];
  revises: { id: string; version: number } | null;
  sent: string;
}
export const isNote = (value: unknown): value is NoteDraft => {
  const note = value as NoteDraft | null;
  return (
    typeof note?.text === "string" &&
    typeof note.open === "boolean" &&
    Array.isArray(note.sources) &&
    note.sources.every((s) => typeof s?.id === "string" && Number.isFinite(s.sequence) && typeof s.threadId === "string") &&
    (note.revises === null || (typeof note.revises?.id === "string" && Number.isFinite(note.revises.version)))
  );
};

/** Everything that is written and not sent, or sent and not settled, is kept under names that begin so. */
export const DRAFTS = "molis.discussion.draft:";
const EMPTY: Draft = { text: "", subjects: [], excerpts: [], quote: null, range: null, sent: "" };

function parse(raw: string | null): Draft {
  try {
    const value = JSON.parse(raw ?? "null") as Partial<Draft> | null;
    if (typeof value?.text !== "string") return EMPTY;
    const { quote, range } = value;
    const subjects = Array.isArray(value.subjects)
      ? value.subjects.filter(
          (s) => typeof s?.id === "string" && typeof s.kind === "string" && typeof s.label === "string",
        )
      : [];
    return {
      text: value.text,
      subjects,
      excerpts: Array.isArray(value.excerpts) ? value.excerpts.filter(isExcerpt) : [],
      quote: typeof quote?.id === "string" && Number.isFinite(quote.sequence) ? quote : null,
      range: Array.isArray(range) && range.length === 3 ? range : null,
      sent: typeof value.sent === "string" ? value.sent : "",
    };
  } catch {
    return EMPTY;
  }
}

/** Storage that refuses costs nothing in this window: what it did not take is held here and still wins over an older copy. */
export function createStore() {
  const held = new Map<string, string>();
  /** What the device itself holds, which every window of it shares. */
  const shared = (key: string): string | null => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  return {
    shared,
    read: (key: string): string | null => (held.has(key) ? held.get(key) || null : shared(key)),
    /** Lets go of what is kept only here. */
    forget: (key: string) => void held.delete(key),
    /** Whether it will still be there after the window closes. */
    write(key: string, value: string): boolean {
      try {
        if (value) localStorage.setItem(key, value);
        else localStorage.removeItem(key);
        held.delete(key);
        return true;
      } catch {
        held.set(key, value);
        return false;
      }
    },
    onlyHere: (key: string) => Boolean(held.get(key)),
  };
}

const dockField = () => document.querySelector<HTMLTextAreaElement>("[data-discussion-dock-input]");
const bottomField = () =>
  document.querySelector<HTMLTextAreaElement>(
    "[data-assistant-island][data-receiver=discussion] [data-assistant-composer] .mw-composer__input",
  );

/**
 * What was written for a project that is no longer in the Home goes, as the shared input's drafts do (`composer-sweep.ts`). The Host is
 * asked about the project alone, as about a draft of the Workbench's own: not what was written, nor where in the project.
 */
export async function sweepDrafts(): Promise<void> {
  const left = new Map<string, string[]>();
  try {
    for (let at = 0; at < localStorage.length; at += 1) {
      const key = localStorage.key(at),
        project = key?.startsWith(DRAFTS) ? key.slice(DRAFTS.length).split(":")[0] : "";
      if (!key || !project || project === "home" || project === projectId()) continue;
      const asked = composerDraftKey({ project, install: "workbench", entry: "discussion", conversation: "main" });
      left.set(asked, [...(left.get(asked) ?? []), key]);
    }
    if (!left.size) return;
    const { remove } = await molisWorkRequest<{ remove: string[] }>("/api/composer/drafts/sweep", { body: { keys: [...left.keys()] }, readOnly: true });
    for (const asked of remove) for (const key of left.get(asked) ?? []) localStorage.removeItem(key);
  } catch {
    /* Asked again by the next page. */
  }
}

/** Drafts are kept per person and space (`account-transition.ts` scopes the storage), project and conversation; a restart keeps them. */
export function createDrafts(state: DiscussionState, changed: () => void) {
  const store = createStore();
  // A project has one room, so its draft is known while that room is still opening.
  const draftKey = (threadId = state.target.threadId) =>
    DRAFTS + (projectId() || "home") + ":" + (threadId || "main");
  const readDraft = (key = draftKey()): Draft => parse(store.read(key));

  /**
   * The box the person writes this conversation in now. The bottom's stays in use while its messages are folded away, so it goes
   * by which box is bound to the discussion, not by what is on screen.
   */
  const fieldFor = (key: string) => {
    const bottom = state.dockedRight ? null : bottomField();
    if (bottom) return key === draftKey() ? bottom : null;
    const dock = dockField();
    return dock?.dataset.draftFor === key ? dock : null;
  };
  const showKept = (key: string) => {
    const kept = !store.onlyHere(key),
      dock = dockField();
    if (dock?.dataset.draftFor === key) dock.toggleAttribute("data-draft-kept", kept);
    if (key === draftKey()) bottomField()?.toggleAttribute("data-draft-kept", kept);
  };
  /** What a draft says and brings along, whoever holds it. */
  const content = (draft: Pick<Draft, "text" | "subjects" | "excerpts"> & { quote: { id: string } | null }) =>
    JSON.stringify([draft.text, draft.quote?.id, draft.subjects.map((s) => [s.kind, s.id]), draft.excerpts.map((e) => e.id)]);
  const save = (key: string, change: Partial<Draft>) => {
    const before = readDraft(key),
      next = { ...before, ...change };
    if (change.sent === undefined && content(before) !== content(next)) next.sent = "";
    const was = store.onlyHere(key),
      worded = Boolean(before.text) !== Boolean(next.text);
    store.write(key, next.text || next.quote || next.subjects.length || next.excerpts.length ? JSON.stringify(next) : "");
    showKept(key);
    // What is only in this window can be copied away once there are words to copy.
    if (was !== store.onlyHere(key) || before.sent !== next.sent || (was && worded)) changed();
  };
  // The bottom writes its words a little later, when the person may already be in another conversation.
  let caret: { key: string; text: string; range: Range } | null = null;
  const rangeOf = (key: string, text: string): Range | null => {
    const field = fieldFor(key);
    if (field?.value === text) return [field.selectionStart, field.selectionEnd, field.selectionDirection];
    return caret?.key === key && caret.text === text ? caret.range : null;
  };
  const writeText = (text: string, key = draftKey()) => save(key, { text, range: rangeOf(key, text) });

  const show = (field: HTMLTextAreaElement, draft: Draft) => {
    if (field.value !== draft.text) field.value = draft.text;
    if (draft.range) field.setSelectionRange(...draft.range);
    window.molisFit?.(field);
  };
  /** Puts the open conversation's draft into the box on the right. */
  const showInDock = () => {
    const dock = dockField(),
      key = draftKey();
    if (!dock || dock.dataset.draftFor === key) return;
    dock.dataset.draftFor = key;
    show(dock, readDraft(key));
    showKept(key);
  };
  /** Takes up what was attached to the open conversation's draft. */
  const load = () => {
    const { subjects, excerpts, quote } = readDraft();
    state.subjects = subjects.slice();
    state.excerpts = excerpts;
    state.quote = quote;
  };
  const saveAttached = () => {
    const quote = state.quote && { id: state.quote.id, sequence: state.quote.sequence };
    save(draftKey(), { subjects: state.subjects, excerpts: state.excerpts, quote });
  };
  /** What goes along with a conversation's words, whether it is the open one or not. */
  const attach = (key: string, { subjects, excerpts }: Pick<Draft, "subjects" | "excerpts">) => {
    save(key, { subjects, excerpts });
    if (key !== draftKey()) return;
    state.subjects = subjects.slice();
    state.excerpts = excerpts;
  };
  /** The draft has gone out under its own receipt: the box is free for the next one, unless it already holds other words. */
  const clear = (key: string, text: string) => {
    const kept = readDraft(key).text;
    save(key, kept.trim() === text.trim() ? EMPTY : { quote: null, subjects: [], excerpts: [] });
    if (key === draftKey()) load();
    const dock = dockField();
    if (dock?.dataset.draftFor === key && dock.value === text) show(dock, EMPTY);
  };
  /** Gives a refused message back to be changed or sent again. False when the person has begun another one. */
  const giveBack = (key: string, draft: Draft): boolean => {
    const now = readDraft(key),
      field = fieldFor(key);
    if (now.text.trim() || now.quote || now.subjects.length || now.excerpts.length || field?.value.trim()) return false;
    save(key, draft);
    if (key === draftKey()) load();
    const dock = dockField();
    if (dock?.dataset.draftFor === key) show(dock, draft);
    if (field && field !== dock) {
      show(field, draft);
      // The bottom composer learns of words it did not see typed the way it learns of typing.
      field.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }
    return true;
  };

  /** Where a topic's words are kept. Taken once per step: a project changed behind it does not take the words along. */
  const topicKey = (source: string) => draftKey("") + ":topic:" + source;
  const readTopic = (key: string): TopicDraft => {
    let value: Partial<TopicDraft> | null = null;
    try {
      value = JSON.parse(store.read(key) ?? "null");
    } catch {
      /* What cannot be read is no draft. */
    }
    const part = (words: unknown) => (typeof words === "string" ? words : "");
    return { title: part(value?.title), text: part(value?.text), sent: part(value?.sent) };
  };
  /** False when it will not outlive this window. */
  const writeTopic = (key: string, topic: TopicDraft): boolean =>
    store.write(key, topic.title || topic.text ? JSON.stringify(topic) : "");

  /** The conclusions begun in a conversation and not saved to it yet, by name: "new", or the version one revises. */
  const notesKey = (threadId?: string) => draftKey(threadId) + ":notes";
  /** Why one was refused, by the receipt its draft still carries. */
  const noteReasons = new Map<string, unknown>();
  const readNotes = (key = notesKey()): Record<string, NoteDraft> => {
    let kept: unknown = null;
    try {
      kept = JSON.parse(store.read(key) ?? "null");
    } catch {
      /* What cannot be read is no draft. */
    }
    return Object.fromEntries(Object.entries(kept ?? {}).filter((entry): entry is [string, NoteDraft] => isNote(entry[1])));
  };
  /** False when it will not outlive this window. */
  const writeNote = (key: string, name: string, note: NoteDraft | null): boolean => {
    const { [name]: _, ...others } = readNotes(key),
      notes = note ? { ...others, [name]: note } : others;
    return store.write(key, Object.keys(notes).length ? JSON.stringify(notes) : "");
  };

  const draftAdapter = (threadId?: string) => {
    const key = draftKey(threadId);
    return {
      read: async () => {
        queueMicrotask(() => showKept(key));
        return readDraft(key).text;
      },
      // Storage that refuses is said beside the messages, the same in both places, with a way to copy the words.
      write: async (text: string) => {
        writeText(text, key);
        const dock = dockField();
        if (dock?.dataset.draftFor === key && dock.value !== text) show(dock, readDraft(key));
      },
      sent: async () => {
        /* Sending clears the draft itself. */
      },
    };
  };

  const keepCaret = () => {
    const key = draftKey(),
      draft = readDraft(key),
      text = fieldFor(key)?.value ?? "",
      range = text ? rangeOf(key, text) : null;
    caret = range && { key, text, range };
    if (text !== draft.text) return;
    if (range && JSON.stringify(range) !== JSON.stringify(draft.range)) save(key, { range });
  };
  document.addEventListener("selectionchange", () => {
    if (document.activeElement === fieldFor(draftKey())) keepCaret();
  });
  document.addEventListener(
    "molis-work:composer-draft-restored",
    (event) => {
      const { text, range } = readDraft(),
        field = bottomField();
      if (range && field && event.target === field && field.value === text) field.setSelectionRange(...range);
      changed();
    },
    true,
  );
  document.addEventListener("molis-work:draft-flush", () => {
    const dock = dockField();
    if (state.dockedRight && !state.bottomActive && dock?.dataset.draftFor === draftKey()) writeText(dock.value);
  });

  return {
    topicKey,
    readTopic,
    writeTopic,
    notesKey,
    noteReasons,
    readNotes,
    writeNote,
    draftKey,
    readDraft,
    writeText,
    draftAdapter,
    showInDock,
    /** The box on the right takes over with the caret where it was. Words still on their way there bring it themselves. */
    bringCaret: () => {
      const dock = dockField(),
        { text, range } = readDraft();
      if (range && dock?.dataset.draftFor === draftKey() && dock.value === text) dock.setSelectionRange(...range);
    },
    load,
    saveAttached,
    attach,
    clear,
    giveBack,
    /** The open conversation's words will not outlive this window. */
    onlyHere: () => store.onlyHere(draftKey()),
    /** Nor will its conclusions that are not saved yet. */
    notesOnlyHere: () => store.onlyHere(notesKey()),
    saveAgain: () => {
      save(draftKey(), {});
      if (store.onlyHere(notesKey())) store.write(notesKey(), store.read(notesKey())!);
      changed();
    },
    text: () => fieldFor(draftKey())?.value || readDraft().text,
    /** What is kept for the open conversation is what its box here shows, with all it brings along. */
    inBox: () => {
      const kept = readDraft(),
        { quote, subjects, excerpts } = state;
      return content({ text: fieldFor(draftKey())?.value ?? kept.text, quote, subjects, excerpts }) === content(kept);
    },
  };
}
export type Drafts = ReturnType<typeof createDrafts>;

/** What the workbench may be asked about the open room's objects; undefined while no room is open. */
interface Objects {
  named(subjects: readonly ActionSubject[]): Promise<{ items: (ActionSubject & { label: string })[] }> | undefined;
  sources(subjects: readonly ActionSubject[]): Promise<{ sources: ImExcerptOrigin[] }> | undefined;
}
export const subjectKey = ({ kind, id }: ActionSubject) => kind + ":" + id;
/** Each once, and nothing but which one it is. */
const apart = (subjects: readonly ActionSubject[]): ActionSubject[] => [...new Map(subjects.map(({ kind, id }) => [subjectKey({ kind, id }), { kind, id }])).values()];

/**
 * What a restored draft refers to is read again with today's access before any of it is shown: the quoted message by its place
 * in the conversation, an object and where words were taken from by asking whoever owns them. The words themselves are the person's copy.
 */
export function createAttachedCheck(state: DiscussionState, roomPath: () => string, ask: Objects, paint: () => void) {
  const asking = new Set<unknown>();
  const once = async (what: object, run: () => Promise<void>) => {
    if (asking.has(what)) return;
    asking.add(what);
    try {
      await run();
      paint();
    } catch {
      /* Still said to be unread, and asked again with the next refresh. */
    } finally {
      asking.delete(what);
    }
  };
  const readQuote = async (quote: Quote) => {
    const found =
      state.messages.find((message) => message.id === quote.id) ??
      (
        await imApi<ImMessagePage>(roomPath() + "/messages?limit=1&before=" + (quote.sequence + 1))
      ).messages.find((message) => message.id === quote.id);
    if (state.quote !== quote) return;
    state.quote = found
      ? { ...quote, state: "read", author: found.author?.display_name || "", body: wordsOf(found) }
      : { ...quote, state: "gone" };
  };
  return () => {
    const { quote } = state;
    if (quote && !quote.state) void once(quote, () => readQuote(quote));
    const { checked, origins } = state;
    const objects = apart(state.subjects).filter((subject) => !checked.get(subjectKey(subject)));
    if (objects.length)
      void once(state.subjects, async () => {
        const answer = await ask.named(objects);
        // Access that ended meanwhile took the names with it.
        if (!answer || checked !== state.checked) return;
        const names = new Map(answer.items.map((item) => [subjectKey(item), item.label || item.id]));
        for (const subject of objects) checked.set(subjectKey(subject), names.get(subjectKey(subject)) ?? "");
      });
    const sources = apart(state.excerpts.flatMap(({ source }) => (source.kind === "object" ? [source.subject] : []))).filter((subject) => origins.get(subjectKey(subject))?.state !== "read");
    if (sources.length)
      void once(state.excerpts, async () => {
        // What failed is said to be unread, with the way to ask again.
        const answers = await ask.sources(sources)?.then(({ sources }) => sources, () => sources.map(() => ({ state: "unread" as const })));
        if (answers && origins === state.origins) sources.forEach((subject, index) => origins.set(subjectKey(subject), answers[index]!));
      });
  };
}
