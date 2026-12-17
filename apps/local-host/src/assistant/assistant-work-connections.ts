import { isDeepStrictEqual } from "node:util";
import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentQuestion, AgentQuestionAnswer } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { CONNECTOR_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/connector-host";
import { connectorRecordActions } from "../connectors/actions.js";
import { accountQuestion, homeCategoryAccounts, isAccountQuestionId, withWorkSkillConnections } from "../agent-definitions/skill-connector-categories.js";
import { assistantErrors } from "./assistant-errors.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";

export const workConnectionsKey = (workId: string) => `connection-choice:${workId}`;
type Choices = Pick<AssistantStore, "setting" | "setSetting">;

function choicesOf(store: Choices, work: StoredWork): Record<string, string> {
  return JSON.parse(store.setting(work.actor_id, workConnectionsKey(work.work_id)) ?? "{}");
}

export function readWorkSkills<T>(store: Choices, work: StoredWork, categories: Set<string>, read: () => T): T {
  const chosen = choicesOf(store, work);
  return withWorkSkillConnections({ chosen: category => chosen[category] ?? null, used: category => { categories.add(category); } }, read);
}

/** The round sees the work's actual choices, and its account reads obey them. The user's other works have their own choices. */
export function assistantWorkConnections(home: string, store: Choices, work: StoredWork, named: ReadonlySet<string> | undefined) {
  const categories = new Set(named);
  async function visibility(supplemented?: ReadonlySet<string>) {
    const chosen = choicesOf(store, work);
    const active = new Set([...categories, ...(supplemented ?? []), ...Object.keys(chosen)]);
    if (!active.size) return;
    const accounts = await homeCategoryAccounts(home);
    return (id: string) => {
      const now = choicesOf(store, work);
      return [...active].every(category => {
        const rows = accounts.get(category);
        return !rows?.some(row => row.connection_id === id) || (now[category] ? now[category] === id : rows.length === 1);
      });
    };
  }
  return Object.assign(async (action: ActionReference, input: unknown, invoke: () => Promise<unknown>,
    supplemented?: ReadonlySet<string>): Promise<unknown> => {
    if (action.provider_id === SKILLS_PROVIDER_ID && (action.capability_id === skillCatalogActions.readBodies.capability_id
      || action.capability_id === skillCatalogActions.readResource.capability_id))
      return readWorkSkills(store, work, categories, invoke);
    if (action.provider_id === CONNECTOR_PROVIDER_ID && action.capability_id === connectorRecordActions.read.capability_id
      && input && typeof input === "object" && "connection_id" in input) {
      const chosen = choicesOf(store, work);
      const active = new Set([...categories, ...(supplemented ?? []), ...Object.keys(chosen)]);
      if (!active.size) return invoke();
      const accounts = await homeCategoryAccounts(home);
      const requested = "connector_category" in input ? input.connector_category : undefined;
      const matching = [...active].filter(category => accounts.get(category)?.some(account => account.connection_id === input.connection_id));
      if (requested !== undefined && !matching.includes(String(requested)))
        throw assistantErrors.action_revoked("Account does not match the skill connection category", { key: "workbench.assistant.error.account-mismatch" });
      for (const category of requested === undefined ? matching : [String(requested)]) {
        const candidates = accounts.get(category)!;
        const selected = chosen[category];
        if (selected === input.connection_id || !selected && candidates.length === 1) continue;
        if (selected && candidates.some(account => account.connection_id === selected))
          throw assistantErrors.action_revoked("Account already selected for this category", { key: "workbench.assistant.error.account-selected" }, { reason: "account_already_selected", category, connection_id: selected });
        const question = accountQuestion(category, candidates);
        throw assistantErrors.action_revoked("Account selection required for this work", { key: "workbench.assistant.error.account-required" }, { reason: "account_choice_required", category, question_id: question.id, choices: question.choices });
      }
    }
    return invoke();
  }, { visibility });
}

/** A model can ask the question. The original answer's commit binds one current account to this work. Whether the question also offered
 * 「其他」 does not matter (Prologue opens it on a choice unless told not to): what binds is one listed account picked, no words of the person's own. */
export async function prepareWorkConnectionAnswer(home: string, store: Choices, work: StoredWork, questions: readonly AgentQuestion[],
  answers: readonly AgentQuestionAnswer[] | undefined): Promise<() => void> {
  const [question] = questions, [answer] = answers ?? [];
  if (questions.length !== 1 || answers?.length !== 1 || !question || !isAccountQuestionId(question.id)
    || question.type !== "choice" || !question.required || question.multiple
    || answer?.question !== question.index || answer.indexes?.length !== 1 || answer.other !== undefined || answer.value !== undefined) {
    throw assistantErrors.invalid("Account selection required for this work", { key: "workbench.assistant.error.account-required" });
  }
  const accounts = await homeCategoryAccounts(home);
  const matched = [...accounts].map(([category, candidates]) => ({ category, current: accountQuestion(category, candidates) }))
    .find(row => row.current.id === question.id);
  if (!matched) throw assistantErrors.stale("Account choices changed", { key: "workbench.assistant.error.accounts-changed" });
  const { category, current } = matched;
  const option = question.options.find(row => row.index === answer.indexes![0]);
  const choice = current.choices.find(row => row.label === option?.label);
  if (!choice || !isDeepStrictEqual(current.choices.map(row => row.label), question.options.map(row => row.label))) {
    throw assistantErrors.stale("Account choices changed", { key: "workbench.assistant.error.accounts-changed" });
  }
  return () => {
    const chosen = choicesOf(store, work), prior = chosen[category];
    if (prior === choice.connection_id) return;
    if (prior && current.choices.some(row => row.connection_id === prior))
      throw assistantErrors.conflict("Account already selected for this category", { key: "workbench.assistant.error.account-selected" });
    store.setSetting(work.actor_id, workConnectionsKey(work.work_id), JSON.stringify({ ...chosen, [category]: choice.connection_id }));
  };
}
