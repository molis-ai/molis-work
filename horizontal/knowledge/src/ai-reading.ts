import {
  actionDotPathValue, actionInputSubject, actionResultSubject, answersModel, isFileContentSource, isSubjectReader,
  type ActionCallContext, type ActionDefinition, type ActionInputAuthority, type ActionSubject,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { KnowledgeCardStorePort } from "@molis-ai/molis-work-contracts/services/knowledge";
import { knowledgeErrors, subjectKey, uniqueSubjects } from "./context.js";

type Metadata = ActionDefinition["action"];
type Item = Readonly<Record<string, unknown>>;

/** The one refusal of a piece the person keeps from AI (`knowledge.card.exclude`), whichever way it is read. */
export function assertGivenToAi(card: { readonly excluded: boolean } | null): void {
  if (card?.excluded) throw knowledgeErrors.excluded("Knowledge source excluded from AI access", { key: "workbench.knowledge.error.excluded" });
}

const isItem = (value: unknown): value is Item => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => typeof value === "string" && value ? value : undefined;
const asSubject = (value: unknown): ActionSubject | undefined => {
  const kind = isItem(value) ? text(value.kind) : undefined, id = isItem(value) ? text(value.id) : undefined;
  return kind && id ? { kind, id } : undefined;
};

/** The one object a call names: by the shared protocols (`subject_id`, `subject`), else by what its action declares (`input_subject`, or `id`). */
function namedByInput(action: Metadata, input: unknown): ActionSubject[] {
  if (!isItem(input)) return [];
  const declared = actionInputSubject(action, input), given = asSubject(input.subject), read = isSubjectReader(action) ? text(input.subject_id) : undefined;
  return uniqueSubjects([...read ? action.subject_kinds.map(kind => ({ kind, id: read })) : [], ...declared ? [declared] : [],
    ...given && action.subject_kinds.includes(given.kind) ? [given] : []]);
}

const ID_FIELD = /(?:^|_)ids?$/u;
/** Every id a command is given of the things it acts on. What it only points at (a record that says its `kind`) and what a text mentions are not among them. */
function idsGiven(input: unknown): ReadonlySet<string> {
  const ids = new Set<string>();
  const walk = (node: unknown, isId: boolean): void => {
    if (typeof node === "string") { if (isId) ids.add(node); }
    else if (Array.isArray(node)) for (const entry of node) walk(entry, isId || typeof entry === "string");
    else if (isItem(node) && text(node.kind) === undefined && !(text(node.type) && ("content" in node || "attrs" in node))) for (const [name, part] of Object.entries(node)) walk(part, ID_FIELD.test(name));
  };
  walk(input, false);
  return ids;
}

const REFERENCE_FIELDS = new Set(["kind", "id", "owner", "version", "version_uuid", "revision"]);
/** It only points at an object and says nothing of it. */
const isReference = (record: Item): boolean => Object.keys(record).every(field => REFERENCE_FIELDS.has(field));
/** What says which object is meant, and by what name: the words of whoever points at it. */
const POINTER_TEXT = /^(?:kind|owner|version|revision|type|status|state|role|key|title|name|label)$|(?:^|_)(?:ids?|uuid|kind|type|at|key)$/u;
/** A record that points at a kept piece, without any text it brings of it. Structure stays, so that saving it back changes nothing. */
const pointed = (value: unknown, name = ""): unknown => {
  if (typeof value === "string") return POINTER_TEXT.test(name) ? value : undefined;
  if (Array.isArray(value)) return value.map(entry => pointed(entry, name)).filter(entry => entry !== undefined);
  return isItem(value) ? Object.fromEntries(Object.entries(value).map(([field, part]) => [field, pointed(part, field)] as const).filter(([, part]) => part !== undefined)) : value;
};

/**
 * The objects one record of an answer is, or is said of. A record of an action about certain kinds has an id of its own, `id` or the kind's or
 * its item's (`goal_id`, `item_id`), or what the action says tells its items apart; what else it points at is another thing's. Any other
 * record is told by the `subject` it names, or by being a reference itself. A fixed version is the platform's, and has one name everywhere.
 */
function ofRecord(action: Metadata, record: Item): ActionSubject[] {
  const declared = action.result_items?.id, version = text(record.version_uuid);
  const ids = new Set([record.id, record.item_id, ...typeof declared === "string" ? [actionDotPathValue(record, declared)] : []].map(text));
  const own = action.subject_kinds.flatMap(kind => [...ids, text(record[`${kind}_id`])].flatMap(id => id ? [{ kind, id }] : []));
  const itself = asSubject(record), named = own.length ? undefined : asSubject(record.subject);
  return [...own, ...itself ? [itself] : [], ...named ? [named] : [], ...version ? [{ kind: ARTIFACT_SUBJECT_KIND, id: version }] : []];
}

/**
 * The answer without what it holds of the kept pieces: an entry of a list goes, wherever the list is, and so does one that only wraps such a
 * record; a record in a field of its own becomes null. Inside another object's record it stays what that object points at, by its name and
 * without its text (`pointed`), as does whatever only points at the piece. The very answer when it holds none, and what it holds is never
 * changed in place.
 */
function without(action: Metadata, value: unknown, keptOf: (record: Item, inherited: ReadonlySet<string>) => ReadonlySet<string>): unknown {
  const holds = (record: Item, kept: ReadonlySet<string>) => ofRecord(action, record).some(subject => kept.has(subjectKey(subject)));
  const identified = (record: Item) => ofRecord(action, record).length > 0 || text(record.id) !== undefined;
  const said = (part: unknown, kept: ReadonlySet<string>): part is Item => isItem(part) && holds(part, keptOf(part, kept));
  const walk = (node: unknown, inherited: ReadonlySet<string>, within: boolean): unknown => {
    if (Array.isArray(node)) {
      const left = node.flatMap(entry => {
        if (!isItem(entry)) return [walk(entry, inherited, within)];
        const kept = keptOf(entry, inherited);
        if (holds(entry, kept)) return within || isReference(entry) ? [pointed(entry)] : [];
        return !within && !identified(entry) && Object.values(entry).some(part => said(part, kept) && !isReference(part)) ? [] : [walk(entry, inherited, within)];
      });
      return left.length === node.length && left.every((entry, index) => entry === node[index]) ? node : left;
    }
    if (!isItem(node)) return node;
    const kept = keptOf(node, inherited), inside = within || identified(node), entries = Object.entries(node);
    const walked = entries.map(([, part]) => !said(part, kept) ? walk(part, kept, inside) : inside || isReference(part) ? pointed(part) : null);
    return walked.every((part, index) => part === entries[index]![1]) ? node : Object.fromEntries(entries.map(([key], index) => [key, walked[index]]));
  };
  return walk(value, keptOf({}, new Set()), false);
}

/**
 * The text of the piece an answer hands over, by the protocols that carry one, or undefined when it carries none: a header alone, a state, a
 * list. The owner's own reading of the whole piece answers in the owner's form, whose length says nothing of the text (0).
 */
function charsGiven(action: Metadata, operation: ActionDefinition["operation"], result: unknown): number | undefined {
  if (operation !== "query" || !isItem(result)) return undefined;
  // One character is how the platform asks for the heading alone; an owner that does not page hands over the whole text all the same.
  if (isSubjectReader(action)) { const given = text(result.content)?.length; return given === 1 ? undefined : given; }
  if (isFileContentSource(action)) return text(result.data)?.length;
  if (action.workflow_content) return action.workflow_content.role === "read" ? text(result.body)?.length : undefined;
  return action.output_type === undefined && !action.result_items ? 0 : undefined;
}

/**
 * What the dispatcher asks before a model is told anything (`ActionExecutionEffects.inputAuthority`), so that a piece kept from AI is kept
 * whichever action it is asked of. A question about it is refused before it runs, and so is a command given it among the things it acts on,
 * however many; whatever else answers comes without it (`without`). A reading that hands its text over goes on the piece's record. The person's own calls, and whatever
 * answers no model, are not asked.
 */
export function aiReadingAuthority(cards: Pick<KnowledgeCardStorePort, "get" | "excluded" | "addReceipt">, caller: ActionCallContext, definition: ActionDefinition, input: unknown,
  now: () => Date = () => new Date()): ActionInputAuthority | undefined {
  if (!answersModel(caller)) return undefined;
  const { action, operation } = definition, project = caller.project_id ?? null, named = project === null ? [] : namedByInput(action, input);
  // A platform service that reads on its way (project knowledge, search, a move) says itself what of it was given.
  const kept = (partition: string) => cards.excluded(partition);
  const acted = operation === "command" && project !== null && action.subject_kinds.length ? idsGiven(input) : undefined;
  const direct = !("current_action" in caller && caller.current_action);
  const recorded = (result: unknown) => {
    const chars = direct && named.length === 1 ? charsGiven(action, operation, result) : undefined, card = chars === undefined ? null : cards.get(project!, named[0]!);
    if (!card) return;
    const revision = isItem(result) ? text(result.revision) ?? actionResultSubject({ ...action, kind: "operation" }, input, result)?.revision : undefined;
    cards.addReceipt({ project_id: project!, at: now().toISOString(), subject: named[0]!, revision: revision ?? card.revision, via: "read", chars: chars!, actor_id: caller.actor_id,
      agent: caller.audit_actor_id ?? null, audience: caller.audience, call_id: caller.call_id ?? null, runtime_session_id: caller.runtime_session_id ?? null });
  };
  return {
    assertCurrent: () => {
      for (const subject of named) assertGivenToAi(cards.get(project!, subject));
      if (acted?.size && kept(project!).some(subject => action.subject_kinds.includes(subject.kind) && acted.has(subject.id))) assertGivenToAi({ excluded: true });
    },
    deliver: result => {
      recorded(result);
      if (result === null || typeof result !== "object") return result;
      const partitions = new Map<string, ReadonlySet<string>>();
      const keptIn = (partition: string): ReadonlySet<string> => {
        let keys = partitions.get(partition);
        if (!keys) partitions.set(partition, keys = new Set(kept(partition).map(subjectKey)));
        return keys;
      };
      const here = project === null ? undefined : keptIn(project);
      // A search across the person's projects says which one each hit is of.
      return without(action, result, (record, inherited) => { const partition = text(record.project_id); return partition ? keptIn(partition) : here ?? inherited; });
    },
  };
}
