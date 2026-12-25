import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { browserErrors } from "./errors.js";
import { contentFrame, type FrameTreeNode } from "./surface-observation.js";
import type { BrowserPage } from "./browser-host.js";
import type { SurfaceElementOutline as ElementOutline, SurfaceOutline } from "./surface-node-types.js";

type PageSession = Awaited<ReturnType<BrowserPage["session"]>>;
interface Outline extends Omit<SurfaceOutline, "elements"> {
  elements: Array<ElementOutline & { node: string }>;
}
interface Retained {
  session: PageSession; contextId: number; group: string; objectId: string; url: string; takeovers: number; popupDepth: number; nodes: Map<string, number>;
}
interface RemoteValue<T> { result?: { objectId?: string; value?: T }; exceptionDetails?: unknown }

// Built from the type-checked DOM program, following the same bundle/read pattern as the workbench's clients.
const OUTLINE_SCRIPT = readFileSync(new URL("./surface-capture.js", import.meta.url), "utf8").trim();
const READ_OUTLINE = readFileSync(new URL("./surface-read.js", import.meta.url), "utf8").trim();
const RESOLVE_NODE = readFileSync(new URL("./surface-resolve.js", import.meta.url), "utf8").trim();

const unavailable = () => browserErrors.load_failed("Observed browser target unavailable", { key: "workbench.browser.error.target-unavailable" });

/** One observation owned by this browser driver, shared by approval description and pointer injection. */
export class BrowserSurfaceNodes {
  private retained: Retained | null = null;
  private generation = 0;

  constructor(private readonly page: BrowserPage, private readonly assertRound: () => void, private readonly framed: boolean) {}

  async clear(): Promise<number> {
    const generation = ++this.generation;
    const retained = this.retained;
    this.retained = null;
    if (retained) await retained.session.send("Runtime.releaseObjectGroup", { objectGroup: retained.group }).catch(() => undefined);
    return generation;
  }

  private current(retained: Retained, session: PageSession): boolean {
    this.assertRound(); retained.session.assertCurrent(); session.assertCurrent();
    const state = this.page.snapshot();
    return retained.session.targetId === session.targetId && retained.url === state.url && retained.takeovers === this.page.takeoverCount && retained.popupDepth === state.popup_depth && !state.loading;
  }

  /** Called after the driver invalidates the preceding observation, including any non-tree look. */
  async observe(generation: number, original: () => void): Promise<Outline> {
    original(); this.assertRound();
    if (generation !== this.generation) throw unavailable();
    const session = await this.page.session(() => { original(); this.assertRound(); });
    const tree = await session.send("Page.getFrameTree") as { frameTree?: FrameTreeNode };
    original(); this.assertRound(); session.assertCurrent();
    const frameId = contentFrame(tree.frameTree, this.framed);
    if (!frameId) throw unavailable();
    const world = await session.send("Page.createIsolatedWorld", { frameId, worldName: "molis-surface-nodes" });
    original(); this.assertRound(); session.assertCurrent();
    if (!Number.isInteger(world.executionContextId)) throw unavailable();
    const contextId = world.executionContextId as number;
    const retained: Retained = { session, contextId, group: `molis-browser-nodes-${randomUUID()}`, objectId: "", url: this.page.snapshot().url, takeovers: this.page.takeoverCount, popupDepth: this.page.snapshot().popup_depth, nodes: new Map() };
    const assertCurrent = () => { original(); if (generation !== this.generation || !this.current(retained, session)) throw unavailable(); };
    try {
      const captured = await session.send("Runtime.evaluate", { contextId: retained.contextId, expression: OUTLINE_SCRIPT, objectGroup: retained.group, returnByValue: false }, assertCurrent) as RemoteValue<never>;
      assertCurrent();
      if (captured.exceptionDetails || !captured.result?.objectId) throw unavailable();
      retained.objectId = captured.result.objectId;
      const read = await session.send("Runtime.callFunctionOn", { objectId: retained.objectId, functionDeclaration: READ_OUTLINE, returnByValue: true }, assertCurrent) as RemoteValue<Omit<Outline, "elements"> & { elements: ElementOutline[] }>;
      assertCurrent();
      if (read.exceptionDetails || !read.result?.value) throw unavailable();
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
    if (!retained || index === undefined) throw unavailable();
    let documentId: string | undefined;
    try {
      const session = await this.page.session(() => { original(); this.assertRound(); });
      original();
      if (retained !== this.retained || !this.current(retained, session)) throw unavailable();
      const assertCurrent = () => {
        original();
        if (retained !== this.retained || generation !== this.generation || !this.current(retained, session)) throw unavailable();
      };
      const document = await session.send("Runtime.evaluate", { contextId: retained.contextId, expression: "document", objectGroup: retained.group, returnByValue: false }, assertCurrent) as RemoteValue<never>;
      if (document.exceptionDetails || !document.result?.objectId) throw unavailable();
      documentId = document.result.objectId;
      assertCurrent();
      // This is the final awaited check before the caller dispatches input. The temporary document handle is released
      // after that input, so neither cleanup nor another asynchronous identity read can stale the checked point.
      const resolved = await session.send("Runtime.callFunctionOn", { objectId: retained.objectId, functionDeclaration: RESOLVE_NODE,
        arguments: [{ value: index }, { objectId: documentId }], returnByValue: true }, assertCurrent) as RemoteValue<{ x: number; y: number; label: string } | null>;
      assertCurrent();
      if (resolved.exceptionDetails || !resolved.result?.value) throw unavailable();
      return { ...resolved.result.value, session: retained.session, assertCurrent,
        async release() { await session.send("Runtime.releaseObject", { objectId: documentId }).catch(() => undefined); } };
    } catch (error) {
      if (documentId) await retained.session.send("Runtime.releaseObject", { objectId: documentId }).catch(() => undefined);
      throw error;
    }
  }
}
