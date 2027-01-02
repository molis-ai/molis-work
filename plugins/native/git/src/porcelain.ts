/**
 * Git working-tree status, how to read it off porcelain v1 (`-z`), key-based pagination, and the UI projection.
 *
 * The platform's executor runs `git`; this module turns its output into facts and view lists. Keeping it apart from the run is what makes
 * the awkward cases — renames, every conflict combination, paths with spaces or quotes — testable without a repository.
 */
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { pageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pathLabel } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { changeGroups, changeId, changeTitle, sideOf, type GitListKind } from "./changes.js";

export type { GitListKind };

export interface GitChange {
  path: readonly string[];
  /** Where a rename or copy came from. Absent otherwise. */
  orig_path?: readonly string[];
  /** The porcelain letter pair, kept verbatim so nothing is lost in translation. */
  code: string;
}

export type GitHead =
  | { kind: "branch"; name: string; commit: string }
  | { kind: "detached"; commit: string }
  /** A branch that exists but has no commit yet. */
  | { kind: "unborn"; name: string };

export interface GitUpstream {
  name: string;
  ahead: number;
  behind: number;
  /** Git could not find the configured tracking ref locally. Zero counts do not establish parity. */
  gone?: true;
}

export interface GitStatus {
  head: GitHead;
  staged: readonly GitChange[];
  unstaged: readonly GitChange[];
  untracked: readonly GitChange[];
  conflicted: readonly GitChange[];
  upstream?: GitUpstream;
  /** True when the Host stopped reading before the status ended. */
  truncated: boolean;
}

export interface PorcelainInput {
  /** Raw stdout of `git status --porcelain=v1 -z --branch`. */
  stdout: string;
  truncated?: boolean;
}

/** A status this parse cannot read, or a path in it that is not a plain relative path: the message says which (400). */
const gitStatusErrors = defineErrorCodes("git", { status_unreadable: "invalid", path_unsafe: "invalid" });

const MAX_SEGMENTS = 64;
const MAX_SEGMENT_LENGTH = 255;

/** Both index and worktree letters that mean "unmerged" in porcelain v1. */
function isConflict(index: string, worktree: string): boolean {
  return index === "U"
    || worktree === "U"
    || (index === "A" && worktree === "A")
    || (index === "D" && worktree === "D");
}

function splitPath(raw: string): string[] {
  if (raw === "") throw gitStatusErrors.path_unsafe("Empty path in Git status", { key: "common.error.invalid" });
  const segments = raw.split("/");
  if (segments.length > MAX_SEGMENTS) throw gitStatusErrors.path_unsafe("Git status path exceeds the segment limit", { key: "git.error.path-too-deep", args: { limit: MAX_SEGMENTS } });
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      throw gitStatusErrors.path_unsafe("Invalid relative path segment in Git status", { key: "common.error.invalid" });
    }
    if (segment.length > MAX_SEGMENT_LENGTH) {
      throw gitStatusErrors.path_unsafe("Git status path segment exceeds the length limit", { key: "git.error.path-name-too-long", args: { limit: MAX_SEGMENT_LENGTH } });
    }
    for (let index = 0; index < segment.length; index += 1) {
      if (segment.charCodeAt(index) < 32) {
        throw gitStatusErrors.path_unsafe("Control character in Git status path", { key: "git.error.path-control-character" });
      }
    }
  }
  return segments;
}

/**
 * Read porcelain v1 with `-z`.
 *
 * Records are NUL-separated. A rename or copy record is **two** records: the
 * code plus the new path, then the old path on its own. Treating them as one
 * record each is the classic bug — it shifts every entry after the first rename.
 * What it cannot read raises an `ActionError` with the code `git.status_unreadable` or `git.path_unsafe`.
 */
