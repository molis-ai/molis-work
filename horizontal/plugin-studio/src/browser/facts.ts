import { agentRoundOver, type AgentConversationBoardView, type AgentRunView, type AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { type AgentCollaborationSessionView, type AgentPartQuestion, heldForPerson, openWaits } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { StudioDraft, StudioKeptBuild } from "../drafts.js";
import type { StudioPlan, StudioPlanState } from "../plan.js";
import type { StudioQaState, StudioRequirementState } from "../qa.js";
import type { StudioRenewal } from "../trial.js";
import type { StudioUse, StudioUses } from "../uses.js";

// What a draft's page shows follows from what is on record (specs/plugin-builder-upgrade/design-114-2.md): the Studio keeps no "step". Everything
// here is worked out from the records alone, so that closing the page, a stop or an answer from elsewhere lead to the same screen.

export interface StudioFacts {
  readonly draft: StudioDraft;
  /** The plugin as it stands in the personal space; null while it is not installed. */
  readonly installed: { readonly trial: boolean; readonly content: string; readonly current: boolean; readonly version: string | null; readonly renewal: StudioRenewal | null; /** Tables the person handed over that are not in it yet. */ readonly tables_waiting: number; /** Files they handed over again, while the one before by that name is in it. */ readonly tables_replacing: readonly string[]; /** Files with a table that it has no place for, though it is the latest. */ readonly tables_untaken: readonly string[] } | null;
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

export const latestRound = ({ session }: Pick<StudioFacts, "session">, live?: AgentRunView | null): AgentRunView | null => live ?? session?.latest_run ?? null;

/** A round is on, or its team is still at work and it goes on by itself once they are done. */
export function working(facts: Pick<StudioFacts, "session" | "waits" | "resting">, live?: AgentRunView | null): boolean {
  const latest = latestRound(facts, live);
  if (facts.session?.recovery || facts.resting) return false;
  return latest !== null && !agentRoundOver(latest) || openWaits(facts.waits ?? undefined).some(one => !heldForPerson(one));
}

export type AskedQuestion = AgentPendingQuestion & { readonly part?: AgentPartQuestion };
/** What waits for the person's answer: the assistant's own questions, then its members'. */
export function asked({ waits, session }: Pick<StudioFacts, "session" | "waits">, live?: AgentRunView | null): AskedQuestion[] {
  const latest = latestRound({ session }, live), kept = session?.latest_run;
  // The stream only says that something is asked. What it asks, with the card for it, is read with the session.
  // One whose round was cut off with Molis Work can be answered no more: the round is gone on with first, and asks again what it still has to know.
  const own = !latest || agentRoundOver(latest) || session?.recovery ? [] : latest.awaiting_input.map(one => kept?.ref.run_id === latest.ref.run_id && kept.awaiting_input.find(({ pending_id }) => pending_id === one.pending_id) || one);
  return [...own, ...(waits?.asks ?? []).map(part => ({ ...part.question, part }))];
}

/** A question that is known of but not read yet, so there is no card for it: it is read again. */
export const unread = (question: AskedQuestion): boolean => question.unavailable_code === "loading" || !("view" in question);

/** The plan offers something to choose, and the person has not chosen what it offers now. */
export const toPick = ({ plan, chosen }: StudioPlanState): boolean => plan !== null && plan.options.length > 0 && chosen.option === undefined;

/** What the person picked that the plan still offers: the assistant may have written it again since, and what it changed goes by another name. */
export const standingPicks = (plan: StudioPlan, { later, rules }: { readonly later: ReadonlySet<string>; readonly rules: Readonly<Record<string, string>> }): { readonly later: string[]; readonly rules: Record<string, string> } => ({
  later: plan.pages.flatMap(({ id }) => later.has(id) ? [id] : []),
  rules: Object.fromEntries(plan.rules.flatMap(({ id, choices }) => rules[id] !== undefined && choices.includes(rules[id]) ? [[id, rules[id]]] : [])),
});

/** What was asked of it and QA has not seen hold on the latest build. */
export const unseen = ({ requirements }: StudioQaState): StudioRequirementState[] => requirements.filter(({ result }) => result === null);
/** The last round ended before its end: with Molis Work, by a failure or by the person. */
export function cutOff(facts: Pick<StudioFacts, "session" | "resting" | "stopped">, live?: AgentRunView | null): boolean {
  const latest = latestRound(facts, live);
  return !!facts.session?.recovery || facts.resting || facts.stopped || latest !== null && agentRoundOver(latest) && latest.phase !== "completed";
}

export function stageOf(facts: StudioFacts, live?: AgentRunView | null): StudioStage {
  if (facts.installed) return facts.installed.trial ? "trial" : "kept";
  const busy = working(facts, live), tried = facts.builds.length > 0 && facts.qa.requirements.some(({ result }) => result !== null);
  // Ways to choose from come first, whatever was built to try something out: only what was made and checked without a choice has got past them.
  if (toPick(facts.plan) && (busy || !tried)) return "pick";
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
export const notDone = ({ requirements }: StudioQaState): StudioRequirementState[] => requirements.filter(one => one.result === "failed");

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
