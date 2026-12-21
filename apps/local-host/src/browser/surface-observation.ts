import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostSurfaceContext, HostSurfaceExpectedTarget, HostSurfaceObservationKind } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { readTextRange, ROUND_TEXT_READER, type TextRange } from "@molis-ai/molis-work-contracts/text-range";
import { cutHead, cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { readWorkbenchText } from "../ui-error-words.js";
import type { BrowserPage } from "./browser-host.js";
import { browserErrors } from "./cdp.js";

/** The serialized outline shared by the Node owner and its DOM program, without either environment's APIs. */
export interface SurfaceElementOutline {
  role: string; name: string; value: string; states: string[]; x: number; y: number; href: string;
}
export interface SurfaceOutline {
  path: string; title: string; vw: number; vh: number; sy: number; max: number;
  elements: SurfaceElementOutline[]; text: string;
}

// --- Retained DOM node outline ---

type PageSession = Awaited<ReturnType<BrowserPage["session"]>>;
interface Outline extends Omit<SurfaceOutline, "elements"> {
  elements: Array<SurfaceElementOutline & { node: string }>;
}
interface RetainedNodes {
  session: PageSession; contextId: number; group: string; objectId: string; url: string; takeovers: number; popupDepth: number; nodes: Map<string, number>;
}
interface RemoteValue<T> { result?: { objectId?: string; value?: T }; exceptionDetails?: unknown }

// Built from the type-checked DOM program, following the same bundle/read pattern as the workbench's clients.
const OUTLINE_SCRIPT = readFileSync(new URL("./surface-capture.js", import.meta.url), "utf8").trim();
const READ_OUTLINE = readFileSync(new URL("./surface-read.js", import.meta.url), "utf8").trim();
const RESOLVE_NODE = readFileSync(new URL("./surface-resolve.js", import.meta.url), "utf8").trim();

const targetUnavailable = () => browserErrors.load_failed("Observed browser target unavailable", { key: "workbench.browser.error.target-unavailable" });

/** One observation owned by this browser driver, shared by approval description and pointer injection. */
export class BrowserSurfaceNodes {
  private retained: RetainedNodes | null = null;
  private generation = 0;

  constructor(private readonly page: BrowserPage, private readonly assertRound: () => void) {}

  async clear(): Promise<number> {
    const generation = ++this.generation;
    const retained = this.retained;
    this.retained = null;
    if (retained) await retained.session.send("Runtime.releaseObjectGroup", { objectGroup: retained.group }).catch(() => undefined);
    return generation;
  }

  private current(retained: RetainedNodes, session: PageSession): boolean {
    this.assertRound(); retained.session.assertCurrent(); session.assertCurrent();
    const state = this.page.snapshot();
    return retained.session.targetId === session.targetId && retained.url === state.url && retained.takeovers === this.page.takeoverCount && retained.popupDepth === state.popup_depth && !state.loading;
  }

  /** Called after the driver invalidates the preceding observation, including any non-tree look. */
  async observe(generation: number, original: () => void): Promise<Outline> {
    original(); this.assertRound();
    if (generation !== this.generation) throw targetUnavailable();
    const session = await this.page.session(() => { original(); this.assertRound(); });
    const tree = await session.send("Page.getFrameTree") as { frameTree?: { frame?: { id?: string } } };
    original(); this.assertRound(); session.assertCurrent();
    const frameId = tree.frameTree?.frame?.id;
    if (!frameId) throw targetUnavailable();
    const world = await session.send("Page.createIsolatedWorld", { frameId, worldName: "molis-surface-nodes" });
    original(); this.assertRound(); session.assertCurrent();
    if (!Number.isInteger(world.executionContextId)) throw targetUnavailable();
    const contextId = world.executionContextId as number;
    const retained: RetainedNodes = { session, contextId, group: `molis-browser-nodes-${randomUUID()}`, objectId: "", url: this.page.snapshot().url, takeovers: this.page.takeoverCount, popupDepth: this.page.snapshot().popup_depth, nodes: new Map() };
    const assertCurrent = () => { original(); if (generation !== this.generation || !this.current(retained, session)) throw targetUnavailable(); };
    try {
      const captured = await session.send("Runtime.evaluate", { contextId: retained.contextId, expression: OUTLINE_SCRIPT, objectGroup: retained.group, returnByValue: false }, assertCurrent) as RemoteValue<never>;
      assertCurrent();
      if (captured.exceptionDetails || !captured.result?.objectId) throw targetUnavailable();
      retained.objectId = captured.result.objectId;
      const read = await session.send("Runtime.callFunctionOn", { objectId: retained.objectId, functionDeclaration: READ_OUTLINE, returnByValue: true }, assertCurrent) as RemoteValue<Omit<Outline, "elements"> & { elements: SurfaceElementOutline[] }>;
      assertCurrent();
      if (read.exceptionDetails || !read.result?.value) throw targetUnavailable();
      const outline = read.result.value;
      const elements = outline.elements.map((element, index) => {
        const node = `node_${randomUUID().replaceAll("-", "")}`;
        retained.nodes.set(node, index);
        return { ...element, node };
      });
      this.retained = retained;
      return { ...outline, elements };
    } catch (error) {
      await session.send("Runtime.releaseObjectGroup", { objectGroup: retained.group }).catch(() => undefined);
      throw error;
    }
  }

  async resolve(node: string, original: () => void): Promise<{ x: number; y: number; label: string; session: PageSession; assertCurrent(): void; release(): Promise<void> }> {
    original(); this.assertRound();
    const retained = this.retained, index = retained?.nodes.get(node), generation = this.generation;
    if (!retained || index === undefined) throw targetUnavailable();
    let documentId: string | undefined;
    try {
      const session = await this.page.session(() => { original(); this.assertRound(); });
      original();
      if (retained !== this.retained || !this.current(retained, session)) throw targetUnavailable();
      const assertCurrent = () => {
        original();
        if (retained !== this.retained || generation !== this.generation || !this.current(retained, session)) throw targetUnavailable();
      };
      const document = await session.send("Runtime.evaluate", { contextId: retained.contextId, expression: "document", objectGroup: retained.group, returnByValue: false }, assertCurrent) as RemoteValue<never>;
      if (document.exceptionDetails || !document.result?.objectId) throw targetUnavailable();
      documentId = document.result.objectId;
      assertCurrent();
      // This is the final awaited check before the caller dispatches input. The temporary document handle is released
      // after that input, so neither cleanup nor another asynchronous identity read can stale the checked point.
      const resolved = await session.send("Runtime.callFunctionOn", { objectId: retained.objectId, functionDeclaration: RESOLVE_NODE,
        arguments: [{ value: index }, { objectId: documentId }], returnByValue: true }, assertCurrent) as RemoteValue<{ x: number; y: number; label: string } | null>;
      assertCurrent();
      if (resolved.exceptionDetails || !resolved.result?.value) throw targetUnavailable();
      return { ...resolved.result.value, session: retained.session, assertCurrent,
        async release() { await session.send("Runtime.releaseObject", { objectId: documentId }).catch(() => undefined); } };
    } catch (error) {
      if (documentId) await retained.session.send("Runtime.releaseObject", { objectId: documentId }).catch(() => undefined);
      throw error;
    }
  }
}

// --- Round state for a single Assistant session ---

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
// Namespace for range references issued by this driver, independent of page content.
export const OBSERVATION_ID_PREFIX = "browser-";
const observationExpired = () => browserErrors.load_failed("Browser observation expired", { key: "workbench.computer.error.observation-expired" });

/** The retained observation, screenshot allowlist and activity timer belong to this context, never a session name. */
export class BrowserSurfaceRound {
  readonly nodes: BrowserSurfaceNodes;
  private live = true;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private readonly screens: string[] = [];
  private readonly inputs = new Set<Promise<void>>();
  private observation?: { id: string; text?: string; assertCurrent(): void };

  constructor(readonly page: BrowserPage, readonly context: HostSurfaceContext,
    private readonly enabled: () => boolean, private readonly blocked: (origin: string) => boolean) {
    this.nodes = new BrowserSurfaceNodes(page, this.assertCurrent);
  }

  assertCurrent = (): void => {
    requireSynchronous(this.context.assertCurrent());
    if (!this.live) throw browserErrors.load_failed("Browser round released", { key: "workbench.prologue.error.surface-released" });
    if (!this.enabled()) throw new ActionError("actions.forbidden", "Assistant browser access disabled", { text_key: "workbench.side-panel-browser.assistant-no-longer-uses-side-panel-browser" });
    if (this.page.controlMode === "taken-over") throw browserErrors.load_failed("Person took over the browser", { key: "workbench.side-panel-browser.while-hold-page-step-wont-run-after-hand" });
    const state = this.page.snapshot();
    if (this.page.sourceKnown && !state.origin && state.url !== "") throw browserErrors.load_failed("Page has no web origin", { key: "workbench.browser.error.unsupported-page" });
    if (this.blocked(state.origin)) throw new ActionError("actions.forbidden", "Assistant access to this site is blocked", { text_key: "workbench.browser.error.site-blocked" });
  };
  assertDestination(url: string): void {
    this.assertCurrent();
    if (this.blocked(new URL(url).origin)) throw new ActionError("actions.forbidden", "Navigation to this site is blocked", { text_key: "workbench.browser.error.site-blocked" });
  }

  async ready(): Promise<void> {
    this.assertCurrent(); await this.context.beforeEffect(); this.assertCurrent();
  }

  identity(targetId: string): string {
    return `${targetId}\u0000${this.page.snapshot().url}\u0000${this.page.takeoverCount}\u0000${this.page.documentGeneration}`;
  }

  async session(expected?: HostSurfaceExpectedTarget) {
    const original = () => { requireSynchronous(expected?.assertCurrent()); this.assertCurrent(); };
    original();
    const session = await this.page.session(original);
    original(); session.assertCurrent();
    if (expected && (expected.identity !== this.identity(session.targetId) || expected.scope !== (this.page.snapshot().origin || "about:blank"))) {
      throw browserErrors.load_failed("Observed page or origin changed", { key: "workbench.prologue.error.surface-changed" });
    }
    const url = this.page.snapshot().url, takeovers = this.page.takeoverCount;
    const assertCurrent = () => {
      original(); session.assertCurrent();
      if (this.page.snapshot().url !== url || this.page.takeoverCount !== takeovers) throw browserErrors.load_failed("Page URL or takeover count changed", { key: "workbench.prologue.error.surface-changed" });
    };
    return { ...session, assertCurrent,
      send: (method: string, params: Record<string, unknown> = {}, beforeSend?: () => void) => session.send(method, params, () => { assertCurrent(); requireSynchronous(beforeSend?.()); }),
      cleanup: session.send,
    };
  }

  mark(summary: string, point: { x: number; y: number } | null): void {
    this.assertCurrent();
    this.page.setControl({ mode: "assistant", work_id: this.context.session_id, activity: { summary, point, at: new Date().toISOString() } });
    clearTimeout(this.idle);
    this.idle = setTimeout(() => { if (this.live) this.releaseControl(); }, 60_000);
    this.idle.unref?.();
  }

  private releaseControl(): void {
    if (this.page.controlMode === "assistant") this.page.setControl({ mode: "person", work_id: null, activity: null });
  }

  beginObservation(assertCurrent: () => void) {
    assertCurrent();
    const observation: NonNullable<BrowserSurfaceRound["observation"]> = { id: OBSERVATION_ID_PREFIX + randomUUID(), assertCurrent };
    this.observation = observation;
    return {
      id: observation.id,
      retain: (text: string) => {
        assertCurrent();
        if (this.observation !== observation) throw observationExpired();
        observation.text = text;
      },
    };
  }

  readObservationText(id: string, offset: number, length?: number): TextRange {
    this.assertCurrent();
    const observation = this.observation;
    if (observation?.id !== id || observation.text === undefined) throw observationExpired();
    observation.assertCurrent();
    return readTextRange(observation.text, offset, length);
  }

  rememberScreen(bytes: Uint8Array): void {
    this.assertCurrent(); this.screens.push(digest(bytes));
    if (this.screens.length > 32) this.screens.shift();
  }
  masked(bytes: Uint8Array): boolean { return this.live && this.screens.includes(digest(bytes)); }

  input(operation: () => Promise<void>): Promise<void> {
    this.assertCurrent(); const pending = operation(); this.inputs.add(pending);
    return pending.finally(() => { this.inputs.delete(pending); });
  }
  async drainInputs(): Promise<void> { await Promise.allSettled(this.inputs); }

  async settle(): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 250)); this.assertCurrent();
    for (let waited = 0; this.page.snapshot().loading && waited < 10_000; waited += 200) {
      await new Promise(resolve => setTimeout(resolve, 200)); this.assertCurrent();
    }
  }

  async release(): Promise<void> {
    if (!this.live) return;
    this.live = false; this.observation = undefined; clearTimeout(this.idle); this.screens.length = 0; this.releaseControl();
    await this.drainInputs();
    await this.nodes.clear();
  }
}

