import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionScopeKey, subjectKeyOf, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { MemoryCardRead, MemoryCategoryRead, PluginManifest, PluginMemoryDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isPluginUuid, pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryCardReader, MemoryCategory, MemoryReaderCards } from "@molis-ai/molis-work-contracts/services/memory";
import { pluginTextOwner, resolveManifestText, say, tryUiText, uiTextOrFallback, WORKBENCH_TEXT_OWNER, type ManifestTextResolver } from "@molis-ai/molis-work-plugin-sdk/ui";
import { memoryErrors, type BroughtCategories, type BroughtGuide, type MemoryCardsPort } from "@molis-ai/molis-work-service-memory";
import { scopedMolisWorkHome } from "@molis-ai/molis-work-storage";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { activeLocale, runBackgroundWork } from "@molis-ai/molis-work-host-base";
import { installedPluginDeclarations } from "../effective-plugin-manifests.js";
import { isAvailableInstallState } from "../installed-release.js";
import { lastUsedLocale, resolveConfiguredHome } from "../product-home.js";
import { declarationText, directoryWordResolver } from "../ui-text-provider.js";

/**
 * The categories memories are kept in (116-3, decision 122): the Assistant's, then what each installed plugin's Manifest brings, read from the
 * Manifests as they are now. Who opens a card is the permission service's to answer (谁会翻); here is only which of its switches that is.
 */
/** What the Assistant brings. The words are the workbench's own dictionary; the English is what the model reads, names apart: it calls a card what the person does. */
const ASSISTANT_MEMORY = { categories: [{ category_id: "conversation", name: "Conversation", name_text: { key: "workbench.memory-cards.conversation" },
  keeps: "Habits from talking to the Assistant and asking it for things.", keeps_text: { key: "workbench.memory-cards.conversation-keeps" },
  open_when: "When working with the person on anything that is not a plugin's own work.", open_when_text: { key: "workbench.memory-cards.conversation-open" },
  cards: [
    // What the person says of themselves (117-6). What the Assistant calls them is a setting of its own, not a memory.
    { card_id: "about-you", name: "About you", name_text: { key: "workbench.memory-cards.about-you" },
      keeps: "Who they are, what they do, and the people and terms they often mention.", keeps_text: { key: "workbench.memory-cards.about-you-keeps" },
      open_when: "Before doing anything for them.", open_when_text: { key: "workbench.memory-cards.about-you-open" } },
    { card_id: "notices", name: "Writing notices", name_text: { key: "workbench.memory-cards.notices" },
      keeps: "How notices, emails and posters for others should read. One-off requests don't count.", keeps_text: { key: "workbench.memory-cards.notices-keeps" },
      open_when: "Before writing something people outside will read.", open_when_text: { key: "workbench.memory-cards.notices-open" } },
    { card_id: "working", name: "How I like to work", name_text: { key: "workbench.memory-cards.working" },
      keeps: "How they want things done: what comes first, what to check, when to ask.", keeps_text: { key: "workbench.memory-cards.working-keeps" },
      open_when: "Before starting work for them.", open_when_text: { key: "workbench.memory-cards.working-open" } },
    { card_id: "naming", name: "Naming", name_text: { key: "workbench.memory-cards.naming" },
      keeps: "How documents, conversations and tables are named.", keeps_text: { key: "workbench.memory-cards.naming-keeps" },
      open_when: "When something is given a name.", open_when_text: { key: "workbench.memory-cards.naming-open" } },
    { card_id: "getting-around", name: "Getting around", name_text: { key: "workbench.memory-cards.getting-around" },
      keeps: "How they travel, the routes they take, and habits about time.", keeps_text: { key: "workbench.memory-cards.getting-around-keeps" },
      open_when: "When arranging a route, a trip or a day.", open_when_text: { key: "workbench.memory-cards.getting-around-open" } },
  ] }] } satisfies PluginMemoryDeclaration;
/** The card for what the person says of themselves, by its whole id. */
export const ABOUT_YOU_CARD = `${ASSISTANT_PLUGIN_ID}/conversation/about-you`;
/** Those of them that start out always given (`MemoryCard.always`): they hold whatever the person is working on. Only how they start; the person switches it on any card. */
const START_ALWAYS: ReadonlySet<string> = new Set(["about-you", "working"]);

