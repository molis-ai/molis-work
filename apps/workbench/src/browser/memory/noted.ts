import { MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantRound } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryForgetting, MemoryKept, MemoryKeptHere, MemorySessionTarget } from "@molis-ai/molis-work-contracts/services/memory";
import { paintReading } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { escapeHtml, renderButton, renderProcessLine } from "@molis-ai/molis-work-plugin-sdk/ui";
import { conversationPath } from "./open.js";

/**
 * 「已记录…」 (116-4): what a conversation kept in the person's memory since they last spoke, said once under the latest answer, by the same
 * folded line as what a turn did. Opened, each says where it is used, and is widened or taken back there. The Assistant's page and every
 * plugin's conversation draw it from here.
 */
const say: typeof globalThis.t.text = (key, args) => globalThis.t.text(key, args);
const KEPT = new Set(["kept", "auto_kept"]), SAID = new Set([...KEPT, "replaced", "auto_replaced"]);
/** Taken back under an answer: the memory is forgotten, and until its minute is over the same line brings it back. The service gives none of its words from then on, so they stay here. */
const forgotten = new Map<string, { forget_id: string; until: number; text: string }>();
export const mayComeBack = (change: MemoryKept) => (forgotten.get(change.change_id)?.until ?? 0) > Date.now();
const takenBack = (change: MemoryKept) => forgotten.has(change.change_id) || change.state === "undone";

/** Where the conversation is, by name: a memory used only there says so by that name. */
type NotedPlace = { [Key in keyof MemoryKeptHere["place"]]: MemoryKeptHere["place"][Key] | undefined };

/** Only the latest answer carries the line. Count back through any continuations to the person's own message. */
export function notedSince(rounds: readonly Pick<AssistantRound, "run_id" | "started_at" | "phase" | "written_by" | "goes_on">[], runId: string): string | undefined {
  const last = rounds.at(-1);
  if (last?.run_id !== runId || (last.phase !== "unknown" && !isTerminalOrReconcilingAgentPhase(last.phase))) return;
  let at = rounds.length - 1;
  while (at > 0 && (rounds[at]!.written_by || rounds[at]!.goes_on)) at--;
  return rounds[at]!.started_at;
}

/** One for each memory, in the order it was. One gone by other ways than this line (forgotten elsewhere, taken in by another) has nothing left to say. */
function oneEach(kept: readonly MemoryKept[]): MemoryKept[] {
  const last = new Map<string, MemoryKept>();
  for (const one of kept) {
    if (!one.memory_id || !SAID.has(one.kind) || one.now === null && !takenBack(one)) continue;
    // Changed again after it was kept and only that taken back: what it said before is what is kept.
    const later = last.get(one.memory_id);
    if (!later || takenBack(later) && !takenBack(one)) last.set(one.memory_id, one);
  }
  return [...last.values()].reverse();
}
/** What was kept from `since` on. What came of the night is told on a line of its own. */
export const keptSince = (kept: readonly MemoryKept[], since: string): MemoryKept[] => oneEach(kept.filter(one => !one.account && !one.night && one.at >= since));
/** What the night added, told once under the first answer after it. */
const addedAtNight = (kept: readonly MemoryKept[]): MemoryKept[] => oneEach(kept.filter(one => one.night));

function placeWords({ now, spaces }: MemoryKept, place: NotedPlace): string {
  const used = now ?? spaces;
  return used.includes(MEMORY_EVERYWHERE) ? say("workbench.memory-page.ack-everywhere") : used.includes(PERSONAL_SPACE_PROJECT_ID) ? say("workbench.memory-page.ack-personal")
    : place.title && used.length === 1 && used[0] === place.project_id ? say("workbench.memory-page.ack-project", { project: place.title }) : say("workbench.memory-page.ack-projects", { count: used.length });
}
/** What was kept, in its own words, or why they cannot be shown. */
const wordsOf = (one: MemoryKept): string => one.text || forgotten.get(one.change_id)?.text
  || say(one.text_expired ? "workbench.settings-memory.changed-since-its-text-not-kept" : one.text_unreadable ? "common.text.unavailable" : "workbench.settings-memory.since-deleted-its-text-not-kept");