export function parsePorcelainStatus(input: PorcelainInput): GitStatus {
  const records = input.stdout.split("\0");
  const staged: GitChange[] = [];
  const unstaged: GitChange[] = [];
  const untracked: GitChange[] = [];
  const conflicted: GitChange[] = [];
  let head: GitHead = { kind: "unborn", name: "HEAD" };
  let upstream: GitUpstream | undefined;

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!;
    if (record === "") continue;
    if (record.startsWith("##")) {
      const branch = parseBranchRecord(record);
      head = branch.head;
      upstream = branch.upstream;
      continue;
    }
    if (record.length < 4 || record[2] !== " ") {
      throw gitStatusErrors.status_unreadable("Malformed Git status record", { key: "common.error.invalid" });
    }
    const indexLetter = record[0]!;
    const worktreeLetter = record[1]!;
    const pathText = record.slice(3);
    let change: GitChange = { path: splitPath(pathText), code: `${indexLetter}${worktreeLetter}` };
    if (indexLetter === "R" || indexLetter === "C" || worktreeLetter === "R" || worktreeLetter === "C") {
      const origin = records[index + 1];
      if (origin === undefined || origin === "") {
        throw gitStatusErrors.status_unreadable("Git rename or copy record lacks its original path", { key: "common.error.invalid" });
      }
      change = { ...change, orig_path: splitPath(origin) };
      index += 1;
    }
    if (isConflict(indexLetter, worktreeLetter)) {
      conflicted.push(change);
      continue;
    }
    if (indexLetter === "?" && worktreeLetter === "?") {
      untracked.push(change);
      continue;
    }
    if (indexLetter === "!" && worktreeLetter === "!") continue;
    // A file can be in both lists at once — staged edits plus newer unstaged
    // ones — and showing it in only one would hide half of what will be committed.
    if (indexLetter !== " " && indexLetter !== "?") staged.push(change);
    if (worktreeLetter !== " " && worktreeLetter !== "?") unstaged.push(change);
  }

  return {
    head,
    staged,
    unstaged,
    untracked,
    conflicted,
    ...(upstream === undefined ? {} : { upstream }),
    truncated: input.truncated === true,
  };
}

const BRANCH_AHEAD = /\[ahead (\d+)(?:, behind (\d+))?\]/u;
const BRANCH_BEHIND = /\[behind (\d+)\]/u;

function parseBranchRecord(record: string): { head: GitHead; upstream: GitUpstream | undefined } {
  const body = record.slice(2).trim();
  // Git porcelain v1 encodes detached and unborn HEAD as these fixed records.
  if (body.startsWith("HEAD (no branch)")) {
    return { head: { kind: "detached", commit: "HEAD" }, upstream: undefined };
  }
  if (body.startsWith("No commits yet on ")) {
    return { head: { kind: "unborn", name: body.slice("No commits yet on ".length).trim() }, upstream: undefined };
  }
  const tracking = body.indexOf("...");
  if (tracking < 0) {
    return { head: { kind: "branch", name: body, commit: "" }, upstream: undefined };
  }
  const name = body.slice(0, tracking);
  const rest = body.slice(tracking + 3);
  const bracket = rest.indexOf(" [");
  const upstreamName = bracket < 0 ? rest : rest.slice(0, bracket);
  const ahead = BRANCH_AHEAD.exec(rest);
  const behindOnly = BRANCH_BEHIND.exec(rest);
  return {
    head: { kind: "branch", name, commit: "" },
    upstream: {
      name: upstreamName,
      // Porcelain v1 reports this marker instead of counts when the configured tracking ref is absent.
      ...(rest.endsWith(" [gone]") ? { gone: true as const } : {}),
      ahead: ahead === null ? 0 : Number(ahead[1]),
      behind: ahead?.[2] !== undefined
        ? Number(ahead[2])
        : behindOnly === null ? 0 : Number(behindOnly[1]),
    },
  };
}

/** Resume after an immutable row key, even if a newer row was inserted or the previous row disappeared. */
export function pageByKey<T>(rows: readonly T[], request: PageRequest, keyOf: (row: T) => string, order: "ascending" | "descending"): Page<T> {
  const { cursor } = request;
  const size = pageSize(request.page_size, 30);
  const direction = order === "ascending" ? 1 : -1;
  const entries = rows.map(row => ({ row, key: keyOf(row) }))
    .filter(({ key }) => cursor == null || (direction === 1 ? key > cursor : key < cursor))
    .sort((a, b) => a.key < b.key ? -direction : a.key > b.key ? direction : 0);
  const page = entries.slice(0, size);
  const last = page.at(-1);
  return { items: page.map(entry => entry.row), next_cursor: last && page.length < entries.length ? last.key : null };
}

/**
 * What the Git surface shows.
 *
 * The three lists are kept apart because they need different actions: staged
 * changes are what a commit will contain, unstaged ones are what it will not,
 * and conflicts cannot be committed at all until somebody resolves them.
 */
export type GitPhase = "waiting" | "loading" | "ready" | "not-a-repository" | "unavailable" | "error";

export interface GitListItem {
  kind: GitListKind;
  path: readonly string[];
  orig_path?: readonly string[];
  /** What the row reads as, rename arrow included. */
  label: string;
  code: string;
}

export interface GitProjectionInput {
  phase: GitPhase;
  status: GitStatus | null;
  /** User-safe reason, for the phases that have one. */
  message?: string;
  reason?: "directory_not_created";
  /** The row the user has selected, if any. */
  selected?: readonly string[];
}

