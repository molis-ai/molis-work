import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { Buffer } from "node:buffer";
import type { RecentMailReader, MailFile } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import { gmailSays } from "./words.js";

const API = "https://gmail.googleapis.com/gmail/v1/users/me/";

interface GmailPart { mimeType?: string; filename?: string; body?: { data?: string }; parts?: GmailPart[]; headers?: { name: string; value: string }[] }
function messageText(part: GmailPart, depth = 0): string {
  if (depth > 12 || part.filename) return "";
  if (part.parts?.length) {
    const text = part.parts.map(p => messageText(p, depth + 1)).filter(Boolean);
    return part.mimeType === "multipart/alternative" ? text[0] ?? "" : text.join("\n\n");
  }
  if (!part.body?.data || !["text/plain", "text/html"].includes(part.mimeType ?? "")) return "";
  const decoded = Buffer.from(part.body.data, "base64url").toString("utf8");
  return part.mimeType === "text/html" ? decoded.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/giu, "").replace(/<[^>]+>/gu, " ").replace(/&nbsp;/gu, " ").replace(/&amp;/gu, "&").replace(/&lt;/gu, "<").replace(/&gt;/gu, ">") : decoded;
}

/** Gmail's recent mail: the 20 newest messages of the last 7 or 30 days, outside spam and trash, body text only (attachments are not read). */
export const gmailRecentMail: RecentMailReader = {
  async read({ days }, control) {
    const account = control.account!;
    const label = (await account.describe()).display_name ?? "";
    const get = async (url: string) => {
      const { status, body } = await account.request({ url });
      if (status < 200 || status >= 300) throw new ActionError("gmail.read_failed", "Gmail request failed",
        { kind: "upstream", details: { status }, text_key: "common.error.upstream" });
      return JSON.parse(body) as Record<string, unknown>;
    };
    const query = `newer_than:${days}d -in:spam -in:trash`;
    const listed = await get(`${API}messages?maxResults=20&q=${encodeURIComponent(query)}`);
    const messages = Array.isArray(listed.messages) ? listed.messages.slice(0, 20) : [];
    const files: MailFile[] = [];
    for (const item of messages) {
      if (!item || typeof item.id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/u.test(item.id)) continue;
      const mail = await get(`${API}messages/${encodeURIComponent(item.id)}?format=full`);
      const payload = mail.payload as GmailPart | undefined;
      if (!payload) continue;
      const header = (name: string) => payload.headers?.find(h => h.name.toLowerCase() === name)?.value ?? "";
      const body = messageText(payload).trim();
      if (!body) {
        files.push({ path: `${item.id}.md`, reason: gmailSays("gmail.mail.no-body") });
        continue;
      }
      const origin = `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(label)}#all/${item.id}`;
      const subject = header("subject") || gmailSays("gmail.mail.no-subject");
      const fromLabel = gmailSays("gmail.mail.from");
      const dateLabel = gmailSays("gmail.mail.date");
      const originalLabel = gmailSays("gmail.mail.original");
      files.push({ path: `${item.id}.md`, text: `# ${subject}\n\n${fromLabel}${header("from")}\n${dateLabel}${header("date")}\n${originalLabel}${origin}\n\n${body}` });
    }
    return files;
  },
};
