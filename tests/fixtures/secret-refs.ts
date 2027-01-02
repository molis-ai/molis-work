import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveHomeSecurityDirectory, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";

/** Inspect only the names in the fixture's vault. A failed first save can leave no file at all. */
export function storedSecretRefs(home: string): string[] {
  const file = runWithMolisWorkHome(home, () => join(resolveHomeSecurityDirectory(), "secrets.json"));
  let raw: string;
  try { raw = readFileSync(file, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return Object.keys((JSON.parse(raw) as { entries: object }).entries).sort();
}
