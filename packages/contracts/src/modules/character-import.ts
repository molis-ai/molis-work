import { externalToolIdsWith } from "../platform/external-tools.js";
import { characterErrors } from "./characters-errors.js";

/** Portable, immutable copy of selected local Agent instructions and Skill resources. */
export const CHARACTER_IMPORT_RUNTIMES = externalToolIdsWith("character_import");
export type CharacterImportRuntimeId = typeof CHARACTER_IMPORT_RUNTIMES[number];
export interface CharacterImportRule { path: string; scope: "global" | "project"; content: string; condition?: string }
export interface CharacterImportFile { path: string; encoding: "utf8" | "base64"; content: string }
export interface CharacterImportSkill {
  id: string; name: string; description: string; path: string; files: CharacterImportFile[];
  compatibility: "portable" | "native-only"; reason?: string;
  /** Set by the scan when some of the package's resources were not read (its warnings say which): a native run refuses the package. */
  incomplete?: true;
}
export interface CharacterImportSnapshot {
  runtime_id: CharacterImportRuntimeId; config_root: string; project_root?: string; captured_at: string;
  rules: CharacterImportRule[]; skills: CharacterImportSkill[];
}
export interface CharacterImportSelection { rule_paths: string[]; skill_ids: string[] }
export interface CharacterImportCandidate {
  candidate_id: string; label: string; executable: string | null;
  snapshot: CharacterImportSnapshot; warnings: string[];
}
/** L5-16: the host buffers each source file and the snapshot's complete file contents. */
export const CHARACTER_IMPORT_LIMITS = { fileBytes: 8 * 1024 * 1024, totalBytes: 64 * 1024 * 1024 } as const;

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw characterErrors.invalid("Expected a character import object", { key: "common.error.invalid" });
  return value as Record<string, unknown>;
};
function string(value: unknown, label: string, { maxLength, empty = false }: { maxLength?: number; empty?: boolean } = {}): string {
  if (typeof value !== "string" || (!empty && !value.trim()) || value.includes("\0")) throw characterErrors.invalid(`Invalid ${label}`, { key: "common.error.invalid" });
  if (maxLength !== undefined && value.length > maxLength) throw characterErrors.invalid(`${label} exceeds its length limit`, { key: "common.error.invalid" });
  return value;
}
function absolute(value: unknown): string {
  const result = string(value, "source path", { maxLength: 4096 });
  if (!/^(?:\/|[A-Za-z]:[\\/])/.test(result) || /[\r\n]/.test(result) || result.split(/[\\/]/).some(part => part === "." || part === "..")) throw characterErrors.invalid("Expected an absolute source path without traversal", { key: "common.error.invalid" });
  return result;
}
function relative(value: unknown): string {
  const result = string(value, "skill resource path", { maxLength: 1024 });
  if (result.startsWith("/") || /[\\:\r\n]/.test(result) || result.split("/").some(part => !part || part === "." || part === "..")) throw characterErrors.invalid("Expected a safe relative skill resource path", { key: "workbench.characters.error.resource-path" });
  return result;
}
export function parseCharacterImportSnapshot(value: unknown): CharacterImportSnapshot {
  const x = object(value), limits = CHARACTER_IMPORT_LIMITS;
  if (!CHARACTER_IMPORT_RUNTIMES.includes(x.runtime_id as CharacterImportRuntimeId)) throw characterErrors.invalid("Unsupported character import runtime", { key: "workbench.characters.error.tool-unsupported" });
  const config_root = absolute(x.config_root), project_root = x.project_root === undefined ? undefined : absolute(x.project_root);
  const captured_at = string(x.captured_at, "capture timestamp", { maxLength: 40 });
  if (!/^\d{4}-\d\d-\d\dT/.test(captured_at) || !Number.isFinite(Date.parse(captured_at))) throw characterErrors.invalid("Invalid capture timestamp", { key: "common.error.invalid" });
  if (!Array.isArray(x.rules) || !Array.isArray(x.skills)) throw characterErrors.invalid("Expected rule and skill arrays", { key: "common.error.invalid" });
  const fileTooLarge = () => characterErrors.invalid("Imported file exceeds the byte limit", { key: "workbench.characters.error.file-limit", args: { limit: limits.fileBytes } });
  let bytes = 0;
  const size = (content: string, encoding: "utf8" | "base64") => {
    const maxUnits = encoding === "utf8" ? limits.fileBytes : Math.ceil(limits.fileBytes / 3) * 4;
    if (content.length > maxUnits) throw fileTooLarge();
    let amount: number;
    if (encoding === "base64") {
      const padding = content.endsWith("==") ? 2 : content.endsWith("=") ? 1 : 0;
      amount = content.length / 4 * 3 - padding;
      // A repeated regex group can overflow V8's regexp stack on multi-megabyte attachments.
      if (content.length % 4 !== 0 || /[^A-Za-z0-9+/]/.test(padding ? content.slice(0, -padding) : content)) throw characterErrors.invalid("Invalid base64 skill resource", { key: "common.error.invalid" });
    } else amount = new TextEncoder().encode(content).length;
    if (amount > limits.fileBytes) throw fileTooLarge();
    bytes += amount;
    if (bytes > limits.totalBytes) throw characterErrors.invalid("Character import exceeds the total byte limit", { key: "workbench.characters.error.import-limit", args: { limit: limits.totalBytes } });
  };
  const paths = new Set<string>();
  const rules = x.rules.map(value => {
    const rule = object(value), path = absolute(rule.path);
    if (paths.has(path) || !["global", "project"].includes(String(rule.scope))) throw characterErrors.invalid("Duplicate rule path or invalid scope", { key: "common.error.invalid" });
    if (rule.scope === "project" && !project_root) throw characterErrors.invalid("Project rule has no project root", { key: "common.error.invalid" });
    paths.add(path);
    const content = string(rule.content, "rule content", { empty: true }); size(content, "utf8");
    return { path, scope: rule.scope as "global" | "project", content,
      ...(rule.condition === undefined ? {} : { condition: string(rule.condition, "rule condition") }) };
  });
  const ids = new Set<string>();
  const skills = x.skills.map(value => {
    const skill = object(value), id = string(skill.id, "skill ID", { maxLength: 8192 }), path = absolute(skill.path);
    if (ids.has(id) || !["portable", "native-only"].includes(String(skill.compatibility))) throw characterErrors.invalid("Duplicate skill ID or invalid compatibility", { key: "common.error.invalid" });
    ids.add(id);
    if (!Array.isArray(skill.files) || !skill.files.length) throw characterErrors.invalid("Expected a nonempty skill resource list", { key: "common.error.invalid" });
    const filePaths = new Set<string>();
    const files = skill.files.map(value => {
      const file = object(value), path = relative(file.path);
      if (filePaths.has(path) || !["utf8", "base64"].includes(String(file.encoding))) throw characterErrors.invalid("Duplicate resource path or invalid encoding", { key: "common.error.invalid" });
      filePaths.add(path);
      const encoding = file.encoding as "utf8" | "base64", content = string(file.content, "skill resource", { empty: true });
      size(content, encoding); return { path, encoding, content };
    });
    if (!files.some(file => file.path === "SKILL.md" && file.encoding === "utf8")) throw characterErrors.invalid("Skill has no UTF-8 SKILL.md", { key: "workbench.characters.error.skill-incomplete" });
    if (skill.incomplete !== undefined && skill.incomplete !== true) throw characterErrors.invalid("Invalid incomplete flag on skill", { key: "common.error.invalid" });
    return { id, name: string(skill.name, "skill name"), description: string(skill.description, "skill description", { empty: true }), path, files,
      compatibility: skill.compatibility as "portable" | "native-only", ...(skill.reason === undefined ? {} : { reason: string(skill.reason, "compatibility reason") }),
      ...(skill.incomplete ? { incomplete: true as const } : {}) };
  });
  return { runtime_id: x.runtime_id as CharacterImportRuntimeId, config_root, ...(project_root ? { project_root } : {}), captured_at, rules, skills };
}

export function selectCharacterImportSnapshot(value: unknown, selection: CharacterImportSelection): CharacterImportSnapshot {
  const snapshot = parseCharacterImportSnapshot(value);
  const mismatch = () => characterErrors.invalid("Selection does not match the previewed import", { key: "workbench.characters.error.import-selection-invalid" });
  if (!selection || !Array.isArray(selection.rule_paths) || !Array.isArray(selection.skill_ids)) throw mismatch();
  const rulePaths = new Set(selection.rule_paths), skillIds = new Set(selection.skill_ids);
  const rules = snapshot.rules.filter(rule => rulePaths.has(rule.path)), skills = snapshot.skills.filter(skill => skillIds.has(skill.id));
  if (rules.length !== selection.rule_paths.length || skills.length !== selection.skill_ids.length) throw mismatch();
  if (!rules.length && !skills.length) throw characterErrors.invalid("No rules or skills selected", { key: "workbench.characters.error.import-selection-invalid" });
  return { ...snapshot, rules, skills };
}
