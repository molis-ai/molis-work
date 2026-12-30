/** SKILL.md delimiters shared by declaration parsing and the read-only Markdown view. */
export const FRONTMATTER = /^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;

export const FIELD = /^([A-Za-z_][A-Za-z0-9_-]*):(?:[ \t]+(.*))?$/u;

/**
 * Strips a leading YAML frontmatter block (`---\nkey: value\n---`) while preserving Markdown content
 * that begins with a horizontal rule (`---\n\n# Heading`, SKL-41-2-AU-07).
 * Only for an installed package's SKILL.md: what the person wrote is their text as it is, so a caller never passes it here (decision 91).
 */
export function stripSkillFrontmatter(markdown: string): string {
  const match = FRONTMATTER.exec(markdown);
  if (!match) return markdown;
  const lines = match[1]!.split(/\r?\n/u);
  if (!lines[0]?.trim()) return markdown;
  let hasField = false;
  let inField = false;
  for (const line of lines) {
    if (!line.trim()) {
      if (!hasField) return markdown;
      continue;
    }
    if (/^\s*#/u.test(line)) continue;
    if (FIELD.test(line)) {
      hasField = true;
      inField = true;
      continue;
    }
    if (inField && /^[ \t]+(?:- |\S)/u.test(line)) continue;
    return markdown;
  }
  return hasField ? markdown.slice(match[0].length).replace(/^(?:\r?\n)+/u, "") : markdown;
}
