import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AnswerFlags } from "../types.js";
import type { Link, Reference } from "./types.js";

const uiText = globalThis.t;

const TOKENS = /`([^`]+)`|!?\[\[([^\]\n]+)\]\]|!?\[([^\]\n]*)\]\(<?([^\s)>]+)>?(?:\s+"[^"]*")?\)|\[S(\d+)\]/g;
const plain = (line: string): string => esc(line).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
// C-05: allow only http(s) and mailto external link schemes.
const SAFE_EXTERNAL_LINK = /^(?:https?:|mailto:)/i;

/** The number a citation reads as: the "3" of "S3". */
export const citeNumber = (reference: Pick<Reference, "label">): string => reference.label.slice(1);

/** Where a link leads, or why it leads nowhere: the same answer in the text and beside it. */
export function renderLink(link: Link | undefined, label: string): string {
  if (link?.status === "resolved") return `<button type="button" class="cognia-link" data-cognia-action="link" data-id="${esc(link.material_id)}">${esc(label)}</button>`;
  if (link?.status === "external" && SAFE_EXTERNAL_LINK.test(link.target.trim())) return `<a class="cognia-link" href="${esc(link.target.trim())}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
  const why = !link || link.status === "missing" ? "cognia.link.missing" : link.status === "ambiguous" ? "cognia.link.ambiguous" : "cognia.link.unsafe";
  return `<span class="cognia-lost" title="${uiText(why)}">${esc(label)}</span>`;
}

/** Wiki links, Markdown links and `[S1]` citations in one line; what the material's links resolved to decides what each becomes. */
function inline(line: string, outgoing: readonly Link[], references: readonly Reference[]): string {
  let text = "", end = 0;
  for (const match of line.matchAll(TOKENS)) {
    const at = match.index ?? 0, before = line.slice(end, at);
    end = at + match[0].length;
    const reference = match[5] ? references.find(candidate => candidate.label === "S" + match[5]) : undefined;
    // A citation stays with the words it supports: no space before it and no line of its own.
    text += plain(reference ? before.trimEnd() : before);
    if (match[1] !== undefined) { text += `<code>${esc(match[1])}</code>`; continue; }
    if (match[5]) {
      text += reference ? `\u2060<button type="button" class="cognia-cite" data-cognia-action="reference" data-cite="${esc(match[5])}" data-id="${esc(reference.material_id)}" data-revision="${reference.revision}" title="${esc(reference.title)}" aria-label="${esc(uiText.text("cognia.reading.cite", { number: match[5], title: reference.title }))}">${esc(match[5])}</button>` : esc(match[0]);
      continue;
    }
    const parts = match[2]?.split("|"), target = parts ? parts[0] : match[4], label = (parts ? parts[1] || parts[0] : match[3] || target) ?? "";
    text += renderLink(outgoing.find(candidate => candidate.target === target), label);
  }
  return text + plain(line.slice(end));
}

/** Review and the adopted material show the same reply. A malformed answer is plain text, including its Markdown marks. */
export function renderBody(body: string, flags: AnswerFlags, references: readonly Reference[], outgoing: readonly Link[] = []): string {
  const note = flags.truncated ? uiText.text("common.model.answer-truncated")
    : flags.json_invalid ? uiText.text("cognia.ai.structure-invalid") : "";
  const content = flags.json_invalid ? `<pre>${esc(body)}</pre>` : renderMarkdown(body, outgoing, references);
  return (note ? `<p class="cognia-low">${esc(note)}</p>` : "") + content;
}

/**
 * The small Markdown the reader shows: headings, lists, quotes, fenced code, bold, inline code and links. Everything is escaped first.
 * The page's title stands above, so a text's own first level starts at `h3`.
 */
export function renderMarkdown(body: string, outgoing: readonly Link[] = [], references: readonly Reference[] = []): string {
  const draw = (line: string) => inline(line, outgoing, references);
  let code = false, output = "", paragraph: string[] = [], list: "" | "ul" | "ol" = "";
  const flush = () => {
    if (paragraph.length) { output += "<p>" + paragraph.map(draw).join("\n") + "</p>"; paragraph = []; }
    if (list) { output += `</${list}>`; list = ""; }
  };
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(?:`{3,}|~{3,})/.test(line)) { flush(); output += code ? "</code></pre>" : "<pre><code>"; code = !code; continue; }
    if (code) { output += esc(line) + "\n"; continue; }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line), item = /^\s*(?:([-*+])|(\d+)\.) (.*)$/.exec(line);
    if (heading) { flush(); const level = Math.min(6, heading[1]!.length + 2); output += `<h${level}>${draw(heading[2]!)}</h${level}>`; }
    else if (item) {
      const kind = item[1] ? "ul" : "ol";
      if (paragraph.length || list && list !== kind) flush();
      if (!list) { output += kind === "ul" ? "<ul>" : `<ol start="${Number(item[2])}">`; list = kind; }
      output += `<li>${draw(item[3]!)}</li>`;
    }
    else if (/^>\s?/.test(line)) { flush(); output += `<blockquote>${draw(line.replace(/^>\s?/, ""))}</blockquote>`; }
    else if (!line.trim()) flush();
    else { if (list) flush(); paragraph.push(line); }
  }
  flush();
  if (code) output += "</code></pre>";
  return output;
}

/** The sources a draft or an opened material cites, each one a button that opens the version it was read in. */
export function renderReferences(references: readonly Reference[]): string {
  if (!references.length) return "";
  const rows = references.map(reference => `<button type="button" class="cognia-beside" data-cognia-action="reference" data-cite="${esc(citeNumber(reference))}" data-id="${esc(reference.material_id)}" data-revision="${reference.revision}">`
    + `<b>${esc(citeNumber(reference))}</b><span>${esc(reference.title)}<small>${esc(uiText.text(reference.changed ? "cognia.reading.version-changed" : "cognia.reading.version", { number: reference.revision }))}</small></span></button>`);
  return `<section><h2>${uiText("cognia.reading.references")}</h2>${rows.join("")}</section>`;
}
