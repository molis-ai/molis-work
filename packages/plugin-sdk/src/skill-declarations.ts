import { isSkillAppliesTo, SKILL_LIMITS, SKILL_RESOURCE_FOLDERS, SKILL_TOOLS, type AgentSkillDeclaration, type PluginMethodDeclaration, type SkillResourceDeclaration, type SkillAppliesTo } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { CONTENT_PACKAGE_FILES, type PluginDeclarationProblem } from "@molis-ai/molis-work-contracts/platform/plugin";
import { quoted, validToken, refuseDeclarations } from "./declaration-problems.js";
import { createHash } from "node:crypto";
import { cutHead } from "./whole-units.js";

/** Who a Skill is for, as an author reads it (BL-b44-coding-scene-enum): the platform names no plugin. */
const APPLIES_TO_WORDS = "assistant, both, or a scene name a plugin declares in its Manifest (such as coding)";

// The checks a Skill declaration gets (specs/skill-packs/contract-design.md §4.2), in Manifest `methods`.
// `parsePluginManifest` is the caller; every problem names the Skill and, when there is one, the package file, so an author and
// the install preview see the whole list at once.

const SHA256 = /^[0-9a-f]{64}$/u;

const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/iu;

const RESOURCE_ROLES = Object.keys(SKILL_RESOURCE_FOLDERS) as Array<keyof typeof SKILL_RESOURCE_FOLDERS>;

/** Every key a method in Manifest `methods` may write; any other is refused by name, so a packaged method carries nothing unread (S-105). */
const METHOD_KEYS: ReadonlySet<string> = new Set<keyof PluginMethodDeclaration>([
  "skill_id", "name", "summary", "tools", "description", "when_to_use", "when_not_to_use", "applies_to", "user_invocable",
  "argument_hint", "native_only_reason", "body", "resources", "connector_categories",
]);

function validSkillId(value: unknown): value is string {
  return validToken(value) && value.length <= SKILL_LIMITS.skillIdChars;
}

/** Non-empty once trimmed and at most `limit` characters (code points, as a person counts them). */
function boundedText(value: unknown, limit: number): boolean {
  return typeof value === "string" && value.trim().length > 0 && [...value].length <= limit;
}

/** Where a Skill's body is in its package: `skills/<skill_id>/SKILL.md`, the only place it may be. */
export function skillBodyPath(skillId: string): string {
  return `${CONTENT_PACKAGE_FILES.skills}/${skillId}/${CONTENT_PACKAGE_FILES.body}`;
}

/** Why a package path is not a plain path inside the package: absolute, `..`, `.`, an empty segment, a drive, a backslash or NUL. */
export function packagePathProblem(path: unknown): string | null {
  if (typeof path !== "string" || !path) return "Path cannot be empty";
  if (path.includes("\\") || path.includes("\0")) return "Path cannot contain backslashes or null characters";
  if (path.startsWith("/") || /^[a-zA-Z]:/u.test(path)) return "Path must be relative to the package root, not absolute";
  if (path.split("/").some(part => !part || part === "." || part === "..")) return "Path cannot contain .., . or empty segments, and cannot escape the package root";
  return null;
}

/**
 * A Plugin's methods for other Agents (Manifest `methods`): each a declared, versionless Skill for business work, saying when to pick it
 * (`description`) and which built-in Agent may (`applies_to`). Both are required here and in no other place (SKP-08, SKC-03).
 */
