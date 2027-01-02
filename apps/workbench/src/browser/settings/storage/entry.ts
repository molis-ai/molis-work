import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { activeUiIntlLocale, escapeHtml, icon, renderBadge, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { WebStorageUse } from "../../../settings-view.js";

export type StorageView = "space" | "plugin";

const STORAGE_STYLES = `
  .storage-page { container: storage-page / inline-size; }
  .storage-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 16px; min-height: 40px; margin-bottom: 20px; }
  .storage-head > p { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin: 0; }
  .storage-head strong { color: var(--ink); font-size: 28px; font-weight: var(--weight-title, 600); line-height: 1.2; font-variant-numeric: tabular-nums; }
  .storage-head strong:empty { display: none; }
  .storage-page > [data-storage-error] { margin-bottom: 12px; }
  .storage-page > [data-storage-retry] { margin-bottom: 20px; }
  /* One set of columns for every row, so the bars start and end together and can be compared. */
  .storage-rows { display: grid; grid-template-columns: minmax(0, 11em) minmax(0, 1fr) auto 14px; column-gap: 16px; margin: 0 0 16px; padding: 0; list-style: none; font-size: 13px; }
  .storage-waiting { grid-column: 1 / -1; padding: 18px 0; }
  .storage-row { grid-column: 1 / -1; display: grid; grid-template-columns: subgrid; border-top: 1px solid var(--line); }
  .storage-row > * { grid-column: 1 / -1; }
  .storage-row:last-child { border-bottom: 1px solid var(--line); }
  .storage-row__head { display: grid; grid-template-columns: subgrid; align-items: center; row-gap: 4px; min-height: 52px; padding: 8px 0; color: var(--ink); }
  .storage-page button.storage-row__head { border: 0; background: none; font: inherit; text-align: left; cursor: pointer; }
  .storage-row__head > svg { width: 14px; height: 14px; color: var(--faint); transition: transform var(--dur-move) var(--ease-quint); }
  .storage-row__head[aria-expanded="true"] > svg { transform: rotate(90deg); }
  .storage-row__head:hover > svg { color: var(--ink-soft); }
  .storage-name { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-width: 0; overflow-wrap: anywhere; }
  .storage-row__head > .storage-name { font-weight: var(--weight-control, 500); }
  .storage-size { grid-column: 3; text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .storage-what { color: var(--muted); font-size: 12px; line-height: 1.5; }
  .storage-row__body { padding-bottom: 16px; }
  .storage-page .mw-table { table-layout: fixed; }
  .storage-page .mw-table :is(th, td) { padding: 8px 0 8px 12px; text-align: right; font-variant-numeric: tabular-nums; }
  .storage-page .mw-table :is(th, td):first-child { width: 34%; padding-left: 0; text-align: left; }
  .storage-page .mw-table td { white-space: nowrap; }
  .storage-page .mw-table tbody th { box-shadow: none; color: var(--ink); font-size: 13px; font-weight: 400; letter-spacing: 0; }
  .storage-page .mw-table tbody tr { border-top: 1px solid var(--line); }
  .storage-page .mw-table tbody tr > td { box-shadow: none; }
  .storage-unread { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin: 0; padding: 12px 0 0; color: var(--muted); font-size: 12px; }
  .storage-unread [aria-disabled="true"] { opacity: var(--busy-dim, .65); }
  .storage-row[data-storage-row="shared"] > .storage-unread { padding: 0 0 16px; }
  .storage-note { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.8; }
  .storage-bar { display: flex; height: 7px; gap: 2px; border-radius: 7px; overflow: hidden; }
  .storage-legend { display: flex; flex-wrap: wrap; gap: 6px 16px; margin: 10px 0 20px; font-size: 12px; color: var(--muted); }
  .storage-legend > span { min-width: 0; overflow-wrap: anywhere; }
  .storage-legend i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-inline-end: 6px; }
  @container storage-page (max-width: 560px) {
    .storage-rows { grid-template-columns: minmax(0, 1fr) auto 14px; }
    .storage-row__head > .mw-progress { display: none; }
    .storage-size { grid-column: 2; }
    .storage-page .mw-table { table-layout: auto; }
    .storage-page .mw-table :is(th, td):first-child { width: auto; }
    .storage-what { grid-row: 2; grid-column: 1 / -1; }
  }
`;

function addStorageStyles(): void {
  if (document.querySelector("style[data-storage-styles]")) return;
  const style = document.createElement("style");
  style.dataset.storageStyles = "";
  style.textContent = STORAGE_STYLES;
  document.head.append(style);
}

const { text } = globalThis.t;

/** What was read, and how many places could not be: those are never added as nothing. */
interface Size {
  readonly bytes: number;
  readonly unread: number;
}
const sum = (parts: readonly (number | null)[]): Size => ({
  bytes: parts.reduce<number>((total, part) => total + (part ?? 0), 0),
  unread: parts.filter((part) => part === null).length,
});

function bytesText(bytes: number): string {
  const [unit, size] =
    bytes >= 1e9 ? (["gigabyte", 1e9] as const) : bytes >= 1e6 ? (["megabyte", 1e6] as const) : (["kilobyte", 1e3] as const);
  // Something small is still something: below one kilobyte it says one.
  return new Intl.NumberFormat(activeUiIntlLocale(), { style: "unit", unit, maximumFractionDigits: 1 }).format(
    bytes > 0 ? Math.max(bytes / size, 1) : 0,
  );
}
const sizeText = ({ bytes, unread }: Size): string =>
  !unread
    ? bytesText(bytes)
    : bytes
      ? text("workbench.settings-storage.at-least", { size: bytesText(bytes) })
      : text("workbench.settings-storage.unread");

interface Side {
  readonly key: string;
  readonly name: string;
  readonly recycled?: boolean;
}
type Parts = readonly [number | null, number | null, number | null];
interface Line extends Side {
  readonly columns: readonly Size[];
  readonly total: Size;
}
interface Row extends Line {
  readonly lines: readonly Line[];
}

const lineOf = (side: Side, parts: readonly Parts[]): Line => ({
  ...side,
  columns: [0, 1, 2].map((column) => sum(parts.map((part) => part[column]!))),
  total: sum(parts.flat()),
});

// No plugin's id looks like these.
const OWN = "own",
  UNNAMED = "unnamed";
const largestFirst = <T extends Line>(lines: T[]) =>
  lines.sort((left, right) => Number(left.key === OWN) - Number(right.key === OWN) || right.total.bytes - left.total.bytes);

/** The same numbers grouped by space or by plugin, largest first; what is the space's own comes after the plugins. */
function rowsOf(use: WebStorageUse, view: StorageView): Row[] {
  const groups = new Map<string, { side: Side; lines: Map<string, { side: Side; parts: Parts[] }> }>();
  const add = (space: Side, plugin: Side, parts: Parts) => {
    const [outer, inner] = view === "space" ? [space, plugin] : [plugin, space];
    const group = groups.get(outer.key) ?? { side: outer, lines: new Map() };
    const line = group.lines.get(inner.key) ?? { side: inner, parts: [] };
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
  return largestFirst(
    [...groups.values()].map(({ side, lines }) => ({
      ...lineOf(side, [...lines.values()].flatMap((line) => line.parts)),
      lines: largestFirst([...lines.values()].map((line) => lineOf(line.side, line.parts))),
    })),
  );
}

export const storageTotal = (use: WebStorageUse): string =>
  sizeText(
    sum([
      use.shared,
      ...use.partitions.flatMap(({ plugins, platform, outputs }) => [
        platform,
        outputs,
        ...plugins.flatMap((plugin) => [plugin.data, plugin.fixed, plugin.files]),
      ]),
    ]),
  );

const nameHtml = ({ name, recycled }: Side) =>
  `<span class="storage-name">${escapeHtml(name)}${recycled ? renderBadge({ label: text("workbench.settings-sync-projects.recycled") }) : ""}</span>`;
const cellHtml = (size: Size) =>
  size.bytes || size.unread
    ? escapeHtml(sizeText(size))
    : `<span aria-hidden="true">—</span><span class="mw-sr-only">${escapeHtml(text("workbench.settings-storage.nothing"))}</span>`;
const unreadHtml = (count: number) =>
  count
    ? `<p class="storage-unread">${escapeHtml(text("workbench.settings-storage.unread-count", { count }))} ${renderButton({ label: text("workbench.settings-storage.again"), variant: "secondary", size: "sm", attrs: { "data-storage-measure": true } })}</p>`
    : "";

function rowHtml(row: Row, view: StorageView, top: number, open: boolean, index: number): string {
  const heads = [
    text(view === "space" ? "workbench.settings-storage.plugin" : "workbench.settings-storage.space"),
    text("workbench.settings-storage.content"),
    text("workbench.settings-storage.fixed"),
    text("workbench.settings-storage.files"),
  ];
  const body = "storage-row-" + index;
  const share = row.total.bytes ? Math.max(1, (row.total.bytes / top) * 100) : 0;
  return `<li class="storage-row" data-storage-row="${escapeHtml(row.key)}">
    <button type="button" class="storage-row__head" aria-expanded="${open}" aria-controls="${body}" data-storage-open="${escapeHtml(row.key)}">${nameHtml(row)}<span class="mw-progress" aria-hidden="true"><span style="width:${share}%"></span></span><span class="storage-size">${escapeHtml(sizeText(row.total))}</span>${icon("chevron-right")}</button>
    <div class="storage-row__body" id="${body}"${open ? "" : " hidden"}>
      <table class="mw-table" aria-label="${escapeHtml(row.name)}"><thead><tr>${heads.map((head) => `<th scope="col">${escapeHtml(head)}</th>`).join("")}</tr></thead>
      <tbody>${row.lines.map((line) => `<tr><th scope="row">${nameHtml(line)}</th>${line.columns.map((size) => `<td>${cellHtml(size)}</td>`).join("")}</tr>`).join("")}</tbody></table>
      ${unreadHtml(row.total.unread)}
    </div>
  </li>`;
}

/** `isOpen` is asked with each row's key and whether it is the first: the largest is open until the person closes it. */
export function renderStorageRows(
  use: WebStorageUse,
  view: StorageView,
  isOpen: (key: string, first: boolean) => boolean,
  rows = rowsOf(use, view),
): string {
  const top = Math.max(1, ...rows.map((row) => row.total.bytes));
  const shared = sum([use.shared]);
  return (
    rows.map((row, index) => rowHtml(row, view, top, isOpen(row.key, index === 0), index)).join("") +
    `<li class="storage-row" data-storage-row="shared"><div class="storage-row__head"><span class="storage-name">${escapeHtml(text("workbench.settings-storage.shared"))}</span><span class="storage-what">${escapeHtml(text("workbench.settings-storage.shared-what"))}</span><span class="storage-size">${escapeHtml(sizeText(shared))}</span></div>${unreadHtml(shared.unread)}</li>`
  );
}

/** Parts of the measured subtotal. Keep unknown parts visible in the breakdown and never give them a share. */
function distribution(use: WebStorageUse, rows: readonly Row[]): string {
  const parts = rows.filter(row => row.total.bytes > 0);
  const segments = parts.slice(0, 3).map(({ name, total }) => ({ name, total }));
  const rest = parts.slice(3);
  if (rest.length) segments.push({ name: text("workbench.settings-storage.other"), total: {
    bytes: rest.reduce((n, row) => n + row.total.bytes, 0), unread: rest.reduce((n, row) => n + row.total.unread, 0),
  } });
  if (use.shared) segments.push({ name: text("workbench.settings-storage.shared"), total: sum([use.shared]) });
  if (!segments.length) return "";
  const colors = ["var(--hue-blue)", "var(--hue-green)", "var(--hue-yellow)", "var(--hue-purple)", "var(--muted)"];
  const bars = segments.map(({ total }, index) => `<span style="flex:${total.bytes};background:${colors[index]}"></span>`);
  const legend = segments.map(({ name, total }, index) =>
    `<span><i aria-hidden="true" style="background:${colors[index]}"></i>${escapeHtml(name)} · ${escapeHtml(sizeText(total))}</span>`);
  const partial = use.shared === null || rows.some(row => row.total.unread);
  return `<div class="storage-bar" aria-hidden="true">${bars.join("")}</div><div class="storage-legend">${partial ? escapeHtml(text("workbench.settings-storage.measured")) : ""}${legend.join("")}</div>`;
}

const mounted = new WeakMap<HTMLElement, () => void>();

/** Measures when the page is opened, and again each time it is opened. Choosing the other view or opening a row asks for nothing. */
export function mount(root: HTMLElement): void {
  const reopen = mounted.get(root);
  if (reopen) return reopen();
  addStorageStyles();
  const part = (name: string) => root.querySelector<HTMLElement>(`[data-storage-${name}]`)!;
  const total = part("total"),
    measuring = part("measuring"),
    views = part("views"),
    error = part("error"),
    retry = part("retry"),
    rows = part("rows");
  const open = new Map<string, boolean>();
  let use: WebStorageUse | undefined,
    view: StorageView = "space",
    reading: AbortController | undefined,
    left = false;

  const draw = () => {
    if (!use) return;
    const held = document.activeElement?.closest<HTMLElement>("[data-storage-row] button");
    const row = held?.closest<HTMLElement>("[data-storage-row]")!.dataset.storageRow;
    total.textContent = storageTotal(use);
    const groups = rowsOf(use, view);
    part("distribution").innerHTML = distribution(use, groups);
    rows.innerHTML = renderStorageRows(use, view, (key, first) => open.get(view + key) ?? first, groups);
    if (!held) return;
    const buttons = [...rows.querySelectorAll<HTMLElement>("[data-storage-row] button")].filter(
      (button) => button.closest<HTMLElement>("[data-storage-row]")!.dataset.storageRow === row,
    );
    (
      buttons.find((button) => button.hasAttribute("data-storage-measure") === held.hasAttribute("data-storage-measure")) ??
      buttons[0] ??
      views.querySelector<HTMLElement>("button")
    )!.focus();
  };
  const busy = (on: boolean) => {
    measuring.hidden = !on;
    rows.setAttribute("aria-busy", String(on));
    for (const button of root.querySelectorAll("[data-storage-measure]")) {
      button.setAttribute("aria-busy", String(on));
      button.setAttribute("aria-disabled", String(on));
    }
  };
  const measure = async () => {
    if (reading) return;
    const run = (reading = new AbortController());
    left = false;
    const asked = [error, retry].some((place) => place.contains(document.activeElement));
    error.hidden = retry.hidden = true;
    busy(true);
    try {
      const answer = await molisWorkRequest<WebStorageUse>("/api/settings/storage", { signal: run.signal });
      if (reading !== run) return;
      use = answer;
      views.hidden = false;
      draw();
      if (asked) views.querySelector<HTMLElement>("button")!.focus();
    } catch (failure) {
      if (reading !== run) return;
      if (!use) rows.replaceChildren();
      molisWorkRequest.show(error, failure, globalThis.t.text("workbench.settings-storage.failed"), {
        retry: () => void measure(),
      });
      error.hidden = false;
      retry.hidden = Boolean(stepOf(failure));
      if (asked) (retry.hidden ? error.querySelector<HTMLElement>("button, a") : retry)?.focus();
    }
    reading = undefined;
    busy(false);
  };
  const leave = () => {
    if (!reading) return;
    reading.abort();
    reading = undefined;
    left = true;
  };

  root.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>("button");
    if (button?.dataset.storageBy) {
      view = button.dataset.storageBy as StorageView;
      for (const choice of views.querySelectorAll<HTMLElement>("[data-storage-by]"))
        choice.setAttribute("aria-pressed", String(choice === button));
      draw();
    } else if (button?.dataset.storageOpen) {
      const shown = button.getAttribute("aria-expanded") !== "true";
      open.set(view + button.dataset.storageOpen, shown);
      button.setAttribute("aria-expanded", String(shown));
      (button.nextElementSibling as HTMLElement).hidden = !shown;
    } else if (button?.hasAttribute("data-storage-measure")) void measure();
  });
  new IntersectionObserver((entries) => {
    if (!entries.at(-1)!.isIntersecting) leave();
    else if (left) void measure();
  }).observe(root);
  mounted.set(root, () => void measure());
  void measure();
}
