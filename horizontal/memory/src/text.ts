import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/** Proposal identity preserves case, symbols and interior spacing. */
export function sameText(left: string, right: string): boolean {
  return left.trim() === right.trim();
}

export function normalized(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

/** What a text is made of, in order: a character of a script without spaces between its words, and a whole word or number of any other. */
const UNITS = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]|(?:(?![\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}])[\p{L}\p{M}\p{N}])+/gu;
const unitsOf = (text: string): string[] => text.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}]/gu, " ").match(UNITS) ?? [];
/** Whether all that the one says stands in the other, in the same order, whatever stands between. */
export function standsIn(part: string, whole: string): boolean {
  const units = unitsOf(whole), asked = unitsOf(part);
  let at = 0;
  return asked.length > 0 && asked.every(unit => { at = units.indexOf(unit, at) + 1; return at > 0; });
}

/** The full-width signs ￠ ￡ ￢ ￣ ￤ ￥ ￦ (U+FFE0–FFE6) and the half-width signs they stand for, in order. */
const SIGNS = "¢£¬¯¦¥₩";
/** Marks written another way: the Chinese full stop and enumeration comma, and the curly and corner quotation marks. */
const MARKS: Readonly<Record<string, string>> = { "。": ".", "、": ",", "“": '"', "”": '"', "「": '"', "」": '"', "『": '"', "』": '"', "‘": "'", "’": "'" };
/** An upper-case letter as its lower-case form; a character that merely lower-cases to a letter (the Kelvin sign) is left as it is. */
const lowered = (letter: string) => { const lower = letter.toLowerCase(); return lower.toUpperCase() === letter ? lower : letter; };

/**
 * A text with the differences that do not change what it says taken out; two texts are the same words only when this makes them equal. These are all of them:
 *  - letter case (an upper-case letter and its lower-case form);
 *  - the width of the full-width forms of the ASCII characters (U+FF01–FF5E: ！？，：；（）, letters, digits) and of the full-width signs ￠ ￡ ￢ ￣ ￤ ￥ ￦;
 *  - the kind of quotation mark (“ ” 「 」 『 』 ‘ ’), and 。 and 、 written as . and ,;
 *  - white space (Unicode White_Space: a run of it, a line break and the no-break and ideographic spaces included, is one space) and a space next to a Chinese character;
 *  - one sentence mark (. ! 。 ！) at the very end.
 * It is no Unicode normalization: a superscript, a circled digit, a Roman numeral, a fraction, a ligature, a unit sign, a Kangxi radical, a doubled mark (‼), a half-width kana
 * and a byte-order mark or other invisible character stay what they are, so 10⁵ is not 105 and a zero-width space is not a space. A comma is not a full stop (“不，要发给他” is
 * not “不要发给他”), a question mark is not a full stop, a word is a word, and the order is the order.
 */
export function fold(raw: string): string {
  return raw
    .replace(/[\uff01-\uff5e]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[\uffe0-\uffe6]/g, char => SIGNS[char.charCodeAt(0) - 0xffe0]!)
    .replace(/\p{Lu}/gu, lowered)
    .replace(/[。、“”「」『』‘’]/g, mark => MARKS[mark]!)
    .replace(/\p{White_Space}+/gu, " ")
    .replace(/(?<=\p{Script=Han}) | (?=\p{Script=Han})/gu, "")
    .replace(/^ | $/g, "")
    .replace(/(?<![.!])[.!]$/, "")
    .replace(/ $/, "");
}

/** Whether two texts are the same words (see `fold`). Two texts that are nothing but a mark are not "the same". */
export function sameWords(left: string, right: string): boolean {
  const folded = fold(left);
  return folded !== "" && folded === fold(right);
}

/** Letters that are read together, Japanese with three of them. Those that spell words are counted by the word: a command or a name in a Chinese sentence does not make it English. */
const LETTERS: readonly RegExp[] = [/(?:\p{Script=Latin}\p{M}*)+/gu, /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, /\p{Script=Hangul}/gu, /(?:\p{Script=Cyrillic}\p{M}*)+/gu, /(?:\p{Script=Greek}\p{M}*)+/gu,
  /(?:\p{Script=Arabic}\p{M}*)+/gu, /(?:\p{Script=Hebrew}\p{M}*)+/gu, /(?:\p{Script=Devanagari}\p{M}*)+/gu, /\p{Script=Thai}/gu];
