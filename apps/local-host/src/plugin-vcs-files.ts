import { constants as bufferConstants } from "node:buffer";
import { createHash, randomBytes } from "node:crypto";
import { constants, lstatSync, readdirSync, realpathSync } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, rename, rm, unlink } from "node:fs/promises";
import path from "node:path";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { validRepoPath, vcsErrors } from "./plugin-vcs-arguments.js";

/**
 * The file-system side of `services.vcs` (S-git-plugin-command-scope ④⑤⑨, S-11): which repository a directory is, the derived area of an
 * installation, and the two reviewed writes. Every read of a `.git` pointer reads small text files only and starts no process
 * (S-sessions-git-files-only's method); every write walks the path segment by segment with `lstat` and refuses a link anywhere on it.
 */

const POINTER_LIMIT = 4096;
const WRITERS = ".molis-work-writers";

export const vcsFingerprint = (content: Uint8Array | string) => createHash("sha256").update(content).digest("hex");
const shortHash = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 16);
const inside = (root: string, value: string) => value === root || value.startsWith(root + path.sep);
const code = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code;

/** Where every installation's derived directories of a repository whose real root is `output` live: beside it, under a key of that root. */
const derivedArea = (output: string) => path.join(path.dirname(output), WRITERS, shortHash(output));

/** The part of it that is one installation's. */
export function derivedNamespace(output: string, installId: string): string {
  return path.join(derivedArea(output), shortHash(`install:${installId}`));
}

/**
 * Removes every derived directory of a folder that is deleted itself, whichever installation made it: they are copies of its repository, and with that gone
 * nothing records them or can take them away. A link on the way is refused and nothing removed; one inside is removed as the link.
 */
export async function removeDerivedArea(output: string): Promise<void> {
  const area = derivedArea(output);
  for (const at of [path.dirname(area), area]) {
    const found = await lstat(at).catch(error => { if (code(error) === "ENOENT") return null; throw error; });
    if (!found) return;
    if (found.isSymbolicLink() || !found.isDirectory()) throw vcsErrors.link_refused("Worktree parent is not a real directory", { key: "workbench.plugin-vcs.error.worktree-parent" });
  }
  await rm(area, { recursive: true, force: true });
}

/** A small text file, read only when it is a regular file, not a link, at most 4 KiB, and without NUL. */
async function pointer(file: string): Promise<string | null> {
  try {
    const found = await lstat(file);
    if (!found.isFile() || found.size > POINTER_LIMIT) return null;
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size > POINTER_LIMIT) return null;
      const buffer = Buffer.alloc(opened.size);
      const { bytesRead } = await handle.read(buffer, 0, opened.size, 0);
      const bytes = buffer.subarray(0, bytesRead);
      return bytes.includes(0) ? null : bytes.toString("utf8");
    } finally { await handle.close().catch(() => undefined); }
  } catch { return null; }
}

const oneLine = (text: string | null) => {
  const lines = text?.split(/\r?\n/u).filter(line => line.length > 0) ?? [];
  return lines.length === 1 ? lines[0]!.trim() : null;
};
const realOrNull = (value: string) => realpath(value).catch(() => null);

/** A directory the executor runs in, resolved: its real path, its repository's own directory, and what kind of place it is. */
export interface VcsPlace {
  readonly kind: "workspace" | "derived" | "source_run";
  readonly root: string;
  /** The repository directory git uses for this work tree (`<root>/.git`, or `<main>/.git/worktrees/<name>`). */
  readonly gitdir: string;
  /** The read-write folder of the project this place belongs to, when it is that folder or derived from it. */
  readonly output: string | null;
  readonly workspace_id: string | null;
  readonly derived: string | null;
}

/**
 * Whether a file of this place is on the credential list (C-03). Judged by the linked folder's own path: a derived work tree lies beside that
 * folder under a hashed name, so neither its path nor the repository-relative one says that the repository is `~/.ssh` or `~/.config`.
 */
export const isCredentialPlaceFile = (place: Pick<VcsPlace, "root" | "output">, file: string): boolean =>
  isCredentialPath(file) || isCredentialPath(path.join(place.output ?? place.root, file));

/**
 * The `.git` of a directory, read as files: a directory for the folder itself; for a derived work tree, a `gitdir:` file naming
 * `<folder>/.git/worktrees/<n>` whose own `gitdir` file names this directory's `.git` back and whose `commondir` names the folder's `.git`.
 * Anything else, a link included, is another repository and refused. A directory without `.git` is not a repository.
 */
