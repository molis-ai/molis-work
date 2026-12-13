import { createHash } from "node:crypto";
import type { HostSurfaceAction, HostSurfaceActReceipt, HostSurfaceContext, HostSurfaceDriver, HostSurfaceExpectedTarget, HostSurfaceObservationKind, HostSurfacePointerTarget, HostSurfaceRefusal, HostSurfaceRoundEnd } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { scopedDeskContext } from "./computer-round.js";
import { computerWindowTarget, expectedComputerWindow, NO_APP_SCOPE, sameComputerWindow, type ComputerWindowTarget } from "./computer-target.js";
import type { ComputerActivity } from "@molis-ai/molis-work-contracts/services/computer";
import { defaultSelfPids, isSelfProcess, tierOf, type AppTierVerdict } from "./app-tiers.js";
import { isUnnamedContainer, modelImageReason, nodeIsClickable, pointerFromNode, roleName } from "./computer-act.js";
import { isDesktopRiskWithdrawalError, preAssessDesktopAction, type DesktopActionRiskAssessor } from "./computer-action-risk.js";
import { isHelperFailure, isRefused, refused } from "./computer-errors.js";
import { injectDesktopAction } from "./computer-inject.js";
import { refuseCapture, refuseDespiteWindowText, refuseLanding, refuseSelfApproval, type LandingProbe } from "./computer-policy.js";
import { StepProgress, treeHash } from "./computer-progress.js";
import { ocrText } from "./computer-ocr.js";
import { windowMenuHint } from "./computer-windows.js";
import { modelPicture } from "./computer-zoom.js";
import type { ComputerRecords } from "./computer-records.js";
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
const windowChanged = (error: unknown) => isHelperFailure(error) && error.code === "window.changed";
const noViewReceipt = () => ({ tree: "操作已完成，请重新观察窗口。" });

/** A refusal is written on the round's record before it leaves the driver, so the words survive Prologue's refusal code. */
function rememberRefusal(ctx: DeskContext, app: { bundle_id: string; name: string } | null, error: Error): never {
  if (isRefused(error)) ctx.recordStep({ kind: "refused", app, summary: error.message });
  throw error;
}

/** The target app's accessibility tree, as window-relative text for the model. `cut` is the node cap or the text cap, not the window title. */
function renderTree(state: AppState, tree: Tree): { text: string; cut: boolean } {
  const [ox, oy, width, height] = tree.window.frame;
  const lines: string[] = [
    `应用：${state.name}（${state.bundle_id}）`,
    `窗口：「${tree.window.title || "无标题"}」，${width}×${height}。坐标以这个窗口的左上角为原点，单位是点；点击、滚动、拖动、悬停都用这里的坐标。`,
    ...(tree.menus.length ? [`菜单栏：${tree.menus.join("、")}（用 surface-act 的 menu 动作按菜单路径选，例如 ["${tree.menus[1] ?? tree.menus[0]}", "…"]）`] : []),
    "",
    "窗口里的元素（@ 后是点击用的中心坐标；pointer 的 node 可以填 [n]，也可以写「名称」「角色:名称」，或「~名称里的一段字」）：",
  ];
  let used = lines.join("\n").length;
  let cut = tree.truncated;
  for (const [offset, node] of tree.nodes.entries()) {
    if (isUnnamedContainer(node)) continue;
    const role = roleName(node);
    const states = [node.disabled ? "不可用" : "", node.focused ? "有焦点" : "", node.selected ? "已选中" : "", node.expanded ? "已展开" : ""].filter(Boolean);
    const value = node.secure ? (node.filled ? "（已填写，已隐藏）" : "") : node.value && node.value !== node.name ? ` 值=${node.value.replace(/\s+/gu, " ").slice(0, 300)}` : "";
    const at = node.frame && node.frame[2] > 0 && node.frame[3] > 0
      ? ` @(${Math.round(node.frame[0] - ox + node.frame[2] / 2)},${Math.round(node.frame[1] - oy + node.frame[3] / 2)})` : "";
    const name = node.name ? `「${node.name.replace(/\s+/gu, " ")}」` : node.role === "AXStaticText" ? "" : "「无名称」";
    const line = `${"  ".repeat(Math.min(node.depth, 6))}[${offset + 1}] ${role}${name}${value}${states.length ? ` （${states.join("、")}）` : ""}${at}`;
    if (used + line.length > TREE_TEXT_BUDGET) { lines.push("（元素较多，后面的没有列出；可以滚动后再观察，或者看截图）"); cut = true; break; }
    lines.push(line);
    used += line.length + 1;
  }
  if (tree.truncated) lines.push("（元素较多，只列出前 600 个）");
  if (tree.nodes.some(node => node.secure)) lines.push("", "密码类输入框的内容不显示，助理也不替用户输入；需要登录时请用户自己完成。");
  return { text: lines.join("\n"), cut };
}

