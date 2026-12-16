import { projectId, type DiscussionState } from "./model.js";

export function createDrafts(state: DiscussionState) {
  const draftKey = (threadId = state.target.threadId) =>
    "molis.discussion.draft:" + (projectId() || "home") + ":" + (state.room?.id || "pending") + ":" + (threadId || "main");
  const readDraft = (key = draftKey()) => {
    try {
      return localStorage.getItem(key) || "";
    } catch {
      return "";
    }
  };
  const submissionKey = (key: string) => key + ":submission:" + state.member?.id;
  const writeDraft = (text: string, key = draftKey()) => {
    try {
      // Discarding or replacing an uncertain draft also drops its saved payload.
      if (readDraft(key).trim() !== text.trim()) localStorage.removeItem(submissionKey(key));
      if (text) localStorage.setItem(key, text);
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
      read: async () => readDraft(key),
      write: async (text: string) => {
        const kept = writeDraft(text, key);
        syncDockDraft(key, text, kept);
        if (!kept) throw Error(globalThis.t.text("workbench.discussion.request-failed"));
      },
      sent: async () => {
        /* sendMessage clears only the acknowledged text. */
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
  return { draftKey, submissionKey, readDraft, writeDraft, draftAdapter, syncDockDraft };
}

export type Drafts = ReturnType<typeof createDrafts>;
