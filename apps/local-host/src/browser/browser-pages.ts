import type { ServerResponse } from "node:http";
import type { BrowserPageEntry, BrowserServerMessage } from "@molis-ai/molis-work-contracts/services/browser";
import { hostLog } from "@molis-ai/molis-work-host-base";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import type { BrowserHost } from "@molis-ai/molis-work-service-browser";

/** What a conversation of the project is now, by the session it began in; null for one of another project, or that nobody has a record of. */
export type BrowserConversations = (projectId: string, conversation: string) => Promise<Pick<BrowserPageEntry, "session_id" | "plugin_id"> & { readonly title: string } | null>;

export const browserConversations = (agents: { readonly ready: Promise<void>; readonly agentHost: Pick<AgentHost, "adapter"> }): BrowserConversations => async (projectId, conversation) => {
  await agents.ready;
  const found = await agents.agentHost.adapter("prologue").conversationOf?.(conversation);
  return found?.owner.project_id === projectId ? { session_id: found.session_id, title: found.title, plugin_id: found.owner.plugin_id } : null;
};

/** The shape of a session's id. It only names a page within the project that was checked, so one nobody has is a blank page of the person's. */
const CONVERSATION_ID = /^[\w:.-]{1,200}$/u;
export const isConversationId = (value: unknown): value is string => typeof value === "string" && CONVERSATION_ID.test(value);

/** A conversation that cannot be read now keeps its page and goes without a name. */
const named = (conversations: BrowserConversations | undefined, projectId: string, conversation: string) =>
  Promise.resolve(conversations?.(projectId, conversation) ?? null).catch((error: unknown) => { hostLog.warn("browser", "conversation_not_read", error); return null; });

async function pageEntries(browsers: BrowserHost, conversations: BrowserConversations | undefined, projectId: string): Promise<BrowserPageEntry[]> {
  return Promise.all(browsers.pagesOf(projectId).map(async page => {
    const { title: conversation_title = "", ...of } = page.conversation === null ? {} : await named(conversations, projectId, page.conversation) ?? {}, { url, title } = page.snapshot();
    return { conversation_id: page.conversation, ...of, conversation_title, url, title,
      // Free for the person while its round is at something else, as the line under the page says.
      control: page.controlMode === "assistant" && !page.worked ? "person" : page.controlMode, away: page.away, half_filled: page.halfFilled, seen_at: page.usedAt };
  }));
}

/** While a round works on a page its state changes many times a second; the list is told no more often than this. */
const TELL_MS = 250;

/** Tells one panel the project's pages, now and whenever they are others, until the returned function is called. */
export function tellPages(browsers: BrowserHost, conversations: BrowserConversations | undefined, projectId: string, send: (message: BrowserServerMessage) => void): () => void {
  let live = true, telling = false, again = false, told = "";
  const tell = async () => {
    if (telling) { again = true; return; }
    telling = true;
    try {
      do {
        again = false;
        const pages = await pageEntries(browsers, conversations, projectId), as = JSON.stringify(pages);
        if (!live) return;
        if (as !== told) { told = as; send({ type: "pages", pages }); }
        await new Promise(resolve => { setTimeout(resolve, TELL_MS).unref(); });
      } while (again && live);
    } finally { telling = false; }
  };
  const off = browsers.onPagesChanged(projectId, () => { if (live) void tell(); });
  void tell();
  return () => { live = false; off(); };
}

/** What one page looks like, for the list. Only the person's own page asks, and nothing of it is kept outside this process. */
export async function sendGlance(browsers: BrowserHost, projectId: string, conversation: string | null, response: ServerResponse, assertCurrent?: () => void): Promise<void> {
  const jpeg = await browsers.existingPage(projectId, conversation)?.glance();
  assertCurrent?.();
  if (!jpeg) { response.writeHead(204, { "cache-control": "no-store" }); response.end(); return; }
  response.writeHead(200, { "content-type": "image/jpeg", "content-length": jpeg.byteLength, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  response.end(jpeg);
}
