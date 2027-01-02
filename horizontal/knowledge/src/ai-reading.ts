import {
  ActionError, actionDotPathValue, actionInputSubject, actionResultSubject, answersModel, isFileContentSource, isSubjectReader,
  type ActionCallContext, type ActionDefinition, type ActionInputAuthority, type ActionSubject,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord as isItem } from "@molis-ai/molis-work-contracts/platform/json";
import { ARTIFACT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { KnowledgeCardStorePort } from "@molis-ai/molis-work-contracts/services/knowledge";
import { knowledgeErrors, uniqueSubjects } from "./context.js";

type Metadata = ActionDefinition["action"];
type Item = Readonly<Record<string, unknown>>;
type Kept = readonly ActionSubject[];
export type SameContentResolver = (projectId: string) => ((subject: ActionSubject) => (other: ActionSubject) => boolean) | undefined;
/** Whether a fixed version tells of something the caller goes without (`reads_without`), by what its producer's own reading of it says. */
export type GoesWithout = (caller: Pick<ActionCallContext, "reads_without">, projectId: string, versionUuid: string) => boolean;

interface KeptSet {
  readonly pieces: Kept;
  matches(candidate: ActionSubject): boolean;
  matchesId(kind: string, id: string | undefined): boolean;
  matchesVersion(versionUuid: string | undefined): boolean;
  refuse(): never;
}

const refuseExcluded = (): never => { throw excludedFromAi(); };
const EMPTY_KEPT: KeptSet = { pieces: [], matches: () => false, matchesId: () => false, matchesVersion: () => false, refuse: refuseExcluded };

function keptSetOf(pieces: Kept, resolveSameContent?: () => ((subject: ActionSubject) => (other: ActionSubject) => boolean) | undefined, goneWithout?: (versionUuid: string) => boolean): KeptSet {
  if (!pieces.length && !goneWithout) return EMPTY_KEPT;
  const asked = new Map<string, boolean>(), gone = (id: string) => {
    if (goneWithout && !asked.has(id)) asked.set(id, goneWithout(id));
    return asked.get(id) === true;
  };
  let sameMatchers: Array<(other: ActionSubject) => boolean> | undefined;
  const sameOf = () => {
    if (!sameMatchers) {
      const same = resolveSameContent?.();
      sameMatchers = same ? pieces.map(piece => same(piece)) : [];
    }
    return sameMatchers;
  };
  const matches = (candidate: ActionSubject): boolean =>
    isKept(pieces, candidate) || sameOf().some(same => same(candidate)) || candidate.kind === ARTIFACT_SUBJECT_KIND && gone(candidate.id);
  return {
    pieces,
    matches,
    matchesId: (kind, id) => id !== undefined && matches({ kind, id }),
    matchesVersion: versionUuid => versionUuid !== undefined && (pieces.some(piece => piece.kind === ARTIFACT_SUBJECT_KIND && piece.id === versionUuid) || gone(versionUuid)),
    refuse: () => {
      if (pieces.length && ![...asked.values()].includes(true)) refuseExcluded();
      throw new ActionError("actions.forbidden", "The caller goes without what this version tells of", { text_key: "common.error.forbidden" });
    },
  };
}

export const excludedFromAi = () => knowledgeErrors.excluded("Knowledge source excluded from AI access", { key: "workbench.knowledge.error.excluded" });

/** The one refusal of a piece the person keeps from AI (`knowledge.card.exclude`), whichever way it is read. */
export function assertGivenToAi(card: { readonly excluded: boolean } | null): void {
  if (card?.excluded) refuseExcluded();
}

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

/** An id that goes on after a kept piece's own names a part of it: one day of a repeating entry, one place in a file. */
export const isOrPart = (id: string, whole: string): boolean => id.startsWith(whole) && (id.length === whole.length || "@#:/".includes(id[whole.length]!));
/** Whether an object is one of the kept pieces, or part of one. */
export const isKept = (pieces: readonly ActionSubject[], { kind, id }: ActionSubject): boolean => pieces.some(piece => piece.kind === kind && isOrPart(id, piece.id));
/** The fields an id of this kind goes by: the kind's own name, and what is left of it without its owner's words (`cognia_material` is `material_id` too). */
const idFields = (kind: string): string[] => kind.split("_").map((_, from, words) => `${words.slice(from).join("_")}_id`);

/** Every value a command is given that can name what it acts on. A reference (its `kind` and `id`) and rich text only mention things. */
function namesGiven(input: unknown): readonly string[] {
  const names: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === "string") { if (node) names.push(node); }
    else if (Array.isArray(node)) for (const entry of node) walk(entry);
    else if (isItem(node) && !asSubject(node) && !(text(node.type) && ("content" in node || "attrs" in node))) for (const part of Object.values(node)) walk(part);
  };
  walk(input);
  return names;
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

/** What a record calls itself: its `id`, or what the action says tells its items apart. */
function ownIds({ result_items }: Metadata, record: Item): string[] {
  const declared = typeof result_items?.id === "string" ? text(actionDotPathValue(record, result_items.id)) : undefined, id = text(record.id);
  return [...id === undefined ? [] : [id], ...declared === undefined ? [] : [declared]];
}
/** Whether a record is one of the things the action is about, whichever: it says which. */
const ofAction = (action: Metadata, record: Item): boolean => action.subject_kinds.length > 0 && ownIds(action, record).length > 0
  || action.subject_kinds.some(kind => idFields(kind).some(field => text(record[field])));
/**
 * Whether one record of an answer is this kept piece, or is said of it. It is by its own id where the action is about that kind, by being a
 * reference to it or, where it says no id of the action's, by the `subject` it names, and by a field called after the kind (`goal_id`): there the
 * action has to be about that kind, or the record has no `id` of its own, for then it is what is told of the piece. What else a record points at
 * is another thing's. A fixed version is the platform's, and has one name everywhere.
 */
