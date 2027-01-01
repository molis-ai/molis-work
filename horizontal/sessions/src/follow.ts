import type { SelfRunning } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  EXTERNAL_SESSION_SURFACE,
  sessionsActions,
  sessionsErrors as errors,
  type ExternalSessionFollowReadInput,
  type ExternalSessionFollowSeenInput,
  type ExternalSessionFollowSetInput,
  type ExternalSessionFollowSkipInput,
  type ExternalSessionFollowView,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { getSessionAdapter } from "./adapters/index.js";
import type { DiscoveryCoordinator } from "./discovery.js";
import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import type { AddedEntry, SessionsPorts } from "./ports.js";
import {
  assertPersonalCaller, filedProject, findTopLevelTool, isPersonalCaller, isSourceCurrentlyAllowed, nowDate, nowIso, sourceKey, type SessionsCaller,
} from "./runtime-view.js";
import { filedSessions, followCounts, requireProjectAiRead, sourceContext, type ActiveSessionOperations } from "./session-queries.js";
import type { SessionsStore, StoredExternalSessionRow, StoredNews } from "./store.js";

/** A source that is a program to start or a service to ask is looked at less often than files on this computer. */
const ASK_EVERY_MS = 5 * 60_000;
/** A source that has not answered within this is left to itself: the round ends without it, and the next ones go on with the others. */
const ANSWER_WITHIN_MS = 60_000;
/** A round reads one session after another: what it finds is told to the pages together. */
export const SESSIONS_TOLD_AFTER_MS = 300;
/** A tool that does not say when its turn is over is taken to have stopped once it has been quiet this long. */
const QUIET_MS = 5 * 60_000;
/** Some tools write the time of an activity in whole seconds: one read this soon after it may not have had all of it. */
const SAME_MOMENT_MS = 2_000;

/** How much was said in a session so far, and whether it had stopped when it was last looked at. Never what was said. */
export interface SessionStanding { readonly session_key: string; readonly project_id: string; readonly total: number; readonly stopped: boolean }
/** Heard once news of a session was read, or what is new in it changed otherwise: it was seen, left out or is no longer followed (`added` 0). Counts and places, never what was said. */
export interface SessionNewsRead {
  readonly session: StoredExternalSessionRow;
  readonly project_id: string;
  readonly news: StoredNews;
  /** How many messages this read found. */
  readonly added: number;
}

const FRESH: Omit<StoredNews, "session_key"> = {
  skipped: false, cursor: null, read_revision: null, read_at: null, total: 0, new_count: 0, new_from: null, last_position: null, changed_at: null, ended: null, lost_at: null,
};

/**
 * News of the sessions in the projects the person follows (115-12): the one place it is read. The lists, the project's home, the brief,
 * the task board and a waiting round all take it from here. No model is asked, and only counts, times and places are kept.
 */
export class SessionFollows {
  private checking: Promise<void> | null = null;
  /** The sources being looked at, by key. One that does not answer stays here and keeps no other waiting. */
  private readonly looking = new Map<string, Promise<void>>();
  private readonly stopping = new Map<string, AbortController>();
  private readonly inFlight = new Map<string, Set<{ readonly project_id: string; readonly controller: AbortController }>>();
  private readonly retryAt = new Map<string, number>();
  private readonly listeners = new Set<(read: SessionNewsRead) => void>();
  private readonly checkedListeners = new Set<(project_id: string) => void>();
  private readonly changedListeners = new Set<(project_id: string) => void>();
  private readonly standingListeners = new Set<(stands: SessionStanding, first: boolean) => void>();
  /** How each session stood when that was last said. */
  private readonly stood = new Map<string, string>();
  /** What the last round saw of each project's sessions, and the projects that are about to be told of. */
  private readonly shown = new Map<string, string>();
  private readonly telling = new Set<string>();
  private tells: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(
    private readonly store: SessionsStore, private readonly ports: SessionsPorts,
    private readonly discovery: DiscoveryCoordinator, private readonly activeOps: ActiveSessionOperations,
    private readonly onTracked?: (session: StoredExternalSessionRow, project_id: string) => void,
  ) {}

