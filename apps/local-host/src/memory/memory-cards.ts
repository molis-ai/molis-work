import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, subjectKeyOf, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { MemoryCategoryRead, PluginManifest, PluginMemoryDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isPluginUuid, pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryCardReader, MemoryCategory } from "@molis-ai/molis-work-contracts/services/memory";
import { pluginTextOwner, resolveManifestText, t, type ManifestTextResolver } from "@molis-ai/molis-work-plugin-sdk/ui";
import { memoryErrors, type BroughtCategories, type BroughtGuide, type MemoryCardsPort } from "@molis-ai/molis-work-service-memory";
import { scopedMolisWorkHome } from "@molis-ai/molis-work-storage";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { activeLocale, runBackgroundWork } from "@molis-ai/molis-work-host-base";
import { installedPluginDeclarations } from "../effective-plugin-manifests.js";
import { isAvailableInstallState } from "../installed-release.js";
import { lastUsedLocale } from "../product-home.js";
import { declarationText, directoryWordResolver } from "../ui-text-provider.js";

/**
 * The categories memories are kept in (116-3, decision 122): the Assistant's, then what each installed plugin's Manifest brings, read from the
 * Manifests as they are now. Who opens a card is the permission service's to answer (谁会翻); here is only which of its switches that is.
 */
const card = (card_id: string, key: string, words: { name: string; keeps: string; open_when: string }) => ({ card_id, ...words,
  name_text: { key: `workbench.memory-cards.${key}` }, keeps_text: { key: `workbench.memory-cards.${key}-keeps` }, open_when_text: { key: `workbench.memory-cards.${key}-open` } });
const { card_id: _none, ...conversation } = card("conversation", "conversation", { name: "Conversation",
  keeps: "Habits from talking to the Assistant and asking it for things.", open_when: "When working with the person on anything that is not a plugin's own work." });
/** What the Assistant brings. The words are the workbench's own dictionary; the English is what the model reads. */
const ASSISTANT_MEMORY = { categories: [{ category_id: "conversation", ...conversation, cards: [
  card("notices", "notices", { name: "Writing notices", keeps: "How notices, emails and posters for others should read. One-off requests don't count.", open_when: "Before writing something people outside will read." }),
  card("working", "working", { name: "How I like to work", keeps: "How they want things done: what comes first, what to check, when to ask.", open_when: "Before starting work for them." }),
  card("naming", "naming", { name: "Naming", keeps: "How documents, conversations and tables are named.", open_when: "When something is given a name." }),
  card("getting-around", "getting-around", { name: "Getting around", keeps: "How they travel, the routes they take, and habits about time.", open_when: "When arranging a route, a trip or a day." }),
] }] } satisfies PluginMemoryDeclaration;

type Words = { name: string; name_text?: TextRef; keeps: string; keeps_text?: TextRef; open_when: string; open_when_text?: TextRef; suggested_scope?: "everywhere" };
const guide = (words: Words, say: (original: string, ref: TextRef | undefined) => string): BroughtGuide => ({ suggests_everywhere: words.suggested_scope === "everywhere",
  shown: { name: say(words.name, words.name_text), keeps: say(words.keeps, words.keeps_text), open_when: say(words.open_when, words.open_when_text) },
  model: { name: words.name, keeps: words.keeps, open_when: words.open_when } });
const categoriesOf = (declared: PluginMemoryDeclaration | undefined, say: (original: string, ref: TextRef | undefined) => string): BroughtCategories["categories"] =>
  (declared?.categories ?? []).map(category => ({ category_id: category.category_id, ...guide(category, say), cards: (category.cards ?? []).map(one => ({ card_id: one.card_id, ...guide(one, say) })) }));

interface PluginMemory extends BroughtCategories { reads: ReadonlyArray<MemoryCategoryRead & { shown: string }>; agent: boolean }

/** The categories and reads declared now. Read once for everything one synchronous step asks, and anew for the next. */
function declaredMemory(home: string | undefined): () => { assistant: BroughtCategories; plugins: readonly PluginMemory[] } {
  let held: ReturnType<ReturnType<typeof declaredMemory>> | undefined;
  // An AI at work and what a stop left unfinished ask too, with no page to take the language from: then it is the one the person last used.
  const inWords = <T>(read: () => T): T => activeLocale() ? read() : runBackgroundWork(lastUsedLocale(home), read);
  return () => {
    if (held) return held;
    held = inWords(() => ({
      assistant: { provider_id: ASSISTANT_PLUGIN_ID, name: t.text("workbench.memory.consumer.assistant"), categories: categoriesOf(ASSISTANT_MEMORY, (original, ref) => ref && "key" in ref ? t.text(ref.key as Parameters<typeof t.text>[0]) : original) },
      plugins: installedPluginDeclarations(home).flatMap((entry): PluginMemory[] => {
        const { manifest, record } = entry;
        if (!manifest || !record || record.state === "uninstalled" || !isAvailableInstallState(record)) return [];
        const word = directoryWordResolver(declarationText(entry, home)), owner = pluginTextOwner(manifest), say = (original: string, ref: TextRef | undefined) => resolveManifestText(owner, original, ref, word);
        return [{ provider_id: manifest.plugin_uuid, name: pluginNameWords(manifest, word).name, categories: categoriesOf(manifest.memory, say), agent: !!manifest.agent,
          reads: (manifest.memory?.reads ?? []).map(read => ({ ...read, shown: say(read.reason, read.reason_text) })) }];
      }),
    }));
    queueMicrotask(() => { held = undefined; });
    return held;
  };
}

