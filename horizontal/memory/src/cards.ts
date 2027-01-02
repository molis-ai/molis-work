import type {
  MemoryCard, MemoryCardAccess, MemoryCardChange, MemoryCardChangeResult, MemoryCardLine,
  MemoryCardPlace, MemoryCardRow, MemoryCategory, MemoryItem, MemoryLedgerPort, MemoryPackedCategory, MemoryProposedCard, MemoryUndoPlan,
} from "@molis-ai/molis-work-contracts/services/memory";
import { lastKnownOf } from "./facts.js";
import type { PatternBasisApi } from "./pattern-basis.js";
import { reached, reachesPlugin, readableBy, usedIn, type MemoryReaderIdentity } from "./spaces.js";
import { carriesVendorKey, memoryErrors, personOnly, vendorKeyRefused, type MemoryBackendPort, type MemoryCaller } from "./support.js";

/** One guide a plugin or a platform part brings, in the person's language (`shown`), and what it is for in the English the model reads (`model`). An AI calls it by the name the person sees. */
export interface BroughtGuide { shown: GuideWords; model: Omit<GuideWords, "name">; suggests_everywhere: boolean }
interface GuideWords { name: string; keeps: string; open_when: string }
/** The categories brought now, from the Manifests of what is installed: asked anew each time, never copied. */
export interface BroughtCategories { provider_id: string; name: string; categories: ReadonlyArray<BroughtGuide & { category_id: string;
  /** `always`: how the card starts out (`MemoryCard.always`), until the person says otherwise. The platform's own cards alone say so. */
  cards: ReadonlyArray<BroughtGuide & { card_id: string; always?: true }> }> }

export interface MemoryCardsPort {
  brought(): readonly BroughtCategories[];
  /** 谁会翻: how far one card opens to this reader now. */
  opens(card: Pick<MemoryCard, "card_id" | "category_id">, reader: MemoryReaderIdentity): MemoryCardAccess;
  /** Whether the person closed it to anyone who would open it otherwise. */
  closed(card: Pick<MemoryCard, "card_id" | "category_id">): boolean;
}

/** Who asks for a memory, and from which spaces if it is bound to some. */
export type CardReader = Pick<MemoryCaller, "actor_id" | "project_id" | "consumer" | "plugin_id" | "for_plugin" | "session_id" | "spaces" | "person" | "skipped">;
const OWN = "own/", PLACED = "placed";
type Settings = Pick<MemoryCard, "everywhere" | "ai_adds" | "always">;
const START: Settings = { everywhere: false, ai_adds: true, always: false };
const wordsOf = ({ name, keeps, open_when }: GuideWords): GuideWords => ({ name, keeps, open_when });

/** A category or card as it stands: the person's own words over the plugin's, over what the plugin last said here. */
interface Standing extends MemoryCard { parent: string | null; said: GuideWords; model: BroughtGuide["model"]; from: MemoryCategory["from"]; removed: boolean }

/**
 * 分类和卡片 (decision 122). What a plugin brings stays its Manifest's; the ledger keeps only what the person made or changed, and for what
 * holds a memory, what its plugin last said of it, so that a category outlives its plugin as the person's own.
 */
