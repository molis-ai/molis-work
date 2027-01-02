import { agentRoundOver, type AgentConversationBoardView, type AgentRunView, type AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentCollaborationSessionView } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { StudioDraft, StudioKeptBuild } from "../drafts.js";
import type { StudioPlan, StudioPlanState } from "../plan.js";
import { type AskedQuestion, latestRound, studioQaVerdict, toPick, tried, working } from "../progress.js";
import type { StudioQaState, StudioRequirementState } from "../qa.js";
import type { StudioRenewal } from "../trial.js";
import type { StudioUse, StudioUses } from "../uses.js";

export { asked, type AskedQuestion, latestRound, standingPicks, toPick, working } from "../progress.js";

// What a draft's page shows follows from what is on record (specs/plugin-builder-upgrade/design-114-2.md): the Studio keeps no "step". Everything
// here is worked out from the records alone, so that closing the page, a stop or an answer from elsewhere lead to the same screen.

export interface StudioFacts {
  readonly draft: StudioDraft;
  /** The plugin as it stands in the personal space; null while it is not installed. */
  readonly installed: { readonly trial: boolean; readonly content: string; readonly current: boolean; /** It is in place and does not start. */ readonly stopped?: true; /** The latest build is the version they went back from. */ readonly back?: true; readonly version: string | null; readonly renewal: StudioRenewal | null; /** What is wrong with the latest one in the place of one that is kept for good, as far as it was tried there. */ readonly found: string | null; /** Tables the person handed over that are not in it yet. */ readonly tables_waiting: number; /** Files they handed over again, while the one before by that name is in it. */ readonly tables_replacing: readonly string[]; /** Files with a table that it has no place for, though it is the latest. */ readonly tables_untaken: readonly string[] } | null;
  readonly session: AgentSessionView | null;
  readonly waits: AgentCollaborationSessionView | null;
  /** What it waits for goes on only once the person does: Molis Work was closed meanwhile. */
  readonly resting: boolean;
  /** The person stopped it between two of its turns: the last of them ended well, and what was to follow it did not come. */
  readonly stopped: boolean;
  readonly plan: StudioPlanState;
  readonly qa: StudioQaState;
  readonly builds: readonly StudioKeptBuild[];
  /** What it uses; null until that was looked up, which takes longer than the rest. */
  readonly uses: StudioUses | null;
}

/** `talk`: finding out what it is about; `pick`: ways to choose from; `make`: it is being made; `halted`: that was cut off before it was done, whether or not something of it runs; `ready`: made, not installed. */
export type StudioStage = "talk" | "pick" | "make" | "halted" | "ready" | "trial" | "kept";

/** A question that is known of but not read yet, so there is no card for it: it is read again. */
export const unread = (question: AskedQuestion): boolean => question.unavailable_code === "loading" || !("view" in question);

/** What was asked of it and nobody has looked at on the latest build, though somebody is to. */
export const unseen = ({ requirements }: StudioQaState): StudioRequirementState[] => requirements.filter(({ result, stuck }) => result === null && !stuck);
/** The last round ended before its end: with Molis Work, by a failure or by the person. */
export function cutOff(facts: Pick<StudioFacts, "session" | "resting" | "stopped">, live?: AgentRunView | null): boolean {
  const latest = latestRound(facts, live);
  return !!facts.session?.recovery || facts.resting || facts.stopped || latest !== null && agentRoundOver(latest) && latest.phase !== "completed";
}

/** The work on the last build that worked came to its end, and QA saw all of it that can be seen there: only then is it said to be done. */
export const done = (facts: Pick<StudioFacts, "session" | "waits" | "resting" | "stopped" | "qa">): boolean => studioQaVerdict(facts.qa) !== "continue" && !working(facts) && !cutOff(facts);

/** What is wrong with the person's tables where something of theirs may stay behind, unseen. With the rest, the version does not go in at all, or what is there is seen as before. */
const STAYS_BEHIND: ReadonlySet<NonNullable<StudioQaState["moved"]>[number]["code"]> = new Set(["plugin.declaration.moved_step_missing", "plugin.declaration.moved_reference_deferred", "plugin.declaration.moved_conflict_rollback"]);
export const leavesBehind = ({ moved }: StudioQaState): boolean => moved?.some(({ code }) => STAYS_BEHIND.has(code)) === true;

/** A trial renewal failed and the previous version did not come back intact, and the latest build has not replaced it yet. */
export const renewalLost = ({ installed }: Pick<StudioFacts, "installed">): boolean =>
  installed?.renewal?.state === "kept" && installed.renewal.lost === true && !installed.current;

