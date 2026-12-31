import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginVcsIdentity, PluginVcsSigningKey } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { arraySchema, nullableSchema, objectSchema } from "@molis-ai/molis-work-plugin-sdk";

const text = { type: "string" } as const;
const id = { type: "string", minLength: 1 } as const;
const number = { type: "integer", minimum: 1 } as const;
const flag = { type: "boolean" } as const;
const count = { type: "integer", minimum: 0 } as const;
const optional = nullableSchema(text);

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

// ---------------------------------------------------------------------------
// Pull-request read & handle schemas
// ---------------------------------------------------------------------------

/** What Git's page reads about pull requests. The GitHub plugin talks to GitHub; Git adds which repository and branch, and whose turn it is. */
export const pullsInput = objectSchema({ workspace_id }, []);
export const pullInput = objectSchema({ workspace_id, number }, ["number"]);
export const pullFileInput = objectSchema({ workspace_id, number, path: id, position: number }, ["number", "path", "position"]);
export const pullCheckInput = objectSchema({ workspace_id, id }, ["id"]);

const checks = objectSchema({ total: count, passed: count, failed: count, running: count, skipped: count });
/**
 * Whose move it is and why. `you`: a check failed, a thread is open, changes were asked for, it conflicts with its base, it is behind, it can
 * be merged, or a review of it is asked of you. `wait`: checks run, others have to answer, or it is a draft. `done`: merged or closed.
 */
const standing = objectSchema({ turn: { enum: ["you", "wait", "done"] }, state: { enum: ["failed", "threads", "changes", "conflict", "behind", "ready", "review", "running", "waiting", "draft", "merged", "closed"] } });
const summary = {
  id: text, number, title: text, url: text, state: text, draft: flag, updated_at: text, merged_at: optional, author: optional, mine: flag, head: text, head_sha: text, base: text, from_fork: flag,
  mergeable: text, merge_state: text, review: text, review_requested: flag, reviewed_sha: optional, open_threads: count, checks: nullableSchema(checks), checks_unreadable: flag,
  /** The branch checked out in the folder is this pull request's. */
  here: flag,
  /** GitHub would merge it now: a review or a check that is still out is not required. */
  can_merge: flag, standing,
} as const;
const pull = objectSchema(summary);
/**
 * The open pull request of the branch a folder is on, for a page that works in that folder: where it stood when Git last read it from GitHub, and
 * whether more was pushed on top of the commit that was read. `surface` and `item_id`: what Git's page opens it by.
 */
export const pullHereOutput = objectSchema({ pull: nullableSchema(objectSchema({ surface: text, item_id: text, number, title: text, branch: text, state: standing.properties.state, checks: nullableSchema(checks), checks_unreadable: flag, open_threads: count, moved: flag, read_at: text })) });
export type PullHere = NonNullable<InferActionInput<typeof pullHereOutput>["pull"]>;
const repository = objectSchema({ owner: text, name: text });

/** `ready` is what GitHub answered; every other state is why there is nothing to list, for the page to say in one line. */
const pullsOutput = { anyOf: [
  objectSchema({ state: { const: "ready" }, repository, viewer: text, open: arraySchema(pull), open_total: count, merged: arraySchema(pull), read_at: text }),
  objectSchema({ state: { const: "connect" }, repository }),
  objectSchema({ state: { const: "reconnect" }, repository, account: optional }),
  objectSchema({ state: { const: "denied" }, repository, account: optional }),
  objectSchema({ state: { const: "elsewhere" }, host: text, alias: flag }),
  objectSchema({ state: { const: "none" } }),
] } as const;

const hidden = arraySchema(objectSchema({ kind: { enum: ["comment", "element", "attribute", "characters", "picture", "title", "definition"] }, text }));
const checkState = { enum: ["passed", "failed", "running", "skipped"] } as const;
const pullOutput = objectSchema({
  ...summary, viewer: text, body: text, hidden, head_repository: optional, labels: arraySchema(id), additions: count, deletions: count,
  files_total: count, files: arraySchema(objectSchema({ path: text, change: text, additions: count, deletions: count })),
  /** Files that tell an AI how to work here, changed by this pull request. */
  rules: arraySchema(text),
  reviewers: arraySchema(objectSchema({ name: text, state: text, current: flag })),
  commits_total: count, commits: arraySchema(objectSchema({ sha: text, title: text, at: text, signature: { enum: ["verified", "unverified", "none"] } })),
  check_rows: arraySchema(objectSchema({ id: text, kind: { enum: ["run", "status"] }, name: text, state: checkState, required: flag, seconds: nullableSchema(count), url: optional, note: optional,
    /** A GitHub Actions job, which can be run again. */
    job_id: nullableSchema(count) })), checks_total: count,
  /** The ways this repository lets it be merged, the account's usual one first. */
  merge_methods: arraySchema({ enum: ["merge", "squash", "rebase"] } as const),
  deployments: arraySchema(objectSchema({ environment: text, state: text, url: optional, sha: text })), read_at: text,
});

