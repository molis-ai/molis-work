import { DraftStore, keepDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { emptyForm, formKey, type WorkspaceForm } from "./editing.js";
import { active, inFolder } from "./page.js";
import type { GitPage } from "./page.js";
import { refresh } from "./list.js";
import { openConflict } from "./conflicts.js";
import type { SummaryAnswer } from "./types.js";

const uiText = globalThis.t;
const textFields = { message: "commit-message", branchName: "branch-name", prTitle: "pr-title", prBody: "pr-body", prBase: "pr-base" } as const;
const checks = { checkout: "branch-checkout", prDraft: "pr-draft" } as const;

export function drawForm(page: GitPage, value: WorkspaceForm): void {
  for (const [key, selector] of Object.entries(textFields)) page.s<HTMLInputElement>(`[data-git-${selector}]`).value = value[key as keyof typeof textFields];
  for (const [key, selector] of Object.entries(checks)) page.s<HTMLInputElement>(`[data-git-${selector}]`).checked = value[key as keyof typeof checks];
  page.s("[data-git-pr-base]").dataset.chosen = String(Boolean(value.prBase));
}

/** Remember every real or programmatic edit at its owner, before handing the write to the platform; `changes` are not on the page. */
export function rememberForm(page: GitPage, changes: Partial<WorkspaceForm> = {}): void {
  const current = page.formDraft;
  if (!current || current.workspace !== page.scWorkspace) return;
  const value = { ...current.entry.value ?? emptyForm(), ...changes };
  for (const [key, selector] of Object.entries(textFields)) value[key as keyof typeof textFields] = page.s<HTMLInputElement>(`[data-git-${selector}]`).value;
  for (const [key, selector] of Object.entries(checks)) value[key as keyof typeof checks] = page.s<HTMLInputElement>(`[data-git-${selector}]`).checked;
  page.drafts!.edit(current.entry.key, value);
}

export function resetEditors(page: GitPage): void {
  page.formDraft = null; page.conflictDraft = null;
  page.lastPrepared = null; page.summary = null; page.scWorkspace = ""; page.sc.hidden = true;
  page.operations.replaceChildren();
  page.operationsCursor = null;
  page.s("[data-git-operations-more]").hidden = true;
  page.conflictEditor.hidden = true; page.conflictText.value = "";
  drawForm(page, emptyForm());
}

export async function loadForm(page: GitPage, workspace: string, epoch: number, signal?: AbortSignal): Promise<boolean> {
  if (page.formDraft?.workspace === workspace) return true;
  for (const selector of [...Object.values(textFields), ...Object.values(checks)]) page.s<HTMLInputElement>(`[data-git-${selector}]`).disabled = true;
  const entry = await page.drafts!.read<WorkspaceForm>(formKey(workspace));
  if (!active(page, epoch, signal) || page.scWorkspace !== workspace) return false;
  page.formDraft = { workspace, entry }; drawForm(page, entry.value ?? emptyForm());
  for (const selector of [...Object.values(textFields), ...Object.values(checks)]) page.s<HTMLInputElement>(`[data-git-${selector}]`).disabled = false;
  return true;
}

export function updateDraftButton(page: GitPage): void {
  const button = page.s<HTMLButtonElement>("[data-git-commit-draft]");
  const suggestion = page.formDraft?.entry.value?.suggestion;
  button.hidden = button.disabled = !suggestion && !page.draft;
  button.textContent = uiText.text(suggestion ? "git.commit.use-suggestion" : "git.commit.draft");
}

/** The borrowed client receives text explicitly; storage keys are Git's own implementation detail. */
export async function offerCommitDraft(page: GitPage, workspace: string, message: string): Promise<"applied" | "suggested"> {
  page.lifetime.assertCurrent();
  const target = await page.host.request(inFolder("/summary", workspace), "GET", undefined, page.lifetime.signal) as SummaryAnswer;
  page.lifetime.assertCurrent();
  if (target.workspace.workspace_id !== workspace || !target.summary) throw new Error(uiText.text("git.commit.workspace-unavailable"));
  let applied = false;
  const entry = await page.drafts!.update<WorkspaceForm>(formKey(workspace), saved => {
    page.lifetime.assertCurrent();
    const previous = saved ?? emptyForm();
    applied = !previous.message.trim();
    return { ...previous, ...applied ? { message, suggestion: "" } : { suggestion: message } };
  });
  if (page.formDraft?.entry === entry) { drawForm(page, entry.value!); updateDraftButton(page); }
  await entry.saved;
  return applied ? "applied" : "suggested";
}

/** After the person's retry, open again what a failed read left closed: the folder's form, or the conflict being resolved. */
async function retryDrafts(page: GitPage): Promise<void> {
  const formClosed = !page.formDraft, conflict = page.resultSelection?.kind === "conflict" && !page.conflictDraft ? page.resultSelection.path : null;
  await page.drafts!.retry();
  if (conflict !== null) await openConflict(page, conflict);
  else if (formClosed) await refresh(page);
}

export function installFormDrafts(page: GitPage): void {
  const status = page.s("[data-git-draft-status]"), note = page.s("[data-git-draft-note]"), retry = page.s<HTMLButtonElement>("[data-git-draft-retry]");
  // These fields come back from their drafts after a page reload (a language switch), so they are not text it would lose, unless a save failed.
  const kept = (yes: boolean) => keepDraft([...Object.values(textFields).map(selector => page.s(`[data-git-${selector}]`)), page.conflictText], yes);
  kept(true);
  page.drafts = new DraftStore(page.host.drafts, { changed: (state, reason) => {
    if (!page.lifetime.alive) return;
    kept(state !== "failed");
    status.dataset.state = state; status.hidden = state === "ready"; retry.hidden = state !== "failed";
    note.textContent = state === "saving" ? uiText.text("git.draft.saving") : state === "failed" ? uiText.text("git.draft.failed", { reason }) : "";
  } });
  page.lifetime.listen(retry, "click", () => { void retryDrafts(page).catch(() => {}); });
  for (const [key, selector] of Object.entries(textFields)) page.lifetime.listen(page.s(`[data-git-${selector}]`), key === "prBase" ? "change" : "input", () => rememberForm(page));
  for (const selector of Object.values(checks)) page.lifetime.listen(page.s(`[data-git-${selector}]`), "change", () => rememberForm(page));
}
