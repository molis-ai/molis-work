import type { AssistantActivity, AssistantMemoryChange } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryForgetting } from "@molis-ai/molis-work-contracts/services/memory";
import { MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { escapeHtml, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { openSide } from "../memory/open.js";
import type { Host, Session, View } from "./types.js";
import { workRoute } from "./work-stream.js";

const say: typeof globalThis.t.text = (key, args) => globalThis.t.text(key, args);
const KEPT = new Set(["kept", "auto_kept"]), CHANGED = new Set([...KEPT, "replaced", "auto_replaced"]);
/** Taken back under an answer: the memory is forgotten, and until its minute is over the same line brings it back. */
const forgotten = new Map<string, { forget_id: string; until: number }>();
export const mayComeBack = (change: AssistantMemoryChange) => (forgotten.get(change.change_id)?.until ?? 0) > Date.now();
const button = (label: string, act: string, id: string, variant: "secondary" | "ghost" = "secondary") => renderButton({ label, size: "sm", variant, attrs: { "data-memory-ack": act, "data-memory-change": id } });

/** Under the answer that kept something the person asked to have remembered: where it is used, and the way to widen that or take it back (116-3). */
export function memoryAck(activity: readonly AssistantActivity[], view: Pick<View, "memory_changes" | "work"> | null | undefined, project: string | undefined): string {
  return activity.flatMap(step => {
    const change = step.verb === "memory-keep" && step.memory_id ? view?.memory_changes?.find(one => one.memory_id === step.memory_id && CHANGED.has(one.kind)) : undefined;
    if (!change) return [];
    const back = mayComeBack(change);
    if (back || change.state === "undone" || change.now === null) return [`<div class="memory-ack"><span>${escapeHtml(say("workbench.memory-page.ack-undone"))}</span>${back ? button(say("workbench.memory-page.ack-again"), "again", change.change_id, "ghost") : ""}</div>`];
    const { now = change.spaces, change_id } = change, everywhere = now.includes(MEMORY_EVERYWHERE);
    const where = everywhere ? say("workbench.memory-page.ack-everywhere") : now.includes(PERSONAL_SPACE_PROJECT_ID) ? say("workbench.memory-page.ack-personal")
      : project && now.length === 1 && now[0] === view?.work.scope.project_id ? say("workbench.memory-page.ack-project", { project }) : say("workbench.memory-page.ack-projects", { count: now.length });
    return [`<div class="memory-ack"><span>${escapeHtml(where)}</span>${button(say("workbench.memory-page.ack-show"), "show", change_id)}${everywhere ? "" : button(say("workbench.memory-page.ack-everywhere-do"), "everywhere", change_id)}${KEPT.has(change.kind) || change.undoable ? button(say("common.control.undo"), "undo", change_id, "ghost") : ""}</div>`];
  }).join("");
}

interface Ports { session: Session; host: Pick<Host, "route">; reload(): Promise<void> }
export function memoryAnswers({ session, host, reload: reread }: Ports) {
  /** Notify all memory views, but only reread the conversation where the person pressed the button. */
  const reload = async (work: Session["curId"]) => {
    document.dispatchEvent(new CustomEvent("molis-work:memory-changed", { detail: {} }));
    if (!session.signal.aborted && session.curId === work) await reread();
  };
  const post = (path: string, body: object = {}) => molisWorkRequest(workRoute(session.view!.work.scope.project_id, session, host.route, "/api/memory" + path), { body: { ...body, operation_id: crypto.randomUUID() } });
  const pending = new Set<string>();
  /** What was just kept is forgotten, with a minute to think again; what replaced an older one goes back to it. */
  const takeBack = async (change: AssistantMemoryChange) => {
    const work = session.curId, id = change.change_id;
    if (!KEPT.has(change.kind)) { await post(`/changes/${encodeURIComponent(id)}/undo`); await reload(work); return; }
    // The same change has an action under the answer and in the summary.
    if (pending.has(id) || mayComeBack(change)) return;
    pending.add(id);
    try {
      const { forget_id, until } = await post("/forget", { memory_ids: [change.memory_id] }) as MemoryForgetting;
      const receipt = { forget_id, until: Date.parse(until) };
      forgotten.set(id, receipt);
      window.setTimeout(() => {
        if (forgotten.get(id) !== receipt) return;
        forgotten.delete(id);
        void reload(work);
      }, Math.max(0, receipt.until - Date.now()));
    } finally { pending.delete(id); }
    await reload(work);
  };
  const keepAfterAll = async (change: AssistantMemoryChange) => {
    const work = session.curId, one = forgotten.get(change.change_id);
    if (!one || pending.has(one.forget_id)) return;
    pending.add(one.forget_id);
    try { await post(`/forget/${encodeURIComponent(one.forget_id)}/undo`); }
    finally { pending.delete(one.forget_id); }
    if (forgotten.get(change.change_id) === one) forgotten.delete(change.change_id);
    await reload(work);
  };
  return { takeBack, keepAfterAll, listen(root: HTMLElement, signal: AbortSignal): void {
    // Changed on the memory page or in the block beside the conversation, the line under the answer says what is so now.
    document.addEventListener("molis-work:memory-changed", event => { if ((event as CustomEvent<{ from?: string }>).detail?.from === "memory" && session.view?.memory_changes?.length) void reread(); }, { signal });
    root.addEventListener("click", event => {
      const pressed = (event.target as Element).closest<HTMLButtonElement>("[data-memory-ack]"), change = pressed && session.view?.memory_changes?.find(one => one.change_id === pressed.dataset.memoryChange);
      if (!pressed || !change?.memory_id) return;
      const memory_id = change.memory_id, act = pressed.dataset.memoryAck, work = session.curId;
      if (act === "show") { openSide({ view: "one", id: memory_id }); return; }
      pressed.disabled = true;
      void (act === "undo" ? takeBack(change) : act === "again" ? keepAfterAll(change) : post("/change", { memory_id, action: "spaces", spaces: [MEMORY_EVERYWHERE] }).then(() => reload(work)))
        .catch(error => { window.molisToast?.(molisWorkRequest.text(error), { tone: "error" }); }).finally(() => { pressed.disabled = false; });
    }, { signal });
  } };
}
