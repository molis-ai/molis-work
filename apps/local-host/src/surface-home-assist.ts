import { randomUUID } from "node:crypto";
import { ActionError, actionReachesNetwork, bindActionClient, type ActionCallContext, type ActionClient, type ActionReference, type ActionSubject, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterials, type OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { HomeBlockWidth } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { HomeActionCard, HomeArrangement, HomeArrangeAsk, HomeDrawAsk, HomeDrawing } from "@molis-ai/molis-work-design-system";
import { readText } from "@molis-ai/molis-work-host-base";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { actionCardView, assertJsonMatches, draftActionCard, isRecord, resolveActionSubject, sha256CanonicalJson } from "@molis-ai/molis-work-plugin-sdk";
import { renderInteractionOperation } from "@molis-ai/molis-work-plugin-sdk/ui";
import { canBeProposed } from "@molis-ai/molis-work-service-surfaces";
import { hostTextGeneration, textModelRequired, type HostTextGeneration } from "@molis-ai/molis-work-service-models";
import { resolveActionLibraryWords } from "./action-words.js";
import { preparePrompt, promptRequest } from "./agent-definitions/instructions.js";
import { HOME_ARRANGE, HOME_DRAW } from "./agent-definitions/system-prompts.js";
import { assistantCardView } from "./assistant/assistant-view-html.js";
import { draftMaterials } from "./model-draft.js";

/**
 * What a model does for the home, only when the person asks (decision 132): it picks an arrangement from the places the page lists, or draws
 * one block. Both answers go back to the page as a proposal or a new piece; nothing is saved here, and opening the home calls nothing.
 */
interface AssistCall { signal: AbortSignal; beforeDispatch(): void | Promise<void> }

const text = { type: "string" } as const;
/** Widths as the model reads and writes them: a word is never taken for a number or the other way round. */
const WIDTH_WORDS = { third: 2, half: 3, "two-thirds": 4, full: 6 } as const satisfies Record<string, HomeBlockWidth>;
type WidthWord = keyof typeof WIDTH_WORDS;
const widthWord = (width: number) => (Object.keys(WIDTH_WORDS) as WidthWord[]).find(word => WIDTH_WORDS[word] === width) ?? "full";
const ARRANGE_SCHEMA = { type: "object", additionalProperties: false, required: ["blocks", "in_order", "away", "why"], properties: {
  blocks: { type: "array", items: { type: "object", additionalProperties: false, required: ["ref"], properties: {
    ref: { ...text, description: "A ref from places" }, width: { ...text, enum: Object.keys(WIDTH_WORDS) }, look: text, count: { type: "integer", minimum: 1 } } } },
  in_order: { type: "boolean" }, away: { type: "array", items: text, description: "Refs from places" }, why: text } } as const;
const DRAW_SCHEMA = { type: "object", additionalProperties: false, required: ["name", "html", "css", "js"], properties: {
  name: { ...text, description: "What the piece is called, in a few words" }, html: { ...text, description: "The inside of the body only, never a whole document" }, css: { ...text, description: "Plain CSS, or empty" }, js: { ...text, description: "Plain JavaScript, or empty" } } } as const;

/**
 * What an action takes, in short: names, types and choices. An optional field ends in `?`. The whole schema is many times as long and says
 * nothing more a caller needs here; what a piece really sends is checked against the schema itself before the person is asked (`draftHomeAction`).
 */
export function inputShape(schema: unknown): unknown {
  if (!isRecord(schema)) return "any";
  if (Array.isArray(schema.enum)) return schema.enum;
  if (schema.const !== undefined) return [schema.const];
  const either = [schema.oneOf, schema.anyOf].find(Array.isArray) as unknown[] | undefined;
  if (either) return { either: either.map(inputShape) };
  if (isRecord(schema.properties)) {
    const required = Array.isArray(schema.required) ? schema.required : [];
    return Object.fromEntries(Object.entries(schema.properties).map(([name, value]) => [required.includes(name) ? name : `${name}?`, inputShape(value)]));
  }
  if (schema.type === "array") return [inputShape(schema.items)];
  return Array.isArray(schema.type) ? schema.type.join(" or ") : typeof schema.type === "string" ? schema.type : "any";
}

const unusable = () => new ActionError("actions.output_invalid", "The model's answer cannot be used", { text_key: "workbench.home.ask.unusable" });

/** `keptFromAi`: what the person keeps from AI stands on their page like the rest; a model is told neither its name nor its values. */
export function createHomeAssist(home: string, keptFromAi: (subject: ActionSubject) => boolean, generation: () => HostTextGeneration | undefined = () => hostTextGeneration({ homeDirectory: home })) {
  const assertNotKeptFromAi = (subjects: readonly ActionSubject[]) => {
    if (subjects.some(subject => keptFromAi(subject))) {
      throw new ActionError("knowledge.excluded", "Subject is kept from AI", { text_key: "workbench.knowledge.error.excluded" });
    }
  };
  /** One call on the person's default text model: no retry and no other model. */
  async function ask<Answer>(owned: OwnedPrompt, name: string, schema: object, data: { request: string; previous_requests?: string[]; problem?: string }, long: Record<string, string>, subjects: readonly ActionSubject[], call: AssistCall): Promise<Answer> {
    const generate = generation();
    if (!generate) throw textModelRequired();
    const drafts = draftMaterials();
    const { previous_requests, request, ...current } = data;
    const earlier = previous_requests?.length ? { previous_requests: drafts.deliver(JSON.stringify(previous_requests), "previous_requests") } : {};
    const delivered = Object.fromEntries(Object.entries(long).map(([key, value]) => [key, drafts.deliver(value, key)]));
    const prompt = preparePrompt(home, { ...owned, data: fencedMaterials({ request: drafts.deliver(request, "request"), ...earlier, ...current, ...delivered }, `MATERIALS_${randomUUID().replaceAll("-", "")}`) });
    const reply = await generate(prompt.user, promptRequest(prompt, { structured: { name, schema: schema as never }, maxOutputTokens: "model-window",
      ...(drafts.materials.length ? { text_materials: drafts.materials } : {}), signal: call.signal,
      beforeDispatch: async () => { await call.beforeDispatch(); assertNotKeptFromAi(subjects); } }));
    // A withdrawn model or connection, or the person's cancel, drops the answer (C-09).
    reply.validateResult();
    assertNotKeptFromAi(subjects);
    try { assertJsonMatches(schema as never, reply.structured, (_kind, reason) => { throw new TypeError(reason); }); } catch { throw unusable(); }
    return reply.structured as Answer;
  }
  return {
    /** Every ref in the answer is one the page gave; a place named twice stands once, and one that is put away does not also stand. */
    async arrange({ request, previous_requests, places: standing }: HomeArrangeAsk, call: AssistCall): Promise<HomeArrangement> {
      const places = standing.filter(({ about }) => !about || !keptFromAi(about));
      const subjects = places.flatMap(({ about }) => about ? [about] : []);
      const answer = await ask<Omit<HomeArrangement, "blocks"> & { blocks: (Omit<HomeArrangement["blocks"][number], "width"> & { width?: WidthWord })[] }>(HOME_ARRANGE, "home_arrangement", ARRANGE_SCHEMA, { request, previous_requests }, { places: JSON.stringify(places.map(({ about: _about, ...place }) => ({ ...place, width: widthWord(place.width) }))) }, subjects, call);
      const known = new Map(places.map(place => [place.ref, place])), away = new Set(answer.away.filter(ref => known.has(ref))), seen = new Set<string>();
      const blocks = answer.blocks.filter(({ ref }) => known.has(ref) && !away.has(ref) && !seen.has(ref) && seen.add(ref)).map(({ look, width, ...block }) => ({ ...block, ...(width ? { width: WIDTH_WORDS[width] } : {}), ...(look && known.get(block.ref)!.looks?.includes(look) ? { look } : {}) }));
      return { blocks, in_order: answer.in_order, away: [...away], why: answer.why.trim() };
    },
    async draw({ request, previous_requests, current, problem, page_data }: HomeDrawAsk, actions: readonly ActionView[], call: AssistCall): Promise<HomeDrawing> {
      const items = page_data?.items.filter(({ kind, id }) => !keptFromAi({ kind, id })) ?? [];
      const subjects = items.map(({ kind, id }) => ({ kind, id }));
      // A piece is about what is on the page, so it is told what the plugins that have something there can do, and nothing else.
      const here = new Set(items.map(item => item.plugin_id));
      const answer = await ask<HomeDrawing>(HOME_DRAW, "home_piece", DRAW_SCHEMA, { request, previous_requests, ...(problem ? { problem } : {}) }, { ...(current ? { current: JSON.stringify(current) } : {}), page_data: JSON.stringify({ items }),
        actions: JSON.stringify(actions.filter(view => view.provider.plugin_id && here.has(view.provider.plugin_id)).map(view => ({ provider_id: view.provider.provider_id, capability_id: view.capability_id, title: view.action.title, description: view.action.description, input: inputShape(view.action.input_schema) }))) }, subjects, call);
      if (!answer.html.trim()) throw unusable();
      return { ...answer, name: answer.name.trim() };
    },
  };
}

/** What a drawn block may ask for: of what an AI may propose here, the plugins' own changes on this machine. What leaves it or cannot be taken back is done on the plugin's page. */
export const homePageActions = (views: readonly ActionView[], projectId: string): ActionView[] => views.filter(view => canBeProposed(view, projectId) && view.provider.kind !== "system" && view.operation === "command"
  && view.action.effect === "local_write" && !actionReachesNetwork(view));

const refused = (reason: string) => new ActionError(reason === "invalid" ? "actions.input_invalid" : "actions.forbidden", `Home block action refused: ${reason}`, { text_key: reason === "invalid" ? "common.error.invalid" : "common.error.forbidden" });

/**
 * What a drawn block, or an action on a card the person kept, asks to do, as the person is shown it: the action's own name and owner and every value that would run, read from the
 * directory and the input alone. Nothing the block says about it is shown (C-08): the words on its button may say anything. A kept card offers
 * only what the assistant may offer in a conversation: it can write one here itself, so what only the person starts stays out of its reach.
 */
export async function draftHomeAction(home: string, client: ActionClient, caller: ActionCallContext, ask: { reference: Required<ActionReference>; input: unknown }, locale: string | null, { onCard = false }: { onCard?: boolean } = {}): Promise<{ card: HomeActionCard; view: ActionView; input: unknown }> {
  const views = await bindActionClient(client, () => caller).discover(), view = (onCard ? views.filter(found => canBeProposed(found, caller.project_id)) : homePageActions(views, caller.project_id ?? "")).find(found => found.capability_id === ask.reference.capability_id && found.provider.provider_id === ask.reference.provider_id);
  if (!view) throw refused("revoked");
  const words = resolveActionLibraryWords([view], { homeDirectory: home, locale, fields: true }), title = words.titles.get(view) ?? view.action.title;
  const card = await draftActionCard("home-action", { title, summary: view.action.execution?.cost === "metered" ? readText("workbench.home.action.metered") : "", reference: { ...ask.reference }, input: ask.input }, [view],
    { check: (found, input) => assertActionInput(found.action.input_schema, input), // The object is shown by its name; one that nobody here can read keeps its id.
      readSubject: subject => resolveActionSubject(client, caller, subject, views, undefined, "header").then(({ context }) => context, () => null), now: () => new Date(), refuse: (_reason, message) => new ActionError("actions.input_invalid", message, { text_key: "common.error.invalid" }) });
  const shown = actionCardView({ ...card, provider: words.providers.get(view) ?? card.provider, capability_title: title, input_schema: { ...card.input_schema, ...words.fields.get(view)?.input_schema } });
  const drawn = assistantCardView(shown, readText, undefined, false);
  // A kept card can move while the person reads it. Compare what would run, including the target revision when available.
  const preview = onCard ? sha256CanonicalJson([caller.actor_id, caller.project_id, card.reference, card.effect, card.input, card.target ?? null]) : undefined;
  return { view, input: card.input, card: { html: renderInteractionOperation(drawn), reference: ask.reference, input: card.input, ...(preview ? { preview } : {}) } };
}
