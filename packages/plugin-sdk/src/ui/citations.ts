import { escapeHtml } from "./html.js";

/** A source one answer may cite: the address the Host gave it for that answer, and how many lines its text has. */
export interface CitationSource { readonly anchor: string; readonly lines: number }

/** One prefix per send keeps links in earlier answers apart from this one's. */
export const citationPrefix = (): string => crypto.randomUUID().split("-")[0]!;

/**
 * The address a send gives the source at `position` (from 1) among what it sent, and its lines as the model reads them: every line break
 * ends one, a CRLF included, so a final break opens an empty last line. Neither its title nor a page chooses the address.
 */
export function citationSource(prefix: string, position: number, text: string): CitationSource {
  return { anchor: `#ref-${prefix}-${position}`, lines: 1 + (text.match(/\r\n?|\n/g)?.length ?? 0) };
}

/** What a source's header tells the model: its first line's address, to change only the line number of, and how many lines there are. */
export const citationHeader = (source: CitationSource) => ({ first_line: `${source.anchor}-L1`, lines: source.lines });

/** Which source, and which line of it, a citation points at. */
export interface Citation { readonly index: number; readonly line: number }

/**
 * The source and line a local link cites, or null. Only a line address the Host issued for this very answer is a citation
 * (`<anchor>-L<n>`, 1 ≤ n ≤ the source's lines); any other destination stays what it was. It grants no read or navigation capability.
 */
export function citationOf(href: string, sources: readonly (CitationSource | null | undefined)[]): Citation | null {
  if (!href.startsWith("#")) return null;
  const at = href.lastIndexOf("-L"), digits = href.slice(at + 2), line = Number(digits);
  if (at <= 0 || !Number.isSafeInteger(line) || line < 1 || digits !== String(line)) return null;
  const anchor = href.slice(0, at), index = sources.findIndex(source => source?.anchor === anchor && line <= source.lines);
  return index < 0 ? null : { index, line };
}

/** The words a citation supports, then its numbered marker; `label` names the source and place for a screen reader. */
export function citationHtml(claimHtml: string, citation: Citation, label: string): string {
  return `<span data-mw-claim>${claimHtml}</span><button class="mw-citation" type="button" data-source-index="${citation.index}" data-source-line="${citation.line}" aria-label="${escapeHtml(label)}">${citation.index + 1}</button>`;
}

/** Where line `line` (from 1) of a source's text runs, by the text's own UTF-16 offsets; a CRLF belongs to neither line. */
export function citedLineRange(text: string, line: number): { readonly start: number; readonly end: number } | undefined {
  let start = 0, current = 1;
  for (const gap of text.matchAll(/\r\n?|\n/g)) {
    if (current === line) return { start, end: gap.index };
    current++; start = gap.index + gap[0].length;
  }
  return current === line ? { start, end: text.length } : undefined;
}
