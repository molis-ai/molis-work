import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { arraySchema, nullableSchema, objectSchema } from "@molis-ai/molis-work-plugin-sdk";
import { pullNote } from "./pull-note-schemas.js";

/** What Git's page reads about pull requests. The GitHub plugin talks to GitHub; Git adds which repository and branch, and whose turn it is. */
const text = { type: "string" } as const, flag = { type: "boolean" } as const, count = { type: "integer", minimum: 0 } as const;
const optional = nullableSchema(text);
const number = { type: "integer", minimum: 1 } as const, workspace_id = { type: "string", minLength: 1 } as const;

export const pullsInput = objectSchema({ workspace_id }, []);
export const pullInput = objectSchema({ workspace_id, number }, ["number"]);
export const pullFileInput = objectSchema({ workspace_id, number, path: { type: "string", minLength: 1 }, position: number }, ["number", "path", "position"]);
export const pullCheckInput = objectSchema({ workspace_id, id: { type: "string", minLength: 1 } }, ["id"]);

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
  ...summary, viewer: text, body: text, hidden, head_repository: optional, additions: count, deletions: count,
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

export const pullHandleInput = objectSchema({ comment_id: { type: "string", minLength: 1 }, handled: flag }), pullHandleOutput = objectSchema({ handled: flag });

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
