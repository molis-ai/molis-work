import { sha256Hex } from "@molis-ai/molis-work-plugin-sdk/digest";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ComputerActivity } from "@molis-ai/molis-work-contracts/services/computer";
import type {
  HostSurfaceAction,
  HostSurfaceActReceipt,
  HostSurfaceContext,
  HostSurfaceDriver,
  HostSurfaceExpectedTarget,
  HostSurfaceObservationKind,
  HostSurfacePointerTarget,
  HostSurfaceRefusal,
  HostSurfaceRoundEnd,
} from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { injectDesktopAction, isUnnamedContainer, modelImageReason, nodeIsClickable, pointerFromNode, secureField } from "./computer-act.js";
import { isDesktopRiskWithdrawalError, preAssessDesktopAction, type DesktopActionRiskAssessor } from "./desktop-action-risk.js";
import {
  computerErrors,
  computerWindowTarget,
  defaultSelfPids,
  expectedComputerWindow,
  isHelperFailure,
  isRefused,
  isSelfProcess,
  NO_APP_SCOPE,
  refuseCapture,
  refused,
  refuseDespiteWindowText,
  refuseLanding,
  refuseSelfApproval,
  sameComputerWindow,
  tierOf,
  type AppTierVerdict,
  type ComputerWindowTarget,
  type LandingProbe,
} from "./computer-policy.js";
import { computerStepFailure, type ComputerRecords, type ComputerStepSummaryText } from "./computer-records.js";
import { modelPicture, ocrText, scopedDeskContext, StepProgress, windowMenuHint } from "./computer-round.js";
import type { HelperConnection } from "./helper-connection.js";

/** Moves of the person's mouse this recent make the next action wait for the mouse to settle. */
const SETTLE_MS = 600;
const TREE_TEXT_BUDGET = 22_000;

export interface TreeNode {
  readonly role: string; readonly subrole?: string; readonly name?: string; readonly value?: string; readonly depth: number;
  readonly frame?: readonly [number, number, number, number]; readonly disabled?: boolean; readonly focused?: boolean;
  readonly selected?: boolean; readonly expanded?: boolean; readonly secure?: boolean; readonly filled?: boolean;
}
export interface AppState {
  readonly bundle_id: string; readonly name: string; readonly pid: number; readonly active: boolean; readonly hidden: boolean; readonly front_pid: number;
  readonly window?: { readonly title: string; readonly frame: readonly [number, number, number, number]; readonly window_id: number; readonly document: string };
  readonly windows?: readonly { readonly title: string; readonly frame: readonly number[]; readonly focused: boolean; readonly minimized: boolean }[];
  readonly target?: ComputerWindowTarget;
}
export interface Target { readonly bundle_id: string; readonly name: string; readonly pid: number; readonly verdict: AppTierVerdict }
type Tree = { window: { title: string; frame: [number, number, number, number] }; nodes: TreeNode[]; truncated: boolean; menus: string[] };
type DriverState = { observedAt: number | null; progress: StepProgress };

const windowChanged = (error: unknown) => isHelperFailure(error) && error.code === "window.changed";
const noViewReceipt = () => ({ tree: JSON.stringify({ action: "completed", observation: "unavailable" }) });
const appRefOf = (ctx: DeskContext): { bundle_id: string; name: string } | null => {
  const target = ctx.target();
  return target ? { bundle_id: target.bundle_id, name: target.name } : null;
};
const selfPidsOf = (ctx: DeskContext): readonly number[] => ctx.selfPids?.() ?? defaultSelfPids();

/** A refusal is written on the round's record before it leaves the driver, so the words survive Prologue's refusal code. */
function rememberRefusal(ctx: DeskContext, app: { bundle_id: string; name: string } | null, error: Error): never {
  if (isRefused(error)) ctx.recordStep({ kind: "refused", app, summary: "", failure: computerStepFailure(error) });
  throw error;
}

/** The target app's accessibility tree, as window-relative text for the model. `cut` is the node cap or the text cap, not the window title. */
function renderTree(state: AppState, tree: Tree): { text: string; cut: boolean } {
  const [ox, oy, width, height] = tree.window.frame;
  const lines = [JSON.stringify({ source: "desktop", app: state.name, bundle_id: state.bundle_id,
    window: { title: tree.window.title, width, height }, menus: tree.menus, selectors: ["[n]", "name", "AXRole:name", "~substring"] })];
  let used = lines.join("\n").length;
  let cut = tree.truncated;
  for (const [offset, node] of tree.nodes.entries()) {
    if (isUnnamedContainer(node)) continue;
    const states = [node.disabled && "disabled", node.focused && "focused", node.selected && "selected", node.expanded && "expanded"].filter(Boolean);
    const value = secureField(node) ? (node.filled ? " [redacted]" : "") : node.value && node.value !== node.name ? ` value=${JSON.stringify(node.value)}` : "";
    const at = node.frame && node.frame[2] > 0 && node.frame[3] > 0
      ? ` @(${Math.round(node.frame[0] - ox + node.frame[2] / 2)},${Math.round(node.frame[1] - oy + node.frame[3] / 2)})` : "";
    const name = node.name ? ` ${JSON.stringify(node.name)}` : "";
    const role = node.subrole ? `${node.role}/${node.subrole}` : node.role;
    const line = `${"  ".repeat(Math.min(node.depth, 6))}[${offset + 1}] ${role}${name}${value}${states.length ? ` (${states.join(", ")})` : ""}${at}`;
    if (used + line.length > TREE_TEXT_BUDGET) { cut = true; break; }
    lines.push(line);
    used += line.length + 1;
  }
  if (cut) lines.push(JSON.stringify({ truncated: true }));
  return { text: lines.join("\n"), cut };
}

