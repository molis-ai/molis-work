import { declaresOnly, PLUGIN_PACKAGE_FILES, type PluginDeclarationProblem, type PluginManifest, type PluginPackagePayload, CONTENT_PACKAGE_FILES, type ContentPackageDraft, type PluginLocalesDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { refuseDeclarations, promptBodyPath } from "./declaration-problems.js";
import { parsePluginManifest } from "./manifest.js";
import { skillBodyPath, packagePathProblem, readPackagedSkills, type PackagedSkillBody, readSkillHeader } from "./skill-declarations.js";
import { pluginLocaleFilePaths, inspectPluginLocales } from "./ui/plugin-locales.js";
import { manifestSvgIconPaths } from "./view-placement-declarations.js";
import { Buffer } from "node:buffer";
import { isDeepStrictEqual } from "node:util";
import { BLUEPRINT_ANSWER, type Blueprint } from "@molis-ai/molis-work-contracts/platform/blueprints";
import { SKILL_LIMITS, SKILL_RESOURCE_FOLDERS, type PluginMethodDeclaration, type SkillAppliesTo, type SkillResourceDeclaration, type SkillResourceRole } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { blueprintFilePath, inspectBlueprintLocales } from "./blueprints.js";
import { isRecord, compareCodeUnits } from "./json-value.js";
import { pluginTextOwner } from "./ui/text-lookup.js";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlobSource } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { materialTypeOf, type MaterialBytes, type MaterialUpload } from "@molis-ai/molis-work-contracts/services/materials";
import { createHash } from "node:crypto";

/** Files a code package can ship. The CLI reads the declared assets, Studio selects them from a build, and the Host checks the payload. */
export function codePackageFiles(manifest: PluginManifest) {
  const prompts = (manifest.prompts ?? []).map(prompt => promptBodyPath(prompt.prompt_id));
  const methods = [...(manifest.methods ?? []), ...(manifest.agent?.skills ?? [])].flatMap(method => [
    ...(method.body ? [method.body] : []),
    ...(method.resources ?? []).map(resource => resource.path),
  ]);
  const icons = manifestSvgIconPaths(manifest);
  const paths = new Set<string>([PLUGIN_PACKAGE_FILES.manifest, PLUGIN_PACKAGE_FILES.entry, PLUGIN_PACKAGE_FILES.client, PLUGIN_PACKAGE_FILES.style,
    ...pluginLocaleFilePaths(manifest), ...prompts, ...methods, ...icons]);
  return { prompts, methods, icons, paths };
}

/**
 * What a code package's methods must be besides Manifest `methods` (which `parsePluginManifest` checks as every plugin's, with
 * `description` and `applies_to` required): each ships its body in the package.
 */
function packageMethodProblems(manifest: PluginManifest): PluginDeclarationProblem[] {
  return (manifest.methods ?? []).flatMap(({ skill_id, body }) =>
    body === undefined ? [{ skill_id, reason: `Skill ${skill_id} needs body: the text ships with the package, at ${skillBodyPath(skill_id)}` }] : []);
}

/**
 * Validate a package's `manifest.json` as every plugin's Manifest (`parsePluginManifest`, its `agent` the standard Agent
 * declaration), preserving the authored data for the manifest mirror and package digest.
 */
export function parsePluginPackageManifest(input: unknown): PluginPackagePayload["manifest"] {
  const parsed = parsePluginManifest(input);
  if (!declaresOnly(parsed)) {
    const problems = packageMethodProblems(parsed);
    if (problems.length) refuseDeclarations(problems);
  }
  // Verification uses the authored payload, including a timer value that the effective refresh policy clamps.
  return input as PluginManifest;
}

// The package a plugin with only declarations is installed from (`CONTENT_PACKAGE_FILES`, specs/skill-packs/contract-design.md §3).

/** The checked Manifest and declared content. Skill resources stay in the package files. */
export interface ContentPackage {
  manifest: PluginManifest;
  skills: PackagedSkillBody[];
  /** Exact checked package bytes decoded as UTF-8, keyed by their declared paths. */
  locale_files?: Readonly<Record<string, string>>;
  blueprint?: {
    default: Blueprint;
    others: readonly { locale: string; blueprint: Blueprint }[];
  };
}

