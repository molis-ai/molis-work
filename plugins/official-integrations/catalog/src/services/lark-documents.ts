import { catalogFallback } from "../fallback-text.js";
import { externalDocumentErrors, isHost, record, string, type DocumentLocation, type DocumentRequests, type DocumentSourceReading } from "../document-import.js";

const RESOURCE_ID = /^[A-Za-z0-9_-]{10,128}$/u;

async function feishuDocument(source: "feishu" | "lark", reference: DocumentLocation, reader: DocumentRequests) {
  const origin = source === "feishu" ? "https://open.feishu.cn" : "https://open.larksuite.com";
  let id = reference.id;
  if (reference.wiki) {
    const result = await reader.json(`${origin}/open-apis/wiki/v2/spaces/get_node?token=${encodeURIComponent(id)}`);
    const node = record(record(result.data).node);
    if (node.obj_type !== "docx") throw externalDocumentErrors.unsupported_document("Wiki node is not a docx document", { key: source === "feishu" ? "feishu.import.error.unsupported" : "lark.import.error.unsupported" });
    id = string(node.obj_token);
    if (!RESOURCE_ID.test(id)) throw externalDocumentErrors.provider("Invalid wiki document token", { key: "common.error.upstream" });
  }
  const page = await reader.json(`${origin}/open-apis/docx/v1/documents/${id}`);
  const document = record(record(page.data).document);
  if (string(document.document_id) !== id) throw externalDocumentErrors.provider("Document ID does not match the requested document", { key: "common.error.upstream" });
  const body = await reader.json(`${origin}/open-apis/docx/v1/documents/${id}/raw_content`);
  if (typeof record(body.data).content !== "string") throw externalDocumentErrors.provider("Document response has no body text", { key: "common.error.upstream" });
  return {
    source_id: id,
    title: string(document.title).trim() || catalogFallback(source === "feishu" ? "catalog.fallback.feishu-document" : "catalog.fallback.lark-document"),
    content: string(record(body.data).content),
    format: "text" as const,
    warnings: [{ key: "workbench.import.warning-lark-snapshot" }],
  };
}

/** A Feishu or Lark document: a docx link, or a wiki link whose node holds one, read as its raw text. */
export function larkDocuments(source: "feishu" | "lark"): DocumentSourceReading {
  return {
    locate(host, path) {
      const validHost = source === "feishu"
        ? isHost(host, "feishu.cn") : isHost(host, "larksuite.com") || isHost(host, "larkoffice.com");
      const matched = /^\/(docx|wiki)\/([A-Za-z0-9_-]{10,128})$/u.exec(path);
      return validHost && matched ? { id: matched[2]!, wiki: matched[1] === "wiki" } : null;
    },
    read: (location, reader) => feishuDocument(source, location, reader),
  };
}