/** The running apps and their tier, when no app is targeted yet. */
function renderApps(apps: readonly { bundle_id: string; name: string }[], forbidden: readonly string[]): string {
  return JSON.stringify({ source: "desktop", selected: null, applications: apps.map(app => ({
    name: app.name, bundle_id: app.bundle_id, tier: tierOf(app, forbidden).tier,
  })) });
}

function translateDesktopError(ctx: DeskContext, error: unknown): Error {
  if (isRefused(error)) return error;
  if (isHelperFailure(error)) {
    switch (error.code) {
      case "person.present":
        ctx.pauseForPerson();
        // Some of the step's events may have landed already: Prologue settles it as needing reconciliation, never replays it.
        return refused("person-present", "Paused for user input", { key: "workbench.side-panel-computer.while-have-paused-taken-over-step-will-not" }, error.partial !== false);
      case "window.changed": return refused("outside-target", "Target window changed", { key: "workbench.computer.error.window-changed" }, error.partial === true);
      case "app.not_installed": return computerErrors.not_found("Requested application is not installed", { key: "workbench.computer.error.app-not-installed" });
      case "app.not_front": return refused("outside-target", "Target application is no longer in front", { key: "workbench.computer.error.app-not-front" }, error.partial === true);
      case "app.failed": return computerErrors.failed("System did not open the target application", { key: "workbench.computer.error.app-open-failed" });
      case "app.gone": return refused("outside-target", "Target application has exited", { key: "workbench.computer.error.app-gone" }, error.partial === true);
      case "display.none": return refused("outside-target", "Target window is not on an active display", { key: "workbench.computer.error.display-none" }, error.partial === true);
      case "window.offscreen": return refused("outside-target", "Target window is off-screen or minimized", { key: "workbench.computer.error.window-offscreen" }, error.partial === true);
      case "key.unknown": return computerErrors.invalid("Unsupported key name", { key: "workbench.computer.error.key-unknown" });
      case "input.text_failed": return refused("outside-target", "Failed to enter text into the focused field", { key: "workbench.computer.error.input-text-failed" }, error.partial === true);
      case "menu.none": return computerErrors.not_found("Application has no menu bar", { key: "workbench.computer.error.menu-none" });
      case "menu.missing": {
        const available = Array.isArray(error.detail?.available)
          ? error.detail.available.filter((item): item is string => typeof item === "string" && item.length > 0).slice(0, 40)
          : [];
        const diagnostic = available.length
          ? `Menu item not found; available: ${available.join(", ")}`
          : "Menu item not found";
        return computerErrors.not_found(
          diagnostic,
          { key: "workbench.computer.error.menu-missing" },
          available.length ? { available } : undefined,
        );
      }
      case "menu.disabled": return computerErrors.invalid("Menu item is currently disabled", { key: "workbench.computer.error.menu-disabled" });
      case "menu.failed": return refused("outside-target", "Could not activate the menu item", { key: "workbench.computer.error.menu-failed" }, error.partial === true);
      case "file.missing": return refused("outside-target", "File does not exist", { key: "workbench.computer.error.file-missing" }, error.partial === true);
      case "file.delivery_failed": return refused("outside-target", "Target application did not confirm receiving the file", { key: "workbench.computer.error.file-delivery-failed" }, error.partial === true);
      case "file.delivery_unavailable": return refused("outside-target", "File delivery unavailable", { key: "workbench.computer.error.file-delivery-unavailable" }, error.partial === true);
      case "landing.covered": return refused("outside-target", "Pointer target covered", { key: "workbench.computer.error.landing" }, error.partial);
      case "capture.password": return refused("capture-password", "Unmasked password field in capture", { key: "workbench.computer.error.capture-password" }, error.partial);
      case "field.password": return refused("outside-target", "Password field focused", { key: "workbench.computer.error.password" }, error.partial);
      case "field.none": return refused("outside-target", "No focused field", { key: "workbench.computer.error.field" }, error.partial);
      case "presence.unavailable": return refused("screen-locked", "User presence unavailable", { key: "workbench.computer.error.locked" }, error.partial);
      case "permission.input_monitoring": case "monitor.unavailable": case "helper.closed":
      case "permission.accessibility": case "permission.screen_recording": case "helper.crashed": case "computer.crashed": case "helper.timeout": case "computer.timeout":
      case "helper.unsupported": case "computer.unsupported": case "helper.missing": case "computer.missing": case "helper.start_failed": case "computer.start_failed": case "helper.restarting_too_often": case "computer.restarting_too_often":
        return refused("driver-unavailable", "Computer helper unavailable", { key: error.text_key ?? "common.error.unavailable", args: error.text_args }, error.partial);
      default: return error;
    }
  }
  return error instanceof Error ? error : new Error(String(error));
}