/** The running apps and their tier, when no app is targeted yet. */
function renderApps(apps: readonly { bundle_id: string; name: string }[], forbidden: readonly string[]): string {
  const lines = apps.map(app => {
    const verdict = tierOf(app, forbidden);
    const tier = verdict.tier === "forbidden" ? "禁区，不能查看或操作" : "可以操作，每一步先问用户";
    return `- ${app.name}（${app.bundle_id}）：${tier}`;
  });
  return ["还没有选定要操作的应用。正在运行的应用：", ...lines, "",
    "要操作某个应用：用 surface-act 的 app 动作（app 填上面括号里的标识，也可以填没在运行、但装在这台电脑上的应用标识），用户确认后会打开或切到它；再用 surface-observe 看它的窗口。"].join("\n");
}

/** What the desk shares with its driver: the helper, the settings, the lease's target, and recording the live view. */
export interface DeskContext {
  readonly helper: Pick<HelperConnection, "call">;
  readonly settings: { forbiddenIds(): readonly string[] };
  /** This call obtained a definite native acknowledgment or finished a synchronous copy. */
  noteCompleted?(): void;
  target(): Target | null;
  setTarget(target: Target | null): void;
  takeovers(): number;
  /** Takes the computer for this session's round (starts its record) after readiness passes; refuses otherwise. */
  assertCurrent(context: HostSurfaceContext): void;
  assertReady(context: HostSurfaceContext): void;
  ready(context: HostSurfaceContext): Promise<void>;
  readiness(context: HostSurfaceContext): Promise<{ refusal: HostSurfaceRefusal; detail: string } | null>;
  mark(summary: string, point: { x: number; y: number } | null): void;
  activity(): ComputerActivity | null;
  noteRepeats?(count: number): void;
  recordStep(step: Parameters<ComputerRecords["step"]>[1], png?: Uint8Array): void;
  emitFrame(png: Buffer): void;
  rememberProduced(png: Buffer): void;
  masked(bytes: Uint8Array): boolean;
  /** The person's input landed mid-step: the desk pauses and the driver refuses. */
  pauseForPerson(): void;
  /** Whether the person moved the mouse within the settle window, so the next action waits. */
  pendingPersonMove(): boolean;
  changed(): void;
  /** Names the round before the first look, so the record stores its project, run and goal. */
  describeRound(context: HostSurfaceContext, metadata: { readonly run_id: string | null; readonly project_id: string | null; readonly goal: string }): void;
  /** Folds in the run id once the round's run exists. The id here may differ from the session that holds the lease. */
  noteRun(context: HostSurfaceContext, runId: string): void;
  /** Ends the round that `describeRound` named: finishes its record and frees the computer. */
  release(context: HostSurfaceContext, ended?: HostSurfaceRoundEnd): void;
  /** Clock for an observation's age. Tests pass one; a real desk uses the wall clock. */
  now?(): number;
  /** Real OS PIDs belonging to Molis Work itself (C-07); defaults to `defaultSelfPids()`. */
  selfPids?(): readonly number[];
  /** AI risk assessor for desktop actions (C-08, Decision 88 D9); absent fails closed to approval. */
  readonly assessActionRisk?: DesktopActionRiskAssessor;
}

/**
 * The read and write side of the desktop surface (specs/computer-use): observing one app's window and acting in it,
 * through the helper, with the landing point checked at the last moment and the four refusals. State the desk owns —
 * the lease, the target, the mode — reaches it through its `DeskContext`.
 */
export class ComputerDriver {
  /** When the last accessibility tree was read. A coordinate click after it expires is refused; a node id is read again. */
  private get observedAt(): number | null { return this.state.observedAt; }
  private set observedAt(value: number | null) { this.state.observedAt = value; }
  /** What the model last saw and what the last step left: a step that changes nothing is told so. */
  private get progress(): StepProgress { return this.state.progress; }

  constructor(private readonly ctx: DeskContext,
    private readonly state = { observedAt: null as number | null, progress: new StepProgress() },
    private readonly useWindow?: (expected: ComputerWindowTarget | null) => void) {}

  private now(): number { return this.ctx.now?.() ?? Date.now(); }
  private selfPids(): readonly number[] { return this.ctx.selfPids?.() ?? defaultSelfPids(); }

