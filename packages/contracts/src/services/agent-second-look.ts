import type { JsonSchema } from "../platform/json.js";
import type { AgentTextMaterial } from "./agent-host-start.js";
import type { AgentRunRef } from "./agent-host-runtime.js";
import type { AgentStopCategory } from "./agent-host-runtime.js";
import type { TrailActivity } from "./agent-round-trail.js";

/**
 * A second look (115-8): before a piece of work reaches the person, another AI that has not seen how it was done looks over what it changed. What it finds
 * goes to the AI that did the work, once; what that changes is looked at once more. Not an approval (`agent-host-reviews.ts`): nobody is asked, and
 * nothing is allowed or refused by it.
 */

/** One line of a file beside what a finding points at, as the comparison of before and now has it. */
export interface AgentLookLine { readonly kind: "same" | "added" | "removed"; readonly text: string }

/** Something the changes bring about, or leave undone of what was asked. */
export interface AgentLookFinding {
  /** Its name in this record, the same from one look to the next. */
  readonly id: string;
  /** A file of the changes, as the round's folder names it, and a line there that was changed or stands beside one. */
  readonly file: string;
  readonly line: number;
  /** What goes wrong, in a sentence, and what the person meets if it stays. */
  readonly problem: string;
  readonly effect: string;
  /** A command of the look's own that showed it, as it is recorded. Without one it was found by reading. */
  readonly command?: string;
  /** The end of what that command printed. */
  readonly output?: string;
  /** The line it points at with those beside it, as they were when it was found. */
  readonly lines?: readonly AgentLookLine[];
  /** What in the code or in the command's output shows it. */
  readonly evidence: string;
  /** The smallest way to put it right, where the look has one. */
  readonly direction?: string;
  /** `open`: the AI that did the work is being told, and has not answered yet. `fixed`, `left`: what the look at its answer came to; left as well where it changed nothing, or never heard of it. `waived`: the person said to leave it, and it is not raised again in this conversation. */
  readonly stands: "open" | "fixed" | "left" | "waived";
}

/** A file as it was looked at. No digest: it was not there, or could not be read. */
export interface AgentLookedFile { readonly path: string; readonly digest?: string }

/** Why a look came to nothing. It never counts as one that found nothing. `stopped`: the round was, or the look by the person. `not-begun`: the round ended before there was one. */
export type AgentLookMissing = "stopped" | "failed" | "no-result" | "not-begun";

/** One round of a look. `found`: how many findings it came to, those that still hold among them; absent where it came to nothing. */
export interface AgentLookRound { readonly run_id: string; readonly started_at: string; readonly ended_at?: string; /** It looked at the answer to what was found. */ readonly again?: true; readonly found?: number }

/** What the second look at one piece of work came to, kept with the round it was made in. */
export interface AgentSecondLook {
  readonly state: "looking" | "done" | "not-done";
  readonly missing?: AgentLookMissing;
  /** How its last round ended, where it failed: why it came to nothing is said by this. */
  readonly stop_category?: AgentStopCategory;
  /** The conversation it was made in, and its rounds there so far. */
  readonly session_id?: string;
  readonly looks: readonly AgentLookRound[];
  /** What was changed for the findings has been looked at, or is being. */
  readonly again?: true;
  /** The person asked for it once the work was over. */
  readonly by_person?: true;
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
  readonly findings: readonly (Omit<AgentLookFinding, "id" | "stands" | "output" | "lines"> & { readonly earlier?: number })[];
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
  refuse(result: AgentLookResult, activity: readonly AgentLookActivity[]): string | undefined;
  /** Ends the look with the round it is made for. */
  readonly signal: AbortSignal;
  /** Its conversation is there, before anything runs in it; then its round is. */
  opened(session_id: string): Promise<void>;
  began(run: AgentRunRef): Promise<void>;
}
/** A step of the look's own, with what it printed where that is at hand. */
export type AgentLookActivity = TrailActivity & { readonly output?: string };
export type AgentLookAnswer = { readonly result: AgentLookResult; readonly activity: readonly AgentLookActivity[] } | { readonly missing: AgentLookMissing; readonly stop_category?: AgentStopCategory };

/** How another AI is asked for a look. `wanted`: whether the person has it done at all now (`AgentSecondLookDeclaration.setting`), asked right before each. */
export interface AgentLooker {
  wanted(): boolean;
  look(asked: AgentLookAsked): Promise<AgentLookAnswer>;
}
/** A look the person asks for once the work is over. `only`: at what changed since the last one. */
export interface AgentLookWish { readonly only?: "changed" }
