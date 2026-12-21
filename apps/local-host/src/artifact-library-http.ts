import { escapeHtml, format, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { logPreviewFailure, inLanguagePreview } from "@molis-ai/molis-work-host-base";
import { ActionError, pinProvider, isArtifactReferrersAction, platformErrorKind, objectLinkAt, type ActionReference, type BoundActionClient, type HostOfferedOriginalFile } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlobHandle } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import {
  ARTIFACTS_PLUGIN_ID, ARTIFACTS_PROVIDER_ID, artifactsErrors, documentErrors, matchArtifactBrowserRoute, artifactsActions as artifactsContract, artifactVersionPath, importedFileOf,
  type ArtifactFileImport, type ArtifactImportResult, type KeptOriginal, type SubjectArtifactEmbed,
} from "@molis-ai/molis-work-module-artifacts";
import { artifactWorkbench } from "@molis-ai/molis-work-app-workbench";
import { artifactProducerSources, artifactContinuers, continuerReadsFile, type ArtifactTypeDeclaration } from "./artifact-type-registry.js";
import { renderFilePreviewHtml } from "@molis-ai/molis-work-design-system";
import { IMPORTED_DOCUMENT_READ_TYPES, IMPORTED_DOCUMENT_TYPE, importedDocumentFile, isImportedDocumentVersion, type ArtifactReference, type ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { ActionProgressEvent, ArtifactCompareResult, ArtifactContinueResult, ArtifactReferrersResult, FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalWebActionClient } from "./local-web-actions.js";
import { currentLocale } from "./web-locale.js";
import { importedDocumentWarnings, type ReadArtifactDisplay } from "./artifact-display-words.js";
import { stageArtifact } from "./stage-artifacts.js";
import type { UiFrameBlock } from "@molis-ai/molis-work-contracts/platform/ui";
import { LOCAL_PAGE_CSP, requestHeader, sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";
import { documentImports, readArtifactImportBody } from "./artifact-document-import.js";
import { responseAbortSignal } from "./web-entry-actions.js";
import { answerPluginRouteStream } from "./plugin-route-stream.js";
import { artifactHandoffExecutors } from "./assistant/assistant-executor.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { PLACEMENT_PROVIDER_ID, placementActions as placementContract } from "@molis-ai/molis-work-contracts/services/placement";

// The library's own calls name their owners (batch 113 W1-f): a same-named plugin action neither takes them nor makes them ambiguous.
const artifactsActions = pinProvider(artifactsContract, ARTIFACTS_PROVIDER_ID);
const placementActions = pinProvider(placementContract, PLACEMENT_PROVIDER_ID);

export interface ArtifactHttpContext {
  readonly projectId: string;
  readonly routePrefix: string;
  readonly projectTitle: string;
  readonly actions: LocalWebActionClient;
  readonly homeDirectory: string;
  /** The person's 成果库 actions for one import that comes with a file the Host received (`ActionCallContext.original_file`). */
  readonly offeredActions: (file: HostOfferedOriginalFile) => BoundActionClient;
  /**
   * An imported version's original over the inline size, which the 成果库 keeps as its own asset (batch 111-3b), opened for the person through the
   * one asset reader (C-11, `openLibraryOriginal`); the version is one the person's `browser` read just answered.
   */
  readonly openOriginal: (version: ArtifactVersionRecord, original: Pick<KeptOriginal, "mime" | "sha256" | "size_bytes">, signal: AbortSignal) => Promise<BlobHandle>;
  /** A type owner's actions, bound with the permissions its preview declares (A4). */
  readonly ownerActions?: (permissions: readonly string[]) => BoundActionClient;
  /** The person's placement reading (`placement:read` only): where a pinned object that is no longer here was moved to. */
  readonly placementReader?: BoundActionClient;
  /** Optional override for whether an input-target plugin is available; when omitted, discovered from active `placement_relation` actions. */
  readonly inputTargetAvailable?: () => Promise<boolean>;
  readonly typeFor: (version: ArtifactVersionRecord) => ArtifactTypeDeclaration | undefined;
  readonly readArtifactDisplay: ReadArtifactDisplay;
  readonly controlToken: string;
  readonly pageCsp: string;
}


/** The platform's own pages and answers use the Workbench's current dictionary. */
const primitives = { escape: escapeHtml, text: (value: string) => escapeHtml(uiText.text(value)), formatDate: (value: string) => format.date(value, "datetime-with-seconds") };

function continuersFor(version: ArtifactVersionRecord | null, projectId: string, home: string) {
  if (!version || version.availability !== "available" || version.lifecycle_state === "archived") return [];
  const sources = artifactProducerSources(projectId, home);
  if (version.artifact_type_id !== IMPORTED_DOCUMENT_TYPE) return artifactContinuers(version, sources);
  const file = importedDocumentFile(version);
  return file ? artifactContinuers(version, sources).filter(item => continuerReadsFile(item, file)) : [];
}

function assertSupportedImportVersion(version: ArtifactVersionRecord | null): void {
  if (version?.artifact_type_id === IMPORTED_DOCUMENT_TYPE && !isImportedDocumentVersion(version)) {
    throw documentErrors.unsupported_version("Unsupported import version", { key: "workbench.browser-ui.import-version-unsupported" });
  }
}

/**
 * Whether the placement service last saw this object somewhere other than this project; null when it cannot say now (its read failed), so
 * the page says nothing rather than calling a moved object deleted.
 */
async function movedElsewhere(context: ArtifactHttpContext, subject: { kind: string; id: string }, typeId: string): Promise<boolean | null> {
  if (!context.placementReader) return false;
  try {
    const found = await context.placementReader.invoke(placementActions.locate,
      { object: { kind: subject.kind, id: subject.id, project_id: context.projectId } });
    return found.moved && found.object.project_id !== context.projectId;
  } catch (error) {
    logPreviewFailure(error, typeId);
    return null;
  }
}

/**
 * The owner's preview of a 成果 version (specs/artifact-positioning A4): the type's declared preview action turns the
 * version into a file, rendered read-only, with a way back to the pinned work object in its owner.
 */
async function ownerPreview(artifact: ArtifactVersionRecord | null, declaration: ArtifactTypeDeclaration | undefined,
  pluginTitle: string | undefined, context: ArtifactHttpContext, languagePreview: boolean) {
  // Only the type's declared owner previews it, and only versions that owner produced.
  if (!artifact || artifact.availability !== "available" || !declaration?.preview || !context.ownerActions
    || artifact.producer_plugin_id !== declaration.plugin_id) return undefined;
  let content: FileContent;
  try { content = await context.ownerActions(declaration.preview.action.permissions).invoke({ ...declaration.preview, provider_id: declaration.provider_id }, { artifact }) as FileContent; }
  catch (error) { logPreviewFailure(error, artifact.artifact_type_id); return undefined; }
  const pinned = artifact.origin.kind === "pinned" ? artifact.origin.subject : null;
  // 「原文已改」 (A4b): the owner compares the version with its work object as it is now.
  let compared: ArtifactCompareResult["state"] | null = null;
  if (pinned && declaration.compare) {
    try { compared = (await context.ownerActions(declaration.compare.action.permissions).invoke({ ...declaration.compare, provider_id: declaration.provider_id }, { artifact }) as ArtifactCompareResult).state; }
    catch { compared = null; }
    // An object kept in its partition's own library is not there any more once it moved, so its owner cannot tell a move from a deletion;
    // the placement service, which carried it, can.
    if (compared === "missing") {
      const moved = await movedElsewhere(context, pinned, artifact.artifact_type_id);
      compared = moved === null ? null : moved ? "moved" : "missing";
    }
  }
  const version = { version: artifact.version };
  const notice = artifact.origin.kind === "imported" ? uiText.text("workbench.browser-ui.imported-version-notice")
    : compared === "changed" ? uiText.text("workbench.browser-ui.original-changed-notice", version)
      : compared === "moved" ? uiText.text("workbench.browser-ui.original-moved-notice", version)
        : compared === "missing" ? uiText.text("workbench.browser-ui.original-deleted-notice", version) : undefined;
  // A moved object is not in this project to open; only an object that is here gets the way back.
  return { body_html: languagePreview ? "" : renderFilePreviewHtml(content, { escape: escapeHtml, text: uiText.text }), ...(notice ? { notice } : {}),
    source_href: pinned && compared !== "missing" && compared !== "moved" ? objectLinkAt(context.routePrefix, { surface: declaration.surface, id: pinned.id, title: artifact.title }) : "",
    source_label: pinned ? uiText.text("workbench.browser-ui.open-original-in-plugin", { plugin: pluginTitle ?? artifact.producer_plugin_id }) : "",
    plugin_id: declaration.surface, item_id: pinned?.id ?? "" };
}

type ReferenceSource = Parameters<typeof artifactWorkbench.referenceSources>[0][number];

async function readReferenceSources(actions: LocalWebActionClient, reference: ArtifactReference, only?: string): Promise<ReferenceSource[]> {
  const failed = async (error: unknown, key: string, action?: ActionReference, title?: string): Promise<ReferenceSource[]> => {
    if (error instanceof ActionError) {
      if ((error.kind ?? platformErrorKind(error.code)) === "forbidden") return [];
      // A provider may itself report a missing record. Only a vanished registration makes its source inapplicable.
      if (action && error.code === "actions.missing") {
        try {
          if (!await actions.discoverOne(action)) return [];
        } catch { /* Discovery also failed; keep the retry. */ }
      }
    }
    return [{ key, state: "failed", title }];
  };
  const ledger = async (): Promise<ReferenceSource[]> => {
    try { return [{ key: "ledger", state: "links", ...await actions.invoke(artifactsActions.links, { reference }) }]; }
    catch (error) { return failed(error, "ledger", artifactsActions.links); }
  };
  const owners = async (): Promise<ReferenceSource[]> => {
    // This request's registrations already carry the project's running installations and the person's grants.
    // The exact provider can be an installation ID, including when another installation declares the same capability.
    const sourceKey = (provider: string, capability: string) => encodeURIComponent(JSON.stringify([provider, capability]));
    try {
      const declared = await actions.declaredMatching((definition, provider) => definition.operation === "query" && isArtifactReferrersAction(definition.action)
        && (!only || only === "owners" || only === sourceKey(provider.provider_id, definition.capability_id)));
      return (await Promise.all(declared.map(async (view): Promise<ReferenceSource[]> => {
        const provider = view.provider.provider_id, key = sourceKey(provider, view.capability_id), title = view.provider.title;
        const action = { ...view, provider_id: provider };
        try {
          const result = await actions.invoke(action, { reference }) as ArtifactReferrersResult;
          return [{ key, state: "objects", title, referrers: result.referrers }];
        } catch (error) { return failed(error, key, action, title); }
      }))).flat();
    } catch (error) { return failed(error, only || "owners"); }
  };
  if (only === "ledger") return ledger();
  if (only) return owners();
  const [linked, objects] = await Promise.all([ledger(), owners()]);
  return [...linked, ...objects];
}

export async function renderProjectArtifactContext(embeds: SubjectArtifactEmbed[], readArtifactDisplay: ReadArtifactDisplay): Promise<string> {
  // The containing Goal fragment applies its Project prefix once to every local link; types are named as their owners declare.
  const words = await readArtifactDisplay(embeds.flatMap(({ view }) => view.selected ? [view.selected] : []));
  return artifactWorkbench.subjectContext(embeds, { routePrefix: "", primitives, importedDocumentWarnings, typeTitle: version => words(version)?.title });
}

/** The name the page sends with a raw original (percent-encoded UTF-8): one file name, no path. */
function offeredFilename(raw: string | undefined): string {
  let name = "";
  try { name = decodeURIComponent(raw ?? "").trim(); } catch { name = ""; }
  if (!name || name.length > 255 || /[\\/\u0000-\u001f]/u.test(name)) throw documentErrors.filename_invalid("Invalid import filename", { key: "workbench.artifacts.error.filename-invalid" });
  return name;
}

/**
 * A file of any size, sent as the raw body (the person chose it in the page): the Host keeps it in its own temporary file and offers
 * that one to the 成果库's import, which keeps it inline up to 6 MB and in its store above (onboarding limits, 2026-10-22).
 */
async function importRawOriginal(request: IncomingMessage, response: ServerResponse, context: ArtifactHttpContext): Promise<void> {
  const stop = new AbortController();
  const signal = AbortSignal.any([responseAbortSignal(response), stop.signal]);
  const control = { signal, beforeEffect: async () => signal.throwIfAborted() };
  const filename = offeredFilename(requestHeader(request, "x-molis-work-filename"));
  const mime = (requestHeader(request, "content-type") ?? "application/octet-stream").split(";")[0]!.trim().toLowerCase() || "application/octet-stream";
  const directory = await mkdtemp(join(tmpdir(), "molis-artifact-original-"));
  try {
    const path = join(directory, "original");
    await pipeline(request, createWriteStream(path, { flags: "wx" }));
    const input: ArtifactFileImport = { source: "file", filename, original_file: { filename, mime } };
    const answer = async (on_progress?: (event: ActionProgressEvent) => void) => {
      const saved = await context.offeredActions({ path, install_id: ARTIFACTS_PLUGIN_ID }).invoke(artifactsActions.importFile, input, control, on_progress ? { on_progress } : undefined);
      return { status: saved.reused ? 200 : 201, body: { ...saved, url: context.routePrefix + artifactVersionPath(saved) } };
    };
    if (requestHeader(request, "accept")?.includes("application/x-ndjson")) await answerPluginRouteStream(response, emit => answer(emit), () => stop.abort());
    else { const result = await answer(); sendLocalWebJson(response, result.status, result.body); }
  } finally { await rm(directory, { recursive: true, force: true }); }
}

async function importArtifactJson(request: IncomingMessage, response: ServerResponse, context: ArtifactHttpContext): Promise<boolean> {
  const stop = new AbortController();
  const signal = AbortSignal.any([responseAbortSignal(response), stop.signal]);
  const control = { signal, beforeEffect: async () => signal.throwIfAborted() };
  const input = await readArtifactImportBody(request);
  // Preserve the established HTTP wire errors; the shared action contract
  // still validates the complete input before any business operation.
  const localFile = input.source === "file" && !Object.hasOwn(input, "url");
  if (!localFile && (typeof input.source !== "string" || !Object.hasOwn(await documentImports(context.homeDirectory, context.projectId), input.source))) {
    throw documentErrors.source_invalid("Unsupported document source", { key: "workbench.artifacts.error.source-required" });
  }
  if (localFile && typeof input.content !== "string" && input.original_file === undefined) {
    throw documentErrors.content_invalid("No file selected for import", { key: "workbench.plugin-frame.choose-one-file" });
  }
  const answer = async (on_progress?: (event: ActionProgressEvent) => void) => {
    const transport = on_progress ? { on_progress } : undefined;
    const saved = localFile
      ? await context.actions.invoke<unknown, ArtifactImportResult>(artifactsActions.importFile, input, control, transport)
      : await context.actions.invoke<unknown, ArtifactImportResult>(artifactsActions.importExternal, input, control, transport);
    const result = { ...saved, url: context.routePrefix + artifactVersionPath(saved) };
    return { status: result.reused ? 200 : 201, body: result };
  };
  // A page that waits on a slow reading (a scanned PDF, an image's text) can ask for the result as NDJSON (QEA-24); a disconnect stops the reading.
  if (requestHeader(request, "accept")?.includes("application/x-ndjson")) return answerPluginRouteStream(response, emit => answer(emit), () => stop.abort());
  const result = await answer();
  sendLocalWebJson(response, result.status, result.body);
  return true;
}

/** HTTP composition only: Artifact application owns routing and exact-version reads. */
export function createLocalArtifactHttp() {
  return async function handleArtifactNativePluginHttp(
    request: IncomingMessage, response: ServerResponse, pathname: string, context: ArtifactHttpContext,
  ): Promise<boolean> {
    try {
      if (pathname === "/api/artifacts/import" && request.method === "POST") return await importArtifactJson(request, response, context);
      if (pathname === "/api/artifacts/import/original" && request.method === "POST") { await importRawOriginal(request, response, context); return true; }
      // Which document services are connected, for an import dialog outside the 成果库 (the side panel's 资料, specs/project-knowledge §8.1).
      if (pathname === "/api/artifacts/import/sources" && request.method === "GET") {
        sendLocalWebJson(response, 200, await context.actions.invoke(artifactsActions.importSources, {}));
        return true;
      }
      if (pathname === "/api/artifacts/continue" && request.method === "POST") {
        // 「从这一版继续」 (A4b): the chosen plugin starts a new object from this version, with its own permissions.
        const body = await readArtifactImportBody(request) as { reference?: { version_uuid?: unknown }; plugin_id?: unknown };
        const reference = { version_uuid: String(body.reference?.version_uuid ?? "") };
        const view = await context.actions.invoke(artifactsActions.read, { reference });
        assertSupportedImportVersion(view.selected);
        const continuer = continuersFor(view.selected, context.projectId, context.homeDirectory).find(item => item.plugin_id === body.plugin_id);
        if (!view.selected || !continuer || !context.ownerActions) throw artifactsErrors.continue_unavailable("Plugin cannot continue this version", { key: "workbench.artifacts.error.continue-unavailable" });
        const result = await context.ownerActions(continuer.action.action.permissions).invoke({ ...continuer.action, provider_id: continuer.plugin_id }, { artifact: view.selected }) as ArtifactContinueResult;
        sendLocalWebJson(response, 201, result);
        return true;
      }
      if (pathname === "/api/artifacts/plugin-inputs" && request.method === "POST") {
        // 「交给插件作为输入」 (artifact-positioning, 2026-10-04): the person gives a plugin input port this version, or puts back its source.
        const body = await readArtifactImportBody(request) as { reference?: { version_uuid?: unknown }; plugin_id?: unknown; port?: unknown; restore?: unknown };
        const result = await context.actions.invoke(artifactsActions.bindPluginInput, { reference: { version_uuid: String(body.reference?.version_uuid ?? "") },
          plugin_id: String(body.plugin_id ?? ""), port: String(body.port ?? ""), restore: body.restore === true });
        sendLocalWebJson(response, 200, result);
        return true;
      }
      if (request.method !== "GET") return false;
      if (pathname === "/api/artifacts/versions") {
        // What a Goal can hand in (A5): the latest available version of each 成果, named as its owner declares the type.
        const page = pluginPageRequest(request);
        page?.assertCurrent();
        const view = await context.actions.invoke(artifactsActions.browser, { reference: null });
        const latest = new Map<string, ArtifactVersionRecord>();
        for (const version of view.versions) {
          if (version.lifecycle_state !== "active" || version.availability !== "available") continue;
          const current = latest.get(version.artifact_id);
          if (!current || version.version > current.version) latest.set(version.artifact_id, version);
        }
        const versions = [...latest.values()], words = await context.readArtifactDisplay(versions);
        page?.assertCurrent();
        sendLocalWebJson(response, 200, { versions: versions.map(version => ({ reference: { version_uuid: version.version_uuid }, version: version.version,
          title: version.title, type_title: words(version)?.title ?? version.artifact_type_id, created_at: version.created_at })) });
        return true;
      }
      const route = matchArtifactBrowserRoute(pathname);
      if (!route) return false;
      const page = pluginPageRequest(request);
      if (page && (route.kind !== "detail" || requestHeader(request, "x-molis-work-fragment") !== "frame-block")) {
        throw new ActionError("actions.forbidden", "Plugin page cannot read this artifact view", { text_key: "common.error.forbidden" });
      }
      page?.assertCurrent();
      if (route.kind === "file") {
        // A download (S7 exception list): an imported version's original file, or the text it was read into (A3).
        const view = await context.actions.invoke(artifactsActions.browser, { reference: route.reference,
          supported_types: IMPORTED_DOCUMENT_READ_TYPES });
        assertSupportedImportVersion(view.selected);
        const file = importedFileOf(view.selected);
        if (!view.selected || !file) throw artifactsErrors.file_missing("Artifact file missing", { key: "workbench.artifact-library-http.no-file" });
        // An original over the inline size is the version's own asset, opened for the person; a missing or different one refuses the download.
        const original = file.stored ? await context.openOriginal(view.selected, { mime: file.mime, ...file.stored }, responseAbortSignal(response)) : null;
        response.writeHead(200, { "content-type": file.mime, "cache-control": "no-store", "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
          "content-disposition": `${file.inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.filename)}` });
        if (file.stored) await pipeline(original!.stream(), response); else response.end(file.bytes);
        return true;
      }
      if (route.kind === "export") {
        const exported = await context.actions.invoke(artifactsActions.export, { reference: route.reference });
        response.writeHead(200, {
          "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "content-disposition": `attachment; filename="${exported.filename}"`,
        });
        response.end(exported.content);
        return true;
      }
      const view = await context.actions.invoke(artifactsActions.browser, { reference: route.reference,
        supported_types: IMPORTED_DOCUMENT_READ_TYPES });
      assertSupportedImportVersion(view.selected);
      // Read first, so a disabled or forbidden 成果 surface answers as before. A direct visit (address bar, refresh, a link
      // from elsewhere) then opens the workbench on the 成果 surface and, for a version, that version; only the workbench's
      // own fragment requests get the surface's HTML.
      if (!requestHeader(request, "x-molis-work-fragment")) {
        const target = new URLSearchParams({ openPlugin: "artifacts" });
        if (route.kind === "detail") { target.set("openItem", context.routePrefix + pathname); if (view.selected) target.set("openTitle", view.selected.title); }
        response.writeHead(302, { location: `${context.routePrefix}/?${target}`, "cache-control": "no-store" });
        response.end();
        return true;
      }
      const selected = view.selected;
      if (page) {
        const label = selected && (await context.readArtifactDisplay([selected]))(selected)?.title;
        page.assertCurrent();
        response.setHeader("x-content-type-options", "nosniff");
        sendLocalWebJson(response, 200, { kind: "artifact", version: stageArtifact(view, label ?? undefined) } satisfies UiFrameBlock);
        return true;
      }
      const fragment = requestHeader(request, "x-molis-work-fragment"), compact = fragment === "frame-block";
      const reference = selected && route.kind === "detail" ? { version_uuid: selected.version_uuid } : null;
      if (fragment === "artifact-reference-source") {
        const source = requestHeader(request, "x-molis-work-reference-source");
        if (!source || !reference) {
          response.writeHead(404, { "cache-control": "no-store" });
          response.end();
          return true;
        }
        const answer = await readReferenceSources(context.actions, reference, source);
        response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": LOCAL_PAGE_CSP, "x-content-type-options": "nosniff" });
        response.end(`<div data-artifact-reference-response lang="${escapeHtml(currentLocale())}">${artifactWorkbench.referenceSources(answer, primitives)}</div>`);
        return true;
      }
      const words = await context.readArtifactDisplay(selected ? [...view.versions, selected] : view.versions);
      const languagePreview = fragment === "artifact-workbench" && inLanguagePreview();
      const presentation = await ownerPreview(selected, selected ? context.typeFor(selected) : undefined, selected ? words(selected)?.pluginTitle : undefined, context, languagePreview);
      // 「从这一版继续」 (A4b): who declares it for this type; for an imported file, those whose `file` declaration reads it.
      const continuers = continuersFor(selected, context.projectId, context.homeDirectory).map(item => ({ plugin_id: item.plugin_id, plugin_title: item.plugin_title }));
      const links = reference ? await readReferenceSources(context.actions, reference) : undefined;
      const attachTarget = !links
        ? true
        : context.inputTargetAvailable
          ? await context.inputTargetAvailable()
          : (await context.actions.discover().catch(() => [])).some(view => view.availability.available && view.action.placement_relation?.role === "bind");
      // 「交给插件作为输入」 (2026-10-04): the input ports of running plugins that take a usable version's type.
      const pluginInputs = reference && route.kind === "detail" && selected?.availability === "available" && selected.lifecycle_state !== "archived"
        ? (await context.actions.invoke(artifactsActions.pluginInputs, { reference }).catch(() => ({ inputs: [] }))).inputs : [];
      const handoffExecutors = route.kind === "detail" && selected?.availability === "available" && selected.lifecycle_state !== "archived"
        ? await artifactHandoffExecutors(context.actions, { homeDirectory: context.homeDirectory, projectId: context.projectId })
        : [];
      response.writeHead(view.requested && !view.selected ? 404 : 200, {
        "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "vary": "x-molis-work-fragment",
        "content-security-policy": LOCAL_PAGE_CSP, "x-content-type-options": "nosniff",
      });
      response.end(artifactWorkbench.fragments({ view, routePrefix: context.routePrefix, primitives, presentation, importedDocumentWarnings, ...(links ? { links } : {}), ...(attachTarget ? {} : { attachTarget }), continuers, handoffExecutors, pluginInputs,
        languagePreview, typeTitle: version => words(version)?.title }, compact ? "frame-block" : "detail", currentLocale()));
      return true;
    } catch (error) {
      if (!response.destroyed) sendLocalWebRefusal(response, error);
      return true;
    }
  };
}
