import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { escapeHtml as esc, safeExternalHref } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AnswerFlags } from "../types.js";
import type { Link, Reference } from "./page.js";

const uiText = globalThis.t;

// C-05: allow only strict http(s):// and mailto: external links without whitespace or control characters.
const STRICT_MAILTO = /^mailto:[^\s\u0000-\u001f\u007f?]+(?:\?[^\s\u0000-\u001f\u007f]*)?$/iu;

function safeExternalLink(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || /[\s\u0000-\u001f\u007f]/u.test(trimmed)) return null;
  if (/^https?:\/\//iu.test(trimmed)) return safeExternalHref(trimmed);
  if (!STRICT_MAILTO.test(trimmed)) return null;
  const decoded = address(trimmed);
  const recipient = decoded.split("?", 1)[0] ?? "";
  if (/[\u0000-\u001f\u007f]/u.test(decoded) || /\s/u.test(recipient)) return null;
  return trimmed;
}

/** The number a citation reads as: the "3" of "S3". */
export const citeNumber = (reference: Pick<Reference, "label">): string => reference.label.slice(1);

/** Where a link leads, or why it leads nowhere: the same answer in the text and beside it. `words` is HTML. */
function drawLink(link: Link | undefined, words: string): string {
  if (link?.status === "resolved") return `<button type="button" class="cognia-link" data-cognia-action="link" data-id="${esc(link.material_id)}">${words}</button>`;
  const href = link?.status === "external" ? safeExternalLink(link.target) : null;
  if (href) return `<a class="cognia-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${words}</a>`;
  const why = !link || link.status === "missing" ? "cognia.link.missing" : link.status === "ambiguous" ? "cognia.link.ambiguous" : "cognia.link.unsafe";
  return `<span class="cognia-lost" title="${uiText(why)}">${words}</span>`;
}
export const renderLink = (link: Link | undefined, label: string): string => drawLink(link, esc(label));

/** The renderer writes an address encoded; a material's links keep it as it was typed. */
const address = (target: string): string => { try { return decodeURIComponent(target); } catch { return target; } };

/** `[S1]` in the words becomes the number that opens the version it names; one in code, in a link or without a source stays as written. */
function cite(html: string, references: readonly Reference[]): string {
  let kept = 0;
  return html.split(/(<[^>]*>)/).map(part => {
    if (part.startsWith("<")) { if (/^<\/?(?:code|a|button)\b/.test(part)) kept += part[1] === "/" ? -1 : 1; return part; }
    // A citation stays with the words it supports: no space before it and no line of its own.
    return kept ? part : part.replace(/\s*\[S(\d+)\]/g, (written, number: string) => {
      const reference = references.find(candidate => candidate.label === "S" + number);
      return reference ? `\u2060<button type="button" class="cognia-cite" data-cognia-action="reference" data-cite="${esc(number)}" data-id="${esc(reference.material_id)}" data-revision="${reference.revision}" title="${esc(reference.title)}" aria-label="${esc(uiText.text("cognia.reading.cite", { number, title: reference.title }))}">${esc(number)}</button>` : written;
    });
  }).join("");
}

/** Review and the adopted material show the same reply. A malformed answer is plain text, including its Markdown marks. */
export function renderBody(body: string, flags: AnswerFlags, references: readonly Reference[], outgoing: readonly Link[] = []): string {
  const note = flags.truncated ? uiText.text("common.model.answer-truncated")
    : flags.json_invalid ? uiText.text("cognia.ai.structure-invalid") : "";
  const content = flags.json_invalid ? `<pre>${esc(body)}</pre>` : renderMarkdown(body, outgoing, references);
  return (note ? `<p class="cognia-low">${esc(note)}</p>` : "") + content;
}

/**
 * A material as reading text, by the platform's own renderer; its links are drawn by what they resolved to. The page's title stands
 * above, so a text's own first level starts at `h3`.
 */
export function renderMarkdown(body: string, outgoing: readonly Link[] = [], references: readonly Reference[] = []): string {
  const known = new Map(outgoing.map(link => [address(link.target), link]));
  const html = renderRichText(body, { as_written: true, link(target, words) {
    const link = known.get(address(target));
    return drawLink(link ?? (safeExternalLink(target) ? { target, label: target, status: "external" } : undefined), words);
  } });
  return cite(html.replace(/<(\/?)h([1-6])>/g, (_tag, end: string, level: string) => `<${end}h${Math.min(6, Number(level) + 2)}>`), references);
}

/** The sources a draft or an opened material cites, each one a button that opens the version it was read in. */
export function renderReferences(references: readonly Reference[]): string {
  if (!references.length) return "";
  const rows = references.map(reference => `<button type="button" class="cognia-beside" data-cognia-action="reference" data-cite="${esc(citeNumber(reference))}" data-id="${esc(reference.material_id)}" data-revision="${reference.revision}">`
    + `<b>${esc(citeNumber(reference))}</b><span>${esc(reference.title)}<small>${esc(uiText.text(reference.changed ? "cognia.reading.version-changed" : "cognia.reading.version", { number: reference.revision }))}</small></span></button>`);
  return `<section><h2>${uiText("cognia.reading.references")}</h2>${rows.join("")}</section>`;
}
