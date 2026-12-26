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
  const hidden = async ({ node: { backendNodeId }, frameId }: { node: DomNode; frameId: string }): Promise<boolean> => {
    try {
      const { object } = await ask("DOM.resolveNode", { backendNodeId, executionContextId: await worldOf(frameId) }) as { object?: { objectId?: string } };
      try {
        const { result } = await ask("Runtime.callFunctionOn", { objectId: object?.objectId, functionDeclaration: "function(){return getComputedStyle(this).visibility}", returnByValue: true }) as { result?: { value?: unknown } };
        return result?.value === "hidden" || result?.value === "collapse";
      } finally { if (object?.objectId) void session.cleanup("Runtime.releaseObject", { objectId: object.objectId }).catch(() => undefined); }
    } catch { session.assertCurrent(); return false; }
  };
  const places = new Map<number, CoverRect>();
  await Promise.all(toCover(root, mainFrame).map(async target => {
    const { backendNodeId } = target.node;
    const { quads } = await ask("DOM.getContentQuads", { backendNodeId }) as { quads?: number[][] };
    // None: not laid out, so not on the screen.
    if (!Array.isArray(quads) || !quads.length || await hidden(target)) return;
    places.set(backendNodeId, bounds(quads.flat()));
  }));
  return places;
}