export function createMemoryCards(ports: { ledger: MemoryLedgerPort; backend?: Pick<MemoryBackendPort, "withCaller">; cards?: MemoryCardsPort; now(): Date; newId(): string;
  /** What a pattern rests on (`PatternBasisApi.rests`): an AI is let at it only as far as at all of that. */
  rests?: PatternBasisApi["rests"];
  /** What the person keeps out of the conversation this reader works in (本次对话不用): what sums that up is kept out with it. */
  keptOut?(caller: CardReader): ReadonlySet<string>;
  /** The spaces a reader may use now, for a call that was bound to none. */
  bindable?(caller: CardReader): readonly string[] }) {
  const port: MemoryCardsPort = ports.cards ?? { brought: () => [], opens: () => "usual", closed: () => false };
  /** For the Assistant doing a piece of a plugin's work, as far as it opens to that plugin, and not where it is closed to either. */
  const opens: MemoryCardsPort["opens"] = (card, reader) => { const all = reached(reader).map(one => port.opens(card, one)); return all.includes("none") ? "none" : all.at(-1)!; };
  const screenWords = async (caller: MemoryCaller, texts: readonly unknown[], message: string): Promise<void> => {
    if (ports.backend && await carriesVendorKey(ports.backend, caller, texts)) throw vendorKeyRefused(message);
    caller.signal?.throwIfAborted();
  };

  const standing = (actorId: string): Map<string, Standing> => {
    const rows = new Map(ports.ledger.cards(actorId).map(row => [row.id, row])), out = new Map<string, Standing>();
    const put = (id: string, parent: string | null, brought: MemoryCardRow["brought"], model: BroughtGuide["model"] | undefined, installed: boolean, inherits: Settings) => {
      const row = rows.get(id), set = row?.set ?? {}, said = brought ?? { name: "", keeps: "", open_when: "" };
      const chosen = { name: set.name ?? said.name, keeps: set.keeps ?? said.keeps, open_when: set.open_when ?? said.open_when };
      out.set(id, { ...chosen, said: wordsOf(said), card_id: id, category_id: parent ?? id, parent, everywhere: set.everywhere ?? inherits.everywhere, ai_adds: set.ai_adds ?? inherits.ai_adds, always: set.always ?? inherits.always,
        suggests_everywhere: brought?.suggests_everywhere ?? false, model: { keeps: set.keeps ?? (model ?? said).keeps, open_when: set.open_when ?? (model ?? said).open_when },
        from: brought ? { provider_id: brought.provider_id, name: brought.provider, installed } : null, removed: row?.removed === true });
      rows.delete(id);
    };
    const said = (by: BroughtCategories, guide: BroughtGuide): NonNullable<MemoryCardRow["brought"]> =>
      ({ provider_id: by.provider_id, provider: by.name, ...wordsOf(guide.shown), suggests_everywhere: guide.suggests_everywhere });
    for (const by of port.brought()) for (const category of by.categories) {
      const id = `${by.provider_id}/${category.category_id}`;
      put(id, null, said(by, category), category.model, true, START);
      for (const card of category.cards) put(`${id}/${card.card_id}`, id, said(by, card), card.model, true, { ...START, always: card.always === true });
    }
    // What nothing installed brings: the person's own, and what a plugin that is gone left behind.
    for (const row of [...rows.values()]) if (row.kind === "category") put(row.id, null, row.brought, undefined, false, START);
    for (const row of [...rows.values()]) if (row.kind === "card" && row.parent) put(row.id, row.parent, row.brought, undefined, false, START);
    // A card whose category is removed is removed with it.
    for (const one of out.values()) if (one.parent && out.get(one.parent)?.removed !== false) one.removed = true;
    return out;
  };
  /** The cards there are, by id: removed ones hold nothing. */
  const live = (actorId: string): Map<string, Standing> => new Map([...standing(actorId)].filter(([, one]) => !one.removed));
  const cardsOf = (actorId: string, there = live(actorId)) => {
    const filed = ports.ledger.filed(actorId);
    return (memoryId: string): string[] => (filed.get(memoryId) ?? []).filter(id => there.get(id)?.parent);
  };

  const view = (actorId: string): MemoryCategory[] => {
    const all = [...live(actorId).values()];
    const shown = ({ parent: _parent, said: _said, model: _model, removed: _removed, from: _from, ...card }: Standing): MemoryCard => card;
    return all.filter(one => !one.parent).map(one => {
      const { card_id: _id, always: _always, ...category } = shown(one);
      return { ...category, from: one.from, cards: all.filter(card => card.parent === one.card_id).map(shown) };
    });
  };
  const need = (there: ReadonlyMap<string, Standing>, id: string | undefined, kind?: "category" | "card"): Standing => {
    const one = id === undefined ? undefined : there.get(id);
    if (!one || kind && (kind === "card") !== !!one.parent) throw memoryErrors.not_found("Memory card not found", { key: "workbench.memory.error.card-missing" });
    return one;
  };
  const line = (value: string | undefined): string => {
    const text = (value ?? "").trim();
    if (/[\r\n]/u.test(text)) throw memoryErrors.invalid("A card's name and guide are one line each", { key: "workbench.memory.error.card-words" });
    return text;
  };
  const named = (value: string | undefined): string => {
    const name = line(value);
    if (!name) throw memoryErrors.invalid("A memory card needs a name", { key: "workbench.memory.error.card-name" });
    return name;
  };
  const guided = (words: Partial<GuideWords>): GuideWords => ({ name: named(words.name), keeps: line(words.keeps), open_when: line(words.open_when) });
  /** One more card in a category. Its own from here on: a later change of the category's settings is for the next card. */
  const add = (actorId: string, category: Standing, id: string, words: GuideWords) => ports.ledger.transaction(() => {
    if (category.from) ports.ledger.saveCard(actorId, rowOf(actorId, category));
    ports.ledger.saveCard(actorId, { kind: "card", id, parent: category.card_id, at: ports.now().toISOString(),
      set: { ...words, open_when: words.open_when || category.open_when, everywhere: category.everywhere, ai_adds: category.ai_adds } });
  });
  const rowOf = (actorId: string, one: Standing): MemoryCardRow => ports.ledger.cards(actorId).find(row => row.id === one.card_id)
    ?? { kind: one.parent ? "card" : "category", id: one.card_id, parent: one.parent, at: ports.now().toISOString(), set: {}, ...(one.from ? { brought: broughtOf(one) } : {}) };
  const broughtOf = (one: Standing): NonNullable<MemoryCardRow["brought"]> =>
    ({ provider_id: one.from!.provider_id, provider: one.from!.name, ...wordsOf(one), suggests_everywhere: one.suggests_everywhere });
  /** Keeps what a plugin says of a card and its category once something is on it, so both stay when the plugin goes. */
  const keep = (actorId: string, there: ReadonlyMap<string, Standing>, card: Standing) => {
    for (const one of [need(there, card.parent!), card]) if (one.from?.installed) {
      const row = rowOf(actorId, one), brought = port.brought().find(by => by.provider_id === one.from!.provider_id);
      const guide = brought?.categories.flatMap(category => [{ id: `${brought.provider_id}/${category.category_id}`, guide: category as BroughtGuide },
        ...category.cards.map(item => ({ id: `${brought.provider_id}/${category.category_id}/${item.card_id}`, guide: item as BroughtGuide }))]).find(item => item.id === one.card_id)?.guide;
      if (guide && brought) ports.ledger.saveCard(actorId, { ...row, brought: { provider_id: brought.provider_id, provider: brought.name, ...wordsOf(guide.shown), suggests_everywhere: guide.suggests_everywhere } });
    }
  };
  const put = (actorId: string, cardId: string, memoryIds: readonly string[]) => {
    const there = live(actorId), card = need(there, cardId, "card"), at = ports.now().toISOString();
    ports.ledger.transaction(() => {
      keep(actorId, there, card);
      for (const id of memoryIds) ports.ledger.file(actorId, cardId, id, at);
    });
  };

  return {
    view: (caller: MemoryCaller): MemoryCategory[] => view(caller.actor_id),
    /** The cards of a memory, for whoever may be told of it: an AI hears only of those that open to it. */
    of: (caller: MemoryCaller): ((memoryId: string) => string[]) => {
      const of = cardsOf(caller.actor_id);
      const there = live(caller.actor_id);
      return caller.person ? of : memoryId => of(memoryId).filter(id => opens(there.get(id)!, caller) !== "none");
    },
    /** How far a memory's cards let this reader at it: the most any one of them does. One on no card is as any other. `itself`: without what it rests on. */
    access: (caller: CardReader, itself?: "itself"): ((memoryId: string) => MemoryCardAccess) => {
      const there = live(caller.actor_id), of = cardsOf(caller.actor_id, there), asked = new Map<string, MemoryCardAccess>(), rests = itself || caller.person ? undefined : ports.rests?.(caller.actor_id);
      const onCards = (memoryId: string): MemoryCardAccess => {
        const cards = of(memoryId);
        if (!cards.length) return "usual";
        let most: MemoryCardAccess = "none";
        for (const id of cards) {
          const open = asked.get(id) ?? opens(there.get(id)!, caller);
          asked.set(id, open);
          if (open === "full") return "full";
          if (open === "usual") most = "usual";
        }
        return most;
      };
      let bound: readonly string[] | undefined, out: ReadonlySet<string> | undefined;
      /** Whether this reader is given what a pattern rests on, too. What the person has it in use without is only not told to whom its card is closed. */
      const given = (id: string) => { if ((out ??= ports.keptOut?.(caller) ?? new Set()).has(id)) return false; const { spaces, kind } = lastKnownOf(ports.ledger, caller.actor_id, id, ports.now()); return usedIn(spaces, bound ??= caller.spaces ?? ports.bindable?.(caller) ?? []) && readableBy(caller, { kind, spaces, plugin_id: null }, onCards(id)); };
      return memoryId => { const on = rests?.(memoryId); return on === false || on && (!on.needs.every(given) || on.excused.some(id => onCards(id) === "none")) ? "none" : onCards(memoryId); };
    },
    /** Whether any card is open to this reader in full: a plugin the person let into one. */
    inFull: (caller: Pick<MemoryCaller, "actor_id" | "consumer" | "plugin_id" | "for_plugin">): boolean =>
      reachesPlugin(caller) && [...live(caller.actor_id).values()].some(card => !!card.parent && opens(card, caller) === "full"),
    /** The directory for an AI, from what it may read here (`items`): a card with nothing for it is not named at all. */
    directory: (caller: MemoryCaller, items: readonly Pick<MemoryItem, "cards">[]): { cards: MemoryCardLine[]; unfiled: number } => {
      const there = live(caller.actor_id), count = new Map<string, number>();
      for (const item of items) for (const id of item.cards) count.set(id, (count.get(id) ?? 0) + 1);
      return { unfiled: items.filter(item => !item.cards.length).length, cards: [...there.values()].filter(card => count.has(card.card_id)).map(card =>
        ({ card_id: card.card_id, category: there.get(card.parent!)!.name, name: card.name, open_when: card.model.open_when, count: count.get(card.card_id)! })) };
    },
    /** The cards every round is given what is on, as the person has them now: none once they removed it or switched that off. */
    always: (actorId: string): ReadonlySet<string> => new Set([...live(actorId).values()].filter(card => card.parent && card.always).map(card => card.card_id)),
    /** The cards that hold for work in this plugin: those it brings, as they stand now, and those that hold in any work. */
    forWorkIn: (caller: MemoryCaller, pluginId: string | undefined): ReadonlySet<string> => {
      const there = live(caller.actor_id);
      return new Set([...there.values()].filter(card => card.parent && (card.always || pluginId !== undefined && (card.from ?? there.get(card.parent)?.from)?.provider_id === pluginId)).map(card => card.card_id));
    },
    /**
     * The cards this AI may file on, for it to choose from. One the person made or reworded is named only where something on it may be read
     * here or nothing is on it yet: otherwise its name would tell this project of another.
     */
    places: (caller: MemoryCaller, items: readonly Pick<MemoryItem, "cards">[]): MemoryCardPlace[] => {
      const there = live(caller.actor_id), here = new Set(items.flatMap(item => item.cards)), used = new Set([...ports.ledger.filed(caller.actor_id).values()].flat());
      const words = new Set(ports.ledger.cards(caller.actor_id).filter(row => !row.brought || row.set.name || row.set.keeps !== undefined || row.set.open_when !== undefined).map(row => row.id));
      return [...there.values()].flatMap(card => {
        const category = card.parent ? there.get(card.parent)! : undefined;
        if (!category || !card.ai_adds || opens(card, caller) === "none") return [];
        if ((words.has(card.card_id) || words.has(category.card_id)) && used.has(card.card_id) && !here.has(card.card_id)) return [];
        return [{ card_id: card.card_id, category: category.name, name: card.name, keeps: card.model.keeps }];
      });
    },
    /** The categories a card may be added to for what is kept here, told apart as `places` does. */
    categories: (caller: MemoryCaller, items: readonly Pick<MemoryItem, "cards">[]): { category_id: string; name: string; keeps: string }[] => {
      const there = live(caller.actor_id), of = (cards: readonly string[]) => new Set(cards.flatMap(id => there.get(id)?.parent ?? []));
      const here = of(items.flatMap(item => item.cards)), used = of([...ports.ledger.filed(caller.actor_id).values()].flat());
      const theirs = new Set(ports.ledger.cards(caller.actor_id).filter(row => !row.brought || row.set.name || row.set.keeps !== undefined || row.set.open_when !== undefined).map(row => row.id));
      return [...there.values()].flatMap(one => one.parent || !one.ai_adds || opens({ card_id: one.card_id, category_id: one.card_id }, caller) === "none" || theirs.has(one.card_id) && used.has(one.card_id) && !here.has(one.card_id) ? [] : [{ category_id: one.card_id, name: one.name, keeps: one.model.keeps }]);
    },
    /** At night, a card for what fits none (decision 145), or the one of that name there already. Undefined: its category is gone, or its words may not be kept. */
    madeFor: async (caller: MemoryCaller, card: MemoryProposedCard, id: string): Promise<{ card_id: string; made: boolean } | undefined> => {
      const words = guided(card);
      await screenWords(caller, [words.name, words.keeps, words.open_when], "Memory card carries a provider key");
      const category = live(caller.actor_id).get(card.category_id), same = category && [...live(caller.actor_id).values()].find(one => one.parent === category.card_id && one.name === words.name);
      if (!category || category.parent) return undefined;
      // One the person lets no AI add to takes nothing here either.
      if (same) return same.ai_adds ? { card_id: same.card_id, made: false } : undefined;
      add(caller.actor_id, category, `${OWN}${id}`, words);
      return { card_id: `${OWN}${id}`, made: true };
    },
    /** The card something newly kept goes on, and whether the person had it used everywhere from there. Undefined: unfiled. */
    chosen: (caller: MemoryCaller, cardId: string | null | undefined): { card_id: string; everywhere: boolean } | undefined => {
      const card = cardId ? live(caller.actor_id).get(cardId) : undefined;
      if (!card?.parent || !caller.person && (!card.ai_adds || opens(card, caller) === "none")) return undefined;
      return { card_id: card.card_id, everywhere: card.everywhere };
    },
    file: put,
    has: (actorId: string, cardId: string): boolean => !!live(actorId).get(cardId)?.parent,
    /** What the person put on a card, or took off one, is where they want it, and a card they reworded is theirs: nothing at night changes that. */
    placed: (actorId: string): ReadonlySet<string> => new Set(ports.ledger.prefsNotes(actorId, PLACED).map(one => one.name)),
    /** What is on it stays there at night: on another card it would be read by whom the person closed this one to. */
    closed: (actorId: string, cardId: string): boolean => { const card = live(actorId).get(cardId); return !!card?.parent && port.closed(card); },
    /** At night: from the card it is on, if any, to this one. */
    move: (actorId: string, cardId: string, memoryId: string, from: string | undefined): void => ports.ledger.transaction(() => {
      put(actorId, cardId, [memoryId]);
      if (from) ports.ledger.unfile(actorId, from, memoryId);
    }),
    /** The person takes back what a night put on a card. What they have moved since stays there. */
    unmove: (actorId: string, { card_id, memory_ids, from, made }: Extract<MemoryUndoPlan, { action: "unfile" }>): void => ports.ledger.transaction(() => {
      const there = live(actorId), filed = ports.ledger.filed(actorId), at = ports.now().toISOString();
      for (const id of memory_ids) if (filed.get(id)?.includes(card_id)) {
        ports.ledger.unfile(actorId, card_id, id);
        const before = there.get(from[id] ?? "");
        if (before?.parent) ports.ledger.file(actorId, before.card_id, id, at);
        ports.ledger.savePrefsNote(actorId, PLACED, id, {});
      }
      const card = there.get(card_id);
      if (made && card && !ports.ledger.prefsNote(actorId, PLACED, card_id) && ![...ports.ledger.filed(actorId).values()].some(on => on.includes(card_id))) ports.ledger.saveCard(actorId, { ...rowOf(actorId, card), removed: true });
    }),
    /** A card an AI would add beside one it may file on. Nothing is made: it goes with a suggestion, for the person to accept. */
    proposed: (caller: MemoryCaller, card: { beside: string } & GuideWords): MemoryProposedCard => {
      const beside = live(caller.actor_id).get(card.beside);
      if (!beside?.parent || !caller.person && (!beside.ai_adds || opens(beside, caller) === "none")) throw memoryErrors.not_found("Memory card not found", { key: "workbench.memory.error.card-missing" });
      return { category_id: beside.parent, ...guided(card) };
    },
    /**
     * The card of a suggestion being accepted; `make` writes it, with what else the acceptance records. It takes the suggestion's id, so that a
     * repeat makes no second one. Undefined: its category is gone, and the memory is unfiled.
     */
    accepted: (actorId: string, card: MemoryProposedCard, suggestionId: string): { card_id: string; everywhere: boolean; make(): void } | undefined => {
      const there = standing(actorId), category = there.get(card.category_id), id = `${OWN}${suggestionId}`;
      if (!category || category.removed || category.parent) return undefined;
      return { card_id: id, everywhere: category.everywhere, make: () => { if (!there.has(id)) add(actorId, category, id, wordsOf(card)); } };
    },
    /** The categories a package carries: those holding something in it, and all the person made. */
    pack: (caller: MemoryCaller, used: ReadonlySet<string>): MemoryPackedCategory[] => view(caller.actor_id).flatMap(category => {
      const cards = category.cards.filter(card => used.has(card.card_id) || card.card_id.startsWith(OWN));
      return cards.length || category.category_id.startsWith(OWN) ? [{ category_id: category.category_id, ...wordsOf(category), cards: cards.map(card => ({ card_id: card.card_id, ...wordsOf(card) })) }] : [];
    }),
    /** Makes what a package names and is not here, as the person's own under the same ids. What they removed here stays removed. The cards there are then. */
    unpack: async (caller: MemoryCaller, categories: readonly MemoryPackedCategory[]): Promise<ReadonlySet<string>> => {
      await screenWords(caller, categories.flatMap(category => [category.name, category.keeps, category.open_when,
        ...category.cards.flatMap(card => [card.name, card.keeps, card.open_when])]), "Imported card carries a provider key");
      const actorId = caller.actor_id, known = standing(actorId), at = ports.now().toISOString();
      ports.ledger.transaction(() => {
        for (const category of categories) {
          if (!known.has(category.category_id)) ports.ledger.saveCard(actorId, { kind: "category", id: category.category_id, parent: null, at, set: wordsOf(category) });
          for (const card of category.cards) if (!known.has(card.card_id)) ports.ledger.saveCard(actorId, { kind: "card", id: card.card_id, parent: category.category_id, at, set: wordsOf(card) });
        }
      });
      return new Set([...live(actorId).values()].filter(one => one.parent).map(one => one.card_id));
    },
    change: async (caller: MemoryCaller, request: MemoryCardChange, readable: (ids: readonly string[]) => void): Promise<MemoryCardChangeResult> => {
      personOnly(caller, "Only the person can change memory cards");
      const actorId = caller.actor_id, there = standing(actorId), at = ports.now().toISOString();
      const done = (id: string | null): MemoryCardChangeResult => ({ id, categories: view(actorId) });
      switch (request.action) {
        case "add-category": {
          const words = guided(request);
          await screenWords(caller, [words.name, words.keeps, words.open_when], "Memory category carries a provider key");
          const id = `${OWN}${ports.newId()}`;
          ports.ledger.saveCard(actorId, { kind: "category", id, parent: null, at, set: words });
          return done(id);
        }
        case "add-card": {
          const category = need(live(actorId), request.category_id, "category"), words = guided(request);
          await screenWords(caller, [words.name, words.keeps, words.open_when], "Memory card carries a provider key");
          const current = need(live(actorId), category.card_id, "category"), id = `${OWN}${ports.newId()}`;
          add(actorId, current, id, words);
          return done(id);
        }
        case "edit": {
          const one = need(there, request.id);
          if (one.removed) throw memoryErrors.not_found("Memory card not found", { key: "workbench.memory.error.card-missing" });
          const words: Partial<GuideWords> = { ...(request.name === undefined ? {} : { name: named(request.name) }), ...(request.keeps === undefined ? {} : { keeps: line(request.keeps) }),
            ...(request.open_when === undefined ? {} : { open_when: line(request.open_when) }) };
          await screenWords(caller, [words.name, words.keeps, words.open_when], "Memory card carries a provider key");
          const current = need(standing(actorId), request.id);
          if (current.removed) throw memoryErrors.not_found("Memory card not found", { key: "workbench.memory.error.card-missing" });
          const row = rowOf(actorId, current), { ...set } = row.set;
          // Put back to what its plugin says, it is the plugin's words again, in whatever language the page is in.
          for (const key of ["name", "keeps", "open_when"] as const) if (words[key] !== undefined) if (current.from && words[key] === current.said[key]) delete set[key]; else set[key] = words[key];
          ports.ledger.saveCard(actorId, { ...row, set: { ...set, ...(request.everywhere === undefined ? {} : { everywhere: request.everywhere }), ...(request.ai_adds === undefined ? {} : { ai_adds: request.ai_adds }), ...(request.always === undefined || !current.parent ? {} : { always: request.always }) } });
          ports.ledger.savePrefsNote(actorId, PLACED, current.card_id, {});
          return done(current.card_id);
        }
        case "remove": case "restore": {
          const one = need(there, request.id), { removed: _removed, ...row } = rowOf(actorId, one);
          ports.ledger.saveCard(actorId, request.action === "remove" ? { ...row, removed: true } : row);
          return done(one.card_id);
        }
        case "file": case "unfile": {
          const card = need(live(actorId), request.id, "card").card_id, ids = request.memory_ids ?? [];
          readable(ids);
          if (request.action === "file") put(actorId, card, ids);
          else ports.ledger.transaction(() => { for (const id of ids) ports.ledger.unfile(actorId, card, id); });
          for (const id of ids) ports.ledger.savePrefsNote(actorId, PLACED, id, {});
          return done(card);
        }
      }
    },
  };
}
export type MemoryCardsApi = ReturnType<typeof createMemoryCards>;
