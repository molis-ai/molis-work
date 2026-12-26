import { createHash, randomUUID } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { AGENT_WORK_KIND, type PluginAgentClient, type PluginAgentRole } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { visibleCharacters, visibleText } from "@molis-ai/molis-work-plugin-sdk/visible-text";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { gitErrors, gitRefusal, gitSays, vcsUnavailable } from "./errors.js";
import { parsePorcelainStatus } from "./porcelain.js";
import { GIT_PLUGIN_ID } from "./manifest.js";
import { bestTaker, checkOf, fixBlock, type FixBlock } from "./pull-fix-block.js";
import type { PullFix, PullFixes } from "./pull-fix-schemas.js";
import type { PullCheck, PullDetail, PullMessage, PullThread } from "./pull-schemas.js";
import { unseen, type gitPulls } from "./pulls.js";
import { apartFrom, COMMITS_BACK, folder, headCommit, optionalGit, reaches, remoteBranch, runGit, statusWithoutHelpers, type GitPlatform } from "./vcs.js";

type Asked = Pick<PullFix, "kind" | "target">;
/** A file that was written, as it was left then (SHA-256). */
interface Written { readonly path: string; readonly digest: string; readonly mixed: boolean }
interface Row extends Asked {
  readonly id: string; readonly request_id: string; readonly head_sha: string; readonly executor: string;
  /** The folder when it began: its commit, the files that held changes, and which of those were the person's own. */
  readonly began: { readonly head: string | null; readonly changed: readonly string[]; readonly own: readonly string[] };
  /** What earlier tries at the same thing wrote and nobody committed yet. */
  readonly earlier: readonly Written[];
}
interface Folder { readonly branch: string | null; readonly local: PullFixes["local"]; readonly changed: readonly string[]; /** The remote is known to have every commit of it. */ readonly out: boolean }

/** A plugin that can be handed work on the project's files, by its first way of doing it that changes them; `problem`: why it takes none now. */
export interface FixTaker { readonly plugin_id: string; readonly role_id: string; readonly title: string; readonly folders: readonly string[]; readonly problem: string | null }
/** What wakes Git as a fix that began by itself stands otherwise than before. */
export const FIX_ENTRY = "fix";
/** How long who does it, and in which folders, is taken as read. */
const TAKER_MS = 30_000;
const REFUSED: Readonly<Record<FixBlock, string>> = { rules: "git.fix.block.rules", unread: "git.fix.block.unread", fork: "git.fix.block.fork", taker: "git.fix.block.taker", folder: "git.fix.block.folder", branch: "git.fix.block.branch", merging: "git.fix.block.merging", behind: "git.fix.block.behind" };

// --- What the one who fixes it is given to read. The words of others go without what a reader of the page would not see. ---

const shown = (body: string | null): string => body === null ? "" : visibleText(body).text.trim();
/** A name somebody else chose, on one line: a check, a branch, a title, a file. It is material like the rest, and never part of what is asked. */
const named = (name: string): string => cutWithEllipsis(visibleCharacters(name).replaceAll(/\s+/gu, " ").trim(), 200);
const said = ({ author, body }: Pick<PullMessage, "author" | "body">): string => `${author ?? "unknown"}: ${shown(body)}`;
function aboutCheck(check: PullCheck): string {
  // A warning beside a failure is not why it failed, as on the page.
  const failures = check.places.filter(place => place.level === "failure"), places = (failures.length ? failures : check.places).map(({ path, line, level, title, message }) => `- ${path ? `${path}${line ? `:${line}` : ""} ` : ""}[${level}] ${[title, message].filter(Boolean).map(shown).join("\n  ")}`);
  return [`Check: ${named(check.name)} (failed)`, ...check.failed_steps.map(step => `Failed step: ${named(step)}`), check.title ? `Result: ${shown(check.title)}` : "", ...(places.length ? ["Places:", ...places] : []), ...[check.summary, check.text].map(shown)].filter(Boolean).join("\n");
}
const aboutThread = ({ path, line, side, hunk, comments }: PullThread): string => [`Review thread on ${named(path)}${line ? `:${line}` : ""} (${side === "before" ? "old" : "new"} side)`, visibleCharacters(hunk), ...comments.map(said)].filter(Boolean).join("\n\n");