export type BrowserSurfaceSession = Awaited<ReturnType<BrowserSurfaceRound["session"]>>;

// --- Surface observation, focus inspection, and masked screenshot ---

// Inline preview sizes. The round retains the uncut observation for range reads.
const OBSERVATION_PREVIEW_UNITS = 20_000;
const VIEWPORT_TEXT_PREVIEW_UNITS = 6_000;
const ELEMENT_PREVIEW_LIMIT = 300;
const encoder = new TextEncoder();

type FrameTreeNode = { frame?: { id?: string; securityOrigin?: string }; childFrames?: FrameTreeNode[] };

interface CollectedFrame {
  readonly id: string;
  readonly parentId?: string;
  readonly foreignToParent: boolean;
}

const isOpaqueOrigin = (origin: string | undefined): boolean => !origin || origin === "null" || origin === "://";

function collectFrames(node: FrameTreeNode | undefined, parentId?: string, parentOrigin?: string, out: CollectedFrame[] = []): CollectedFrame[] {
  const id = typeof node?.frame?.id === "string" && node.frame.id ? node.frame.id : undefined;
  const origin = typeof node?.frame?.securityOrigin === "string" ? node.frame.securityOrigin : undefined;
  if (id) {
    const foreignToParent = parentId !== undefined && (isOpaqueOrigin(origin) || isOpaqueOrigin(parentOrigin) || origin !== parentOrigin);
    out.push({ id, ...(parentId !== undefined ? { parentId } : {}), foreignToParent });
  }
  for (const child of node?.childFrames ?? []) collectFrames(child, id ?? parentId, id ? origin : parentOrigin, out);
  return out;
}