export async function repositoryOf(root: string, expect: { readonly kind: VcsPlace["kind"]; readonly output: string | null }): Promise<{ gitdir: string; output: string | null }> {
  const dotGit = path.join(root, ".git");
  const found = await lstat(dotGit).catch(error => {
    if (code(error) === "ENOENT" || code(error) === "ENOTDIR") return null;
    throw error;
  });
  if (!found) throw vcsErrors.not_a_repository("No repository at the folder root", { key: "workbench.plugin-vcs.error.not-repository" });
  if (found.isSymbolicLink()) throw vcsErrors.parent_repository("Repository metadata is a symlink", { key: "workbench.plugin-vcs.error.repository-location" });
  if (found.isDirectory()) {
    if (expect.kind === "derived") throw vcsErrors.parent_repository("Expected a linked worktree in the derived directory", { key: "workbench.plugin-vcs.error.worktree-repository" });
    return { gitdir: dotGit, output: expect.kind === "workspace" ? root : null };
  }
  if (!found.isFile() || expect.kind === "workspace") throw vcsErrors.parent_repository("Unexpected repository pointer or file type", { key: "workbench.plugin-vcs.error.repository-location" });
  const target = /^gitdir:\s*(.+)$/u.exec(oneLine(await pointer(dotGit)) ?? "")?.[1];
  const gitdir = target ? await realOrNull(path.resolve(root, target)) : null;
  if (!gitdir || path.basename(path.dirname(gitdir)) !== "worktrees" || path.basename(path.dirname(path.dirname(gitdir))) !== ".git") {
    throw vcsErrors.parent_repository("Repository pointer does not resolve to a worktree", { key: "workbench.plugin-vcs.error.repository-location" });
  }
  const main = path.dirname(path.dirname(path.dirname(gitdir)));
  if (expect.kind === "derived" && main !== expect.output) throw vcsErrors.parent_repository("Derived worktree belongs to another repository", { key: "workbench.plugin-vcs.error.worktree-repository" });
  // A run's frozen place reads either the Host's earlier writers' folder of that repository or an installation's derived area under it.
  if (expect.kind === "source_run" && !inside(path.join(path.dirname(main), WRITERS, shortHash(main)), root)) {
    throw vcsErrors.parent_repository("Source worktree is outside the repository's writer area", { key: "workbench.plugin-vcs.error.worktree-repository" });
  }
  const back = oneLine(await pointer(path.join(gitdir, "gitdir")));
  const common = oneLine(await pointer(path.join(gitdir, "commondir")));
  const backReal = back ? await realOrNull(path.resolve(gitdir, back)) : null;
  const commonReal = common ? await realOrNull(path.resolve(gitdir, common)) : null;
  const mainGit = await realOrNull(path.join(main, ".git"));
  if (backReal !== dotGit || !commonReal || commonReal !== mainGit) throw vcsErrors.parent_repository("Worktree and repository pointers disagree", { key: "workbench.plugin-vcs.error.worktree-repository" });
  return { gitdir, output: main };
}

/** The directory itself, at its real path, a directory: a replaced folder or a link is not the folder the library verified. */
export async function sameRealDirectory(value: string): Promise<string> {
  if (!path.isAbsolute(value)) throw vcsErrors.directory_denied("Verified directory path is no longer absolute", { key: "workbench.plugin-vcs.error.folder-changed" });
  const real = await realOrNull(value);
  const found = real === value ? await lstat(value).catch(() => null) : null;
  if (!found?.isDirectory()) throw vcsErrors.directory_denied("Directory no longer resolves to its verified path", { key: "workbench.plugin-vcs.error.folder-changed" });
  return real!;
}

/** An existing derived directory of this installation: every segment under the namespace a directory and not a link, its real path itself. */
export async function derivedDirectory(output: string, installId: string, name: string): Promise<string> {
  const namespace = derivedNamespace(output, installId), target = path.join(namespace, name);
  let at = path.dirname(output);
  for (const segment of path.relative(at, target).split(path.sep)) {
    at = path.join(at, segment);
    const found = await lstat(at).catch(() => null);
    if (!found || found.isSymbolicLink() || !found.isDirectory()) throw vcsErrors.directory_denied("Derived directory is missing or was replaced", { key: "workbench.plugin-vcs.error.worktree-missing" });
  }
  if (await realOrNull(target) !== target) throw vcsErrors.directory_denied("Derived directory resolves to a different path", { key: "workbench.plugin-vcs.error.worktree-missing" });
  return target;
}

/**
 * Makes the folders down to this installation's namespace (not the derived directory itself, which `git worktree add` makes) and answers its
 * path: each folder made or found is a directory at its own real path, never a link (`workspace-git-worktrees.ts`'s `ensureDirectory`).
 */
