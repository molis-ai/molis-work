import type { HiddenText } from "./visible-text.js";

/** Characters with no shape of their own, and control characters other than a line's. */
const SHAPELESS = /[\p{Default_Ignorable_Code_Point}\p{Cc}]+/gu;
/** Joiners and selectors inside an emoji or a word of a script that needs them are part of what is seen. */
const JOINS = /^[\u200C\u200D]$/u, SELECTS = /^[\uFE0E\uFE0F]\u200D?$/u;
const EMOJI_BEFORE = /[\p{Emoji}\p{Emoji_Modifier}]$/u, EMOJI_AFTER = /^\p{Extended_Pictographic}/u, LETTER_BEFORE = /[^\p{ASCII}\p{Script=Latin}\P{L}]\p{M}*$/u, LETTER_AFTER = /^[^\p{ASCII}\p{Script=Latin}\P{L}]/u;

/** As many as come along with a paste. More than this, wherever they stand, can carry something: two kinds of them are enough to write in. */
const STRAY = 3;
/** Tag characters spell ASCII unseen; anything else is named by its code point. */
function shapeless(taken: string): HiddenText {
  const points = [...taken].map(character => character.codePointAt(0)!), tags: string[] = [], counts = new Map<number, number>();
  for (const point of points) if (point >= 0xE0020 && point <= 0xE007E) tags.push(String.fromCharCode(point - 0xE0000)); else counts.set(point, (counts.get(point) ?? 0) + 1);
  const named = [...counts].map(([point, many]) => `U+${point.toString(16).toUpperCase().padStart(4, "0")}${many > 1 ? ` ×${many}` : ""}`).join(" ");
  return { kind: "characters", text: [tags.join(""), named].filter(Boolean).join("\n"), ...(!tags.length && points.length <= STRAY ? { stray: true } : {}) };
}

export function withoutShapeless(text: string, hidden: HiddenText[]): string {
  let taken = "";
  const left = text.replace(SHAPELESS, (run, at: number) => {
    const kept = run.replace(/[^\t\n\r]/gu, "");
    if (kept.length === run.length) return run;
    const before = text.slice(Math.max(0, at - 8), at), after = text.slice(at + run.length, at + run.length + 2);
    if (SELECTS.test(run) && EMOJI_BEFORE.test(before) && (run.length === 1 || EMOJI_AFTER.test(after))) return run;
    if (JOINS.test(run) && (EMOJI_BEFORE.test(before) && EMOJI_AFTER.test(after) || LETTER_BEFORE.test(before) && LETTER_AFTER.test(after))) return run;
    taken += run.replace(/[\t\n\r]/gu, "");
    return kept;
  });
  if (taken) hidden.push(shapeless(taken));
  return left;
}

/** For what is drawn as it is written and is no Markdown, as code and names are: the same without the characters nobody sees. */
export const visibleCharacters = (source: string): string => withoutShapeless(source, []);
