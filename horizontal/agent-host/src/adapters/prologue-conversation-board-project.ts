import { createKeyedQueue } from "@molis-ai/molis-work-plugin-sdk";
import { randomUUID } from "node:crypto";
import type { ExactRef, Runtime } from "@prologue/sdk";
import type { AgentProjectConversation, AgentProjectConversationOverlap } from "@molis-ai/molis-work-contracts/services/agent-host";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentErrors } from "../errors.js";
import { followedOf, followedRef } from "./prologue-followed-cell.js";
import type { SessionIndex, SessionIndexStore } from "./prologue-session-index.js";
import { isJobStep, isWorkRoot } from "./prologue-board-nodes.js";

export type Board = ReturnType<Runtime["boards"]["get"]>;

export type Node = Board["nodes"][number];

/** One board per conversation, one per project, opened by key: the same key opens the same board, across restarts. The session is the conversation's first. */
export const CONVERSATION = "molis-conversation:";
export const PROJECT = "molis-project:";
export const conversationBoardKey = (session: string) => `${CONVERSATION}${session}`;
export const projectBoardKey = (project: string) => `${PROJECT}${project}`;

/** Finished cells a conversation's board keeps for the person to look back on; the project board keeps none. */
export const CONVERSATION_KEEP_FINISHED = 64;

export const ENDED_CELL: readonly Node["state"][] = ["succeeded", "failed", "cancelled"];

const NOT_OURS: readonly unknown[] = ["TASKBOARD_CONFLICT", "TASKBOARD_STALE_GENERATION"];

export const codeOf = (error: unknown) => (error as { code?: unknown } | undefined)?.code;

/** What a conversation's latest main round covers: the directory it runs in, the files it named or wrote. */
export interface ConversationScope {
  run_id?: string;
  /** The name the latest round gave the conversation (a conversation made under a placeholder is shown by it). */
  title?: string;
  task: string;
  directory: string;
  paths: string[];
  touched: string[];
  /** While its next round waits for another conversation: the cell that waits, whom it waits for, and the wait. */
  queue?: { cell: string; after: string; wait_id?: string };
}

/** Where the scopes live: one record per project, by conversation, beside the Host's other records. */
export interface ConversationScopeStore {
  load(project: string): Promise<Record<string, ConversationScope>>;
  save(project: string, scopes: Record<string, ConversationScope>): Promise<void>;
}

