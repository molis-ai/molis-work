import { activeUiIntlLocale, escapeHtml, icon, renderBadge, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { WebStorageUse } from "../../../settings-view.js";

export type StorageView = "space" | "plugin";

const { text } = globalThis.t;

/** What was read, and how many places could not be: those are never added as nothing. */
interface Size { readonly bytes: number; readonly unread: number }
const sum = (parts: readonly (number | null)[]): Size => ({ bytes: parts.reduce<number>((total, part) => total + (part ?? 0), 0), unread: parts.filter(part => part === null).length });

function bytesText(bytes: number): string {
  const [unit, size] = bytes >= 1e9 ? ["gigabyte", 1e9] as const : bytes >= 1e6 ? ["megabyte", 1e6] as const : ["kilobyte", 1e3] as const;
  // Something small is still something: below one kilobyte it says one.
  return new Intl.NumberFormat(activeUiIntlLocale(), { style: "unit", unit, maximumFractionDigits: 1 }).format(bytes > 0 ? Math.max(bytes / size, 1) : 0);
}
const sizeText = ({ bytes, unread }: Size): string => !unread ? bytesText(bytes) : bytes ? text("workbench.settings-storage.at-least", { size: bytesText(bytes) }) : text("workbench.settings-storage.unread");

/** One side of a number: a space or a plugin. Plugins nothing here can name are shown as one. */
interface Side { readonly key: string; readonly name: string; readonly recycled?: boolean }
/** Content, fixed versions, pictures and files: the three columns an open row shows. */
type Parts = readonly [number | null, number | null, number | null];
interface Line extends Side { readonly columns: readonly Size[]; readonly total: Size }
interface Row extends Line { readonly lines: readonly Line[] }

const lineOf = (side: Side, parts: readonly Parts[]): Line => ({ ...side, columns: [0, 1, 2].map(column => sum(parts.map(part => part[column]!))), total: sum(parts.flat()) });

// No plugin's id looks like these.
const OWN = "own", UNNAMED = "unnamed";

const largestFirst = <T extends Line>(lines: T[]) => lines.sort((left, right) => Number(left.key === OWN) - Number(right.key === OWN) || right.total.bytes - left.total.bytes);

/** The same numbers grouped by space or by plugin, largest first; what is the space's own comes after the plugins. */
function rowsOf(use: WebStorageUse, view: StorageView): Row[] {
  const groups = new Map<string, { side: Side; lines: Map<string, { side: Side; parts: Parts[] }> }>();
  const add = (space: Side, plugin: Side, parts: Parts) => {
    const [outer, inner] = view === "space" ? [space, plugin] : [plugin, space];
    const group = groups.get(outer.key) ?? { side: outer, lines: new Map() }, line = group.lines.get(inner.key) ?? { side: inner, parts: [] };
    line.parts.push(parts);
    groups.set(outer.key, group);
    group.lines.set(inner.key, line);
  };
  for (const { partition_id, title, personal, recycled, plugins, platform, outputs } of use.partitions) {
    const space = { key: partition_id, name: personal ? text("workbench.project-presentation.personal-space") : title, recycled };
    for (const { plugin_id, title: name, data, fixed, files } of plugins) {
      add(space, name === null ? { key: UNNAMED, name: text("workbench.settings-storage.unnamed") } : { key: plugin_id, name }, [data, fixed, files]);
    }
    add(space, { key: OWN, name: text("workbench.settings-storage.own") }, [platform, 0, outputs]);
  }
  return largestFirst([...groups.values()].map(({ side, lines }) => ({
    ...lineOf(side, [...lines.values()].flatMap(line => line.parts)), lines: largestFirst([...lines.values()].map(line => lineOf(line.side, line.parts))) })));
}

export const storageTotal = (use: WebStorageUse): string => sizeText(sum([use.shared, ...use.partitions.flatMap(({ plugins, platform, outputs }) =>
  [platform, outputs, ...plugins.flatMap(plugin => [plugin.data, plugin.fixed, plugin.files])])]));

const nameHtml = ({ name, recycled }: Side) => `<span class="storage-name">${escapeHtml(name)}${recycled ? renderBadge({ label: text("workbench.settings-sync-projects.recycled") }) : ""}</span>`;
/** Nothing there is a dash to look at and a word to hear; what could not be read always says so. */
const cellHtml = (size: Size) => size.bytes || size.unread ? escapeHtml(sizeText(size)) : `<span aria-hidden="true">—</span><span class="mw-sr-only">${escapeHtml(text("workbench.settings-storage.nothing"))}</span>`;
const unreadHtml = (count: number) => count ? `<p class="storage-unread">${escapeHtml(text("workbench.settings-storage.unread-count", { count }))} ${renderButton({ label: text("workbench.settings-storage.again"), variant: "secondary", size: "sm", attrs: { "data-storage-measure": true } })}</p>` : "";

function rowHtml(row: Row, view: StorageView, top: number, open: boolean, index: number): string {
  const heads = [text(view === "space" ? "workbench.settings-storage.plugin" : "workbench.settings-storage.space"), text("workbench.settings-storage.content"),
    text("workbench.settings-storage.fixed"), text("workbench.settings-storage.files")], body = "storage-row-" + index;
  const share = row.total.bytes ? Math.max(1, row.total.bytes / top * 100) : 0;
  return `<li class="storage-row" data-storage-row="${escapeHtml(row.key)}">
    <button type="button" class="storage-row__head" aria-expanded="${open}" aria-controls="${body}" data-storage-open="${escapeHtml(row.key)}">${nameHtml(row)
      }<span class="mw-progress" aria-hidden="true"><span style="width:${share}%"></span></span><span class="storage-size">${escapeHtml(sizeText(row.total))}</span>${icon("chevron-right")}</button>
    <div class="storage-row__body" id="${body}"${open ? "" : " hidden"}>
      <table class="mw-table" aria-label="${escapeHtml(row.name)}"><thead><tr>${heads.map(head => `<th scope="col">${escapeHtml(head)}</th>`).join("")}</tr></thead>
      <tbody>${row.lines.map(line => `<tr><th scope="row">${nameHtml(line)}</th>${line.columns.map(size => `<td>${cellHtml(size)}</td>`).join("")}</tr>`).join("")}</tbody></table>
      ${unreadHtml(row.total.unread)}
    </div>
  </li>`;
}

/** `isOpen` is asked with each row's key and whether it is the first: the largest is open until the person closes it. */
export function renderStorageRows(use: WebStorageUse, view: StorageView, isOpen: (key: string, first: boolean) => boolean): string {
  const rows = rowsOf(use, view), top = Math.max(1, ...rows.map(row => row.total.bytes)), shared = sum([use.shared]);
  return rows.map((row, index) => rowHtml(row, view, top, isOpen(row.key, index === 0), index)).join("")
    + `<li class="storage-row" data-storage-row="shared"><div class="storage-row__head"><span class="storage-name">${escapeHtml(text("workbench.settings-storage.shared"))}</span><span class="storage-what">${escapeHtml(text("workbench.settings-storage.shared-what"))}</span><span class="storage-size">${
      escapeHtml(sizeText(shared))}</span></div>${unreadHtml(shared.unread)}</li>`;
}
