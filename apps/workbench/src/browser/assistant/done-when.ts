import { workApiPath } from "./stage.js";
import type { createLayout } from "./strip.js";
import type { Api, Host, ReadText, Selection, Session, View } from "./types.js";
import { atRest } from "./work-objects.js";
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

  // A revision means the save succeeded but its snapshot may not have reached the live conversation yet.
  type Edit = { words: string; state: "typing" | "saving" | "failed" | number; pending?: Promise<void>; forRun?: string };
  // Null keeps only the fact that the person edited here, ahead of any late first-message handoff.
  const edits = new Map<string, Edit | null>();
  const here = () => session.curId ?? newDraftKey();
  let shown: string | undefined = here();
  const allOver = () => { const tasks = verified(session.board) ? boardOf(session.board)?.tasks : undefined; return Boolean(tasks?.length && tasks.every(task => OVER.has(task.state))); };

  const paint = () => {
    if (!box || !field) return;
    const at = here(), view = session.view?.work.work_id === session.curId ? session.view : null;
    const kept = session.curId === null ? targeting.nextDoneWhen.words() : view?.done_when;
    let edit = edits.get(at);
    if (shown !== at) {
      // Switching by keyboard need not blur the field. Retry the latest unsaved words on departure and return.
      if (shown) {
        const previous = edits.get(shown);
        if (previous) { previous.forRun = undefined; void keep(shown); }
      }
      shown = kept === undefined ? undefined : at;
      if (shown && edit?.state === "failed") void keep(at);
    }
    if (typeof edit?.state === "number" && view && view.work.revision >= edit.state) {
      edits.set(at, null); edit = null;
    }
    const words = shown === undefined ? undefined : edit?.words ?? kept;
    box.hidden = words === undefined;
    if (note) { note.hidden = edit?.state !== "failed"; note.textContent = note.hidden ? "" : readText("workbench.assistant-done-when.unsaved"); }
    if (words !== undefined && field.value !== words) { field.value = words; window.molisFit?.(field); }
  };
  const save = async (of: string, edit: Edit) => {
    const current = () => !signal.aborted && edits.get(of) === edit;
    if (!current()) return;
    const view = await api<View>(workApiPath(of, "/done-when"), "POST", { done_when: edit.words });
    if (!current()) return;
    edit.state = view.work.revision;
    if (!adoptView(of, view)) { edits.set(of, null); if (session.curId === of) paint(); return; }
    paint();
    const now = session.view, run = edit.forRun;
    if (!run || session.curId !== of || now?.work.work_id !== of || now.work.revision > view.work.revision || now.rounds.at(-1)?.run_id !== run
      || view.rounds.at(-1)?.run_id !== run || !view.done_when || view.done_when !== edit.words.trim()) return;
    if (["completed", "failed"].includes(view.work.state) && atRest(view) && allOver()) {
      void api("/send", "POST", { work_id: of, request_id: crypto.randomUUID(), written_by: "page", goes_on_run: run,
        only_if_last: true, text: readText("workbench.assistant-done-when.look") }).catch(() => {
        if (!signal.aborted) host.showToast?.(readText("workbench.assistant-done-when.review-unconfirmed"), true);
      });
    }
  };
  const keep = (of: string) => {
    const edit = edits.get(of);
    if (!edit || (edit.state !== "typing" && edit.state !== "failed")) return;
    edit.state = "saving";
    const write = () => save(of, edit);
    edit.pending = (edit.pending ? edit.pending.then(write) : write()).catch(error => {
      if (signal.aborted || edits.get(of) !== edit) return;
      if (edit.state === "saving") edit.state = "failed";
      if (session.curId === of) { paint(); host.showToast?.(error); }
    });
    return edit.pending;
  };
  const change = (of: string, words: string) => {
    // Wait only for this conversation. A newer edit supersedes even a queued clear or the same words retyped.
    const forRun = session.view?.work.work_id === of ? session.view.rounds.at(-1)?.run_id : undefined;
    edits.set(of, { words, state: "typing", pending: edits.get(of)?.pending, forRun });
  };
  field?.addEventListener("input", () => {
    if (session.curId === null) targeting.nextDoneWhen.write(field.value);
    else change(session.curId, field.value);
    if (note) note.hidden = true;
  }, { signal });
  field?.addEventListener("change", () => { if (session.curId) void keep(session.curId); }, { signal });
  /** From the board's own line: the field, wherever 信息 is. */
  const open = () => {
    if (!layout.sideOpen()) layout.setSide(true);
    field?.scrollIntoView({ block: "nearest" }); field?.focus();
  };
  /** The conversation the words were typed for has begun meanwhile. The person may still be in the field. */
  const write = (of: string, words: string) => {
    if (edits.has(of)) return;
    change(of, words);
    return keep(of);
  };
  return { paint, open, write };
}
