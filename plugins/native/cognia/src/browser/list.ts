import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isAbort, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { button } from "./dom.js";
import { OWN_SOURCES, ROLE_KEY, sourceDisplayName } from "./labels.js";
import { filterValue, maybe, notice, noticeFailure, q, tx, type CogniaPage } from "./page.js";
import type { Domain, Source, Workspace } from "./types.js";

const uiText = globalThis.t;

/** `<option>`s for a select: the first choice (a key) and then each value by name. */
export function options(page: CogniaPage, values: readonly (Domain | Source)[], first: string): string {
  return `<option value="">${tx(page, first)}</option>` + values.map((value) => `<option value="${esc(value.id)}">${esc("locator" in value ? sourceDisplayName(value) : value.name)}</option>`).join("");
}

export const field = (page: CogniaPage, label: string, inner: string): string => `<label class="cognia-field">${tx(page, label)}${inner}</label>`;
export const domainSelect = (page: CogniaPage): string => `<select class="mw-select" name="domain_id">${options(page, page.state.domains, "cognia.domain.unfiled")}</select>`;

const filtering = (page: CogniaPage): boolean => Boolean(filterValue(page, "search") || filterValue(page, "domain") || filterValue(page, "source"));

function materialRow(page: CogniaPage, m: Workspace["materials"][number]): string {
  const domain = page.state.domains.find((d) => d.id === m.domain_id)?.name || uiText.text("cognia.domain.unfiled");
  return `<article class="cognia-row"><input type="checkbox" class="mw-check" data-cognia-select="${esc(m.id)}" aria-label="${tx(page, "cognia.list.select-material")} ${esc(m.title)}" ${page.selected.has(m.id) ? "checked" : ""} ${m.role === "attachment" ? "disabled" : ""}>`
    + `<button type="button" class="cognia-entry" data-cognia-id="${esc(m.id)}"><div><strong>${esc(m.title)}</strong><small>${esc(m.path)}</small>${m.excerpt ? `<small>${esc(m.excerpt)}</small>` : ""}</div>`
    + `<span>${tx(page, ROLE_KEY[m.role])}</span><span>${esc(domain)}</span><span>${esc(uiText.text("common.generated.formatted", { value: dateArg(m.updated_at, "date") }))}</span></button></article>`;
}

function emptyList(page: CogniaPage): string {
  if (filtering(page)) {
    return `<div class="cognia-empty"><strong>${tx(page, "cognia.list.no-match")}</strong><p>${tx(page, "cognia.list.no-match-hint")}</p>${button(uiText.text("cognia.list.clear-filters"), "clear-filters")}</div>`;
  }
  return `<div class="cognia-empty"><span class="mw-empty__mark"><svg aria-hidden="true"><use href="#icon-book"></use></svg></span><strong>${tx(page, "cognia.list.empty-title")}</strong><p>${tx(page, "cognia.list.empty-hint")}</p>`
    + `${button(uiText.text("cognia.action.import"), "import")}${button(uiText.text("cognia.action.add"), "add")}</div>`;
}

export function countSelected(page: CogniaPage): void {
  q(page, "[data-cognia-selected]").textContent = uiText.text("cognia.selection.count", { count: page.selected.size });
}

export function renderRows(page: CogniaPage): void {
  q(page, "[data-cognia-rows]").innerHTML = page.state.materials.length ? page.state.materials.map((m) => materialRow(page, m)).join("") : emptyList(page);
  if (page.nextCursor !== null) q(page, "[data-cognia-rows]").insertAdjacentHTML("beforeend", button(uiText.text("cognia.list.more"), "more"));
  countSelected(page);
  const bare = !page.state.materials.length && !filtering(page);
  // Search stays (an empty library still answers a search honestly); the domain / source filters and the selection tools wait.
  for (const selector of ["[data-cognia-domain]", "[data-cognia-source]", ".cognia-selection"]) {
    const node = maybe(page, selector);
    if (node) (node.closest<HTMLElement>(".mw-select-picker") || node).hidden = bare;
  }
}

/** A source that can be renamed or deleted: the ones a person imported. */
export const importedSource = (source: Source): boolean => !OWN_SOURCES.includes(source.id);

function paintFilters(page: CogniaPage): void {
  for (const key of ["domain", "source"] as const) {
    const select = q<HTMLSelectElement>(page, `[data-cognia-${key}]`), value = select.value;
    select.innerHTML = key === "domain"
      ? options(page, page.state.domains, "cognia.filter.all-domains") + `<option value="unclassified">${tx(page, "cognia.domain.unfiled")}</option>`
      : options(page, page.state.sources, "cognia.filter.all-sources");
    select.value = value;
  }
}