export function inspectSkillDeclarations(methods: unknown): PluginDeclarationProblem[] {
  if (methods === undefined) return [];
  if (!Array.isArray(methods)) return [{ reason: "Skill declarations must be a list" }];
  const problems: PluginDeclarationProblem[] = [], seen = new Set<string>();
  for (const method of methods as PluginMethodDeclaration[]) {
    if (!method || typeof method !== "object" || !validSkillId(method.skill_id)) { problems.push({ reason: "Invalid skill declaration" }); continue; }
    const skill_id = method.skill_id;
    if (seen.has(skill_id)) problems.push({ skill_id, reason: `Skill is declared twice: ${skill_id}` });
    seen.add(skill_id);
    if (typeof method.name !== "string" || !method.name.trim()) problems.push({ skill_id, reason: `Skill ${skill_id} needs a name` });
    if (typeof method.summary !== "string" || !method.summary.trim()) problems.push({ skill_id, reason: `Skill ${skill_id} needs a description of when it applies` });
    if (!Array.isArray(method.tools) || method.tools.some(tool => !(SKILL_TOOLS as readonly string[]).includes(tool))) {
      problems.push({ skill_id, reason: `Skill ${skill_id} can only use business tools: ${SKILL_TOOLS.join(", ")}` });
    }
    for (const key of Object.keys(method)) if (!METHOD_KEYS.has(key)) problems.push({ skill_id, reason: `Skill ${skill_id} cannot declare ${quoted(key)}` });
    if (method.description === undefined) problems.push({ skill_id, reason: `Skill ${skill_id} needs description: when to use it` });
    if (method.applies_to === undefined) problems.push({ skill_id, reason: `Skill ${skill_id} needs applies_to: ${APPLIES_TO_WORDS}` });
    problems.push(...skillFieldProblems(method));
  }
  return problems;
}

/** The fields a Skill declaration added for Skill packs; the caller has checked `skill_id`. */
function skillFieldProblems(skill: AgentSkillDeclaration): PluginDeclarationProblem[] {
  const skill_id = skill.skill_id, problems: PluginDeclarationProblem[] = [];
  const say = (reason: string, path?: string) => problems.push({ skill_id, ...(path === undefined ? {} : { path }), reason: `Skill ${skill_id} ${reason}` });
  if (skill.applies_to !== undefined && !isSkillAppliesTo(skill.applies_to)) say(`applies_to can only be ${APPLIES_TO_WORDS}`);
  if (skill.user_invocable !== undefined && typeof skill.user_invocable !== "boolean") say("user_invocable can only be a boolean");
  if (skill.argument_hint !== undefined && (typeof skill.argument_hint !== "string" || !skill.argument_hint.trim())) say("argument_hint cannot be empty");
  if (skill.native_only_reason !== undefined && !boundedText(skill.native_only_reason, 512)) say("native_only_reason is limited to 1-512 characters");
  if (skill.description !== undefined && (typeof skill.description !== "string" || !skill.description.trim())) say("description cannot be empty");
  for (const key of ["when_to_use", "when_not_to_use"] as const) {
    if (skill[key] !== undefined && (typeof skill[key] !== "string" || !skill[key].trim())) say(`${key} cannot be empty`);
  }
  if (skill.body !== undefined && skill.body !== skillBodyPath(skill_id)) say(`must have its text at ${skillBodyPath(skill_id)}`, typeof skill.body === "string" ? skill.body : undefined);
  for (const reason of connectorCategoryProblems(skill.connector_categories)) say(reason);
  for (const problem of resourceProblems(skill_id, skill.resources)) say(problem.reason, problem.path);
  return problems;
}

function connectorCategoryProblems(categories: unknown): string[] {
  if (categories === undefined) return [];
  if (!Array.isArray(categories) || categories.some(category => !validToken(category)) || new Set(categories).size !== categories.length) {
    return ["connector_categories must be distinct lowercase categories (such as project-tracker)"];
  }
  return [];
}

