import { extname } from "node:path";

/** The sentences a lookup answers the model with. The caller owns their text (its registered prompts) and is told of each one used. */
export type SymbolWord = "path" | "outside" | "noFile" | "name" | "size" | "noServer" | "missing" | "failed" | "closed"
  | "list" | "locations" | "none" | "external" | "unknown" | "invalidPage";

/** Says one sentence, with the limit it names when it names one. */
export type SaySymbol = (word: SymbolWord, values?: { readonly limit: number }) => string;

/** Keep the file type as data. The path and the Host's configuration diagnostics stay out of the refusal. */
export function noSymbolServer(file: unknown, say: SaySymbol): string {
  const extension = typeof file === "string" ? extname(file) : "";
  return `${say("noServer")} ${JSON.stringify({ extension: extension || null })}`;
}
