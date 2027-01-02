import type { PresentationBlockChoice } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { HomeBlock, SurfaceBlockRequest, SurfaceBlockResult } from "@molis-ai/molis-work-contracts/services/surface-composition";

export type HomeFigure = (SurfaceBlockResult & { stale?: true }) | {
  state: "loading"; owner_prefix: string; title: SurfaceBlockResult["title"]; choices: readonly PresentationBlockChoice[];
};

interface Request { id: string; block: SurfaceBlockRequest }
interface FigurePort {
  read(asked: readonly Request[]): Promise<Record<string, SurfaceBlockResult>>;
  temporary(error: unknown): boolean;
  redraw(): void;
}

/** Each visible figure owns its latest read. Hiding one, losing the page or choosing another series retires that read, even if the same choice comes back. */
export function createHomeFigures(port: FigurePort) {
  const values = new Map<string, HomeFigure>(), latest = new Map<string, Request>();
  const clear = () => { latest.clear(); values.clear(); };
  async function sync(blocks: readonly HomeBlock[], refresh?: (plugin: string, id: string) => boolean): Promise<void> {
    const visible = new Set<string>(), asked: Request[] = [];
    for (const block of blocks) {
      if (block.kind !== "figure" || block.hidden) continue;
      const { id, plugin_id, block_id, subject, choice } = block;
      visible.add(id);
      const old = latest.get(id)?.block;
      const same = old && old.plugin_id === plugin_id && old.block_id === block_id && old.subject?.kind === subject?.kind && old.subject?.id === subject?.id;
      if (same && old.choice === choice) {
        if (!refresh?.(plugin_id, id)) continue;
      } else {
        // Another column may still be chosen while this one loads. Only the choices, never the old figures, carry over.
        const prior = same ? values.get(id) : undefined;
        const choices = prior?.state === "ok" ? prior.answer.choices : prior?.state === "loading" ? prior.choices : undefined;
        if (choices && prior && "owner_prefix" in prior) values.set(id, { state: "loading", owner_prefix: prior.owner_prefix, title: prior.title, choices });
        else values.delete(id);
      }
      const request = { id, block: { plugin_id, block_id, ...(subject ? { subject } : {}), ...(choice === undefined ? {} : { choice }) } };
      latest.set(id, request);
      asked.push(request);
    }
    for (const id of latest.keys()) if (!visible.has(id)) { latest.delete(id); values.delete(id); }
    if (!asked.length) return;
    let temporary = false;
    const answers = await port.read(asked).catch(error => { temporary = port.temporary(error); return undefined; });
    let changed = false;
    for (const request of asked) {
      const { id } = request;
      if (latest.get(id) !== request) continue;
      const previous = values.get(id);
      values.set(id, temporary && previous?.state === "ok" ? { ...previous, stale: true } : answers?.[id] ?? { state: "unreadable" });
      changed = true;
    }
    if (changed) port.redraw();
  }
  return { values, sync, clear };
}
