import { catalogLabel } from "./integration-declarations.js";
import type { IncomingMessage } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { readOriginalText } from "./artifact-original-text.js";
import { readMaterialHtml } from "./material-extraction.js";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  documentErrors, importArtifactDocument, stageArtifactOriginal,
  type ArtifactDocumentImportPorts, type ArtifactDocumentSourceOffer, type OfferedOriginal,
} from "@molis-ai/molis-work-module-artifacts";
import { resolveConfiguredHome } from "./product-home.js";
import { listConnectorConnectionViews, resolveApiConnection, withAccount } from "./connectors/access.js";
import { withConnectorConnections, withConnectorRequest } from "./connectors/store.js";
import { homeIntegrationRegistry } from "./integration-registry.js";
import { readErrorWord } from "./ui-error-words.js";

/**
 * What the Host's side of the document import refuses: reading the request, the HTML file and the connected service. Every code is
 * `artifacts.document.<reason>`, the family the plugin declares the rest of (`documentErrors`, which the too-large request below also raises);
 * what is wrong with the request is `invalid`, as the 422s that stood for the connection were.
 */
const artifactImportErrors = defineErrorCodes("artifacts.document", {
  request_invalid: "invalid",
  request_aborted: "invalid",
  html_invalid: "invalid",
  connection_revoked: "invalid",
  connection_required: "invalid",
  credentials_unavailable: "invalid",
  driver_unavailable: "unavailable",
});

/** Why a declared document_import source cannot read documents in this partition right now (BL-1003). */
export interface DocumentImportProblem {
  readonly code: string;
  readonly reason: string;
  readonly text_key: string;
}

function documentReaderProblem(
  registry: Awaited<ReturnType<typeof homeIntegrationRegistry>>,
  integrationId: string,
  partitionId: string,
  locale?: string | null,
): DocumentImportProblem | null {
  try {
    const provider = registry.accountRead("documents", integrationId, partitionId);
    provider.current();
    if (!provider.scope.requestService) {
      return { code: "artifacts.document.driver_unavailable", text_key: "common.error.unavailable", reason: readErrorWord("common.error.unavailable", locale) };
    }
    return null;
  } catch (error) {
    if (error instanceof ActionError && error.code === "plugin.grant_denied") {
      return { code: "plugin.grant_denied", text_key: "common.error.forbidden", reason: readErrorWord("common.error.forbidden", locale) };
    }
    return { code: "artifacts.document.driver_unavailable", text_key: "common.error.unavailable", reason: readErrorWord("common.error.unavailable", locale) };
  }
}

/**
 * List only providers that can answer in the importing partition, together with whether an actual readable
 * implementation and `connections:use` grant are present now (BL-1003). A registry failure fails the call.
 */
export async function documentImports(home: string, partitionId: string, locale?: string | null) {
  const registry = await homeIntegrationRegistry(home);
  return Object.fromEntries(registry.listIntegrations("document_import", partitionId).map(entry => [entry.declaration.document_source!,
    {
      id: entry.declaration.integration_id,
      service: entry.declaration.service_id,
      methods: entry.declaration.connection_methods as readonly string[],
      problem: documentReaderProblem(registry, entry.declaration.integration_id, partitionId, locale),
    }]));
}

/** The sources a person can pick, with the name each was declared with: its own, or its service's. */
export async function documentImportOffers(home: string, partitionId: string, locale?: string | null): Promise<ArtifactDocumentSourceOffer[]> {
  const registry = await homeIntegrationRegistry(home), services = registry.connectionServices();
  return registry.listIntegrations("document_import", partitionId).flatMap(({ declaration }) => {
    const service = services.find(item => item.declaration.service_id === declaration.service_id);
    if (!service) return [];
    const problem = documentReaderProblem(registry, declaration.integration_id, partitionId, locale);
    return [{
      source: declaration.document_source!,
      service_id: declaration.service_id,
      ...catalogLabel(service, declaration.title),
      ...(problem ? { problem: { code: problem.code, text_key: problem.text_key, reason: problem.reason } } : {}),
    }];
  });
}