  private surfaceDriver: HostSurfaceDriver | undefined;

  /** Every context has its own observations and progress. The shared adapter only selects that exact owner. */
  surface(): HostSurfaceDriver {
    if (this.surfaceDriver) return this.surfaceDriver;
    const rounds = new Map<HostSurfaceContext, { state: ComputerDriver["state"]; live: boolean }>();
    let closed = false;
    const retired = new WeakSet<HostSurfaceContext>();
    const roundFor = (context: HostSurfaceContext) => {
      requireSynchronous(context.assertCurrent());
      if (closed || retired.has(context)) throw refused("driver-unavailable", "原轮次的电脑已释放");
      let round = rounds.get(context);
      if (!round) rounds.set(context, round = { state: { observedAt: null, progress: new StepProgress() }, live: true });
      return round;
    };
    const checked = async <T>(context: HostSurfaceContext, operation: (driver: ComputerDriver) => Promise<T>, assertOriginal?: () => void,
      afterCompleted?: () => T): Promise<T> => {
      const round = roundFor(context);
      // Dispatch evidence belongs to this call, not to another concurrent read or effect in the same round.
      const bound = scopedDeskContext(this.ctx, context, () => {
        if (closed || rounds.get(context) !== round || !round.live) throw refused("driver-unavailable", "原轮次的电脑已释放");
        requireSynchronous(assertOriginal?.());
      });
      await context.beforeEffect(); bound.assertCurrent();
      try {
        const driver = new ComputerDriver(bound.ctx, round.state, bound.useWindow);
        const result = await operation(driver);
        bound.assertCurrent();
        return result;
      }
      catch (error) {
        if (afterCompleted && bound.acknowledged()) return afterCompleted();
        if (bound.dispatches() > 0) throw Object.assign(refused(isRefused(error) ? error.refusal : "driver-unavailable", "无法确认原桌面操作是否完整完成，请核对原应用。", true), { cause: error });
        throw error;
      }
    };
    const withOriginal = <T>(context: HostSurfaceContext, expected: HostSurfaceExpectedTarget,
      operation: (driver: ComputerDriver) => Promise<T>, afterCompleted?: () => T) => checked(context, async driver => {
      try { return await operation(driver); } catch (error) { throw driver.translate(error); }
    }, () => expected.assertCurrent(), afterCompleted);
    const checkedWindow = <T>(context: HostSurfaceContext, expected: HostSurfaceExpectedTarget,
      operation: (driver: ComputerDriver, state: AppState | null) => Promise<T>) => withOriginal(context, expected,
      async driver => operation(driver, await driver.requireOriginal(expected)));
    const release = async (context: HostSurfaceContext, ended?: HostSurfaceRoundEnd) => {
      retired.add(context);
      const round = rounds.get(context); if (!round) return;
      round.live = false;
      this.ctx.release(context, ended); rounds.delete(context);
    };
    return this.surfaceDriver = {
      kind: "desktop", project_id: null,
      identity: context => checked(context, driver => driver.identity(context)),
      scope: context => checked(context, async driver => driver.ctx.target()?.bundle_id ?? NO_APP_SCOPE),
      readiness: context => checked(context, driver => driver.ctx.readiness(context)),
      observe: (kind, context, expected) => withOriginal(context, expected, driver => driver.observe(kind, context, expected)),
      perform: (action, context, expected) => withOriginal(context, expected, driver => driver.perform(action, context, expected), noViewReceipt),
      describeRound: (context, metadata) => { const round = roundFor(context); round.state.progress.reset(); this.ctx.describeRound(context, metadata); },
      noteRun: (context, runId) => { roundFor(context); this.ctx.noteRun(context, runId); },
      release,
      close: async () => { closed = true; for (const context of rounds.keys()) await release(context, "stopped"); },
      focusedField: (context, expected) => checkedWindow(context, expected, (driver, state) => {
        if (state) driver.forbidCheck(state);
        return driver.focusedField();
      }),
      assess: (action, context, expected) => checkedWindow(context, expected, (driver, state) => driver.assess(action, state, context)),
      currentApp: (context, expected) => checkedWindow(context, expected, async driver => driver.appRef()),
      masked: bytes => this.ctx.masked(bytes),
    };
  }

  private appRef(): { bundle_id: string; name: string } | null {
    const target = this.ctx.target();
    return target ? { bundle_id: target.bundle_id, name: target.name } : null;
  }

