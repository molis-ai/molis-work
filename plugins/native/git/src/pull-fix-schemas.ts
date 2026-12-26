import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { arraySchema, nullableSchema, objectSchema } from "@molis-ai/molis-work-plugin-sdk";

/** What the person can have fixed from a pull request of theirs: a check that failed, a thread on a line, a plain comment, or what they wrote there themselves for Molis to do (`note`, by the comment it is in). */
const text = { type: "string" } as const, id = { type: "string", minLength: 1 } as const, number = { type: "integer", minimum: 1 } as const, flag = { type: "boolean" } as const;
const kind = { enum: ["check", "thread", "comment", "note"] } as const;

/** `plugin_id`: who the person picked, where several can. */
export const pullFixInput = objectSchema({ workspace_id: id, number, kind, target: id, plugin_id: id }, ["number", "kind", "target"]);
export const pullFixesInput = objectSchema({ workspace_id: id, number }, ["number"]);
export const pullFixStopInput = objectSchema({ id });

/**
 * One piece of work the person had another plugin do. `gone`: its conversation is not there any more. `mixed`: files it wrote that already held the
 * person's own changes when it began, so what it did cannot be told from theirs. `beside`: files that changed meanwhile and nobody is known to have
 * written, as a command it ran may have. `left`: files it wrote whose changes are not in a commit yet; with none left, `commit` is one that holds
 * them, whoever made it.
 */
const fix = objectSchema({ id, kind, target: id, head_sha: text, executor: text, state: { enum: ["running", "waiting", "succeeded", "failed", "gone"] },
  doing: nullableSchema(objectSchema({ kind: { enum: ["read", "change", "command", "other"] }, file: nullableSchema(text) })), files: arraySchema(text), mixed: arraySchema(text), beside: arraySchema(text), left: arraySchema(text), commit: nullableSchema(objectSchema({ id: text, pushed: flag })),
  session: nullableSchema(objectSchema({ kind: text, id: text })) });
/** Who can do it, those that can now first; and the folder as it is, for `fixBlock`. `remote`: where a push for the pull request goes. */
const taker = objectSchema({ plugin_id: id, title: text, problem: nullableSchema(text), here: flag });
const local = objectSchema({ head: nullableSchema(text), upstream: nullableSchema(text), behind: flag, merging: flag, remote: nullableSchema(text) });
/** Whether the person's own notes are gone by without a press here, those written since when, and which were: `refused` says why nothing was begun for one. */
const notes = objectSchema({ on: flag, since: nullableSchema(text), taken: arraySchema(objectSchema({ id, refused: nullableSchema(text) })) });
export const pullFixOutput = objectSchema({ fix }), pullFixesOutput = objectSchema({ takers: arraySchema(taker), local, fixes: arraySchema(fix), notes }), pullFixStopOutput = objectSchema({ stopped: { const: true } });
export type PullFixes = InferActionInput<typeof pullFixesOutput>;
export type PullFix = PullFixes["fixes"][number];