function holdsKept(action: Metadata, record: Item, kept: KeptSet): boolean {
  if (kept === EMPTY_KEPT) return false;
  const own = ownIds(action, record);
  if (own.length && action.subject_kinds.some(kind => own.some(id => kept.matches({ kind, id })))) return true;
  if (action.subject_kinds.some(kind => idFields(kind).some(field => kept.matchesId(kind, text(record[field]))))) return true;
  if (text(record.id) === undefined && kept.pieces.some(piece => idFields(piece.kind).some(field => {
    const id = text(record[field]);
    return id !== undefined && isOrPart(id, piece.id);
  }))) return true;
  const self = asSubject(record);
  if (self && kept.matches(self)) return true;
  if (!ofAction(action, record)) {
    const subject = asSubject(record.subject);
    if (subject && kept.matches(subject)) return true;
  }
  return kept.matchesVersion(text(record.version_uuid));
}
/** A record that is some object's, whichever: what is inside it is told by that object. */
const identified = (action: Metadata, record: Item): boolean => ownIds(action, record).length > 0 || ofAction(action, record)
  || asSubject(record) !== undefined || asSubject(record.subject) !== undefined || text(record.version_uuid) !== undefined;

/**
 * The answer without what it holds of the kept pieces: an entry of a list goes, wherever the list is, and so does one that only wraps such a
 * record; a record in a field of its own becomes null. Inside another object's record it stays what that object points at, by its name and
 * without its text (`pointed`), as does whatever only points at the piece. The very answer when it holds none, and what it holds is never
 * changed in place. An answer that is the piece itself is refused.
 */
function without(action: Metadata, value: unknown, keptOf: (record: Item, inherited: KeptSet) => KeptSet): unknown {
  const holds = (record: Item, kept: KeptSet) => holdsKept(action, record, kept);
  const said = (part: unknown, kept: KeptSet): part is Item => isItem(part) && holds(part, keptOf(part, kept));
  const walk = (node: unknown, inherited: KeptSet, within: boolean): unknown => {
    if (Array.isArray(node)) {
      const left = node.flatMap(entry => {
        if (!isItem(entry)) return [walk(entry, inherited, within)];
        const kept = keptOf(entry, inherited);
        if (holds(entry, kept)) return within || isReference(entry) ? [pointed(entry)] : [];
        return !within && !identified(action, entry) && Object.values(entry).some(part => said(part, kept) && !isReference(part)) ? [] : [walk(entry, inherited, within)];
      });
      return left.length === node.length && left.every((entry, index) => entry === node[index]) ? node : left;
    }
    if (!isItem(node)) return node;
    const kept = keptOf(node, inherited), inside = within || identified(action, node), entries = Object.entries(node);
    const walked = entries.map(([, part]) => !said(part, kept) ? walk(part, kept, inside) : inside || isReference(part) ? pointed(part) : null);
    return walked.every((part, index) => part === entries[index]![1]) ? node : Object.fromEntries(entries.map(([key], index) => [key, walked[index]]));
  };
  const kept = keptOf(isItem(value) ? value : {}, EMPTY_KEPT);
  if (isItem(value) && !isReference(value) && holds(value, kept)) kept.refuse();
  return walk(value, keptOf({}, EMPTY_KEPT), false);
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
 * answers no model, are not asked. A fixed version that tells of what this caller goes without is kept from it the same way (`goesWithout`): the
 * library holds what every plugin made, and says of none of it by what it is read.
 */
export function aiReadingAuthority(cards: Pick<KnowledgeCardStorePort, "get" | "excluded" | "addReceipt">, caller: ActionCallContext, definition: ActionDefinition, input: unknown,
  now: () => Date = () => new Date(), sameContent?: SameContentResolver, goesWithout?: GoesWithout): ActionInputAuthority | undefined {
  if (!answersModel(caller)) return undefined;
  const { action, operation } = definition, project = caller.project_id ?? null, named = project === null ? [] : namedByInput(action, input);
  // A platform service that reads on its way (project knowledge, search, a move) says itself what of it was given.
  const kept = (partition: string) => {
    const pieces = cards.excluded(partition);
    return keptSetOf(pieces, pieces.length && sameContent ? () => sameContent(partition) : undefined,
      goesWithout && caller.reads_without?.length ? version => goesWithout(caller, partition, version) : undefined);
  };
  // A question that a model answers takes in what it names, as a command does: there is no leaving it out afterwards.
  const acted = (operation === "command" || action.execution?.cost === "metered") && project !== null && action.subject_kinds.length ? namesGiven(input) : [];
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
      if (!(named.length + acted.length)) return;
      const current = kept(project!);
      if (current === EMPTY_KEPT) return;
      if (named.some(subject => current.matches(subject))
        || action.subject_kinds.some(kind => acted.some(name => current.matches({ kind, id: name })))) current.refuse();
    },
    kept: subjects => {
      if (project === null || !subjects.length) return [];
      const current = kept(project);
      return subjects.filter(subject => current.matches(subject));
    },
    deliver: result => {
      recorded(result);
      if (result === null || typeof result !== "object") return result;
      const partitions = new Map<string, KeptSet>();
      const keptIn = (partition: string): KeptSet => {
        let current = partitions.get(partition);
        if (!current) partitions.set(partition, current = kept(partition));
        return current;
      };
      const here = project === null ? undefined : keptIn(project);
      // A search across the person's projects says which one each hit is of.
      return without(action, result, (record, inherited) => { const partition = text(record.project_id); return partition ? keptIn(partition) : here ?? inherited; });
    },
  };
}
