import { renderTextDirectory, type TextDirectoryGroup, type TextDirectoryRow } from "@molis-ai/molis-work-design-system/workspace-frame";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { DirectoryListRow } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { subscribeShellEvents } from "../shell-event-stream.js";
import type { DirectoryPublishing } from "../publishing/ports.js";
import type { DirectoryListHost } from "./ports.js";

/** How many rows one plugin lists here before its own page is the better place for them; the rest is one line that opens it. */
const ROWS = 60;

/** One plugin's answer as the Host hands it on (`/api/directory/list`): its words resolved, or that it could not be read just now. */
type Group =
  | { plugin: string; unreadable?: boolean; sections: { title?: string; rows: DirectoryListRow[] }[]; more: number }
  | { plugin: string; unreadable: true; sections?: undefined };

/**
 * The directory's words (decisions 101, 104): the project's home and the person's own plugins, then one group for each plugin a page of
 * which is in front — every pane's, where the work is split. The rows are the plugin's answer to one read (`directory list`), drawn
 * here for all of them; nothing is read while the directory is closed.
 *
 * A row opens its object in the pane in use, or goes to where it is already open; ⌘ or the middle button opens it behind, ⌥
 * beside. A group's name lays that plugin's whole list on the sheet.
 */
export function mountDirectoryList(host: DirectoryListHost, publishing: () => DirectoryPublishing | null) {
  const list = document.querySelector<HTMLElement>("[data-directory-list]");
  if (!list) return null;
  const t = globalThis.t,
    known = new Map<string, Group>();
  let drawn = "",
    asked = "",
    reading: AbortController | null = null,
    stale: ReturnType<typeof setTimeout> | undefined;

  const mark = (row: DirectoryListRow) =>
    row.state
      ? `<i class="mw-text-dir__state" data-state="${row.state === "waiting" ? "waiting" : "running"}" role="img" aria-label="${t.text(row.state === "waiting" ? "workbench.work-line.waiting-for-you" : "workbench.directory.under-way")}"></i>`
      : "";
  const rowOf = (plugin: string, row: DirectoryListRow, current: boolean): TextDirectoryRow => ({
    // A row's name is the owner's; one it left empty still reads as a row.
    label: row.title.trim() || t.text("workbench.index.untitled"),
    live: Boolean(row.state),
    current,
    mark: mark(row),
    ...publishing()?.row(row),
    attrs: { "data-directory-plugin": plugin, "data-directory-row": row.id, ...(row.opens ? { "data-directory-opens": row.opens } : {}) },
  });
  const draw = () => {
    const { home, personal, groups } = host.places(),
      front = host.front();
    const top: TextDirectoryRow[] = [home, ...personal].map((place) => ({
      label: place.name,
      icon: (place.icon ?? "package") as PluginIconName,
      current: front.plugin === place.surface && !front.item,
      attrs: { "data-directory-place": place.surface },
    }));
    const shown = groups.map((place): TextDirectoryGroup => {
      const answer = known.get(place.surface),
        rows: TextDirectoryRow[] = [];
      // A read that failed says so above what was last known, with a way to try again.
      if (answer?.unreadable) rows.push({ label: t.text("workbench.directory.unreadable"), attrs: { "data-directory-retry": "" } });
      if (answer?.sections) {
        for (const section of answer.sections) {
          if (section.title && section.rows.length) rows.push({ label: section.title, as: "heading" });
          rows.push(...section.rows.map((row) => rowOf(place.surface, row, front.plugin === place.surface && front.item === row.id)));
        }
        if (answer.more) rows.push({ label: t.text("workbench.directory.more-n", { n: answer.more }), whole: true, attrs: { "data-directory-place": place.surface, "data-directory-more": "" } });
        if (!rows.length) rows.push({ label: t.text("workbench.directory.empty"), as: "note" });
      }
      return { label: place.name, icon: place.icon as PluginIconName, attrs: { "data-directory-place": place.surface }, rows };
    });
    const html = renderTextDirectory({ label: t.text("workbench.directory.name"), top, groups: [...(publishing()?.groups() ?? []), ...shown] });
    if (html === drawn) return;
    const at = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement : null;
    const back = at && [...Object.entries(at.dataset)].map(([key, value]) => `[data-${key.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase())}="${CSS.escape(value!)}"]`).join("");
    const scroll = list.scrollTop;
    // Where it floats over the page its lines come clear one after another, in this order (workbench-frame.ts); a redraw while
    // it floats (the rows' read answering) stands still instead of playing that again, while the synchronous draw on opening keeps the stagger.
    const opening = "directoryOpening" in list.dataset;
    list.toggleAttribute("data-redrawn", !opening && Boolean(drawn) && Boolean(list.closest('[data-directory="over"]')));
    list.innerHTML = drawn = html;
    list.querySelectorAll<HTMLElement>(":is(button,p,a)").forEach((line, at) => line.style.setProperty("--n", String(at)));
    list.scrollTop = scroll;
    if (back) list.querySelector<HTMLElement>(back)?.focus({ preventScroll: true });
  };
  const read = async (plugins: readonly string[]) => {
    reading?.abort();
    if (!plugins.length) return;
    const { signal } = (reading = new AbortController());
    try {
      const { groups } = await molisWorkRequest<{ groups: Group[] }>(host.route("/api/directory/list"), { body: { plugins, limit: ROWS }, signal });
      if (signal.aborted) return;
      for (const group of groups) known.set(group.plugin, group);
      // A plugin with no directory of its own is named in the list and has nothing under it.
      for (const plugin of plugins) if (!groups.some((group) => group.plugin === plugin)) known.delete(plugin);
    } catch {
      if (signal.aborted) return;
      for (const plugin of plugins) known.set(plugin, { ...(known.get(plugin) ?? { plugin }), unreadable: true } as Group);
    }
    draw();
  };
  /** What is in front, or whether the list shows, may have changed: what is known stands at once and is read again. */
  const refresh = (again = false) => {
    if (!host.open()) return;
    if (again) publishing()?.shown();
    const plugins = host.places().groups.map((place) => place.surface),
      key = plugins.join(" ");
    draw();
    if (!again && key === asked) return;
    asked = key;
    void read(plugins);
  };

  list.addEventListener("pointerdown", (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>("button");
    if (!button || button.disabled || button.hasAttribute("data-directory-more")) return;
    const { directoryPlace: place, directoryPlugin: plugin, directoryRow: id, directoryOpens } = button.dataset;
    if (place) host.drag?.(event, button, { plugin: place, title: button.title || button.textContent.trim() });
    else if (plugin && id) host.drag?.(event, button, {
      plugin, title: button.title, ...(directoryOpens === "collection" ? { view: id } : { itemId: id }),
    });
  });
  list.addEventListener("click", (event) => act(event));
  list.addEventListener("auxclick", (event) => {
    if (event.button === 1) act(event);
  });
  const act = (event: MouseEvent) => {
    const target = (event.target as Element).closest<HTMLElement>("button");
    if (!target) return;
    const published = publishing()?.act(target);
    if (published === "goes") host.chosen();
    if (published) return;
    const { directoryPlace: place, directoryRow: id, directoryPlugin: plugin } = target.dataset;
    if (target.hasAttribute("data-directory-retry")) return refresh(true);
    const behind = event.metaKey || event.ctrlKey || event.button === 1;
    if (place) host.openPlace(place, event.altKey);
    else if (plugin && id) {
      event.preventDefault();
      host.openRow(plugin, { id, title: target.title, collection: target.dataset.directoryOpens === "collection" }, event.altKey ? "beside" : behind ? "behind" : "here");
      if (behind) return;
    }
    host.chosen();
  };
  list.addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const rows = [...list.querySelectorAll<HTMLElement>("button:not([disabled], [aria-pressed])")],
      at = rows.indexOf(document.activeElement as HTMLElement);
    const to = event.key === "Home" ? rows[0] : event.key === "End" ? rows.at(-1) : rows[at + (event.key === "ArrowDown" ? 1 : -1)];
    event.preventDefault();
    to?.focus();
  });
  const invalidateClosed = (plugin?: string) => {
    clearTimeout(stale);
    reading?.abort();
    reading = null;
    asked = "";
    if (plugin) known.delete(plugin);
    else known.clear();
  };
  // Something was written, here or by an agent: what shows is read again once things are quiet.
  const changed = () => {
    if (!host.open()) return;
    clearTimeout(stale);
    stale = setTimeout(() => refresh(true), 400);
  };
  subscribeShellEvents({
    frame(frame) {
      if (frame.kind === "reset") {
        if (!host.open()) invalidateClosed();
        else changed();
      } else if (frame.kind === "invalidate") {
        if (!host.open()) {
          if (asked.split(" ").includes(frame.plugin_uuid) || known.has(frame.plugin_uuid)) invalidateClosed(frame.plugin_uuid);
        } else if (asked.split(" ").includes(frame.plugin_uuid)) {
          changed();
        }
      }
    },
  });
  // A read scope or filing changed. Clear that owner's cached titles even when the directory is closed.
  document.addEventListener("molis-work:directory-invalidated", event => {
    const surface = (event as CustomEvent<{surface: string}>).detail?.surface;
    if (!surface) return;
    invalidateClosed(surface);
    drawn = "";
    list.querySelectorAll<HTMLElement>(`[data-directory-plugin="${CSS.escape(surface)}"]`).forEach(row => row.remove());
    refresh();
  });
  document.addEventListener("molis-work:place-changed", () => refresh());
  document.addEventListener("molis-work:plugins-changed", () => {
    if (!host.open()) invalidateClosed();
    else refresh(true);
  });
  return { refresh, draw: () => void (host.open() && draw()) };
}
