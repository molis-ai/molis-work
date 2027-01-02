import { ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { EXTERNAL_TOOLS, externalTool, type ExternalToolId } from "@molis-ai/molis-work-contracts/platform/external-tools";
import {
  sessionsErrors as errors,
  type ExternalSessionControlCheckInput,
  type ExternalSessionControlFailure,
  type ExternalSessionControlOpenInput,
  type ExternalSessionControlReadInput,
  type ExternalSessionControlSendInput,
  type ExternalSessionControlState,
  type ExternalSessionControlStopInput,
  type ExternalSessionControlView,
  type ExternalSessionHandoffReadOutput,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { sessionKeyForIdentity } from "./attribution.js";
import type { DiscoveryCoordinator } from "./discovery.js";
import type { AdapterSourceContext, SessionAsk, SessionControlEvent, SessionControlPort, SessionControlRun, SessionsPorts } from "./ports.js";
import { assertPersonalCaller, coveredSessions, filedProject, isSessionInScopeWithMaps, nowIso, resolveDerivedSnapshot, resolveLocalToolRoot, scopeMapOf, type SessionsCaller } from "./runtime-view.js";
import { precheckHistoryRead } from "./session-queries.js";
import type { SessionsStore, StoredExternalSessionRow } from "./store.js";

/** How long a tool may take to stop before the page says it has not, and offers to end it. The stop itself keeps waiting. */
const STOP_NOTICE_MS = 30_000;
/** L5: how long a closing Host waits for the tools it ends. They are killed, so this only bounds a machine that hardly answers. */
const CLOSE_MS = 5_000;

/** How a run was over. */
export type RunOutcome = Extract<SessionControlEvent, { kind: "ended" }>["outcome"];

const FAILURE_WORDS = {
  tool_missing: "workbench.sessions.error.control-tool-missing",
  tool_unusable: "workbench.sessions.error.control-tool-unusable",
  folder_missing: "workbench.sessions.error.control-folder-missing",
  needs_login: "workbench.sessions.error.control-needs-login",
  tool_failed: "workbench.sessions.error.control-tool-failed",
} as const satisfies Record<ExternalSessionControlFailure, string>;

interface LiveRun {
  readonly run: SessionControlRun;
  /** How it ends. It never settles once this Host closes, which ends every run by itself. */
  readonly over: Promise<RunOutcome>;
  ends(outcome: RunOutcome): void;
  readonly entry_id: ExternalToolId;
  readonly location_key: string;
  stopping: "asked" | "late" | null;
  /** What the tool waits for the person's word on; ending one takes the question back. */
  readonly asks: Map<string, AbortController>;
  /** Where the person finds those questions, for as long as the run lasts. */
  asks_in: string | null;
  working_on: string | null;
}

/** What this Host knows about one session it was asked to act on. The messages without a receipt are in the store; the rest is of this run. */
interface Seat {
  readonly session_key: string;
  revision: number;
  live: LiveRun | null;
  delivered: string | null;
  failure: ExternalSessionControlFailure | null;
  /** The tool refused a second writer the last time; until the next try, that is the best knowledge there is. */
  refused: boolean;
  /** One start or send at a time, so two sends cannot start the tool twice. */
  turn: Promise<unknown>;
  /** A stop also withdraws sends queued behind this turn. */
  stops: number;
  readonly waiting: Set<() => void>;
}

type Prechecked = Awaited<ReturnType<typeof precheckHistoryRead>>;

/** What a tool begins a session of its own with, and in which folder. */
interface FirstMessage {
  readonly place: Pick<StoredExternalSessionRow, "directory_key" | "directory_path">;
  readonly entry_id: ExternalToolId; readonly message_id: string; readonly text: string; readonly title: string;
  made(sessionKey: string): void | Promise<void>;
  /** Hears how the run that got the message ends. */
  sent?(over: Promise<RunOutcome>): void;
}

/** `sent`: hears how the run that got the message ends. `joins`: only what is added to the run under way; with none, nothing is started for it. */
export interface HowToSend { readonly joins?: true; sent?(over: Promise<RunOutcome>): void }

/** Why a tool did not take or go on with what it was told, in the words the person has for it. */
export const controlFailed = (failure: ExternalSessionControlFailure) => errors.control_unavailable("External tool or folder is not available", { key: FAILURE_WORDS[failure] }, { failure });

/**
 * The person's control of sessions kept by other tools (specs/sessions-rebuild/control-design.md). A session has one writer: it is
 * looked for before every run, and a run lasts only as long as the tool has work, so the person can go on in their own terminal after.
 */
export class SessionControl {
  private readonly seats = new Map<string, Seat>();
  private readonly sending = new Set<Seat>();
  get hasPendingSends(): boolean { return this.sending.size > 0; }
  /** Sessions being made, which are in no seat yet. */
  private readonly making = new Set<Promise<unknown>>();
  private closed = false;
  private ended: (sessionKey: string) => void = () => {};
  private readonly moved = new Set<(sessionKey: string) => void>();

  constructor(private readonly store: SessionsStore, private readonly ports: SessionsPorts, private readonly discovery: DiscoveryCoordinator) {
    store.loseControlReceipts();
  }

  /** Heard after a run of a session is over and its process is gone. */
  onEnded(listener: (sessionKey: string) => void): void { this.ended = listener; }

  /** Heard at every change of what is known about a session. */
  onMoved(listener: (sessionKey: string) => void): () => void { this.moved.add(listener); return () => { this.moved.delete(listener); }; }

  asks(sessionKey: string): boolean { return Boolean(this.seats.get(sessionKey)?.live?.asks.size); }

  /** Where a session stands without asking its tool: a run from here, else what the last discovery saw. */
  glance({ session_key, activity }: StoredExternalSessionRow): ExternalSessionControlState {
    const seat = this.seats.get(session_key);
    if (seat?.live) return liveState(seat.live);
    return seat?.refused || activity === "running" ? "away" : activity;
  }

  isLive(sessionKey: string): boolean { return Boolean(this.seats.get(sessionKey)?.live); }

  /** Whether something still works on a session: a run from here, or a process its tool knows of. A tool that cannot say counts as no. */
  async isOpen(sessionKey: string, caller: SessionsCaller): Promise<boolean> {
    return this.isLive(sessionKey) || await this.elsewhere(await this.check(sessionKey, caller), caller) === true;
  }

  checked(sessionKey: string, caller: SessionsCaller): Promise<Prechecked> { return this.check(sessionKey, caller); }

  startsNew(entryId: ExternalToolId): boolean { return this.ports.control?.supports(entryId) === true; }

  /** The tools of this computer besides the session's own that the person lets Molis read; one that starts from here must be readable in the session's folder too, or its new session could not be followed. */
  otherTools(session: StoredExternalSessionRow): Promise<ExternalSessionHandoffReadOutput["tools"]> {
    return this.ports.projects.read(snapshot => {
      const { dirMap, workspaces } = resolveDerivedSnapshot(snapshot, this.store, this.ports), scopes = this.store.decisions.readScopes(), scopeMap = scopeMapOf(scopes);
      return EXTERNAL_TOOLS.flatMap(tool => {
        const entryId = tool.id, scope = scopes.find(one => one.entry_id === entryId && one.allowed);
        if (entryId === session.entry_id || tool.surface === "cloud" || !scope) return [];
        const starts = this.startsNew(entryId);
        if (starts && !isSessionInScopeWithMaps({ ...session, entry_id: entryId, location_key: scope.location_key }, scopeMap, dirMap, workspaces, this.ports)) return [];
        return [{ entry_id: entryId, display_name: tool.display_name, starts }];
      });
    });
  }

  /**
   * Another tool goes on in a session of its own, in the folder of the one handed over. `made` hears its key before anything is sent, so a
   * Host that stops here can tell afterwards which session has the work. Resolves once the tool has the message, or has ended without it.
   */
  async create({ from, entry_id, message_id, text, title, made }: { from: string; entry_id: ExternalToolId; message_id: string; text: string; title: string; made(sessionKey: string): void }):
    Promise<{ session_key: string } | { failure: ExternalSessionControlFailure | null }> {
    const source = this.store.getSession(from), tool = externalTool(entry_id);
    // Withdrawn or narrowed while the original was stopping: what the person no longer lets Molis read is not handed on (C-09).
    if (!source || !tool || !this.ports.control || this.closed || !this.store.decisions.getReadScope(source.entry_id, source.location_key)?.allowed
      || !(await this.otherTools(source)).some(one => one.entry_id === entry_id && one.starts)) return { failure: null };
    const target = { ...source, entry_id, location_key: resolveLocalToolRoot(tool, this.ports).locationKey };
    const stillCovered = async () => {
      const covers = await coveredSessions(this.store, this.ports);
      return !this.closed && covers(source) && covers(target);
    };
    return this.begin({ place: source, entry_id, message_id, text, title, made, may: stillCovered });
  }

  /**
   * The tool begins a session of its own in that folder. `may`: whether it still may, asked before the tool is started and once it runs. `made` hears
   * the session's key before anything is sent to it, and nothing is when that fails.
   */
  begin(input: FirstMessage & { readonly may: () => Promise<boolean> }): ReturnType<SessionControl["create"]> {
    const making = this.started(input);
    this.making.add(making);
    return making.finally(() => { this.making.delete(making); });
  }

  private async started({ may, ...first }: Parameters<SessionControl["begin"]>[0]): ReturnType<SessionControl["create"]> {
    const port = this.ports.control, { entry_id, place } = first;
    if (!port || !(await may())) return { failure: null };
    const failure = await port.ready(entry_id, place.directory_path, AbortSignal.any([]));
    if (failure) return { failure };
    if (!(await may())) return { failure: null };
    const early: SessionControlEvent[] = [];
    let hear = (event: SessionControlEvent) => { early.push(event); };
    const started = await port.create({ entry: entry_id, directory: place.directory_path!, on: event => { hear(event); } });
    if (typeof started === "string") return { failure: started };
    const { native_id, run } = started;
    try {
      // Seconds have gone by: what the person withdrew meanwhile is not handed on, and a closing Host starts nothing (C-09).
      if (!(await may())) {
        run.kill();
        await run.over;
        return { failure: null };
      }
      return await this.seated({ ...first, native_id, run, hear: listener => { hear = listener; for (const event of early) listener(event); } });
    } catch (error) { run.kill(); throw error; }
  }

  /** The new session gets its seat and its first message. What the tool says before it is seated is kept and heard then. */
  private async seated({ place, entry_id, native_id, run, message_id, text, title, made, sent, hear }: FirstMessage & { native_id: string; run: SessionControlRun; hear(listener: (event: SessionControlEvent) => void): void }): ReturnType<SessionControl["create"]> {
    const location_key = resolveLocalToolRoot(externalTool(entry_id)!, this.ports).locationKey;
    const session: StoredExternalSessionRow = {
      session_key: sessionKeyForIdentity({ entry_id, location_key, native_id }), entry_id, location_key, native_id, seen_via: [entry_id], title, directory_key: place.directory_key, directory_path: place.directory_path,
      activity: "running", return_target: null, reported_project_id: null, last_activity_at: nowIso(this.ports), forked_from: null, gone_at: null,
    };
    this.store.inTransaction(() => {
      this.store.upsertSession(session);
      this.store.addControlMessage(session.session_key, { message_id, text, state: "sending", created_at: session.last_activity_at });
      this.store.addSentMessage(session.session_key, message_id);
    });
    try {
      await made(session.session_key);
      if (this.closed) throw serviceClosed();
    } catch (error) {
      // Nothing was sent to it, so nothing is on its way and nothing runs there.
      this.store.removeControlMessage(message_id);
      this.store.upsertSession({ ...session, activity: "idle" });
      throw error;
    }
    const seat = this.seat(session.session_key), live: LiveRun = { ...ending(), entry_id, location_key, stopping: null, asks: new Map(), asks_in: null, working_on: null, run };
    seat.live = live;
    const settled = new Promise<{ session_key: string } | { failure: ExternalSessionControlFailure | null }>(resolve => {
      hear(event => {
        if (seat.live !== live) return;
        this.heard(session, seat, live, event);
        if (event.kind === "delivered") resolve({ session_key: session.session_key });
        else if (event.kind === "ended") resolve({ failure: seat.failure });
      });
    });
    sent?.(live.over);
    run.send(message_id, text);
    this.changed(seat);
    return settled;
  }

  async read(input: ExternalSessionControlReadInput, caller: SessionsCaller): Promise<ExternalSessionControlView> {
    const checked = await this.check(input.session_key, caller);
    const seat = this.seat(input.session_key);
    if (input.after_revision === undefined || !seat.live || seat.revision > input.after_revision) return this.view(checked, seat, caller);
    await new Promise<void>((resolve, reject) => {
      const done = () => { seat.waiting.delete(done); caller.signal?.removeEventListener("abort", stop); resolve(); };
      const stop = () => { seat.waiting.delete(done); reject(caller.signal!.reason); };
      if (caller.signal?.aborted) { reject(caller.signal.reason); return; }
      seat.waiting.add(done);
      caller.signal?.addEventListener("abort", stop, { once: true });
    });
    return this.view(await this.check(input.session_key, caller), seat, caller);
  }

  async open(input: ExternalSessionControlOpenInput, caller: SessionsCaller): Promise<ExternalSessionControlView> {
    const checked = await this.check(input.session_key, caller);
    const port = this.controllable(checked);
    const seat = this.seat(input.session_key);
    if (!seat.live) {
      seat.failure = await port.ready(checked.session.entry_id, checked.session.directory_path, signalOf(caller));
      seat.refused = false;
      this.changed(seat);
    }
    return this.view(checked, seat, caller);
  }

  send(input: ExternalSessionControlSendInput, caller: SessionsCaller, how: HowToSend = {}): Promise<ExternalSessionControlView> {
    assertPersonalCaller(caller);
    const seat = this.seat(input.session_key);
    const stops = seat.stops;
    const next = seat.turn.then(() => this.sendNow(input, caller, seat, stops, how));
    this.sending.add(seat);
    const finish = (): void => { if (seat.turn === tail) this.sending.delete(seat); };
    const tail = next.then(finish, finish);
    seat.turn = tail;
    return next;
  }

  private async sendNow(input: ExternalSessionControlSendInput, caller: SessionsCaller, seat: Seat, stops: number, { joins, sent }: HowToSend): Promise<ExternalSessionControlView> {
    let checked = await this.check(input.session_key, caller);
    if (stops !== seat.stops) throw changed();
    const port = this.controllable(checked), known = this.store.controlMessages(input.session_key);
    // The same request twice (a lost response, a double press) is one message.
    if (seat.delivered === input.message_id || known.some(message => message.message_id === input.message_id)) return this.view(checked, seat, caller);
    const { replaces } = input;
    if (replaces !== undefined && known.find(m => m.message_id === replaces)?.state !== "missing") throw changed();
    let active = seat.live;
    await caller.beforeEffect?.();
    // At most two passes. A normal end during any await takes the same path as a fresh send.
    for (;;) {
      checked = await this.check(input.session_key, caller);
      const { session } = checked;
      if (joins && !active) throw changed();
      if (!active) {
        const failure = await port.ready(session.entry_id, session.directory_path, signalOf(caller));
        if (failure) {
          seat.failure = failure;
          this.changed(seat);
          throw controlFailed(failure);
        }
      }
      // Read again after waiting for a previous writer: it may have recorded the original after all.
      const found = replaces !== undefined && await this.arrived(checked, replaces, caller);
      if (!active && !found && await this.elsewhere(checked, caller)) throw openElsewhere();
      if (!active || replaces !== undefined) checked = await this.check(input.session_key, caller);
      if (stops !== seat.stops) throw changed();
      caller.signal?.throwIfAborted();
      caller.assert_authority_current?.();
      if (this.closed) throw serviceClosed();
      if (replaces !== undefined) {
        if (this.store.controlMessages(session.session_key).find(m => m.message_id === replaces)?.state !== "missing") throw changed();
        if (found) {
          this.settle(seat, replaces, true);
          return this.view(checked, seat, caller);
        }
      }
      if (!active || (active === seat.live && active.run.inputState() === "open")) break;
      if (joins || active.run.inputState() !== "done") throw changed();
      await active.run.over;
      if (this.closed || active.run.inputState() !== "done" || seat.live) throw changed();
      active = null;
    }
    const { session } = checked;
    // Kept before it is sent: whatever happens next, the person can see what became of it.
    this.store.inTransaction(() => {
      if (input.replaces !== undefined) this.store.removeControlMessage(input.replaces);
      this.store.addControlMessage(session.session_key, { message_id: input.message_id, text: input.text, state: "sending", created_at: nowIso(this.ports) });
      this.store.addSentMessage(session.session_key, input.message_id);
    });
    Object.assign(seat, { failure: null, refused: false });
    seat.live ??= this.start(port, checked, seat);
    sent?.(seat.live.over);
    seat.live.run.send(input.message_id, input.text);
    this.changed(seat);
    return this.view(checked, seat, caller);
  }

  async checkMessage(input: ExternalSessionControlCheckInput, caller: SessionsCaller): Promise<ExternalSessionControlView> {
    const checked = await this.check(input.session_key, caller);
    const seat = this.seat(input.session_key);
    const state = () => this.store.controlMessages(input.session_key).find(message => message.message_id === input.message_id)?.state;
    if (state() === undefined && seat.delivered !== input.message_id) throw changed();
    if (state() === "unconfirmed" || state() === "missing") {
      const found = await this.arrived(checked, input.message_id, caller);
      await this.check(input.session_key, caller);
      // A receipt that came while the record was being read has already settled it.
      if (state() !== undefined) this.settle(seat, input.message_id, found);
    }
    return this.view(checked, seat, caller);
  }

  /**
   * What the tool asks waits with everything else that waits for the person. Their answer goes to the tool as long as the question stands;
   * one that nobody could be asked is a no, and the tool may ask again.
   */
  private async ask(session: StoredExternalSessionRow, seat: Seat, live: LiveRun, ask: SessionAsk): Promise<void> {
    const asking = new AbortController();
    live.asks.set(ask.ask_id, asking);
    this.changed(seat);
    let answer: Parameters<SessionControlRun["answer"]>[1];
    try {
      const space = live.asks_in ?? await filedProject(session, this.store, this.ports) ?? PERSONAL_SPACE_PROJECT_ID;
      // The page is told where to look once it is there to be seen.
      const asked = () => { live.asks_in = space; this.changed(seat); };
      answer = !asking.signal.aborted && await this.ports.asks!.put({ ask, session, space }, asking.signal, asked) ? "allow" : "deny";
    } catch { answer = "unasked"; }
    if (asking.signal.aborted) return;
    live.asks.delete(ask.ask_id);
    live.run.answer(ask.ask_id, answer);
    this.changed(seat);
  }

  private takeBack(live: LiveRun, askId?: string): void {
    for (const [id, asking] of live.asks) if (askId === undefined || id === askId) { live.asks.delete(id); asking.abort(); }
  }

  /** Ends the tool. What it asked is taken back first: no answer reaches a run that was ended. */
  private kill(seat: Seat, live: LiveRun): void { seat.stops++; this.takeBack(live); live.run.kill(); }

  async stop(input: ExternalSessionControlStopInput, caller: SessionsCaller): Promise<ExternalSessionControlView> {
    const checked = await this.check(input.session_key, caller);
    const seat = this.seat(input.session_key), live = seat.live;
    if (!live) throw changed();
    if (input.force) { this.kill(seat, live); this.changed(seat); } else this.interrupt(seat, live, () => { live.stopping = "late"; });
    return this.view(checked, seat, caller);
  }

  /** The platform ends a run it had a tool make for work that is stopped. One the tool does not end by itself in time is ended for it: nobody is there to press again. */
  end(sessionKey: string): void {
    const seat = this.seats.get(sessionKey), live = seat?.live;
    if (seat && live) this.interrupt(seat, live, () => { this.kill(seat, live); });
  }

  private interrupt(seat: Seat, live: LiveRun, late: () => void): void {
    seat.stops++;
    live.stopping = "asked";
    live.run.interrupt();
    setTimeout(() => {
      if (seat.live !== live) return;
      late();
      this.changed(seat);
    }, STOP_NOTICE_MS).unref();
    this.changed(seat);
  }

  /** The person withdrew the read scope this session came from: what was started on its account ends with it (C-09). */
  endSource(entryId: ExternalToolId, locationKey: string): void {
    for (const seat of this.seats.values()) {
      const source = seat.live ?? (this.sending.has(seat) && this.store.getSession(seat.session_key));
      if (!source) continue;
      if (source.entry_id !== entryId || source.location_key !== locationKey) continue;
      if (seat.live) this.kill(seat, seat.live);
      else seat.stops++; // A grant restored before a queued send runs does not authorize that old send.
    }
  }

  /** The read scope changed: a run on a session it no longer covers ends, as its record can no longer be followed here (C-09). */
  endUncovered(covers: (session: StoredExternalSessionRow) => boolean): void {
    for (const seat of this.seats.values()) {
      if (!seat.live && !this.sending.has(seat)) continue;
      const session = this.store.getSession(seat.session_key);
      if (session && covers(session)) continue;
      if (seat.live) this.kill(seat, seat.live);
      else seat.stops++;
    }
  }

  /** How many runs from here are under way, sessions being made included: closing ends them all. */
  get running(): number {
    let live = 0;
    for (const seat of this.seats.values()) if (seat.live) live += 1;
    return live + this.making.size;
  }

  /** The tool's sessions were read again: a second writer it refused may be gone by now, so that is no longer known. */
  sourceRead(entryId: ExternalToolId, locationKey: string): void {
    for (const seat of this.seats.values()) {
      const session = seat.refused && !seat.live && this.store.getSession(seat.session_key);
      if (!session || session.entry_id !== entryId || session.location_key !== locationKey) continue;
      seat.refused = false;
      this.changed(seat);
    }
  }

  /** Ends every run. What this returns settles once the tools and what they started are gone, so the Host may leave after it. */
  async close(): Promise<void> {
    this.closed = true;
    const ending: Promise<unknown>[] = [...this.making];
    for (const seat of this.seats.values()) {
      if (seat.live) { this.kill(seat, seat.live); ending.push(seat.live.run.over); }
      for (const wake of [...seat.waiting]) wake();
    }
    if (!ending.length) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.allSettled(ending), new Promise(resolve => { timer = setTimeout(resolve, CLOSE_MS); })]);
    clearTimeout(timer);
  }

  private start(port: SessionControlPort, checked: Prechecked, seat: Seat): LiveRun {
    const { session } = checked;
    const live: LiveRun = {
      ...ending(), entry_id: session.entry_id, location_key: session.location_key, stopping: null, asks: new Map(), asks_in: null, working_on: null,
      run: port.start({
        entry: session.entry_id, native_id: session.native_id, directory: session.directory_path!,
        on: event => { if (seat.live === live) this.heard(session, seat, live, event); },
      }),
    };
    return live;
  }

  private heard(session: StoredExternalSessionRow, seat: Seat, live: LiveRun, event: SessionControlEvent): void {
    if (this.closed) return;
    switch (event.kind) {
      case "delivered": this.settle(seat, event.message_id, true); return;
      case "working": live.working_on = event.tool; break;
      case "asking": void this.ask(session, seat, live, event.ask); break;
      case "answered": this.takeBack(live, event.ask_id); break;
      case "ended": {
        seat.live = null;
        this.takeBack(live);
        seat.refused = event.outcome === "away";
        seat.failure = event.outcome === "done" || event.outcome === "stopped" || event.outcome === "away" ? null : event.outcome;
        // Refused before anything was handed over, so the message is not there; any other end leaves that to be checked.
        for (const message of this.store.controlMessages(session.session_key)) {
          if (message.state === "sending") this.store.setControlMessage(message.message_id, seat.refused ? "missing" : "unconfirmed");
        }
        // A refused run wrote nothing; reading the source for it would only forget the refusal.
        if (!seat.refused) this.discovery.enqueue(session.entry_id, session.location_key);
        this.changed(seat);
        this.ended(session.session_key);
        live.ends(event.outcome);
        return;
      }
    }
    this.changed(seat);
  }

  private settle(seat: Seat, messageId: string, found: boolean): void {
    if (found) {
      this.store.removeControlMessage(messageId);
      seat.delivered = messageId;
    } else this.store.setControlMessage(messageId, "missing");
    this.changed(seat);
  }

  private async view(checked: Prechecked, seat: Seat, caller: SessionsCaller): Promise<ExternalSessionControlView> {
    const controllable = this.supported(checked);
    const state = seat.live ? liveState(seat.live) : await this.standing(checked, seat, controllable, caller);
    return {
      session_key: checked.session.session_key, controllable, state, revision: seat.revision,
      working_on: seat.live?.working_on ?? null, asks_in: seat.live?.asks.size ? seat.live.asks_in : null,
      messages: this.store.controlMessages(checked.session.session_key), delivered: seat.delivered, failure: seat.failure,
    };
  }

  private async standing(checked: Prechecked, seat: Seat, controllable: boolean, caller: SessionsCaller): Promise<ExternalSessionControlState> {
    if (seat.refused) return "away";
    const open = await this.elsewhere(checked, caller);
    if (open !== null) return open ? "away" : "idle";
    // No tool to ask: what the last discovery saw is all there is.
    if (!controllable && checked.session.activity !== "unknown") return checked.session.activity === "running" ? "away" : "idle";
    return "unknown";
  }

  private async arrived(checked: Prechecked, messageId: string, caller: SessionsCaller): Promise<boolean> {
    return await checked.adapter.hasMessage?.(this.context(checked), checked.session.native_id, messageId, signalOf(caller)) === true;
  }

  private async elsewhere(checked: Prechecked, caller: SessionsCaller): Promise<boolean | null> {
    return await checked.adapter.openElsewhere?.(this.context(checked), checked.session.native_id, signalOf(caller)) ?? null;
  }

  private context({ tool, session, root, connectionId }: Prechecked): AdapterSourceContext {
    return { tool, entry_id: session.entry_id, location_key: session.location_key, root, connection_id: connectionId, ports: this.ports };
  }

  private check(sessionKey: string, caller: SessionsCaller): Promise<Prechecked> {
    assertPersonalCaller(caller);
    if (this.closed) throw serviceClosed();
    return precheckHistoryRead({ session_key: sessionKey }, caller, true, this.store, this.ports);
  }

  private supported({ session, adapter }: Prechecked): boolean {
    return Boolean(adapter.hasMessage && !session.subagent && this.ports.control?.supports(session.entry_id));
  }

  private controllable(checked: Prechecked): SessionControlPort {
    if (!this.supported(checked)) throw errors.source_unsupported("This tool cannot be controlled from here", { key: "workbench.sessions.error.control-unsupported" });
    return this.ports.control!;
  }

  private seat(sessionKey: string): Seat {
    let seat = this.seats.get(sessionKey);
    if (!seat) this.seats.set(sessionKey, seat = { session_key: sessionKey, revision: 0, live: null, delivered: null, failure: null, refused: false, turn: Promise.resolve(), stops: 0, waiting: new Set() });
    return seat;
  }

  private changed(seat: Seat): void {
    seat.revision++;
    for (const wake of [...seat.waiting]) wake();
    for (const listener of this.moved) listener(seat.session_key);
  }
}

function ending(): Pick<LiveRun, "over" | "ends"> {
  let ends!: LiveRun["ends"];
  const over = new Promise<RunOutcome>(resolve => { ends = resolve; });
  return { over, ends };
}

const signalOf = (caller: SessionsCaller): AbortSignal => caller.signal ?? AbortSignal.any([]);

function liveState(live: LiveRun): ExternalSessionControlState {
  if (live.stopping) return live.stopping === "late" ? "stuck" : "stopping";
  return live.asks.size ? "asking" : "running";
}

const serviceClosed = () => new ActionError("actions.cancelled", "Sessions service closed", { text_key: "common.error.cancelled" });
const changed = () => errors.control_changed("The session moved on since the page was read", { key: "workbench.sessions.error.control-changed" });
export const openElsewhere = () => errors.open_elsewhere("Another process has the session open", { key: "workbench.sessions.error.control-away" });
