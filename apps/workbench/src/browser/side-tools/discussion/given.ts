import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { IM_REQUEST_MAX_BYTES, type ImExcerptInput } from "@molis-ai/molis-work-contracts/services/im";
import { subjectKey, type Draft, type DraftExcerpt, type Drafts } from "./drafts.js";
import { requestOf } from "./outgoing.js";
import { errorText, projectId, type DiscussionState, type Room } from "./room.js";
import type { DiscussionView } from "./view.js";

/** What is brought into a draft from outside the discussion: words as a quote, or things of the project as themselves. */
export type DiscussionGiven = ImExcerptInput | { objects: readonly (ActionSubject & { label: string })[] };

/** One conversation's draft as a place to put it. Nothing is sent. */
export interface DiscussionPlace {
  /** The conversation is still the open one. */
  current(): boolean;
  /** Why it takes nothing of this, or null: asked with the person's own access, as sending it will be. */
  refuses(): Promise<string | null>;
  /** Into the draft it was let go on, whichever conversation is open by the time it is there. */
  put(): Promise<{ added: number; refused?: string; undo(): void }>;
}
/** `again`: it may be answered otherwise the next time it is asked. */
type Proved = { refused: string; again?: true } | Pick<Draft, "excerpts" | "subjects">;

const sameExcerpt = (one: ImExcerptInput, other: ImExcerptInput) => JSON.stringify([one.text, one.source]) === JSON.stringify([other.text, other.source]);
/** As the service will count it, its receipt's number included. */
const bytesOf = (draft: Pick<Draft, "text" | "quote" | "subjects" | "excerpts">) =>
  new Blob([JSON.stringify({ ...requestOf({ kind: "message", draft }), client_id: crypto.randomUUID() })]).size;

/** What the discussion hands to whoever brings something into it: this part is fetched with the first drag, not with the page. */
export interface DiscussionIntake {
  state: DiscussionState;
  drafts: Drafts;
  view: DiscussionView;
  ensureReady: Room["ensureReady"];
}

export function givenTo({ state, drafts, view, ensureReady }: DiscussionIntake) {
  const text = globalThis.t.text;
  const prove = async (what: DiscussionGiven): Promise<Proved> => {
    // Its box is covered by the conclusion: what is put there now would not be seen until that is put away.
    if (state.note) return { refused: text("workbench.carry.writing-conclusion"), again: true };
    const project = projectId(),
      ready = await ensureReady(),
      { room } = state,
      bridge = view.anyBridge();
    // Turned to another project meanwhile: nothing of this one is asked about there.
    if (project !== projectId()) return { refused: text("workbench.discussion.request-failed") };
    if (!ready || !room || !bridge)
      return { refused: state.booted && !state.member ? text("workbench.carry.join-first") : text("workbench.discussion.read-failed") };
    const { signal } = new AbortController();
    if ("objects" in what) {
      const { items } = await bridge.named(room.id, what.objects.map(({ kind, id }) => ({ kind, id })), signal),
        names = new Map(items.map((item) => [subjectKey(item), item.label || item.id]));
      if (what.objects.some((object) => !names.has(subjectKey(object))))
        return { refused: text("workbench.carry.not-taken", { name: view.activeTitle() }) };
      for (const [key, label] of names) state.checked.set(key, label);
      return { excerpts: [], subjects: what.objects.map(({ kind, id }) => ({ kind, id, label: names.get(kind + ":" + id)! })) };
    }
    const quoted = (source: ImExcerptInput["source"]): DraftExcerpt[] => [{ id: crypto.randomUUID(), text: what.text, source }];
    if (what.source.kind !== "object") return { excerpts: quoted(what.source), subjects: [] };
    const { subject } = what.source,
      [origin] = (await bridge.sources(room.id, [subject], signal)).sources;
    // Nobody can be asked about it: the words go alone.
    if (origin?.state === "none") return { excerpts: quoted({ kind: "none" }), subjects: [] };
    if (origin?.state !== "read") return { refused: text(origin?.state === "gone" ? "workbench.carry.source-gone" : "workbench.carry.source-unread"), again: true };
    state.origins.set(subjectKey(subject), origin);
    return { excerpts: quoted({ kind: "object", subject }), subjects: [] };
  };

  const nothing = (refused?: string) => ({ added: 0, ...(refused ? { refused } : {}), undo: () => {} });
  return (what: DiscussionGiven): DiscussionPlace => {
    const key = drafts.draftKey();
    let asked: Promise<Proved> | undefined;
    // Asked once: over the box it is known, and what is let go is what was asked about. What failed is asked again as it is let go.
    const proved = () =>
      (asked ??= prove(what)
        .catch((error): Proved => ({ refused: errorText(error), again: true }))
        .then((found) => {
          if ("again" in found) asked = undefined;
          return found;
        }));
    const attach = (change: (draft: Draft) => Pick<Draft, "excerpts" | "subjects">) => {
      drafts.attach(key, change(drafts.readDraft(key)));
      view.paintAll();
    };
    return {
      current: () => key === drafts.draftKey(),
      refuses: async () => {
        const found = await proved();
        return "refused" in found ? found.refused : null;
      },
      put: async () => {
        const found = await proved();
        if ("refused" in found) return nothing(found.refused);
        const draft = drafts.readDraft(key),
          excerpts = found.excerpts.filter((excerpt) => !draft.excerpts.some((one) => sameExcerpt(one, excerpt))),
          subjects = found.subjects.filter((subject) => !draft.subjects.some((one) => subjectKey(one) === subjectKey(subject)));
        if (!excerpts.length && !subjects.length) return nothing();
        const next = { excerpts: [...draft.excerpts, ...excerpts], subjects: [...draft.subjects, ...subjects] },
          written = key === drafts.draftKey() ? drafts.text() : draft.text;
        if (bytesOf({ ...draft, ...next, text: written }) > IM_REQUEST_MAX_BYTES) return nothing(text("workbench.carry.too-long"));
        attach(() => next);
        return {
          added: excerpts.length + subjects.length,
          // Only what this put there, and only while it is still in the draft: what has gone out stays out.
          undo: () =>
            attach((now) => ({
              excerpts: now.excerpts.filter(({ id }) => !excerpts.some((one) => one.id === id)),
              subjects: now.subjects.filter((subject) => !subjects.some((one) => subjectKey(one) === subjectKey(subject))),
            })),
        };
      },
    };
  };
}