export interface GitView {
  phase: GitPhase;
  head: string;
  /** The remote tracking branch and how far this branch is ahead of and behind it, or null when there is none. The page says it in its own language and width (user 2026-10-23 ⑧). */
  upstream: GitUpstream | null;
  staged: readonly GitListItem[];
  changes: readonly GitListItem[];
  conflicts: readonly GitListItem[];
  message: string;
  reason?: "directory_not_created";
  recovery?: string;
  truncated: boolean;
  /**
   * Whether a commit could be made right now. False while a conflict is open:
   * committing over an unresolved conflict records a merge nobody performed.
   */
  committable: boolean;
  /** The selected row, if it is still present after a refresh. */
  selected?: GitListItem;
}

export type GitStateView = Omit<GitView, GitListKind> & { counts: Record<GitListKind, number> };

/** The worktree list keeps a distinct position for both sides of a partially staged path. */
export function pageGitChanges(projection: GitView, request: PageRequest): Page<GitListItem> & { view: GitStateView } {
  const { conflicts, staged, changes, ...view } = projection;
  const page = pageByKey(changeGroups.flatMap(({ kind }) => projection[kind]), request,
    row => changeGroups.findIndex(group => group.kind === row.kind) + "/" + pathLabel(row.path), "ascending");
  return { ...page, view: { ...view, counts: { conflicts: conflicts.length, staged: staged.length, changes: changes.length } } };
}

/** Give the SDK the full page order, including untracked paths among the other working-tree changes. */
export function gitDirectorySections(view: GitView) {
  const size = view.conflicts.length + view.staged.length + view.changes.length;
  if (!size) return [];
  const { items } = pageGitChanges(view, { page_size: size });
  return changeGroups.map(({ kind, title_text }) => ({
    title_text,
    rows: items.filter(item => item.kind === kind).map(({ path }) => ({ id: changeId(path, sideOf(kind)), title: changeTitle(path) })),
  }));
}

export function projectGit(input: GitProjectionInput): GitView {
  const status = input.status;
  if (status === null || input.phase !== "ready") {
    const recovery = input.reason === "directory_not_created" ? t.text("git.projection.create-directory") : recoveryFor(input.phase);
    return {
      phase: input.phase,
      head: "",
      upstream: null,
      staged: [],
      changes: [],
      conflicts: [],
      message: input.message ?? messageFor(input.phase),
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      ...(recovery === undefined ? {} : { recovery }),
      truncated: false,
      committable: false,
    };
  }
  const staged = status.staged.map((change) => item("staged", change));
  // Untracked files sit with the unstaged ones: from the user's side both are
  // "changes I have not staged", and splitting them makes the list read like
  // two problems when it is one.
  const changes = [
    ...status.unstaged.map((change) => item("changes", change)),
    ...status.untracked.map((change) => item("changes", change)),
  ];
  const conflicts = status.conflicted.map((change) => item("conflicts", change));
  const selected = input.selected === undefined
    ? undefined
    : [...staged, ...changes, ...conflicts].find(
      (row) => pathLabel(row.path) === pathLabel(input.selected!),
    );
  return {
    phase: "ready",
    head: headLabel(status.head),
    upstream: status.upstream === undefined ? null : { ...status.upstream },
    staged,
    changes,
    conflicts,
    message: status.truncated ? t.text("git.projection.status-partial") : staged.length + changes.length + conflicts.length === 0 ? t.text("git.projection.working-tree-clean") : "",
    truncated: status.truncated,
    committable: conflicts.length === 0 && staged.length > 0,
    ...(selected === undefined ? {} : { selected }),
  };
}

function item(kind: GitListKind, change: GitChange): GitListItem {
  const label = change.orig_path === undefined
    ? pathLabel(change.path)
    : `${pathLabel(change.orig_path)} → ${pathLabel(change.path)}`;
  return {
    kind,
    path: change.path,
    ...(change.orig_path === undefined ? {} : { orig_path: change.orig_path }),
    label,
    code: change.code,
  };
}

export function headLabel(head: GitHead): string {
  if (head.kind === "branch") return head.name;
  if (head.kind === "unborn") return t.text("git.host.head-unborn", { name: head.name });
  return t.text("git.host.head-detached", { commit: head.commit.slice(0, 8) });
}

function messageFor(phase: GitPhase): string {
  if (phase === "waiting") return t.text("git.projection.waiting");
  if (phase === "loading") return t.text("git.projection.loading");
  if (phase === "not-a-repository") return t.text("git.projection.not-repository");
  if (phase === "unavailable") return t.text("git.projection.unavailable");
  return t.text("git.projection.read-failed");
}

function recoveryFor(phase: GitPhase): string | undefined {
  if (phase === "waiting") return t.text("git.projection.choose-directory");
  if (phase === "not-a-repository") return t.text("git.projection.initialize");
  if (phase === "unavailable") return t.text("git.projection.directory-moved");
  if (phase === "error") return t.text("git.projection.retry");
  return undefined;
}
