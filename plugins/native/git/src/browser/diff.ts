import { bindDiffFolds, codeOf, composing, isAbort, readStoredText, revealDiffFold, setContentHtml, writeStoredText, isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { renderDiff, unifiedPatch, type DiffMode, type DiffView, type DiffViewLabels } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { changeId } from "../changes.js";
import { conflictBlocks } from "../conflict-blocks.js";
import { followingOf, home, openNext, openPlace, rowElement, rowOf } from "./list.js";
import { begin, clearResultSelection, currentResult, diffState, drawPath, indexTitle, inFolder, note, noteFailure, openKey, placeOf, request, reviewAsked, sayRefusal, selectResult, stillOpen, tell, wasRefused, type DiffResult, type GitPage, type ResultSelection, type ShowOptions } from "./page.js";
import { chosenLines, compose, conflictKey, conflictValue, endingsLike, isPlace, partsOf, type Choice, type ConflictDraft, type ConflictAnswer, type DiffAnswer, type Selected } from "./types.js";

const uiText = globalThis.t;
const say = globalThis.say;

// --- Diff comparison rendering ---

export const diffLabels: DiffViewLabels = {
  before: "git.diff.reader.sides.before", after: "git.diff.reader.sides.after", pinned: "git.diff.reader.sides.pinned",
  mismatch: "git.diff.reader.notice.mismatch", partial: "git.diff.reader.notice.partial", coarse: "git.diff.reader.notice.coarse",
  created: "git.diff.reader.notice.created", removed: "git.diff.reader.notice.removed", identical: "git.diff.reader.notice.identical",
  comment_before: "git.diff.reader.line.comment-before", comment_after: "git.diff.reader.line.comment-after",
  insert: "git.diff.reader.sign.insert", delete: "git.diff.reader.sign.delete", same: "git.diff.reader.sign.same", reveal: "git.diff.reader.fold.reveal",
};

function drawComparison(view: DiffView, item: Selected, mode: DiffMode): string {
  const text = globalThis.t.text;
  const metadata: string[] = [];
  if (view.before && view.after && view.before.path !== view.after.path) metadata.push(text("git.diff.reader.msg.renamed", { from: view.before.path, to: view.after.path }));
  if (item.changed_mode) metadata.push(text(item.changed_mode === "100755" ? "git.diff.reader.msg.mode-executable" : "git.diff.reader.msg.mode-not-executable"));
  if (metadata.length && view.rows.every(row => row.kind === "equal")) metadata.push(text("git.diff.reader.msg.text-unchanged"));
  return renderDiff({ view: { ...view, mode, metadata_changes: metadata }, labels: diffLabels, sides: false, fold_context: 3, primitives: { escape: escapeHtml, text, icon: name => icon(name as Parameters<typeof icon>[0]) } });
}

const patchOf = (view: DiffView): string => view.after ? unifiedPatch(view.rows, { path: view.after.path, created: view.created, removed: view.removed }) : "";

// --- Diff viewer & staging ---

const LAYOUT_KEY = "molis-git-diff-layout";
const SPLIT_FROM = 680;
const opened = new WeakMap<GitPage, Set<string>>();

function draw(page: GitPage): void {
  const view = page.comparison, selection = page.resultSelection;
  if (!view || selection.kind !== "diff" || !selection.item) return;
  const room = page.body.clientWidth >= SPLIT_FROM, box = page.q("[data-git-diff]");
  setContentHtml(box, drawComparison(view, selection.item, room ? page.layout : "unified"));
  opened.get(page)?.forEach(fold => revealDiffFold(box.querySelector(".mw-diff-rows"), fold));
  page.q("[data-git-layouts]").hidden = !room || !view.rows.length;
  page.q("[data-git-layouts]").querySelectorAll<HTMLElement>("[data-git-layout]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.gitLayout === page.layout)));
  page.q("[data-git-copy]").hidden = !patchOf(view);
}

function drawCounts(page: GitPage, view: DiffView): void {
  const sides = (["insert", "delete"] as const).map(kind => ({ kind, count: view.rows.filter(row => row.kind === kind).length })).filter(side => side.count);
  page.q("[data-git-counts]").replaceChildren(...sides.map(({ kind, count }) => {
    const mark = document.createElement("span");
    mark.dataset.sign = kind;
    mark.textContent = (kind === "insert" ? "+" : "−") + count;
    return mark;
  }));
}

export function paintIndexAction(page: GitPage): void {
  const selection = page.resultSelection;
  if (selection.kind !== "diff" || !selection.item) { page.action.hidden = true; return; }
  const staged = selection.side === "index", held = Boolean(page.waiting);
  page.action.hidden = staged && Boolean(page.summary?.merging);
  page.action.disabled = page.busy || held;
  page.action.title = held ? uiText.text("git.review.first") : "";
  page.action.querySelector("span")!.textContent = staged ? uiText.text("git.action.unstage") : uiText.text("git.action.stage");
}

export async function openDiff(page: GitPage, path: readonly string[], side: Selected["side"], options: ShowOptions = {}): Promise<void> {
  const name = path.join("/"), key = changeId(path, side), end = begin(page);
  const selection = selectResult<DiffResult>(page, { kind: "diff", path, side, item: null }, options);
  page.detail.setAttribute("aria-busy", "true");
  opened.set(page, new Set());
  drawPath(page, name);
  page.q("[data-git-location]").textContent = [page.summary?.branch, path.slice(0, -1).join("/")].filter(Boolean).join(" · ");
  const sides = page.q("[data-git-sides]");
  const other = rowOf(page, changeId(path, side === "index" ? "worktree" : "index"));
  const both = other !== undefined && other.kind !== "conflicts";
  sides.querySelectorAll<HTMLButtonElement>("[data-git-side]").forEach(button => {
    const current = button.dataset.gitSide === side;
    button.hidden = !both && !current;
    button.disabled = !both;
    button.setAttribute("aria-pressed", String(current));
  });
  const said = page.q("[data-git-reading]"), slow = setTimeout(() => { if (currentResult(page, selection)) said.textContent = uiText.text("git.diff.reading"); }, 400);
  try {
    const value = await request<DiffAnswer>(page, "/diff", "POST", { workspace_id: page.workspace, path, side });
    if (!currentResult(page, selection)) return;
    if (value.result.outcome !== "diff") { cannotShow(page, key, value.result, options); return; }
    page.unshown.delete(key);
    const comparison = await diffState<{ view: DiffView }>(page, value.selected.reference);
    if (!currentResult(page, selection)) return;
    selection.item = value.selected;
    page.comparison = comparison.view;
    drawCounts(page, comparison.view);
    draw(page);
    paintIndexAction(page);
  } catch (error) {
    if (currentResult(page, selection)) noteFailure(page, target => molisWorkRequest.show(target, error, uiText.text("git.error.diff.read-failed"), { retry: () => void openDiff(page, path, side, options) }));
  } finally {
    clearTimeout(slow);
    if (currentResult(page, selection)) said.textContent = "";
    if (currentResult(page, selection)) page.detail.setAttribute("aria-busy", "false");
    end();
  }
}

function cannotShow(page: GitPage, key: string, result: DiffAnswer["result"], options: ShowOptions): void {
  const terminal = ["binary", "too-large", "unsupported"].includes(result.outcome);
  if (terminal) page.unshown.add(key);
  if (terminal && options.following) { if (!openNext(page, options.following)) { home(page); page.hooks.settleFocus(); } return; }
  const box = document.createElement("div"), why = document.createElement("strong"), help = document.createElement("p");
  box.className = "mw-empty git-blank";
  if (terminal) why.textContent = result.message ?? uiText.text("git.error.diff.read-failed");
  else molisWorkRequest.show(why, result, uiText.text("git.error.diff.read-failed"));
  help.textContent = terminal ? uiText.text("git.diff.in-terminal") : "";
  box.append(why, help);
  page.q("[data-git-diff]").replaceChildren(box);
}

/** Asks the Host to review staging or unstaging these files, or every change on that side when `paths` is null. */
export async function stageFiles(page: GitPage, action: "stage" | "unstage", paths: readonly (readonly string[])[] | null, item?: Selected): Promise<void> {
  if (page.busy || page.waiting || !page.lifetime.visible) return;
  const side = action === "stage" ? "worktree" : "index", selection = page.resultSelection, workspace = page.workspace;
  const files = paths?.map(path => ({ path, ...(item ? { revision: item.revision } : {}) }));
  const asked = JSON.stringify([workspace, action, files ?? null]);
  const again = page.indexAttempt?.asked === asked, operationId = again ? page.indexAttempt!.operationId : crypto.randomUUID();
  page.indexAttempt = { asked, operationId };
  const here = () => page.workspace === workspace && page.lifetime.alive && page.lifetime.visible && stillOpen(page, selection);
  const end = begin(page), back = { ...placeOf(page) };
  page.busy = true;
  page.hooks.clearOutcome();
  page.hooks.paintSource();
  let shown = false, first = "";
  let pressed = false, leftOut = "";
  const asks = (reviewId: string, covered: readonly string[]) => {
    const rows = covered.map(name => changeId(name.split("/"), side));
    first = rows[0] ?? "";
    page.indexAttempt = null;
    shown = page.hooks.remember({ operationId, action, reviewId, title: indexTitle(action, covered), back, rows, ...(item ? { following: followingOf(page, first) } : {}), ...(pressed ? { from: selection, ...(leftOut ? { leftOut } : {}) } : {}) }, workspace) && here();
  };
  try {
    const answer = await request<{ review_id: string; outcome?: string; paths: string[]; left_out?: OwnedTextRef[] }>(page, "/prepare-index", "POST", { workspace_id: workspace, action, operation_id: operationId, ...(files ? { files } : {}) }, true);
    pressed = answer.outcome !== undefined && answer.outcome !== "pending";
    leftOut = (answer.left_out ?? []).map(text => say.text(text)).join(" ");
    asks(answer.review_id, answer.paths);
  } catch (error) {
    // Refused as the change is gone, a second try may only be late: the first one, whose answer was lost, had done it.
    const made = wasRefused(error) && !again ? null : await reviewAsked(page, operationId);
    if (made) { pressed = made.outcome !== "pending"; asks(made.review_id, made.paths ?? []); }
    else {
      if (codeOf(error) === "reviews.conflict") page.indexAttempt = null;
      if (!here()) {
        if (page.workspace === workspace && page.lifetime.alive && !isAbort(error)) {
          page.hooks.refusedElsewhere(indexTitle(action, paths?.map(path => path.join("/")) ?? page.changeRows.filter(row => row.kind === (action === "stage" ? "changes" : "staged")).map(row => row.path.join("/"))), error);
        }
      } else if (item) {
        if (codeOf(error) === "git.changed") note(page, uiText.text("git.diff.moved"), true);
        else noteFailure(page, target => sayRefusal(page, target, error, workspace, () => { if (here()) { note(page, ""); void stageFiles(page, action, paths, item); } }));
      } else sayRefusal(page, page.scStatus, error, workspace, () => { if (here()) { tell(page, ""); void stageFiles(page, action, paths); } });
    }
  } finally {
    page.busy = false;
    page.hooks.paintSource();
    end();
  }
  if (pressed) await page.hooks.refreshPrepared();
  else if (shown) await page.hooks.openReview(rowElement(page, first), back);
}

export function installDiff(page: GitPage): void {
  const { lifetime } = page;
  if (readStoredText(LAYOUT_KEY) === "split") page.layout = "split";
  bindDiffFolds(page.q("[data-git-diff]"), { signal: lifetime.signal, onReveal: fold => opened.get(page)?.add(fold) });
  lifetime.listen(page.q("[data-git-sides]"), "click", event => {
    const side = (event.target as Element).closest<HTMLElement>("[data-git-side]")?.dataset.gitSide;
    const selection = page.resultSelection;
    if (selection.kind !== "diff" || side === selection.side || (side !== "index" && side !== "worktree")) return;
    const other = rowOf(page, changeId(selection.path, side));
    if (other && other.kind !== "conflicts") void openDiff(page, selection.path, side);
  });
  lifetime.listen(page.q("[data-git-layouts]"), "click", event => {
    const mode = (event.target as Element).closest<HTMLElement>("[data-git-layout]")?.dataset.gitLayout;
    if (mode !== "unified" && mode !== "split") return;
    page.layout = mode;
    writeStoredText(LAYOUT_KEY, mode);
    draw(page);
  });
  lifetime.listen(window, "resize", () => draw(page));
  lifetime.listen(page.q("[data-git-copy]"), "click", event => {
    const view = page.comparison;
    if (view) void window.molisCopy?.(event.currentTarget as HTMLElement, patchOf(view), { done: uiText.text("git.diff.copied"), failed: uiText.text("git.diff.copy-failed") });
  });
  lifetime.listen(page.action, "click", () => {
    const selection = page.resultSelection;
    if (selection.kind === "diff" && selection.item) void stageFiles(page, selection.side === "index" ? "unstage" : "stage", [selection.path], selection.item);
  });
  lifetime.listen(page.q("[data-git-latest]"), "click", () => {
    const selection = page.resultSelection;
    if (selection.kind === "diff") void openDiff(page, selection.path, selection.side);
  });
  lifetime.listen(page.q("[data-git-close]"), "click", () => closeResult(page));
  lifetime.listen(page.detail, "keydown", event => {
    const key = event as KeyboardEvent;
    if (key.key === "Escape" && !composing(key) && !key.defaultPrevented && !(key.target as Element).matches("textarea, input, select")) closeResult(page);
  });
}

function closeResult(page: GitPage): void {
  const selection = page.resultSelection, key = openKey(page);
  if (selection.kind === "review" && selection.back.kind !== "list") { void openPlace(page, selection.back); return; }
  clearResultSelection(page);
  const back = key ? rowElement(page, key) : page.opener?.isConnected && page.opener.checkVisibility() ? page.opener : null;
  (back ?? page.q("[data-git-branch-toggle]")).focus({ preventScroll: true });
}

// --- Conflict resolution ---

interface Settling { whole: boolean; writing: number | null; written: string; at: number; unfolded: Set<number>; earlier?: ConflictDraft["earlier"] }
const states = new WeakMap<GitPage, Settling>();
const fresh = (): Settling => ({ whole: false, writing: null, written: "", at: 0, unfolded: new Set() });
const stateOf = (page: GitPage): Settling => states.get(page) ?? fresh();
const sideName = (page: GitPage, side: "ours" | "theirs"): string => {
  const name = page.conflictSides[side];
  return name === ":ours" ? uiText.text("git.conflict.ours") : name === ":theirs" ? uiText.text("git.conflict.theirs") : name;
};
const choosing = (draft: ConflictDraft) => ({ from: draft.from ?? draft.base, picks: draft.picks ?? [] });

const conflictOwnKey = (place: number) => "\0" + JSON.stringify(["conflictOwn", `git-conflict-own-${place}`]);

/** Carry typed conflict text under `fields`/`original` in team spaces so T7 revocation recovers only trusted typed deltas. */
function withConflictTeamFields(page: GitPage, value: ConflictDraft, extraOwn?: { readonly place: number; readonly own: string }): ConflictDraft {
  const { fields: _fields, original: _original, ...clean } = value;
  if (!page.drafts?.teamRecovery) return clean;
  const fields: Record<string, string> = { conflictText: clean.text.replace(/\r\n/gu, "\n") };
  const original: Record<string, string> = { conflictText: clean.base.replace(/\r\n/gu, "\n") };
  clean.picks?.forEach((pick, place) => {
    if (typeof pick === "object" && pick) {
      const key = conflictOwnKey(place);
      fields[key] = pick.own.replace(/\r\n/gu, "\n");
      original[key] = "";
    }
  });
  for (const [place, text] of Object.entries(clean.writing ?? {})) {
    const key = conflictOwnKey(Number(place));
    fields[key] = text.replace(/\r\n/gu, "\n");
    original[key] = "";
  }
  if (extraOwn) {
    const key = conflictOwnKey(extraOwn.place);
    fields[key] = extraOwn.own.replace(/\r\n/gu, "\n");
    original[key] = "";
  }
  return { ...clean, fields, original };
}

function rememberConflict(page: GitPage, value: ConflictDraft, extraOwn?: { readonly place: number; readonly own: string }): void {
  const current = page.conflictDraft;
  if (!current) return;
  page.drafts!.edit(current.entry.key, withConflictTeamFields(page, value, extraOwn));
  page.conflictText.value = value.text;
  paintConflict(page);
}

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
    if (state.writing === place || draft.writing?.[place] !== undefined) return `<li class="git-cf is-at" data-git-place="${place}"><div class="git-own"><textarea class="mw-textarea" name="conflictOwn" id="git-conflict-own-${place}" data-git-own data-fit spellcheck="false" aria-label="${uiText("git.conflict.own-label")}"></textarea><p>${button("data-git-own-cancel", uiText("common.control.cancel"))}${button("data-git-own-use", uiText("git.conflict.use"), "secondary")}</p></div></li>`;
    const side = (which: "ours" | "theirs") => `<section><h3><span translate="no">${escapeHtml(sideName(page, which))}</span><small>${which === "ours" ? uiText("git.conflict.here") : uiText("git.conflict.incoming")}</small>${button(`data-git-take="${which}"`, uiText("git.conflict.use"), "secondary")}</h3>${
      part[which].length ? `<pre>${part[which].map(line => escapeHtml(line) || " ").join("\n")}</pre>` : `<p class="git-none">${uiText("git.conflict.nothing-here")}</p>`}</section>`;
    return `<li class="git-cf${state.at === place ? " is-at" : ""}" data-git-place="${place}"><div>${side("ours")}${side("theirs")}</div><p>${button('data-git-take="both"', uiText("git.conflict.both"))}${button("data-git-write", uiText("git.conflict.write"))}</p></li>`;
  }).join("");
}