/** What an install says of the person's memories: the categories it brings, and those of others its AI asks to read, with its reason. */
export interface PluginMemoryPreview { brings: { name: string; cards: string[] }[]; reads: { from: string; category: string; reason: string }[] }
export function pluginMemoryPreview(manifest: Pick<PluginManifest, "plugin_uuid" | "memory"> & Parameters<typeof pluginTextOwner>[0], resolve: ManifestTextResolver | undefined, home = scopedMolisWorkHome()): PluginMemoryPreview | undefined {
  if (!manifest.memory) return undefined;
  const owner = pluginTextOwner(manifest), say = (original: string, ref: TextRef | undefined) => resolveManifestText(owner, original, ref, resolve), { assistant, plugins } = declaredMemory(home)();
  return { brings: categoriesOf(manifest.memory, say).map(one => ({ name: one.shown.name, cards: one.cards.map(card => card.shown.name) })),
    reads: (manifest.memory.reads ?? []).map(read => {
      const by = [assistant, ...plugins].find(one => one.provider_id === read.provider_id);
      // One of a plugin that is not here is named as its Manifest spells it.
      return { from: by?.name ?? read.provider_id, category: by?.categories.find(one => one.category_id === read.category_id)?.shown.name ?? read.category_id, reason: say(read.reason, read.reason_text) };
    }) };
}

const ASSISTANT_KEY = subjectKeyOf({ kind: "assistant" });
const keyOf = (reader: { plugin_id?: string | null; consumer?: string }): string | undefined =>
  reader.plugin_id ? isPluginUuid(reader.plugin_id) ? pluginSubjectKey(reader.plugin_id) : undefined : reader.consumer === "mcp" ? undefined : ASSISTANT_KEY;

/**
 * How far a card opens. The person's choice for the card, then for its category (which an install that asked for it recorded): off is nothing,
 * and on lets a plugin's AI at everything there. Without a choice a reader is given what it would be without any card.
 */
function accessOf(permissions: Pick<UnifiedPermissionService, "memoryCard">, at: { card_id: string; category_id: string }, key: string | undefined) {
  if (!key) return undefined;
  return permissions.memoryCard(at.card_id, [key]) ?? permissions.memoryCard(at.category_id, [key]);
}

export function memoryCardsPort(home: string, permissions: Pick<UnifiedPermissionService, "memoryCard">): MemoryCardsPort {
  const declared = declaredMemory(home);
  return {
    brought: () => { const { assistant, plugins } = declared(); return [assistant, ...plugins.filter(one => one.categories.length)]; },
    opens: (at, reader) => { const chosen = accessOf(permissions, at, keyOf(reader)); return chosen === "deny" ? "none" : chosen === "allow" && reader.plugin_id ? "full" : "usual"; },
  };
}

const cardAt = (categories: readonly MemoryCategory[], cardId: string): { card_id: string; category_id: string } => {
  const found = categories.flatMap(category => category.cards).find(one => one.card_id === cardId);
  if (!found) throw memoryErrors.not_found("Memory card not found", { key: "workbench.memory.error.card-missing" });
  return found;
};

/** Who opens one card: the Assistant, and every installed plugin with an AI of its own. */
export function readCardReaders(home: string, permissions: Pick<UnifiedPermissionService, "memoryCard">, categories: readonly MemoryCategory[], cardId: string): MemoryCardReader[] {
  const at = cardAt(categories, cardId), { assistant, plugins } = declaredMemory(home)();
  return [{ reader: "assistant", name: assistant.name, provider_id: assistant.provider_id, reads: [] as PluginMemory["reads"], key: ASSISTANT_KEY },
    ...plugins.filter(one => one.agent).map(one => ({ reader: one.provider_id, name: one.name, provider_id: one.provider_id, reads: one.reads, key: pluginSubjectKey(one.provider_id as Parameters<typeof pluginSubjectKey>[0]) }))].map(({ reader, name, provider_id, reads, key }) => {
      const chosen = accessOf(permissions, at, key), own = permissions.memoryCard(at.card_id, [key]) !== undefined, asked = reads.find(read => `${read.provider_id}/${read.category_id}` === at.category_id);
      return { reader, name, opens: chosen !== "deny", reason: asked?.shown ?? null,
        because: own ? "person" : at.category_id.startsWith(`${provider_id}/`) ? "own" : asked ? "asked" : "usual" };
    });
}

/** The person's choice for one card and one reader, kept until they change it. Closed, the round now reading stops being given it (C-09). */
export async function saveCardReader(permissions: UnifiedPermissionService, context: ActionCallContext, categories: readonly MemoryCategory[], input: { card_id: string; reader: string; opens: boolean }): Promise<void> {
  const at = cardAt(categories, input.card_id), subjectKey = input.reader === "assistant" ? ASSISTANT_KEY : isPluginUuid(input.reader) ? pluginSubjectKey(input.reader) : undefined;
  if (!subjectKey) throw memoryErrors.invalid("Unknown memory reader", { key: "common.error.invalid" });
  if (!context.principal) throw new ActionError("memory.forbidden", "Missing caller identity", { text_key: "workbench.memory.error.person-only" });
  await permissions.patchToggle({ principal: context.principal, project_id: context.project_id }, { scope: { kind: "home" }, subjectKey, capability: capability.memoryCard(at.card_id), enabled: input.opens });
}
