import { type ActionCallContext, ActionError, type ActionClient, type ActionExecutionContext, answersModel, pluginBehind } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectLocalPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import { mainlineErrors } from "@molis-ai/molis-work-contracts/services/mainline";
import type { Relation, RelationDecideRequest, RelationDecideResult, RelationMatter, RelationPart, RelationProject, RelationReasonCode, RelationsMissing } from "@molis-ai/molis-work-contracts/services/relations";
import { calledDone, type MainlineItemPorts, withMainlineStore } from "./items.js";
import { untilCancelled } from "./sources.js";
import { writeLink } from "./links.js";
import { type JoinedProjects, type MatterProject, type Matters, mattersOf, type Names, namesFor, type RelationPorts } from "./matter-text.js";
import { pairOf } from "./relations.js";
import type { SaidPart, Suggestion } from "./suggestions.js";

// Matters of different projects that bear on each other, in the personal space (122-3 ⑥, specs/work-mainline/contract-design.md §14). An assistant
// finds them when the person presses for it (`relation-check.ts` in the Host); here they are told, and put away. They are kept in the personal space
// only, and nothing is written in a project. To tell one, the two things it names are read again as the person, for the person: no model is given them.

/** One project as this needs it: what its matters are, and what stands in them. */
interface Place { readonly project?: RelationProject; readonly matters: Matters; readonly names: Names; open(item: string): boolean; /** Until when it is waited for. */ readonly answers?: AbortSignal; /** It closed meanwhile, or did not answer. */ broke?: true }
/** How long another project has to answer for what is told of it. The page reads one at a time: whatever else it asks waits as long. */
const ANSWERS_WITHIN_MS = 15_000;
/** What goes wrong in another project leaves out what is of it, and nothing else. */
async function readIn<T>(own: ActionExecutionContext, place: Place, read: () => Promise<T>): Promise<T | undefined> {
  if (!place.project) return read();
  try { return await untilCancelled(place.answers, read); }
  catch { own.signal?.throwIfAborted(); place.broke = true; return undefined; }
}
type PlaceOf = (part: SaidPart) => Place | undefined;

/** What is found from how the person works. */
export const BY_HABIT: ReadonlySet<RelationReasonCode> = new Set(["opened_together", "goes_along"]);
export const relationChanged = () => mainlineErrors.relation_changed("The relation no longer stands as it was shown", { key: "workbench.mainline.error.relation-changed" });
/** Whether the caller is told what is for the person alone, never for a model: what was found with another project, and what they open together. */
export const toldTo = (caller: ActionCallContext): boolean => isDirectLocalPerson(caller) && !answersModel(caller) && !pluginBehind(caller);
/** Whoever is not told of one does nothing to it by its id, and is not told that there is one either. */
export const assertTold = (caller: ActionExecutionContext, ports: MainlineItemPorts, relation_id: string): void => {
  if (toldTo(caller)) return;
  const { across, links } = mattersOf(caller, ports);
  if (across.some(one => one.relation_id === relation_id) || links.some(link => link.relation_id === relation_id && (BY_HABIT.has(link.relation.code) || link.relation.projects))) throw relationChanged();
};
export const projectsOf = ({ parts }: Pick<Suggestion, "parts">): string[] => parts.flatMap(({ project }) => project === undefined ? [] : [project]);

async function placeOf({ caller, client, project }: Omit<MatterProject, "project"> & { readonly project?: RelationProject }, ports: MainlineItemPorts, about: readonly Suggestion[], matters = mattersOf(caller, ports), answers?: AbortSignal): Promise<Place> {
  const its = new Set(about.flatMap(({ a, b, parts }) => parts.flatMap((part, at) => part.project === project?.project_id ? [at ? b : a] : [])));
  const { done } = await calledDone(caller, client, ports, [...its].flatMap(id => matters.open.has(id) ? matters.items.get(id) ?? [] : []));
  return { ...(project ? { project } : {}), ...(answers ? { answers } : {}), matters, names: namesFor(caller, client, matters), open: id => matters.open.has(id) && !done.has(id) };
}

/** The projects these are about, and the caller's own. One that does not answer is not there: nothing is said of what it has. */
export async function placesFor(own: Omit<MatterProject, "project"> & { readonly matters: Matters }, joined: JoinedProjects, ports: MainlineItemPorts, about: readonly Suggestion[]): Promise<PlaceOf> {
  const [mine, ...theirs] = await Promise.all([placeOf(own, ports, about, own.matters), ...joined.open.map(async project => {
    const answers = AbortSignal.any([AbortSignal.timeout(ANSWERS_WITHIN_MS), ...(project.caller.signal ? [project.caller.signal] : [])]);
    try { return await untilCancelled(answers, () => placeOf(project, ports, about, undefined, answers)); } catch { own.caller.signal?.throwIfAborted(); return undefined; }
  })]);
  const places = new Map(theirs.flatMap(place => place ? [[place.project!.project_id, place] as const] : []));
  return ({ project }) => project === undefined ? mine : places.get(project);
}

