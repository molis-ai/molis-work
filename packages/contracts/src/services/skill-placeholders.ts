// The placeholders a general Skill writes, apart from the rest of `services/skills` so a page that only replaces them carries no
// action definitions (batch 42). `services/skills` re-exports it. The pattern itself is not exported: a global expression keeps its
// `lastIndex` between callers.

/** A connector-category placeholder a general Skill writes (`~~project tracker`, `~~项目管理工具`): what a copy replaces with the person's own. */
// Compound names spelled with spaces are the category aliases in ASC-38. Other multi-word tokens use hyphens.
const SKILL_PLACEHOLDER_PATTERN = /~~(?:(?:project tracker|knowledge base|office suite)(?![a-zA-Z0-9])|[^\s~`*_，。、；：！？,.;:!?()（）[\]【】<>「」"']+)/gu;
/** The distinct placeholders a text still has, in the order they first appear. */
export function skillPlaceholders(text: string): string[] {
  return [...new Set(text.match(SKILL_PLACEHOLDER_PATTERN) ?? [])];
}
