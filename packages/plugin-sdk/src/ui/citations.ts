import { UI_ITEM_TITLE_LIMIT, type UiStageArtifact, type UiStageArtifactContext } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml, safeExternalHref } from "./html.js";
import { icon } from "./state-ring.js";
import { format, t as uiText } from "./text.js";

/** Presentation classification only; the host reader remains the security boundary. */
export function isProjectReference(value: string): boolean {
  const reference = value.trim();
  if (!reference || /^https?:\/\//i.test(reference)) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(reference) && !reference.startsWith("project://")) return false;
  const projectPath = reference.startsWith("project://")
    ? reference.slice("project://".length)
    : reference;
  if (!projectPath || /^[\\/]/.test(projectPath)) return false;
  if (projectPath.split(/[\\/]+/).some((segment) => segment === "..")) return false;
  return /[./\\]/.test(reference);
}

export function renderArtifactReference(value: string, label = value): string {
  const external = safeExternalHref(value);
  if (external) {
    return `<a class="inline-ref" href="${escapeHtml(external)}" target="_blank" rel="noopener noreferrer">${icon("external")}<span>${escapeHtml(label)}</span></a>`;
  }
  if (isProjectReference(value)) {
    return `<a class="inline-ref" href="/api/project-references/${encodeURIComponent(value)}" data-project-reference>${icon("file")}<span>${escapeHtml(label)}</span></a>`;
  }
  return `<button class="inline-ref" type="button" data-copy-value="${escapeHtml(value)}" title="${escapeHtml(uiText.text("common.artifact.copy-reference"))}">${icon("copy")}<span>${escapeHtml(label)}</span></button>`;
}

type Version = NonNullable<UiStageArtifact["selected"]>;

/** Only a web source can be reopened. Imported metadata never grants access to the original file. */
export function renderArtifactSourceLink(source: string | undefined): string {
  const href = safeExternalHref(source);
  return href ? `<p class="artifact-document-source"><a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${uiText("common.artifact.open-source-document")}</a></p>` : "";
}

function documentPreview(version: Version) {
  const doc = version.document;
  if (!doc) return "";
  const warnings = doc.warnings.map(text => `<li translate="no">${escapeHtml(text)}</li>`).join("");
  return `<section class="artifact-document-preview" aria-label="${uiText("common.artifact.document-body")}">
    ${renderArtifactSourceLink(doc.source_url)}
    ${warnings ? `<aside class="artifact-document-warnings"><h2>${uiText("common.artifact.import-notes")}</h2><ul>${warnings}</ul></aside>` : ""}
    ${doc.content ? `<h2>${uiText("common.artifact.document-body")}</h2><div class="artifact-document-body" translate="no">${escapeHtml(doc.content)}</div>` : ""}
  </section>`;
}

function renderOutput({ version_uuid, selected }: UiStageArtifact): string {
  const path = "/artifacts/versions/" + encodeURIComponent(version_uuid);
  const target = `href="#" data-workbench-item-plugin="artifacts" data-workbench-item-id="${escapeHtml(path)}"`;
  if (!selected) return `<article class="artifact-embed artifact-missing" role="status">
    <h3><a ${target}>${uiText("common.artifact.artifact-version-not-found")}</a></h3>
    <p>${uiText("common.artifact.linked-version-unavailable-missing-its-reference-retained-latest")}</p></article>`;
  const version = escapeHtml(selected.version);
  const badge = `${uiText("common.artifact.version-number", { version: selected.version })} · ${uiText("common.artifact.deliverable")}`;
  const title = escapeHtml(selected.title);
  const link = `${target} data-workbench-item-title="${selected.title.length <= UI_ITEM_TITLE_LIMIT ? title : badge}"`;
  return `<article class="artifact-detail artifact-embed" data-artifact-id="${escapeHtml(selected.artifact_id)}" data-artifact-version="${version}">
    <header><h3 translate="no"><a ${link}>${title}</a></h3><span>${badge}</span></header>
    <p class="artifact-notice">${escapeHtml(selected.notice)}</p>
    ${selected.unavailable_reason ? `<p translate="no">${escapeHtml(selected.unavailable_reason)}</p>` : ""}
    ${documentPreview(selected)}
    <dl class="artifact-facts">
      <div><dt>${uiText("common.artifact.result-type")}</dt><dd>${escapeHtml(selected.type_title)}</dd></div>
      <div><dt>${uiText("common.artifact.scope")}</dt><dd>${uiText(selected.personal ? "common.artifact.personal" : "common.artifact.shared-team-project")}</dd></div>
      <div><dt>${uiText("common.artifact.published")}</dt><dd>${format.date(selected.created_at, "datetime-with-seconds")}</dd></div>
    </dl>
    <a ${link}>${uiText("common.artifact.view-version")}</a>
  </article>`;
}

/** Draw only the delivered versions. Inputs stay available to the page for its own binding controls. */
export function renderSubjectArtifacts(context: UiStageArtifactContext): string {
  return context.unavailable
    ? `<p class="empty-state" data-artifact-unavailable>${escapeHtml(context.unavailable)}</p>`
    : context.items.map(renderOutput).join("");
}

export function renderArtifactReading({ selected }: UiStageArtifact): string {
  if (!selected) return `<article class="frame-reading" data-frame-reading="artifact"><p>${uiText("common.artifact.artifact-version-not-found")}</p></article>`;
  const version = escapeHtml(selected.version);
  return `<article class="frame-reading" data-frame-reading="artifact" data-artifact-id="${escapeHtml(selected.artifact_id)}" data-artifact-version="${version}">
    <p class="frame-reading-meta">${uiText("common.artifact.version-number", { version: selected.version })} · ${escapeHtml(selected.type_title)}</p>
    ${documentPreview(selected)}
    <div class="artifact-facts">
      <p>${format.date(selected.created_at, "datetime-with-seconds")}</p>
    </div>
  </article>`;
}

/** A source one answer may cite: the address the Host gave it for that answer, and how many lines its text has. */
export interface CitationSource { readonly anchor: string; readonly lines: number }

/** One prefix per send keeps links in earlier answers apart from this one's. */
export const citationPrefix = (): string => crypto.randomUUID().split("-")[0]!;

/** The address a send gives the source at `position` (from 1) among what it sent. Neither its title nor a page chooses it. */
export const citationAnchor = (prefix: string, position: number): string => `#ref-${prefix}-${position}`;

/**
 * How many lines a text has as the model reads it, the way the platform gives a pick's text (`lines`): every line feed ends one, so a
 * final line feed opens an empty last line, and a carriage return stays in its line.
 */
export const citationLines = (text: string): number => text.split("\n").length;

/** The address a send gives the source at `position` (from 1) among what it sent, and how many lines its text has. */
export function citationSource(prefix: string, position: number, text: string): CitationSource {
  return { anchor: citationAnchor(prefix, position), lines: citationLines(text) };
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

/** Reads which sources a round's replies cite, by position, through the renderer that draws them: what counts as a citation is decided once. */
export const citedPositionsBy = (render: (text: string, options: { readonly citations: { readonly sources: readonly (CitationSource | null | undefined)[]; readonly label: (citation: Citation) => string } }) => unknown) =>
  (replies: readonly string[], sources: readonly (CitationSource | null | undefined)[]): ReadonlySet<number> => {
    const cited = new Set<number>(), anchors = sources.flatMap(source => source ? [source.anchor] : []);
    const citations = { sources, label: ({ index }: Citation) => { cited.add(index); return ""; } };
    // An address the Host made for this round is either in a reply or not: a reply without one is not drawn again to find out.
    for (const reply of replies) if (anchors.some(anchor => reply.includes(anchor))) render(reply, { citations });
    return cited;
  };

/** The words a citation supports, then its numbered marker; `label` names the source and place for a screen reader. */
export function citationHtml(claimHtml: string, citation: Citation, label: string): string {
  return `<span data-mw-claim>${claimHtml}</span><button class="mw-citation" type="button" data-source-index="${citation.index}" data-source-line="${citation.line}" aria-label="${escapeHtml(label)}">${citation.index + 1}</button>`;
}

/**
 * Where line `line` (from 1) of a source's text runs, by the text's own UTF-16 offsets, counted as `citationLines` counts them; the
 * carriage return of a CRLF is shown with neither line.
 */
export function citedLineRange(text: string, line: number): { readonly start: number; readonly end: number } | undefined {
  let start = 0, current = 1;
  for (let feed = text.indexOf("\n"); feed >= 0; feed = text.indexOf("\n", start)) {
    if (current === line) return { start, end: feed > start && text[feed - 1] === "\r" ? feed - 1 : feed };
    current++; start = feed + 1;
  }
  return current === line ? { start, end: text.length } : undefined;
}
