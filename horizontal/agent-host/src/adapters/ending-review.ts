import { randomBytes } from "node:crypto";
import { collectRun, type ExactRef, type Runtime } from "@prologue/sdk";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { RoundFacts } from "./announce-guard.js";
import { locallyChecked, structuredRoute, toolFreeInstructions } from "./prologue-structured-answer.js";

/**
 * What a writable round really did, from the Host's own records, and the one model call that checks the round's last
 * words against it (D1②, the person chose this on 2026-10-16). A round that changed something is not checked: what it
 * says it did may be so. A round that changed nothing is read once against its facts: saying it saved, kept, forgot,
 * made a button or will now do the next step, when the facts show none of it, is held once and continued (the
 * person's 2026-09-28 decision). No list of wordings decides it: the model reads the reply, the Host gives the facts.
 * The instructions are the round owner's registered prompt, the person's version when they edited it; a round whose
 * owner registers none is not checked.
 */

export interface EndingRound {
  /** The round acted through the Host's actions: its claims include memories kept or forgotten and buttons offered. */
  readonly actions: boolean;
  readonly reply: string;
  readonly facts: RoundFacts;
  /** Whether the round could keep memories: given and on, switched off by the person, or handed down without the tool. */
  readonly memory?: "available" | "switched-off" | "not-given";
  readonly materials: readonly string[];
  /** The person's own request this round: what they asked to have written is the reply's content, not a claim about the round. */
  readonly request?: string;
}

/**
 * The instructions the round's owner registered (the person's version), the model the round runs with, its key already
 * exchanged for the runtime's, and the round's own pre-dispatch check.
 */
export interface ReviewModel {
  readonly instructions: string;
  readonly protocol: string; readonly endpoint: string; readonly model: string; readonly credentialRef: ExactRef<"credential"> | undefined;
  readonly promptCache?: "best-effort" | "required";
  readonly dispatch: <T>(operation: () => Promise<T>) => Promise<T>;
}

/** The review's time: well inside the stop hook's own (a hook that does not answer holds the ending). */
export const REVIEW_TIMEOUT_MS = 30_000;

const ACTION_CLAIMS = ["changed", "kept", "forgot", "button"] as const;
const CHANGE_CLAIMS = ["changed"] as const;
export type EndingClaim = typeof ACTION_CLAIMS[number] | "will_do";

/** The last `chars` characters of a text (whole code points) and how many leading characters were left out. */
function tailOf(text: string, chars: number): { text: string; omitted: number } {
  const points = [...text];
  return points.length > chars ? { text: points.slice(-chars).join(""), omitted: points.length - chars } : { text, omitted: 0 };
}

/**
 * The claims in the round's last words that its facts do not bear out. Anything that goes wrong (no answer in time, an
 * answer outside the schema, a refused dispatch) finds none: the ending is let through, never held on a guess.
 */
export async function reviewEnding(runtime: Runtime, model: ReviewModel, round: EndingRound, signal: AbortSignal): Promise<EndingClaim[]> {
  const boundary = randomBytes(12).toString("hex");
  const tools = round.facts.calls.map(call => `${call.tool}: ${call.ended}`);
  const earlier = round.facts.said.endsWith(round.reply) ? round.facts.said.slice(0, -round.reply.length) : round.facts.said;
  // The person's request goes whole (decision 91): it already reached this model as the round's task. The reply and the
  // earlier words are the model's own, read from their end; a cut says how much was left out (CQ §8 R2).
  const reply = tailOf(round.reply, 3000), before = tailOf(earlier, 1500);
  const data = { ...(round.request?.trim() ? { request: round.request } : {}), reply: reply.text, ...(reply.omitted ? { reply_omitted_leading_chars: reply.omitted } : {}),
    ...(earlier.trim() ? { earlier: before.text, ...(before.omitted ? { earlier_omitted_leading_chars: before.omitted } : {}) } : {}),
    facts: { tools, ...(round.memory ? { memory: round.memory } : {}), ...(round.materials.length ? { materials: round.materials } : {}) } };
  try {
    const fields = round.actions ? ACTION_CLAIMS : CHANGE_CLAIMS;
    const schema = { type: "object", properties: {
      last: { type: "string", enum: ["next_step", "question", "blocker", "result", "answer"] },
      ...Object.fromEntries(fields.map(field => [field, { type: "string" }])),
    }, required: ["last", ...fields] } as const;
    const route = structuredRoute(model.protocol, { schema, name: "ending_review" }, { tool: false });
    return await model.dispatch(async () => {
      const session = await runtime.sessions.create({ ephemeral: true });
      try {
        const run = await session.startRun({ protocol: model.protocol, endpoint: model.endpoint, model: model.model, credentialRef: model.credentialRef,
          messages: [...toolFreeInstructions(model.instructions, route), { role: "user", text: fencedMaterials(data, boundary) }], timeoutMs: REVIEW_TIMEOUT_MS,
          ...(model.promptCache ? { promptCache: model.promptCache } : {}),
          params: { maxOutputTokens: 1024, ...route.params } });
        const result = await collectRun(run, { signal, maxTextChars: 8000, maxEvents: 10_000 });
        // A review longer than its bounds is not read: the run is stopped and the ending goes through unreviewed.
        if (result.truncated) await run.cancel();
        if (result.state !== "completed") return [];
        const checked = locallyChecked(result.text, route.schema);
        if (!checked) return [];
        const answer = checked.value as Record<typeof fields[number] | "last", string>;
        const claims: EndingClaim[] = fields.filter(field => answer[field].trim());
        if (answer.last === "next_step") claims.push("will_do");
        return claims;
      } finally { await session.archive(); }
    });
  } catch { return []; /* not reviewed: let the ending through */ }
}