function paintModel(page: CogniaPage): void {
  const { state } = page;
  const model = q(page, "[data-cognia-model]");
  model.hidden = false;
  const reason = state.ai_unavailable_reason || uiText.text("cognia.model.none");
  model.textContent = state.ai_unavailable_reason || state.ai_runtime || reason;
  q(page, "[data-cognia-action=model-settings]").hidden = Boolean(state.ai_available);
  for (const action of ["synthesize", "query", "synthesize-current"]) {
    const control = q<HTMLButtonElement>(page, `[data-cognia-action="${action}"]`);
    control.disabled = !state.ai_available;
    control.title = state.ai_available ? "" : reason;
  }
  page.modelRead?.();
}

function paintManage(page: CogniaPage): void {
  const { state } = page;
  const domain = state.domains.some((d) => d.id === filterValue(page, "domain"));
  const source = state.sources.some((s) => s.id === filterValue(page, "source") && importedSource(s));
  q(page, ".cognia-manage").hidden = !domain && !source;
  for (const action of ["rename-domain", "delete-domain"]) maybe(page, `[data-cognia-action="${action}"]`)?.toggleAttribute("hidden", !domain);
  for (const action of ["rename-source", "delete-source"]) maybe(page, `[data-cognia-action="${action}"]`)?.toggleAttribute("hidden", !source);
}

/** Reads the library with the filters as they are now; a read that is not the latest is dropped. */
type WorkspacePage = Page<Workspace["materials"][number]> & Omit<Workspace, "materials"> & { context_complete: boolean };

export async function load(page: CogniaPage, signal?: AbortSignal, more = false): Promise<void> {
  const id = ++page.seq;
  const query = new URLSearchParams({ q: filterValue(page, "search"), domain_id: filterValue(page, "domain"), source_id: filterValue(page, "source") });
  const filterKey = query.toString();
  const filterChanged = page.loaded && filterKey !== page.filterKey;
  if (filterChanged) page.selected.clear();
  const append = more && filterKey === page.filterKey && page.nextCursor !== null;
  const previous = page.state;
  const materials = append ? [...previous.materials] : [], domains = append ? [...previous.domains] : [];
  const sources = append ? [...previous.sources] : [], drafts = append ? [...previous.drafts] : [];
  let cursor = append ? page.nextCursor : null;
  if (!append && filterKey === page.filterKey && previous.materials.length > 50) query.set("page_size", String(previous.materials.length));
  let next: WorkspacePage;
  do {
    if (cursor !== null) query.set("cursor", cursor);
    next = await page.api<WorkspacePage>("?" + query, undefined, signal);
    if (signal?.aborted || id !== page.seq) return;
    for (const item of next.items) materials.push(item);
    for (const domain of next.domains) domains.push(domain);
    for (const source of next.sources) sources.push(source);
    for (const draft of next.drafts) drafts.push(draft);
    cursor = next.next_cursor;
    // All filter choices and drafts must be available even when the material directory has more pages.
  } while (!next.context_complete && cursor !== null);
  page.nextCursor = cursor;
  page.filterKey = filterKey;
  if (filterChanged) {
    page.selected.clear();
  } else {
    const visible = new Set(materials.map((m) => m.id));
    for (const selectedId of page.selected) {
      if (!visible.has(selectedId)) page.selected.delete(selectedId);
    }
  }
  page.state = { materials, domains, sources, drafts, ai_available: next.ai_available,
    ai_runtime: next.ai_runtime, ai_unavailable_reason: next.ai_unavailable_reason };
  page.loaded = true;
  paintFilters(page);
  paintModel(page);
  renderRows(page);
  notice(page, "");
  const again = maybe(page, "[data-cognia-notice] [data-cognia-action=reload]");
  if (again) again.hidden = false;
  paintManage(page);
}

/** A load that tells the person when it fails, in the notice and in place when the initial list never loaded. */
export const reload = (page: CogniaPage): Promise<void> => load(page).catch((error: unknown) => {
  if (isAbort(error)) return;
  const steps = { retry: () => void reload(page) };
  const rows = q(page, "[data-cognia-rows]");
  if (!page.loaded || rows.querySelector(".mw-loading")) {
    rows.innerHTML = '<div class="mw-empty mw-empty--error" role="alert"><p></p></div>';
    molisWorkRequest.show(rows.querySelector("p")!, error, undefined, steps);
  } else {
    noticeFailure(page, error, steps);
    const again = maybe(page, "[data-cognia-notice] [data-cognia-action=reload]");
    if (again) again.hidden = stepOf(error) === "retry";
  }
});
