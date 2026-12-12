/** Maximum UTF-16 units per model read, including room for JSON escaping in the tool response. */
export const TEXT_READ_UNITS = 2048;
export const ROUND_TEXT_READER = "read-round-text";

export interface TextRange { text: string; next: number | null }

export function readTextRange(text: string, offset: number, length: number): TextRange {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length
    || !Number.isSafeInteger(length) || length < 1 || length > TEXT_READ_UNITS) throw new RangeError("Invalid text range");
  const insidePair = (at: number) => at > 0 && at < text.length && text.charCodeAt(at - 1) >= 0xd800
    && text.charCodeAt(at - 1) <= 0xdbff && text.charCodeAt(at) >= 0xdc00 && text.charCodeAt(at) <= 0xdfff;
  if (insidePair(offset)) throw new RangeError("Offset splits a Unicode character");
  let end = Math.min(offset + length, text.length);
  if (insidePair(end)) end += end - offset === 1 ? 1 : -1;
  return { text: text.slice(offset, end), next: end === text.length ? null : end };
}
