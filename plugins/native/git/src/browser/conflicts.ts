import { escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { currentResult, selectResult, type ResultSelection, type ShowOptions } from "./result-selection.js";
import { chosenLines, compose, conflictKey, conflictValue, endingsLike, isPlace, partsOf, type Choice, type ConflictDraft } from "./editing.js";
import { conflictBlocks } from "../conflict-blocks.js";
import { begin, fit, inFolder, noteFailure, request } from "./page.js";
import type { GitPage } from "./page.js";
import { drawPath } from "./diff.js";
import { markOpenRow } from "./list.js";
import { prepare } from "./source.js";
import type { ConflictAnswer } from "./types.js";

const uiText = globalThis.t;

// Each conflicted file opens at its first unsettled place, both sides beside each other. A choice can be taken back until the file is marked
// resolved, which goes through a Host review; the commit then finishes the merge. A file with a conflict left is never sent.

interface Settling { whole: boolean; writing: number | null; written: string; at: number; unfolded: Set<number> }
const states = new WeakMap<GitPage, Settling>();
const fresh = (): Settling => ({ whole: false, writing: null, written: "", at: 0, unfolded: new Set() });
const stateOf = (page: GitPage): Settling => states.get(page) ?? fresh();

const sideName = (page: GitPage, side: "ours" | "theirs"): string => {
  const name = page.conflictSides[side];
  return name === ":ours" ? uiText.text("git.conflict.ours") : name === ":theirs" ? uiText.text("git.conflict.theirs") : name;
};
/** What the choices are made on, and the choices. */
const choosing = (draft: ConflictDraft) => ({ from: draft.from ?? draft.base, picks: draft.picks ?? [] });

function remember(page: GitPage, value: ConflictDraft): void {
  const current = page.conflictDraft;
  if (!current) return;
  page.drafts!.edit(current.entry.key, value);
  page.conflictText.value = value.text;
  paintConflict(page);
}

/** Unchanged lines kept around a place; a longer run folds. */
const CONTEXT = 3;

function placesHtml(page: GitPage, draft: ConflictDraft): string {
  const state = stateOf(page), { from, picks } = choosing(draft), parts = partsOf(from);
  let number = 1, index = -1;
  const code = (line: string, kept = false) => `<li${kept ? ' class="git-kept"' : ""}><span>${number++}</span><code>${escapeHtml(line) || " "}</code></li>`;
  const button = (hook: string, label: string, kind = "ghost") => `<button type="button" class="mw-btn mw-btn--${kind} mw-btn--sm" ${hook}>${label}</button>`;
  return parts.map((part, at) => {
    if (!isPlace(part)) {
      const first = at === 0, last = at === parts.length - 1, lines = last && part.lines.at(-1) === "" ? part.lines.slice(0, -1) : part.lines;
      const top = first ? 0 : CONTEXT, tail = last ? 0 : CONTEXT, hidden = lines.length - top - tail;
      if (hidden <= CONTEXT || state.unfolded.has(at) || parts.length === 1) return lines.map(line => code(line)).join("");
      const before = lines.slice(0, top).map(line => code(line)).join("");
      number += hidden;
      return `${before}<li class="git-fold"><button type="button" data-git-unfold="${at}">${icon("chevron-down")}<span>${uiText("git.diff.reader.fold.reveal", { count: hidden })}</span></button></li>${lines.slice(top + hidden).map(line => code(line)).join("")}`;
    }
    const place = ++index, pick = picks[place] ?? null;
    if (pick) {
      const said = pick === "ours" || pick === "theirs" ? uiText("git.conflict.used", { side: sideName(page, pick) }) : pick === "both" ? uiText("git.conflict.used-both") : uiText("git.conflict.used-own");
      return `<li class="git-got" data-git-place="${place}"><em>${said}</em><button type="button" data-git-again="${place}">${uiText("git.conflict.again")}</button></li>${chosenLines(part, pick).map(line => code(line, true)).join("")}`;
    }
    if (state.writing === place) return `<li class="git-cf is-at" data-git-place="${place}"><div class="git-own"><textarea class="mw-textarea" data-git-own spellcheck="false" aria-label="${uiText("git.conflict.own-label")}">${escapeHtml("\n" + state.written)}</textarea><p>${button("data-git-own-cancel", uiText("common.control.cancel"))}${button("data-git-own-use", uiText("git.conflict.use"), "secondary")}</p></div></li>`;
    const side = (which: "ours" | "theirs") => `<section><h3><span translate="no">${escapeHtml(sideName(page, which))}</span><small>${which === "ours" ? uiText("git.conflict.here") : uiText("git.conflict.incoming")}</small>${button(`data-git-take="${which}"`, uiText("git.conflict.use"), "secondary")}</h3>${
      part[which].length ? `<pre>${part[which].map(line => escapeHtml(line) || " ").join("\n")}</pre>` : `<p class="git-none">${uiText("git.conflict.nothing-here")}</p>`}</section>`;
    return `<li class="git-cf${state.at === place ? " is-at" : ""}" data-git-place="${place}"><div>${side("ours")}${side("theirs")}</div><p>${button('data-git-take="both"', uiText("git.conflict.both"))}${button("data-git-write", uiText("git.conflict.write"))}</p></li>`;
  }).join("");
}

/** The open conflict as its draft stands: the places or the whole text, how many are left, and whether it may be marked resolved. */
export function paintConflict(page: GitPage): void {
  const { q, conflictText, conflictDraft: current } = page, state = stateOf(page);
  if (!current) return;
  const value = conflictValue(current), left = conflictBlocks(value.text).length, stale = value.base !== current.disk, places = partsOf(choosing(value).from).filter(isPlace).length;
  conflictText.hidden = !state.whole;
  q("[data-git-conflict-places]").hidden = state.whole;
  if (!state.whole) q("[data-git-conflict-places]").innerHTML = placesHtml(page, value);
  q("[data-git-conflict-changed]").hidden = !stale;
  q("[data-git-conflict-left]").textContent = stale ? "" : left ? uiText.text("git.conflict.left", { count: left }) : places ? uiText.text("git.conflict.settled", { count: places }) : "";
  q("[data-git-conflict-state]").textContent = left || places || state.whole ? "" : uiText.text("git.conflict.no-places");
  q("[data-git-conflict-raw]").querySelector("span")!.textContent = state.whole ? uiText.text("git.conflict.by-place") : uiText.text("git.conflict.whole-file");
  page.host.root.querySelectorAll<HTMLElement>("[data-git-conflict-step]").forEach(button => { button.hidden = state.whole || left < 2; });
  paintResolve(page);
}

/** Whether the open conflict may be marked resolved now: every place settled, the file as it was read, and nothing waiting for the person. */
export function paintResolve(page: GitPage): void {
  const current = page.conflictDraft;
  if (!current) return;
  const value = conflictValue(current), left = conflictBlocks(value.text).length, stale = value.base !== current.disk;
  const resolve = page.q<HTMLButtonElement>("[data-git-conflict-resolve]"), ready = !left && !stale && !page.waiting && !page.busy;
  resolve.disabled = !ready;
  resolve.title = left ? uiText.text("git.conflict.settle-first") : page.waiting ? uiText.text("git.review.first") : "";
  resolve.classList.toggle("mw-btn--primary", ready);
  resolve.classList.toggle("mw-btn--secondary", !ready);
}

/** Brings a place to where it can be read, and marks it as the one at hand. */
function goTo(page: GitPage, place: number, smooth: boolean): void {
  const state = stateOf(page), box = page.q("[data-git-conflict-places]"), target = box.querySelector<HTMLElement>(`.git-cf[data-git-place="${place}"]`);
  state.at = place;
  box.querySelectorAll(".git-cf").forEach(item => item.classList.toggle("is-at", item === target));
  if (!target || typeof page.body.scrollTo !== "function") return;
  const top = target.offsetTop - 72, seen = page.body.scrollTop;
  if (smooth && target.offsetTop >= seen && target.offsetTop + target.offsetHeight <= seen + page.body.clientHeight) return;
  page.body.scrollTo({ top, behavior: smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "instant" });
}
/** The unsettled places, in order. */
const openPlaces = (page: GitPage): number[] => {
  const current = page.conflictDraft;
  if (!current) return [];
  const { from, picks } = choosing(conflictValue(current));
  return partsOf(from).filter(isPlace).map((_, index) => index).filter(index => !picks[index]);
};
function step(page: GitPage, by: number): void {
  const left = openPlaces(page), at = left.indexOf(stateOf(page).at);
  const next = left[(Math.max(at, 0) + by + left.length) % left.length];
  if (next !== undefined) goTo(page, next, true);
}

/** Settles one place and goes on to the next one left; with none, to the button that marks the file. */
function choose(page: GitPage, place: number, pick: Choice | null): void {
  const current = page.conflictDraft, state = stateOf(page);
  if (!current) return;
  const value = conflictValue(current), { from, picks } = choosing(value), next = partsOf(from).filter(isPlace).map((_, index) => index === place ? pick : picks[index] ?? null), text = compose(from, next);
  state.writing = null;
  // Written lines that hold a conflict of their own are places to settle too.
  if (typeof pick === "object" && pick && conflictBlocks(pick.own).length) { remember(page, { base: value.base, from: text, picks: [], text }); goTo(page, openPlaces(page)[0] ?? 0, true); return; }
  remember(page, { base: value.base, from, picks: next, text });
  const left = openPlaces(page), on = pick === null ? place : left.find(index => index > place) ?? left[0];
  if (on !== undefined) goTo(page, on, true);
  else page.q("[data-git-conflict-resolve]").focus({ preventScroll: true });
}

export async function openConflict(page: GitPage, path: string, options: ShowOptions = {}): Promise<ResultSelection> {
  const { q, conflictText } = page, workspace = page.workspace, end = begin(page);
  const selection = selectResult(page, { kind: "conflict", path }, options);
  const current = () => currentResult(page, selection);
  states.set(page, fresh());
  drawPath(page, path);
  markOpenRow(page);
  conflictText.value = "";
  conflictText.hidden = true;
  q("[data-git-conflict-places]").replaceChildren();
  q("[data-git-conflict-left]").textContent = "";
  q("[data-git-conflict-changed]").hidden = true;
  q<HTMLButtonElement>("[data-git-conflict-resolve]").disabled = true;
  const state = q("[data-git-conflict-state]"), slow = setTimeout(() => { if (current() && !page.conflictDraft) state.textContent = uiText.text("git.conflict.reading", { path }); }, 400);
  state.textContent = "";
  try {
    const file = await request<ConflictAnswer>(page, inFolder(`/conflict?path=${encodeURIComponent(path)}`, workspace));
    if (!current()) return selection;
    if (file.outcome !== "conflict-file") { noteFailure(page, target => molisWorkRequest.show(target, file, uiText.text("git.conflict.unreadable"))); return selection; }
    const key = await conflictKey(workspace, path), entry = await page.drafts!.read<ConflictDraft>(key);
    if (!current()) return selection;
    page.conflictDraft = { path, entry, disk: file.text, revision: file.revision };
    page.conflictSides = { ours: file.ours, theirs: file.theirs };
    conflictText.value = conflictValue(page.conflictDraft).text;
    conflictText.disabled = false;
    paintConflict(page);
    const first = openPlaces(page)[0];
    if (first !== undefined) goTo(page, first, false);
  } catch (error) {
    if (current()) noteFailure(page, target => molisWorkRequest.show(target, error, uiText.text("git.conflict.unreadable"), { retry: () => void openConflict(page, path, options) }));
  } finally { clearTimeout(slow); end(); }
  return selection;
}

export function installConflicts(page: GitPage): void {
  const { q, conflictText, lifetime } = page, places = q("[data-git-conflict-places]");
  const at = (event: Event, selector: string) => (event.target as Element).closest<HTMLElement>(selector);
  const placeAt = (event: Event) => Number(at(event, "[data-git-place]")?.dataset.gitPlace);
  const own = () => places.querySelector<HTMLTextAreaElement>("[data-git-own]");
  lifetime.listen(places, "click", event => {
    const state = stateOf(page), take = at(event, "[data-git-take]"), fold = at(event, "[data-git-unfold]"), again = at(event, "[data-git-again]");
    if (take) choose(page, placeAt(event), take.dataset.gitTake as "ours" | "theirs" | "both");
    else if (again) choose(page, Number(again.dataset.gitAgain), null);
    else if (fold) { state.unfolded.add(Number(fold.dataset.gitUnfold)); paintConflict(page); }
    else if (at(event, "[data-git-write]")) {
      const place = partsOf(choosing(conflictValue(page.conflictDraft!)).from).filter(isPlace)[placeAt(event)];
      state.writing = state.at = placeAt(event);
      state.written = place ? [...place.ours, ...place.theirs].join("\n") : "";
      paintConflict(page);
      const field = own();
      if (field) { fit(field); field.focus({ preventScroll: true }); }
    } else if (at(event, "[data-git-own-cancel]")) { state.writing = null; paintConflict(page); }
    else if (at(event, "[data-git-own-use]")) {
      // The last line takes the file's ending too: the lines after it are joined on as they are.
      const written = own()?.value ?? "", disk = page.conflictDraft?.disk ?? "";
      choose(page, placeAt(event), { own: written && endingsLike(written + "\n", disk).slice(0, -1) });
    }
  });
  lifetime.listen(places, "input", event => {
    const field = at(event, "[data-git-own]") as HTMLTextAreaElement | null;
    if (field) { stateOf(page).written = field.value; fit(field); }
  });
  page.host.root.querySelectorAll<HTMLElement>("[data-git-conflict-step]").forEach(button => lifetime.listen(button, "click", () => step(page, Number(button.dataset.gitConflictStep))));
  lifetime.listen(q("[data-git-conflict-raw]"), "click", () => {
    const state = stateOf(page);
    if (!page.conflictDraft) return;
    state.whole = !state.whole; state.writing = null;
    paintConflict(page);
    if (!state.whole) { const first = openPlaces(page)[0]; if (first !== undefined) goTo(page, first, false); return; }
    // The whole file opens at the first conflict left in it, not at its end.
    const mark = conflictBlocks(conflictText.value)[0]?.start ?? 0, offset = conflictText.value.split("\n").slice(0, mark).join("\n").length + (mark ? 1 : 0);
    fit(conflictText);
    conflictText.focus({ preventScroll: true });
    conflictText.setSelectionRange(offset, offset);
    page.body.scrollTop = Math.max(0, mark * 21 - 120);
  });
  // Text edited by hand is what the places are then found in.
  lifetime.listen(conflictText, "input", () => {
    const current = page.conflictDraft;
    if (!current) return;
    const text = endingsLike(conflictText.value, current.disk);
    if (stateOf(page).whole) fit(conflictText);
    page.drafts!.edit(current.entry.key, { base: conflictValue(current).base, from: text, picks: [], text });
    paintConflict(page);
  });
  lifetime.listen(q("[data-git-conflict-keep-edit]"), "click", () => {
    const current = page.conflictDraft;
    if (!current) return;
    const value = conflictValue(current);
    remember(page, { ...value, from: choosing(value).from, base: current.disk });
  });
  lifetime.listen(q("[data-git-conflict-use-disk]"), "click", () => {
    const current = page.conflictDraft;
    if (!current) return;
    states.set(page, fresh());
    remember(page, { base: current.disk, text: current.disk });
    goTo(page, openPlaces(page)[0] ?? 0, false);
  });
  lifetime.listen(q("[data-git-conflict-resolve]"), "click", event => {
    const current = page.conflictDraft;
    if (!current) return;
    const value = conflictValue(current);
    if (value.base !== current.disk || conflictBlocks(value.text).length) return;
    void prepare(page, { action: "resolve", path: current.path, content: value.text }, uiText.text("git.op.resolve-file", { path: current.path.slice(current.path.lastIndexOf("/") + 1) }), event.currentTarget as HTMLElement, current.revision);
  });
}
