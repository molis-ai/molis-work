import type { ExactRef, Runtime } from "@prologue/sdk";
import { WORKSPACE_COMMAND_RECEIPT_KIND } from "@prologue/sdk";
import { compareTexts } from "@molis-ai/molis-work-plugin-sdk";
import { AGENT_CHECK_LIMITS, roundChecks, type AgentBoardStepWork, type WriteRun } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { commandEndOf, commandLine } from "./prologue-common.js";
import type { ConversationBoards } from "./prologue-conversation-board.js";
import { readResource } from "./prologue-node-kit.js";
import { sameSessionOwner, type SessionIndexStore } from "./prologue-session-index.js";

/** A write as the runtime recorded it for review: the file before and after. */
interface Patch { readonly kind?: unknown; readonly path?: unknown; readonly baseExists?: unknown; readonly baseText?: unknown; readonly nextText?: unknown }
interface CommandRecord { readonly kind?: unknown; readonly executable?: unknown; readonly argv?: unknown;
  readonly receipt?: { readonly commandId?: unknown; readonly stdout?: unknown; readonly stderr?: unknown; readonly exitCode?: number; readonly timedOut?: boolean; readonly cancelled?: boolean; readonly stopReason?: "cancelled" | "timed-out" } }

const ENDED: ReadonlySet<string> = new Set(["succeeded", "failed", "cancelled"]);
const tail = (text: string) => text.length > AGENT_CHECK_LIMITS.output ? `…${text.slice(-AGENT_CHECK_LIMITS.output)}` : text;

/**
 * What was done at one step of a conversation's board, from the runtime's own receipts on it; what the model reported stands beside that, as its words (115-2A, 115-7).
 * Every try at the step counts. A try another owner's conversation made keeps its receipts to that owner, and only that there was one is said;
 * a receipt that can no longer be read is counted. So the page never shows the rest as all of it.
 */
export function stepWorkReader({ runtime, index, boards }: { readonly runtime: Runtime; readonly index: Pick<SessionIndexStore, "read">; readonly boards: ConversationBoards }) {
  const read = async <T>(ref: ExactRef<"resource"> | undefined) => ref && await readResource(runtime, ref).catch(() => undefined) as T | undefined;
  return async (session: string, id: string): Promise<AgentBoardStepWork> => {
    const owner = (await index.read(session))?.owner, node = (await boards.read(session)).nodes.find(one => one.id === id);
    if (!owner || !node) throw agentErrors.plan_step_unknown("Step not found", { key: "workbench.agent-host.error.step-missing" });
    const files = new Map<string, { before: string; after: string; helper: boolean }>(), commands = new Map<string, AgentBoardStepWork["commands"][number] & { readonly at: number }>();
    // The same order of changes and commands a round is judged by.
    const trail: WriteRun["activity"][number][] = [], did = (kind: "file-change" | "command", target: string, end?: Exclude<AgentBoardStepWork["commands"][number]["end"], undefined>) => trail.push({ call_id: String(trail.length), name: kind === "command" && end === undefined ? "start-command" : kind, activity_kind: kind, target, state: "completed", ...(end === undefined ? {} : { command_end: end }) });
    const ran = (command: string, more: Omit<AgentBoardStepWork["commands"][number], "command">, helper: boolean) => {
      const at = did("command", command, more.end) - 1, before = commands.get(command)?.end;
      // Run again and cancelled, it says nothing new: what it came to before still stands, here as in the round.
      if (more.end === "cancelled" && before !== undefined && before !== "cancelled") return;
      commands.delete(command); commands.set(command, { command, ...more, ...(helper ? { helper: true as const } : {}), at });
    };
    let unreadable = 0, elsewhere = false;
    for (const attempt of node.attempts) {
      // A sub-task without anything to review keeps no index of its own: it is this conversation's.
      const theirs = attempt.session.id === session ? owner : (await index.read(attempt.session.id))?.owner
        ?? (runtime.subagents.list().some(child => child.session.id === attempt.session.id && child.parentSession.id === session) ? owner : undefined);
      if (!theirs || !sameSessionOwner(theirs, owner)) { elsewhere = true; continue; }
      const helper = attempt.session.id !== session;
      for (const receipt of attempt.receipts ?? []) {
        if (receipt.kind === "file") {
          const patch = await read<Patch>(runtime.effects.get(receipt.effectRef)?.proposal.reviewRef);
          if (patch?.kind !== "workspace-patch" || typeof patch.path !== "string" || typeof patch.nextText !== "string") { unreadable++; continue; }
          files.set(patch.path, { before: files.get(patch.path)?.before ?? (patch.baseExists && typeof patch.baseText === "string" ? patch.baseText : ""), after: patch.nextText, helper });
          did("file-change", patch.path);
          continue;
        }
        const kept = await read<CommandRecord>(receipt.receiptRef), task = kept ? undefined : runtime.background.get(receipt.commandId);
        if (kept?.kind === WORKSPACE_COMMAND_RECEIPT_KIND && kept.receipt?.commandId === receipt.commandId && typeof kept.executable === "string") {
          const { exitCode, timedOut, cancelled, stopReason, stdout, stderr } = kept.receipt, output = tail([stderr, stdout].flatMap(text => typeof text === "string" && text.trim() ? [text.trim()] : []).join("\n"));
          ran(commandLine(kept.executable, kept.argv), { end: commandEndOf({ exit_code: exitCode ?? null, timed_out: timedOut === true, cancelled: cancelled === true, ...(stopReason ? { stop_reason: stopReason } : {}) }), ...(output ? { output } : {}) }, helper);
        } else if (task) ran(task.summary, task.state === "running" ? {} : { end: task.exitCode ?? (task.state === "stopped" ? "cancelled" as const : "signal" as const) }, helper);
        else unreadable++;
      }
    }
    const unpassed = new Set(roundChecks({ activity: trail }).failed.filter(one => !one.failed_before).map(one => one.activityIndex)), newest = [...commands.values()];
    // Only a round's own report carries the round it was made in. What the Host writes to close a step for somebody is no word of theirs.
    const said = node.reports.filter(report => report.madeIn && !report.handover && report.note.trim()).at(-1)?.note.trim(), run = node.attempts.filter(attempt => attempt.session.id === session).at(-1)?.run?.id;
    return { generation: node.generation, ...(ENDED.has(node.state) ? { ended: node.state as NonNullable<AgentBoardStepWork["ended"]> } : {}), ...(run ? { run_id: run } : {}), ...(said ? { said } : {}),
      commands: newest.map(({ at, output, ...one }, index) => ({ ...one, ...(output && newest.length - index <= AGENT_CHECK_LIMITS.outputs ? { output } : {}), ...(unpassed.has(at) ? { unpassed: true as const } : {}) })),
      ...(unreadable ? { unreadable } : {}), ...(elsewhere ? { elsewhere: true as const } : {}), files: [...files].map(([path, { before, after, helper }]) => {
        const { ops } = compareTexts(before, after), count = (kind: "insert" | "delete") => ops.filter(op => op.kind === kind).length;
        return { path, added_lines: count("insert"), removed_lines: count("delete"), ...(helper ? { helper: true as const } : {}) };
      }) };
  };
}