const message = {
  id: text, body: text, hidden, url: optional, at: text, author: optional, bot: flag, mine: flag, edited_at: optional, edited_by: optional,
  /** Written by someone who does not belong to the repository. */
  outside: flag,
  /** It begins with `/molis`: whether the person's Molis goes by it. */
  note: nullableSchema(pullNote),
} as const;
const talkOutput = objectSchema({ head_sha: text,
  /** By GitHub's own clock, as every `at` here. */
  read_at: optional, threads: arraySchema(objectSchema({ id: text, comment_id: nullableSchema(count), path: text, line: nullableSchema(count), original_line: nullableSchema(count), start_line: nullableSchema(count), side: { enum: ["before", "after"] }, resolved: flag, outdated: flag, can_reply: flag, can_resolve: flag, hunk: text, comments: arraySchema(objectSchema(message)), comments_total: count })),
  /** `handled`: the person is done with it. Kept on this computer: GitHub has no such state for a plain comment. */
  comments: arraySchema(objectSchema({ ...message, handled: flag })), reviews: arraySchema(objectSchema({ ...message, verdict: text })),
  /** GitHub has more than Git reads at once: the rest is on its page. */
  more: flag,
  /** The newest comments or replies are among what was not read. */
  cut: flag });
const fileOutput = objectSchema({ path: text, change: text, additions: count, deletions: count, patch: optional, previous_path: optional });
const checkOutput = objectSchema({ id: text, name: text, state: checkState, title: optional, summary: optional, text: optional, url: optional, failed_steps: arraySchema(text),
  places: arraySchema(objectSchema({ path: optional, line: nullableSchema(count), level: text, title: optional, message: text })), places_total: count });

export const pullHandleInput = objectSchema({ comment_id: id, handled: flag }), pullHandleOutput = objectSchema({ handled: flag });

export const pullOutputs = { list: pullsOutput, read: pullOutput, talk: talkOutput, file: fileOutput, check: checkOutput };
export type PullsAnswer = InferActionInput<typeof pullsOutput>;
export type PullSummary = InferActionInput<typeof pull>;
export type PullStanding = PullSummary["standing"];
export type PullDetail = InferActionInput<typeof pullOutput>;
export type PullTalk = InferActionInput<typeof talkOutput>;
export type PullThread = PullTalk["threads"][number];
export type PullMessage = PullThread["comments"][number];
export type PullFile = InferActionInput<typeof fileOutput>;
export type PullCheck = InferActionInput<typeof checkOutput>;

// ---------------------------------------------------------------------------
// Pull-request send schemas
// ---------------------------------------------------------------------------

/** What the person can send to a pull request from Git's page. The words themselves are written on the platform's card. */
const side = { enum: ["before", "after"] } as const;
const line = { path: id, line: number, side } as const;

export const sendAskInput = objectSchema({ workspace_id, what: { oneOf: [
  objectSchema({ kind: { const: "comment" }, number }),
  // `text`: what stands on the card to begin with.
  objectSchema({ kind: { const: "reply" }, number, thread_id: id, comment_id: number, text }, ["kind", "number", "thread_id", "comment_id"]),
  objectSchema({ kind: { const: "line" }, number, head_sha: id, ...line }),
  objectSchema({ kind: { const: "review" }, number, head_sha: id, verdict: { enum: ["comment", "approve", "changes"] }, summary: text, notes: arraySchema(objectSchema({ ...line, text: id })) }),
  objectSchema({ kind: { const: "settle" }, number, thread_id: id, resolved: flag }),
  objectSchema({ kind: { const: "rerun" }, number, job_id: number }),
  objectSchema({ kind: { const: "merge" }, number, head_sha: id, method: { enum: ["merge", "squash", "rebase"] } }),
  // From the branch the folder is on, which Git names itself.
  objectSchema({ kind: { const: "create" }, title: id, body: text, base: id, draft: flag }),
] } }, ["what"]);
export type SendAsk = InferActionInput<typeof sendAskInput>["what"];

const reference = objectSchema({ capability_id: id, provider_id: id });
export const sendInput = objectSchema({ id, version: number, action: reference, input: { type: "object" } });
export const sendsInput = objectSchema({ workspace_id, number }, []);
/** `absent`: the person looked on GitHub themselves and says it is not there. */
export const sendCheckInput = objectSchema({ id, absent: { const: true } }, ["id"]);

/**
 * `waiting`: ready on its card, `problem` saying why it is not there: GitHub refused it, does not know the account any more or had enough for now, it did not go out, or it was looked for and not found; `sending`: under way; `unknown`: it may have gone out, and
 * nothing is sent again before that is known (`soon`: it is not there yet and can still arrive; `unsure`: what GitHub showed did not settle it, and the person is asked to look at `place_url`); `sent`: GitHub took it.
 */
const send = objectSchema({ id, number: nullableSchema(number), kind: { enum: ["comment", "reply", "line", "review", "settle", "rerun", "merge", "create"] }, target: text,
  state: { enum: ["waiting", "sending", "unknown", "sent"] }, problem: nullableSchema({ enum: ["refused", "signed-out", "busy", "not-sent", "not-there", "soon", "unsure"] }), place_url: text, attempted_at: nullableSchema(text),
  result: nullableSchema(objectSchema({ number: nullableSchema(number), url: nullableSchema(text) })),
  /** A review that is there: what the page gave for it, to tell what is left of a draft it still holds. */
  wrote: objectSchema({ summary: text, notes: arraySchema(objectSchema({ ...line, text })) }) },
["id", "number", "kind", "target", "state", "problem", "place_url", "attempted_at", "result"]);
export const sendOutput = objectSchema({ send });
/** `now`: by this computer's clock, which `attempted_at` is told by too; the page may be open on another device. */
export const sendsOutput = objectSchema({ sends: arraySchema(send), now: text });
export type PullSend = InferActionInput<typeof send>;
