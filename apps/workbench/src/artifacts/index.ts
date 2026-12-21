import type { OwnedTextRef, UiContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { t as uiText, icon, renderArtifactReference, renderArtifactSourceLink, renderHelpButton, say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { artifactSubjectId, isImportedDocumentVersion } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { artifactVersionPath, type ArtifactBrowserView, type SubjectArtifactEmbed } from "@molis-ai/molis-work-module-artifacts";
import { FILE_PREVIEW_STYLES } from "@molis-ai/molis-work-design-system";
import type { UiDeclaredMountHost } from "@molis-ai/molis-work-ui-host";
import { platformNavigationLabel } from "../platform-surfaces.js";

export { artifactVersionPath };
export type { ArtifactBrowserView, SubjectArtifactEmbed };

/**
 * A plugin input port that takes this version's type (artifact-positioning, 2026-10-04), and what it reads now: this very
 * version, another fixed version, another plugin's output (`source_title`), or nothing.
 */
export interface ArtifactPluginInput {
  plugin_id: string;
  plugin_title: string;
  port: string;
  source: "this" | "another-version" | "plugin" | "none";
  source_title: string | null;
}

const ARTIFACT_REFERENCE_UI_CONTRIBUTION_ID = "io.molis.work.native.artifacts.reference.v1";
export const ARTIFACT_BROWSER_UI_CONTRIBUTION_ID = "io.molis.work.native.artifacts.browser.v1";

interface ArtifactReferenceUiModel {
  readonly value: string;
  readonly label: string;
}

export const artifactReferenceUiContribution: UiContribution<ArtifactReferenceUiModel> = {
  descriptor: {
    contribution_id: ARTIFACT_REFERENCE_UI_CONTRIBUTION_ID,
    kind: "embedded",
    label: "Artifact reference",
    surfaces: [{ surface_id: "reference", target_slot_id: "workbench.main", format: "declarative-html" }],
    slots: [],
  },
  render({ model: { value, label } }): string {
    return renderArtifactReference(value, label);
  },
};

const PORT_INPUT_STATE = {
  this: "workbench.port-input-ui.reading-version",
  "another-version": "workbench.port-input-ui.reading-another-fixed-version",
  none: "workbench.port-input-ui.no-source-yet",
} as const;

/**
 * 「交给插件作为输入」 in a 成果 version's detail (artifact-positioning, 2026-10-04): each enabled plugin input port that takes
 * this version's type, what it reads now, and one button — give it this version, or put back its former source.
 */
export function renderArtifactPortInputs(
  inputs: ReadonlyArray<ArtifactPluginInput>,
  reference: { version_uuid: string },
  p: { escape(value: string): string; text(value: string): string },
): string {
  const rows = inputs.map((input) => {
    const state = input.source === "plugin" ? uiText("workbench.port-input-ui.following-source", { source: input.source_title ?? "" }) : uiText.text(PORT_INPUT_STATE[input.source]);
    const action = input.source === "this" ? "restore" : "use";
    return `<li data-artifact-port data-plugin-id="${p.escape(input.plugin_id)}" data-port="${p.escape(input.port)}"><strong>${p.escape(input.plugin_title)}</strong><span>${p.escape(input.port)}</span><small>${state}</small><button class="mw-btn mw-btn--sm${action === "restore" ? " mw-btn--ghost" : ""}" type="button" data-artifact-port-input="${action}">${uiText(action === "restore" ? "workbench.port-input-ui.back-former-source" : "workbench.port-input-ui.use-version")}</button></li>`;
  }).join("");
  return `<section class="artifact-port-inputs" data-artifact-port-inputs data-artifact-reference="${p.escape(JSON.stringify(reference))}"><h2>${uiText("workbench.port-input-ui.give-plugin-input")}</h2><ul>${rows}</ul><p class="artifact-port-inputs-status" data-artifact-port-inputs-status role="status"></p></section>`;
}

const versionName = (version: number) => uiText.text("common.artifact.version-number", { version });
const typeName = (version: ArtifactBrowserView["versions"][number], title: ArtifactBrowserUiModel["typeTitle"]) =>
  title?.(version) ?? uiText.text(isImportedDocumentVersion(version) ? "workbench.browser-ui.imported-file-type" : "workbench.browser-ui.other-type");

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
  readonly handoffExecutors?: ReadonlyArray<{ plugin_id: string; title: string }>;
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
  if (!view.versions.length) return `${helpBar}<div class="mw-empty" data-artifact-list-empty><span class="mw-empty__mark">${glyph("package")}</span><strong>${uiText("workbench.browser-ui.no-artifacts-yet")}</strong><p>${uiText("workbench.browser-ui.versions-keep-fixed-versions-from-plugins")}</p></div>`;
  const groups = new Map<string, Array<(typeof view.versions)[number]>>();
  for (const artifact of view.versions) {
    const list = groups.get(artifact.artifact_type_id);
    if (list) list.push(artifact);
    else groups.set(artifact.artifact_type_id, [artifact]);
  }
  const folds = [...groups.entries()].map(([typeId, versions]) => {
    const rows = versions.map((artifact) => {
      const selected = view.selected?.version_uuid === artifact.version_uuid;
      const title = artifact.title;
      const archived = artifact.lifecycle_state === "archived";
      const status = archived ? uiText("workbench.browser-ui.archived")
        : artifact.availability === "unavailable" ? uiText("workbench.browser-ui.content-unavailable") : "";
      const version = p.escape(versionName(artifact.version));
      const link = languagePreview ? "" : ` href="${p.escape(routePrefix + artifactVersionPath(artifact))}" draggable="true" data-frame-asset="artifact" data-frame-asset-id="${p.escape(artifact.version_uuid)}" data-frame-asset-title="${p.escape(title)}" data-frame-asset-caption="${version}"`;
      return `<article class="mw-stage-item"${archived ? " data-dimmed" : ""}>
        <a class="mw-stage-entry directory-list-row${selected ? " is-selected" : ""}"${link}>
          ${languagePreview ? "" : `<span class="mw-stage-leading" translate="no"><strong>${p.escape(title)}</strong></span>`}
          <span class="mw-entry-source">${version}</span>
          ${status ? `<span class="mw-status mw-status--${archived ? "quiet" : "blocked"} mw-status--plain mw-entry-status" data-mw-state="${archived ? "archived" : "unavailable"}">${status}</span>` : ""}
        </a>
      </article>`;
    }).join("");
    const titles = new Set(versions.map(version => typeName(version, typeTitle)));
    const title = titles.size === 1 ? titles.values().next().value : undefined;
    return `<details class="mw-collection-fold" data-artifact-type-fold="${p.escape(typeId)}" open>
      <summary>
        <span class="mw-collection-caret" aria-hidden="true">${glyph("chevron-down")}</span>
        <strong>${p.escape(title ?? uiText.text("workbench.browser-ui.other-type"))}</strong>
        <small>${versions.length}</small>
      </summary>
      <div class="artifact-stage-group-body" role="list">${rows}</div>
    </details>`;
  }).join("");
  return `${helpBar}<nav aria-label="${uiText("workbench.browser-ui.artifact-versions")}" class="mw-dir__list artifact-version-list">${folds}</nav>`;
}

function documentPreview(artifact: NonNullable<ArtifactBrowserView["selected"]>, model: ArtifactBrowserUiModel): string {
  const { primitives: p, routePrefix, languagePreview } = model;
  // The payload is the version's body: inline, or read from the 成果库's store for the one version shown (batch 111-3b).
  if (!isImportedDocumentVersion(artifact) || artifact.availability !== "available") return "";
  const payload = artifact.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || typeof payload.content !== "string") return "";
  // Every imported version can be taken back as a file; a raster image also shows here (A3, full previews in A4).
  const file = `${routePrefix}/api${artifactVersionPath(artifact)}/file`;
  const original = payload.original_file && typeof payload.original_file === "object" && !Array.isArray(payload.original_file) ? payload.original_file : null;
  const originalName = typeof original?.filename === "string" && original.filename.trim() ? original.filename.trim() : artifact.title;
  const mime = typeof original?.mime === "string" ? original.mime : "";
  const image = !languagePreview && /^image\/(?:png|jpeg|gif|webp|avif)$/u.test(mime) ? `<button type="button" class="file-preview-picture" data-mw-picture><img class="file-preview-image" src="${p.escape(file)}" alt="${p.escape(artifact.title)}"></button>` : "";
  const fileHandlerAttrs = languagePreview ? "" : ` data-artifact-file-name="${p.escape(originalName)}"${mime ? ` data-artifact-file-mime="${p.escape(mime)}"` : ""} data-artifact-file-url="${p.escape(file)}"`;
  const fileHandlersSlot = languagePreview ? "" : `<span class="artifact-file-handlers" data-artifact-file-handlers hidden></span>`;
  const actions = `<p class="artifact-document-actions"><a class="mw-btn mw-btn--secondary" href="${p.escape(file)}" download data-artifact-download>${uiText(original ? "common.artifact.download-original-file" : "common.artifact.download-text")}</a>${fileHandlersSlot}</p>`;
  const warnings = model.importedDocumentWarnings?.(artifact) ?? [];
  const warningRows = warnings.filter(warning => !languagePreview || "key" in warning)
    .map(warning => `<li${"literal" in warning ? ' translate="no"' : ""}>${say(warning)}</li>`).join("");
  return `<section class="artifact-document-preview" aria-label="${uiText("common.artifact.document-body")}"${fileHandlerAttrs}>
    ${typeof payload.source_url === "string" ? renderArtifactSourceLink(payload.source_url) : ""}
    ${warnings.length ? `<aside class="artifact-document-warnings"><h2>${uiText("common.artifact.import-notes")}</h2>${warningRows ? `<ul>${warningRows}</ul>` : ""}</aside>` : ""}
    ${actions}${model.presentation ? "" : `${image}${payload.content ? `<h2>${uiText("common.artifact.document-body")}</h2>${languagePreview ? "" : `<div class="artifact-document-body" translate="no">${p.escape(payload.content)}</div>`}` : ""}`}
  </section>`;
}

