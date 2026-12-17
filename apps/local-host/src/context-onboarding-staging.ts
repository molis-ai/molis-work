import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, renameSync } from "node:fs";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONTEXT_ONBOARDING_HOME_STORE, contextJourneyId } from "./context-onboarding-store.js";
import { contextOnboardingErrors, type ContextFailure } from "./context-onboarding-errors.js";

/**
 * What one round of onboarding keeps on disk until its project is adopted (no limits, user 2026-10-22): the files the person handed
 * in, the text read out of each, and the batch notes the summary is built from, each under its content digest. The journey's row
 * names them by digest only, so its checkpoints stay small however many and however large the materials are. The directory goes
 * when the journey completes.
 */
export interface StagedText { sha256: string; bytes: number; chars: number }

const DIGEST = /^[0-9a-f]{64}$/u;
export const isStagedDigest = (value: unknown): value is string => typeof value === "string" && DIGEST.test(value);

function journeyDirectory(home: string, id: string): string {
  return join(home, CONTEXT_ONBOARDING_HOME_STORE.path, "journeys", contextJourneyId(id));
}
function staged(home: string, id: string, kind: "files" | "texts" | "notes", sha256: string): string {
  if (!isStagedDigest(sha256)) throw new ActionError("actions.input_invalid", "Invalid staging digest", { text_key: "common.error.invalid" });
  return join(journeyDirectory(home, id), kind, sha256);
}

/** No room left on the disk: a failure of the machine, not of the file, so reading stops there and goes on at that file later. */
export function diskFull(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOSPC" || code === "EDQUOT";
}

/** Why a file the Host could not hold whole was not read, in the person's words rather than Node's; null for any other failure. */
export function unreadableReason(error: unknown): ContextFailure | null {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ERR_FS_FILE_TOO_LARGE") return { code, text_key: "workbench.context-onboarding.error.file-size" };
  if (code === "ERR_STRING_TOO_LONG") return { code, text_key: "workbench.context-onboarding.error.text-size" };
  return null;
}

/**
 * Streams one file into the journey's staging under its digest; the same bytes twice are one file. No size limit. `assertCurrent` is asked
 * right before the file is published: a call that stopped counting leaves nothing under the digest, and takes nothing away that was there (C-09).
 */
export async function stageContextUpload(home: string, id: string, body: Readable | Buffer, assertCurrent?: () => void): Promise<{ sha256: string; size_bytes: number }> {
  const directory = join(journeyDirectory(home, id), "files");
  await mkdir(directory, { recursive: true });
  const temporary = join(directory, `.incoming-${randomUUID()}`), hash = createHash("sha256");
  let size = 0;
  try {
    if (Buffer.isBuffer(body)) { hash.update(body); size = body.length; await writeFile(temporary, body, { flag: "wx" }); }
    else await pipeline(body, new Transform({ transform(chunk: Buffer, _encoding, done) { hash.update(chunk); size += chunk.length; done(null, chunk); } }), createWriteStream(temporary, { flags: "wx" }));
    const sha256 = hash.digest("hex");
    assertCurrent?.();
    renameSync(temporary, join(directory, sha256));
    return { sha256, size_bytes: size };
  } finally { await rm(temporary, { force: true }); }
}

/** Where a staged file is, for a reader that offers it on (the 成果库's import); throws when it is not there. */
export async function stagedFilePath(home: string, id: string, sha256: string): Promise<string> {
  const path = staged(home, id, "files", sha256);
  if (!(await stat(path).catch(() => null))?.isFile()) throw contextOnboardingErrors.invalid("Staged file missing", { key: "workbench.context-onboarding.error.select-again" });
  return path;
}
/** A staged file's size; 0 when it is not there (reading it says so). */
export async function stagedFileSize(home: string, id: string, sha256: string): Promise<number> {
  return (await stat(staged(home, id, "files", sha256)).catch(() => null))?.size ?? 0;
}
export async function readStagedFile(home: string, id: string, sha256: string): Promise<Buffer> {
  return readFile(await stagedFilePath(home, id, sha256));
}

/** The text read out of a file, under its digest; `assertCurrent` is asked right before it is published, as for an upload. */
export async function stageContextText(home: string, id: string, text: string, assertCurrent?: () => void): Promise<StagedText> {
  const bytes = Buffer.from(text, "utf8"), sha256 = createHash("sha256").update(bytes).digest("hex");
  const path = staged(home, id, "texts", sha256);
  await mkdir(join(journeyDirectory(home, id), "texts"), { recursive: true });
  const temporary = path + "." + randomUUID();
  try {
    await writeFile(temporary, bytes, { flag: "wx" });
    assertCurrent?.();
    renameSync(temporary, path);
  } finally { await rm(temporary, { force: true }); }
  return { sha256, bytes: bytes.length, chars: text.length };
}
export async function readStagedText(home: string, id: string, text: StagedText): Promise<string> {
  return readFile(staged(home, id, "texts", text.sha256), "utf8");
}
export async function hasStagedText(home: string, id: string, text: StagedText): Promise<boolean> {
  const item = await stat(staged(home, id, "texts", text.sha256)).catch(() => null);
  return !!item?.isFile() && item.size === text.bytes;
}

/** The answer and its output status are published together, including across a restart. */
interface StagedNote { body: string; truncated: boolean }
export async function readStagedNote(home: string, id: string, key: string): Promise<StagedNote | null> {
  const raw = await readFile(staged(home, id, "notes", key), "utf8").catch(() => null);
  return raw === null ? null : JSON.parse(raw) as StagedNote;
}
export async function stageNote(home: string, id: string, key: string, note: StagedNote, beforePublish: () => Promise<void>): Promise<void> {
  const path = staged(home, id, "notes", key), directory = join(journeyDirectory(home, id), "notes");
  await mkdir(directory, { recursive: true });
  const temporary = join(directory, `.incoming-${randomUUID()}`);
  try {
    await writeFile(temporary, JSON.stringify(note), { flag: "wx" });
    await beforePublish();
    renameSync(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** The rounds that have staging on disk, by journey id. */
export async function stagedJourneyIds(home: string): Promise<{ id: string; modified_ms: number }[]> {
  const root = join(home, CONTEXT_ONBOARDING_HOME_STORE.path, "journeys");
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  return Promise.all(entries.filter(entry => entry.isDirectory()).map(async entry => ({ id: entry.name, modified_ms: (await stat(join(root, entry.name))).mtimeMs })));
}

/** The round is adopted: what it staged goes. */
export async function removeJourneyStaging(home: string, id: string): Promise<void> {
  await rm(journeyDirectory(home, id), { recursive: true, force: true });
}