export async function allocateDerived(output: string, installId: string, name: string, assertCurrent: () => void): Promise<string> {
  const namespace = derivedNamespace(output, installId);
  let at = path.dirname(output);
  for (const segment of path.relative(at, namespace).split(path.sep)) {
    at = path.join(at, segment);
    assertCurrent();
    await mkdir(at).catch(error => { if (code(error) !== "EEXIST") throw error; });
    const found = await lstat(at);
    if (found.isSymbolicLink() || !found.isDirectory() || await realOrNull(at) !== at) throw vcsErrors.link_refused("Worktree parent is not a real directory", { key: "workbench.plugin-vcs.error.worktree-parent" });
  }
  const target = path.join(namespace, name);
  const existing = await lstat(target).catch(() => null);
  if (existing && (existing.isSymbolicLink() || !existing.isDirectory())) throw vcsErrors.link_refused("Worktree name is taken by a non-directory or a link", { key: "workbench.plugin-vcs.error.worktree-name-taken" });
  return target;
}

/** Walks `segments` under `root` with `lstat`: every parent a directory, none a link; answers the final entry (or null when missing). */
async function walk(root: string, segments: readonly string[], create: boolean): Promise<{ target: string; entry: Awaited<ReturnType<typeof lstat>> | null }> {
  let at = root;
  for (const segment of segments.slice(0, -1)) {
    at = path.join(at, segment);
    let found = await lstat(at).catch(error => {
      if (code(error) === "ENOENT") return null;
      throw error;
    });
    if (!found && create) {
      await mkdir(at).catch(error => { if (code(error) !== "EEXIST") throw error; });
      found = await lstat(at);
    }
    if (!found) return { target: path.join(root, ...segments), entry: null };
    if (found.isSymbolicLink()) throw vcsErrors.link_refused("Path traverses a symbolic link", { key: "workbench.plugin-vcs.error.symlink" });
    if (!found.isDirectory()) throw vcsErrors.file_invalid("Path component is not a directory", { key: "workbench.plugin-vcs.error.not-folder" });
    if (!inside(root, await realpath(at))) throw vcsErrors.link_refused("Path resolves outside the working directory", { key: "workbench.plugin-vcs.error.outside-folder" });
  }
  const target = path.join(root, ...segments);
  const entry = await lstat(target).catch(error => {
    if (code(error) === "ENOENT") return null;
    throw error;
  });
  if (entry?.isSymbolicLink()) throw vcsErrors.link_refused("Target is a symbolic link", { key: "workbench.plugin-vcs.error.symlink" });
  return { target, entry };
}

/** Git's --force skips its populated-submodule check. Keep it for reviewed discards without opening the nested repository. */
export async function assertNoPopulatedSubmodules(root: string, gitdir: string, staged: string): Promise<void> {
  const refused = () => vcsErrors.directory_denied("Cannot move or remove a worktree with submodules", { key: "workbench.plugin-vcs.error.worktree-submodules" });
  if ((await walk(gitdir, ["modules"], false)).entry) throw refused();
  for (const row of staged.split("\0")) {
    // Git's index format: mode 160000 is a gitlink; the path follows the first tab.
    if (!row.startsWith("160000 ")) continue;
    const name = row.slice(row.indexOf("\t") + 1);
    if (!validRepoPath(name) || name.includes("\uFFFD")) throw refused();
    if ((await walk(root, [...name.split("/"), ".git"], false)).entry) throw refused();
  }
}