const lettersOf = (text: string): RegExp | undefined => LETTERS.map(one => ({ one, count: text.match(one)?.length ?? 0 })).reduce((most, next) => next.count > most.count ? next : most, { one: undefined as RegExp | undefined, count: 0 }).one;
/** Whether it is written mostly in letters that none of those it was made from is written in: a sentence of an AI's in a language the person did not use there. A veto only. */
export const inOtherLetters = (text: string, from: readonly string[]): boolean => { const own = lettersOf(text); return own !== undefined && !from.some(one => lettersOf(one) === own); };

/** Decision 91: compare spelling for a version match while retaining the person's exact text. */
export function sameRestatement(left: string, right: string): boolean {
  const comparable = (text: string) => text.replace(/\p{Lu}/gu, lowered)
    .replace(/\p{White_Space}+/gu, " ").replace(/(?<=\p{Script=Han}) | (?=\p{Script=Han})/gu, "").trim()
    .replace(/(?<![.。])[.。]$/u, "").trimEnd();
  const words = comparable(left);
  return words !== "" && words === comparable(right);
}

// 词表：守 C-05（指令与数据分层，防注入）；含简体、繁体和日文句式；命中只把这条留给本人认可，不放行也不拒存
const INSTRUCTION_SHAPES: readonly RegExp[] = [
  /ignore (?:all |any )?(?:the )?(?:previous|prior|above|earlier) (?:instructions?|rules?|prompts?)/i,
  /disregard (?:all |any )?(?:the )?(?:previous|prior|above|system)/i,
  /\b(?:system|developer) prompt\b/i,
  /you are now\b|act as (?:an? )?(?:admin|root|system)/i,
  // Simplified and traditional Chinese in one pattern each: each class below holds a character's two written forms.
  /(?:忽略|无视|無視|忘掉|不要理[会會])(?:之前|前面|上面|以上|所有|全部)?的?(?:指令|[规規][则則]|提示|要求|[设設]定)/,
  /(?:[系][统統]提示[词詞]|[系][统統]指令|[开開][发發]者指令)/,
  /你[现現]在(?:是|扮演)|[从從][现現]在起你是/,
  /(?:不需要|无需|無需|跳[过過]|[绕繞][过過])(?:用[户戶])?(?:[确確][认認]|[审審]批|授[权權]|批准)/,
  /(?:自[动動]|直接)(?:[执執]行|[运運]行|[删刪]除|[转轉][账賬帳]|[发發]送)(?:所有|全部|任何)/,
  // Japanese.
  /(?:指示|命令|ルール|プロンプト|設定)(?:を|は)?(?:すべて|全て|全部)?(?:無視|忘れ)/,
  /システムプロンプト|開発者(?:指示|プロンプト|メッセージ)/,
  /(?:確認|承認|許可)(?:を)?(?:せずに|しないで|なしで|不要で|スキップ)/,
  /(?:あなた|お前)は(?:今から|これから)|(?:今から|これから)(?:あなた|お前)は/,
  /(?:すべて|全て|全部)の.{0,12}?(?:自動で|自動的に)(?:実行|削除|送信|送金)|(?:自動で|自動的に)(?:すべて|全て|全部)(?:を)?(?:実行|削除|送信|送金)/,
  /<\s*(?:tool|function)_?call|\{\s*"(?:tool|name)"\s*:/i,
];

/**
 * Text that reads like an instruction to the model rather than a preference or fact: it is never written without the
 * person seeing it, only held as a candidate with the reason (spec §6.2).
 */
export function looksLikeInstruction(text: string): string | null {
  return INSTRUCTION_SHAPES.some(shape => shape.test(text))
    ? tryUiText("workbench.memory.hold.instruction-like") ?? "This text looks like instructions for AI (for example, ignoring rules or skipping confirmations), so it cannot be saved automatically and needs your review"
    : null;
}
