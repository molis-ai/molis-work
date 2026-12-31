import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ARTIFACT_SUBJECT_KIND, isImportedDocumentVersion, parseArtifactSubjectId, type ArtifactReference, type ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { WORKSPACE_FILE_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import {
  ActionError, SLIDE_CONTEXT_TYPE, SLIDE_REQUEST_TYPE, SUBJECT_CONTEXT_TYPE, SUBJECT_REFERENCE_TYPE, isArtifactPreviewAction, isFileContentSource,
  isFileEntriesSource, isSubjectReader, type ActionDefinition, type ActionProgressEvent, type ActionSubject, type ActionSubjectContext,
  type ActionView, type BoundActionClient, type FileContent, type FileEntriesPage,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { COMPOSER_PICK_INPUT_TYPE, COMPOSER_PICK_OUTPUT_TYPE, composerErrors, type ComposerPickInput, type ComposerPickOutput } from "@molis-ai/molis-work-contracts/platform/composer";
import { isUiSubjectContextKind, SUBJECT_CONTEXT_PATH, type SubjectContextAnswer, type UiSubjectContextKind } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SKILL_LIMITS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { materialsActions, materialsFileSource } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { UiStageArtifact, UiStageArtifactContext, UiStageArtifactLink } from "@molis-ai/molis-work-contracts/platform/ui";
import { kitCatalogActions } from "@molis-ai/molis-work-contracts/services/kit";
import { COMPOSER_SWEEP_LIMIT, composerDraftInner, parseComposerDraftKey } from "@molis-ai/molis-work-design-system";
import { localizeActionErrorResponse, localizeWebErrorMessage, logPreviewFailure, pluginRefusalWords, readErrorWord, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import { ARTIFACTS_PROVIDER_ID, artifactsActions, type SubjectArtifactEmbed } from "@molis-ai/molis-work-module-artifacts";
import { subjectContextAction, subjectContextInput, subjectContextText, isExactAction, actionReferenceOf, isRecord, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { pluginTextOwner, safeExternalHref, say, t, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { promptOverrideActions } from "./agent-definitions/kit-report.js";
import { artifactProducerSources, artifactReasonText, declaredArtifactTypes, importedDocumentWarnings, type ReadArtifactDisplay } from "./artifact-type-registry.js";
import { hostSurfaceByManifestId } from "./host-surfaces.js";
import { withProtectedHostAction } from "./installed-stage-identity.js";
import { matchingActions } from "./local-host-project-line.js";
import { bindLocalWebActions, LOCAL_OWNER_PERMISSIONS, localWebActionContext, MATERIALS_OWNER_PERMISSIONS } from "./local-web-actions.js";
import { dispatchNativePluginJsonHttp, LOCAL_JSON_CONTROL_BYTES, writeNativePluginJsonResponse } from "./native-plugin-http.js";
import { PLUGIN_INSTALL_PROVIDER_ID } from "./plugin-install-actions.js";
import { pluginPackageExport } from "./plugin-install-composition.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import type { HostPersonEntry } from "./project-host-ports.js";
import { pinOwnerRead, type RuntimeStageOwner } from "./project-plugin-stages.js";
import type { RunningPluginText, RunningRelease } from "./running-plugin-text.js";
import { directoryWordResolver } from "./ui-text-provider.js";
import { projectArtifactDeclaration } from "./version-bodies.js";
import { readLocalWebBody as readBody, sendLocalWebJson as sendJson, sendLocalWebRefusal, sendMethodNotAllowed, writeLocalJson } from "./web-http.js";
import { projectActionLocaleReaders } from "./web-mcp-action-settings.js";
import { lookingForArea } from "./web-routing.js";

const artifactsRead = { capability_id: artifactsActions.read.capability_id, provider_id: ARTIFACTS_PROVIDER_ID };

/**
 * The side panel's file tab (specs/archive/side-panel P3): the file sources plugins declare in this project, their entries,
 * and one file's preview — all read through the shared action directory as the local person, so a source the person
 * cannot read, or a plugin turned off here, is simply not there. Nothing is copied or cached on the Host.
 */
interface SideFilesPorts {
  readonly localHost: HostPersonEntry;
  readonly reference: LocalHostProjectReference;
  /** The plugins this project shows (project ids): a hidden one's files are not listed, like its page. */
  readonly shownPlugins?: () => Promise<ReadonlySet<string>>;
}

const sourceId = (view: ActionView) => `${view.provider.provider_id}|${view.capability_id}`;
const isReader = ({ action }: Pick<ActionView, "action">) => action.input_type === SUBJECT_REFERENCE_TYPE && action.output_type === SUBJECT_CONTEXT_TYPE;
const isSlideReader = (action: ActionView["action"]) => action.input_type === SLIDE_REQUEST_TYPE && action.output_type === SLIDE_CONTEXT_TYPE;
const RAW_TYPES = new Set(["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);
const textual = (mediaType: string) => /^text\/|\/(json|xml|yaml|javascript|typescript|x-sh)$|\+(json|xml)$/u.test(mediaType);

function safeCover(image: NonNullable<FileContent["page"]>["preview"]) {
  if (!image || (image.mime !== "image/jpeg" && image.mime !== "image/png") || typeof image.base64 !== "string") return {};
  return { preview: { mime: image.mime, base64: image.base64 } };
}

/** Whitelist only the FileContent contract fields; never forward untrusted plugin-supplied fields like `url` or `raw` (C-05/C-10). */
function safeFileContent(raw: unknown, requestedPage?: number): FileContent | null {
  if (!isRecord(raw)) return null;
  const record = raw as Partial<FileContent>;
  if (!isRecord(record.subject)) return null;
  const subject = record.subject as Partial<FileContent["subject"]>;
  if (typeof subject.kind !== "string" || !subject.kind || typeof subject.id !== "string" || !subject.id) return null;
  if (typeof record.revision !== "string" || typeof record.title !== "string" || typeof record.media_type !== "string") return null;
  if (record.encoding !== "utf8" && record.encoding !== "base64") return null;
  if (typeof record.data !== "string") return null;
  return {
    subject: { kind: subject.kind, id: subject.id },
    revision: record.revision,
    title: record.title,
    media_type: record.media_type,
    encoding: record.encoding,
    data: record.data,
    truncated: Boolean(record.truncated),
    ...(requestedPage && record.page && record.encoding === "utf8" && record.page.number === requestedPage
      && Number.isSafeInteger(record.page.total) && record.page.total >= requestedPage ? {
        page: { number: requestedPage, total: record.page.total, ...safeCover(record.page.preview) },
      } : {}),
  };
}

/**
 * The owner's preview of one 成果 version, or null to fall back to the 成果库's own reading of it. The version is read through the 成果库 as the
 * person (`read`), so one whose body the 成果库 keeps in the store comes with that body, as the owner's preview expects it (batch 111-3b).
 */
async function ownerPreview(
  subjectId: string,
  views: readonly ActionView[],
  invoke: (view: ActionView, input: unknown) => Promise<unknown>,
  read: (reference: ArtifactReference) => Promise<ArtifactVersionRecord | null>,
  ports: SideFilesPorts,
): Promise<FileContent | null> {
  const reference = parseArtifactSubjectId(subjectId);
  if (!reference) return null;
  const artifact = await read(reference);
  const declaration = artifact && await ports.localHost.withProject(ports.reference, runtime => projectArtifactDeclaration(runtime.store.db, artifact));
  // Only the declared owner previews its type, and only versions it produced. A Host-owned type (an imported file's `system.artifacts`)
  // is declared by a system provider, which has no plugin id: its provider id is its owner.
  if (!artifact || artifact.availability !== "available" || !declaration?.preview || artifact.producer_plugin_id !== declaration.plugin_id) return null;
  const view = views.find(item => (item.provider.plugin_id ?? item.provider.provider_id) === declaration.plugin_id && item.capability_id === declaration.preview!.capability_id && (!declaration.provider_id || item.provider.provider_id === declaration.provider_id) && item.availability.available);
  if (!view) return null;
  try { return safeFileContent(await invoke(view, { artifact })); } catch (error) { logPreviewFailure(error, artifact.artifact_type_id); return null; }
}

const described = (view: ActionView) => ({
  id: sourceId(view),
  plugin_id: view.provider.plugin_id ?? view.provider.provider_id,
  title: view.action.title,
  kinds: view.action.file_source!.kinds,
});
const FIRST_PAGE = { cursor: null, limit: 500 };

/**
 * Every source this project shows, with its first page, in one answer (N52, specs/batch-06-shared-tools BSH-13): the side panel and a
 * Goal's 「加输入」 read it in one request, on one call context and one discovery. Each source's page is still its own action's,
 * run under the person's authority as it is now; one that fails says so without hiding the others, and one that cannot run here
 * (it is listed but not set up) is reported and never called.
 */
async function firstPages(ports: SideFilesPorts, listed: readonly ActionView[], read: (view: ActionView) => Promise<unknown>) {
  const readers = listed.some(view => !view.availability.available && view.availability.text_key && view.provider.kind === "plugin")
    ? await projectActionLocaleReaders(ports.localHost, ports.reference) : undefined;
  return Promise.all(listed.map(async view => {
    if (!view.availability.available) {
      const reason = !view.availability.text_key ? view.availability.reason
        : (view.provider.kind === "system" ? resolveActionErrorText(view.availability)
          : pluginRefusalWords(view.availability, readers?.get(view.provider.plugin_id ?? view.provider.provider_id))) ?? readErrorWord("common.error.unavailable");
      return { ...described(view), state: "unavailable" as const, reason };
    }
    try { return { ...described(view), state: "ready" as const, page: await read(view) as FileEntriesPage }; } catch (error) {
      return { ...described(view), state: "failed" as const, error: localizeWebErrorMessage(error, "common.error.unavailable"), code: errorCode(error) ?? "" };
    }
  }));
}

export async function handleSideFilesHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: SideFilesPorts): Promise<boolean> {
  const route = /^\/api\/side\/files\/(sources|entries|content|raw)$/u.exec(url.pathname)?.[1];
  if (!route) return false;
  const json = (status: number, body: unknown) => writeNativePluginJsonResponse(response, { status, body });
  if (request.method !== "GET") { json(405, { error: "Method not allowed" }); return true; }
  const unknownSource = () => new ActionError("actions.subject_unavailable", "File source missing", { text_key: "workbench.side-files.error.source-missing" });
  const missingPreview = () => new ActionError("actions.input_invalid", "Invalid preview subject", { text_key: "common.error.invalid" });
  const noRaw = () => new ActionError("actions.subject_unavailable", "File has no raw preview", { text_key: "workbench.side-files.error.preview-missing" });
  const sourceKey = url.searchParams.get("source");
  const kind = url.searchParams.get("kind") ?? "", id = url.searchParams.get("id") ?? "";
  try {
    if (route !== "sources" && !sourceKey) throw unknownSource();
    if ((route === "content" || route === "raw") && (!kind || !id)) throw missingPreview();
    // The panel lists the project's folders too, so it carries the folder read the materials service asks (BSH-08).
    const caller = await localWebActionContext(ports.localHost, ports.reference, [...LOCAL_OWNER_PERMISSIONS, ...MATERIALS_OWNER_PERMISSIONS]);
    const hostClient = ports.localHost.actionClient(ports.reference);
    const preview = route === "content" || route === "raw";
    const discovered = await matchingActions(hostClient, caller, ({ action }) => isFileEntriesSource(action)
      || preview && (isFileContentSource(action) || isSlideReader(action) || isReader({ action }) || kind === ARTIFACT_SUBJECT_KIND && isArtifactPreviewAction(action)));
    const shown = await ports.shownPlugins?.();
    const hiddenHere = ({ provider }: ActionView) => {
      if (!shown || provider.kind !== "plugin") return false;
      const pluginId = provider.plugin_id;
      return !pluginId || (!hostSurfaceByManifestId(pluginId) && !shown.has(pluginId));
    };
    const views = discovered.filter(view => !hiddenHere(view));
    const listed = views.filter(view => isFileEntriesSource(view.action) && view.action.file_source?.kinds.length);
    const sources = listed.filter(view => view.availability.available);
    if (route === "sources") {
      if (url.searchParams.get("first_pages") === "1") { json(200, { sources: await firstPages(ports, listed, view => hostClient.invoke(caller, actionReferenceOf(view), FIRST_PAGE)) }); return true; }
      json(200, { sources: sources.map(described) });
      return true;
    }
    const source = sources.find(view => sourceId(view) === sourceKey);
    if (!source) throw unknownSource();
    if (route === "entries") {
      const cursor = url.searchParams.get("cursor");
      const page = await hostClient.invoke(caller, actionReferenceOf(source), { cursor: cursor || null, limit: 500 }) as FileEntriesPage;
      json(200, { page });
      return true;
    }
    const sendRaw = (file: FileContent) => {
      // Only kinds the panel shows in a frame or an image, never a document that could run in this origin.
      if (file.encoding !== "base64" || !RAW_TYPES.has(file.media_type)) {
        // The raw file endpoint reports an unsupported media type as HTTP 415.
        const refusal = new ActionError("actions.subject_incompatible", "Unsupported raw preview format", { text_key: "workbench.side-files.error.unsupported" });
        json(415, localizeActionErrorResponse(refusal).body);
        return true;
      }
      // nosniff pins the declared type, so the bytes are only ever shown as an image or by the PDF viewer (a sandboxed
      // frame would stop the viewer from rendering at all).
      response.writeHead(200, { "content-type": file.media_type, "content-disposition": "inline", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      response.end(Buffer.from(file.data, "base64"));
      return true;
    };
    if (!source.action.file_source!.kinds.some(entry => entry.kind === kind)) throw missingPreview();
    const provider = source.provider.provider_id;
    // A 成果 version previews through its type's owner (artifact-positioning A4b), the same as in the 成果库.
    const owned = kind === ARTIFACT_SUBJECT_KIND ? await ownerPreview(id, views, (view, input) => hostClient.invoke(caller, actionReferenceOf(view), input),
      async reference => (await hostClient.invoke(caller, artifactsRead, { reference }) as { selected: ArtifactVersionRecord | null }).selected, ports) : null;
    if (owned && route !== "raw") { json(200, { content: owned, via: "owner" }); return true; }
    // The owner's preview of a 成果 also gives the frame its bytes (an imported PDF in the side panel), under the same rule as below.
    if (owned) return sendRaw(owned);
    if (route === "content" && url.searchParams.has("page")) {
      const page = Number(url.searchParams.get("page"));
      if (!Number.isSafeInteger(page) || page < 1) throw missingPreview();
      const reader = views.find(view => isSlideReader(view.action) && view.availability.available &&
        view.provider.provider_id === provider && view.action.subject_kinds.includes(kind));
      if (!reader) throw missingPreview();
      const context = await hostClient.invoke(caller, actionReferenceOf(reader), { subject_id: id, slide: page }) as
        ActionSubjectContext & { slide?: FileContent["page"] };
      const file = safeFileContent({
        subject: context.subject, title: context.title, revision: context.revision, media_type: "text/plain",
        encoding: "utf8", data: context.content, truncated: context.truncated, page: context.slide,
      }, page);
      if (!file || file.subject.kind !== kind || file.subject.id !== id || (page > 1 && !file.page)) throw missingPreview();
      json(200, { content: file, via: "reader" });
      return true;
    }
    const content = views.find(view => isFileContentSource(view.action) && view.availability.available && view.provider.provider_id === provider
      && view.action.file_source?.kinds.some(entry => entry.kind === kind));
    if (content) {
      const file = safeFileContent(await hostClient.invoke(caller, actionReferenceOf(content), { subject: { kind, id } }));
      if (!file || file.subject.kind !== kind || file.subject.id !== id) {
        if (route === "raw") throw noRaw();
        json(200, { content: null, via: "none" });
        return true;
      }
      if (route === "raw") return sendRaw(file);
      json(200, { content: file, via: "content" });
      return true;
    }
    if (route === "raw") throw noRaw();
    // No preview action: the plugin's own subject reader gives the text the Assistant and search read too.
    const reader = views.find(view => isReader(view) && view.availability.available && view.provider.provider_id === provider && view.action.subject_kinds.includes(kind));
    if (!reader) { json(200, { content: null, via: "none" }); return true; }
    const context = await hostClient.invoke(caller, actionReferenceOf(reader), { subject_id: id }) as ActionSubjectContext;
    const mediaType = url.searchParams.get("media_type") ?? "";
    const file: FileContent = {
      subject: context.subject,
      revision: context.revision,
      title: context.title,
      media_type: textual(mediaType) ? mediaType : "text/plain",
      encoding: "utf8",
      data: context.content,
      truncated: !!context.truncated,
    };
    json(200, { content: file, via: "reader" });
    return true;
  } catch (error) {
    if (error instanceof ActionError) {
      const refused = localizeActionErrorResponse(error);
      json(refused.status, refused.body);
      return true;
    }
    sendLocalWebRefusal(response, error);
    return true;
  }
}

/** Control messages use the existing budget. Only import preview takes the whole package. */
const KIT_MAX_BODY_BYTES = 16 * 1024 * 1024;

/** The 「能力包」 page's actions (specs/archive/capability-pack/contract-design.md §4.7, §4.9), each by its own path; the provider only where two could answer. */
type KitRoute = { capability_id: string; provider_id?: string };
const KIT_ROUTES = new Map<string, KitRoute>([
  ["list", kitCatalogActions.list],
  ["package-export", { ...pluginPackageExport, provider_id: PLUGIN_INSTALL_PROVIDER_ID }],
  ["prompt-overrides/export", promptOverrideActions.export],
  ["prompt-overrides/preview", promptOverrideActions.preview],
  ["prompt-overrides/confirm", promptOverrideActions.confirm],
]);

/**
 * The 「能力包」 settings page, in a project or in the personal space: every route invokes its action as the person, through the same
 * client the page's scope has. The person's own page request is the `user_action` (S-58); nothing in the body is read for it, and a
 * plugin's page is refused (S-kit-catalog 10).
 */
export async function handleKitSettingsHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  host: HostPersonEntry,
  project?: LocalHostProjectReference,
): Promise<boolean> {
  if (!url.pathname.startsWith("/api/kit/")) return false;
  const controller = new AbortController();
  const cancel = () => controller.abort(new ActionError("actions.cancelled", "Kit request ended", { text_key: "common.error.cancelled" }));
  const disconnected = () => { if (!response.writableEnded) cancel(); };
  request.once("aborted", cancel);
  response.once("close", disconnected);
  try {
    return await dispatchNativePluginJsonHttp(request, response, url, {
      prefix: "/api/kit",
      maxBodyBytes: url.pathname === "/api/kit/prompt-overrides/preview" ? SKILL_LIMITS.packageBytes : KIT_MAX_BODY_BYTES,
      async handle({ method, pathname, body }) {
        const definition = KIT_ROUTES.get(pathname.slice("/api/kit/".length));
        if (!definition || method !== "POST") return null;
        if (pluginPageRequest(request)) return localizeActionErrorResponse(new ActionError("actions.forbidden", "Plugin pages cannot manage kits", { text_key: "workbench.kit.error.owner-required" }));
        const caller = {
          ...await localWebActionContext(host, project, LOCAL_OWNER_PERMISSIONS, controller.signal),
          user_action: { source: "web" as const, conversation_ref: `web:${project?.project_id ?? "home"}`, message_ref: `web:${randomUUID()}` },
        };
        const hostClient = project ? host.actionClient(project) : host.homeActionClient();
        return { status: 200, body: await hostClient.invoke(caller, definition, body) as object };
      },
    });
  } finally {
    request.off("aborted", cancel);
    response.off("close", disconnected);
  }
}

/** Invoke an action from a workbench-owned request after its route has excluded plugin pages. */
export function invokePersonPageAction<Input, Output>(
  host: HostPersonEntry,
  project: LocalHostProjectReference,
  definition: ActionDefinition<Input, Output>,
  input: Input,
  signal?: AbortSignal,
  readsMaterial = false,
  on_progress?: (event: ActionProgressEvent) => void,
): Promise<Output> {
  const action = Object.freeze({ source: "web" as const, conversation_ref: `web:${project.project_id}`, message_ref: `web:${randomUUID()}` });
  const permissions = readsMaterial ? [...LOCAL_OWNER_PERMISSIONS, ...MATERIALS_OWNER_PERMISSIONS] : LOCAL_OWNER_PERMISSIONS;
  const client = bindLocalWebActions(host, project, permissions, { signal, user_action: () => action });
  return withProtectedHostAction(action, () => client.invoke(definition, input, undefined, on_progress ? { on_progress } : undefined));
}

/**
 * The workbench's own doors to a system service in one project: each route under `prefix` is a POST that invokes its action as the
 * person. The person's own page request is the `user_action` (S-58); nothing in the body is read for it, and a plugin's page is
 * refused with `refusal`: a plugin acts through its own actions, never as the person.
 */
export async function handlePersonActionRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  host: HostPersonEntry,
  project: LocalHostProjectReference,
  doors: { prefix: string; routes: ReadonlyMap<string, ActionDefinition>; refusal: string; readsMaterial?(definition: ActionDefinition, body: unknown): boolean },
): Promise<boolean> {
  if (!url.pathname.startsWith(`${doors.prefix}/`)) return false;
  const controller = new AbortController();
  const cancel = () => controller.abort(new ActionError("actions.cancelled", "Request closed", { text_key: "common.error.cancelled" }));
  const disconnected = () => { if (!response.writableEnded) cancel(); };
  request.once("aborted", cancel);
  response.once("close", disconnected);
  try {
    return await dispatchNativePluginJsonHttp(request, response, url, {
      prefix: doors.prefix,
      maxBodyBytes: LOCAL_JSON_CONTROL_BYTES,
      async handle({ method, pathname, body }) {
        const definition = doors.routes.get(pathname.slice(doors.prefix.length + 1));
        if (!definition || method !== "POST") return null;
        if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", doors.refusal, { text_key: "common.error.forbidden" });
        return { status: 200, body: await invokePersonPageAction(host, project, definition, body, controller.signal, doors.readsMaterial?.(definition, body)) as object };
      },
    });
  } finally {
    request.off("aborted", cancel);
    response.off("close", disconnected);
  }
}

/**
 * The workbench's door to the platform's materials service (Files retirement, materials-ui-contract §4, §5): the side panel's reader
 * opens a file of the project's folders, reads a long one on in windows, fixes what the person saw as a snapshot or a quoted
 * selection, and asks where they last read; the main area's reader reads a file to show it (`GET content`); a Goal's page asks which of its fixed versions the person can still read (`pinned`). Every route invokes the `materials.*` action as the person, in this project only, with
 * the folder read the service asks; what each may do is the action's to decide, and its refusal is passed on as it is.
 */
const MATERIALS_POSTED: Readonly<Record<string, ActionDefinition<unknown, unknown>>> = {
  roots: materialsActions.roots,
  browse: materialsActions.browse,
  open: materialsActions.open,
  read: materialsActions.read,
  capture: materialsActions.capture,
  pinned: materialsActions.pinned,
};

export async function handleMaterialsHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  ports: { localHost: HostPersonEntry; projectRef: LocalHostProjectReference },
): Promise<boolean> {
  return dispatchNativePluginJsonHttp(request, response, url, {
    prefix: "/api/materials",
    maxBodyBytes: 64_000,
    async handle({ method, pathname, body }) {
      const route = pathname.slice("/api/materials/".length);
      // The main area's reader shows a file the way the side panel previews it: a read, nothing remembered.
      const content = method === "GET" && route === "content";
      const definition: ActionDefinition<unknown, unknown> | undefined = method === "GET"
        ? (route === "position" ? materialsActions.position : content ? materialsFileSource.content : undefined)
        : Object.hasOwn(MATERIALS_POSTED, route) ? MATERIALS_POSTED[route] : undefined;
      if (!definition) return null;
      const actions = bindLocalWebActions(ports.localHost, ports.projectRef, [...LOCAL_OWNER_PERMISSIONS, ...MATERIALS_OWNER_PERMISSIONS]);
      const input = content ? { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: url.searchParams.get("id") ?? "" } } : method === "GET" ? {} : body;
      return { status: 200, body: await actions.invoke(definition, input) };
    },
  });
}

/**
 * The unified input's `+` sources (specs/unified-input-voice/implementation-plan.md §3.3, slice K2; S-composer-source-call): the
 * Workbench document lists the `composer_source` actions the person can call here and calls one as they type. The bound client
 * carries the person's own authority and project; nothing here names a plugin. A plugin page has no way in (the page authority
 * lets it only its own routes), so a framed plugin never reads another owner's picks.
 *
 * - `sources` reads the directory now: a source turned off, uninstalled or no longer granted is not listed.
 * - `pick` reads it again and calls only the exact source the menu listed, else `composer.source_unavailable`; the source gets
 *   `query`, `limit` and the page's current object as `near` only when its kind is one of the source's own `subject_kinds`.
 * - The call carries the request's abort: a page that moved on (a newer query, the menu closed) closes the request, so a pick not
 *   started yet is not run and one under way gets the cancellation on its `caller.signal` (N42–N56: a late pick costs nothing).
 */
export async function handleComposerSourcesHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  actions: (signal: AbortSignal) => BoundActionClient,
  running: (release: RunningRelease) => Promise<RunningPluginText | null>,
): Promise<boolean> {
  if (url.pathname !== "/api/composer/sources" && url.pathname !== "/api/composer/pick") return false;
  if (request.method !== "POST") { sendMethodNotAllowed(response, ["POST"]); return true; }
  const left = new AbortController();
  const cancel = () => left.abort(new ActionError("actions.cancelled", "Request cancelled", { text_key: "common.error.cancelled" }));
  const closed = () => { if (!response.writableEnded) cancel(); };
  request.once("aborted", cancel);
  response.once("close", closed);
  try {
    const body = await readBody(request), client = actions(left.signal);
    const layer = body.layer === "plain" ? "plain" : "ai";
    const directory = await client.discover(), listed = directory.filter(view => isComposerSource(view, layer));
    if (url.pathname === "/api/composer/sources") {
      const sources = await Promise.all(listed.map(async view => ({
        capability_id: view.capability_id,
        provider_id: view.provider.provider_id,
        ...await composerSourceWords(view, running),
      })));
      sendJson(response, 200, { sources });
      return true;
    }
    const view = listed.find(one => isExactAction(one, body));
    if (!view) throw composerErrors.source_unavailable("Composer source unavailable", { key: "workbench.composer.error.source-unavailable" });
    const near = composerSourceNear(view, body.near, directory);
    const input: ComposerPickInput = { query: typeof body.query === "string" ? body.query : "", limit: typeof body.limit === "number" ? body.limit : 20, ...(near ? { near } : {}) };
    const definition = { capability_id: view.capability_id, provider_id: view.provider.provider_id, operation: view.operation, action: view.action };
    const picked = await client.invoke<ComposerPickInput, ComposerPickOutput>(definition, input);
    if (picked.items.some(item => !composerSourceOwns(view, item.ref.subject.kind, directory))) {
      throw composerErrors.source_unavailable("Source returned materials owned by another provider", { key: "common.error.unavailable" });
    }
    sendJson(response, 200, picked);
  } catch (error) {
    if (!response.destroyed) sendLocalWebRefusal(response, error);
  } finally {
    request.off("aborted", cancel);
    response.off("close", closed);
  }
  return true;
}

/**
 * The composer's start-up sweep (§3.4, UIC-10): the Workbench document sends its draft keys (no text), and gets back those whose
 * project is no longer in the Home, or whose plugin is no longer in its project. A project in the recycle bin can come back, so its
 * drafts wait for it; a catalog that cannot be read refuses the request, so none is named. Home drafts and the Workbench's own are not judged,
 * nor is a plugin the catalog does not know (`undefined`): its drafts go with the live `molis-work:plugins-changed` event when it
 * is removed. A key that is not a draft is never named. Reads only; nothing is written on the host.
 */
export async function handleComposerDraftsHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  home: { standing: (projects: readonly string[]) => Promise<ReadonlyMap<string, "live" | "recycled">>; reach: (project: string) => Promise<(plugin: string) => boolean | undefined> },
): Promise<boolean> {
  if (url.pathname !== "/api/composer/drafts/sweep") return false;
  if (request.method !== "POST") { sendMethodNotAllowed(response, ["POST"]); return true; }
  try {
    const body = await readBody(request), judges = new Map<string, (plugin: string) => boolean | undefined>();
    const drafts = (Array.isArray(body.keys) ? body.keys : []).slice(0, COMPOSER_SWEEP_LIMIT).flatMap(key => {
      const place = typeof key === "string" ? parseComposerDraftKey(composerDraftInner(key) ?? "") : null;
      return place && place.project !== "home" ? [{ key: key as string, place }] : [];
    });
    const standing = await home.standing([...new Set(drafts.map(({ place }) => place.project))]);
    const remove: string[] = [];
    for (const { key, place } of drafts) {
      if (!standing.has(place.project)) { remove.push(key); continue; }
      if (standing.get(place.project) === "recycled" || place.install === "workbench") continue;
      if (!judges.has(place.project)) judges.set(place.project, await home.reach(place.project));
      if (judges.get(place.project)!(place.install) === false) remove.push(key);
    }
    sendJson(response, 200, { remove });
  } catch (error) {
    sendLocalWebRefusal(response, error);
  }
  return true;
}

/** A source the person can call now in this layer: declared as one, offered to them and available. */
function isComposerSource(view: ActionView, layer: "ai" | "plain"): boolean {
  const declared = view.action.composer_source;
  return Boolean(declared?.layers.includes(layer)) && view.availability.available && view.action.audiences.includes("user")
    && view.action.input_type === COMPOSER_PICK_INPUT_TYPE && view.action.output_type === COMPOSER_PICK_OUTPUT_TYPE;
}

/** The page's object, only when its kind is the source's own: a source never learns which object of another owner the page shows. */
function composerSourceNear(view: ActionView, near: unknown, directory: readonly ActionView[]): ActionSubject | undefined {
  if (!near || typeof near !== "object") return undefined;
  const subject = near as ActionSubject & { plugin_id?: unknown };
  if (typeof subject.plugin_id !== "string" || subject.plugin_id !== view.provider.plugin_id) return undefined;
  return typeof subject.kind === "string" && composerSourceOwns(view, subject.kind, directory) ? { kind: subject.kind, id: subject.id } : undefined;
}

/** The same directory proves ownership for both the page's near object and each returned pick. */
function composerSourceOwns(view: ActionView, kind: string, directory: readonly ActionView[]): boolean {
  if (!view.action.subject_kinds.includes(kind)) return false;
  const readers = directory.filter(one => isSubjectReader(one.action) && one.action.subject_kinds.includes(kind));
  const owners = new Set(readers.map(one => one.provider.provider_id));
  return owners.size === 1 && owners.has(view.provider.provider_id) && readers.some(one => one.availability.available);
}

/**
 * A source's words in the page's language, from the running release that provides it, as the plugin directory takes a plugin's name:
 * the provider is the plugin's directory name and the title its `title_text`, both from that release's own language files. Built-in,
 * installed or run with `molis-work plugin dev` alike. A provider no running release backs, or a release whose Manifest does not
 * declare this very source, shows the provider's and the declaration's own words.
 */
async function composerSourceWords(view: ActionView, running: (release: RunningRelease) => Promise<RunningPluginText | null>): Promise<{ provider: string; title: string }> {
  const declared = view.action.composer_source!, original = { provider: view.provider.title, title: declared.title };
  const pluginId = view.provider.plugin_id;
  const release = view.provider.kind === "plugin" && pluginId ? await running({ plugin_id: pluginId, ...(view.provider.plugin_install_id ? { install_id: view.provider.plugin_install_id } : {}) }) : null;
  const manifest = release?.manifest;
  const declares = manifest?.actions?.some(definition => definition.capability_id === view.capability_id
    && definition.action.composer_source?.title === declared.title && JSON.stringify(definition.action.composer_source.title_text) === JSON.stringify(declared.title_text));
  if (!release || !manifest || !declares) return original;
  const resolve = directoryWordResolver(release.reader), ref = tryOwnedTextRef(declared.title_text, pluginTextOwner(manifest));
  return { provider: pluginNameWords(manifest, resolve).name, title: ref && "key" in ref ? resolve(ref, declared.title) : declared.title };
}

/** The longest object id the route takes, in Unicode code points; a longer one is refused, never cut (a cut id names another object). */
const SUBJECT_ID_LIMIT = 256;
/** A plugin that is not there to answer, or no longer offers the read, gives nothing; any other failure is the page's to show. */
const SUBJECT_CONTEXT_ABSENT = new Set(["actions.forbidden", "actions.plugin_disabled", "actions.missing", "actions.provider_changed"]);

export interface SubjectContextPorts {
  /** The running owners of the plugins the project shows, in the order the Host lists its plugins. */
  readonly owners: () => Promise<readonly RuntimeStageOwner[]>;
  /** The person's client for exactly that owner's one read, carrying only that action's permissions (`bindLocalWebAction`). */
  readonly bind: (action: ActionDefinition, owner: RuntimeStageOwner, signal: AbortSignal) => BoundActionClient;
}

function requestedSubjectContext(url: URL): { kind: UiSubjectContextKind; id: string } {
  const kinds = url.searchParams.getAll("kind"), ids = url.searchParams.getAll("id");
  if ([...url.searchParams.keys()].some(name => name !== "kind" && name !== "id") || kinds.length !== 1 || ids.length !== 1) {
    throw new ActionError("actions.input_invalid", "Expected a single subject kind and ID", { text_key: "common.error.invalid" });
  }
  const kind = kinds[0]!, id = ids[0]!;
  if (!isUiSubjectContextKind(kind)) throw new ActionError("actions.input_invalid", "Invalid subject kind", { text_key: "common.error.invalid" });
  if (!id.trim() || [...id].length > SUBJECT_ID_LIMIT) throw new ActionError("actions.input_invalid", "Invalid subject ID length", { text_key: "common.error.invalid" });
  return { kind, id };
}

/** One owner's text about the object, read as the person through the owner's own declared read; null when it keeps none. */
async function subjectOwnerText(owner: RuntimeStageOwner, kind: UiSubjectContextKind, id: string, ports: SubjectContextPorts, signal: AbortSignal): Promise<string | null> {
  const action = subjectContextAction(owner.entry.manifest, kind);
  if (!action) return null;
  try {
    const { client, pinned } = await pinOwnerRead(owner, action, (declared, bound) => ports.bind(declared, bound, signal));
    const answer = await client.invoke(pinned, subjectContextInput(kind, id));
    owner.assertCurrent();
    return subjectContextText(answer);
  } catch (error) {
    if (error instanceof ActionError && SUBJECT_CONTEXT_ABSENT.has(error.code)) return null;
    throw error;
  }
}

/**
 * The text each plugin the project shows keeps about one object (GAS-01), from the read its Manifest declares in `ui.subject_context`,
 * called as the person in the project with only that action's permissions and with exactly the object's id. No plugin is named here, and
 * nothing is delegated: the reads keep the person's own `user` audience, so an Agent, workflow, MCP client or plugin page never gets the
 * text this way (plugin pages are refused this path by `PluginPageAuthority.bind`).
 */
export async function handleSubjectContextHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: SubjectContextPorts): Promise<boolean> {
  if (request.method !== "GET" || url.pathname !== SUBJECT_CONTEXT_PATH) return false;
  const abort = new AbortController();
  const disconnected = () => { if (!response.writableEnded) abort.abort(new ActionError("actions.cancelled", "Subject context read cancelled", { text_key: "common.error.cancelled" })); };
  request.once("aborted", disconnected);
  response.once("close", disconnected);
  try {
    const { kind, id } = requestedSubjectContext(url);
    const contexts: Array<SubjectContextAnswer["contexts"][number]> = [];
    for (const owner of await ports.owners()) {
      abort.signal.throwIfAborted();
      const text = await subjectOwnerText(owner, kind, id, ports, abort.signal);
      if (text) contexts.push({ plugin_id: owner.entry.manifest.plugin_uuid, source_context: text });
    }
    abort.signal.throwIfAborted();
    const answer: SubjectContextAnswer = { contexts };
    response.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    response.end(JSON.stringify(answer));
  } catch (error) {
    const refusal = localizeActionErrorResponse(error);
    writeLocalJson(response, refusal.status, refusal.body);
  } finally {
    request.off("aborted", disconnected);
    response.off("close", disconnected);
  }
  return true;
}

function documentData(version: ArtifactVersionRecord) {
  // The payload is the version's body, read from the 成果库's store for the version (batch 111-3b); a version without it shows none.
  if (!isImportedDocumentVersion(version) || version.availability !== "available") return;
  const payload = version.payload;
  if (!isRecord(payload) || typeof payload.content !== "string") return;
  const source = safeExternalHref(payload.source_url);
  return {
    content: payload.content,
    ...(source ? { source_url: source } : {}),
    warnings: importedDocumentWarnings(version).map(warning => say.text(warning)),
  };
}

export function stageArtifact(view: SubjectArtifactEmbed["view"], typeTitle?: string): UiStageArtifact {
  const version_uuid = view.requested!.version_uuid;
  const selected = view.selected;
  if (!selected) return { version_uuid };
  const document = documentData(selected);
  const reason = view.compatibility?.reason;
  const notice = reason === "artifact_unavailable" ? t.text("workbench.browser-ui.version-s-content-unavailable-its-reference-source-information")
    : reason === "artifact_archived" ? t.text("workbench.browser-ui.version-archived-its-history-retained-but-not-offered")
    : document ? t.text("workbench.browser-ui.document-version-saved-import-later-changes-source-not")
    : reason === "consumer_missing" ? t.text("workbench.browser-ui.no-compatible-plugin-open-version-inspect-its-information")
    : t.text("workbench.browser-ui.pinned-version-later-changes-original-do-not-change");
  const { artifact_id, title, version, created_at } = selected;
  const unavailable_reason = artifactReasonText(selected);
  return {
    version_uuid,
    selected: {
      artifact_id,
      title,
      version,
      created_at,
      type_title: typeTitle ?? t.text(isImportedDocumentVersion(selected) ? "workbench.browser-ui.imported-file-type" : "workbench.browser-ui.other-type"),
      notice,
      ...(unavailable_reason ? { unavailable_reason } : {}),
      ...(document ? { document } : {}),
    },
  };
}

function stageArtifactLink({ view, proposal }: SubjectArtifactEmbed): UiStageArtifactLink {
  const selected = view.selected;
  return {
    version_uuid: view.requested!.version_uuid,
    proposed: proposal,
    version: selected?.version ?? null,
    title: selected?.title ?? null,
    state: !selected ? "missing" : selected.availability !== "available" ? "unavailable" : selected.lifecycle_state === "archived" ? "archived" : "available",
    reason: selected ? artifactReasonText(selected) : null,
  };
}

/** The bound action is read as the requesting stage. Only linked versions are exposed, never the result library. */
export async function stageArtifacts(
  subject_id: string,
  actions: BoundActionClient,
  readDisplay: ReadArtifactDisplay,
  projectId: string | undefined,
  home: string | undefined,
): Promise<UiStageArtifactContext> {
  try {
    const supported_types = declaredArtifactTypes(artifactProducerSources(projectId, home));
    const { embeds } = await lookingForArea(() => actions.invoke(artifactsActions.subjectEmbeds, { subject_id, supported_types }));
    const linked = embeds.filter(entry => entry.view.requested), outputs = linked.filter(entry => entry.relationship === "output");
    const delivered = outputs.filter(entry => !entry.proposal);
    const labels = await readDisplay(delivered.flatMap(({ view }) => view.selected ? [view.selected] : []));
    const items = delivered.map(({ view }) => stageArtifact(view, view.selected ? labels(view.selected)?.title : undefined));
    return { subject_id, outputs: items.length, items, proposed_outputs: outputs.filter(entry => entry.proposal).map(stageArtifactLink),
      inputs: linked.filter(entry => entry.relationship === "input").map(stageArtifactLink) };
  } catch (error) {
    if (!(error instanceof ActionError) || !["actions.plugin_disabled", "actions.forbidden", "actions.missing"].includes(error.code)) throw error;
    return { subject_id, outputs: 0, items: [], proposed_outputs: [], inputs: [], unavailable: localizeWebErrorMessage(error, "common.error.unavailable") };
  }
}
