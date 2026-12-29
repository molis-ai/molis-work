import { randomUUID } from "node:crypto";
import { ActionError, type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionSubject, type ActionView, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { MAINLINE_PROVIDER_ID, mainlineErrors, mainlineItemActions } from "@molis-ai/molis-work-contracts/services/mainline";
import { RELATION_WORDS_CHARS, RELATIONS_COMPARING, type RelationsCheckResult, type RelationSuggestRequest, SUGGESTED_KINDS } from "@molis-ai/molis-work-contracts/services/relations";
import { assertJsonMatches } from "@molis-ai/molis-work-plugin-sdk";
import { screenModelMaterial } from "@molis-ai/molis-work-service-agent-host";
import { keepRead, type MainlineItemPorts, type MatterText, readMatterTexts, type RelationPorts } from "@molis-ai/molis-work-service-mainline";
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
/** What the person refused the Assistant one by one, the reading for it is refused as well. */
const asItsClient = (client: ActionClient, refused: RelationCheckPorts["refusedAssistant"]): ActionClient => {
  const known = new Map<string, ActionView>(), keyOf = (provider: string | undefined, capability: string) => JSON.stringify([provider, capability]);
  return { discoverOne: (caller, reference) => client.discoverOne(caller, reference),
    discover: async caller => { const views = await client.discover(caller); for (const view of views) known.set(keyOf(view.provider.provider_id, view.capability_id), view); return views; },
    invoke: async (caller, reference, input) => {
      const view = known.get(keyOf(reference.provider_id, reference.capability_id)) ?? await client.discoverOne(caller, reference);
      if (view && refused(caller, view)) throw forbidden();
      return client.invoke(caller, reference, input);
    } };
};
/** Reading the matters themselves is one of the things that can be refused. */
const READS_MATTERS = { ...mainlineItemActions.read, provider: { provider_id: MAINLINE_PROVIDER_ID, title: "", kind: "system" } } as unknown as Omit<ActionView, "availability">;
const screened = (text: string): string => screenModelMaterial(text).text;

async function compare(home: string, generate: HostTextGeneration, matters: readonly MatterText[], keptFromAi: (subject: ActionSubject) => boolean, caller: ActionExecutionContext): Promise<RelationSuggestRequest[]> {
  const drafts = draftMaterials(), things = new Map<string, { item_id: string; subject: ActionSubject }>();
  const material = matters.map((matter, at) => ({ work_item: screened(matter.title ?? ""), things: matter.things.map(({ subject, title: name, content }, index) => {
    const thing = `${at + 1}.${index + 1}`, title = screened(name);
    things.set(thing, { item_id: matter.item_id, subject });
    return { thing, title, content: drafts.deliver(screened(content), title) };
  }) }));
  const prompt = preparePrompt(home, { ...RELATIONS_CHECK, data: fencedMaterials({ work_items: material }, `MATERIALS_${randomUUID().replaceAll("-", "")}`) });
  const reply = await generate(prompt.user, promptRequest(prompt, { structured: { name: "work_item_relations", schema: CHECK_SCHEMA as never }, maxOutputTokens: "model-window",
    ...(drafts.materials.length ? { text_materials: drafts.materials } : {}), ...(caller.signal ? { signal: caller.signal } : {}),
    async beforeDispatch() {
      await caller.beforeEffect(); requireSynchronous(caller.assert_authority_current?.());
      // The person may have put something away from AI since it was read (C-09).
      if ([...things.values()].some(({ subject }) => keptFromAi(subject))) throw mainlineErrors.relation_changed("Something that was read is kept from AI now", { key: "workbench.mainline.error.check-kept" });
    } }));
  // A withdrawn model or connection, or the person's stop, drops the answer (C-09).
  reply.validateResult();
  try { assertJsonMatches(CHECK_SCHEMA as never, reply.structured, (_kind, reason) => { throw new TypeError(reason); }); }
  catch { throw new ActionError("actions.output_invalid", "The model's answer cannot be used", { text_key: "workbench.mainline.error.check-unusable" }); }
  return (reply.structured as unknown as Answer).relations.flatMap(({ kind, words, a, b }): RelationSuggestRequest[] => {
    const [one, other] = [things.get(a.thing), things.get(b.thing)];
    return one && other && words.trim().length <= RELATION_WORDS_CHARS ? [{ kind, words, a: { ...one, quote: a.quote, mark: a.mark }, b: { ...other, quote: b.quote, mark: b.mark } }] : [];
  });
}

export function relationCheck({ home, items, relations, keptFromAi, refusedAssistant }: RelationCheckPorts, generation: () => HostTextGeneration | undefined = () => hostTextGeneration({ homeDirectory: home })) {
  return {
    availability: () => textModelAvailability(generation),
    async run(caller: ActionExecutionContext, client: ActionClient): Promise<RelationsCheckResult> {
      const generate = generation();
      if (!generate) throw textModelRequired();
      if (refusedAssistant(asAssistant(caller), READS_MATTERS)) throw forbidden();
      // Of n matters the i-th is told as i/(n+1): the last step is the model's.
      const kept = (subject: ActionSubject) => keptFromAi(caller.project_id!, subject);
      const matters = await readMatterTexts(asAssistant(caller), asItsClient(client, refusedAssistant), items, relations, kept, (item_id, at, of) => caller.on_progress?.({ stage: item_id, progress: (at + 1) / (of + 1) }));
      const readable = matters.filter(matter => matter.title !== undefined && matter.things.length), result = { checked: matters.filter(({ title }) => title !== undefined).length, unread: matters.flatMap(({ item_id, title, unread }) => unread ? [{ item_id, ...(title === undefined ? {} : { title }) }] : []) };
      if (readable.length < 2) return { ...result, compared: false, found: 0 };
      caller.on_progress?.({ stage: RELATIONS_COMPARING, progress: 1 });
      const found = await compare(home, generate, readable, kept, caller);
      requireSynchronous(caller.assert_authority_current?.());
      return { ...result, compared: true, found: await keepRead(caller, client, items, relations, readable, found) };
    },
  };
}
