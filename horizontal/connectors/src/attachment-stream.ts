import { pluginRequestErrors } from "./access-transport.js";

// How one file of an account source's item is read as it arrives (`services.sourcePull.connector.saveAttachment`, S-57). Its size costs
// disk and not memory, so it is the one account read without a ceiling: every step here holds a chunk at most, never the file.

type Bytes = AsyncIterable<Uint8Array>;

const broken = () => pluginRequestErrors.content_refused("Attachment response is not the declared shape", { key: "common.error.upstream" });

/**
 * Refuses an answer that repeats the credential it was asked with (C-02): the file goes to a plugin that never holds one. The end of each
 * chunk is kept back until the next arrives, so a credential cut in two by the network is found too, and none of it is handed on first.
 */
export async function* withoutCredentials(source: Bytes, secrets: readonly string[]): Bytes {
  const forms = [...new Set(secrets.filter(Boolean).flatMap(secret => [secret, encodeURIComponent(secret)]))];
  const keep = Math.max(0, ...forms.map(form => Buffer.byteLength(form) - 1));
  let held: Buffer = Buffer.alloc(0);
  for await (const chunk of source) {
    const seen = held.length ? Buffer.concat([held, chunk]) : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    if (forms.some(form => seen.includes(form))) throw pluginRequestErrors.content_refused("Service response contains credentials", { key: "common.error.upstream" });
    const ready = Math.max(0, seen.length - keep);
    if (ready) yield seen.subarray(0, ready);
    held = Buffer.from(seen.subarray(ready));
  }
  if (held.length) yield held;
}

const QUOTE = 0x22, BACKSLASH = 0x5c, OPEN = new Set([0x7b, 0x5b]), CLOSE = new Set([0x7d, 0x5d]), COLON = 0x3a, COMMA = 0x2c;
const SPACE = new Set([0x20, 0x09, 0x0a, 0x0d]);
/** No field name we look for is longer; a longer one is some other field and is not collected. */
const NAME_BYTES = 256;

/**
 * The bytes a service wrapped in JSON (`{ "size": …, "data": "<base64>" }`): the text of one top-level field, decoded as it arrives. Only
 * the shape on the way to that field is read; the other fields are skipped whatever they hold. An answer without the field, with something
 * else in it, or that ends inside it is refused, so a cut-off download never passes for the file.
 */
export async function* base64Field(source: Bytes, name: string, encoding: "base64" | "base64url"): Bytes {
  let depth = 0, inText = false, escaped = false, asKey = false, afterColon = false, taking = false, done = false;
  let key: number[] = [], pending = "";
  const alphabet = encoding === "base64url" ? /^[A-Za-z0-9_-]*={0,2}$/u : /^[A-Za-z0-9+/]*={0,2}$/u;
  const decoded = (last: boolean): Buffer => {
    const whole = last ? pending.length : pending.length - pending.length % 4;
    const text = pending.slice(0, whole);
    pending = pending.slice(whole);
    // Padding only ever closes the text; characters outside the alphabet mean this is not the file.
    if (!alphabet.test(text) || (text.includes("=") && pending.length > 0) || (last && text.replace(/=+$/u, "").length % 4 === 1)) throw broken();
    return Buffer.from(text, encoding);
  };
  for await (const chunk of source) {
    let from = 0;
    for (let at = 0; at < chunk.length; at++) {
      const byte = chunk[at]!;
      if (taking) {
        // A base64 text has no use for an escape except `\/`, which some encoders write.
        if (escaped) { if (byte !== 0x2f) throw broken(); escaped = false; from = at; continue; }
        if (byte === BACKSLASH) { pending += Buffer.from(chunk.subarray(from, at)).toString("latin1"); escaped = true; continue; }
        if (byte !== QUOTE) continue;
        pending += Buffer.from(chunk.subarray(from, at)).toString("latin1");
        taking = false; inText = false; done = true;
        const rest = decoded(true);
        if (rest.length) yield rest;
        continue;
      }
      if (inText) {
        if (escaped) { escaped = false; if (asKey) key.push(-1); continue; }
        if (byte === BACKSLASH) { escaped = true; continue; }
        if (byte === QUOTE) { inText = false; continue; }
        if (asKey && key.length <= NAME_BYTES) key.push(byte);
        continue;
      }
      if (SPACE.has(byte)) continue;
      if (byte === QUOTE) {
        inText = true;
        if (depth === 1 && afterColon && !done && key.every(code => code >= 0) && Buffer.from(key).toString("utf8") === name) { taking = true; from = at + 1; continue; }
        asKey = depth === 1 && !afterColon;
        if (asKey) key = [];
      } else if (OPEN.has(byte)) { if (depth === 0 && byte !== 0x7b) throw broken(); depth++; }
      else if (CLOSE.has(byte)) depth--;
      else if (depth === 0) throw broken();
      else if (depth === 1 && byte === COLON) afterColon = true;
      else if (depth === 1 && byte === COMMA) afterColon = false;
    }
    if (taking && !escaped) {
      pending += Buffer.from(chunk.subarray(from)).toString("latin1");
      const ready = decoded(false);
      if (ready.length) yield ready;
    }
  }
  if (!done || depth !== 0 || inText) throw broken();
}

/** A file so small that the service sent it with the item: already in memory, already past the account request's own checks. */
export async function* givenContent(content: string): Bytes {
  yield Buffer.from(content, "base64");
}
