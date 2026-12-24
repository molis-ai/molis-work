import type { AssistantActivity, AssistantMemoryChange } from "@molis-ai/molis-work-contracts/services/assistant";
import { MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { escapeHtml, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { openSide } from "../memory/open.js";
import type { Host, Session, View } from "./types.js";
import { workRoute } from "./work-stream.js";

const say: typeof globalThis.t.text = (key, args) => globalThis.t.text(key, args);
const KEPT = new Set(["kept", "auto_kept"]), CHANGED = new Set([...KEPT, "replaced", "auto_replaced"]);
const button = (label: string, act: string, id: string, variant: "secondary" | "ghost" = "secondary") => renderButton({ label, size: "sm", variant, attrs: { "data-memory-ack": act, "data-memory-change": id } });

/** Under the answer that kept something the person asked to have remembered: where it is used, and the way to widen that or take it back (116-3). */
export function memoryAck(activity: readonly AssistantActivity[], view: Pick<View, "memory_changes" | "work"> | null | undefined, project: string | undefined): string {
  return activity.flatMap(step => {
    const change = step.verb === "memory-keep" && step.memory_id ? view?.memory_changes?.find(one => one.memory_id === step.memory_id && CHANGED.has(one.kind)) : undefined;
    if (!change) return [];
    if (change.state === "undone" || change.now === null) return [`<p class="memory-ack">${escapeHtml(say("workbench.memory-page.ack-undone"))}</p>`];
    const { now = change.spaces, change_id } = change, everywhere = now.includes(MEMORY_EVERYWHERE);
    const where = everywhere ? say("workbench.memory-page.ack-everywhere") : now.includes(PERSONAL_SPACE_PROJECT_ID) ? say("workbench.memory-page.ack-personal")
      : now.length === 1 && project ? say("workbench.memory-page.ack-project", { project }) : say("workbench.memory-page.ack-projects", { count: now.length });
    return [`<div class="memory-ack"><span>${escapeHtml(where)}</span>${button(say("workbench.memory-page.ack-show"), "show", change_id)}${everywhere ? "" : button(say("workbench.memory-page.ack-everywhere-do"), "everywhere", change_id)}${KEPT.has(change.kind) || change.undoable ? button(say("common.control.undo"), "undo", change_id, "ghost") : ""}</div>`];
  }).join("");
}

interface Ports { session: Session; host: Pick<Host, "route">; reload(): Promise<void> }
export function memoryAnswers({ session, host, reload }: Ports) {
  const post = (path: string, body: object = {}) => molisWorkRequest(workRoute(session.view!.work.scope.project_id, session, host.route, "/api/memory" + path), { body: { ...body, operation_id: crypto.randomUUID() } });
  /** What was just kept is forgotten, with a minute to think again; what replaced an older one goes back to it. */
  const takeBack = async (change: AssistantMemoryChange) => {
    if (!KEPT.has(change.kind)) { await post(`/changes/${encodeURIComponent(change.change_id)}/undo`); await reload(); return; }
    const { forget_id } = await post("/forget", { memory_ids: [change.memory_id] }) as { forget_id: string };
    await reload();
    window.molisToast?.(say("workbench.memory-page.forgotten-n", { count: 1 }), { undo: async () => { await post(`/forget/${encodeURIComponent(forget_id)}/undo`); await reload(); } });
  };
  return { takeBack, listen(root: HTMLElement, signal: AbortSignal): void {
    root.addEventListener("click", event => {
      const pressed = (event.target as Element).closest<HTMLButtonElement>("[data-memory-ack]"), change = pressed && session.view?.memory_changes?.find(one => one.change_id === pressed.dataset.memoryChange);
      if (!pressed || !change?.memory_id) return;
      const memory_id = change.memory_id, act = pressed.dataset.memoryAck;
      if (act === "show") { openSide({ view: "one", id: memory_id }); return; }
      pressed.disabled = true;
      void (act === "undo" ? takeBack(change) : post("/change", { memory_id, action: "spaces", spaces: [MEMORY_EVERYWHERE] }).then(reload))
        .catch(error => { window.molisToast?.(molisWorkRequest.text(error), { tone: "error" }); }).finally(() => { pressed.disabled = false; });
    }, { signal });
  } };
}
