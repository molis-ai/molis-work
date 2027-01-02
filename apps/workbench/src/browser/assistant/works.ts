import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { historyShortcut } from "../browser-utils.js";
import { habitOf, namedByHabit } from "../memory/named.js";
import { paintDirectorySwitch } from "../shell/immersive-navigation.js";
import type { SideShown } from "../side-tools/reviews.js";
import type { FilesTarget } from "../side-tools/files/sources.js";
import { workLink, type createHead, type createInfo } from "./head.js";
import { el, isMacPlatform, keyed, listedWorks, moveFocusByArrow, placer, readCursorPages, setText, workApiPath } from "./stage.js";
import type { createLayout } from "./strip.js";
import type { createStarters } from "./catalog.js";
import { createTalk } from "./talk.js";
import type { Api, Editor, Host, Problem, ReadText, Selection, Session, Store } from "./types.js";
import { workUrl, type readingPlaces } from "./work-stream.js";

interface Options {
  api: Api; host: Host; island: HTMLElement; input: HTMLTextAreaElement;
  remember: () => void; removed(id: string): void; release(id: string): void;
  session: Session; reload: () => Promise<void>; poll: () => void; streaming: () => boolean;
  paintList: () => void; paintAim: (sync?: boolean) => void;
  info: ReturnType<typeof createInfo>; heading: ReturnType<typeof createHead>;
}

export function createWorks({
  api, host, island, input, remember, removed, release, session, reload, poll, streaming, paintList, paintAim, info, heading,
}: Options) {
  let failure: unknown;
  let worksRead: Promise<void> | null = null, worksAt = "", worksAgain: Promise<void> | null = null, worksGeneration = 0;
  const loadWorks = (fresh?: boolean): Promise<void> => {
    const at = host.route("/api/assistant/works");
    if (!worksRead || at !== worksAt) {
      worksAt = at; worksAgain = null;
      const read = worksRead = readWorks(at, ++worksGeneration).finally(() => { if (worksRead === read) worksRead = null; });
      return read;
    }
    if (!fresh) return worksRead;
    if (!worksAgain) {
      const generation = worksGeneration;
      worksAgain = worksRead.then(() => { if (generation !== worksGeneration) return; worksAgain = null; return loadWorks(); });
    }
    return worksAgain;
  };
  const readWorks = async (at: string, generation: number) => {
    const current = session.curId, found = new Map<string, AssistantWork>();
    try {
      const done = await readCursorPages<AssistantWork>(
        cursor => api("/works", "GET", undefined, cursor ? at + "?cursor=" + encodeURIComponent(cursor) : at),
        items => {
          if (generation !== worksGeneration || at !== worksAt || !island.isConnected) return false;
          for (const work of items) found.set(work.work_id, work);
        },
      );
      if (!done || generation !== worksGeneration || at !== worksAt || at !== host.route("/api/assistant/works") || !island.isConnected) return;
    } catch (error) {
      if (generation !== worksGeneration || at !== host.route("/api/assistant/works") || !island.isConnected) return;
      failure = error;
      if ([401, 403].includes((error as Problem).status ?? 0)) {
        for (const work of session.works) if (work.work_id !== session.curId) release(work.work_id);
        session.works = [];
        if (session.curId) removed(session.curId);
        heading.paintEmpty();
      }
      paintList();
      return;
    }
    failure = undefined;
    // One opened though it is in no list stays while the page does.
    for (const work of session.works) if (work.unlisted) found.set(work.work_id, work);
    if (session.curId && session.curId !== current && !found.has(session.curId)) { void loadWorks(true); return; }
    const drafts = new Map(session.works.map((work) => [work.work_id, { draft: work.draft, draft_revision: work.draft_revision }]));
    const states = (list: AssistantWork[]) => list.map((work) => work.work_id + ":" + work.state + ":" + (work.pending_control ?? "")).join(" "), was = states(session.works);
    // The open conversation tells its own state as it changes: a list asked for before that does not take it back.
    const told = streaming() && session.view?.work.work_id === session.curId ? session.view.work : null;
    session.works = [...found.values()].map((listed) => {
      const work = told?.work_id === listed.work_id && told.revision >= listed.revision ? told : listed, draft = drafts.get(work.work_id);
      return draft && (work.work_id === session.curId || draft.draft_revision >= work.draft_revision) ? { ...work, ...draft } : work;
    });
    for (const id of drafts.keys()) if (id !== session.curId && !found.has(id)) release(id);
    if (was && was !== states(session.works)) document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"));
    if (session.curId && !found.has(session.curId)) { removed(session.curId); return; }
    const about = !session.curId && session.curEvent && !String(input.value || "").trim() ? heading.aboutEvent(heading.eventOf()!.subject) : null;
    if (about) { session.curId = about.work_id; remember(); queueMicrotask(() => { if (session.curId === about.work_id && !session.view) reload().then(poll); }); }
    const currentWork = session.curId ? session.works.find((work) => work.work_id === session.curId) : null;
    if (!streaming() && currentWork && session.view && session.view.work.work_id === session.curId && (currentWork.revision !== session.view.work.revision || currentWork.state !== session.view.work.state || currentWork.pending_control !== session.view.work.pending_control || currentWork.updated_at !== session.view.work.updated_at)) {
      queueMicrotask(() => { if (session.curId === currentWork.work_id) void reload().then(poll); });
    }
    paintList(); paintAim(); info.paintSum(); heading.drawHead();
  };
  // The list includes other projects. Share the read already in flight when the page opens.
  async function firstConversation(project: string) {
    await (worksAgain ?? worksRead);
    return !failure && worksAt === host.route("/api/assistant/works") && session.project?.id === project
      && !session.works.some(work => work.scope.project_id === project);
  }
  return { loadWorks, problem: () => failure, firstConversation };
}