/** Both lines under an answer: what was kept of what they just said, and what the night added before it. */
export const notedLines = (kept: readonly MemoryKept[], since: string, place: NotedPlace): string => notedLine(keptSince(kept, since), place) + notedLine(addedAtNight(kept), place, true);
/** One line, and behind it each memory with what can be done about it. Nothing kept draws nothing. */
export function notedLine(kept: readonly MemoryKept[], place: NotedPlace, night = false): string {
  if (!kept.length) return "";
  const button = (label: string, act: string, { change_id }: MemoryKept, variant: "secondary" | "ghost" = "secondary") => renderButton({ label, size: "sm", variant, attrs: { "data-memory-noted": act, "data-memory-change": change_id } });
  const here = kept.filter(one => !takenBack(one));
  // What replaced an older one and was taken back left the older one in force: then it is not said that nothing is kept.
  const text = !here.length ? say(kept.every(one => KEPT.has(one.kind)) ? "workbench.memory-page.noted-undone" : "workbench.memory-page.ack-undone")
    : kept.length > 1 ? night ? say("workbench.memory-page.noted-night-n", { count: here.length }) : say("workbench.memory-page.noted-n", { count: here.length })
      : night ? say("workbench.memory-page.noted-night-one", { text: wordsOf(here[0]!) }) : say("workbench.memory-page.noted-one", { text: wordsOf(here[0]!) });
  return renderProcessLine({ state: "ended", brief: true, text, attrs: { "data-reading-key": night ? "noted-night" : "noted" }, steps: kept.map(one => {
    const widened = (one.now ?? one.spaces).includes(MEMORY_EVERYWHERE);
    const detail = takenBack(one) ? `<span>${escapeHtml(say("workbench.memory-page.ack-undone"))}</span>${mayComeBack(one) ? button(say("workbench.memory-page.ack-again"), "again", one) : ""}`
      : `<span>${escapeHtml(placeWords(one, place))}</span>${widened ? "" : button(say("workbench.memory-page.ack-everywhere-do"), "everywhere", one)}${KEPT.has(one.kind) || one.undoable ? button(say("common.control.undo"), "undo", one, "ghost") : ""}`;
    return { icon: "sparkles", text: wordsOf(one), detail: `<div class="memory-noted">${detail}</div>`, attrs: { "data-reading-key": one.change_id } };
  }) });
}

