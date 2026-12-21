import { isUtf8 } from "node:buffer";
import fs from "node:fs";
import path from "node:path";
import { hostErrors } from "@molis-ai/molis-work-host-base";

/** Reading a `project://` reference from the project's workspace: bounded, contained in the root, text only. */
const MAX_PROJECT_REFERENCE_BYTES = 512 * 1024;

interface ResolvedProjectReference {
  fileName: string;
  realFile: string;
  anchor: string | null;
  size: number;
}

function isWithinDirectory(candidate: string, directory: string): boolean {
  const relative = path.relative(directory, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function splitProjectLocator(locator: string): { path: string; anchor: string | null } {
  const hashIndex = locator.indexOf("#");
  const locatorPath = hashIndex >= 0 ? locator.slice(0, hashIndex) : locator;
  const encodedAnchor = hashIndex >= 0 ? locator.slice(hashIndex + 1) : "";
  let anchor: string | null = null;
  if (hashIndex >= 0) {
    try {
      anchor = decodeURIComponent(encodedAnchor);
    } catch {
      throw hostErrors.project_reference_invalid("Malformed Markdown anchor", { key: "common.error.invalid" });
    }
  }
  return { path: locatorPath, anchor };
}

function projectReferenceSegments(locator: string): string[] {
  const { path: locatorPath } = splitProjectLocator(locator.trim());
  const encodedPath = locatorPath.startsWith("project://")
    ? locatorPath.slice("project://".length)
    : locatorPath;
  if (!locatorPath) throw hostErrors.project_reference_invalid("Empty project reference", { key: "common.error.invalid" });
  if (locatorPath.startsWith("project://") && /^[/\\]/.test(encodedPath)) {
    throw hostErrors.project_reference_invalid("Absolute project reference", { key: "workbench.project.error.relative-path" });
  }
  if (!locatorPath.startsWith("project://") && /^[a-z][a-z0-9+.-]*:/i.test(locatorPath)) {
    throw hostErrors.project_reference_invalid("Project reference is not relative", { key: "workbench.project.error.relative-path" });
  }
  if (path.isAbsolute(encodedPath) || encodedPath.includes("\0")) {
    throw hostErrors.project_reference_invalid("Unsafe project reference", { key: "workbench.project.error.relative-path" });
  }
  const segments = encodedPath
    .replaceAll("\\", "/")
    .split("/")
    .filter((segment) => segment && segment !== ".");
  if (!segments.length || segments.some((segment) => segment === "..")) {
    throw hostErrors.project_reference_invalid("Project reference escapes its root", { key: "workbench.project.error.relative-path" });
  }
  return segments;
}

function resolveProjectReference(
  projectRoot: string,
  locator: string,
  authorizePath?: (resourcePath: string) => void,
): ResolvedProjectReference {
  const root = path.resolve(projectRoot);
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    throw hostErrors.project_reference_not_found("Project reference root is unavailable", { key: "workbench.project.error.root-unavailable" });
  }
  const candidate = path.resolve(realRoot, ...projectReferenceSegments(locator));
  if (!isWithinDirectory(candidate, realRoot)) {
    throw hostErrors.project_reference_invalid("Project reference escapes its root", { key: "workbench.project.error.relative-path" });
  }
  let realFile: string;
  try {
    realFile = fs.realpathSync(candidate);
  } catch {
    authorizePath?.(candidate);
    throw hostErrors.project_reference_not_found("Referenced project file is missing", { key: "workbench.project.error.file-missing" });
  }
  if (!isWithinDirectory(realFile, realRoot)) {
    throw hostErrors.project_reference_invalid("Project link resolves outside its root", { key: "workbench.project.error.relative-path" });
  }
  authorizePath?.(realFile);
  const stat = fs.statSync(realFile);
  if (!stat.isFile()) throw hostErrors.project_reference_invalid("Project reference is not a regular file", { key: "workbench.project.error.text-only" });
  return {
    fileName: (path.basename(realFile) || "reference.txt").replace(/[\r\n"]/g, ""),
    realFile,
    anchor: splitProjectLocator(locator).anchor,
    size: stat.size,
  };
}

export function readProjectReference(
  projectRoot: string,
  locator: string,
  authorizePath?: (resourcePath: string) => void,
): { content: Buffer; fileName: string; realFile: string; anchor: string | null } {
  const resolved = resolveProjectReference(projectRoot, locator, authorizePath);
  if (resolved.size > MAX_PROJECT_REFERENCE_BYTES) {
    throw hostErrors.project_reference_too_large("Project reference exceeds the file size limit", { key: "workbench.project.error.reference-size", args: { limit: MAX_PROJECT_REFERENCE_BYTES } });
  }
  const content = fs.readFileSync(resolved.realFile);
  if (content.includes(0) || !isUtf8(content)) {
    throw hostErrors.project_reference_invalid("Project reference is not a text file", { key: "workbench.project.error.text-only" });
  }
  return {
    content,
    fileName: resolved.fileName,
    realFile: resolved.realFile,
    anchor: resolved.anchor,
  };
}