interface WorkItemOptions {
  readText: ReadText; compose: HTMLElement;
  targeting: Selection; store: Store; scoped: (name: string) => string;
  showWork: (id: string | null, about?: string | null) => Promise<void>;
  session: Session; editorState: Editor; heading: ReturnType<typeof createHead>; input: HTMLTextAreaElement;
}

export function createWorkItem({
  readText, compose, targeting, store, scoped, showWork, session, editorState, heading, input,
}: WorkItemOptions) {
  const pill = document.createElement("span");
  pill.className = "work-item-pill"; pill.dataset.workItemPill = ""; pill.dataset.composerContext = ""; pill.hidden = true;
  const pillLabel = document.createElement("span"); pillLabel.className = "work-item-pill-label";
  const pillClear = document.createElement("button"); pillClear.type = "button"; pillClear.dataset.workItemPillClear = ""; pillClear.innerHTML = icon("x");
  pill.append(pillLabel, pillClear);
  pillClear.addEventListener("click", (event) => { event.preventDefault(); event.stopPropagation(); editorState.itemScopeDismissed = true; paintItemPill(); input.focus(); });
  function paintItemPill() {
    const wi = !editorState.boundPage && session.project && !editorState.itemScopeDismissed ? session.currentWorkItem : null;
    const clearText = readText("workbench.assistant-composer.clear-work-item");
    pillClear.setAttribute("aria-label", clearText); pillClear.title = clearText;
    if (!wi) { pill.hidden = true; const row = pill.parentElement; pill.remove(); if (row && !row.childElementCount) row.remove(); return; }
    const labelText = readText("workbench.assistant-composer.in-work-item", { name: wi.name });
    if (pillLabel.textContent !== labelText) { pillLabel.textContent = labelText; pillLabel.title = labelText; }
    pill.hidden = false;
    const shell = compose.querySelector<HTMLElement>(".mw-composer");
    if (!shell) return;
    // The row above the input, after who it goes to; the composer keeps the row while this is in it.
    let row = shell.querySelector<HTMLElement>(":scope > .mw-composer__context");
    if (!row) { row = document.createElement("div"); row.className = "mw-composer__context"; shell.prepend(row); }
    const to = row.querySelector(":scope > .mw-composer__to");
    if (pill.parentElement !== row || pill.previousElementSibling !== to) { if (to) to.after(pill); else row.prepend(pill); }
  }
  const pillObserver = new MutationObserver(() => { if (!pill.hidden && !pill.isConnected) paintItemPill(); });
  pillObserver.observe(compose, { childList: true, subtree: true });
  const savedItemEditor = () => { try { return session.currentWorkItem ? JSON.parse(store.get(scoped("item-editor"))!) : null; } catch { return null; } };
  const ensureMountedEditor = () => { if (!editorState.mountedEditor && editorState.boundPage) { const tab = editorState.boundPage.itemTabId(); if (tab) editorState.mountedEditor = "tab:" + tab; } };
  const restoreItemEditor = () => {
    ensureMountedEditor();
    const editor = savedItemEditor();
    if (editor && editor.mount === editorState.mountedEditor) { input.setSelectionRange(editor.start, editor.end, editor.direction); input.scrollTop = editor.top; }
  };
  const onComposerDraftRestored = () => { ensureMountedEditor(); editorState.draftRestoredMount = editorState.mountedEditor; restoreItemEditor(); };
  const clearDraftRestoredMount = () => { editorState.draftRestoredMount = null; };
  const rememberItemEditor = () => {
    if (!session.currentWorkItem || !editorState.mountedEditor) return;
    store.set(scoped("item-editor"), JSON.stringify({ mount: editorState.mountedEditor, start: input.selectionStart, end: input.selectionEnd,
      direction: input.selectionDirection, top: input.scrollTop }));
  };
  const rememberFocusedEditor = () => { if (document.activeElement === input) rememberItemEditor(); };
  const onWorkItemChanged = (event: Event) => {
    const detail = (event as CustomEvent<{ item_id?: string; item_name?: string }>).detail || {};
    const next = detail.item_id ? { id: detail.item_id, name: detail.item_name || detail.item_id } : null;
    const changed = (next?.id || null) !== (session.currentWorkItem?.id || null);
    if (changed) rememberItemEditor();
    session.currentWorkItem = next;
    if (changed) {
      targeting.nextChar = undefined;
      editorState.itemScopeDismissed = false;
      const remembered = store.get(scoped("current"));
      void showWork(remembered && session.works.some((work) => work.work_id === remembered) ? remembered : null);
      if (session.currentWorkItem && editorState.draftRestoredMount && editorState.draftRestoredMount === editorState.mountedEditor) restoreItemEditor();
    }
    paintItemPill(); heading.drawHead();
  };
  input.addEventListener("molis-work:composer-draft-restored", onComposerDraftRestored);
  input.addEventListener("input", clearDraftRestoredMount);
  input.addEventListener("select", rememberFocusedEditor);
  input.addEventListener("scroll", rememberFocusedEditor);
  window.addEventListener("pagehide", rememberItemEditor);
  document.addEventListener("molis-work:work-item-changed", onWorkItemChanged);
  return {
    paintItemPill,
    disposeWorkItemPill() {
      document.removeEventListener("molis-work:work-item-changed", onWorkItemChanged);
      input.removeEventListener("molis-work:composer-draft-restored", onComposerDraftRestored);
      input.removeEventListener("input", clearDraftRestoredMount);
      input.removeEventListener("select", rememberFocusedEditor);
      input.removeEventListener("scroll", rememberFocusedEditor);
      window.removeEventListener("pagehide", rememberItemEditor);
      pillObserver.disconnect();
    },
  };
}

