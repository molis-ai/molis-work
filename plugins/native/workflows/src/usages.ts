import { characterRoleActions, characterRefKey, roleUsageParts, type CharacterRoleCatalog, type CharacterRoleContent } from "@molis-ai/molis-work-contracts/modules/characters";
import { referencesAction, type ActionReference, type ActionUsage, type ActionUsagePart, type ActionUsagesInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ActionReach } from "./execute.js";
import { stepsAhead, type Workflow, type WorkflowRun } from "./run.js";
import type { WorkflowStep } from "./shape.js";
import { flatSteps, numberOf } from "./steps.js";
import { stepTitle } from "./uses.js";

/** Where workflows hold on to an action, or to anything of a plugin: what their steps do, what starts them, and what a run under way has still to do. */

type RoleTools = Pick<CharacterRoleContent, "action_tools" | "skills">;
type ToolsOf = (key: string) => RoleTools;
/** An AI step that works with a role's tools. */
const workingRole = (step: WorkflowStep) => step.type === "ai" && step.how === "work" && step.role?.ref && step.role.ref.kind !== "assistant" ? step.role.ref : undefined;

function usedIn(step: WorkflowStep, asked: ActionUsagesInput, toolsOf: ToolsOf): ActionUsagePart[] {
  const actions = (refs: readonly ActionReference[]) => refs.filter(ref => referencesAction(ref, asked)).map(ref => ({ kind: "action" as const, id: ref.capability_id }));
  if (step.type === "ability") {
    const { subject } = step;
    return [...actions([step.action]), ...(subject && subject.owner === asked.plugin_id ? [{ kind: "object" as const, id: subject.kind }] : [])];
  }
  if (step.type === "judge") return step.rule ? actions([step.rule]) : [];
  if (step.type !== "ai") return [];
  const ref = step.role?.ref, working = workingRole(step);
  return [...(ref?.kind === "plugin" && ref.plugin_id === asked.plugin_id ? [{ kind: "role" as const, id: ref.role_id }] : []), ...(working ? roleUsageParts(toolsOf(characterRefKey(working)), asked) : [])];
}

/**
 * What the roles that steps are given to may use, read only when a step is. Whoever may not read the roles gets the answer without them: the roles'
 * own owner is asked beside this one, and is named there as not answering. A role a plugin brings lists none of its own; the plugin it comes from is in its reference.
 */
async function roleTools(reach: ActionReach, steps: readonly WorkflowStep[]): Promise<ToolsOf> {
  if (!steps.some(workingRole)) return () => ({});
  const roles = await reach.invoke(characterRoleActions.list, {}).then(found => found as CharacterRoleCatalog, () => null);
  const tools = new Map<string, RoleTools>([...(roles?.originals ?? []).map(entry => [characterRefKey(entry.ref), entry] as const), ...(roles?.members ?? []).map(entry => [characterRefKey(entry.role.current), entry] as const)]);
  return key => tools.get(key) ?? {};
}

/** `startsItself`: whether the person has it start by itself on this computer now. A run keeps the steps it began with, so it is asked on its own, also once its workflow was changed or deleted. */
export async function workflowUsages(asked: ActionUsagesInput, held: { readonly workflows: readonly Workflow[]; readonly runs: readonly WorkflowRun[] },
  startsItself: (workflowId: string) => boolean, reach: ActionReach): Promise<ActionUsage[]> {
  const ahead = held.runs.map(run => ({ run, steps: stepsAhead(run) }));
  const toolsOf = await roleTools(reach, [...held.workflows.flatMap(flow => flatSteps(flow.steps)), ...ahead.flatMap(({ steps }) => steps)]);
  const named = (title: string) => title || uiText.text("workflows.flow.untitled");
  const placed = (key: string, id: string, title: string, whole: readonly WorkflowStep[], step: WorkflowStep): ActionUsage[] => {
    const uses = usedIn(step, asked, toolsOf);
    return uses.length ? [{ usage_id: `${id}:${step.step_id}`, title: uiText.text(key, { workflow: named(title), step: numberOf(whole, step.step_id)! }), detail: stepTitle(step), enabled: true, uses, when_gone: uiText.text("workflows.usage.step-gone") }] : [];
  };
  return [
    ...held.workflows.flatMap(({ workflow_id, title, steps, start }) => {
      const watch = start?.watch;
      return [
        ...(watch && watch.owner === asked.plugin_id ? [{ usage_id: `${workflow_id}:start`, title: uiText.text("workflows.usage.start", { workflow: named(title) }),
          detail: uiText.text("workflows.auto.start-watch", { title: watch.title }), enabled: startsItself(workflow_id), uses: [{ kind: "object" as const, id: watch.kind }], when_gone: uiText.text("workflows.usage.start-gone") }] : []),
        ...flatSteps(steps).flatMap(step => placed("workflows.usage.step", workflow_id, title, steps, step)),
      ];
    }),
    ...ahead.flatMap(({ run, steps }) => steps.flatMap(step => placed("workflows.usage.run", `run:${run.run_id}`, run.title, run.definition, step))),
  ];
}