function paintConflict(page: GitPage): void {
  const { q, conflictText, conflictDraft: current } = page, state = stateOf(page);
  if (!current) return;
  const value = conflictValue(current), left = conflictBlocks(value.text).length, stale = value.base !== current.disk, places = partsOf(choosing(value).from).filter(isPlace).length;
  conflictText.hidden = !state.whole;
  q("[data-git-conflict-places]").hidden = state.whole;
  if (!state.whole) {
    const list = q("[data-git-conflict-places]");
    list.innerHTML = placesHtml(page, value);
    for (const box of list.querySelectorAll<HTMLTextAreaElement>("[data-git-own]")) {
      const place = Number(box.closest<HTMLElement>("[data-git-place]")!.dataset.gitPlace);
      box.value = value.writing?.[place] ?? state.written;
    }
  }
  const earlier = q("[data-git-conflict-earlier]");
  earlier.hidden = !value.earlier?.length;
  if (state.earlier !== value.earlier || earlier.hidden && earlier.childElementCount) {
    state.earlier = value.earlier;
    earlier.replaceChildren(...(value.earlier ?? []).map(({ place, text }) => {
      const label = document.createElement("label"), box = document.createElement("textarea");
      label.className = "git-say";
      box.className = "mw-textarea";
      box.setAttribute("readonly", "");
      box.translate = false;
      box.value = text;
      label.append(uiText.text("git.conflict.earlier", { place: place + 1 }), box);
      return label;
    }));
  }
  q("[data-git-conflict-changed]").hidden = !stale;
  q("[data-git-conflict-left]").textContent = stale ? "" : left ? uiText.text("git.conflict.left", { count: left }) : places ? uiText.text("git.conflict.settled", { count: places }) : "";
  q("[data-git-conflict-state]").textContent = left || places || state.whole ? "" : uiText.text("git.conflict.no-places");
  q("[data-git-conflict-raw]").querySelector("span")!.textContent = state.whole ? uiText.text("git.conflict.by-place") : uiText.text("git.conflict.whole-file");
  page.host.root.querySelectorAll<HTMLElement>("[data-git-conflict-step]").forEach(button => { button.hidden = state.whole || left < 2; });
  paintResolve(page);
}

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

