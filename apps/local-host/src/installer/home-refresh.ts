import { promises as fs } from "node:fs";
import path from "node:path";
import { lstatOrNull } from "../file-reads.js";
import { installerErrors } from "./errors.js";
import { isCurrentReleaseManifest, type InstallManifest } from "./home-contract.js";
import { readJsonIfPresent, readOwnedJson, writeAtomic } from "./home-files.js";

// A same-version refresh reuses the *same* release path. Keep the two digests
// and the staging id until the receipt is committed. Never take a path from disk.
const pendingPath = (home: string) => path.join(home, "config", "installation.pending.json");
const conflict = () => installerErrors["installer.release.conflict"]("Cannot verify interrupted release replacement", { key: "common.error.invalid" });

export async function beginRefresh(home: string, previous: InstallManifest, next: string, id: string) {
  const backup = path.join(home, previous.release_path) + ".previous";
  if (await lstatOrNull(backup) || await lstatOrNull(pendingPath(home))) throw conflict();
  const pending = { version: previous.version, from: previous.content_digest, to: next, id };
  await writeAtomic(pendingPath(home), JSON.stringify(pending), 0o600);
  return backup;
}

async function releaseDigest(directory: string, version: string) {
  const state = await lstatOrNull(directory);
  if (!state) return null;
  const file = path.join(directory, "release.json");
  if (!state.isDirectory() || !(await lstatOrNull(file))?.isFile()) throw conflict();
  const release = await readJsonIfPresent<unknown>(file);
  if (!isCurrentReleaseManifest(release) || release.version !== version) throw conflict();
  return release.content_digest;
}

// Only the installer holding the Home's installation writer may recover a refresh.
// Normal readers never accept an inconsistent installation/release pair.
export async function recoverRefresh(home: string): Promise<void> {
  const file = pendingPath(home);
  const state = await lstatOrNull(file);
  if (!state) return;
  if (!state.isFile() || state.nlink !== 1 || !(await lstatOrNull(path.join(home, "config")))?.isDirectory()
    || !(await lstatOrNull(path.join(home, "releases")))?.isDirectory()) throw conflict();
  const receiptPath = path.join(home, "config", "installation.json");
  if (!(await lstatOrNull(receiptPath))?.isFile()) throw conflict();
  const receipt = await readOwnedJson(receiptPath);
  const pending = await readJsonIfPresent<Record<string, unknown>>(file);
  if (!receipt || !pending || Object.keys(pending).length !== 4 || pending.version !== receipt.version
    || typeof pending.from !== "string" || !/^[0-9a-f]{64}$/.test(pending.from)
    || typeof pending.to !== "string" || !/^[0-9a-f]{64}$/.test(pending.to)
    || typeof pending.id !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(pending.id)) throw conflict();
  const { from, to, id } = pending;
  const active = path.join(home, receipt.release_path);
  const backup = active + ".previous";
  const stage = path.join(path.dirname(active), `.staging-${path.basename(active)}-${id}`);
  const [live, old, staged] = await Promise.all([active, backup, stage].map(dir => releaseDigest(dir, receipt.version)));
  if (old !== null && old !== from) throw conflict();
  const committed = receipt.content_digest === to && live === to;
  if (staged !== null && (staged !== (committed ? from : to) || (old && live))) throw conflict();
  let discardStage = !!staged;
  if (committed) {
    // Move the verified predecessor out of the way before clearing the intent.
    // An interruption during recursive deletion cannot block a subsequent start.
    if (old) {
      await fs.rename(backup, stage);
      discardStage = true;
    }
  } else if (receipt.content_digest === from) {
    // Undo the directory switch before the normal installer inspects this
    // source. A second interruption at either rename is recoverable as well.
    if (old) {
      if (live !== null) {
        if (live !== to || staged) throw conflict();
        await fs.rename(active, stage);
        discardStage = true;
      }
      await fs.rename(backup, active);
    } else if (live !== from) throw conflict();
  } else throw conflict();
  await fs.unlink(file);
  if (discardStage) await fs.rm(stage, { recursive: true });
}
