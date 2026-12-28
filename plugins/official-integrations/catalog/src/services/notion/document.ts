import { catalogFallback } from "../../fallback-text.js";
import { externalDocumentErrors, isHost, record, string, type DocumentRequests, type DocumentSourceReading } from "../../document-import.js";
export const NOTION_VERSION = "2026-12-01";

const NOTION_ID = /(?:^|-)([a-f\d]{32}|[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})$/iu;
export const normalizeNotionId = (id: string) => id.replaceAll("-", "").toLowerCase();

function checkPageId(id: string, data: Record<string, unknown>) {
  if ("id" in data && normalizeNotionId(string(data.id)) !== normalizeNotionId(id)) {
    throw externalDocumentErrors.provider("Unexpected Notion page id", { key: "common.error.upstream" });
  }
}

async function notionDocument(id: string, reader: DocumentRequests) {
  const headers = { "Notion-Version": NOTION_VERSION };
  const page = await reader.json(`https://api.notion.com/v1/pages/${id}`, headers);
  checkPageId(id, page);
  if (page.object !== "page" || page.archived === true || page.in_trash === true) {
    throw externalDocumentErrors.not_found("Notion page missing, archived or trashed", { key: "notion.import.error.page-missing" });
  }
  const data = await reader.json(`https://api.notion.com/v1/pages/${id}/markdown`, headers);
  checkPageId(id, data);
  if (data.object !== "page_markdown" || typeof data.markdown !== "string"
    || typeof data.truncated !== "boolean" || !Array.isArray(data.unknown_block_ids)) throw externalDocumentErrors.provider("Invalid Notion markdown response", { key: "common.error.upstream" });
  if (data.truncated === true || (Array.isArray(data.unknown_block_ids) && data.unknown_block_ids.length > 0)) {
    throw externalDocumentErrors.incomplete_content("Notion markdown is truncated or has unknown blocks", { key: "notion.import.error.incomplete" });
  }
  const titleProperty = Object.values(record(page.properties)).map(record).find((item) => item.type === "title");
  const title = Array.isArray(titleProperty?.title)
    ? titleProperty.title.map((item) => string(record(item).plain_text) || string(record(record(item).text).content)).join("").trim() : "";
  return {
    title: title || catalogFallback("catalog.fallback.notion-document"),
    content: data.markdown,
    format: "markdown" as const,
    warnings: [{ key: "common.import.warning-notion-snapshot" }, ...(/<unknown\b/u.test(data.markdown)
      ? [{ key: "common.import.warning-notion-unknown-blocks" }] : [])],
  };
}

/** A Notion page: its link ends in the page's ID, and Notion's API returns the page as Markdown. */
export const notionDocuments: DocumentSourceReading = {
  locate(host, path) {
    if (!isHost(host, "notion.so") && !isHost(host, "notion.site")) return null;
    const matched = NOTION_ID.exec(path.split("/").at(-1) ?? "");
    if (!matched) return null;
    const compact = normalizeNotionId(matched[1]!);
    return { id: `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`, wiki: false };
  },
  read: ({ id }, reader) => notionDocument(id, reader),
};
