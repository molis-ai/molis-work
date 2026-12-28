import { cutHead } from "./whole-units.js";

// L5-16: individual POSTs use the local JSON request buffer.
export const CHUNKED_JSON_POST_BYTES = 256 * 1024;

/** A JSON string chunk fits a 256 KiB control request even if every UTF-16 unit needs a six-byte escape. */
const CHUNK_UNITS = 32_000;

/** Transfer one logical request in bounded POSTs. The final response is the original route's response; `final` is true only on the POST that executes it. */
export async function postChunkedJson<T>(body: unknown, post: (body: unknown, final: boolean) => Promise<T>): Promise<T> {
  const json = JSON.stringify(body);
  if (json.length <= CHUNK_UNITS) return post(body, true);
  const id = crypto.randomUUID();
  for (let offset = 0; offset < json.length;) {
    const text = cutHead(json.slice(offset, offset + CHUNK_UNITS + 1), CHUNK_UNITS);
    const final = offset + text.length === json.length;
    const sent = post({ chunked_json: { id, offset, text, final } }, final);
    if (final) return sent;
    await sent;
    offset += text.length;
  }
  throw new Error("Incomplete JSON transfer");
}
