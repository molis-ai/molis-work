import { catalogFallback } from "../../fallback-text.js";
import { externalDocumentErrors, record, string, type DocumentRequests, type DocumentSourceReading } from "../../document-import.js";

async function googleDocument(id: string, reader: DocumentRequests) {
  const page = await reader.json(`https://www.googleapis.com/drive/v3/files/${id}?fields=id,name,mimeType,capabilities(canDownload)&supportsAllDrives=true`);
  if (page.id !== id || page.mimeType !== "application/vnd.google-apps.document") throw externalDocumentErrors.unsupported_document("Drive file does not match a Google document", { key: "google-drive.import.error.unsupported" });
  if (record(page.capabilities).canDownload === false) throw externalDocumentErrors.permission_denied("Document owner disabled downloads", { key: "google-drive.import.error.download-disabled" });
  const content = await reader.text(`https://www.googleapis.com/drive/v3/files/${id}/export?mimeType=text%2Fplain`);
  return {
    title: string(page.name).trim() || catalogFallback("catalog.fallback.google-document"), content, format: "text" as const,
    warnings: [{ key: "workbench.import.warning-google-docs-snapshot" }],
  };
}

/** A Google document in Drive: its Docs link names the file, and Drive exports it as plain text. */
export const googleDocuments: DocumentSourceReading = {
  locate(host, path) {
    const matched = /^\/document\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{10,128})(?:\/(?:edit|view|preview|copy))?$/u.exec(path);
    return host === "docs.google.com" && matched ? { id: matched[1]!, wiki: false } : null;
  },
  read: ({ id }, reader) => googleDocument(id, reader),
};