  onNews(listener: (read: SessionNewsRead) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Heard once a round has looked at every session of a project, also when nothing was new: when it was last looked at is on the page. */
  onChecked(listener: (project_id: string) => void): () => void {
    this.checkedListeners.add(listener);
    return () => { this.checkedListeners.delete(listener); };
  }

  /**
   * Heard once anything a page shows of a project's sessions may have changed: what is new in them, whether one is at work, its name, which there
   * are, and whether they are followed. What changes one after another is said together (`SESSIONS_TOLD_AFTER_MS`), once for each project.
   */
  onChanged(listener: (project_id: string) => void): () => void {
    this.changedListeners.add(listener);
    return () => { this.changedListeners.delete(listener); };
  }

  /** Heard for each session of a followed project once a round has looked at it, and again only once it stands otherwise. `first`: it was not looked at before since the Host started. */
  onStands(listener: (stands: SessionStanding, first: boolean) => void): () => void {
    this.standingListeners.add(listener);
    return () => { this.standingListeners.delete(listener); };
  }
  /** How a session stands that the project's AI may wait for (`assertAwaitable`), as it was last looked at. */
  async stands(session_key: string, project_id: string): Promise<SessionStanding & { readonly title: string }> {
    await this.assertAwaitable(session_key, project_id);
    const session = this.store.getSession(session_key)!;
    return { ...this.standing(session, project_id), title: redactSecrets(session.title ?? "") };
  }
  private standing(session: StoredExternalSessionRow, project_id: string): SessionStanding {
    return { session_key: session.session_key, project_id, total: this.store.news(session.session_key)?.total ?? 0, stopped: this.hasStopped(session) };
  }
  private sayStanding(session_key: string, project_id: string): void {
    const session = this.store.getSession(session_key);
    if (!session) return;
    const stands = this.standing(session, project_id), said = JSON.stringify(stands);
    const before = this.stood.get(session_key);
    if (before === said) return;
    this.stood.set(session_key, said);
    for (const listener of this.standingListeners) listener(stands, before === undefined);
  }

  private tell(project_id: string): void {
    this.telling.add(project_id);
    if (!this.closed) this.tells ??= setTimeout(() => {
      const projects = [...this.telling];
      this.telling.clear(); this.tells = undefined;
      for (const project of projects) for (const listener of this.changedListeners) listener(project);
    }, SESSIONS_TOLD_AFTER_MS);
  }

  private say(read: SessionNewsRead): void {
    for (const listener of this.listeners) listener(read);
    this.tell(read.project_id);
  }
  private sayOf(session: StoredExternalSessionRow, project_id: string): void {
    const news = this.store.news(session.session_key);
    if (news) this.say({ session, project_id, news, added: 0 });
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.tells);
    for (const stop of this.stopping.values()) stop.abort(new Error("Sessions service closed"));
    this.stopping.clear();
    for (const entries of this.inFlight.values()) for (const entry of entries) entry.controller.abort(new Error("Sessions service closed"));
    this.inFlight.clear();
  }

  get anyInFlight(): boolean { return this.inFlight.size > 0; }

  abortSession(sessionKey: string, reason = "Session follow changed"): void {
    const active = this.inFlight.get(sessionKey);
    if (!active) return;
    this.inFlight.delete(sessionKey);
    for (const entry of active) entry.controller.abort(new Error(reason));
  }

  async abortInvalid(covers: (session: StoredExternalSessionRow) => boolean): Promise<void> {
    const remaining: Array<[string, StoredExternalSessionRow, Set<{ readonly project_id: string; readonly controller: AbortController }>]> = [];
    for (const [sessionKey, entries] of [...this.inFlight]) {
      const session = this.store.getSession(sessionKey);
      if (!session || !covers(session)) this.abortSession(sessionKey, "Session left the read scope");
      else remaining.push([sessionKey, session, entries]);
    }
    for (const [sessionKey, session, entries] of remaining) {
      const current = await filedProject(session, this.store, this.ports);
      for (const entry of [...entries]) {
        if (current !== entry.project_id) {
          entries.delete(entry);
          entry.controller.abort(new Error("Session project filing changed"));
        }
      }
      if (!entries.size && this.inFlight.get(sessionKey) === entries) this.inFlight.delete(sessionKey);
    }
  }