async function isolatedContext(session: BrowserSurfaceSession, frameId: string, worldName: string): Promise<number> {
  const world = await session.send("Page.createIsolatedWorld", { frameId, worldName });
  session.assertCurrent();
  if (!Number.isInteger(world.executionContextId)) {
    throw browserErrors.load_failed("Missing execution context for browser check", { key: "common.error.invalid" });
  }
  return world.executionContextId as number;
}

export async function surfaceValue(session: BrowserSurfaceSession, expression: string): Promise<unknown> {
  const tree = await session.send("Page.getFrameTree") as { frameTree?: FrameTreeNode };
  session.assertCurrent();
  const frameId = tree.frameTree?.frame?.id;
  if (!frameId) throw browserErrors.load_failed("Missing frame ID for browser evaluation", { key: "common.error.invalid" });
  const contextId = await isolatedContext(session, frameId, "molis-surface-eval");
  const result = await session.send("Runtime.evaluate", { contextId, expression, returnByValue: true, awaitPromise: true });
  session.assertCurrent();
  if (result.exceptionDetails || typeof result.result !== "object" || result.result === null || !("value" in result.result)) throw browserErrors.load_failed("Page evaluation returned no value", { key: "workbench.material.error.unreadable-page" });
  return result.result.value;
}

export async function surfacePoint(session: BrowserSurfaceSession, x: number, y: number): Promise<string> {
  const value = await surfaceValue(session, `(() => { const el = document.elementFromPoint(${Math.round(x)}, ${Math.round(y)}); if (!el) return ''; const t = el.closest('a,button,input,select,textarea,label,[role]') || el; return String(t.getAttribute('aria-label') || (t.labels && t.labels[0] && t.labels[0].innerText) || t.innerText || t.getAttribute('placeholder') || t.getAttribute('title') || (t.type === 'password' ? '' : t.value) || t.getAttribute('name') || t.id || '').replace(/\\s+/g, ' ').trim().slice(0, 40); })()`);
  if (typeof value !== "string") throw browserErrors.load_failed("Browser target label is not a string", { key: "common.error.invalid" });
  return value;
}