type Words = { name: string; name_text?: TextRef; keeps: string; keeps_text?: TextRef; open_when: string; open_when_text?: TextRef; suggested_scope?: "everywhere" };
const guide = (words: Words, say: (original: string, ref: TextRef | undefined) => string): BroughtGuide => ({ suggests_everywhere: words.suggested_scope === "everywhere",
  shown: { name: say(words.name, words.name_text), keeps: say(words.keeps, words.keeps_text), open_when: say(words.open_when, words.open_when_text) },
  model: { keeps: words.keeps, open_when: words.open_when } });
const categoriesOf = (declared: PluginMemoryDeclaration | undefined, say: (original: string, ref: TextRef | undefined) => string): BroughtCategories["categories"] =>
  (declared?.categories ?? []).map(category => ({ category_id: category.category_id, ...guide(category, say), cards: (category.cards ?? []).map(one => ({ card_id: one.card_id, ...guide(one, say) })) }));

const startAlways = (categories: BroughtCategories["categories"]): BroughtCategories["categories"] =>
  categories.map(category => ({ ...category, cards: category.cards.map(card => START_ALWAYS.has(card.card_id) ? { ...card, always: true } : card) }));

/** `goes_by`: the cards its prompts go by (`PromptDeclaration.memory_cards`), each once, by the card's whole id. */
interface PluginMemory extends BroughtCategories { reads: ReadonlyArray<MemoryCategoryRead & { shown: string }>; goes_by: ReadonlyMap<string, { shown: string }>; agent: boolean }
type Say = (original: string, ref: TextRef | undefined) => string;
/** Every card the prompts go by, once: where several do, with the first one's reason. */
function cardsGoneBy(prompts: PluginManifest["prompts"], say: Say) {
  const found = new Map<string, MemoryCardRead & { shown: string }>();
  for (const read of (prompts ?? []).flatMap(prompt => prompt.memory_cards ?? [])) {
    const id = `${read.provider_id}/${read.category_id}/${read.card_id}`;
    if (!found.has(id)) found.set(id, { ...read, shown: say(read.reason, read.reason_text) });
  }
  return found;
}

/** The categories and reads declared now. Read once for everything one synchronous step asks, and anew for the next. */
function declaredMemory(home: string | undefined): () => { assistant: BroughtCategories; plugins: readonly PluginMemory[] } {
  let held: ReturnType<ReturnType<typeof declaredMemory>> | undefined;
  // An AI at work and what a stop left unfinished ask too, with no page to take the language from: then it is the one the person last used, and
  // before the Host has any words at all, the Manifest's own.
  const inWords = <T>(read: () => T): T => activeLocale() ? read() : runBackgroundWork(lastUsedLocale(resolveConfiguredHome(home)), read);
  return () => {
    if (held) return held;
    held = inWords(() => ({
      assistant: { provider_id: ASSISTANT_PLUGIN_ID, name: tryUiText("workbench.memory.consumer.assistant") ?? "Assistant", categories: startAlways(categoriesOf(ASSISTANT_MEMORY, (original, ref) => resolveManifestText(WORKBENCH_TEXT_OWNER, original, ref, word => uiTextOrFallback(original, () => say.text(word))))) },
      plugins: installedPluginDeclarations(home).flatMap((entry): PluginMemory[] => {
        const { manifest, record } = entry;
        if (!manifest || !record || record.state === "uninstalled" || !isAvailableInstallState(record)) return [];
        const word = directoryWordResolver(declarationText(entry, home)), owner = pluginTextOwner(manifest), say = (original: string, ref: TextRef | undefined) => uiTextOrFallback(original, () => resolveManifestText(owner, original, ref, word));
        return [{ provider_id: manifest.plugin_uuid, name: uiTextOrFallback(manifest.name, () => pluginNameWords(manifest, word).name), categories: categoriesOf(manifest.memory, say), agent: !!manifest.agent,
          reads: (manifest.memory?.reads ?? []).map(read => ({ ...read, shown: say(read.reason, read.reason_text) })), goes_by: cardsGoneBy(manifest.prompts, say) }];
      }),
    }));
    queueMicrotask(() => { held = undefined; });
    return held;
  };
}

/**
 * What an install says of the person's memories: the categories it brings, those of others its AI asks to read, and the cards its prompts go
 * by, each with its reason.
 */
