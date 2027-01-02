import { readFileSync } from "node:fs";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import type { HostSurfaceObservationKind, HostSurfaceExpectedTarget } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { cutHead, cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import type { BrowserPageSession } from "./browser-page.js";
import { browserErrors } from "./errors.js";
import { coverPng } from "./png-cover.js";
import { SENSITIVE_AUTOCOMPLETE, placesToCover } from "./surface-cover.js";
import type { SurfaceElementOutline } from "./surface-node-types.js";
import type { BrowserSurfaceRound, BrowserSurfaceSession } from "./surface-round.js";

// Inline preview sizes. The round retains the uncut observation for range reads.
const OBSERVATION_PREVIEW_UNITS = 20_000;
const VIEWPORT_TEXT_PREVIEW_UNITS = 6_000;
const ELEMENT_PREVIEW_LIMIT = 300;
const encoder = new TextEncoder();

export type FrameTreeNode = { frame?: { id?: string }; childFrames?: FrameTreeNode[] };

/**
 * The frame a look reads and an act lands in: the page's own, or for a page that only frames another document (`framed`), that document. Such
 * a page fills its window with the one frame, so a place in the one is the same place in the other.
 */
export function contentFrame(tree: FrameTreeNode | undefined, framed: boolean): string | undefined {
  const drawn = framed && tree?.childFrames?.length === 1 ? tree.childFrames[0] : tree;
  return typeof drawn?.frame?.id === "string" && drawn.frame.id ? drawn.frame.id : undefined;
}

// Built from the type-checked program beside it, as the outline's are (`surface-nodes.ts`).
const MEASURE = readFileSync(new URL("./surface-measure.js", import.meta.url), "utf8").trim();

/**
 * Asks the one document a page frames about words on it (`programs/surface-layout.ts`): whether it says them (`says`), whether a person can read
 * them there (`shows`) or has them before them as it is scrolled now (`seen`), where a passage stands on the screen (`where`), or how they and its
 * controls stand in a theme (`measure`). Only this fixed program runs, in a world of its own; the words are an argument, never code.
 */
export const askFramed = async (session: BrowserPageSession, ask: "says" | "shows" | "seen" | "where" | "measure", words: string, theme?: "light" | "dark"): Promise<unknown> =>
  (await runFramed(session, [ask, words, theme], true)).value;

/** Keeps how far the framed document, and all in it, is scrolled. What it answers puts that back once the page has its old width again; a page that is gone has nothing to put back. */
export async function holdFramed(session: BrowserPageSession): Promise<() => Promise<void>> {
  const { objectId } = await runFramed(session, ["hold"], false);
  return async () => { await session.send("Runtime.callFunctionOn", { objectId, functionDeclaration: "function() { return this(); }", awaitPromise: true }).catch(() => undefined); };
}

async function runFramed(session: BrowserPageSession, given: readonly unknown[], returnByValue: boolean): Promise<{ value?: unknown; objectId?: unknown }> {
  const { frameTree } = await session.send("Page.getFrameTree") as { frameTree?: FrameTreeNode }, frame = frameTree?.childFrames?.length === 1 ? contentFrame(frameTree, true) : undefined;
  if (!frame) throw browserErrors.load_failed("The framed document is gone", { key: "common.error.unavailable" });
  const { exceptionDetails, result } = await session.send("Runtime.callFunctionOn", { executionContextId: await isolatedContext(session, frame, "molis-surface-measure"), functionDeclaration: MEASURE,
    arguments: given.map(value => ({ value })), returnByValue, awaitPromise: true });
  session.assertCurrent();
  if (exceptionDetails || !result || typeof result !== "object" || !((returnByValue ? "value" : "objectId") in result)) throw browserErrors.load_failed("The page could not be measured", { key: "common.error.unavailable" });
  return result;
}

async function isolatedContext(session: Pick<BrowserPageSession, "send" | "assertCurrent">, frameId: string, worldName: string): Promise<number> {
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
  // The point is one on the screen, which on a phone may be scrolled within a page wider than it (`screenArea` in the page program).
  const value = await surfaceValue(session, `(() => { const at = globalThis.visualViewport, own = at && at.scale === 1; const el = document.elementFromPoint(${Math.round(x)} + (own ? at.offsetLeft : 0), ${Math.round(y)} + (own ? at.offsetTop : 0)); if (!el) return ''; const t = el.closest('a,button,input,select,textarea,label,[role]') || el; return String(t.getAttribute('aria-label') || (t.labels && t.labels[0] && t.labels[0].innerText) || t.innerText || t.getAttribute('placeholder') || t.getAttribute('title') || (t.type === 'password' ? '' : t.value) || t.getAttribute('name') || t.id || '').replace(/\\s+/g, ' ').trim().slice(0, 40); })()`);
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
      const sensitive = el.type === 'password' || /${SENSITIVE_AUTOCOMPLETE}/i.test(el.getAttribute('autocomplete') || '');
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

/**
 * What is on the screen, with the fields no AI is shown painted over in the picture. Their places are read before and after it is taken:
 * a field that moved meanwhile is covered all the way between, and one that came up meanwhile as well. Any step that fails refuses the picture.
 */
async function screenshot(round: BrowserSurfaceRound, session: BrowserSurfaceSession): Promise<Uint8Array> {
  const unsafe = (error: unknown) => { session.assertCurrent(); return browserErrors.load_failed("Failed to cover sensitive fields", { key: "workbench.browser.error.mask-failed" }, { cause: error }); };
  const scrolled = async (): Promise<{ x: number; y: number }> => {
    const { cssVisualViewport: at } = await session.send("Page.getLayoutMetrics") as { cssVisualViewport?: { pageX?: unknown; pageY?: unknown } };
    session.assertCurrent();
    if (typeof at?.pageX !== "number" || typeof at.pageY !== "number") throw new Error("Page gave no scroll position");
    return { x: at.pageX, y: at.pageY };
  };
  const places = () => Promise.all([scrolled(), placesToCover(session)]).catch(error => { throw unsafe(error); });
  try {
    const [from, before] = await places();
    const { width, height } = round.page.snapshot().viewport;
    const pixelRatio = round.page.pixelRatio;
    // The clip is counted from the top of the document, not of the window.
    const shot = await session.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false,
      clip: { ...from, width, height, scale: 1 / pixelRatio } });
    session.assertCurrent();
    if (typeof shot.data !== "string") throw browserErrors.load_failed("Browser returned no screenshot data", { key: "common.error.invalid" });
    const [to, after] = await places();
    const moved = { x: to.x - from.x, y: to.y - from.y };
    const areas = [...new Set([...before.keys(), ...after.keys()])].map(node => {
      const now = after.get(node), then = before.get(node);
      const last = now && { left: now.left + moved.x, top: now.top + moved.y, right: now.right + moved.x, bottom: now.bottom + moved.y };
      if (!last || !then) return (last ?? then)!;
      return { left: Math.min(then.left, last.left), top: Math.min(then.top, last.top), right: Math.max(then.right, last.right), bottom: Math.max(then.bottom, last.bottom) };
    });
    let bytes: Uint8Array = new Uint8Array(Buffer.from(shot.data, "base64"));
    if (areas.length) bytes = await coverPng(bytes, areas, 1, { width, height }).catch(error => { throw unsafe(error); });
    session.assertCurrent();
    round.rememberScreen(bytes);
    return bytes;
  } finally {
    // Reading the tree starts the browser reporting every change to it.
    void session.cleanup("DOM.disable").catch(() => undefined);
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
  if (!state.origin && kind !== "screenshot") return encoder.encode("The side-panel browser is on a blank page. To open a site, use navigate in surface-act with this observation and the full HTTP or HTTPS URL. Where the person has to agree first, it opens once they do.");
  if (kind === "screenshot") { const bytes = await screenshot(round, session); session.assertCurrent(); return bytes; }
  if (kind === "window-metadata") return textObservation(reference, JSON.stringify({ site: state.origin, title: state.title, viewport: state.viewport, loading: state.loading, popup: state.popup_depth > 0 }));
  if (kind === "dom") {
    const capture = await round.page.capture(session.assertCurrent); session.assertCurrent();
    return textObservation(reference, `Page: ${capture.title}\nSite: ${capture.origin}\n\n${capture.text}`);
  }
  const outline = await round.nodes.observe(generation, session.assertCurrent); session.assertCurrent();
  // Said in words, since a model that is given no picture has nothing else to see it by.
  const past = outline.wide > outline.vw + 1 ? [`The page is ${outline.wide} wide and runs past the right edge of the screen.`] : [];
  const outside = outline.outside.slice(0, ELEMENT_PREVIEW_LIMIT).map(({ role, name }) => `${role} ${JSON.stringify(cutWithEllipsis(name || "unnamed", 80))}`);
  if (outside.length) past.push(`Past the right edge, where nobody sees it without scrolling sideways: ${outside.join(", ")}${outline.outside.length > outside.length ? ", …" : ""}`);
  const header = [
    `Page: ${outline.title || "(untitled)"}`, `Address: ${outline.path}`,
    `Viewport: ${outline.vw}×${outline.vh}, scroll position ${outline.sy}/${outline.max}`, ...past, "",
    "Interactive elements (use the full node ID to click; @ shows the current center):",
  ].join("\n");
  const format = (preview: boolean) => {
    const elements = preview ? outline.elements.slice(0, ELEMENT_PREVIEW_LIMIT) : outline.elements;
    const text = preview ? cutHead(outline.text, VIEWPORT_TEXT_PREVIEW_UNITS) : outline.text;
    return [header, ...elements.map(element => elementText(element, preview)), "", "Visible text:", text].join("\n");
  };
  return textObservation(reference, format(false), format(true));
}
