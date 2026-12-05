import { isRecord } from "./json-value.js";
// The shape of a Manifest's `owner_files` (PG-102): the top-level entries a plugin may touch under its own files root. The root is the
// Host's to place (`plugin-files/<owner>/`, named by the plugin's UUID); the plugin names no folder. `parsePluginManifest` is the one caller.

const FIELDS = new Set(["entries", "read_permission", "write_permission"]);
const ENTRY_FIELDS = new Set(["name", "kind"]);
const ENTRY_KINDS = ["file", "directory"];

export function ownerFilesDeclarationProblems(value: unknown, permissions: ReadonlySet<string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["owner_files 必须为对象"];
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(field => !FIELDS.has(field));
  if (unknown.length > 0) problems.push(`owner_files 不认这些字段：${unknown.join("、")}`);
  if (!permissions.has("storage:private")) problems.push("owner_files 需要这份 Manifest 在 permissions 里声明 storage:private");
  for (const field of ["read_permission", "write_permission"] as const) {
    const permission = value[field];
    if (typeof permission !== "string" || !permissions.has(permission)) problems.push(`owner_files.${field} 必须是这份 Manifest 在 permissions 里声明的权限`);
  }
  if (!Array.isArray(value.entries) || value.entries.length === 0) {
    problems.push("owner_files.entries 至少要有一个顶层条目");
    return problems;
  }
  const names = new Set<string>();
  for (const entry of value.entries) {
    if (!isRecord(entry) || Object.keys(entry).some(field => !ENTRY_FIELDS.has(field))) { problems.push("owner_files.entries 的每一项只能有 name 和 kind"); continue; }
    if (typeof entry.name !== "string" || !/^[^/\\\u0000]+$/u.test(entry.name) || entry.name === "." || entry.name === ".." || names.has(entry.name)) {
      problems.push("owner_files.entries 的名字必须是互不相同的单段名字，不能带路径");
    } else names.add(entry.name);
    if (!ENTRY_KINDS.includes(entry.kind as string)) problems.push("owner_files.entries 的 kind 只能是 file 或 directory");
  }
  return problems;
}
