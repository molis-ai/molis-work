import { randomUUID } from "node:crypto";
import { ActionError, type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionSubject, type ActionView, PERSONAL_SPACE_PROJECT_ID, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { MAINLINE_PROVIDER_ID, mainlineErrors, mainlineItemActions } from "@molis-ai/molis-work-contracts/services/mainline";
import { RELATION_WORDS_CHARS, RELATIONS_COMPARING, type RelationProject, type RelationsCheckResult, type RelationSuggestRequest, SUGGESTED_KINDS } from "@molis-ai/molis-work-contracts/services/relations";
import { assertJsonMatches, createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import { screenModelMaterial } from "@molis-ai/molis-work-service-agent-host";
import { assertStillJoined, type JoinedProjects, keepRead, type MainlineItemPorts, matterReader, type MatterText, type RelationPorts } from "@molis-ai/molis-work-service-mainline";
import { hostTextGeneration, textModelAvailability, textModelRequired, type HostTextGeneration } from "@molis-ai/molis-work-service-models";
import { preparePrompt, promptRequest } from "./agent-definitions/instructions.js";
import { RELATIONS_CHECK } from "./agent-definitions/system-prompts.js";
import { draftMaterials } from "./model-draft.js";

/**
 * 「检查事项关联」 (122-3 ⑥): only when the person asks, what is in their open matters is read one matter after the other and the default text model
 * is asked once how they bear on each other. Nothing it says is taken on its word: a relation is kept only when both sentences stand in the things
 * it names, and it stands only as long as they do.
 *
 * The person asks, and a model is given what is read: so it is read as the Assistant would read it, not as the person may open it. What no model may
 * be given (C-03), what the person keeps from AI and what they have not let the project's AI read stay out, and the reading is kept with the others.
 *
 * In the personal space the open projects joined to it are read as well, each by its own rules, and only to hold a matter against one that is not of
 * the same project. Whatever is taken out of the personal space while it goes on is not sent, not kept and not told (C-09, S-mainline-own-line).
 */
const text = { type: "string" } as const, side = { type: "object", additionalProperties: false, required: ["thing", "quote", "mark"], properties: {
  thing: { ...text, description: "A ref from the material" }, quote: { ...text, description: "One sentence of that thing, copied word for word" }, mark: { ...text, description: "The few words inside quote that matter, copied word for word" } } } as const;
const CHECK_SCHEMA = { type: "object", additionalProperties: false, required: ["relations"], properties: { relations: { type: "array", items: {
  type: "object", additionalProperties: false, required: ["kind", "words", "a", "b"], properties: { kind: { ...text, enum: SUGGESTED_KINDS }, words: text, a: side, b: side } } } } } as const;
interface Side { thing: string; quote: string; mark: string }
interface Answer { relations: { kind: RelationSuggestRequest["kind"]; words: string; a: Side; b: Side }[] }

export interface RelationCheckPorts { readonly home: string; readonly items: MainlineItemPorts; readonly relations: RelationPorts; keptFromAi(projectId: string, subject: ActionSubject): boolean;
  /** Whether the person refused their Assistant this action there. */
  refusedAssistant(caller: ActionCallContext, view: Omit<ActionView, "availability">): boolean }

/** The same call as the Assistant's own: never more than the person's. Each reading stands for itself, so that it is kept as one of AI's. */
const asAssistant = ({ user_action: _press, current_action: _check, ...caller }: ActionExecutionContext) => ({ ...caller, audience: "agent", principal: { kind: "assistant" }, for_model: true }) as ActionExecutionContext;
const forbidden = () => new ActionError("actions.forbidden", "The person does not let their Assistant read this", { text_key: "common.error.forbidden" });
/** What the person refused the Assistant one by one, the reading for it is refused as well. `used`: whether what was read with is refused by now. */
const asItsClient = (client: ActionClient, refused: RelationCheckPorts["refusedAssistant"], used: Map<string, () => boolean>): ActionClient => {
  const known = new Map<string, ActionView>(), keyOf = (provider: string | undefined, capability: string) => JSON.stringify([provider, capability]);
  return { discoverOne: (caller, reference) => client.discoverOne(caller, reference),
    discover: async caller => { const views = await client.discover(caller); for (const view of views) known.set(keyOf(view.provider.provider_id, view.capability_id), view); return views; },
    invoke: async (caller, reference, input) => {
      const view = known.get(keyOf(reference.provider_id, reference.capability_id)) ?? await client.discoverOne(caller, reference);
      if (view && refused(caller, view)) throw forbidden();
      if (view) used.set(JSON.stringify([caller.project_id, reference.provider_id, reference.capability_id]), () => refused(caller, view));
      return client.invoke(caller, reference, input);
    } };
};
/** How long another project has for one matter, or to say which it has. */
const ANSWERS_WITHIN_MS = 30_000;
async function answering<T>(caller: ActionExecutionContext, read: () => Promise<T>): Promise<T> {
  const lifetime = createExecutionLifetime({ signal: AbortSignal.any([AbortSignal.timeout(ANSWERS_WITHIN_MS), ...(caller.signal ? [caller.signal] : [])]) });
  try { return await lifetime.wait(read()); } finally { lifetime.dispose(); }
}
/** Reading the matters themselves is one of the things that can be refused. */
const READS_MATTERS = { ...mainlineItemActions.read, provider: { provider_id: MAINLINE_PROVIDER_ID, title: "", kind: "system" } } as unknown as Omit<ActionView, "availability">;
const screened = (text: string): string => screenModelMaterial(text).text;

async function compare(home: string, generate: HostTextGeneration, matters: readonly MatterText[], keptFromAi: (project: RelationProject | undefined, subject: ActionSubject) => boolean, allowed: () => Promise<void>, caller: ActionExecutionContext): Promise<RelationSuggestRequest[]> {
  const drafts = draftMaterials(), things = new Map<string, { item_id: string; subject: ActionSubject; project: RelationProject | undefined }>();
  const material = matters.map((matter, at) => ({ ...(matter.project ? { project: screened(matter.project.title) } : {}), work_item: screened(matter.title ?? ""), things: matter.things.map(({ subject, title: name, content }, index) => {
    const thing = `${at + 1}.${index + 1}`, title = screened(name);
    things.set(thing, { item_id: matter.item_id, subject, project: matter.project });
    return { thing, title, content: drafts.deliver(screened(content), title) };
  }) }));
  const prompt = preparePrompt(home, { ...RELATIONS_CHECK, data: fencedMaterials({ work_items: material }, `MATERIALS_${randomUUID().replaceAll("-", "")}`) });
  const reply = await generate(prompt.user, promptRequest(prompt, { structured: { name: "work_item_relations", schema: CHECK_SCHEMA as never }, maxOutputTokens: "model-window",
    ...(drafts.materials.length ? { text_materials: drafts.materials } : {}), ...(caller.signal ? { signal: caller.signal } : {}),
    async beforeDispatch() {
      await caller.beforeEffect();
      // The person may have taken a project out, or put something away from AI, since it was read (C-09): asked last, right before it is sent.
      await allowed();
      caller.signal?.throwIfAborted(); requireSynchronous(caller.assert_authority_current?.());
      if (matters.some(({ project, source }) => source && keptFromAi(project, source)) || [...things.values()].some(({ project, subject }) => keptFromAi(project, subject))) {
        throw mainlineErrors.relation_changed("Something that was read is kept from AI now", { key: "workbench.mainline.error.check-kept" });
      }
    } }));
  // A withdrawn model or connection, or the person's stop, drops the answer (C-09).
  reply.validateResult();
  try { assertJsonMatches(CHECK_SCHEMA as never, reply.structured, (_kind, reason) => { throw new TypeError(reason); }); }
  catch { throw new ActionError("actions.output_invalid", "The model's answer cannot be used", { text_key: "workbench.mainline.error.check-unusable" }); }
  return (reply.structured as unknown as Answer).relations.flatMap(({ kind, words, a, b }): RelationSuggestRequest[] => {
    const [one, other] = [things.get(a.thing), things.get(b.thing)];
    return one && other && words.trim().length <= RELATION_WORDS_CHARS ? [{ kind, words, a: { item_id: one.item_id, subject: one.subject, quote: a.quote, mark: a.mark }, b: { item_id: other.item_id, subject: other.subject, quote: b.quote, mark: b.mark } }] : [];
  });
}

export function relationCheck({ home, items, relations, keptFromAi, refusedAssistant }: RelationCheckPorts, generation: () => HostTextGeneration | undefined = () => hostTextGeneration({ homeDirectory: home })) {
  return {
    availability: () => textModelAvailability(generation),
    async run(caller: ActionExecutionContext, client: ActionClient): Promise<RelationsCheckResult> {
      const generate = generation();
      if (!generate) throw textModelRequired();
      const kept = (project: RelationProject | undefined, subject: ActionSubject) => keptFromAi(project?.project_id ?? caller.project_id!, subject), withholds = (reader: ActionExecutionContext) => refusedAssistant(reader, READS_MATTERS);
      const used = new Map<string, () => boolean>(), own = { project: undefined, caller: asAssistant(caller), client: asItsClient(client, refusedAssistant, used) };
      if (withholds(own.caller)) throw forbidden();
      const read = async (joined?: JoinedProjects): Promise<RelationsCheckResult> => {
        const refused = [...joined?.refused ?? []], left = (project: RelationProject) => { caller.signal?.throwIfAborted(); refused.push(project); };
        const theirs = (joined?.open ?? []).map(one => ({ project: one.project, caller: asAssistant(one.caller), client: asItsClient(one.client, refusedAssistant, used) })), let_in = theirs.filter(one => !withholds(one.caller));
        const withheld = [...joined?.withheld ?? [], ...theirs.flatMap(one => let_in.includes(one) ? [] : [one.project])], places = [own, ...let_in];
        // One that does not answer, or closes meanwhile, is said to be so and takes nothing else with it.
        const readers = (await Promise.all(places.map(async place => {
          const { project } = place, open = () => matterReader(place.caller, place.client, items, relations, subject => kept(project, subject), project);
          if (!project) return [{ place, reader: await open() }];
          try { return [{ place, reader: await answering(place.caller, open) }]; } catch { left(project); return []; }
        }))).flat();
        // Of n matters the i-th is told as i/(n+1): the last step is the model's.
        const of = readers.reduce((sum, { reader }) => sum + reader.item_ids.length, 0), all: MatterText[] = [];
        let at = 0;
        for (const { place, reader } of readers) for (const item_id of reader.item_ids) {
          const { project } = place;
          at += 1;
          if (project && refused.includes(project)) continue;
          caller.on_progress?.({ stage: item_id, progress: at / (of + 1) });
          try { const text = project ? await answering(place.caller, () => reader.read(item_id)) : await reader.read(item_id); if (text) all.push(text); } catch (error) { if (!project) throw error; left(project); }
        }
        const matters = all.filter(({ project }) => !project || !refused.includes(project)), readable = matters.filter(matter => matter.title !== undefined && matter.things.length), sides = new Set(readable.map(({ project }) => project?.project_id));
        const projects = let_in.flatMap(({ project }) => refused.includes(project) ? [] : [project]);
        const result = { checked: matters.filter(({ title }) => title !== undefined).length, unread: matters.flatMap(({ item_id, title, project, unread }) => unread ? [{ item_id, ...(title === undefined ? {} : { title }), ...(project ? { project } : {}) }] : []),
          ...(projects.length ? { projects } : {}), ...(joined?.asleep.length ? { asleep: [...joined.asleep] } : {}), ...(refused.length ? { refused } : {}), ...(withheld.length ? { withheld } : {}) };
        // Also what the person refused their Assistant since: asked before it is sent, and again before anything is kept.
        const allowed = () => { if (places.some(place => withholds(place.caller)) || [...used.values()].some(refused => refused())) throw forbidden(); };
        // Two of one other project are for a check there.
        if (sides.size < 2 && readable.filter(({ project }) => !project).length < 2) {
          if (joined) await keepRead(caller, client, items, relations, readable, [], joined, allowed);
          return { ...result, compared: false, found: 0 };
        }
        caller.on_progress?.({ stage: RELATIONS_COMPARING, progress: 1 });
        const found = await compare(home, generate, readable, kept, async () => { if (joined) await assertStillJoined(joined); allowed(); }, caller);
        requireSynchronous(caller.assert_authority_current?.());
        return { ...result, compared: true, found: await keepRead(caller, client, items, relations, readable, found, joined, allowed) };
      };
      return relations.joined && caller.project_id === PERSONAL_SPACE_PROJECT_ID ? relations.joined(caller, { model: true }, read) : read();
    },
  };
}
