/** `text` without half a character at either end: a low half left at the start or a high half left at the end, the other half having been cut off. */
export const wholeEnds = (text: string): string => text.replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/gu, "");

/** The preview and the document keep identical line breaks, indentation and empty paragraphs. */
export const landingLines = (text: string) => text.replace(/\r\n?/gu, "\n").replace(/^\n+|\n+$/gu, "").split("\n");

/** A textarea exposes CR and CRLF as LF. Only compare that way, never rewrite an untouched field. */
export const fieldText = (value: string, original: string) => value === original.replace(/\r\n?/gu, "\n") ? original : value;
