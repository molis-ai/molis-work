import { isLoopbackHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import { browserErrors } from "./errors.js";
import type { BrowserSurfaceSession } from "./surface-round.js";

/** Fields whose content no AI is shown: the same rule as the focus check of `surface-observation.ts`. */
export const SENSITIVE_AUTOCOMPLETE = "cc-|one-time-code";

/** In CSS pixels of the visible page. */
export interface CoverRect { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }

interface DomNode {
  readonly backendNodeId: number;
  readonly localName?: string;
  readonly attributes?: readonly string[];
  readonly children?: readonly DomNode[];
  readonly shadowRoots?: readonly DomNode[];
  readonly contentDocument?: DomNode;
  readonly frameId?: string;
  readonly documentURL?: string;
}

function isSensitive(node: DomNode): boolean {
  for (let at = 0; at + 1 < (node.attributes?.length ?? 0); at += 2) {
    const name = node.attributes![at]!.toLowerCase(), value = node.attributes![at + 1]!;
    if (name === "type" && node.localName === "input" && value.trim().toLowerCase() === "password") return true;
    if (name === "autocomplete" && new RegExp(SENSITIVE_AUTOCOMPLETE, "iu").test(value)) return true;
  }
  return false;
}

/** The sensitive fields of a page, and the frames whose content the browser keeps from us, each with the frame it stands in. */
function toCover(root: DomNode, mainFrame: string): { node: DomNode; frameId: string }[] {
  const found: { node: DomNode; frameId: string }[] = [], waiting = [{ node: root, frameId: mainFrame }];
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    const { node, frameId } = next;
    // A site of its own process is a frame with nothing in it here: what it holds cannot be told, so all of it is covered. The browser also
    // writes a frame's id on its `html`.
    if (isSensitive(node) || node.frameId && !node.contentDocument && node.localName !== "html") found.push(next);
    for (const child of [...node.children ?? [], ...node.shadowRoots ?? []]) waiting.push({ node: child, frameId });
    if (node.contentDocument) waiting.push({ node: node.contentDocument, frameId: node.frameId ?? frameId });
  }
  return found;
}

/** Whether a frame of the page, wherever it stands, shows what this computer does not serve. What the browser does not give is another site's. */
export async function framesOtherSites(session: BrowserSurfaceSession): Promise<boolean> {
  try {
    const { root } = await session.send("DOM.getDocument", { depth: -1, pierce: true }) as { root?: DomNode };
    session.assertCurrent();
    if (!root) throw browserErrors.load_failed("Page gave no document to look for frames in", { key: "workbench.browser.error.site-unconfirmed" });
    for (let waiting = [root], next = waiting.pop(); next; next = waiting.pop()) {
      if (next.frameId && next.localName && next.localName !== "html" && !next.contentDocument) return true;
      const inside = next.contentDocument;
      if (inside) {
        const address = inside.documentURL ?? "";
        if (!/^about:(?:blank|srcdoc)/u.test(address) && !(URL.canParse(address) && isLoopbackHostname(new URL(address).hostname))) return true;
        waiting.push(inside);
      }
      waiting.push(...next.children ?? [], ...next.shadowRoots ?? []);
    }
    return false;
  } finally { void session.cleanup("DOM.disable").catch(() => undefined); }
}

const bounds = (points: readonly number[]): CoverRect => {
  const xs = points.filter((_, at) => at % 2 === 0), ys = points.filter((_, at) => at % 2 === 1);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
};

/**
 * Where the fields no AI is shown are on the screen right now, by node. Read from the browser's own tree: it goes into closed shadow roots
 * and frames, which a script in the page cannot, and it leaves the page as it is. A field the page hides (`visibility`) shows nothing and
 * is left out, or a sign-in box waiting out of sight would black out what is in front of it. What cannot be told is covered; a page that cannot be read
 * is refused.
 */