  private async appState(assertCurrent?: () => void): Promise<AppState> {
    requireSynchronous(assertCurrent?.());
    const target = this.ctx.target();
    if (!target) throw new Error("还没有选定要操作的应用");
    const state = await this.ctx.helper.call<AppState>("app.state", { pid: target.pid, self_pids: this.selfPids() }, undefined, assertCurrent);
    requireSynchronous(assertCurrent?.());
    if (state.pid !== target.pid || state.bundle_id !== target.bundle_id) throw refused("outside-target", "原应用进程已变化，请重新选择应用后观察");
    return state;
  }

  /** Which app, which window, where it is and what it is called, and how often the person took over: equal or stale. */
  private async identity(context: HostSurfaceContext): Promise<string> {
    if (this.ctx.target()) await this.ctx.ready(context);
    const state = this.ctx.target() ? await this.appState().catch(error => {
      if (isHelperFailure(error) && error.code === "app.gone") return null;
      throw error;
    }) : null;
    if (!state?.target && this.ctx.target()) {
      this.ctx.setTarget(null);
      this.progress.reset(); this.ctx.changed();
    }
    const window = state?.target ? computerWindowTarget(state.target) : null;
    return JSON.stringify([window, this.ctx.takeovers()]);
  }

  private async requireOriginal(expected: HostSurfaceExpectedTarget): Promise<AppState | null> {
    const original = expectedComputerWindow(expected, this.ctx.takeovers());
    const target = this.ctx.target();
    if (!original && !target) return null;
    if (!original || !target || original.pid !== target.pid || original.bundle_id !== target.bundle_id) {
      throw refused("outside-target", "原应用已变化，请重新观察");
    }
    const state = await this.appState();
    const current = computerWindowTarget(state.target);
    if (JSON.stringify(original) !== JSON.stringify(current)) throw refused("outside-target", "原应用窗口或焦点已变化，请重新观察");
    this.useWindow?.(original);
    return state;
  }

  private forbidCheck(state: AppState, action?: string): void {
    const title = state.window?.title ?? "";
    const why = refuseDespiteWindowText({
      app: { bundle_id: state.bundle_id, name: state.name },
      pid: state.pid,
      selfPids: this.selfPids(),
      windowTitle: title,
      windowText: title,
      ...(action ? { action } : {}),
      userForbidden: this.ctx.settings.forbiddenIds(),
    });
    if (why) throw refused("outside-target", why);
  }

  private async screenshot(state: AppState, assertCurrent?: () => void): Promise<Buffer> {
    const expected_window = computerWindowTarget(state.target);
    const shot = await this.ctx.helper.call<{ png: string; included_pids?: number[]; password_fields?: number; masked?: number }>("observe.screenshot",
      { pid: state.pid, rect: expected_window.frame, scale: 1, expected_window, self_pids: this.selfPids() }, undefined, assertCurrent)
      .catch(error => { requireSynchronous(assertCurrent?.()); throw windowChanged(error) ? error : this.translate(error); });
    requireSynchronous(assertCurrent?.());
    const why = refuseCapture({ targetPid: state.pid, includedPids: shot.included_pids, passwordFields: shot.password_fields, coveredFields: shot.masked, selfPids: this.selfPids() });
    if (why) throw refused("outside-target", why);
    const png = Buffer.from(shot.png, "base64");
    this.ctx.emitFrame(png);
    return png;
  }

  /** A fresh picture of the target app, and its bytes for the record; undefined when there is nothing to show. */
  async freshFrame(assertCurrent?: () => void): Promise<Uint8Array | undefined> {
    requireSynchronous(assertCurrent?.());
    const target = this.ctx.target();
    if (!target) return undefined;
    const state = await this.appState(assertCurrent);
    requireSynchronous(assertCurrent?.());
    try { this.forbidCheck(state); } catch (error) { rememberRefusal(this.ctx, this.appRef(), this.translate(error)); }
    if (!state.window || !state.target) return undefined;
    return this.screenshot(state, assertCurrent).catch(error => {
      requireSynchronous(assertCurrent?.());
      return rememberRefusal(this.ctx, this.appRef(), this.translate(error));
    });
  }

