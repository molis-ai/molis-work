import { readWorkbenchText, resolveActionErrorText } from "../ui-error-words.js";
import { listArg, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createHash } from "node:crypto";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, subjectKeyOf, type PermissionRevokedEvent } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { HostSurfaceContext, HostSurfaceDriver, HostSurfaceRefusal, HostSurfaceRoundEnd } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import type { ComputerActivity, ComputerControlMode, ComputerState } from "@molis-ai/molis-work-contracts/services/computer";
import { defaultSelfPids, isMolisApp, isSelfProcess } from "./app-tiers.js";
import type { DesktopActionRiskAssessor } from "./computer-action-risk.js";
import { refused } from "./computer-errors.js";
import { ComputerDriver, type AppState, type DeskContext, type Target } from "./computer-driver.js";
import type { ComputerRecords } from "./computer-records.js";
import type { ComputerSettings } from "./computer-settings.js";
import { type HelperConnection, type HelperEvent, type HelperStatus } from "./helper-connection.js";
import { eachListener } from "../host-log.js";

/** The helper methods the desk calls. A real connection satisfies this, and a test can stand in without starting one. */
type ComputerHelper = Pick<HelperConnection, "on" | "ensure" | "call" | "status" | "unsupported" | "problem" | "ready" | "generation">;

interface ComputerDeskOptions {
  readonly helper: ComputerHelper;
  readonly settings: ComputerSettings;
  readonly records: ComputerRecords;
  /** Whether a session's round is still running (a lease a finished round left behind is free again). */
  readonly live?: (sessionId: string) => boolean;
  /** Additional real OS PIDs belonging to Molis Work itself (C-07). */
  readonly selfPids?: () => readonly number[];
  /** Subscribe to committed UPS revocations so revoking desktop control or the active target app triggers `panicStop()` immediately (`C-09`). */
  readonly onRevoked?: (listener: (event: PermissionRevokedEvent) => void) => () => void;
  /** AI risk assessor for desktop actions (C-08, Decision 88 / Ruling 28 D9). */
  readonly assessActionRisk?: DesktopActionRiskAssessor;
}

/**
 * The person's Mac as one interface the Assistant may look at and act on (specs/computer-use). One desk per Home: one
 * computer, so one work at a time holds it (the lease), and the person can pause, stop, take over and hand back at any
 * moment. This class owns the control state, the lease, the live view and the round's record; the look-and-act side is
 * its {@link ComputerDriver}, which reaches this state through a `DeskContext`.
 */
export class ComputerDesk implements DeskContext {
  private mode: ComputerControlMode = "idle";
  private pausedReason: "person-input" | "person" | null = null;
  private lease: { control: HostSurfaceContext; session_id: string; record_id: string | null; monitoring?: Promise<void>; monitoredGeneration?: number } | null = null;
  private closed = false;
  private monitorGeneration = 0;
  private targetApp: Target | null = null;
  private activityNow: ComputerActivity | null = null;
  /** Grows on every take-over and hand-back: older observations no longer match, so the Assistant looks again. */
  private takeoverCount = 0;
  private lastPersonMove = 0;
  private readonly produced: string[] = [];
  private readonly assessAborts = new Set<AbortController>();
  private readonly listeners = new Set<(state: ComputerState) => void>();
  private readonly frameListeners = new Set<(png: Buffer) => void>();
  private readonly contexts = new WeakMap<HostSurfaceContext, { readonly run_id: string | null; readonly project_id: string | null; readonly goal: string }>();
  /** The window title last read this round, and files this round handed over, took out, or saw as the document. */
  private readonly unsubscribe: () => void;
  private readonly unsubscribeRevoked: () => void;
  private readonly surfaceDriver: ComputerDriver;

  // DeskContext data access (fields and arrows, not methods: the look-and-act side reads the desk's state through these).
  readonly helper: ComputerHelper;
  readonly settings: ComputerSettings;
  readonly assessActionRisk?: DesktopActionRiskAssessor;

