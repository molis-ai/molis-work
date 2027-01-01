import {
  sessionsErrors as errors,
  type ExternalSessionControlState,
  type ExternalSessionBoardReadInput,
  type ExternalSessionBoardSetInput,
  type ExternalSessionBoardView,
} from "@molis-ai/molis-work-contracts/services/sessions";
import type { AgentFollowedSession, AgentFollowedSessionsCapability, AgentFollowedState, AgentFollowingConversation } from "@molis-ai/molis-work-contracts/services/agent-host";
import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import type { SessionControl } from "./control.js";
import type { SessionsPorts } from "./ports.js";
import { filedProject, findTopLevelTool, titleLine, type SessionsCaller } from "./runtime-view.js";
import { filedSessions } from "./session-queries.js";
import type { SessionsStore, StoredExternalSessionRow } from "./store.js";

/** What the board says of a session. One that asks, or would not stop, is the person's; one open elsewhere is under way there. */
const STANDS = {
  running: "running", stopping: "running", away: "running", asking: "waiting", stuck: "waiting", idle: "held", unknown: "unknown",
} as const satisfies Record<ExternalSessionControlState, AgentFollowedState>;

const refOf = ({ entry_id, session_key }: StoredExternalSessionRow): AgentFollowedSession => ({ entry_id, session_key });

/**
 * Sessions the person put on a conversation's task board (115-6). The task there is the only record of where one is shown; here its state
 * is told, and it is taken down once the session may no longer be read or belongs to another project. What came to it is `follow.ts`'s.
 */
export class SessionBoardPins {
  private board: AgentFollowedSessionsCapability | null = null;
  private readonly told = new Map<string, AgentFollowedState>();
  private checking: Promise<void> | null = null;
  private again = false;
  private closed = false;

  constructor(private readonly store: SessionsStore, private readonly ports: SessionsPorts, private readonly control: SessionControl) {
    control.onMoved(sessionKey => { this.tell(sessionKey); });
  }

  /** The Agent runtime runs: what the board said when the last one stopped is looked at again. */
  async connect(): Promise<void> {
    if (this.closed) return;
    await this.reach();
    for (const { project_id } of this.store.followed()) for (const session of await filedSessions(project_id, this.store, this.ports)) this.tellNews(session, project_id);
    await this.recheck();
  }

  private tellNews(session: StoredExternalSessionRow, project: string | null): void {
    const tool = findTopLevelTool(session.entry_id), news = this.store.news(session.session_key);
    const followed = Boolean(project && this.store.follow(project)?.following && !news?.skipped);
    if (tool) this.board?.tell(refOf(session), { tool: tool.display_name, new_count: followed ? news?.new_count ?? 0 : 0 });
  }

  /** How much is new in a session, for wherever a board shows it: nothing once it is left out or its project no longer followed. */
  async news(session: StoredExternalSessionRow): Promise<void> {
    this.tellNews(session, await this.filed(session));
  }

  /** Populates `told` with the tool name for a followed session whose project is already verified (even with 0 new messages). */
  tellFollowed(session: StoredExternalSessionRow, project_id: string): void {
    this.tellNews(session, project_id);
  }

  disconnect(): void { this.board = null; this.told.clear(); }

  close(): void { this.closed = true; this.disconnect(); }

  async read(input: ExternalSessionBoardReadInput, caller: SessionsCaller): Promise<ExternalSessionBoardView> {
    const { session } = await this.control.checked(input.session_key, caller);
    return this.view(session, await this.reach());
  }

  async set(input: ExternalSessionBoardSetInput, caller: SessionsCaller): Promise<ExternalSessionBoardView> {
    const { session, tool } = await this.control.checked(input.session_key, caller), board = await this.reach(), ref = refOf(session);
    if (input.shown && await board.handedBy(ref)) throw errors.board_unavailable("The session is a task on a board already", { key: "workbench.sessions.error.board-unavailable" });
    const on = await board.find(ref), to = input.shown && !on ? await this.offered(session, board) : null;
    if (input.shown && !on && !to) throw errors.board_unavailable("No conversation in the session's project can show it", { key: "workbench.sessions.error.board-unavailable" });
    await caller.beforeEffect?.();
    // The person may have closed the source, or moved the session, while the board was read (S-sessions-recheck-before-return).
    await this.control.checked(input.session_key, caller);
    if (to && await this.filed(session) !== to.project_id) throw errors.scope_changed("The session's project changed", { key: "workbench.sessions.error.scope-changed" });
    caller.assert_authority_current?.();
    if (!input.shown) await board.unfollow(ref);
    else if (to) {
      const state = STANDS[this.control.glance(session)];
      await board.follow(ref, { session_id: to.session_id, title: redactSecrets(titleLine(session.title) ?? tool.display_name), state });
      this.told.set(session.session_key, state);
      await this.news(session);
      this.tell(session.session_key);
    }
    return this.view(session, board);
  }

  /** Something the followed sessions depend on changed: what was read of them, the read scope, their project. */
  async recheck(): Promise<void> {
    if (!this.board || this.closed) return;
    if (this.checking) { this.again = true; return this.checking; }
    this.checking = (async () => {
      do {
        this.again = false;
        // One that cannot be read or taken down keeps the others from neither; it is looked at again at the next change and when the runtime starts.
        for (const ref of await this.board?.list() ?? []) await this.look(ref).catch(() => undefined);
      } while (this.again && !this.closed);
    })().catch(() => { /* The board itself could not be read; the same holds. */ }).finally(() => { this.checking = null; });
    return this.checking;
  }

  private async look(ref: AgentFollowedSession): Promise<void> {
    const board = this.board, session = this.store.getSession(ref.session_key);
    if (!board) return;
    if (!session || await this.filed(session) !== (await board.find(ref))?.project_id) {
      this.told.delete(ref.session_key);
      await board.unfollow(ref);
    } else this.tell(ref.session_key);
  }

  private tell(sessionKey: string): void {
    const { board } = this, session = board && this.store.getSession(sessionKey);
    if (!session) return;
    const state = STANDS[this.control.glance(session)];
    if (this.told.get(sessionKey) === state) return;
    this.told.set(sessionKey, state);
    board!.report(refOf(session), state).catch(() => { if (this.told.get(sessionKey) === state) this.told.delete(sessionKey); });
  }

  private async view(session: StoredExternalSessionRow, board: AgentFollowedSessionsCapability): Promise<ExternalSessionBoardView> {
    const on = await board.find(refOf(session)) ?? null, titled = (one: AgentFollowingConversation | null) => one && { title: one.title };
    const handed_by = await board.handedBy(refOf(session)) ?? null;
    return { session_key: session.session_key, on: titled(on), offered: titled(on || handed_by ? null : await this.offered(session, board)), handed_by: titled(handed_by) };
  }

  private async offered(session: StoredExternalSessionRow, board: AgentFollowedSessionsCapability): Promise<AgentFollowingConversation | null> {
    const project = await this.filed(session);
    return project && await board.latest(project, await this.ports.board!.plugins(project)) || null;
  }

  private filed(session: StoredExternalSessionRow): Promise<string | null> {
    return filedProject(session, this.store, this.ports);
  }

  private async reach(): Promise<AgentFollowedSessionsCapability> {
    if (!this.ports.board) throw errors.board_unavailable("No Agent runtime here", { key: "common.error.unavailable" });
    return this.board ??= await this.ports.board.ready();
  }
}