/** A regular UTF-8 file (the caller has judged it: `isCredentialPlaceFile`) of a derived directory or a run's frozen place, decoded in bounded reads within the caller's byte budget. */
export async function readPlaceFile(root: string, file: string, maxBytes: number): Promise<{ text: string; fingerprint: string; mode: "100644" | "100755" }> {
  if (!validRepoPath(file)) throw vcsErrors.path_invalid("Invalid repository-relative path", { key: "workbench.plugin-vcs.error.repository-path" });
  const { target, entry } = await walk(root, file.split("/"), false);
  if (!entry) throw vcsErrors.file_invalid("Requested file does not exist", { key: "workbench.agent-review.file-missing" });
  if (!entry.isFile()) throw vcsErrors.file_invalid("Read target is not a regular file", { key: "workbench.project.error.text-only" });
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat();
    if (!opened.isFile()) throw vcsErrors.file_invalid("Opened file is not a regular file", { key: "workbench.project.error.text-only" });
    const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const hash = createHash("sha256"), parts: string[] = [];
    const tooLarge = () => vcsErrors.output_too_large("File exceeds the requested byte limit", { key: "workbench.plugin-vcs.error.file-too-large", args: { limit: maxBytes } }, { max_bytes: maxBytes });
    if (opened.size > maxBytes) throw tooLarge();
    let total = 0, units = 0;
    const append = (bytes?: Buffer) => {
      let text: string;
      try { text = utf8.decode(bytes, { stream: bytes !== undefined }); }
      catch { throw vcsErrors.file_invalid("File is not valid UTF-8", { key: "workbench.import.file-cannot-be-read-save-text-files-utf" }); }
      units += text.length;
      if (units > bufferConstants.MAX_STRING_LENGTH) throw vcsErrors.output_too_large("File exceeds the maximum string length", { key: "workbench.plugin-owner-files.error.too-large" });
      parts.push(text);
    };
    for await (const bytes of handle.createReadStream({ autoClose: false })) {
      total += bytes.length;
      if (total > maxBytes) throw tooLarge();
      if (bytes.includes(0)) throw vcsErrors.file_invalid("Text file contains a NUL byte", { key: "workbench.project.error.text-only" });
      hash.update(bytes);
      append(bytes);
    }
    append();
    const after = await handle.stat();
    const named = (await walk(root, file.split("/"), false)).entry;
    if (!named || after.ino !== named.ino || after.dev !== named.dev || opened.size !== after.size || opened.mtimeMs !== after.mtimeMs || opened.ctimeMs !== after.ctimeMs) {
      throw vcsErrors.file_invalid("File changed during the read", { key: "workbench.plugin-vcs.error.file-changed" });
    }
    return { text: parts.join(""), fingerprint: hash.digest("hex"), mode: after.mode & 0o100 ? "100755" : "100644" };
  } finally { await handle.close().catch(() => undefined); }
}

/** The live index's bytes, or null when the repository has none yet; anything but a regular file is refused. */
export async function indexBytes(file: string): Promise<Buffer | null> {
  const found = await lstat(file).catch(error => {
    if (code(error) === "ENOENT") return null;
    throw error;
  });
  if (!found) return null;
  if (!found.isFile()) throw vcsErrors.file_invalid("Index is not a regular file", { key: "workbench.plugin-vcs.error.index-unreadable" });
  return readFile(file);
}

/** Whether another Git writer holds the index's lock now (any entry at `index.lock`, a link included). */
export async function indexLocked(file: string): Promise<boolean> {
  return lstat(file + ".lock").then(() => true, error => {
    if (code(error) === "ENOENT") return false;
    throw error;
  });
}

/** One file of an approved review, as the platform will write it (`writeReviewedFiles`). */
export interface VcsReviewedWrite {
  readonly path: string;
  readonly before_fingerprint: string | null;
  readonly after_text: string | null;
  readonly after_mode: "100644" | "100755" | null;
}

/**
 * Writes reviewed files into a read-write directory (S-git-plugin-command-scope ⑨, S-11): every path checked, every `before_fingerprint`
 * compared (deletions too), and only then written, each through a temporary file renamed over the old one; a deletion removes only a
 * regular file. A failure after the first write is `vcs.uncertain`. `assertCurrent` runs right before each write.
 */
export async function writeReviewedFiles(root: string, files: readonly VcsReviewedWrite[], assertCurrent: () => Promise<void>): Promise<void> {
  const current = async (file: VcsReviewedWrite) => {
    const { target, entry } = await walk(root, file.path.split("/"), false);
    if (entry && !entry.isFile()) throw vcsErrors.file_invalid("Reviewed write target is not a regular file", { key: "workbench.plugin-vcs.error.regular-file-only" });
    const fingerprint = entry ? vcsFingerprint(await readFile(target)) : null;
    if (fingerprint !== file.before_fingerprint) throw vcsErrors.fingerprint_mismatch("File fingerprint changed after review", { key: "workbench.plugin-vcs.error.file-changed-after-review" });
    return target;
  };
  for (const file of files) await current(file);
  await assertCurrent();
  let written = 0;
  try {
    for (const file of files) {
      await assertCurrent();
      const target = await current(file);
      if (file.after_text === null) {
        await unlink(target);
        written++;
        continue;
      }
      await walk(root, file.path.split("/"), true);
      const temporary = path.join(path.dirname(target), `.molis-vcs-${randomBytes(8).toString("hex")}`);
      const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, file.after_mode === "100755" ? 0o755 : 0o644);
      try {
        try {
          await handle.writeFile(file.after_text);
          await handle.chmod(file.after_mode === "100755" ? 0o755 : 0o644);
          await handle.sync();
        } finally { await handle.close(); }
        await current(file);
        await rename(temporary, target);
      }
      catch (error) {
        await unlink(temporary).catch(() => undefined);
        throw error;
      }
      written++;
    }
  } catch (error) {
    if (written > 0) throw vcsErrors.uncertain("Reviewed file changes were only partially applied", { key: "workbench.plugin-vcs.error.partial-write" }, { written });
    throw error;
  }
}

