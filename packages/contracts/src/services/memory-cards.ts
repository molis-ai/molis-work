/**
 * Where the person's memories are kept to be found again (116-3, decision 122): categories hold cards, cards hold memories. A memory can be on
 * several cards and stays one memory; on none it is unfiled, which is only the absence of a card. A card says what it is about and when to
 * open it, never what is on it.
 */

/** 近期未使用: not looked at for this long, a memory is folded away on the page; an AI is still given it. */
export const MEMORY_FOLDED_AFTER_DAYS = 14;

/** What says what a card is for, and what goes for memories newly put on it. A category's are where a card added to it starts. */
export interface MemoryCardGuide {
  name: string;
  /** What belongs here, one line. New memories are filed by it. */
  keeps: string;
  /** When to open it, one line. An AI decides by it whether to look inside. */
  open_when: string;
  /** What is newly filed here is used everywhere: the person's standing choice, off until they make it. What is already here stays as it is. */
  everywhere: boolean;
  /** Whether an AI may file here by itself. Off, what it would file stays unfiled. */
  ai_adds: boolean;
}

/** Who brought a category. `installed: false`: the plugin is gone and the category is the person's own from then on. */
export interface MemoryCategoryOrigin { provider_id: string; name: string; installed: boolean }

export interface MemoryCard extends MemoryCardGuide {
  /** `<provider>/<category_id>/<card_id>` for one a plugin brought, `own/<uuid>` for the person's. Compared whole, never taken apart by a reader. */
  card_id: string;
  category_id: string;
  /** Its plugin suggests that what is filed here be used everywhere. Only a suggestion: it switches nothing on. */
  suggests_everywhere: boolean;
  /** What is on it is given to every round from its start, not left for the AI to look up (decision 152). The person's switch on any card. */
  always: boolean;
}
export interface MemoryCategory extends MemoryCardGuide {
  category_id: string;
  suggests_everywhere: boolean;
  /** Null: the person made it. */
  from: MemoryCategoryOrigin | null;
  cards: MemoryCard[];
}

/** One line of the directory an AI is given: a card with something it may read here. Its name and guide only, nothing that is on it. */
export interface MemoryCardLine { card_id: string; category: string; name: string; open_when: string; count: number }
/** A card an AI may file on, and what belongs there. */
export interface MemoryCardPlace { card_id: string; category: string; name: string; keeps: string }

/** A card an AI suggests with a memory it suggests: made only when the person accepts that suggestion. */
export interface MemoryProposedCard { category_id: string; name: string; keeps: string; open_when: string }

/** The card id that stands for no card: `memory.list` opens what is unfiled with it. */
export const MEMORY_UNFILED = "unfiled";

/** One change the person makes to their categories and cards. Each action names what it needs; anything else is ignored. */
export interface MemoryCardChange {
  /**
   * `add-category`: `name`, and `keeps` and `open_when` if said. `add-card`: `category_id`, `name`, `keeps`. `edit`: `id` of a card or category,
   * and only what changes. `remove`: what was on `id` stays on the other cards it is on, or is unfiled; `restore` brings it back with what was
   * on it. `file`, `unfile`: `memory_ids` on `id`.
   */
  action: "add-category" | "add-card" | "edit" | "remove" | "restore" | "file" | "unfile";
  id?: string;
  category_id?: string;
  name?: string;
  keeps?: string;
  open_when?: string;
  everywhere?: boolean;
  ai_adds?: boolean;
  /** `edit` of a card. */
  always?: boolean;
  memory_ids?: string[];
}
export interface MemoryCardChangeResult { id: string | null; categories: MemoryCategory[] }

/** Who opens a card (谁会翻), beside the reader's own switch in 谁能用. */
export interface MemoryCardReader {
  /** `assistant`, or a plugin's UUID. */
  reader: string;
  name: string;
  opens: boolean;
  /** Why: its own category; asked for when it was installed, with its reason; as any other AI; or the person's own choice. */
  because: "own" | "asked" | "usual" | "person";
  reason: string | null;
}

/**
 * How far a card opens to a reader: `full` hands over everything on it; `usual` what this reader is given without any card (a plugin's AI:
 * preferences, conventions and this project's facts and experiences); `none` nothing.
 */
export type MemoryCardAccess = "full" | "usual" | "none";