function goTo(page: GitPage, place: number, smooth: boolean): void {
  const state = stateOf(page), box = page.q("[data-git-conflict-places]"), target = box.querySelector<HTMLElement>(`.git-cf[data-git-place="${place}"]`);
  state.at = place;
  box.querySelectorAll(".git-cf").forEach(item => item.classList.toggle("is-at", item === target));
  if (!target || typeof page.body.scrollTo !== "function") return;
  const top = target.offsetTop - 72, seen = page.body.scrollTop;
  if (smooth && target.offsetTop >= seen && target.offsetTop + target.offsetHeight <= seen + page.body.clientHeight) return;
  page.body.scrollTo({ top, behavior: smooth && !isCraftStill() ? "smooth" : "instant" });
}

const openPlaces = (page: GitPage): number[] => {
  const current = page.conflictDraft;
  if (!current) return [];
  const { from, picks } = choosing(conflictValue(current));
  return partsOf(from).filter(isPlace).map((_, index) => index).filter(index => !picks[index]);
};

function stepConflict(page: GitPage, by: number): void {
  const left = openPlaces(page), at = left.indexOf(stateOf(page).at);
  const next = left[(Math.max(at, 0) + by + left.length) % left.length];
  if (next !== undefined) goTo(page, next, true);
}

/** A whole-file edit or new markers mean the old positions can no longer be used. */
function splitAgain(value: ConflictDraft, text: string): ConflictDraft {
  const earlier = Object.entries(value.writing ?? {}).map(([place, text]) => ({ place: Number(place), text }));
  return { base: value.base, from: text, picks: [], text, earlier: earlier.length ? [...(value.earlier ?? []), ...earlier] : value.earlier };
}

