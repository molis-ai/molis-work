import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { bindListboxSelection, escapeHtml as esc, icon, renderButton, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import { OWN_SOURCES, ROLE, UNFILED, domainName, draftFacts, filterValue, notice, noticeFailure, option, originOf, ownSource, part, q, whenOf, type CogniaPage, type DraftSummary, type Summary, type Workspace } from "./page.js";
import { paintRechecks, readRechecks } from "./recheck.js";
import { searchHit } from "../search-hit.js";

const uiText = globalThis.t;
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const searchQuery = (page: CogniaPage): string => filterValue(page, "search").trim();
export const filtering = (page: CogniaPage): boolean => Boolean(searchQuery(page) || filterValue(page, "domain") || filterValue(page, "source"));

/** Text with the first searched word set apart. */
function marked(text: string, query: string): string {
  const hit = searchHit(text, query.trim().split(/\s+/u)[0] ?? "");
  return hit ? `${esc(text.slice(0, hit.start))}<mark>${esc(text.slice(hit.start, hit.end))}</mark>${esc(text.slice(hit.end))}` : esc(text);
}

function materialRow(page: CogniaPage, material: Summary, query: string): string {
  const [glyph, key] = ROLE[material.role], filed = filterValue(page, "domain") ? "" : domainName(page, material.domain_id);
  return `<div role="option" tabindex="-1" class="mw-stage-entry cognia-row" data-cognia-id="${esc(material.id)}" aria-selected="false">`
    + `<span class="cognia-lead" title="${uiText(key)}">${icon(glyph)}<input type="checkbox" class="mw-check" tabindex="-1" aria-hidden="true" data-cognia-select="${esc(material.id)}"></span>`
    + `<span class="cognia-name"><strong title="${esc(material.title)}">${marked(material.title, query)}</strong>${material.edited ? `<small>${uiText("cognia.reading.edited")}</small>` : ""}</span>`
    + `<span class="plugin-stage-fact cognia-origin" title="${esc(originOf(material, page.state.sources))}">${esc(originOf(material, page.state.sources))}</span><span class="plugin-stage-meta cognia-filed">${esc(filed)}</span><time datetime="${esc(material.updated_at)}">${esc(whenOf(material.updated_at))}</time>`
    + `${material.excerpt ? `<p class="cognia-hit">${marked(material.excerpt, query)}</p>` : ""}</div>`;
}

const draftRow = (page: CogniaPage, draft: DraftSummary): string => `<button type="button" class="mw-stage-entry cognia-row" data-cognia-action="draft" data-id="${esc(draft.id)}">`
  + `${renderStateRing({ state: "answer", size: 14, label: uiText.text("cognia.draft.pending") })}<span class="cognia-name"><strong title="${esc(draft.title)}">${esc(draft.title)}</strong></span>`
  + `<span class="plugin-stage-fact cognia-origin">${esc(draftFacts(draft))}</span><span class="plugin-stage-meta cognia-filed">${esc(domainName(page, draft.domain_id))}</span><time datetime="${esc(draft.created_at)}">${esc(whenOf(draft.created_at))}</time></button>`;

/** The asks under way and the drafts nobody has decided on, above the library whatever it is filtered to. Words in the search box are for materials, so they put the drafts aside. */
export function renderDrafts(page: CogniaPage): void {
  // Whether a conclusion is being written again, or already was, shows with it.
  paintRechecks(page);
  const slot = q(page, "[data-cognia-drafts]"), drafts = searchQuery(page) ? [] : page.state.drafts.filter(draft => !draft.saved_id);
  const focused = document.activeElement instanceof HTMLElement && slot.contains(document.activeElement) ? document.activeElement : null;
  slot.hidden = !drafts.length && !page.asks.length;
  if (slot.hidden) { slot.replaceChildren(); return; }
  slot.innerHTML = `<h2 class="cognia-group">${uiText("cognia.draft.group")}${drafts.length ? `<span>${drafts.length}</span>` : ""}</h2><div class="cognia-rows" data-cognia-asks></div>`
    + `<div class="cognia-rows">${drafts.map(draft => draftRow(page, draft)).join("")}</div>${page.state.materials.length ? `<h2 class="cognia-group">${uiText("cognia.list.label")}</h2>` : ""}`;
  // An ask keeps its own row, with the failure the platform drew in it.
  part(slot, "[data-cognia-asks]").append(...page.asks.map(ask => ask.row));
  if (focused) (slot.contains(focused) ? focused : slot.querySelector<HTMLElement>(`[data-id="${CSS.escape(focused.dataset.id ?? "")}"]`))?.focus({ preventScroll: true });
}

/** What the search box offers for the words in it: an answer out of the chosen domain, or where to get the model it needs. */
export function renderAskLine(page: CogniaPage): void {
  const slot = q(page, "[data-cognia-ask-slot]"), { state } = page;
  const note = q(page, "[data-cognia-scope]");
  const visible = page.loaded && Boolean(searchQuery(page));
  note.hidden = !visible;
  if (!visible) { slot.replaceChildren(); return; }
  const domain = filterValue(page, "domain");
  const title = !state.ai_available ? uiText.text("cognia.ask.unavailable") : !domain ? uiText.text("cognia.ask.all")
    : domain === UNFILED ? uiText.text("cognia.ask.unfiled") : uiText.text("cognia.ask.domain", { name: domainName(page, domain) });
  note.textContent = !state.ai_available ? state.ai_unavailable_reason || uiText.text("cognia.model.none")
    : [page.modelReady && uiText.text("cognia.ask.model-ready"), filterValue(page, "source") && uiText.text("cognia.ask.scope"), uiText.text("cognia.ask.hint")].filter(Boolean).join(" ");
  const markup = renderButton({ icon: "sparkles", label: uiText.text(state.ai_available ? "cognia.ask.short" : "cognia.model.settings"), variant: "secondary",
    attrs: { "data-cognia-action": state.ai_available ? "query" : "model-settings", title: state.ai_available ? `${title} (${MAC ? "⌘" : "Ctrl+"}↵)` : title } });
  // Typing on keeps the same button, so it neither blinks nor loses the press.
  if (slot.dataset.drawn === markup && slot.firstElementChild) return;
  slot.dataset.drawn = markup;
  slot.innerHTML = markup;
}

function emptyList(page: CogniaPage): string {
  if (!filtering(page)) {
    return `<div class="mw-empty"><span class="mw-empty__mark">${icon("book")}</span><strong>${uiText("cognia.list.empty-title")}</strong><p>${uiText("cognia.list.empty-hint")}</p>
      ${renderButton({ label: uiText.text("cognia.action.import"), icon: "upload", variant: "secondary", attrs: { "data-cognia-action": "import" } })}</div>`;
  }
  const searched = Boolean(searchQuery(page));
  return `<div class="cognia-nothing"><strong>${uiText(searched ? "cognia.list.no-match" : "cognia.list.nothing-here")}</strong>${searched ? `<p>${uiText(page.state.ai_available ? "cognia.list.no-match-hint" : "cognia.list.no-match-words")}</p>` : ""}${
    renderButton({ label: uiText.text("cognia.list.clear-filters"), variant: "secondary", attrs: { "data-cognia-action": "clear-filters" } })}</div>`;
}

function drawList(page: CogniaPage): void {
  paintFilters(page);
  const list = q(page, "[data-cognia=directory]"), rows = q(page, "[data-cognia-rows]"), { materials } = page.state, query = filterValue(page, "search"), top = list.scrollTop;
  const focused = rows.contains(document.activeElement) ? document.activeElement?.closest<HTMLElement>("[data-cognia-id]")?.dataset.cogniaId : undefined;
  q(page, "[data-cognia-count]").textContent = materials.length && !page.nextCursor ? uiText.text("cognia.list.count", { count: materials.length }) : "";
  rows.hidden = !materials.length;
  rows.innerHTML = materials.map(material => materialRow(page, material, query)).join("");
  q(page, "[data-cognia-action=more]").hidden = page.nextCursor === null;
  q(page, "[data-cognia-empty]").innerHTML = materials.length ? "" : emptyList(page);
  // The last material may be gone while its domain or import source still needs managing.
  q(page, "[data-cognia-find]").hidden = !materials.length && !filtering(page) && !page.state.domains.length && !page.state.sources.some(source => !ownSource(source.id));
  page.paintPicks();
  renderDrafts(page);
  renderAskLine(page);
  list.scrollTop = top;
  if (focused) (rows.querySelector<HTMLElement>(`[data-cognia-id="${CSS.escape(focused)}"]`) ?? rows.querySelector<HTMLElement>("[role=option]"))?.focus({ preventScroll: true });
}

/** A filter with one choice decides nothing, so it stays away. */
function paintFilters(page: CogniaPage): void {
  const { domains, sources } = page.state;
  const choices = {
    domain: option("", uiText.text("cognia.filter.all-domains")) + domains.map(domain => option(domain.id, domain.name)).join("") + option(UNFILED, uiText.text("cognia.domain.unfiled")),
    source: option("", uiText.text("cognia.filter.all-sources")) + sources.map(source => option(source.id, ownSource(source.id) ? uiText.text(OWN_SOURCES[source.id]) : source.name)).join(""),
  };
  for (const key of ["domain", "source"] as const) {
    const select = q<HTMLSelectElement>(page, `[data-cognia-${key}]`), value = select.value;
    select.innerHTML = choices[key];
    select.value = value;
    if (select.value !== value) select.value = "";
    (select.closest<HTMLElement>(".mw-select-picker") ?? select).hidden = key === "domain" ? !domains.length : sources.length < 2 && !value;
  }
}

/** The bar for the chosen rows: how many, and why they cannot be put together when they cannot. */
function paintBar(page: CogniaPage, rows: readonly HTMLElement[]): void {
  const bar = q(page, "[data-selection-bar]"), count = rows.length;
  bar.hidden = !count;
  q(page, "[data-cognia=directory]").toggleAttribute("data-picking", count > 0);
  if (!count) { part(bar, "[data-selection-count]").textContent = ""; return; }
  const attached = rows.some(row => page.state.materials.find(material => material.id === row.dataset.cogniaId)?.role === "attachment");
  const why = attached ? uiText.text("cognia.ai.no-attachments") : "";
  part(bar, "[data-selection-count]").innerHTML = `${esc(uiText.text("cognia.selection.count", { count }))}${why ? `<small>${esc(why)}</small>` : ""}`;
  const button = part<HTMLButtonElement>(bar, "[data-cognia-action=synthesize]");
  button.disabled = Boolean(why);
  button.title = why;
}

export function bindRows(page: CogniaPage, open: (id: string) => void): void {
  page.paintPicks = bindListboxSelection(q(page, "[data-cognia-rows]"), {
    signal: page.host.scope.signal, selected: page.picks, keyOf: row => row.dataset.cogniaId ?? "", checkbox: "[data-cognia-select]", bar: q(page, "[data-selection-bar]"), open, onChange: rows => paintBar(page, rows),
  });
}

/** Reads the library with the filters as they are now; a read that is not the latest is dropped. */
type WorkspacePage = Page<Summary> & Omit<Workspace, "materials" | "rechecks"> & { context_complete: boolean };

export async function load(page: CogniaPage, signal?: AbortSignal, more = false): Promise<void> {
  const id = ++page.seq;
  const query = new URLSearchParams({ q: searchQuery(page), domain_id: filterValue(page, "domain"), source_id: filterValue(page, "source") });
  const filterKey = query.toString();
  const filterChanged = page.loaded && filterKey !== page.filterKey;
  const append = more && filterKey === page.filterKey && page.nextCursor !== null;
  const previous = page.state;
  const materials = append ? [...previous.materials] : [], domains = append ? [...previous.domains] : [];
  const sources = append ? [...previous.sources] : [], drafts = append ? [...previous.drafts] : [];
  let cursor = append ? page.nextCursor : null;
  if (!append && filterKey === page.filterKey && previous.materials.length > 50) query.set("page_size", String(previous.materials.length));
  // Other filters show other materials, not other conclusions to look at; but a reload this load overtakes is still owed.
  if (!append && !filterChanged) page.rechecksDue = true;
  const asked = page.rechecksDue ? readRechecks(page, signal) : Promise.resolve(previous.rechecks);
  asked.catch(() => {});
  let next: WorkspacePage;
  do {
    if (cursor !== null) query.set("cursor", cursor);
    next = await page.api<WorkspacePage>("?" + query, undefined, signal);
    if (signal?.aborted || id !== page.seq) return;
    materials.push(...next.items);
    domains.push(...next.domains);
    sources.push(...next.sources);
    drafts.push(...next.drafts);
    cursor = next.next_cursor;
    // All filter choices and drafts must be available even when the material directory has more pages.
  } while (!next.context_complete && cursor !== null);
  const rechecks = await asked;
  if (signal?.aborted || id !== page.seq) return;
  page.nextCursor = cursor;
  page.filterKey = filterKey;
  page.rechecksDue = false;
  if (filterChanged) page.picks.clear();
  const visible = new Set(materials.map(material => material.id));
  for (const picked of page.picks) if (!visible.has(picked)) page.picks.delete(picked);
  page.state = { materials, domains, sources, drafts, rechecks, ai_available: next.ai_available, ai_unavailable_reason: next.ai_unavailable_reason };
  page.loaded = true;
  page.listSettled(page.drawList ??= () => drawList(page));
  if (page.listFailed) notice(page, "");
}

/** A load that tells the person when it fails: where the list is when there is none yet, otherwise at the foot of the page. */
export const reload = (page: CogniaPage): Promise<void> => load(page).catch((error: unknown) => {
  if (isAbort(error) || !page.host.scope.alive) return;
  const steps = { retry: () => void reload(page) };
  if (page.loaded) { noticeFailure(page, error, steps); page.listFailed = true; return; }
  const slot = q(page, "[data-cognia-empty]");
  slot.innerHTML = `<div class="mw-empty mw-empty--error" role="alert"><span class="mw-empty__mark">${icon("circle-alert")}</span><strong>${uiText("cognia.list.failed")}</strong><p></p></div>`;
  molisWorkRequest.show(part(slot, "p"), error, undefined, steps);
});

/** A group can open before the first page has supplied the choices. Keep selected IDs for that initial read. */
export function setFilters(page: CogniaPage, query: string, domain: string, source: string): void {
  clearTimeout(page.timer);
  q<HTMLInputElement>(page, "[data-cognia-search]").value = query;
  for (const [key, value] of Object.entries({ domain, source })) {
    const select = q<HTMLSelectElement>(page, `[data-cognia-${key}]`);
    if (value && ![...select.options].some(choice => choice.value === value)) select.add(new Option("", value));
    select.value = value;
  }
  window.molisFit?.(q<HTMLTextAreaElement>(page, "[data-cognia-search]"));
  page.picks.clear();
  page.paintPicks();
}

export async function clearFilters(page: CogniaPage, source = ""): Promise<void> {
  setFilters(page, "", "", source);
  await load(page);
}
