import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabaseTransaction } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginVcsClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { createPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { visibleText } from "@molis-ai/molis-work-plugin-sdk/visible-text";
import type { DirectoryListSection } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { GITHUB_SLOT, pullId } from "./changes.js";
import { GIT_PLUGIN_ID } from "./manifest.js";
import { gitErrors, gitRefusal } from "./errors.js";
import { noteOf, type PullCheck, type PullDetail, type PullFile, type PullHere, type PullMessage, type PullsAnswer, type PullStanding, type PullSummary, type PullTalk } from "./schemas.js";
import { currentBranch, folder, notRepository, optionalGit, remoteBranch, runGit, type GitPlatform } from "./vcs.js";

/** The plain comments the person is done with. GitHub has no such state for them, so it is kept here and nobody else sees it. */
function handledComments(platform: GitPlatform) {
  const stores = () => createPartitionStores(platform.services.database!, (db: PluginDatabaseTransaction) => db, { label: "a handled comment" });
  return {
    of: (ids: readonly string[]): ReadonlySet<string> => stores().read(db => new Set(ids.filter(id => db.get("SELECT 1 FROM git_pull_handled WHERE comment_id = ?", [id])))),
    mark: (id: string, handled: boolean): Promise<void> => stores().write(db => { db.run(handled ? "INSERT OR IGNORE INTO git_pull_handled (comment_id) VALUES (?)" : "DELETE FROM git_pull_handled WHERE comment_id = ?", [id]); }),
  };
}

/** `alias`: the host is a name from the person's own SSH settings, which say where it leads and are not read here. */
export type RemotePlace = { readonly kind: "github"; readonly owner: string; readonly name: string } | { readonly kind: "elsewhere"; readonly host: string; readonly alias: boolean } | { readonly kind: "local" };
/** Whose repository a remote's address names. `ssh.github.com` is GitHub's own address for SSH through port 443. */
export function remotePlace(address: string): RemotePlace {
  const url = /^(?:https?|ssh|git):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/iu.exec(address) ?? /^(?:[^@/\s]+@)?([^/:\s]+):(?!\/\/)(?!\\)(.+)$/u.exec(address);
  // One letter before a colon is a Windows drive, not a host.
  if (!url || url[1]!.length < 2) return { kind: "local" };
  const host = url[1]!.toLowerCase(), named = /^\/*([^/]+)\/([^/]+?)(?:\.git)?\/*$/u.exec(url[2]!);
  if (host !== "github.com" && host !== "www.github.com" && host !== "ssh.github.com" || !named) return { kind: "elsewhere", host, alias: !/^(?:https?|git):/iu.test(address) && !host.includes(".") && host !== "localhost" };
  return { kind: "github", owner: named[1]!, name: named[2]! };
}

interface FolderPlace { readonly place: RemotePlace | null; readonly branch: string | null; /** What Git calls that remote here. */ readonly name: string | null }
/** The repository a folder's pull requests are in: `upstream` when it has one (a fork's own remote is `origin`), else the remote its branch follows, else `origin`, else the first. */
async function folderPlace(vcs: PluginVcsClient, workspaceId: string): Promise<FolderPlace> {
  const [listed, head] = await Promise.all([runGit(vcs, folder(workspaceId), ["remote"]), currentBranch(vcs, workspaceId)]);
  const names = listed.split("\n").filter(Boolean), branch = head.startsWith("refs/heads/") ? head.slice("refs/heads/".length) : null;
  const follows = branch === null ? "" : (await optionalGit(vcs, folder(workspaceId), ["config", "--get-all", `branch.${branch}.remote`], 1))?.trim() ?? "";
  const name = ["upstream", follows, "origin"].find(wanted => names.includes(wanted)) ?? names[0];
  if (name === undefined) return { place: null, branch, name: null };
  const address = (await runGit(vcs, folder(workspaceId), ["remote", "get-url", "--", name])).split("\n")[0]!;
  return { place: remotePlace(address), branch, name };
}

/** GitHub's own word on whether it would merge now. `unstable`: only checks that are not required did not pass; `has_hooks`: it can merge, and the server runs hooks. */
const MERGES = new Set(["clean", "unstable", "has_hooks"]);

/** What stands between a pull request and its merge, by what comes first for the person. */
export function standingOf(pull: FromGitHub<PullSummary>): PullStanding {
  if (pull.state === "merged" || pull.state === "closed") return { turn: "done", state: pull.state };
  if (!pull.mine) return pull.review_requested ? { turn: "you", state: "review" } : { turn: "wait", state: pull.draft ? "draft" : pull.checks?.running ? "running" : "waiting" };
  if (pull.checks?.failed) return { turn: "you", state: "failed" };
  if (pull.open_threads) return { turn: "you", state: "threads" };
  if (pull.review === "changes_requested") return { turn: "you", state: "changes" };
  if (pull.mergeable === "conflicting") return { turn: "you", state: "conflict" };
  if (pull.draft) return { turn: "wait", state: "draft" };
  if (pull.checks?.running) return { turn: "wait", state: "running" };
  if (pull.merge_state === "behind") return { turn: "you", state: "behind" };
  return MERGES.has(pull.merge_state) ? { turn: "you", state: "ready" } : { turn: "wait", state: "waiting" };
}

/** Where a project says how an AI works in it. A pull request that changes one is only read, never followed. */
const RULE_FILE = /(?:^|\/)(?:AGENTS\.md|CLAUDE\.md|\.mcp\.json)$|(?:^|\/)\.(?:molis|prologue)\//iu;
const MEMBERS = new Set(["owner", "member", "collaborator"]);

type FromGitHub<T> = Omit<T, "standing" | "here" | "can_merge" | "hidden" | "rules" | "read_at">;
type SaidOnGitHub = Omit<PullMessage, "hidden" | "outside" | "note"> & { readonly association: string; /** Folded away on its page. */ readonly hidden: boolean; /** In a review its author has not sent yet; nobody else sees it. */ readonly draft: boolean };
/** What the person is told is there and not shown. The odd invisible character that came with a paste is not worth telling. */
export const unseen = (body: string) => visibleText(body).hidden.filter(part => !part.stray);
const rowOf = <T extends SaidOnGitHub>({ association, hidden: folded, draft, ...row }: T): Omit<T, "association" | "hidden" | "draft"> & Pick<PullMessage, "hidden" | "outside" | "note"> => {
  const hidden = unseen(row.body);
  return { ...row, hidden, outside: !row.mine && !row.bot && !MEMBERS.has(association), note: noteOf({ ...row, folded, draft, unseen: hidden.length > 0 }) };
};

/** One after another, with the plugin's other calls let in between: a discussion holds hundreds of texts, and strangers write them. */
async function messaged<T extends SaidOnGitHub>(rows: readonly T[]): Promise<ReturnType<typeof rowOf<T>>[]> {
  const read: ReturnType<typeof rowOf<T>>[] = [];
  for (const row of rows) { read.push(rowOf(row)); await new Promise(resolve => setImmediate(resolve)); }
  return read;
}

/** How many pages of a discussion are read at once: 300 threads and 500 comments, from the oldest. Past that the page says the rest is on GitHub. */
const TALK_PAGES = 10;

/** A repository on GitHub, as its actions name it. */
export type Where = { readonly owner: string; readonly repository: string };
const codeOf = (error: unknown): string => error instanceof ActionError ? error.code : "";

export function gitPulls(platform: GitPlatform) {
  const handled = handledComments(platform);
  const account = () => platform.services.connections?.describe(GITHUB_SLOT);
  /** As this installation, with the account the person chose for Git's own place, and nothing without one. The credential stays with the platform. */
  const github = async <T>(action: string, input: object): Promise<T> => {
    if (!(await account())?.bound) throw gitRefusal("No GitHub account is chosen for Git", { key: "git.pulls.connect" }, gitErrors.account_required);
    const actions = platform.services.actions?.dependencies;
    if (!actions) throw new ActionError("actions.unavailable", "Git cannot call other plugins", { text_key: "common.error.unavailable" });
    return actions.invoke<T>({ capability_id: action }, input);
  };
  const reader = { capability_id: "github.pull.list" } as const;
  const place = async (workspaceId: string): Promise<FolderPlace> => {
    const vcs = platform.vcs(), none = { place: null, branch: null, name: null };
    // A folder that is not made yet, or holds no repository, has no pull requests.
    if ((await platform.folderOf(workspaceId))?.state !== "ok" || !vcs || !await vcs.available("git")) return none;
    try { return await folderPlace(vcs, workspaceId); }
    catch (error) { if (notRepository(error)) return none; throw error; }
  };
  const remote = async (workspaceId: string) => {
    const { place: found, branch, name } = await place(workspaceId);
    return found?.kind === "github" ? { where: { owner: found.owner, repository: found.name } satisfies Where, branch, remote: name } : null;
  };
  const repository = async (workspaceId: string) => {
    const found = await remote(workspaceId);
    if (!found) throw gitRefusal("The folder's remote is not a GitHub repository", { key: "git.error.pulls.not-github" });
    return found;
  };
  const stood = <T extends FromGitHub<PullSummary>>(pull: T, branch: string | null) => ({ ...pull, here: !pull.from_fork && branch !== null && pull.head === branch, can_merge: MERGES.has(pull.merge_state), standing: standingOf(pull) });

  const listAt = async ({ owner, repository: name }: Where, branch: string | null): Promise<PullsAnswer> => {
    const named = { owner, name };
    try {
      const answer = await github<{ viewer: string; open: FromGitHub<PullSummary>[]; open_total: number; merged: FromGitHub<PullSummary>[] }>(reader.capability_id, { owner, repository: name });
      return { state: "ready", repository: named, viewer: answer.viewer, open: answer.open.map(pull => stood(pull, branch)), open_total: answer.open_total, merged: answer.merged.map(pull => stood(pull, branch)), read_at: new Date().toISOString() };
    } catch (error) {
      const code = codeOf(error);
      if (code === "git.account_required" || code === "service.account_required" || code === "service.account_unavailable" || code === "service.method_unsupported") return { state: "connect", repository: named };
      const reconnect = code === "service.reauth_required" || code === "service.scope_required", denied = code === "service.not_found" || code === "service.forbidden";
      if (!reconnect && !denied) throw error;
      return { state: reconnect ? "reconnect" : "denied", repository: named, account: (await account())?.display_name ?? null };
    }
  };

  interface Known { readonly read_at: string; /** What its branch on the remote was then, as this folder knows it; left out for one whose branch the folder was not on. */ readonly pushed?: string | null }
  /** What each folder's repository had, as Git's page last read it; `known`: of each pull request, for the one read again since has its own. */
  const last = new Map<string, Extract<PullsAnswer, { state: "ready" }> & { readonly known: ReadonlyMap<number, Known> }>();
  /** Only what the folder has noted already: to look for a commit it does not hold could fetch it. */
  const pushedTo = async (workspaceId: string, { branch, name }: Pick<FolderPlace, "branch" | "name">): Promise<string | null> => {
    const vcs = platform.vcs();
    return vcs && branch && name ? remoteBranch(vcs, workspaceId, name, branch) : null;
  };
  const list = async (workspaceId: string): Promise<PullsAnswer> => {
    const at = await place(workspaceId), { place: found, branch } = at, pushed = found?.kind === "github" ? await pushedTo(workspaceId, at) : null;
    const answer: PullsAnswer = !found || found.kind === "local" ? { state: "none" } : found.kind === "elsewhere" ? { state: "elsewhere", host: found.host, alias: found.alias } : await listAt({ owner: found.owner, repository: found.name }, branch);
    if (answer.state === "ready") last.set(workspaceId, { ...answer, known: new Map(answer.open.map(pull => [pull.number, { read_at: answer.read_at, ...(pull.head === branch ? { pushed } : {}) }])) }); else last.delete(workspaceId);
    return answer;
  };
  const readAt = async (where: Where, number: number, branch: string | null = null): Promise<PullDetail> => {
    const pull = await github<FromGitHub<PullDetail>>("github.pull.read", { ...where, number });
    return { ...stood(pull, branch), hidden: unseen(pull.body), rules: pull.files.map(file => file.path).filter(path => RULE_FILE.test(path)), read_at: new Date().toISOString() };
  };
  const talkAt = async (where: Where, number: number): Promise<PullTalk> => {
    type Page = { head_sha: string; read_at: string | null; threads: (Omit<PullTalk["threads"][number], "comments"> & { comments: SaidOnGitHub[] })[]; comments: SaidOnGitHub[]; reviews: (SaidOnGitHub & { verdict: string })[]; reviews_total: number; next_cursor: string | null };
    const pages: Page[] = [];
    let cursor: string | null = null;
    do {
      const page: Page = await github<Page>("github.pull.discussion", { ...where, number, ...(cursor === null ? {} : { cursor }) });
      pages.push(page);
      cursor = page.next_cursor;
    } while (cursor !== null && pages.length < TALK_PAGES);
    const threads: PullTalk["threads"] = [];
    for (const { comments, ...thread } of pages.flatMap(page => page.threads)) threads.push({ ...thread, comments: await messaged(comments) });
    const comments = await messaged(pages.flatMap(page => page.comments)), done = handled.of(comments.map(comment => comment.id));
    return { head_sha: pages[0]!.head_sha, read_at: pages.at(-1)!.read_at, more: cursor !== null || pages[0]!.reviews_total > pages[0]!.reviews.length, cut: cursor !== null || threads.some(thread => !thread.resolved && thread.comments_total > thread.comments.length),
      threads, comments: comments.map(comment => ({ ...comment, handled: done.has(comment.id) })), reviews: await messaged(pages.flatMap(page => page.reviews)) };
  };

  return {
    /** The plugin that reads GitHub for Git here, to be named while it sleeps: `null` when there is none. */
    reader: async (): Promise<string | null> => (await platform.services.actions?.dependencies?.discoverOne(reader))?.provider.plugin_id ?? null,
    /** With the project closed only Git is woken; the one named is started, so that what it does can be found. */
    async awake(pluginId: string): Promise<void> {
      const actions = platform.services.actions?.dependencies;
      if (actions && !await actions.discoverOne(reader)) await actions.discover({ plugin_id: pluginId });
    },
    remote,
    repository,
    list,
    /** The same by the repository's own name, for what was sent there: the folder may lead elsewhere since. */
    at: { list: (where: Where) => listAt(where, null), read: (where: Where, number: number) => readAt(where, number), talk: talkAt },
    /**
     * What the directory shows of them. It is drawn with the folder's own files, which do not wait for GitHub: Git's page reads GitHub, and
     * the directory says what it read last.
     */
    directory(workspaceId: string): DirectoryListSection[] {
      const rows = (last.get(workspaceId)?.open ?? []).filter(pull => pull.standing.turn === "you").map(pull => ({ id: pullId(pull.number), title: pull.title }));
      return rows.length ? [{ title_text: { key: "git.pulls.your-turn" }, rows }] : [];
    },
    /** The one the folder's branch belongs to, from what was read last. */
    async here(workspaceId: string): Promise<PullHere | null> {
      const read = last.get(workspaceId);
      if (!read) return null;
      const at = await place(workspaceId), { place: found, branch } = at, pull = read.open.find(one => !one.from_fork && one.head === branch), known = pull && read.known.get(pull.number);
      if (!pull || !known || found?.kind !== "github" || found.owner !== read.repository.owner || found.name !== read.repository.name) return null;
      const pushed = await pushedTo(workspaceId, at);
      return { surface: GIT_PLUGIN_ID, item_id: pullId(pull.number), number: pull.number, title: pull.title, branch: pull.head, state: pull.standing.state, checks: pull.checks, checks_unreadable: pull.checks_unreadable,
        open_threads: pull.open_threads, moved: pushed !== known.pushed && pushed !== pull.head_sha, read_at: known.read_at };
    },
    async read(workspaceId: string, number: number): Promise<PullDetail> {
      const { branch, where, remote: name } = await repository(workspaceId), listed = last.get(workspaceId)?.open.find(one => one.number === number);
      const pushed = listed ? await pushedTo(workspaceId, { branch: listed.head, name }) : null, pull = await readAt(where, number, branch), read = last.get(workspaceId);
      // The open one is read more often than the list: what is told of it elsewhere is as new.
      if (read && read.repository.owner === where.owner && read.repository.name === where.repository)
        last.set(workspaceId, { ...read, open: read.open.flatMap(one => one.number !== number ? [one] : pull.state === "open" ? [pull] : []), known: new Map([...read.known, [number, { read_at: pull.read_at, pushed }]]) });
      return pull;
    },
    async talk(workspaceId: string, number: number): Promise<PullTalk> { const { where } = await repository(workspaceId); return talkAt(where, number); },
    handle: handled.mark,
    async file(workspaceId: string, number: number, path: string, position: number): Promise<PullFile> {
      const { where } = await repository(workspaceId);
      try { return await github<PullFile>("github.pull.file", { ...where, number, path, position }); }
      catch (error) {
        // The list was read before the pull request moved: another file stands at this place now.
        if (codeOf(error) === "service.not_found") throw gitRefusal("The pull request's files changed after they were listed", { key: "git.error.pulls.moved" }, gitErrors.changed);
        throw error;
      }
    },
    /** Whether the connected account lists this key for signing. Not being able to ask is not the same as no. */
    async knowsKey(public_key: string): Promise<{ known: boolean | null }> {
      try { return { known: (await github<{ keys: string[] }>("github.signing-key.list", {})).keys.includes(public_key) }; }
      catch (error) { const code = codeOf(error); if (code === "git.account_required" || code.startsWith("service.")) return { known: null }; throw error; }
    },
    check: (id: string): Promise<PullCheck> => github<PullCheck>("github.check.read", { id }),
  };
}