interface DirectoryOptions {
  session: Session; api: Api; host: Host; say: ReadText; store: Store;
  scoped(name: string): string; glyph(name: string): HTMLElement;
  start(): void; select(id: string | null): void; mark(work: AssistantWork): string;
  describe(work: AssistantWork): string; draft(id: string): boolean;
  archive(id: string): (() => void) | undefined; restored(id: string): void;
  problem(): unknown; refresh(): Promise<void>;
}

function directoryBucket(at: string, today: Date) {
  const start = new Date(today), time = Date.parse(at);
  if (time >= start.setHours(0, 0, 0, 0)) return 1;
  if (time >= start.setDate(start.getDate() - 1)) return 2;
  return time >= start.setDate(start.getDate() - 6) ? 3 : 4;
}

function createDirectoryListRenderer(
  opts: Pick<DirectoryOptions, "session" | "say" | "store" | "scoped" | "describe" | "mark" | "draft">,
  rows: HTMLElement, button: (label: string, icon: string, show?: boolean) => HTMLButtonElement,
  choose: (id?: string) => void, options: (from: HTMLButtonElement, work: AssistantWork) => void,
  update: (work: AssistantWork, action: "rename" | "archive" | "restore") => Promise<void>,
) {
  const { session, say, store, scoped, describe, mark, draft } = opts;
  const pinned = (id: string) => store.get(scoped("pin:" + id)) === "1";
  let last = "";
  return {
    reset() { last = ""; rows.replaceChildren(); },
    paint(query: string, matches: Set<string>, history: AssistantWork[] | undefined, historyRequest: unknown, searchRequest: unknown, failure: unknown) {
      const visible = (work: AssistantWork) => !query || work.title.toLocaleLowerCase().includes(query) || matches.has(work.work_id);
      if (history) {
        const filtered = history.filter(visible);
        const next = JSON.stringify(["archived", query, !!historyRequest, !!searchRequest, !!failure, filtered.map(work => [work.work_id, work.title])]);
        if (last === next) return; last = next;
        rows.replaceChildren(el("h3", "", say("workbench.assistant-workspace.archive-list")));
        if (historyRequest || (searchRequest && !filtered.length)) rows.append(el("p", "", say("workbench.assistant-workspace.loading")));
        else if (!failure && !filtered.length) rows.append(el("p", "", say(query ? "workbench.assistant-workspace.empty" : "workbench.assistant-workspace.archive-empty")));
        else for (const work of filtered) {
          const entry = button(say("workbench.assistant-workspace.restore", { title: work.title }), "undo");
          entry.append(el("span", "", work.title));
          entry.onclick = async () => { entry.disabled = true; try { await update(work, "restore"); } finally { entry.disabled = false; } };
          rows.append(entry);
        }
        return;
      }
      const groups = [say("workbench.assistant-workspace.pinned"), say("workbench.assistant-workspace.today"), say("workbench.assistant-workspace.yesterday"), say("workbench.assistant-workspace.week"), say("workbench.assistant-workspace.earlier")];
      const today = new Date(), items = listedWorks(session.works).filter(visible).map(work => ({ id: work.work_id, title: work.title, group: pinned(work.work_id) ? 0 : directoryBucket(work.updated_at, today), note: describe(work), state: mark(work), pending: work.work_id !== session.curId && Boolean(work.draft || draft(work.work_id)) }));
      const next = JSON.stringify([groups, items, session.curId, !!query, !!searchRequest, !!failure]);
      if (last === next) return; last = next;
      const put = placer(rows), kept = new Set<Element>(), existing = new Map([...rows.querySelectorAll<HTMLElement>("[data-conversation]")].map(row => [row.dataset.conversation, row]));
      if (!items.length && !failure) kept.add(put(el("p", "assistant-muted", say(searchRequest ? "workbench.assistant-workspace.loading" : query ? "workbench.assistant-workspace.empty" : "workbench.assistant-island.no-work-yet-send-message-start-first-one"))));
      groups.forEach((label, index) => {
        const children = items.filter(item => item.group === index);
        if (!children.length) return;
        const heading = keyed(rows, "data-group", String(index), () => el("h3")); setText(heading, label); kept.add(put(heading));
        for (const { id, title, note, state, pending } of children) {
          let row = existing.get(id);
          if (!row) {
            const line = el("div", "conversation-row"), link = workLink(id, "conversation-link", () => choose(id)), more = button("", "more");
            link.dataset.workId = id; more.onclick = () => { const work = session.works.find(item => item.work_id === id); if (work) options(more, work); };
            line.dataset.conversation = id; line.append(link, more); row = line;
          }
          const link = row.firstElementChild as HTMLAnchorElement, more = row.lastElementChild as HTMLButtonElement, hint = say("workbench.assistant-workspace.draft");
          setText(link, title); link.dataset.mark = state; link.title = title + " · " + note + (pending ? " · " + hint : "");
          const dot = row.querySelector("[data-conversation-draft]");
          if (pending && !dot) { const marker = el("span"); marker.dataset.conversationDraft = ""; marker.title = hint; marker.setAttribute("role", "img"); marker.setAttribute("aria-label", hint); more.before(marker); }
          else if (!pending) dot?.remove();
          if (id === session.curId) link.setAttribute("aria-current", "true"); else link.removeAttribute("aria-current");
          more.title = say("workbench.assistant-workspace.more", { title }); more.setAttribute("aria-label", more.title); kept.add(put(row));
        }
      });
      for (const node of [...rows.children]) if (!kept.has(node)) node.remove();
    },
  };
}

