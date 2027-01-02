import { sha256Hex } from "@molis-ai/molis-work-plugin-sdk/digest";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostSurfaceAction, HostSurfaceContext } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { activeLocale, requestDateTimeLocale } from "@molis-ai/molis-work-host-base";
import type { AppState, DeskContext } from "./computer-driver.js";
import { isHelperFailure, refuseCapture, refused, tierOf, type ComputerWindowTarget } from "./computer-policy.js";

// ── Per-round scoped desk context ────────────────────────────────────────────

/** All shared desk state and helper responses stay with one exact round; later sessions never supply its authority. */
export function scopedDeskContext(desk: DeskContext, context: HostSurfaceContext, alive: () => void) {
  let dispatches = 0, acknowledged = false;
  let target = desk.target();
  const takeover = desk.takeovers();
  let window: ComputerWindowTarget | null = null;
  const assertCurrent = () => {
    alive(); requireSynchronous(context.assertCurrent()); desk.assertCurrent(context);
    if (desk.target() !== target || desk.takeovers() !== takeover) throw refused("outside-target", "Desktop observation expired", { key: "workbench.computer.error.observation-expired" });
    if (target && desk.settings.forbiddenIds().includes(target.bundle_id)) throw refused("outside-target", "User blocked application", { key: "workbench.computer.error.blocked" });
  };
  const use = <T>(read: () => T): T => { assertCurrent(); return read(); };
  const noteCompleted = () => { acknowledged = true; };
  const ctx: DeskContext = {
    assertCurrent, assertReady: () => { assertCurrent(); desk.assertReady(context); },
    helper: { async call<T>(op: string, params: Record<string, unknown> = {}, timeout?: number, beforeSend?: () => void, onDispatch?: () => void): Promise<T> {
      assertCurrent();
      const guard = () => {
        assertCurrent(); desk.assertReady(context);
        if (op === "app.open" && (typeof params.bundle_id !== "string" || tierOf({ bundle_id: params.bundle_id, name: params.bundle_id }, desk.settings.forbiddenIds()).tier === "forbidden")) throw refused("outside-target", "User blocked application", { key: "workbench.computer.error.blocked" });
        requireSynchronous(beforeSend?.()); assertCurrent();
      };
      let sent = false;
      const syntheticInput = op.startsWith("input.") || op === "file.give";
      const input = syntheticInput || op === "app.open";
      const usesWindow = input || op.startsWith("observe.") || op === "focused.field" || op === "probe.point" || op === "document";
      const withSelfPids = desk.selfPids && params.self_pids === undefined && (usesWindow || op === "app.state")
        ? { ...params, self_pids: desk.selfPids() }
        : params;
      const wire = usesWindow ? { ...withSelfPids, expected_window: window } : withSelfPids;
      const result = await desk.helper.call<T>(op, wire, timeout, guard, () => {
        if (input) { assertCurrent(); dispatches++; sent = true; }
        requireSynchronous(onDispatch?.());
      }).catch(error => {
        if (sent && isHelperFailure(error) && error.partial !== true && (error.partial === false
          || [
            "landing.covered", "capture.password", "field.password", "field.none", "presence.unavailable",
            "app.not_installed", "app.not_front", "app.gone", "key.unknown", "menu.none", "menu.missing",
            "menu.disabled", "file.missing",
          ].includes(error.code)
          || error.code.startsWith("permission."))) dispatches--;
        throw error;
      });
      if (sent) {
        if (typeof result !== "object" || result === null || !(op === "app.open" ? "bundle_id" in result && result.bundle_id === params.bundle_id
          : op === "file.give" ? "accepted" in result && result.accepted === true : "done" in result && result.done === true)) {
          throw refused("driver-unavailable", "Desktop action outcome unknown", { key: "workbench.computer.error.check-result" }, true);
        }
        // The exact request already finished. Its acknowledgment is a receipt, not authority to read or write again.
        if (op === "app.open") dispatches--;
        else noteCompleted();
      }
      guard(); return result;
    } },
    settings: { forbiddenIds: () => use(() => desk.settings.forbiddenIds()) },
    target: () => use(() => desk.target()), setTarget: next => { assertCurrent(); desk.setTarget(next); target = desk.target(); },
    takeovers: () => use(() => desk.takeovers()),
    ready: async () => { assertCurrent(); await context.beforeEffect(); assertCurrent(); await desk.ready(context); assertCurrent(); },
    readiness: async () => { assertCurrent(); const result = await desk.readiness(context); assertCurrent(); return result; },
    noteRepeats: count => use(() => desk.noteRepeats?.(count)),
    mark: (summary, point, summaryText) => use(() => desk.mark(summary, point, summaryText)),
    activity: () => use(() => desk.activity()),
    ...(desk.activitySummaryText ? { activitySummaryText: () => use(() => desk.activitySummaryText!()) } : {}),
    recordStep: (step, png) => use(() => desk.recordStep(step, png)), emitFrame: png => use(() => desk.emitFrame(png)),
    rememberProduced: png => use(() => desk.rememberProduced(png)), masked: bytes => use(() => desk.masked(bytes)),
    pauseForPerson: () => use(() => desk.pauseForPerson()), pendingPersonMove: () => use(() => desk.pendingPersonMove()),
    changed: () => use(() => desk.changed()), noteCompleted,
    describeRound: (_context, metadata) => use(() => desk.describeRound(context, metadata)),
    noteRun: (_context, runId) => use(() => desk.noteRun(context, runId)),
    release: (_context, ended) => desk.release(context, ended),
    ...(desk.now ? { now: () => use(() => desk.now!()) } : {}),
    ...(desk.selfPids ? { selfPids: () => use(() => desk.selfPids!()) } : {}),
    ...(desk.assessActionRisk ? {
      assessActionRisk: async (input, options) => {
        assertCurrent();
        const verdict = await desk.assessActionRisk!(input, {
          ...(options?.signal ? { signal: options.signal } : {}),
          beforeDispatch: async () => {
            assertCurrent();
            await options?.beforeDispatch?.();
            assertCurrent();
          },
        });
        assertCurrent();
        return verdict;
      },
    } : {}),
  };
  return { ctx, assertCurrent, dispatches: () => dispatches, acknowledged: () => acknowledged,
    useWindow(expected: ComputerWindowTarget | null) { assertCurrent(); window = expected; },
  };
}

