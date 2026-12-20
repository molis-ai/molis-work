import { hitsHardSensitive } from "@prologue/sdk";

/**
 * A workspace path that code intelligence and the check before a write never open or show to a language server: the runtime's own
 * credential floor (C-03), the repository's `.git`, and installed packages. Asked of the path as written and, once links are resolved,
 * of where it really is.
 */
export function isProtectedWorkspacePath(relativePath: string): boolean {
  const normalized = relativePath.replaceAll("\\", "/").replace(/^(?:\.\/)+/u, "");
  if (!normalized) return false;
  if (hitsHardSensitive(normalized)) return true;
  return normalized.split("/").some(part => {
    const lower = part.toLowerCase();
    return lower === ".git" || lower === "node_modules";
  });
}