export interface PluginMemoryPreview {
  brings: { name: string; cards: string[] }[];
  reads: { from: string; category: string; reason: string }[];
  goes_by: { card: string; reason: string }[];
}
export function pluginMemoryPreview(manifest: Pick<PluginManifest, "plugin_uuid" | "name" | "memory" | "prompts"> & Parameters<typeof pluginTextOwner>[0], resolve: ManifestTextResolver | undefined, home = scopedMolisWorkHome()): PluginMemoryPreview | undefined {
  const owner = pluginTextOwner(manifest), say: Say = (original, ref) => resolveManifestText(owner, original, ref, resolve), cards = cardsGoneBy(manifest.prompts, say);
  if (!manifest.memory && !cards.size) return undefined;
  const brings = categoriesOf(manifest.memory, say), { assistant, plugins } = declaredMemory(home)();
  const providers = [{ provider_id: manifest.plugin_uuid, name: manifest.name, categories: brings }, assistant, ...plugins];
  // What is not here is named as this Manifest spells it.
  const at = (read: { provider_id: string; category_id: string }) => {
    const by = providers.find(one => one.provider_id === read.provider_id);
    return { from: by?.name ?? read.provider_id, category: by?.categories.find(one => one.category_id === read.category_id) };
  };
  return { brings: brings.map(one => ({ name: one.shown.name, cards: one.cards.map(card => card.shown.name) })),
    reads: (manifest.memory?.reads ?? []).map(read => { const { from, category } = at(read); return { from, category: category?.shown.name ?? read.category_id, reason: say(read.reason, read.reason_text) }; }),
    goes_by: [...cards.values()].map(read => ({ card: at(read).category?.cards.find(card => card.card_id === read.card_id)?.shown.name ?? read.card_id, reason: read.shown })) };
}

/** What a version asks of memories, by what they are and in the order the sheet has them: what its AI reads and what its prompts go by. */
export const memoryAsked = ({ memory, prompts }: Pick<PluginManifest, "memory" | "prompts">): { readonly reads: readonly string[]; readonly goes_by: readonly string[] } =>
  ({ reads: (memory?.reads ?? []).map(({ provider_id, category_id }) => `${provider_id}/${category_id}`), goes_by: [...cardsGoneBy(prompts, original => original).keys()] });

const ASSISTANT_KEY = subjectKeyOf({ kind: "assistant" });
const keyOf = (reader: { plugin_id?: string | null; consumer?: string }): string | undefined =>
  reader.plugin_id ? isPluginUuid(reader.plugin_id) ? pluginSubjectKey(reader.plugin_id) : undefined : reader.consumer === "mcp" ? undefined : ASSISTANT_KEY;

/**
 * The person's choice for the card, then for its category (which an install that asked for it recorded). Without a choice a reader is given
 * what it would be without any card.
 */
function accessOf(permissions: Pick<UnifiedPermissionService, "memoryCard">, at: { card_id: string; category_id: string }, key: string | undefined) {
  if (!key) return undefined;
  return permissions.memoryCard(at.card_id, [key]) ?? permissions.memoryCard(at.category_id, [key]);
}

export function memoryCardsPort(home: string, permissions: Pick<UnifiedPermissionService, "memoryCard">): MemoryCardsPort {
  const declared = declaredMemory(home);
  return {
    brought: () => { const { assistant, plugins } = declared(); return [assistant, ...plugins.filter(one => one.categories.length)]; },
    // Only the category is agreed to at an install: a card switched on by itself, in a category closed since, gives what any card gives.
    opens: (at, reader) => { const key = keyOf(reader); return accessOf(permissions, at, key) === "deny" ? "none" : key && reader.plugin_id && permissions.memoryCard(at.category_id, [key]) === "allow" ? "full" : "usual"; },
    closed: at => cardReaders(home).some(({ key }) => accessOf(permissions, at, key) === "deny"),
  };
}

const cardAt = (categories: readonly MemoryCategory[], cardId: string): { card_id: string; category_id: string } => {
  const found = categories.flatMap(category => category.cards).find(one => one.card_id === cardId);
  if (!found) throw memoryErrors.not_found("Memory card not found", { key: "workbench.memory.error.card-missing" });
  return found;
};