/** Complete a content declaration with the publishing identity and its single manifest mirror, then check the result. */
export function completeContentPackagePayload(input: ContentPackageDraft, publisher: PluginManifest["publisher"]): PluginPackagePayload {
  if (Object.hasOwn(input.manifest, "publisher")) refuseDeclarations([{ path: "publisher", reason: "A draft's author information is filled in when the package is built" }]);
  if (input.files.some(file => file.path === CONTENT_PACKAGE_FILES.manifest)) {
    refuseDeclarations([{ path: CONTENT_PACKAGE_FILES.manifest, reason: "manifest.json is generated when the package is built; remove the duplicate file from the draft" }]);
  }
  const manifest = { ...input.manifest, publisher };
  const files = [{ path: CONTENT_PACKAGE_FILES.manifest, content_base64: Buffer.from(JSON.stringify(manifest)).toString("base64") }, ...input.files];
  const payload = { manifest, files } as const;
  parseContentPackage(payload);
  return { manifest: parsePluginPackageManifest(manifest), files };
}

/**
 * Read a content package's payload (`CONTENT_PACKAGE_FILES`), after its signature is verified and before anything is written. The files
 * are exactly `manifest.json` plus the declared Skills, Blueprint and language files. Every path stays inside the package, each resource
 * has its declared size and digest, and each text file is UTF-8 within the limits. An invalid package is refused with
 * `plugin.declaration_invalid`, its `details.problems` naming the affected files. The wire has no links;
 * whoever packs a folder from disk refuses a symbolic link there.
 */
export function parseContentPackage(payload: unknown): ContentPackage {
  if (!isRecord(payload) || !Array.isArray(payload.files)) refuseDeclarations([{ reason: "The content package payload needs a files list" }]);
  // manifest.json is compared with the Manifest as the payload carries it, not with what parsing returns, so a default the parser
  // fills in later cannot turn a well-formed package into one that differs.
  const written = payload.manifest;
  const manifest = parsePluginManifest(written);
  if (!declaresOnly(manifest)) refuseDeclarations([{ reason: "A content package only accepts plugins without code entrypoints" }]);
  const { files, problems } = decodedFiles(payload.files as unknown[]);
  const manifestBytes = files.get(CONTENT_PACKAGE_FILES.manifest);
  if (!manifestBytes) problems.push({ path: CONTENT_PACKAGE_FILES.manifest, reason: "Not found in the package" });
  const skills = readPackagedSkills(manifest.methods ?? [], files);
  problems.push(...skills.problems);
  const expected = new Set([CONTENT_PACKAGE_FILES.manifest, ...skills.paths, ...pluginLocaleFilePaths(manifest)]);
  const blueprint = readBlueprintPack(manifest, files, expected, problems);
  const localeFiles = inspectLocaleFiles(manifest, files, problems);
  if (blueprint) inspectAnswerSlots(manifest, [blueprint.default, ...blueprint.others.map(other => other.blueprint)], localeFiles, problems);
  for (const path of files.keys()) if (!expected.has(path)) problems.push({ path, reason: "This file is not in the declaration" });
  if (manifestBytes && !isDeepStrictEqual(jsonOf(manifestBytes), JSON.parse(JSON.stringify(written)))) problems.push({ path: CONTENT_PACKAGE_FILES.manifest, reason: "Does not match the package's Manifest" });
  if (problems.length) refuseDeclarations(problems);
  return { manifest, skills: skills.bodies, ...(blueprint ? { blueprint } : {}), ...(localeFiles.size ? { locale_files: Object.fromEntries(localeFiles) } : {}) };
}

function readBlueprintPack(manifest: PluginManifest, files: ReadonlyMap<string, Buffer>, expected: Set<string>,
  problems: PluginDeclarationProblem[]): ContentPackage["blueprint"] {
  if (!manifest.blueprint) return undefined;
  const read = (path: string): unknown => {
    expected.add(path);
    const bytes = files.get(path);
    const parsed = bytes ? jsonOf(bytes) : undefined;
    if (parsed === undefined) problems.push({ path, reason: bytes ? "A scene file must be valid UTF-8 JSON" : "Not found in the package" });
    return parsed;
  };
  const original = read(blueprintFilePath());
  const others = manifest.blueprint.locales.map(locale => ({ locale, blueprint: read(blueprintFilePath(locale)) }));
  if (original === undefined || others.some(item => item.blueprint === undefined)) return undefined;
  // The package is not installed yet: its keys are checked against its own Manifest's prefix, the same way whether or not it ever is.
  const blueprintProblems = inspectBlueprintLocales(original, others, { owner: pluginTextOwner(manifest) });
  problems.push(...blueprintProblems);
  return blueprintProblems.length === 0 ? { default: original as Blueprint, others: others as readonly { locale: string; blueprint: Blueprint }[] } : undefined;
}

