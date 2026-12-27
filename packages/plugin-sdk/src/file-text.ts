/** Control characters no text file holds. Bytes that decode to them are a binary file. */
const BINARY = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u;

const decoded = (bytes: Uint8Array, encoding: string): string | null => {
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    return BINARY.test(text) ? null : text;
  } catch { return null; }
};

/**
 * Whether bytes that are not UTF-8 are Chinese text as Windows and Excel save it (GBK, GB18030). GB18030 gives a character to nearly every
 * pair of bytes, so decoding alone proves nothing: text really written in it keeps almost all its characters in the everyday GB2312 block
 * (both bytes from A1), while Shift JIS, Big5 and Western text read this way land outside it.
 */
function looksChinese(bytes: Uint8Array): boolean {
  let pairs = 0, everyday = 0;
  for (let at = 0; at < bytes.length; at++) {
    const lead = bytes[at]!, trail = bytes[at + 1];
    if (lead < 0x80) continue;
    if (trail === undefined) return false;
    pairs++;
    if (lead >= 0xa1 && lead <= 0xf7 && trail >= 0xa1) everyday++;
    at += trail >= 0x30 && trail <= 0x39 ? 3 : 1;
  }
  return pairs > 0 && everyday >= pairs * 0.9;
}

/**
 * The words of a text file a person brought, whatever program saved it: UTF-8, UTF-16 with its byte-order mark, or GB18030. Null when the
 * bytes are not text in one of these; the caller says so and changes nothing, because a guess would show gibberish and could be saved over
 * the original. `File.text()` and `response.text()` do guess: use this for any file from a person. A byte-order mark is not part of the text.
 */
export function fileText(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return decoded(bytes, "utf-16le");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return decoded(bytes, "utf-16be");
  const text = decoded(bytes, "utf-8");
  return text === null && looksChinese(bytes) ? decoded(bytes, "gb18030") : text;
}