  purgeProject(projectId: string): void {
    this.shown.delete(projectId);
    this.stopping.get(projectId)?.abort(new Error("Project deleted"));
    this.stopping.delete(projectId);
    for (const [sessionKey, entries] of [...this.inFlight]) {
      for (const entry of [...entries]) {
        if (entry.project_id !== projectId) continue;
        entries.delete(entry);
        entry.controller.abort(new Error("Project deleted"));
      }
      if (!entries.size && this.inFlight.get(sessionKey) === entries) this.inFlight.delete(sessionKey);
    }
  }

  async read(_input: ExternalSessionFollowReadInput, caller: SessionsCaller): Promise<ExternalSessionFollowView> {
    return this.view(this.projectOf(caller));
  }

  async set({ following }: ExternalSessionFollowSetInput, caller: SessionsCaller): Promise<ExternalSessionFollowView> {
    const project_id = this.projectOf(caller);
    if (!following) await this.stop(caller);
    else {
      await caller.beforeEffect?.();
      caller.assert_authority_current?.();
      this.store.setFollow(project_id, true, nowIso(this.ports));
      this.tell(project_id);
      this.check(undefined, other => other !== project_id).catch(() => { /* The next round looks again. */ });
    }
    return this.view(project_id);
  }

  /** Less is done after it, so whoever may stop what runs by itself in the project may stop this. */
  async stop(caller: SessionsCaller): Promise<Record<string, never>> {
    const { project_id } = caller;
    if (!project_id) throw errors.project_required("Following needs a current project", { key: "workbench.sessions.error.project-required" });
    await caller.beforeEffect?.();
    caller.assert_authority_current?.();
    if (this.store.follow(project_id)) this.store.setFollow(project_id, false, nowIso(this.ports));
    // What is being read is let go of at once, and nothing of it is kept.
    this.stopping.get(project_id)?.abort(new Error("No longer followed"));
    this.stopping.delete(project_id);
    for (const session of await filedSessions(project_id, this.store, this.ports)) this.sayOf(session, project_id);
    this.tell(project_id);
    return {};
  }

  /** The project's one row in the table of what runs by itself; none until the person first turned it on. */
  running(project_id: string | null, words: { title: string; label: string }): SelfRunning[] {
    const follow = project_id === null ? null : this.store.follow(project_id);
    return follow ? [{ id: "follow", title: words.title, when: { every_minutes: 1 }, next_at: null, state: follow.following ? "on" : "off",
      ...(follow.checked_at ? { last: { at: follow.checked_at, state: "done" as const } } : {}),
      open: { kind: "surface", surface: EXTERNAL_SESSION_SURFACE, id: null, title: words.label, label: words.label },
      ...(follow.following ? { stop: { action: { capability_id: sessionsActions.followStop.capability_id }, input: {} } } : {}) }] : [];
  }

  async skip({ session_key, skipped }: ExternalSessionFollowSkipInput, caller: SessionsCaller): Promise<Record<string, never>> {
    const { session, project_id } = await this.checked(session_key, caller);
    await caller.beforeEffect?.();
    this.abortSession(session_key, "Session follow skipped");
    this.store.saveNews({ ...FRESH, session_key, ...this.store.news(session.session_key), skipped });
    this.sayOf(session, project_id);
    return {};
  }

  /** The person was shown the session up to `position`: what this Host had not read yet is read first, so it does not come back as new. */
  async seen({ session_key, position }: ExternalSessionFollowSeenInput, caller: SessionsCaller): Promise<Record<string, never>> {
    const { session, project_id } = await this.checked(session_key, caller);
    if (!this.store.follow(project_id)?.following || this.store.news(session_key)?.skipped) return {};
    const before = this.store.news(session_key)?.last_position, added = await this.readOne(session, project_id, caller.signal, { always: true });
    if (added === null) return {};
    await caller.beforeEffect?.();
    const news = this.store.news(session_key), at = added.findIndex(entry => entry.position === position);
    // Shown less than was read before, it keeps what is new until the page has it.
    if (!news || (at < 0 && position !== before && position !== news.last_position)) return {};
    const later = (at < 0 && position === news.last_position ? [] : added.slice(at + 1)).filter(isMessage);
    this.store.saveNews({ ...news, new_count: later.length, new_from: later[0]?.position ?? null });
    this.sayOf(session, project_id);
    return {};
  }

