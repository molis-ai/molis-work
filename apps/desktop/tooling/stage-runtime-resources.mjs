import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** @param {string} destination @param {(staged: string, temporary: string) => Promise<void>} prepare */
export async function stageRuntimeResources(destination, prepare) {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  // Resources live inside the Desktop workspace, which is itself a payload dependency.
  // Stage outside that package so fs.cp never sees a copy into its own descendant.
  const temporary = await fs.mkdtemp(path.join(tmpdir(), "molis-work-resource-"));
  const staged = path.join(temporary, "payload");
  const previous = path.join(temporary, "previous");
  let needsRecovery = false;
  try {
    await prepare(staged, temporary);
    let movedPrevious = false;
    try { await fs.rename(destination, previous); movedPrevious = true; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    try { await fs.rename(staged, destination); }
    catch (error) {
      if (movedPrevious) {
        try { await fs.rename(previous, destination); }
        catch (restoreError) {
          // A concurrent build can occupy the destination. Its existence does not prove we restored our copy.
          needsRecovery = true;
          throw new AggregateError([error, restoreError], `Payload replacement and rollback failed. Previous resources retained at ${previous}`);
        }
      }
      throw error;
    }
  } finally {
    if (!needsRecovery) await fs.rm(temporary, { recursive: true, force: true });
  }
}