  constructor(private readonly options: ComputerDeskOptions) {
    this.helper = options.helper;
    this.settings = options.settings;
    this.assessActionRisk = options.assessActionRisk
      ? async (input, request) => {
        const controller = new AbortController();
        this.assessAborts.add(controller);
        const signal = request?.signal ? AbortSignal.any([request.signal, controller.signal]) : controller.signal;
        try {
          return await options.assessActionRisk!(input, {
            signal,
            ...(request?.beforeDispatch ? { beforeDispatch: request.beforeDispatch } : {}),
          });
        } finally {
          this.assessAborts.delete(controller);
        }
      }
      : undefined;
    this.unsubscribe = options.helper.on(event => this.heard(event));
    this.unsubscribeRevoked = options.onRevoked?.(event => this.revoked(event)) ?? (() => {});
    this.surfaceDriver = new ComputerDriver(this);
  }

  private abortAssessments(reason: Error): void {
    for (const controller of [...this.assessAborts]) controller.abort(reason);
    this.assessAborts.clear();
  }

  private revoked(event: PermissionRevokedEvent): void {
    if (this.closed) return;
    if (event.capability === capability.operateComputer) {
      this.panicStop();
      return;
    }
    if (this.targetApp && event.subjectKey === subjectKeyOf({ kind: "desktop_app", bundleId: this.targetApp.bundle_id })) {
      this.panicStop();
    }
  }

  assertCurrent(control: HostSurfaceContext): void {
    requireSynchronous(control.assertCurrent());
    if (this.closed || (this.lease && this.lease.control !== control)) throw refused("driver-unavailable", "Computer lease ended", { key: "workbench.computer.error.release" });
    if (!this.settings.enabled) throw refused("driver-unavailable", "Computer control disabled", { key: "workbench.side-panel-computer.needs-system-permissions-affects-whole-computer-so-off" });
    if (this.mode === "paused" || this.mode === "taken-over") throw refused("person-present", "Computer control paused or taken over", { key: "workbench.side-panel-computer.while-have-paused-taken-over-step-will-not" });
    const status = this.helper.status();
    if (status && Object.values(status.permissions).some(granted => granted !== true)) throw refused("driver-unavailable", "System permissions revoked", { key: "workbench.computer.error.permissions" });
    const presence = this.presence(status);
    if (presence.locked || presence.away) throw refused("screen-locked", "Screen locked or person absent", { key: "workbench.computer.error.locked" });
  }
  assertReady(control: HostSurfaceContext): void {
    this.assertCurrent(control);
    if (this.lease?.control !== control || this.lease.monitoredGeneration !== this.helper.generation || !this.helper.ready) throw refused("driver-unavailable", "Input monitor not confirmed", { key: "common.error.unavailable" });
  }

  target = (): Target | null => this.targetApp;
  setTarget = (target: Target | null): void => { this.targetApp = target; };
  takeovers = (): number => this.takeoverCount;
  activity = (): ComputerActivity | null => this.activityNow;
  emitFrame = (png: Buffer): void => { eachListener("computer", "desk_frames", this.frameListeners, listener => listener(png)); };
  rememberProduced = (png: Buffer): void => { this.produced.push(createHash("sha256").update(png).digest("hex")); if (this.produced.length > 32) this.produced.shift(); };
  masked = (bytes: Uint8Array): boolean => this.produced.includes(createHash("sha256").update(bytes).digest("hex"));
  pendingPersonMove = (): boolean => Date.now() - this.lastPersonMove < ComputerDriver.settleMs;
  recordStep = (step: Parameters<ComputerRecords["step"]>[1], png?: Uint8Array): void => { if (this.lease?.record_id) this.options.records.step(this.lease.record_id, step, png); };

