import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";

/** The page and the workbench directory list the same changes, in this order. */
export const changeGroups = [
  { kind: "conflicts", title_text: { key: "git.group.conflicts" }, state: "conflict" },
  { kind: "staged", title_text: { key: "git.group.staged" }, state: "staged" },
  { kind: "changes", title_text: { key: "git.group.unstaged" }, state: "unstaged" },
] as const;

export type GitListKind = typeof changeGroups[number]["kind"];
export const sideOf = (kind: GitListKind) => kind === "staged" ? "index" : "worktree";

/** A partially staged file has two rows. Its display label may also include a previous name. */
export const changeId = (path: readonly string[], side: "index" | "worktree") => JSON.stringify([path, side]);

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
