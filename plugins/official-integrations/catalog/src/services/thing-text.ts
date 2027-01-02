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