export function stageOf(facts: StudioFacts, live?: AgentRunView | null): StudioStage {
  if (facts.installed) return facts.installed.trial ? "trial" : "kept";
  const busy = working(facts, live);
  // Ways to choose from come first, whatever was built to try something out: only what was made and checked without a choice has got past them.
  if (toPick(facts.plan) && (busy || !tried(facts.qa))) return "pick";
  // A build runs long before the work is done: "made" is said only of what was gone through to its end.
  if (!busy && facts.builds.length) return cutOff(facts, live) && (unseen(facts.qa).length || notDone(facts.qa).length || facts.qa.drawn.length) ? "halted" : "ready";
  const begun = facts.plan.chosen.option !== undefined || facts.qa.requirements.length > 0 || facts.builds.length > 0;
  return !begun ? "talk" : busy ? "make" : "halted";
}

/** What is being done right now, in the words of the task board: the most particular step that runs. Null when the board says nothing. */
export function doingNow(board: AgentConversationBoardView | null): string | null {
  const running = (board?.tasks ?? []).filter(task => task.state === "running");
  return running.find(task => !running.some(other => other.parent === task.id))?.title ?? null;
}

/** The step the round is on, or was on last while it thinks. Read from the record's own names, never from its words. */
export type StudioStep = "given" | "look" | "handbook" | "read" | "write" | "build" | "run" | "table" | "try" | "needs" | "plan" | "share";
const STUDIO_STEPS: readonly (readonly [prefix: string, step: StudioStep])[] = [["plugin_builder.files.given", "given"], ["plugin_builder.build", "build"], ["plugin_builder.sandbox.", "run"], ["plugin_builder.tables.", "table"],
  ["plugin_builder.qa.", "try"], ["plugin_builder.requirements.save", "needs"], ["plugin_builder.plan.save", "plan"], ["plugin_builder.types.find", "handbook"], ["skills.", "handbook"]];
export function stepNow(run: AgentRunView | null): StudioStep | null {
  if (!run || agentRoundOver(run)) return null;
  for (const { name, activity_kind, target } of [...run.activity].reverse()) {
    const named = STUDIO_STEPS.find(([prefix]) => target?.startsWith(prefix));
    if (named) return named[1];
    if (name === "read-round-text") return "given";
    if (activity_kind === "file-read") return "read";
    if (activity_kind === "file-change") return "write";
    if (activity_kind === "subagent" || activity_kind === "delegate") return "share";
    if (activity_kind === "capability-lookup" || activity_kind === "capability-read") return "look";
  }
  return null;
}

export interface RulePart { readonly text: string; readonly word?: { readonly id: string; readonly value: string; readonly choices: readonly string[] } }
/** A rule with its word in place: 「报价发出去 {7 天} 没回」 has one part that can be another way. A rule without one is said as it is. */
export function ruleParts(rule: StudioPlan["rules"][number], words: Readonly<Record<string, string>>): RulePart[] {
  const at = /\{[^{}]*\}/u.exec(rule.text), value = words[rule.id] ?? rule.choices[0]!;
  if (!at) return [{ text: rule.text }];
  return [{ text: rule.text.slice(0, at.index) }, { text: value, word: { id: rule.id, value, choices: rule.choices } }, { text: rule.text.slice(at.index + at[0].length) }].filter(part => part.text !== "");
}

/** How far the list of what it uses is connected. Only a build says so: until there is one nothing is, and nothing is called "being connected". */
export const connected = ({ uses }: StudioUses): number => uses.filter(use => use.state !== "planned").length;
export const missing = (use: StudioUse): boolean => !use.available;

/** What only the person can tell: QA could not check it, and they have not said yet. */
export const toLookAt = ({ requirements, version }: StudioQaState): StudioRequirementState[] =>
  requirements.filter(one => one.result === "unverifiable" && one.person?.version !== version);
/** What the person looked at in this very version and found not to be so. */
export const foundWrong = ({ requirements, version }: StudioQaState): StudioRequirementState[] => requirements.filter(({ person }) => person?.version === version && person?.result === "wrong");
/** What QA found not to hold, and what the team stopped at after it did not pass time and again, on whichever build that was. */
export const notDone = ({ requirements }: StudioQaState): StudioRequirementState[] => requirements.filter(({ result, stuck }) => result === "failed" || result === null && stuck);

/** The latest build has something in it to try: an empty start is nothing to stand beside the ways to choose from, or to be offered. */
export const doesSomething = ({ uses }: Pick<StudioFacts, "uses">): boolean => (uses?.made?.does.length ?? 0) > 0;
/**
 * Where the build is not what was agreed: what it uses that the plan did not name, what the plan named and it does not use, and the pages the
 * person put off. By the records of both, never by comparing words. Without a plan nothing was named, so nothing is more or less.
 */
export function against({ uses, plan: { plan, chosen } }: Pick<StudioFacts, "uses" | "plan">): { readonly added: readonly StudioUse[]; readonly left: readonly StudioUse[]; readonly later: readonly string[] } {
  if (!plan) return { added: [], left: [], later: [] };
  const of = (state: StudioUse["state"]) => (uses?.uses ?? []).filter(use => use.state === state);
  return { added: of("added"), left: uses?.from === "plan" ? [] : of("planned"), later: plan.pages.filter(({ id }) => chosen.later?.includes(id)).map(({ title }) => title) };
}