function choose(page: GitPage, place: number, pick: Choice | null): void {
  const current = page.conflictDraft, state = stateOf(page);
  if (!current) return;
  const value = conflictValue(current), { from, picks } = choosing(value), next = partsOf(from).filter(isPlace).map((_, index) => index === place ? pick : picks[index] ?? null), text = compose(from, next);
  state.writing = null;
  const writing = { ...value.writing };
  delete writing[place];
  const draft = { ...value, from, picks: next, text, writing };
  if (typeof pick === "object" && pick && conflictBlocks(pick.own).length) { rememberConflict(page, splitAgain(draft, text), { place, own: pick.own }); goTo(page, openPlaces(page)[0] ?? 0, true); return; }
  rememberConflict(page, draft);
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
  conflictText.value = ""; conflictText.hidden = true;
  q("[data-git-conflict-earlier]").replaceChildren();
  q("[data-git-conflict-places]").replaceChildren(); q("[data-git-conflict-left]").textContent = "";
  q("[data-git-conflict-changed]").hidden = true; q<HTMLButtonElement>("[data-git-conflict-resolve]").disabled = true;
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
  } finally {
    clearTimeout(slow);
    if (current() && !page.conflictDraft) state.textContent = "";
    end();
  }
  return selection;
}

export function installConflicts(page: GitPage): void {
  const { q, conflictText, lifetime } = page, places = q("[data-git-conflict-places]");
  const at = (event: Event, selector: string) => (event.target as Element).closest<HTMLElement>(selector);
  const placeAt = (event: Event) => Number(at(event, "[data-git-place]")?.dataset.gitPlace);
  const own = (place: number) => places.querySelector<HTMLTextAreaElement>(`[data-git-place="${place}"] [data-git-own]`);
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
      own(state.writing)?.focus({ preventScroll: true });
    } else if (at(event, "[data-git-own-cancel]")) choose(page, placeAt(event), null);
    else if (at(event, "[data-git-own-use]")) {
      const written = own(placeAt(event))?.value ?? "", disk = page.conflictDraft?.disk ?? "";
      choose(page, placeAt(event), { own: written && endingsLike(written + "\n", disk).slice(0, -1) });
    }
  });
  lifetime.listen(places, "input", event => {
    const field = at(event, "[data-git-own]") as HTMLTextAreaElement | null;
    const current = page.conflictDraft;
    if (!field || !current) return;
    const value = conflictValue(current);
    page.drafts!.edit(current.entry.key, withConflictTeamFields(page, { ...value, writing: { ...value.writing, [placeAt(event)]: field.value } }));
  });
  page.host.root.querySelectorAll<HTMLElement>("[data-git-conflict-step]").forEach(button => lifetime.listen(button, "click", () => stepConflict(page, Number(button.dataset.gitConflictStep))));
  lifetime.listen(q("[data-git-conflict-raw]"), "click", () => {
    const state = stateOf(page);
    if (!page.conflictDraft) return;
    state.whole = !state.whole; state.writing = null;
    paintConflict(page);
    if (!state.whole) { const first = openPlaces(page)[0]; if (first !== undefined) goTo(page, first, false); return; }
    const mark = conflictBlocks(conflictText.value)[0]?.start ?? 0, offset = conflictText.value.split("\n").slice(0, mark).join("\n").length + (mark ? 1 : 0);
    window.molisFit?.(conflictText);
    conflictText.focus({ preventScroll: true });
    conflictText.setSelectionRange(offset, offset);
    page.body.scrollTop = Math.max(0, mark * 21 - 120);
  });
  lifetime.listen(conflictText, "input", () => {
    const current = page.conflictDraft;
    if (!current) return;
    const text = endingsLike(conflictText.value, current.disk);
    page.drafts!.edit(current.entry.key, withConflictTeamFields(page, splitAgain(conflictValue(current), text)));
    paintConflict(page);
  });
  lifetime.listen(q("[data-git-conflict-keep-edit]"), "click", () => {
    const current = page.conflictDraft;
    if (!current) return;
    const value = conflictValue(current);
    rememberConflict(page, { ...value, from: choosing(value).from, base: current.disk });
  });
  lifetime.listen(q("[data-git-conflict-use-disk]"), "click", () => {
    const current = page.conflictDraft;
    if (!current) return;
    states.set(page, fresh());
    rememberConflict(page, { base: current.disk, text: current.disk });
    goTo(page, openPlaces(page)[0] ?? 0, false);
  });
  lifetime.listen(q("[data-git-conflict-resolve]"), "click", event => {
    const current = page.conflictDraft;
    if (!current) return;
    const value = conflictValue(current);
    if (value.base !== current.disk || conflictBlocks(value.text).length) return;
    void page.hooks.prepare({ action: "resolve", path: current.path, content: value.text }, uiText.text("git.op.resolve-file", { path: current.path.slice(current.path.lastIndexOf("/") + 1) }), event.currentTarget as HTMLElement, current.revision);
  });
}