function detail(model: ArtifactBrowserUiModel, embedded: boolean): string {
  const { view, routePrefix, primitives: p, languagePreview } = model;
  const artifact = view.selected;
  if (embedded && !artifact && view.requested) return `<article class="artifact-embed artifact-missing" role="status">
    <h3><a href="${p.escape(routePrefix + artifactVersionPath(view.requested))}">${uiText("common.artifact.artifact-version-not-found")}</a></h3>
    <p>${uiText("common.artifact.linked-version-unavailable-missing-its-reference-retained-latest")}</p></article>`;
  if (!artifact) return `<section class="artifact-empty"${view.requested ? ' role="status"' : ""}>
    <h1>${uiText(view.requested ? "common.artifact.artifact-version-not-found" : view.versions.length ? "workbench.browser-ui.choose-result-version" : "workbench.browser-ui.no-project-results-yet")}</h1>
    ${view.requested ? `<p>${uiText("workbench.browser-ui.may-belong-another-project-version-has-not-been")}</p><a href="${p.escape(routePrefix + "/artifacts")}">${uiText("workbench.browser-ui.back-artifact-list")}</a>` : ""}</section>`;
  const href = routePrefix + artifactVersionPath(artifact);
  const title = languagePreview ? "" : artifact.title;
  const rawJson = (value: unknown) => languagePreview ? "" : `<pre translate="no">${p.escape(JSON.stringify(value, null, 2))}</pre>`;
  // The view holds the body when it was read for this version (the 成果库 keeps it in its store). A reference's `content_ref` names an asset by
  // its UUID, never a file to show or open.
  const bodyHeld = artifact.payload !== null;
  const preview = documentPreview(artifact, model);
  const notice = () => uiText.text(model.presentation && artifact.lifecycle_state !== "archived" ? "workbench.browser-ui.pinned-version-later-changes-original-do-not-change" : view.compatibility?.reason === "artifact_unavailable"
    ? "workbench.browser-ui.version-s-content-unavailable-its-reference-source-information"
    : view.compatibility?.reason === "artifact_archived"
      ? "workbench.browser-ui.version-archived-its-history-retained-but-not-offered"
      : preview
        ? "workbench.browser-ui.document-version-saved-import-later-changes-source-not"
        : view.compatibility?.reason === "consumer_missing"
          ? bodyHeld
            ? "workbench.browser-ui.no-compatible-plugin-can-inspect-version-information-raw"
            : "workbench.browser-ui.no-compatible-plugin-can-inspect-version-information-content"
          : "workbench.browser-ui.pinned-version-later-changes-original-do-not-change");
  const reference = JSON.stringify({ version_uuid: artifact.version_uuid });
  const versionLabel = `${p.escape(versionName(artifact.version))}${model.relationship ? ` · ${uiText.text(model.relationship === "input" ? "workbench.browser-ui.inputs" : "common.artifact.deliverable")}` : ""}`;
  const heading = embedded
    ? `<header><h3 translate="no"><a href="${p.escape(href)}">${p.escape(title)}</a></h3><span>${versionLabel}</span></header>`
    : `<header class="plugin-stage-detail-bar"><button class="plugin-stage-back" type="button" data-artifact-collapse aria-label="${uiText("workbench.browser-ui.back-artifact-list")}" title="${uiText("workbench.browser-ui.back-artifact-list")}">${languagePreview ? "" : icon("chevron-right")}</button><h1 translate="no">${p.escape(title)}</h1><span>${versionLabel}</span>${renderHelpButton({ topic: "workbench-artifacts", label: uiText.text("common.help.title"), size: "sm" })}</header>`;
  const detailNotice = embedded && !preview && view.compatibility?.reason === "consumer_missing"
    ? uiText.text("workbench.browser-ui.no-compatible-plugin-open-version-inspect-its-information")
    : (artifact.lifecycle_state !== "archived" ? model.presentation?.notice : undefined) ?? notice();
  return `<article class="artifact-detail${embedded ? " artifact-embed" : ""}" data-artifact-id="${p.escape(artifact.artifact_id)}" data-artifact-version="${artifact.version}">
    ${heading}
    ${embedded ? "" : `<div class="artifact-detail-content">`}<p class="artifact-notice">${p.escape(detailNotice)}</p>
    ${!languagePreview && artifact.unavailable_reason ? `<p translate="no">${p.escape(artifact.unavailable_reason)}</p>` : ""}
    ${!embedded && model.presentation ? `${model.presentation.source_href ? `<p><a class="mw-btn" href="${p.escape(model.presentation.source_href)}" data-workbench-item-plugin="${p.escape(model.presentation.plugin_id)}" data-workbench-item-id="${p.escape(model.presentation.item_id)}" data-workbench-item-title="${p.escape(title)}">${p.escape(model.presentation.source_label)}</a></p>` : ""}<section class="artifact-business-preview mw-prose" data-artifact-business-preview translate="no">${model.presentation.body_html}</section>` : ""}
    ${!embedded && model.continuers?.length ? continueActions(model.continuers, artifact, p) : ""}
    ${!embedded ? handoffActions(artifact, p, model.handoffExecutors, languagePreview) : ""}
    ${preview}
    ${!embedded && model.links ? linksSection(model.links, routePrefix, p, artifact, model.attachTarget !== false, languagePreview) : ""}
    ${!embedded && model.pluginInputs?.length ? renderArtifactPortInputs(model.pluginInputs, { version_uuid: artifact.version_uuid }, p) : ""}
    <dl class="artifact-facts">
      <div><dt>${uiText("common.artifact.result-type")}</dt><dd>${p.escape(typeName(artifact, model.typeTitle))}</dd></div>
      <div><dt>${uiText("common.artifact.scope")}</dt><dd>${uiText(artifact.scope === "personal" ? "common.artifact.personal" : "common.artifact.shared-team-project")}</dd></div>
      <div><dt>${uiText("common.artifact.published")}</dt><dd>${p.escape(p.formatDate(artifact.created_at))}</dd></div>
    </dl>
    ${embedded ? `<a href="${p.escape(href)}">${uiText("common.artifact.view-version")}</a>` : `
      <details class="artifact-raw mw-disclosure"><summary>${uiText("workbench.browser-ui.cite-version")}</summary><label class="artifact-reference-label">${uiText("workbench.browser-ui.exact-version-reference")}<input readonly value="${p.escape(reference)}" aria-label="${uiText("workbench.browser-ui.exact-version-reference")}"></label><button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-copy-value="${p.escape(reference)}">${uiText("common.control.copy")}</button></details>
      ${bodyHeld && artifact.availability === "available" ? `<details class="artifact-raw mw-disclosure"><summary>${uiText("workbench.browser-ui.view-raw-json-not-application-preview")}</summary>${rawJson(artifact.payload)}</details>` : ""}
      <details class="artifact-raw mw-disclosure"><summary>${uiText("workbench.browser-ui.view-raw-metadata")}</summary>${rawJson(artifact.metadata)}</details>`}
    ${embedded ? "" : `</div>
      <div class="artifact-actions"><a class="mw-btn mw-btn--secondary" href="${p.escape(routePrefix + "/api" + artifactVersionPath(artifact) + "/export")}" download data-artifact-download>${uiText("workbench.browser-ui.export-version")}</a><span>${uiText("workbench.browser-ui.downloads-local-copy-only-nothing-published-shared")}</span></div>`}
  </article>`;
}

