import type { FrameScope } from "./types.js";

declare global {
  /** The page's one read of the declared search sources (`scripts/client/contextual-surfaces.ts`, run ahead of this bundle), shared with the context toolbar. */
  var molisWorkContextualSurfaces: ((address: string) => Promise<Record<string, { kind: string }>>) | undefined;
}

/**
 * Which surface opens objects of a kind, as the plugins declare it (their search sources: surface → the one kind it opens). A kind
 * that no surface or several surfaces claim is left out, so a page never gets a link that opens nothing or the wrong place.
 * The declarations are a project's: a page with no project open asks nothing (the read could only fail there). The read is the page's
 * own (BL-458): every frame it mounts and its context toolbar share it until a plugin is turned on or off.
 */
export async function subjectSurfaces(route: (path: string) => string, scope: FrameScope): Promise<Record<string, string>> {
  const read = globalThis.molisWorkContextualSurfaces;
  if (!document.body.dataset.projectId || !read) return {};
  try {
    const by = new Map<string, string[]>();
    for (const [surface, { kind }] of Object.entries(await read(route("/api/contextual/surfaces")))) by.set(kind, [...(by.get(kind) ?? []), surface]);
    return Object.fromEntries([...by].flatMap(([kind, surfaces]) => surfaces.length === 1 ? [[kind, surfaces[0]!]] : []));
  } catch {
    // A read the page could not make leaves its sources as text; it is asked again for the next page.
    return {};
  }
  finally { scope.assertCurrent(); }
}
