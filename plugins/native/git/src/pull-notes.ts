import { ActionError, type ActionExecutionContext, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { unattendedWorkId } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginDatabase, PluginDueClient, PluginDatabaseTransaction, UnattendedUse } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { TrustedReviewOffer } from "@molis-ai/molis-work-contracts/services/project-approvals";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { createPartitionStores, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { gitActions } from "./action-definitions.js";
import { bestTaker, fixInProgress, GITHUB_SLOT, pullId } from "./changes.js";
import { gitErrors, gitFailureText, gitRefusal, gitSays, type GitReadText } from "./errors.js";
import { GIT_PLUGIN_ID } from "./manifest.js";
import { FIX_ENTRY, type gitPullFixes } from "./pull-fixes.js";
import type { NotesFound, NotesView, notesOpenInput, PullFixes, PullTalk } from "./schemas.js";
import type { gitPulls } from "./pulls.js";
import type { GitPlatform } from "./vcs.js";

/** The one piece of work of Git's that may run with nobody there, in each project (S-unattended-work, S-git-pull-notes). */
export const NOTES_WORK = "git-pull-notes";
/**
 * Git is woken once something happens to the repository's pull requests on GitHub, which the platform asks about for all who wait for it (S-97). Beside that it looks now and then:
 * for what it could not read as it was woken, and for a folder that is another repository's by now.
 */
const CHANGED = "notes-changed", ENTRY = "notes", LOOKS_EVERY_MINUTES = 15, BUSY_MINUTES = 2, ASKED_MS = 60_000;

/** What the person agreed to, and whether it is on. `since`: only what is written after it is gone by. */
interface Watch { readonly on: boolean; readonly since: string; readonly version: string; readonly account: string; readonly executor: string; readonly executor_role: string; readonly executor_title: string; /** The plugin that reads GitHub for Git. */ readonly reader: string; /** Whose pull requests it hears of: `owner/name`. */ readonly repository: string; readonly round: number; readonly stopped: "account" | null; /** The pull requests the person was told are too long to be heard on. */ readonly long: readonly string[] }
interface Row { readonly comment_id: string; readonly repository: string; readonly number: number; /** Why nothing was begun; none while it is being begun and once it was. */ readonly refused: GitReadText | null; /** The person knows how it ended. */ readonly told: boolean }
type Note = { readonly id: string; readonly at: string };

const versionOf = (account: string, executor: string): string => sha256Json([account, executor]).slice(0, 40);
const nameOf = ({ owner, name }: { readonly owner: string; readonly name: string }): string => `${owner}/${name}`.toLowerCase();
const notesIn = ({ comments, threads }: PullTalk): Note[] => [...comments, ...threads.filter(thread => !thread.resolved).flatMap(thread => thread.comments)].filter(message => message.note === "own");

const watchIn = (db: PluginDatabaseTransaction): Watch | null => { const row = db.get("SELECT watch FROM git_note_watch WHERE one = 1", []); return row ? JSON.parse(String(row.watch)) as Watch : null; };
/** Whether it was turned on here, for a start of Git to know before anything is called. */
export const listening = (database: PluginDatabase): boolean => createPartitionStores(database, watchIn, { label: "a note on a pull request" }).read(watch => watch?.on === true);
/**
 * Is woken from then on as something happens to the pull requests there; the same again changes nothing. While the person keeps an account from Git there is nothing to hear:
 * it asks again each time it looks. The same where nobody tells of them: GitHub's plugin is gone.
 */
function hearOf(due: PluginDueClient | undefined, { repository }: Watch): void {
  try { due?.watch(CHANGED, { thing: { slot_id: GITHUB_SLOT, kind: "github_pulls", name: repository }, quiet_ms: 1_000, most_ms: 60_000 }); }
  catch (error) { if (!(error instanceof ActionError)) throw error; }
}
/** As a time of its own comes, before anything is called: what was kept from it then may be heard by now. */
export const hearAgain = (database: PluginDatabase, due: PluginDueClient | undefined): void => { const watch = createPartitionStores(database, watchIn, { label: "a note on a pull request" }).read(one => one); if (watch?.on) hearOf(due, watch); };

export function gitPullNotes(platform: GitPlatform, pulls: ReturnType<typeof gitPulls>, fixes: ReturnType<typeof gitPullFixes>, folder: () => Promise<{ readonly workspace_id: string }>) {
  const { services } = platform;
  const stores = () => createPartitionStores(services.database!, db => ({
    watch: () => watchIn(db),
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
  /** When it looks next by itself; every so often from then on. */
  const lookIn = (minutes: number): void => { services.due?.repeat(ENTRY, { every_minutes: LOOKS_EVERY_MINUTES, from: new Date(Date.now() + minutes * 60_000).toISOString() }); };
  /** On as the person agreed to it: their own record here, and the platform's grant for that very version. */
  const stands = (watch: Watch | null): boolean => watch?.on === true && services.unattended?.standing(NOTES_WORK)?.version === watch.version;

  /** Whose comments, and who would change the files: what the person is asked to agree to. */
  const asked = async () => {
    const { workspace_id } = await folder(), [list, takers, reader] = await Promise.all([pulls.list(workspace_id), fixes.takers(), pulls.reader()]), taker = bestTaker(takers, one => one.folders.includes(workspace_id));
    if (list.state !== "ready" || !reader) throw gitRefusal("The repository's pull requests cannot be read", { key: "git.notes.error.unread" }, gitErrors.account_required);
    if (!taker) throw gitRefusal("No plugin here works on the project's files", { key: "git.fix.error.nobody" });
    // What is written there is dated by GitHub's clock; this computer's own can be minutes off.
    const own = list.open.find(pull => pull.mine), there = own && (await pulls.talk(workspace_id, own.number)).read_at;
    return { account: list.viewer, repository: nameOf(list.repository), ahead: there ? Date.parse(there) - Date.now() : 0, taker, reader, version: versionOf(list.viewer, taker.plugin_id) };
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
  /**
   * As references to Git's words, so that a notification follows the person's language; `number`: the pull request it opens, called by it: its title may change or not be read
   * yet, and other words under the same key would make one they have seen new again. The page names its tab once it is open.
   */
  const tell = (channel_id: "note-done" | "note-stopped", key: string, title: GitReadText, body: GitReadText, number?: number) => {
    const said = (text: GitReadText): TextRef => ({ key: text.text_key, ...(text.text_args ? { args: textArgs(text.text_args) } : {}) });
    return services.notifications?.send({ channel_id, key, title: said(title), body: said(body), ...(number === undefined ? {} : { open: { surface: GIT_PLUGIN_ID, id: pullId(number), title: `#${number}` } }) });
  };

  /** One round that cannot be read ends nothing else, unless the whole of it was taken back. */
  const unread = (error: unknown): undefined => { if (!stands(watched())) throw error; return undefined; };
  type Standing = Awaited<ReturnType<typeof fixes.standing>>;
  /** Says once how each note that was taken up ended, or why it was not begun. Whether one of them still goes on. */
  const tellEnds = async (ended?: { id: string; fix: Standing }): Promise<boolean> => {
    let going = false;
    for (const row of stores().read(store => store.untold())) {
      const { comment_id, number } = row;
      const fix = ended?.id === comment_id ? ended.fix : row.refused ? null : await fixes.standing(row.repository, number, { kind: "note", target: comment_id }).catch(unread);
      // Whoever does it is turned off here now: it is told once that can be asked again, and holds up no other.
      if (fix === undefined) continue;
      // Whoever does it tells them what it waits for.
      if (fixInProgress(fix)) { going = true; continue; }
      // Nothing was begun: it was refused, or this computer stopped right then.
      const refused = row.refused ?? (fix ? null : { text_key: "git.notes.unbegun" } satisfies GitReadText);
      if (refused) await tell("note-stopped", `${comment_id}:refused`, { text_key: "git.notes.notice.refused", text_args: { number } }, refused, number);
      else if (fix && fix.state !== "gone") {
        const { executor, files } = fix, done = fix.state === "succeeded";
        await tell(done ? "note-done" : "note-stopped", `${comment_id}:${fix.state}`, { text_key: done ? "git.notes.notice.done" : "git.notes.notice.failed", text_args: { number } },
          !done ? { text_key: "git.fix.failed", text_args: { executor } } : files.length ? { text_key: "git.notes.notice.done-files", text_args: { executor, count: files.length } } : { text_key: "git.fix.nothing", text_args: { executor } }, number);
      }
      await stores().write(store => store.save({ ...row, told: true }));
    }
    return going;
  };

  /** Kept before it is begun: whatever happens to this computer meanwhile, no note is gone by twice. Whether it was begun. */
  const take = async (watch: Watch, workspaceId: string, repository: string, number: number, { id }: Note, beforeWrite: () => Promise<void>): Promise<boolean> => {
    const row: Row = { comment_id: id, repository, number, refused: null, told: false };
    await beforeWrite();
    await stores().write(store => store.save(row));
    const note = { kind: "note", target: id } as const;
    let fix: Standing;
    try { fix = await fixes.start(workspaceId, number, note, beforeWrite, undefined, { plugin_id: watch.executor, role_id: watch.executor_role, title: watch.executor_title }); }
    catch (error) {
      // It was turned off just now, or this pull request cannot be read: nothing began and nothing is decided. The next look tries again, and one that can never be read holds up no other.
      const on = stands(watched());
      if (!on || error instanceof ActionError && error.code.startsWith("service.")) { await stores().write(store => store.forget(id)); if (on) return false; throw error; }
      // It had begun, and only its answer was lost.
      fix = await fixes.standing(repository, number, note).catch(() => null);
      if (!fix || fix.state === "gone") {
        const refused = gitFailureText(error, "git.notes.refused");
        await stores().write(store => store.save({ ...row, refused: refused.text_args ? refused : { ...refused, text_args: { executor: watch.executor_title } } }));
      }
    }
    // start reads the work after subscribing. If it already ended there may be no later change to wake us.
    return fixInProgress(fix) || tellEnds({ id, fix });
  };

  /** GitHub cannot be reached now, and the next look finds what this one missed; or it was turned off meanwhile. */
  const offline = (error: unknown): null => { if (!(error instanceof ActionError && error.code.startsWith("service.")) && stands(watched())) throw error; return null; };
  /** When each pull request last changed with nothing new on it. The one the folder is on is read every time. */
  const quiet = new Map<string, string>();
  const placeOf = (repository: string, number: number) => `${repository}#${number}`;
  /** The person's own notes that were not gone by yet, oldest first: `null` while the repository cannot be read, which Git's page says why. */
  const find = async (watch: Watch): Promise<NotesFound | null> => {
    await pulls.awake(watch.reader);
    const { workspace_id } = await folder(), list = await pulls.list(workspace_id);
    if (list.state !== "ready") return null;
    const since = Date.parse(watch.since), repository = nameOf(list.repository), notes: NotesFound["notes"][number][] = [], long: number[] = [];
    if (list.viewer === watch.account) for (const { number, mine, here, updated_at } of list.open) {
      if (!mine || Date.parse(updated_at) < since || !here && quiet.get(placeOf(repository, number)) === updated_at) continue;
      // One that cannot be read now is read next time, and keeps nobody from being heard on the others.
      const talk = await pulls.talk(workspace_id, number).catch(offline);
      if (!talk) continue;
      const written = notesIn(talk).filter(note => Date.parse(note.at) >= since), fresh = stores().read(store => written.filter(note => !store.known(note.id)));
      if (talk.cut) long.push(number);
      notes.push(...fresh.map(({ id, at }) => ({ id, at, number })));
      if (!fresh.length && (!talk.cut || watch.long.includes(placeOf(repository, number)))) quiet.set(placeOf(repository, number), updated_at);
    }
    return { workspace_id, repository, account: list.viewer, notes: notes.sort((one, other) => Date.parse(one.at) - Date.parse(other.at)), long };
  };
  const untoldLong = (watch: Watch, { repository, long }: NotesFound) => long.filter(number => !watch.long.includes(placeOf(repository, number)));
  const look = async (watch: Watch, beforeWrite: () => Promise<void>): Promise<void> => {
    const going = await tellEnds();
    const { found } = await services.actions!.invoke(gitActions.notesFind, {});
    if (!found) return;
    const { workspace_id, repository, account, notes } = found;
    // Another account than the one agreed to: whose word it would be is no longer the same.
    if (account !== watch.account) { await tell("note-stopped", `account:${watch.round}`, { text_key: "git.notes.notice.account" }, { text_key: "git.notes.notice.account-why", text_args: { account: watch.account } }); await close("account"); return; }
    if (repository !== watch.repository) await stores().write(store => { const now = store.watch(); if (now) store.keep({ ...now, repository }); });
    for (const number of untoldLong(watch, found)) {
      await tell("note-stopped", `long:${placeOf(repository, number)}:${watch.round}`, { text_key: "git.notes.notice.long", text_args: { number } }, { text_key: "git.notes.notice.long-why", text_args: { executor: watch.executor_title } }, number);
      await stores().write(store => { const now = store.watch(); if (now) store.keep({ ...now, long: [...now.long, placeOf(repository, number)] }); });
    }
    // One after another, in one folder: the next waits until this one has ended.
    if (going) return;
    for (const note of notes) {
      // The person has something done there themself, and nobody tells Git when that is over.
      if (await fixes.busy(repository, note.number)) { lookIn(BUSY_MINUTES); return; }
      if (await take(watch, workspace_id, repository, note.number, note, beforeWrite)) return;
    }
  };

  /** Whatever it had going ends with the grant (C-09), so that goes first when the person turns it off: should it fail, the switch still says on. */
  const close = async (stopped: Watch["stopped"] = null): Promise<void> => {
    const keep = async () => { await stores().write(store => { const watch = store.watch(); if (watch) store.keep({ ...watch, on: false, stopped }); }); for (const entry of [CHANGED, ENTRY, FIX_ENTRY]) services.due?.cancel(entry); };
    // The work ends itself: nothing can be written in its name once its grant is gone.
    if (stopped) await keep();
    await services.unattended?.withdraw(NOTES_WORK);
    if (!stopped) await keep();
  };

  const itself = ({ principal, delegated_by }: ActionExecutionContext): Watch => {
    const watch = watched();
    if (principal.kind !== "workflow" || principal.workflow_id !== unattendedWorkId(GIT_PLUGIN_ID, NOTES_WORK) || delegated_by !== undefined || !watch || !stands(watch)) throw new ActionError("actions.forbidden", "Only the work the person let run looks by itself", { text_key: "common.error.forbidden" });
    return watch;
  };
  let looking: Promise<void> | undefined;
  return {
    async view(): Promise<NotesView> {
      const watch = watched(), on = stands(watch), account = await services.connections?.describe(GITHUB_SLOT);
      return { on, account: on ? watch!.account : account?.bound ? account.display_name ?? null : null, executor: on ? watch!.executor_title : (await fixes.takers())[0]?.title ?? null,
        stopped: on ? null : watch?.on ? "taken" : watch?.stopped ?? null, request: `open:${watch?.round ?? 0}` };
    },
    /** What the card shows, and what is agreed to by pressing on it. */
    async offer(requestId: string): Promise<TrustedReviewOffer> {
      const round = watched()?.round ?? 0;
      if (requestId !== `open:${round}`) throw gitRefusal("It was turned on or off meanwhile", { key: "git.notes.error.changed" }, gitErrors.changed);
      const { account, taker, version } = await askedLately(), title = gitSays("git.notes.card.title"), target = `${version}:${round}`;
      const uses: UnattendedUse[] = [
        { action: { capability_id: gitActions.notesFind.capability_id, provider_id: GIT_PLUGIN_ID }, about: gitSays("git.notes.card.read", { account }) },
        { kind: "plugin", plugin_id: taker.plugin_id },
        { kind: "person", about: gitSays("git.notes.card.asks") },
      ];
      return {
        request: { summary: title, requirements: [], approver: { kind: "person" }, expires_at: null, choices: [{ id: "open", label: { key: "git.cap.notes-open.title" }, availability: { available: true }, accepts: [], returns: [] }] },
        target: { subject: { kind: "git_notes", id: NOTES_WORK }, version: target }, round_id: target,
        commands: { open: { id: NOTES_WORK, title, version, uses, account, executor: taker.plugin_id, executor_role: taker.role_id, executor_title: taker.title } },
      };
    },
    async open(input: InferActionInput<typeof notesOpenInput>, beforeWrite: () => Promise<void>): Promise<{ on: true }> {
      const now = await askedLately();
      if (now.version !== input.version || input.version !== versionOf(input.account, input.executor)) throw gitRefusal("Who writes or who changes the files is another now", { key: "git.notes.error.changed" }, gitErrors.changed);
      await beforeWrite();
      const since = new Date(Date.now() + now.ahead).toISOString();
      await stores().write(store => { store.settle(); store.keep({ on: true, since, repository: now.repository, version: input.version, account: input.account, executor: input.executor, executor_role: input.executor_role, executor_title: input.executor_title, reader: now.reader, round: (store.watch()?.round ?? 0) + 1, stopped: null, long: [] }); });
      lookIn(1);
      hearOf(services.due, watched()!);
      return { on: true };
    },
    close: () => close(),
    /**
     * Whether there is anything to wake for, asked by Git itself every time: a question leaves no line in the person's record of calls, where one for whatever
     * happens on GitHub would bury their own.
     */
    async check(): Promise<boolean> {
      const watch = watched();
      // Its times are still here and are to be let go.
      if (!watch?.on || !stands(watch)) return true;
      const waits = stores().read(store => store.untold()).length > 0;
      const found = await find(watch).catch(offline);
      return !!found && (found.account !== watch.account || found.repository !== watch.repository || !waits && found.notes.length > 0 || untoldLong(watch, found).length > 0);
    },
    /** Its time came, or Git was `started` again and its times were let go meanwhile: a look, as the work the person let run, for as long as they do. */
    async wake(started: boolean): Promise<void> {
      const watch = watched();
      const letGo = () => { for (const entry of [CHANGED, ENTRY]) services.due?.cancel(entry); };
      if (!watch?.on) { letGo(); return; }
      if (!stands(watch)) {
        // The grant is written after the command that turned it on: the first time to look comes a minute later, and by then one that is not there was taken back.
        if (!started) letGo();
        return;
      }
      if (started) lookIn(LOOKS_EVERY_MINUTES);
      // One look after another: what a fix came to while the last one looked is not left for later.
      const before = looking, next = (async () => { await before?.catch(() => undefined); await services.unattended!.run(NOTES_WORK, watch.version, gitActions.notesLook, {}).catch(offline); })();
      looking = next;
      try { await next; } finally { if (looking === next) looking = undefined; }
      const now = watched();
      if (now?.on) hearOf(services.due, now);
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