type SurfaceField = { label: string; sensitive: boolean; focus?: string };

/** A single isolated-world read with Chrome's DOM serialization includes even a closed shadow root on the returned node. */
export async function withSurfaceField<T>(session: BrowserSurfaceSession, use: (field: SurfaceField) => T | Promise<T>): Promise<T> {
  return withSurfaceFocus(session, field => {
    if (!field) throw browserErrors.load_failed("No focused input field", { key: "workbench.computer.error.field" });
    return use(field);
  });
}

/**
 * The focused text field, or null when focus is verifiably on no place that takes typing: the page itself, or an ordinary
 * element such as a button or link. Refused: a frame, an element with a shadow root the page cannot see into,
 * a non-field that says it is a text box, and any element marked as a password, card or one-time code.
 */
export async function withSurfaceFocus<T>(session: BrowserSurfaceSession, use: (field: SurfaceField | null) => T | Promise<T>): Promise<T> {
  const frame = await session.send("Page.getFrameTree") as { frameTree?: FrameTreeNode }; session.assertCurrent();
  const frameId = frame.frameTree?.frame?.id;
  if (!frameId) throw browserErrors.load_failed("Missing frame ID for focus check", { key: "common.error.invalid" });
  const contextId = await isolatedContext(session, frameId, "molis-surface-focus");
  const focus = await session.send("Runtime.evaluate", { contextId,
    serializationOptions: { serialization: "deep", maxDepth: 2, additionalParameters: { maxNodeDepth: 0, includeShadowTree: "all" } },
    expression: `(() => { let el = document.activeElement; while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
      if (!el) return [null, '', false, false];
      if (['iframe', 'frame', 'object', 'embed'].includes(el.localName)) return null;
      const sensitive = el.type === 'password' || /cc-|one-time-code/i.test(el.getAttribute('autocomplete') || '');
      const editable = ['input', 'textarea'].includes(el.localName) || el.isContentEditable;
      if (!editable && ['textbox', 'searchbox', 'combobox'].includes(String(el.getAttribute('role') || '').toLowerCase())) return null;
      const label = editable ? String(el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('placeholder') || el.getAttribute('name') || '').replace(/\\s+/g, ' ').trim().slice(0, 40) : '';
      return [el, label, sensitive, editable]; })()` }) as {
        result?: { objectId?: string; deepSerializedValue?: { type?: string; value?: readonly { type?: string; value?: unknown }[] } };
        exceptionDetails?: unknown;
      };
  const objectId = focus.result?.objectId;
  try {
    session.assertCurrent();
    if (focus.exceptionDetails) throw browserErrors.load_failed("Focused field evaluation failed", { key: "workbench.browser.error.field-unreadable" });
    const result = focus.result?.deepSerializedValue;
    if (result?.type !== "array" || !Array.isArray(result.value) || result.value.length !== 4) {
      throw browserErrors.load_failed("Cannot verify focused element", { key: "workbench.computer.error.field" });
    }
    const [element, label, sensitive, editable] = result.value;
    if (typeof label?.value !== "string" || typeof sensitive?.value !== "boolean" || typeof editable?.value !== "boolean") throw browserErrors.load_failed("Invalid focused element metadata", { key: "common.error.invalid" });
    if (element?.type === "null") return await use(null);
    const node = element?.value;
    if (element?.type !== "node" || !node || typeof node !== "object" || !("shadowRoot" in node)
      || node.shadowRoot !== null && (!("localName" in node) || node.localName !== "input" && node.localName !== "textarea")
      || !("backendNodeId" in node) || typeof node.backendNodeId !== "number" || !Number.isSafeInteger(node.backendNodeId) || node.backendNodeId <= 0)
      throw browserErrors.load_failed("Cannot verify focused DOM node", { key: "workbench.computer.error.field" });
    // The page itself or an ordinary element: nothing typed lands in a field. A sensitive one is still a field to refuse.
    if (!editable.value && !sensitive.value) return await use(null);
    return await use({ label: label.value, sensitive: sensitive.value, focus: String(node.backendNodeId) });
  } finally {
    // Queue cleanup after use, which may already have sent input. The original session owns the object.
    if (objectId) void session.cleanup("Runtime.releaseObject", { objectId }).catch(() => undefined);
  }
}

