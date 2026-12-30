import type { TextRef } from "./ui-surface-types.js";

/**
 * A plugin's `memory` in its Manifest (116-3, decision 122): the categories and cards it brings for the person's memory, and the categories
 * of others its AI asks to read. Both are a starting point. The person renames, rewords, extends or deletes what a plugin brought, and what
 * they changed is theirs. A category or card never holds a memory's content, only what it is about.
 */
export interface PluginMemoryDeclaration {
  readonly categories?: readonly MemoryCategoryDeclaration[];
  /**
   * Categories of another plugin, or of a platform part, that this plugin's own AI asks to read. Its own need no entry. The person sees each
   * one with its reason before the install, and can close it again in the settings at any time.
   */
  readonly reads?: readonly MemoryCategoryRead[];
}

/** What says what a category or a card is for. The model reads the English, the person reads the localized text. */
interface MemoryGuide {
  /** Its name, one line. */
  readonly name: string;
  /** Localized name; falls back to `name`. */
  readonly name_text?: TextRef;
  /** What belongs here, one line in English. New memories are filed by it. */
  readonly keeps: string;
  /** Localized `keeps`; falls back to it. */
  readonly keeps_text?: TextRef;
  /** When to open it, one line in English. The model decides by it whether to read what is inside. */
  readonly open_when: string;
  /** Localized `open_when`; falls back to it. */
  readonly open_when_text?: TextRef;
  /**
   * Suggests that what is filed here apply in every project. The person sees the suggestion and chooses; until they do, a memory applies only
   * where it was noted.
   */
  readonly suggested_scope?: "everywhere";
}

export interface MemoryCategoryDeclaration extends MemoryGuide {
  /** Stable within the plugin: lower-case letters, digits and `-`, starting with a letter. What the person files is kept under it. */
  readonly category_id: string;
  /** The cards it starts with. The category's own guide is the default for the cards the person adds. */
  readonly cards?: readonly MemoryCardDeclaration[];
}

export interface MemoryCardDeclaration extends MemoryGuide {
  /** Stable within its category, spelled like `category_id`. */
  readonly card_id: string;
}

export interface MemoryCategoryRead {
  /** Whose category it is: a plugin's UUID, or a platform part's id (`system.assistant`). */
  readonly provider_id: string;
  readonly category_id: string;
  /** Why this plugin wants it, one line: what the person agrees to. */
  readonly reason: string;
  /** Localized reason; falls back to `reason`. */
  readonly reason_text?: TextRef;
}

/** One card a prompt goes by (`PromptDeclaration.memory_cards`): the person's preferences and conventions on it, and nothing else of the category. */
export interface MemoryCardRead extends MemoryCategoryRead {
  readonly card_id: string;
}