  mark = (summary: string, point: { x: number; y: number } | null): void => {
    if (this.mode !== "assistant") return;
    this.activityNow = { summary, point, at: new Date().toISOString(), app: this.targetApp ? this.targetApp.name : null };
    this.changed();
  };

  noteRepeats = (count: number): void => {
    if (this.mode !== "assistant" || !this.activityNow || (this.activityNow.unchanged_repeats ?? 0) === count) return;
    this.activityNow = { ...this.activityNow, unchanged_repeats: count };
    this.changed();
  };

  pauseForPerson = (): void => { this.mode = "paused"; this.pausedReason = "person-input"; this.activityNow = null; this.abortAssessments(refused("person-present", "Paused for user input", { key: "workbench.side-panel-computer.while-have-paused-taken-over-step-will-not" })); this.changed(); };

  // ── state the person sees ────────────────────────────────────────────────

  onState(listener: (state: ComputerState) => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  onFrame(listener: (png: Buffer) => void): () => void { this.frameListeners.add(listener); return () => { this.frameListeners.delete(listener); }; }

  /** The desktop driver the Agent Host attaches (one desk, one stable driver object). */
  driver(): HostSurfaceDriver { return this.surfaceDriver.surface(); }

  /** A fresh picture for the tab, when the person is watching and the computer is in use. */
  async refreshFrame(): Promise<void> {
    const lease = this.lease, target = this.targetApp;
    if (!lease || (this.mode !== "assistant" && this.mode !== "paused")) return;
    // A person's live preview may remain visible while paused, but it never follows a later lease or app.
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
      presence: this.presence(status),
      control: { mode: this.mode, work_id: this.lease?.session_id ?? null, paused_reason: this.pausedReason, activity: this.activityNow },
      target: this.targetApp ? { bundle_id: this.targetApp.bundle_id, name: this.targetApp.name, tier: this.targetApp.verdict.tier, reason: this.targetApp.verdict.reason } : null,
      allowed_apps: this.options.settings.allowedAppIds(),
      record_id: this.lease?.record_id ?? null,
    };
  }

  private presence(status: HelperStatus | null): ComputerState["presence"] {
    const presence = status?.presence;
    if (!presence) return { locked: false, away: false, reason: null };
    if (presence.locked) return { locked: true, away: false, reason: readWorkbenchText("workbench.computer.presence.locked") };
    if (presence.screensaver) return { locked: true, away: false, reason: readWorkbenchText("workbench.computer.presence.screensaver") };
    if (presence.displays_asleep) return { locked: true, away: false, reason: readWorkbenchText("workbench.computer.presence.displays-asleep") };
    if (!presence.on_console) return { locked: true, away: false, reason: readWorkbenchText("workbench.computer.presence.other-user") };
    return { locked: false, away: false, reason: null };
  }

  changed(): void {
    const state = this.state();
    eachListener("computer", "desk_state", this.listeners, listener => listener(state));
  }

  // ── the person's controls ────────────────────────────────────────────────

  selfPids = (): readonly number[] => [...new Set([...defaultSelfPids(), ...(this.options.selfPids?.() ?? [])])];

  /** The person pauses the Assistant's use of the computer; every look and action is refused until they hand it back. */
  pause(): void { this.mode = "paused"; this.pausedReason = "person"; this.activityNow = null; this.abortAssessments(refused("person-present", "User paused computer control", { key: "workbench.side-panel-computer.while-have-paused-taken-over-step-will-not" })); this.changed(); }
  takeOver(): void { this.mode = "taken-over"; this.pausedReason = "person"; this.takeoverCount += 1; this.activityNow = null; this.abortAssessments(refused("person-present", "User took over computer control", { key: "workbench.side-panel-computer.while-have-paused-taken-over-step-will-not" })); this.changed(); }
  /** C-07 panic stop: immediately interrupts desktop control, invalidates prior observations, and stops helper monitoring. */
  panicStop(): void {
    this.mode = "taken-over";
    this.pausedReason = "person";
    this.takeoverCount += 1;
    this.activityNow = null;
    this.abortAssessments(refused("person-present", "User triggered emergency stop", { key: "workbench.side-panel-computer.stopped" }));
    if (this.lease) this.lease.monitoredGeneration = undefined;
    const generation = ++this.monitorGeneration;
    void this.options.helper.call("monitor", { on: false }, undefined, () => {
      if (this.monitorGeneration !== generation) throw refused("driver-unavailable", "Input monitor expired", { key: "workbench.computer.error.release" });
    }).catch(() => undefined);
    this.changed();
  }

