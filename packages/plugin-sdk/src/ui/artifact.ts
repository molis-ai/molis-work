import type { UiStageArtifact, UiStageArtifactContext } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml } from "./html.js";
import { icon } from "./icon.js";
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
  if (/^https?:\/\//i.test(value)) {
    return `<a class="inline-ref" href="${escapeHtml(value)}" target="_blank" rel="noreferrer">${icon("external")}<span>${escapeHtml(label)}</span></a>`;
  }
  if (isProjectReference(value)) {
    return `<a class="inline-ref" href="/api/project-references/${encodeURIComponent(value)}" data-project-reference>${icon("file")}<span>${escapeHtml(label)}</span></a>`;
  }
  return `<button class="inline-ref" type="button" data-copy-value="${escapeHtml(value)}" title="${escapeHtml(uiText.text("common.artifact.copy-reference"))}">${icon("copy")}<span>${escapeHtml(label)}</span></button>`;
}

type Version = NonNullable<UiStageArtifact["selected"]>;

function documentPreview(version: Version, href: string) {
  const doc = version.document;
  if (!doc) return "";
  const file = escapeHtml("/api" + href + "/file");
  const original = doc.original_file;
  const name = escapeHtml(original?.filename || version.title);
  const mime = original?.mime;
  const image = mime && /^image\/(?:png|jpeg|gif|webp|avif)$/u.test(mime)
    ? `<img class="artifact-document-image" src="${file}" alt="${escapeHtml(version.title)}">` : "";
  const warnings = doc.warnings.map(text => `<li translate="no">${escapeHtml(text)}</li>`).join("");
  const source = doc.source_url && URL.canParse(doc.source_url) ? new URL(doc.source_url) : null;
  return `<section class="artifact-document-preview" aria-label="${uiText("common.artifact.document-body")}" data-artifact-file-name="${name}"${mime ? ` data-artifact-file-mime="${escapeHtml(mime)}"` : ""} data-artifact-file-url="${file}">
    ${source && (source.protocol === "http:" || source.protocol === "https:") ? `<p class="artifact-document-source"><a href="${escapeHtml(source.href)}" target="_blank" rel="noopener noreferrer">${uiText("common.artifact.open-source-document")}</a></p>` : ""}
    ${warnings ? `<aside class="artifact-document-warnings"><h2>${uiText("common.artifact.import-notes")}</h2><ul>${warnings}</ul></aside>` : ""}
    <p class="artifact-document-actions"><a class="mw-btn" href="${file}" download>${uiText(original ? "common.artifact.download-original-file" : "common.artifact.download-text")}</a><span class="artifact-file-handlers" data-artifact-file-handlers hidden></span></p>
    ${image}${doc.content ? `<h2>${uiText("common.artifact.document-body")}</h2><div class="artifact-document-body" translate="no">${escapeHtml(doc.content)}</div>` : ""}
  </section>`;
}

function renderOutput({ version_uuid, selected }: UiStageArtifact): string {
  const href = "/artifacts/versions/" + encodeURIComponent(version_uuid);
  if (!selected) return `<article class="artifact-embed artifact-missing" role="status">
    <h3><a href="${href}">${uiText("common.artifact.artifact-version-not-found")}</a></h3>
    <p>${uiText("common.artifact.linked-version-unavailable-missing-its-reference-retained-latest")}</p></article>`;
  const version = escapeHtml(selected.version);
  return `<article class="artifact-detail artifact-embed" data-artifact-id="${escapeHtml(selected.artifact_id)}" data-artifact-version="${version}">
    <header><h3 translate="no"><a href="${href}">${escapeHtml(selected.title)}</a></h3><span>v${version} · ${uiText("common.artifact.deliverable")}</span></header>
    <p class="artifact-notice">${escapeHtml(selected.notice)}</p>
    ${selected.unavailable_reason ? `<p translate="no">${escapeHtml(selected.unavailable_reason)}</p>` : ""}
    ${documentPreview(selected, href)}
    <dl class="artifact-facts">
      <div><dt>${uiText("common.artifact.result-type")}</dt><dd>${escapeHtml(selected.type_title)} · ${escapeHtml(selected.artifact_type_id)} · Schema ${escapeHtml(selected.schema_version)}</dd></div>
      <div><dt>${uiText("common.artifact.source-plugin")}</dt><dd>${escapeHtml(selected.producer_plugin_id)}</dd></div>
      <div><dt>${uiText("common.artifact.scope")}</dt><dd>${uiText(selected.personal ? "common.artifact.personal" : "common.artifact.shared-team-project")}</dd></div>
      <div><dt>${uiText("common.artifact.published")}</dt><dd>${format.date(selected.created_at, "datetime-with-seconds")}</dd></div>
    </dl>
    <a href="${href}">${uiText("common.artifact.view-version")}</a>
  </article>`;
}

/** Draw only the delivered versions. Inputs stay available to the page for its own binding controls. */
export function renderSubjectArtifacts(context: UiStageArtifactContext): string {
  return context.unavailable
    ? `<p class="empty-state" data-artifact-unavailable>${escapeHtml(context.unavailable)}</p>`
    : context.items.map(renderOutput).join("");
}