// ── Step progress tracking (CU-G07) ──────────────────────────────────────────

function repeatCounted(action: HostSurfaceAction): boolean {
  return action.what === "pointer" || action.what === "scroll" || action.what === "drag";
}

function visibleChangeExpected(action: HostSurfaceAction): boolean {
  return action.what === "pointer" || action.what === "scroll" || action.what === "drag" || action.what === "text" || action.what === "key";
}

function actionSignature(action: HostSurfaceAction): string {
  switch (action.what) {
    case "pointer": return ["pointer", action.x, action.y, action.button, action.clicks, action.node ?? ""].join("\u0000");
    case "scroll": return ["scroll", action.x, action.y, action.dx, action.dy].join("\u0000");
    case "drag": return ["drag", action.x, action.y, action.to_x, action.to_y].join("\u0000");
    default: return JSON.stringify(action);
  }
}

interface StepBefore { readonly signature: string; readonly beforeHash: string | null }
interface StepAfter { readonly action: HostSurfaceAction; readonly signature: string; readonly beforeHash: string | null; readonly afterHash: string }
interface StepOutcome { readonly unchanged_repeats: number }

const stepNote = (outcome: StepOutcome): string => "\n\n" + JSON.stringify(outcome);

/** What the model last saw and what the last step left (specs/computer-use §9, CU-G07). */
export class StepProgress {
  private lastTreeHash: string | null = null;
  private lastAction: { readonly signature: string; readonly treeHash: string } | null = null;
  private unchangedAttempts = 0;
  private untold: StepOutcome | null = null;

  get unchangedRepeats(): number { return this.unchangedAttempts; }

  reset(): void {
    this.lastTreeHash = null;
    this.lastAction = null;
    this.unchangedAttempts = 0;
    this.untold = null;
  }

  seen(text: string): string {
    const hash = sha256Hex(text);
    if (this.lastTreeHash !== null && this.lastTreeHash !== hash) {
      this.lastAction = null;
      this.unchangedAttempts = 0;
    }
    this.lastTreeHash = hash;
    const told = this.untold;
    this.untold = null;
    return told ? stepNote(told) : "";
  }

  before(action: HostSurfaceAction): StepBefore {
    return { signature: actionSignature(action), beforeHash: this.lastTreeHash };
  }

  after(step: StepAfter): string {
    const unchanged = step.beforeHash !== null && step.beforeHash === step.afterHash;
    if (repeatCounted(step.action)) {
      const last = this.lastAction;
      const same = last !== null && last.signature === step.signature && last.treeHash === step.beforeHash;
      this.unchangedAttempts = unchanged ? (same ? this.unchangedAttempts + 1 : 1) : 0;
      this.lastAction = { signature: step.signature, treeHash: step.afterHash };
    } else {
      this.lastAction = null;
      this.unchangedAttempts = 0;
    }
    this.lastTreeHash = step.afterHash;
    this.untold = unchanged && visibleChangeExpected(step.action) ? { unchanged_repeats: Math.max(1, this.unchangedAttempts) } : null;
    return this.untold ? stepNote(this.untold) : "";
  }
}

