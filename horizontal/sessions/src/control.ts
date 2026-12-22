import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ExternalToolId } from "@molis-ai/molis-work-contracts/platform/external-tools";
import {
  sessionsErrors as errors,
  type ExternalSessionControlAnswerInput,
  type ExternalSessionControlAsk,
  type ExternalSessionControlCheckInput,
  type ExternalSessionControlFailure,
  type ExternalSessionControlOpenInput,
  type ExternalSessionControlReadInput,
  type ExternalSessionControlSendInput,
  type ExternalSessionControlState,
  type ExternalSessionControlStopInput,
  type ExternalSessionControlView,
} from "@molis-ai/molis-work-contracts/services/sessions";
import type { DiscoveryCoordinator } from "./discovery.js";
import type { AdapterSourceContext, SessionControlEvent, SessionControlPort, SessionControlRun, SessionsPorts } from "./ports.js";
import { assertPersonalCaller, nowIso, type SessionsCaller } from "./runtime-view.js";
import { precheckHistoryRead } from "./session-queries.js";
import type { SessionsStore } from "./store.js";

/** How long a tool may take to stop before the page says it has not, and offers to end it. The stop itself keeps waiting. */
const STOP_NOTICE_MS = 30_000;

const FAILURE_WORDS = {
  tool_missing: "workbench.sessions.error.control-tool-missing",
  folder_missing: "workbench.sessions.error.control-folder-missing",
  needs_login: "workbench.sessions.error.control-needs-login",
  tool_failed: "workbench.sessions.error.control-tool-failed",
} as const satisfies Record<ExternalSessionControlFailure, string>;

interface LiveRun {
  readonly run: SessionControlRun;
  readonly entry_id: ExternalToolId;
  readonly location_key: string;
  stopping: "asked" | "late" | null;
  asks: ExternalSessionControlAsk[];
  working_on: string | null;
}

/** What this Host knows about one session it was asked to act on. The messages without a receipt are in the store; the rest is of this run. */
interface Seat {
  revision: number;
  live: LiveRun | null;
  delivered: string | null;
  failure: ExternalSessionControlFailure | null;
  /** The tool refused a second writer the last time; until the next try, that is the best knowledge there is. */
  refused: boolean;
  /** One start or send at a time, so two sends cannot start the tool twice. */
  turn: Promise<unknown>;
  readonly waiting: Set<() => void>;
}

type Prechecked = Awaited<ReturnType<typeof precheckHistoryRead>>;

/**
 * The person's control of sessions kept by other tools (specs/sessions-rebuild/control-design.md). A session has one writer: it is
 * looked for before every run, and a run lasts only as long as the tool has work, so the person can go on in their own terminal after.
 */
export class SessionControl {
  private readonly seats = new Map<string, Seat>();
  private closed = false;

  constructor(private readonly store: SessionsStore, private readonly ports: SessionsPorts, private readonly discovery: DiscoveryCoordinator) {
    store.loseControlReceipts();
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

  send(input: ExternalSessionControlSendInput, caller: SessionsCaller): Promise<ExternalSessionControlView> {
    assertPersonalCaller(caller);
    const seat = this.seat(input.session_key);
    const next = seat.turn.then(() => this.sendNow(input, caller, seat));
    seat.turn = next.catch(() => { /* the caller of that send was told */ });
    return next;
  }

  private async sendNow(input: ExternalSessionControlSendInput, caller: SessionsCaller, seat: Seat): Promise<ExternalSessionControlView> {
    const checked = await this.check(input.session_key, caller);
    const port = this.controllable(checked), { session } = checked;
    const known = this.store.controlMessages(session.session_key);
    // The same request twice (a lost response, a double press) is one message.
    if (seat.delivered === input.message_id || known.some(message => message.message_id === input.message_id)) return this.view(checked, seat, caller);
    if (input.replaces !== undefined && known.find(message => message.message_id === input.replaces)?.state !== "missing") throw changed();
    if (!seat.live) {
      const failure = await port.ready(session.entry_id, session.directory_path, signalOf(caller));
      if (failure) {
        seat.failure = failure;
        this.changed(seat);
        throw errors.control_unavailable("External tool or folder is not available", { key: FAILURE_WORDS[failure] }, { failure });
      }
      if (await this.elsewhere(checked, caller)) throw openElsewhere();
    }
    await caller.beforeEffect?.();
    await this.check(input.session_key, caller);
    caller.assert_authority_current?.();
    if (this.closed) throw new ActionError("actions.cancelled", "Sessions service closed", { text_key: "common.error.cancelled" });
    // Kept before it is sent: whatever happens next, the person can see what became of it.
    this.store.inTransaction(() => {
      if (input.replaces !== undefined) this.store.removeControlMessage(input.replaces);
      this.store.addControlMessage(session.session_key, { message_id: input.message_id, text: input.text, state: "sending", created_at: nowIso(this.ports) });
    });
    Object.assign(seat, { failure: null, refused: false });
    seat.live ??= this.start(port, checked, seat);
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
      const found = await checked.adapter.hasMessage?.(this.context(checked), checked.session.native_id, input.message_id, signalOf(caller));
      await this.check(input.session_key, caller);
      // A receipt that came while the record was being read has already settled it.
      if (state() !== undefined) this.settle(seat, input.message_id, found === true);
    }
    return this.view(checked, seat, caller);
  }

