/**
 * Whether `value` holds at most `limit` characters (code points): one character may take two UTF-16 units, so a string of more than
 * `limit * 2` units is over the limit whatever it holds and only a shorter one is spread. Bounds a progress report's source reference.
 */
export function withinCharacters(value: string, limit: number): boolean {
  return value.length <= limit * 2 && [...value].length <= limit;
}
