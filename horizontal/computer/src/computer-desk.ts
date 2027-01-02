import { randomUUID } from "node:crypto";
import { sha256Hex } from "@molis-ai/molis-work-plugin-sdk/digest";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { ALL_PLUGINS_SUBJECT_KEY, capability, subjectKeyOf, type PermissionRevokedEvent } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { ComputerActivity, ComputerControlMode, ComputerState, ComputerWaiting } from "@molis-ai/molis-work-contracts/services/computer";
import type { HostSurfaceContext, HostSurfaceDriver, HostSurfaceRefusal, HostSurfaceRoundEnd, HostSurfaceStep, HostSurfaceWait } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { listArg, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { eachListener, readWorkbenchText, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import type { DesktopActionRiskAssessor } from "./desktop-action-risk.js";
import { ComputerDriver, type AppState, type DeskContext, type Target } from "./computer-driver.js";
import { computerErrors, defaultSelfPids, isMolisApp, isSelfProcess, refused } from "./computer-policy.js";
import type { ComputerRecords, ComputerStepSummaryText } from "./computer-records.js";
import type { HelperConnection, HelperEvent, HelperStatus } from "./helper-connection.js";

/** The helper methods the desk calls. A real connection satisfies this, and a test can stand in without starting one. */
type ComputerHelper = Pick<HelperConnection, "on" | "ensure" | "call" | "status" | "unsupported" | "problem" | "ready" | "generation">;

/**
 * What the desk, its driver and a round read of the person's computer-use settings (whether control is on, the applications they
 * forbade or allowed). The settings themselves are grants in the Host's permission service (`apps/local-host/src/computer/computer-settings.ts`).
 */
export interface ComputerSettingsView {
  readonly enabled: boolean;
  forbiddenIds(): readonly string[];
  allowedAppIds(): readonly string[];
}

interface ComputerDeskOptions {
  readonly helper: ComputerHelper;
  readonly settings: ComputerSettingsView;
  readonly records: ComputerRecords;
  readonly live?: (sessionId: string) => boolean;
  readonly selfPids?: () => readonly number[];
  readonly onRevoked?: (listener: (event: PermissionRevokedEvent) => void) => () => void;
  readonly assessActionRisk?: DesktopActionRiskAssessor;
}

interface Waiter extends ComputerWaiting { readonly control: HostSurfaceContext }

/** How long a round may do something else before the next one waiting has the computer. Only what its other steps take counts, not the model thinking nor the wait for an answer. */
const ELSEWHERE_MS = 60_000;
/** How long the round whose turn it is has to begin: a look that fails before it takes the computer does not hold up the rest. */
const TURN_MS = 15_000;

type DeskLease = { control: HostSurfaceContext; session_id: string; record_id: string | null; monitoring?: Promise<void>; monitoredGeneration?: number };

function matchesSidePanelSubject(control: HostSurfaceContext | undefined, subjectKey: string): boolean {
  return Boolean(control?.plugin_id && (subjectKey === ALL_PLUGINS_SUBJECT_KEY || subjectKey === subjectKeyOf({ kind: "plugin", pluginUuid: control.plugin_id })));
}

function presenceOf(status: HelperStatus | null): ComputerState["presence"] {
  const presence = status?.presence;
  if (!presence) return { locked: false, away: false, reason: null };
  if (presence.locked) return { locked: true, away: false, reason: readWorkbenchText("workbench.computer.presence.locked") };
  if (presence.screensaver) return { locked: true, away: false, reason: readWorkbenchText("workbench.computer.presence.screensaver") };
  if (presence.displays_asleep) return { locked: true, away: false, reason: readWorkbenchText("workbench.computer.presence.displays-asleep") };
  if (!presence.on_console) return { locked: true, away: false, reason: readWorkbenchText("workbench.computer.presence.other-user") };
  return { locked: false, away: false, reason: null };
}

function problemMessage(code: string): string {
  switch (code) {
    case "computer.crashed": return readWorkbenchText("workbench.computer.error.helper-crashed");
    case "computer.start_failed": return readWorkbenchText("workbench.computer.error.helper-start");
    case "computer.restarting_too_often": return readWorkbenchText("workbench.computer.error.helper-restarts");
    default: return readWorkbenchText("common.error.unavailable");
  }
}

function stopHelperMonitor(helper: ComputerHelper, isStillValid: () => boolean): void {
  void helper.call("monitor", { on: false }, undefined, () => {
    if (!isStillValid()) throw refused("driver-unavailable", "Input monitor expired", { key: "workbench.computer.error.release" });
  }).catch(() => undefined);
}

async function isMolisFrontProcess(helper: ComputerHelper, pid: number, selfPids: readonly number[]): Promise<boolean> {
  if (isSelfProcess(pid, selfPids)) return true;
  try {
    const state = await helper.call<AppState>("app.state", { pid, self_pids: selfPids });
    return isMolisApp({ bundle_id: state.bundle_id, name: state.name });
  } catch { return false; }
}

function wrapRiskAssessor(assessor: DesktopActionRiskAssessor, aborts: Set<AbortController>): DesktopActionRiskAssessor {
  return async (input, request) => {
    const controller = new AbortController();
    aborts.add(controller);
    const signal = request?.signal ? AbortSignal.any([request.signal, controller.signal]) : controller.signal;
    try {
      return await assessor(input, { signal, ...(request?.beforeDispatch ? { beforeDispatch: request.beforeDispatch } : {}) });
    } finally {
      aborts.delete(controller);
    }
  };
}

/**
 * The person's Mac as one interface AI may look at and act on (specs/computer-use). One desk per Home: one
 * computer, so one work at a time holds it (the lease), the others wait in the order they came (`queue`, Decision 138), and the
 * person can pause, stop, take over and hand back at any moment, let one that waits go first or have it do without. This class owns the control state, the lease, the live view and the round's record; the look-and-act side is
 * its {@link ComputerDriver}, which reaches this state through a `DeskContext`.
 */
export class ComputerDesk implements DeskContext {
  private mode: ComputerControlMode = "idle";
  private pausedReason: "person-input" | "person" | null = null;
  private lease: DeskLease | null = null;
  /** The lease whose round the person stopped: letting go of it frees the computer, with nothing to hand back. */
  private stopping: DeskLease | null = null;
  private closed = false;
  private readonly queue: Waiter[] = [];
  /** Every round whose look is held back, the one that has the computer and waits for the person included. */
  private readonly waits = new Map<HostSurfaceContext, Waiter>();
  /** The person let this one go first while they had the computer themselves: it has it once they hand back. */
  private letFirst: HostSurfaceContext | null = null;
  /** Its turn has come and its look is under way. */
  private taking: { readonly control: HostSurfaceContext; readonly at: number } | null = null;
  private readonly without = new WeakSet<HostSurfaceContext>();
  /** How long the round with the computer has been doing something else since it last was at it; `since` stands while such a step is under way. Null while it is at the computer. */
  private elsewhere: { spent: number; since: number | null } | null = null;
  /** What that round is at, as last told. */
  private at: HostSurfaceStep = "doing";
  private monitorGeneration = 0;
  private targetApp: Target | null = null;
  private activityNow: ComputerActivity | null = null;
  private activityTextNow: ComputerStepSummaryText | null = null;
  private takeoverCount = 0;
  private lastPersonMove = 0;
  private readonly produced: string[] = [];
  private readonly assessAborts = new Set<AbortController>();
  private readonly listeners = new Set<(state: ComputerState) => void>();
  private readonly frameListeners = new Set<(png: Buffer) => void>();
  private readonly contexts = new WeakMap<HostSurfaceContext, { readonly run_id: string | null; readonly project_id: string | null; readonly goal: string }>();
  private readonly unsubscribe: () => void;
  private readonly unsubscribeRevoked: () => void;
  private readonly surfaceDriver: ComputerDriver;
  /** One object for every round, whichever is given the computer. */
  private readonly offered: HostSurfaceDriver;

  readonly helper: ComputerHelper;
  readonly settings: ComputerSettingsView;
  readonly assessActionRisk?: DesktopActionRiskAssessor;

  constructor(private readonly options: ComputerDeskOptions) {
    this.helper = options.helper;
    this.settings = options.settings;
    this.assessActionRisk = options.assessActionRisk ? wrapRiskAssessor(options.assessActionRisk, this.assessAborts) : undefined;
    this.unsubscribe = options.helper.on(event => this.heard(event));
    this.unsubscribeRevoked = options.onRevoked?.(event => this.revoked(event)) ?? (() => {});
    this.surfaceDriver = new ComputerDriver(this);
    this.offered = { ...this.surfaceDriver.surface(), waitsFor: control => this.waitsFor(control), declined: control => this.without.has(control),
      turned: (control, elsewhere) => this.turned(control, elsewhere), step: (control, now) => this.step(control, now), onWaitChanged: (listener, control) => this.wait(listener, control) };
  }

  private abortAssessments(reason: Error): void {
    for (const controller of [...this.assessAborts]) controller.abort(reason);
    this.assessAborts.clear();
  }

  private interrupt(mode: "paused" | "taken-over", reason: "person" | "person-input", error: Error, countTakeover = false): void {
    this.mode = mode;
    this.pausedReason = reason;
    this.stopping = null;
    if (countTakeover) this.takeoverCount += 1;
    this.activityNow = null;
    this.activityTextNow = null;
    this.abortAssessments(error);
    this.changed();
  }

  private revoked(event: PermissionRevokedEvent): void {
    if (this.closed) return;
    if (event.capability === capability.sidePanel) {
      if (matchesSidePanelSubject(this.lease?.control, event.subjectKey)) { this.panicStop(); return; }
      const clearedTaking = matchesSidePanelSubject(this.taking?.control, event.subjectKey);
      if (clearedTaking) this.taking = null;
      if (clearedTaking || this.queue.some(waiter => matchesSidePanelSubject(waiter.control, event.subjectKey))) this.changed();
      return;
    }
    if (event.capability === capability.operateComputer
      || (this.targetApp && event.subjectKey === subjectKeyOf({ kind: "desktop_app", bundleId: this.targetApp.bundle_id }))) {
      if (this.lease) this.panicStop();
      else this.withdrawIdle();
    }
  }

  /** Computer use was withdrawn while no round holds the computer. Input monitoring ended with the last round, and nobody took over: nothing is left to hand back. */
  private withdrawIdle(): void {
    this.taking = null;
    this.abortAssessments(refused("driver-unavailable", "Computer control withdrawn", { key: "workbench.side-panel-computer.needs-system-permissions-affects-whole-computer-so-off" }));
    this.changed();
  }

  assertCurrent(control: HostSurfaceContext): void {
    requireSynchronous(control.assertCurrent());
    if (this.closed || (this.lease && this.lease.control !== control)) throw refused("driver-unavailable", "Computer lease ended", { key: "workbench.computer.error.release" });
    if (!this.settings.enabled) throw refused("driver-unavailable", "Computer control disabled", { key: "workbench.side-panel-computer.needs-system-permissions-affects-whole-computer-so-off" });
    if (this.mode === "paused" || this.mode === "taken-over") throw refused("person-present", "Computer control paused or taken over", { key: "workbench.side-panel-computer.while-have-paused-taken-over-step-will-not" });
    const status = this.helper.status();
    if (status && Object.values(status.permissions).some(granted => granted !== true)) throw refused("driver-unavailable", "System permissions revoked", { key: "workbench.computer.error.permissions" });
    const presence = presenceOf(status);
    if (presence.locked || presence.away) throw refused("screen-locked", "Screen locked or person absent", { key: "workbench.computer.error.locked" });
  }

  /**
   * `control` asks for the computer: a round that has it gives it up when it is no longer allowed to use it, or has been at something else
   * for long enough and this one is next. It takes its turn again like anyone; what it saw before is void. A pause or takeover stays the
   * person's to hand back (C-07).
   */
  makeRoom(control: HostSurfaceContext): void {
    const lease = this.lease;
    if (!lease || lease.control === control || this.mode !== "assistant") return;
    if (lease.control.withdrawn?.()) this.giveWay("stopped");
    else if (this.lapsed() && !this.isBehind(control)) this.giveWay("yielded");
  }

  private giveWay(ended: "stopped" | "yielded"): void {
    if (!this.lease) { this.changed(); return; }
    // One that waited for the person with the computer in hand waits for its turn from now on, after those who are there.
    const held = this.waits.get(this.lease.control);
    if (held && !this.queue.includes(held)) this.queue.push(held);
    this.takeoverCount += 1;
    this.letGo(this.lease, ended);
  }

  private readonly lapsed = (): boolean => this.elsewhere !== null && this.awayFor(this.elsewhere) >= ELSEWHERE_MS;
  private readonly awayFor = ({ spent, since }: { spent: number; since: number | null }): number => spent + (since === null ? 0 : Date.now() - since);

  /** Somebody else is to have the computer before `control`: whoever came earlier, or is just taking it. */
  private isBehind(control: HostSurfaceContext): boolean {
    if (this.taking && this.taking.control !== control && Date.now() - this.taking.at < TURN_MS) return true;
    return this.queue.length > 0 && this.queue[0]!.control !== control && this.taking?.control !== control;
  }

  /**
   * What `control` waits for before it can look: the person, who paused or took over, when it goes on once they hand back; its turn, when another
   * has the computer then. Anything else the look itself says.
   */
  waitsFor(control: HostSurfaceContext): HostSurfaceWait | null {
    if (this.closed || !this.settings.enabled) return null;
    const theirs = this.mode === "paused" || this.mode === "taken-over", holds = this.lease?.control === control;
    const behind = theirs && this.letFirst ? this.letFirst !== control
      : !holds && (this.isBehind(control) || this.lease !== null && !this.lease.control.withdrawn?.() && !this.lapsed());
    return behind ? "turn" : theirs ? "person" : null;
  }

  /** `control` stands in the queue until the returned function is called; when it is its turn by then, it takes the computer next. */
  private wait(listener: () => void, control: HostSurfaceContext): () => void {
    const off = this.onState(listener);
    if (!control.session_id) return off;
    const waiter: Waiter = { id: randomUUID(), control, session_id: control.session_id, ...(control.plugin_id ? { plugin_id: control.plugin_id } : {}) };
    this.waits.set(control, waiter);
    // The round that has the computer waits for the person only: it goes on where it was.
    if (this.lease?.control !== control) this.queue.push(waiter);
    this.changed();
    return () => {
      off(); this.waits.delete(control);
      const at = this.queue.indexOf(waiter);
      if (at < 0) { this.changed(); return; }
      let turn = false;
      try { requireSynchronous(control.assertCurrent()); turn = this.waitsFor(control) === null && !this.without.has(control); } catch { /* It ended while it waited. */ }
      if (turn) this.taking = { control, at: Date.now() };
      if (this.letFirst === control && !turn) this.letFirst = null;
      this.queue.splice(at, 1);
      this.changed();
    };
  }

  /** The person lets one that waits have the computer now, or once they hand it back. The round that has it takes its turn again. */
  first(id: string): void {
    const at = this.queue.findIndex(waiter => waiter.id === id);
    if (at < 0) throw computerErrors.not_found("No such round waits for the computer", { key: "workbench.computer.error.not-waiting" });
    const [waiter] = this.queue.splice(at, 1);
    this.queue.unshift(waiter!);
    if (this.mode === "assistant") this.giveWay("yielded");
    else { if (this.lease) this.letFirst = waiter!.control; this.changed(); }
  }

  /** The person says that one which waits does without the computer: its look ends now, and says so. */
  skip(id: string): void {
    const waiter = this.queue.find(one => one.id === id);
    if (!waiter) throw computerErrors.not_found("No such round waits for the computer", { key: "workbench.computer.error.not-waiting" });
    this.without.add(waiter.control);
    this.changed();
  }

  private turned(control: HostSurfaceContext, elsewhere: boolean): void {
    if (this.lease?.control !== control) {
      // It is about to take a computer nobody has, which it holds only once its look has begun: another that comes meanwhile waits.
      if (!elsewhere && this.waitsFor(control) === null) this.taking = { control, at: Date.now() };
      return;
    }
    if (!elsewhere) { this.elsewhere = null; return; }
    this.elsewhere ??= { spent: 0, since: null };
    // Another of its steps may be waiting for an answer beside this one.
    if (this.at !== "asking") this.elsewhere.since ??= Date.now();
  }

  /** The model thinking, or a step that waits for the person's answer, is no time spent at something else (Decision 138). */
  private step(control: HostSurfaceContext, now: HostSurfaceStep): void {
    if (this.lease?.control !== control) return;
    this.at = now;
    const away = this.elsewhere;
    if (!away || (now === "doing") === (away.since !== null)) return;
    this.elsewhere = { spent: this.awayFor(away), since: now === "doing" ? Date.now() : null };
  }

  assertReady(control: HostSurfaceContext): void {
    this.assertCurrent(control);
    if (this.lease?.control !== control || this.lease.monitoredGeneration !== this.helper.generation || !this.helper.ready) throw refused("driver-unavailable", "Input monitor not confirmed", { key: "common.error.unavailable" });
  }

  target = (): Target | null => this.targetApp;
  setTarget = (target: Target | null): void => { this.targetApp = target; };
  takeovers = (): number => this.takeoverCount;
  activity = (): ComputerActivity | null => this.activityNow;
  activitySummaryText = (): ComputerStepSummaryText | null => this.activityTextNow;
  selfPids = (): readonly number[] => [...new Set([...defaultSelfPids(), ...(this.options.selfPids?.() ?? [])])];
  emitFrame = (png: Buffer): void => { eachListener("computer", "desk_frames", this.frameListeners, listener => listener(png)); };
  rememberProduced = (png: Buffer): void => { this.produced.push(sha256Hex(png)); if (this.produced.length > 32) this.produced.shift(); };
  masked = (bytes: Uint8Array): boolean => this.produced.includes(sha256Hex(bytes));
  pendingPersonMove = (): boolean => Date.now() - this.lastPersonMove < ComputerDriver.settleMs;
  recordStep = (step: Parameters<ComputerRecords["step"]>[1], png?: Uint8Array): void => { if (this.lease?.record_id) this.options.records.step(this.lease.record_id, step, png); };
  mark = (summary: string, point: { x: number; y: number } | null, summaryText?: ComputerStepSummaryText): void => {
    if (this.mode !== "assistant") return;
    this.activityNow = { summary, point, at: new Date().toISOString(), app: this.targetApp ? this.targetApp.name : null };
    this.activityTextNow = summaryText ?? null;
    this.changed();
  };
  noteRepeats = (count: number): void => {
    if (this.mode !== "assistant" || !this.activityNow || (this.activityNow.unchanged_repeats ?? 0) === count) return;
    this.activityNow = { ...this.activityNow, unchanged_repeats: count };
    this.changed();
  };
  pauseForPerson = (): void => {
    this.interrupt("paused", "person-input", refused("person-present", "Paused for user input", { key: "workbench.side-panel-computer.while-have-paused-taken-over-step-will-not" }));
  };

  onState(listener: (state: ComputerState) => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  onFrame(listener: (png: Buffer) => void): () => void { this.frameListeners.add(listener); return () => { this.frameListeners.delete(listener); }; }
  driver(): HostSurfaceDriver { return this.offered; }

  async refreshFrame(): Promise<void> {
    const lease = this.lease, target = this.targetApp;
    if (!lease || (this.mode !== "assistant" && this.mode !== "paused")) return;
    const current = () => { if (this.closed || this.lease !== lease || this.targetApp !== target) throw refused("driver-unavailable", "Preview expired", { key: "workbench.computer.error.release" }); };
    await this.surfaceDriver.freshFrame(current).catch(() => undefined);
  }

  state(): ComputerState {
    const helper = this.options.helper, status = helper.status(), unsupported = helper.unsupported();
    const code = unsupported?.code ?? helper.problem();
    const problem = code ? { code, message: resolveActionErrorText(unsupported) ?? problemMessage(code) } : null;
    return {
      enabled: this.options.settings.enabled,
      helper: { state: unsupported ? (unsupported.code === "computer.unsupported" ? "unsupported" : "missing") : helper.ready ? "ready" : helper.problem() ? "crashed" : "stopped",
        problem, version: status?.version ?? null },
      permissions: status ? { ...status.permissions } : null,
      presence: presenceOf(status),
      control: { mode: this.mode, session_id: this.lease?.session_id ?? null, ...(this.lease?.control.plugin_id ? { plugin_id: this.lease.control.plugin_id } : {}), paused_reason: this.pausedReason, activity: this.activityNow,
        ...([...this.waits.keys()].some(control => !this.without.has(control) && this.waitsFor(control) === "person") ? { awaited: true as const } : {}) },
      target: this.targetApp ? { bundle_id: this.targetApp.bundle_id, name: this.targetApp.name, tier: this.targetApp.verdict.tier, reason: this.targetApp.verdict.reason } : null,
      allowed_apps: this.options.settings.allowedAppIds(),
      record_id: this.lease?.record_id ?? null,
      queue: this.queue.filter(waiter => !this.without.has(waiter.control)).map(({ control: _control, ...waiting }) => waiting),
    };
  }

  changed(): void {
    const state = this.state();
    eachListener("computer", "desk_state", this.listeners, listener => listener(state));
  }

  pause(): void {
    this.interrupt("paused", "person", refused("person-present", "User paused computer control", { key: "workbench.side-panel-computer.while-have-paused-taken-over-step-will-not" }));
  }

  /** The person turned computer use off: the round holding the computer is paused until they hand back. */
  switchedOff(): void {
    if (this.lease) this.pause();
    else this.withdrawIdle();
  }

  takeOver(): void {
    this.interrupt("taken-over", "person", refused("person-present", "User took over computer control", { key: "workbench.side-panel-computer.while-have-paused-taken-over-step-will-not" }), true);
  }

  /**
   * The person stops the round holding the computer: nothing more is done on the computer from this moment, and `endRound` ends that round
   * through its own stop. A pause or a takeover the person had already made stays theirs to hand back (C-07).
   */
  async stop(endRound: (sessionId: string) => Promise<void>): Promise<void> {
    const lease = this.lease;
    if (!lease) return;
    if (this.mode === "assistant") { this.pause(); this.stopping = lease; }
    try { await endRound(lease.session_id); }
    catch (error) {
      if (this.lease !== lease) return;
      this.stopping = null;
      throw error;
    }
  }

  /** C-07 panic stop: immediately interrupts desktop control, invalidates prior observations, and stops helper monitoring. */
  panicStop(): void {
    this.taking = null;
    if (this.lease) this.lease.monitoredGeneration = undefined;
    const generation = ++this.monitorGeneration;
    this.interrupt("taken-over", "person", refused("person-present", "User triggered emergency stop", { key: "workbench.side-panel-computer.stopped" }), true);
    stopHelperMonitor(this.options.helper, () => this.monitorGeneration === generation);
  }

  handBack(): void {
    if (this.mode === "idle" || this.mode === "assistant") return;
    this.mode = this.lease ? "assistant" : "idle";
    this.pausedReason = null;
    this.takeoverCount += 1;
    if (this.letFirst && this.lease) this.giveWay("yielded");
    else this.changed();
  }

  release(control: HostSurfaceContext, ended?: HostSurfaceRoundEnd): void {
    this.contexts.delete(control);
    const wasTaking = this.taking?.control === control;
    if (wasTaking) this.taking = null;
    if (this.lease?.control === control) this.letGo(this.lease, ended ?? "stopped");
    else if (wasTaking) this.changed();
  }

  private letGo(lease: DeskLease, ended: HostSurfaceRoundEnd | "yielded"): void {
    this.abortAssessments(refused("driver-unavailable", "Computer lease released", { key: "workbench.computer.error.release" }));
    if (lease.record_id) this.options.records.settle(lease.record_id, ended);
    if (this.mode === "assistant" || this.stopping === lease) { this.mode = "idle"; this.pausedReason = null; }
    this.lease = this.stopping = this.letFirst = this.elsewhere = null;
    this.at = "doing";
    this.targetApp = null;
    this.activityNow = null;
    this.activityTextNow = null;
    this.produced.length = 0;
    const generation = ++this.monitorGeneration;
    stopHelperMonitor(this.options.helper, () => this.monitorGeneration === generation && !this.lease);
    this.changed();
  }

  describeRound(control: HostSurfaceContext, metadata: { readonly run_id: string | null; readonly project_id: string | null; readonly goal: string }): void {
    requireSynchronous(control.assertCurrent());
    this.contexts.set(control, metadata);
  }

  holding(): { sessionId: string; projectId: string | null } | null {
    if (!this.lease) return null;
    const record = this.lease.record_id ? this.options.records.get(this.lease.record_id) : null;
    return { sessionId: this.lease.session_id, projectId: record?.project_id ?? null };
  }

  /** Completes what `describeRound` kept, once the round has its run; asks for nothing, so it checks nothing. */
  noteRun(control: HostSurfaceContext, runId: string): void {
    const context = this.contexts.get(control);
    if (context) this.contexts.set(control, { ...context, run_id: runId });
  }

  async readiness(control: HostSurfaceContext): Promise<{ refusal: HostSurfaceRefusal; detail: string } | null> {
    const blocked = await this.readinessFailure(control);
    return blocked && { refusal: blocked.refusal, detail: resolveActionErrorText(blocked) ?? readWorkbenchText("common.error.unavailable") };
  }

  private async readinessFailure(control: HostSurfaceContext) {
    requireSynchronous(control.assertCurrent());
    if (!this.options.settings.enabled) return refused("driver-unavailable", "Computer control disabled", { key: "workbench.side-panel-computer.needs-system-permissions-affects-whole-computer-so-off" });
    let status: HelperStatus;
    try { status = await this.options.helper.ensure(); }
    catch (error) {
      return refused("driver-unavailable", "Computer helper unavailable", error instanceof ActionError && error.text_key
        ? { key: error.text_key, args: error.text_args } : { key: "common.error.unavailable" });
    }
    requireSynchronous(control.assertCurrent());
    if (this.closed) return refused("driver-unavailable", "Computer service closed", { key: "common.error.unavailable" });
    const missing = Object.entries(status.permissions).filter(([, granted]) => !granted).map(([name]) =>
      readWorkbenchText(name === "accessibility" ? "workbench.side-panel-computer.accessibility"
        : name === "screen_recording" ? "workbench.side-panel-computer.screen-recording" : "workbench.side-panel-computer.input-monitoring"));
    if (missing.length) return refused("driver-unavailable", "System permission missing", {
      key: "workbench.settings-assistant.still-missing-system-permissions", args: { permissions: listArg(missing) },
    });
    const presence = presenceOf(status);
    if (presence.locked || presence.away) return refused("screen-locked", "Screen locked or person absent", { key: "workbench.computer.error.locked" });
    if (this.mode === "taken-over" || this.mode === "paused")
      return refused("person-present", "Computer control paused or taken over", { key: "workbench.side-panel-computer.while-have-paused-taken-over-step-will-not" });
    if (this.lease && this.lease.control !== control || !this.lease && this.isBehind(control))
      return refused("person-present", "Computer held by another task", { key: "workbench.computer.error.busy" });
    return null;
  }

  async ready(control: HostSurfaceContext): Promise<void> {
    const blocked = await this.readinessFailure(control);
    this.assertCurrent(control);
    if (blocked) throw blocked;
    if (!this.lease) {
      if (!control.session_id) throw refused("driver-unavailable", "Missing session for computer use", { key: "common.error.unavailable" });
      const metadata = this.contexts.get(control);
      const record = this.options.records.start({ session_id: control.session_id, run_id: metadata?.run_id ?? null, project_id: metadata?.project_id ?? null, goal: metadata?.goal ?? "" });
      this.lease = { control, session_id: control.session_id, record_id: record.id };
      this.taking = this.elsewhere = null;
      this.targetApp = null;
      this.mode = "assistant";
    }
    await this.monitor(this.lease!);
    this.assertReady(control); this.changed();
  }

  private async monitor(lease: DeskLease): Promise<void> {
    if (lease.monitoredGeneration === this.helper.generation && this.helper.ready) return;
    if (lease.monitoring) return lease.monitoring;
    const generation = ++this.monitorGeneration, helper = this.helper.generation;
    const current = () => {
      this.assertCurrent(lease.control);
      if (this.lease !== lease || this.monitorGeneration !== generation || this.helper.generation !== helper) throw refused("driver-unavailable", "Input monitor expired", { key: "workbench.computer.error.release" });
    };
    lease.monitoring = this.helper.call<{ watching: boolean }>("monitor", { on: true }, undefined, current).then(result => {
      current();
      if (result.watching !== true) throw refused("driver-unavailable", "Could not enable input monitor", { key: "workbench.computer.error.monitor" });
      lease.monitoredGeneration = helper;
    }).finally(() => { lease.monitoring = undefined; });
    return lease.monitoring;
  }

  private heard(event: HelperEvent): void {
    if (event.event === "status" || event.event === "closed" || event.event === "watch_failed") {
      if (this.lease && (event.event !== "status" || !event.watching || Object.values(event.permissions).some(granted => granted !== true))) this.lease.monitoredGeneration = undefined;
      this.changed(); return;
    }
    const lease = this.lease;
    if (lease) { try { requireSynchronous(lease.control.assertCurrent()); } catch { return; } }
    if (event.event === "app_exit" && this.targetApp && event.pid === this.targetApp.pid) {
      this.recordStep({
        kind: "note",
        app: { bundle_id: this.targetApp.bundle_id, name: this.targetApp.name },
        summary: readWorkbenchText("workbench.computer.step.app-exited", undefined, textArgs({ app: this.targetApp.name })),
        summary_text: { key: "workbench.computer.step.app-exited", args: { app: this.targetApp.name } },
      });
      this.changed(); return;
    }
    if (event.event !== "input" || !this.lease || this.mode !== "assistant") return;
    if (event.kind === "move") { this.lastPersonMove = Date.now(); return; }
    void isMolisFrontProcess(this.options.helper, event.front_pid, this.selfPids()).then(molis => {
      if (molis || !lease || this.lease !== lease || this.mode !== "assistant") return;
      try { requireSynchronous(lease.control.assertCurrent()); } catch { return; }
      this.pauseForPerson();
      this.recordStep({
        kind: "note",
        app: this.targetApp ? { bundle_id: this.targetApp.bundle_id, name: this.targetApp.name } : null,
        summary: readWorkbenchText("workbench.computer.step.paused-for-user"),
        summary_text: { key: "workbench.computer.step.paused-for-user" },
      });
    });
  }

  close(): void { this.closed = true; this.taking = null; this.monitorGeneration++; this.abortAssessments(refused("driver-unavailable", "Computer service closed", { key: "common.error.unavailable" })); this.unsubscribe(); this.unsubscribeRevoked(); this.queue.length = 0; this.waits.clear(); this.listeners.clear(); this.frameListeners.clear(); if (this.lease?.record_id) this.options.records.settle(this.lease.record_id, "stopped"); }
}
