import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";

/** Strips Windows NTFS Alternate Data Stream suffixes (`file::$DATA`) and trailing dots/spaces per segment before floor checks. */
export function stripNtfsPathDecorations(normalizedPath: string): string {
  return normalizedPath
    .split("/")
    .map((segment, index) => {
      if (index === 0 && /^[a-z]:$/iu.test(segment)) return segment;
      const colon = segment.indexOf(":");
      const base = colon >= 0 ? segment.slice(0, colon) : segment;
      return base.replace(/[. ]+$/u, "");
    })
    .join("/");
}

/**
 * A workspace path that code intelligence and the check before a write never open or show to a language server: Work's own
 * credential floor (C-03, `isCredentialPath`), the repository's `.git`, and installed packages. Asked of the path as written
 * and, once links are resolved, of where it really is.
 */
export function isProtectedWorkspacePath(relativePath: string): boolean {
  const normalized = relativePath.replaceAll("\\", "/").replace(/^(?:\.\/)+/u, "");
  if (!normalized) return false;
  const canonical = stripNtfsPathDecorations(normalized);
  if (isCredentialPath(normalized) || isCredentialPath(canonical)) return true;
  return canonical.split("/").some(part => {
    const lower = part.toLowerCase();
    return lower === ".git" || lower === "node_modules";
  });
}
