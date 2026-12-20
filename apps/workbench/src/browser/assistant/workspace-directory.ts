import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { el, keyed, placer, setText } from "./stage.js";
import type { Api, Host, ReadText, Session, Store } from "./types.js";
import { workLink } from "./work-list.js";
import { workUrl } from "./work-stream.js";

interface Options {
  session: Session;
  api: Api;
  host: Host;
  say: ReadText;
  store: Store;
  scoped(name: string): string;
  glyph(name: string): HTMLElement;
  start(): void;
  select(id: string | null): void;
  mark(work: AssistantWork): string;
  describe(work: AssistantWork): string;
  problem(): unknown;
  refresh(): Promise<void>;
}

function bucket(at: string, today: Date) {
  const start = new Date(today);
  const time = Date.parse(at);
  if (time >= start.setHours(0, 0, 0, 0)) return 1;
  if (time >= start.setDate(start.getDate() - 1)) return 2;
  return time >= start.setDate(start.getDate() - 6) ? 3 : 4;
}

/** A second view of the authorized list, including the same links for opening a work in another window. */
export function conversationDirectory({ session, api, host, say, store, scoped, glyph, start, select, mark, describe, problem, refresh }: Options) {
  const nav = el("nav", "assistant-directory"), head = el("div", "conversation-tools"), rows = el("div", "conversation-list");
  nav.id = "assistant-directory";
  nav.setAttribute("aria-label", say("workbench.assistant-workspace.sidebar"));
  const button = (label: string, icon: string, show = false) => {
    const key = el("button");
    key.type = "button"; key.title = label; key.setAttribute("aria-label", label);
    key.append(glyph(icon));
    if (show) key.append(el("span", "", label));
    return key;
  };
  const create = button(say("workbench.assistant-workspace.new"), "edit", true);
  const search = button(say("workbench.assistant-workspace.search"), "search");
  const input = el("input", "mw-input");
  input.type = "search"; input.hidden = true; input.placeholder = search.title;
  input.setAttribute("aria-label", search.title);
  const feedback = el("div", "conversation-feedback"), error = el("p"), retry = button(say("workbench.assistant-stream.refresh"), "refresh", true);
  feedback.setAttribute("role", "alert"); feedback.hidden = true; feedback.append(error, retry);
  const undo = button(say("workbench.assistant-workspace.undo"), "undo", true);
  undo.hidden = true; undo.dataset.archiveUndo = "";
  const archive = button(say("workbench.assistant-workspace.archive-list"), "archive", true);
  archive.dataset.archives = "";
  head.append(create, input, search); nav.append(head, feedback, rows, undo, archive);
  const pinKey = (id: string) => scoped("pin:" + id);
  const pinned = (id: string) => store.get(pinKey(id)) === "1";
  const menu = el("div", "conversation-menu mw-menu");
  menu.popover = "auto";
  nav.append(menu);
  let last = "", scope = "";
  let history: AssistantWork[] | undefined, historyRequest: AbortController | undefined, historyError: unknown;
  // Only an explicit visit reads archived work. It never enters the active session or draft list.
  const showArchive = async (show: boolean) => {
    historyRequest?.abort(); historyRequest = undefined; historyError = undefined;
    history = show ? [] : undefined;
    archive.setAttribute("aria-pressed", String(show));
    input.value = ""; rows.scrollTop = 0;
    if (!show) { paint(); return; }
    const request = historyRequest = new AbortController();
    paint();
    try {
      let cursor: string | null = null;
      do {
        const path = "/works?archived=true" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
        const page: { items: AssistantWork[]; next_cursor: string | null } = await api(path, "GET", undefined, undefined, request.signal);
        if (request.signal.aborted) return;
        history!.push(...page.items); cursor = page.next_cursor;
      } while (cursor);
    } catch (reason) {
      if (request.signal.aborted) return;
      history = []; historyError = reason;
    }
    historyRequest = undefined; paint();
  };
  archive.onclick = () => { void showArchive(!history); };
  const find = (on: boolean) => {
    create.hidden = on; input.hidden = !on;
    search.replaceChildren(glyph(on ? "x" : "search"));
    search.setAttribute("aria-expanded", String(on));
    if (!on) { input.value = ""; paint(); }
  };
  function reset() {
    if (menu.matches(":popover-open")) menu.hidePopover();
    undo.hidden = true; undo.onclick = null;
    historyRequest?.abort(); historyRequest = undefined; history = undefined; historyError = undefined;
    archive.setAttribute("aria-pressed", "false");
    last = ""; rows.replaceChildren(); feedback.hidden = true;
    input.value = ""; input.hidden = true; create.hidden = false;
    search.replaceChildren(glyph("search")); search.setAttribute("aria-expanded", "false");
  }
  const choose = (id?: string) => {
    if (history) void showArchive(false);
    find(false);
    if (id) select(id); else start();
  };
  create.onclick = () => choose();
  search.onclick = () => { find(input.hidden); (input.hidden ? search : input).focus(); };
  input.oninput = () => paint();
  retry.onclick = () => { if (history) void showArchive(true); else void refresh(); };
  const update = async (work: AssistantWork, action: "rename" | "archive" | "restore") => {
    const before = session.curId, id = work.work_id, here = scoped("current"), name = say("workbench.assistant-workspace.rename");
    const active = () => !session.signal.aborted && scoped("current") === here;
    const title = action === "rename" ? await globalThis.molisWorkPagePrompt({ title: name, confirmLabel: name }, work.title, session.signal) : null;
    if (action === "rename" && (!title?.trim() || title === work.title)) return;
    if (action === "archive" && !await globalThis.molisWorkPageConfirm({
      title: say("workbench.assistant-workspace.archive"), body: say("workbench.assistant-workspace.archive-body", { title: work.title }),
      confirmLabel: say("workbench.assistant-workspace.archive"),
    }, session.signal)) return;
    if (!active()) return;
    const suffix = action === "rename" ? "/rename" : "/archive";
    const path = "/works/" + encodeURIComponent(id) + suffix;
    try {
      await api(path, "POST", action === "rename" ? { title } : { archived: action === "archive" }, workUrl(work, session, host.route, suffix));
      if (!active()) return;
      if (action === "archive") {
        if (session.curId === id) select(null);
        undo.hidden = false;
        undo.onclick = () => { void update(work, "restore"); };
      } else if (action === "restore") { undo.hidden = true; undo.onclick = null; }
      await refresh();
      if (action === "restore" && active() && nav.isConnected && session.curId === before && session.works.some(item => item.work_id === id)) choose(id);
    } catch (reason) {
      if (active()) host.showToast?.(reason, true);
    }
  };
  const options = (from: HTMLButtonElement, work: AssistantWork) => {
    const id = work.work_id, on = pinned(id);
    menu.replaceChildren();
    const option = (label: string, icon: string, run: () => void) => {
      const item = button(label, icon, true);
      item.className = "mw-menu__item";
      item.onclick = () => { menu.hidePopover(); from.focus({ preventScroll: true }); run(); };
      menu.append(item);
    };
    option(say("workbench.assistant-workspace.rename"), "edit", () => void update(work, "rename"));
    option(say(on ? "workbench.assistant-workspace.unpin" : "workbench.assistant-workspace.pin"), on ? "pin-off" : "pin", () => {
      store.set(pinKey(id), on ? null : "1"); paint(); from.focus();
    });
    option(say("workbench.assistant-workspace.archive"), "archive", () => void update(work, "archive"));
    const box = from.getBoundingClientRect();
    menu.showPopover();
    menu.style.left = Math.max(8, box.right - menu.offsetWidth) + "px";
    menu.style.top = Math.min(innerHeight - menu.offsetHeight - 8, box.bottom + 2) + "px";
    menu.querySelector("button")?.focus();
  };
  function paint() {
    if (!nav.isConnected) return;
    if (scope !== scoped("current")) { scope = scoped("current"); reset(); }
    const query = input.value.trim().toLocaleLowerCase(), today = new Date(), failure = history ? historyError : problem();
    feedback.hidden = !failure;
    if (failure) molisWorkRequest.show(error, failure, say("workbench.assistant-list.failed"));
    const groups = [say("workbench.assistant-workspace.pinned"), say("workbench.assistant-workspace.today"),
      say("workbench.assistant-workspace.yesterday"), say("workbench.assistant-workspace.week"), say("workbench.assistant-workspace.earlier")];
    const visible = (work: AssistantWork) => !query || work.title.toLocaleLowerCase().includes(query);
    if (history) {
      const filtered = history.filter(visible);
      const next = JSON.stringify(["archived", query, !!historyRequest, !!failure, filtered.map(work => [work.work_id, work.title])]);
      if (last === next) return;
      last = next;
      rows.replaceChildren(el("h3", "", say("workbench.assistant-workspace.archive-list")));
      if (historyRequest) rows.append(el("p", "", say("workbench.assistant-workspace.loading")));
      else if (!failure && !filtered.length) rows.append(el("p", "", say(query ? "workbench.assistant-workspace.empty" : "workbench.assistant-workspace.archive-empty")));
      else for (const work of filtered) {
        const entry = button(say("workbench.assistant-workspace.restore", { title: work.title }), "undo");
        entry.append(el("span", "", work.title));
        entry.onclick = async () => { entry.disabled = true; try { await update(work, "restore"); } finally { entry.disabled = false; } };
        rows.append(entry);
      }
      return;
    }
    const items = session.works.filter(visible)
      .map(work => ({ id: work.work_id, title: work.title, group: pinned(work.work_id) ? 0 : bucket(work.updated_at, today), note: describe(work), state: mark(work) }));
    const next = JSON.stringify([groups, items, session.curId, !!query, !!failure]);
    if (last === next) return;
    last = next;
    const put = placer(rows), kept = new Set<Element>();
    const existing = new Map([...rows.querySelectorAll<HTMLElement>("[data-conversation]")].map(row => [row.dataset.conversation, row]));
    if (!items.length && !failure) kept.add(put(el("p", "assistant-muted", say(query ? "workbench.assistant-workspace.empty" : "workbench.assistant-island.no-work-yet-send-message-start-first-one"))));
    groups.forEach((label, index) => {
      const children = items.filter(item => item.group === index);
      if (!children.length) return;
      const heading = keyed(rows, "data-group", String(index), () => el("h3"));
      setText(heading, label); kept.add(put(heading));
      for (const { id, title, note, state } of children) {
        let row = existing.get(id);
        if (!row) {
          const line = el("div", "conversation-row"), link = workLink(id, "conversation-link", () => choose(id));
          const more = button("", "more");
          link.dataset.workId = id;
          more.onclick = () => {
            const work = session.works.find(item => item.work_id === id);
            if (work) options(more, work);
          };
          line.dataset.conversation = id;
          line.append(link, more);
          row = line;
        }
        const link = row.firstElementChild as HTMLAnchorElement, more = row.lastElementChild as HTMLButtonElement;
        setText(link, title); link.title = title + " · " + note; link.dataset.mark = state;
        if (id === session.curId) link.setAttribute("aria-current", "true"); else link.removeAttribute("aria-current");
        more.title = say("workbench.assistant-workspace.more", { title }); more.setAttribute("aria-label", more.title);
        kept.add(put(row));
      }
    });
    for (const node of [...rows.children]) if (!kept.has(node)) node.remove();
  }
  nav.addEventListener("keydown", event => {
    if (event.isComposing || event.defaultPrevented) return;
    if (event.key === "Escape" && !input.hidden && !menu.matches(":popover-open")) {
      event.preventDefault(); event.stopPropagation(); find(false); search.focus(); return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const list = menu.matches(":popover-open") ? [...menu.querySelectorAll("button")] : [...rows.querySelectorAll("a")];
    if (!list.length) return;
    const i = list.findIndex(node => node === event.target);
    event.preventDefault();
    list[(i + (event.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]?.focus();
  });
  return { nav, paint, reset, focus: () => (rows.querySelector<HTMLElement>("[aria-current]") ?? create).focus() };
}
