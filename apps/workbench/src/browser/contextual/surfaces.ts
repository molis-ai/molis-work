import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";

export type Surfaces = Record<string, { kind: string; plugin_id: string }>;
export type KnownSurfaces = () => Promise<Surfaces>;

/** One read per project address for both the toolbar and plugin frames (BL-458). */
export function sharedSurfaces() {
  const page = globalThis as { molisWorkRequest: UiRequest; molisWorkContextualSurfaces?: (address: string) => Promise<Surfaces> };
  if (page.molisWorkContextualSurfaces) return page.molisWorkContextualSurfaces;
  const reads = new Map<string, Promise<Surfaces>>();
  document.addEventListener("molis-work:plugins-changed", () => reads.clear());
  const read = (address: string) => {
    const kept = reads.get(address);
    if (kept) return kept;
    const pending = page.molisWorkRequest<{ surfaces: Surfaces }>(address).then(value => value?.surfaces || {});
    reads.set(address, pending);
    pending.catch(() => { if (reads.get(address) === pending) reads.delete(address); });
    return pending;
  };
  page.molisWorkContextualSurfaces = read;
  return read;
}
