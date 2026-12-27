import { createHash } from "node:crypto";
import { ActionError, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabaseTransaction } from "@molis-ai/molis-work-contracts/platform/plugin";
import { type TrustedReviewOffer, withKeptEdits } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { createPartitionStores, type PartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { gitErrors, gitRefusal, vcsUnavailable } from "./errors.js";
import { readGitSummary } from "./operations.js";
import type { PullMessage, PullSend, SendAsk } from "./schemas.js";
import { remotePlace, type gitPulls, type Where } from "./pulls.js";
import type { GitPlatform } from "./vcs.js";

type Pulls = ReturnType<typeof gitPulls>;
type Fields = Record<string, unknown>;
interface Row extends Omit<PullSend, "place_url"> {
  readonly version: number; readonly repository: string; readonly action: string; readonly asked: Fields; readonly input: Fields;
  /** A fork's full owner/name at the time of asking. The GitHub input usually identifies only its owner. */
  readonly source_repository: string | null;
  /** When its answer was lost, however often it is looked for afterwards. */
  readonly lost_at: string | null;
}
type Moved = Partial<Pick<Row, "version" | "state" | "problem" | "result" | "input" | "attempted_at" | "lost_at">>;

class SendStore {
  readonly #db: PluginDatabaseTransaction;
  constructor(db: PluginDatabaseTransaction) { this.#db = db; }
  #row(row: Record<string, unknown>): Row {
    const read = <T>(value: unknown): T | null => value === null ? null : JSON.parse(String(value)) as T;
    return { id: String(row.send_id), version: Number(row.version), repository: String(row.repository), number: row.number === null ? null : Number(row.number), kind: row.kind as Row["kind"], target: String(row.target), action: String(row.action),
      source_repository: row.source_repository === null ? null : String(row.source_repository),
      asked: JSON.parse(String(row.asked)) as Fields, input: JSON.parse(String(row.input)) as Fields, state: row.state as Row["state"], problem: row.problem as Row["problem"], result: read(row.result), attempted_at: row.attempted_at === null ? null : String(row.attempted_at), lost_at: row.lost_at === null ? null : String(row.lost_at) };
  }
  find(id: string): Row | null { const row = this.#db.get("SELECT * FROM git_pull_sends WHERE send_id = ?", [id]); return row ? this.#row(row) : null; }
  must(id: string): Row {
    const row = this.find(id);
    if (!row) throw gitRefusal("Nothing waits to be sent here", { key: "git.error.sends.gone" }, gitErrors.changed);
    return row;
  }
  /** What the page still has to show: everything GitHub has not confirmed. And the last review that went out: a page that was left meanwhile still holds its draft. */
  open(repository: string, number: number | null): Row[] {
    return this.#db.all("SELECT * FROM git_pull_sends WHERE repository = ? AND number IS ? AND (state != 'sent' OR kind = 'review') ORDER BY moved_at", [repository, number]).map(row => this.#row(row));
  }
  save(row: Row): Row {
    this.#db.run(`INSERT INTO git_pull_sends (send_id, version, repository, source_repository, number, kind, target, action, asked, input, state, problem, result, attempted_at, lost_at, moved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (send_id) DO UPDATE SET version = excluded.version, source_repository = excluded.source_repository, action = excluded.action, asked = excluded.asked, input = excluded.input, state = excluded.state, problem = excluded.problem, result = excluded.result, attempted_at = excluded.attempted_at, lost_at = excluded.lost_at, moved_at = excluded.moved_at`,
    [row.id, row.version, row.repository, row.source_repository, row.number, row.kind, row.target, row.action, JSON.stringify(row.asked), JSON.stringify(row.input), row.state, row.problem, row.result && JSON.stringify(row.result), row.attempted_at, row.lost_at, new Date().toISOString()]);
    return row;
  }
}

const SIDES = { before: "LEFT", after: "RIGHT" } as const, VERDICTS = { comment: "COMMENT", approve: "APPROVE", changes: "REQUEST_CHANGES" } as const;
/** The branch a pull request is opened from, as GitHub names it; `head_repo` where a fork has the same owner and another name. */
interface PushedHead { readonly head: string; readonly head_repo?: string }
/** What goes out for what the person asked, and where it goes: another ask for the same place takes the place of the one that waits there. */
function made(what: SendAsk, where: Where, from: PushedHead | null): { readonly action: string; readonly target: string; readonly input: Fields } {
  switch (what.kind) {
    case "comment": return { action: "github.issue.comment", target: "", input: { ...where, number: what.number, body: "" } };
    case "reply": return { action: "github.pull.reply", target: what.thread_id, input: { ...where, number: what.number, comment_id: what.comment_id, body: what.text ?? "" } };
    case "line": return { action: "github.pull.comment", target: `${what.path}:${what.side}:${what.line}`, input: { ...where, number: what.number, commit_id: what.head_sha, path: what.path, line: what.line, side: SIDES[what.side], body: "" } };
    case "review": return { action: "github.pull.review", target: "", input: { ...where, number: what.number, commit_id: what.head_sha, event: VERDICTS[what.verdict], ...(what.summary.trim() ? { body: what.summary.trim() } : {}),
      ...(what.notes.length ? { comments: what.notes.map(note => ({ path: note.path, line: note.line, side: SIDES[note.side], body: note.text })) } : {}) } };
    case "settle": return { action: what.resolved ? "github.thread.resolve" : "github.thread.unresolve", target: what.thread_id, input: { thread_id: what.thread_id } };
    case "rerun": return { action: "github.check.rerun", target: String(what.job_id), input: { ...where, job_id: what.job_id } };
    case "merge": return { action: "github.pull.merge", target: "", input: { ...where, number: what.number, sha: what.head_sha, merge_method: what.method } };
    case "create": return { action: "github.pull.create", target: from!.head, input: { ...where, title: what.title.trim(), ...from!, base: what.base, body: what.body.trim(), draft: what.draft } };
  }
}

const same = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);
/** What this process is sending at this moment, by the row it is sent from, with what ends it. */
const underway = new Map<string, AbortController>();
/** A send whose answer was lost can still arrive for this long after it was lost: GitHub gives up on a request after ten seconds. Until then, not being there says nothing. */
const SETTLING_MS = 15_000;