interface NotedPorts {
  /** Asks the memory service, by its path from `/api/memory` on. */
  post(path: string, body: object): Promise<unknown>;
  conversation(): string | null | undefined;
  /** The local copy currently on screen. */
  kept(): MemoryKept[] | undefined;
  /** In the Assistant the night has its own copy, separate from the conversation snapshot. */
  nightly?(): MemoryKept[];
  /** Reads what was kept anew, and draws the line again. */
  reload(): Promise<void>;
  /** The person opened the line: what came under it is brought into view. By itself here, where the line does not scroll with what it stands in. */
  opened?(): void;
  signal?: AbortSignal;
}
/** Whether memories changed by other ways than this line's own (`mine`): on the memory page, in the block beside, or in this same line elsewhere on the page. */
export const changedElsewhere = (event: Event, mine: object): boolean => {
  const { from, noted } = (event as CustomEvent<{ from?: string; noted?: object }>).detail ?? {};
  return from === "memory" || noted !== undefined && noted !== mine;
};
export function notedAnswers({ post, conversation, kept, nightly, reload: reread, opened, signal: portSignal }: NotedPorts) {
  const mine = {}, pending = new Set<string>(), timers = new Map<string, number>();
  let disposed = Boolean(portSignal?.aborted);
  const clearTimer = (changeId: string) => {
    const id = timers.get(changeId);
    if (id !== undefined) { window.clearTimeout?.(id); timers.delete(changeId); }
  };
  const stop = () => {
    disposed = true;
    for (const id of timers.values()) window.clearTimeout?.(id);
    timers.clear();
  };
  const watchAbort = (signal?: AbortSignal) => {
    if (!signal) return;
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  };
  watchAbort(portSignal);
  const ask = (path: string, body: object = {}) => post(path, { ...body, operation_id: crypto.randomUUID() });
  // The same change is offered under the answer and in the summary. Reread only where it was pressed.
  const actOnce = async (id: string, write: (reload: (expired?: string) => Promise<void>) => Promise<unknown>) => {
    if (pending.has(id)) return;
    const work = conversation();
    const reload = async (expired?: string) => {
      if (disposed) return;
      document.dispatchEvent(new CustomEvent("molis-work:memory-changed", { detail: { noted: mine } }));
      if (!work || conversation() !== work) return;
      // A failed read must not bring the words or controls back from the last successful read.
      if (expired) for (const rows of [kept(), nightly?.()]) {
        if (rows) for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.memory_id === expired) rows.splice(i, 1);
      }
      await reread();
    };
    pending.add(id);
    try { await write(reload); }
    finally { pending.delete(id); }
    await reload();
  };
  /** What was just kept is forgotten, with a minute to think again; what replaced an older one goes back to it. */
  const takeBack = async (change: MemoryKept) => {
    const id = change.change_id, memory = change.memory_id;
    if (!memory || mayComeBack(change)) return;
    await actOnce(id, async reload => {
      if (!KEPT.has(change.kind)) return ask(`/changes/${encodeURIComponent(id)}/undo`);
      const { forget_id, until } = await ask("/forget", { memory_ids: [memory] }) as MemoryForgetting;
      const receipt = { forget_id, until: Date.parse(until), text: change.text };
      forgotten.set(id, receipt);
      clearTimer(id);
      if (disposed) return;
      const timer = window.setTimeout(() => {
        if (disposed || forgotten.get(id) !== receipt) return;
        timers.delete(id);
        forgotten.delete(id);
        void reload(memory).catch(() => undefined);
      }, Math.max(0, receipt.until - Date.now()));
      timers.set(id, timer);
    });
  };
  const keepAfterAll = async (change: MemoryKept) => {
    const one = forgotten.get(change.change_id);
    if (!one) return;
    await actOnce(one.forget_id, async () => {
      await ask(`/forget/${encodeURIComponent(one.forget_id)}/undo`);
      if (forgotten.get(change.change_id) !== one) return;
      clearTimer(change.change_id);
      forgotten.delete(change.change_id);
    });
  };
  return { mine, takeBack, keepAfterAll, listen(root: HTMLElement, signal: AbortSignal): void {
    watchAbort(signal);
    root.addEventListener("toggle", event => {
      const line = event.target as HTMLDetailsElement;
      if (!line.open || !line.closest('[data-reading-key="noted"], [data-reading-key="noted-night"]')) return;
      if (opened) opened(); else line.scrollIntoView({ block: "nearest" });
    }, { signal, capture: true });
    root.addEventListener("click", event => {
      const pressed = (event.target as Element).closest<HTMLButtonElement>("[data-memory-noted]");
      if (!pressed) return;
      const matches = (row: MemoryKept) => row.change_id === pressed.dataset.memoryChange;
      const change = kept()?.find(matches) ?? nightly?.().find(matches);
      if (!change?.memory_id) return;
      const act = pressed.dataset.memoryNoted;
      pressed.disabled = true;
      void (act === "undo" ? takeBack(change) : act === "again" ? keepAfterAll(change) : actOnce(change.change_id, () => ask("/change", { memory_id: change.memory_id, action: "spaces", spaces: [MEMORY_EVERYWHERE] })))
        .catch(error => { window.molisToast?.(molisWorkRequest.text(error), { tone: "error" }); }).finally(() => { pressed.disabled = false; });
    }, { signal });
  } };
}

/**
 * The line of one plugin's conversation, in a place of the shell's own: read anew each time it is asked for, and when memories change elsewhere on
 * the page. Not read just now, what stands there stays as it was; only a press of the person's own is told that its outcome could not be read back.
 */
export function mountNoted(place: HTMLElement, signal: AbortSignal, opened: () => void): (about: { session: MemorySessionTarget; since: string }) => Promise<void> {
  let about: { session: MemorySessionTarget; since: string } | undefined, read: MemoryKeptHere | undefined, asked = 0;
  const draw = () => { if (!signal.aborted && about && read) paintReading(place, notedLines(read.kept, about.since, read.place)); };
  const reread = async () => {
    if (!about) return;
    const mine = ++asked, found = await molisWorkRequest<MemoryKeptHere>(conversationPath(about.session, "kept", about.since), { signal });
    if (mine === asked && !signal.aborted) { read = found; draw(); }
  };
  const answers = notedAnswers({ opened, signal, conversation: () => about?.session.id, kept: () => read?.kept, reload: () => { draw(); return reread(); },
    post: (path, body) => molisWorkRequest(`${about!.session.project_id ? "/projects/" + encodeURIComponent(about!.session.project_id) : ""}/api/memory${path}`, { body }) });
  answers.listen(place, signal);
  document.addEventListener("molis-work:memory-changed", event => { if (changedElsewhere(event, answers.mine)) void reread().catch(() => undefined); }, { signal });
  return async next => {
    // Another conversation, or the person's next message: what was said of the last answer is not said of this one.
    if (about && (about.session.id !== next.session.id || about.since !== next.since)) { read = undefined; paintReading(place, ""); }
    about = next;
    await reread().catch(() => undefined);
  };
}
