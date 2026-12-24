import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { arraySchema, nullableSchema, objectSchema } from "@molis-ai/molis-work-plugin-sdk";

/** What the person can send to a pull request from Git's page. The words themselves are written on the platform's card. */
const text = { type: "string" } as const, id = { type: "string", minLength: 1 } as const, number = { type: "integer", minimum: 1 } as const;
const workspace_id = id, side = { enum: ["before", "after"] } as const;
const line = { path: id, line: number, side } as const;

export const sendAskInput = objectSchema({ workspace_id, what: { oneOf: [
  objectSchema({ kind: { const: "comment" }, number }),
  // `text`: what stands on the card to begin with.
  objectSchema({ kind: { const: "reply" }, number, thread_id: id, comment_id: number, text }, ["kind", "number", "thread_id", "comment_id"]),
  objectSchema({ kind: { const: "line" }, number, head_sha: id, ...line }),
  objectSchema({ kind: { const: "review" }, number, head_sha: id, verdict: { enum: ["comment", "approve", "changes"] }, summary: text, notes: arraySchema(objectSchema({ ...line, text: id })) }),
  objectSchema({ kind: { const: "settle" }, number, thread_id: id, resolved: { type: "boolean" } }),
  objectSchema({ kind: { const: "rerun" }, number, job_id: number }),
  objectSchema({ kind: { const: "merge" }, number, head_sha: id, method: { enum: ["merge", "squash", "rebase"] } }),
  // From the branch the folder is on, which Git names itself.
  objectSchema({ kind: { const: "create" }, title: id, body: text, base: id, draft: { type: "boolean" } }),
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
