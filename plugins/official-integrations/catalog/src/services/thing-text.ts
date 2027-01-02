import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";

/** What others wrote, each line set in: nothing in it can be taken for what the service says, such as who wrote it or who approved. */
export const quoted = (words: string): string => words.replace(/^/gmu, "    ");
export const inLine = (words: string): string => words.replace(/\s+/gu, " ").trim();
/** The parts of a text that are there, an empty line between them. */
export const parts = (...of: readonly (string | readonly string[] | null)[]): string => of.flat().filter((one): one is string => !!one).join("\n\n");

/** One mail of a conversation. `cut`: not all of it could be read. */
export interface Letter { readonly from: string; readonly at: string; readonly body: string; readonly cut?: boolean }
/** What a mail that is too large to be read whole is read as instead. */
export const ifTooLarge = <T>(read: () => Promise<T>) => (error: unknown): Promise<T> => { if (actionErrorKind(error) === "too_large") return read(); throw error; };
/** The latest mails of a conversation as text, oldest first. `earlier`: how many came before them. */
export const conversationText = (subject: string, letters: readonly Letter[], earlier: number): string => parts(`Mail conversation: ${inLine(subject)}`, earlier > 0 ? `${earlier} earlier ones are not here.` : null,
  letters.map(({ from, at, body, cut }) => `- ${inLine(at)} ${inLine(from) || "somebody"}${cut ? " (not all of it could be read here)" : ""}: ${body.trim() ? `\n${quoted(body.trim())}` : "(no words)"}`));

/** How much of what was said one look may bring: a busy group says a lot while nobody looks, and what is waited for may be anywhere in it. */
const SAID_MOST = 40_000;
/** The latest of these that fit, oldest first, and how many came before them. */
export function latestThatFit(lines: readonly string[]): { readonly shown: string; readonly earlier: number } {
  let from = lines.length;
  for (let size = 0; from > 0 && (from === lines.length || size + lines[from - 1]!.length <= SAID_MOST); from -= 1) size += lines[from - 1]!.length;
  return { shown: lines.slice(from).join("\n"), earlier: from };
}
/** Where what somebody else said last did not fit, as so much came after it, it is there by itself. */
export const BEFORE_THESE = "The latest that somebody else wrote came before all of these:";
/** Who wrote it, by the name they gave themselves: set in quotes, for anybody can call themselves what the service would say. */
export const called = (name: string | undefined): string => name?.trim() ? JSON.stringify(inLine(name)) : "somebody";
