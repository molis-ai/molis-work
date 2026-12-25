import { randomUUID } from "node:crypto";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import type { HostSurfaceObservationKind, HostSurfaceExpectedTarget } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { cutHead, cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { browserErrors } from "./errors.js";
import type { SurfaceElementOutline } from "./surface-node-types.js";
import type { BrowserSurfaceRound, BrowserSurfaceSession } from "./surface-round.js";

// Inline preview sizes. The round retains the uncut observation for range reads.
const OBSERVATION_PREVIEW_UNITS = 20_000;
const VIEWPORT_TEXT_PREVIEW_UNITS = 6_000;
const ELEMENT_PREVIEW_LIMIT = 300;
const encoder = new TextEncoder();

export type FrameTreeNode = { frame?: { id?: string; securityOrigin?: string }; childFrames?: FrameTreeNode[] };

/**
 * The frame a look reads and an act lands in: the page's own, or for a page that only frames another document (`framed`), that document. Such
 * a page fills its window with the one frame, so a place in the one is the same place in the other.
 */
export function contentFrame(tree: FrameTreeNode | undefined, framed: boolean): string | undefined {
  const drawn = framed && tree?.childFrames?.length === 1 ? tree.childFrames[0] : tree;
  return typeof drawn?.frame?.id === "string" && drawn.frame.id ? drawn.frame.id : undefined;
}

interface CollectedFrame {
  readonly id: string;
  readonly parentId?: string;
  readonly foreignToParent: boolean;
}

function isOpaqueOrigin(origin: string | undefined): boolean {
  return !origin || origin === "null" || origin === "://";
}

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
  const frameId = contentFrame(tree.frameTree, session.framed);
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
 * element such as a button or link (an SPA that has just re-rendered often leaves focus there). The page body goes through the
 * same native check as any element. Refused like before: a frame, an element with a shadow root the page cannot see into
 * (the body included), a non-field that says it is a text box, and any element marked as a password, card or one-time code.
 */
export async function withSurfaceFocus<T>(session: BrowserSurfaceSession, use: (field: SurfaceField | null) => T | Promise<T>): Promise<T> {
  const frame = await session.send("Page.getFrameTree") as { frameTree?: FrameTreeNode }; session.assertCurrent();
  const frameId = contentFrame(frame.frameTree, session.framed);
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

async function screenshot(round: BrowserSurfaceRound, session: BrowserSurfaceSession): Promise<Uint8Array> {
  const maskId = `__molis_side_mask_${randomUUID().replaceAll("-", "")}`;
  const maskedContexts: number[] = [];
  const injectStyleExpression = `(() => {
    const css = ${JSON.stringify(MASK_CSS)};
    const id = ${JSON.stringify(maskId)};
    let unreadable = 0;
    const apply = (root) => {
      if (!root) return;
      const target = root === document ? (document.head || document.documentElement) : root;
      if (target && !root.getElementById?.(id) && !target.querySelector?.('#' + id)) {
        const s = document.createElement('style');
        s.id = id;
        s.textContent = css;
        target.append(s);
      }
      const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for (const el of all) {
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
  const coverForeignFramesExpression = `(() => {
    const id = ${JSON.stringify(maskId)};
    const docEl = document.documentElement;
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
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) cover(el.shadowRoot);
      }
    };
    cover(document);
  })()`;
  const cleanupExpression = `(() => {
    const id = ${JSON.stringify(maskId)};
    const clear = (root) => {
      if (!root || !root.querySelectorAll) return;
      for (const node of root.querySelectorAll('[id^="' + id + '"]')) node.remove();
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) clear(el.shadowRoot);
      }
    };
    clear(document);
  })()`;
  try {
    const tree = await session.send("Page.getFrameTree") as { frameTree?: FrameTreeNode };
    session.assertCurrent();
    const frames = collectFrames(tree.frameTree);
    const mainFrame = frames[0];
    if (!mainFrame) throw browserErrors.load_failed("Failed to mask sensitive fields", { key: "workbench.browser.error.mask-failed" });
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
    if (mainMask.exceptionDetails) throw browserErrors.load_failed("Failed to mask sensitive fields", { key: "workbench.browser.error.mask-failed" });
    const mainUnreadable = (mainMask.result as { value?: unknown } | undefined)?.value;
    if (typeof mainUnreadable === "number") unreadableByFrame.set(mainFrame.id, mainUnreadable);
    else childMaskFailed = true;
    // Cross-site OOPIFs may be omitted from `Page.getFrameTree` altogether; cover unreadable frames whenever any child mask
    // failed or any accessible frame sees more unreadable child frames than were masked under it.
    let needsForeignOverlay = childMaskFailed;
    if (!needsForeignOverlay) {
      for (const [frameId, unreadable] of unreadableByFrame) {
        if (unreadable > (maskedForeignChildren.get(frameId) ?? 0)) {
          needsForeignOverlay = true;
          break;
        }
      }
    }
    if (needsForeignOverlay) {
      for (const contextId of maskedContexts) {
        let overlay: Record<string, unknown>;
        try {
          overlay = await session.send("Runtime.evaluate", { contextId, expression: coverForeignFramesExpression });
        } catch {
          session.assertCurrent();
          throw browserErrors.load_failed("Failed to mask sensitive fields", { key: "workbench.browser.error.mask-failed" });
        }
        session.assertCurrent();
        if (overlay.exceptionDetails) throw browserErrors.load_failed("Failed to mask sensitive fields", { key: "workbench.browser.error.mask-failed" });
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
  if (reference.whole) return encoder.encode(original);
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
