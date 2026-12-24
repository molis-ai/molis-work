import type { TextArgs, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { branchId } from "./changes.js";
import { ownFailure } from "./errors.js";
import { GIT_PLUGIN_ID, PUSH_FAILED_CHANNEL } from "./manifest.js";
import { apartFrom, folder, type GitPlatform, operationMetaKey, optionalGit, reaches, remoteBranch } from "./vcs.js";

/** Why a push was refused, as far as it can be told without repeating what a program printed. */
export type PushProblem = "behind" | "refused" | "access" | "unreachable" | "stopped";

/** What an operation pushes, filled in as it goes: how far it got is told to the person when it did not go through. */
export interface PushAttempt {
  readonly remote: string;
  readonly branch: string;
  /** How many addresses the remote is pushed to. */
  readonly addresses: number;
  /** What the branch was at as the operation was asked for. */
  readonly head: string | null;
  /** What is pushed; nothing while the commit it waits for was not made. */
  commit: string | null;
  state: "not-sent" | "sent" | "landed";
  /** Why it certainly did not go through. */
  problem: PushProblem | null;
}

/**
 * Why git's own output says a push certainly did not arrive, or `null` when it may have. Third-party text without a structured code as the
 * platform runs git (decision 90; `LC_ALL=C`): the lines about the branch come last, after whatever the repository's hooks printed.
 */
export function pushProblem(stderr: string): PushProblem | null {
  // Lost on the way: it may have arrived, whatever else was said before.
  if (/^(?:fatal: the remote end hung up|send-pack: |error: RPC failed)/mu.test(stderr)) return null;
  // `To <address>` and a line for each branch: what became of it. The last is this push's own, after any a hook made.
  const [, ...told] = stderr.split(/^To .*\n(?= [!*=+ -] )/mu), own = told.at(-1);
  if (own !== undefined) {
    if (/^ ! \[rejected\].*\((?:fetch first|non-fast-forward)\)$/mu.test(own)) return "behind";
    // Anything else about it, such as a remote that failed to report, leaves it open.
    return /^ ! \[remote rejected\]/mu.test(own) ? "refused" : null;
  }
  // From here on nothing was sent. Signed out, no right to write, or no such repository for this account:
  if (/^(?:fatal: .*(?:authentication failed|could not read (?:username|password)|returned error: 40[134]|repository .* not found|does not appear to be a git repository)|error: .*repository not found|\S+@\S+: permission denied)/imu.test(stderr)) return "access";
  if (/^(?:fatal: unable to access |ssh: (?:connect to host|could not resolve hostname) )/imu.test(stderr)) return "unreachable";
  // Only the repository's own `pre-push` hook stops one with nothing more said by git.
  return /^error: failed to push some refs to /mu.test(stderr) && !/^fatal: /mu.test(stderr) ? "stopped" : null;
}

const PROBLEM_WORDS: Readonly<Record<PushProblem, string>> = {
  behind: "git.error.push.behind", refused: "git.error.push.refused", access: "git.error.push.access", unreachable: "git.error.push.unreachable", stopped: "git.error.push.stopped",
};
/** Git's sentence for a push that certainly did not go through. */
export const pushRefusal = ({ branch, remote }: Pick<PushAttempt, "branch" | "remote">, problem: PushProblem) => ({ key: PROBLEM_WORDS[problem], args: { branch, name: remote } });

/** The platform binds what a plugin tells to that plugin's dictionary, so these name no owner. */
const words = (key: string, args: TextArgs = {}): TextRef => ({ key, args: textArgs(args) });

/** Only words of Git's own: what a hook or a server printed stays out of a notification. */
function whyNot(attempt: PushAttempt, error: unknown): TextRef {
  if (attempt.problem) { const { key, args } = pushRefusal(attempt, attempt.problem); return words(key, args); }
  const own = ownFailure(error);
  if (!own || !("key" in own)) return words("git.notification.push.unfinished");
  // Its argument is the last lines a hook printed.
  return own.key === "git.error.commit-files.refused" ? words("git.notification.push.commit-refused") : { key: own.key, ...(own.args ? { args: own.args } : {}) };
}

/** One branch that was told as not pushed and is not known to be since. */
interface Told {
  readonly workspace_id: string; readonly remote: string; readonly branch: string;
  /** The operation it was told of. */
  readonly operation_id: string;
  /** Where the branch was when no commit was made to push: until it moves, there is nothing whose push could be looked for. */
  readonly uncommitted_at?: string | null;
  /** Where this folder had the branch on its remote as it was told. One of several addresses may have taken it: only what moves after this says more. */
  readonly remote_at: string | null;
}
const TOLD_KEY = "git-pushes-told";

/**
 * 「推送没成」: what the person is told when a push they approved did not go through, and when that is over. The Host says that an approved
 * operation ended (`host.review.settled@1`), once and only while Git runs; what was pushed and why it stopped is kept here, in memory, by the
 * operation itself until then. What was told is kept in storage, to take it down when the branch was pushed some other way or is gone.
 */
export function gitPushNotices(platform: GitPlatform) {
  const { services } = platform, ended = new Map<string, { workspace_id: string; attempt: PushAttempt; error: unknown }>();
  const told = () => platform.readJson<Told>(TOLD_KEY);

  /** Whether the person settled it, the branch is gone, or everything on it is on its remote as this folder knows it. What cannot be read now is left as it is. */
  async function over({ workspace_id, remote, branch, operation_id, uncommitted_at, remote_at }: Told): Promise<boolean> {
    try {
      // Not known to be pushed, and the person looked at how it stands and went on: there is nothing left to tell them.
      if ((await platform.reviews().list({ workspace_id })).some(record => record.operation_id === operation_id && record.acknowledged)) return true;
      const row = await platform.folderOf(workspace_id), client = platform.vcs();
      if (!row) return true;
      if (row.state !== "ok" || !client || !await client.available("git")) return false;
      const tip = (await optionalGit(client, folder(workspace_id), ["rev-parse", "-q", "--verify", "--end-of-options", `refs/heads/${branch}`], 1))?.trim();
      // A branch without a commit yet was not there to be deleted.
      if (!tip) return uncommitted_at !== null;
      if (tip === uncommitted_at) return false;
      const there = await remoteBranch(client, workspace_id, remote, branch);
      if (there === null || there === remote_at) return false;
      const apart = await apartFrom(client, workspace_id, tip, there);
      return apart ? apart.ahead === 0 : await reaches(client, workspace_id, there, tip);
    } catch { return false; }
  }

  async function takeDown(id: string): Promise<void> {
    await services.notifications!.settle({ id });
    if (Object.hasOwn(told(), id)) platform.forget(TOLD_KEY, id);
  }

  /** Answers which branch it was about, or nothing for an operation that does not push. */
  async function tell({ kind, operation_id }: { kind: string; operation_id: string }, beforeWrite: () => Promise<void>): Promise<string | undefined> {
    const key = operationMetaKey(kind, operation_id), end = ended.get(key);
    if (!end) return undefined;
    await beforeWrite();
    if (!ended.delete(key)) return undefined;
    const { workspace_id, attempt, error } = end, { remote, branch } = attempt, id = branchId(workspace_id, remote, branch);
    // Pushed, or a newer try at it: what was said of an earlier one no longer stands.
    await takeDown(id);
    if (attempt.state === "landed") return id;
    const client = platform.vcs(), remote_at = client ? await remoteBranch(client, workspace_id, remote, branch).catch(() => null) : null;
    // Kept first: one that was not told after all is taken down without anybody noticing.
    platform.remember(TOLD_KEY, id, { workspace_id, remote, branch, operation_id, remote_at, ...(attempt.commit ? {} : { uncommitted_at: attempt.head }) } satisfies Told);
    const sure = attempt.state === "not-sent" || attempt.problem !== null;
    await services.notifications!.send({
      channel_id: PUSH_FAILED_CHANNEL, key: JSON.stringify([id, attempt.commit, operation_id]),
      title: words(sure ? "git.notification.push-failed" : "git.notification.push-unconfirmed", { branch }),
      body: whyNot(attempt, error), open: { surface: GIT_PLUGIN_ID, id, title: branch },
    });
    return id;
  }

  return {
    /** An approved operation that pushes ended: `error` is why it stopped, if it did. */
    ended(kind: string, operation_id: string, workspace_id: string, attempt: PushAttempt, error?: unknown): void {
      ended.set(operationMetaKey(kind, operation_id), { workspace_id, attempt, error });
    },
    /** Whether there is anything to tell of this operation or to look after, asked before a call is made for it. */
    waiting: (operation?: { kind: string; operation_id: string }): boolean => services?.notifications !== undefined
      && (operation !== undefined && ended.has(operationMetaKey(operation.kind, operation.operation_id)) || Object.keys(told()).length > 0),
    /** Tells how the operation went that just ended, if it pushed, and takes down what is over. */
    async follow(operation: { kind: string; operation_id: string } | undefined, beforeWrite: () => Promise<void>): Promise<void> {
      const now = operation && await tell(operation, beforeWrite);
      for (const [id, one] of Object.entries(told())) {
        // Told again while this was looked at, it is another one's to take down.
        if (id !== now && await over(one) && told()[id]?.operation_id === one.operation_id) await takeDown(id);
      }
    },
  };
}
export type GitPushNotices = ReturnType<typeof gitPushNotices>;
