import { workApiPath } from "./stage.js";
import type { createLayout } from "./strip.js";
import type { Api, Host, ReadText, Selection, Session, View } from "./types.js";
import { atRest, goOnRequest } from "./work-objects.js";
import { boardOf, verified } from "./work-stream.js";

interface DoneWhenOptions {
  island: HTMLElement; session: Session; targeting: Selection; newDraftKey: () => string; api: Api; readText: ReadText; host: Host;
  adoptView: (id: string, view: View) => boolean; layout: Pick<ReturnType<typeof createLayout>, "sideOpen" | "setSide">;
  signal: AbortSignal;
}

/**
 * What counts as done in a conversation not begun yet, kept beside the message not sent yet: each place that has one (`slot`: a project, an event
 * of it) has its own words, and no other place shows them.
 */
export function createNextDoneWhen(slot: () => string) {
  const places = new Map<string, { words: string; leaving?: boolean }>();
  return {
    words: () => places.get(slot())?.words ?? "",
    write(words: string) { const doneWhen = places.get(slot()); if (doneWhen) doneWhen.words = words; else places.set(slot(), { words }); },
    /** The first message leaves with them. What is typed until it is known what became of it goes after it. */
    leave() {
      const at = slot(), doneWhen = places.get(at) ?? { words: "" };
      doneWhen.leaving = true; places.set(at, doneWhen);
      return {
        words: () => doneWhen.words,
        given() { if (places.get(at) === doneWhen) places.delete(at); },
        /** It did not leave after all: the words stand where they were typed again, unless others were written there since. */
        back() { doneWhen.leaving = false; if (!places.has(at)) places.set(at, doneWhen); },
      };
    },
    /** Another conversation is begun: those of a message on its way are that one's. Those of a message not sent yet stay with it. */
    another() { for (const [at, { leaving }] of places) if (leaving) places.delete(at); },
  };
}

const OVER = new Set<string>(["done", "failed", "skipped"]);

/**
 * 「完成条件」 in 信息 (decision 129): one line that may stay empty, for the conversation in front or the one the next message starts. It is kept
 * as the person leaves it. Written when every step was already over, the Assistant looks at once whether something is still missing.
 */
export function createDoneWhen({ island, session, targeting, newDraftKey, api, readText, host, adoptView, layout, signal }: DoneWhenOptions) {
  const box = island.querySelector<HTMLElement>("[data-info-done-when]"), field = box?.querySelector("textarea");
  /** What the person has in the field and is not kept yet, and for which conversation. `sent`: it is on its way. */
  let typed: { readonly of: string | null; readonly at: string; readonly words: string; sent?: boolean } | undefined;
  /** What could not be kept before the person went to another conversation, by the one it was typed for: it stands there again as they come back. */
  const unsaved = new Map<string, string>();
  const here = () => session.curId ?? newDraftKey();
  /** Undefined: this conversation keeps none, or it is not read yet. */
  const kept = () => session.curId === null ? targeting.nextDoneWhen.words() : session.view?.work.work_id === session.curId ? session.view.done_when : undefined;
  const allOver = () => { const tasks = verified(session.board) ? boardOf(session.board)?.tasks : undefined; return Boolean(tasks?.length && tasks.every(task => OVER.has(task.state))); };
  const paint = () => {
    if (!box || !field) return;
    // Another conversation came to the front with the field never left: what stands in it is the last one's.
    if (typed && typed.at !== here()) { const left = typed; typed = undefined; void keep(left); }
    const now = kept(), back = now === undefined || typed || session.curId === null ? undefined : unsaved.get(session.curId);
    if (back !== undefined) {
      unsaved.delete(session.curId!);
      typed = { of: session.curId, at: here(), words: back }; field.value = back; window.molisFit?.(field);
      void keep(typed);
    }
    box.hidden = now === undefined && !typed;
    if (now !== undefined && !typed && field.value !== now) { field.value = now; window.molisFit?.(field); }
  };
  const keep = async (entry: NonNullable<typeof typed>) => {
    const { of, words } = entry;
    if (of === null) { if (typed === entry) typed = undefined; return; }
    if (entry.sent) return;
    entry.sent = true;
    let view: View;
    try { view = await api<View>(workApiPath(of, "/done-when"), "POST", { done_when: words }); }
    catch (error) {
      entry.sent = false;
      // Still in the field, or typed over there since, it is not lost.
      if (typed?.of !== of) unsaved.set(of, words);
      host.showToast?.(error);
      return;
    }
    // Kept from here on: a look that could not be asked for leaves nothing to keep again.
    try {
      if (typed === entry) typed = undefined;
      if (!adoptView(of, view)) return;
      paint();
      if (view.done_when && ["completed", "failed"].includes(view.work.state) && atRest(view) && allOver()) await api("/send", "POST", goOnRequest(session, readText("workbench.assistant-done-when.look")));
    } catch (error) { host.showToast?.(error); }
  };
  field?.addEventListener("input", () => {
    typed = { of: session.curId, at: here(), words: field.value };
    if (session.curId === null) targeting.nextDoneWhen.write(field.value);
  }, { signal });
  field?.addEventListener("change", () => { if (typed) void keep(typed); }, { signal });
  /** From the board's own line: the field, wherever 信息 is. */
  const open = () => {
    if (!layout.sideOpen()) layout.setSide(true);
    field?.scrollIntoView({ block: "nearest" }); field?.focus();
  };
  /** The conversation the words were typed for has begun meanwhile. The person may still be in the field. */
  const write = (of: string, words: string) => {
    const entry = { of, at: of, words };
    if (typed?.of === null && typed.words === words) typed = entry;
    return keep(entry);
  };
  return { paint, open, write };
}