const FILE = /(?:^|[\s`'"(（「【：:，,；;@])((?:[\p{L}\p{M}\p{N}_.@-]+\/)*[\p{L}\p{M}\p{N}_@-][\p{L}\p{M}\p{N}_.@-]*\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|json|md|mdx|css|scss|html|vue|svelte|py|rs|go|java|kt|swift|rb|php|c|cc|cpp|h|hpp|yml|yaml|toml|sh|sql|txt|csv))(?=$|[\s`'")）」】：:，,。；;!?！？]|#)/gu;

const FOLDER = /(?:^|[\s`'"(（「【：:，,；;@])((?:[\p{L}\p{M}\p{N}_.@-]+\/)+)(?=$|[\s`'")）」】：:，,。；;])/gu;

/** The files and folders a task or plan names, as relative paths (a folder ends with "/"). */
export function workPaths(text: string): string[] {
  const found = new Set<string>();
  for (const pattern of [FILE, FOLDER]) {
    for (const match of text.matchAll(pattern)) {
      const path = match[1]!.replace(/^\.\//, "");
      if (!path || path.startsWith("/") || path.includes("..") || /^https?:/.test(path)) continue;
      found.add(path);
    }
  }
  return [...found];
}

/** Two paths overlap when they are the same file, or one is a folder holding the other. */
function overlapping(a: readonly string[], b: readonly string[]): string[] {
  const hit = new Set<string>();
  for (const left of a) for (const right of b) {
    if (left === right || left.endsWith("/") && right.startsWith(left)) hit.add(right);
    else if (right.endsWith("/") && left.startsWith(right)) hit.add(left);
  }
  return [...hit];
}

/** Whose a board is, as its key says. Kept for every board this process opened or found again after a restart. */
export type BoardOwner = { kind: "conversation"; session: string; project: string } | { kind: "project"; project: string };

/**
 * The one permission question a board rule asks the Host: may the calling conversation read or write a board of this
 * project. The Host answers it with its unified permission check; this module never decides it itself.
 */
interface BoardPermissionRequest {
  readonly caller: SessionIndex["owner"];
  readonly target: { readonly kind: BoardOwner["kind"]; readonly project: string };
  readonly action: "read" | "write";
}

export type BoardPermission = (request: BoardPermissionRequest) => boolean;

/** Handed out and done by the plugin itself: it is nobody's conversation but the one that handed it out. */
const isPart = ({ handed_from }: Pick<SessionIndex, "handed_from">) => handed_from !== undefined && !handed_from.taken_as;

/**
 * A session of another tool or a background job ends no work of the conversation's: whoever waits for the conversation does not wait for it. Nor is the cell that
 * holds a work's rounds together (`isWorkRoot`) a step of it: it stays as long as the conversation does, with nothing left to do.
 */
const unfinished = (board: Board) => board.nodes.some(node => !ENDED_CELL.includes(node.state) && !followedOf(node) && !isJobStep(node) && !isWorkRoot(node, node.assignee?.id ?? ""));

export interface BoardRegistryContext {
  readonly runtime: Runtime;
  readonly index: SessionIndexStore;
  readonly owners: Map<string, BoardOwner>;
  readonly opening: Map<string, Promise<ExactRef<"task-board">>>;
  readonly scopes: Map<string, Record<string, ConversationScope>>;
  conversationOf(board: string): string | null | undefined;
  serial<T>(projectId: string, work: () => Promise<T>): Promise<T>;
  scopesOf(projectId: string): Promise<Record<string, ConversationScope>>;
  persist(projectId: string, held: Record<string, ConversationScope>): Promise<void>;
  indexOf(session: string): Promise<SessionIndex>;
  conversation(saved: SessionIndex): Promise<ExactRef<"task-board">>;
  projectBoard(project: string): Promise<ExactRef<"task-board">>;
}

export function createBoardRegistryContext(runtime: Runtime, index: SessionIndexStore, store: ConversationScopeStore): BoardRegistryContext {
  const owners = new Map<string, BoardOwner>();
  const conversationOf = (board: string): string | null | undefined => {
    const owner = owners.get(board);
    // A conversation's board goes with it. One that is there and nobody is known to have is not told of.
    return owner ? owner.kind === "conversation" ? owner.session : undefined : runtime.boards.refs().some(ref => ref.id === board) ? undefined : null;
  };
  const scopes = new Map<string, Record<string, ConversationScope>>();
  // One project's scopes change one after another.
  const { run: serial } = createKeyedQueue();
  const scopesOf = async (projectId: string) => {
    let held = scopes.get(projectId);
    if (!held) {
      held = await store.load(projectId);
      scopes.set(projectId, held);
    }
    return held;
  };
  // Saves go through the Host's write fence: one it refuses (its caller no longer current) leaves the scopes as stored, so the
  // cached copy, already changed in place, is dropped and the next read loads them again.
  const persist = async (projectId: string, held: Record<string, ConversationScope>): Promise<void> => {
    try { await store.save(projectId, held); }
    catch (error) { scopes.delete(projectId); throw error; }
  };
  const opening = new Map<string, Promise<ExactRef<"task-board">>>();
  const open = (key: string, keepFinished: number, owner: BoardOwner) => {
    let held = opening.get(key);
    if (!held) {
      held = runtime.boards.open({ key, keepFinished }).then(board => {
        owners.set(board.ref.id, owner);
        return board.ref;
      });
      opening.set(key, held);
      held.catch(() => opening.delete(key));
    }
    return held;
  };
  const indexOf = async (session: string) => {
    const saved = await index.read(session);
    if (!saved) throw agentErrors.session_unknown("Cannot load the session for its task board", { key: "workbench.agent-host.error.board-unavailable" });
    return saved;
  };
  const conversation = (saved: SessionIndex) => {
    const session = saved.ref.id;
    return open(conversationBoardKey(saved.conversation ?? session), CONVERSATION_KEEP_FINISHED, { kind: "conversation", session, project: saved.owner.project_id });
  };
  const projectBoard = (project: string) => open(projectBoardKey(project), 0, { kind: "project", project });
  return { runtime, index, owners, opening, scopes, conversationOf, serial, scopesOf, persist, indexOf, conversation, projectBoard };
}

/** One cell, through the board's own version races; one that is there by now is fine. */
async function addCell(runtime: Runtime, ref: ExactRef<"task-board">, cell: Parameters<Runtime["boards"]["add"]>[0]["nodes"][number]) {
  for (let tries = 0; ; tries++) {
    try { await runtime.boards.add({ ref, expectedVersion: runtime.boards.get(ref).version, nodes: [cell] }); return; }
    catch (error) {
      if (runtime.boards.get(ref).nodes.some(node => node.id === cell.id)) return;
      if (codeOf(error) !== "TASKBOARD_CONFLICT" || tries >= 2) throw error;
    }
  }
}

/**
 * End a cell the App keeps (a conversation's cell on the project board), retrying the board's own version races. One that
 * another end took down meanwhile (the project board keeps no finished cell) is ended already. A round queued behind it
 * sees how it ended: the board keeps a finished cell a wait still watches until that wait is over.
 */
async function settleCell(runtime: Runtime, ref: ExactRef<"task-board">, nodeId: string, to: "succeeded" | "cancelled", note: string) {
  for (let tries = 0; ; tries++) {
    const node = runtime.boards.get(ref).nodes.find(one => one.id === nodeId);
    if (!node || ENDED_CELL.includes(node.state)) return;
    try {
      if (to === "succeeded" && node.state !== "running")
        await runtime.boards.transition({ ref, nodeId, to: "running", scope: { node: nodeId, generation: node.generation } });
      await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId, by: undefined, app: true, note, atMs: Date.now(), to });
      return;
    } catch (error) {
      if (codeOf(error) === "TASKBOARD_NOT_FOUND" && !runtime.boards.get(ref).nodes.some(one => one.id === nodeId)) return;
      if (!NOT_OURS.includes(codeOf(error)) || tries >= 2) throw error;
    }
  }
}

/** The saved scope supplies display details, never the project that owns a conversation. */
async function inProject(ctx: BoardRegistryContext, projectId: string, session: string) {
  const saved = await ctx.index.read(session).catch(() => undefined);
  return saved?.owner.project_id === projectId ? saved : undefined;
}

/** The project's board has a cell of its own for each followed session, for as long as a conversation there follows it. */
async function mirrorFollowedCells(ctx: BoardRegistryContext, ref: ExactRef<"task-board">, board: Board) {
  for (const node of board.nodes) {
    const session = followedOf(node);
    if (!session) continue;
    const followed = ctx.runtime.boards.assignedTo(followedRef(session)).some(held => ctx.owners.get(held.ref.id)?.kind === "conversation");
    const there = ctx.runtime.boards.get(ref).nodes.some(one => one.id === node.id);
    if (!followed && there) await settleCell(ctx.runtime, ref, node.id, "cancelled", "No longer followed");
    else if (followed && !there) await addCell(ctx.runtime, ref, { id: node.id, title: node.title, dependsOn: [], onFailure: "block-for-human", assignee: followedRef(session) });
  }
}

async function syncProjectCell(
  ctx: BoardRegistryContext,
  live: (session: string) => boolean,
  closing: ReadonlySet<string>,
  projectId: string,
  session: string,
  reserveWait: boolean,
): Promise<void> {
  const saved = await ctx.indexOf(session);
  if (saved.owner.project_id !== projectId) throw agentErrors.history_scope("Project does not own this conversation", { key: "common.error.forbidden" });
  // A part is on the board of the conversation that handed it out, and that one is the project's. One another plugin took is a conversation of that plugin's as well.
  if (isPart(saved)) return;
  const mine = await ctx.conversation(saved), board = ctx.runtime.boards.get(mine);
  const ref = await ctx.projectBoard(projectId), cell = ctx.runtime.boards.get(ref).nodes.find(node => node.id === mine.id);
  await mirrorFollowedCells(ctx, ref, board);
  const title = (await ctx.scopesOf(projectId))[session]?.title ?? saved.title;
  const neededForWait = live(session) && (reserveWait || Object.values(await ctx.scopesOf(projectId)).some(scope => scope.queue?.after === session));
  if (!closing.has(session) && (neededForWait || unfinished(board))) {
    if (cell && !ENDED_CELL.includes(cell.state)) return;
    for (let tries = 0; ; tries++) {
      try {
        await ctx.runtime.boards.add({ ref, expectedVersion: ctx.runtime.boards.get(ref).version, nodes: [{ id: mine.id,
          title: title || (tryUiText("workbench.agent-host.board.conversation") ?? "Conversation"), dependsOn: [], onFailure: "block-for-human", assignee: saved.ref }] });
        return;
      } catch (error) { if (codeOf(error) !== "TASKBOARD_CONFLICT" || tries >= 2) throw error; }
    }
  }
  // A conversation ended with work in hand did not finish it: a round queued behind it is held for the person.
  if (cell) await settleCell(ctx.runtime, ref, cell.id, closing.has(session) ? "cancelled" : "succeeded",
    closing.has(session)
      ? tryUiText("workbench.agent-host.board.closed-cancelled") ?? "This conversation ended and unfinished work was cancelled"
      : tryUiText("workbench.agent-host.board.closed-done") ?? "All work in this conversation finished");
}

type WorkScope = { session_id?: string; directory: string; paths: string[] };
async function readProjectConversations(
  ctx: BoardRegistryContext,
  live: (session: string) => boolean,
  projectId: string,
): Promise<AgentProjectConversation[]> {
  const held = await ctx.scopesOf(projectId), cells = ctx.runtime.boards.get(await ctx.projectBoard(projectId)).nodes;
  const items: AgentProjectConversation[] = [], parts: Array<{ of: string | undefined; scope: ConversationScope }> = [];
  for (const [session, scope] of Object.entries(held)) {
    const saved = await inProject(ctx, projectId, session);
    if (!saved) continue;
    // A part a conversation handed out is that conversation's work, and so are the files it works on.
    if (isPart(saved)) { parts.push({ of: ctx.conversationOf(saved.handed_from!.board) ?? undefined, scope }); continue; }
    const mine = await ctx.conversation(saved), cell = cells.find(node => node.id === mine.id);
    const { nodes } = ctx.runtime.boards.get(mine), queued = scope.queue && nodes.find(node => node.id === scope.queue!.cell && !ENDED_CELL.includes(node.state));
    // A session of another tool goes on by itself: only one that asks is the person's.
    const inHand = cell && !ENDED_CELL.includes(cell.state) || nodes.some(node => followedOf(node) && node.state === "blocked");
    const state = live(session) ? "running" : queued ? "waiting-conversation" : inHand ? "waiting-person" : "idle";
    items.push({ session_id: session, title: scope.title ?? saved.title, doing: scope.task, state, directory: scope.directory,
      paths: [...new Set([...scope.paths, ...scope.touched])], updated_at_ms: cell?.reports.at(-1)?.atMs ?? 0,
      ...(queued ? { waits_for: [scope.queue!.after], ...(scope.queue!.wait_id ? { wait_id: scope.queue!.wait_id } : {}) } : {}) });
  }
  for (const { of, scope } of parts) {
    const item = items.find(one => one.session_id === of && one.directory === scope.directory);
    if (item) item.paths = [...new Set([...item.paths, ...scope.paths, ...scope.touched])];
  }
  return items.sort((a, b) => b.updated_at_ms - a.updated_at_ms);
}

function overlaps(items: AgentProjectConversation[], probe: WorkScope): AgentProjectConversationOverlap[] {
  return items.flatMap(conversation => {
    if (conversation.session_id === probe.session_id || conversation.state === "idle" || conversation.directory !== probe.directory) return [];
    const paths = overlapping(probe.paths, conversation.paths);
    return paths.length ? [{ conversation, paths }] : [];
  });
}

async function queueProjectCell(
  ctx: BoardRegistryContext,
  sync: (projectId: string, session: string, reserveWait?: boolean) => Promise<void>,
  session: string,
  input: { after: string; task: string; directory: string; paths: string[]; person: string },
): Promise<{ board: ExactRef<"task-board">; cell: string; target: { board: string; node: string; title: string } }> {
  const saved = await ctx.indexOf(session), projectId = saved.owner.project_id, projectRef = await ctx.projectBoard(projectId);
  const other = await ctx.index.read(input.after).catch(() => undefined);
  if (!other || other.owner.project_id !== projectId || input.after === session) throw agentErrors.session_unknown("Wait target is not another session in this project", { key: "workbench.agent-host.error.wait-other-session" });
  await sync(projectId, input.after, true);
  const theirs = await ctx.conversation(await ctx.indexOf(input.after)), target = ctx.runtime.boards.get(projectRef).nodes.find(node => node.id === theirs.id);
  if (!target || ENDED_CELL.includes(target.state)) throw agentErrors.collaboration_conflict("Wait target has no active work", { key: "workbench.agent-host.error.wait-finished" });
  const ref = await ctx.conversation(await ctx.indexOf(session)), cell = `queue-${randomUUID().slice(0, 12)}`;
  await ctx.runtime.boards.add({ ref, expectedVersion: ctx.runtime.boards.get(ref).version, nodes: [{ id: cell,
    title: tryUiText("workbench.agent-host.board.wait-title", { title: target.title }) ?? `Wait for "${target.title}" to finish first`, dependsOn: [], onFailure: "block-for-human", assignee: saved.ref }] });
  await ctx.runtime.boards.report({ ref, expectedVersion: ctx.runtime.boards.get(ref).version, nodeId: cell, by: undefined, human: { kind: "human", id: input.person }, override: true,
    note: tryUiText("workbench.agent-host.board.wait-note", { title: target.title }) ?? `You chose to wait for "${target.title}" to finish first`, atMs: Date.now() });
  await ctx.serial(projectId, async () => {
    const held = await ctx.scopesOf(projectId);
    held[session] = { task: input.task, directory: input.directory, paths: [...input.paths], touched: held[session]?.touched ?? [],
      queue: { cell, after: input.after } };
    await ctx.persist(projectId, held);
  });
  await sync(projectId, session);
  return { board: ref, cell, target: { board: projectRef.id, node: target.id, title: target.title } };
}

async function releaseProjectQueue(
  ctx: BoardRegistryContext,
  sync: (projectId: string, session: string, reserveWait?: boolean) => Promise<void>,
  projectId: string,
  by: { wait_id: string; session?: string } | { session: string; cell: string },
  person: string,
  note: string,
): Promise<boolean> {
  const left = await ctx.serial(projectId, async () => {
    const held = await ctx.scopesOf(projectId);
    const session = by.session ?? Object.keys(held).find(one => held[one]!.queue?.wait_id === (by as { wait_id: string }).wait_id);
    const queue = session === undefined ? undefined : held[session]?.queue;
    if (!session || !queue || ("cell" in by ? queue.cell !== by.cell : queue.wait_id !== by.wait_id)) return undefined;
    const saved = await inProject(ctx, projectId, session);
    if (!saved) return undefined;
    const ref = await ctx.conversation(saved);
    let open = false;
    for (let tries = 0; ; tries++) {
      const board = ctx.runtime.boards.get(ref), node = board.nodes.find(one => one.id === queue.cell);
      if (!node || ENDED_CELL.includes(node.state)) break;
      try {
        await ctx.runtime.boards.report({ ref, expectedVersion: board.version, nodeId: queue.cell, by: undefined, human: { kind: "human", id: person }, override: true, note, atMs: Date.now(), to: "cancelled" });
        open = true;
        break;
      } catch (error) { if (codeOf(error) !== "TASKBOARD_CONFLICT" || tries >= 2) throw error; }
    }
    const now = await ctx.scopesOf(projectId);
    delete now[session]?.queue;
    await ctx.persist(projectId, now);
    return { session, open };
  });
  if (left) await sync(projectId, left.session);
  return left?.open ?? false;
}

/** Project-level board projection, scope tracking, overlap reads, and conversation queueing. */
export function createProjectBoardProjection(
  ctx: BoardRegistryContext,
  live: (session: string) => boolean,
  closing: ReadonlySet<string>,
  taken: Map<string, string>,
) {
  const sync = (projectId: string, session: string, reserveWait = false) => syncProjectCell(ctx, live, closing, projectId, session, reserveWait);
  const project = {
    /** The title supplied by the conversation's round for this project. */
    async title(projectId: string, session: string): Promise<string | undefined> {
      const title = (await ctx.scopesOf(projectId))[session]?.title;
      return title !== undefined && await inProject(ctx, projectId, session) ? title : undefined;
    },
    sync,
    /** The sessions of the conversations that have a cell of their own on the project's board, read from that board alone. */
    async inHand(projectId: string): Promise<string[]> {
      const { nodes } = ctx.runtime.boards.get(await ctx.projectBoard(projectId));
      return [...new Set(nodes.filter(node => !ENDED_CELL.includes(node.state) && !followedOf(node))
        .flatMap(node => [ctx.conversationOf(node.id), node.assignee?.id]).filter(id => typeof id === "string"))];
    },
    async read(projectId: string, probe?: WorkScope) {
      const items = await readProjectConversations(ctx, live, projectId);
      return { items, overlaps: probe ? overlaps(items, probe) : [] };
    },
    async related(projectId: string, session: string, file?: string) {
      const items = await readProjectConversations(ctx, live, projectId);
      const mine = items.find(item => item.session_id === session);
      return { mine, overlaps: mine ? overlaps(items, file === undefined ? mine : { ...mine, paths: [file] }) : [] };
    },
    /** Among these plugins' conversations here that are still open, the one a round last started in. */
    async latest(projectId: string, plugins: readonly string[]): Promise<string | undefined> {
      const found: SessionIndex[] = [];
      for (const session of Object.keys(await ctx.scopesOf(projectId))) {
        const saved = await inProject(ctx, projectId, session);
        if (saved && !saved.continued_by && !isPart(saved) && plugins.includes(saved.owner.plugin_id)) found.push(saved);
      }
      const startedAt = ({ attempts }: SessionIndex) => Date.parse(attempts.at(-1)?.started_at ?? "") || 0;
      for (const saved of found.sort((a, b) => startedAt(b) - startedAt(a))) {
        if ((await ctx.runtime.sessions.open(saved.ref))?.state === "active") return saved.ref.id;
      }
      return undefined;
    },
    async begin(session: string, round: { run_id: string; title?: string; task: string; directory: string; paths: string[] }, stillCurrent: () => void): Promise<void> {
      const projectId = (await ctx.indexOf(session)).owner.project_id;
      await ctx.serial(projectId, async () => {
        const held = await ctx.scopesOf(projectId), before = held[session];
        stillCurrent();
        const title = round.title ?? before?.title;
        held[session] = { run_id: round.run_id, ...(title ? { title } : {}), task: round.task, directory: round.directory, paths: [...round.paths],
          touched: before?.directory === round.directory ? before.touched : [] };
        await ctx.persist(projectId, held);
      });
      await sync(projectId, session);
    },
    /** A main round ended: its project cell stays only while the conversation's board still has unfinished cells. */
    async ended(session: string): Promise<void> {
      await sync((await ctx.indexOf(session)).owner.project_id, session);
    },
    /** A file a conversation's round is about to write joins its scope. */
    async touch(session: string, path: string): Promise<void> {
      const projectId = (await ctx.indexOf(session)).owner.project_id;
      await ctx.serial(projectId, async () => {
        const held = await ctx.scopesOf(projectId), scope = held[session];
        if (!scope || scope.touched.includes(path) || scope.paths.includes(path)) return;
        scope.touched = [...scope.touched, path];
        await ctx.persist(projectId, held);
      });
    },
    queueCell: (session: string, input: { after: string; task: string; directory: string; paths: string[]; person: string }) => queueProjectCell(ctx, sync, session, input),
    async takeQueued(session: string, waitId: string, person: string, note: string): Promise<boolean> {
      if (taken.get(session) === waitId) return true;
      if (!await project.release((await ctx.indexOf(session)).owner.project_id, { wait_id: waitId, session }, person, note)) return false;
      taken.set(session, waitId);
      return true;
    },
    /** A round of this conversation was accepted: what a start took out of the queue is used up. */
    queueStarted(session: string): void { taken.delete(session); },
    /** The queue's wait is armed: it is what the person gives up later. */
    async armed(session: string, waitId: string): Promise<AgentProjectConversation | undefined> {
      const projectId = (await ctx.indexOf(session)).owner.project_id;
      await ctx.serial(projectId, async () => {
        const held = await ctx.scopesOf(projectId), scope = held[session];
        if (!scope?.queue) return;
        scope.queue = { ...scope.queue, wait_id: waitId };
        await ctx.persist(projectId, held);
      });
      return (await project.read(projectId)).items.find(item => item.session_id === session);
    },
    release: (projectId: string, by: { wait_id: string; session?: string } | { session: string; cell: string }, person: string, note: string) =>
      releaseProjectQueue(ctx, sync, projectId, by, person, note),
  };
  return project;
}
