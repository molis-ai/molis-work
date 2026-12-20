import { renderRecordTabs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { boardOf, boardWords, presentBoard, verified } from "./board-lines.js";
import type { createLayout } from "./layout.js";
import { el, placer } from "./stage.js";
import type { taskRecords } from "./task-records.js";
import type { Host, ReadText, Session } from "./types.js";

interface Options {
  island: HTMLElement;
  panel: HTMLElement;
  thread: HTMLElement;
  side: HTMLElement;
  host: Host;
  session: Session;
  layout: ReturnType<typeof createLayout>;
  records: ReturnType<typeof taskRecords>;
  say: ReadText;
  retry(): void;
  signal: AbortSignal;
}

// Do not replace the rows, their spinning marks or focus on a tick. An id is
// stable even when another task has the same title or moves to another stage.
function patchBoard(root: HTMLElement, html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const next = template.content.firstElementChild!, drawn = root.firstElementChild;
  if (!drawn) { root.append(next); return; }
  const sync = (node: Element, source: Element) => {
    for (const attr of node.getAttributeNames()) if (!source.hasAttribute(attr)) node.removeAttribute(attr);
    for (const attr of source.attributes) if (node.getAttribute(attr.name) !== attr.value) node.setAttribute(attr.name, attr.value);
  };
  sync(drawn, next);
  const before = new Map([...drawn.children].map(node => [node.getAttribute("data-task"), node]));
  const put = placer(drawn);
  for (const item of [...next.children]) {
    const id = item.getAttribute("data-task"), existing = before.get(id);
    let row = item;
    if (existing?.tagName === item.tagName) {
      before.delete(id); row = existing;
      if (!existing.isEqualNode(item)) {
        sync(existing, item);
        if (!id) existing.textContent = item.textContent;
        else {
          const children = new Map([...existing.children].map(node => [node.className, node]));
          let at = existing.firstElementChild;
          for (const element of [...item.children]) {
            const old = children.get(element.className);
            if (old) children.delete(element.className);
            if (old && !old.isEqualNode(element)) {
              sync(old, element);
              if (old.innerHTML !== element.innerHTML) old.replaceChildren(...element.childNodes);
            }
            const live = old ?? element;
            if (live !== at) existing.insertBefore(live, at);
            at = live.nextElementSibling;
          }
          for (const stale of children.values()) stale.remove();
        }
      }
    }
    put(row);
  }
  for (const old of before.values()) old.remove();
}

export function taskBoard({ island, panel, thread, side, host, session, layout, records, say, retry, signal }: Options) {
  const column = el("div", "assistant-board-tabs"), pane = el("section", "assistant-board"), rows = el("div");
  const retryBox = el("div", "assistant-board-retry"), glance = el("div", "assistant-board-glance");
  // A conversation occupies the same circle as the project's overview, with the scope of this board.
  const ring = el("button", "mw-capsule__state assistant-board-ring");
  const line = island.closest<HTMLElement>("[data-work-line]");
  island.append(ring);
  ring.type = "button"; ring.dataset.boardOpen = ""; ring.hidden = true;
  pane.setAttribute("role", "tabpanel"); pane.id = "assistant-board"; pane.hidden = column.hidden = true;
  pane.append(rows, retryBox); side.prepend(column, pane);
  const opened = new Map<string, boolean>();
  let information = false, land = true, prior = "", priorTabs = "", priorRetry = "", priorRing = "", priorGlance = "";
  let timer = 0, frame = 0;
  const clear = () => { clearTimeout(timer); cancelAnimationFrame(frame); timer = frame = 0; };
  const here = () => !document.hidden && !panel.hidden;
  const focusTop = () => {
    const row = pane.querySelector<HTMLElement>('button[data-state=waiting],button[data-request-task]')
      ?? pane.querySelector<HTMLElement>('button[data-state=running]:not([data-stage]),button[data-state=checking],button[data-state=failed]')
      ?? pane.querySelector<HTMLElement>("button");
    if (row) row.focus({ preventScroll: true });
    if (row && land) {
      const phase = row.previousElementSibling?.hasAttribute("data-phase") ? row.previousElementSibling : row;
      pane.scrollTop += phase.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientHeight / 2;
    }
    land = false;
  };
  const show = () => {
    information = false; land = true;
    if (panel.hasAttribute("data-max")) {
      if (!layout.sideOpen()) layout.setSide(true);
      pane.querySelector<HTMLElement>(".assistant-block-head[aria-expanded=false]")?.click();
      draw();
    } else if (!layout.spacious()) records.openBoard(glance.querySelector("button") ?? ring);
    else draw();
    focusTop();
  };
  const unfold = (node: HTMLElement, show: boolean) => {
    const before = node.previousElementSibling, held = node === document.activeElement;
    opened.set(node.dataset.task!, show);
    draw();
    // A count of finished tasks is replaced by its contents on expansion.
    if (held && !node.isConnected && document.activeElement === document.body) {
      const first = before?.nextElementSibling;
      const target = first instanceof HTMLButtonElement ? first : before;
      if (target instanceof HTMLElement) target.focus({ preventScroll: true });
    }
  };
  const click = (event: Event) => {
    const node = (event.target as Element).closest<HTMLElement>("button");
    if (!node) return;
    if (node.hasAttribute("data-board-open")) { show(); return; }
    if (node.hasAttribute("data-board-retry")) { retry(); return; }
    if (node.dataset.recordTab && column.contains(node)) {
      information = node.dataset.recordTab === "info";
      draw(); column.querySelector<HTMLElement>('[aria-selected="true"]')?.focus(); return;
    }
    if (node.dataset.requestTask) { records.openTask(node.dataset.requestTask, node); return; }
    const id = node.dataset.task;
    if (!id || !rows.contains(node)) return;
    if (node.hasAttribute("data-board-group")) {
      unfold(node, node.getAttribute("aria-expanded") !== "true");
    } else records.openTask(id, node);
  };
  column.addEventListener("click", click, { signal });
  pane.addEventListener("click", click, { signal });
  ring.addEventListener("click", click, { signal });
  glance.addEventListener("click", click, { signal });
  column.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    information = event.key === "End" || (event.key !== "Home" && !information);
    draw(); column.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }, { signal });
  pane.addEventListener("keydown", event => {
    const buttons = [...pane.querySelectorAll<HTMLButtonElement>("button")], at = buttons.indexOf(event.target as HTMLButtonElement);
    const row = buttons[at];
    if (!row) return;
    if (row.hasAttribute("data-board-group") && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
      event.preventDefault(); unfold(row, event.key === "ArrowRight"); return;
    }
    const next = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : undefined;
    if (next !== undefined) { event.preventDefault(); buttons[next]?.focus(); }
  }, { signal });

  function draw() {
    clear();
    if (signal.aborted) return;
    // Home can explicitly open a project list with the conversation still the
    // input receiver. Its own tab has the column until the person goes back.
    const projectList = side.dataset.info && side.dataset.info !== "info";
    const { board, view } = session, own = Boolean(board && !projectList && !panel.hidden && island.dataset.receiver !== "page");
    const active = own && board?.kind !== "loading" && (board?.kind === "unreadable" || !!boardOf(board)?.tasks.length);
    const before = panel.hasAttribute("data-with-board");
    panel.toggleAttribute("data-personal-thread", own);
    panel.toggleAttribute("data-with-board", active);
    line?.toggleAttribute("data-thread-scope", own);
    if (!own || !active || !view || !board) {
      column.hidden = ring.hidden = pane.hidden = true; glance.remove(); side.removeAttribute("data-task-list");
      if (before) { records.closeBoard(); information = false; land = true; }
      if (!board || !view || !boardOf(board)?.tasks.length) {
        opened.clear(); rows.replaceChildren(); retryBox.replaceChildren(); ring.replaceChildren(); glance.replaceChildren();
        for (const key of ["title", "aria-label", "aria-controls", "data-state"]) ring.removeAttribute(key);
        prior = priorRetry = priorRing = priorGlance = "";
      }
      return;
    }
    const maximized = panel.hasAttribute("data-max");
    const inline = !maximized && !layout.spacious();
    if (!inline) {
      const selected = records.onBoard();
      records.closeBoard();
      if (selected) return;
    }
    const inPlace = inline && records.onBoard();
    if (inPlace && pane.parentElement !== thread.parentElement) thread.before(pane);
    if (!inPlace && pane.parentElement !== side) column.after(pane);
    column.hidden = inline || maximized;
    pane.hidden = inline ? !inPlace : !maximized && information;
    pane.setAttribute("role", maximized ? "region" : "tabpanel");
    side.toggleAttribute("data-task-list", !maximized && !inline && !information);
    const words = say("workbench.assistant-board.tasks");
    const html = renderRecordTabs({ label: say("workbench.work-line.info-column"), tabs: [
      { id: "tasks", label: words, current: !information, attrs: { "aria-controls": pane.id, tabindex: information ? -1 : 0 } },
      { id: "info", label: say("workbench.assistant-dock.information"), current: information, attrs: { "aria-controls": "info-pane", tabindex: information ? 0 : -1 } },
    ] });
    if (html !== priorTabs) { priorTabs = html; column.innerHTML = html; }
    const focus = document.activeElement;
    const focused = focus instanceof HTMLElement && rows.contains(focus) ? focus.dataset.task : undefined;
    const result = presentBoard(board, view, say, host, opened, records.current(), focused);
    if (prior !== result.body) { prior = result.body; patchBoard(rows, result.body); }
    if (priorRetry !== result.retry) { priorRetry = result.retry; retryBox.innerHTML = result.retry; }
    if (priorRing !== result.ring) { priorRing = result.ring; ring.innerHTML = result.ring; }
    ring.hidden = false;
    ring.title = result.title; ring.setAttribute("aria-label", result.title); ring.setAttribute("aria-controls", pane.id);
    // The capsule shows who needs to act. Its mark retains the exact state, including failure or a pending check.
    ring.dataset.state = result.mark === "waiting" ? "wait" : result.mark === "running" ? "run" : "idle";
    if (inline) {
      if (priorGlance !== result.glance) {
        priorGlance = result.glance;
        const focused = glance.contains(document.activeElement);
        glance.innerHTML = result.glance;
        if (focused) glance.querySelector("button")?.focus({ preventScroll: true });
      }
      if (thread.lastElementChild !== glance) thread.append(glance);
    } else glance.remove();
    if (land && !pane.hidden && here()) frame = requestAnimationFrame(() => {
      frame = 0;
      const at = pane.querySelector<HTMLElement>('[data-state=waiting],[data-alert=waiting]') ?? pane.querySelector<HTMLElement>('[data-state=running]:not([data-stage])');
      if (at) pane.scrollTop += at.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientHeight / 2;
      land = false;
    });
    if (here() && !pane.hidden && verified(board)) {
      const started = new Map(board.view?.tasks.map(task => [task.id, task.started_at_ms]));
      const clocks = [...rows.querySelectorAll<HTMLElement>('[data-state=running][data-task]:not([data-stage]) .mw-task-line__note')].flatMap(label => {
        const start = started.get(label.parentElement!.dataset.task!);
        return start === undefined ? [] : [{ label, start }];
      });
      // Refresh just the visible elapsed words, never parse a fresh board on a tick.
      const tick = () => {
        if (signal.aborted || !here() || pane.hidden || session.board !== board) return;
        const now = Date.now(), words = boardWords(say);
        for (const { label, start } of clocks) {
          const next = words.elapsed(Math.max(0, now - start));
          if (label.textContent !== next) label.textContent = next;
        }
        timer = window.setTimeout(tick, 1000);
      };
      if (clocks.length) timer = window.setTimeout(tick, 1000);
    }
  }
  document.addEventListener("visibilitychange", draw, { signal });
  signal.addEventListener("abort", () => { clear(); ring.remove(); line?.removeAttribute("data-thread-scope"); }, { once: true });
  return { draw };
}