function inspectLocaleFiles(manifest: PluginManifest, files: ReadonlyMap<string, Buffer>, problems: PluginDeclarationProblem[]): ReadonlyMap<string, string> {
  const undecodable = new Set<string>(), texts = new Map<string, string>();
  const localeProblems = inspectPluginLocales(manifest, path => {
    const bytes = files.get(path);
    if (!bytes) return null;
    const decoded = utf8Of(bytes);
    if (decoded === null) undecodable.add(path);
    else texts.set(path, decoded);
    return decoded;
  });
  for (const problem of localeProblems) {
    if (!problem.blocking) continue;
    problems.push({
      path: problem.key === null ? problem.file : `${problem.file}:${problem.key}`,
      reason: undecodable.has(problem.file) ? "A locale file must be valid UTF-8 text" : `${problem.reason}. ${problem.fix}`,
    });
  }
  return texts;
}

/**
 * What a scene says once its question is answered has to say where the answer goes, or what the person said is dropped. The default
 * language is looked at; a translation has to keep its slots like any other sentence's.
 */
function inspectAnswerSlots(manifest: PluginManifest, blueprints: readonly Blueprint[], localeFiles: ReadonlyMap<string, string>, problems: PluginDeclarationProblem[]): void {
  const keys = new Set(blueprints.flatMap(({ ask }) => ask ? [ask.title, ask.first_task].flatMap(ref => "key" in ref ? [ref.key] : []) : []));
  const file = `locales/${manifest.ui.locales?.default}.json`, spoken = jsonOf(Buffer.from(localeFiles.get(file) ?? "")), messages = isRecord(spoken) && isRecord(spoken.messages) ? spoken.messages : {};
  for (const key of keys) {
    const said = messages[key];
    if (typeof said === "string" && !said.includes(BLUEPRINT_ANSWER)) problems.push({ path: `${file}:${key}`, reason: `${BLUEPRINT_ANSWER} must say where the answer goes` });
  }
}

/** The package's files by path, within the package limits; a file that cannot be one is a problem, not a stop. */
function decodedFiles(rows: readonly unknown[]): { files: Map<string, Buffer>; problems: PluginDeclarationProblem[] } {
  const files = new Map<string, Buffer>(), seen = new Set<string>(), problems: PluginDeclarationProblem[] = [];
  if (rows.length > SKILL_LIMITS.filesPerPackage) refuseDeclarations([{ reason: `A content package holds at most ${SKILL_LIMITS.filesPerPackage} files` }]);
  let total = 0;
  for (const row of rows) {
    const path = isRecord(row) && typeof row.path === "string" ? row.path : undefined;
    const escape = packagePathProblem(path);
    if (escape) { problems.push({ ...(path === undefined ? {} : { path }), reason: escape }); continue; }
    if (seen.has(path!)) { problems.push({ path, reason: "File is repeated" }); continue; }
    seen.add(path!);
    const encoded = (row as Record<string, unknown>).content_base64;
    if (typeof encoded !== "string" || encoded.length % 4 !== 0) { problems.push({ path, reason: "Content is not valid base64" }); continue; }
    // The size is read off the encoding, so an oversized file, or a package past its total, is refused before any of it is decoded.
    const size = encoded.length / 4 * 3 - (encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0);
    if (size > SKILL_LIMITS.fileBytes) { problems.push({ path, reason: `Exceeds ${SKILL_LIMITS.fileBytes} bytes` }); continue; }
    if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(encoded)) { problems.push({ path, reason: "Content is not valid base64" }); continue; }
    total += size;
    if (total > SKILL_LIMITS.packageBytes) refuseDeclarations([...problems, { reason: `The content package exceeds ${SKILL_LIMITS.packageBytes} bytes in total` }]);
    files.set(path!, Buffer.from(encoded, "base64"));
  }
  return { files, problems };
}

function utf8Of(bytes: Buffer): string | null {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; }
}

