import { folderQuestion, type AssistantFolder, type AssistantNameable, type AssistantNamed, type AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { keepDraft, saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import type { ComposerChip, ComposerChoiceMention, InteractionClient, InteractionClientHost, InteractionValues } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { questionDraft } from "./drafts.js";
import { el } from "./stage.js";
import type { Api, Host, Problem, Question, ReadText, RecordElement, Session, Store, View } from "./types.js";
import { workUrl } from "./work-stream.js";

const readOrWrite = (folder: AssistantFolder, say: ReadText) => folder.access === "read" ? say("workbench.project-directories-section.read-only") : say("workbench.project-directories-section.read-write");
function accessOf(folder: AssistantFolder, say: ReadText) {
  return folder.access ? say("workbench.composer.folder-turn", { access: readOrWrite(folder, say) }) : say("workbench.composer.folder-unavailable");
}

export function folderReceipt(folder: AssistantFolder, say: ReadText) {
  const access = readOrWrite(folder, say);
  return el("span", "assistant-folder-receipt", folder.default ? say("workbench.composer.folder-default", { access }) : say("workbench.composer.folder-receipt", { name: folder.name, access }));
}

/** Kept in this composer instance, never in drafts, attachments, page messages or history. */
export function folderPicker(api: Api, say: ReadText, context: () => string | null) {
  let choice: { target: string; folder: AssistantFolder } | undefined;
  const clear = () => { choice = undefined; };
  const current = () => {
    if (choice && choice.target !== context()) clear();
    return choice?.folder;
  };
  return { current, clear,
    take(folder?: AssistantFolder) { if (folder && folder === choice?.folder) clear(); },
    async choices(query: string, signal: AbortSignal): Promise<ComposerChoiceMention[]> {
      const target = context();
      if (!target) return [];
      const rows = await api<AssistantFolder[]>("/folders");
      if (signal.aborted || target !== context()) return [];
      return rows.filter(row => row.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())).map(folder => ({
        title: folder.name, hint: accessOf(folder, say), group: say("workbench.composer.bring"), icon: "folder", disabled: !folder.access,
        pick() { if (folder.access && target === context()) choice = { target, folder }; },
      }));
    },
    chip(): ComposerChip | null {
      const folder = current();
      if (!folder) return null;
      return { kind: "folder", name: folder.name, source: accessOf(folder, say),
        remove: { label: say("common.conversation.input.remove", { name: folder.name }), run: clear } };
    },
  };
}

/**
 * Whom the person names with @. The name goes in their words and is theirs to change: one that no longer stands there, taken out here or in
 * another window, names nobody. Beside the words only who each picked name is gets kept, on this machine, so a draft that comes back still names them.
 */
export function namePicker(store: Store, say: ReadText, slot: () => string, list: () => Promise<AssistantNameable[]> | null) {
  const kept = (): AssistantNamed[] => { try { return JSON.parse(store.get(slot()) ?? "[]"); } catch { return []; } };
  const hintOf = ({ plugin, tool, problem }: AssistantNameable) => problem ?? say(plugin ? "workbench.assistant-name.plugin" : tool ? "workbench.assistant-name.tool" : "workbench.assistant-name.role");
  let listed: { slot: string; rows: Promise<AssistantNameable[]> } | undefined;
  /** Whose name that is, from now on, where it stands in their words. */
  const keep = ({ id, title }: AssistantNamed, at = slot()) => { store.set(at, JSON.stringify([...kept().filter(one => one.title !== title), { id, title }].slice(-30))); };
  return {
    keep: (name: AssistantNamed) => keep(name),
    /** Those that stand in these words, in their order. A name that is the start of a longer one counts only where it stands alone. */
    named(words: string): AssistantNamed[] {
      let rest = words;
      const first = new Map<string, { at: number; name: AssistantNamed }>();
      for (const name of kept().sort((one, other) => other.title.length - one.title.length)) {
        const label = "@" + name.title, at = rest.indexOf(label);
        if (at < 0) continue;
        // Mask the whole pick without moving any later ones. A role may have been picked under two names.
        rest = rest.replaceAll(label, "\n".repeat(label.length));
        if (at < (first.get(name.id)?.at ?? Infinity)) first.set(name.id, { at, name });
      }
      return [...first.values()].sort((one, other) => one.at - other.at).map(one => one.name);
    },
    async choices(query: string, signal: AbortSignal): Promise<ComposerChoiceMention[]> {
      const at = slot();
      // Read again each time the menu opens; the words typed after the @ narrow that.
      if (!query || listed?.slot !== at) {
        const rows = list();
        if (!rows) return [];
        listed = { slot: at, rows };
        rows.catch(() => { if (listed?.rows === rows) listed = undefined; });
      }
      const rows = await listed!.rows.catch(() => null);
      if (signal.aborted || at !== slot()) return [];
      // The folders and what the search finds are still there to pick.
      if (!rows) return [{ title: say("workbench.assistant-name.unread"), hint: "", group: say("workbench.assistant-name.group"), icon: "circle-alert", disabled: true, pick() {} }];
      return rows.filter(({ title }) => title.toLocaleLowerCase().includes(query.toLocaleLowerCase())).map(row => ({ ...row, hint: hintOf(row) })).map(({ id, title, hint, plugin, tool }) => ({
        title, hint, label: "@" + title, group: say(tool ? "workbench.assistant-name.group-tools" : "workbench.assistant-name.group"), icon: plugin ? "package" : tool ? "terminal" : "user",
        pick() { keep({ id, title }, at); },
      }));
    },
  };
}

export async function askFolder(card: HTMLElement, key: string, prompt: string, api: Api, say: ReadText,
  submit: (id?: string) => Promise<void>, error: (cause: unknown) => void) {
  if (card.dataset.folder === key) return;
  card.dataset.folder = key;
  const form = el("form", "assistant-folder-form assistant-card"), list = el("div", "assistant-folder-list");
  const skip = el("button", "mw-btn", say("workbench.composer.folder-skip"));
  const send = el("button", "mw-btn mw-btn--primary", say("workbench.composer.folder-send"));
  const actions = el("div", "assistant-folder-actions");
  skip.type = "button"; send.type = "submit"; send.disabled = true;
  actions.append(skip, send);
  form.append(el("strong", "", prompt), list, actions);
  card.replaceChildren(form);
  let selected: string | undefined;
  async function answer(id?: string) {
    if (skip.disabled) return;
    send.disabled = skip.disabled = true;
    try { await submit(id); }
    catch (cause) { error(cause); }
    finally { skip.disabled = false; send.disabled = !selected; }
  }
  skip.onclick = () => void answer();
  form.onsubmit = event => { event.preventDefault(); if (selected) void answer(selected); };
  try {
    const rows = await api<AssistantFolder[]>("/folders");
    if (!rows.length) list.append(el("small", "", say("workbench.composer.folder-unavailable")));
    for (const row of rows.sort((a, b) => Number(!a.access) - Number(!b.access))) {
      const label = el("label"), radio = el("input", "mw-radio");
      radio.type = "radio"; radio.name = "folder"; radio.disabled = !row.access;
      radio.onchange = () => { selected = row.workspace_id; send.disabled = skip.disabled; };
      label.append(radio, el("span", "", row.name), el("small", "", accessOf(row, say)));
      list.append(label);
    }
  } catch (cause) { if (card.dataset.folder === key) { error(cause); delete card.dataset.folder; } }
}

export type AnswerTarget = Parameters<typeof questionDraft>[1];

interface Options {
  session: Session;
  api: Api;
  host: Host;
  readText: ReadText;
  drawn(card: RecordElement, html: string, handlers: InteractionClientHost, key: string): InteractionClient;
  reaskQuestion(work: AssistantWork, run_id: string, question: Question): Promise<void>;
  showError(error: unknown): void;
  adoptView(id: string, view: View, surfaceProblem?: boolean, answer?: AnswerTarget): boolean;
  poll(): void;
  refresh(): Promise<void>;
}

interface UnsavedQuestion {
  work: string; draft: ReturnType<typeof questionDraft>; values: InteractionValues;
}

function mountQuestionCard(
  ctx: Options & { unsaved: Map<string, UnsavedQuestion>; submitDraft: Parameters<typeof questionDraft>[2] },
  card: RecordElement, work: AssistantWork, run_id: string, question: Question, id: string, key: string,
) {
  const { session, api, host, readText, drawn, reaskQuestion, showError, adoptView, poll, refresh, unsaved, submitDraft } = ctx;
  const original = question.delegated_from;
  const path = workUrl(original ? { ...work, work_id: original.work_id } : work, session, host.route, "");
  const prior = unsaved.get(id);
  const closed = question.answerable === false;
  const restored = prior?.work === work.work_id && (!closed || question.unavailable_code === "closed") ? prior : undefined;
  const target = { run_id, pending_id: question.pending_id, pending_revision: question.pending_revision };
  const draft = restored?.draft ?? questionDraft(path, target, submitDraft);
  const current = () => !session.signal.aborted && session.curId === work.work_id && card.isConnected && card.ix === client;
  let timer = 0, showingLocal = false, edits = 0, recheck = false;
  const stop = () => { clearTimeout(timer); timer = 0; };
  const client: InteractionClient = drawn(card, question.html, {
    onAction: async (action, button) => {
      if (action !== "reask" || button.disabled || !current()) return;
      button.disabled = true;
      try { if (await ready() && current()) await reaskQuestion(work, run_id, question); }
      finally { button.disabled = showingLocal; }
    },
    // The existing card autosave pause only coalesces typing. A transition or an explicit submission saves now.
    onChange: () => { edits++; stop(); timer = window.setTimeout(flush, 600); },
    onSubmit: async () => {
      const button = card.querySelector<HTMLButtonElement>("[type=submit]");
      if (!button || button.dataset.loading !== undefined || !current() || question.answerable === false) return;
      const values = client.read(), submitted = edits, focused = document.activeElement;
      if (recheck && !retry.isConnected) { note.textContent = initial; delete note.dataset.tone; }
      recheck = false;
      button.disabled = true; button.dataset.loading = ""; button.prepend(Object.assign(el("span", "mw-spinner"), { ariaHidden: "true" }));
      try {
        const write = flush();
        if (write) await write;
        if (!current()) return;
        // Saving the draft can take long enough for another edit, even one back to the same words.
        if (submitted !== edits || client.composing) {
          if (!retry.isConnected) {
            recheck = true; note.dataset.tone = "error";
            note.textContent = readText("workbench.assistant-send.answer-edited");
          }
          return;
        }
        if (group) group.disabled = true;
        const next = await api("", "POST", { ...target, values }, path + "/answer");
        // A sub-task's question went back to it: this conversation hears of that only with its next round, so it is read again now.
        if (original) { if (current()) { await refresh(); poll(); } }
        else if (adoptView(work.work_id, next, true, target)) poll();
      } catch (cause) {
        const error = cause as Problem;
        if (!current()) return;
        if (group) group.disabled = false;
        if (error.body?.details?.errors) client.showErrors(error.body.details.errors, { focus: true });
        else if (!retry.isConnected) showError(error);
      } finally {
        button.disabled = false; delete button.dataset.loading; button.querySelector<HTMLElement>(".mw-spinner")?.remove();
        if (current()) {
          if (group) group.disabled = false;
          if (focused instanceof HTMLElement && card.contains(focused) && document.activeElement === document.body) focused.focus({ preventScroll: true });
        }
      }
    },
  }, key);
  // D37. People can read their original answers and ask again, but a closed form cannot accept edits.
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
    if (!closed) client.write(restored.values);
    const pending = draft.pending();
    if (pending) observe(pending);
    else failed();
  }
  function flush() {
    if (closed || !timer && (!retry.isConnected || draft.pending())) return draft.pending();
    stop();
    const values = client.read();
    unsaved.set(id, { work: work.work_id, values, draft });
    const saved = draft.write(values);
    observe(saved);
    return saved;
  }
  async function ready() {
    if (!current() || client.composing) return false;
    try {
      for (let pending = flush(); pending; pending = flush()) {
        await pending;
        if (!current() || client.composing) return false;
      }
      return true;
    } catch { return false; }
  }
  function observe(saved: ReturnType<typeof draft.write>) {
    void saved.then(() => {
      if (!draft.pending() && unsaved.get(id)?.draft === draft) unsaved.delete(id);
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
    note.replaceChildren(readText("common.conversation.draft-unsaved"), " ", retry);
  }
  return {
    card, flush, ready, run: run_id,
    // The card can go while the person types (another sub-task came back): what is typed so far is saved first.
    destroy() { if (timer) flush(); stop(); client.destroy(); delete card.ix; delete card.ixKey; },
  };
}

/** One editor per mounted question, with its own pending saves. */
export function questionEditors(options: Options) {
  const { session, api, host, readText, showError, adoptView, poll } = options;
  const questions = new Map<string, ReturnType<typeof mountQuestionCard>>();
  const submitDraft: Parameters<typeof questionDraft>[2] = (route, body) => api("", "POST", body, route);
  // Only writes not yet acknowledged live past the editor. Keep the same queue if its original card returns while in flight.
  const unsaved = new Map<string, UnsavedQuestion>();
  const ctx = { ...options, unsaved, submitDraft };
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
  /** `run_id`: the round that asks, a sub-task's for a question of its own. */
  const renderQuestion = (card: RecordElement, work: AssistantWork, run_id: string, question: Question) => {
    const id = JSON.stringify([run_id, question.pending_id, question.pending_revision]);
    const key = JSON.stringify([id, question.answerable, question.unavailable_code, work.executor.kind]);
    if (card.ixKey === key) return;
    // Closing in another window can also replace an editor before its autosave.
    const previous = questions.get(id);
    if (previous?.card === card) previous.flush();
    releaseQuestions(card);
    const folder = folderQuestion(question.questions);
    if (folder && question.answerable && !question.delegated_from && work.executor.kind === "assistant" && !work.delegated_by && !work.reply_target && work.scope.project_id) {
      const current = () => !session.signal.aborted && session.curId === work.work_id && card.isConnected && card.dataset.folder === key;
      void askFolder(card, key, folder.prompt, api, readText, async workspace_id => {
        if (!current()) return;
        const target = { pending_id: question.pending_id, run_id, pending_revision: question.pending_revision };
        const next = await api("", "POST", { ...target, ...(workspace_id ? { workspace_id } : { answers: [] }) }, workUrl(work, session, host.route, "/answer"));
        if (current() && adoptView(work.work_id, next, true, target)) poll();
      }, cause => { if (current()) showError(cause); });
      return;
    }
    delete card.dataset.folder;
    questions.set(id, mountQuestionCard(ctx, card, work, run_id, question, id, key));
  };
  return { renderQuestion, releaseQuestions, flushQuestions, saveRound, forgetQuestions };
}
