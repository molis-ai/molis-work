import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { logPreviewFailure, localizeActionErrorResponse, localizeWebErrorMessage, pluginRefusalWords, readErrorWord, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import {
  ActionError, SUBJECT_CONTEXT_TYPE, SUBJECT_REFERENCE_TYPE, isArtifactPreviewAction, isFileContentSource, isFileEntriesSource,
  type ActionSubjectContext, type ActionView, type FileContent, type FileEntriesPage,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { writeNativePluginJsonResponse } from "./native-plugin-http.js";
import { projectActionLocaleReaders } from "./web-capabilities.js";
import { sendLocalWebRefusal } from "./web-http.js";
import { localWebActionContext } from "./local-web-actions.js";
import { LOCAL_OWNER_PERMISSIONS, MATERIALS_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import { matchingActions } from "./local-host-types.js";
import { projectArtifactDeclaration } from "./declared-types.js";
import { hostSurfaceByManifestId } from "./host-surfaces.js";
import { ARTIFACT_SUBJECT_KIND, parseArtifactSubjectId, type ArtifactReference, type ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ARTIFACTS_PROVIDER_ID, artifactsActions } from "@molis-ai/molis-work-module-artifacts";

const artifactsRead = { capability_id: artifactsActions.read.capability_id, provider_id: ARTIFACTS_PROVIDER_ID };

/**
 * The side panel's file tab (specs/archive/side-panel P3): the file sources plugins declare in this project, their entries,
 * and one file's preview — all read through the shared action directory as the local person, so a source the person
 * cannot read, or a plugin turned off here, is simply not there. Nothing is copied or cached on the Host.
 */
interface SideFilesPorts {
  readonly localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects;
  readonly reference: LocalHostProjectReference;
  /** The plugins this project shows (project ids): a hidden one's files are not listed, like its page. */
  readonly shownPlugins?: () => Promise<ReadonlySet<string>>;
}

const referenceOf = (view: ActionView) => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id });
const sourceId = (view: ActionView) => `${view.provider.provider_id}|${view.capability_id}`;
const isReader = ({ action }: Pick<ActionView, "action">) => action.input_type === SUBJECT_REFERENCE_TYPE && action.output_type === SUBJECT_CONTEXT_TYPE;
const RAW_TYPES = new Set(["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);
const textual = (mediaType: string) => /^text\/|\/(json|xml|yaml|javascript|typescript|x-sh)$|\+(json|xml)$/u.test(mediaType);

/** Whitelist only the FileContent contract fields; never forward untrusted plugin-supplied fields like `url` or `raw` (C-05/C-10). */
function safeFileContent(raw: unknown): FileContent | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Partial<FileContent>;
  if (!record.subject || typeof record.subject !== "object" || Array.isArray(record.subject)) return null;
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
  };
}

/**
 * The owner's preview of one 成果 version, or null to fall back to the 成果库's own reading of it. The version is read through the 成果库 as the
 * person (`read`), so one whose body the 成果库 keeps in the store comes with that body, as the owner's preview expects it (batch 111-3b).
 */
async function ownerPreview(subjectId: string, views: readonly ActionView[], invoke: (view: ActionView, input: unknown) => Promise<unknown>,
  read: (reference: ArtifactReference) => Promise<ArtifactVersionRecord | null>, ports: SideFilesPorts): Promise<FileContent | null> {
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

const described = (view: ActionView) => ({ id: sourceId(view), plugin_id: view.provider.plugin_id ?? view.provider.provider_id, title: view.action.title,
  kinds: view.action.file_source!.kinds });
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
      return { ...described(view), state: "failed" as const, error: localizeWebErrorMessage(error, "common.error.unavailable"), code: (error as { code?: string })?.code ?? "" };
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
    const client = ports.localHost.actionClient(ports.reference);
    const preview = route === "content" || route === "raw";
    const discovered = await matchingActions(client, caller, ({ action }) => isFileEntriesSource(action)
      || preview && (isFileContentSource(action) || isReader({ action }) || kind === ARTIFACT_SUBJECT_KIND && isArtifactPreviewAction(action)));
    const shown = await ports.shownPlugins?.();
    const hiddenHere = ({ provider }: ActionView) => {
      if (!shown || provider.kind !== "plugin") return false;
      const id = provider.plugin_id;
      return !id || (!hostSurfaceByManifestId(id) && !shown.has(id));
    };
    const views = discovered.filter(view => !hiddenHere(view));
    const listed = views.filter(view => isFileEntriesSource(view.action) && view.action.file_source?.kinds.length);
    const sources = listed.filter(view => view.availability.available);
    if (route === "sources") {
      if (url.searchParams.get("first_pages") === "1") { json(200, { sources: await firstPages(ports, listed, view => client.invoke(caller, referenceOf(view), FIRST_PAGE)) }); return true; }
      json(200, { sources: sources.map(described) });
      return true;
    }
    const source = sources.find(view => sourceId(view) === sourceKey);
    if (!source) throw unknownSource();
    if (route === "entries") {
      const cursor = url.searchParams.get("cursor");
      const page = await client.invoke(caller, referenceOf(source), { cursor: cursor || null, limit: 500 }) as FileEntriesPage;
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
    const owned = kind === ARTIFACT_SUBJECT_KIND ? await ownerPreview(id, views, (view, input) => client.invoke(caller, referenceOf(view), input),
      async reference => (await client.invoke(caller, artifactsRead, { reference }) as { selected: ArtifactVersionRecord | null }).selected, ports) : null;
    if (owned && route !== "raw") { json(200, { content: owned, via: "owner" }); return true; }
    // The owner's preview of a 成果 also gives the frame its bytes (an imported PDF in the side panel), under the same rule as below.
    if (owned) return sendRaw(owned);
    const content = views.find(view => isFileContentSource(view.action) && view.availability.available && view.provider.provider_id === provider
      && view.action.file_source?.kinds.some(entry => entry.kind === kind));
    if (content) {
      const file = safeFileContent(await client.invoke(caller, referenceOf(content), { subject: { kind, id } }));
      if (!file) {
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
    const context = await client.invoke(caller, referenceOf(reader), { subject_id: id }) as ActionSubjectContext;
    const mediaType = url.searchParams.get("media_type") ?? "";
    const file: FileContent = { subject: context.subject, revision: context.revision, title: context.title,
      media_type: textual(mediaType) ? mediaType : "text/plain", encoding: "utf8", data: context.content, truncated: !!context.truncated };
    json(200, { content: file, via: "reader" });
    return true;
  } catch (error) {
    if (error instanceof ActionError) {
      const refused = localizeActionErrorResponse(error);
      json(/not_found$/u.test(error.code) ? 404 : refused.status, refused.body);
      return true;
    }
    sendLocalWebRefusal(response, error);
    return true;
  }
}