function jsonOf(bytes: Buffer): unknown {
  const text = utf8Of(bytes);
  if (text === null) return undefined;
  try { return JSON.parse(text); } catch { return undefined; }
}

const errors = /* @__PURE__ */ defineErrorCodes("material", {
  invalid_filename: "invalid", unsupported: "invalid", invalid_data: "invalid",
});

/** Decode a canonical base64 upload of a kind the Host extractor reads (`materialTypeOf`); this never reads a path or starts extraction. */
export function decodeMaterialUpload(upload: MaterialUpload): MaterialBytes {
  const name = upload?.file_name;
  if (typeof name !== "string" || !name.length || Buffer.byteLength(name) > 255 || /[\\/\x00-\x1F\x7F]/.test(name) || [".", ".."].includes(name)) {
    throw errors.invalid_filename("Invalid upload filename", { key: "common.error.invalid-filename" });
  }
  if (materialTypeOf(name) === null) throw errors.unsupported("Unsupported material file type", { key: "common.error.unsupported-upload-format" });
  const encoded = upload.data_base64;
  if (typeof encoded !== "string"
    || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
    throw errors.invalid_data("Invalid base64 upload", { key: "common.error.empty-upload-data" });
  }
  const bytes = Buffer.from(encoded, "base64");
  if (!bytes.length || bytes.toString("base64") !== encoded) {
    throw errors.invalid_data("Empty or noncanonical base64 upload", { key: "common.error.empty-upload-data" });
  }
  return { file_name: name, bytes };
}

/** Bytes already in memory as the handle `services.materials.extract` takes; a kept asset or an own file has a handle of its own. */
export function blobFromBytes(bytes: Uint8Array): BlobSource {
  return { info: { size: bytes.byteLength }, async *stream() { yield bytes; } };
}

// A Skills folder made into a content package (specs/skill-packs/contract-design.md §3, §4.1, §6): what CLI `pack` packs for a Skill pack
// from the author's folder and what the Host's Skills import packs from a local Agent's Skills folder, so both make the same package.
// The caller reads the files (no link, nothing outside the folder); this module only turns bytes into a package and checks it.

/** One Skill made from its folder: the declaration its SKILL.md says, and its files at their package paths. */
export interface FolderSkill {
  declaration: PluginMethodDeclaration;
  files: Map<string, Uint8Array>;
  /** Whether SKILL.md writes `applies_to` itself; when it does not, the declaration's is the one the caller gave (`options.applies_to`). */
  applies_to_written: boolean;
}

const ROLES = Object.entries(SKILL_RESOURCE_FOLDERS) as Array<[SkillResourceRole, string]>;

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  md: "text/markdown", markdown: "text/markdown", txt: "text/plain", csv: "text/csv", tsv: "text/tab-separated-values", html: "text/html", css: "text/css",
  json: "application/json", jsonc: "application/json", yaml: "application/yaml", yml: "application/yaml", toml: "application/toml", xml: "application/xml",
  py: "text/x-python", sh: "text/x-shellscript", js: "text/javascript", mjs: "text/javascript", ts: "text/x-typescript",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", pdf: "application/pdf",
};

/** What the extension says the file is; any other file is bytes (`application/octet-stream`). */
function mediaTypeOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1), dot = name.lastIndexOf(".");
  return (dot > 0 && MEDIA_TYPES[name.slice(dot + 1).toLowerCase()]) || "application/octet-stream";
}

/**
 * One Skill from its folder's files (paths relative to the folder): `SKILL.md`, whose frontmatter `skillDeclarationFromFrontmatter`
 * turns into the declaration, and its resources, each under `references/`, `scripts/` or `assets/` with its size and digest. A file
 * anywhere else, a path that leaves the folder, or a SKILL.md the reading refuses refuses this Skill with `plugin.declaration_invalid`.
 * `applies_to` is who the Skill is for
 * when SKILL.md writes none (the person's choice at an import); one SKILL.md writes is kept, never replaced.
 */
