/**
 * Whether a line shows anything at all: not only spaces and format marks (a zero-width space, a joiner, a direction mark). It guards the
 * floor "a to-do has a title" and never reads what the words say (decision 90); a title that shows something is kept exactly as typed.
 */
export const showsText = (text: string): boolean => /[^\s\p{Cf}]/u.test(text);
