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
  const note = box?.ownerDocument.createElement("p");
  if (box && note) { note.hidden = true; note.setAttribute("role", "status"); box.append(note); }

  interface Edit { of: string; words: string; left?: boolean; failed?: boolean; confirmed?: number }
  const edits = new Map<string, Edit>(), saves = new Map<string, Promise<void>>();
  // A first-message receipt can arrive after the new conversation was already opened and edited.
  const edited = new Set<string>();
  const here = () => session.curId ?? newDraftKey();
  let shown = here(), typing: Edit | undefined;
  const allOver = () => { const tasks = verified(session.board) ? boardOf(session.board)?.tasks : undefined; return Boolean(tasks?.length && tasks.every(task => OVER.has(task.state))); };

  const finish = () => {
    const entry = typing; typing = undefined;
    if (entry) void keep(entry);
  };
  const paint = () => {
    if (!box || !field) return;
    if (shown !== here()) {
      const previous = edits.get(shown);
      if (previous) previous.left = true;
      shown = here();
      finish(); // Keyboard navigation may switch conversations without blurring the field.
    }
    const view = session.view?.work.work_id === session.curId ? session.view : null;
    let local = edits.get(shown);
    // The subscription can still be showing a snapshot from before our successful save.
    if (local?.confirmed !== undefined && view && view.work.revision >= local.confirmed) {
      edits.delete(shown); local = undefined;
    }
    const kept = session.curId === null ? targeting.nextDoneWhen.words() : view?.done_when;
    box.hidden = kept === undefined && (!local || !!view);
    const words = local?.words ?? kept ?? "";
    if (field.value !== words) { field.value = words; window.molisFit?.(field); }
    if (note) { note.hidden = !local?.failed; note.textContent = local?.failed ? readText("workbench.assistant-done-when.unsaved") : ""; }
  };
  const save = async (entry: Edit) => {
    const { of, words } = entry;
    const current = () => edits.get(of) === entry && !signal.aborted;
    if (!current()) return;
    if (session.curId !== of) entry.left = true;
    let view: View;
    try {
      view = await api<View>(workApiPath(of, "/done-when"), "POST", { done_when: words });
    } catch (error) {
      if (current()) { entry.failed = true; if (session.curId === of) { paint(); host.showToast?.(error); } }
      return;
    }
    if (!current()) return;
    entry.confirmed = view.work.revision;
    if (!adoptView(of, view)) { edits.delete(of); if (session.curId === of) paint(); return; }
    paint();
    const now = session.view;
    if (entry.left || session.curId !== of || now?.work.work_id !== of || now.work.revision > view.work.revision
      || now.rounds.at(-1)?.run_id !== view.rounds.at(-1)?.run_id || !view.done_when || view.done_when !== words.trim()
      || !["completed", "failed"].includes(view.work.state) || !atRest(view) || !allOver()) return;
    // Review is a separate request. Its failure cannot undo or retry an already confirmed save.
    void api("/send", "POST", goOnRequest(session, readText("workbench.assistant-done-when.look"))).catch(() => {
      if (!signal.aborted) host.showToast?.(readText("workbench.assistant-done-when.review-unconfirmed"), true);
    });
  };
  const keep = (entry: Edit) => {
    const prior = saves.get(entry.of) ?? Promise.resolve();
    const pending = prior.then(() => save(entry)).finally(() => {
      if (saves.get(entry.of) === pending) saves.delete(entry.of);
    });
    saves.set(entry.of, pending);
    return pending;
  };
  field?.addEventListener("input", () => {
    if (session.curId === null) { targeting.nextDoneWhen.write(field.value); return; }
    edited.add(session.curId);
    typing = { of: session.curId, words: field.value };
    edits.set(typing.of, typing);
    if (note) note.hidden = true;
  }, { signal });
  field?.addEventListener("change", finish, { signal });
  /** From the board's own line: the field, wherever 信息 is. */
  const open = () => {
    if (!layout.sideOpen()) layout.setSide(true);
    field?.scrollIntoView({ block: "nearest" }); field?.focus();
  };
  /** The conversation the words were typed for has begun meanwhile. The person may still be in the field. */
  const write = (of: string, words: string) => {
    if (edited.has(of)) return Promise.resolve();
    const entry = { of, words };
    edits.set(of, entry);
    return keep(entry);
  };
  return { paint, open, write };
}
