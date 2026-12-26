import { PLUGIN_PACKAGE_FILES, type PluginDeclarationProblem, type PluginManifest, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { cutHead } from "./whole-units.js";
import type { AgentSkillDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { isRecord } from "./json-value.js";
import type { PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { AssetUuid } from "@molis-ai/molis-work-contracts/platform/asset-ref";

// The bodies of a package's prompts: one `prompts/<prompt_id>.md` for each of the Manifest's `prompts`, the same for a built-in plugin and an
// installed one. The ids passed the Manifest parser's token check, so every path stays in the package's `prompts/` folder.

/** Where a package keeps one prompt's body. */
export function promptBodyPath(promptId: string): string {
  return `${PLUGIN_PACKAGE_FILES.prompts}/${promptId}.md`;
}

/** What `readPackagedPrompts` found: every path it may read, each body that passed by prompt id, and what did not. */
export interface PackagedPrompts {
  /** The body paths the declarations allow: a package file outside these and the package's own files is not declared. */
  paths: ReadonlySet<string>;
  bodies: Readonly<Record<string, string>>;
  problems: PluginDeclarationProblem[];
}

/**
 * Read the body of each declared prompt. Each must be there and be UTF-8; the platform puts no other limit on it (an empty body is the
 * author's choice, not a refusal). Every problem names the prompt and the file.
 */
export function readPackagedPrompts(manifest: Pick<PluginManifest, "prompts">, files: ReadonlyMap<string, Uint8Array>): PackagedPrompts {
  const paths = new Set<string>(), bodies: Record<string, string> = {}, problems: PluginDeclarationProblem[] = [];
  for (const { prompt_id } of manifest.prompts ?? []) {
    const path = promptBodyPath(prompt_id), bytes = files.get(path);
    paths.add(path);
    if (!bytes) { problems.push({ path, reason: `Prompt ${prompt_id}: not found in the package` }); continue; }
    try { bodies[prompt_id] = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trimEnd(); }
    catch { problems.push({ path, reason: `Prompt ${prompt_id}: the text is not UTF-8` }); }
  }
  return { paths, bodies, problems };
}

// The pieces every Manifest and package check shares: what an id and a version look like, how outside text goes into a reason, and
// the one refusal (`plugin.declaration_invalid` with `details.problems`). Internal to the SDK; `parsePluginManifest`, the content
// package and the SKILL.md reader all refuse through `refuseDeclarations`, so the message reads the same wherever it comes from.

const TOKEN = /^[a-z0-9][a-z0-9-]*$/u;

/** At most this many UTF-16 units of a key or path the author wrote, in a reason or a problem's `path`. */
const OUTSIDE_TEXT_UNITS = 200;

/** At most this many problems are listed; the rest are counted in one last row, so a package of junk cannot make the refusal huge. */
const LISTED_PROBLEMS = 30;

/** A lower-case id of letters, digits and hyphens: a Skill, role, Prompt or category. */
export function validToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN.test(value);
}

/** A declaration version: a whole number from 1. */
export function validVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

/**
 * Text from a third-party Manifest or package (a key, a path) as a reason shows it: quoted, so a control character or a separator
 * reads as written, and cut short, since the install preview and later an Agent read the reason.
 */
export function quoted(text: string): string {
  return JSON.stringify(shortened(text));
}

function shortened(text: string): string {
  return text.length <= OUTSIDE_TEXT_UNITS ? text : `${cutHead(text, OUTSIDE_TEXT_UNITS)}…`;
}

/** Refuse with every problem: `details.problems` carries English developer reasons and optional `code`/`text_key` for localized UIs. */
export function refuseDeclarations(problems: ReadonlyArray<string | PluginDeclarationProblem>): never {
  const all: PluginDeclarationProblem[] = problems.map(problem => typeof problem === "string"
    ? { code: "plugin.declaration.invalid", reason: problem }
    : problem.path === undefined ? problem : { ...problem, path: shortened(problem.path) });
  const overflow = all.length - LISTED_PROBLEMS;
  const listed = all.length <= LISTED_PROBLEMS ? all : [
    ...all.slice(0, LISTED_PROBLEMS),
    {
      code: "plugin.declaration.more_problems",
      reason: `${overflow} more problems`,
      text_key: "common.plugin-declaration.more-problems",
      text_args: { count: overflow },
    },
  ];
  const paths = listed.flatMap(problem => problem.path === undefined ? [] : [JSON.stringify(problem.path)]);
  const message = paths.length ? `Invalid plugin declarations in ${paths.join(", ")}` : "Invalid plugin declarations";
  throw pluginErrors.declaration_invalid(message, { key: "common.error.invalid" }, { problems: listed });
}

/** The top-level keys a plugin with only declarations may write; any other is refused by name. */
const ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "plugin_uuid", "name", "name_text", "summary", "summary_text", "publisher",
  "entrypoints", "permissions", "capabilities", "artifacts", "ui",
  "methods", "blueprint", "requires", "runtime", "market", "memory",
] satisfies (keyof PluginManifest)[]);

