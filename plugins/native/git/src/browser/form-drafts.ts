import { isAbort, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { DraftStore, keepDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { emptyForm, formKey, type WorkspaceForm } from "./editing.js";
import { active } from "./page.js";
import type { GitPage } from "./page.js";
import { refresh } from "./list.js";
import { openConflict } from "./conflicts.js";
import { paintFoot } from "./source.js";

const uiText = globalThis.t;
const textFields = { message: "commit-message", prTitle: "pr-title", prBody: "pr-body", prBase: "pr-base" } as const;
const checks = { prDraft: "pr-draft" } as const;
const field = (page: GitPage, selector: string) => page.q<HTMLInputElement>(`[data-git-${selector}]`);

export function drawForm(page: GitPage, value: WorkspaceForm): void {
  for (const [key, selector] of Object.entries(textFields)) if (key !== "prBase") field(page, selector).value = value[key as keyof typeof textFields];
  for (const [key, selector] of Object.entries(checks)) field(page, selector).checked = value[key as keyof typeof checks];
  window.molisFit?.(page.message);
  paintFoot(page);
}

/** Remember every real or programmatic edit at its owner, before handing the write to the platform. */
export function rememberForm(page: GitPage): void {
  const current = page.formDraft;
  if (!current || current.workspace !== page.workspace) return;
  const value = { ...current.entry.value ?? emptyForm() };
  for (const [key, selector] of Object.entries(textFields)) value[key as keyof typeof textFields] = field(page, selector).value;
  for (const [key, selector] of Object.entries(checks)) value[key as keyof typeof checks] = field(page, selector).checked;
  page.drafts!.edit(current.entry.key, value);
}

/** The folder changed, or cannot be read: nothing of it stays on the page. Its drafts stay with the platform. */
export function resetEditors(page: GitPage): void {
  page.formDraft = null; page.conflictDraft = null;
  page.lastPrepared = null; page.waiting = null; page.indexAttempt = null; page.summary = null;
  page.records = []; page.operationsCursor = null;
  page.conflictText.value = "";
  page.scStatus.replaceChildren();
  page.heard.textContent = "";
  page.q("[data-git-failed]").hidden = page.q("[data-git-good]").hidden = true;
  page.nextStep = null;
  page.q("[data-git-branches]").hidden = page.q("[data-git-files]").hidden = true;
  drawForm(page, emptyForm());
}

export async function loadForm(page: GitPage, workspace: string, epoch: number): Promise<boolean> {
  if (page.formDraft?.workspace === workspace) return true;
  const all = [...Object.values(textFields), ...Object.values(checks)];
  for (const selector of all) field(page, selector).disabled = true;
  const entry = await page.drafts!.read<WorkspaceForm>(formKey(workspace));
  if (!active(page, epoch) || page.workspace !== workspace) return false;
  page.formDraft = { workspace, entry }; drawForm(page, entry.value ?? emptyForm());
  for (const selector of all) field(page, selector).disabled = false;
  return true;
}

/** After the person's retry, open again what a failed read left closed: the folder's form, or the conflict being resolved. */
async function retryDrafts(page: GitPage): Promise<void> {
  const formClosed = !page.formDraft, conflict = page.resultSelection.kind === "conflict" && !page.conflictDraft ? page.resultSelection.path : null;
  await page.drafts!.retry();
  if (conflict !== null) await openConflict(page, conflict);
  else if (formClosed) await refresh(page);
}

export function installFormDrafts(page: GitPage): void {
  const status = page.q("[data-git-draft-status]"), note = page.q("[data-git-draft-note]"), retry = page.q<HTMLButtonElement>("[data-git-draft-retry]");
  // These fields come back from their drafts after a page reload (a language switch), so they are not text it would lose, unless a save failed.
  const kept = (yes: boolean) => keepDraft([...Object.values(textFields).map(selector => field(page, selector)), page.conflictText], yes);
  kept(true);
  const tryAgain = () => { void retryDrafts(page).catch(() => {}); };
  page.drafts = new DraftStore(page.host.drafts, { changed: (state, reason) => {
    if (!page.lifetime.alive) return;
    kept(state !== "failed");
    status.dataset.state = state;
    // Saving is the ordinary case and says nothing; only a save that failed asks for something.
    status.hidden = state !== "failed" || isAbort(reason);
    retry.hidden = state !== "failed" || stepOf(reason) !== null;
    if (state === "failed" && !status.hidden) {
      note.textContent = uiText.text("git.draft.failed") + " ";
      const detail = document.createElement("span");
      note.append(detail);
      molisWorkRequest.show(detail, reason, undefined, { retry: tryAgain, retry_save: tryAgain });
    } else note.textContent = "";
  } });
  page.lifetime.listen(retry, "click", tryAgain);
  for (const [key, selector] of Object.entries(textFields)) page.lifetime.listen(field(page, selector), key === "prBase" ? "change" : "input", () => rememberForm(page));
  for (const selector of Object.values(checks)) page.lifetime.listen(field(page, selector), "change", () => rememberForm(page));
}