/** Whether it can still be on its way. */
const settling = (row: Row): boolean => Date.now() - Date.parse(row.lost_at ?? row.attempted_at!) < SETTLING_MS;

/** The refusals in which GitHub, or the platform before it, says for sure that nothing happened. */
const surelyNotSent = (error: unknown): boolean => {
  const { code, recovery } = error as { code?: unknown; recovery?: unknown };
  return typeof code === "string" && /^(?:service|actions)\./u.test(code) && !["actions.cancelled", "actions.execution_failed"].includes(code) && recovery !== "check_result";
};
const PROBLEMS: Readonly<Record<string, NonNullable<PullSend["problem"]>>> = { "service.invalid": "refused", "service.not_found": "refused", "service.forbidden": "signed-out", "service.reauth_required": "signed-out", "service.scope_required": "signed-out", "service.account_unavailable": "signed-out", "service.rate_limited": "busy" };
const problemOf = (error: unknown) => PROBLEMS[String((error as { code?: unknown }).code)] ?? "not-sent";

export function gitPullSends(platform: GitPlatform, pulls: Pulls) {
  const stores = (): PartitionStores<SendStore> => createPartitionStores(platform.services.database!, db => new SendStore(db), { label: "a send to GitHub" });
  const directory = () => {
    const found = platform.services.actions?.directory;
    if (!found) throw new ActionError("actions.unavailable", "Git cannot reach the action directory", { text_key: "common.error.unavailable" });
    return found;
  };
  /** A review as the page gave it, read back from what was made of it. */
  const wrote = (asked: Fields): NonNullable<PullSend["wrote"]> => ({ summary: String(asked.body ?? ""), notes: (asked.comments as { path: string; line: number; side: string; body: string }[] | undefined ?? []).map(({ side, body, ...at }) => ({ ...at, side: side === SIDES.before ? "before" : "after", text: body })) });
  const shown = ({ version: _version, repository, source_repository: _source, action: _action, asked, input: _input, lost_at: _lost, ...send }: Row): PullSend => ({ ...send, ...(send.kind === "review" && send.state === "sent" ? { wrote: wrote(asked) } : {}), place_url: `https://github.com/${repository}/${send.number === null ? "pulls" : `pull/${send.number}`}` });
  /** Settles the attempt that was read, and leaves a row that is settled since then as it is: every one that goes back to wait counts up. */
  const move = (row: Row, more: Moved) => stores().write(store => {
    const now = store.must(row.id);
    return now.version === row.version && (now.state === "sending" || now.state === "unknown") ? store.save({ ...now, ...more }) : now;
  });

  type Found = { readonly state: "there"; readonly result: Row["result"] } | { readonly state: "absent" | "unsure" };
  /**
   * Whether what was on its way is at GitHub now, by what only it would have left there. `absent` lets it be sent again, so it is said only when
   * everything it could be among was read and nothing there looks like it; anything in between is for the person to look at.
   */
  const arrived = async (row: Row): Promise<Found> => {
    const [owner, repository] = row.repository.split("/") as [string, string], where = { owner, repository }, { number, input } = row;
    const there = (url: string | null = null, opened: number | null = null): Found => ({ state: "there", result: { number: opened, url } }), otherwise = (whole: boolean): Found => ({ state: whole ? "absent" : "unsure" });
    if (row.kind === "create") {
      const list = await pulls.at.list(where), head = String(input.head), branch = head.slice(head.indexOf(":") + 1), fork = head !== branch || input.head_repo !== undefined;
      if (list.state !== "ready") return { state: "unsure" };
      // GitHub keeps one open pull request from a branch into another: whoever opened it, this one is there. A merged one can be from before.
      const alike = (pull: (typeof list.open)[number]) => pull.head === branch && pull.base === input.base && pull.from_fork === fork;
      const candidates = list.open.filter(alike);
      for (const candidate of candidates) {
        if (!fork) return there(candidate.url, candidate.number);
        // Only the detail identifies the fork. The local remote may have changed since this was sent.
        const pull = await pulls.at.read(where, candidate.number);
        if (pull.state === "open" && alike(pull) && pull.head_repository?.toLowerCase() === row.source_repository) return there(pull.url, pull.number);
      }
      return otherwise(!candidates.length && list.open_total <= list.open.length && !list.merged.some(alike));
    }
    if (number === null) return { state: "unsure" };
    if (row.kind === "merge") return (await pulls.at.read(where, number)).state === "merged" ? there() : { state: "absent" };
    if (row.kind === "rerun") {
      // A job run again is another job under the same name: this one is gone from the list, or runs.
      const pull = await pulls.at.read(where, number), job = pull.check_rows.find(check => String(check.job_id) === row.target);
      return pull.checks_unreadable || !job && pull.checks_total > pull.check_rows.length ? { state: "unsure" } : !job || job.state === "running" ? there() : { state: "absent" };
    }
    const talk = await pulls.at.talk(where, number);
    if (row.kind === "settle") {
      const thread = talk.threads.find(one => one.id === row.target);
      return thread?.resolved === (row.action === "github.thread.resolve") ? there() : otherwise(Boolean(thread) || !talk.more);
    }
    // When it left, by GitHub's clock: this computer's own can be minutes off. Without one, the same words at any time leave it open.
    const since = talk.read_at === null ? null : Date.parse(row.attempted_at!) - (Date.now() - Date.parse(talk.read_at)) - 60_000;
    const alike = <T extends PullMessage>(messages: readonly T[], body: unknown) => messages.filter(message => message.body.trim() === String(body ?? "").trim() && (since === null || Date.parse(message.at) >= since));
    /** The one of this account's, sent since; the same words from another account can be this send too, from the one it was sent with. */
    const settledBy = (messages: readonly PullMessage[], whole: boolean): Found => { const mine = since === null ? undefined : messages.find(message => message.mine); return mine ? there(mine.url) : otherwise(whole && !messages.length); };
    const onLine = (note: Fields) => talk.threads.filter(thread => thread.path === note.path && thread.original_line === note.line && SIDES[thread.side] === note.side).flatMap(thread => thread.comments.slice(0, 1));
    if (row.kind === "comment") return settledBy(alike(talk.comments, input.body), !talk.more);
    if (row.kind === "line") return settledBy(alike(onLine(input), input.body), !talk.more);
    if (row.kind === "reply") { const thread = talk.threads.find(one => one.id === row.target); return settledBy(alike(thread?.comments ?? [], input.body), thread ? thread.comments_total <= thread.comments.length : !talk.more); }
    // A review is there with its verdict and all of its notes. One without a word is also what GitHub keeps around any comment on a line, so there the notes alone tell.
    const verdict = input.event === "APPROVE" ? "approved" : input.event === "REQUEST_CHANGES" ? "changes_requested" : "commented", notes = (input.comments ?? []) as Fields[], silent = verdict === "commented" && !input.body;
    if (silent && !notes.length) return { state: "unsure" };
    const left = notes.map(note => alike(onLine(note), note.body)), reviews = alike(talk.reviews, input.body).filter(review => review.verdict === verdict || review.verdict === "dismissed"), whole = !talk.more;
    if (left.every(found => found.length) && (silent || reviews.length)) return settledBy(silent ? left[0]! : reviews, whole);
    return otherwise(whole && !left.some(found => found.length) && (silent || !reviews.length));
  };

  /** The branch the folder is on as GitHub names it, once all of it is there: with its owner when it was pushed to a fork. */
  const pushedHead = async (workspaceId: string, where: Where, base: string): Promise<{ fields: PushedHead; source_repository: string | null }> => {
    const vcs = platform.vcs();
    if (!vcs) throw vcsUnavailable();
    const { branch, upstream, upstream_gone, ahead, remotes } = await readGitSummary(platform.readContext(vcs), workspaceId);
    if (upstream_gone) throw gitRefusal("Tracking branch is missing", { key: "git.error.upstream-gone" });
    if (!branch) throw gitRefusal("A pull request needs a checked-out branch", { key: "git.error.pr-detached" });
    const remote = remotes.find(one => upstream?.startsWith(one.name + "/"));
    if (!upstream || !remote || ahead > 0) throw gitRefusal("The branch is not pushed", { key: "git.error.pr-push-first" });
    const from = remotePlace(remote.url), pushed = upstream.slice(remote.name.length + 1);
    if (from.kind !== "github") throw gitRefusal("The branch is not on GitHub", { key: "git.error.pr-elsewhere" });
    const owned = from.owner.toLowerCase() === where.owner.toLowerCase(), here = owned && from.name.toLowerCase() === where.repository.toLowerCase();
    if (here && pushed === base) throw gitRefusal("The pull request's base is its own branch", { key: "git.error.pr-base-current" });
    return here ? { fields: { head: pushed }, source_repository: null }
      : { fields: { head: `${from.owner}:${pushed}`, ...(owned ? { head_repo: from.name } : {}) }, source_repository: `${from.owner}/${from.name}`.toLowerCase() };
  };

  return {
    async ask(workspaceId: string, what: SendAsk): Promise<PullSend> {
      const { where } = await pulls.repository(workspaceId), repository = `${where.owner}/${where.repository}`.toLowerCase(), number = "number" in what ? what.number : null;
      const head = what.kind === "create" ? await pushedHead(workspaceId, where, what.base) : null;
      const source_repository = head?.source_repository ?? null;
      const { action, target, input: asked } = made(what, where, head?.fields ?? null), id = createHash("sha256").update(JSON.stringify([repository, number, what.kind, target])).digest("hex").slice(0, 40);
      return shown(await stores().write(store => {
        const now = store.find(id);
        if (now?.state === "sending" || now?.state === "unknown") throw gitRefusal("The last one sent here is not settled", { key: "git.error.sends.unsettled" }, gitErrors.changed);
        // Asked again for what has not gone out: the card goes on from what the person had written on it.
        const waits = now?.state === "waiting" && now.action === action && now.source_repository === source_repository ? now : null;
        // Words offered for a reply are for a card with none on it: what the person wrote there before stays.
        const given = what.kind === "reply" && waits?.input.body ? { ...asked, body: waits.asked.body } : asked, input = waits ? withKeptEdits({ from: waits.asked, input: waits.input }, given) : given;
        if (waits && same(waits.input, input)) return store.save({ ...waits, asked: given, problem: null });
        return store.save({ id, version: (now?.version ?? 0) + 1, repository, source_repository, number, kind: what.kind, target, action, asked: given, input, state: "waiting", problem: null, result: null, attempted_at: null, lost_at: null });
      }));
    },
    async list(workspaceId: string, number: number | null): Promise<PullSend[]> {
      const where = (await pulls.remote(workspaceId))?.where;
      return where ? stores().read(store => store.open(`${where.owner}/${where.repository}`.toLowerCase(), number)).map(shown) : [];
    },
    /** What the platform's card shows and the person decides on: this one send, with their own changes to it. */
    async offer(requestId: string, draft: { readonly input?: unknown } | undefined): Promise<TrustedReviewOffer> {
      const row = stores().read(store => store.must(requestId));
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
    async send(asked: { readonly id: string; readonly version: number; readonly action: ActionReference; readonly input: Fields }, beforeWrite: () => Promise<void>): Promise<PullSend> {
      // What GitHub's action would not take is refused here, and the card stays open on it.
      await directory().check(asked.action, asked.input);
      const sending = await stores().write(store => {
        const row = store.must(asked.id);
        if (row.state !== "waiting" || row.version !== asked.version || row.action !== asked.action.capability_id) throw gitRefusal("What waits to be sent changed", { key: "git.error.sends.gone" }, gitErrors.changed);
        const { account: _account, ...input } = asked.input;
        return store.save({ ...row, input, state: "sending", problem: null, attempted_at: new Date().toISOString(), lost_at: null });
      });
      const ends = new AbortController();
      underway.set(sending.id, ends);
      try {
        const answer = await directory().invoke(asked.action, asked.input, { signal: ends.signal, beforeEffect: beforeWrite }) as { readonly number?: number; readonly url?: string | null };
        return shown(await move(sending, { state: "sent", result: { number: answer.number ?? null, url: answer.url ?? null } }));
      } catch (error) {
        // Known to have gone nowhere, it waits again as it was written; otherwise nobody sends it a second time before it is looked for.
        return shown(await move(sending, surelyNotSent(error) ? { state: "waiting", version: sending.version + 1, problem: problemOf(error) } : { state: "unknown", lost_at: new Date().toISOString() }));
      } finally { if (underway.get(sending.id) === ends) underway.delete(sending.id); }
    },
    /** Looks for what may have gone out. `absent`: the person looked themselves, and what they say of it stands. */
    async check(id: string, absent: boolean): Promise<PullSend> {
      const row = stores().read(store => store.must(id)), early = settling(row);
      if (row.state !== "unknown" && row.state !== "sending" || row.state === "sending" && early) return shown(row);
      // One GitHub never answered is ended before another can go. What has left this computer already is not taken back by that.
      if (absent && !early) underway.get(id)?.abort();
      if (absent && !early) return shown(await move(row, { state: "waiting", version: row.version + 1, problem: null }));
      // Its answer can be lost while it is looked for: then it was looked for too soon.
      const found = await arrived(row), now = stores().read(store => store.must(id)), soon = settling(now);
      if (found.state === "there") return shown(await move(row, { state: "sent", problem: null, result: found.result }));
      // Not there: that settles it once nothing can arrive any more, and nobody here still waits for GitHub's answer.
      if (found.state === "absent" && !soon && !underway.has(id)) return shown(await move(row, { state: "waiting", version: row.version + 1, problem: "not-there" }));
      return shown(await move(row, { state: "unknown", problem: soon && (absent || found.state === "absent") ? "soon" : "unsure", lost_at: now.lost_at ?? now.attempted_at }));
    },
  };
}