export function skillFromFolder(files: ReadonlyMap<string, Uint8Array>, options: { applies_to?: SkillAppliesTo } = {}): FolderSkill {
  const body = files.get(CONTENT_PACKAGE_FILES.body);
  if (!body) refuseDeclarations([{ path: CONTENT_PACKAGE_FILES.body, reason: "Not found in the skill directory" }]);
  let markdown: string;
  try { markdown = new TextDecoder("utf-8", { fatal: true }).decode(body); } catch { return refuseDeclarations([{ path: CONTENT_PACKAGE_FILES.body, reason: "Not UTF-8 text" }]); }
  const problems: PluginDeclarationProblem[] = [], resources: Array<{ path: string; role: SkillResourceRole; bytes: Uint8Array }> = [];
  for (const [path, bytes] of [...files].sort(([a], [b]) => compareCodeUnits(a, b))) {
    if (path === CONTENT_PACKAGE_FILES.body) continue;
    const escape = packagePathProblem(path), role = ROLES.find(([, folder]) => path.startsWith(`${folder}/`))?.[0];
    if (escape) problems.push({ path, reason: escape });
    else if (!role) problems.push({ path, reason: `Not under ${ROLES.map(([, folder]) => `${folder}/`).join(", ")}: only files there can ship with a skill` });
    else resources.push({ path, role, bytes });
  }
  if (problems.length) refuseDeclarations(problems);
  const header = readSkillHeader(markdown, options, id => resources.map(({ path, role, bytes }): SkillResourceDeclaration => ({
    path: `${CONTENT_PACKAGE_FILES.skills}/${id}/${path}`, role, media_type: mediaTypeOf(path),
    bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
  })));
  const folder = `${CONTENT_PACKAGE_FILES.skills}/${header.declaration.skill_id}`;
  return { ...header, files: new Map([[`${folder}/${CONTENT_PACKAGE_FILES.body}`, body],
    ...resources.map(({ path, bytes }): [string, Uint8Array] => [`${folder}/${path}`, bytes])]) };
}

/** Who and what the package is; its Skills come from `skillFromFolder`. */
export interface ContentPackageInput {
  plugin_uuid: string;
  name: string;
  name_text?: PluginManifest["name_text"];
  summary?: string;
  summary_text?: PluginManifest["summary_text"];
  /** Declare the paths of the locale files accompanying the signing draft. */
  locales?: PluginLocalesDeclaration;
  /** Locale JSON files keyed by the package-relative paths declared in ui.locales. */
  localeFiles?: ReadonlyMap<string, Uint8Array>;
  /** The scene the package carries: `blueprint.json`, and one file for each language whose bodies differ. */
  blueprint?: { readonly locales: readonly string[]; readonly files: Iterable<[string, Uint8Array]> };
  publisher: PluginManifest["publisher"];
  /** `home`: installed for the person, not in a project (`runtime: { scope: "home" }`). */
  scope?: "home" | "project";
  skills: readonly FolderSkill[];
}

/**
 * The unsigned payload of a content package holding these Skills, read back through `parseContentPackage` (the Host's own reading)
 * before it is returned. Duplicate ids and undeclared files are refused.
 */
export function contentPackagePayload(input: ContentPackageInput): PluginPackagePayload {
  return completeContentPackagePayload(contentPackageDraft(input), input.publisher);
}

/** The same Skill pack declaration and files, ready to hand to the Host's signing action. */
export function contentPackageDraft(input: Omit<ContentPackageInput, "publisher">): ContentPackageDraft {
  const manifest = { plugin_uuid: input.plugin_uuid, name: input.name, ...(input.name_text !== undefined ? { name_text: input.name_text } : {}), ...(input.summary ? { summary: input.summary } : {}),
    ...(input.summary_text !== undefined ? { summary_text: input.summary_text } : {}),
    entrypoints: [], permissions: [],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
    ui: { contributions: [], ...(input.locales !== undefined ? { locales: input.locales } : {}) },
    ...(input.skills.length || !input.blueprint ? { methods: input.skills.map(skill => skill.declaration) } : {}),
    ...(input.blueprint ? { blueprint: { locales: [...input.blueprint.locales] } } : {}),
    ...(input.scope === "home" ? { runtime: { scope: "home" } } : {}) } satisfies Omit<PluginPackagePayload["manifest"], "publisher">;
  const files = input.skills.flatMap(skill => [...skill.files]);
  for (const entry of [...(input.localeFiles ?? []), ...(input.blueprint?.files ?? [])]) files.push(entry);
  return { manifest, files: files.map(([path, bytes]) => ({ path, content_base64: Buffer.from(bytes).toString("base64") })) };
}
