import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { characterRoleActions, type CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { CONNECTOR_ACCOUNTS_LIST_CAPABILITY_ID, type ActionReference, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AbilityNow } from "./auto.js";
import type { NamedBlanks } from "./carried.js";
import { abilitiesOf, abilityOf, isAbility, judgeRulesOf, lent, offers, withAccounts, type Ability, type StepRoles } from "./catalog.js";
import { asCodedError, refusalReason, workflowsErrors } from "./errors.js";
import { assertReady, type ActionReach } from "./execute.js";
import type { Workflow } from "./run.js";
import { flatSteps, type WorkflowStep } from "./steps.js";

/** What the steps of a workflow use, as the caller's own directory has it now, and what keeps one from running as it stands. */

/** What the page needs beside a workflow: why a step cannot run as it stands. A step that can has no entry. */
export type StepGaps = Readonly<Record<string, string>>;

/** A step as a list names it: what it does, or for an AI step the first words it was asked with. */
export function stepTitle(step: WorkflowStep): string {
  if (step.type === "ability") return step.group ? `${step.group} · ${step.title}` : step.title;
  if (step.type === "ai") return uiText.text("workflows.step.ai");
  if (step.type === "each") return uiText.text("workflows.step.each");
  return step.type === "judge" ? uiText.text("workflows.step.judge") : uiText.text("workflows.step.review");
}

/** These abilities, those of a service the person has no account of marked so. When the platform cannot say, each is left to its own action to refuse. */
export const abilitiesNow = async (reach: ActionReach, directory: readonly ActionView[], views: readonly ActionView[]): Promise<Ability[]> => {
  const abilities = abilitiesOf(directory, views), query = directory.find(view => view.capability_id === CONNECTOR_ACCOUNTS_LIST_CAPABILITY_ID);
  if (!query || !abilities.some(one => one.service)) return abilities;
  const accounts = await reach.invoke(actionReferenceOf(query), {}).then(found => found as readonly { readonly service_id: string }[], () => undefined);
  return accounts ? withAccounts(abilities, new Set(accounts.map(one => one.service_id)), uiText.text("workflows.step.not-connected")) : abilities;
};
/** Whom a step can be given to now; none when whoever asks may not read the roles. */
export const rolesNow = async (reach: ActionReach): Promise<StepRoles | null> => {
  const catalog = await reach.invoke(characterRoleActions.list, {}).then(found => found as CharacterRoleCatalog, () => null);
  return catalog && { write: lent(catalog), work: await reach.workers() };
};
/** What each step of one workflow uses, as it is now: the ability it runs, or what its rule can answer. */
export const usedBy = async (reach: ActionReach, definition: readonly WorkflowStep[]) => {
  const directory = await reach.discover(), uses = new Set(flatSteps(definition).flatMap(step => step.type === "ability" ? [`${step.action.provider_id}\0${step.action.capability_id}`] : []));
  const abilities = await abilitiesNow(reach, directory, directory.filter(view => isAbility(view) && uses.has(`${view.provider.provider_id}\0${view.capability_id}`))), rules = judgeRulesOf(directory);
  const named = <T extends { readonly action: ActionReference }>(list: readonly T[], action: ActionReference | undefined) => action && list.find(one => one.action.capability_id === action.capability_id && one.action.provider_id === action.provider_id);
  const roles = flatSteps(definition).some(step => step.type === "ai" && step.role) ? await rolesNow(reach) : null;
  return (step: WorkflowStep) => ({ ...(roles && step.type === "ai" && step.role ? { offered: offers(roles, step) } : {}), ability: step.type === "ability" ? named(abilities, step.action) : undefined, answers: step.type === "judge" ? named(rules, step.rule)?.choices : undefined });
};

/** What each step's action is now, for weighing what a workflow does by itself. */
export const abilityNow = async (reach: ActionReach, definition: readonly WorkflowStep[]): Promise<AbilityNow> => {
  const uses = flatSteps(definition).flatMap(step => step.type === "ability" ? [step.action] : []), directory = uses.length ? await reach.discover() : [];
  const views = new Map(directory.filter(isAbility).map(view => [`${view.provider.provider_id}\0${view.capability_id}`, view]));
  return action => { const found = views.get(`${action.provider_id}\0${action.capability_id}`), job = found?.action.background_job; return found && { ...abilityOf(found), ...(job ? { status: { capability_id: job.status.capability_id, provider_id: found.provider.provider_id } } : {}) }; };
};
/** Which blanks of an action are there for an object, as its owner says now: what another space cannot take along. */
export const namedBlanks = async (reach: ActionReach): Promise<NamedBlanks> => {
  const views = new Map((await reach.discover()).map(view => [`${view.provider.provider_id}\0${view.capability_id}`, view])), known = new Map<string, readonly string[]>();
  return ({ action }) => {
    const key = `${action.provider_id}\0${action.capability_id}`, view = views.get(key), blanks = known.get(key) ?? (view ? abilityOf(view).fields.flatMap(field => field.subject ? [field.name] : []) : []);
    known.set(key, blanks);
    return blanks;
  };
};
export const assertRunnable = async (reach: ActionReach, { steps: definition }: Pick<Workflow, "steps">): Promise<void> => {
  if (!definition.length) throw workflowsErrors.not_ready("Workflow has no steps", { key: "workflows.run.need-step" });
  const used = await usedBy(reach, definition);
  flatSteps(definition).forEach(step => assertReady(definition, step, used(step)));
};
/** Every step as it would run now: what it lacks, in words. */
export const gapsOf = (definition: readonly WorkflowStep[], used: Awaited<ReturnType<typeof usedBy>>): StepGaps => Object.fromEntries(flatSteps(definition).flatMap(step => {
  try { assertReady(definition, step, used(step)); return []; }
  catch (error) { return [[step.step_id, refusalReason(asCodedError(error), "workflows.step.action-unavailable")]]; }
}));