  /** Back to the Assistant; what it saw before no longer counts, so it looks again first. */
  handBack(): void {
    if (this.mode === "idle" || this.mode === "assistant") return;
    this.mode = this.lease ? "assistant" : "idle";
    this.pausedReason = null;
    this.takeoverCount += 1;
    this.changed();
  }

  /** A round of this session ended or was stopped: the computer is free again and its record is finished. */
  release(control: HostSurfaceContext, ended?: HostSurfaceRoundEnd): void {
    this.contexts.delete(control);
    if (this.lease?.control !== control) return;
    this.abortAssessments(refused("driver-unavailable", "Computer lease released", { key: "workbench.computer.error.release" }));
    const record = this.lease.record_id ? this.options.records.get(this.lease.record_id) : null;
    if (record) {
      const unfinished = record.steps.flatMap((step, index) => step.kind === "refused" || step.kind === "failed" || step.kind === "declined" ? [index] : []);
      // The record says how the run ended (a release that does not say is a stop, never a completion); whether that met the
      // person's goal is theirs to judge from the steps.
      this.options.records.finish(record.id, { outcome: ended ?? "stopped", unfinished });
    }
    this.lease = null;
    this.targetApp = null;
    this.activityNow = null;
    this.produced.length = 0;
    if (this.mode === "assistant") this.mode = "idle";
    const generation = ++this.monitorGeneration;
    void this.options.helper.call("monitor", { on: false }, undefined, () => {
      if (this.monitorGeneration !== generation || this.lease) throw refused("driver-unavailable", "Input monitor expired", { key: "workbench.computer.error.release" });
    }).catch(() => undefined);
    this.changed();
  }

  /** The round about to use the computer names its goal and ids, so the record the desk starts on first look names them. */
  describeRound(control: HostSurfaceContext, metadata: { readonly run_id: string | null; readonly project_id: string | null; readonly goal: string }): void {
    requireSynchronous(control.assertCurrent());
    this.contexts.set(control, metadata);
  }

  /** The round holding the computer, including the project its record was started for. Null when the computer is free. */
  holding(): { sessionId: string; projectId: string | null } | null {
    if (!this.lease) return null;
    const record = this.lease.record_id ? this.options.records.get(this.lease.record_id) : null;
    return { sessionId: this.lease.session_id, projectId: record?.project_id ?? null };
  }

  /** The run id arrives after attach; fold it into the round's context so the record names it (until the lease is taken). */
  noteRun(control: HostSurfaceContext, runId: string): void {
    requireSynchronous(control.assertCurrent());
    const context = this.contexts.get(control);
    if (context) this.contexts.set(control, { ...context, run_id: runId });
  }

  // ── readiness ────────────────────────────────────────────────────────────

