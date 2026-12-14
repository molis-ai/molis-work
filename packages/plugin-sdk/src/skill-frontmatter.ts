import type { AgentSkillDeclaration, PluginMethodDeclaration, SkillAppliesTo, SkillResourceDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { refuseDeclarations } from "./declaration-problems.js";
import { inspectSkillDeclarations, skillBodyPath } from "./skill-declarations.js";
import { cutHead } from "./whole-units.js";

// A SKILL.md's frontmatter turned into its Skill declaration, for author tools (CLI `pack` of a Skill pack) and Skills import
// (specs/skill-packs/contract-design.md §4.1). The Host reads only the Manifest, never frontmatter.

const FRONTMATTER = /^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;
const FIELD = /^([A-Za-z_][A-Za-z0-9_-]*):(?:[ \t]+(.*))?$/u;
/** The longest `summary`, as `inspectSkillDeclarations` counts it. */
const SUMMARY_UNITS = 300;
/** The keys this reading takes. Each is written with underscores, as in the declaration: `argument-hint` is not `argument_hint`. */
const KEYS = new Set(["name", "summary", "description", "when_to_use", "when_not_to_use", "applies_to", "user_invocable", "argument_hint", "native_only_reason", "tools", "connector_categories"]);
/** The keys whose value is the author's own words: a plain value is kept whole, ` #` included (decision 91). The others are identifiers, flags and numbers, where a ` #` starts a YAML comment. */
const WORDS = new Set(["summary", "description", "when_to_use", "when_not_to_use", "argument_hint", "native_only_reason"]);

type Scalar = string | boolean;
type Value = Scalar | Scalar[];

export interface SkillFrontmatterOptions {
  /** The files under `references/`, `scripts/`, `assets/`, with their sizes and digests, as the packer measured them. */
  resources?: SkillResourceDeclaration[];
  /**
   * Who the Skill is for when its frontmatter writes no `applies_to`: the person's choice at an import (spec §9, 2026-11-08). A
   * frontmatter that writes one keeps its own; without either the declaration is refused, as before.
   */
  applies_to?: SkillAppliesTo;
}

/**
 * The declaration a SKILL.md says it is. `name` is the Skill's id (as in a Skills folder) and its name; `summary` is the frontmatter's,
 * else the head of `description`; `description`, `when_to_use`, `when_not_to_use`, `applies_to`, `user_invocable`, `argument_hint`,
 * `native_only_reason`, `tools` and `connector_categories` are taken as written; `body` is always `skills/<id>/SKILL.md`. Other keys are left to the tools
 * that wrote them. The frontmatter is the flat subset Skills folders use: per line `key: value`, where a value is plain text, a quoted
 * string, `true`/`false` or a one-line `[a, b]` list; a nested or multi-line value is refused, not guessed. Plain text is kept as
 * written (decision 91): `007` stays `007`, and in the author's words (`description`,
 * `summary`, `when_to_use`, `when_not_to_use`, `argument_hint`, `native_only_reason`) a ` #` is part of the text (`see #12`), not a
 * comment dropped unseen; there a comment goes after a quoted value or on a line of its own. In the other keys (identifiers, flags,
 * numbers, lists) a ` #` starts a comment, as in YAML. A key this
 * reading takes is read only as the declaration spells it: written with hyphens (`argument-hint`, `user-invocable`) it is refused with
 * the spelling to use, not read as the other and not dropped unseen (batch 08, 08-8: only the current spelling is read). The result
 * passes the same check as Manifest `methods` (so `description` must be written, and `applies_to` written or given), or the call is refused with `plugin.declaration_invalid` and its `details.problems`.
 */
export function skillDeclarationFromFrontmatter(markdown: string, options: SkillFrontmatterOptions = {}): PluginMethodDeclaration {
  return readSkillHeader(markdown, options).declaration;
}

/** Parse once for folder imports, where the caller also needs to know whether the author chose a scene. */
export function readSkillHeader(markdown: string, options: SkillFrontmatterOptions, resourcesFor?: (id: string) => SkillResourceDeclaration[]) {
  const fields = frontmatterFields(markdown);
  const skill_id = fields.get("name");
  if (typeof skill_id !== "string") refuseDeclarations([{ reason: "SKILL.md 的 frontmatter 要有 name（Skill 的标识）" }]);
  const text = (key: string) => { const value = fields.get(key); return value === undefined ? undefined : String(value); };
  const description = text("description"), summary = text("summary") ?? (description === undefined ? undefined : cutHead(description, SUMMARY_UNITS));
  const resources = resourcesFor?.(skill_id) ?? options.resources;
  const declaration: AgentSkillDeclaration = {
    skill_id, name: skill_id, summary: summary ?? "",
    tools: listOf(fields.get("tools")) ?? [],
    ...optional("description", description), ...optional("when_to_use", text("when_to_use")), ...optional("when_not_to_use", text("when_not_to_use")),
    ...optional("applies_to", (fields.get("applies_to") as AgentSkillDeclaration["applies_to"]) ?? options.applies_to),
    ...optional("user_invocable", fields.get("user_invocable") as boolean | undefined), ...optional("argument_hint", text("argument_hint")),
    ...optional("native_only_reason", text("native_only_reason")),
    body: skillBodyPath(skill_id),
    ...optional("resources", resources?.length ? resources.map(resource => ({ ...resource })) : undefined),
    ...optional("connector_categories", listOf(fields.get("connector_categories"))),
  };
  const problems = inspectSkillDeclarations([declaration]);
  if (problems.length) refuseDeclarations(problems.map(problem => ({ ...problem, path: problem.path ?? skillBodyPath(skill_id) })));
  // The check above refuses a declaration without `description` or `applies_to` (written, or given in `options`).
  return { declaration: declaration as PluginMethodDeclaration, applies_to_written: fields.has("applies_to") };
}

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

function optional<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
  return value === undefined ? {} : { [key]: value } as Record<K, V>;
}

