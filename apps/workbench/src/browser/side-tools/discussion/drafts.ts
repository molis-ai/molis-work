import { projectId, type DiscussionState } from "./model.js";

type Draft = Pick<DiscussionState, "subjects"> & { text: string };

export function createDrafts(state: DiscussionState) {
  const draftKey = (threadId = state.target.threadId) =>
    "molis.discussion.draft:" + (projectId() || "home") + ":" + (state.room?.id || "pending") + ":" + (threadId || "main");
  const readDraft = (key = draftKey()): Draft => {
    const empty: Draft = { text: "", subjects: [] };
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return empty;
      const value = JSON.parse(raw);
      return typeof value?.text === "string" && Array.isArray(value.subjects) &&
        value.subjects.every((s: Draft["subjects"][number]) =>
          typeof s?.id === "string" && typeof s.kind === "string" && typeof s.label === "string")
        ? value : empty;
    } catch {
      return empty;
    }
  };
  const submissionKey = (key: string) => key + ":submission:" + state.member?.id;
  const writeDraft = (text: string, key = draftKey(), subjects?: Draft["subjects"]) => {
    try {
      const previous = readDraft(key);
      // A late write from the bottom editor belongs to the topic it was bound to.
      const attached = subjects ?? (key === draftKey() ? state.subjects : previous.subjects);
      if (previous.text.trim() !== text.trim() || JSON.stringify(previous.subjects) !== JSON.stringify(attached))
        localStorage.removeItem(submissionKey(key));
      if (text || attached.length) localStorage.setItem(key, JSON.stringify({ text, subjects: attached }));
      else localStorage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  };
  const syncDockDraft = (key: string, text: string, kept: boolean) => {
    const input = document.querySelector<HTMLTextAreaElement>("[data-discussion-dock-input]");
    if (input?.dataset.draftFor !== key) return;
    if (input.value !== text) input.value = text;
    input.toggleAttribute("data-draft-kept", kept);
  };
  // A composer can flush its last edit during teardown, after the active topic already changed.
  const draftAdapter = (threadId?: string) => {
    const key = draftKey(threadId);
    return {
      read: async () => readDraft(key).text,
      write: async (text: string) => {
        const kept = writeDraft(text, key);
        syncDockDraft(key, text, kept);
        if (!kept) throw Error(globalThis.t.text("workbench.discussion.request-failed"));
      },
      sent: async () => {
        /* sendMessage clears only the acknowledged draft. */
      },
    };
  };

  // The bottom composer flushes its own bound adapter. Never replay a hidden editor over it.
  document.addEventListener("molis-work:draft-flush", () => {
    const input = document.querySelector<HTMLTextAreaElement>("[data-discussion-dock-input]");
    if (state.dockedRight && !state.bottomActive && input?.dataset.draftFor === draftKey()) {
      input.toggleAttribute("data-draft-kept", writeDraft(input.value, input.dataset.draftFor));
    }
  });
  const saveSubjects = () => {
    const key = draftKey();
    const input = document.querySelector<HTMLTextAreaElement>("[data-discussion-dock-input]");
    const text = input?.dataset.draftFor === key ? input.value : readDraft(key).text;
    const kept = writeDraft(text, key);
    if (input?.dataset.draftFor === key) input.toggleAttribute("data-draft-kept", kept);
  };
  return { draftKey, submissionKey, readDraft, writeDraft, draftAdapter, syncDockDraft, saveSubjects };
}

export type Drafts = ReturnType<typeof createDrafts>;
