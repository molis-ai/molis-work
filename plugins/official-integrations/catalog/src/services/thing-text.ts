/** What others wrote, each line set in: nothing in it can be taken for what the service says, such as who wrote it or who approved. */
export const quoted = (words: string): string => words.replace(/^/gmu, "    ");
export const inLine = (words: string): string => words.replace(/\s+/gu, " ").trim();
/** The parts of a text that are there, an empty line between them. */
export const parts = (...of: readonly (string | readonly string[] | null)[]): string => of.flat().filter((one): one is string => !!one).join("\n\n");

/** One mail of a conversation. */
export interface Letter { readonly from: string; readonly at: string; readonly body: string }
/** The latest mails of a conversation as text, oldest first. `earlier`: how many came before them. */
export const conversationText = (subject: string, letters: readonly Letter[], earlier: number): string => parts(`Mail conversation: ${inLine(subject)}`, earlier > 0 ? `${earlier} earlier ones are not here.` : null,
  letters.map(({ from, at, body }) => `- ${inLine(at)} ${inLine(from) || "somebody"}: ${body.trim() ? `\n${quoted(body.trim())}` : "(no words)"}`));