export function conversationDirectory(opts: DirectoryOptions) {
  const { session, api, host, say, store, scoped, glyph, start, select, archive: retain, restored, problem, refresh } = opts;
  const nav = el("nav", "assistant-directory"), head = el("div", "conversation-tools"), rows = el("div", "conversation-list");
  nav.id = "assistant-directory"; nav.setAttribute("aria-label", say("workbench.assistant-workspace.sidebar"));
  const button = (label: string, iconName: string, show = false) => {
    const key = el("button"); key.type = "button"; key.title = label; key.setAttribute("aria-label", label); key.append(glyph(iconName));
    if (show) key.append(el("span", "", label)); return key;
  };
  const create = button(say("workbench.assistant-workspace.new"), "edit", true), search = button(say("workbench.assistant-workspace.search"), "search");
  const input = el("input", "mw-input"); input.type = "search"; input.hidden = true; input.placeholder = search.title; input.setAttribute("aria-label", search.title);
  const feedback = el("div", "conversation-feedback"), error = el("p"), retry = button(say("common.conversation.read-again"), "refresh", true);
  feedback.setAttribute("role", "alert"); feedback.hidden = true; feedback.append(error, retry);
  const undo = button(say("workbench.assistant-workspace.undo"), "undo", true); undo.hidden = true; undo.dataset.archiveUndo = "";
  const archive = button(say("workbench.assistant-workspace.archive-list"), "archive", true); archive.dataset.archives = "";
  const menu = el("div", "conversation-menu mw-menu"); menu.popover = "auto";
  head.append(create, input, search); nav.append(head, feedback, rows, undo, archive, menu);
  const visits: (string | null)[] = [];
  let scope = "", position = -1, history: AssistantWork[] | undefined, historyRequest: AbortController | undefined, historyError: unknown;
  let matches = new Set<string>(), searchError: unknown, searchRequest: AbortController | undefined, timer = 0;
  const track = () => {
    const available = new Set(session.works.map(work => work.work_id));
    for (let i = visits.length - 1; i >= 0; --i) { const id = visits[i]; if (id && id !== session.curId && !available.has(id)) { visits.splice(i, 1); if (i <= position) position--; } }
    if (visits[position] !== session.curId) { visits.splice(++position, visits.length, session.curId); if (visits.length > 60) { visits.shift(); position--; } }
    const back = document.querySelector<HTMLButtonElement>("[data-workspace-history=back]"), forward = document.querySelector<HTMLButtonElement>("[data-workspace-history=forward]");
    if (back) back.disabled = position <= 0; if (forward) forward.disabled = position >= visits.length - 1;
  };
  const restoring = new Set<string>(), restoredDuringRead = new Set<string>();
  let navigation = 0;
  const clearSearch = () => { navigation++; clearTimeout(timer); searchRequest?.abort(); searchRequest = undefined; matches.clear(); searchError = undefined; rows.removeAttribute("aria-busy"); };
  const filter = () => {
    clearSearch(); const query = input.value.trim(), archived = !!history; rows.scrollTop = 0;
    if (!query) { paint(); return; }
    const request = searchRequest = new AbortController(); rows.setAttribute("aria-busy", "true"); paint();
    timer = window.setTimeout(async () => {
      try {
        await readCursorPages<string>(cursor => api("/works/search", "POST", { query, archived, cursor }, undefined, request.signal), (items, more) => {
          if (request.signal.aborted) return false;
          for (const id of items) matches.add(id); if (more) paint();
        });
      } catch (err) { if (request.signal.aborted) return; searchError = err; }
      if (request.signal.aborted) return;
      searchRequest = undefined; rows.removeAttribute("aria-busy"); paint();
    }, 200);
  };
  const showArchive = async (show: boolean) => {
    clearSearch(); historyRequest?.abort(); historyRequest = undefined; historyError = undefined;
    restoredDuringRead.clear(); history = show ? [] : undefined; archive.setAttribute("aria-pressed", String(show)); input.value = ""; rows.scrollTop = 0;
    if (!show) { paint(); return; }
    const request = historyRequest = new AbortController(); paint();
    try {
      await readCursorPages<AssistantWork>(cursor => api("/works?archived=true" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""), "GET", undefined, undefined, request.signal),
        items => { if (request.signal.aborted) return false; history!.push(...items.filter(item => !restoredDuringRead.has(item.work_id))); });
    } catch (reason) { if (request.signal.aborted) return; history = []; historyError = reason; }
    if (request.signal.aborted) return;
    historyRequest = undefined; paint();
  };
  const find = (on: boolean) => { if (on) navigation++; create.hidden = on; input.hidden = !on; search.replaceChildren(glyph(on ? "x" : "search")); search.setAttribute("aria-expanded", String(on)); if (!on) { clearSearch(); input.value = ""; paint(); } };
  const reset = () => {
    if (menu.matches(":popover-open")) menu.hidePopover(); undo.hidden = true; undo.onclick = null; clearSearch();
    historyRequest?.abort(); historyRequest = undefined; history = undefined; historyError = undefined; archive.setAttribute("aria-pressed", "false");
    position = -1; visits.length = 0; renderer.reset(); feedback.hidden = true; input.value = ""; input.hidden = true; create.hidden = false;
    search.replaceChildren(glyph("search")); search.setAttribute("aria-expanded", "false");
  };
  const choose = (id?: string) => { if (history) void showArchive(false); find(false); if (id) select(id); else start(); };
  const step = (delta: number) => { const next = position + delta; if (next < 0 || next >= visits.length) return; if (history) void showArchive(false); find(false); position = next; const id = visits[next]; if (id) select(id); else start(); };
  const update = async (work: AssistantWork, action: "rename" | "archive" | "restore") => {
    const before = session.curId, id = work.work_id, here = scoped("current"), name = say("workbench.assistant-workspace.rename");
    const active = () => !session.signal.aborted && scoped("current") === here;
    const title = action === "rename" ? await globalThis.molisWorkPagePrompt({ title: name, confirmLabel: name, note: async leave => {
      const memory_id = await habitOf({ project_id: work.scope.project_id === PERSONAL_SPACE_PROJECT_ID ? null : work.scope.project_id, kind: "assistant_work", id, name: work.title }, session.signal);
      return memory_id === undefined ? undefined : namedByHabit(memory_id, leave);
    } }, work.title, session.signal) : null;
    if (action === "rename" && (!title?.trim() || title === work.title)) return;
    if (action === "archive" && !await globalThis.molisWorkPageConfirm({ title: say("workbench.assistant-workspace.archive"), body: say("workbench.assistant-workspace.archive-body", { title: work.title }), confirmLabel: say("workbench.assistant-workspace.archive") }, session.signal)) return;
    if (!active() || (action === "restore" && restoring.has(id))) return;
    const visit = ++navigation;
    if (action === "restore") {
      restoring.add(id);
      if (undo.dataset.archiveUndo === id) undo.disabled = true;
    }
    const keepDraft = action === "archive" ? retain(id) : undefined, suffix = action === "rename" ? "/rename" : "/archive";
    try {
      await api(workApiPath(id, suffix), "POST", action === "rename" ? { title } : { archived: action === "archive" }, workUrl(work, session, host.route, suffix));
      if (!active()) return; keepDraft?.();
      if (action === "archive") {
        if (session.curId === id) select(null);
        undo.dataset.archiveUndo = id; undo.hidden = undo.disabled = false; undo.onclick = () => { void update(work, "restore"); };
      } else if (action === "restore") {
        restored(id);
        if (undo.dataset.archiveUndo === id) { undo.hidden = true; undo.onclick = null; }
        if (historyRequest) restoredDuringRead.add(id);
        if (history) { history = history.filter(item => item.work_id !== id); paint(); }
      }
      await refresh();
      if (action !== "restore" || !active() || !nav.isConnected || session.curId !== before || visit !== navigation) return;
      if (problem()) {
        if (history) void showArchive(false);
        host.showToast?.(say("workbench.assistant-workspace.restored-list-unread"));
      } else if (session.works.some(item => item.work_id === id)) choose(id);
    } catch (reason) { if (active()) host.showToast?.(reason, true); }
    finally {
      if (action === "restore") {
        restoring.delete(id);
        if (undo.dataset.archiveUndo === id) undo.disabled = false;
      }
    }
  };
  const showMenu = (from: HTMLButtonElement, work: AssistantWork) => {
    const id = work.work_id, on = store.get(scoped("pin:" + id)) === "1"; menu.replaceChildren();
    const item = (label: string, iconName: string, run: () => void) => { const btn = button(label, iconName, true); btn.className = "mw-menu__item"; btn.onclick = () => { menu.hidePopover(); from.focus({ preventScroll: true }); run(); }; menu.append(btn); };
    item(say("workbench.assistant-workspace.rename"), "edit", () => void update(work, "rename"));
    item(say(on ? "workbench.assistant-workspace.unpin" : "workbench.assistant-workspace.pin"), on ? "pin-off" : "pin", () => { store.set(scoped("pin:" + id), on ? null : "1"); paint(); from.focus(); });
    item(say("workbench.assistant-workspace.archive"), "archive", () => void update(work, "archive"));
    const box = from.getBoundingClientRect(); menu.showPopover();
    menu.style.left = Math.max(8, box.right - menu.offsetWidth) + "px"; menu.style.top = Math.min(innerHeight - menu.offsetHeight - 8, box.bottom + 2) + "px"; menu.querySelector("button")?.focus();
  };
  const renderer = createDirectoryListRenderer(opts, rows, button, choose, showMenu, update);
  function paint() {
    if (!nav.isConnected) return;
    if (scope !== scoped("current")) { scope = scoped("current"); reset(); }
    track();
    const failure = searchError ?? (history ? historyError : problem());
    feedback.hidden = !failure;
    if (failure) molisWorkRequest.show(error, failure, say("workbench.assistant-list.failed"));
    renderer.paint(input.value.trim().toLocaleLowerCase(), matches, history, historyRequest, searchRequest, failure);
  }
  archive.onclick = () => { void showArchive(!history); };
  create.onclick = () => choose();
  search.onclick = () => { find(input.hidden); (input.hidden ? search : input).focus(); };
  input.oninput = event => { if (!(event as InputEvent).isComposing) filter(); };
  input.addEventListener("compositionend", filter);
  retry.onclick = () => { if (searchError) filter(); else if (history) void showArchive(true); else void refresh(); };
  nav.addEventListener("keydown", event => {
    if (event.isComposing || event.defaultPrevented) return;
    if (event.key === "Escape" && !input.hidden && !menu.matches(":popover-open")) { event.preventDefault(); event.stopPropagation(); find(false); search.focus(); return; }
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && moveFocusByArrow(menu.matches(":popover-open") ? [...menu.querySelectorAll("button")] : [...rows.querySelectorAll("a")], event.target as Element, event.key)) event.preventDefault();
  });
  return { nav, paint, reset, step, focus: () => (input.hidden ? rows.querySelector<HTMLElement>("[aria-current]") ?? create : input).focus() };
}

