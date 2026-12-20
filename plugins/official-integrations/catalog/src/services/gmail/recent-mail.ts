import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { messageText, type GmailPart } from "./message-text.js";
import type { RecentMailReader, MailFile } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import { gmailSays } from "./words.js";

const API = "https://gmail.googleapis.com/gmail/v1/users/me/";

/** Gmail's recent mail: the 20 newest messages of the last 7 or 30 days, outside spam and trash, body text only (attachments are not read). */
export const gmailRecentMail: RecentMailReader = {
  async read({ days }, control) {
    const account = control.account!;
    const label = (await account.describe()).display_name ?? "";
    const get = async (url: string) => {
      control.signal?.throwIfAborted();
      const { status, body } = await account.request({ url });
      if (status < 200 || status >= 300) throw new ActionError("gmail.read_failed", "Gmail request failed",
        { kind: "upstream", details: { status }, text_key: "common.error.upstream" });
      try { return JSON.parse(body) as Record<string, unknown>; }
      catch { throw new ActionError("gmail.read_failed", "Gmail returned invalid JSON", { kind: "upstream", text_key: "common.error.upstream" }); }
    };
    const query = `newer_than:${days}d -in:spam -in:trash`;
    const listed = await get(`${API}messages?maxResults=20&q=${encodeURIComponent(query)}`);
    const messages = Array.isArray(listed.messages) ? listed.messages.slice(0, 20) : [];
    const files: MailFile[] = [];
    for (const item of messages) {
      control.signal?.throwIfAborted();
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
      const fromLine = gmailSays("gmail.mail.from", { from: header("from") });
      const dateLine = gmailSays("gmail.mail.date", { date: header("date") });
      const originalLine = gmailSays("gmail.mail.original", { url: origin });
      files.push({ path: `${item.id}.md`, text: `# ${subject}\n\n${fromLine}\n${dateLine}\n${originalLine}\n\n${body}` });
    }
    return files;
  },
};
