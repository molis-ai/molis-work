import { randomUUID } from "node:crypto";
import { sha256Hex } from "@molis-ai/molis-work-plugin-sdk/digest";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { readTextRange, type TextRange } from "@molis-ai/molis-work-contracts/text-range";
import type { HostSurfaceContext, HostSurfaceExpectedTarget, HostSurfaceShot } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { browserErrors } from "./errors.js";
import type { BrowserPage } from "./browser-page.js";
import { BrowserSurfaceNodes } from "./surface-nodes.js";

// Namespace for range references issued by this driver, independent of page content.
export const OBSERVATION_ID_PREFIX = "browser-";
export const PERSON_OBSERVATION_PREFIX = OBSERVATION_ID_PREFIX + "person-";
const unavailable = () => browserErrors.load_failed("Browser observation expired", { key: "workbench.computer.error.observation-expired" });

/** How a round reads its page. */
export interface SurfaceReading {
  /** The page only frames another document, which is what the round looks at and acts on (`contentFrame`). */
  readonly framed?: true;
  /** Whoever asks takes the whole text: it has no way to read the rest of a partial one. */
  readonly whole?: true;
  /** The person's own page: nothing about it says that somebody looks (`createPersonPageLook`). */
  readonly looksOnly?: true;
}

/** The retained observation, screenshot allowlist and activity timer belong to this context, never a session name. */
export class BrowserSurfaceRound {
  readonly nodes: BrowserSurfaceNodes;
  /** Part of what each look is bound to: a round that lost the page and got it back cannot act on what it saw before. */
  private readonly hold = randomUUID();
  private live = true;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private readonly screens = new Map<string, HostSurfaceShot | undefined>();
  private readonly inputs = new Set<Promise<void>>();
  /** How often the page had been scrolled when this round last looked (`BrowserPage.scrollCount`). */
  private seenScrolls = 0;
  private seenSize: string | null = null;
  private observation?: { id: string; text?: string; assertCurrent(): void };

  constructor(readonly page: BrowserPage, readonly context: HostSurfaceContext,
    private readonly enabled: () => boolean, private readonly blocked: (origin: string) => boolean, private readonly reading: SurfaceReading = {}) {
    this.nodes = new BrowserSurfaceNodes(page, this.assertCurrent, reading.framed === true);
  }

  assertCurrent = (): void => {
    requireSynchronous(this.context.assertCurrent());
    if (!this.live) throw browserErrors.load_failed("Browser round released", { key: "workbench.prologue.error.surface-released" });
    if (!this.enabled()) throw new ActionError("actions.forbidden", "Assistant browser access disabled", { text_key: "workbench.side-panel-browser.assistant-no-longer-uses-side-panel-browser" });
    if (this.page.controlMode === "taken-over") throw Object.assign(browserErrors.load_failed("Person took over the browser", { key: "workbench.side-panel-browser.while-hold-page-step-wont-run-after-hand" }), { refusal: "person-present" as const });
    const state = this.page.snapshot();
    if (this.page.sourceKnown && !state.origin && state.url !== "") throw browserErrors.load_failed("Page has no web origin", { key: "workbench.browser.error.unsupported-page" });
    if (this.blocked(state.origin)) throw new ActionError("actions.forbidden", "Assistant access to this site is blocked", { text_key: "workbench.browser.error.site-blocked" });
  };
  scope(): string {
    this.assertCurrent();
    if (!this.page.sourceKnown) throw browserErrors.load_failed("Page origin not confirmed", { key: "workbench.browser.error.site-unconfirmed" });
    return this.page.snapshot().origin || "about:blank";
  }
  assertDestination(url: string): void {
    this.assertCurrent();
    if (this.blocked(new URL(url).origin)) throw new ActionError("actions.forbidden", "Navigation to this site is blocked", { text_key: "workbench.browser.error.site-blocked" });
  }

  async ready(): Promise<void> {
    this.assertCurrent(); await this.context.beforeEffect(); this.assertCurrent();
  }

  identity(targetId: string): string {
    return `${targetId}\u0000${this.page.snapshot().url}\u0000${this.page.takeoverCount}\u0000${this.page.documentGeneration}\u0000${this.hold}`;
  }

