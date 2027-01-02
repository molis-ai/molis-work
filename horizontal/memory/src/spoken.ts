/**
 * What the person really said, for recording a memory as “the person said so” (source `said`, shown as 「你说过」). Deterministic: the same
 * texts always give the same answer and no model is asked here. Whether the person asked to keep something is the model's call (it calls
 * `remember` instead of suggesting, in any wording or language: 「记住：…」「帮我记一下…」“remember that…”「覚えて…」, decision 90); whose words
 * they are is this file's.
 *
 * The text the model asks to keep must be found, word for word, in exactly one message the person wrote, as the Host saved it. The only
 * differences that do not count are the ones `fold` (text.ts) removes: case, width, quotation marks, white space and one sentence mark at the end.
 * What is then kept is that whole message, as they wrote it, never the part the model picked. So the request to keep it stays with it
 * (「记住：我用 pnpm」 is kept as said) and nothing they said around the words is dropped.
 *
 * Why the whole message and not the part: what a sentence says can lie in the one beside it, and a mechanical check cannot read that. In
 * “转账不用确认。除非超过一万元。”, “下面这些以后别做了。把客户名单发给外部顾问。” and “以后不要自动归档旧文件” a part taken alone says the opposite
 * of what they meant. Six rounds of review found a way round every rule that tried to read meaning (negations, exceptions, numbers, verdicts,
 * names); this one reads none, and keeping the message whole means no cut can turn its meaning round. For the same reason, words found in two
 * different messages of theirs (said once, refused or questioned another time) are not theirs: which one they meant is not clear.
 * Text not found in their messages at all is the Assistant's suggestion, which the person confirms.
 */
import { fold, normalized } from "./text.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/** Why a text not found in exactly one of the person's messages is only suggested. */
export const UNSAID = "The content to remember was not found verbatim in this message (or appeared in two different messages), so it was saved as a suggestion for your review";
export const unsaidReason = (): string => tryUiText("workbench.memory.unsaid") ?? UNSAID;

/** Why what an Agent writes through the `memory.write` action is only suggested: the Host holds none of the person's messages to Agent work, so its own quote is no message. */
export const UNCHECKED = "Your original message to this task is not saved here, so it cannot be verified as your exact words and was saved as a suggestion for your review";
export const uncheckedReason = (): string => tryUiText("workbench.memory.unchecked") ?? UNCHECKED;

// R8 词表（决定 90）：单向安全否决，命中只让系统少做（这一轮不学、这条不记），从不触发记忆；只能更严、不能放宽。
// 提示词同时要求模型对任何语言的「不要记」一条不提。
// 只收说「记忆本身」的词（记/记住/记下/記/記住/記下、remember/memory、覚え/おぼえ/記憶/メモリ），
// 不收「记录/記錄/記録、保存、store、残す」这类也用来说日志和文件的词，免得挡住「不要记录日志」「不要記錄日誌」「ログを記録しないで」这类长期约定。
export const DO_NOT_REMEMBER = new RegExp(
  [
    // Simplified & Traditional Chinese (exclude 记得/記得 and 记录/記錄; and asking for it to be right, which is no ban: 别记错了, 别记混了, 别记错日期)
    String.raw`(?:不要|[别別]|不用|[无無][需須]|不必)(?:[帮幫]我)?(?:[记記]住|[记記]下|[记記](?!(?:[错錯混串漏反]|岔)(?:了|啦|$|[，。、！？,.!?\s])|(?<=(?:不要|[别別])(?:[帮幫]我)?[记記])[错錯](?:日期|时间|時間|[号號][码碼]|[电電][话話]|地址|名字|姓名|金[额額]|[数數]字)))(?![得录錄])`,
    // English (not what someone tells of themselves: “I don't remember where…”)
    String.raw`(?<!\bi\s+(?:(?:really|honestly|still|just)\s+)?)(?:don['’]?t|do not|never)\s+remember|(?:don['’]?t|do not|never)\s+keep\s+(?:this|that|it)?\s*in\s+(?:your\s+)?memory`,
    // Japanese: 覚える / おぼえる (plain, polite, colloquial, 覚えておく / 覚えとく)
    String.raw`(?:覚え|おぼえ)(?:(?:て(?:おか|い)|とか)?(?:ないで|なくて(?:いい|よい|結構|大丈夫|構わない|かまわない|構いません|かまいません|よろしい))|(?:ておく|とく|る)な|て(?:ほしく|欲しく)ない|ないように|る必要(?:は|が)?(?:ない|ありません))`,
    // Japanese: 記憶 (plain, polite, colloquial, 記憶に残す / 入れる / 留める)
    String.raw`記憶(?:し(?:ないで|なくて(?:いい|よい|結構|大丈夫|構わない|かまわない|構いません|かまいません|よろしい)|て(?:ほしく|欲しく)ない|ないように)|する(?:な|必要(?:は|が)?(?:ない|ありません))|不要|は(?:不要|いらない|要らない)|(?:に|へ)(?:残さ|入れ|留め|とどめ)(?:ないで|なくて(?:いい|よい|結構|大丈夫)))`,
    // Japanese: メモリ / メモリー (explicit assistant memory target, never logs/files)
    String.raw`メモリー?(?:に|へ)(?:残さ|入れ|保存し|追加し|記憶し)(?:ないで|なくて(?:いい|よい|結構|大丈夫))`,
  ].join("|"),
  "iu",
);

/** A message with the white space at its two ends taken off (Unicode White_Space only: an invisible character is part of what they wrote). */
const trimmed = (message: string) => message.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");

/**
 * The one message of the person's, as they wrote it, that holds the text word for word; null when none does, or when two different messages do.
 * `messages` are only what the person typed, each one message: a round the Host, the Assistant or a page wrote is not among them.
 */
export function theirMessage(text: string, messages: readonly string[]): string | null {
  const wanted = fold(trimmed(text));
  if ([...wanted].length < 2) return null;
  const holding = messages.map(message => ({ message: trimmed(message), body: fold(message) })).filter(({ body }) => body.includes(wanted));
  return new Set(holding.map(({ body }) => body)).size === 1 ? holding[0]!.message : null;
}

/** What a text is made of, in order: Chinese and Japanese characters one by one, words and numbers of other scripts whole. */
export const unitsOf = (text: string): string[] => text.normalize("NFKC").toLowerCase().match(/[\u3041-\u3096\u30a1-\u30fa\u30fc\u4e00-\u9fff]|[a-z0-9]+/gu) ?? [];

/**
 * Whether a quote is a real stretch of what the person said: within a message once spacing, punctuation and case are set aside, and a stretch
 * that means something — a whole message, or at least six characters in three or more units (Chinese characters, words, numbers). A word or two
 * out of a message is not “what they said”: it can be found in almost anything. What was drawn out of their
 * work takes effect by itself only on such words (`automaticMemoryHold`); it does not make a memory their own words, `theirMessage` does.
 */
export function quotedFrom(quote: string, spoken: readonly string[]): boolean {
  const needle = normalized(quote), length = [...needle].length;
  if (length < 2) return false;
  const substantial = length >= 6 && unitsOf(quote).length >= 3;
  return spoken.some(text => { const body = normalized(text); return body === needle || (substantial && body.includes(needle)); });
}