interface PresentationOptions {
  island: HTMLElement; panel: HTMLElement; signal: AbortSignal; layout: ReturnType<typeof createLayout>;
  reading: ReturnType<typeof readingPlaces>; directory: ReturnType<typeof conversationDirectory>;
  say: ReadText; glyph(name: string): HTMLElement; refresh(): void; placeReferences(before: HTMLElement | null): void;
  session: Session; starters: ReturnType<typeof createStarters>; input: HTMLTextAreaElement; render(): void;
}

const focusStops = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>("button, a[href], input, textarea, select, [tabindex], [contenteditable=true]")]
    .filter(node => node.tabIndex >= 0 && !node.matches(":disabled") && !node.closest("[hidden], [inert]") && node.getClientRects().length);

function bindPresentationKeys(
  opts: { signal: AbortSignal; island: HTMLElement; directoryNav: HTMLElement; header: HTMLElement | null; side: HTMLElement; left: HTMLElement; right: HTMLElement; layout: ReturnType<typeof createLayout>; directory: ReturnType<typeof conversationDirectory>; isOn: () => boolean; isDrawer: () => boolean; closeDrawer: () => void; restore: () => void; front: () => HTMLElement | undefined },
) {
  const { signal, island, directoryNav, header, side, left, right, layout, directory, isOn, isDrawer, closeDrawer, restore, front } = opts;
  const mac = isMacPlatform();
  document.addEventListener("keydown", event => {
    if (!isOn() || event.defaultPrevented || event.isComposing || event.repeat) return;
    const close = !event.altKey && !event.shiftKey && event.key.toLowerCase() === "w" && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
    const delta = historyShortcut(event, mac);
    if (!close && !delta) return;
    if (document.querySelector("dialog[open]")) { if (close) event.preventDefault(); return; }
    event.preventDefault(); if (close) restore(); else directory.step(delta);
  }, { signal });
  document.addEventListener("molis:assistant-history", event => { if (isOn()) directory.step((event as CustomEvent<number>).detail); }, { signal });
  document.addEventListener("keydown", event => {
    if (!isOn() || event.defaultPrevented || event.isComposing || (event.key !== "Escape" && event.key !== "Tab") || document.querySelector("dialog[open], :popover-open, .mw-help-card, [data-work-task-float]:not(:empty)")) return;
    const sheet = front();
    if (event.key === "Tab") {
      if (!sheet || document.body.hasAttribute("data-side-reading")) return;
      const list = focusStops(sheet), at = list.indexOf(document.activeElement as HTMLElement);
      if (at < 0 || (event.shiftKey ? at === 0 : at === list.length - 1)) { event.preventDefault(); (event.shiftKey ? list.at(-1) : list[0])?.focus(); }
      return;
    }
    if (isDrawer()) { closeDrawer(); left.focus(); }
    else if (sheet === side && !document.body.hasAttribute("data-side-reading")) { layout.setSide(false); right.focus(); }
    else if (island.contains(event.target as Node)) return;
    else if (directoryNav.contains(event.target as Node) || header?.contains(event.target as Node)) restore();
    else return;
    event.preventDefault();
  }, { signal });
}