  /** Reads what came to a session just now, before someone else reads the session itself: what they are then told to have seen is never more than they did. */
  async catchUp(session_key: string, project_id: string | null, signal?: AbortSignal): Promise<void> {
    const session = this.store.getSession(session_key);
    if (!session || !project_id || this.store.news(session_key)?.skipped || await filedProject(session, this.store, this.ports) !== project_id) return;
    await this.readOne(session, project_id, signal, { always: true }).catch(() => { /* The session itself is still read, and says what is wrong. */ });
  }

  /** Refuses a wait for a session nobody looks at here, or that the project's AI may not read. */
  async assertAwaitable(session_key: string, project_id: string): Promise<void> {
    const session = this.store.getSession(session_key);
    const stands = session && this.store.follow(project_id)?.following && !this.store.news(session_key)?.skipped && getSessionAdapter(session.entry_id)?.readNews
      && this.store.decisions.getProjectAiRead(project_id)?.allowed && await filedProject(session, this.store, this.ports) === project_id;
    if (!stands) throw errors.not_found("External session is not followed in this project or its AI may not read it", { key: "workbench.sessions.error.outside-scope" });
    this.onTracked?.(session, project_id);
  }

  /**
   * `satisfied` once more than `seen` messages were counted and the session came to a stop, and when it was last looked at. What the rounds here
   * found is enough to tell; nothing more is read. A source that cannot be read for now is waited for; one the person has to see to is `unknown`.
   */
  awaited(session_key: string, seen: number): { status: "pending" | "satisfied" | "unknown"; looked_at: string | null } {
    const session = this.store.getSession(session_key), source = session && this.store.getSource(session.entry_id, session.location_key);
    if (!session || !source || source.state === "needs_login" || source.state === "version_unreadable") return { status: "unknown", looked_at: session?.passed_at ?? null };
    return { status: (this.store.news(session_key)?.total ?? 0) > seen && this.hasStopped(session) ? "satisfied" : "pending", looked_at: session.passed_at ?? null };
  }

  /** Looks at every followed project once, but for those where the person holds back what runs by itself. A round still under way is the one waited for. */
  check(signal?: AbortSignal, held: (project_id: string) => boolean = () => false): Promise<void> {
    return this.checking ??= this.round(signal ?? AbortSignal.any([]), held).finally(() => { this.checking = null; });
  }

  /**
   * Whether the session had come to a stop when it was last looked at: by its tool, its record, or its silence until then. Time that went by
   * without a look is no silence, and what was read since says nothing of its state.
   */
  private hasStopped(session: StoredExternalSessionRow): boolean {
    const news = this.store.news(session.session_key);
    if (!news || !session.passed_at || news.read_revision !== session.record_revision) return false;
    if (session.activity !== "unknown") return session.activity === "idle";
    return news.ended ?? Date.parse(session.passed_at) - Date.parse(this.store.lastActivity(session.session_key) ?? session.last_activity_at) >= QUIET_MS;
  }

  /** The project's sessions with the newest first, and how much is new in them; nothing while it is not followed. For anyone but the person it needs the AI's permit. */
  async overview(caller: SessionsCaller): Promise<{ sessions: StoredExternalSessionRow[]; fresh: number; messages: number }> {
    const { project_id } = caller;
    if (!project_id) throw errors.project_required("Following needs a current project", { key: "workbench.sessions.error.project-required" });
    if (!isPersonalCaller(caller)) requireProjectAiRead(caller, this.store);
    if (!this.store.follow(project_id)?.following) return { sessions: [], fresh: 0, messages: 0 };
    const sessions = (await filedSessions(project_id, this.store, this.ports)).filter(({ session_key }) => !this.store.news(session_key)?.skipped);
    const counts = sessions.map(({ session_key }) => this.store.news(session_key)?.new_count ?? 0);
    return { sessions, fresh: counts.filter(Boolean).length, messages: counts.reduce((sum, count) => sum + count, 0) };
  }