/** 「从这一版继续」: one button per plugin that declares it can continue from this type. */
function continueActions(continuers: NonNullable<ArtifactBrowserUiModel["continuers"]>, artifact: NonNullable<ArtifactBrowserView["selected"]>, p: ArtifactBrowserUiModel["primitives"]): string {
  const reference = p.escape(JSON.stringify({ version_uuid: artifact.version_uuid }));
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
    `<button class="mw-btn" type="button" data-artifact-hand="${p.escape(item.plugin_id)}" data-artifact-executor="${p.escape(item.plugin_id)}">${uiText("workbench.browser-ui.hand-to-plugin", { plugin: item.title })}</button>`).join("");
  return `<p class="artifact-continue-actions" data-artifact-handoff ${data}><button class="mw-btn" type="button" data-artifact-hand="assistant">${uiText("workbench.browser-ui.hand-assistant")}</button>${executorButtons}</p>`;
}

const LINK_ROLES = { input: "workbench.browser-ui.inputs", output: "common.artifact.deliverable", proposed_input: "workbench.browser-ui.proposed-input", proposed_output: "workbench.browser-ui.proposed-deliverable" } as const;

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
  const reference = p.escape(JSON.stringify({ version_uuid: artifact.version_uuid }));
  const asInput = usable && attachTarget ? `<details class="artifact-attach-target" data-artifact-attach-target><summary>${uiText("workbench.browser-ui.use-as-input")}</summary><form data-artifact-attach-target-form data-artifact-reference="${reference}"><select class="mw-select" name="target" required aria-label="${uiText("workbench.browser-ui.choose-target")}"><option value="">${uiText("workbench.browser-ui.loading-targets")}</option></select><button class="mw-btn" type="submit">${uiText("workbench.browser-ui.record-input")}</button><span data-artifact-attach-target-status role="status"></span></form></details>` : "";
  const subjects = p.escape(JSON.stringify([...new Set([artifactSubjectId(artifact), artifactVersionPath(artifact), routePrefix + artifactVersionPath(artifact)])]));
  const works = `<div class="artifact-links-works" data-artifact-works="${subjects}" hidden><h3>${uiText("workbench.browser-ui.assistant-work")}</h3><ul></ul></div><div data-artifact-works-status role="status"></div>`;
  return `<section class="artifact-links" data-artifact-links><h2 tabindex="-1">${uiText("workbench.browser-ui.referenced")}</h2>${referenceSources(links, p, languagePreview)}<p data-artifact-no-references hidden>${uiText("workbench.browser-ui.nothing-refers-version-yet")}</p>${works}${asInput}</section>`;
}

