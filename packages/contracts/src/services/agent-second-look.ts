import type { JsonSchema } from "../platform/json.js";
import type { AgentTextMaterial } from "./agent-host-start.js";
import type { AgentRunRef } from "./agent-host-runtime.js";
import type { TrailActivity } from "./agent-round-trail.js";

/**
 * A second look (115-8): before a piece of work reaches the person, another AI that has not seen how it was done looks over what it changed. What it finds
 * goes to the AI that did the work, once; what that changes is looked at once more. Not an approval (`agent-host-reviews.ts`): nobody is asked, and
 * nothing is allowed or refused by it.
 */

/** Something the changes bring about, or leave undone of what was asked. */
export interface AgentLookFinding {
  /** A file of the changes, as the round's folder names it, and a line there that was changed or stands beside one. */
  readonly file: string;
  readonly line: number;
  /** What goes wrong, in a sentence, and what the person meets if it stays. */
  readonly problem: string;
  readonly effect: string;
  /** A command of the look's own that showed it, as it is recorded. Without one it was found by reading. */
  readonly command?: string;
  /** What in the code or in the command's output shows it. */
  readonly evidence: string;
  /** The smallest way to put it right, where the look has one. */
  readonly direction?: string;
  /** `open`: the AI that did the work is being told, and has not answered yet. `fixed`, `left`: what the look at its answer came to; left as well where it changed nothing, or never heard of it. */
  readonly stands: "open" | "fixed" | "left";
}

/** A file as it was looked at. No digest: it was not there, or could not be read. */
export interface AgentLookedFile { readonly path: string; readonly digest?: string }

/** Why a look came to nothing. It never counts as one that found nothing. `stopped`: the round was. */
export type AgentLookMissing = "stopped" | "failed" | "no-result";

/** What the second look at one piece of work came to, kept with the round it was made in. */
export interface AgentSecondLook {
  readonly state: "looking" | "done" | "not-done";
  readonly missing?: AgentLookMissing;
  /** The conversation it was made in, and its rounds there so far. */
  readonly session_id?: string;
  readonly run_ids: readonly string[];
  /** What was changed for the findings has been looked at, or is being. */
  readonly again?: true;
  readonly started_at: string;
  readonly ended_at?: string;
  /** The version it is about: the files as they were when it last began. */
  readonly files: readonly AgentLookedFile[];
  /** What changed after it had begun, and it did not see: it says nothing of these as they are now. */
  readonly changed_since?: readonly string[];
  readonly findings: readonly AgentLookFinding[];
  /** What it covered, and what matters and could not be established, in its own words. */
  readonly covered?: string;
  readonly unverified: readonly string[];
}

type ObjectSchema = Extract<JsonSchema, { type: "object" }>;
const words = { type: "string", minLength: 1 } as const;

/** What a look hands in. The Host holds each finding to the changes and to the look's own commands before it takes it (`lookProblem`). */
export const AGENT_LOOK_RESULT_SCHEMA: ObjectSchema = {
  type: "object", additionalProperties: false, required: ["findings", "covered", "unverified"],
  properties: {
    findings: { type: "array", description: "Empty when nothing was found.", items: {
      type: "object", additionalProperties: false, required: ["file", "line", "problem", "effect", "evidence"],
      properties: {
        file: { ...words, description: "A changed file, by the path the changes give it." },
        line: { type: "integer", minimum: 1, description: "A changed line of the file as it is now, or one right beside a change." },
        problem: { ...words, description: "One sentence: what goes wrong, and when." },
        effect: { ...words, description: "One sentence: what the person or their users meet if it stays." },
        evidence: { ...words, description: "What in the code, or in the command's output, shows it." },
        command: { ...words, description: "Where the output of a command you ran in this look shows it: a part of its command line, long enough to tell it from the others." },
        direction: { ...words, description: "The smallest way to put it right." },
        earlier: { type: "integer", minimum: 1, description: "Only when you look at the answer to your findings: the number of the finding this still is." },
      },
    } },
    covered: { ...words, description: "One sentence: what you looked at." },
    unverified: { type: "array", items: words, description: "What matters for these changes and you could not establish, each with why." },
  },
};

/** A look's result as it was handed in. `earlier`: the number of the finding it still is, from 1. */
export interface AgentLookResult {
  readonly findings: readonly (Omit<AgentLookFinding, "stands"> & { readonly earlier?: number })[];
  readonly covered: string;
  readonly unverified: readonly string[];
}

/** A look as the Host asks the other AI for it. */
export interface AgentLookAsked {
  /** The round whose work it is. */
  readonly of: AgentRunRef;
  /** The conversation an earlier look at this work was made in: this one goes on there. */
  readonly session_id?: string | undefined;
  /** It is the look at the answer to what was found. */
  readonly again: boolean;
  readonly materials: readonly AgentTextMaterial[];
  /** Why a result does not stand, in words for the model, given what the look did so far; undefined when it does. */
  refuse(result: AgentLookResult, activity: readonly TrailActivity[]): string | undefined;
  /** Ends the look with the round it is made for. */
  readonly signal: AbortSignal;
  /** Its conversation is there, before anything runs in it; then its round is. */
  opened(session_id: string): Promise<void>;
  began(run: AgentRunRef): Promise<void>;
}
export type AgentLookAnswer = { readonly result: AgentLookResult; readonly activity: readonly TrailActivity[] } | { readonly missing: AgentLookMissing };