  private async round(signal: AbortSignal, held: (project_id: string) => boolean): Promise<void> {
    const followed = this.store.followed().filter(({ project_id }) => !held(project_id));
    if (this.closed || !followed.length) return;
    const begun: Promise<void>[] = [];
    for (const source of this.sources()) {
      const key = sourceKey(source.entry_id, source.location_key);
      if (this.looking.has(key)) continue;
      const look = this.lookAt(source, followed, signal).catch(() => { /* The source's own state says it. */ }).finally(() => { this.looking.delete(key); });
      this.looking.set(key, look);
      begun.push(look);
    }
    const enough = AbortSignal.any([signal, AbortSignal.timeout(ANSWER_WITHIN_MS)]);
    await Promise.race([Promise.all(begun), new Promise<void>(resolve => { enough.addEventListener("abort", () => resolve(), { once: true }); })]);
    for (const { project_id } of followed) {
      const sessions = await filedSessions(project_id, this.store, this.ports);
      if (signal.aborted || this.closed) return;
      // A session can come to a stop, be renamed or go without a word that is new. What a source that did not answer holds is seen by a later round.
      const shown = JSON.stringify(sessions.map(({ session_key, title, activity, last_activity_at }) => [session_key, title, activity, last_activity_at]));
      if (this.shown.get(project_id) !== shown) { this.shown.set(project_id, shown); this.tell(project_id); }
      if (this.store.follow(project_id)?.following && !sessions.some(one => this.looking.has(sourceKey(one.entry_id, one.location_key)))) {
        this.store.followChecked(project_id, nowIso(this.ports));
        for (const listener of this.checkedListeners) listener(project_id);
      }
    }
  }

  /** The sources that can be followed, and whether it is time to pass over each again. */
  private sources() {
    const sources = this.store.sources(), now = nowDate(this.ports).getTime();
    return this.store.decisions.readScopes().flatMap(({ entry_id, location_key, ...scope }) => {
      const tool = findTopLevelTool(entry_id);
      if (!tool || !getSessionAdapter(entry_id)?.readNews || !isSourceCurrentlyAllowed({ entry_id, location_key, ...scope }, tool, this.ports)) return [];
      const source = sources.get(sourceKey(entry_id, location_key));
      return [{ entry_id, location_key, due: tool.sessions.discover.via === "local_record" || !source || now - Date.parse(source.checked_at) >= ASK_EVERY_MS }];
    });
  }

  private async lookAt({ entry_id, location_key, due }: ReturnType<SessionFollows["sources"]>[number], followed: readonly { project_id: string }[], signal: AbortSignal): Promise<void> {
    const began = nowIso(this.ports);
    if (due) await this.discovery.pass(entry_id, location_key, signal);
    for (const { project_id } of followed) {
      for (const session of await filedSessions(project_id, this.store, this.ports)) {
        if (signal.aborted || this.closed) return;
        if (session.entry_id === entry_id && session.location_key === location_key) await this.look(session, project_id, signal, (session.passed_at ?? "") >= began);
      }
    }
  }

  private async look(session: StoredExternalSessionRow, project_id: string, signal: AbortSignal, passed: boolean): Promise<void> {
    const key = session.session_key, news = this.store.news(key), now = nowDate(this.ports).getTime();
    if (news?.skipped || (this.retryAt.get(key) ?? 0) > now) return;
    try {
      await this.readOne(session, project_id, signal, { passed });
      this.retryAt.delete(key);
      if (!signal.aborted && !this.store.news(key)?.skipped && this.store.follow(project_id)?.following) this.sayStanding(key, project_id);
    } catch {
      // The source's own state says what is wrong with it. This session is tried again a little later, and what it missed comes with that.
      if (!signal.aborted) this.retryAt.set(key, now + ASK_EVERY_MS);
    }
  }

