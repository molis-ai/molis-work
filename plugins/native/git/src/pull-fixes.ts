import { createHash, randomUUID } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { executorHandedActions, type ExecutorHandedWork, type ExecutorTaker } from "@molis-ai/molis-work-contracts/services/executor-handed";
import { createPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { visibleText } from "@molis-ai/molis-work-plugin-sdk/visible-text";
import { gitErrors, gitRefusal, gitSays, vcsUnavailable } from "./errors.js";
import { parsePorcelainStatus } from "./porcelain.js";
import { fixBlock, type FixBlock } from "./pull-fix-block.js";
import type { PullFix, PullFixes } from "./pull-fix-schemas.js";
import type { PullCheck, PullDetail, PullMessage, PullThread } from "./pull-schemas.js";
import type { gitPulls } from "./pulls.js";
import { folder, headCommit, optionalGit, statusWithoutHelpers, type GitPlatform } from "./vcs.js";

type Asked = Pick<PullFix, "kind" | "target">;
interface Row extends Asked { readonly id: string; readonly request_id: string; readonly head_sha: string; readonly executor: string; /** Files that held changes when it began. */ readonly before: readonly string[] }

interface Folder { readonly local: PullFixes["local"]; readonly changed: readonly string[]; readonly pushed: boolean }

/** How long who does it, and in which folder, is taken as read. */
const TAKER_MS = 30_000;
const REFUSED: Readonly<Record<FixBlock, string>> = { rules: "git.fix.block.rules", fork: "git.fix.block.fork", taker: "git.fix.block.taker", folder: "git.fix.block.folder", branch: "git.fix.block.branch", merging: "git.fix.block.merging", behind: "git.fix.block.behind" };

// --- What the one who fixes it is given to read. The words of others go without what a reader of the page would not see. ---

const shown = (body: string | null): string => body === null ? "" : visibleText(body).text.trim();
const said = ({ author, body }: Pick<PullMessage, "author" | "body">): string => `${author ?? "unknown"}: ${shown(body)}`;
function aboutCheck(check: PullCheck): string {
  // A warning beside a failure is not why it failed, as on the page.
  const failures = check.places.filter(place => place.level === "failure"), places = (failures.length ? failures : check.places).map(({ path, line, level, title, message }) => `- ${path ? `${path}${line ? `:${line}` : ""} ` : ""}[${level}] ${[title, message].filter(Boolean).map(shown).join("\n  ")}`);
  return [`Check: ${check.name} (failed)`, ...check.failed_steps.map(step => `Failed step: ${step}`), check.title ? `Result: ${shown(check.title)}` : "", ...(places.length ? ["Places:", ...places] : []), ...[check.summary, check.text].map(shown)].filter(Boolean).join("\n");
}
const aboutThread = ({ path, line, side, hunk, comments }: PullThread): string => [`Review thread on ${path}${line ? `:${line}` : ""} (${side === "before" ? "old" : "new"} side)`, hunk, ...comments.map(said)].filter(Boolean).join("\n\n");

export function gitPullFixes(platform: GitPlatform, pulls: ReturnType<typeof gitPulls>) {
  const stores = () => createPartitionStores(platform.services.database!, db => ({
    all: (repository: string, number: number): Row[] => db.all("SELECT * FROM git_pull_fixes WHERE repository = ? AND number = ? ORDER BY started_at", [repository, number]).map(rowOf),
    find: (id: string): Row | undefined => { const row = db.get("SELECT * FROM git_pull_fixes WHERE fix_id = ?", [id]); return row ? rowOf(row) : undefined; },
    save: ({ id, request_id, kind, target, head_sha, executor, before }: Row, repository: string, number: number) => { db.run("INSERT OR REPLACE INTO git_pull_fixes (fix_id, request_id, repository, number, kind, target, head_sha, executor, before, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [id, request_id, repository, number, kind, target, head_sha, executor, JSON.stringify(before), new Date().toISOString()]); },
  }), { label: "a fix for a pull request" });
  const rowOf = (row: Record<string, unknown>): Row => ({ id: String(row.fix_id), request_id: String(row.request_id), kind: row.kind as Row["kind"], target: String(row.target), head_sha: String(row.head_sha), executor: String(row.executor), before: JSON.parse(String(row.before)) as string[] });
  const directory = () => {
    const found = platform.services.actions?.directory;
    if (!found) throw new ActionError("actions.unavailable", "Git cannot reach the action directory", { text_key: "common.error.unavailable" });
    return found;
  };
  const vcs = () => { const found = platform.vcs(); if (!found) throw vcsUnavailable(); return found; };

  /** One that can do it now goes before one that cannot. */
  const takerOf = async (): Promise<ExecutorTaker | null> => {
    const { takers } = await directory().invoke<{ takers: ExecutorTaker[] }>(executorHandedActions.takers, {});
    return takers.find(one => one.problem === null) ?? takers[0] ?? null;
  };
  /** For the page, which asks again every few seconds while something is being fixed; starting asks anew. One that has a problem is asked again each time. */
  let known: { readonly taker: ExecutorTaker; readonly at: number } | null = null;
  const knownTaker = async (): Promise<ExecutorTaker | null> => {
    if (known && Date.now() - known.at < TAKER_MS) return known.taker;
    const taker = await takerOf();
    known = taker?.problem === null ? { taker, at: Date.now() } : null;
    return taker;
  };
  /** Where the folder stands, the files in it that hold changes, and whether everything committed here is on the remote. */
  const localOf = async (workspaceId: string, remote: string | null): Promise<Folder> => {
    const client = vcs(), where = folder(workspaceId);
    const status = parsePorcelainStatus({ stdout: await statusWithoutHelpers(client, workspaceId, ["--porcelain=v1", "-z", "--branch", "--untracked-files=all"]) });
    const [head, merging, upstream] = await Promise.all([headCommit(client, workspaceId), optionalGit(client, where, ["rev-parse", "-q", "--verify", "--end-of-options", "MERGE_HEAD"], 1),
      status.upstream ? optionalGit(client, where, ["rev-parse", "-q", "--verify", "--end-of-options", `refs/remotes/${status.upstream.name}`], 1) : null]);
    return { local: { head, upstream: upstream?.trim() ?? null, behind: status.upstream?.behind ?? 0, merging: merging !== null, remote }, pushed: status.upstream?.ahead === 0,
      changed: [...new Set([...status.staged, ...status.unstaged, ...status.untracked, ...status.conflicted].map(change => change.path.join("/")))] };
  };
  /** Whether a commit since the one it began at holds what it wrote. */
  const committed = async (workspaceId: string, { head_sha }: Row, files: readonly string[]): Promise<boolean> => (await optionalGit(vcs(), folder(workspaceId), ["diff", "--raw", "-z", "--end-of-options", head_sha, "HEAD", "--", ...files], 128)) !== "";
  const seen = async (row: Row, workspaceId: string, { local, changed, pushed }: Folder): Promise<PullFix> => {
    const { id, kind, target, head_sha, executor, before } = row, { state, doing, files, session } = await directory().invoke<ExecutorHandedWork>(executorHandedActions.read, { request_id: row.request_id });
    const wrote = files.map(file => file.path), left = wrote.filter(path => changed.includes(path));
    return { id, kind, target, head_sha, executor, state, doing, files: wrote, mixed: wrote.filter(path => before.includes(path)), session, left,
      commit: wrote.length && !left.length && local.head && await committed(workspaceId, row, wrote) ? { id: local.head, pushed } : null };
  };

  /** What it is about, as GitHub has it now: something settled meanwhile is not worked on. */
  const materialOf = async (workspaceId: string, pull: PullDetail, { kind, target }: Asked): Promise<{ readonly task: string; readonly title: string; readonly text: string }> => {
    const { number } = pull, gone = () => gitRefusal("What was to be fixed is not there any more", { key: "git.fix.error.gone" }, gitErrors.changed);
    const given = (title: string, task: string, about: string) => ({ title, task, text: `Pull request #${number}: ${pull.title}\nBranch: ${pull.head}, commit ${pull.head_sha}\n\n${about}` });
    if (kind === "check") {
      const row = pull.check_rows.find(check => check.name === target && check.state === "failed");
      if (!row) throw gone();
      const check: PullCheck = row.kind === "run" ? { ...await pulls.check(row.id), name: row.name } : { id: row.id, name: row.name, state: row.state, title: row.note, summary: null, text: null, url: row.url, failed_steps: [], places: [], places_total: 0 };
      return given(gitSays("git.fix.title-check", { name: row.name }), gitSays("git.fix.task-check", { number, name: row.name }), aboutCheck(check));
    }
    const { threads, comments } = await pulls.talk(workspaceId, number);
    if (kind === "thread") {
      const thread = threads.find(one => one.id === target && !one.resolved);
      if (!thread) throw gone();
      const file = thread.path.slice(thread.path.lastIndexOf("/") + 1);
      return given(gitSays("git.fix.title-thread", { file }), gitSays("git.fix.task-thread", { number, file: thread.line ? `${thread.path}:${thread.line}` : thread.path }), aboutThread(thread));
    }
    const comment = comments.find(one => one.id === target);
    if (!comment) throw gone();
    return given(gitSays("git.fix.title-comment", { number }), gitSays("git.fix.task-comment", { number }), said(comment));
  };

  return {
    async list(workspaceId: string, number: number): Promise<PullFixes> {
      const found = await pulls.remote(workspaceId), rows = found ? stores().read(store => store.all(`${found.where.owner}/${found.where.repository}`.toLowerCase(), number)) : [];
      const [taker, now] = await Promise.all([knownTaker(), localOf(workspaceId, found?.remote ?? null)]);
      return { taker: taker && { title: taker.title, problem: taker.problem, here: taker.workspace_id === workspaceId }, local: now.local, fixes: await Promise.all(rows.map(row => seen(row, workspaceId, now))) };
    },
    /** Has it done, in the person's name: `asked` is their press, and the words given are Git's for it. */
    async start(workspaceId: string, number: number, asked: Asked, beforeWrite: () => Promise<void>): Promise<PullFix> {
      const { where, remote } = await pulls.repository(workspaceId), repository = `${where.owner}/${where.repository}`.toLowerCase();
      const [taker, pull] = await Promise.all([takerOf(), pulls.read(workspaceId, number)]);
      if (!taker) throw gitRefusal("No plugin here works on the project's files", { key: "git.fix.error.nobody" });
      const now = await localOf(workspaceId, remote), { local, changed } = now, block = fixBlock(pull, { taker: { title: taker.title, problem: taker.problem, here: taker.workspace_id === workspaceId }, local });
      if (block || !pull.mine || pull.state !== "open") throw gitRefusal("The pull request cannot be worked on from this folder now", { key: block ? REFUSED[block] : "git.fix.error.gone", args: { executor: taker.title, problem: taker.problem ?? "", branch: pull.head } }, gitErrors.changed);
      const id = createHash("sha256").update(JSON.stringify([repository, number, asked.kind, asked.target])).digest("hex").slice(0, 40), last = stores().read(store => store.find(id)), going = last && await seen(last, workspaceId, now);
      if (going && (going.state === "running" || going.state === "waiting")) return going;
      const { task, title, text } = await materialOf(workspaceId, pull, asked);
      // What an earlier fix here wrote is not the person's own change, and one fix can go on from another.
      const ours = new Set((await Promise.all(stores().read(store => store.all(repository, number)).map(row => seen(row, workspaceId, now)))).flatMap(fix => fix.files.filter(path => !fix.mixed.includes(path))));
      const row: Row = { ...asked, id, request_id: randomUUID(), head_sha: pull.head_sha, executor: taker.title, before: changed.filter(path => !ours.has(path)) };
      await beforeWrite();
      // Kept before it is handed over, so one that began is never lost sight of; one that was refused reads as gone.
      await stores().write(store => store.save(row, repository, number));
      await directory().invoke(executorHandedActions.run, { request_id: row.request_id, plugin_id: taker.plugin_id, workspace_id: workspaceId, title, text: task, material: { title, text } });
      return seen(row, workspaceId, now);
    },
    async stop(id: string): Promise<{ stopped: true }> {
      const row = stores().read(store => store.find(id));
      if (row) await directory().invoke(executorHandedActions.stop, { request_id: row.request_id });
      return { stopped: true };
    },
  };
}