  /** Whether the session may look or act at all right now; null when nothing stands in the way. */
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
    const presence = this.presence(status);
    if (presence.locked || presence.away) return refused("screen-locked", "Screen locked or person absent", { key: "workbench.computer.error.locked" });
    if (this.mode === "taken-over" || this.mode === "paused")
      return refused("person-present", "Computer control paused or taken over", { key: "workbench.side-panel-computer.while-have-paused-taken-over-step-will-not" });
    if (this.lease && this.lease.control !== control)
      return refused("driver-unavailable", "Computer held by another task", { key: "workbench.computer.error.busy" });
    return null;
  }

  async ready(control: HostSurfaceContext): Promise<void> {
    const blocked = await this.readinessFailure(control);
    this.assertCurrent(control);
    if (blocked) throw blocked;
    // The first look or action of a round takes the computer for it, starts its record, and watches the person's input.
    if (!this.lease) {
      if (!control.session_id) throw refused("driver-unavailable", "Missing session for computer use", { key: "common.error.unavailable" });
      const metadata = this.contexts.get(control);
      const record = this.options.records.start({ session_id: control.session_id, run_id: metadata?.run_id ?? null, project_id: metadata?.project_id ?? null, goal: metadata?.goal ?? "" });
      this.lease = { control, session_id: control.session_id, record_id: record.id };
      this.contexts.delete(control);
      this.targetApp = null;
      this.mode = "assistant";
    }
    await this.monitor(this.lease!);
    this.assertReady(control); this.changed();
  }

  private async monitor(lease: NonNullable<ComputerDesk["lease"]>): Promise<void> {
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

  // ── what the helper tells ────────────────────────────────────────────────

  private heard(event: HelperEvent): void {
    if (event.event === "status" || event.event === "closed" || event.event === "watch_failed") {
      if (this.lease && (event.event !== "status" || !event.watching || Object.values(event.permissions).some(granted => granted !== true))) this.lease.monitoredGeneration = undefined;
      this.changed(); return;
    }
    const lease = this.lease;
    if (lease) { try { requireSynchronous(lease.control.assertCurrent()); } catch { return; } }
    if (event.event === "app_exit" && this.targetApp && event.pid === this.targetApp.pid) { this.note(readWorkbenchText("workbench.computer.step.app-exited", undefined, textArgs({ app: this.targetApp.name }))); this.changed(); return; }
    if (event.event !== "input" || !this.lease || this.mode !== "assistant") return;
    if (event.kind === "move") { this.lastPersonMove = Date.now(); return; }
    // The person clicked, scrolled or typed somewhere other than Molis Work: they are using the computer, so the Assistant
    // stops at once and waits for them to hand it back. Using Molis Work itself — answering a card — does not count.
    void this.isMolisFront(event.front_pid).then(molis => {
      if (molis || !lease || this.lease !== lease || this.mode !== "assistant") return;
      try { requireSynchronous(lease.control.assertCurrent()); } catch { return; }
      this.pauseForPerson();
      this.note(readWorkbenchText("workbench.computer.step.paused-for-user"));
    });
  }

  private async isMolisFront(pid: number): Promise<boolean> {
    if (isSelfProcess(pid, this.selfPids())) return true;
    try {
      const state = await this.options.helper.call<AppState>("app.state", { pid, self_pids: this.selfPids() });
      return isMolisApp({ bundle_id: state.bundle_id, name: state.name });
    } catch { return false; }
  }

  private note(summary: string): void {
    if (this.lease?.record_id) this.options.records.step(this.lease.record_id, { kind: "note", app: this.targetApp ? { bundle_id: this.targetApp.bundle_id, name: this.targetApp.name } : null, summary });
  }

  close(): void { this.closed = true; this.monitorGeneration++; this.abortAssessments(refused("driver-unavailable", "Computer service closed", { key: "common.error.unavailable" })); this.unsubscribe(); this.unsubscribeRevoked(); this.listeners.clear(); this.frameListeners.clear(); }
}

function problemMessage(code: string): string {
  switch (code) {
    case "computer.crashed": return readWorkbenchText("workbench.computer.error.helper-crashed");
    case "computer.start_failed": return readWorkbenchText("workbench.computer.error.helper-start");
    case "computer.restarting_too_often": return readWorkbenchText("workbench.computer.error.helper-restarts");
    default: return readWorkbenchText("common.error.unavailable");
  }
}
