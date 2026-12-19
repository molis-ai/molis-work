import { askFolder } from "./folders.js";
import { folderQuestion, type AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { keepDraft, saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import type { InteractionClient, InteractionClientHost, InteractionValues } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { questionDraft } from "./drafts.js";
import { questionKey } from "./receipts.js";
import { el } from "./stage.js";
import type { RecordElement } from "./step-row.js";
import type { Api, Host, Problem, Question, ReadText, Round, Session, View } from "./types.js";
import { workUrl } from "./work-stream.js";

interface Options {
  session: Session;
  api: Api;
  host: Host;
  readText: ReadText;
  drawn(card: RecordElement, html: string, handlers: InteractionClientHost, key: string): InteractionClient;
  reaskQuestion(work: AssistantWork, round: Round, question: Question): Promise<void>;
  showError(error: unknown): void;
  adoptView(id: string, view: View, surfaceProblem?: boolean): boolean;
  poll(): void;
}

/** One editor per mounted question. Both typing on its card and moving a
 * line from the composer save the same values, never an implicit answer. */
export function questionEditors({ session, api, host, readText, drawn, reaskQuestion, showError, adoptView, poll }: Options) {
  const questions = new Map<string, ReturnType<typeof mount>>();
  const submitDraft: Parameters<typeof questionDraft>[2] = (route, body) => api("", "POST", body, route);
  // Only writes not yet acknowledged live past the editor. Keep the same
  // queue if its original card returns while the request is in flight.
  const unsaved = new Map<string, {
    work: string; draft: ReturnType<typeof questionDraft>; values: InteractionValues; revision?: number;
  }>();
  function forgetQuestions(work: string, missingOnly = false) {
    for (const [key, item] of unsaved) if (item.work === work && (!missingOnly || !questions.has(key))) unsaved.delete(key);
  }
  const flushQuestions = () => Promise.allSettled([...questions.values()].map(editor => editor.flush()));
  async function saveRound(run: string) {
    const editors = [...questions.values()].filter(item => item.run === run);
    return (await Promise.all(editors.map(item => item.ready()))).every(Boolean);
  }
  saveOnDraftFlush(document, flushQuestions, session.signal);
  window.addEventListener("pagehide", flushQuestions, { signal: session.signal });
  const releaseQuestions = (root?: HTMLElement) => {
    for (const [id, editor] of questions) if (!root || root.contains(editor.card)) {
      editor.destroy(); questions.delete(id);
    }
  };
  function mount(card: RecordElement, work: AssistantWork, round: Round, question: Question, id: string, key: string) {
    const path = workUrl(work, session, host.route, "");
    const prior = unsaved.get(id);
    const closed = question.answerable === false;
    const restored = prior?.work === work.work_id && (!closed || question.unavailable_code === "closed") ? prior : undefined;
    const target = { run_id: round.run_id, pending_id: question.pending_id, pending_revision: question.pending_revision };
    const draft = restored?.draft ?? questionDraft(path, target, submitDraft);
    const current = () => !session.signal.aborted && session.curId === work.work_id && card.isConnected && card.ix === client;
    let timer = 0, transfer = restored?.revision, showingLocal = false;
    const stop = () => { clearTimeout(timer); timer = 0; };
    const client: InteractionClient = drawn(card, question.html, {
      onAction: async (action, button) => {
        if (action !== "reask" || button.disabled || !current()) return;
        button.disabled = true;
        try { if (await ready() && current()) await reaskQuestion(work, round, question); }
        finally { button.disabled = showingLocal; }
      },
      // The existing card autosave pause only coalesces typing. A transition,
      // an explicit submission or a transfer from the composer saves now.
      onChange: () => { stop(); timer = window.setTimeout(flush, 600); },
      onSubmit: async () => {
        const button = card.querySelector<HTMLButtonElement>("[type=submit]");
        if (!button || button.dataset.loading !== undefined || !current() || question.answerable === false) return;
        const values = client.read();
        button.disabled = true; button.dataset.loading = ""; button.prepend(Object.assign(el("span", "mw-spinner"), { ariaHidden: "true" }));
        try {
          const write = flush();
          if (write) await write;
          if (!current()) return;
          const next = await api("", "POST", { ...target, values }, path + "/answer");
          if (adoptView(work.work_id, next, true)) poll();
        } catch (cause) {
          const error = cause as Problem;
          if (!current()) return;
          if (error.body?.details?.errors) client.showErrors(error.body.details.errors, { focus: true });
          else if (!retry.isConnected) showError(error);
        } finally { button.disabled = false; delete button.dataset.loading; button.querySelector<HTMLElement>(".mw-spinner")?.remove(); }
      },
    }, key);
    // D37. People can read their original answers and ask again, but a
    // closed form cannot accept edits. Keep its banner and draft comparison usable.
    const group = card.querySelector<HTMLFieldSetElement>("[data-ix-fields]");
    if (closed && group) group.disabled = true;
    const fields = card.querySelectorAll("input,textarea");
    const note = card.querySelector<HTMLElement>("[data-ix-note]")!;
    const initial = note.textContent;
    const retry = el("button", "mw-btn mw-btn--ghost mw-btn--sm", readText("common.control.retry"));
    retry.type = "button";
    retry.onclick = () => { if (!draft.pending()) flush(); };
    keepDraft(fields, true);
    const lockedValues = closed && restored ? client.read() : undefined;
    if (restored) {
      // A locked form already has the owner's final draft. An older success
      // in flight cannot replace it. Only a failed write needs recovering.
      if (!closed) client.write(restored.values);
      const pending = draft.pending();
      if (pending) observe(pending, transfer);
      else failed();
    }
    function flush() {
      if (closed || !timer && (!retry.isConnected || draft.pending())) return draft.pending();
      return save();
    }
    async function ready() {
      if (!current() || client.composing) return false;
      // A later edit may be queued behind the write we are waiting for.
      try {
        for (let pending = flush(); pending; pending = flush()) {
          await pending;
          if (!current() || client.composing) return false;
        }
        return true;
      } catch { return false; } // observe() keeps the draft and offers an in-place retry.
    }
    function save() {
      stop();
      const revision = transfer;
      const values = client.read();
      unsaved.set(id, { work: work.work_id, values, revision, draft });
      const saved = draft.write(values, revision);
      observe(saved, revision);
      return saved;
    }
    function observe(saved: ReturnType<typeof draft.write>, revision?: number) {
      void saved.then(result => {
        if (!draft.pending() && unsaved.get(id)?.draft === draft) unsaved.delete(id);
        const cached = session.works.find(one => one.work_id === work.work_id);
        if (cached && cached.draft_revision === revision) { cached.draft = result.draft; cached.draft_revision = result.draft_revision; }
        if (transfer === revision) transfer = undefined;
        if (!current() || draft.pending()) return;
        keepDraft(fields, true);
        if (retry.isConnected) { note.textContent = initial; delete note.dataset.tone; }
      }, failed);
    }
    function failed() {
      if (!current() || draft.pending()) return;
      keepDraft(fields, false);
      note.dataset.tone = "error";
      if (restored && lockedValues) {
        // Let the person compare both versions here. Asking again always uses
        // the saved version they can see, never the other window's late edit.
        const again = card.querySelector<HTMLButtonElement>("[data-ix-action=reask]");
        const message = document.createTextNode("");
        note.replaceChildren(message, " ", retry);
        const compare = (local: boolean) => {
          showingLocal = local;
          if (again) again.disabled = local;
          note.dataset.tone = local ? "error" : "";
          message.data = local ? readText("workbench.assistant-send.draft-closed") : initial;
          retry.textContent = local ? readText("workbench.assistant-send.show-saved") : readText("workbench.assistant-send.show-local");
          client.write(local ? restored.values : lockedValues);
        };
        retry.onclick = () => compare(!showingLocal);
        compare(true);
        return;
      }
      note.replaceChildren(readText("workbench.subtask-conversation.draft-unsaved"), " ", retry);
    }
    return {
      card, flush, ready, run: round.run_id,
      destroy() { stop(); client.destroy(); delete card.ix; delete card.ixKey; },
      async fill(field: string, text: string, revision?: number) {
        if (!current() || question.answerable === false || client.composing) throw new Error(readText("workbench.assistant-send.review-target"));
        const now = client.read()[field];
        if (typeof now !== "string") throw new Error(readText("workbench.assistant-send.review-target"));
        const value = now ? now + " " + text : text;
        client.write({ [field]: value });
        if (client.read()[field] !== value) {
          client.write({ [field]: now });
          throw new Error(readText("workbench.assistant-send.review-target"));
        }
        transfer = revision;
        try { await save(); }
        catch (error) {
          if ((error as Problem).code === "assistant.stale") {
            if (current()) poll();
            throw error;
          }
          if (!current()) throw error;
          // The words already moved into this local form. Its retry replaces
          // the saved draft, never appends the same line or submits an answer.
          return false;
        }
        return current();
      },
    };
  }
  const renderQuestion = (card: RecordElement, work: AssistantWork, round: Round, question: Question) => {
    const id = questionKey(round.run_id, question);
    const key = JSON.stringify([id, question.answerable, question.unavailable_code, work.executor.kind]);
    if (card.ixKey === key) return;
    // Closing in another window can also replace an editor before its autosave.
    const previous = questions.get(id);
    if (previous?.card === card) previous.flush();
    releaseQuestions(card);
    const folder = folderQuestion(question.questions);
    if (folder && question.answerable && work.executor.kind === "assistant" && !work.delegated_by && !work.reply_target && work.scope.project_id) {
      const current = () => !session.signal.aborted && session.curId === work.work_id && card.isConnected && card.dataset.folder === key;
      void askFolder(card, key, folder.prompt, api, readText, async workspace_id => {
        if (!current()) return;
        const next = await api("", "POST", { pending_id: question.pending_id, run_id: round.run_id,
          pending_revision: question.pending_revision, ...(workspace_id ? { workspace_id } : { answers: [] }) }, workUrl(work, session, host.route, "/answer"));
        if (current() && adoptView(work.work_id, next, true)) poll();
      }, cause => { if (current()) showError(cause); });
      return;
    }
    delete card.dataset.folder;
    questions.set(id, mount(card, work, round, question, id, key));
  };
  const fillFor = (question: Question & { run_id: string }) => questions.get(questionKey(question.run_id, question))?.fill;
  return { renderQuestion, fillFor, releaseQuestions, flushQuestions, saveRound, forgetQuestions };
}
