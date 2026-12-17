import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, linkSync, renameSync, rmSync, type ReadStream } from "node:fs";
import { mkdir, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import type { ProjectDataDeclaration } from "@molis-ai/molis-work-contracts/modules/projects";
import type { HomeStoreDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * The 成果库's originals that are too big to sit in a version's record (onboarding limits, user 2026-10-22): one file per content
 * digest, per project, in the 成果库's own directory of the Home. An original up to this size stays inline in the version, as
 * `original_file.data_base64`; a bigger one is kept here and the version names it by `sha256` and `size_bytes`. Both shapes are
 * current: which one a version has follows from the original's size, so no version is ever rewritten from one to the other.
 */
export { ARTIFACT_ORIGINAL_INLINE_MAX_BYTES } from "@molis-ai/molis-work-contracts/modules/artifacts";

/** This store in the Home's store registry: `artifacts/projects/<project>/originals/<sha256>`. */
export const ARTIFACTS_HOME_STORE: HomeStoreDeclaration = { path: "artifacts" };

/**
 * What the 成果库 keeps in the Home for a project, for the project's deletion: the project's directory of originals. It is the
 * module's, like Functions' and Characters' data, so the Host names this owner itself (PG-024); it works on the files, so any
 * process on the Home can run it, and it is idempotent.
 */
export const artifactsProjectData: ProjectDataDeclaration = {
  label: { key: "workbench.project-deletion.artifact-originals" },
  purge: (home, projectId) => rm(projectDirectory(home, projectId), { recursive: true, force: true }),
};

/** An original kept in the store, as a version names it. */
export interface StoredArtifactOriginal { sha256: string; size_bytes: number }

const DIGEST = /^[0-9a-f]{64}$/u;

function projectDirectory(home: string, projectId: string): string {
  if (!projectId) throw new Error("project id required");
  return join(home, ARTIFACTS_HOME_STORE.path, "projects", encodeURIComponent(projectId).replaceAll(".", "%2E"));
}

/** The project's folder of originals; it may not exist yet. */
export function artifactOriginalsDirectory(home: string, projectId: string): string {
  return join(projectDirectory(home, projectId), "originals");
}

/** Where a stored original is; only a well-formed digest names one (never a path a caller wrote). */
export function artifactOriginalPath(home: string, projectId: string, sha256: string): string {
  if (!DIGEST.test(sha256)) throw new Error("invalid original digest");
  return join(artifactOriginalsDirectory(home, projectId), sha256);
}

/**
 * Copies a file into the project's store under its digest, streaming (no size limit, no whole file in memory). The same bytes
 * imported twice are one file. The source is the Host's: a file the person gave its entry (`ActionCallContext.original_file`).
 */
export async function storeArtifactOriginal(home: string, projectId: string, sourcePath: string, signal?: AbortSignal): Promise<StoredArtifactOriginal> {
  const staged = await stageArtifactOriginal(home, projectId, sourcePath, signal);
  try { staged.publish(); return staged.original; }
  finally { staged.finish(true); }
}

export interface StagedArtifactOriginal {
  original: StoredArtifactOriginal;
  publish(): void;
  finish(registered: boolean): void;
}

/** Stream to a private name. Publish only during the synchronous version write after its last permission check. */
export async function stageArtifactOriginal(home: string, projectId: string, sourcePath: string, signal?: AbortSignal): Promise<StagedArtifactOriginal> {
  const directory = artifactOriginalsDirectory(home, projectId);
  await mkdir(directory, { recursive: true });
  const temporary = join(directory, `.incoming-${randomUUID()}`);
  const hash = createHash("sha256");
  let size = 0;
  try {
    await pipeline(createReadStream(sourcePath), new Transform({ transform(chunk: Buffer, _encoding, done) { hash.update(chunk); size += chunk.length; done(null, chunk); } }),
      createWriteStream(temporary, { flags: "wx" }), ...signal ? [{ signal }] : []);
    const sha256 = hash.digest("hex");
    const target = join(directory, sha256);
    let created = false;
    return {
      original: { sha256, size_bytes: size },
      publish() {
        signal?.throwIfAborted();
        try { linkSync(temporary, target); created = true; }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          // Repair an existing copy, but never claim a shared name for rollback.
          renameSync(temporary, target);
        }
      },
      finish(registered) {
        try { if (!registered && created) rmSync(target, { force: true }); }
        finally { rmSync(temporary, { force: true }); }
      },
    };
  } catch (error) { await rm(temporary, { force: true }); throw error; }
}

/**
 * A stored original to send on, as a stream (any size, never whole in memory), or null when the store no longer has it as the version
 * names it (the version then says its file is missing).
 */
export async function openArtifactOriginal(home: string, projectId: string, original: StoredArtifactOriginal): Promise<ReadStream | null> {
  const handle = await open(artifactOriginalPath(home, projectId, original.sha256), "r").catch(() => null);
  if (!handle) return null;
  if ((await handle.stat()).size !== original.size_bytes) { await handle.close(); return null; }
  return handle.createReadStream();
}