function assertNotForbidden(ctx: DeskContext, state: AppState, action?: string): void {
  const title = state.window?.title ?? "";
  const why = refuseDespiteWindowText({
    app: { bundle_id: state.bundle_id, name: state.name },
    pid: state.pid,
    selfPids: selfPidsOf(ctx),
    windowTitle: title,
    windowText: title,
    ...(action ? { action } : {}),
    userForbidden: ctx.settings.forbiddenIds(),
  });
  if (why) throw why;
}

async function readAppState(ctx: DeskContext, assertCurrent?: () => void): Promise<AppState> {
  requireSynchronous(assertCurrent?.());
  const target = ctx.target();
  if (!target) throw computerErrors.invalid("No application selected", { key: "workbench.computer.error.choose-app" });
  const state = await ctx.helper.call<AppState>("app.state", { pid: target.pid, self_pids: selfPidsOf(ctx) }, undefined, assertCurrent);
  requireSynchronous(assertCurrent?.());
  if (state.pid !== target.pid || state.bundle_id !== target.bundle_id) throw refused("outside-target", "Target application changed", { key: "workbench.computer.error.app-changed" });
  return state;
}

async function captureScreenshot(ctx: DeskContext, state: AppState, assertCurrent?: () => void): Promise<Buffer> {
  const expected_window = computerWindowTarget(state.target);
  const selfPids = selfPidsOf(ctx);
  const shot = await ctx.helper.call<{ png: string; included_pids?: number[]; password_fields?: number; masked?: number }>("observe.screenshot",
    { pid: state.pid, rect: expected_window.frame, scale: 1, expected_window, self_pids: selfPids }, undefined, assertCurrent)
    .catch(error => { requireSynchronous(assertCurrent?.()); throw windowChanged(error) ? error : translateDesktopError(ctx, error); });
  requireSynchronous(assertCurrent?.());
  const why = refuseCapture({ targetPid: state.pid, includedPids: shot.included_pids, passwordFields: shot.password_fields, coveredFields: shot.masked, selfPids });
  if (why) throw why;
  const png = Buffer.from(shot.png, "base64");
  ctx.emitFrame(png);
  return png;
}

