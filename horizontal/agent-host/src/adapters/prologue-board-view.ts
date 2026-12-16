import type { Runtime } from "@prologue/sdk";
import type { AgentBoardHolder, AgentBoardTask, AgentBoardTaskState, AgentConversationBoardView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ENDED_CELL, type ConversationBoards } from "./prologue-conversation-board.js";
import { isWorkRoot } from "./prologue-work-graphs.js";
import type { SessionIndexStore } from "./prologue-session-index.js";

type Board = ReturnType<Runtime["boards"]["get"]>;
type Node = Board["nodes"][number];

/**
 * Where a task stands for the person, from the board alone (91-2T). A step that waits on something (its subtasks, a command, a
 * wait it armed) is still under way. Only a step the board stopped for a person, or one a person holds, is the person's; a step
 * whose round a person stopped is held. A question or approval inside a running round makes it the person's too, which the
 * adapter adds from the round's own record.
 */
function stateOf(node: Node): AgentBoardTaskState {
  if (node.assignee?.kind === "human" && !ENDED_CELL.includes(node.state)) return "waiting";
  if (node.continuation?.state === "blocked") return "held";
  switch (node.state) {
    case "not-started": case "ready": return "queued";
    case "running": case "waiting": return "running";
    case "blocked": return "waiting";
    case "needs-reconciliation": return "checking";
    case "succeeded": return "done";
    case "failed": return "failed";
    default: return "skipped";
  }
}

/** A subtask's title: its key is its parent's name, a dot, then the title it was opened with. */
export const subtaskTitle = (child: { readonly key: string }) => child.key.slice(child.key.indexOf(".") + 1);

/** The board as a person reads it: only what the board says, with each holder placed relative to this conversation. */
export function conversationBoardView(runtime: Runtime, board: Board, session: string, plugins: ReadonlyMap<string, string | undefined>,
  sessionOf: (board: string) => string | undefined): AgentConversationBoardView {
  const subtasks = runtime.subagents.list();
  const holderOf = (node: Node): AgentBoardHolder | undefined => {
    const who = node.assignee;
    if (!who) return undefined;
    if (who.kind === "human") return { kind: "person", actor_id: who.id };
    if (who.kind === "character") return { kind: "role", character_id: who.id };
    if (who.id === session) return { kind: "session", relation: "self", session_id: who.id };
    const child = subtasks.find(one => one.session.id === who.id);
    if (child) return { kind: "session", relation: "subtask", session_id: who.id, subagent_id: child.ref.id, title: subtaskTitle(child) };
    const plugin = plugins.get(who.id);
    return { kind: "session", relation: "conversation", session_id: who.id, ...(plugin ? { plugin_id: plugin } : {}) };
  };
  const root = board.nodes.find(node => isWorkRoot(node, session));
  const tasks = board.nodes.filter(node => node !== root).map((node): AgentBoardTask => {
    const tries = node.attempts.filter(attempt => attempt.generation === node.generation), latest = tries.at(-1), holder = holderOf(node);
    const commands = (latest?.receipts ?? []).flatMap(receipt => receipt.kind === "command" ? [receipt.commandId] : []);
    const from = node.from && sessionOf(node.from.board);
    // The SDK increments generation on handback. A child that finished its
    // run without reporting the step no longer owns it. Only its exact retained
    // authority can link back to that conversation, never its task name/key.
    const returned = !latest && holder?.kind === "session" && holder.relation === "self" && subtasks.find(child =>
      child.parentSession.id === session && child.authority?.board.id === board.ref.id
      && child.authority.node === node.id && child.authority.generation === node.generation);
    return {
      id: node.id, generation: node.generation, title: node.title, title_from: node.addedIn?.modelCall ? "ai" : "host", state: stateOf(node),
      ...(node.parent && node.parent !== root?.id ? { parent: node.parent } : {}),
      ...(node.dependsOn.length ? { after: [...node.dependsOn] } : {}),
      ...(holder ? { holder } : {}),
      ...(returned ? { returned_by: { subagent_id: returned.ref.id, session_id: returned.session.id } } : {}),
      ...(from ? { handed_from: { session_id: from, task_id: node.from!.node } } : {}),
      ...(latest ? { attempt: { session_id: latest.session.id, ...(latest.run ? { run_id: latest.run.id } : {}), commands } } : {}),
      ...(tries[0] ? { started_at_ms: tries[0].startedAtMs } : {}),
      ...(node.endedAtMs !== undefined ? { ended_at_ms: node.endedAtMs } : {}),
    };
  });
  return { session_id: session, version: board.version, tasks };
}

/**
 * Each conversation's board, read by its session: the conversation board the AI works on, never another copy. `watch` calls back
 * with the board as it is now and then on every change to it; a board that cannot be read is reported to `failed`, not shown empty.
 */
export function conversationBoardPort(runtime: Runtime, boards: ConversationBoards, index: SessionIndexStore) {
  // The plugin of another conversation a task was handed to: kept once read from the index, it never changes. A failed read is tried again.
  const plugins = new Map<string, string | undefined>();
  const read = async (session: string): Promise<AgentConversationBoardView> => {
    const board = await boards.read(session);
    for (const node of board.nodes) {
      const who = node.assignee;
      if (who?.kind !== "session" || who.id === session || plugins.has(who.id)) continue;
      const entry = await index.read(who.id).catch(() => null);
      if (entry !== null) plugins.set(who.id, entry?.owner.plugin_id);
    }
    return conversationBoardView(runtime, board, session, plugins, id => { const owner = boards.owner(id); return owner?.kind === "conversation" ? owner.session : undefined; });
  };
  return {
    read,
    // A spawned run belongs to the SDK. Its open questions and approvals survive
    // normal shutdown in the pending ledger, outside the Host's own run store.
    subtaskAsking(session: string, run: string) {
      return runtime.effects.pendings.openOf(session).some(one => one.origin?.run === run);
    },
    watchQuestions(changed: () => void) { return runtime.effects.pendings.subscribe(changed); },
    watch(session: string, listener: (view: AgentConversationBoardView) => void, failed: (error: unknown) => void): () => void {
      let stopped = false, reading: Promise<void> = Promise.resolve(), sent: number | undefined;
      // Reads run one after another, so a slow read never lands after the next one; a board already sent at its version is not
      // sent again (several changes can land before one read), unless a read failed since.
      const next = () => { reading = reading.then(async () => {
        if (stopped) return;
        const view = await read(session);
        if (!stopped && view.version !== sent) { sent = view.version; listener(view); }
      }).catch(error => { sent = undefined; if (!stopped) failed(error); }); };
      const stop = boards.watch(target => { if (target.kind === "conversation" && target.id === session) next(); });
      next();
      return () => { stopped = true; stop(); };
    },
  };
}
export type ConversationBoardPort = ReturnType<typeof conversationBoardPort>;
