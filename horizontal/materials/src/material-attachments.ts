import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, renameSync, rmSync } from "node:fs";
import { mkdir, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import {
  CONVERSATION_ATTACHMENT_LIMITS, CONVERSATION_ATTACHMENT_SUBJECT_KIND, type ConversationAttachment, type ConversationAttachmentContent,
  type ConversationAttachmentImageType, type ConversationAttachmentRequest, type ConversationAttachmentUploadRequest, type MaterialUpload,
  materialTypeOf, materialFormatOf,
} from "@molis-ai/molis-work-contracts/services/materials";
import { homeSlot, homeTable } from "@molis-ai/molis-work-host-base";
import { blobFromBytes, sqlPlaceholders, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { homeSqlitePath, openHomeBlockDatabase, type HomeStoreDeclaration, type HomeTables } from "@molis-ai/molis-work-storage";
import { boundedMaterialText, extractHomeMaterial, formatMaterialTextIssue, readMaterialBytes, readMaterialFile, runMaterialWorker } from "./material-extraction.js";
import { activationPartition } from "./activation-partition.js";
import { archiveOverLimit, OFFICE_ARCHIVE_LIMITS, officeWordArchive, OoxmlExtractionError } from "./ooxml-archive.js";

/**
 * Conversation attachments (platform capability audit 2026-11-14 §6): what the person brings into a conversation, kept by the
 * platform's material service so that the assistant, Coding and every other caller read it one way. One row per owner and content:
 * the caller's plugin installation, and its partition (a project, or `personal` for the personal space and a Home-level caller alike). The bytes are kept once by their sha256 in `blobs/`, never
 * changed, and dropped when no row names them any more. A document's text is read once, when it is attached, by the same readers
 * material import uses (PDF, Office, a picture's words, text). Audio and video are not read (batch 112).
 */
/** Plain folder for content-addressed attachment blobs (`conversation-attachments/blobs/`); metadata rows live in `home/home.db` (`SLIM-05`). */
export const CONVERSATION_ATTACHMENTS_HOME_STORE: HomeStoreDeclaration = { path: "conversation-attachments" };

const ATTACHMENTS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS attachments (
    plugin_id TEXT NOT NULL, install_id TEXT NOT NULL, project_id TEXT NOT NULL, sha256 TEXT NOT NULL,
    title TEXT NOT NULL, kind TEXT NOT NULL, media_type TEXT NOT NULL, byte_length INTEGER NOT NULL,
    text TEXT, text_meta TEXT, attached_at TEXT NOT NULL,
    PRIMARY KEY (plugin_id, install_id, project_id, sha256));
  CREATE INDEX IF NOT EXISTS attachments_by_content ON attachments (sha256);
`;

export const CONVERSATION_ATTACHMENTS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "horizontal/materials",
  schema: ATTACHMENTS_SCHEMA,
  forgetProject: {
    id: "conversation-attachments",
    label: null,
    forget(db, projectId, home) {
      if (!projectId) return;
      const shas = (db.prepare("SELECT DISTINCT sha256 FROM attachments WHERE project_id = ?").all(projectId) as Array<{ sha256: string }>).map(row => row.sha256);
      db.prepare("DELETE FROM attachments WHERE project_id = ?").run(projectId);
      if (!home) return;
      const blobs = path.join(home, CONVERSATION_ATTACHMENTS_HOME_STORE.path, "blobs");
      const named = db.prepare("SELECT 1 FROM attachments WHERE sha256 = ? LIMIT 1");
      for (const sha of shas) if (!named.get(sha)) rmSync(path.join(blobs, sha), { force: true });
    },
  },
};

/** Whose attachment it is: the caller's own installation, and its project, or null for the Home (kept in the personal space's rows). */
export interface AttachmentOwner { plugin_id: string; install_id: string; project_id: string | null }

export const attachmentErrors = defineErrorCodes("material.attachment", {
  invalid_name: "invalid",
  invalid_data: "invalid",
  unsupported: "invalid",
  too_large: "too_large",
  not_found: "not_found",
  not_image: "invalid",
  unreadable: "unavailable",
});

const SHA256 = /^[0-9a-f]{64}$/u;
const subjectId = (sha256: string) => `ca_${sha256}`;
const blobsOf = (home: string) => path.join(home, CONVERSATION_ATTACHMENTS_HOME_STORE.path, "blobs");
const ownerKey = (owner: AttachmentOwner) => [owner.plugin_id, owner.install_id, activationPartition(owner.project_id)] as const;

function withStore<T>(home: string, use: (db: ReturnType<typeof openHomeBlockDatabase>) => T): T {
  const db = openHomeBlockDatabase(home, CONVERSATION_ATTACHMENTS_HOME_TABLES);
  try { return use(db); } finally { db.close(); }
}

/** PNG, JPEG, GIF or WebP, by the bytes themselves: a name or a declared type says nothing. */
export function imageTypeOf(bytes: Uint8Array): ConversationAttachmentImageType | null {
  const head = Buffer.from(bytes.subarray(0, 12)).toString("latin1");
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return "image/webp";
  return null;
}

/** A file the Host received, where `receivingAttachment` put it: read from there and never whole in memory. */
export interface ReceivedAttachment { file_name: string; path: string }

/** A working file nothing finished with (the app was closed or stopped in the middle) is removed after this long. */
const ABANDONED_MS = 24 * 60 * 60 * 1000;
const swept = homeSlot("conversation-attachments-swept", () => ({ done: false }));

/** Where the Host writes a file as it arrives, beside the kept ones: keeping it is a rename. Whoever asked removes it when it was not kept. */
export async function receivingAttachment(home: string): Promise<string> {
  const directory = blobsOf(home);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const state = homeTable(home, swept);
  if (!state.done) {
    state.done = true;
    try {
      for (const name of await readdir(directory)) if (name.startsWith(".")) {
        const file = path.join(directory, name), found = await stat(file).catch(() => undefined);
        if (found && Date.now() - found.mtimeMs > ABANDONED_MS) await rm(file, { force: true });
      }
    } catch (error) {
      state.done = false;
      throw error;
    }
  }
  return path.join(directory, `.incoming-${randomUUID()}`);
}

/** What an attach was given, checked: in memory (a call's base64), or on disk (a file the Host received). */
interface Offered { name: string; size: number; sha256: string; head: Uint8Array; bytes?: Buffer; path?: string }

function checkedName(given: unknown): string {
  const name = typeof given === "string" ? given.trim() : "";
  if (!name || [...name].length > CONVERSATION_ATTACHMENT_LIMITS.title_chars || /[\\/\u0000-\u001f\u007f]/u.test(name) || name === "." || name === "..") throw attachmentErrors.invalid_name("Invalid attachment filename", { key: "common.error.invalid-filename" });
  return name;
}

const tooLarge = (bytes: number) => attachmentErrors.too_large("Attachment exceeds its size limit", { key: "workbench.assistant-attachments.file-too-large-for-limit", args: { limit: String(Math.floor(bytes / 1024 / 1024)) } });

/** The upload's name and bytes, checked before anything is allocated beyond the transport bound. */
function decoded(upload: MaterialUpload): Offered {
  const name = checkedName(upload?.file_name), limit = CONVERSATION_ATTACHMENT_LIMITS.inline_bytes;
  const encoded = upload.data_base64;
  if (encoded === "") throw attachmentErrors.invalid_data("Empty attachment", { key: "common.error.empty-upload-data" });
  if (typeof encoded !== "string" || encoded.length > Math.ceil(limit / 3) * 4) throw tooLarge(limit);
  if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(encoded)) throw attachmentErrors.invalid_data("Invalid attachment base64", { key: "common.error.invalid" });
  const bytes = Buffer.from(encoded, "base64");
  if (!bytes.length || bytes.toString("base64") !== encoded) throw attachmentErrors.invalid_data("Empty attachment or invalid base64", { key: "common.error.empty-upload-data" });
  if (bytes.length > limit) throw tooLarge(limit);
  return { name, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), head: bytes, bytes };
}

async function digestOfFile(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const part of createReadStream(file, signal ? { signal } : {})) hash.update(part as Buffer);
  return hash.digest("hex");
}

async function received(file: ReceivedAttachment, signal?: AbortSignal): Promise<Offered> {
  const name = checkedName(file.file_name), { size } = await stat(file.path);
  if (!size) throw attachmentErrors.invalid_data("Empty attachment", { key: "common.error.empty-upload-data" });
  if (size > CONVERSATION_ATTACHMENT_LIMITS.document_bytes) throw tooLarge(CONVERSATION_ATTACHMENT_LIMITS.document_bytes);
  // One a call could have carried is read as such a one is.
  if (size <= CONVERSATION_ATTACHMENT_LIMITS.inline_bytes) {
    const bytes = await readFile(file.path, signal ? { signal } : {});
    return { name, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), head: bytes, bytes };
  }
  const handle = await open(file.path, "r"), head = Buffer.alloc(16);
  try { await handle.read(head, 0, head.length, 0); } finally { await handle.close(); }
  return { name, size, sha256: await digestOfFile(file.path, signal), head, path: file.path };
}

/** Why an Office archive was not opened, in the attachment's words; any other failure as it is. */
function officeRefusal(error: unknown): unknown {
  if (!(error instanceof OoxmlExtractionError)) return error;
  return archiveOverLimit(error)
    ? attachmentErrors.too_large("Office attachment exceeds archive limits", { key: "workbench.material.error.split" })
    : attachmentErrors.invalid_data("Invalid Office attachment", { key: "workbench.material.error.bad-document" });
}

/** How a file that is not an Office one is read, by its name: a source or a data file no reader names (`.py`, `.yaml`) is text. */
function attachedTypeOf(name: string): NonNullable<ReturnType<typeof materialTypeOf>> {
  const type = materialTypeOf(name) ?? (materialFormatOf(name)?.editable_source ? "text" : null);
  if (type === null) throw attachmentErrors.unsupported("Unsupported attachment format", { key: "workbench.material.error.attachment-format" });
  return type;
}

/** A document's text, read by the platform's own readers; keeps extracted text up to the L5-16 conversation attachment buffer (`inline_bytes`, 25 MiB). */
async function documentText(name: string, bytes: Buffer, signal: AbortSignal | undefined): Promise<{ text: string; meta: NonNullable<ConversationAttachment["text"]> }> {
  const office = materialFormatOf(name)?.office;
  // R8 L5-16: hold at most CONVERSATION_ATTACHMENT_LIMITS.inline_bytes (25 MiB) of extracted text in memory for one document.
  const max = CONVERSATION_ATTACHMENT_LIMITS.inline_bytes;
  if (office) {
    const { text: body } = await runMaterialWorker<{ text: string }>("material-office-worker.js", { bytes: new Uint8Array(bytes), type: office, plain: true }, { signal }, "Document");
    const text = boundedMaterialText(body, { maxCharacters: max, maxTextBytes: max });
    const truncated = text !== body;
    return {
      text,
      meta: {
        chars: text.length,
        truncated,
        pages: null,
        coverage: text.trim() ? (truncated ? "partial" : "sufficient") : "insufficient",
        issues: truncated ? [formatMaterialTextIssue({ kind: "text-limit" })] : [],
      },
    };
  }
  const type = attachedTypeOf(name);
  // Keep extracted text bounded to the L5-16 25 MiB cap for the attachment's range reader (PDFs still read all pages within the buffer).
  const read = type !== "image"
    ? await readMaterialBytes({ file_name: name, bytes }, max, signal ? { signal } : {})
    : await extractHomeMaterial({ file_name: name, blob: blobFromBytes(bytes) }, { ...(signal ? { signal } : {}), textFormat: "markdown" });
  return { text: read.text, meta: { chars: read.text.length, truncated: read.coverage.truncated === true, pages: type === "pdf" && read.coverage.processed_pages ? read.coverage.total_pages : null, coverage: read.coverage.status, issues: read.coverage.issues.slice(0, 20) } };
}

/** The text of a document too large to hold: read from disk, and only as much of it kept as a document held in memory could have had. */
async function largeDocumentText(name: string, file: { path: string; size: number }, signal: AbortSignal | undefined): Promise<{ text: string; meta: NonNullable<ConversationAttachment["text"]> }> {
  if (materialFormatOf(name)?.office) {
    let words: Buffer | null;
    try { words = await officeWordArchive(file.path, file.size, signal); }
    catch (error) { throw officeRefusal(error); }
    if (words) return documentText(name, words, signal);
    // An older format is no archive of parts: its reader needs the whole file, so it may be no larger than an archive's words.
    if (file.size > OFFICE_ARCHIVE_LIMITS.maxExpandedBytes) throw attachmentErrors.too_large("Older Office format exceeds the reader's buffer", { key: "workbench.material.error.split" });
  } else attachedTypeOf(name);
  const read = await readMaterialFile({ file_name: name, ...file }, CONVERSATION_ATTACHMENT_LIMITS.inline_bytes, signal ? { signal } : {});
  return { text: read.text, meta: { chars: read.text.length, truncated: read.coverage.truncated === true, pages: read.coverage.processed_pages && materialTypeOf(name) === "pdf" ? read.coverage.total_pages : null, coverage: read.coverage.status, issues: read.coverage.issues.slice(0, 20) } };
}

async function stillMatches(target: string, file: Offered, signal?: AbortSignal): Promise<boolean> {
  try {
    if ((await stat(target)).size !== file.size) return false;
    return await digestOfFile(target, signal) === file.sha256;
  } catch (error) { if (errorCode(error) === "ENOENT") return false; throw error; }
}

function attachmentOf(row: AttachmentRow): ConversationAttachment {
  const ref: MaterialRef = { subject: { kind: CONVERSATION_ATTACHMENT_SUBJECT_KIND, id: subjectId(row.sha256) }, pin: { mode: "current", read_revision: row.sha256 } };
  return { ref, title: row.title, kind: row.kind, media_type: row.media_type, byte_length: row.byte_length, ...(row.text_meta ? { text: JSON.parse(row.text_meta) as NonNullable<ConversationAttachment["text"]> } : {}) };
}
interface AttachmentRow { sha256: string; title: string; kind: "image" | "document"; media_type: string; byte_length: number; text: string | null; text_meta: string | null }
type AttachmentWrite = ConversationAttachmentUploadRequest & { beforeEffect?: () => void | Promise<void> };
/** Host-owned views can download an original once the caller's saved reference has been checked. */
export type AttachmentRead = Omit<ConversationAttachmentRequest, "as"> & { as: ConversationAttachmentRequest["as"] | "original" };
export type AttachmentReadResult = ConversationAttachmentContent & { original?: Uint8Array };
/**
 * What one attach call did. `created` is whether this call wrote the owner's row, or found the same bytes already kept.
 * The caller settles it once: `keep()` when it uses the attachment, `letGo()` when it cannot. A row an offer wrote is held by that
 * offer and by every later offer that found it before all of them settled; it is forgotten when the last of them lets go and none kept it.
 * A row found already settled is someone else's: settling it does nothing.
 */
export type KeptAttachment = { attachment: ConversationAttachment; created: boolean; keep(): void; letGo(): Promise<void> };
type Published = { attachment: ConversationAttachment; created: boolean };
/** Same-key offers and releases, one after another. */
const attaching = new Map<string, Promise<unknown>>();
/** A row an offer wrote whose holders (that offer, and later offers that found it) have not all settled. Memory only. */
type Watch = { holders: number; kept: boolean };
const unsettled = new Map<string, Watch>();

/**
 * Keeps one file the person brought, for this owner. A picture (by its bytes) is kept as it is, up to 5 MB; any other file is read
 * for its text once: up to 25 MB as base64 in the call, up to 500 MB as a file the Host received. The same bytes attached again by the same owner are the same attachment, read again for nothing.
 * `beforeEffect` runs after the reading and right before the write: a cancelled or revoked call keeps nothing.
 */
export async function attachConversationFile(home: string, owner: AttachmentOwner, upload: MaterialUpload,
  options: AttachmentWrite = {}): Promise<ConversationAttachment> {
  const kept = await keepConversationFile(home, owner, upload, options);
  kept.keep();
  return kept.attachment;
}

/** Runs `step` after every earlier offer or release of the same key, and lets the next one wait for it. */
async function inTurn<T>(key: string, step: () => Promise<T>): Promise<T> {
  const previous = attaching.get(key);
  const turn = (async () => {
    await previous?.catch(() => undefined);
    return step();
  })();
  attaching.set(key, turn);
  try { return await turn; }
  finally { if (attaching.get(key) === turn) attaching.delete(key); }
}

/**
 * `attachConversationFile`, saying whether this call kept the bytes or found them kept: a caller that lets go only lets go of what it kept.
 * What a caller hands over is its bytes; a place on disk named in it is never read (S-conversation-attachments).
 */
export async function keepConversationFile(home: string, owner: AttachmentOwner, upload: MaterialUpload,
  options: AttachmentWrite = {}): Promise<KeptAttachment> {
  return keepOffered(home, { ...owner }, decoded(upload), options);
}

/** The same for a file the Host received itself (`receivingAttachment`). For the Host's own routes: no plugin, action or request reaches it. */
export async function keepReceivedFile(home: string, owner: AttachmentOwner, file: ReceivedAttachment, options: AttachmentWrite = {}): Promise<KeptAttachment> {
  if (path.dirname(path.resolve(file.path)) !== path.resolve(blobsOf(home)) || !path.basename(file.path).startsWith(".incoming-")) throw attachmentErrors.invalid_data("Only a file the Host is receiving can be kept by its place", { key: "workbench.material.error.bad-document" });
  return keepOffered(home, { ...owner }, await received({ ...file }, options.signal), options);
}

async function keepOffered(home: string, owner: AttachmentOwner, file: Offered, options: AttachmentWrite): Promise<KeptAttachment> {
  const image = imageTypeOf(file.head), { sha256 } = file;
  if (options.expected_kind === "image" && !image) throw attachmentErrors.not_image("Image attachment required", { key: "workbench.material.error.image-required" });
  if (image && file.size > CONVERSATION_ATTACHMENT_LIMITS.image_bytes) throw attachmentErrors.too_large("Attachment image exceeds 5 MB", { key: "workbench.material.error.image-size" });
  options.signal?.throwIfAborted();
  // Concurrent offers of the same bytes by this owner share its first successful extraction. Each offer keeps its own authority.
  // A row one offer wrote is held by every offer that found it before all settled: one letting go leaves it to the others.
  const key = JSON.stringify([home, ...ownerKey(owner), sha256]);
  return inTurn(key, async (): Promise<KeptAttachment> => {
    options.signal?.throwIfAborted();
    const published = await publishAttachment(home, owner, { ...file, image }, options);
    // Found settled (kept before, or by someone else): not this call's to let go.
    let watch = published.created ? undefined : unsettled.get(key);
    if (!published.created && !watch) return { ...published, keep: () => {}, letGo: async () => {} };
    if (watch) watch.holders += 1;
    else unsettled.set(key, watch = { holders: 1, kept: false });
    const held = watch;
    let done = false;
    // The last holder to settle closes the watch; a watch replaced meanwhile covered a row already forgotten.
    const settle = (keep: boolean) => {
      if (done) return false;
      done = true;
      held.kept ||= keep;
      held.holders -= 1;
      if (held.holders > 0 || unsettled.get(key) !== held) return false;
      unsettled.delete(key);
      return !held.kept;
    };
    return { ...published, keep: () => { settle(true); },
      letGo: () => inTurn(key, async () => { if (settle(false)) await forgetOwnedAttachments(home, owner, [published.attachment.ref]); }) };
  });
}

async function publishAttachment(home: string, owner: AttachmentOwner,
  file: Offered & { image: ConversationAttachmentImageType | null },
  options: AttachmentWrite, extract = true): Promise<Published> {
  const { name, bytes, image, sha256 } = file;
  const directory = blobsOf(home), target = path.join(directory, sha256);
  const check = async () => { await options.beforeEffect?.(); options.signal?.throwIfAborted(); };
  const saved = ownedRow(home, owner, sha256);
  // A service can have kept the original bytes without ever extracting their text.
  const needsText = extract && !image && !saved?.text_meta;
  if (saved && !needsText && await stillMatches(target, file, options.signal)) {
    await check();
    const current = ownedRow(home, owner, sha256);
    if (current && existsSync(target)) { withStore(home, db => handedAgain(db, owner, sha256, name)); return { attachment: attachmentOf(current), created: false }; }
  }
  const read = !needsText ? null : bytes ? await documentText(name, bytes, options.signal)
    : await largeDocumentText(name, { path: file.path!, size: file.size }, options.signal);
  const row: AttachmentRow = saved ? (read ? { ...saved, text: read.text, text_meta: JSON.stringify(read.meta) } : saved) : { sha256, title: name, kind: image ? "image" : "document", media_type: image ?? mediaTypeOf(name), byte_length: file.size,
    text: read?.text ?? null, text_meta: read ? JSON.stringify(read.meta) : null };
  const temporary = path.join(directory, `.${sha256}.${randomUUID()}`);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    if (bytes) await writeFile(temporary, bytes, { mode: 0o600, flag: "wx", signal: options.signal });
    await check();
    // A Home has one storage owner. Publish the blob and its row without yielding to another attach or forget.
    return withStore(home, db => {
      const known = ownedRow(home, owner, sha256, db);
      renameSync(bytes ? temporary : file.path!, target);
      try {
        if (known) {
          handedAgain(db, owner, sha256, name);
          if (read && !known.text_meta) {
            known.text = read.text;
            known.text_meta = JSON.stringify(read.meta);
            db.prepare("UPDATE attachments SET text = ?, text_meta = ? WHERE plugin_id = ? AND install_id = ? AND project_id = ? AND sha256 = ?")
              .run(known.text, known.text_meta, ...ownerKey(owner), sha256);
          }
          return { attachment: attachmentOf(known), created: false };
        }
        db.prepare(`INSERT INTO attachments (plugin_id, install_id, project_id, sha256, title, kind, media_type, byte_length, text, text_meta, attached_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(...ownerKey(owner), sha256, row.title, row.kind, row.media_type, row.byte_length, row.text, row.text_meta, new Date().toISOString());
        return { attachment: attachmentOf(row), created: true };
      } catch (error) {
        if (!db.prepare("SELECT 1 FROM attachments WHERE sha256 = ? LIMIT 1").get(sha256)) rmSync(target, { force: true });
        throw error;
      }
    });
  } finally { await rm(temporary, { force: true }); }
}

