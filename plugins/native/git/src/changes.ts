import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";

/** The place in the Manifest where the person chooses the GitHub account Git reads with. The page names it too, so it stands apart from the server's modules. */
export const GITHUB_SLOT = "github";

/** The page and the workbench directory list the same changes, in this order. */
export const changeGroups = [
  { kind: "conflicts", title_text: { key: "git.group.conflicts" }, state: "conflict" },
  { kind: "staged", title_text: { key: "git.group.staged" }, state: "staged" },
  { kind: "changes", title_text: { key: "git.group.unstaged" }, state: "unstaged" },
] as const;

export type GitListKind = typeof changeGroups[number]["kind"];
export const sideOf = (kind: GitListKind) => kind === "staged" ? "index" : "worktree";

/** What the person's own press on Git's page approves by itself, besides staging: it only changes this folder's history on this computer and can be taken back. */
export const LOCAL_PRESS: ReadonlySet<string> = new Set(["commit", "commit-undo"]);

/** A partially staged file has two rows. Its display label may also include a previous name. */
export const changeId = (path: readonly string[], side: "index" | "worktree") => JSON.stringify([path, side]);

/** A pull request among the rows of the workbench directory. */
export const pullId = (number: number) => `pull:${number}`;
export const readPullId = (id: string): number | undefined => { const number = /^pull:([1-9]\d*)$/u.exec(id)?.[1]; return number === undefined ? undefined : Number(number); };

/** A branch of one of the project's folders and the remote it goes to: what a notification about a push opens. */
export const branchId = (workspaceId: string, remote: string, branch: string) => `branch:${JSON.stringify([workspaceId, remote, branch])}`;
export function readBranchId(id: string): { workspace_id: string; branch: string } | undefined {
  if (!id.startsWith("branch:")) return undefined;
  try {
    const value: unknown = JSON.parse(id.slice("branch:".length));
    if (Array.isArray(value) && value.length === 3 && value.every(part => typeof part === "string" && part)) return { workspace_id: value[0], branch: value[2] };
  } catch { /* Not one of Git's own. */ }
  return undefined;
}

/** Where Git opens for what another page handed over to be committed: one of the project's folders. */
export const handoverId = (workspaceId: string) => `commit:${JSON.stringify([workspaceId])}`;
export function readHandoverId(id: string): string | undefined {
  if (!id.startsWith("commit:")) return undefined;
  try {
    const value: unknown = JSON.parse(id.slice("commit:".length));
    if (Array.isArray(value) && value.length === 1 && typeof value[0] === "string" && value[0]) return value[0];
  } catch { /* Not one of Git's own. */ }
  return undefined;
}

/**
 * A file or pull request of another folder than the project's default one says which: the workbench may open it again in a page that knows
 * nothing of where it was opened.
 */
export const folderId = (id: string, folder: string | undefined): string => folder === undefined ? id : `folder:${JSON.stringify([folder, id])}`;
export function readFolderId(given: string): { readonly id: string; readonly folder?: string } {
  if (given.startsWith("folder:")) try {
    const value: unknown = JSON.parse(given.slice("folder:".length));
    if (Array.isArray(value) && value.length === 2 && value.every(part => typeof part === "string" && part)) return { folder: value[0], id: value[1] };
  } catch { /* Not one of Git's own. */ }
  return { id: given };
}

/** What a file is called outside its own page (the directory, a tab). Its own name first: cut off there, a path would lose the part that tells two files apart. */
export const changeTitle = (path: readonly string[]): string => [path.at(-1), path.slice(0, -1).join("/")].filter(Boolean).join(" · ");

export function readChangeId(id: string): { id: string; path: string[]; side: "index" | "worktree" } | undefined {
  try {
    const value: unknown = JSON.parse(id);
    if (Array.isArray(value) && value.length === 2 && (value[1] === "index" || value[1] === "worktree")) {
      return { id, path: parseFilePath(value[0]), side: value[1] };
    }
  } catch { /* A selection from the host need not name a Git change. */ }
}
