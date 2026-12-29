import type { DirectoryList, DirectoryListRow, DirectoryPageQuery } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { UI_ITEM_TITLE_LIMIT, type TextRef, type UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml as esc, PLATFORM_TEXT_OWNER, renderButton, renderDirectoryPage, renderDirectoryViews, say, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FrameScope } from "./types.js";

type Client = UiPluginClientHost<HTMLElement>;
const size = 60;

/** A page can keep its own unfiltered list or editor. The directory replaces it in the same frame
 * without remounting the page, losing a draft or borrowing the workbench's preview. */
export function createPageDirectory(host: Pick<Client, "root" | "placeKey" | "pluginId" | "onRefresh" | "invokeAction" | "openItem" | "openView">,
  scope: FrameScope, selectInPage: (itemId: string, view?: string) => Promise<boolean>) {
  let close: (() => void) | undefined;
  const bind: NonNullable<Client["bindDirectoryPage"]> = ({ capability_id, title, nativeList }) => {
    const root = host.root;
    root.toggleAttribute("data-mw-has-directory", true);
    const word = (ref: TextRef) => "literal" in ref ? ref.literal :
      say.text({ ...ref, owner: ref.key.startsWith("common.") ? PLATFORM_TEXT_OWNER : host.pluginId });
    type ReturnPoint = { place: string; query: DirectoryPageQuery; count: number; top: number; id: string; entered?: boolean };
    let resume: ReturnPoint | undefined;
    function show(query: DirectoryPageQuery, trigger?: HTMLElement, position?: ReturnPoint) {
      close?.();
      resume = undefined;
      const place = host.placeKey;
      const sheet = document.createElement("section");
      sheet.className = "plugin-stage-shell";
      sheet.dataset.expanded = "false";
      const back = t.text("common.directory-list.back");
      sheet.innerHTML = renderDirectoryPage({
        head: { title, search: { label: t.text("common.directory-list.search"), attrs: { "data-page-directory-query": "", value: query.search ?? "" } },
          actions: renderButton({ label: back, icon: "chevron-left", variant: "ghost", attrs: { "data-page-directory-back": true } }) },
        body: '<div data-page-directory-filters hidden></div><div class="mw-scroll mw-page-directory-rows" data-page-directory-rows></div><div role="status"></div>',
      });
      root.before(sheet);
      root.hidden = true;
      const search = sheet.querySelector<HTMLInputElement>("input")!, controls = sheet.querySelector<HTMLElement>("[data-page-directory-filters]")!,
        list = sheet.querySelector<HTMLElement>("[data-page-directory-rows]")!, status = sheet.querySelector<HTMLElement>('[role="status"]')!;
      const ime = createImeGuard();
      let serial = 0, timer: ReturnType<typeof setTimeout> | undefined, lastHeading: string | undefined;
      let rows: DirectoryListRow[] = [], filters = query.filters ?? [], retryMore = false;
      const read = async (more = false, refresh = false) => {
        const sequence = ++serial;
        clearTimeout(timer);
        const current = () => sequence === serial && scope.alive && sheet.isConnected;
        const offset = more ? rows.length : 0;
        const limit = more ? size : Math.max(size, position?.count ?? 0, refresh ? rows.length : 0);
        list.setAttribute("aria-busy", "true");
        try {
          const answer = await host.invokeAction<DirectoryList>({ capability_id }, { limit, offset, search: search.value.trim(), filters });
          if (!current()) return;
          const fields = answer.tools?.filters ?? [];
          controls.hidden = !fields.length;
          controls.innerHTML = fields.map(field => {
            const selected = filters.find(f => f.id === field.id)?.value ?? field.choices[0]?.value;
            return renderDirectoryViews({ label: word(field.label), choices: field.choices.map(({ value, label }, index) => ({
              label: word(label), active: selected === value, attrs: { "data-field": field.id, "data-choice": value, "data-default": index === 0 },
            })) });
          }).join("");
          if (!more) { rows = []; lastHeading = undefined; }
          const html = answer.sections.map(section => {
            const heading = section.title ?? (section.title_text && word(section.title_text));
            const title = heading && heading !== lastHeading ? `<h2>${esc(heading)}</h2>` : "";
            lastHeading = heading;
            return title + section.rows.map(row => {
              const index = rows.push(row) - 1;
              const state = row.state && t.text(row.state === "waiting" ? "common.directory-list.waiting" : "common.directory-list.running");
              return `<button type="button" data-page-directory-row="${index}"><span>${esc(row.title.trim() || t.text("common.directory-list.untitled"))}</span>${state ? `<small>${esc(state)}</small>` : ""}</button>`;
            }).join("");
          }).join("");
          if (more) list.insertAdjacentHTML("beforeend", html);
          else { list.innerHTML = html; if (!refresh) list.scrollTop = 0; }
          status.innerHTML = answer.more ? renderButton({ label: t.text("common.directory-list.more"), variant: "ghost", attrs: { "data-page-directory-more": true } }) : "";
          if (!rows.length) status.textContent = t.text(search.value.trim() || filters.length ? "common.directory-list.no-match" : "common.directory-list.empty");
          if (answer.partial) retry(false);
          if (more) list.querySelector<HTMLElement>(`[data-page-directory-row="${offset}"]`)?.focus();
          if (position) {
            list.scrollTop = position.top;
            const index = rows.findIndex(row => row.id === position?.id);
            if (document.activeElement === search) list.querySelector<HTMLElement>(`[data-page-directory-row="${index}"]`)?.focus({ preventScroll: true });
            position = undefined;
          }
        } catch {
          if (!current()) return;
          if (!more) { list.replaceChildren(); rows = []; }
          retry(more);
        } finally {
          if (current()) list.removeAttribute("aria-busy");
        }
      };
      const retry = (more: boolean) => {
        retryMore = more;
        status.innerHTML = renderButton({ label: t.text("common.directory-list.retry"), variant: "ghost", attrs: { "data-page-directory-retry": true } });
      };
      const reset = () => {
        position = undefined;
        list.removeAttribute("aria-busy");
        ++serial; clearTimeout(timer);
        list.replaceChildren(); rows = []; status.replaceChildren();
      };
      const typed = () => {
        reset();
        if (!ime.active()) timer = setTimeout(() => void read(), 250);
      };
      search.addEventListener("compositionstart", () => { ime.start(); reset(); });
      search.addEventListener("compositionend", event => { ime.ended(event.timeStamp); typed(); });
      search.addEventListener("input", typed);
      const off = host.onRefresh(() => { if (!ime.active()) return read(false, true); });
      close = () => {
        ++serial; clearTimeout(timer); off();
        sheet.remove(); root.hidden = false; close = undefined;
      };
      const backToPage = () => { close?.(); trigger?.focus({ preventScroll: true }); };
      sheet.addEventListener("keydown", async event => {
        if (ime.isActive(event) || event.ctrlKey || event.altKey || event.metaKey) return;
        if (event.key === "Escape") { event.preventDefault(); backToPage(); }
        if (event.target !== search || !["Enter", "ArrowDown"].includes(event.key)) return;
        event.preventDefault();
        if (!rows.length && !status.textContent) {
          const pending = read(), request = serial;
          await pending;
          if (serial !== request || document.activeElement !== search) return;
        }
        const first = list.querySelector<HTMLButtonElement>("[data-page-directory-row]");
        if (event.key === "Enter") first?.click(); else first?.focus();
      });
      sheet.addEventListener("click", event => {
        const b = (event.target as Element).closest("button")?.dataset;
        if (!b) return;
        if ("pageDirectoryBack" in b) return backToPage();
        if ("pageDirectoryMore" in b) return void read(true);
        if ("pageDirectoryRetry" in b) return void read(retryMore);
        if (b.choice && b.field) {
          filters = filters.filter(f => f.id !== b.field);
          if (!("default" in b)) filters.push({ id: b.field, value: b.choice });
          reset(); void read(); return;
        }
        const row = rows[Number(b.pageDirectoryRow)];
        if (!row) return;
        if (row.opens === "collection") {
          close?.();
          host.openView({ surface: "workbench", id: row.id, intent: "open" });
        } else {
          const point: ReturnPoint = { place, query: { search: search.value, filters }, count: rows.length, top: list.scrollTop, id: row.id };
          resume = point;
          close?.();
          // A native list replaces itself with the editor in this same place. An already open record
          // can acknowledge the selection without writing data-expanded again.
          if (nativeList) queueMicrotask(() => {
            if (scope.alive && resume === point && place === host.placeKey) {
              void selectInPage(row.id, row.view).then(shown => { if (shown && root.dataset.expanded === "true") point.entered = true; });
            }
          });
          else host.openItem(host.pluginId, row.id, row.title.length <= UI_ITEM_TITLE_LIMIT ? row.title : undefined, row.view);
        }
      });
      search.focus({ preventScroll: true });
      void read();
    }

    // Some stages return in place, others reactivate the list tab. Re-read the same window in either case.
    const restore = () => {
      if (!resume || resume.place !== host.placeKey || close) return;
      show(resume.query, undefined, resume);
    };
    scope.observe(new MutationObserver(() => {
      if (!resume) return;
      // Leaving a previous record may close its editor before the requested record is ready.
      if (root.dataset.expanded === "true") resume.entered = true;
      else if (root.dataset.expanded === "false" && (!nativeList || resume.entered)) restore();
    }), root, { attributes: true, attributeFilter: ["data-expanded"] });
    scope.own(() => close?.());
    scope.listen(root, "click", event => {
      const button = (event.target as Element).closest<HTMLElement>("[data-mw-open-directory]");
      if (button) show({}, button);
    });
    root.addEventListener("molis-work:select-item", event => {
      const detail = (event as CustomEvent<{ directory?: DirectoryPageQuery; intent?: string; itemId?: string | null }>).detail;
      const query = detail?.directory;
      if (!query || (nativeList && !query.search && !query.filters?.length)) {
        if (detail?.itemId) close?.();
        else if (!query && detail?.intent === "restore") {
          if (!nativeList || root.dataset.expanded !== "true") restore();
        }
        else { resume = undefined; close?.(); }
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      show(query);
    }, { capture: true, signal: scope.signal });
  };
  return { bind, showPage: () => close?.() };
}
