import type { ExactRef, Runtime } from "@prologue/sdk";
import { WORKSPACE_COMMAND_RECEIPT_KIND } from "@prologue/sdk";
import { compareTexts } from "@molis-ai/molis-work-plugin-sdk";
import { AGENT_CHECK_LIMITS, didNotPass, type AgentBoardStepWork, type AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { WorkPorts } from "../checks/work-rounds.js";
import type { RanThere, WorkStandings } from "../checks/work-standing.js";
import { agentErrors } from "../errors.js";
import { commandEndOf, commandLine } from "./prologue-common.js";
import type { ConversationBoards } from "./prologue-conversation-board.js";
import { readResource } from "./prologue-node-kit.js";
import { sameSessionOwner, type SessionIndexStore } from "./prologue-session-index.js";
import { clipStreamText } from "./prologue-stream-state.js";

/** A write as the runtime recorded it for review: the file before and after. */
interface Patch { readonly kind?: unknown; readonly path?: unknown; readonly baseExists?: unknown; readonly baseText?: unknown; readonly nextText?: unknown }
interface CommandRecord { readonly kind?: unknown; readonly executable?: unknown; readonly argv?: unknown;
  readonly receipt?: { readonly commandId?: unknown; readonly stdout?: unknown; readonly stderr?: unknown; readonly exitCode?: number; readonly timedOut?: boolean; readonly cancelled?: boolean; readonly stopReason?: "cancelled" | "timed-out" } }

const ENDED: ReadonlySet<string> = new Set(["succeeded", "failed", "cancelled"]);
const tail = (text: string) => text.length > AGENT_CHECK_LIMITS.output ? `…${text.slice(-AGENT_CHECK_LIMITS.output)}` : text;

/**
 * What was done at one step of a conversation's board, from the runtime's own receipts on it; what the model reported stands beside that, as its words (115-2A, 115-7).
 * Every try at the step counts. A try another owner's conversation made keeps its receipts to that owner, and only that there was one is said;
 * a receipt that can no longer be read is counted. So the page never shows the rest as all of it. Whether what did not pass there is still left is judged
 * by the whole of the conversation it ran in, as the page judges each of its rounds: a step that only ran the tests has the changes of the steps before it
 * to answer for, and what has passed since is left no more.
 */
export function stepWorkReader({ runtime, index, boards, rounds, standings }: { readonly runtime: Runtime; readonly index: Pick<SessionIndexStore, "read">; readonly boards: ConversationBoards;
  readonly rounds: Pick<WorkPorts, "read">; readonly standings: Pick<WorkStandings, "left"> }) {
  type Attempt = Awaited<ReturnType<ConversationBoards["read"]>>["nodes"][number]["attempts"][number];
  /** The round whose record has what a try at the step did: the one that handed it out for a sub-task, else its own, in this conversation or in the one a part of it is. */
  const roundOf = ({ session, run }: Attempt): { readonly ref: AgentRunRef; readonly by?: string } | undefined => {
    const child = runtime.subagents.list().find(one => one.session.id === session.id);
    return child ? { ref: { session_id: child.parentSession.id, run_id: child.parentRun.id }, by: session.id } : run && { ref: { session_id: session.id, run_id: run.id } };
  };
  const read = async <T>(ref: ExactRef<"resource"> | undefined) => ref && await readResource(runtime, ref).catch(() => undefined) as T | undefined;
  return async (session: string, id: string): Promise<AgentBoardStepWork> => {
    const owner = (await index.read(session))?.owner, node = (await boards.read(session)).nodes.find(one => one.id === id);
    if (!owner || !node) throw agentErrors.plan_step_unknown("Step not found", { key: "workbench.agent-host.error.step-missing" });
    const files = new Map<string, { before: string; after: string; helper: boolean; run?: string | undefined }>(), commands = new Map<string, AgentBoardStepWork["commands"][number] & { readonly attempt: Attempt }>();
    const ran = (attempt: Attempt, command: string, more: Omit<AgentBoardStepWork["commands"][number], "command">, helper: boolean) => {
      const before = commands.get(command)?.end;
      // Run again and cancelled, it says nothing new: what it came to before still stands, here as in the round.
      if (more.end === "cancelled" && before !== undefined && before !== "cancelled") return;
      commands.delete(command); commands.set(command, { command, ...more, ...(helper ? { helper: true as const } : {}), attempt });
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
          files.set(patch.path, { before: files.get(patch.path)?.before ?? (patch.baseExists && typeof patch.baseText === "string" ? patch.baseText : ""), after: patch.nextText, helper, ...(helper ? {} : { run: attempt.run?.id }) });
          continue;
        }
        const kept = await read<CommandRecord>(receipt.receiptRef);
        if (kept?.kind === WORKSPACE_COMMAND_RECEIPT_KIND && kept.receipt?.commandId === receipt.commandId && typeof kept.executable === "string") {
          const { exitCode, timedOut, cancelled, stopReason, stdout, stderr } = kept.receipt, output = tail([stderr, stdout].flatMap(text => typeof text === "string" && text.trim() ? [text.trim()] : []).join("\n"));
          ran(attempt, commandLine(kept.executable, kept.argv), { end: commandEndOf({ exit_code: exitCode ?? null, timed_out: timedOut === true, cancelled: cancelled === true, ...(stopReason ? { stop_reason: stopReason } : {}) }), ...(output ? { output } : {}) }, helper);
        } else unreadable++;
      }
      // A command left in the background leaves no receipt on the step: it is known by the round, and by when it was started.
      const left = attempt.run ? runtime.background.list({ session: attempt.session.id }).filter(task => task.run?.id === attempt.run!.id && task.startedAtMs >= attempt.startedAtMs && task.startedAtMs <= (attempt.settledAtMs ?? Infinity)) : [];
      const did = left.length ? await rounds.read({ session_id: attempt.session.id, run_id: attempt.run!.id }).then(({ activity }) => activity, () => undefined) : [];
      if (!did) { unreadable += left.length; continue; }
      did.forEach((item, at) => {
        if (item.name !== "start-command" || !left.some(task => item.output?.includes(task.id))) return;
        // The same line waited for since then says more.
        if (!(commands.has(item.target) && did.slice(at + 1).some(later => later.name !== "start-command" && later.activity_kind === "command" && later.target === item.target)))
          ran(attempt, item.target, item.cut_off ? { cut_off: true } : item.command_end === undefined ? {} : { end: item.command_end }, helper);
      });
    }
    const newest = [...commands.values()], amiss = new Map<string, { readonly ref: AgentRunRef; readonly asked: (RanThere & { readonly line: string })[] }>();
    for (const { command: line, end, attempt } of newest) {
      const at = end !== undefined && didNotPass(end) ? roundOf(attempt) : undefined, key = at && JSON.stringify(at.ref);
      // A round names a long line by its beginning.
      if (at) amiss.set(key!, { ref: at.ref, asked: [...amiss.get(key!)?.asked ?? [], { line, command: clipStreamText(line), by: at.by, until: attempt.settledAtMs }] });
    }
    // Where a round cannot be read, what the step's own receipts say stands.
    const unpassed = new Set((await Promise.all([...amiss.values()].map(({ ref, asked }) => standings.left(ref, asked).catch(() => asked)))).flat().map(one => one.line));
    // Only a round's own report carries the round it was made in. What the Host writes to close a step for somebody is no word of theirs.
    const said = node.reports.filter(report => report.madeIn && !report.handover && report.note.trim()).at(-1)?.note.trim(), run = node.attempts.filter(attempt => attempt.session.id === session).at(-1)?.run?.id;
    return { generation: node.generation, ...(ENDED.has(node.state) ? { ended: node.state as NonNullable<AgentBoardStepWork["ended"]> } : {}), ...(run ? { run_id: run } : {}), ...(said ? { said } : {}),
      commands: newest.map(({ output, attempt: _attempt, ...one }, index) => ({ ...one, ...(output && newest.length - index <= AGENT_CHECK_LIMITS.outputs ? { output } : {}), ...(unpassed.has(one.command) ? { unpassed: true as const } : {}) })),
      ...(unreadable ? { unreadable } : {}), ...(elsewhere ? { elsewhere: true as const } : {}), files: [...files].map(([path, { before, after, helper, run: wrote }]) => {
        const { ops } = compareTexts(before, after), count = (kind: "insert" | "delete") => ops.filter(op => op.kind === kind).length;
        return { path, added_lines: count("insert"), removed_lines: count("delete"), ...(wrote ? { run_id: wrote } : {}), ...(helper ? { helper: true as const } : {}) };
      }) };
  };
}
