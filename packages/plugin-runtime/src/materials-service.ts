import { platformRefusal } from "./lifecycle.js";
import { ActionError, defineErrorCodes, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialSourceContent, PluginLocalPageRequest, PluginManifest, PluginMaterialDocumentsRequest, PluginMaterialRequest, PluginMaterialSourceRequest, PluginMaterialsClient, PluginOriginalContent, PluginOriginalRangeContent, PluginOriginalRangeRequest, PluginOriginalRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ConversationAttachment, ConversationAttachmentContent, ConversationAttachmentRequest, ConversationAttachmentUploadRequest, MaterialExtractorEntry, MaterialExtractorQuery, MaterialDocumentBatch, MaterialExtraction, MaterialSource, MaterialUpload } from "@molis-ai/molis-work-contracts/services/materials";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { currentPluginAction, inPluginInstance, pluginInvocationReadOnly, type PluginInstance } from "./action-scope.js";

const errors = defineErrorCodes("plugin", {
  materials_action_required: "forbidden", materials_permission_undeclared: "forbidden", materials_action_not_concurrent: "forbidden",
  materials_original_key_invalid: "invalid", materials_original_not_offered: "forbidden", materials_domains_invalid: "invalid",
});

interface OriginalDispatch extends PluginMaterialsDispatch {
  /** Final check of this exact registration, after the last asynchronous caller check. */
  onDelivery(check: () => void): void;
}

export interface PluginMaterialsDispatch extends PluginMaterialRequest {
  readonly signal: AbortSignal;
  /** Exact host names a source read may contact, when the caller narrowed it; `undefined` allows every public host. */
  readonly allowedDomains?: readonly string[];
  /** Recheck immediately before a network request or native extraction effect. */
  beforeEffect(): Promise<void>;
}
/**
 * Whose registration an original file belongs to: the plugin, its installation, the project its activation runs in, and the key the
 * plugin chose for its own record. An installation's id is the same in every project, so the project is what keeps one project's
 * registrations from another's; a Home-level activation has none (`null`), and its registrations are the same in every project.
 */
export interface PluginOriginalFileKey {
  readonly plugin_id: string;
  readonly install_id: string;
  readonly project_id: string | null;
  readonly record_key: string;
}
/**
 * Host-owned extraction and bounded public transport; no plugin code chooses the implementation or cache directory.
 * A member the Host does not provide is a method the client does not have, whatever the Manifest declares.
 */
export interface PluginMaterialsPort {
  extractors?(file?: MaterialExtractorQuery): readonly MaterialExtractorEntry[];
  extract(source: MaterialSource, options: PluginMaterialsDispatch): Promise<MaterialExtraction>;
  readSource(url: string, options: PluginMaterialsDispatch, caller: ActionExecutionContext): Promise<MaterialSourceContent>;
  readDocuments(files: readonly MaterialUpload[], options: PluginMaterialsDispatch): Promise<MaterialDocumentBatch>;
  /** Whether `extract` can read an image's text now. Reads nothing; asked outside any action. */
  imageTextAvailable?(): boolean;
  /** Recognition language tags reported by the on-device OCR engine. */
  ocrLanguages?(): Promise<readonly string[]>;
  readLocalPage?(url: string, options: PluginMaterialsDispatch): Promise<MaterialExtraction>;
  /** `path` is what the Host's entry offered this request; the port stores its real path under `key`. */
  claimOriginal?(key: PluginOriginalFileKey, path: string, options: PluginMaterialsDispatch): Promise<void>;
  readOriginal?(key: PluginOriginalFileKey, options: OriginalDispatch & { readonly maxBytes?: number }): Promise<Uint8Array>;
  releaseOriginal?(key: PluginOriginalFileKey, options: PluginMaterialsDispatch): Promise<void>;
  /** Keeps a file the person brought into this installation's conversation, as its attachment in its project (`ConversationAttachment`). */
  attach?(owner: PluginAttachmentOwner, upload: MaterialUpload, options: PluginMaterialsDispatch & Pick<ConversationAttachmentUploadRequest, "expected_kind">): Promise<ConversationAttachment>;
  /** One of this installation's attachments in its project, read back; any other is not found. */
  readAttachment?(owner: PluginAttachmentOwner, ref: MaterialRef, request: ConversationAttachmentRequest, options: PluginMaterialsDispatch): Promise<ConversationAttachmentContent>;
  /** One part of the registered file, with the file's size and an opaque revision (PluginOriginalRangeRequest); the Host checks the bounds. */
  readOriginalRange?(key: PluginOriginalFileKey, options: OriginalDispatch & Pick<PluginOriginalRangeRequest, "offset" | "length" | "revision">): Promise<PluginOriginalRangeContent>;
}
/** Whose conversation attachments these are: the plugin's installation and the project its activation runs in (`null`: the Home). */
export interface PluginAttachmentOwner {
  readonly plugin_id: string;
  readonly install_id: string;
  readonly project_id: string | null;
}
export interface PluginMaterialsGate extends PluginInstance {
  /** The project this activation runs in, from the Host's start list; `null` for a Home-level activation. */
  readonly project_id: string | null;
  assertActive(): void;
  requireGrant(permission: string): void;
}

