import type { ProjectBriefSummary } from "../../arrival/project-brief.js";
import { $, $$, PERSONAL, storage } from "./directory.js";
import type { ArrivalMotion } from "./motion.js";

interface Brief {
  html: string;
  summary: ProjectBriefSummary;
}
interface BriefHost {
  detail: HTMLElement;
  list: HTMLElement;
  arrival: ArrivalMotion;
  rowOf(id: string): HTMLElement | null;
  nameOf(id: string): string;
  selected(): string | null;
}

export function createBrief({ detail, list, arrival, rowOf, nameOf, selected }: BriefHost) {
  let pending: AbortController | null = null;
  // The document's lang attribute is the page's language; a document without one (never a served workbench page) formats in the system language.
  const locale = () =>
    document.documentElement.lang || document.documentElement.dataset.uiLanguageTag || Intl.DateTimeFormat().resolvedOptions().locale;

  /* ───────── Time: “2 小时前”, kept true while the page is open ───────── */
  const dayKey = (date: Date) => date.getFullYear() + "-" + date.getMonth() + "-" + date.getDate();
  const ago = (iso: string | null) => {
    const at = iso ? new Date(iso) : null,
      now = new Date();
    if (!at || !Number.isFinite(at.getTime())) return "";
    const minutes = Math.max(0, Math.round((now.getTime() - at.getTime()) / 60000));
    if (minutes < 1) return globalThis.t.text("workbench.chooser-client.just-now");
    if (minutes < 60) return globalThis.t.text("workbench.chooser-client.n-min-ago", { n: minutes });
    if (minutes < 1440 && dayKey(at) === dayKey(now))
      return globalThis.t.text("workbench.chooser-client.n-h-ago", { n: Math.round(minutes / 60) });
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (dayKey(at) === dayKey(yesterday)) return globalThis.t.text("workbench.chooser-client.yesterday");
    if (minutes < 10080) return globalThis.t.text("workbench.chooser-client.n-n-ago", { n: Math.round(minutes / 1440) });
    return new Intl.DateTimeFormat(locale(), { month: "numeric", day: "numeric" }).format(at);
  };
  const refreshTimes = () => {
    $$("time[data-relative]", detail).forEach((node) => {
      node.textContent = ago(node.getAttribute("datetime"));
    });
    $$(".mw-dir-row", list).forEach((row) => {
      const caption = $("small", row),
        opened = row.dataset.openedAt;
      if (!caption || !opened || row.dataset.id === PERSONAL) return;
      const goal = row.dataset.current
        ? row.dataset.current + " · "
        : row.dataset.demo !== undefined
          ? globalThis.t.text("workbench.chooser-client.demo-data") + " · "
          : "";
      caption.textContent = goal + ago(opened);
    });
  };
  /* ───────── A project's brief ───────── */
  const cacheKey = (id: string) => "molis-work:brief:v1:" + locale() + ":" + id;
  const readCache = (id: string): (Brief & { at: number }) | null => {
    try {
      return JSON.parse(storage.local.get(cacheKey(id)) || "null");
    } catch {
      return null;
    }
  };
  const writeCache = (id: string, value: Brief & { at: number }) => storage.local.set(cacheKey(id), JSON.stringify(value));
  const fill = (template: string, values: Record<string, string>) => {
    const node = document.importNode($<HTMLTemplateElement>('template[data-tpl="' + template + '"]').content, true);
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode())
      for (const key of Object.keys(values)) text.nodeValue = text.nodeValue!.split("{" + key + "}").join(values[key]);
    $$('[data-id="{id}"]', node).forEach((element) => element.setAttribute("data-id", values.id || ""));
    return node;
  };
  const show = (node: DocumentFragment, { animate = true } = {}) => {
    detail.replaceChildren(node);
    detail.scrollTop = 0;
    const brief = detail.firstElementChild!;
    if (animate) {
      arrival.arrive(
        brief,
        [
          { opacity: 0.4, transform: "translateY(7px)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: 420 },
      );
      $$(".mw-progress-track__bar", brief).forEach((bar, index) =>
        arrival.arrive(bar, [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: 420, delay: 120 + index * 45 }),
      );
      arrival.cascade($$(".mw-brief__list .mw-dir-row, .mw-brief__recent li", brief), { delay: 160, step: 40 });
    }
    refreshTimes();
  };
  const setBrief = (html: string, options?: { animate: boolean }) => {
    const holder = document.createElement("template");
    holder.innerHTML = html;
    show(holder.content, options);
  };
  /** The row says what the brief found: how far along, what is current, what waits. */
  const paintRow = (summary: ProjectBriefSummary) => {
    const row = rowOf(summary.project_id);
    if (!row) return;
    const headline = $(".mw-dir-row__headline", row);
    $(".mw-dir-row__count", headline)?.remove();
    $(".mw-dir-row__status", headline)?.remove();
    if (summary.progress_total) {
      const count = document.createElement("span");
      count.className = "mw-dir-row__count";
      count.textContent = summary.progress_done + "/" + summary.progress_total;
      count.title = globalThis.t.text("workbench.chooser-client.done-total-total-done", {
        done: summary.progress_done!,
        total: summary.progress_total,
      });
      headline.append(count);
    }
    if (summary.waiting) {
      const status = document.createElement("span");
      status.className = "mw-status mw-status--attention mw-status--plain mw-dir-row__status";
      status.dataset.slot = "status";
      status.innerHTML = '<svg aria-hidden="true"><use href="#icon-status-needs-you"></use></svg><span></span>';
      $("span", status).textContent = globalThis.t.text("workbench.chooser-client.n-waiting", { n: summary.waiting });
      headline.append(status);
    }
    row.dataset.current = summary.current && summary.progress_done !== summary.progress_total ? summary.current : "";
    refreshTimes();
  };
  const SETTLE_MS = 160;
  const loadBrief = async (id: string, { force = false, immediate = false } = {}) => {
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    const cached = readCache(id);
    if (cached && cached.html) {
      setBrief(cached.html);
      paintRow(cached.summary);
    } else show(fill("loading", { name: nameOf(id), id }), { animate: false });
    // Moving down the list asks the Host for nothing until the person stops on a project (it opens the project to read it).
    // What was read before shows at once; the first look and a retry do not wait.
    if (!immediate && !force) {
      await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
      if (controller.signal.aborted || selected() !== id) return;
    }
    try {
      const result = await molisWorkRequest<Brief>("/api/projects/" + encodeURIComponent(id) + "/brief", {
        signal: controller.signal,
        fallback: globalThis.t.text("workbench.chooser-client.request-failed-try-again"),
      });
      if (controller.signal.aborted || selected() !== id) return;
      paintRow(result.summary);
      writeCache(id, { html: result.html, summary: result.summary, at: Date.now() });
      // The brief that was already showing is left alone when nothing changed; a different one arrives.
      if (!cached || cached.html !== result.html) setBrief(result.html, { animate: !cached });
    } catch (error) {
      if (controller.signal.aborted || selected() !== id) return;
      const node = fill("error", { name: nameOf(id), id });
      molisWorkRequest.show(
        $(".mw-empty p", node),
        error,
        globalThis.t.text("workbench.chooser-client.project-didn-t-answer-time-can-still-open"),
      );
      if (cached?.html) {
        const hint = $(".mw-empty", node);
        const when = new Date(cached.at).toLocaleString(locale());
        const note = document.createElement("p");
        note.dataset.briefCachedAt = "";
        note.textContent = globalThis.t.text("workbench.chooser-client.cached-at", { time: when });
        $("p", hint)?.after(note);
        hint.setAttribute("role", "status");
        detail.prepend(hint);
      } else show(node, { animate: false });
    }
  };
  const showNone = (query: string) => {
    pending?.abort();
    show(fill("none", { q: query.trim() }), { animate: false });
  };

  function restoreRows() {
    $$(".mw-dir-row", list).forEach((row) => {
      if (row.dataset.id !== PERSONAL) {
        const summary = readCache(row.dataset.id!)?.summary;
        if (summary) paintRow(summary);
      }
    });
  }
  return { showNone, showEmpty: () => show(fill("nobody", {}), { animate: false }), loadBrief, restoreRows, refreshTimes };
}
