import { codeTokens } from "@molis-ai/molis-work-plugin-sdk/highlight";
import type { CodeTokenKind } from "@molis-ai/molis-work-plugin-sdk/highlight";
import { safePagesLanguage } from "./schema-attrs.js";

export interface CodeTokenRange {
  readonly from: number;
  readonly to: number;
  readonly className: string;
}

const TOKEN_CLASSES: Readonly<Partial<Record<CodeTokenKind, string>>> = {
  comment: "hljs-comment",
  string: "hljs-string",
  number: "hljs-number",
  keyword: "hljs-keyword",
  type: "hljs-type",
  function: "hljs-title",
  property: "hljs-attr",
  tag: "hljs-tag",
  attribute: "hljs-attribute",
  inserted: "hljs-addition",
  deleted: "hljs-deletion",
  meta: "hljs-meta",
};

/**
 * Token ranges as plain UTF-16 offsets into `code`. Reuses the shared zero-dependency
 * SDK tokenizer so Pages avoids bundling 13 static highlight.js grammars (~75 KB).
 */
export function highlightRanges(code: string, language: unknown): CodeTokenRange[] {
  const grammar = safePagesLanguage(language);
  if (!grammar || !code) return [];
  const out: CodeTokenRange[] = [];
  let at = 0;
  for (const [kind, text] of codeTokens(code, grammar)) {
    const next = at + text.length;
    const className = kind ? TOKEN_CLASSES[kind] : undefined;
    if (className && next > at) out.push({ from: at, to: next, className });
    at = next;
  }
  return out;
}
