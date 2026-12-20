import { WORKSPACE_COMMAND_RECEIPT_KIND, type ExactRef, type Runtime } from "@prologue/sdk";
import type { AgentCommandOutput, AgentWriteCheckNote } from "@molis-ai/molis-work-contracts/services/agent-host";
import { readResource, sameRef, type CommandEvent } from "./prologue-node-kit.js";
import type { RunDeps } from "./prologue-run-deps.js";
import { readSdkRunEvents } from "./prologue-run-events.js";

export interface CommandReceiptMatch { event: CommandEvent; root: ExactRef<"authorized-root">; check?: AgentWriteCheckNote }

/** Resolve the requested receipt identities in one pass through the original round. */
export async function matchCommandReceipts({ runtime, index, state }: Pick<RunDeps, "runtime" | "index" | "state">, sessionId: string, runId: string, ids: Set<string>) {
  const saved = await index.read(sessionId);
  if (!saved) throw new Error("Session execution index is unavailable");
  const attempts = saved.attempts.filter(entry => entry.run_id === runId && entry.root_ref);
  const attempt = attempts[0];
  if (attempts.length !== 1 || !attempt?.root_ref) throw new Error("Run has no unique execution root");
  const session = await runtime.sessions.open(saved.ref);
  if (!session) throw new Error("The SDK session is unreadable");
  const terminalRuns = await session.terminalRuns();
  const isTerminal = terminalRuns.some(run => run.id === runId);
  const cached = isTerminal ? undefined : state.commandEvents?.get(runId);
  const events = cached?.length ? cached : await readSdkRunEvents(session, runId, terminalRuns);
  const checks = new Map(Object.values(attempt.write_checks ?? {}).filter(note => note.write_call_id !== undefined).map(note => [`${note.write_call_id}:diagnostics`, note]));
  const found = new Map<string, CommandReceiptMatch | null>();
  for (const event of events) {
    if (event.type !== "command-receipt" || !ids.has(event.callId)) continue;
    found.set(event.callId, found.has(event.callId) ? null : { event, root: attempt.root_ref, check: checks.get(event.callId) });
  }
  return found;
}

/** A single read and a batch verify exactly the same resource, authorized root, command and effect. */
export async function readCommandReceipt(runtime: Runtime, runId: string, { event, root, check }: CommandReceiptMatch): Promise<AgentCommandOutput> {
  const record = await readResource(runtime, event.receiptRef);
  const receipt = record.receipt;
  if (record.kind !== WORKSPACE_COMMAND_RECEIPT_KIND || record.version !== 1 || !sameRef(record.rootRef, root)
    || typeof record.executable !== "string" || !Array.isArray(record.argv) || !record.argv.every((arg: unknown) => typeof arg === "string")
    || !receipt || receipt.commandId !== event.commandId || !sameRef(receipt.effectRef, event.effectRef)
    || typeof receipt.stdout !== "string" || typeof receipt.stderr !== "string" || typeof receipt.truncated !== "boolean"
    || typeof receipt.timedOut !== "boolean" || typeof receipt.cancelled !== "boolean"
    || receipt.exitCode !== undefined && !Number.isInteger(receipt.exitCode)
    || receipt.stopReason !== undefined && !["cancelled", "timed-out"].includes(receipt.stopReason)) throw new Error("Command receipt does not match the run");
  return { ref: { run_id: runId, call_id: event.callId }, command: [record.executable, ...record.argv.map((arg: string) => JSON.stringify(arg))].join(" "),
    exit_code: receipt.exitCode ?? null, stdout: receipt.stdout, stderr: receipt.stderr, truncated: receipt.truncated,
    timed_out: receipt.timedOut, cancelled: receipt.cancelled, ...(receipt.stopReason ? { stop_reason: receipt.stopReason } : {}),
    ...(check ? { after_write_check: { checker_id: check.checker_id, display_name: check.display_name, version: check.version } } : {}) };
}