/** The same file handed over once more is the latest by its name (`attachmentsOf`): whoever goes back to an earlier one means that one. By another name it is kept as it was. */
function handedAgain(db: ReturnType<typeof openHomeBlockDatabase>, owner: AttachmentOwner, sha256: string, name: string): void {
  db.prepare("UPDATE attachments SET attached_at = ? WHERE plugin_id = ? AND install_id = ? AND project_id = ? AND sha256 = ? AND title = ?").run(new Date().toISOString(), ...ownerKey(owner), sha256, name);
}

/** The digest a well-formed attachment reference names, or null. */
function digestOf(ref: MaterialRef): string | null {
  const sha256 = ref?.subject?.kind === CONVERSATION_ATTACHMENT_SUBJECT_KIND && typeof ref.subject.id === "string" ? ref.subject.id.slice(3) : "";
  // A range or another extra field is not the exact reference this store issued. Never widen a part to the entire file.
  return SHA256.test(sha256) && isDeepStrictEqual(ref, {
    subject: { kind: CONVERSATION_ATTACHMENT_SUBJECT_KIND, id: subjectId(sha256) },
    pin: { mode: "current", read_revision: sha256 },
  }) ? sha256 : null;
}

function ownedRow(home: string, owner: AttachmentOwner, sha256: string, db?: ReturnType<typeof openHomeBlockDatabase>): AttachmentRow | undefined {
  const find = (store: ReturnType<typeof openHomeBlockDatabase>) => store.prepare("SELECT sha256, title, kind, media_type, byte_length, text, text_meta FROM attachments WHERE plugin_id = ? AND install_id = ? AND project_id = ? AND sha256 = ?")
    .get(...ownerKey(owner), sha256) as AttachmentRow | undefined;
  if (db) return find(db);
  if (!existsSync(homeSqlitePath(home, CONVERSATION_ATTACHMENTS_HOME_TABLES.block))) return undefined;
  return withStore(home, find);
}