/**
 * Everyone who opens cards: the Assistant, every installed plugin with an AI of its own, and one without whose prompts go by a card of the
 * person's, which is given that card for such a call and no other (`only`).
 */
function cardReaders(home: string) {
  const { assistant, plugins } = declaredMemory(home)(), none: PluginMemory["goes_by"] = new Map();
  return [{ reader: "assistant", name: assistant.name, provider_id: assistant.provider_id, reads: [] as PluginMemory["reads"], goes_by: none, only: undefined as PluginMemory["goes_by"] | undefined, key: ASSISTANT_KEY },
    ...plugins.filter(one => one.agent || one.goes_by.size).map(one => ({ reader: one.provider_id, name: one.name, provider_id: one.provider_id, reads: one.reads, goes_by: one.goes_by, only: one.agent ? undefined : one.goes_by,
      key: pluginSubjectKey(one.provider_id as Parameters<typeof pluginSubjectKey>[0]) }))];
}

export function readCardReaders(home: string, permissions: Pick<UnifiedPermissionService, "memoryCard">, categories: readonly MemoryCategory[], cardId: string): MemoryCardReader[] {
  const at = cardAt(categories, cardId);
  return cardReaders(home).filter(({ only }) => !only || only.has(at.card_id)).map(({ reader, name, provider_id, reads, goes_by, key }): MemoryCardReader => {
    const own = permissions.memoryCard(at.card_id, [key]) !== undefined, asked = reads.find(read => `${read.provider_id}/${read.category_id}` === at.category_id) ?? goes_by.get(at.card_id);
    return { reader, name, opens: accessOf(permissions, at, key) !== "deny", reason: asked?.shown ?? null,
      because: own ? "person" : at.category_id.startsWith(`${provider_id}/`) ? "own" : asked ? "asked" : "usual" };
  });
}

/** Each of them with the categories it opens anything of, and the cards it does not. */
export function readReaderCards(home: string, permissions: Pick<UnifiedPermissionService, "memoryCard">, categories: readonly MemoryCategory[]): MemoryReaderCards[] {
  return cardReaders(home).map(({ reader, name, only, key }) => {
    const there = categories.map(one => ({ name: one.name, cards: one.cards.filter(card => !only || only.has(card.card_id)) }));
    const shut = (card: MemoryCategory["cards"][number]) => accessOf(permissions, card, key) === "deny";
    return { reader, name, opens: there.filter(one => one.cards.some(card => !shut(card))).map(one => one.name), closed: there.flatMap(one => one.cards.filter(shut).map(card => card.card_id)),
      ...(only ? { only: there.flatMap(one => one.cards.filter(card => !shut(card)).map(card => card.name)) } : {}) };
  });
}

/**
 * The person's choice for one card and one reader. Closed, it stays so until they open it, and the round now reading stops being given it (C-09).
 * Opened again it lets through what it did before: only what they agreed to at an install opens a card to a plugin's AI in full.
 */
export async function saveCardReader(permissions: UnifiedPermissionService, context: ActionCallContext, categories: readonly MemoryCategory[], input: { card_id: string; reader: string; opens: boolean }): Promise<void> {
  const at = cardAt(categories, input.card_id), subjectKey = input.reader === "assistant" ? ASSISTANT_KEY : isPluginUuid(input.reader) ? pluginSubjectKey(input.reader) : undefined;
  if (!subjectKey) throw memoryErrors.invalid("Unknown memory reader", { key: "common.error.invalid" });
  if (!context.principal) throw new ActionError("memory.forbidden", "Missing caller identity", { text_key: "workbench.memory.error.person-only" });
  const person = { principal: context.principal, project_id: context.project_id }, card = capability.memoryCard(at.card_id);
  if (input.opens) {
    const refused = await permissions.listGrants(context, { scopeKey: permissionScopeKey({ kind: "home" }), subjectKey, capabilityPrefix: card, effect: "deny" }, { page_size: Number.MAX_SAFE_INTEGER });
    for (const row of refused.items) if (row.capability === card) await permissions.revoke(person, row.grantId);
    if (accessOf(permissions, at, subjectKey) !== "deny") return;
  }
  // Closed; or opened in a category that is closed to this reader as a whole.
  await permissions.patchToggle(person, { scope: { kind: "home" }, subjectKey, capability: card, enabled: input.opens });
}
