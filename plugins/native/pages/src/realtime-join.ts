import { connectRealtimeRoom } from "@molis-ai/molis-work-plugin-sdk/realtime-room";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type { PagesBody } from "./contract.js";
import { applyPageEdits, readSeed } from "./realtime-blocks.js";
import { picturePart } from "./realtime-pictures.js";
import { pagesNodeJSON } from "./schema.js";

export const roomTitle = (value: JsonValue) =>
  value && typeof value === "object" && !Array.isArray(value) && typeof value.title === "string" ? value.title : undefined;

/** A teammate may start with an empty local library. Only a seeded, authorized room can supply the first body. */
export function readSharedPage(host: Parameters<typeof connectRealtimeRoom>[0], id: string) {
  return new Promise<{ title: string; body: PagesBody; readOnly: boolean }>((resolve, reject) => {
    let doc: ReturnType<typeof readSeed> = null, title = "", checkpoint: string | undefined;
    const room = connectRealtimeRoom({realtime: host.realtime}, id, event => {
      // The editor that opens next replays the log and keeps the pictures; they are no part of the text.
      if (event.type === "op" && !picturePart(event.value)) {
        doc = doc ? applyPageEdits(doc, event.value, event.id) : readSeed(event.value);
        title = roomTitle(event.value) ?? title;
        checkpoint = event.id;
      }
      if (event.type === "ready") {
        room.close();
        if (doc) resolve({ title, body: { type: "doc", ...pagesNodeJSON(doc), room_checkpoint: checkpoint }, readOnly: event.readOnly });
        else reject(new Error("ROOM_NOT_FOUND"));
      }
      if (event.type === "error" || event.type === "disconnected") {
        room.close();
        reject(new Error("ROOM_UNAVAILABLE"));
      }
    });
  });
}
