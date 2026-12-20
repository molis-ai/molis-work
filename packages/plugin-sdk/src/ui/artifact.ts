import { UI_ITEM_TITLE_LIMIT, type UiStageArtifact, type UiStageArtifactContext } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml } from "./html.js";
import { safeExternalHref } from "./external-href.js";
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