const MASK_CSS = 'input[type="password" i],input[autocomplete*="cc-" i],input[autocomplete="one-time-code" i]{color:transparent!important;text-shadow:none!important;background:#1d1d1f!important;caret-color:transparent!important}';

const injectMaskStyleScript = (maskId: string) => `(() => {
  const css = ${JSON.stringify(MASK_CSS)}, id = ${JSON.stringify(maskId)};
  let unreadable = 0;
  const apply = (root) => {
    if (!root) return;
    const target = root === document ? (document.head || document.documentElement) : root;
    if (target && !root.getElementById?.(id) && !target.querySelector?.('#' + id)) {
      const s = document.createElement('style'); s.id = id; s.textContent = css; target.append(s);
    }
    for (const el of root.querySelectorAll ? root.querySelectorAll('*') : []) {
      if (el.localName === 'iframe' || el.localName === 'frame') {
        let readable = false;
        try { readable = Boolean(el.contentDocument); } catch { readable = false; }
        if (!readable) unreadable += 1;
      }
      if (el.shadowRoot) apply(el.shadowRoot);
    }
  };
  apply(document);
  return unreadable;
})()`;

const coverForeignFramesScript = (maskId: string) => `(() => {
  const id = ${JSON.stringify(maskId)}, docEl = document.documentElement;
  if (!docEl) return;
  let idx = 0;
  const cover = (root) => {
    if (!root || !root.querySelectorAll) return;
    for (const f of root.querySelectorAll('iframe,frame')) {
      let readable = false;
      try { readable = Boolean(f.contentDocument); } catch { readable = false; }
      if (readable) continue;
      const r = f.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const ov = document.createElement('div');
      ov.id = id + '_ov_' + (idx++);
      ov.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;background:#1d1d1f;left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px;';
      docEl.append(ov);
    }
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) cover(el.shadowRoot);
  };
  cover(document);
})()`;