  private async observe(kind: HostSurfaceObservationKind, context: HostSurfaceContext, expected: HostSurfaceExpectedTarget): Promise<Uint8Array> {
    await this.ctx.ready(context);
    const state = await this.requireOriginal(expected);
    const target = this.ctx.target();
    if (!target) {
      this.progress.reset();
      if (kind === "screenshot") throw new Error("还没有选定应用：先用 surface-act 的 app 动作打开或切到一个应用");
      const running = await this.ctx.helper.call<{ apps: { bundle_id: string; name: string }[] }>("apps.running");
      return new TextEncoder().encode(renderApps(running.apps, this.ctx.settings.forbiddenIds()));
    }
    if (!state) throw refused("outside-target", "原应用窗口已变化");
    try { this.forbidCheck(state); } catch (error) { rememberRefusal(this.ctx, this.appRef(), this.translate(error)); }
    if (!state.window || !state.target) throw new Error(`「${target.name}」现在没有打开的窗口`);
    this.ctx.mark(`正在查看「${target.name}」`, null);
    if (kind === "screenshot") {
      const png = await this.screenshot(state).catch(error => rememberRefusal(this.ctx, this.appRef(), this.translate(error)));
      this.ctx.rememberProduced(png);
      this.ctx.recordStep({ kind: "look", app: this.appRef(), summary: `查看「${target.name}」的窗口截图` }, png);
      return png;
    }
    if (kind === "window-metadata") {
      const [x, y] = state.window.frame;
      return new TextEncoder().encode(JSON.stringify({ app: { bundle_id: state.bundle_id, name: state.name }, window: { title: state.window.title,
        width: state.window.frame[2], height: state.window.frame[3] }, windows: (state.windows ?? []).map(one => ({ title: one.title, focused: one.focused,
          minimized: one.minimized, at: [Number(one.frame[0]) - x, Number(one.frame[1]) - y], size: [one.frame[2], one.frame[3]] })) }));
    }
    if (kind === "dom") throw new Error("桌面应用没有 DOM：请用 accessibility-tree 观察");
    const tree = await this.ctx.helper.call<Tree>("observe.tree", { pid: target.pid, max_nodes: 600, self_pids: this.selfPids() });
    const rendered = renderTree(state, tree);
    const base = rendered.text;
    const sparse = !tree.nodes.some(node => node.secure)
      && (tree.truncated || rendered.cut || tree.nodes.filter(nodeIsClickable).length < 3);
    const text = base + await windowMenuHint(this.ctx.helper, target.pid, tree.menus, (state.windows ?? []).map(one => one.title))
      + await ocrText(this.ctx.helper, target.pid, state.window.frame, sparse);
    // The words go to the model; the person's record and the tab get the picture of the same moment.
    const png = await this.screenshot(state).catch(error => {
      if (isRefused(error) || windowChanged(error)) return rememberRefusal(this.ctx, this.appRef(), this.translate(error));
      return undefined;
    });
    this.ctx.assertCurrent(context);
    this.observedAt = this.now();
    // A step's receipt reaches the model only as a picture, so what the last step left is said on this look.
    const lastStep = this.progress.seen(base);
    this.ctx.noteRepeats?.(this.progress.unchangedRepeats);
    this.ctx.recordStep({ kind: "look", app: this.appRef(), summary: `查看「${target.name}」的窗口（${state.window.title || "无标题"}）` }, png);
    return new TextEncoder().encode(text + lastStep);
  }