  async answer(input: ExternalSessionControlAnswerInput, caller: SessionsCaller): Promise<ExternalSessionControlView> {
    const checked = await this.check(input.session_key, caller);
    await caller.beforeEffect?.();
    caller.assert_authority_current?.();
    const seat = this.seat(input.session_key), live = seat.live;
    if (!live?.asks.some(ask => ask.ask_id === input.ask_id)) throw changed();
    live.asks = live.asks.filter(ask => ask.ask_id !== input.ask_id);
    live.run.answer(input.ask_id, input.decision === "allow");
    this.changed(seat);
    return this.view(checked, seat, caller);
  }

  async stop(input: ExternalSessionControlStopInput, caller: SessionsCaller): Promise<ExternalSessionControlView> {
    const checked = await this.check(input.session_key, caller);
    const seat = this.seat(input.session_key), live = seat.live;
    if (!live) throw changed();
    if (input.force) live.run.kill();
    else {
      live.stopping = "asked";
      live.run.interrupt();
      setTimeout(() => {
        if (seat.live !== live) return;
        live.stopping = "late";
        this.changed(seat);
      }, STOP_NOTICE_MS).unref();
    }
    this.changed(seat);
    return this.view(checked, seat, caller);
  }

  /** The person withdrew the read scope this session came from: what was started on its account ends with it (C-09). */
  endSource(entryId: ExternalToolId, locationKey: string): void {
    for (const { live } of this.seats.values()) if (live?.entry_id === entryId && live.location_key === locationKey) live.run.kill();
  }

  close(): void {
    this.closed = true;
    for (const seat of this.seats.values()) {
      seat.live?.run.kill();
      for (const wake of [...seat.waiting]) wake();
    }
  }

  private start(port: SessionControlPort, checked: Prechecked, seat: Seat): LiveRun {
    const { session } = checked;
    const live: LiveRun = {
      entry_id: session.entry_id, location_key: session.location_key, stopping: null, asks: [], working_on: null,
      run: port.start({
        entry: session.entry_id, native_id: session.native_id, directory: session.directory_path!,
        on: event => { if (seat.live === live) this.heard(checked, seat, live, event); },
      }),
    };
    return live;
  }

  private heard(checked: Prechecked, seat: Seat, live: LiveRun, event: SessionControlEvent): void {
    if (this.closed) return;
    switch (event.kind) {
      case "delivered": this.settle(seat, event.message_id, true); return;
      case "working": live.working_on = event.tool; break;
      case "asking": live.asks.push(event.ask); break;
      case "answered": live.asks = live.asks.filter(ask => ask.ask_id !== event.ask_id); break;
      case "ended": {
        seat.live = null;
        seat.refused = event.outcome === "away";
        seat.failure = event.outcome === "done" || event.outcome === "stopped" || event.outcome === "away" ? null : event.outcome;
        // Refused before anything was handed over, so the message is not there; any other end leaves that to be checked.
        for (const message of this.store.controlMessages(checked.session.session_key)) {
          if (message.state === "sending") this.store.setControlMessage(message.message_id, seat.refused ? "missing" : "unconfirmed");
        }
        this.discovery.enqueue(checked.session.entry_id, checked.session.location_key);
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
      working_on: seat.live?.working_on ?? null, ask: seat.live?.asks[0] ?? null,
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

  private async elsewhere(checked: Prechecked, caller: SessionsCaller): Promise<boolean | null> {
    return await checked.adapter.openElsewhere?.(this.context(checked), checked.session.native_id, signalOf(caller)) ?? null;
  }

  private context({ tool, session, root, connectionId }: Prechecked): AdapterSourceContext {
    return { tool, entry_id: session.entry_id, location_key: session.location_key, root, connection_id: connectionId, ports: this.ports };
  }

  private check(sessionKey: string, caller: SessionsCaller): Promise<Prechecked> {
    assertPersonalCaller(caller);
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
    if (!seat) this.seats.set(sessionKey, seat = { revision: 0, live: null, delivered: null, failure: null, refused: false, turn: Promise.resolve(), waiting: new Set() });
    return seat;
  }

  private changed(seat: Seat): void {
    seat.revision++;
    for (const wake of [...seat.waiting]) wake();
  }
}

const signalOf = (caller: SessionsCaller): AbortSignal => caller.signal ?? AbortSignal.any([]);

function liveState(live: LiveRun): ExternalSessionControlState {
  if (live.stopping) return live.stopping === "late" ? "stuck" : "stopping";
  return live.asks.length ? "asking" : "running";
}

const changed = () => errors.control_changed("The session moved on since the page was read", { key: "workbench.sessions.error.control-changed" });
const openElsewhere = () => errors.open_elsewhere("Another process has the session open", { key: "workbench.sessions.error.control-away" });
