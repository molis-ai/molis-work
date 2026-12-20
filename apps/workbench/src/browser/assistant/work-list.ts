import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { createHead } from "./head.js";
import { el, keyed, placer, setText, typeableOrCap } from "./stage.js";
import type { ReadText, Session, Store } from "./types.js";

// Keep the destination in the fragment, out of request logs and referrers.
// Only a work found in the receiving page's own authorized list may open.
const address = "#assistant-work=";
export function requestedWork() {
  if (!location.hash.startsWith(address)) return;
  const id = new URLSearchParams(location.hash.slice(1)).get("assistant-work");
  history.replaceState(history.state, "", location.pathname + location.search);
  return id;
}

export function workLink(id: string, styles: string, pick: () => void) {
  const link = el("a", styles);
  link.href = location.pathname + address + encodeURIComponent(id);
  link.rel = "noopener";
  link.addEventListener("click", event => {
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    pick();
  });
  return link;
}

interface Options {
  nav: HTMLElement;
  spacious(): boolean;
  directory(): { showDirectory(): void } | undefined;
  toggle: HTMLElement;
  island: HTMLElement;
  field: HTMLTextAreaElement;
  heading: ReturnType<typeof createHead>;
  readText: ReadText;
  session: Session;
  store: Store;
  scoped(key: string): string;
  stateLabel(state: string): string;
  scopeLabel(scope: AssistantWork["scope"], title?: string): string;
  ringState(state: string): string;
  problem(): unknown;
  refresh(): Promise<void>;
  select(id: string): void;
}

export function createWorkList({
  nav, toggle, island, spacious, directory, field, heading, readText, session, store, scoped, stateLabel, scopeLabel, ringState, problem, refresh, select,
}: Options) {
  const more = island.querySelector<HTMLElement>("[data-assistant-more]");
  let fromAdd = false;
  const fresh = el("button", "assistant-works-item assistant-works-new");
  fresh.type = "button"; fresh.dataset.workId = "new";
  fresh.addEventListener("click", () => { setWorks(false); heading.startNew(); typeableOrCap(field, session.signal); });
  const error = el("div", "assistant-muted"), message = el("p");
  const retry = el("button", "mw-btn mw-btn--secondary mw-btn--sm");
  retry.type = "button";
  retry.addEventListener("click", async () => {
    retry.disabled = true;
    try { await refresh(); } finally { retry.disabled = false; }
  });
  error.setAttribute("role", "alert"); error.append(message, retry);
  let previous = "", lastProblem: unknown;
  function paintList() {
    if (nav.hidden) return;
    const labels = [readText("workbench.assistant-island.group-waiting"), readText("workbench.assistant-island.group-in-progress"),
      readText("workbench.assistant-island.group-recent")];
    const rows = session.works.map(work => {
      const mark = heading.markOf(work);
      const group = mark === "waiting" ? 0 : work.state === "running" || work.state === "paused" ? 1 : 2;
      const meta = stateLabel(work.state) + " · " + scopeLabel(work.scope, work.scope_title);
      return { work, group, mark, meta };
    });
    const start = readText("workbench.assistant-island.new-work-2");
    const empty = readText("workbench.assistant-island.no-work-yet-send-message-start-first-one");
    const failed = problem();
    const signature = JSON.stringify([start, empty, session.curId, labels, rows.map(({ work, mark, meta }) => [work.work_id, work.title, work.state, mark, meta])]);
    if (signature === previous && lastProblem === failed) return;
    previous = signature; lastProblem = failed;
    const focused = nav.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const put = placer(nav), kept = new Set<Element>();
    const place = (item: HTMLElement) => kept.add(put(item));
    setText(fresh, start); place(fresh);
    if (failed) {
      molisWorkRequest.show(message, failed, readText("workbench.assistant-list.failed"));
      setText(retry, readText("workbench.assistant-stream.refresh"));
      place(error);
    } else if (!rows.length) {
      const note = keyed(nav, "data-empty", "", () => el("p", "assistant-muted"));
      setText(note, empty); place(note);
    }
    const byId = new Map([...nav.querySelectorAll<HTMLAnchorElement>("a[data-work-id]")].map(item => [item.dataset.workId, item]));
    labels.forEach((label, index) => {
      const group = rows.filter(row => row.group === index);
      if (!group.length) return;
      const name = keyed(nav, "data-group", String(index), () => el("p", "assistant-works-group"));
      setText(name, label); place(name);
      for (const { work, mark, meta: note } of group) {
        const id = work.work_id;
        let item = byId.get(id);
        if (!item) {
          item = workLink(id, "assistant-works-item", () => { setWorks(false); select(id); });
          item.dataset.workId = id;
          const head = el("span", "assistant-works-head");
          head.append(heading.tabMark(mark, work), el("span", "assistant-works-title"));
          item.append(head, el("span", "assistant-works-meta"));
        } else if (item.dataset.mark !== mark || item.lastElementChild!.getAttribute("data-state") !== work.state) {
          item.firstElementChild!.firstElementChild!.replaceWith(heading.tabMark(mark, work));
        }
        const head = item.firstElementChild!, meta = item.lastElementChild! as HTMLElement;
        item.dataset.mark = mark;
        if (id === session.curId) item.setAttribute("aria-current", "true"); else item.removeAttribute("aria-current");
        setText(head.lastElementChild!, work.title);
        setText(meta, note);
        meta.dataset.state = work.state; meta.dataset.mwState = ringState(work.state);
        place(item);
      }
    });
    for (const item of [...nav.children]) if (!kept.has(item)) item.remove();
    if (focused && document.activeElement !== focused) (focused.isConnected ? focused : fresh).focus({ preventScroll: true });
  }
  function setWorks(open: boolean, explicit: boolean | "add" = true) {
    const workspace = open && directory();
    if (workspace) return workspace.showDirectory();
    if (open) fromAdd = explicit === "add";
    nav.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (explicit && spacious()) store.set(scoped("works-open"), open ? "1" : null);
    if (!open) {
      if (previous) { nav.replaceChildren(); previous = ""; lastProblem = undefined; }
      return;
    }
    paintList();
    if (explicit) {
      (nav.querySelector<HTMLElement>("[aria-current]") ?? fresh).focus();
      void refresh();
    }
  }
  const restore = () => setWorks(spacious() && store.get(scoped("works-open")) === "1", false);
  toggle.addEventListener("click", () => setWorks(nav.hidden), { signal: session.signal });
  nav.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation(); setWorks(false);
      (fromAdd ? island.querySelector<HTMLElement>("[data-composer-add]") : more)?.focus({ preventScroll: true });
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = [...nav.querySelectorAll<HTMLElement>("a,button:enabled")];
    const at = items.indexOf(document.activeElement as HTMLElement);
    event.preventDefault();
    items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  }, { signal: session.signal });
  return { paintList, setWorks, restore };
}