/** An account read can deliver arbitrary bytes. Keep the original without running a document parser. */
export async function keepServiceMaterial(home: string, owner: AttachmentOwner, name: string, bytes: Buffer, options: AttachmentWrite) {
  const scope = { ...owner }, content = Buffer.from(bytes);
  const sha256 = createHash("sha256").update(content).digest("hex");
  const key = JSON.stringify([home, ...ownerKey(scope), sha256]);
  return inTurn(key, async () => {
    const result = await publishAttachment(home, scope, { name, bytes: content, size: content.length, head: content, image: imageTypeOf(content), sha256 }, options, false);
    const pending = unsettled.get(key);
    if (pending) pending.kept = true;
    return result.attachment.ref;
  });
}

export function attachmentInfo(home: string, owner: AttachmentOwner, ref: MaterialRef) {
  const sha256 = digestOf(ref);
  const row = sha256 && ownedRow(home, owner, sha256);
  return row && existsSync(path.join(blobsOf(home), sha256)) ? attachmentOf(row) : undefined;
}

/** Everything an owner keeps, in the order it was last attached. */
export function attachmentsOf(home: string, owner: AttachmentOwner): ConversationAttachment[] {
  if (!existsSync(homeSqlitePath(home, CONVERSATION_ATTACHMENTS_HOME_TABLES.block))) return [];
  return (withStore(home, db => db.prepare(`SELECT sha256, title, kind, media_type, byte_length, text_meta FROM attachments
    WHERE plugin_id = ? AND install_id = ? AND project_id = ? ORDER BY attached_at, rowid`).all(...ownerKey(owner))) as unknown as AttachmentRow[]).map(attachmentOf);
}