type ConnectionView = ReturnType<typeof listConnectorConnectionViews>[number];
const readsWith = (row: ConnectionView, entry: { service: string; methods: readonly string[] }) =>
  row.service_id === entry.service && entry.methods.includes(row.auth_method);

export async function documentImportConnections(home: string, partitionId: string) {
  const imports = Object.values(await documentImports(home, partitionId)).filter(entry => entry.problem === null);
  return listConnectorConnectionViews(home).filter(row => imports.some(entry => readsWith(row, entry)));
}
export async function documentImportConnectionStatus(home: string, partitionId: string): Promise<Record<string, boolean>> {
  const imports = await documentImports(home, partitionId), connections = listConnectorConnectionViews(home);
  return Object.fromEntries(Object.entries(imports).map(([source, entry]) => [
    source,
    entry.problem === null && connections.some(row => readsWith(row, entry) && row.state === "connected"),
  ]));
}

export async function importLocalArtifactDocument(input: Record<string, unknown>, ports: Omit<ArtifactDocumentImportPorts, "readExternal" | "readHtml" | "offered"> & {
  /**
   * The file the person gave the Host for this import (`ActionCallContext.original_file`, checked by the caller: the person's own call,
   * offered to the 成果库), read here and, over the inline size, kept in the 成果库's store. Never read from the input.
   */
  offeredPath?: string;
  beforeDispatch?(): void | Promise<void>;
}) {
  const home = resolveConfiguredHome();
  let checkReader: (() => void) | undefined;
  let usedConnection: string | undefined;
  let usedRevision: string | undefined;
  const assertConnection = () => {
    checkReader?.();
    if (!usedConnection) return;
    const active = withConnectorConnections(home, store => { const row = store.require(usedConnection!); return store.state(row) === "connected" && row.updated_at === usedRevision; }, "required");
    if (!active) throw artifactImportErrors.connection_revoked("读取期间连接已断开或改变，请重新授权后导入");
  };
  const offered = ports.offeredPath ? await offeredOriginal(home, ports.projectId, ports.offeredPath, ports.signal) : undefined;
  let cachedImports: ReturnType<typeof documentImports> | undefined;
  const loadImports = () => (cachedImports ??= documentImports(home, ports.projectId));
  return importArtifactDocument(input, {
    ...ports,
    externalSources: ports.externalSources ?? (async () => Object.keys(await loadImports())),
    ...offered ? { offered } : {},
    async beforeSave() {
      await ports.beforeSave?.();
      ports.signal?.throwIfAborted();
      assertConnection();
    },
    async readHtml(html) {
      try { const parsed = await readMaterialHtml(html, { signal: ports.signal }); return { title: parsed.title ?? "", content: parsed.text }; }
      catch { ports.signal?.throwIfAborted(); throw artifactImportErrors.html_invalid("无法读取这个 HTML 文件，请改用 Markdown 或 TXT 导出"); }
    },
    readFileText: file => readOriginalText(file, ports.signal ? { signal: ports.signal } : {}),
    async readExternal(document) {
      const imports = await loadImports(), entry = imports[document.source], service = entry?.service;
      if (!entry) throw documentErrors.source_invalid("请选择支持的文档来源");
      const registry = await homeIntegrationRegistry(home);
      const wrapReaderCheck = (verify: () => void) => () => {
        try { verify(); }
        catch (error) {
          if (error instanceof ActionError && error.code === "plugin.integration_unavailable") {
            throw artifactImportErrors.driver_unavailable("该文档来源的读取驱动当前不可用", undefined, { key: "common.error.unavailable" });
          }
          throw error;
        }
      };
      let provider: ReturnType<typeof registry.accountRead<"documents">>;
      try {
        provider = registry.accountRead("documents", entry.id, ports.projectId);
      } catch (error) {
        if (error instanceof ActionError && error.code === "plugin.integration_unavailable") {
          throw artifactImportErrors.driver_unavailable("该文档来源的读取驱动当前不可用", undefined, { key: "common.error.unavailable" });
        }
        throw error;
      }
      checkReader = wrapReaderCheck(provider.current);
      checkReader();
      const candidates = listConnectorConnectionViews(home, entry.service).filter(row => readsWith(row, entry) && row.state === "connected");
      const id = document.connection_id || (candidates.length === 1 ? candidates[0]!.connection_id : undefined);
      if (!id) throw artifactImportErrors.connection_required(candidates.length ? "该来源有多个账号，请选择要使用的连接" : "请先在连接器设置中连接所选文档工具，并授予文档读取权限");
      const selected = candidates.find(row => row.connection_id === id);
      if (!selected) throw artifactImportErrors.credentials_unavailable("所选连接不可用，请在连接器设置中重新授权");
      usedConnection = id;
      usedRevision = withConnectorConnections(home, store => store.require(id, service).updated_at, "required");
      try { return await withConnectorRequest(home, id, ports.signal, async signal => {
        const beforeDispatch = async () => { await ports.beforeDispatch?.(); signal.throwIfAborted(); assertConnection(); };
        await beforeDispatch();
        const control = { signal, beforeEffect: beforeDispatch, current: () => { signal.throwIfAborted(); assertConnection(); } };
        let access: Awaited<ReturnType<typeof resolveApiConnection>>;
        try { access = await resolveApiConnection(home, id, control, service); }
        catch { signal.throwIfAborted(); throw artifactImportErrors.credentials_unavailable("所选连接不可用，请在连接器设置中重新授权"); }
        const read = async () => {
          const result = await withAccount(home, provider.service.declaration, { kind: "document_import", access }, provider.scope, control,
            call => provider.reader.read({ url: document.url }, call));
          const { source_id, source_url, title, content, format, warnings } = result ?? {};
          if (typeof source_id !== "string" || !source_id || typeof source_url !== "string" || typeof title !== "string"
            || typeof content !== "string" || format !== "text" && format !== "markdown" || !Array.isArray(warnings)
            || warnings.some(warning => typeof warning?.key !== "string")) {
            throw artifactImportErrors.driver_unavailable("该文档来源的读取驱动当前不可用", undefined, { key: "common.error.unavailable" });
          }
          return { source: document.source, source_id, source_url, title, content, format, warnings, connection_id: id };
        };
        try { return await read(); }
        catch (error) {
          signal.throwIfAborted();
          assertConnection();
          if (access.connection.auth_method !== "oauth" || !(error instanceof ActionError) || error.details?.credential_refused !== true) throw error;
          await beforeDispatch();
          access = await resolveApiConnection(home, id, control, service, true);
          return read();
        }
      }); }
      catch (error) {
        ports.signal?.throwIfAborted();
        assertConnection();
        throw error;
      }
    },
  });
}