function resourceProblems(skillId: string, resources: unknown): Array<{ path?: string; reason: string }> {
  if (resources === undefined) return [];
  if (!Array.isArray(resources)) return [{ reason: "resources must be a list" }];
  const problems: Array<{ path?: string; reason: string }> = [], seen = new Set<string>();
  for (const value of resources as unknown[]) {
    if (!value || typeof value !== "object" || Array.isArray(value)) { problems.push({ reason: "resource declarations must be objects" }); continue; }
    const resource = value as Partial<SkillResourceDeclaration>;
    const path = typeof resource.path === "string" ? resource.path : undefined;
    const escape = packagePathProblem(resource.path);
    if (escape) { problems.push({ ...(path === undefined ? {} : { path }), reason: `has a bad resource path: ${escape}` }); continue; }
    if (seen.has(path!)) problems.push({ path, reason: "resource path is repeated" });
    seen.add(path!);
    const role = resource.role;
    if (!role || !RESOURCE_ROLES.includes(role)) problems.push({ path, reason: `resource role can only be ${RESOURCE_ROLES.join(", ")}` });
    else if (!path!.startsWith(`${CONTENT_PACKAGE_FILES.skills}/${skillId}/${SKILL_RESOURCE_FOLDERS[role]}/`)) {
      problems.push({ path, reason: `${role} resources must be under ${CONTENT_PACKAGE_FILES.skills}/${skillId}/${SKILL_RESOURCE_FOLDERS[role]}/` });
    }
    if (typeof resource.media_type !== "string" || !MEDIA_TYPE.test(resource.media_type)) problems.push({ path, reason: "resources need a media type (such as text/markdown)" });
    if (typeof resource.bytes !== "number" || !Number.isSafeInteger(resource.bytes) || resource.bytes < 0 || resource.bytes > SKILL_LIMITS.fileBytes) {
      problems.push({ path, reason: `resource size must be an integer from 0 to ${SKILL_LIMITS.fileBytes} bytes` });
    }
    if (typeof resource.sha256 !== "string" || !SHA256.test(resource.sha256)) problems.push({ path, reason: "resource digest must be a lowercase hexadecimal SHA-256" });
  }
  return problems;
}

// The files Manifest `methods` declare, read from a signed package's files: each Skill's body at `skills/<skill_id>/SKILL.md` and each
// of its resources. A content package and a code package ship them the same way and are read by this one function
// (specs/skill-packs/contract-design.md §4); which other files each package may hold is the caller's.

/** One Skill's body as the package ships it, read and checked against its declaration. */
export interface PackagedSkillBody {
  skill_id: string;
  body: string;
}

/** What `readPackagedSkills` found: every declared path, each body that passed, and what did not. */
export interface PackagedSkills {
  /** Every body and resource path the declarations name: a package file outside these and the package's own files is not declared. */
  paths: ReadonlySet<string>;
  bodies: PackagedSkillBody[];
  problems: PluginDeclarationProblem[];
}

/**
 * Read each declared body and resource from `files` (SKC-03): a declared file must be there; a resource has its declared size and
 * digest; a body is non-empty UTF-8. The declarations have passed
 * `parsePluginManifest`, so their paths stay inside the package. Every problem names the Skill and the file.
 */
export function readPackagedSkills(methods: readonly AgentSkillDeclaration[], files: ReadonlyMap<string, Uint8Array>): PackagedSkills {
  const paths = new Set<string>(), bodies: PackagedSkillBody[] = [], problems: PluginDeclarationProblem[] = [];
  for (const skill of methods) {
    const say = (path: string, reason: string) => problems.push({ skill_id: skill.skill_id, path, reason });
    if (skill.body) {
      paths.add(skill.body);
      const bytes = files.get(skill.body);
      const body = bytes ? bodyText(bytes) : { reason: "Not found in the package" };
      if (typeof body === "string") bodies.push({ skill_id: skill.skill_id, body });
      else say(skill.body, body.reason);
    }
    for (const resource of skill.resources ?? []) {
      paths.add(resource.path);
      const bytes = files.get(resource.path);
      if (!bytes) say(resource.path, "Not found in the package");
      else if (bytes.length !== resource.bytes) say(resource.path, "size does not match the declaration");
      else if (createHash("sha256").update(bytes).digest("hex") !== resource.sha256) say(resource.path, "digest does not match the declaration");
    }
  }
  return { paths, bodies, problems };
}