function renderArtifactFrameBlock(model: ArtifactBrowserUiModel): string {
  const { view, primitives: p } = model;
  const artifact = view.selected;
  if (!artifact) {
    return `<article class="frame-reading" data-frame-reading="artifact"><p>${uiText(view.requested ? "common.artifact.artifact-version-not-found" : view.versions.length ? "workbench.browser-ui.choose-result-version" : "workbench.browser-ui.no-project-results-yet")}</p></article>`;
  }
  return `<article class="frame-reading" data-frame-reading="artifact" data-artifact-id="${p.escape(artifact.artifact_id)}" data-artifact-version="${artifact.version}">
    <p class="frame-reading-meta">${p.escape(versionName(artifact.version))} · ${p.escape(typeName(artifact, model.typeTitle))}</p>
    ${documentPreview(artifact, { ...model, presentation: undefined })}
    <div class="artifact-facts">
      <p>${p.escape(p.formatDate(artifact.created_at))}</p>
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
      { surface_id: "directory", target_slot_id: "workbench.main", format: "declarative-html" },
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

export const ARTIFACT_EMBED_STYLES = `
  .project-reference-dialog { width:min(760px, calc(100vw - 32px)); }
  .project-reference-body { margin:0; max-height:min(60dvh, 560px); overflow:auto; overscroll-behavior:contain; white-space:pre-wrap; overflow-wrap:anywhere;
    padding:12px; border-radius:8px; background:var(--surface-soft); font:12px/1.6 var(--font-mono); }
  .artifact-embed { padding:24px 0; overflow-wrap:anywhere; }
  .artifact-embed + .artifact-embed { border-top:1px solid var(--line); }
  .artifact-embed header { display:flex; flex-wrap:wrap; align-items:baseline; gap:8px 16px; }
  .artifact-embed h3 { margin:0; font-size:15px; line-height:1.4; }
  .artifact-embed header > span, .artifact-embed dt, .artifact-embed .artifact-notice { color:var(--muted); }
  .artifact-embed a { color:var(--accent); text-underline-offset:3px; }
  .artifact-embed a:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  .artifact-embed p { margin:12px 0; }
  .artifact-embed .artifact-facts { display:grid; gap:8px; margin:16px 0; }
  .artifact-embed .artifact-facts div { display:grid; grid-template-columns:84px minmax(0,1fr); gap:12px; }
  .artifact-embed dd { margin:0; }
  @container plugin-stage (max-width:760px) { .artifact-embed > a { display:inline-flex; align-items:center; min-height:44px; } }
`;

export const ARTIFACT_WORKBENCH_STYLES = `${FILE_PREVIEW_STYLES}
  .artifact-dir-head { display:flex; justify-content:flex-end; margin-bottom:8px; }
  .artifact-version-list { display:flex; flex-direction:column; gap:4px; }
  /* 「被谁引用」, 「从这一版继续」 and 「作为 Goal 的输入」 (artifact-positioning A4b). */
  .artifact-links ul { margin:8px 0; padding-left:20px; }
  .artifact-links li span { margin-left:8px; color:var(--muted); font-size:12px; }
  .artifact-links-other { color:var(--muted); font-size:12px; }
  .artifact-port-inputs ul { margin:8px 0; padding:0; list-style:none; display:grid; gap:6px; }
  .artifact-port-inputs li { display:flex; flex-wrap:wrap; align-items:center; gap:4px 8px; }
  .artifact-port-inputs li span, .artifact-port-inputs li small { color:var(--muted); font-size:12px; }
  .artifact-port-inputs li button { margin-left:auto; }
  .artifact-port-inputs-status:empty { display:none; }
  .artifact-links-heading, .artifact-links-works h3 { margin:12px 0 0; font-size:12px; font-weight:600; color:var(--muted); }
  .artifact-link-work { padding:0; border:0; background:none; color:var(--accent); font:inherit; cursor:pointer; text-decoration:underline; text-underline-offset:2px; }
  .artifact-continue-actions, .artifact-attach-target form { display:flex; flex-wrap:wrap; gap:8px; align-items:center; margin:8px 0; }
  .artifact-attach-target form select { flex:1 1 200px; min-width:0; }
  .artifact-version-list .mw-dir-row,
  .artifact-version-list .mw-stage-entry { width:100%; }
  .artifact-detail, .artifact-empty { max-width:72ch; overflow-wrap:anywhere; }
  .artifact-detail header:not(.plugin-stage-detail-bar) { display:flex; gap:16px; align-items:baseline; margin:24px 0; }
  .artifact-detail h1 { font-size:24px; margin:0; line-height:1.25; }
  .artifact-detail h2 { font-size:15px; margin:24px 0 8px; }
  .artifact-document-preview { margin:24px 0 32px; min-width:0; }
  .artifact-document-preview h2 { font-size:15px; margin:24px 0 12px; }
  .artifact-document-actions { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
  .artifact-file-handlers { display:inline-flex; flex-wrap:wrap; gap:8px; }
  .artifact-file-handlers[hidden] { display:none; }
  .artifact-document-body { white-space:pre-wrap; overflow-wrap:anywhere; font:inherit; line-height:1.75; }
  .artifact-document-source a { color:var(--accent); text-underline-offset:3px; }
  .artifact-document-warnings { padding:12px 16px; border:1px solid var(--line); border-radius:7px; color:var(--muted); }
  .artifact-document-warnings h2 { margin:0 0 8px; }
  .artifact-document-warnings ul { margin:0; padding-left:24px; }
  .artifact-notice { color:var(--muted); margin:0 0 24px; }
  .artifact-facts { display:grid; gap:12px; margin:24px 0; }
  .artifact-facts div { display:grid; grid-template-columns:100px minmax(0,1fr); gap:12px; }
  .artifact-facts dt { color:var(--muted); }
  .artifact-facts dd { margin:0; }
  .artifact-actions { display:flex; flex-wrap:wrap; gap:12px; align-items:center; margin:32px 0; }
  .artifact-actions span { color:var(--muted); }
  .artifact-reference-label { display:grid; grid-template-columns:minmax(0,1fr); gap:8px; margin-block:8px; }
  .artifact-business-preview { max-width:80ch; min-width:0; overflow-wrap:anywhere; }
  .artifact-business-preview pre { overflow:auto; max-width:100%; }
  .artifact-business-preview table { display:block; overflow:auto; max-width:100%; }
  .artifact-raw { margin-top:24px; }
  .artifact-raw summary { cursor:pointer; padding:8px 0; }
  .artifact-raw pre { max-height:min(45dvh,400px); overflow:auto; overscroll-behavior:contain; padding:16px; background:var(--rail); border-radius:8px; white-space:pre-wrap; overflow-wrap:anywhere; font-size:12px; }
  @container plugin-stage (max-width:760px) {
    .artifact-detail-content > p > .mw-btn { min-height:44px; }
    .artifact-actions .mw-btn, .artifact-document-actions .mw-btn { min-height:44px; }
    .artifact-facts div { grid-template-columns:84px minmax(0,1fr); }
  }
`;

export function createArtifactWorkbenchRenderer(host: UiDeclaredMountHost) {
  const mount = (surface: "directory" | "detail" | "embed" | "frame-block", model: ArtifactBrowserUiModel) => host.mountDeclared({
    contribution_id: ARTIFACT_BROWSER_UI_CONTRIBUTION_ID, surface, model,
  }).html;
  return {
    referenceSources,
    fragments: (model: ArtifactBrowserUiModel, surface: "detail" | "frame-block" = "detail", language?: string): string =>
      `<div data-artifact-directory>${mount("directory", model)}</div><div data-artifact-detail${language ? ` data-artifact-fragment-language="${model.primitives.escape(language)}"` : ""}>${surface === "frame-block" ? mount("frame-block", model) : mount("detail", model)}</div>`,
    embed: (model: ArtifactBrowserUiModel): string => mount("embed", model),
    subjectContext: (items: readonly SubjectArtifactEmbed[], model: Omit<ArtifactBrowserUiModel, "view" | "relationship">): string =>
      items.map((item) => mount("embed", { ...model, view: item.view, relationship: item.relationship })).join(""),
  };
}
