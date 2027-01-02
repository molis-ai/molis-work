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

/** What a deeper look looks for, each by an AI of its own, as the person picks (115-8). */
export const AGENT_LOOK_ANGLES = ["logic", "rules", "past", "quiet", "tests", "types", "plain", "safe"] as const;
export type AgentLookAngle = typeof AGENT_LOOK_ANGLES[number];
/**
 * What one look is made for: all of a piece of work (`whole`), the answer to what was found (`again`), packages and dependencies that were added (`structure`),
 * one of the angles, or to argue against what those found (`refute`).
 */
export type AgentLookPart = "whole" | "again" | "structure" | "refute" | AgentLookAngle;

/** One line of a file beside what a finding points at, as the comparison of before and now has it. */
export interface AgentLookLine { readonly kind: "same" | "added" | "removed"; readonly text: string }

/** Something the changes bring about, or leave undone of what was asked. */
export interface AgentLookFinding {
  /** Its name in this record, the same from one look to the next. */
  readonly id: string;
  /** From where it was found, where that was not the look at all of it. */
  readonly angle?: AgentLookAngle | "structure";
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

/** One round of a look. `found`: how many findings it came to, those that still hold among them; absent where it came to nothing; of the one that argues against them, how many held. `part`: what it was made for, where that was not all of it or the answer. */
export interface AgentLookRound { /** Absent where it could not even begin. */ readonly run_id?: string; readonly part?: Exclude<AgentLookPart, "whole" | "again">; readonly started_at: string; readonly ended_at?: string; /** It looked at the answer to what was found. */ readonly again?: true; readonly found?: number }

/** What was found and did not stand once somebody had argued against all of it, and why. `same_as`: it says what that one does, by its name, which is among `findings`. */
export interface AgentLookRefuted extends Pick<AgentLookFinding, "id" | "problem" | "file" | "line"> { readonly why: string; readonly same_as?: string }
/**
 * A deeper look the person asked for (115-8): each angle by an AI of its own, and then one that argues against all they found. Until it is done the rest of the
 * record says what was known before; once it is, what held is in `findings`. `not-done`: none of them came to anything.
 */
export interface AgentDeeperLook {
  readonly state: "looking" | "done" | "not-done";
  readonly stop_category?: AgentStopCategory;
  readonly started_at: string;
  readonly ended_at?: string;
  readonly angles: readonly AgentLookAngle[];
  readonly looks: readonly AgentLookRound[];
  readonly refuted: readonly AgentLookRefuted[];
  /** Nobody could argue against what was found: it stands as it was found. */
  readonly unargued?: true;
}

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
  readonly deeper?: AgentDeeperLook;
  /**
   * The round it is kept with was itself asked to review (`AgentRoleDeclaration.reviews`), rather than looked over after it had changed something: `files` are
   * what it was asked about, as they were then. `committed`: whether git had them as they were, where the review asked it.
   */
  readonly review?: { readonly committed?: boolean };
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

/** What a round that was asked to review hands in: the same, with what it looked at, which here nobody but the round knows. */
export const AGENT_REVIEW_RESULT_SCHEMA: ObjectSchema = (() => {
  const { findings, ...rest } = AGENT_LOOK_RESULT_SCHEMA.properties! as { readonly findings: Extract<JsonSchema, { type: "array" }> }, one = findings.items as ObjectSchema, { earlier: _earlier, ...fields } = one.properties!;
  return { ...AGENT_LOOK_RESULT_SCHEMA, required: ["files", ...AGENT_LOOK_RESULT_SCHEMA.required!], properties: {
    files: { type: "array", minItems: 1, items: words, description: "The files this review is about, by their paths in this folder: of changes, those that were changed. Leave out what you only read to judge them, unless a finding points there." },
    committed: { type: "boolean", description: "Whether what you reviewed is committed. Say it whenever a git command of yours in this round showed it, as the person is told which version you looked at; leave it out where none did." },
    findings: { ...findings, items: { ...one, properties: { ...fields, file: { ...words, description: "One of `files`." }, line: { type: "integer", minimum: 1, description: "The line of the file as it is now." } } } },
    ...rest,
  } };
})();
export interface AgentReviewResult extends AgentLookResult { readonly files: readonly string[]; readonly committed?: boolean }

/** A look's result as it was handed in. `earlier`: the number of the finding it still is, from 1. */
export interface AgentLookResult {
  readonly findings: readonly (Omit<AgentLookFinding, "id" | "stands" | "angle" | "output" | "lines"> & { readonly earlier?: number })[];
  readonly covered: string;
  readonly unverified: readonly string[];
}

/** What the one that argues against the findings hands in: a verdict on each, by its number from 1. `same_as`: it says what that one says. */
export interface AgentRefuteResult { readonly verdicts: readonly { readonly finding: number; readonly holds: boolean; readonly why: string; readonly same_as?: number }[] }
export const AGENT_REFUTE_RESULT_SCHEMA: ObjectSchema = {
  type: "object", additionalProperties: false, required: ["verdicts"],
  properties: {
    verdicts: { type: "array", description: "One for each finding, by its number.", items: {
      type: "object", additionalProperties: false, required: ["finding", "holds", "why"],
      properties: {
        finding: { type: "integer", minimum: 1, description: "The number of the finding." },
        holds: { type: "boolean" },
        why: { ...words, description: "One sentence: what in the code or in a command's output decides it." },
        same_as: { type: "integer", minimum: 1, description: "Only where it says the same as another finding that holds: the number of that one." },
      },
    } },
  },
};

/** A look as the Host asks the other AI for it. */
export interface AgentLookAsked {
  /** The round whose work it is. */
  readonly of: AgentRunRef;
  /** The conversation an earlier look at this work was made in: this one goes on there. */
  readonly session_id?: string | undefined;
  readonly part: AgentLookPart;
  readonly materials: readonly AgentTextMaterial[];
  /** Why a result does not stand, in words for the model, given what the look did so far; undefined when it does. */
  refuse(result: AgentLookResult | AgentRefuteResult, activity: readonly AgentLookActivity[]): string | undefined;
  /** Ends the look with the round it is made for. */
  readonly signal: AbortSignal;
  /** Its conversation is there, before anything runs in it; then its round is. */
  opened(session_id: string): Promise<void>;
  began(run: AgentRunRef): Promise<void>;
}
/** A step of the look's own, with what it printed where that is at hand. */
export type AgentLookActivity = TrailActivity & { readonly output?: string };
export type AgentLookAnswer = { readonly result: AgentLookResult | AgentRefuteResult; readonly activity: readonly AgentLookActivity[] } | { readonly missing: AgentLookMissing; readonly stop_category?: AgentStopCategory };

/** How another AI is asked for a look. `wanted`: whether the person has it done at all now (`AgentSecondLookDeclaration.setting`), asked right before each. */
export interface AgentLooker {
  wanted(): boolean;
  look(asked: AgentLookAsked): Promise<AgentLookAnswer>;
}
/** A look the person asks for once the work is over. `only`: at what changed since the last one. `angles`: a deeper one, from each of these. */
export interface AgentLookWish { readonly only?: "changed"; readonly angles?: readonly AgentLookAngle[] }