/**
 * Replaces the live index with a prepared one under git's lock protocol (`publishIndex`): `index.lock` taken with O_EXCL (an existing lock is
 * refused), `expected` compared again under the lock, then written, synced and renamed. A failure after the rename is `vcs.uncertain`.
 */
export async function replaceIndex(indexFile: string, bytes: Buffer, expected: string | null, assertCurrent: () => Promise<void>): Promise<void> {
  const lockPath = indexFile + ".lock";
  const checksum = async () => {
    const live = await indexBytes(indexFile);
    return live === null ? null : vcsFingerprint(live);
  };
  let lock: Awaited<ReturnType<typeof open>> | undefined, created = false, renamed = false;
  try {
    try {
      lock = await open(lockPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
      created = true;
    }
    catch (error) {
      if (code(error) === "EEXIST") throw vcsErrors.index_locked("Index lock already exists", { key: "workbench.prologue.error.index-busy" });
      throw error;
    }
    if (await checksum() !== expected) throw vcsErrors.index_changed("Index checksum changed after review", { key: "workbench.plugin-vcs.error.index-changed" });
    await lock.writeFile(bytes);
    await lock.sync();
    await lock.close();
    lock = undefined;
    await assertCurrent();
    await rename(lockPath, indexFile);
    renamed = true;
    const directory = await open(path.dirname(indexFile), constants.O_RDONLY);
    try { await directory.sync(); } finally { await directory.close(); }
  } catch (error) {
    if (renamed) throw vcsErrors.uncertain("Index was replaced but directory sync was not confirmed", { key: "workbench.plugin-vcs.error.index-uncertain" });
    throw error;
  } finally {
    if (lock) await lock.close().catch(() => undefined);
    // Only a lock this call made is removed: another process's lock stays where it is.
    if (created && !renamed) await unlink(lockPath).catch(() => undefined);
  }
}

/**
 * The derived directories plugins allocated under an output (git-plugin-contract-design §2(c) 「派生目录」), as the Agent Host reads them:
 * where a round may run besides the output itself, replacing the Host's own Git worktree listing (batch 109-2).
 *
 * There is no table: the registry is the directory tree `<output parent>/.molis-work-writers/<hash(root)>/<install-key>/<name>`. An
 * installation that is stopped or removed keeps its directories (UPP-03, S-82) but none of them is a place to run until it is added back;
 * a directory of an installation no longer on record is never claimed. `vcs.allocate` (`plugin-vcs-service.ts`) makes them with the same
 * names: both take them from `derivedNamespace` in `plugin-vcs-files.ts`.
 */

/** Installation states whose derived directories are not places to run: stopped, removed, or held back by the platform. */
const NOT_RUNNABLE: ReadonlySet<PluginInstanceRecord["state"]> = new Set(["disabled", "uninstalled", "quarantined"]);

export interface DerivedDirectory {
  readonly install_id: string;
  /** The name the installation allocated it under; what a round names as its worktree. */
  readonly worktree_id: string;
  readonly canonical_path: string;
}

/**
 * The derived directories of this output that are places to run now: each a real directory (no link anywhere on the way) of an
 * installation on record and not stopped or removed. Unreadable folders answer none, never an error: no directory is a place to run.
 */
export function readDerivedDirectories(outputPath: string, installs: readonly Pick<PluginInstanceRecord, "install_id" | "state">[]): readonly DerivedDirectory[] {
  const found: DerivedDirectory[] = [];
  for (const install of installs) {
    if (NOT_RUNNABLE.has(install.state)) continue;
    const own = derivedNamespace(path.resolve(outputPath), install.install_id);
    if (!plainDirectory(own)) continue;
    let names: string[];
    try { names = readdirSync(own); } catch { continue; }
    for (const name of names.sort()) {
      const directory = path.join(own, name);
      if (plainDirectory(directory)) found.push({ install_id: install.install_id, worktree_id: name, canonical_path: directory });
    }
  }
  return found;
}

/** A directory reached without following any link: its real path is the path itself. */
function plainDirectory(directory: string): boolean {
  try {
    if (!lstatSync(directory).isDirectory()) return false;
    return realpathSync.native(directory) === directory;
  } catch { return false; }
}