export function createPresentation({ island, panel, signal, layout, reading, directory, say, glyph, refresh, placeReferences, session, starters, input, render }: PresentationOptions) {
  const expand = island.querySelector<HTMLElement>("[data-assistant-expand]")!, retract = island.querySelector<HTMLElement>("[data-assistant-retract]")!;
  const workspace = island.closest<HTMLElement>("[data-workspace]") ?? document.body;
  const header = workspace.querySelector<HTMLElement>(".immersive-titlebar, .arrival-titlebar"), pane = workspace.querySelector<HTMLElement>("[data-directory-pane]");
  const control = (iconName: string, label: string) => { const b = el("button", "mw-btn mw-btn--ghost mw-btn--sm"); b.type = "button"; b.dataset.assistantChrome = ""; b.title = label; b.setAttribute("aria-label", label); b.append(glyph(iconName)); return b; };
  const fallback = control("sidebar", say("workbench.assistant-workspace.sidebar")); fallback.setAttribute("aria-controls", directory.nav.id);
  const left = workspace.querySelector<HTMLElement>("[data-directory-toggle]") ?? fallback;
  const chooserHistory = left === fallback ? (["back", "forward"] as const).map(dir => { const prev = dir === "back", b = control(prev ? "back" : "arrow", say(prev ? "workbench.immersive-shell.previous" : "workbench.immersive-shell.next")); b.dataset.workspaceHistory = dir; b.onclick = () => directory.step(prev ? -1 : 1); return b; }) : [];
  const right = control("panel", say("workbench.assistant-dock.information")); right.dataset.assistantInfoToggle = ""; right.setAttribute("aria-controls", "assistant-side");
  const tab = control("assistant", say("workbench.assistant-dock.restore")); tab.className = "assistant-workspace-tab"; tab.append(el("span", "", say("workbench.assistant-dock.assistant")), glyph("x"));
  const shade = el("button", "assistant-directory-dismiss"); shade.type = "button"; shade.tabIndex = -1; shade.setAttribute("aria-label", say("workbench.shell-page-renderer.collapse-directory"));
  const dismiss = workspace.querySelector<HTMLElement>("[data-directory-dismiss]") ?? shade;
  const fold = (selector: string, label: string, iconName: string) => {
    const node = panel.querySelector<HTMLElement>(selector)!, key = el("button", "assistant-block-head"); key.type = "button";
    key.append(el("span", "assistant-block-chevron"), glyph(iconName), el("span", "assistant-block-title", label)); key.setAttribute("aria-expanded", "true");
    key.onclick = () => key.setAttribute("aria-expanded", String(key.getAttribute("aria-expanded") !== "true"));
    return (active: boolean) => { if (active) node.prepend(key); else key.remove(); };
  };
  const tasks = fold(".assistant-board", say("workbench.assistant-workspace.board"), "list"), context = fold("[data-info-context]", say("workbench.assistant-dock.context-title"), "panel");
  const small = matchMedia("(max-width: 719px)"), side = panel.querySelector<HTMLElement>("[data-assistant-side]")!;
  let on = false, docked = true, drawer = false;
  // What waits for the person here belongs in sight of the words. The floating sheet keeps it under Details.
  const attention = panel.querySelector<HTMLElement>("[data-assistant-block=attention]")!, attentionHome = document.createComment("attention"), infoPane = panel.querySelector<HTMLElement>("[data-info-pane]")!;
  const talk = createTalk({ island, panel, workspace, session, signal, starters, input, say, glyph, restore: () => set(false), paintSide: layout.paintSide });
  const place = () => {
    const position = small.matches ? (drawer ? "over" : "closed") : (docked ? "open" : "closed");
    if (on) workspace.dataset.assistantDirectory = position;
    else delete workspace.dataset.assistantDirectory;
    workspace.dispatchEvent(new Event("molis:assistant-directory", { bubbles: true }));
    if (left === fallback) paintDirectorySwitch(workspace, left, position,
      drawer ? say("workbench.shell-page-renderer.collapse-directory") : say("workbench.assistant-workspace.sidebar"));
  };
  const toggle = (open: boolean) => { reading.reopen(); if (small.matches) { drawer = open; if (open && layout.sideOpen()) layout.setSide(false); } else docked = open; talk.move(place); reading.show(); };
  const closeDrawer = () => { if (drawer) toggle(false); }, front = () => drawer ? directory.nav : !layout.spacious() && layout.sideOpen() ? side : undefined;
  const set = (next: boolean) => {
    if (on === next) return;
    const seen = talk.seeGround();
    talk.move(() => change(next));
    talk.carryGround(seen);
    if ((session.problem || session.view?.problem) && !signal.aborted) render();
  };
  const change = (next: boolean) => {
    reading.reopen(); on = next; drawer = false;
    panel.toggleAttribute("data-max", on); document.body.toggleAttribute("data-assistant-max", on); expand.hidden = on; retract.hidden = !on; tasks(on); context(on);
    if (on) { attention.before(attentionHome); infoPane.prepend(attention); } else attentionHome.replaceWith(attention);
    if (on) { (pane ?? workspace).append(directory.nav); if (left === fallback) header?.prepend(fallback, ...chooserHistory); if (dismiss === shade) workspace.append(shade); header?.insertBefore(tab, header.querySelector(".desktop-titlebar-drag, .arrival-spacer")); header?.append(right); }
    else { directory.reset(); directory.nav.remove(); tab.remove(); right.remove(); fallback.remove(); shade.remove(); chooserHistory.forEach(button => button.remove()); }
    place(); talk.set(on); if (signal.aborted) return; layout.paintLayout(); placeReferences(on ? panel.querySelector("[data-info-context]") : null); reading.show(); if (on) { directory.paint(); refresh(); }
  };
  const restore = () => { set(false); (expand.checkVisibility() ? expand : island.querySelector<HTMLElement>("[data-assistant-more]"))?.focus({ preventScroll: true }); };
  const maximize = () => { set(true); (talk.start ? input : retract).focus({ preventScroll: true }); };
  expand.addEventListener("click", maximize, { signal }); island.querySelector("[data-assistant-expand-menu]")?.addEventListener("click", maximize, { signal }); retract.addEventListener("click", restore, { signal }); tab.onclick = restore;
  left.addEventListener("click", () => { if (!on) return; toggle(workspace.dataset.assistantDirectory === "closed"); if (drawer) directory.focus(); }, { signal });
  dismiss.addEventListener("click", () => { if (!drawer) return; closeDrawer(); left.focus({ preventScroll: true }); }, { signal }); small.addEventListener("change", () => { if (on) { drawer = false; place(); } }, { signal });
  right.onclick = () => { closeDrawer(); const back = workspace.querySelector<HTMLButtonElement>("[data-side-files-preview][data-returnable] [data-side-files-action=back]"); if (back) { back.click(); return; } reading.reopen(); talk.move(() => layout.setSide(!layout.sideOpen())); reading.show(); if (front() === side) focusStops(side)[0]?.focus(); };
  document.addEventListener("molis:side-shown", event => {
    if (!on) return;
    const { tab: sideTab, open, target, revealed } = (event as SideShown<FilesTarget>).detail;
    if (!open || revealed || sideTab === "files" && (target?.preview?.origin || target?.origin)) return;
    if (target || !document.body.hasAttribute("data-side-reading")) set(false);
  }, { signal });
  bindPresentationKeys({ signal, island, directoryNav: directory.nav, header, side, left, right, layout, directory, isOn: () => on, isDrawer: () => drawer, closeDrawer, restore, front });
  signal.addEventListener("abort", () => set(false), { once: true });
  return { set, paint: talk.paint, problem: talk.problem, showDirectory: () => { toggle(true); directory.focus(); refresh(); }, closeDrawer, restore, get on() { return on; } };
}
