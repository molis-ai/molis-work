import type { DeckChoice } from "./decisions.js";

/** An answer is kept with the version of the card it was given to: another version asks again. */
export interface SavedChoice { readonly version: string; readonly choice: DeckChoice }
type Card = { readonly review_id: string; readonly version: string };

/**
 * What the person wrote and picked on cards that are not sent yet: kept for this page, and in the tab's session where the browser lets it.
 * Every key's prefix is listed in `ACCOUNT_STORAGE_ENTRIES` (account-transition.ts), so another account neither sees nor inherits it.
 */
export function reviewMemory(route: (path: string) => string) {
  const list = () => route("/api/agent/reviews");
  const notes = new Map<string, string>(), drafts = new Map<string, unknown>();
  const noteKey = (id: string) => "molis-review-feedback:" + list() + ":" + id;
  const read = <T>(key: string): T | null => {
    if (!drafts.has(key)) {
      let value: unknown = null;
      try { value = JSON.parse(sessionStorage.getItem(key) || "null"); } catch { value = null; }
      drafts.set(key, value);
    }
    return drafts.get(key) as T | null;
  };
  const save = (key: string, value: unknown) => {
    drafts.set(key, value);
    try { if (value) sessionStorage.setItem(key, JSON.stringify(value)); else sessionStorage.removeItem(key); } catch { /* The draft stays for this page only. */ }
  };
  const choiceKey = (id: string) => "molis-review-choice:" + list() + ":" + id;
  const folderKey = (id: string) => "molis-review-folder:" + list() + ":" + id;
  // Only the opaque submission id, scoped to the page route and the exact proposal version.
  const submissionKey = (card: Card) => "molis-review-submission:" + JSON.stringify([list(), card.review_id, card.version]);
  return {
    note(id: string): string { try { return sessionStorage.getItem(noteKey(id)) ?? notes.get(id) ?? ""; } catch { return notes.get(id) ?? ""; } },
    saveNote(id: string, text: string) {
      notes.set(id, text);
      try { if (text) sessionStorage.setItem(noteKey(id), text); else sessionStorage.removeItem(noteKey(id)); } catch { /* The note stays for this page only. */ }
    },
    choice: (id: string) => read<SavedChoice>(choiceKey(id)),
    saveChoice: (id: string, value: SavedChoice | null) => save(choiceKey(id), value),
    folder: (id: string) => read<string>(folderKey(id)),
    saveFolder: (id: string, value: string | null) => save(folderKey(id), value),
    /** The submission this answer went out with while nobody knows whether it was saved. */
    submission: (card: Card) => read<string>(submissionKey(card)),
    saveSubmission: (card: Card, key: string | null) => save(submissionKey(card), key),
  };
}
export type ReviewMemory = ReturnType<typeof reviewMemory>;
