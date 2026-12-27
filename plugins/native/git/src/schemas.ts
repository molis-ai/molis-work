import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginVcsIdentity, PluginVcsSigningKey } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { arraySchema, nullableSchema, objectSchema } from "@molis-ai/molis-work-plugin-sdk";

const text = { type: "string" } as const;
const id = { type: "string", minLength: 1 } as const;
const number = { type: "integer", minimum: 1 } as const;
const flag = { type: "boolean" } as const;

// ---------------------------------------------------------------------------
// Commit signing schemas
// ---------------------------------------------------------------------------

/** How this project's commits are signed and who they are by. `git`: as the person's Git is set up; `ssh`: with a key their ssh-agent holds; `none`: unsigned. */
const workspace_id = id;
const identity = nullableSchema(objectSchema({ name: text, email: text }));
const how = { enum: ["git", "ssh", "none"] } as const;

export const signingReadInput = objectSchema({ workspace_id }, []);
export const signingSetInput = objectSchema({ workspace_id, how, public_key: text, identity }, ["how", "identity"]);
export type SigningInput = InferActionInput<typeof signingSetInput>;

const key = { public_key: text, name: text, fingerprint: text } as const;
export const signingOutput = objectSchema({
  how,
  identity,
  key: nullableSchema(objectSchema({ ...key, held: flag })),
  configured: objectSchema({ identity, signs_with: nullableSchema(text) }),
  keys: arraySchema(objectSchema(key)),
  missing: nullableSchema({ enum: ["git-too-old", "no-agent"] }),
});
export type SigningView = InferActionInput<typeof signingOutput>;

/** What is kept. The key's name is the one the agent gave when it was chosen. */
export type SigningChoice =
  | { readonly how: "git" | "none"; readonly identity: PluginVcsIdentity | null }
  | { readonly how: "ssh"; readonly key: PluginVcsSigningKey; readonly identity: PluginVcsIdentity | null };

export const keyKnownInput = objectSchema({ public_key: id });
/** `null` when GitHub could not be asked: no account chosen, or it cannot be reached. */
export const keyKnownOutput = objectSchema({ known: nullableSchema(flag) });
export type KeyKnown = InferActionInput<typeof keyKnownOutput>;
export const withdrawInput = objectSchema({ review_id: id });

// ---------------------------------------------------------------------------
// Pull-request fix schemas
// ---------------------------------------------------------------------------

/** What the person can have fixed from a pull request of theirs: a check that failed, a thread on a line, a plain comment, or what they wrote there themselves for Molis to do (`note`, by the comment it is in). */
const fixKind = { enum: ["check", "thread", "comment", "note"] } as const;

/** `plugin_id`: who the person picked, where several can. */
export const pullFixInput = objectSchema({ workspace_id: id, number, kind: fixKind, target: id, plugin_id: id }, ["number", "kind", "target"]);
export const pullFixesInput = objectSchema({ workspace_id: id, number }, ["number"]);
export const pullFixStopInput = objectSchema({ id });

/**
 * One piece of work the person had another plugin do. `gone`: its conversation is not there any more. `mixed`: files it wrote that already held the
 * person's own changes when it began, so what it did cannot be told from theirs. `beside`: files that changed meanwhile and nobody is known to have
 * written, as a command it ran may have. `left`: files it wrote whose changes are not in a commit yet; with none left, `commit` is one that holds
 * them, whoever made it.
 */
const fix = objectSchema({
  id, kind: fixKind, target: id, head_sha: text, executor: text, state: { enum: ["running", "waiting", "succeeded", "failed", "gone"] },
  doing: nullableSchema(objectSchema({ kind: { enum: ["read", "change", "command", "other"] }, file: nullableSchema(text) })),
  files: arraySchema(text), mixed: arraySchema(text), beside: arraySchema(text), left: arraySchema(text),
  commit: nullableSchema(objectSchema({ id: text, pushed: flag })),
  open: nullableSchema(objectSchema({ surface: text, id: text })),
});
/** Who can do it, those that can now first; and the folder as it is, for `fixBlock`. `remote`: where a push for the pull request goes. */
const taker = objectSchema({ plugin_id: id, title: text, problem: nullableSchema(text), here: flag });
const local = objectSchema({ head: nullableSchema(text), upstream: nullableSchema(text), behind: flag, merging: flag, remote: nullableSchema(text) });
/** Whether the person's own notes are gone by without a press here, those written since when, and which were: `refused` says why nothing was begun for one. */
const notes = objectSchema({ on: flag, since: nullableSchema(text), taken: arraySchema(objectSchema({ id, refused: nullableSchema(text) })) });
export const pullFixOutput = objectSchema({ fix });
export const pullFixesOutput = objectSchema({ takers: arraySchema(taker), local, fixes: arraySchema(fix), notes });
export const pullFixStopOutput = objectSchema({ stopped: { const: true } });
export type PullFixes = InferActionInput<typeof pullFixesOutput>;
export type PullFix = PullFixes["fixes"][number];

// ---------------------------------------------------------------------------
// Pull-request unattended `/molis` note schemas & note classifier
// ---------------------------------------------------------------------------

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
export function noteOf({ body, mine, bot, edited_at, edited_by, folded, unseen, draft }: {
  readonly body: string; readonly mine: boolean; readonly bot: boolean; readonly edited_at: string | null; readonly edited_by: string | null;
  readonly folded: boolean; readonly unseen: boolean; readonly draft: boolean;
}): PullNote | null {
  const begins = NOTE.exec(body);
  // In a review the person has not sent yet, it is not said yet.
  if (!begins || draft) return null;
  if (!mine || bot) return "stranger";
  if (edited_at !== null || edited_by !== null) return "edited";
  if (folded) return "folded";
  if (unseen) return "unseen";
  return body.slice(begins[0].length).trim() ? "own" : "empty";
}

/**
 * Whether what the person writes on GitHub is gone by in this project, on this computer. `account`: whose comments. `stopped`: it was on, and is not any
 * more without the person having turned it off here: its permission was taken back in Settings, or Git uses another account than the one agreed to.
 */
export const notesOutput = objectSchema({
  on: flag, account: nullableSchema(text), executor: nullableSchema(text),
  stopped: nullableSchema({ enum: ["taken", "account"] } as const), request: id,
});
export type NotesView = InferActionInput<typeof notesOutput>;
/** What is there to be gone by: the notes, oldest first, and the pull requests with more on them than is read, whose newest words are not seen. */
const found = objectSchema({
  workspace_id: id, repository: id, account: text,
  notes: arraySchema(objectSchema({ id, at: text, number: { type: "integer" } })),
  long: arraySchema({ type: "integer" }),
});
export const notesFindOutput = objectSchema({ found: nullableSchema(found) });
export type NotesFound = NonNullable<InferActionInput<typeof notesFindOutput>["found"]>;
export const notesOpenInput = objectSchema({ id, title: text, version: id, uses: { type: "array", items: { type: "object" } }, account: id, executor: id, executor_role: id, executor_title: text });
export const notesOpenOutput = objectSchema({ on: { const: true } });
export const notesCloseOutput = objectSchema({ on: { const: false } });
export const notesLookOutput = objectSchema({ looked: { const: true } });
export const notesCheckOutput = objectSchema({ wake: flag });
