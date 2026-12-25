import {
  actionDotPathValue, actionInputSubject, answersModel, isFileEntriesSource, isSearchEntriesSource, isSubjectReader,
  type ActionCallContext, type ActionDefinition, type ActionInputAuthority, type ActionSubject,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { KnowledgeCardStorePort } from "@molis-ai/molis-work-contracts/services/knowledge";
import { knowledgeErrors, subjectKey, uniqueSubjects } from "./context.js";

type Metadata = ActionDefinition["action"];
type Item = Readonly<Record<string, unknown>>;

/** The one refusal of a piece the person keeps from AI (`knowledge.card.exclude`), whichever way it is read. */
export function assertGivenToAi(card: { readonly excluded: boolean } | null): void {
  if (card?.excluded) throw knowledgeErrors.excluded("Knowledge source excluded from AI access", { key: "workbench.knowledge.error.excluded" });
}

const isItem = (value: unknown): value is Item => typeof value === "object" && value !== null && !Array.isArray(value);
const asSubject = (value: unknown): ActionSubject | null =>
  isItem(value) && typeof value.kind === "string" && typeof value.id === "string" && value.id ? { kind: value.kind, id: value.id } : null;

/** The objects a reading call names: by the shared protocols (`subject_id`, `subject`, `subjects`), else by what its action declares (`input_subject`, or `id`). */
function namedByInput(action: Metadata, input: unknown): ActionSubject[] {
  if (!isItem(input)) return [];
  const one = actionInputSubject(action, input), given = [input.subject, ...Array.isArray(input.subjects) ? input.subjects : []].map(asSubject);
  const read = isSubjectReader(action) && typeof input.subject_id === "string" ? action.subject_kinds.map(kind => ({ kind, id: String(input.subject_id) })) : [];
  return uniqueSubjects([...read, ...one ? [one] : [], ...given.filter(subject => subject !== null && action.subject_kinds.includes(subject.kind)) as ActionSubject[]]);
}

/** Where an answer that lists things keeps them: a shared listing protocol's place, else what its action declares (`result_items`). */
const listedAt = (action: Metadata): string | undefined => isSearchEntriesSource(action) || isFileEntriesSource(action) ? "entries" : action.result_items?.list;

/** The objects one listed item is of: the one it names, else its own identity under the kinds its action is about. */
function ofItem(action: Metadata, item: unknown): ActionSubject[] {
  if (!isItem(item)) return [];
  const named = asSubject(item.subject) ?? asSubject(item);
  if (named) return [named];
  const path = action.result_items?.id, id = typeof path === "string" ? actionDotPathValue(item, path) : undefined;
  return typeof id === "string" && id ? action.subject_kinds.map(kind => ({ kind, id })) : [];
}

/** The answer with only the items `keep` lets through: the very answer when it lets through all of them, and what it holds is never changed in place. */
function withItems(value: unknown, path: readonly string[], keep: (item: unknown) => boolean): unknown {
  if (!path.length) return Array.isArray(value) && !value.every(keep) ? value.filter(keep) : value;
  if (!isItem(value)) return value;
  const [field, ...rest] = path as [string, ...string[]], inner = value[field], kept = withItems(inner, rest, keep);
  return kept === inner ? value : { ...value, [field]: kept };
}

/** How much of a piece an answer hands over: an object reader's text, else everything the answer says. */
function charsOf(action: Metadata, result: unknown): number {
  const content = isSubjectReader(action) && isItem(result) ? result.content : undefined;
  return typeof content === "string" ? content.length : JSON.stringify(result)?.length ?? 0;
}

/**
 * What the dispatcher asks before a model is told anything (`ActionExecutionEffects.inputAuthority`), so that a piece kept from AI is kept
 * however it is asked for, by any action of any owner: a call that names it is refused, before it runs and again before its answer is handed
 * over, and an answer that lists things leaves it out. A reading that is answered goes on the piece's record. The person's own calls, and
 * whatever answers no model, are not asked.
 */
export function aiReadingAuthority(cards: Pick<KnowledgeCardStorePort, "get" | "excluded" | "addReceipt">, caller: ActionCallContext, definition: ActionDefinition, input: unknown,
  now: () => Date = () => new Date()): ActionInputAuthority | undefined {
  if (definition.operation !== "query" || !answersModel(caller)) return undefined;
  const { action } = definition, project = caller.project_id ?? null, list = listedAt(action);
  const named = project === null ? [] : namedByInput(action, input);
  if (!named.length && list === undefined) return undefined;
  const assertCurrent = () => { for (const subject of named) assertGivenToAi(cards.get(project!, subject)); };
  // A platform service that reads on its way (project knowledge, search, a move) says itself what of it was given.
  const direct = !("current_action" in caller && caller.current_action);
  return {
    assertCurrent,
    deliver: result => {
      if (direct) for (const subject of named) {
        const card = cards.get(project!, subject), chars = charsOf(action, result);
        if (card && chars > 0) cards.addReceipt({ project_id: project!, at: now().toISOString(), subject, revision: isItem(result) && typeof result.revision === "string" ? result.revision : card.revision,
          via: "read", chars, actor_id: caller.actor_id, agent: caller.audit_actor_id ?? null, audience: caller.audience, call_id: caller.call_id ?? null, runtime_session_id: caller.runtime_session_id ?? null });
      }
      if (list === undefined) return result;
      const held = new Map<string, ReadonlySet<string>>();
      const excluded = (partition: string) => { let set = held.get(partition); if (!set) held.set(partition, set = new Set(cards.excluded(partition).map(subjectKey))); return set; };
      return withItems(result, list.split("."), item => {
        // A search across the person's projects says which one each hit is of.
        const partition = isItem(item) && typeof item.project_id === "string" ? item.project_id : project;
        return partition === null || !ofItem(action, item).some(subject => excluded(partition).has(subjectKey(subject)));
      });
    },
  };
}
