import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { PullDetail, PullFix, PullFixes } from "./schemas.js";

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

// ---------------------------------------------------------------------------
// Pull-request fix eligibility & check helpers (shared by server and browser)
// ---------------------------------------------------------------------------

type Checks = PullDetail["check_rows"];
/** Only the last ordinal belongs to the target. A GitHub check name may itself end with any number of such lines. */
export const checkNameOf = (target: string): string => target.replace(/\n#\d+$/u, "");
/** Add an ordinal even to the first occurrence if the raw name already looks like a numbered target. */
export function checkTarget(checks: Checks, { id, name }: Checks[number]): string {
  const at = checks.filter(check => check.name === name).findIndex(check => check.id === id);
  return at > 0 || checkNameOf(name) !== name ? `${name}\n#${at + 1}` : name;
}
/** A name can hold anything, a new line too, so a target is not taken apart to find its check. */
export const checkOf = (checks: Checks, target: string): Checks[number] | undefined => checks.find(check => checkTarget(checks, check) === target);
export const fixInProgress = (fix: Pick<PullFix, "state"> | null | undefined): boolean => fix?.state === "running" || fix?.state === "waiting";
/** The one that can do it here now, else the first, which says why not. */
export const bestTaker = <T extends { readonly problem: string | null }>(takers: readonly T[], here: (taker: T) => boolean): T | undefined => takers.find(taker => taker.problem === null && here(taker)) ?? takers[0];

/**
 * Why a pull request cannot be worked on from this folder now, or `null`. The files are changed where they are: in the project's default folder, on the
 * pull request's own branch, at the commit GitHub shows. And a pull request that changes how an AI works here (`AGENTS.md` and its like) is not worked
 * on by one: its own version of those rules would be the one in the folder.
 */
export type FixBlock = "rules" | "unread" | "fork" | "taker" | "folder" | "branch" | "merging" | "behind";
export function fixBlock(pull: Pick<PullDetail, "rules" | "files" | "files_total" | "from_fork" | "here" | "head_sha">, { taker, local }: { readonly taker: PullFixes["takers"][number]; readonly local: PullFixes["local"] }): FixBlock | null {
  if (pull.rules.length) return "rules";
  // GitHub gives the first hundred: the rules may be among those that were not read.
  if (pull.files.length < pull.files_total) return "unread";
  if (pull.from_fork) return "fork";
  if (taker.problem !== null) return "taker";
  if (!taker.here) return "folder";
  if (!pull.here) return "branch";
  if (local.merging) return "merging";
  return local.head === pull.head_sha || local.upstream === pull.head_sha && !local.behind ? null : "behind";
}