  /**
   * Reads what is new of one session; nothing when it has not changed (unless `always`: the last pass may not have come by yet) or may no longer
   * be read. `passed`: a pass has just come by. Read at any other time, what is found is ahead of what is known of the session's state.
   */
  private async readOne(session: StoredExternalSessionRow, project_id: string, outer?: AbortSignal, { always = false, passed = false } = {}): Promise<AddedEntry[] | null> {
    const adapter = getSessionAdapter(session.entry_id), before = this.store.news(session.session_key), follow = this.store.follow(project_id);
    if (!adapter?.readNews || !follow?.following) return null;
    if (!always && before?.cursor != null && before.read_revision === session.record_revision
      && Date.parse(session.last_activity_at) < Date.parse(before.read_at!) - SAME_MOMENT_MS) return null;
    const stop = this.stopping.get(project_id) ?? new AbortController();
    this.stopping.set(project_id, stop);
    const own = { project_id, controller: new AbortController() };
    let active = this.inFlight.get(session.session_key);
    if (!active) this.inFlight.set(session.session_key, active = new Set());
    active.add(own);
    const tracked = this.activeOps.track(
      { entry_id: session.entry_id, location_key: session.location_key, project_id: null },
      AbortSignal.any(outer ? [outer, stop.signal, own.controller.signal] : [stop.signal, own.controller.signal]),
    );
    try {
      const context = await sourceContext(session, this.store, this.ports), read_at = nowIso(this.ports);
      const found = await adapter.readNews(context, session.native_id, before?.cursor != null ? { cursor: before.cursor } : { since: follow.since }, tracked.signal);
      const filed = await filedProject(session, this.store, this.ports), known = this.store.news(session.session_key);
      // Closed, moved, left out or stopped while it was read: nothing of it is kept.
      if (tracked.signal.aborted || filed !== project_id || known?.skipped || known?.read_at !== before?.read_at) return null;
      const added = this.store.inTransaction(() => {
        const said = found.added.filter(entry => entry.message_id === null || !this.store.takeSentMessage(entry.message_id)), messages = said.filter(isMessage);
        this.store.saveNews({
          ...FRESH, session_key: session.session_key, ...known, cursor: found.cursor, read_revision: passed ? session.record_revision! : found.added.length ? null : known?.read_revision ?? null, read_at,
          total: (known?.total ?? 0) + messages.length, new_count: (known?.new_count ?? 0) + messages.length,
          new_from: known?.new_from ?? messages[0]?.position ?? null, last_position: found.added.at(-1)?.position ?? known?.last_position ?? null,
          changed_at: messages.at(-1)?.at ?? (messages.length ? read_at : known?.changed_at ?? null), ended: found.over, lost_at: found.lost ? read_at : known?.lost_at ?? null,
        });
        return said;
      });
      const read: SessionNewsRead = { session, project_id, news: this.store.news(session.session_key)!, added: added.filter(isMessage).length };
      if (read.added || found.lost) this.say(read);
      else this.onTracked?.(session, project_id);
      return added;
    } catch (error) {
      if (tracked.signal.aborted) return null;
      throw error;
    } finally {
      tracked.release();
      active.delete(own);
      if (!active.size && this.inFlight.get(session.session_key) === active) this.inFlight.delete(session.session_key);
    }
  }

  private async view(project_id: string): Promise<ExternalSessionFollowView> {
    const counts = await followCounts(project_id, this.store, this.ports);
    const follow = this.store.follow(project_id);
    return {
      following: follow?.following ?? false, since: follow?.since ?? null, checked_at: follow?.checked_at ?? null,
      ...counts,
      project_ai_read: this.store.decisions.getProjectAiRead(project_id)?.allowed === true,
    };
  }

  private projectOf(caller: SessionsCaller): string {
    assertPersonalCaller(caller);
    if (!caller.project_id) throw errors.project_required("Following needs a current project", { key: "workbench.sessions.error.project-required" });
    return caller.project_id;
  }

  private async checked(session_key: string, caller: SessionsCaller): Promise<{ session: StoredExternalSessionRow; project_id: string }> {
    assertPersonalCaller(caller);
    const session = this.store.getSession(session_key), project_id = session && await filedProject(session, this.store, this.ports);
    if (!session || !project_id) throw errors.not_found("External session is missing, outside the read scope or in no project", { key: "workbench.sessions.error.outside-scope" });
    return { session, project_id };
  }
}

/** What counts as news: something said. The steps between and the tool's own notes do not. */
const isMessage = ({ role }: AddedEntry) => role === "you" || role === "tool";
