import { MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { MemoryForgetting, MemoryKept, MemoryKeptHere } from "@molis-ai/molis-work-contracts/services/memory";
import { paintReading } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import type { MemoryNotedAbout } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { escapeHtml, renderButton, renderProcessLine } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * 「已记录…」 (116-4): what a conversation kept in the person's memory since they last spoke, said once under the latest answer, by the same
 * folded line as what a turn did. Opened, each says where it is used, and is widened or taken back there. The Assistant's page and every
 * plugin's conversation draw it from here.
 */
const say: typeof globalThis.t.text = (key, args) => globalThis.t.text(key, args);
const KEPT = new Set(["kept", "auto_kept"]), SAID = new Set([...KEPT, "replaced", "auto_replaced"]);
/** Taken back under an answer: the memory is forgotten, and until its minute is over the same line brings it back. */
const forgotten = new Map<string, { forget_id: string; until: number }>();
export const mayComeBack = (change: MemoryKept) => (forgotten.get(change.change_id)?.until ?? 0) > Date.now();
const gone = (change: MemoryKept) => mayComeBack(change) || change.state === "undone" || change.now === null;

/** Where the conversation is, by name: a memory used only there says so by that name. */
type NotedPlace = { [Key in keyof MemoryKeptHere["place"]]: MemoryKeptHere["place"][Key] | undefined };

/** What was kept from `since` on, one for each memory, in the order it was. The next message the person sends begins anew. */
export function keptSince(kept: readonly MemoryKept[], since: string): MemoryKept[] {
  const last = new Map<string, MemoryKept>();
  for (const one of kept) if (one.memory_id && SAID.has(one.kind) && one.at >= since && !last.has(one.memory_id)) last.set(one.memory_id, one);
  return [...last.values()].reverse();
}

function placeWords({ now, spaces }: MemoryKept, place: NotedPlace): string {
  const used = now ?? spaces;
  return used.includes(MEMORY_EVERYWHERE) ? say("workbench.memory-page.ack-everywhere") : used.includes(PERSONAL_SPACE_PROJECT_ID) ? say("workbench.memory-page.ack-personal")
    : place.title && used.length === 1 && used[0] === place.project_id ? say("workbench.memory-page.ack-project", { project: place.title }) : say("workbench.memory-page.ack-projects", { count: used.length });
}

/** The line, and behind it each memory with what can be done about it. Nothing kept draws nothing. */
export function notedLine(kept: readonly MemoryKept[], place: NotedPlace): string {
  if (!kept.length) return "";
  const button = (label: string, act: string, { change_id }: MemoryKept, variant: "secondary" | "ghost" = "secondary") => renderButton({ label, size: "sm", variant, attrs: { "data-memory-noted": act, "data-memory-change": change_id } });
  const words = (one: MemoryKept) => one.text || say("common.text.unavailable"), here = kept.filter(one => !gone(one));
  const text = !here.length ? say("workbench.memory-page.noted-undone") : kept.length > 1 ? say("workbench.memory-page.noted-n", { count: here.length }) : say("workbench.memory-page.noted-one", { text: words(here[0]!) });
  return renderProcessLine({ state: "ended", text, attrs: { "data-reading-key": "noted" }, steps: kept.map(one => {
    const widened = (one.now ?? one.spaces).includes(MEMORY_EVERYWHERE);
    const detail = gone(one) ? `<span>${escapeHtml(say("workbench.memory-page.ack-undone"))}</span>${mayComeBack(one) ? button(say("workbench.memory-page.ack-again"), "again", one) : ""}`
      : `<span>${escapeHtml(placeWords(one, place))}</span>${widened ? "" : button(say("workbench.memory-page.ack-everywhere-do"), "everywhere", one)}${KEPT.has(one.kind) || one.undoable ? button(say("common.control.undo"), "undo", one, "ghost") : ""}`;
    return { icon: "sparkles", text: words(one), detail: `<div class="memory-noted">${detail}</div>`, attrs: { "data-reading-key": one.change_id } };
  }) });
}

interface NotedPorts {
  /** Asks the memory service, by its path from `/api/memory` on. */
  post(path: string, body: object): Promise<unknown>;
  find(changeId: string): MemoryKept | undefined;
  /** Reads what was kept anew, and draws the line again. */
  reload(): Promise<void>;
}
export function notedAnswers({ post, find, reload: reread }: NotedPorts) {
  /** The conversation reads again, and whatever else shows memories. */
  const reload = async () => { document.dispatchEvent(new CustomEvent("molis-work:memory-changed", { detail: {} })); await reread(); };
  const ask = (path: string, body: object = {}) => post(path, { ...body, operation_id: crypto.randomUUID() });
  /** What was just kept is forgotten, with a minute to think again; what replaced an older one goes back to it. */
  const takeBack = async (change: MemoryKept) => {
    if (!KEPT.has(change.kind)) { await ask(`/changes/${encodeURIComponent(change.change_id)}/undo`); await reload(); return; }
    const { forget_id, until } = await ask("/forget", { memory_ids: [change.memory_id] }) as MemoryForgetting, over = Date.parse(until);
    forgotten.set(change.change_id, { forget_id, until: over });
    window.setTimeout(() => { forgotten.delete(change.change_id); void reload(); }, Math.max(0, over - Date.now()));
    await reload();
  };
  const keepAfterAll = async (change: MemoryKept) => {
    const one = forgotten.get(change.change_id);
    if (!one) return;
    await ask(`/forget/${encodeURIComponent(one.forget_id)}/undo`);
    forgotten.delete(change.change_id);
    await reload();
  };
  return { takeBack, keepAfterAll, listen(root: HTMLElement, signal?: AbortSignal): void {
    root.addEventListener("click", event => {
      const pressed = (event.target as Element).closest<HTMLButtonElement>("[data-memory-noted]"), change = pressed && find(pressed.dataset.memoryChange!);
      if (!pressed || !change?.memory_id) return;
      const act = pressed.dataset.memoryNoted;
      pressed.disabled = true;
      void (act === "undo" ? takeBack(change) : act === "again" ? keepAfterAll(change) : ask("/change", { memory_id: change.memory_id, action: "spaces", spaces: [MEMORY_EVERYWHERE] }).then(reload))
        .catch(error => { window.molisToast?.(molisWorkRequest.text(error), { tone: "error" }); }).finally(() => { pressed.disabled = false; });
    }, signal ? { signal } : {});
  } };
}

/** The line in a plugin's conversation: the plugin says under which answer it stands, and the platform reads, draws and answers for it. */
export function mountNoted(slot: HTMLElement, reread: () => Promise<void>): (about: MemoryNotedAbout, read: MemoryKeptHere) => void {
  let shown: { about: MemoryNotedAbout; read: MemoryKeptHere } | undefined;
  notedAnswers({ reload: reread, find: id => shown?.read.kept.find(one => one.change_id === id),
    post: (path, body) => molisWorkRequest(`${shown!.about.session.project_id ? "/projects/" + encodeURIComponent(shown!.about.session.project_id) : ""}/api/memory${path}`, { body }) }).listen(slot);
  return (about, read) => {
    shown = { about, read };
    const line = notedLine(keptSince(read.kept, about.since), read.place);
    paintReading(slot, line);
    slot.hidden = !line;
  };
}
