import { once } from "node:events";
import type { ServerResponse } from "node:http";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentConversationBoardFrame, AgentConversationBoardView, AgentRuntimeAdapter, AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { pluginPageRequest } from "./plugin-page-authority.js";

type Page = Pick<NonNullable<ReturnType<typeof pluginPageRequest>>, "actor_id" | "install_id" | "plugin_id" | "project_id" | "beforeEffect" | "signal">;

const refused = () => new ActionError("actions.forbidden", "Conversation does not belong to the current plugin page", { text_key: "common.error.forbidden" });
const frame = (value: AgentConversationBoardFrame) => `data: ${JSON.stringify(value)}\n\n`;

/**
 * A plugin page follows the task board of one of its own plugin's conversations (91-2T): the whole board each time it changes, no
 * faster than the page reads, so a slow page gets the newest board and nothing queued. The conversation must be this page's: same
 * project, plugin, installation and person. The page's grant is checked again before every frame; a revoked grant, a switched
 * account or a closed page ends the stream and lets go of the board. A board that could not be read is said once as `unreadable`,
 * never sent as an empty board. A board has no end: the stream lasts as long as the page follows it.
 */
export async function followPluginBoard(page: Page, adapter: AgentRuntimeAdapter, session: AgentSessionRef, response: ServerResponse): Promise<void> {
  const boards = adapter.conversationBoard;
  if (!boards) throw new ActionError("actions.unavailable", "Runtime has no task board", { text_key: "common.error.unavailable" });
  const owner = (await adapter.readSession(session)).owner;
  if (owner?.project_id !== page.project_id || owner.plugin_id !== page.plugin_id || owner.install_id !== page.install_id || owner.actor_id !== page.actor_id) throw refused();
  await page.beforeEffect();
  const closed = new AbortController(), close = () => closed.abort();
  response.once("close", close);
  const signal = AbortSignal.any([page.signal, closed.signal]);
  let latest: AgentConversationBoardView | undefined, sent: AgentConversationBoardView | undefined, failed = false, wake: (() => void) | undefined;
  const changed = () => new Promise<void>((resolve, reject) => {
    const abort = () => { wake = undefined; reject(signal.reason); };
    wake = () => { wake = undefined; signal.removeEventListener("abort", abort); resolve(); };
    signal.addEventListener("abort", abort, { once: true });
  });
  const stop = boards.observe(session, view => { latest = view; failed = false; wake?.(); }, () => { failed = true; wake?.(); });
  try {
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    response.flushHeaders();
    for (;;) {
      signal.throwIfAborted();
      if (latest === sent && !failed) await changed();
      await page.beforeEffect();
      signal.throwIfAborted();
      if (failed) {
        failed = false;
        if (!response.write(frame({ type: "unreadable" }))) await once(response, "drain", { signal });
        continue;
      }
      const current = latest!;
      sent = current;
      if (!response.write(frame({ type: "view", view: current }))) await once(response, "drain", { signal });
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    stop();
    response.removeListener("close", close);
    if (!response.destroyed) response.end();
  }
}