const cleanupMaskScript = (maskId: string) => `(() => {
  const id = ${JSON.stringify(maskId)};
  const clear = (root) => {
    if (!root || !root.querySelectorAll) return;
    for (const node of root.querySelectorAll('[id^="' + id + '"]')) node.remove();
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) clear(el.shadowRoot);
  };
  clear(document);
})()`;

async function screenshot(round: BrowserSurfaceRound, session: BrowserSurfaceSession): Promise<Uint8Array> {
  const maskId = `__molis_side_mask_${randomUUID().replaceAll("-", "")}`;
  const maskedContexts: number[] = [];
  const injectStyleExpression = injectMaskStyleScript(maskId);
  const coverForeignFramesExpression = coverForeignFramesScript(maskId);
  const cleanupExpression = cleanupMaskScript(maskId);
  const maskFailed = () => browserErrors.load_failed("Failed to mask sensitive fields", { key: "workbench.browser.error.mask-failed" });
  try {
    const tree = await session.send("Page.getFrameTree") as { frameTree?: FrameTreeNode };
    session.assertCurrent();
    const frames = collectFrames(tree.frameTree);
    const mainFrame = frames[0];
    if (!mainFrame) throw maskFailed();
    let childMaskFailed = false;
    const maskedForeignChildren = new Map<string, number>();
    const unreadableByFrame = new Map<string, number>();
    for (const frame of frames.slice(1)) {
      try {
        const contextId = await isolatedContext(session, frame.id, "molis-surface-mask");
        const masked = await session.send("Runtime.evaluate", { contextId, expression: injectStyleExpression, returnByValue: true });
        session.assertCurrent();
        if (masked.exceptionDetails) { childMaskFailed = true; continue; }
        maskedContexts.push(contextId);
        const unreadable = (masked.result as { value?: unknown } | undefined)?.value;
        if (typeof unreadable === "number") unreadableByFrame.set(frame.id, unreadable);
        else childMaskFailed = true;
        if (frame.foreignToParent && frame.parentId) {
          maskedForeignChildren.set(frame.parentId, (maskedForeignChildren.get(frame.parentId) ?? 0) + 1);
        }
      } catch {
        session.assertCurrent();
        childMaskFailed = true;
      }
    }
    const mainContextId = await isolatedContext(session, mainFrame.id, "molis-surface-mask");
    maskedContexts.push(mainContextId);
    const mainMask = await session.send("Runtime.evaluate", { contextId: mainContextId, expression: injectStyleExpression, returnByValue: true });
    session.assertCurrent();
    if (mainMask.exceptionDetails) throw maskFailed();
    const mainUnreadable = (mainMask.result as { value?: unknown } | undefined)?.value;
    if (typeof mainUnreadable === "number") unreadableByFrame.set(mainFrame.id, mainUnreadable);
    else childMaskFailed = true;
    // Cross-site OOPIFs may be omitted from `Page.getFrameTree` altogether; cover unreadable frames whenever any child mask
    // failed or any accessible frame sees more unreadable child frames than were masked under it.
    const needsForeignOverlay = childMaskFailed || [...unreadableByFrame].some(([frameId, unreadable]) => unreadable > (maskedForeignChildren.get(frameId) ?? 0));
    if (needsForeignOverlay) {
      for (const contextId of maskedContexts) {
        let overlay: Record<string, unknown>;
        try { overlay = await session.send("Runtime.evaluate", { contextId, expression: coverForeignFramesExpression }); }
        catch { session.assertCurrent(); throw maskFailed(); }
        session.assertCurrent();
        if (overlay.exceptionDetails) throw maskFailed();
      }
    }
    const { width, height } = round.page.snapshot().viewport;
    const shot = await session.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false,
      clip: { x: 0, y: 0, width, height, scale: 1 / round.page.pixelRatio } });
    session.assertCurrent();
    if (typeof shot.data !== "string") throw browserErrors.load_failed("Browser returned no screenshot data", { key: "common.error.invalid" });
    const bytes = new Uint8Array(Buffer.from(shot.data, "base64")); round.rememberScreen(bytes); return bytes;
  } finally {
    // Only remove this observation's masks, on the same CDP session even after its round has ended.
    for (const contextId of maskedContexts) {
      await session.cleanup("Runtime.evaluate", { contextId, expression: cleanupExpression }).catch(() => undefined);
    }
  }
}

