import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { arraySchema, nullableSchema, objectSchema } from "@molis-ai/molis-work-plugin-sdk";

/** A comment on GitHub that begins with `/molis`: whether it is one the person's own Molis goes by, or why it is not (S-git-pull-notes). */
export const pullNote = { enum: ["own", "stranger", "edited", "folded", "unseen", "empty"] } as const;
export type PullNote = InferActionInput<typeof pullNote>;

/** Chinese and Japanese put no space after it; only a longer name (`/molis-x`, `/molisfoo`) is another word. */
const NOTE = /^\s*\/molis(?![\w/-])/iu;
/**
 * GitHub's own word decides who wrote it (`viewerDidAuthor`), never a name in the text. Whoever may write to the repository can change another's comment
 * and its author stays the same, so one that was changed is nobody's, whoever changed it; so is one that was folded away, or holds what a reader of the
 * page would not see.
 */
export function noteOf({ body, mine, bot, edited_at, edited_by, folded, unseen, draft }: { readonly body: string; readonly mine: boolean; readonly bot: boolean; readonly edited_at: string | null; readonly edited_by: string | null;
  readonly folded: boolean; readonly unseen: boolean; readonly draft: boolean }): PullNote | null {
  const begins = NOTE.exec(body);
  // In a review the person has not sent yet, it is not said yet.
  if (!begins || draft) return null;
  if (!mine || bot) return "stranger";
  if (edited_at !== null || edited_by !== null) return "edited";
  if (folded) return "folded";
  if (unseen) return "unseen";
  return body.slice(begins[0].length).trim() ? "own" : "empty";
}

const text = { type: "string" } as const, id = { type: "string", minLength: 1 } as const, flag = { type: "boolean" } as const;
/**
 * Whether what the person writes on GitHub is gone by in this project, on this computer. `account`: whose comments. `stopped`: it was on, and is not any
 * more without the person having turned it off here: its permission was taken back in Settings, or Git uses another account than the one agreed to.
 */
export const notesOutput = objectSchema({ on: flag, account: nullableSchema(text), executor: nullableSchema(text), stopped: nullableSchema({ enum: ["taken", "account"] } as const), request: id });
export type NotesView = InferActionInput<typeof notesOutput>;
/** What is there to be gone by: the notes, oldest first, and the pull requests with more on them than is read, whose newest words are not seen. */
const found = objectSchema({ workspace_id: id, repository: id, account: text, notes: arraySchema(objectSchema({ id, at: text, number: { type: "integer" } })), long: arraySchema({ type: "integer" }) });
export const notesFindOutput = objectSchema({ found: nullableSchema(found) });
export type NotesFound = NonNullable<InferActionInput<typeof notesFindOutput>["found"]>;
export const notesOpenInput = objectSchema({ id, title: text, version: id, uses: { type: "array", items: { type: "object" } }, account: id, executor: id, executor_role: id, executor_title: text });
export const notesOpenOutput = objectSchema({ on: { const: true } }), notesCloseOutput = objectSchema({ on: { const: false } }), notesLookOutput = objectSchema({ looked: { const: true } }), notesCheckOutput = objectSchema({ wake: flag });
