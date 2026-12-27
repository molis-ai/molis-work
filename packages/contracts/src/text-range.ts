export const ROUND_TEXT_READER = "read-round-text";
/** The runtime's own tools for the rest of a result it kept because it was too long to show whole. */
export const RESULT_READERS: readonly string[] = ["read-resource", "grep-resource"];

export interface TextRange { text: string; next: number | null }

/** A range of `text` in UTF-16 units, never splitting a character. Without `length` it reads to the end. */
export function readTextRange(text: string, offset: number, length = Math.max(1, text.length - offset)): TextRange {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length
    || !Number.isSafeInteger(length) || length < 1) throw new RangeError("Invalid text range");
  const insidePair = (at: number) => at > 0 && at < text.length && text.charCodeAt(at - 1) >= 0xd800
    && text.charCodeAt(at - 1) <= 0xdbff && text.charCodeAt(at) >= 0xdc00 && text.charCodeAt(at) <= 0xdfff;
  if (insidePair(offset)) throw new RangeError("Offset splits a Unicode character");
  let end = Math.min(offset + length, text.length);
  if (insidePair(end)) end += end - offset === 1 ? 1 : -1;
  return { text: text.slice(offset, end), next: end === text.length ? null : end };
}