async function waitForMouseSettled(ctx: DeskContext): Promise<void> {
  for (let waited = 0; ctx.pendingPersonMove(); waited += 100) {
    if (waited >= 2_000) { ctx.pauseForPerson(); throw refused("person-present", "Paused for user input", { key: "workbench.side-panel-computer.while-have-paused-taken-over-step-will-not" }); }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

async function probePointerTarget(
  ctx: DeskContext,
  x: number,
  y: number,
  state: AppState | null,
  requireUncovered = true,
): Promise<{ label: string; role?: string; fingerprint: string; truncated: boolean }> {
  const target = ctx.target();
  if (!target || !state?.window || !state.target) throw refused("outside-target", "Cannot verify pointer target", { key: "workbench.computer.error.landing" });
  const selfPids = selfPidsOf(ctx);
  const probe = await ctx.helper.call<LandingProbe & { element?: { name?: string; role?: string; fingerprint?: string; name_truncated?: boolean } }>(
    "probe.point", { point: [state.window.frame[0] + x, state.window.frame[1] + y], self_pids: selfPids });
  const why = refuseLanding(probe, target.pid, selfPids);
  if (why || probe.window?.id !== state.target.window_id) {
    if (requireUncovered || isSelfProcess(probe.window?.pid, selfPids) || isSelfProcess(probe.element?.pid, selfPids)) {
      throw why ?? refused("outside-target", "Target window changed", { key: "workbench.computer.error.window-changed" });
    }
    return { label: "", fingerprint: "", truncated: true };
  }
  const label = (probe.element?.name ?? "").replace(/\s+/gu, " ").trim();
  const role = (probe.element?.role ?? "").trim() || undefined;
  return { label, ...(role ? { role } : {}), fingerprint: probe.element?.fingerprint ?? "", truncated: probe.element?.name_truncated !== false };
}

async function readFocusedField(ctx: DeskContext): Promise<{ label: string; sensitive: boolean }> {
  const target = ctx.target();
  if (!target) throw refused("outside-target", "Missing input target", { key: "workbench.computer.error.choose-app" });
  const field = await ctx.helper.call<{ name: string; secure: boolean }>("focused.field", { pid: target.pid, self_pids: selfPidsOf(ctx) });
  if (typeof field.name !== "string" || typeof field.secure !== "boolean") throw refused("driver-unavailable", "Cannot verify focused field", { key: "workbench.computer.error.field" });
  return { label: field.name, sensitive: field.secure };
}

async function verifyLandingPoint(ctx: DeskContext, point: [number, number], windowId: number): Promise<void> {
  const selfPids = selfPidsOf(ctx);
  const probe = await ctx.helper.call<LandingProbe>("probe.point", { point, self_pids: selfPids });
  const why = refuseLanding(probe, ctx.target()?.pid ?? -1, selfPids);
  if (why || probe.window?.id !== windowId) throw why ?? refused("outside-target", "Target window changed", { key: "workbench.computer.error.window-changed" });
}

/** AI-driven desktop action risk assessment (C-08, Decision 88 / Ruling 28 D9). */
async function assessDesktopAction(
  ctx: DeskContext,
  action: HostSurfaceAction,
  state: AppState | null,
  context: HostSurfaceContext,
): Promise<{ irreversible: boolean; why: string; pointer?: HostSurfacePointerTarget }> {
  if (state) assertNotForbidden(ctx, state);
  const quick = preAssessDesktopAction(action);
  if (quick) return quick;

  let pointer: HostSurfacePointerTarget | undefined;
  let controlLabel: string | undefined;
  let controlRole: string | undefined;
  if (action.what === "pointer") {
    try {
      const point = action.node && state?.window
        ? pointerFromNode(action.node, await ctx.helper.call<Tree>("observe.tree", { pid: state.pid, max_nodes: 600, self_pids: selfPidsOf(ctx) }), state.window.frame)
        : action;
      const probed = await probePointerTarget(ctx, point.x, point.y, state);
      if (!probed.fingerprint) return { irreversible: true, why: readWorkbenchText("workbench.computer.risk.unrecognized-control") };
      pointer = { x: point.x, y: point.y, fingerprint: probed.fingerprint };
      if (!probed.label) return { irreversible: true, why: readWorkbenchText("workbench.computer.risk.unlabeled-control"), pointer };
      if (probed.truncated) return { irreversible: true, why: readWorkbenchText("workbench.computer.risk.truncated-control"), pointer };
      controlLabel = probed.label;
      controlRole = probed.role;
    } catch (error) {
      if (isDesktopRiskWithdrawalError(error)) throw error;
      return { irreversible: true, why: readWorkbenchText("workbench.computer.risk.unknown-reversibility") };
    }
  }

  const assessor = ctx.assessActionRisk;
  if (!assessor) {
    return { irreversible: true, why: readWorkbenchText("workbench.computer.risk.model-unavailable"), ...(pointer ? { pointer } : {}) };
  }

  let focusedFieldLabel: string | undefined;
  if (action.what === "text") {
    try {
      const field = await readFocusedField(ctx);
      if (field.sensitive) throw refused("outside-target", "Password field focused", { key: "workbench.computer.error.password" });
      focusedFieldLabel = field.label || undefined;
    } catch (error) {
      if (isDesktopRiskWithdrawalError(error)) throw error;
    }
  }

  const beforeDispatch = async () => {
    ctx.assertCurrent(context);
    await context.beforeEffect();
    ctx.assertCurrent(context);
  };
  const risk = await assessor({
    action,
    app: appRefOf(ctx),
    window_title: state?.window?.title ?? "",
    ...(controlLabel !== undefined ? { control_label: controlLabel } : {}),
    ...(controlRole !== undefined ? { control_role: controlRole } : {}),
    ...(focusedFieldLabel !== undefined ? { focused_field: focusedFieldLabel } : {}),
  }, { beforeDispatch });
  ctx.assertCurrent(context);
  if (risk.raw_reply) {
    ctx.recordStep({
      kind: "note",
      app: appRefOf(ctx),
      summary: readWorkbenchText("workbench.computer.risk.raw-reply-note", undefined, textArgs({ why: risk.why, reply: risk.raw_reply })),
      summary_text: { key: "workbench.computer.risk.raw-reply-note", args: { why: risk.why, reply: risk.raw_reply } },
    });
  }
  return { irreversible: risk.irreversible, why: risk.why, ...(pointer ? { pointer } : {}) };
}

function createDesktopSurfaceDriver(baseCtx: DeskContext): HostSurfaceDriver {
  const rounds = new Map<HostSurfaceContext, { state: DriverState; live: boolean }>();
  let closed = false;
  const retired = new WeakSet<HostSurfaceContext>();
  const roundFor = (context: HostSurfaceContext) => {
    requireSynchronous(context.assertCurrent());
    if (closed || retired.has(context)) throw refused("driver-unavailable", "Computer lease released", { key: "workbench.computer.error.release" });
    let round = rounds.get(context);
    if (!round) rounds.set(context, round = { state: { observedAt: null, progress: new StepProgress() }, live: true });
    return round;
  };
  const checked = async <T>(context: HostSurfaceContext, operation: (driver: ComputerDriver) => Promise<T>, assertOriginal?: () => void,
    afterCompleted?: () => T): Promise<T> => {
    const round = roundFor(context);
    // Before the target and the takeovers are noted for this call: giving the computer up changes both.
    baseCtx.makeRoom?.(context);
    const bound = scopedDeskContext(baseCtx, context, () => {
      if (closed || rounds.get(context) !== round || !round.live) throw refused("driver-unavailable", "Computer lease released", { key: "workbench.computer.error.release" });
      requireSynchronous(assertOriginal?.());
    });
    await context.beforeEffect(); bound.assertCurrent();
    try {
      const driver = new ComputerDriver(bound.ctx, round.state, bound.useWindow);
      const result = await operation(driver);
      bound.assertCurrent();
      return result;
    } catch (error) {
      if (afterCompleted && bound.acknowledged()) return afterCompleted();
      if (bound.dispatches() > 0) throw Object.assign(refused(isRefused(error) ? error.refusal : "driver-unavailable", "Desktop action outcome unknown", { key: "workbench.computer.error.check-result" }, true), { cause: error });
      throw error;
    }
  };
  const withOriginal = <T>(context: HostSurfaceContext, expected: HostSurfaceExpectedTarget,
    operation: (driver: ComputerDriver) => Promise<T>, afterCompleted?: () => T) => checked(context, async driver => {
    try { return await operation(driver); } catch (error) { throw translateDesktopError(driver.desk, error); }
  }, () => expected.assertCurrent(), afterCompleted);
  const checkedWindow = <T>(context: HostSurfaceContext, expected: HostSurfaceExpectedTarget,
    operation: (driver: ComputerDriver, state: AppState | null) => Promise<T>) => withOriginal(context, expected,
    async driver => operation(driver, await driver.requireOriginal(expected)));
  const release = async (context: HostSurfaceContext, ended?: HostSurfaceRoundEnd) => {
    retired.add(context);
    const round = rounds.get(context);
    if (round) { round.live = false; rounds.delete(context); }
    baseCtx.release(context, ended);
  };
  return {
    kind: "desktop", project_id: null,
    identity: context => checked(context, driver => driver.identity(context)),
    scope: context => checked(context, async driver => driver.desk.target()?.bundle_id ?? NO_APP_SCOPE),
    readiness: context => checked(context, driver => driver.desk.readiness(context)),
    observe: (kind, context, expected) => withOriginal(context, expected, driver => driver.observe(kind, context, expected)),
    perform: (action, context, expected) => withOriginal(context, expected, driver => driver.perform(action, context, expected), noViewReceipt),
    describeRound: (context, metadata) => { const round = roundFor(context); round.state.progress.reset(); baseCtx.describeRound(context, metadata); },
    noteRun: (context, runId) => baseCtx.noteRun(context, runId),
    release,
    close: async () => { closed = true; for (const context of rounds.keys()) await release(context, "stopped"); },
    focusedField: (context, expected) => checkedWindow(context, expected, (driver, state) => {
      if (state) assertNotForbidden(driver.desk, state);
      return readFocusedField(driver.desk);
    }),
    assess: (action, context, expected) => checkedWindow(context, expected, (driver, state) => assessDesktopAction(driver.desk, action, state, context)),
    currentApp: (context, expected) => checkedWindow(context, expected, async driver => appRefOf(driver.desk)),
    masked: bytes => baseCtx.masked(bytes),
  };
}

/** What the desk shares with its driver: the helper, the settings, the lease's target, and recording the live view. */
export interface DeskContext {
  readonly helper: Pick<HelperConnection, "call">;
  readonly settings: { forbiddenIds(): readonly string[] };
  noteCompleted?(): void;
  target(): Target | null;
  setTarget(target: Target | null): void;
  takeovers(): number;
  assertCurrent(context: HostSurfaceContext): void;
  /** A round that has the computer and is no longer allowed to use it gives it up to the one asking. */
  makeRoom?(context: HostSurfaceContext): void;
  assertReady(context: HostSurfaceContext): void;
  ready(context: HostSurfaceContext): Promise<void>;
  readiness(context: HostSurfaceContext): Promise<{ refusal: HostSurfaceRefusal; detail: string } | null>;
  mark(summary: string, point: { x: number; y: number } | null, summaryText?: ComputerStepSummaryText): void;
  activity(): ComputerActivity | null;
  activitySummaryText?(): ComputerStepSummaryText | null;
  noteRepeats?(count: number): void;
  recordStep(step: Parameters<ComputerRecords["step"]>[1], png?: Uint8Array): void;
  emitFrame(png: Buffer): void;
  rememberProduced(png: Buffer): void;
  masked(bytes: Uint8Array): boolean;
  pauseForPerson(): void;
  pendingPersonMove(): boolean;
  changed(): void;
  describeRound(context: HostSurfaceContext, metadata: { readonly run_id: string | null; readonly project_id: string | null; readonly goal: string }): void;
  noteRun(context: HostSurfaceContext, runId: string): void;
  release(context: HostSurfaceContext, ended?: HostSurfaceRoundEnd): void;
  now?(): number;
  selfPids?(): readonly number[];
  readonly assessActionRisk?: DesktopActionRiskAssessor;
}

/**
 * The read and write side of the desktop surface (specs/computer-use): observing one app's window and acting in it,
 * through the helper, with the landing point checked at the last moment and the four refusals.
 */
export class ComputerDriver {
  private surfaceDriver: HostSurfaceDriver | undefined;

  constructor(readonly desk: DeskContext,
    private readonly state: DriverState = { observedAt: null, progress: new StepProgress() },
    private readonly useWindow?: (expected: ComputerWindowTarget | null) => void) {}

  /** Every context has its own observations and progress. The shared adapter only selects that exact owner. */
  surface(): HostSurfaceDriver {
    return this.surfaceDriver ??= createDesktopSurfaceDriver(this.desk);
  }

  /** Which app, which window, where it is and what it is called, and how often the person took over: equal or stale. */
  async identity(context: HostSurfaceContext): Promise<string> {
    if (this.desk.target()) await this.desk.ready(context);
    const state = this.desk.target() ? await readAppState(this.desk).catch(error => {
      if (isHelperFailure(error) && error.code === "app.gone") return null;
      throw error;
    }) : null;
    if (!state?.target && this.desk.target()) {
      this.desk.setTarget(null);
      this.state.progress.reset(); this.desk.changed();
    }
    const window = state?.target ? computerWindowTarget(state.target) : null;
    return JSON.stringify([window, this.desk.takeovers()]);
  }

  async requireOriginal(expected: HostSurfaceExpectedTarget): Promise<AppState | null> {
    const original = expectedComputerWindow(expected, this.desk.takeovers());
    const target = this.desk.target();
    if (!original && !target) return null;
    if (!original || !target || original.pid !== target.pid || original.bundle_id !== target.bundle_id) {
      throw refused("outside-target", "Target application changed", { key: "workbench.computer.error.app-changed" });
    }
    const state = await readAppState(this.desk);
    const current = computerWindowTarget(state.target);
    if (JSON.stringify(original) !== JSON.stringify(current)) throw refused("outside-target", "Target window changed", { key: "workbench.computer.error.window-changed" });
    this.useWindow?.(original);
    return state;
  }

  /** A fresh picture of the target app, and its bytes for the record; undefined when there is nothing to show. */
  async freshFrame(assertCurrent?: () => void): Promise<Uint8Array | undefined> {
    requireSynchronous(assertCurrent?.());
    const target = this.desk.target();
    if (!target) return undefined;
    const state = await readAppState(this.desk, assertCurrent);
    requireSynchronous(assertCurrent?.());
    try { assertNotForbidden(this.desk, state); } catch (error) { rememberRefusal(this.desk, appRefOf(this.desk), translateDesktopError(this.desk, error)); }
    if (!state.window || !state.target) return undefined;
    return captureScreenshot(this.desk, state, assertCurrent).catch(error => {
      requireSynchronous(assertCurrent?.());
      return rememberRefusal(this.desk, appRefOf(this.desk), translateDesktopError(this.desk, error));
    });
  }

  async observe(kind: HostSurfaceObservationKind, context: HostSurfaceContext, expected: HostSurfaceExpectedTarget): Promise<Uint8Array> {
    await this.desk.ready(context);
    const state = await this.requireOriginal(expected);
    const target = this.desk.target();
    if (!target) {
      this.state.progress.reset();
      if (kind === "screenshot") throw computerErrors.invalid("No application selected", { key: "workbench.computer.error.choose-app" });
      const running = await this.desk.helper.call<{ apps: { bundle_id: string; name: string }[] }>("apps.running");
      return new TextEncoder().encode(renderApps(running.apps, this.desk.settings.forbiddenIds()));
    }
    if (!state) throw refused("outside-target", "Target window changed", { key: "workbench.computer.error.window-changed" });
    try { assertNotForbidden(this.desk, state); } catch (error) { rememberRefusal(this.desk, appRefOf(this.desk), translateDesktopError(this.desk, error)); }
    if (!state.window || !state.target) throw computerErrors.invalid("Application has no open window", { key: "workbench.computer.error.no-window", args: { app: target.name } });
    this.desk.mark(
      readWorkbenchText("workbench.computer.step.viewing", undefined, textArgs({ app: target.name })),
      null,
      { key: "workbench.computer.step.viewing", args: { app: target.name } },
    );
    if (kind === "screenshot") {
      const png = await captureScreenshot(this.desk, state).catch(error => rememberRefusal(this.desk, appRefOf(this.desk), translateDesktopError(this.desk, error)));
      this.desk.rememberProduced(png);
      this.desk.recordStep({
        kind: "look",
        app: appRefOf(this.desk),
        summary: readWorkbenchText("workbench.computer.step.screenshot", undefined, textArgs({ app: target.name })),
        summary_text: { key: "workbench.computer.step.screenshot", args: { app: target.name } },
      }, png);
      return png;
    }
    if (kind === "window-metadata") {
      const [x, y] = state.window.frame;
      return new TextEncoder().encode(JSON.stringify({ app: { bundle_id: state.bundle_id, name: state.name }, window: { title: state.window.title,
        width: state.window.frame[2], height: state.window.frame[3] }, windows: (state.windows ?? []).map(one => ({ title: one.title, focused: one.focused,
          minimized: one.minimized, at: [Number(one.frame[0]) - x, Number(one.frame[1]) - y], size: [one.frame[2], one.frame[3]] })) }));
    }
    if (kind === "dom") throw computerErrors.invalid("DOM observation is unsupported for desktop apps", { key: "common.error.invalid" });
    const tree = await this.desk.helper.call<Tree>("observe.tree", { pid: target.pid, max_nodes: 600, self_pids: selfPidsOf(this.desk) });
    const rendered = renderTree(state, tree);
    const base = rendered.text;
    const sparse = !tree.nodes.some(secureField) && (tree.truncated || rendered.cut || tree.nodes.filter(nodeIsClickable).length < 3);
    const text = base + await windowMenuHint(this.desk.helper, target.pid, tree.menus, (state.windows ?? []).map(one => one.title))
      + await ocrText(this.desk.helper, target.pid, state.window.frame, sparse);
    const png = await captureScreenshot(this.desk, state).catch(error => {
      if (isRefused(error) || windowChanged(error)) return rememberRefusal(this.desk, appRefOf(this.desk), translateDesktopError(this.desk, error));
      return undefined;
    });
    this.desk.assertCurrent(context);
    this.state.observedAt = this.desk.now?.() ?? Date.now();
    const lastStep = this.state.progress.seen(base);
    this.desk.noteRepeats?.(this.state.progress.unchangedRepeats);
    this.desk.recordStep({
      kind: "look",
      app: appRefOf(this.desk),
      summary: readWorkbenchText("workbench.computer.step.window", undefined, textArgs({ app: target.name, title: state.window.title || readWorkbenchText("workbench.computer.step.untitled-window") })),
      summary_text: state.window.title
        ? { key: "workbench.computer.step.window", args: { app: target.name, title: state.window.title } }
        : { key: "workbench.computer.step.window", args: { app: target.name }, key_args: { title: "workbench.computer.step.untitled-window" } },
    }, png);
    return new TextEncoder().encode(text + lastStep);
  }

  async perform(action: HostSurfaceAction, context: HostSurfaceContext, expected: HostSurfaceExpectedTarget): Promise<HostSurfaceActReceipt> {
    await this.desk.ready(context);
    const state = await this.requireOriginal(expected);
    if (action.what === "app") return this.receipt(await this.switchApp(action.app), action);
    if (action.what === "navigate") throw computerErrors.invalid("Desktop navigation is unsupported", { key: "workbench.computer.error.use-browser" });
    const target = this.desk.target();
    if (!target || !state) throw computerErrors.invalid("No application selected", { key: "workbench.computer.error.choose-app" });
    try { assertNotForbidden(this.desk, state, action.what); } catch (error) {
      const translated = translateDesktopError(this.desk, error);
      this.desk.recordStep({ kind: "refused", app: appRefOf(this.desk), summary: "", failure: computerStepFailure(translated) });
      throw translated;
    }
    if (!state.window || !state.target) throw computerErrors.invalid("Application has no open window", { key: "workbench.computer.error.no-window", args: { app: target.name } });
    const originalWindow = computerWindowTarget(state.target);
    const [ox, oy] = state.window.frame;
    const at = (x: number, y: number): [number, number] => [ox + x, oy + y];
    const aimed = action.what === "pointer" && action.node
      ? { ...action, ...pointerFromNode(action.node, await this.desk.helper.call<Tree>("observe.tree", { pid: target.pid, max_nodes: 600, self_pids: selfPidsOf(this.desk) }), state.window.frame) }
      : action;
    const step = this.state.progress.before(aimed);
    try {
      await injectDesktopAction(aimed, target, at, target.pid, {
        helper: this.desk.helper, ctx: this.desk, assertCurrent: () => this.desk.assertReady(context), settled: () => waitForMouseSettled(this.desk),
        landsOnTarget: point => verifyLandingPoint(this.desk, point, originalWindow.window_id),
        pointerTarget: (x, y) => probePointerTarget(this.desk, x, y, state, expected.assessed_pointer !== undefined),
        focusedField: () => readFocusedField(this.desk), selfPids: selfPidsOf(this.desk),
        ...(originalWindow.document_hash ? { documentHash: originalWindow.document_hash } : {}),
        ...(expected.assessed_pointer ? { assessedPointer: expected.assessed_pointer } : {}),
      });
    } catch (error) {
      const translated = translateDesktopError(this.desk, error);
      if (isHelperFailure(error) && error.code === "window.changed" && error.partial === false) throw translated;
      const activitySummaryText = this.desk.activitySummaryText?.() ?? undefined;
      this.desk.recordStep({ kind: isRefused(translated) ? "refused" : "failed", app: appRefOf(this.desk),
        summary: this.desk.activity()?.summary ?? "",
        ...(activitySummaryText ? { summary_text: activitySummaryText } : {}),
        failure: computerStepFailure(translated),
        ...(this.desk.activity()?.point ? { point: this.desk.activity()!.point! } : {}) });
      throw translated;
    }
    const next = await readAppState(this.desk).catch(() => null);
    const sameWindow = next?.target && sameComputerWindow(originalWindow, computerWindowTarget(next.target)) ? next : null;
    return this.receipt(sameWindow, aimed, step);
  }

  private async receipt(state: AppState | null, action: HostSurfaceAction, step?: ReturnType<StepProgress["before"]>): Promise<HostSurfaceActReceipt> {
    const target = this.desk.target(), activity = this.desk.activity(), activitySummaryText = this.desk.activitySummaryText?.() ?? undefined;
    const record = (png?: Uint8Array) => this.desk.recordStep({ kind: "act", app: appRefOf(this.desk), summary: activity?.summary ?? action.what,
      ...(activitySummaryText ? { summary_text: activitySummaryText } : {}),
      ...(activity?.point ? { point: activity.point } : {}) }, png);
    const noView = () => { this.state.progress.reset(); record(); return noViewReceipt(); };
    if (!target || !state?.window || !state.target) return noView();
    try { assertNotForbidden(this.desk, state); } catch (error) { if (step) return noView(); rememberRefusal(this.desk, appRefOf(this.desk), translateDesktopError(this.desk, error)); }
    this.useWindow?.(computerWindowTarget(state.target));
    const tree = await this.desk.helper.call<Tree>("observe.tree", { pid: target.pid, max_nodes: 600, self_pids: selfPidsOf(this.desk) }).catch(() => null);
    if (!tree) return noView();
    let png: Uint8Array | undefined;
    try { png = await captureScreenshot(this.desk, state); } catch (error) {
      if (step && (isRefused(error) || windowChanged(error))) return noView(); rememberRefusal(this.desk, appRefOf(this.desk), translateDesktopError(this.desk, error));
    }
    record(png);
    const rendered = renderTree(state, tree);
    const note = step ? this.state.progress.after({ action, signature: step.signature, beforeHash: step.beforeHash, afterHash: sha256Hex(rendered.text) }) : (this.state.progress.seen(rendered.text), "");
    this.desk.noteRepeats?.(this.state.progress.unchangedRepeats);
    const reason = modelImageReason(tree.nodes, rendered.cut);
    const modelImage = step ? await modelPicture(this.desk, state, action, png, reason !== null) : png;
    return { tree: rendered.text + note, ...(reason && modelImage ? { model_image: modelImage, image_reason: reason } : {}) };
  }

  private async switchApp(bundleId: string): Promise<AppState> {
    const installed = await this.desk.helper.call<{ apps: { bundle_id: string; name: string }[] }>("apps.installed");
    const running = await this.desk.helper.call<{ apps: { bundle_id: string; name: string }[] }>("apps.running");
    const known = running.apps.find(app => app.bundle_id === bundleId) ?? installed.apps.find(app => app.bundle_id === bundleId);
    if (!known) throw computerErrors.not_found("Requested application not found", { key: "workbench.computer.error.app-missing" });
    const verdict = tierOf(known, this.desk.settings.forbiddenIds());
    const blocked = refuseSelfApproval(known, "", this.desk.settings.forbiddenIds());
    if (blocked) rememberRefusal(this.desk, { bundle_id: known.bundle_id, name: known.name }, blocked);
    await waitForMouseSettled(this.desk);
    this.desk.mark(
      readWorkbenchText("workbench.computer.step.switching-app", undefined, textArgs({ app: known.name })),
      null,
      { key: "workbench.computer.step.switching-app", args: { app: known.name } },
    );
    let state: AppState;
    try { state = await this.desk.helper.call<AppState>("app.open", { bundle_id: bundleId, self_pids: selfPidsOf(this.desk) }, 30_000); }
    catch (error) { throw translateDesktopError(this.desk, error); }
    if (state.bundle_id !== bundleId) throw refused("outside-target", "Target application changed", { key: "workbench.computer.error.app-changed" });
    if (isSelfProcess(state.pid, selfPidsOf(this.desk))) {
      rememberRefusal(this.desk, { bundle_id: known.bundle_id, name: known.name }, refused("outside-target", "Self approval blocked", { key: "workbench.computer.error.self" }));
    }
    this.desk.setTarget(state.window && state.target ? { bundle_id: bundleId, name: state.name || known.name, pid: state.pid, verdict } : null);
    this.desk.changed();
    this.state.progress.reset();
    return state;
  }

  static settleMs = SETTLE_MS;
}