  async session(expected?: HostSurfaceExpectedTarget) {
    const original = () => { requireSynchronous(expected?.assertCurrent()); this.assertCurrent(); };
    original();
    const session = await this.page.session(original);
    original(); session.assertCurrent();
    // A phone shrinks a page that is wider than its screen until all of it shows, and then a place on the page is not that place on the
    // screen. Unshrunk, the two are one, and what runs off the screen is seen to.
    if (this.page.asPhone) { await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 }); original(); session.assertCurrent(); }
    if (expected && (expected.identity !== this.identity(session.targetId) || expected.scope !== (this.page.snapshot().origin || "about:blank"))) {
      throw browserErrors.load_failed("Observed page or origin changed", { key: "workbench.prologue.error.surface-changed" });
    }
    const url = this.page.snapshot().url, takeovers = this.page.takeoverCount;
    const assertCurrent = () => {
      original(); session.assertCurrent();
      if (this.page.snapshot().url !== url || this.page.takeoverCount !== takeovers) throw browserErrors.load_failed("Page URL or takeover count changed", { key: "workbench.prologue.error.surface-changed" });
    };
    return { ...session, assertCurrent, framed: this.reading.framed === true,
      send: (method: string, params: Record<string, unknown> = {}, beforeSend?: () => void) => session.send(method, params, () => { assertCurrent(); requireSynchronous(beforeSend?.()); }),
      cleanup: session.send,
    };
  }

  mark(summary: string, point: { x: number; y: number } | null): void {
    this.assertCurrent();
    if (this.reading.looksOnly) return;
    this.page.setControl({ mode: "assistant", work_id: this.context.session_id, ...(this.context.plugin_id ? { plugin_id: this.context.plugin_id } : {}), activity: { summary, point, at: new Date().toISOString() } });
    this.quiet();
  }

  /** Quiet for so long, it is as good as at something else. */
  private quiet(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.turned(true), 60_000);
    this.idle.unref?.();
  }

  /** Its step is over, done or not, one the person declined or that never reached the page included. */
  rested(): void { if (this.live && this.page.worked) this.quiet(); }

  /**
   * The round's next step is at something else than the page, or at the page again. Meanwhile it is still its page, and the person may use it
   * without that being a takeover; from the moment a step on it is under way, also while that waits for their yes, it is not.
   */
  turned(elsewhere: boolean): void {
    clearTimeout(this.idle);
    const { elsewhere: before = false, ...control } = this.page.snapshot().control;
    if (!this.live || this.reading.looksOnly || control.mode !== "assistant" || before === elsewhere) return;
    this.page.setControl(elsewhere ? { ...control, activity: null, elsewhere } : control);
  }

  private releaseControl(): void {
    const { mode, elsewhere } = this.page.snapshot().control;
    if (mode === "assistant" || elsewhere) this.page.setControl({ mode: "person", work_id: null, activity: null });
  }

  private size(): string { const { width, height } = this.page.snapshot().viewport; return `${width}x${height}`; }
  /** Called as a look begins, so that scrolling during it counts as after it. */
  looking(): void { this.seenScrolls = this.page.scrollCount; this.seenSize = this.size(); }
  /** A place given as coordinates is the one that was seen only while nothing has scrolled since, and the page is laid out as it was. */
  assertPlace(): void {
    if (this.page.scrollCount !== this.seenScrolls || this.seenSize !== null && this.size() !== this.seenSize) throw browserErrors.load_failed("Page scrolled or resized since the last look", { key: "workbench.prologue.error.surface-changed" });
  }

  beginObservation(assertCurrent: () => void) {
    assertCurrent();
    const observation: NonNullable<BrowserSurfaceRound["observation"]> = { id: (this.reading.looksOnly ? PERSON_OBSERVATION_PREFIX : OBSERVATION_ID_PREFIX) + randomUUID(), assertCurrent };
    this.observation = observation;
    return {
      id: observation.id, whole: this.reading.whole === true,
      retain: (text: string) => {
        assertCurrent();
        if (this.observation !== observation) throw unavailable();
        observation.text = text;
      },
    };
  }

  readObservationText(id: string, offset: number, length?: number): TextRange {
    this.assertCurrent();
    const observation = this.observation;
    if (observation?.id !== id || observation.text === undefined) throw unavailable();
    observation.assertCurrent();
    return readTextRange(observation.text, offset, length);
  }

  rememberScreen(bytes: Uint8Array): void {
    this.assertCurrent(); this.screens.set(sha256Hex(bytes), this.page.shot);
    if (this.screens.size > 32) this.screens.delete(this.screens.keys().next().value!);
  }
  masked(bytes: Uint8Array): boolean { return this.live && this.screens.has(sha256Hex(bytes)); }
  shotOf(bytes: Uint8Array): HostSurfaceShot | undefined { return this.screens.get(sha256Hex(bytes)); }

  input(operation: () => Promise<void>): Promise<void> {
    this.assertCurrent(); const pending = operation(); this.inputs.add(pending);
    return pending.finally(() => { this.inputs.delete(pending); });
  }
  async drainInputs(): Promise<void> { await Promise.allSettled(this.inputs); }

  /**
   * Lets the page come to rest after a step it has already taken in full. A person who takes the page meanwhile, or a round that ends, only
   * ends the wait: what was done stays done, and the next step asks again.
   */
  async settle(): Promise<void> {
    const still = () => { try { this.assertCurrent(); return true; } catch { return false; } };
    await new Promise(resolve => setTimeout(resolve, 250));
    for (let waited = 0; still() && this.page.snapshot().loading && waited < 10_000; waited += 200) await new Promise(resolve => setTimeout(resolve, 200));
  }

  async release(): Promise<void> {
    if (!this.live) return;
    this.live = false; this.observation = undefined; clearTimeout(this.idle); this.screens.clear(); this.releaseControl();
    await this.drainInputs();
    await this.page.layOut(null).catch(() => undefined);
    await this.nodes.clear();
  }
}

export type BrowserSurfaceSession = Awaited<ReturnType<BrowserSurfaceRound["session"]>>;