/** The two sentences as they stand now, `gone` where one of them is over, undefined where that cannot be seen. */
export async function quotesAcross(caller: ActionExecutionContext, { a, b, parts }: Suggestion, at: PlaceOf): Promise<readonly [string, string] | "gone" | undefined> {
  const [one, other] = await Promise.all(parts.map(async (part, side) => {
    const place = at(part), names = place?.names;
    if (!names) return undefined;
    const said = names.holds(side ? b : a, part.subject) ? await readIn(caller, place, () => names.saying(part)) : undefined;
    return said?.quote ?? (names.over(part) || !names.holds(side ? b : a, part.subject) ? "" : undefined);
  }));
  return one === "" || other === "" ? "gone" : one !== undefined && other !== undefined ? [one, other] : undefined;
}

async function tell(caller: ActionExecutionContext, one: Suggestion, at: PlaceOf): Promise<Relation | undefined> {
  const [a, b] = await Promise.all(one.parts.map(async (part, side): Promise<{ matter: RelationMatter; part: RelationPart } | undefined> => {
    const place = at(part), item_id = side ? one.b : one.a;
    if (!place?.open(item_id) || !place.names.holds(item_id, part.subject)) return undefined;
    const [title, said] = await readIn(caller, place, () => Promise.all([place.names.matter(item_id), place.names.saying(part)])) ?? [];
    return title === undefined || !said ? undefined : { matter: { item_id, title, ...(place.project ? { project: place.project } : {}) },
      part: { item_id, subject: { ...part.subject, title: said.thing.title }, quote: said.quote, mark: said.mark, ...(said.thing.open ? { open: { surface: said.thing.open.surface, id: said.thing.open.id } } : {}) } };
  }));
  return a && b ? { relation_id: one.relation_id, kind: one.kind, a: a.matter, b: b.matter, reason: { code: "read", words: one.words }, read: { at: one.found_at, parts: [a.part, b.part] }, evidence: [], found_by: "assistant", state: "open" } : undefined;
}

/** Those of them that stand now, one of a pair. `matters`: the personal space's own. `failed`: something could not be read just now. */
export async function findAcross(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, relations: Pick<RelationPorts, "joined">, matters: Matters, wanted: (one: Suggestion) => boolean = () => true): Promise<{ relations: Relation[]; missing: RelationsMissing[]; failed: boolean }> {
  const settled = new Set(matters.links.map(link => link.relation_id)), kept = matters.across.filter(one => !settled.has(one.relation_id) && wanted(one)), none = { relations: [], missing: [], failed: false };
  if (!kept.length || !relations.joined || !toldTo(caller)) return none;
  return relations.joined(caller, { only: new Set(kept.flatMap(projectsOf)) }, async joined => {
    const at = await placesFor({ caller, client, matters }, joined, ports, kept), pairs = new Map<string, Relation>();
    for (const relation of await Promise.all(kept.map(one => tell(caller, one, at)))) if (relation && !pairs.has(pairOf({ a: relation.a.item_id, b: relation.b.item_id }))) pairs.set(pairOf({ a: relation.a.item_id, b: relation.b.item_id }), relation);
    // Asked again after the reading: of a project the person took out meanwhile nothing is told (C-09).
    const { joined: still } = await joined.still(), stands = ({ project }: RelationMatter) => !project || still.has(project.project_id), asleep = joined.asleep.filter(({ project_id }) => still.has(project_id));
    return { relations: [...pairs.values()].filter(({ a, b }) => stands(a) && stands(b)), missing: asleep.length ? [{ code: "asleep" as const, projects: asleep }] : [],
      failed: kept.some(one => projectsOf(one).every(project => still.has(project) && !asleep.some(({ project_id }) => project_id === project)) && one.parts.some(part => { const place = at(part); return !place || place.broke || place.names.failed(); })) };
  });
}

/** The person has seen it: that is all that can be said of it here. Which goes first is said within one project; what is done about it is done there. */
export async function dismissAcross(caller: ActionExecutionContext, client: ActionClient, ports: MainlineItemPorts, relations: Pick<RelationPorts, "joined">, matters: Matters, { relation_id, choice }: RelationDecideRequest): Promise<RelationDecideResult> {
  // Whoever is not told of it is not told that there is one either.
  if (!toldTo(caller)) throw relationChanged();
  if (choice !== "dismiss") throw new ActionError("actions.input_invalid", "Which work item goes first is settled between two of the same project", { text_key: "common.error.invalid" });
  const { relations: [one], missing, failed } = await findAcross(caller, client, ports, relations, matters, said => said.relation_id === relation_id);
  if (!one && (failed || missing.length)) throw mainlineErrors.source_unavailable("What the relation is about cannot be read now", { key: "workbench.mainline.error.relation-unread" });
  if (!one) throw relationChanged();
  await caller.beforeEffect();
  withMainlineStore(ports, caller, store => writeLink(store.scope, relation_id, { kind: one.kind, code: "read", a: one.a.item_id, b: one.b.item_id, evidence: [], projects: [one.a, one.b].flatMap(({ project }) => project?.project_id ?? []) }, null, ports.now?.() ?? new Date().toISOString(), () => store.moved(), { across: true }));
  return { relation_id, state: "dismissed" };
}
