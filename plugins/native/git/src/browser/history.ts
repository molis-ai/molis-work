import { readReviewNotice } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { icon, renderStateRing, type StateRingState } from "@molis-ai/molis-work-plugin-sdk/ui";
import { active, currentResult, indexTitle, linked, noteFailure, readHistory, request, selectResult, tell, unsettledOutcome, type GitPage } from "./page.js";
import type { OperationRecord } from "./types.js";

const uiText = globalThis.t;
const say = globalThis.say;
const format = globalThis.format;

const RINGS: Readonly<Record<string, StateRingState>> = { succeeded: "done", failed: "failed", denied: "cancelled", cancelled: "cancelled", pending: "approval", running: "running", unknown: "verify", unconfirmed: "interrupted" };

/** How a review ended, or the word itself when it is one the page does not know. */
function outcomeLabel(outcome: string): string {
  switch (outcome) {
    case "succeeded": return uiText.text("git.outcome.succeeded");
    case "failed": return uiText.text("git.outcome.failed");
    case "denied": return uiText.text("git.outcome.denied");
    case "cancelled": return uiText.text("git.outcome.cancelled");
    case "pending": return uiText.text("git.outcome.pending");
    case "running": return uiText.text("git.outcome.running");
    case "unknown": return uiText.text("git.outcome.unknown");
    case "unconfirmed": return uiText.text("git.outcome.unconfirmed");
    default: return outcome;
  }
}

/** What was asked for: staging by its files, everything else in Git's own words. */
export function recordTitle(record: OperationRecord): string {
  if (record.tool === "git-stage" || record.tool === "git-unstage") return indexTitle(record.tool === "git-stage" ? "stage" : "unstage", record.paths ?? []);
  return record.summary_text ? say.text(record.summary_text) : record.tool;
}

/** What it produced, or why it did not happen, each drawn in the viewer's language: Git's words, or the platform's for a failure. */
export const recordWords = (record: OperationRecord): string => record.detail_text ? say.text(record.detail_text)
  : record.failure ? readReviewNotice(record.failure, text => say.text(text)) : record.outcome === "succeeded" ? "" : outcomeLabel(record.outcome);

function drawRecord(page: GitPage, record: OperationRecord): HTMLElement {
  const item = document.createElement("li"), said = document.createElement("span"), title = document.createElement("strong"), words = recordWords(record);
  item.dataset.outcome = record.outcome;
  item.innerHTML = renderStateRing({ state: RINGS[record.outcome] ?? "idle", size: 16 });
  title.textContent = recordTitle(record);
  if (record.paths) title.title = record.paths.join("\n");
  said.append(title);
  if (words) { const small = document.createElement("small"); small.append(...linked(page, words)); said.append(small); }
  item.append(said);
  const action = (label: string, run: (button: HTMLButtonElement) => void) => {
    const button = document.createElement("button");
    button.type = "button"; button.className = "mw-btn mw-btn--secondary mw-btn--sm"; button.textContent = label;
    page.lifetime.listen(button, "click", () => run(button));
    item.append(button);
    return button;
  };
  if (unsettledOutcome(record.outcome)) action(uiText.text("git.history.open"), button => void page.hooks.openReview(button));
  else if (record.saved_version !== undefined) {
    const kept = document.createElement("span");
    kept.className = "git-kept-as"; kept.innerHTML = icon("check"); kept.append(uiText.text("git.history.kept", { version: record.saved_version }));
    item.append(kept);
  } else if (record.paths) action(uiText.text("git.history.keep"), button => void keep(page, record, button)).classList.add("git-keep");
  const when = document.createElement("time");
  when.dateTime = record.requested_at;
  when.textContent = format.date(record.requested_at, "relative");
  when.title = format.date(record.requested_at, "datetime-with-seconds");
  item.append(when);
  return item;
}

/** Keeps one settled staging as a fixed version in the project, when the person asks. Saving again answers the same version. */
async function keep(page: GitPage, record: OperationRecord, button: HTMLButtonElement): Promise<void> {
  const workspace = page.workspace;
  button.disabled = true;
  try {
    const saved = await request<{ version: number }>(page, "/results", "POST", { workspace_id: workspace, review_id: record.review_id });
    if (workspace !== page.workspace) return;
    page.records = page.records.map(row => row.review_id === record.review_id ? { ...row, saved_version: saved.version } : row);
    drawHistory(page);
  } catch (error) {
    button.disabled = false;
    if (page.workspace === workspace && page.lifetime.alive && page.resultSelection.kind === "history") noteFailure(page, target => molisWorkRequest.show(target, error, uiText.text("git.result.save-failed")));
  }
}

function records(page: GitPage, recent = false): HTMLElement[] {
  if (page.recordsReady && (recent || page.records.length)) {
    return (recent ? page.records.slice(0, 8) : page.records).map(record => drawRecord(page, record));
  }
  const item = document.createElement("li"), status = document.createElement("span");
  item.innerHTML = icon(page.recordsReady ? "history" : "alert");
  status.setAttribute("role", "status");
  status.textContent = uiText.text(page.recordsReady ? "git.history.empty" : "git.history.failed");
  item.append(status);
  if (!page.recordsReady) {
    const retry = document.createElement("button");
    retry.type = "button"; retry.className = "mw-btn mw-btn--secondary mw-btn--sm";
    retry.textContent = uiText.text("common.control.retry");
    page.lifetime.listen(retry, "click", async () => {
      if (!retry.isConnected || retry.disabled || page.busy) return;
      retry.disabled = true;
      try { await page.hooks.refreshPrepared("history"); }
      finally { retry.disabled = false; }
    });
    item.append(retry);
  }
  return [item];
}

export function drawHistory(page: GitPage): void {
  if (page.resultSelection.kind !== "history") return;
  page.operations.replaceChildren(...records(page));
  page.q("[data-git-operations-more]").hidden = !page.recordsReady || page.operationsCursor === null;
}

export function drawRecent(page: GitPage): void {
  const rows = records(page, true);
  page.q("[data-git-recent-title]").hidden = !rows.length;
  page.q("[data-git-recent]").replaceChildren(...rows);
}

export async function openHistory(page: GitPage, source?: HTMLElement | null): Promise<void> {
  if (source && !page.waiting) tell(page, "");
  selectResult(page, { kind: "history" }, { source });
  page.q("[data-git-title]").textContent = uiText.text("git.history.title");
  drawHistory(page);
}

async function older(page: GitPage): Promise<void> {
  const selection = page.resultSelection, epoch = page.generation, cursor = page.operationsCursor, more = page.q<HTMLButtonElement>("[data-git-operations-more]");
  if (cursor === null || more.disabled) return;
  more.disabled = true;
  try {
    const value = await readHistory(page, { page_size: 30, cursor });
    if (!currentResult(page, selection) || !active(page, epoch) || page.operationsCursor !== cursor) return;
    page.records = page.records.concat(value.items);
    page.operationsCursor = value.next_cursor;
    drawHistory(page);
  } catch (error) {
    if (currentResult(page, selection)) noteFailure(page, target => molisWorkRequest.show(target, error, uiText.text("git.error.read-failed"), { retry: () => void older(page) }));
  } finally { more.disabled = false; }
}

export function installHistory(page: GitPage): void {
  page.lifetime.listen(page.q("[data-git-history]"), "click", event => void openHistory(page, event.currentTarget as HTMLElement));
  page.lifetime.listen(page.q("[data-git-operations-more]"), "click", () => void older(page));
}