/** Whether this owner still has the attachment, bytes included: what a page asks before it offers to show or send it again. */
export function holdsConversationAttachment(home: string, owner: AttachmentOwner, ref: MaterialRef): boolean {
  return !!attachmentInfo(home, owner, ref);
}

/** Another owner's, an unknown one, and a reference that is not an attachment are all `not_found`. */
export async function readConversationAttachment(home: string, owner: AttachmentOwner, ref: MaterialRef, request: AttachmentRead): Promise<AttachmentReadResult> {
  request.signal?.throwIfAborted();
  const scope = { ...owner }, sha256 = digestOf(ref), { as } = request;
  const row = sha256 ? ownedRow(home, scope, sha256) : undefined;
  if (!sha256 || !row) throw attachmentErrors.not_found("Attachment not found", { key: "workbench.material.error.attachment-missing" });
  const attachment = attachmentOf(row);
  const blob = path.join(blobsOf(home), sha256);
  if (as === "text") {
    if (!existsSync(blob)) throw attachmentErrors.unreadable("Cannot read attachment blob", { key: "workbench.material.error.attachment-unreadable", args: { title: row.title } });
    return { attachment, ...(row.text !== null ? { text: row.text } : {}) };
  }
  if (as === "image" && row.kind !== "image") throw attachmentErrors.not_image("Attachment is not an image", { key: "workbench.material.error.not-image", args: { title: row.title } });
  let bytes: Buffer;
  try { bytes = await readFile(blob, { signal: request.signal }); }
  catch { request.signal?.throwIfAborted(); throw attachmentErrors.unreadable("Cannot read attachment blob", { key: "workbench.material.error.attachment-unreadable", args: { title: row.title } }); }
  request.signal?.throwIfAborted();
  if (!ownedRow(home, scope, sha256)) throw attachmentErrors.not_found("Attachment not found", { key: "workbench.material.error.attachment-missing" });
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw attachmentErrors.unreadable("Attachment digest mismatch", { key: "workbench.material.error.attachment-damaged", args: { title: row.title } });
  return as === "original" ? { attachment, original: bytes } : { attachment, image: { media_type: row.media_type as ConversationAttachmentImageType, bytes } };
}

