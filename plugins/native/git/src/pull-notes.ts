import { createHash } from "node:crypto";
import { ActionError, type ActionExecutionContext, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UnattendedUse } from "@molis-ai/molis-work-contracts/platform/plugin";
import { executorHandedActions } from "@molis-ai/molis-work-contracts/services/executor-handed";
import type { TrustedReviewOffer } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { createPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { gitActions } from "./action-definitions.js";
import { gitErrors, gitFailureText, gitRefusal, gitSays, type GitReadText } from "./errors.js";
import { GIT_PLUGIN_ID } from "./manifest.js";
import { GITHUB_SLOT } from "./github-slot.js";
import type { gitPullFixes } from "./pull-fixes.js";
import type { PullFixes } from "./pull-fix-schemas.js";
import type { NotesFound, NotesView, notesOpenInput } from "./pull-note-schemas.js";
import type { PullTalk } from "./pull-schemas.js";
import type { gitPulls } from "./pulls.js";
import type { GitPlatform } from "./vcs.js";

/** The one piece of work of Git's that may run with nobody there, in each project (S-unattended-work, S-git-pull-notes). */
export const NOTES_WORK = "git-pull-notes";
const ENTRY = "notes", EVERY_MINUTES = 2, ASKED_MS = 60_000;

/** What the person agreed to, and whether it is on. `since`: only what is written after it is gone by. */
interface Watch { readonly on: boolean; readonly since: string; readonly version: string; readonly account: string; readonly executor: string; readonly executor_title: string; /** The plugin that reads GitHub for Git. */ readonly reader: string; readonly round: number; readonly stopped: "account" | null }
interface Row { readonly comment_id: string; readonly repository: string; readonly number: number; /** Why nothing was begun; none while it is being begun and once it was. */ readonly refused: GitReadText | null; /** The person knows how it ended. */ readonly told: boolean }
type Note = { readonly id: string; readonly at: string };

const versionOf = (account: string, executor: string): string => createHash("sha256").update(JSON.stringify([account, executor])).digest("hex").slice(0, 40);
const notesIn = ({ comments, threads }: PullTalk): Note[] => [...comments, ...threads.filter(thread => !thread.resolved).flatMap(thread => thread.comments)].filter(message => message.note === "own");

export function gitPullNotes(platform: GitPlatform, pulls: ReturnType<typeof gitPulls>, fixes: ReturnType<typeof gitPullFixes>, folder: () => Promise<{ readonly workspace_id: string }>) {
  const { services } = platform;
  const stores = () => createPartitionStores(services.database!, db => ({
    watch: (): Watch | null => { const row = db.get("SELECT watch FROM git_note_watch WHERE one = 1", []); return row ? JSON.parse(String(row.watch)) as Watch : null; },
    keep: (watch: Watch) => { db.run("INSERT OR REPLACE INTO git_note_watch (one, watch) VALUES (1, ?)", [JSON.stringify(watch)]); },
    of: (repository: string, number: number): Row[] => db.all("SELECT * FROM git_pull_notes WHERE repository = ? AND number = ?", [repository, number]).map(rowOf),
    known: (id: string): boolean => !!db.get("SELECT 1 FROM git_pull_notes WHERE comment_id = ?", [id]),
    untold: (): Row[] => db.all("SELECT * FROM git_pull_notes WHERE told = 0 ORDER BY taken_at", []).map(rowOf),
    save: ({ comment_id, repository, number, refused, told }: Row) => { db.run(`INSERT INTO git_pull_notes (comment_id, repository, number, refused, told, taken_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (comment_id) DO UPDATE SET refused = excluded.refused, told = excluded.told`, [comment_id, repository, number, refused ? JSON.stringify(refused) : null, told ? 1 : 0, new Date().toISOString()]); },
    /** What an earlier turn left is over: nobody is told of it once this one begins. */
    settle: () => { db.run("UPDATE git_pull_notes SET told = 1", []); },
    forget: (id: string) => { db.run("DELETE FROM git_pull_notes WHERE comment_id = ?", [id]); },
  }), { label: "a note on a pull request" });
  const rowOf = (row: Record<string, unknown>): Row => ({ comment_id: String(row.comment_id), repository: String(row.repository), number: Number(row.number), refused: row.refused === null ? null : JSON.parse(String(row.refused)) as GitReadText, told: Number(row.told) === 1 });
  const watched = () => stores().read(store => store.watch());
  /** On as the person agreed to it: their own record here, and the platform's grant for that very version. */
  const stands = (watch: Watch | null): boolean => watch?.on === true && services.unattended?.standing(NOTES_WORK)?.version === watch.version;

  /** Whose comments, and who would change the files: what the person is asked to agree to. */
  const asked = async () => {
    const { workspace_id } = await folder(), [list, taker, reader] = await Promise.all([pulls.list(workspace_id), fixes.taker(), pulls.reader()]);
    if (list.state !== "ready" || !reader) throw gitRefusal("The repository's pull requests cannot be read", { key: "git.notes.error.unread" }, gitErrors.account_required);
    if (!taker) throw gitRefusal("No plugin here works on the project's files", { key: "git.fix.error.nobody" });
    // What is written there is dated by GitHub's clock; this computer's own can be minutes off.
    const own = list.open.find(pull => pull.mine), there = own && (await pulls.talk(workspace_id, own.number)).read_at;
    return { account: list.viewer, ahead: there ? Date.parse(there) - Date.now() : 0, taker, reader, version: versionOf(list.viewer, taker.plugin_id) };
  };
  /**
   * The platform reads what the card stands for again at each of its steps, a dozen times for one press, and turning it on holds the project's line: GitHub is
   * asked once for all of them. Should the account be another by then, the first look finds that.
   */
  let lately: { readonly at: number; readonly answer: ReturnType<typeof asked> } | null = null;
  const askedLately = (): ReturnType<typeof asked> => {
    if (lately && Date.now() - lately.at < ASKED_MS) return lately.answer;
    const answer = asked(), entry = lately = { at: Date.now(), answer };
    answer.catch(() => { if (lately === entry) lately = null; });
    return answer;
  };
  const tell = (key: string, title: string, summary: string) => services.notifications?.send({ key, title, summary, body: summary, open_plugin_id: GIT_PLUGIN_ID });

  /** Says once how each note that was taken up ended, or why it was not begun. Whether one of them still goes on. */
  const tellEnds = async (): Promise<boolean> => {
    let going = false;
    for (const row of stores().read(store => store.untold())) {
      const { comment_id, number } = row, fix = row.refused ? null : await fixes.standing(row.repository, number, { kind: "note", target: comment_id });
      if (fix?.state === "running" || fix?.state === "waiting") { going = true; continue; }
      // Nothing was begun: it was refused, or this computer stopped right then.
      const refused = row.refused ?? (fix ? null : { text_key: "git.notes.unbegun" } satisfies GitReadText);
      if (refused) await tell(`${comment_id}:refused`, gitSays("git.notes.notice.refused", { number }), gitSays(refused.text_key, refused.text_args));
      else if (fix && fix.state !== "gone") {
        const { executor, files } = fix, done = fix.state === "succeeded";
        await tell(`${comment_id}:${fix.state}`, gitSays(done ? "git.notes.notice.done" : "git.notes.notice.failed", { number }),
          !done ? gitSays("git.fix.failed", { executor }) : files.length ? gitSays("git.notes.notice.done-files", { executor, count: files.length }) : gitSays("git.fix.nothing", { executor }));
      }
      await stores().write(store => store.save({ ...row, told: true }));
    }
    return going;
  };

  /** Kept before it is begun: whatever happens to this computer meanwhile, no note is gone by twice. */
  const take = async (watch: Watch, workspaceId: string, repository: string, number: number, { id }: Note, beforeWrite: () => Promise<void>): Promise<void> => {
    const row: Row = { comment_id: id, repository, number, refused: null, told: false };
    await beforeWrite();
    await stores().write(store => store.save(row));
    try { await fixes.start(workspaceId, number, { kind: "note", target: id }, beforeWrite, { plugin_id: watch.executor, title: watch.executor_title }); }
    catch (error) {
      // GitHub was not to be reached, or it was turned off just now: nothing began and nothing is decided.
      if (!stands(watched()) || error instanceof ActionError && error.code.startsWith("service.")) { await stores().write(store => store.forget(id)); throw error; }
      // It had begun, and only its answer was lost.
      const begun = await fixes.standing(repository, number, { kind: "note", target: id }).catch(() => null);
      if (begun && begun.state !== "gone") return;
      const refused = gitFailureText(error, "git.notes.refused");
      await stores().write(store => store.save({ ...row, refused: refused.text_args ? refused : { ...refused, text_args: { executor: watch.executor_title } } }));
      await tellEnds();
    }
  };

  /** When each pull request last changed with nothing on it left to be gone by. The one the folder is on is read every time. */
  const quiet = new Map<string, string>();
  /** The person's own notes that were not gone by yet, oldest first: `null` while the repository cannot be read, which Git's page says why. */
  const find = async (watch: Watch): Promise<NotesFound | null> => {
    await pulls.awake(watch.reader);
    const { workspace_id } = await folder(), list = await pulls.list(workspace_id);
    if (list.state !== "ready") return null;
    const since = Date.parse(watch.since), repository = `${list.repository.owner}/${list.repository.name}`.toLowerCase(), notes: NotesFound["notes"][number][] = [];
    if (list.viewer === watch.account) for (const { number, mine, here, updated_at } of list.open) {
      if (!mine || Date.parse(updated_at) < since || !here && quiet.get(`${repository}#${number}`) === updated_at) continue;
      const written = notesIn(await pulls.talk(workspace_id, number)).filter(note => Date.parse(note.at) >= since);
      notes.push(...stores().read(store => written.filter(note => !store.known(note.id))).map(({ id, at }) => ({ id, at, number })));
    }
    return { workspace_id, repository, account: list.viewer, notes: notes.sort((one, other) => Date.parse(one.at) - Date.parse(other.at)), pulls: list.open.map(({ number, updated_at }) => ({ number, updated_at })) };
  };
  const look = async (watch: Watch, beforeWrite: () => Promise<void>): Promise<void> => {
    const going = await tellEnds(), { found } = await services.actions!.invoke(gitActions.notesFind, {});
    if (!found) return;
    const { workspace_id, repository, account, notes, pulls: read } = found;
    // Another account than the one agreed to: whose word it would be is no longer the same.
    if (account !== watch.account) { await tell(`account:${watch.round}`, gitSays("git.notes.notice.account"), gitSays("git.notes.notice.account-why", { account: watch.account })); await close("account"); return; }
    // One after another, in one folder: the next waits until this one has ended.
    if (going) return;
    for (const note of notes) {
      if (await fixes.busy(repository, note.number)) return;
      await take(watch, workspace_id, repository, note.number, note, beforeWrite);
    }
    quiet.clear();
    for (const { number, updated_at } of read) quiet.set(`${repository}#${number}`, updated_at);
  };

  const close = async (stopped: Watch["stopped"] = null): Promise<void> => {
    await stores().write(store => { const watch = store.watch(); if (watch) store.keep({ ...watch, on: false, stopped }); });
    services.due?.cancel(ENTRY);
    // Whatever it had going ends with the grant (C-09).
    await services.unattended?.withdraw(NOTES_WORK);
  };

  const itself = ({ principal, delegated_by }: ActionExecutionContext): Watch => {
    const watch = watched();
    if (principal.kind !== "workflow" || principal.workflow_id !== NOTES_WORK || delegated_by !== undefined || !watch || !stands(watch)) throw new ActionError("actions.forbidden", "Only the work the person let run looks by itself", { text_key: "common.error.forbidden" });
    return watch;
  };
  let looking: Promise<void> | undefined;
  return {
    async view(): Promise<NotesView> {
      const watch = watched(), on = stands(watch), account = await services.connections?.describe(GITHUB_SLOT);
      return { on, account: on ? watch!.account : account?.bound ? account.display_name ?? null : null, executor: on ? watch!.executor_title : (await fixes.taker())?.title ?? null,
        stopped: on ? null : watch?.on ? "taken" : watch?.stopped ?? null, request: `open:${watch?.round ?? 0}` };
    },
    /** What the card shows, and what is agreed to by pressing on it. */
    async offer(requestId: string): Promise<TrustedReviewOffer> {
      const round = watched()?.round ?? 0;
      if (requestId !== `open:${round}`) throw gitRefusal("It was turned on or off meanwhile", { key: "git.notes.error.changed" }, gitErrors.changed);
      const { account, taker, version } = await askedLately(), title = gitSays("git.notes.card.title"), target = `${version}:${round}`;
      const uses: UnattendedUse[] = [
        { action: { capability_id: gitActions.notesFind.capability_id, provider_id: GIT_PLUGIN_ID }, about: gitSays("git.notes.card.read", { account }) },
        { action: { capability_id: executorHandedActions.run.capability_id, provider_id: executorHandedActions.run.provider_id! }, about: taker.title },
        { action: { capability_id: executorHandedActions.read.capability_id, provider_id: executorHandedActions.read.provider_id! }, about: taker.title },
        { kind: "person", about: gitSays("git.notes.card.asks") },
      ];
      return {
        request: { summary: title, requirements: [], approver: { kind: "person" }, expires_at: null, choices: [{ id: "open", label: { key: "git.cap.notes-open.title" }, availability: { available: true }, accepts: [], returns: [] }] },
        target: { subject: { kind: "git_notes", id: NOTES_WORK }, version: target }, round_id: target,
        commands: { open: { id: NOTES_WORK, title, version, uses, account, executor: taker.plugin_id, executor_title: taker.title } },
      };
    },
    async open(input: InferActionInput<typeof notesOpenInput>, beforeWrite: () => Promise<void>): Promise<{ on: true }> {
      const now = await askedLately();
      if (now.version !== input.version || input.version !== versionOf(input.account, input.executor)) throw gitRefusal("Who writes or who changes the files is another now", { key: "git.notes.error.changed" }, gitErrors.changed);
      await beforeWrite();
      const since = new Date(Date.now() + now.ahead).toISOString();
      await stores().write(store => { store.settle(); store.keep({ on: true, since, version: input.version, account: input.account, executor: input.executor, executor_title: input.executor_title, reader: now.reader, round: (store.watch()?.round ?? 0) + 1, stopped: null }); });
      services.due?.repeat(ENTRY, { every_minutes: EVERY_MINUTES, from: new Date(Date.now() + 60_000).toISOString() });
      return { on: true };
    },
    close: () => close(),
    /** Its time came, or Git was `started` again and its times were let go meanwhile: a look, as the work the person let run, for as long as they do. */
    async wake(started: boolean): Promise<void> {
      const watch = watched();
      if (!watch?.on) { services.due?.cancel(ENTRY); return; }
      if (!stands(watch)) {
        // The grant is written after the command that turned it on: the first time to look comes a minute later, and by then one that is not there was taken back.
        if (!started) services.due?.cancel(ENTRY);
        return;
      }
      if (started) services.due?.repeat(ENTRY, { every_minutes: EVERY_MINUTES, from: new Date(Date.now() + EVERY_MINUTES * 60_000).toISOString() });
      looking ??= services.unattended!.run(NOTES_WORK, watch.version, gitActions.notesLook, {}).then(() => undefined, error => {
        // GitHub cannot be reached now, and the next look finds what this one missed; or it was turned off meanwhile.
        if (!(error instanceof ActionError && error.code.startsWith("service.")) && stands(watched())) throw error;
      }).finally(() => { looking = undefined; });
      await looking;
    },
    /** What it reads, and what it does about it: each only as the work itself, as the platform's grant names it. */
    async find(caller: ActionExecutionContext): Promise<{ found: NotesFound | null }> { return { found: await find(itself(caller)) }; },
    async look(caller: ActionExecutionContext): Promise<void> { await look(itself(caller), () => caller.beforeEffect()); },
    /** For the page of one pull request: what became of the notes on it. */
    on(repository: string, number: number): PullFixes["notes"] {
      const watch = watched(), rows = stores().read(store => store.of(repository, number));
      return { on: stands(watch), since: watch?.since ?? null, taken: rows.map(row => ({ id: row.comment_id, refused: row.refused && gitSays(row.refused.text_key, row.refused.text_args) })) };
    },
  };
}