/** One category or card as the ledger keeps it: only what the person made, changed or put something on. No words of a memory. */
export interface MemoryCardRow {
  kind: "category" | "card";
  id: string;
  /** A card's category. */
  parent: string | null;
  at: string;
  /** The person's own words and choices; what is absent is still its plugin's. */
  set: Partial<MemoryCardGuide & Pick<MemoryCard, "always">>;
  removed?: true;
  /** What its plugin said when something was last put there: what stays once the plugin is gone. Absent on the person's own. */
  brought?: { provider_id: string; provider: string; name: string; keeps: string; open_when: string; suggests_everywhere: boolean };
}

/** A category as a memory package carries it: what it and its cards are for, never what is on them. */
export interface MemoryPackedCategory { category_id: string; name: string; keeps: string; open_when: string; cards: Array<{ card_id: string; name: string; keeps: string; open_when: string }> }

/** One memory in a list of the person's own, as a row says it. */
export interface MemoryBoardRow {
  memory_id: string; version: number; text: string; cards: string[]; spaces: string[];
  kind: string; source: string; basis: string | null; state: "active" | "disabled"; state_reason: string | null; expires_at: string | null; check_first?: true; always?: true; looked_at: string | null;
  character: { id: string; title: string } | null;
  /** The person's own sentence it rests on, for finding it by what they said. */
  said: string | null;
  /** AI 归纳 (`MemoryItem.pattern`). */
  pattern?: { rests_on: string[] };
}
/** A list read and an individual reply show the same fields of the same revision. */
export function memoryBoardRow(item: import("./memory.js").MemoryItem): MemoryBoardRow {
  const { memory_id, version, text, cards, spaces, kind, source, basis, state, state_reason, expires_at, pattern, check_first, always, looked_at } = item;
  return { memory_id, version, text, cards, spaces, kind, source, basis, state, state_reason, expires_at, pattern, check_first, always, looked_at,
    character: item.character_id ? { id: item.character_id, title: item.character_title ?? "" } : null,
    said: item.evidence.find(one => one.kind === "said")?.text ?? null };
}
/** The 「记忆」 page in one read: every category with its cards, every memory as a row, and what waits for the person. */
export interface MemoryBoard {
  categories: MemoryCategory[];
  rows: MemoryBoardRow[];
  /** Null: they could not be read, which is not the same as none. */
  waiting: import("./memory.js").MemoryCandidate[] | null;
  projects: { project_id: string; display_name: string }[];
  /** The person's own Characters, for whom a memory can be kept. Null: they could not be read just now. */
  characters: { id: string; title: string }[] | null;
}
/** 谁能用: one that reads memories, and what of them it opens. */
export interface MemoryReaderCards {
  reader: string;
  name: string;
  /** The categories with a card it opens, by name. */
  opens: string[];
  /** The cards it does not open. */
  closed: string[];
  /** Set for one with no AI of its own, whose prompts go by a card of the person's and nothing else: the names of those open to it. */
  only?: string[];
}
/** What was asked of the model in one night. `put_off`: the person allows no more, and there was something left. `failed`: the last question had no answer. */
export interface MemoryNightCalls { night: string; calls: number; put_off?: true; failed?: { code: string; text_key?: string } }
/** 「整理过的」: what changed without the person, each with its way back, and the two that say the same or disagree. */
export interface MemoryTidied {
  changes: import("./memory.js").MemoryChange[];
  pairs: import("./memory.js").MemoryPair[];
  last_upkeep: import("./memory.js").MemoryUpkeepReport | null;
  /** `failed`: why, in words. */
  asked: Omit<MemoryNightCalls, "failed"> & { failed?: string } | null;
}
/** 无痕, chosen for one conversation: nothing said in it is kept, and with `no_earlier` its AI is given nothing kept before. */
export interface MemoryConversation { incognito: boolean; no_earlier: boolean }
/** What a conversation kept or changed without the person doing it, the latest first, and where that conversation is. */
export interface MemoryKeptHere { kept: import("./memory.js").MemoryKept[]; place: { project_id: string | null; title?: string } }
/** What one conversation did with memories. */
export interface MemoryRound {
  /** Those its answers were given, the latest first. */
  used: string[];
  /** Those noted from it, which are on the page like any other. */
  noted: string[];
  /** Those kept for this conversation alone: on no page but here, so with their words. */
  own: { memory_id: string; text: string }[];
  /** Its AI, with the cards it may not open. */
  reader: MemoryReaderCards;
  conversation: MemoryConversation;
}