/** A body is non-empty UTF-8, preserved verbatim for the reader. */
function bodyText(bytes: Uint8Array): string | { reason: string } {
  let body: string;
  try { body = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return { reason: "the text is not UTF-8" }; }
  if (!body.trim()) return { reason: "the text is empty" };
  return body;
}

// A SKILL.md's frontmatter turned into its Skill declaration, for author tools (CLI `pack` of a Skill pack) and Skills import
// (specs/skill-packs/contract-design.md §4.1). The Host reads only the Manifest, never frontmatter.

const FRONTMATTER = /^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;

const FIELD = /^([A-Za-z_][A-Za-z0-9_-]*):(?:[ \t]+(.*))?$/u;

/** The head of a value written on the lines under its key: `|` or `>`, how it is indented and what becomes of its last line breaks. */
const BLOCK = /^([|>])([1-9][+-]?|[+-][1-9]?)?[ \t]*(?:#.*)?$/u;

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
 * that wrote them. The frontmatter is the flat subset Skills folders use: `key: value`, where a value is plain text, a quoted string,
 * `true`/`false` or a `[a, b]` list, and may go on over the indented lines under its key (`|` keeps the lines, `>` folds them); a nested
 * value is refused, not guessed. Plain text is kept as written (decision 91): `007` stays `007`, and in the author's words (`description`,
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
  if (typeof skill_id !== "string") refuseDeclarations([{ reason: "SKILL.md frontmatter needs name (the Skill id)" }]);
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

interface FrontmatterField { line: number; key: string; raw: string; value: Value | undefined }

/**
 * The one walk over a frontmatter, for importing a Skill and for importing a Character's Skills: each `key: value`, whose value may go on
 * over the indented lines under it, as YAML writes it (`|` keeps the lines, `>` and plain or quoted text folds them). `stray` is the first
 * line that belongs to no key.
 */
function frontmatterLines(block: string): { fields: FrontmatterField[]; stray?: number } {
  const lines = block.split(/\r?\n/u), fields: FrontmatterField[] = [];
  let stray: number | undefined;
  for (let at = 0; at < lines.length;) {
    const line = lines[at]!, start = at++;
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const match = FIELD.exec(line);
    if (!match) { stray ??= start + 2; continue; }
    const key = match[1]!, raw = (match[2] ?? "").trim(), under: string[] = [];
    if (raw) while (at < lines.length && (!lines[at]!.trim() || /^[ \t]/u.test(lines[at]!))) under.push(lines[at++]!);
    const header = BLOCK.exec(raw);
    if (header) {
      const read = blockScalar(header[1]!, header[2] ?? "", under);
      fields.push({ line: start + 2, key, raw, value: read.text });
      if (read.left) stray ??= start + 3 + under.length - read.left;
      continue;
    }
    const quote = raw.startsWith("\"") || raw.startsWith("'") ? raw[0] : undefined;
    // Outside quotes a line of its own can be a comment, and one that reads as a key of its own says the value was not meant to go on: it is nested, or meant for the margin.
    const nested = quote ? -1 : under.findIndex(next => !next.trimStart().startsWith("#") && /:(?:\s|$)/u.test(next));
    if (nested >= 0) stray ??= start + 3 + nested;
    const more = under.filter((next, index) => quote !== undefined || !next.trimStart().startsWith("#") && (nested < 0 || index < nested)).map(next => next.trim());
    while (more.at(-1) === "") more.pop();
    // Between double quotes a line break is written as one, for the value to be read whole.
    const fold = quote === "\"" ? "\\n" : "\n";
    const whole = more.reduce((text, next, index) => next === "" ? text + fold : text + (more[index - 1] === "" ? "" : " ") + next, raw);
    fields.push({ line: start + 2, key, raw: whole, value: valueOf(whole, WORDS.has(key)) });
  }
  return { fields, ...(stray === undefined ? {} : { stray }) };
}

/** A `|` or `>` value from the lines under its key. `left`: how many of them, from the end, are indented less than the value and are not its. */
function blockScalar(style: string, indicator: string, under: readonly string[]): { text: string; left: number } {
  const explicit = indicator.match(/[1-9]/u)?.[0], content: string[] = [];
  let indentation = explicit ? Number(explicit) : undefined, left = 0;
  for (const [index, line] of under.entries()) {
    if (!line.trim()) { content.push(""); continue; }
    const spaces = line.match(/^ */u)![0].length;
    indentation ??= spaces;
    if (!indentation || spaces < indentation) { left = under.length - index; break; }
    content.push(line.slice(indentation));
  }
  let result = "", previous: string | undefined;
  for (const [index, line] of content.entries()) {
    const next = content[index + 1];
    result += line;
    if (style === "|" || next === undefined || next === "") result += "\n";
    else if (line === "") {
      if (previous === undefined || /^[ \t]/u.test(previous) || /^[ \t]/u.test(next)) result += "\n";
    } else result += /^[ \t]/u.test(line) || /^[ \t]/u.test(next) ? "\n" : " ";
    if (line) previous = line;
  }
  if (indicator.includes("+")) return { text: result, left };
  const stripped = result.replace(/\n+$/u, "");
  return { text: indicator.includes("-") || !stripped ? stripped : `${stripped}\n`, left };
}

/**
 * A SKILL.md's frontmatter for a caller that lists the Skill whatever it says: its block, and each key's words. A value this reading cannot
 * take is given as it is written.
 */
export function readSkillFrontmatter(markdown: string): { block: string; text(key: string): string | undefined } {
  const block = FRONTMATTER.exec(markdown)?.[1] ?? "";
  const fields = new Map(frontmatterLines(block).fields.map(field => [field.key, typeof field.value === "string" ? field.value : field.raw]));
  return { block, text: key => fields.get(key) };
}

/** The frontmatter's keys and values; a line that is not one `key: value` is refused with its line number. */
function frontmatterFields(markdown: string): Map<string, Value> {
  const block = FRONTMATTER.exec(markdown)?.[1];
  if (block === undefined) refuseDeclarations([{ reason: "SKILL.md must start with frontmatter enclosed in ---" }]);
  const { fields: read, stray } = frontmatterLines(block), fields = new Map<string, Value>();
  const unreadable = (line: number) => refuseDeclarations([{ reason: `SKILL.md frontmatter line ${line} must be key: value, with any further lines of the value indented under it (nesting is not supported)` }]);
  for (const { line, key, raw, value } of read) {
    if (stray !== undefined && stray < line) unreadable(stray);
    if (!raw) unreadable(line);
    if (value === undefined) refuseDeclarations([{ reason: `SKILL.md frontmatter line ${line}${unread(key, raw)}` }]);
    const spelled = key.replaceAll("-", "_");
    if (spelled !== key && KEYS.has(spelled)) refuseDeclarations([{ reason: `SKILL.md frontmatter line ${line}: ${key} must be written as ${spelled} (only the underscore spelling is accepted)` }]);
    fields.set(key, value);
  }
  if (stray !== undefined) unreadable(stray);
  return fields;
}

/** Why `valueOf` did not read a value that is there, by how it opens: words as the author meant them can be another kind of YAML. */
function unread(key: string, raw: string): string {
  const start = raw.trim()[0]!, quote = "to keep the words as written, wrap them in quotes";
  if (start === "[") return `: ${key} starts with [ and is read as a one-line list, but this line cannot be read as a list; ${quote}`;
  if (start === "\"" || start === "'") return `: the quoting of ${key} cannot be read: quotes must be paired and only a # comment may follow`;
  return `: ${key} starts with ${start}, which means something else in YAML (multi-line, nested or reference syntax) and is not supported here; ${quote}`;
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
