export const BLOCK_TAG_PATTERN = /<\/?(?:p|div|h[1-6]|blockquote|ul|ol|li|pre|hr|table|thead|tbody|tr|th|td|details|summary)\b[^>]*>/giu;
/** A carriage return inside a fenced block rides through the sanitizer as NUL; input cannot carry one (Micromark and the HTML parser turn NUL into U+FFFD). */
export const HELD_CR = "\u0000";
