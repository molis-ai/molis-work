/**
 * The page's one read of what the plugins declare as their search sources (`GET /api/contextual/surfaces`: surface → the kind it opens
 * and its plugin), shared by the context toolbar (`context-actions.ts`) and every plugin frame the page mounts (`browser/plugin-frame/subjects.ts`).
 * An expression: the first part of the document to run it makes the reader, the others take the same one. A read is kept per address
 * (a project's) until a plugin is turned on or off in this Home (`molis-work:plugins-changed`, from the shell's event stream), so the next
 * read sees it; a read that failed is not kept, and the next one asks again. Nothing polls.
 */
export const CONTEXTUAL_SURFACES_SCRIPT = String.raw`(globalThis.molisWorkContextualSurfaces ??= (() => {
    const reads = new Map();
    document.addEventListener("molis-work:plugins-changed", () => reads.clear());
    return (address) => {
      const kept = reads.get(address);
      if (kept) return kept;
      const read = molisWorkRequest(address).then((value) => value && value.surfaces || {});
      reads.set(address, read);
      read.catch(() => { if (reads.get(address) === read) reads.delete(address); });
      return read;
    };
  })())`;
