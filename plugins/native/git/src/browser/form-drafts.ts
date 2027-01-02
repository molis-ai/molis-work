import { isAbort, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { DraftStore, keepDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { conflictValue, emptyForm, formKey, type ConflictDraft, type PreparedEdit, type WorkspaceForm } from "./types.js";
import { active, clearResultSelection, unsettledOutcome, type GitPage } from "./page.js";
import type { OperationRecord } from "./types.js";

const uiText = globalThis.t;
const textFields = { message: "commit-message", prTitle: "pr-title", prBody: "pr-body", prBase: "pr-base" } as const;
const typedTextFields = ["message", "prTitle", "prBody"] as const;
const checks = { prDraft: "pr-draft" } as const;
const field = (page: GitPage, selector: string) => page.q<HTMLInputElement>(`[data-git-${selector}]`);

/** Carry typed text fields under `fields`/`original` in team spaces so revocation recovers only typed deltas. */
function withTeamFields(page: GitPage, value: WorkspaceForm): WorkspaceForm {
  if (!page.drafts?.teamRecovery) return value;
  const fields: Record<string, string> = {};
  const original: Record<string, string> = {};
  for (const key of typedTextFields) {
    fields[key] = value[key];
    original[key] = "";
  }
  return { ...value, fields, original };
}

export function drawForm(page: GitPage, value: WorkspaceForm): void {
  for (const [key, selector] of Object.entries(textFields)) if (key !== "prBase") field(page, selector).value = value[key as keyof typeof textFields];
  for (const [key, selector] of Object.entries(checks)) field(page, selector).checked = value[key as keyof typeof checks];
  window.molisFit?.(page.message);
  page.hooks.paintFoot();
}

/** Remember every real or programmatic edit at its owner, before handing the write to the platform. */
export function rememberForm(page: GitPage, messageEdited = false): void {
  const current = page.formDraft;
  if (!current || current.workspace !== page.workspace) return;
  const value = { ...current.entry.value ?? emptyForm() };
  if (messageEdited || page.message.value !== value.message) value.messageVersion++;
  for (const [key, selector] of Object.entries(textFields)) value[key as keyof typeof textFields] = field(page, selector).value;
  for (const [key, selector] of Object.entries(checks)) value[key as keyof typeof checks] = field(page, selector).checked;
  page.drafts!.edit(current.entry.key, withTeamFields(page, value));
}

/** The folder changed, or cannot be read: nothing of it stays on the page. Its drafts stay with the platform. */
export function resetEditors(page: GitPage): void {
  page.formDraft = null; page.conflictDraft = null;
  page.lastPrepared = null; page.committed = null; page.waiting = null; page.indexAttempt = null; page.summary = null;
  page.records = []; page.recordsReady = false; page.operationsCursor = null;
  page.conflictText.value = "";
  page.scStatus.replaceChildren();
  page.heard.textContent = "";
  page.q("[data-git-failed]").hidden = page.q("[data-git-good]").hidden = true;
  page.nextStep = null; page.handedMessage = "";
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
  if (conflict !== null) await page.hooks.openConflict(conflict);
  else if (formClosed) await page.hooks.refresh();
}

export function installFormDrafts(page: GitPage): void {
  const status = page.q("[data-git-draft-status]"), note = page.q("[data-git-draft-note]"), retry = page.q<HTMLButtonElement>("[data-git-draft-retry]");
  const kept = (yes: boolean) => keepDraft([...Object.values(textFields).map(selector => field(page, selector)), page.conflictText], yes);
  kept(true);
  const tryAgain = () => { void retryDrafts(page).catch(() => {}); };
  page.drafts = new DraftStore(page.host.drafts, { changed: (state, reason) => {
    if (!page.lifetime.alive) return;
    kept(state !== "failed");
    status.dataset.state = state;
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
  if (page.drafts.teamRecovery) {
    for (const key of typedTextFields) field(page, textFields[key]).name ||= key;
    page.conflictText.name ||= "conflictText";
  }
  for (const [key, selector] of Object.entries(textFields)) page.lifetime.listen(field(page, selector), key === "prBase" ? "change" : "input", () => rememberForm(page, key === "message"));
  for (const selector of Object.values(checks)) page.lifetime.listen(field(page, selector), "change", () => rememberForm(page));
}

// --- Draft operation tracking ---

/** Store only the original edit and operation identity, before preparing. Outcomes always come from Host operations. */
export async function rememberOperation(page: GitPage, operationId: string, operation: { action: string } & Record<string, unknown>): Promise<void> {
  const form = page.formDraft;
  if (!form || form.workspace !== page.workspace) throw new Error(uiText.text("git.draft.not-ready"));
  const message = operation.action === "commit" ? { text: String(operation.message), version: form.entry.value?.messageVersion ?? 0 } : undefined;
  const conflict = operation.action === "resolve" ? page.conflictDraft : null;
  if (!message && !conflict) return;
  const saved = conflict?.entry.saved;
  const reference: PreparedEdit = {
    operation_id: operationId, action: operation.action, ...(message ? { message } : {}),
    ...conflict ? { conflict: { path: conflict.path, key: conflict.entry.key, snapshot: { base: conflictValue(conflict).base, text: String(operation.content) } } } : {},
  };
  await saved;
  const value = form.entry.value ?? emptyForm();
  await page.drafts!.write(form.entry.key, withTeamFields(page, { ...value, prepared: [...value.prepared, reference] }));
}

/** Only a known pre-review refusal (or an undispatched request) has no owner outcome to reconcile. Keep its actual edit. */
export function forgetUnsentOperation(page: GitPage, form: GitPage["formDraft"], operationId: string): void {
  if (!form?.entry.value?.prepared.some(item => item.operation_id === operationId)) return;
  page.drafts!.edit(form.entry.key, withTeamFields(page, { ...form.entry.value, prepared: form.entry.value.prepared.filter(item => item.operation_id !== operationId) }));
}

/** A late receipt may remove its own submitted text, never text edited after it. Missing/unknown records keep the association. */
export async function reconcileEdits(page: GitPage, operations: readonly OperationRecord[]): Promise<void> {
  const form = page.formDraft;
  if (!form?.entry.value) return;
  for (const reference of form.entry.value.prepared) {
    const record = operations.find(item => item.operation_id === reference.operation_id);
    if (!record || unsettledOutcome(record.outcome)) continue;
    if (record.outcome === "succeeded" && reference.conflict) {
      const saved = await page.drafts!.read<ConflictDraft>(reference.conflict.key);
      if (saved.value?.base === reference.conflict.snapshot.base && saved.value.text === reference.conflict.snapshot.text) {
        if (page.conflictDraft?.entry === saved) clearResultSelection(page);
        await page.drafts!.write(saved.key, null);
      }
    }
    const value = { ...form.entry.value, prepared: form.entry.value.prepared.filter(item => item !== reference) };
    if (record.outcome === "succeeded" && reference.message?.version === value.messageVersion && reference.message.text === value.message) {
      value.message = "";
      value.messageVersion++;
    }
    const saving = page.drafts!.write(form.entry.key, withTeamFields(page, value));
    if (page.formDraft === form && page.lifetime.alive) drawForm(page, value);
    await saving;
  }
}