/** Exact lowercase DNS names, each once: a list a reader can compare a host name against as it is (no arbitrary business count cap, A5-1). */
function allowedDomainList(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.length || new Set(value).size !== value.length
    || value.some(item => typeof item !== "string" || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/.test(item))) {
    throw errors.materials_domains_invalid("Allowed domains must be unique valid lowercase hostnames", { key: "common.error.invalid" });
  }
  return Object.freeze([...value as string[]]);
}

/** A plugin's own record key: a short, printable name. The Host stores it as given, so its shape is settled here, once. */
function originalRecordKey(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 200 || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw errors.materials_original_key_invalid("Invalid original file record key", { key: "common.error.invalid" });
  }
  return value;
}

/** Bind authority from the actual running action, never a caller-shaped business argument. */
export function createPluginMaterialsClient(manifest: Pick<PluginManifest, "plugin_uuid" | "permissions">, port: PluginMaterialsPort, gate: PluginMaterialsGate): PluginMaterialsClient {
  async function run<T>(permission: string, request: PluginMaterialRequest & Pick<PluginMaterialSourceRequest, "allowedDomains">, invoke: (options: PluginMaterialsDispatch, caller: ActionExecutionContext) => Promise<T>, writes = false): Promise<T> {
    const scope = currentPluginAction();
    if (!scope || !inPluginInstance(scope, gate)) throw errors.materials_action_required("Materials require an action of this plugin", { key: "common.error.forbidden" });
    if (writes && pluginInvocationReadOnly(scope)) throw new ActionError("actions.forbidden", "A read-only query cannot modify materials", { text_key: "common.error.forbidden" });
    const { definition, caller } = scope;
    if (!definition.action.permissions.includes(permission)) throw errors.materials_permission_undeclared(`Action ${definition.capability_id} does not declare ${permission}`, { key: "common.error.forbidden" });
    if (definition.action.scheduling !== "concurrent") throw errors.materials_action_not_concurrent("Reading materials requires a concurrent action", { key: "common.error.forbidden" });
    if (!caller.permissions.includes(permission)) throw new ActionError("actions.forbidden", "Caller lacks access to materials", { text_key: "common.error.forbidden" });
    const allowedDomains = allowedDomainList(request.allowedDomains);
    const { signal: requested, startPage, slidePreview, timeoutMs, textFormat, pdfMode } = request;
    const limits = request.limits && { ...request.limits };
    const ocrLanguages = Array.isArray(request.ocrLanguages) ? [...request.ocrLanguages] : request.ocrLanguages;
    // Use `scope.signal` (merged caller + activation/revocation signal, C-09), never raw `caller.signal`.
    const signal = AbortSignal.any([scope.signal, requested].filter(item => item !== undefined));
    const current = () => {
      // Caller/request abort first, then the instance's own error (SHF-IO-S05 / RAC-27), then activation revocation (`scope.signal`, C-09).
      caller.signal?.throwIfAborted();
      requested?.throwIfAborted();
      gate.assertActive();
      gate.requireGrant(permission);
      scope.signal?.throwIfAborted();
    };
    const beforeEffect = async () => { current(); await caller.beforeEffect(); current(); };
    await beforeEffect();
    let result: T;
    try {
      result = await invoke({ signal, beforeEffect, limits, startPage, slidePreview, timeoutMs, textFormat, pdfMode, ocrLanguages, ...(allowedDomains ? { allowedDomains } : {}) }, caller);
    } catch (error) {
      if (scope.signal?.aborted && !caller.signal?.aborted && !requested?.aborted) current();
      throw error;
    }
    await beforeEffect();
    return result;
  }
  async function originalRead<T>(signal: AbortSignal | undefined, invoke: (options: OriginalDispatch) => Promise<T>): Promise<T> {
    let check: (() => void) | undefined;
    const result = await run("materials:original", { signal }, options => invoke({ ...options, onDelivery: verify => { check = verify; } }));
    check?.();
    return result;
  }
  const originalKey = (record_key: unknown): PluginOriginalFileKey => ({ plugin_id: manifest.plugin_uuid, install_id: gate.install_id, project_id: gate.project_id, record_key: originalRecordKey(record_key) });
  const attachmentOwner = (): PluginAttachmentOwner => ({ plugin_id: manifest.plugin_uuid, install_id: gate.install_id, project_id: gate.project_id });
  return Object.freeze({
    extract: async (source: MaterialSource, request: PluginMaterialRequest = {}) => {
      // Keep the handle itself: a remote stream is identified by its owning worker.
      const selected = { file_name: source?.file_name, blob: source?.blob };
      return run("materials:read", request, options => port.extract(selected, options));
    },
    readDocuments: async (files: readonly MaterialUpload[], request: PluginMaterialDocumentsRequest = {}) => {
      const selected = Array.isArray(files) ? files.map(item => ({ file_name: item?.file_name, data_base64: item?.data_base64 })) : files;
      return run("materials:read", request, options => port.readDocuments(selected, options));
    },
    // A fact about the machine, not about a material: no action, nothing read, nothing written. The permission service is still asked.
    ...(port.extractors ? { extractors: (file?: MaterialExtractorQuery) => {
      gate.assertActive(); gate.requireGrant("materials:read");
      return port.extractors!(file);
    } } : {}),
    ...(port.imageTextAvailable ? { imageTextAvailable: () => {
      gate.assertActive(); gate.requireGrant("materials:read");
      return port.imageTextAvailable!();
    } } : {}),
    ...(port.ocrLanguages ? { ocrLanguages: async () => {
      gate.assertActive(); gate.requireGrant("materials:read");
      const languages = await port.ocrLanguages!();
      gate.assertActive(); gate.requireGrant("materials:read");
      return languages;
    } } : {}),
    // A conversation attachment is this installation's, in this project: the owner comes from the activation, never from an argument. Only the
    // file's name and bytes are taken from one: nothing else a plugin writes there, a place on disk least of all, reaches the Host.
    ...(port.attach ? { attach: async (upload: MaterialUpload, request: ConversationAttachmentUploadRequest = {}) => {
      const file = { file_name: upload?.file_name, data_base64: upload?.data_base64 }, { signal, expected_kind } = request;
      return run("materials:read", { signal }, options => port.attach!(attachmentOwner(), file, { ...options, expected_kind }), true);
    } } : {}),
    ...(port.readAttachment ? { readAttachment: async (ref: MaterialRef, request: ConversationAttachmentRequest) => {
      const selected = structuredClone(ref), as = request?.as === "image" ? "image" : "text";
      return run("materials:read", { signal: request?.signal }, options => port.readAttachment!(attachmentOwner(), selected, { as }, options));
    } } : {}),
    readSource: (url: string, request: PluginMaterialRequest & Pick<PluginMaterialSourceRequest, "allowedDomains"> = {}) =>
      run("materials:fetch", request, (options, caller) => port.readSource(url, options, caller)),
    ...(port.readLocalPage ? { readLocalPage: (url: string, request: PluginLocalPageRequest = {}) =>
      run("materials:fetch_local", { signal: request.signal }, options => port.readLocalPage!(url, options)) } : {}),
    ...(port.claimOriginal ? { claimOriginal: async (record_key: string) => {
      const key = originalKey(record_key);
      await run("materials:original", {}, async (options, caller) => {
        // Only the person's own operation, through the Host's entry of this installation, can have offered a file: a call a plugin made
        // itself (a dependency call, a timer, another installation's route) carries none, and no argument can supply one.
        const offered = caller.original_file;
        if (caller.audience !== "user" || !offered || offered.install_id !== gate.install_id) {
          throw platformRefusal(errors.materials_original_not_offered("No original file was offered to this plugin for the current operation", { key: "workbench.plugin-runtime.error.original-not-offered" }));
        }
        await port.claimOriginal!(key, offered.path, options);
      }, true);
    } } : {}),
    ...(port.readOriginal ? { readOriginal: async (record_key: string, request: PluginOriginalRequest = {}): Promise<PluginOriginalContent> => {
      const key = originalKey(record_key), { signal, maxBytes } = request;
      return { bytes: await originalRead(signal, options => port.readOriginal!(key, { ...options, maxBytes })) };
    } } : {}),
    ...(port.readOriginalRange ? { readOriginalRange: async (record_key: string, request: PluginOriginalRangeRequest): Promise<PluginOriginalRangeContent> => {
      const key = originalKey(record_key), { offset, length, revision } = request;
      return originalRead(request.signal, options => port.readOriginalRange!(key, { ...options, offset, length, revision }));
    } } : {}),
    ...(port.releaseOriginal ? { releaseOriginal: async (record_key: string) => {
      const key = originalKey(record_key);
      await run("materials:original", {}, options => port.releaseOriginal!(key, options), true);
    } } : {}),
  });
}