/** The offered file as the import reads it: its size now, its bytes or a copy in the 成果库's store when asked. */
async function offeredOriginal(home: string, projectId: string, path: string, signal?: AbortSignal): Promise<OfferedOriginal> {
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile()) throw documentErrors.original_not_offered("交给宿主的原文件已经不在了，请重新选择");
  return { size_bytes: info.size, read: () => readFile(path, signal ? { signal } : {}), stage: () => stageArtifactOriginal(home, projectId, path, signal) };
}

// L5-16: bound the complete JSON request buffer. Larger files can use the raw upload route.
const ARTIFACT_IMPORT_BODY_BYTES = 12 * 1024 * 1024 + 16_384;

export async function readArtifactImportBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const maxBytes = ARTIFACT_IMPORT_BODY_BYTES;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let rejected = false;
    request.on("data", (chunk: Buffer) => {
      if (rejected) return;
      size += chunk.length;
      if (size > maxBytes) {
        rejected = true;
        chunks.length = 0;
        reject(documentErrors.too_large(`导入请求超过本机 ${maxBytes} 字节的 JSON 请求缓冲容量，请改用文件上传`, { max_bytes: maxBytes }));
      } else chunks.push(chunk);
    });
    request.on("end", () => {
      if (rejected) return;
      try {
        const raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
        const body: unknown = JSON.parse(raw);
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("object required");
        resolve(body as Record<string, unknown>);
      } catch { reject(artifactImportErrors.request_invalid("导入请求必须是有效的 UTF-8 JSON 对象")); }
    });
    request.on("error", reject);
    request.on("aborted", () => reject(artifactImportErrors.request_aborted("导入请求已中断，请重新尝试")));
  });
}
