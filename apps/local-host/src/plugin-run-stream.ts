import { once } from "node:events";
import type { ServerResponse } from "node:http";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentRunPatch, isTerminalAgentPhase, type AgentRunRef, type AgentRunStreamFrame, type AgentRunView, type AgentRuntimeAdapter,
  type AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { pluginPageRequest } from "./plugin-page-authority.js";

type Page = Pick<NonNullable<ReturnType<typeof pluginPageRequest>>, "actor_id" | "install_id" | "plugin_id" | "project_id" | "beforeEffect" | "signal">;

const refused = () => new ActionError("actions.forbidden", "Run does not belong to the current plugin page", { text_key: "common.error.forbidden" });
const frame = (value: AgentRunStreamFrame) => `data: ${JSON.stringify(value)}\n\n`;

/**
 * A plugin page follows one round of its own plugin's session (91-2): the whole view first, then only what changed, no faster than the
 * page reads. The session must be this page's: same project, plugin, installation and person. The page's grant is checked again before
 * every frame; a revoked grant, a switched account or a closed page ends the stream without `end`. Nothing queues behind a slow page:
 * once it has read, the next frame carries everything since the last one it got. The stream ends with `end` once the round has ended.
 */
export async function followPluginRun(page: Page, adapter: AgentRuntimeAdapter, session: AgentSessionRef, run: AgentRunRef, response: ServerResponse): Promise<void> {
  const held = await adapter.readSession(session), owner = held.owner;
  if (owner?.project_id !== page.project_id || owner.plugin_id !== page.plugin_id || owner.install_id !== page.install_id || owner.actor_id !== page.actor_id
    || run.session_id !== session.session_id || !held.runs.some(entry => entry.run_id === run.run_id)) throw refused();
  await page.beforeEffect();
  const closed = new AbortController(), close = () => closed.abort();
  response.once("close", close);
  const signal = AbortSignal.any([page.signal, closed.signal]);
  let latest: AgentRunView | undefined, sent: AgentRunView | undefined, wake: (() => void) | undefined;
  const changed = () => new Promise<void>((resolve, reject) => {
    const abort = () => { wake = undefined; reject(signal.reason); };
    wake = () => { wake = undefined; signal.removeEventListener("abort", abort); resolve(); };
    signal.addEventListener("abort", abort, { once: true });
  });
  const stop = adapter.observe(run, view => { latest = view; wake?.(); });
  try {
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    response.flushHeaders();
    for (;;) {
      signal.throwIfAborted();
      if (latest === sent) await changed();
      await page.beforeEffect();
      signal.throwIfAborted();
      const current = latest!, next = sent ? agentRunPatch(sent, current) : { type: "view" as const, view: current };
      sent = current;
      if (next && !response.write(frame(next))) await once(response, "drain", { signal });
      // A restored ledger can prove the ending even when its separate display timestamp was lost.
      if (isTerminalAgentPhase(current.phase)) {
        await page.beforeEffect();
        signal.throwIfAborted();
        if (latest !== sent) continue;
        response.write(frame({ type: "end" }));
        return;
      }
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    stop();
    response.removeListener("close", close);
    if (!response.destroyed) response.end();
  }
}
