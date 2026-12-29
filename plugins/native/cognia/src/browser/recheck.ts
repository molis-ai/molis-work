import { toastText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { compareTexts } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { escapeHtml as esc, icon, listArg, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { filterValue, noticeFailure, q, type CogniaPage, type Detail, type Recheck } from "./page.js";

const uiText = globalThis.t;
/** More than this many open on request, so the library stays in sight under them. */
const FEW = 4;

/** Every conclusion to look at again: the list, the material and the conclusion itself each show their part of this one read. */
export async function readRechecks(page: Pick<CogniaPage, "api">, signal?: AbortSignal): Promise<Recheck[]> {
  const items: Recheck[] = [];
  for (let cursor: string | null = ""; cursor !== null;) {
    const next: Page<Recheck> = await page.api<Page<Recheck>>("/rechecks" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""), undefined, signal);
    items.push(...next.items);
    cursor = next.next_cursor;
  }
  return items;
}

type Where = "list" | "material" | "here";
const versions = ({ revision, current_revision }: Recheck["sources"][number]) => ({ from: revision, to: current_revision });

/** One conclusion and what can be done about it. On the material's own page only that material counts; on its own page it needs no name. */
function recheckRow(page: CogniaPage, item: Recheck, where: Where) {
  const sources = where === "material" ? item.sources.filter(source => source.material_id === page.cur?.material.id) : item.sources;
  const draft = page.state.drafts.find(one => one.replaces === item.id && !one.saved_id);
  const running = page.asks.some(ask => ask.control && "replaces" in ask.input && ask.input.replaces === item.id);
  const button = (action: string, label: string, attrs: Record<string, string> = {}, disabled = false) =>
    renderButton({ label: uiText.text(label), variant: "secondary", size: "sm", disabled, attrs: { "data-cognia-action": action, "data-id": item.id, ...attrs } });
  const facts = where === "material" ? uiText.text("cognia.recheck.versions", versions(sources[0]!))
    : uiText.text("cognia.recheck.sources", { sources: listArg(sources.map(source => uiText.text("cognia.recheck.source", { title: source.title, ...versions(source) }))) });
  const html = `<article class="cognia-recheck" data-cognia-recheck="${esc(item.id)}" data-seen="${esc(JSON.stringify(sources.map(source => ({ material_id: source.material_id, revision: source.current_revision, cited: source.revision, title: source.title }))))}">`
    + `<span class="cognia-lead">${icon("history")}</span><div class="cognia-recheck-about">${where === "here" ? `<strong>${uiText("cognia.recheck.here")}</strong>`
      : `<button type="button" class="cognia-link" data-cognia-action="link" data-id="${esc(item.id)}">${esc(item.title)}</button>`}<small>${esc(facts)}</small></div>`
    + `<div class="cognia-recheck-does">${button("see-change", "cognia.recheck.see", { "aria-expanded": "false" })}${
      draft ? button("draft", "cognia.recheck.see-draft", { "data-id": draft.id }) : running ? `<span class="cognia-ask-say" role="status">${uiText("cognia.recheck.running")}</span>`
        : button("recheck", "cognia.recheck.again", page.state.ai_available ? { "aria-describedby": "cognia-usage-" + where } : { title: page.state.ai_unavailable_reason || uiText.text("cognia.model.none") }, !page.state.ai_available)}${
      button("settle-recheck", "cognia.recheck.settle")}</div><div class="cognia-changes" data-cognia-changes hidden></div></article>`;
  return { html, canAsk: page.state.ai_available && !running && !draft };
}

/** One explanation for the group, only while at least one action can send materials to the model. */
function recheckRows(page: CogniaPage, items: readonly Recheck[], where: Where): string {
  const rows = items.map(item => recheckRow(page, item, where));
  const usage = rows.some(row => row.canAsk) ? `<p class="cognia-recheck-usage" id="cognia-usage-${where}">${uiText("cognia.recheck.usage")}</p>` : "";
  return usage + rows.map(row => row.html).join("");
}

const drawn = new WeakMap<HTMLElement, string>();
/** Draws a place only when it says something else than before: what is open in it, and the focus, stay. A row that went leaves the focus to the next. */
function fill(slot: HTMLElement | null, html: string): void {
  if (!slot || (drawn.get(slot) ?? "") === html) return;
  const held = document.activeElement instanceof HTMLElement && slot.contains(document.activeElement) ? document.activeElement : null;
  const rows = [...slot.querySelectorAll<HTMLElement>("[data-cognia-recheck]")], at = held ? rows.findIndex(row => row.contains(held)) : -1;
  drawn.set(slot, html);
  slot.innerHTML = html;
  slot.hidden = !html;
  if (!held) return;
  const left = [...slot.querySelectorAll<HTMLElement>("[data-cognia-recheck]")], same = left.find(row => row.dataset.cogniaRecheck === rows[at]?.dataset.cogniaRecheck);
  const next = (same ?? left[Math.min(Math.max(at, 0), left.length - 1)])?.querySelector<HTMLElement>(same ? `[data-cognia-action="${held.dataset.cogniaAction ?? ""}"]` : "button");
  (next ?? slot.closest<HTMLElement>("[tabindex]") ?? slot.parentElement?.querySelector<HTMLElement>("textarea, button"))?.focus({ preventScroll: true });
}

/** Above the library, whatever it is filtered to; words in the search box are for materials, so they put these aside. */
function drawListed(page: CogniaPage): void {
  const all = page.state.rechecks, listed = filterValue(page, "search").trim() ? [] : page.allRechecks ? all : all.slice(0, FEW), more = listed.length ? all.length - listed.length : 0;
  fill(q(page, "[data-cognia-rechecks]"), listed.length ? `<h2 class="cognia-group">${uiText("cognia.recheck.group")}<span>${all.length}</span></h2>${recheckRows(page, listed, "list")}${
    more ? renderButton({ label: uiText.text("cognia.recheck.more", { count: more }), variant: "ghost", size: "sm", attrs: { "data-cognia-action": "all-rechecks" } }) : ""}` : "");
}

/** In the list, and beside what is open in the reader. */
export function paintRechecks(page: CogniaPage): void {
  page.listSettled(page.drawRechecks ??= () => drawListed(page));
  const all = page.state.rechecks;
  const reading = q(page, "[data-cognia-reading]"), open = page.fixedRevision === undefined ? page.cur?.material.id : undefined;
  const here = all.find(item => item.id === open), citing = open === undefined ? [] : all.filter(item => item.sources.some(source => source.material_id === open));
  fill(reading.querySelector<HTMLElement>("[data-cognia-recheck-here]"), here ? recheckRows(page, [here], "here") : "");
  fill(reading.querySelector<HTMLElement>("[data-cognia-recheck-citing]"), citing.length ? `<h2 class="cognia-group">${uiText("cognia.recheck.citing")}<span>${citing.length}</span></h2>${recheckRows(page, citing, "material")}` : "");
}

interface Seen { material_id: string; revision: number; cited: number; title: string }
const seenIn = (row: HTMLElement): Seen[] => JSON.parse(row.dataset.seen ?? "[]") as Seen[];

/** Says that the conclusion stands with the versions this row showed, or takes that back. */
export async function settleRecheck(page: CogniaPage, button: HTMLElement, refresh: () => Promise<void>): Promise<void> {
  const row = button.closest<HTMLElement>("[data-cognia-recheck]"), item = page.state.rechecks.find(one => one.id === row?.dataset.cogniaRecheck);
  if (!row || !item) return;
  const seen = seenIn(row).map(({ material_id, revision }) => ({ material_id, revision }));
  const say = (settled: boolean) => page.api(`/rechecks/${encodeURIComponent(item.id)}/settle`, { seen, settled });
  await say(true);
  const message = uiText.text("cognia.recheck.settled", { title: item.title });
  page.host.showToast(toastText(message, () => uiText.text("cognia.recheck.settled-short")), {
    undo: () => void say(false).then(refresh, (error: unknown) => noticeFailure(page, error)),
  });
  await refresh();
}

/** A number and a word written in letters stay whole: 120 against 100 is not the same from its first digit on. */
const PIECES = /\p{N}+(?:[.,]\p{N}+)*|[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]+|./gsu;
const pieces = (line: string): string[] => line.match(PIECES) ?? [];
/** The words of a line that are not in the other one, set apart. */
function against(text: string, other: string): string {
  const own = pieces(text), than = pieces(other);
  let start = 0, end = 0;
  while (start < own.length && start < than.length && own[start] === than[start]) start++;
  while (end < own.length - start && end < than.length - start && own[own.length - 1 - end] === than[than.length - 1 - end]) end++;
  const part = (from: number, to: number) => esc(own.slice(from, to).join(""));
  return `${part(0, start)}${start < own.length - end ? `<mark>${part(start, own.length - end)}</mark>` : ""}${part(own.length - end, own.length)}`;
}

/** Only the lines that changed, each as it was and as it is now. Compared here from the two texts; no model is asked. */
export function renderChange(before: string, after: string): string {
  const groups: { was: string[]; now: string[] }[] = [];
  let open = false;
  for (const op of compareTexts(before, after).ops) {
    if (op.kind === "equal") { open = false; continue; }
    if (!open) groups.push({ was: [], now: [] });
    open = true;
    if (op.line.text.trim()) groups.at(-1)![op.kind === "delete" ? "was" : "now"].push(op.line.text);
  }
  const line = (tag: "del" | "ins", label: string, html: string) => `<p><b>${uiText(label)}</b><${tag}>${html}</${tag}></p>`;
  const changes = groups.flatMap(({ was, now }) => Array.from({ length: Math.max(was.length, now.length) }, (_, at) => {
    const old = was[at], fresh = now[at];
    // The same words with another line ending.
    return old === fresh ? "" : `<div class="cognia-change">${old === undefined ? "" : line("del", "cognia.recheck.was", fresh === undefined ? esc(old) : against(old, fresh))}${
      fresh === undefined ? "" : line("ins", old === undefined ? "cognia.recheck.added" : "cognia.recheck.now", old === undefined ? esc(fresh) : against(fresh, old))}</div>`;
  }));
  return changes.join("") || `<p class="cognia-low">${uiText("cognia.recheck.blanks")}</p>`;
}

/** Opens what changed under the row, read the first time it is asked for; the same press puts it away. */
export async function toggleChange(page: CogniaPage, button: HTMLElement): Promise<void> {
  const row = button.closest<HTMLElement>("[data-cognia-recheck]"), slot = row?.querySelector<HTMLElement>("[data-cognia-changes]");
  if (!row || !slot) return;
  const open = slot.hidden;
  if (open && !slot.childElementCount) {
    const read = (id: string, revision: number) => page.api<Detail>(`/materials/${encodeURIComponent(id)}?revision=${revision}`, undefined, page.host.scope.signal).then(detail => detail.material.body);
    const seen = seenIn(row);
    const texts = await Promise.all(seen.map(one => Promise.all([read(one.material_id, one.cited), read(one.material_id, one.revision)])));
    slot.innerHTML = seen.map((one, at) => `<section>${seen.length > 1 ? `<h3>${esc(one.title)}</h3>` : ""}${renderChange(...texts[at]!)}</section>`).join("");
  }
  slot.hidden = !open;
  button.setAttribute("aria-expanded", String(open));
}
