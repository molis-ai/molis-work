export interface ConflictDraft { readonly base: string; readonly text: string }
export interface PreparedEdit {
  readonly operation_id: string;
  readonly action: string;
  readonly fields: Readonly<Partial<Pick<WorkspaceForm, "message" | "branchName" | "prTitle" | "prBody">>>;
  readonly conflict?: { readonly path: string; readonly key: string; readonly snapshot: ConflictDraft };
}
export interface WorkspaceForm {
  message: string;
  branchName: string;
  checkout: boolean;
  prTitle: string;
  prBody: string;
  prBase: string;
  prDraft: boolean;
  suggestion: string;
  prepared: PreparedEdit[];
}
export const emptyForm = (): WorkspaceForm => ({ message: "", branchName: "", checkout: true, prTitle: "", prBody: "", prBase: "", prDraft: false, suggestion: "", prepared: [] });
/** A conflict's draft, or the file as read from disk while the person has not changed it. */
export const conflictValue = (draft: { readonly entry: { readonly value: ConflictDraft | null }; readonly disk: string }): ConflictDraft =>
  draft.entry.value ?? { base: draft.disk, text: draft.disk };
export const formKey = (workspace: string): string => `git.edit.v1:${workspace}`;
export async function conflictKey(workspace: string, path: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([workspace, path])));
  return "git.conflict.v1:" + [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
