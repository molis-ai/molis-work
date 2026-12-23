import { createHash } from "node:crypto";
import { ActionError, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabaseTransaction } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { TrustedReviewOffer } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { createPartitionStores, type PartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { gitErrors, gitRefusal, vcsUnavailable } from "./errors.js";
import type { PullSend, SendAsk } from "./pull-send-schemas.js";
import { readGitSummary } from "./operations.js";
import type { PullTalk } from "./pull-schemas.js";
import { remotePlace, type gitPulls } from "./pulls.js";
import type { GitPlatform } from "./vcs.js";

type Pulls = ReturnType<typeof gitPulls>;
type Fields = Record<string, unknown>;
interface Row extends PullSend { readonly version: number; readonly repository: string; readonly action: string; readonly input: Fields; readonly attempted_at: string | null }
type Moved = Partial<Pick<Row, "version" | "state" | "problem" | "result" | "input" | "attempted_at">>;

class SendStore {
  readonly #db: PluginDatabaseTransaction;
  constructor(db: PluginDatabaseTransaction) { this.#db = db; }
  #row(row: Record<string, unknown>): Row {
    const read = <T>(value: unknown): T | null => value === null ? null : JSON.parse(String(value)) as T;
    return { id: String(row.send_id), version: Number(row.version), repository: String(row.repository), number: row.number === null ? null : Number(row.number), kind: row.kind as Row["kind"], target: String(row.target), action: String(row.action),
      input: JSON.parse(String(row.input)) as Fields, state: row.state as Row["state"], problem: read(row.problem), result: read(row.result), attempted_at: row.attempted_at === null ? null : String(row.attempted_at) };
  }
  find(id: string): Row | null { const row = this.#db.get("SELECT * FROM git_pull_sends WHERE send_id = ?", [id]); return row ? this.#row(row) : null; }
  must(id: string): Row {
    const row = this.find(id);
    if (!row) throw gitRefusal("Nothing waits to be sent here", { key: "git.error.sends.gone" }, gitErrors.changed);
    return row;
  }
  /** What the page still has to show: everything GitHub has not confirmed. */
  open(repository: string, number: number | null): Row[] {
    return this.#db.all("SELECT * FROM git_pull_sends WHERE repository = ? AND number IS ? AND state != 'sent' ORDER BY moved_at", [repository, number]).map(row => this.#row(row));
  }
  save(row: Row): Row {
    this.#db.run(`INSERT INTO git_pull_sends (send_id, version, repository, number, kind, target, action, input, state, problem, result, attempted_at, moved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (send_id) DO UPDATE SET version = excluded.version, action = excluded.action, input = excluded.input, state = excluded.state, problem = excluded.problem, result = excluded.result, attempted_at = excluded.attempted_at, moved_at = excluded.moved_at`,
    [row.id, row.version, row.repository, row.number, row.kind, row.target, row.action, JSON.stringify(row.input), row.state, row.problem && JSON.stringify(row.problem), row.result && JSON.stringify(row.result), row.attempted_at, new Date().toISOString()]);
    return row;
  }
}

type Where = { readonly owner: string; readonly repository: string };
const SIDES = { before: "LEFT", after: "RIGHT" } as const, VERDICTS = { comment: "COMMENT", approve: "APPROVE", changes: "REQUEST_CHANGES" } as const;
/** What goes out for what the person asked, and where it goes: another ask for the same place takes the place of the one that waits there. */
function made(what: SendAsk, where: Where, head: string): { readonly action: string; readonly target: string; readonly input: Fields } {
  switch (what.kind) {
    case "comment": return { action: "github.issue.comment", target: "", input: { ...where, number: what.number, body: "" } };
    case "reply": return { action: "github.pull.reply", target: what.thread_id, input: { ...where, number: what.number, comment_id: what.comment_id, body: "" } };
    case "line": return { action: "github.pull.comment", target: `${what.path}:${what.side}:${what.line}`, input: { ...where, number: what.number, commit_id: what.head_sha, path: what.path, line: what.line, side: SIDES[what.side], body: "" } };
    case "review": return { action: "github.pull.review", target: "", input: { ...where, number: what.number, commit_id: what.head_sha, event: VERDICTS[what.verdict], ...(what.summary.trim() ? { body: what.summary.trim() } : {}),
      ...(what.notes.length ? { comments: what.notes.map(note => ({ path: note.path, line: note.line, side: SIDES[note.side], body: note.text })) } : {}) } };
    case "settle": return { action: what.resolved ? "github.thread.resolve" : "github.thread.unresolve", target: what.thread_id, input: { thread_id: what.thread_id } };
    case "rerun": return { action: "github.check.rerun", target: String(what.job_id), input: { ...where, job_id: what.job_id } };
    case "merge": return { action: "github.pull.merge", target: "", input: { ...where, number: what.number, sha: what.head_sha, merge_method: what.method } };
    case "create": return { action: "github.pull.create", target: head, input: { ...where, title: what.title.trim(), head, base: what.base, body: what.body.trim(), draft: what.draft } };
  }
}

/** The refusals in which GitHub, or the platform before it, says for sure that nothing happened. */
const surelyNotSent = (error: unknown): boolean => {
  const { code, recovery } = error as { code?: unknown; recovery?: unknown };
  return typeof code === "string" && /^(?:service|actions)\./u.test(code) && !["actions.outcome_unknown", "actions.timeout", "actions.execution_failed"].includes(code) && recovery !== "check_result";
};
const problemOf = (error: unknown): Row["problem"] => {
  const { text_key, text_args } = error as { text_key?: unknown; text_args?: Record<string, unknown> };
  return { text_key: typeof text_key === "string" && /^(?:common|git)\./u.test(text_key) ? text_key : "git.sends.not-sent", ...(text_args && typeof text_key === "string" && /^(?:common|git)\./u.test(text_key) ? { text_args } : {}) };
};

export function gitPullSends(platform: GitPlatform, pulls: Pulls) {
  const stores: PartitionStores<SendStore> = createPartitionStores(platform.services.database!, db => new SendStore(db), { label: "a send to GitHub" });
  const directory = () => {
    const found = platform.services.actions?.directory;
    if (!found) throw new ActionError("actions.unavailable", "Git cannot reach the action directory", { text_key: "common.error.unavailable" });
    return found;
  };
  const shown = ({ version: _version, repository: _repository, action: _action, input: _input, attempted_at: _attempted, ...send }: Row): PullSend => send;
  const move = (row: Row, more: Moved) => stores.write(store => store.save({ ...row, ...more }));

  /** Whether what was on its way is at GitHub now, by what only it would have left there. */
  const arrived = async (row: Row, workspaceId: string): Promise<{ readonly there: boolean; readonly result: Row["result"] }> => {
    const since = Date.parse(row.attempted_at ?? "") - 60_000, body = String(row.input.body ?? ""), number = row.number;
    const mine = (messages: readonly PullTalk["comments"][number][]) => messages.find(message => message.mine && message.body.trim() === body.trim() && Date.parse(message.at) >= since);
    const none = { there: false, result: null };
    if (row.kind === "create") {
      const list = await pulls.list(workspaceId), head = String(row.input.head), fork = head.includes(":");
      const found = list.state === "ready" ? list.open.find(pull => pull.mine && pull.head === head.slice(head.indexOf(":") + 1) && pull.base === row.input.base && pull.from_fork === fork) : undefined;
      return found ? { there: true, result: { number: found.number, url: found.url } } : none;
    }
    if (number === null) return none;
    if (row.kind === "merge") return { there: (await pulls.read(workspaceId, number)).state === "merged", result: null };
    // A job that runs again has not ended since: whether it was started twice cannot be told, and a second run of a check does no harm.
    if (row.kind === "rerun") return { there: (await pulls.read(workspaceId, number)).check_rows.some(check => String(check.job_id) === row.target && check.state === "running"), result: null };
    const talk = await pulls.talk(workspaceId, number);
    if (row.kind === "settle") return { there: talk.threads.some(thread => thread.id === row.target && thread.resolved === (row.action === "github.thread.resolve")), result: null };
    const found = row.kind === "comment" ? mine(talk.comments) : row.kind === "review" ? talk.reviews.find(review => review.mine && review.body.trim() === body.trim() && Date.parse(review.at) >= since)
      : mine(talk.threads.filter(thread => row.kind === "line" ? thread.path === row.input.path && thread.line === row.input.line : thread.id === row.target).flatMap(thread => thread.comments));
    return found ? { there: true, result: { number: null, url: found.url } } : none;
  };

  /** The branch the folder is on as GitHub names it, once all of it is there: with its owner when it was pushed to a fork. */
  const pushedHead = async (workspaceId: string, where: Where, base: string): Promise<string> => {
    const vcs = platform.vcs();
    if (!vcs) throw vcsUnavailable();
    const { branch, upstream, ahead, remotes } = await readGitSummary(platform.readContext(vcs), workspaceId);
    if (!branch) throw gitRefusal("A pull request needs a checked-out branch", { key: "git.error.pr-detached" });
    const remote = remotes.find(one => upstream?.startsWith(one.name + "/"));
    if (!upstream || !remote || ahead > 0) throw gitRefusal("The branch is not pushed", { key: "git.error.pr-push-first" });
    const from = remotePlace(remote.url), pushed = upstream.slice(remote.name.length + 1);
    if (from.kind !== "github") throw gitRefusal("The branch is not on GitHub", { key: "git.error.pr-elsewhere" });
    const same = from.owner.toLowerCase() === where.owner.toLowerCase();
    if (same && pushed === base) throw gitRefusal("The pull request's base is its own branch", { key: "git.error.pr-base-current" });
    return same ? pushed : `${from.owner}:${pushed}`;
  };

  return {
    async ask(workspaceId: string, what: SendAsk): Promise<PullSend> {
      const { branch: _branch, ...where } = await pulls.repository(workspaceId), repository = `${where.owner}/${where.repository}`.toLowerCase(), number = "number" in what ? what.number : null;
      const head = what.kind === "create" ? await pushedHead(workspaceId, where, what.base) : "";
      const { action, target, input } = made(what, where, head), id = createHash("sha256").update(JSON.stringify([repository, number, what.kind, target])).digest("hex").slice(0, 40);
      return shown(await stores.write(store => {
        const now = store.find(id);
        if (now?.state === "sending" || now?.state === "unknown") throw gitRefusal("The last one sent here is not settled", { key: "git.error.sends.unsettled" }, gitErrors.changed);
        // Asked again for the same: the card goes on from what the person had written on it.
        if (now?.state === "waiting" && now.action === action && JSON.stringify(now.input) === JSON.stringify(input)) return store.save({ ...now, problem: null });
        return store.save({ id, version: (now?.version ?? 0) + 1, repository, number, kind: what.kind, target, action, input, state: "waiting", problem: null, result: null, attempted_at: null });
      }));
    },
    async list(workspaceId: string, number: number | null): Promise<PullSend[]> {
      const { owner, repository } = await pulls.repository(workspaceId);
      return stores.read(store => store.open(`${owner}/${repository}`.toLowerCase(), number)).map(shown);
    },
    /** What the platform's card shows and the person decides on: this one send, with their own changes to it. */
    async offer(requestId: string, draft: { readonly input?: unknown } | undefined): Promise<TrustedReviewOffer> {
      const row = stores.read(store => store.must(requestId));
      if (row.state !== "waiting") throw gitRefusal("Nothing waits to be sent here", { key: "git.error.sends.gone" }, gitErrors.changed);
      const view = await directory().discoverOne({ capability_id: row.action });
      if (!view) throw gitRefusal("The GitHub plugin does not send now", { key: "git.error.sends.unavailable" }, gitErrors.changed);
      const edited = draft?.input, input = edited && typeof edited === "object" && !Array.isArray(edited) ? edited as Fields : row.input, version = String(row.version);
      return {
        request: { summary: view.action.title, requirements: [], approver: { kind: "person" }, expires_at: null, choices: [{ id: "send", label: { key: "git.cap.pulls-send.title" }, availability: { available: true }, accepts: [], returns: [] }] },
        target: { subject: { kind: "git_send", id: row.id }, version }, round_id: version,
        commands: { send: { id: row.id, version: row.version, action: { capability_id: view.capability_id, provider_id: view.provider.provider_id }, input } },
      };
    },
    /** Sends what the person approved, once. The decision is kept with the row before anything goes out. */
    async send(asked: { readonly id: string; readonly version: number; readonly action: ActionReference; readonly input: Fields }): Promise<PullSend> {
      // What GitHub's action would not take is refused here, and the card stays open on it.
      await directory().check(asked.action, asked.input);
      const sending = await stores.write(store => {
        const row = store.must(asked.id);
        if (row.state !== "waiting" || row.version !== asked.version || row.action !== asked.action.capability_id) throw gitRefusal("What waits to be sent changed", { key: "git.error.sends.gone" }, gitErrors.changed);
        const { account: _account, ...input } = asked.input;
        return store.save({ ...row, input, state: "sending", problem: null, attempted_at: new Date().toISOString() });
      });
      try {
        const answer = await directory().invoke(asked.action, asked.input) as { readonly number?: number; readonly url?: string | null };
        return shown(await move(sending, { state: "sent", result: { number: answer.number ?? null, url: answer.url ?? null } }));
      } catch (error) {
        // Known to have gone nowhere, it waits again as it was written; otherwise nobody sends it a second time before it is looked for.
        return shown(await move(sending, surelyNotSent(error) ? { state: "waiting", version: sending.version + 1, problem: problemOf(error) } : { state: "unknown" }));
      }
    },
    async check(workspaceId: string, id: string): Promise<PullSend> {
      const row = stores.read(store => store.must(id));
      if (row.state !== "unknown" && row.state !== "sending") return shown(row);
      const { there, result } = await arrived(row, workspaceId);
      return shown(await move(row, there ? { state: "sent", result } : { state: "waiting", version: row.version + 1, problem: { text_key: "git.sends.not-there" } }));
    },
  };
}