  /** Waits for the person's mouse to settle before the Assistant moves it; refuses when it does not. */
  private async settled(): Promise<void> {
    for (let waited = 0; this.ctx.pendingPersonMove(); waited += 100) {
      if (waited >= 2_000) { this.ctx.pauseForPerson(); throw refused("person-present", "用户正在用鼠标，助理暂停；等用户交还后先重新观察。"); }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }

  private async perform(action: HostSurfaceAction, context: HostSurfaceContext, expected: HostSurfaceExpectedTarget): Promise<HostSurfaceActReceipt> {
    await this.ctx.ready(context);
    const state = await this.requireOriginal(expected);
    if (action.what === "app") {
      return this.receipt(await this.switchApp(action.app), action);
    }
    if (action.what === "navigate") throw new Error("桌面应用没有网址可打开；网页上的事用侧栏浏览器");
    const target = this.ctx.target();
    if (!target || !state) throw new Error("还没有选定应用：先用 app 动作打开或切到一个应用");
    try { this.forbidCheck(state, action.what); } catch (error) { const translated = this.translate(error); this.ctx.recordStep({ kind: "refused", app: this.appRef(), summary: translated.message }); throw translated; }
    if (!state.window || !state.target) throw new Error(`「${target.name}」现在没有打开的窗口`);
    const originalWindow = computerWindowTarget(state.target);
    const [ox, oy] = state.window.frame;
    const at = (x: number, y: number): [number, number] => [ox + x, oy + y];
    const aimed = await this.aim(action, target.pid, state.window.frame);
    const step = this.progress.before(aimed);
    try {
      await injectDesktopAction(aimed, target, at, target.pid, {
        helper: this.ctx.helper, ctx: this.ctx, assertCurrent: () => this.ctx.assertReady(context), settled: () => this.settled(), landsOnTarget: point => this.landsOnTarget(point, originalWindow.window_id),
        pointerTarget: (x, y) => this.pointerTarget(x, y, state, expected.assessed_pointer !== undefined), focusedField: () => this.focusedField(),
        selfPids: this.selfPids(),
        ...(originalWindow.document_hash ? { documentHash: originalWindow.document_hash } : {}),
        ...(expected.assessed_pointer ? { assessedPointer: expected.assessed_pointer } : {}),
      });
    } catch (error) {
      const translated = this.translate(error);
      if (isHelperFailure(error) && error.code === "window.changed" && error.partial === false) throw translated;
      this.ctx.recordStep({ kind: isRefused(translated) ? "refused" : "failed", app: this.appRef(),
        summary: `${this.ctx.activity()?.summary ?? action.what}：${translated.message}`,
        ...(this.ctx.activity()?.point ? { point: this.ctx.activity()!.point! } : {}) });
      throw translated;
    }
    // From here, only the follow-up view can fail. The helper already confirmed the input.
    const next = await this.appState().catch(() => null);
    const sameWindow = next?.target && sameComputerWindow(originalWindow, computerWindowTarget(next.target)) ? next : null;
    return this.receipt(sameWindow, aimed, step);
  }

  /** A node id is resolved on the tree read now. */
  private async aim(action: HostSurfaceAction, pid: number, frame: readonly [number, number, number, number]): Promise<HostSurfaceAction> {
    if (action.what === "pointer" && action.node) {
      const tree = await this.ctx.helper.call<Tree>("observe.tree", { pid, max_nodes: 600, self_pids: this.selfPids() });
      const point = pointerFromNode(action.node, tree, frame);
      return { ...action, x: point.x, y: point.y };
    }
    return action;
  }

  /** The tree after the step. The picture leaves toward a model only when that tree was cut or had nothing clickable. */
  private async receipt(state: AppState | null, action: HostSurfaceAction, step?: ReturnType<StepProgress["before"]>): Promise<HostSurfaceActReceipt> {
    const target = this.ctx.target();
    const activity = this.ctx.activity();
    const record = (png?: Uint8Array) => this.ctx.recordStep({ kind: "act", app: this.appRef(), summary: activity?.summary ?? action.what,
      ...(activity?.point ? { point: activity.point } : {}) }, png);
    const noView = () => {
      this.progress.reset();
      record();
      return noViewReceipt();
    };
    if (!target || !state?.window || !state.target) return noView();
    try { this.forbidCheck(state); } catch (error) { if (step) return noView(); rememberRefusal(this.ctx, this.appRef(), this.translate(error)); }
    this.useWindow?.(computerWindowTarget(state.target));
    const tree = await this.ctx.helper.call<Tree>("observe.tree", { pid: target.pid, max_nodes: 600, self_pids: this.selfPids() }).catch(() => null);
    if (!tree) return noView();
    let png: Uint8Array | undefined;
    try { png = await this.screenshot(state); } catch (error) {
      if (step && (isRefused(error) || windowChanged(error))) return noView(); rememberRefusal(this.ctx, this.appRef(), this.translate(error));
    }
    record(png);
    const rendered = renderTree(state, tree);
    let note = "";
    if (step) note = this.progress.after({ action, signature: step.signature, beforeHash: step.beforeHash, afterHash: treeHash(rendered.text) });
    else this.progress.seen(rendered.text);
    this.ctx.noteRepeats?.(this.progress.unchangedRepeats);
    const reason = modelImageReason(tree.nodes, rendered.cut);
    const modelImage = step ? await modelPicture(this.ctx, state, action, png, reason !== null) : png;
    return { tree: rendered.text + note, ...(reason && modelImage ? { model_image: modelImage, image_reason: reason } : {}) };
  }

  private async switchApp(bundleId: string): Promise<AppState> {
    const installed = await this.ctx.helper.call<{ apps: { bundle_id: string; name: string }[] }>("apps.installed");
    const running = await this.ctx.helper.call<{ apps: { bundle_id: string; name: string }[] }>("apps.running");
    const known = running.apps.find(app => app.bundle_id === bundleId) ?? installed.apps.find(app => app.bundle_id === bundleId);
    if (!known) throw new Error(`这台电脑上没有应用「${bundleId}」：先观察一次，看正在运行的应用列表`);
    const verdict = tierOf(known, this.ctx.settings.forbiddenIds());
    const blocked = refuseSelfApproval(known, "", this.ctx.settings.forbiddenIds());
    if (blocked) rememberRefusal(this.ctx, { bundle_id: known.bundle_id, name: known.name }, refused("outside-target", blocked));
    await this.settled();
    this.ctx.mark(`打开或切到「${known.name}」`, null);
    let state: AppState;
    try { state = await this.ctx.helper.call<AppState>("app.open", { bundle_id: bundleId, self_pids: this.selfPids() }, 30_000); }
    catch (error) { throw this.translate(error); }
    // Prologue judged the switch by exactly this identity: an app that answers to another one is not the app approved.
    if (state.bundle_id !== bundleId) throw refused("outside-target", `打开的应用是「${state.bundle_id}」，不是要求的「${bundleId}」`);
    if (isSelfProcess(state.pid, this.selfPids())) {
      rememberRefusal(this.ctx, { bundle_id: known.bundle_id, name: known.name }, refused("outside-target", "禁区：Molis Work 自己的进程窗口：助理不能操作自己的确认卡"));
    }
    this.ctx.setTarget(state.window && state.target ? { bundle_id: bundleId, name: state.name || known.name, pid: state.pid, verdict } : null);
    this.ctx.changed();
    this.progress.reset();
    return state;
  }

  /** The point is on the target app and not on Molis Work's own OS process. The helper checks again at the last moment. */
  private async landsOnTarget(point: [number, number], windowId: number): Promise<void> {
    const probe = await this.ctx.helper.call<LandingProbe>("probe.point", { point, self_pids: this.selfPids() });
    const why = refuseLanding(probe, this.ctx.target()?.pid ?? -1, this.selfPids());
    if (why || probe.window?.id !== windowId) throw refused("outside-target", why ?? "落点不在原应用窗口");
  }

  private async pointerTarget(x: number, y: number, state: AppState | null, requireUncovered = true): Promise<{ label: string; role?: string; fingerprint: string; truncated: boolean }> {
    const target = this.ctx.target();
    if (!target || !state?.window || !state.target) throw refused("outside-target", "无法核对原点击位置");
    const probe = await this.ctx.helper.call<LandingProbe & { element?: { name?: string; role?: string; fingerprint?: string; name_truncated?: boolean } }>(
      "probe.point", { point: [state.window.frame[0] + x, state.window.frame[1] + y], self_pids: this.selfPids() });
    const selfPids = this.selfPids();
    const why = refuseLanding(probe, target.pid, selfPids);
    if (why || probe.window?.id !== state.target.window_id) {
      if (requireUncovered || isSelfProcess(probe.window?.pid, selfPids) || isSelfProcess(probe.element?.pid, selfPids)) {
        throw refused("outside-target", why ?? "原坐标不再落在原应用窗口");
      }
      return { label: "", fingerprint: "", truncated: true };
    }
    const label = (probe.element?.name ?? "").replace(/\s+/gu, " ").trim();
    const role = (probe.element?.role ?? "").trim() || undefined;
    return { label, ...(role ? { role } : {}), fingerprint: probe.element?.fingerprint ?? "", truncated: probe.element?.name_truncated !== false };
  }

  private async focusedField(): Promise<{ label: string; sensitive: boolean }> {
    const target = this.ctx.target();
    if (!target) throw refused("outside-target", "还没有选定输入目标");
    const field = await this.ctx.helper.call<{ name: string; secure: boolean }>("focused.field", { pid: target.pid, self_pids: this.selfPids() });
    if (typeof field.name !== "string" || typeof field.secure !== "boolean") throw refused("driver-unavailable", "无法核对原输入框");
    return { label: field.name, sensitive: field.secure };
  }

  /**
   * AI-driven desktop action risk assessment (C-08, Decision 88 / Ruling 28 D9):
   * - Provably non-mutating primitives (`wait`, `scroll`, `hover`) return reversible without calling AI.
   * - File transfers (`upload`, `download`) are always irreversible.
   * - All other actions (`pointer`, `menu`, `key`, `drag`, `text`) are judged by AI over fenced screen data;
   *   any risky, uncertain, icon-only/unlabeled, truncated, malformed, or unavailable result fails closed to approval.
   */
  private async assess(action: HostSurfaceAction, state: AppState | null, context: HostSurfaceContext): Promise<{ irreversible: boolean; why: string; pointer?: HostSurfacePointerTarget }> {
    if (state) this.forbidCheck(state);
    const quick = preAssessDesktopAction(action);
    if (quick) return quick;

    let pointer: HostSurfacePointerTarget | undefined;
    let controlLabel: string | undefined;
    let controlRole: string | undefined;
    if (action.what === "pointer") {
      try {
        const point = action.node && state?.window
          ? pointerFromNode(action.node, await this.ctx.helper.call<Tree>("observe.tree", { pid: state.pid, max_nodes: 600, self_pids: this.selfPids() }), state.window.frame)
          : action;
        const probed = await this.pointerTarget(point.x, point.y, state);
        if (!probed.fingerprint) return { irreversible: true, why: "无法辨认将点击的控件" };
        pointer = { x: point.x, y: point.y, fingerprint: probed.fingerprint };
        if (!probed.label) return { irreversible: true, why: "无法辨认将点击的控件（纯图标或无名称），请用户确认", pointer };
        if (probed.truncated) return { irreversible: true, why: "控件名称过长，无法核对完整操作含义", pointer };
        controlLabel = probed.label;
        controlRole = probed.role;
      } catch (error) {
        if (isDesktopRiskWithdrawalError(error)) throw error;
        return { irreversible: true, why: "判断不出这一步能不能撤回，按不能撤回处理" };
      }
    }

    const assessor = this.ctx.assessActionRisk;
    if (!assessor) {
      return { irreversible: true, why: "未配置可用风险评估模型，按不可撤回处理并请用户确认", ...(pointer ? { pointer } : {}) };
    }

    let focusedFieldLabel: string | undefined;
    if (action.what === "text") {
      try {
        const field = await this.focusedField();
        if (field.sensitive) throw refused("outside-target", "焦点在密码类输入框里：助理不替用户输入密码，请用户自己完成");
        focusedFieldLabel = field.label || undefined;
      } catch (error) {
        if (isDesktopRiskWithdrawalError(error)) throw error;
      }
    }

    const beforeDispatch = async () => {
      this.ctx.assertCurrent(context);
      await context.beforeEffect();
      this.ctx.assertCurrent(context);
    };
    const risk = await assessor({
      action,
      app: this.appRef(),
      window_title: state?.window?.title ?? "",
      ...(controlLabel !== undefined ? { control_label: controlLabel } : {}),
      ...(controlRole !== undefined ? { control_role: controlRole } : {}),
      ...(focusedFieldLabel !== undefined ? { focused_field: focusedFieldLabel } : {}),
    }, { beforeDispatch });
    this.ctx.assertCurrent(context);
    if (risk.raw_reply) {
      this.ctx.recordStep({ kind: "note", app: this.appRef(), summary: `${risk.why}\n模型原文：\n${risk.raw_reply}` });
    }
    return { irreversible: risk.irreversible, why: risk.why, ...(pointer ? { pointer } : {}) };
  }

  private translate(error: unknown): Error {
    if (isRefused(error)) return error;
    if (isHelperFailure(error)) {
      switch (error.code) {
        case "person.present":
          this.ctx.pauseForPerson();
          // Some of the step's events may have landed already: Prologue settles it as needing reconciliation, never replays it.
          return refused("person-present", "用户动了鼠标或键盘，助理暂停；等用户交还后先重新观察。", error.partial !== false);
        case "window.changed": case "file.delivery_unavailable": return refused("outside-target", error.message, error.partial === true);
        case "landing.covered": return refused("outside-target", `${error.message}；不点，先重新观察。`, error.partial);
        case "capture.password": case "field.password": case "field.none": return refused("outside-target", error.message, error.partial);
        case "presence.unavailable": return refused("screen-locked", error.message, error.partial);
        case "permission.input_monitoring": case "monitor.unavailable": case "helper.closed":
        case "permission.accessibility": case "permission.screen_recording": case "helper.crashed": case "computer.crashed": case "helper.timeout": case "computer.timeout":
        case "helper.unsupported": case "computer.unsupported": case "helper.missing": case "computer.missing": case "helper.start_failed": case "computer.start_failed": case "helper.restarting_too_often": case "computer.restarting_too_often":
          return refused("driver-unavailable", error.message, error.partial);
        default: return new Error(error.message);
      }
    }
    return error instanceof Error ? error : new Error(String(error));
  }

  static hash(bytes: Uint8Array): string { return createHash("sha256").update(bytes).digest("hex"); }
  static settleMs = SETTLE_MS;
}
