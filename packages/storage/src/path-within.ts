import path from "node:path";

/**
 * Single SSOT for lexical path containment: whether `candidate` is equal to `root` or strictly inside `root`.
 * Uses `path.relative` so sibling prefixes (`..cache`, `/root-other`) never bypass containment (`C-03`, `P1-19`).
 * Callers validating filesystem containment against symlinks should resolve realpaths first (or use `isPathInsideRoot`).
 */
export function isPathWithin(root: string, candidate: string): boolean {
  if (!root || !candidate || root.includes("\0") || candidate.includes("\0")) return false;
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}