/** The `ui` keys it may write: the empty contribution list and the language file declaration. */
const ALLOWED_UI_KEYS = new Set(["contributions", "locales"]);

/** Lists every Manifest has that must stay empty here: nothing to start, grant, provide, consume, produce or place. */
const EMPTY_LISTS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["permissions", []],
  ["capabilities", ["provides"]], ["artifacts", ["produces", "consumes"]], ["ui", ["contributions"]],
];

/**
 * What keeps a Manifest from being a plugin with only declarations (SKC-01): a key outside the list, a list that must be empty and is
 * not, no method or Blueprint, or a method without its body's path. Empty when there is nothing; the caller refuses with `plugin.declaration_invalid`.
 */
export function inspectDeclarationsOnly(manifest: Readonly<Record<string, unknown>>): PluginDeclarationProblem[] {
  const problems: PluginDeclarationProblem[] = [];
  for (const key of Object.keys(manifest)) if (!ALLOWED_KEYS.has(key)) problems.push({ reason: `A plugin without code entrypoints cannot declare ${quoted(key)}` });
  if (isRecord(manifest.ui)) for (const key of Object.keys(manifest.ui)) if (!ALLOWED_UI_KEYS.has(key)) problems.push({ reason: `A plugin without code entrypoints cannot declare ${quoted(key)} under ui` });
  for (const [key, fields] of EMPTY_LISTS) {
    const value = manifest[key];
    if (!fields.length) { if (!Array.isArray(value) || value.length) problems.push({ reason: `A plugin without code entrypoints: ${key} must be an empty list` }); continue; }
    if (key === "capabilities" && value === undefined) continue;
    if (!isRecord(value)) { problems.push({ reason: `A plugin without code entrypoints: ${key} must give ${fields.join(", ")} as empty lists` }); continue; }
    for (const field of Object.keys(value)) if (!fields.includes(field) && key !== "ui") problems.push({ reason: `A plugin without code entrypoints cannot declare ${quoted(field)} under ${key}` });
    for (const field of fields) if (!Array.isArray(value[field]) || (value[field] as unknown[]).length) problems.push({ reason: `A plugin without code entrypoints: ${key}.${field} must be an empty list` });
  }
  // The cards of a content package are filed and read by the AI already there; it brings none of its own to read with.
  if (isRecord(manifest.memory) && manifest.memory.reads !== undefined) problems.push({ reason: "A plugin without code has no AI of its own, so it cannot declare memory.reads" });
  const methods = manifest.methods;
  if ((!Array.isArray(methods) || !methods.length) && manifest.blueprint === undefined) {
    problems.push({ reason: "A plugin without code entrypoints must declare at least one skill (methods) or scene pack (blueprint)" });
  }
  if (Array.isArray(methods)) for (const method of methods as Array<Partial<AgentSkillDeclaration> | null>) {
    // Nothing runs to hand the Host a body, so each one ships in the package at the path the declaration names.
    if (isRecord(method) && validToken(method.skill_id) && method.body === undefined) {
      problems.push({ skill_id: method.skill_id, reason: `Skill ${method.skill_id} needs body: the text of a plugin without code entrypoints ships with the package` });
    }
  }
  return problems;
}

export { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";

export { isAssetUuid } from "@molis-ai/molis-work-contracts/platform/asset-ref";

/** A new plugin UUID, minted once for a plugin and never changed after (an upgrade is a new plugin with a new UUID). */
export function mintPluginUuid(): PluginUuid {
  return globalThis.crypto.randomUUID();
}

/** A new asset UUID, minted by the asset's owner when it creates the asset. */
export function mintAssetUuid(): AssetUuid {
  return globalThis.crypto.randomUUID();
}