export function gitPullFixes(platform: GitPlatform, pulls: ReturnType<typeof gitPulls>) {
  const stores = () => createPartitionStores(platform.services.database!, db => ({
    all: (repository: string, number: number): Row[] => db.all("SELECT * FROM git_pull_fixes WHERE repository = ? AND number = ? ORDER BY started_at", [repository, number]).map(rowOf),
    find: (id: string): Row | undefined => { const row = db.get("SELECT * FROM git_pull_fixes WHERE fix_id = ?", [id]); return row ? rowOf(row) : undefined; },
    save: ({ id, request_id, kind, target, head_sha, executor, began, earlier }: Row, repository: string, number: number) => { db.run("INSERT OR REPLACE INTO git_pull_fixes (fix_id, request_id, repository, number, kind, target, head_sha, executor, began, earlier, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [id, request_id, repository, number, kind, target, head_sha, executor, JSON.stringify(began), JSON.stringify(earlier), new Date().toISOString()]); },
  }), { label: "a fix for a pull request" });
  const rowOf = (row: Record<string, unknown>): Row => ({ id: String(row.fix_id), request_id: String(row.request_id), kind: row.kind as Row["kind"], target: String(row.target), head_sha: String(row.head_sha), executor: String(row.executor), began: JSON.parse(String(row.began)) as Row["began"], earlier: JSON.parse(String(row.earlier)) as Written[] });
  const agents = (): PluginAgentClient => {
    const found = platform.services.agents;
    if (!found) throw new ActionError("actions.unavailable", "Git cannot hand work over here", { text_key: "common.error.unavailable" });
    return found;
  };
  const vcs = () => { const found = platform.vcs(); if (!found) throw vcsUnavailable(); return found; };

  /** Those that can do it now go before those that cannot. */
  const takersNow = async (): Promise<readonly FixTaker[]> => {
    const found = new Map<string, FixTaker>(), able = (role: PluginAgentRole) => role.available || role.problem !== undefined;
    for (const one of await agents().roles()) {
      if (one.role.kind !== "plugin" || !one.changes_files || !able(one) || found.has(one.role.plugin_id)) continue;
      found.set(one.role.plugin_id, { plugin_id: one.role.plugin_id, role_id: one.role.role_id, title: one.plugin ?? one.title, folders: one.folders ?? [], problem: one.problem ?? null });
    }
    return [...found.values()].sort((one, other) => Number(one.problem !== null) - Number(other.problem !== null));
  };
  /** For the page, which asks again every few seconds while something is being fixed; starting asks anew. While one has a problem it is asked again each time. */
  let known: { readonly takers: readonly FixTaker[]; readonly at: number } | null = null;
  const knownTakers = async (): Promise<readonly FixTaker[]> => {
    if (known && Date.now() - known.at < TAKER_MS) return known.takers;
    const takers = await takersNow();
    known = takers.length && takers.every(taker => taker.problem === null) ? { takers, at: Date.now() } : null;
    return takers;
  };
  const shownAs = ({ plugin_id, title, folders, problem }: FixTaker, workspaceId: string) => ({ plugin_id, title, problem, here: folders.includes(workspaceId) });
  /**
   * Where the folder stands, and the files in it that hold changes. `upstream` is the branch of the same name where the pull request is, which need not
   * be the one the local branch follows: one made from `origin/main` follows that.
   */
  const localOf = async (workspaceId: string, remote: string | null): Promise<Folder> => {
    const client = vcs(), where = folder(workspaceId);
    const status = parsePorcelainStatus({ stdout: await statusWithoutHelpers(client, workspaceId, ["--porcelain=v1", "-z", "--branch", "--untracked-files=all"]) });
    const [head, merging, upstream] = await Promise.all([headCommit(client, workspaceId), optionalGit(client, where, ["rev-parse", "-q", "--verify", "--end-of-options", "MERGE_HEAD"], 1),
      remote !== null && status.head.kind === "branch" ? remoteBranch(client, workspaceId, remote, status.head.name) : null]);
    const apart = head === null || upstream === null ? null : await apartOf(workspaceId, head, upstream), behind = apart ? apart.behind > 0 : upstream !== null && (head === null || !await holds(workspaceId, head, upstream));
    return { branch: status.head.kind === "branch" ? status.head.name : null, local: { head, upstream, behind, merging: merging !== null, remote }, out: apart?.ahead === 0,
      changed: [...new Set([...status.staged, ...status.unstaged, ...status.untracked, ...status.conflicted].map(change => change.path.join("/")))] };
  };
  /** A file as it is now, the way a written one is known; "" where it cannot be read. */
  const digestOf = async (workspaceId: string, path: string): Promise<string> => {
    const read = await platform.readContext(vcs()).files({ workspace_id: workspaceId, path: path.split("/"), kind: "text" });
    return "fingerprint" in read && read.fingerprint || "";
  };
  /**
   * The last commit since `began` that touches one of the files; `apart` where `began` is not among what the folder is on,
   * as on another branch or after a rebase: nothing there says what became of the fix. A commit never changes, so what was found once holds.
   */
  const kept = new Map<string, { readonly id: string } | "apart" | null>();
  const commitOf = async (workspaceId: string, began: string | null, head: string | null, files: readonly string[]) => {
    if (!head || head === began) return null;
    const key = JSON.stringify([began, head, files]), known = kept.get(key);
    if (known !== undefined) return known;
    let found: { readonly id: string } | "apart" | null = null;
    let id: string | null = head;
    for (let steps = 0; steps < COMMITS_BACK && id && id !== began; steps++) {
      const parent: string | undefined = (await runGit(vcs(), folder(workspaceId), ["log", "-1", "--format=%P", "--end-of-options", id])).trim().split(" ")[0];
      if (!found && parent && await runGit(vcs(), folder(workspaceId), ["diff", "--raw", "-z", "--end-of-options", parent, id, "--", ...files])) found = { id };
      id = parent || null;
    }
    if (id !== began) found = "apart";
    if (kept.size > 200) kept.clear();
    kept.set(key, found);
    return found;
  };
  /** What was found of two commits, neither of which changes: the answer holds. */
  const keeping = <T>(find: (workspaceId: string, from: string, other: string) => Promise<T>) => {
    const known = new Map<string, T>();
    return async (workspaceId: string, from: string, other: string): Promise<T> => {
      const key = `${from} ${other}`, found = known.has(key) ? known.get(key)! : await find(workspaceId, from, other);
      if (known.size > 200) known.clear();
      known.set(key, found);
      return found;
    };
  };
  const holds = keeping((workspaceId, from, earlier) => reaches(vcs(), workspaceId, from, earlier)), apartOf = keeping((workspaceId, head, other) => apartFrom(vcs(), workspaceId, head, other));
  /** How it goes, with everything written for it so far. */
  const workOf = async (row: Row) => {
    const { files = [], state, doing = null, open, theirs } = await agents().read({ request_id: row.request_id }), wrote = new Map(row.earlier.map(file => [file.path, file]));
    // While the person goes on in that conversation the files may still change: it is not over for this page either.
    const work = { state: theirs && state !== "waiting" ? "running" as const : state, doing, open };
    for (const { path, digest } of files) wrote.set(path, { path, digest, mixed: row.began.own.includes(path) || (wrote.get(path)?.mixed ?? false) });
    return { row, work, wrote: [...wrote.values()] };
  };
  type Work = Awaited<ReturnType<typeof workOf>>;
  const told = async ({ row, work, wrote }: Work, all: readonly Work[], workspaceId: string, { local, changed, out }: Folder): Promise<PullFix> => {
    const { id, kind, target, head_sha, executor, began } = row, { state, doing, open } = work, files = wrote.map(file => file.path);
    const committed = files.length ? await commitOf(workspaceId, began.head, local.head, files) : null, left: string[] = [];
    // Once a commit holds a file of it, or nobody can tell, a change in that file is somebody's later one, unless it is still as the fix left it.
    for (const { path, digest } of wrote) if (changed.includes(path) && (!committed || committed !== "apart" && !await commitOf(workspaceId, began.head, local.head, [path]) || await digestOf(workspaceId, path) === digest)) left.push(path);
    const commit = left.length || committed === "apart" ? null : committed, written = new Set(all.flatMap(one => one.wrote.map(file => file.path)));
    return { id, kind, target, head_sha, executor, state, doing, files, mixed: wrote.filter(file => file.mixed).map(file => file.path), open, left,
      beside: state === "running" || state === "waiting" || !left.length ? [] : changed.filter(path => !began.changed.includes(path) && !written.has(path)),
      commit: commit && { id: commit.id, pushed: local.upstream !== null && (out || await holds(workspaceId, local.upstream, commit.id)) } };
  };

  /** What it is about, as GitHub has it now: something settled meanwhile is not worked on. */
  const materialOf = async (workspaceId: string, pull: PullDetail, { kind, target }: Asked): Promise<{ readonly task: string; readonly title: string; readonly text: string }> => {
    const { number } = pull, gone = () => gitRefusal("What was to be fixed is not there any more", { key: "git.fix.error.gone" }, gitErrors.changed);
    const given = (title: string, task: string, about: string) => ({ title, task, text: `Pull request #${number}: ${named(pull.title)}\nBranch: ${named(pull.head)}, commit ${pull.head_sha}\n\n${about}`.trimEnd() });
    if (kind === "check") {
      const row = checkOf(pull.check_rows, target);
      if (row?.state !== "failed") throw gone();
      const check: PullCheck = row.kind === "run" ? { ...await pulls.check(row.id), name: row.name } : { id: row.id, name: row.name, state: row.state, title: row.note, summary: null, text: null, url: row.url, failed_steps: [], places: [], places_total: 0 };
      return given(gitSays("git.fix.title-check", { name: named(row.name) }), gitSays("git.fix.task-check", { number }), aboutCheck(check));
    }
    const { threads, comments } = await pulls.talk(workspaceId, number);
    if (kind === "note") {
      // Read again: it may have been changed since it was found, and then it is nobody's.
      const thread = threads.find(one => !one.resolved && one.comments.some(comment => comment.id === target)), note = [...comments, ...thread?.comments ?? []].find(comment => comment.id === target);
      if (note?.note !== "own" || unseen(note.body).length > 0) throw gone();
      return given(gitSays("git.fix.title-note", { number }), gitSays("git.fix.task-note", { number, words: note.body }), thread ? aboutThread(thread) : "");
    }
    if (kind === "thread") {
      const thread = threads.find(one => one.id === target && !one.resolved);
      if (!thread) throw gone();
      return given(gitSays("git.fix.title-thread", { file: named(thread.path.slice(thread.path.lastIndexOf("/") + 1)) }), gitSays("git.fix.task-thread", { number }), aboutThread(thread));
    }
    const comment = comments.find(one => one.id === target);
    if (!comment) throw gone();
    return given(gitSays("git.fix.title-comment", { number }), gitSays("git.fix.task-comment", { number }), said(comment));
  };

  const standingOf = async (repository: string, number: number, { kind, target }: Asked) => {
    const row = stores().read(store => store.all(repository, number)).find(one => one.kind === kind && one.target === target);
    if (!row) return null;
    const { work, wrote } = await workOf(row);
    return { state: work.state, executor: row.executor, files: wrote.map(file => file.path) };
  };
  return {
    takers: takersNow,
    /** How one goes, without the folder being asked; `null` when it was never begun. */
    standing: standingOf,
    /** Whether something is being fixed from this pull request now. */
    async busy(repository: string, number: number): Promise<boolean> {
      // One whose doer is turned off here now cannot be asked, and does nothing.
      for (const row of stores().read(store => store.all(repository, number))) if (["running", "waiting"].includes((await workOf(row).catch(() => null))?.work.state ?? "gone")) return true;
      return false;
    },
    async list(workspaceId: string, number: number): Promise<Omit<PullFixes, "notes">> {
      const found = await pulls.remote(workspaceId), rows = found ? stores().read(store => store.all(`${found.where.owner}/${found.where.repository}`.toLowerCase(), number)) : [];
      const [takers, now, works] = await Promise.all([knownTakers(), localOf(workspaceId, found?.remote ?? null), Promise.all(rows.map(workOf))]);
      return { takers: takers.map(taker => shownAs(taker, workspaceId)), local: now.local, fixes: await Promise.all(works.map(one => told(one, works, workspaceId, now))) };
    },
    /**
     * Has it done, in the person's name: `asked` is their press, or a note of theirs that they let be gone by, and the words given are Git's for it. `who`:
     * the plugin the person picked, where several can. `agreed`: who does it with nobody there, as the person read on the card; whether they can now is
     * said by the platform as it is handed over.
     */
    async start(workspaceId: string, number: number, asked: Asked, beforeWrite: () => Promise<void>, who?: string, agreed?: Pick<FixTaker, "plugin_id" | "role_id" | "title">): Promise<PullFix> {
      const { where, remote } = await pulls.repository(workspaceId), repository = `${where.owner}/${where.repository}`.toLowerCase();
      const [takers, pull] = await Promise.all([agreed ? [{ ...agreed, folders: [workspaceId], problem: null }] satisfies FixTaker[] : takersNow(), pulls.read(workspaceId, number)]);
      const taker = who === undefined ? bestTaker(takers, one => one.folders.includes(workspaceId)) : takers.find(one => one.plugin_id === who);
      if (!taker) throw gitRefusal("No plugin here works on the project's files", { key: "git.fix.error.nobody" });
      const now = await localOf(workspaceId, remote);
      const refuse = (key: string) => gitRefusal("The pull request cannot be worked on from this folder now", { key, args: { executor: taker.title, problem: taker.problem ?? "", branch: pull.head, count: pull.files_total } }, gitErrors.changed);
      const allowed = ({ branch, local }: Folder): void => { const block = branch === now.branch ? fixBlock(pull, { taker: shownAs(taker, workspaceId), local }) : "branch"; if (block) throw refuse(REFUSED[block]); };
      allowed(now);
      if (!pull.mine || pull.state !== "open") throw refuse("git.fix.error.gone");
      const id = createHash("sha256").update(JSON.stringify([repository, number, asked.kind, asked.target])).digest("hex").slice(0, 40), works = await Promise.all(stores().read(store => store.all(repository, number)).map(workOf)), last = works.find(one => one.row.id === id);
      if (last && (last.work.state === "running" || last.work.state === "waiting")) return told(last, works, workspaceId, now);
      const { task, title, text } = await materialOf(workspaceId, pull, asked);
      const written = works.flatMap(one => one.wrote).filter(file => !file.mixed), request_id = randomUUID();
      /**
       * What it begins from, as the folder is right then: the person may have worked on in it, or left the branch, while the platform asked them. What an earlier
       * fix here wrote is not their own change, for as long as it is as it was left; and one fix can go on from another.
       */
      const beginning = async (folder: Folder): Promise<Row> => {
        allowed(folder);
        const { local, changed } = folder, own: string[] = [];
        for (const path of changed) {
          const left = written.filter(file => file.path === path).map(file => file.digest);
          if (!left.length || !left.includes(await digestOf(workspaceId, path))) own.push(path);
        }
        const earlier = (last?.wrote ?? []).filter(file => changed.includes(file.path)).map(file => ({ ...file, mixed: file.mixed || own.includes(file.path) }));
        return { ...asked, id, request_id, head_sha: pull.head_sha, executor: taker.title, began: { head: local.head, changed, own }, earlier };
      };
      let row = await beginning(now);
      await beforeWrite();
      // Kept before it is handed over, so one that began is never lost sight of; one that was refused reads as gone.
      await stores().write(store => store.save(row, repository, number));
      try { await agents().start({ request_id: row.request_id, role: { kind: "plugin", plugin_id: taker.plugin_id, role_id: taker.role_id }, workspace_id: workspaceId, title, task, materials: [{ title, text }],
        // How one ends that began by itself, Git tells (`pull-notes.ts`), woken once it stands otherwise. Of one the person had done here, whoever does it does.
        ...(agreed ? { caller_tells: ["end"] } : {}) }, { beforeEffect: async () => { row = await beginning(await localOf(workspaceId, remote)); await stores().write(store => store.save(row, repository, number)); } });
        if (agreed) platform.services.due?.watch(FIX_ENTRY, { subject: { plugin_uuid: GIT_PLUGIN_ID, kind: AGENT_WORK_KIND, id: row.request_id }, quiet_ms: 200 }); }
      catch (error) {
        // Nothing is known to have begun: what the last try left is still there to be committed. When that cannot be asked, this one stays.
        if (last && (await workOf(row).catch(() => null))?.work.state === "gone") await stores().write(store => store.save(last.row, repository, number));
        throw error;
      }
      const begun = await workOf(row);
      // It is begun: a folder that cannot be read again now is told as it was a moment ago.
      return told(begun, [begun], workspaceId, await localOf(workspaceId, remote).catch(() => now));
    },
    async stop(id: string): Promise<{ stopped: true }> {
      const row = stores().read(store => store.find(id));
      // Their own press ends what they went on with there as well: this page shows it as going on (the user decided on 2026-12-24).
      if (row) await agents().stop({ request_id: row.request_id }, { theirs: true });
      return { stopped: true };
    },
  };
}
