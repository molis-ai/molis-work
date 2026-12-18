import type { AgentSubagentConversation } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PluginInteractionClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { actionCardView, type ActionCard } from "@molis-ai/molis-work-plugin-sdk";
import { codingFollowUps, type CodingFollowUpRun } from "./next-steps.js";
import { catalogLabels } from "./material-labels.js";
import { codingText } from "./words.js";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { SkillPick } from "@molis-ai/molis-work-contracts/services/skills";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";

type SkillFacts = { ref?: { run_id?: string }; frozen?: { skills?: Array<{ ref: SkillSelection; name: string; origin: string; named: boolean }> }; skill_reads?: Array<{ ref: SkillSelection; name: string }> };

/**
 * The Skills one round used (SKL-11): the catalog Skills it was started with (the person's choice for it), then those it read of its
 * own choice, from the Agent Host's record of its catalog reads. The role's own Skills are part of the role, not a pick.
 */
export function roundSkillPicks(run: SkillFacts, label = catalogLabels([])): SkillPick[] {
  const named = (run.frozen?.skills ?? []).filter(skill => skill.origin === "catalog").map(skill => ({ ref: skill.ref, name: label(skill), picked: "named" as const }));
  const keys = new Set(named.map(pick => skillSelectionKey(pick.ref)));
  return [...named, ...(run.skill_reads ?? []).filter(read => !keys.has(skillSelectionKey(read.ref))).map(read => ({ ref: read.ref, name: label(read), picked: "auto" as const }))];
}

type RoundsBody = { runs?: Array<CodingFollowUpRun & SkillFacts & { turns?: unknown; awaiting_input?: AgentPendingQuestion[]; cards?: Array<ActionCard & { run_id?: string }> }> };

/** Attach display data only to full page reads, after the action computed its fingerprint. */
export async function codingInteractionData<T>(body: T, interaction: PluginInteractionClient | undefined,
  listSkills?: () => Promise<readonly Pick<SkillPick, "ref" | "name">[]>): Promise<T> {
  const waited = (body as { version?: string; view?: AgentSubagentConversation } | undefined);
  const child = waited?.version && waited.view ? waited.view : body as AgentSubagentConversation | undefined;
  if (interaction && child?.child && Array.isArray(child.questions)) await Promise.all(child.questions.map(async question => {
    Object.assign(question, { view: await interaction.question(question) });
  }));
  const page = body as RoundsBody | undefined;
  if (!interaction || !Array.isArray(page?.runs)) return body;
  const say = codingText;
  const needsNames = page.runs.some(run => Array.isArray(run.turns) && (run.skill_reads?.length || run.frozen?.skills?.some(skill => skill.origin === "catalog")));
  const label = catalogLabels(needsNames && listSkills ? await listSkills() : []);
  await Promise.all(page.runs.map(async run => {
    // Recovery reports also list runs, but carry receipt facts rather than turns.
    if (!Array.isArray(run.turns) || !Array.isArray(run.awaiting_input)) return;
    const questions = run.awaiting_input, cards = run.cards ?? [], views = cards.map(card => actionCardView(card));
    const [questionViews, cardViews, next] = await Promise.all([
      // The same question card the Assistant shows; Coding's page restores its own drafts into it.
      Promise.all(questions.map(question => interaction.question(question, { reask: true }))),
      // Coding keeps its cards and runs them; the platform only prepares their labels and controls.
      Promise.all(views.map(view => interaction.card(view))),
      interaction.nextSteps({ questions, cards: views, finished: isTerminalAgentPhase(run.phase), follow_ups: codingFollowUps(run, say) }),
    ]);
    questions.forEach((question, index) => Object.assign(question, { view: questionViews[index] }));
    cards.forEach((card, index) => Object.assign(card, { view: cardViews[index] }));
    const picks = roundSkillPicks(run, label);
    // An empty list distinguishes a finished round which used no skills from one still running.
    Object.assign(run, { next_steps: next, ...(picks.length || isTerminalAgentPhase(run.phase) ? { skill_picks: picks } : {}) });
  }));
  return body;
}