/** Where an owner's document is kept, once its bytes were checked, for a Host answer that sends it as it reads it. The path never leaves the Host. */
export async function conversationAttachmentFile(home: string, owner: AttachmentOwner, ref: MaterialRef, signal?: AbortSignal): Promise<{ attachment: ConversationAttachment; path: string }> {
  signal?.throwIfAborted();
  const scope = { ...owner }, sha256 = digestOf(ref), row = sha256 ? ownedRow(home, scope, sha256) : undefined;
  if (!sha256 || !row) throw attachmentErrors.not_found("Attachment not found", { key: "workbench.material.error.attachment-missing" });
  const attachment = attachmentOf(row), file = path.join(blobsOf(home), sha256);
  if (!existsSync(file)) throw attachmentErrors.unreadable("Cannot read attachment blob", { key: "workbench.material.error.attachment-unreadable", args: { title: row.title } });
  if (await digestOfFile(file, signal) !== sha256) throw attachmentErrors.unreadable("Attachment digest mismatch", { key: "workbench.material.error.attachment-damaged", args: { title: attachment.title } });
  if (!ownedRow(home, scope, sha256)) throw attachmentErrors.not_found("Attachment not found", { key: "workbench.material.error.attachment-missing" });
  return { attachment, path: file };
}

/** The files that are one plugin's in one partition, with where they are. One that several plugins or partitions name is nobody's alone and is left out. */
export function attachmentFilesByOwner(home: string): Array<{ readonly partition_id: string; readonly plugin_id: string; readonly path: string }> {
  if (!existsSync(homeSqlitePath(home, CONVERSATION_ATTACHMENTS_HOME_TABLES.block))) return [];
  const rows = withStore(home, db => db.prepare(`SELECT sha256, MIN(project_id) AS partition_id, MIN(plugin_id) AS plugin_id FROM attachments
    GROUP BY sha256 HAVING MIN(project_id) = MAX(project_id) AND MIN(plugin_id) = MAX(plugin_id)`).all() as Array<{ sha256: string; partition_id: string; plugin_id: string }>);
  return rows.map(({ sha256, ...owner }) => ({ ...owner, path: path.join(blobsOf(home), sha256) }));
}