function textObservation(reference: ReturnType<BrowserSurfaceRound["beginObservation"]>, original: string, preview = original): Uint8Array {
  const sample = cutHead(preview, OBSERVATION_PREVIEW_UNITS);
  if (sample === original) return encoder.encode(sample);
  reference.retain(original);
  const offset = original.startsWith(sample) ? sample.length : 0;
  // Put the reference before page content so it survives a downstream tool preview.
  return encoder.encode(`[Partial browser observation. Use ${ROUND_TEXT_READER} with the arguments below and follow next until null. Offset 0 reads the full capture.]\n${JSON.stringify({ id: reference.id, offset })}\n\n${sample}`);
}

function elementText(element: SurfaceElementOutline & { node: string }, preview: boolean): string {
  const name = preview ? cutWithEllipsis(element.name, 80) : element.name;
  const value = preview ? cutWithEllipsis(element.value, 60) : element.value;
  return `node=${element.node} ${element.role} ${JSON.stringify(name || "unnamed")}${value ? ` value=${JSON.stringify(value)}` : ""}${element.href ? ` → ${element.href}` : ""}${element.states.length ? ` (${element.states.join(", ")})` : ""} @(${element.x},${element.y})`;
}

export async function observeBrowserSurface(round: BrowserSurfaceRound, kind: HostSurfaceObservationKind, expected: HostSurfaceExpectedTarget): Promise<Uint8Array> {
  const session = await round.session(expected); session.assertCurrent();
  const reference = round.beginObservation(session.assertCurrent);
  const generation = await round.nodes.clear(); session.assertCurrent();
  const state = round.page.snapshot();
  const looking = readWorkbenchText("workbench.assistant-process.browser-look.started");
  round.mark(state.origin ? `${looking} · ${state.origin}` : looking, null);
  if (!state.origin && kind !== "screenshot") return encoder.encode("The side-panel browser is on a blank page. To open a site, use navigate in surface-act with this observation and the full HTTP or HTTPS URL. The site opens after the person confirms.");
  if (kind === "screenshot") { const bytes = await screenshot(round, session); session.assertCurrent(); return bytes; }
  if (kind === "window-metadata") return textObservation(reference, JSON.stringify({ site: state.origin, title: state.title, viewport: state.viewport, loading: state.loading, popup: state.popup_depth > 0 }));
  if (kind === "dom") {
    const capture = await round.page.capture(session.assertCurrent); session.assertCurrent();
    return textObservation(reference, `Page: ${capture.title}\nSite: ${capture.origin}\n\n${capture.text}`);
  }
  const outline = await round.nodes.observe(generation, session.assertCurrent); session.assertCurrent();
  const header = [
    `Page: ${outline.title || "(untitled)"}`, `Address: ${outline.path}`,
    `Viewport: ${outline.vw}×${outline.vh}, scroll position ${outline.sy}/${outline.max}`, "",
    "Interactive elements (use the full node ID to click; @ shows the current center):",
  ].join("\n");
  const format = (preview: boolean) => {
    const elements = preview ? outline.elements.slice(0, ELEMENT_PREVIEW_LIMIT) : outline.elements;
    const text = preview ? cutHead(outline.text, VIEWPORT_TEXT_PREVIEW_UNITS) : outline.text;
    return [header, ...elements.map(element => elementText(element, preview)), "", "Visible text:", text].join("\n");
  };
  return textObservation(reference, format(false), format(true));
}
