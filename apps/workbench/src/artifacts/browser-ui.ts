import type { OwnedTextRef, UiContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { t as uiText, icon, renderHelpButton, say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { artifactSubjectId, isImportedDocumentVersion } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { artifactVersionPath, type ArtifactBrowserView, type ArtifactPluginInput } from "./browser-view.js";
import { platformNavigationLabel } from "../platform-surfaces.js";
import { renderArtifactPortInputs } from "./port-input-ui.js";

/** An undeclared type shows its last segment. */
const typeIdLabel = (typeId: string) => typeId.split(".").filter(Boolean).at(-1) || typeId;

export const ARTIFACT_BROWSER_UI_CONTRIBUTION_ID = "io.molis.work.native.artifacts.browser.v1";

/** Each current reference reader reports its own answer for this version. The key addresses that reader for a retry. */
export type ArtifactReferenceSource = { key: string } & (
  | { state: "failed"; title?: string }
  | { state: "links"; plugins: ReadonlyArray<{ plugin_id: string; plugin_title: string; objects: ReadonlyArray<{ id: string; title: string; role: "input" | "output"; proposal: boolean; open: { surface: string; id: string } }> }>; other: number }
  | { state: "objects"; title: string; referrers: ReadonlyArray<{ title: string; open: { surface: string; id: string } }> }
);

export interface ArtifactBrowserUiModel {
  readonly view: ArtifactBrowserView;
  readonly routePrefix: string;
  /** Sanitized business content supplied by Host composition, never raw Artifact HTML. */
  readonly presentation?: { readonly notice?: string; readonly body_html: string; readonly source_href: string; readonly source_label: string; readonly plugin_id: string; readonly item_id: string };
  /** The name from this version's own producer (A4). */
  readonly typeTitle?: (version: ArtifactBrowserView["versions"][number]) => string | undefined;
  readonly importedDocumentWarnings?: (version: NonNullable<ArtifactBrowserView["selected"]>) => readonly OwnedTextRef[];
  /** A language preparation reads the same controls without copying the held version's original content. */
  readonly languagePreview?: boolean;
  readonly relationship?: "input" | "output";
  /** The plugins that can start new work from the selected version (A4b, 「从这一版继续」), as the host found them declared. */
  readonly continuers?: ReadonlyArray<{ plugin_id: string; plugin_title: string }>;
  /** Work-executor plugins currently available in this project to receive this version as material (PEQ-09). */
  readonly handoffExecutors?: ReadonlyArray<{ id: string; plugin_id: string; title: string }>;
  readonly links?: readonly ArtifactReferenceSource[];
  /** False when the project has no Goals (RAC-400): there is no Goal to take the selected version as an input, so the form is not offered. */
  readonly attachTarget?: boolean;
  /** Plugin input ports that take the selected version's type, and what they read now (artifact-positioning, 2026-10-04). */
  readonly pluginInputs?: ReadonlyArray<ArtifactPluginInput>;
  readonly primitives: {
    escape(value: string): string;
    text(value: string): string;
    formatDate(value: string): string;
  };
}

// Importing files and documents is the side panel's 资料 tab (specs/project-knowledge §9); they show here once saved.
function directory({ view, routePrefix, primitives: p, typeTitle, languagePreview }: ArtifactBrowserUiModel): string {
  const glyph = languagePreview ? () => "" : icon;
  const helpBar = `<div class="artifact-dir-head">${renderHelpButton({ topic: "workbench-artifacts", label: uiText.text("common.help.title"), size: "sm" })}</div>`;
  if (!view.versions.length) return `${helpBar}<div class="mw-empty" data-artifact-list-empty><span class="mw-empty__mark">${glyph("package")}</span><strong>${uiText("workbench.browser-ui.no-artifacts-yet")}</strong><p>${uiText("workbench.browser-ui.versions-keep-save-fixed-version-pages-questionnaires-decks")}</p></div>`;
  const groups = new Map<string, Array<(typeof view.versions)[number]>>();
  for (const artifact of view.versions) {
    const list = groups.get(artifact.artifact_type_id);
    if (list) list.push(artifact);
    else groups.set(artifact.artifact_type_id, [artifact]);
  }
  const folds = [...groups.entries()].map(([typeId, versions]) => {
    const attention = versions.some((artifact) => artifact.availability === "unavailable" || artifact.lifecycle_state === "archived");
    const mark = attention ? "alert" : "check";
    const tone = attention ? "attention" : "ready";
    const rows = versions.map((artifact) => {
      const selected = view.selected?.artifact_id === artifact.artifact_id && view.selected.version === artifact.version;
      const title = artifact.title;
      const status = artifact.lifecycle_state === "archived"
        ? uiText.text("workbench.browser-ui.archived")
        : artifact.availability === "unavailable"
          ? uiText.text("workbench.browser-ui.content-unavailable")
          : uiText.text("workbench.browser-ui.available");
      const statusTone = artifact.lifecycle_state === "archived"
        ? "quiet"
        : artifact.availability === "unavailable"
          ? "blocked"
          : "done";
      const link = languagePreview ? "" : ` href="${p.escape(routePrefix + artifactVersionPath(artifact))}" draggable="true" data-frame-asset="artifact" data-frame-asset-id="${p.escape(`${artifact.artifact_id}#${artifact.version}`)}" data-frame-asset-title="${p.escape(title)}" data-frame-asset-caption="${p.escape(`v${artifact.version}`)}"`;
      return `<article class="mw-stage-item">
        <a class="mw-stage-entry directory-list-row${selected ? " is-selected" : ""}"${link}>
          ${languagePreview ? "" : `<span class="mw-stage-leading" translate="no"><strong>${p.escape(title)}</strong></span>`}
          <span class="mw-entry-source">v${artifact.version}</span>
          <span class="mw-status mw-status--${statusTone} mw-status--plain mw-entry-status" data-mw-state="${artifact.lifecycle_state === "archived" ? "archived" : artifact.availability === "unavailable" ? "unavailable" : "ready"}">${status}</span>
        </a>
      </article>`;
    }).join("");
    const titles = new Set(versions.map(version => typeTitle?.(version)));
    const title = titles.size === 1 ? titles.values().next().value : undefined;
    return `<details class="mw-collection-fold" data-artifact-type-fold="${p.escape(typeId)}" open>
      <summary>
        <span class="mw-collection-caret" aria-hidden="true">${glyph("chevron-down")}</span>
        <span class="mw-collection-mark is-${tone}" aria-hidden="true">${glyph(mark)}</span>
        <strong>${p.escape(title ?? typeIdLabel(typeId))}</strong>
        <small>${versions.length}</small>
      </summary>
      <div class="artifact-stage-group-body" role="list">${rows}</div>
    </details>`;
  }).join("");
  return `${helpBar}<nav aria-label="${uiText("workbench.browser-ui.artifact-versions")}" class="mw-dir__list artifact-version-list">${folds}</nav>`;
}

function documentPreview(artifact: NonNullable<ArtifactBrowserView["selected"]>, model: ArtifactBrowserUiModel): string {
  const { primitives: p, routePrefix, languagePreview } = model;
  if (!isImportedDocumentVersion(artifact) || artifact.availability !== "available" || artifact.content_kind !== "inline") return "";
  const payload = artifact.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || typeof payload.content !== "string") return "";
  // Every imported version can be taken back as a file; a raster image also shows here (A3, full previews in A4).
  const file = `${routePrefix}/api${artifactVersionPath(artifact)}/file`;
  const original = payload.original_file && typeof payload.original_file === "object" && !Array.isArray(payload.original_file) ? payload.original_file : null;
  const originalName = typeof original?.filename === "string" && original.filename.trim() ? original.filename.trim() : artifact.title;
  const mime = typeof original?.mime === "string" ? original.mime : "";
  const image = !languagePreview && /^image\/(?:png|jpeg|gif|webp|avif)$/u.test(mime) ? `<img class="artifact-document-image" src="${p.escape(file)}" alt="${p.escape(artifact.title)}">` : "";
  const fileHandlerAttrs = languagePreview ? "" : ` data-artifact-file-name="${p.escape(originalName)}"${mime ? ` data-artifact-file-mime="${p.escape(mime)}"` : ""} data-artifact-file-url="${p.escape(file)}"`;
  const fileHandlersSlot = languagePreview ? "" : `<span class="artifact-file-handlers" data-artifact-file-handlers hidden></span>`;
  const actions = `<p class="artifact-document-actions"><a class="mw-btn" href="${p.escape(file)}" download>${uiText(original ? "workbench.browser-ui.download-original-file" : "workbench.browser-ui.download-text")}</a>${fileHandlersSlot}</p>`;
  let sourceLink = "";
  if (typeof payload.source_url === "string" && payload.source_url) {
    try {
      const url = new URL(payload.source_url);
      if (url.protocol === "http:" || url.protocol === "https:") {
        sourceLink = `<a href="${p.escape(url.href)}" target="_blank" rel="noopener noreferrer">${uiText("workbench.browser-ui.open-source-document")}</a>`;
      }
    } catch { /* Imported metadata must never become an executable link. */ }
  }
  const warnings = model.importedDocumentWarnings?.(artifact) ?? [];
  const warningRows = warnings.filter(warning => !languagePreview || "key" in warning)
    .map(warning => `<li${"literal" in warning ? ' translate="no"' : ""}>${say(warning)}</li>`).join("");
  return `<section class="artifact-document-preview" aria-label="${uiText("workbench.browser-ui.document-body")}"${fileHandlerAttrs}>
    ${sourceLink ? `<p class="artifact-document-source">${sourceLink}</p>` : ""}
    ${warnings.length ? `<aside class="artifact-document-warnings"><h2>${uiText("workbench.browser-ui.import-notes")}</h2>${warningRows ? `<ul>${warningRows}</ul>` : ""}</aside>` : ""}
    ${actions}${model.presentation ? "" : `${image}${payload.content ? `<h2>${uiText("workbench.browser-ui.document-body")}</h2>${languagePreview ? "" : `<div class="artifact-document-body" translate="no">${p.escape(payload.content)}</div>`}` : ""}`}
  </section>`;
}

function detail(model: ArtifactBrowserUiModel, embedded: boolean): string {
  const { view, routePrefix, primitives: p, languagePreview } = model;
  const artifact = view.selected;
  if (embedded && !artifact && view.requested) return `<article class="artifact-embed artifact-missing" role="status">
    <h3><a href="${p.escape(routePrefix + artifactVersionPath(view.requested))}">${p.escape(view.requested.artifact_id)} · v${view.requested.version}</a></h3>
    <p>${uiText("workbench.browser-ui.linked-version-unavailable-missing-its-reference-retained-latest")}</p></article>`;
  if (!artifact) return `<section class="artifact-empty"${view.requested ? ' role="status"' : ""}>
    <h1>${uiText(view.requested ? "workbench.browser-ui.artifact-version-not-found" : view.versions.length ? "workbench.browser-ui.choose-result-version" : "workbench.browser-ui.no-project-results-yet")}</h1>
    ${view.requested ? `<p>${uiText("workbench.browser-ui.may-belong-another-project-version-has-not-been")}</p><a href="${p.escape(routePrefix + "/artifacts")}">${uiText("workbench.browser-ui.back-artifact-list")}</a>` : ""}</section>`;
  const href = routePrefix + artifactVersionPath(artifact);
  const title = languagePreview ? "" : artifact.title;
  const rawJson = (value: unknown) => languagePreview ? "" : `<pre translate="no">${p.escape(JSON.stringify(value, null, 2))}</pre>`;
  const preview = documentPreview(artifact, model);
  const notice = model.presentation && artifact.lifecycle_state !== "archived" ? "workbench.browser-ui.pinned-version-later-changes-original-do-not-change" : view.compatibility?.reason === "artifact_unavailable"
    ? "workbench.browser-ui.version-s-content-unavailable-its-reference-source-information"
    : view.compatibility?.reason === "artifact_archived"
      ? "workbench.browser-ui.version-archived-its-history-retained-but-not-offered"
      : preview
        ? "workbench.browser-ui.document-version-saved-import-later-changes-source-not"
        : view.compatibility?.reason === "consumer_missing"
          ? artifact.content_kind === "inline"
            ? "workbench.browser-ui.no-compatible-plugin-can-inspect-version-information-raw"
            : "workbench.browser-ui.no-compatible-plugin-can-inspect-version-information-content"
          : "workbench.browser-ui.pinned-version-later-changes-original-do-not-change";
  const reference = JSON.stringify({ artifact_id: artifact.artifact_id, version: artifact.version });
  const versionLabel = `v${artifact.version}${model.relationship ? ` · ${uiText.text(model.relationship === "input" ? "workbench.browser-ui.inputs" : "workbench.browser-ui.deliverable")}` : ""}`;
  const heading = embedded
    ? `<header><h3 translate="no"><a href="${p.escape(href)}">${p.escape(title)}</a></h3><span>${versionLabel}</span></header>`
    : `<header class="plugin-stage-detail-bar"><button class="plugin-stage-back" type="button" data-artifact-collapse aria-label="${uiText("workbench.browser-ui.back-artifact-list")}" title="${uiText("workbench.browser-ui.back-artifact-list")}">${languagePreview ? "" : icon("chevron-right")}</button><h1 translate="no">${p.escape(title)}</h1><span>${versionLabel}</span>${renderHelpButton({ topic: "workbench-artifacts", label: uiText.text("common.help.title"), size: "sm" })}</header>`;
  const detailNotice = embedded && !preview && view.compatibility?.reason === "consumer_missing"
    ? uiText.text("workbench.browser-ui.no-compatible-plugin-open-version-inspect-its-information")
    : (artifact.lifecycle_state !== "archived" ? model.presentation?.notice : undefined) ?? uiText.text(notice);
  return `<article class="artifact-detail${embedded ? " artifact-embed" : ""}" data-artifact-id="${p.escape(artifact.artifact_id)}" data-artifact-version="${artifact.version}">
    ${heading}
    ${embedded ? "" : `<div class="artifact-detail-content">`}<p class="artifact-notice">${p.escape(detailNotice)}</p>
    ${!languagePreview && artifact.unavailable_reason ? `<p translate="no">${p.escape(artifact.unavailable_reason)}</p>` : ""}
    ${!embedded && model.presentation ? `${model.presentation.source_href ? `<p><a class="mw-btn" href="${p.escape(model.presentation.source_href)}" data-workbench-item-plugin="${p.escape(model.presentation.plugin_id)}" data-workbench-item-id="${p.escape(model.presentation.item_id)}" data-workbench-item-title="${p.escape(title)}">${p.escape(model.presentation.source_label)}</a></p>` : ""}<section class="artifact-business-preview mw-prose" data-artifact-business-preview translate="no">${model.presentation.body_html}</section>` : ""}
    ${!embedded && model.continuers?.length ? continueActions(model.continuers, artifact, p) : ""}
    ${!embedded ? handoffActions(artifact, p, model.handoffExecutors, languagePreview) : ""}
    ${preview}
    ${!embedded && model.links ? linksSection(model.links, routePrefix, p, artifact, model.attachTarget !== false, languagePreview) : ""}
    ${!embedded && model.pluginInputs?.length ? renderArtifactPortInputs(model.pluginInputs, { artifact_id: artifact.artifact_id, version: artifact.version }, p) : ""}
    <dl class="artifact-facts">
      <div><dt>${uiText("workbench.browser-ui.result-type")}</dt><dd>${p.escape(model.typeTitle?.(artifact) ?? typeIdLabel(artifact.artifact_type_id))} · ${p.escape(artifact.artifact_type_id)} · Schema ${artifact.schema_version}</dd></div>
      <div><dt>${uiText("workbench.browser-ui.source-plugin")}</dt><dd>${p.escape(artifact.producer_plugin_id)}</dd></div>
      <div><dt>${uiText("workbench.browser-ui.scope")}</dt><dd>${uiText(artifact.scope === "personal" ? "workbench.browser-ui.personal" : "workbench.browser-ui.shared-team-project")}</dd></div>
      <div><dt>${uiText("workbench.browser-ui.published")}</dt><dd>${p.escape(p.formatDate(artifact.created_at))}</dd></div>
    </dl>
    ${embedded ? `<a href="${p.escape(href)}">${uiText("workbench.browser-ui.view-version")}</a>` : `
      <details class="artifact-raw mw-disclosure"><summary>${uiText("workbench.browser-ui.cite-version")}</summary><label class="artifact-reference-label">${uiText("workbench.browser-ui.exact-version-reference")}<input readonly value="${p.escape(reference)}" aria-label="${uiText("workbench.browser-ui.exact-version-reference")}"></label></details>
      ${artifact.content_kind === "inline" && artifact.availability === "available" ? `<details class="artifact-raw mw-disclosure"><summary>${uiText("workbench.browser-ui.view-raw-json-not-application-preview")}</summary>${rawJson(artifact.payload)}</details>` : artifact.content_ref ? `<section class="artifact-content-reference"${languagePreview ? "" : ` data-artifact-file-name="${p.escape(artifact.title)}" data-artifact-file-path="${p.escape(artifact.content_ref)}"`}><h2>${uiText("workbench.browser-ui.content-reference")}</h2><p>${uiText("workbench.browser-ui.locator-only-current-file-may-no-longer-match")}</p><input readonly aria-label="${uiText("workbench.browser-ui.content-reference")}" value="${languagePreview ? "" : p.escape(artifact.content_ref)}">${languagePreview ? "" : `<p class="artifact-document-actions"><span class="artifact-file-handlers" data-artifact-file-handlers hidden></span></p>`}</section>` : ""}
      <details class="artifact-raw mw-disclosure"><summary>${uiText("workbench.browser-ui.view-raw-metadata")}</summary>${rawJson(artifact.metadata)}</details>`}
    ${embedded ? "" : `</div>
      <div class="artifact-actions"><a class="artifact-export" href="${p.escape(routePrefix + "/api" + artifactVersionPath(artifact) + "/export")}" download>${uiText("workbench.browser-ui.export-version")}</a><span>${uiText("workbench.browser-ui.downloads-local-copy-only-nothing-published-shared")}</span></div>`}
  </article>`;
}

/** 「从这一版继续」: one button per plugin that declares it can continue from this type. */
function continueActions(continuers: NonNullable<ArtifactBrowserUiModel["continuers"]>, artifact: NonNullable<ArtifactBrowserView["selected"]>, p: ArtifactBrowserUiModel["primitives"]): string {
  const reference = p.escape(JSON.stringify({ artifact_id: artifact.artifact_id, version: artifact.version }));
  return `<p class="artifact-continue-actions">${continuers.map(item => `<button class="mw-btn" type="button" data-artifact-continue="${p.escape(item.plugin_id)}" data-artifact-reference="${reference}">${uiText("workbench.browser-ui.continue-in-plugin", { plugin: item.plugin_title })}</button>`).join("")}</p>`;
}

/**
 * 「交给助理 / 执行插件」 (artifact-positioning 五.1, PEQ-09): the version goes to a new work as material, with what the detail
 * shows of it. Work-executor plugins are discovered by protocol role rather than named by plugin ID.
 */
function handoffActions(artifact: NonNullable<ArtifactBrowserView["selected"]>, p: ArtifactBrowserUiModel["primitives"], executors: ArtifactBrowserUiModel["handoffExecutors"], languagePreview?: boolean): string {
  if (artifact.availability !== "available" || artifact.lifecycle_state === "archived") return "";
  const data = languagePreview ? "" : `data-artifact-subject="${p.escape(artifactSubjectId(artifact))}" data-artifact-title="${p.escape(artifact.title)}" data-artifact-version="${artifact.version}"`;
  const executorButtons = (executors ?? []).map(item =>
    `<button class="mw-btn" type="button" data-artifact-hand="${p.escape(item.id)}" data-artifact-executor="${p.escape(item.plugin_id)}">${uiText("workbench.browser-ui.hand-to-plugin", { plugin: item.title })}</button>`).join("");
  return `<p class="artifact-continue-actions" data-artifact-handoff ${data}><button class="mw-btn" type="button" data-artifact-hand="assistant">${uiText("workbench.browser-ui.hand-assistant")}</button>${executorButtons}</p>`;
}

const LINK_ROLES = { input: "workbench.browser-ui.inputs", output: "workbench.browser-ui.deliverable", proposed_input: "workbench.browser-ui.proposed-input", proposed_output: "workbench.browser-ui.proposed-deliverable" } as const;
/** Shared by the initial detail and a retry of one authorized source. */
export function referenceSources(sources: readonly ArtifactReferenceSource[], p: ArtifactBrowserUiModel["primitives"], languagePreview = false): string {
  const open = (target: { surface: string; id: string }, title: string) => languagePreview ? "" : `<a href="#" data-workbench-item-plugin="${p.escape(target.surface)}" data-workbench-item-id="${p.escape(target.id)}" data-workbench-item-title="${p.escape(title)}" translate="no">${p.escape(title)}</a>`;
  return sources.map(source => {
    let content: string;
    if (source.state === "failed") {
      const message = source.title ? uiText("workbench.browser-ui.reference-source-failed", { source: source.title }) : uiText("workbench.browser-ui.reference-links-failed");
      content = `<span role="status" data-artifact-source-error="${p.escape(source.title ?? "")}">${message}</span> <button type="button" class="mw-btn mw-btn--ghost" data-artifact-reference-retry data-artifact-work-word="retry">${uiText("common.control.retry")}</button>`;
    } else if (source.state === "objects") {
      if (!source.referrers.length) return "";
      const rows = source.referrers.map(row => `<li>${open(row.open, row.title)}<span>${p.escape(source.title)} · ${uiText("workbench.browser-ui.links-version")}</span></li>`).join("");
      content = `<h3 class="artifact-links-heading">${p.escape(source.title)}</h3><ul data-artifact-referrers>${rows}</ul>`;
    } else {
      const groups = source.plugins.map(group => `<h3 class="artifact-links-heading">${p.escape(group.plugin_title)}</h3><ul data-artifact-linked-plugin="${p.escape(group.plugin_id)}">${group.objects
        .map(link => `<li>${open(link.open, link.title)}<span>${uiText(LINK_ROLES[link.proposal ? (link.role === "input" ? "proposed_input" : "proposed_output") : link.role])}</span></li>`).join("")}</ul>`).join("");
      const other = source.other ? `<p class="artifact-links-other">${uiText("workbench.browser-ui.other-references")} · ${source.other}</p>` : "";
      content = groups + other;
      if (!content) return "";
    }
    return `<div data-artifact-reference-source="${p.escape(source.key)}">${content}</div>`;
  }).join("");
}

function linksSection(links: NonNullable<ArtifactBrowserUiModel["links"]>, routePrefix: string, p: ArtifactBrowserUiModel["primitives"], artifact: NonNullable<ArtifactBrowserView["selected"]>, attachTarget = true, languagePreview = false): string {
  // 「作为 Goal 的输入」 (A4b): only a version people can still use is offered.
  const usable = artifact.availability === "available" && artifact.lifecycle_state !== "archived";
  const reference = p.escape(JSON.stringify({ artifact_id: artifact.artifact_id, version: artifact.version }));
  const asInput = usable && attachTarget ? `<details class="artifact-attach-target" data-artifact-attach-target><summary>${uiText("workbench.browser-ui.use-as-input")}</summary><form data-artifact-attach-target-form data-artifact-reference="${reference}"><select class="mw-select" name="target" required aria-label="${uiText("workbench.browser-ui.choose-goal")}"><option value="">${uiText("workbench.browser-ui.loading-goals")}</option></select><button class="mw-btn" type="submit">${uiText("workbench.browser-ui.record-input")}</button><span data-artifact-attach-target-status role="status"></span></form></details>` : "";
  // Assistant works that started from this version, took it as material or produced it: the Assistant keeps these in its
  // own store, so the 成果 client reads them once the detail shows. A version is named by its subject or, from a tab, its path
  // (with the project's prefix when the tab came from a direct link).
  const subjects = p.escape(JSON.stringify([...new Set([artifactSubjectId(artifact), artifactVersionPath(artifact), routePrefix + artifactVersionPath(artifact)])]));
  const works = `<div class="artifact-links-works" data-artifact-works="${subjects}" hidden><h3>${uiText("workbench.browser-ui.assistant-work")}</h3><ul></ul></div><div data-artifact-works-status role="status"></div>`;
  return `<section class="artifact-links" data-artifact-links><h2 tabindex="-1">${uiText("workbench.browser-ui.referenced")}</h2>${referenceSources(links, p, languagePreview)}<p data-artifact-no-references hidden>${uiText("workbench.browser-ui.nothing-refers-version-yet")}</p>${works}${asInput}</section>`;
}

function renderArtifactFrameBlock(model: ArtifactBrowserUiModel): string {
  const { view, primitives: p } = model;
  const artifact = view.selected;
  if (!artifact) {
    return `<article class="frame-reading" data-frame-reading="artifact"><p>${uiText(view.requested ? "workbench.browser-ui.artifact-version-not-found" : view.versions.length ? "workbench.browser-ui.choose-result-version" : "workbench.browser-ui.no-project-results-yet")}</p></article>`;
  }
  return `<article class="frame-reading" data-frame-reading="artifact" data-artifact-id="${p.escape(artifact.artifact_id)}" data-artifact-version="${artifact.version}">
    <p class="frame-reading-meta">v${artifact.version} · ${p.escape(artifact.artifact_type_id)}</p>
    ${documentPreview(artifact, { ...model, presentation: undefined })}
    <div class="artifact-facts">
      <p>${p.escape(artifact.artifact_type_id)} · Schema ${artifact.schema_version} · ${p.escape(artifact.producer_plugin_id)} · ${p.escape(p.formatDate(artifact.created_at))}</p>
    </div>
  </article>`;
}

export const artifactBrowserUiContribution: UiContribution<ArtifactBrowserUiModel> = {
  descriptor: {
    contribution_id: ARTIFACT_BROWSER_UI_CONTRIBUTION_ID,
    kind: "primary-page", navigation_id: "artifacts",
    get label(): string {
      return platformNavigationLabel("artifacts");
    },
    slots: [],
    surfaces: [
      { surface_id: "directory", target_slot_id: "workbench.directory", format: "declarative-html" },
      { surface_id: "detail", target_slot_id: "workbench.main", format: "declarative-html" },
      { surface_id: "embed", target_slot_id: "workbench.main", format: "declarative-html" },
      { surface_id: "frame-block", target_slot_id: "workbench.main", format: "declarative-html" },
    ],
  },
  render({ surface, model }) {
    switch (surface) {
      case "directory": return directory(model);
      case "detail": return detail(model, false);
      case "embed": return detail(model, true);
      case "frame-block": return renderArtifactFrameBlock(model);
      default: throw new Error(`Unknown artifact UI surface: ${surface}`);
    }
  },
};
