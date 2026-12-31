import type { UiPageMessage, UiPageMessages, UiSideContext } from "@molis-ai/molis-work-contracts/platform/ui";
import { make, readAllPages, statusOf } from "./browser/dom.js";
import type { PagesHost } from "./browser/dom.js";
import { PAGES_PLUGIN_ID } from "./contract.js";
import { fieldText } from "./whole-characters.js";
import type { PagesCommentThread } from "./contract.js";
import { dateArg, icon, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { composing, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { createCommentDraftStore, createNotesPanel, type CommentDraftStore } from "./comment-side-notes.js";

/** Browser-only ports and view state; Pages owns the corresponding HTTP records. */
export interface CommentSideHost extends Pick<PagesHost, "onRefresh" | "mountPluginClient"> {
  drafts?: PagesHost["drafts"];
  messages: UiPageMessages;
  translate(value: string): string;
  projectId: string | (() => string);
  /** A path under this plugin's own routes in the current project. */
  pluginRoute(path: string): string;
}
export interface CommentDraft {
  body: string; ai: boolean; reply_to: string | null; request_id: string; message_id?: string;
  includeDraft?: boolean; anchor?: { kind: "document" | "text"; mark_id?: string }; excerpt?: string;
}
export interface CommentOpening { open_id: string; page_id: string; mark_id: string | null; excerpt?: string }
export interface CommentCommandResult {
  text?: string; saved?: boolean; version: number; notes: Array<{ blockId: string; index: number; text: string; note: string }>;
}
export interface PendingCommentCommand {
  resolve(value: CommentCommandResult): void; reject(reason: Error): void; timeout: number; page: string;
  /** What was asked and under which context epoch: a command the page refused as asked under an older context goes again. */
  value: object; epoch: number; stale?: boolean;
}
export interface CommentElements {
  draft: HTMLTextAreaElement; "include-draft": HTMLInputElement; form: HTMLFormElement;
  ai: HTMLButtonElement; send: HTMLButtonElement;
  reload: HTMLButtonElement; new: HTMLButtonElement; reply: HTMLButtonElement; locate: HTMLButtonElement;
  error: HTMLElement; title: HTMLElement; threads: HTMLElement; quote: HTMLElement; messages: HTMLElement;
  start: HTMLElement; quick: HTMLElement; picker: HTMLDetailsElement; count: HTMLElement; anchor: HTMLElement; detached: HTMLElement;
  replying: HTMLElement; preview: HTMLElement; shortcut: HTMLElement; failure: HTMLElement;
  run: HTMLElement; notes: HTMLElement; discussion: HTMLElement; scope: HTMLElement; unsaved: HTMLElement;
}

interface CommentState {
  context: UiSideContext | null;
  threads: readonly PagesCommentThread[];
  handed: boolean;
  opening: CommentOpening | null;
  epoch: number;
  active: string;
  mode: string;
  busy: boolean;
  loadSeq: number;
  lastOpening: string | null;
  loaded: string | null;
  posting: string | null;
  choice: number;
  beforeScope: number;
}

function linkButton(label: string, fn: () => void, glyph?: Parameters<typeof icon>[0]): HTMLButtonElement {
  const node = make("button", "mw-btn mw-btn--link");
  node.type = "button";
  if (glyph) node.innerHTML = icon(glyph);
  node.append(label);
  node.addEventListener("click", fn);
  return node;
}

function createCommentView(
  root: HTMLElement,
  q: <K extends keyof CommentElements>(name: K) => CommentElements[K],
  state: CommentState,
  drafts: CommentDraftStore,
  actions: { choose(threadId: string, focusDraft?: boolean): Promise<void>; changeReply(id: string | null): void },
) {
  const currentThread = () => state.threads.find(thread => thread.thread_id === state.active);
  const needsSave = () => !!state.context?.unsaved && !(drafts.draft().ai && drafts.draft().includeDraft && drafts.draft().anchor?.kind !== "text");
  const paintDraft = () => {
    const d = drafts.draft(), input = q("draft"), send = q("send");
    if (fieldText(input.value, d.body) !== d.body) {
      input.value = d.body;
      window.molisFit?.(input);
    }
    input.disabled = !state.active;
    q("ai").disabled = !state.active;
    q("ai").setAttribute("aria-pressed", String(d.ai));
    q("replying").hidden = !d.reply_to;
    q("preview").textContent = d.reply_to
      ? currentThread()?.messages.find(message => message.message_id === d.reply_to)?.body ?? uiText.text("pages.comments.reply")
      : "";
    q("form").hidden = state.mode !== "comments" || !state.context;
    q("scope").hidden = !d.ai;
    const previouslyHidden = q("unsaved").hidden;
    q("unsaved").hidden = !state.context?.unsaved || !d.ai || d.anchor?.kind === "text";
    q("include-draft").checked = !!d.includeDraft;
    if (previouslyHidden && !q("unsaved").hidden && state.mode === "comments") q("unsaved").scrollIntoView({ block: "nearest" });
    const waiting = needsSave();
    send.disabled = !state.active || state.busy || waiting || !d.body.trim();
    const label = uiText.text(waiting ? "pages.comments.waiting-save" : d.ai ? "pages.comments.send-ask" : "pages.comments.send");
    send.setAttribute("aria-label", label);
    send.title = label + " · " + uiText.text("pages.comments.send-hint");
    q("shortcut").textContent = uiText.text(waiting ? "pages.comments.waiting-save" : "pages.comments.send-hint");
    q("shortcut").setAttribute("data-waiting", String(waiting));
  };
  // The person still starts the assistant reply in its own panel (PG-057).
  const paintRun = () => { q("run").textContent = state.handed ? uiText.text("pages.comments.handed") : ""; };
  const paintMode = () => {
    for (const node of root.querySelectorAll<HTMLElement>("[data-comment-mode]")) {
      node.setAttribute("aria-pressed", String(node.dataset.commentMode === state.mode));
    }
    q("discussion").hidden = state.mode !== "comments" || !state.context;
    q("quick").hidden = q("discussion").hidden;
    q("notes").hidden = state.mode !== "notes" || !state.context;
    q("form").hidden = state.mode !== "comments" || !state.context;
  };
  const paint = () => {
    const thread = currentThread(), d = drafts.draft();
    const ready = !!state.context && state.loaded === state.context.object_ref.id;
    const quote = thread ? thread.anchor.kind === "text" && thread.anchor.excerpt : d.anchor?.kind === "text" && d.excerpt;
    // A failed send can leave more than one unsent comment for the same target.
    const id = state.context?.object_ref.id;
    const pending = id && drafts.selections[id]?.pending;
    const others = pending ? Object.keys(pending).filter(key => key !== state.active && pending[key] === pending[state.active]) : [];
    const count = state.threads.length + others.length;
    q("start").setAttribute("data-empty", String(!count && !quote));
    const single = ready && count === 1 && !!thread;
    const place = q(single ? "quick" : "start"), add = q("new");
    if (add.parentElement !== place) place.append(add);
    q("start").hidden = !ready || single;
    q("picker").hidden = !count || single;
    q("count").textContent = String(count);
    q("threads").replaceChildren();
    for (const item of state.threads) {
      const source = item.anchor.kind === "text" ? item.anchor.excerpt : item.messages.find(message => message.author === "user")?.body;
      const row = linkButton(source || uiText.text("pages.comments.whole-doc"), () => void actions.choose(item.thread_id));
      row.setAttribute("aria-current", String(item === thread));
      row.title = row.textContent!;
      q("threads").append(row);
    }
    for (const [index, key] of others.entries()) {
      const body = drafts.savedDraft(id + ":" + key)?.body;
      const row = linkButton(uiText.text("pages.comments.unsent") + " · " + (body || index + 1), () => void actions.choose(key, true));
      row.title = row.textContent!;
      q("threads").append(row);
    }
    q("anchor").hidden = !quote;
    q("quote").textContent = quote || "";
    q("detached").hidden = !thread?.detached;
    q("locate").hidden = !thread?.anchor.mark_id || thread.detached;
    const messages = q("messages");
    messages.replaceChildren();
    const originals = new Map<string, string>();
    for (const message of thread?.messages ?? []) {
      const article = document.createElement("article"), head = document.createElement("header");
      const name = document.createElement("strong"), time = document.createElement("time"), body = document.createElement("p");
      name.textContent = uiText.text(message.author === "assistant" ? "pages.comments.assistant"
        : message.author === "annotation" ? "pages.comments.annotation" : "pages.comments.commenter");
      time.textContent = uiText.text("common.generated.formatted", { value: dateArg(message.created_at, "time") });
      time.dateTime = message.created_at;
      head.append(name, time, linkButton(uiText.text("pages.comments.reply"), () => actions.changeReply(message.message_id), "undo"));
      article.append(head);
      const original = message.reply_to && originals.get(message.reply_to);
      if (original) {
        const ref = document.createElement("blockquote");
        ref.textContent = original;
        ref.title = original;
        article.append(ref);
      }
      originals.set(message.message_id, message.body);
      body.textContent = message.body;
      article.append(body);
      messages.append(article);
    }
    if (!ready && q("failure").hidden) messages.textContent = uiText.text("pages.comments.loading");
    paintDraft();
    paintRun();
  };
  return { needsSave, paintDraft, paintRun, paintMode, paint };
}

function createSideContextMessenger(
  host: CommentSideHost,
  q: <K extends keyof CommentElements>(name: K) => CommentElements[K],
  scrollHost: () => HTMLElement,
  state: CommentState,
  callbacks: {
    error(text: string): void;
    paint(): void;
    paintDraft(): void;
    paintMode(): void;
    applyOpening(): void;
    load(signal?: AbortSignal): Promise<void>;
    loadNotes(signal?: AbortSignal, preserveDrafts?: boolean): Promise<void>;
    resetNotes(): void;
  },
) {
  const commands = new Map<string, PendingCommentCommand>();
  // Asked under the current context; one the page refused as asked under an older context (nothing ran) is asked again.
  const ask = (request_id: string, waiting: PendingCommentCommand) => {
    waiting.stale = false;
    waiting.epoch = state.epoch;
    host.messages.send({ type: "molis:side-context-command", context_epoch: state.epoch, command: { ...waiting.value, request_id } });
  };
  const command = (value: object) => new Promise<CommentCommandResult>((resolve, reject) => {
    const request_id = crypto.randomUUID(), timeout = window.setTimeout(() => { commands.delete(request_id); reject(new Error(uiText.text("pages.comments.no-answer"))); }, 10000);
    const waiting: PendingCommentCommand = { resolve, reject, timeout, page: state.context!.object_ref.id, value, epoch: state.epoch };
    commands.set(request_id, waiting);
    ask(request_id, waiting);
  });
  const stopListening = host.messages.listen(message => {
    const data = message as UiPageMessage & { context_epoch: number; context: UiSideContext | null; target: CommentOpening; request_id: string; object_id: string; stale?: boolean; error?: string; callId?: string; recovery?: string | null } & CommentCommandResult;
    if (data?.type === "molis:side-context") {
      if (data.context_epoch < state.epoch) return;
      const id = state.context?.object_ref.id, revision = state.context?.revision;
      state.context = data.context;
      state.epoch = data.context_epoch;
      if (state.context?.plugin_id !== PAGES_PLUGIN_ID || state.context.object_ref.kind !== "pages_document") state.context = null;
      q("title").textContent = state.context ? state.context.object_ref.title || uiText.text("pages.doc.untitled") : uiText.text("pages.comments.pick-doc");
      q("title").title = q("title").textContent!;
      callbacks.paintMode();
      if (id !== state.context?.object_ref.id) {
        for (const [requestId, waiting] of commands) {
          commands.delete(requestId);
          clearTimeout(waiting.timeout);
          waiting.reject(new Error(uiText.text("pages.comments.doc-changed")));
        }
        state.beforeScope = scrollHost().scrollTop = 0;
        state.loadSeq++;
        q("picker").open = false;
        state.choice++;
        state.active = "";
        state.loaded = null;
        state.threads = [];
        state.handed = false;
        callbacks.error("");
        callbacks.resetNotes();
        if (state.context) {
          callbacks.paint();
          void callbacks.load();
          if (state.mode === "notes") void callbacks.loadNotes();
        }
      } else if (state.context) {
        callbacks.paintDraft();
        callbacks.applyOpening();
        for (const [request_id, waiting] of commands) if (waiting.stale && waiting.page === state.context.object_ref.id) ask(request_id, waiting);
        if (state.mode === "notes" && !state.context.unsaved && revision !== state.context.revision) void callbacks.loadNotes(undefined, true);
      }
    } else if (data?.type === "molis:side-shown" && data.target) {
      // The shell republishes the same target with later context updates.
      if (data.target.open_id === state.lastOpening) return;
      state.opening = data.target;
      state.lastOpening = state.opening.open_id;
      if (state.opening.page_id === state.context?.object_ref.id && state.loaded !== state.opening.page_id) void callbacks.load();
      else callbacks.applyOpening();
    } else if (data?.type === "molis:side-context-result") {
      const waiting = commands.get(data.request_id);
      if (!waiting || waiting.page !== data.object_id) return;
      if (data.stale) { if (waiting.epoch < state.epoch) ask(data.request_id, waiting); else waiting.stale = true; return; }
      commands.delete(data.request_id);
      clearTimeout(waiting.timeout);
      data.error ? waiting.reject(Object.assign(new Error(data.error), { callId: data.callId, recovery: data.recovery })) : waiting.resolve(data);
    }
  });
  const dispose = () => {
    stopListening();
    for (const waiting of commands.values()) {
      clearTimeout(waiting.timeout);
      waiting.reject(new Error(uiText.text("pages.comments.no-answer")));
    }
    commands.clear();
  };
  return { command, dispose };
}

function createCommentSubmitter(
  q: <K extends keyof CommentElements>(name: K) => CommentElements[K],
  state: CommentState,
  drafts: CommentDraftStore,
  deps: {
    scrollHost(): HTMLElement;
    pagePath(id: string): string;
    current(): boolean;
    request<T>(address: string, body?: object, signal?: AbortSignal): Promise<T>;
    command(value: object): Promise<CommentCommandResult>;
    view: ReturnType<typeof createCommentView>;
    error(text: string): void;
    showFailure(cause: unknown, retry?: () => void): void;
    draftFailed(): void;
    load(signal?: AbortSignal): Promise<void>;
    choose(threadId: string, focusDraft?: boolean): Promise<void>;
  },
) {
  const { pagePath, request, command, view, error, showFailure, draftFailed, load, choose } = deps;
  const submit = async () => {
    if (!state.context) return;
    const id = state.context.object_ref.id, title = state.context.object_ref.title, threadId = state.active, d = { ...drafts.draft() }, before = drafts.draftKey();
    state.handed = false; view.paintRun(); view.paintDraft(); error("");
    const expected = drafts.teamDrafts ? drafts.serialize(d) : null;
    state.posting = before;
    try {
      const snapshot = d.ai && d.includeDraft && state.context.unsaved ? await command({ kind: "draft" }) : null;
      if (!deps.current() || state.context?.object_ref.id !== id) return;
      const offer = d.ai ? { message_id: crypto.randomUUID(), purpose: "suggest", source: { surface: PAGES_PLUGIN_ID },
        object: { kind: "pages_document", id, title }, text: d.body, thread: { thread_id: threadId, message_id: d.message_id || "", ...(snapshot ? { draft: { text: snapshot.text, revision: String(snapshot.version) } } : {}) } } : null;
      if (!d.message_id) {
        const data = await request<{ thread: PagesCommentThread }>(pagePath(id), { thread_id: threadId, request_id: d.request_id, body: d.body,
          ...(d.reply_to ? { reply_to: d.reply_to } : {}), anchor: d.anchor?.kind === "text" ? { ...d.anchor, excerpt: d.excerpt || "" } : d.anchor || { kind: "document" } });
        if (!deps.current()) return;
        d.message_id = data.thread.messages.find(m => m.author === "user" && m.request_id === d.request_id)!.message_id;
        if (drafts.savedDraft(before)?.request_id === d.request_id) drafts.savedDraft(before)!.message_id = d.message_id;
        drafts.persist();
        const selection = drafts.selections[id]!;
        if (Object.hasOwn(selection.pending, threadId)) { delete selection.pending[threadId]; drafts.remember(id); }
        if (state.context?.object_ref.id === id) { state.threads = [data.thread, ...state.threads.filter(thread => thread.thread_id !== threadId)]; view.paint(); }
        if (drafts.teamDrafts) void drafts.teamDrafts.compareAndSwap(drafts.commentKey(before), expected, null).catch(draftFailed);
      }
      // Handed to the Assistant, which offers 「让助理回复」; the page cannot start the reply itself (PG-057).
      if (offer && deps.current() && state.context?.object_ref.id === id) { offer.thread.message_id = d.message_id; window.dispatchEvent(new CustomEvent("molis:assistant-message", { detail: offer })); if (before === drafts.draftKey()) state.handed = true; }
      if (drafts.savedDraft(before)?.request_id === d.request_id) drafts.deleteDraft(before);
      drafts.persist();
      if (before === drafts.draftKey()) {
        view.paintDraft();
        await load();
        if (before === drafts.draftKey()) {
          const target = deps.scrollHost();
          target.scrollTop = target.scrollHeight;
        }
      }
    } catch (e) {
      if (!deps.current()) return;
      if (before === drafts.draftKey()) { showFailure(e); if (d.message_id) await load(); }
      else if (state.context?.object_ref.id === id) showFailure(e, () => void choose(threadId, true));
    } finally { state.posting = null; }
  };
  return async () => {
    if (state.busy || !state.active || !state.context || view.needsSave() || !drafts.draft().body.trim()) return;
    state.busy = true;
    try { if (window.molisBusy) await window.molisBusy(q("send"), submit); else await submit(); }
    finally { state.busy = false; if (deps.current() && state.context) view.paintDraft(); }
  };
}

/** Side document client. Drafts and pending sends are keyed by project, document and thread. */
export function mountComments(host: CommentSideHost): void {
  const root = document.querySelector<HTMLElement>("[data-pages-comments]");
  if (!root) return;
  const q = <K extends keyof CommentElements>(name: K) => root.querySelector("[data-comment-" + name + "]") as CommentElements[K];
  const scope = host.mountPluginClient?.(root);
  const readProject = () => typeof host.projectId === "function" ? host.projectId() : host.projectId;
  const project = readProject();
  const projectId = () => project;
  const current = () => readProject() === project && !scope?.signal?.aborted;
  const contextPanel = root.querySelector<HTMLElement>(".pages-comment-context")!;
  const scrollHost = () => getComputedStyle(contextPanel).display === "contents" ? q("discussion") : contextPanel;
  const state: CommentState = {
    context: null, threads: [], handed: false, opening: null, epoch: 0, active: "", mode: "comments",
    busy: false, loadSeq: 0, lastOpening: null, loaded: null, posting: null, choice: 0, beforeScope: 0,
  };
  const error = (text: string) => { q("error").textContent = text; q("error").hidden = !text; q("failure").hidden = !text; q("reload").hidden = true; };
  const draftFailed = () => error(uiText.text("pages.comments.draft-unsaved"));
  const drafts = createCommentDraftStore({
    teamDrafts: host.drafts?.teamRecovery ? host.drafts : undefined,
    projectId, getContext: () => state.context, getActive: () => state.active, getDraftInput: () => q("draft"), onDraftFailed: draftFailed,
  });
  if (drafts.teamDrafts) q("draft").name = "body";
  const showFailure = (cause: unknown, retry?: () => void) => {
    q("error").hidden = false; q("failure").hidden = false;
    q("reload").hidden = !retry || Boolean(stepOf(cause));
    molisWorkRequest.show(q("error"), cause, uiText.text("pages.error.request"), { retry, check_result: () => { error(""); void load(); } });
  };
  const request = async <T>(address: string, body?: object, signal?: AbortSignal): Promise<T> => {
    if (!current()) throw new Error(uiText.text("pages.error.project-changed"));
    const url = address + (address.includes("?") ? "&" : "?") + "project_id=" + encodeURIComponent(projectId());
    const key = body && "request_id" in body && typeof body.request_id === "string" ? body.request_id : undefined;
    return molisWorkRequest<T>(url, { ...(body === undefined ? {} : { body }), signal, key, fallback: uiText.text("pages.error.request") });
  };
  const pagePath = (id: string) => host.pluginRoute("/pages/" + encodeURIComponent(id) + "/comments");

  const activate = (id: string, threadId: string, focusDraft: boolean) => {
    const fromPicker = q("picker").open;
    state.active = threadId; state.handed = false;
    if (drafts.activePages[id] !== state.active) { drafts.activePages[id] = state.active; drafts.remember(id); }
    q("picker").open = false;
    view.paint();
    state.beforeScope = scrollHost().scrollTop = 0;
    if (state.mode !== "comments") return;
    if (focusDraft) q("draft").focus();
    else if (fromPicker) q("picker").querySelector("summary")?.focus();
  };
  const choose = async (threadId: string, focusDraft = false) => {
    if (!state.context) return;
    const id = state.context.object_ref.id, seq = ++state.choice, key = id + ":" + threadId;
    try { if (drafts.teamDrafts && !drafts.savedDraft(key)) await drafts.restoreComment(key); }
    catch (cause) { if (seq === state.choice) showFailure(cause, () => void choose(threadId, focusDraft)); return; }
    if (seq === state.choice && state.context?.object_ref.id === id) activate(id, threadId, focusDraft);
  };
  const changeReply = (id: string | null) => {
    const d = drafts.draft();
    if (d.reply_to !== id) { d.reply_to = id; delete d.message_id; d.request_id = crypto.randomUUID(); drafts.persistComment(); }
    view.paintDraft();
    q("draft").focus();
  };
  const view = createCommentView(root, q, state, drafts, { choose, changeReply });
  const fresh = (markId: string | null, excerpt?: string, focusDraft = true) => {
    if (!state.context) return;
    const id = state.context.object_ref.id, { pending } = drafts.selections[id]!;
    const matches = (key: string) => pending[key] === markId && id + ":" + key !== state.posting;
    const existing = matches(state.active) ? state.active : Object.keys(pending).find(matches);
    if (existing) return void choose(existing, focusDraft);
    const key = crypto.randomUUID();
    pending[key] = markId;
    drafts.setDraft(id + ":" + key, { body: "", ai: false, reply_to: null, request_id: crypto.randomUUID(),
      anchor: markId ? { kind: "text", mark_id: markId } : { kind: "document" }, excerpt: excerpt ?? "" });
    state.choice++;
    activate(id, key, focusDraft);
    drafts.persistComment();
  };
  const applyOpening = () => {
    if (!state.opening || state.opening.page_id !== state.loaded || state.opening.page_id !== state.context?.object_ref.id) return;
    const { mark_id, excerpt } = state.opening;
    state.opening = null; state.mode = "comments"; view.paintMode();
    const thread = mark_id && state.threads.find(t => t.anchor.mark_id === mark_id);
    if (thread) void choose(thread.thread_id, true);
    else fresh(mark_id, excerpt);
  };
  const load = async (signal?: AbortSignal) => {
    if (!state.context) return;
    const id = state.context.object_ref.id, seq = ++state.loadSeq;
    try {
      await drafts.restoreSelection(id);
      if (signal?.aborted || seq !== state.loadSeq || state.context?.object_ref.id !== id) return;
      const items = await readAllPages(pagePath(id), path => request<Page<PagesCommentThread>>(path, undefined, signal), signal);
      if (signal?.aborted || seq !== state.loadSeq || state.context?.object_ref.id !== id) return;
      const top = scrollHost().scrollTop, selection = drafts.selections[id]!;
      state.threads = items; state.loaded = id;
      for (const thread of items) delete selection.pending[thread.thread_id];
      if (!state.active) state.active = drafts.activePages[id] || "";
      if (state.active) view.paint();
      else if (items.length) await choose(items[0]!.thread_id);
      else fresh(null, undefined, false);
      if (signal?.aborted || seq !== state.loadSeq || state.context?.object_ref.id !== id) return;
      scrollHost().scrollTop = top;
      applyOpening();
    } catch (e) {
      if (signal?.aborted || seq !== state.loadSeq || state.context?.object_ref.id !== id) return;
      showFailure(e, () => { error(""); void load(); });
      if (statusOf(e) === 403 || statusOf(e) === 404 || !state.loaded) { state.threads = []; state.loaded = null; view.paint(); }
    }
  };
  const messenger = createSideContextMessenger(host, q, scrollHost, state, {
    error, paint: view.paint, paintDraft: view.paintDraft, paintMode: view.paintMode, applyOpening, load,
    loadNotes: (signal, preserveDrafts) => notesPanel.load(signal, preserveDrafts),
    resetNotes: () => notesPanel.reset(),
  });
  const notesPanel = createNotesPanel({
    container: q("notes"), drafts, getContext: () => state.context, getMode: () => state.mode,
    command: messenger.command, button: linkButton, error, showFailure, onDraftFailed: draftFailed,
  });
  const send = createCommentSubmitter(q, state, drafts, {
    scrollHost, pagePath, current, request, command: messenger.command, view, error, showFailure, draftFailed, load, choose,
  });
  q("draft").addEventListener("input", () => { const d = drafts.draft(), area = q("draft"); d.body = fieldText(area.value, d.body); q("send").disabled = state.busy || view.needsSave() || !d.body.trim(); delete d.message_id; d.request_id = crypto.randomUUID(); drafts.persistComment(); });
  q("ai").addEventListener("click", () => {
    if (!drafts.draft().ai) state.beforeScope = scrollHost().scrollTop;
    drafts.draft().ai = !drafts.draft().ai; drafts.persistComment(); view.paintDraft();
    if (!drafts.draft().ai) scrollHost().scrollTop = state.beforeScope;
    else if (q("unsaved").hidden) q("scope").scrollIntoView({ block: "nearest" });
  });
  q("include-draft").addEventListener("change", () => { drafts.draft().includeDraft = q("include-draft").checked; drafts.persistComment(); view.paintDraft(); });
  q("reload").addEventListener("click", () => { error(""); void load(); if (state.mode === "notes") void notesPanel.load(); });
  q("new").addEventListener("click", () => fresh(null));
  q("reply").addEventListener("click", () => changeReply(null));
  q("form").addEventListener("submit", event => { event.preventDefault(); void send(); });
  q("draft").addEventListener("keydown", event => { if (!composing(event) && event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); } });
  q("locate").addEventListener("click", () => { const thread = state.threads.find(t => t.thread_id === state.active); if (thread) void messenger.command({ kind: "focus-mark", mark_id: thread.anchor.mark_id }).catch(e => showFailure(e)); });
  for (const node of root.querySelectorAll<HTMLElement>("[data-comment-mode]")) node.addEventListener("click", () => {
    if (state.mode === node.dataset.commentMode) return;
    // A manual choice wins over an editor opening still waiting for its thread list.
    state.opening = null; state.mode = node.dataset.commentMode!; view.paintMode(); error("");
    if (state.mode === "notes") void notesPanel.load(undefined, true); else void load();
  });
  scope?.own(messenger.dispose);
  const off = host.onRefresh?.(async ({ signal, target }) => {
    const id = state.context?.object_ref.id;
    if (!id || signal.aborted) return;
    if (target?.topics && !target.topics.some(topic => topic === "self" || topic === "view:comments")) return;
    if (target?.subjects && !target.subjects.some(subject => subject.kind === "pages_document" && subject.id === id)) return;
    if (state.mode === "comments") await load(signal);
    else { state.loaded = null; if (!target?.topics || target.topics.includes("self")) await notesPanel.load(signal); }
  });
  if (off) scope?.own(off);
  host.messages.send({ type: "molis:side-ready" });
}
