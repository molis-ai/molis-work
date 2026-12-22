import { createHash } from "node:crypto";
import type { PagesBody } from "./contract.js";
import { pagesErrors } from "./document.js";
import { dataPicture, isPictureRef, mapPictures, pictureDigest, pictureRef, pictureSources } from "./picture-refs.js";
import type { PagesSql } from "./store.js";

/** The library's own picture rows, read and written inside the caller's transaction. */
type PictureSql = Pick<PagesSql, "get" | "all" | "run">;

/** How long a picture no document shows is kept: an undo, or an edit an agent made being taken back, still finds it. */
const UNUSED_RETENTION_DAYS = 14;
/** L5-11: pictures carried whole go into one JSON string, and V8 holds at most 536,870,888 units in one. This leaves room for the text. */
const MAX_WHOLE_PICTURE_CHARS = 500_000_000;

/** What the bytes say they are. A page that mislabels a picture would otherwise make the same picture differ between two devices. */
function mediaTypeOf(bytes: Buffer, declared: string): string {
  if (bytes.length >= 4 && bytes.readUInt32BE(0) === 0x89504e47) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.toString("latin1", 0, 4) === "GIF8") return "image/gif";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return declared;
}

/** Keeps one picture given whole and answers its reference; the same bytes are kept once. */
export function keepPicture(db: PictureSql, src: string): string {
  const given = dataPicture(src);
  if (!given) throw pagesErrors.invalid("Picture is too large or of a kind a document cannot hold", { key: "pages.error.picture-unfit" });
  const bytes = Buffer.from(given.base64, "base64"), sha256 = createHash("sha256").update(bytes).digest("hex");
  db.run("INSERT INTO page_pictures (sha256, media_type, bytes) VALUES (?, ?, ?) ON CONFLICT(sha256) DO UPDATE SET unused_since = NULL",
    [sha256, mediaTypeOf(bytes, given.media_type), bytes]);
  return pictureRef(sha256);
}

/**
 * A body as the library stores it: every picture carried whole is kept apart, and its reference stands in its place. A data address that is no
 * picture (an agent may write one) stays in the text, where it counts against the text's own limit and shows as broken.
 */
export const keepPictures = (db: PictureSql, body: PagesBody): PagesBody =>
  mapPictures(body, src => dataPicture(src) ? keepPicture(db, src) : src);

export function readPicture(db: PictureSql, ref: string): { readonly media_type: string; readonly bytes: Uint8Array } | null {
  const row = isPictureRef(ref) ? db.get("SELECT media_type, bytes FROM page_pictures WHERE sha256 = ?", [pictureDigest(ref)]) : null;
  return row ? { media_type: String(row.media_type), bytes: row.bytes as Uint8Array } : null;
}

/** Which of these pictures this library does not have. */
export const missingPictures = (db: PictureSql, refs: readonly string[]): string[] =>
  refs.filter(ref => isPictureRef(ref) && !db.get("SELECT 1 FROM page_pictures WHERE sha256 = ?", [pictureDigest(ref)]));

/**
 * A body as it leaves the library: every kept picture carried whole again. One whose bytes are not here (a teammate's, still on its way) keeps
 * its reference, unless the caller must not hand over a document in part and says so in `missing`.
 */
export function wholePictures(db: PictureSql, body: PagesBody, missing?: () => never): PagesBody {
  const read = new Map<string, string>();
  let chars = 0;
  return mapPictures(body, src => {
    if (!isPictureRef(src)) return src;
    let whole = read.get(src);
    if (whole === undefined) {
      const picture = readPicture(db, src);
      if (!picture) { missing?.(); return src; }
      whole = `data:${picture.media_type};base64,${Buffer.from(picture.bytes).toString("base64")}`;
      read.set(src, whole);
    }
    if ((chars += whole.length) > MAX_WHOLE_PICTURE_CHARS) {
      throw pagesErrors.body_too_large("Pictures of the document are too large together to hand over whole", { key: "pages.error.pictures-too-large" });
    }
    return whole;
  });
}

/** Every kept picture some body in the library still shows, counting what an edit replaced and can still be put back. */
function usedPictures(db: PictureSql): Set<string> {
  const used = new Set<string>();
  const note = (body: unknown) => { for (const src of pictureSources(body)) if (isPictureRef(src)) used.add(pictureDigest(src)); };
  for (const row of db.all("SELECT body_json FROM pages WHERE instr(body_json, 'picture:') > 0")) note(JSON.parse(String(row.body_json)));
  for (const row of db.all("SELECT before_json FROM page_changes WHERE instr(before_json, 'picture:') > 0")) note((JSON.parse(String(row.before_json)) as { body?: unknown }).body);
  return used;
}

/** The pictures of a document about to be deleted, with those of the edits kept for it. */
export function picturesOf(db: PictureSql, id: string): string[] {
  const bodies = [...db.all("SELECT body_json AS body FROM pages WHERE id = ?", [id]).map(row => JSON.parse(String(row.body)) as unknown),
    ...db.all("SELECT before_json AS body FROM page_changes WHERE page_id = ?", [id]).map(row => (JSON.parse(String(row.body)) as { body?: unknown }).body)];
  return [...new Set(bodies.flatMap(pictureSources))].filter(isPictureRef);
}

/**
 * After a document is deleted its pictures go with it at the next start, except the ones another document shows. Not at once: the document may
 * still be open somewhere with unsaved words, which the person can keep as a new document.
 */
export function dropPictures(db: PictureSql, refs: readonly string[]): void {
  for (const ref of refs) db.run("UPDATE page_pictures SET unused_since = '' WHERE sha256 = ?", [pictureDigest(ref)]);
}

/**
 * Once per start: deletes the pictures of deleted documents, and notes a picture taken out of its document, which is deleted when none has shown
 * it for the retention time.
 */
export function sweepPictures(db: PictureSql, now = new Date()): void {
  const kept = db.all("SELECT sha256, unused_since FROM page_pictures");
  if (!kept.length) return;
  const used = usedPictures(db), before = new Date(now.getTime() - UNUSED_RETENTION_DAYS * 24 * 3600_000).toISOString();
  for (const { sha256, unused_since } of kept as readonly { sha256: string; unused_since: string | null }[]) {
    if (used.has(sha256)) {
      if (unused_since !== null) db.run("UPDATE page_pictures SET unused_since = NULL WHERE sha256 = ?", [sha256]);
    } else if (unused_since === null) db.run("UPDATE page_pictures SET unused_since = ? WHERE sha256 = ?", [now.toISOString(), sha256]);
    else if (unused_since < before) db.run("DELETE FROM page_pictures WHERE sha256 = ?", [sha256]);
  }
}