/** One installation's attachments in one project (or the Home: null), when it is uninstalled or its data dropped. */
export async function forgetInstallationAttachments(home: string, pluginId: string, installId: string, projectId: string | null): Promise<void> {
  await forget(home, "plugin_id = ? AND install_id = ? AND project_id = ?", [pluginId, installId, activationPartition(projectId)]);
}

/** Some of one owner's attachments, by reference, once nothing of the owner names them any more; bytes no other row names go with them. */
export async function forgetOwnedAttachments(home: string, owner: AttachmentOwner, refs: readonly MaterialRef[]): Promise<void> {
  const scope = ownerKey(owner);
  const digests = [...new Set(refs.map(digestOf).filter((sha): sha is string => sha !== null))];
  for (let at = 0; at < digests.length; at += 200) {
    const part = digests.slice(at, at + 200);
    await forget(home, `plugin_id = ? AND install_id = ? AND project_id = ? AND sha256 IN (${sqlPlaceholders(part.length)})`, [...scope, ...part]);
  }
}

async function forget(home: string, where: string, values: string[]): Promise<void> {
  if (!existsSync(homeSqlitePath(home, CONVERSATION_ATTACHMENTS_HOME_TABLES.block))) return;
  withStore(home, db => {
    const shas = (db.prepare(`SELECT DISTINCT sha256 FROM attachments WHERE ${where}`).all(...values) as Array<{ sha256: string }>).map(row => row.sha256);
    db.prepare(`DELETE FROM attachments WHERE ${where}`).run(...values);
    const named = db.prepare("SELECT 1 FROM attachments WHERE sha256 = ? LIMIT 1");
    for (const sha of shas) if (!named.get(sha)) rmSync(path.join(blobsOf(home), sha), { force: true });
  });
}

/** What a document is, by its name, for the person and for the record; its text is what the model reads. */
function mediaTypeOf(name: string): string {
  return materialFormatOf(name)?.mime ?? "application/octet-stream";
}