export async function placesToCover(session: BrowserSurfaceSession): Promise<ReadonlyMap<number, CoverRect>> {
  const ask = async (method: string, params: Record<string, unknown>) => {
    const answer = await session.send(method, params);
    session.assertCurrent();
    return answer;
  };
  const tree = await ask("Page.getFrameTree", {}) as { frameTree?: { frame?: { id?: string } } };
  const { root } = await ask("DOM.getDocument", { depth: -1, pierce: true }) as { root?: DomNode };
  const mainFrame = tree.frameTree?.frame?.id;
  if (!root || !mainFrame) throw browserErrors.load_failed("Page gave no document to look for fields in", { key: "workbench.browser.error.mask-failed" });
  const worlds = new Map<string, Promise<unknown>>();
  const worldOf = (frameId: string) => {
    let world = worlds.get(frameId);
    if (!world) worlds.set(frameId, world = ask("Page.createIsolatedWorld", { frameId, worldName: "molis-surface-cover" }).then(answer => answer.executionContextId));
    return world;
  };
  /** Collect element children inside any shadow root (open or closed) nested beneath `node`, without crossing into nested documents. */
  const shadowElements = (rootNode: DomNode): DomNode[] => {
    const found: DomNode[] = [], waiting = [rootNode];
    for (let next = waiting.pop(); next; next = waiting.pop()) {
      for (const shadow of next.shadowRoots ?? []) {
        for (const child of shadow.children ?? []) {
          if (child.localName) found.push(child);
          waiting.push(child);
        }
      }
      for (const child of next.children ?? []) waiting.push(child);
    }
    return found;
  };
  const subtreeHidden = async (backendNodeId: number, frameId: string): Promise<boolean> => {
    try {
      const { object } = await ask("DOM.resolveNode", { backendNodeId, executionContextId: await worldOf(frameId) }) as { object?: { objectId?: string } };
      try {
        const { result } = await ask("Runtime.callFunctionOn", {
          objectId: object?.objectId,
          // CSS `visibility: hidden|collapse` can be overridden by a descendant declaring `visibility: visible`.
          functionDeclaration: "function(){const v=getComputedStyle(this).visibility;if(v!=='hidden'&&v!=='collapse')return false;for(const el of this.querySelectorAll('*')){const cv=getComputedStyle(el).visibility;if(cv!=='hidden'&&cv!=='collapse')return false;}return true;}",
          returnByValue: true,
        }) as { result?: { value?: unknown } };
        return result?.value === true;
      } finally { if (object?.objectId) void session.cleanup("Runtime.releaseObject", { objectId: object.objectId }).catch(() => undefined); }
    } catch { session.assertCurrent(); return false; }
  };
  const hidden = async ({ node, frameId }: { node: DomNode; frameId: string }): Promise<boolean> => {
    if (!await subtreeHidden(node.backendNodeId, frameId)) return false;
    for (const shadowChild of shadowElements(node)) {
      if (!await subtreeHidden(shadowChild.backendNodeId, frameId)) return false;
    }
    return true;
  };
  const places = new Map<number, CoverRect>();
  await Promise.all(toCover(root, mainFrame).map(async target => {
    const { backendNodeId } = target.node;
    const { quads } = await ask("DOM.getContentQuads", { backendNodeId }) as { quads?: number[][] };
    const isHidden = await hidden(target);
    if (isHidden) return;
    if (Array.isArray(quads) && quads.length) {
      places.set(backendNodeId, bounds(quads.flat()));
    }
    // If a `visibility: hidden` sensitive container holds `visibility: visible` descendants (which may overflow or be positioned outside the container),
    // also cover every visible element descendant's quads.
    const descendants: DomNode[] = [];
    const stack = [...(target.node.children ?? []), ...(target.node.shadowRoots ?? []).flatMap(shadow => shadow.children ?? [])];
    for (let next = stack.pop(); next; next = stack.pop()) {
      if (next.localName) descendants.push(next);
      for (const child of next.children ?? []) stack.push(child);
      for (const shadow of next.shadowRoots ?? []) for (const child of shadow.children ?? []) stack.push(child);
    }
    if (!descendants.length) return;
    for (const desc of descendants) {
      const { quads: descQuads } = await ask("DOM.getContentQuads", { backendNodeId: desc.backendNodeId }) as { quads?: number[][] };
      if (!Array.isArray(descQuads) || !descQuads.length || await subtreeHidden(desc.backendNodeId, target.frameId)) continue;
      places.set(desc.backendNodeId, bounds(descQuads.flat()));
    }
  }));
  return places;
}