// ── Sparse-tree observation helpers (OCR, Window menu, 2x zoom crop) ─────────

type HelperCall = { call<T>(op: string, payload?: Record<string, unknown>): Promise<T> };

interface OcrLine {
  readonly text: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly confidence?: number;
}

/** Screen text for a window whose accessibility tree is too sparse to act on (CU-G10). */
export async function ocrText(helper: HelperCall, pid: number, rect: readonly [number, number, number, number], sparse: boolean): Promise<string> {
  if (!sparse) return "";
  const locale = activeLocale();
  const result = await helper.call<{ readonly lines: readonly OcrLine[] }>("observe.ocr", { pid, rect, scale: 2, languages: locale ? [requestDateTimeLocale(locale)] : [] }).catch(() => null);
  const lines = (result?.lines ?? []).filter(line => typeof line.text === "string" && line.text.trim().length > 0);
  if (lines.length === 0) return "";
  const body = lines.map(line => `- ${JSON.stringify(line.text)} @(${Math.round(line.x + line.width / 2)},${Math.round(line.y + line.height / 2)})`).join("\n");
  return `\n\nOCR\n${body}`;
}

// R8 third-party format fallback: macOS AX often exposes only a localized menu title. Window titles must also match this app's window list.
const WINDOW_MENU = /^(window|窗口|視窗|ウインドウ)$/iu;

/** The app's Window menu, when it has one (CU-G09). */
export async function windowMenuHint(helper: HelperCall, pid: number, menus: readonly string[], windows: readonly string[]): Promise<string> {
  const menu = menus.find(title => WINDOW_MENU.test(title.trim()));
  const titles = new Set(windows.map(title => title.trim()).filter(title => title.length > 0));
  if (!menu || titles.size < 2) return "";
  const opened = await helper.call<{ items?: readonly { title?: string; enabled?: boolean }[] }>("observe.menus", { pid, path: [menu] }).catch(() => null);
  const items = (opened?.items ?? [])
    .filter((item): item is { title: string; enabled?: boolean } => item.enabled !== false && Boolean(item.title && titles.has(item.title)));
  if (items.length === 0) return "";
  return "\n" + JSON.stringify({ window_menu: menu, windows: items.map(item => item.title) });
}

const CROP_WIDTH = 400;
const CROP_HEIGHT = 300;
const ZOOM_SCALE = 2;

function actionPoint(action: HostSurfaceAction): { x: number; y: number } | null {
  switch (action.what) {
    case "pointer": case "scroll": case "hover": return { x: action.x, y: action.y };
    case "drag": return { x: action.to_x, y: action.to_y };
    default: return null;
  }
}

function zoomRect(frame: readonly [number, number, number, number], point: { x: number; y: number }): [number, number, number, number] {
  const width = Math.min(CROP_WIDTH, frame[2]);
  const height = Math.min(CROP_HEIGHT, frame[3]);
  const left = Math.round(frame[0] + Math.max(0, Math.min(point.x - width / 2, frame[2] - width)));
  const top = Math.round(frame[1] + Math.max(0, Math.min(point.y - height / 2, frame[3] - height)));
  return [left, top, Math.round(width), Math.round(height)];
}

type Capture = Pick<DeskContext, "helper" | "rememberProduced">;

async function zoomCapture(ctx: Capture, state: AppState, action: HostSurfaceAction): Promise<Buffer | null> {
  const point = actionPoint(action);
  if (!point || !state.window) return null;
  const shot = await ctx.helper.call<{ png: string; included_pids?: number[]; password_fields?: number; masked?: number }>("observe.screenshot",
    { pid: state.pid, rect: zoomRect(state.window.frame, point), scale: ZOOM_SCALE });
  const why = refuseCapture({ targetPid: state.pid, includedPids: shot.included_pids, passwordFields: shot.password_fields, coveredFields: shot.masked });
  if (why) throw why;
  const png = Buffer.from(shot.png, "base64");
  ctx.rememberProduced(png);
  return png;
}

/** The picture to attach to a receipt when the tree was not enough: a close crop where possible, the full window otherwise (CU-G08). */
export async function modelPicture(ctx: Capture, state: AppState, action: HostSurfaceAction, full: Uint8Array | undefined, needed: boolean): Promise<Uint8Array | null> {
  if (!needed || !full) return null;
  if (!actionPoint(action)) return full;
  try { return await zoomCapture(ctx, state, action) ?? full; }
  catch { return null; }
}
