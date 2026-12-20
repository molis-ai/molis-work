import { Buffer } from "node:buffer";

export interface GmailPart { mimeType?: string; filename?: string; body?: { data?: string }; parts?: GmailPart[]; headers?: { name: string; value: string }[] }
export function messageText(part: GmailPart, depth = 0): string {
  if (depth > 12 || part.filename) return "";
  if (part.parts?.length) {
    const text = part.parts.map(p => messageText(p, depth + 1)).filter(Boolean);
    return part.mimeType === "multipart/alternative" ? text[0] ?? "" : text.join("\n\n");
  }
  if (!part.body?.data || !["text/plain", "text/html"].includes(part.mimeType ?? "")) return "";
  const decoded = Buffer.from(part.body.data, "base64url").toString("utf8");
  const HTML_ENTITIES: Readonly<Record<string, string>> = { "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&apos;": "'" };
  return part.mimeType === "text/html"
    ? decoded
      .replace(/<!--[\s\S]*?-->/gu, " ")
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, "")
      .replace(/<[^>]+>/gu, " ")
      .replace(/&(?:nbsp|amp|lt|gt|quot|apos|#39);/gu, entity => HTML_ENTITIES[entity] ?? entity)
    : decoded;
}
