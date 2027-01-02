import { agentErrors } from "./errors.js";
import type { AgentRunRef, AgentRunView, AgentRuntimeAdapter, AgentSubagentConversation, AgentSubagentsCapability } from "@molis-ai/molis-work-contracts/services/agent-host";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";

/**
 * A cheap, stable mark of what a surface would draw differently: phase, text growth, tool progress, questions, usage,
 * the files each turn wrote, a wait the Run sleeps in, a model switch asked for or taken, how far each supplement got.
 */
export function runViewVersion(view: AgentRunView): string {
  const last = view.turns[view.turns.length - 1];
  return [view.phase, view.turns.length, last?.text.length ?? 0, view.activity.length,
    view.tool_previews?.map(item => item.index + item.phase + item.bytes).join(",") ?? "", view.command_preview?.bytes ?? "",
    view.activity.map(item => item.state[0] + (item.output?.length ?? 0)).join(""),
    view.awaiting_input.length ? sha256Json(view.awaiting_input.map(item => [item.pending_id, item.pending_revision])) : "",
    view.usage.tokens.input + view.usage.tokens.output, view.step_board?.version ?? 0,
    view.turn_changes?.length ?? 0, view.skill_reads?.length ?? 0, view.sleeping_until ?? "", view.retry_wait?.until ?? "", view.surface_wait ? `${view.surface_wait.surface} ${view.surface_wait.for}` : "", view.model_switch?.now ?? "", view.second_look ? `${view.second_look.state} ${view.second_look.looks.length} ${view.second_look.findings.map(one => one.stands[0]).join("")} ${view.second_look.deeper ? `${view.second_look.deeper.state} ${view.second_look.deeper.looks.map(one => one.ended_at ? 1 : 0).join("")}` : ""}` : "", view.model_switch?.now_provider_id ?? "", view.model_switch?.requested ?? "", view.model_switch?.requested_provider_id ?? "",
    view.turns.map(turn => turn.steer?.state ?? "").join(",")].join(":");
}

/**
 * Following a live round: wake on the first change, gather the deltas that arrive within 40 ms, answer with the latest. At the timeout
 * the latest view is the answer (a round still running is not a failure). A cancelled wait (its caller gone, its project closing) lets
 * go of the round at once and answers nothing.
 */
export function waitForRunChange(adapter: AgentRuntimeAdapter, run: AgentRunRef, since: string | null, timeoutMs: number, signal?: AbortSignal) {
  return new Promise<{ version: string; view: AgentRunView }>((resolve, reject) => {
    let latest: AgentRunView | undefined, gather: ReturnType<typeof setTimeout> | undefined, stop: (() => void) | undefined, finished = false;
    // The published view only names pending questions; a full read resolves them into something a person can answer.
    const finish = () => { if (finished) return; finished = true; clearTimeout(timer); clearTimeout(gather); stop?.(); signal?.removeEventListener("abort", cancel);
      const view = latest;
      if (!view) { reject(agentErrors.run_unknown("Timed out waiting for the first run status", { key: "workbench.agent-host.error.run-timeout" })); return; }
      // The answer leaves through an action: the caller gets its own copy of the shared, frozen published view.
      // The cursor tracks publications. A detailed read can also contain a plan board or filter settled questions.
      const version = runViewVersion(view);
      if (!view.awaiting_input.length) { resolve({ version, view: structuredClone(view) }); return; }
      adapter.read(run).then(next => resolve({ version, view: next }), () => resolve({ version, view: structuredClone(view) })); };
    const timer = setTimeout(finish, timeoutMs), cancel = () => { if (finished) return; finished = true; clearTimeout(timer); clearTimeout(gather); stop?.(); reject(signal!.reason); };
    try {
      stop = adapter.observe(run, view => { latest = view; if (runViewVersion(view) !== since && !gather) gather = setTimeout(finish, 40); });
      if (finished) stop(); else if (signal?.aborted) cancel(); else signal?.addEventListener("abort", cancel, { once: true });
    } catch (error) { finished = true; clearTimeout(timer); clearTimeout(gather); stop?.(); signal?.removeEventListener("abort", cancel); reject(error); }
  });
}

/** A wakeup reads the original SDK history. The subscription owns no messages or task state. */
export async function waitForSubagentChange(port: Pick<AgentSubagentsCapability, "conversation" | "subscribe">, run: AgentRunRef, id: string,
  since: string | null, timeoutMs: number, signal?: AbortSignal): Promise<{ version: string; view: AgentSubagentConversation }> {
  if (!port.conversation || !port.subscribe) throw agentErrors.capability_unavailable("Runtime does not provide subtask updates", { key: "common.error.invalid" });
  let wake = () => {};
  const stop = await port.subscribe(run, () => wake());
  try {
    return await new Promise((resolve, reject) => {
      let finished = false, reading = false, dirty = true, expired = timeoutMs === 0;
      let gather: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => { finished = true; clearTimeout(timer); clearTimeout(gather); signal?.removeEventListener("abort", cancel); };
      const cancel = () => { cleanup(); reject(signal!.reason); };
      const read = async () => {
        if (finished || reading) return;
        reading = true; dirty = false; gather = undefined;
        try {
          const view = await port.conversation!(run, id);
          if (finished) return;
          const version = sha256Json(view);
          if (version !== since || expired) { cleanup(); resolve({ version, view }); }
        } catch (error) { if (!finished) { cleanup(); reject(error); } }
        finally { reading = false; if (!finished && (dirty || expired)) wake(); }
      };
      wake = () => { dirty = true; if (!finished && !reading && !gather) gather = setTimeout(() => void read(), 40); };
      const timer = setTimeout(() => { expired = true; void read(); }, timeoutMs);
      if (signal?.aborted) cancel();
      else { signal?.addEventListener("abort", cancel, { once: true }); void read(); }
    });
  } finally { stop(); }
}