function listOf(value: Value | undefined): string[] | undefined {
  return value === undefined ? undefined : (Array.isArray(value) ? value : [value]).map(String);
}

/** The frontmatter's keys and values; a line that is not one `key: value` is refused with its line number. */
function frontmatterFields(markdown: string): Map<string, Value> {
  const block = FRONTMATTER.exec(markdown)?.[1];
  if (block === undefined) refuseDeclarations([{ reason: "SKILL.md 要以 --- 包起的 frontmatter 开头" }]);
  const fields = new Map<string, Value>();
  for (const [index, line] of block.split(/\r?\n/u).entries()) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const match = FIELD.exec(line), raw = match?.[2], value = raw === undefined ? undefined : valueOf(raw, WORDS.has(match![1]!));
    if (!match || value === undefined) refuseDeclarations([{ reason: `SKILL.md 的 frontmatter 第 ${index + 2} 行${match && raw?.trim() ? unread(match[1]!, raw) : "要写成一行的 key: value（不支持嵌套和多行值）"}` }]);
    const spelled = match[1]!.replaceAll("-", "_");
    if (spelled !== match[1] && KEYS.has(spelled)) refuseDeclarations([{ reason: `SKILL.md 的 frontmatter 第 ${index + 2} 行的 ${match[1]} 要写成 ${spelled}（只认下划线的写法）` }]);
    fields.set(match[1]!, value);
  }
  return fields;
}

/** Why `valueOf` did not read a value that is there, by how it opens: words as the author meant them can be another kind of YAML. */
function unread(key: string, raw: string): string {
  const start = raw.trim()[0]!, quote = "要保留原话，请用引号包起来";
  if (start === "[") return `的 ${key} 以 [ 开头会按一行列表读，但这一行读不成列表；${quote}`;
  if (start === "\"" || start === "'") return `的 ${key} 引号写法读不出：引号要配对，后面只能接 # 注释`;
  return `的 ${key} 以 ${start} 开头在 YAML 里另有含义（多行、嵌套或引用写法），这里不支持；${quote}`;
}

/** One value: a quoted string, a one-line list of scalars, or a plain scalar (words as written; otherwise any ` #` comment dropped). Undefined when it is none. */
function valueOf(raw: string, words: boolean): Value | undefined {
  const text = raw.trim();
  if (text.startsWith("[")) {
    const end = text.indexOf("]");
    if (end < 0 || !afterIsComment(text.slice(end + 1))) return undefined;
    const inner = text.slice(1, end).trim();
    const items = inner ? inner.split(",").map(item => scalarOf(item.trim())) : [];
    return items.some(item => item === undefined) ? undefined : items as Scalar[];
  }
  return scalarOf(text, words);
}

function scalarOf(text: string, words = false): Scalar | undefined {
  if (!text || text.startsWith("|") || text.startsWith(">") || text.startsWith("{") || text.startsWith("&") || text.startsWith("*")) return undefined;
  if (text.startsWith("\"")) {
    const end = closingQuote(text);
    if (end < 0 || !afterIsComment(text.slice(end + 1))) return undefined;
    try { return JSON.parse(text.slice(0, end + 1)) as string; } catch { return undefined; }
  }
  if (text.startsWith("'")) {
    const match = /^'((?:[^']|'')*)'(.*)$/u.exec(text);
    return match && afterIsComment(match[2]!) ? match[1]!.replaceAll("''", "'") : undefined;
  }
  const plain = words ? text : text.replace(/\s+#.*$/u, "").trim();
  return plain === "true" || plain === "false" ? plain === "true" : plain;
}

function closingQuote(text: string): number {
  for (let index = 1; index < text.length; index += 1) {
    if (text[index] === "\\") index += 1;
    else if (text[index] === "\"") return index;
  }
  return -1;
}

function afterIsComment(rest: string): boolean {
  return !rest.trim() || /^\s+#/u.test(rest);
}
