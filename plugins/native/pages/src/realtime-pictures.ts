import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type { RealtimeRoom } from "@molis-ai/molis-work-plugin-sdk/realtime-room";
import { onPictureArrived, pictureArrived } from "./editor-pictures.js";
import type { PagesPictures } from "./editor-pictures.js";
import { sha256OfBase64 } from "./picture-digest.js";
import { dataPicture, isPictureRef, pictureDigest } from "./picture-refs.js";

/**
 * The pictures of a shared document. Everyone in the room has a library of their own, and an edit carries only a reference, so the bytes
 * travel through the same ordered log as operations of their own, in parts: one frame holds at most 2 MiB (`maxFrameBytes`,
 * server/src/realtime/room.mjs). They are no edit: whoever builds the document from the log passes over them.
 */
const PART_CHARS = 1_500_000;

interface PicturePart { readonly ref: string; readonly part: number; readonly parts: number; readonly data: string }

export function picturePart(value: JsonValue): PicturePart | null {
  const given = value && typeof value === "object" && !Array.isArray(value) ? value.picture : undefined;
  if (!given || typeof given !== "object" || Array.isArray(given)) return null;
  const { ref, part, parts, data } = given;
  return isPictureRef(ref) && typeof part === "number" && typeof parts === "number" && Number.isSafeInteger(part) && Number.isSafeInteger(parts)
    && part >= 0 && part < parts && parts <= 64 && typeof data === "string" ? { ref, part, parts, data } : null;
}

export function createRoomPictures(room: Pick<RealtimeRoom, "submit">, pictures: PagesPictures, shown: () => readonly string[]) {
  /** What the log has shown so far: the parts of a picture still incomplete, and the pictures that are complete. */
  const partial = new Map<string, (string | undefined)[]>(), complete = new Set<string>();
  /** Complete before the room was ready: which of them this library lacks is asked once. One taken out of the text is kept too, since an undo can bring it back. */
  const early = new Map<string, string>();
  const acknowledged = new Map<string, () => void>();
  /** Not in this library, so not ours to send until it arrives. */
  const elsewhere = new Set<string>();
  let ready = false, writable = false, closed = false, sending = false;

  async function keep(ref: string, src: string) {
    const kept = await pictures.add(src).catch(() => { pictures.arrived(ref, src); return ref; });
    if (kept === ref) pictureArrived(ref);
  }

  async function send() {
    if (sending) return;
    sending = true;
    try {
      for (let ref; (ref = shown().find(item => !complete.has(item) && !elsewhere.has(item))) !== undefined;) {
        const src = await pictures.read(ref).catch(() => null);
        if (src === null) { elsewhere.add(ref); continue; }
        const parts = Math.ceil(src.length / PART_CHARS);
        for (let part = 0; part < parts && !complete.has(ref); part += 1) {
          if (closed || !writable) return;
          const known = partial.get(ref);
          if (known?.length === parts && known[part] !== undefined) continue;
          // One part at a time: what is not yet acknowledged is kept as a draft, and a whole picture would not fit there.
          await new Promise<void>(resolve => {
            acknowledged.set(room.submit({ picture: { ref, part, parts, data: src.slice(part * PART_CHARS, (part + 1) * PART_CHARS) } }), resolve);
          });
        }
        // Refused, or read back differently: not offered again while this room is open.
        if (!complete.has(ref)) elsewhere.add(ref);
      }
    } finally { sending = false; }
  }
  const offer = () => { if (ready && writable && !closed) void send().catch(() => { /* The room closed or took no more; opening it again resumes. */ }); };
  const stopArrivals = onPictureArrived(ref => { if (elsewhere.delete(ref)) offer(); });

  return {
    /** A part from the log, sent by anyone. */
    receive(id: string, { ref, part, parts, data }: PicturePart) {
      if (!complete.has(ref)) {
        let known = partial.get(ref);
        if (known?.length !== parts) partial.set(ref, known = Array.from({ length: parts }));
        known[part] = data;
        if (known.every(item => item !== undefined)) {
          const src = known.join("");
          partial.delete(ref);
          const parsed = dataPicture(src);
          if (parsed && sha256OfBase64(parsed.base64) === pictureDigest(ref)) {
            complete.add(ref);
            if (!ready) early.set(ref, src);
            else if (!acknowledged.has(id)) void keep(ref, src);
          }
        }
      }
      this.settled(id);
    },
    /** The log accepted or refused an operation of ours. */
    settled(id: string) { const done = acknowledged.get(id); acknowledged.delete(id); done?.(); },
    opened(canWrite: boolean) {
      ready = true; writable = canWrite;
      const found = new Map(early);
      early.clear();
      void pictures.missing([...found.keys()]).catch(() => [...found.keys()]).then(async refs => { for (const ref of refs) if (!closed) await keep(ref, found.get(ref)!); });
      offer();
    },
    changed: offer,
    close() { closed = true; stopArrivals(); for (const done of acknowledged.values()) done(); acknowledged.clear(); early.clear(); partial.clear(); },
  };
}
