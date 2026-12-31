import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { parseJson } from "@molis-ai/molis-work-plugin-sdk";
import { directoryReadOnly } from "@molis-ai/molis-work-contracts/modules/projects";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectPerson, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { AGENT_CHECK_LIMITS, AGENT_CHECK_MOMENTS, MOLIS_HOOKS_FILE, standingCheckRuns, type AgentCheck, type AgentCheckInput, type AgentChecksAt, type AgentChecksCapability, type AgentChecksChange, type AgentChecksView, type AgentRoundChecks } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors, notThePerson } from "../errors.js";
import type { RoundChecks } from "../adapters/prologue-checks.js";
import { checkIsOn, checkRows, claudeHooks, rememberSeen, repositoryChecks, turnChecks, unseenHooks, type RepositoryChecks } from "./folder-checks.js";
import { PROJECT_COMMAND_FILES, projectCommands } from "./project-commands.js";
import { fileInCode } from "./command-line.js";
import { FILE_ENDING, HooksFileBroken, addHook, checkOf, matcherOf, removeHook, replaceHook } from "./hooks-file.js";

/**
 * The person's own hand on their checks (115-3): what the settings page and a conversation's card show and change. Every change is theirs; the
 * caller has been held to that before it gets here, and the permission service holds it to that again.
 */
export interface ChecksDeskDeps {
  readonly checks: RoundChecks;
  readonly permissions: UnifiedPermissionService;
  readonly sandboxed: () => boolean;
  readonly folderState?: (folder: string) => Promise<ReadonlyMap<string, string> | "no-git" | undefined>;
  /** What a round's own record says: the files its tools changed, by their receipts, and its checks. */
  readonly roundOf: (run: { readonly session_id: string; readonly run_id: string }) => Promise<{ readonly files: readonly string[]; readonly checks?: AgentRoundChecks }>;
}

/** What the person wrote, held to what can be kept. A refusal names the field, so the form can say it there. */
export function checkedInput(input: AgentCheckInput): AgentCheckInput {
  const refuse = (key: `workbench.checks.refusal.${string}`, args?: Record<string, string | number>) => agentErrors.check_invalid("The check cannot be kept as written", { key, ...(args ? { args } : {}) });
  if (!AGENT_CHECK_MOMENTS.includes(input.when)) throw refuse("workbench.checks.refusal.moment");
  if (typeof input.command !== "string" || !input.command.trim() || input.command.includes("\0")) throw refuse("workbench.checks.refusal.no-command");
  if (input.command.length > AGENT_CHECK_LIMITS.command) throw refuse("workbench.checks.refusal.command-long", { limit: AGENT_CHECK_LIMITS.command });
  if (typeof input.display_name !== "string" || input.display_name.length > AGENT_CHECK_LIMITS.name) throw refuse("workbench.checks.refusal.name-long", { limit: AGENT_CHECK_LIMITS.name });
  const files = input.files ?? [], wrong = files.find(ending => !FILE_ENDING.test(ending));
  if (wrong !== undefined) throw refuse("workbench.checks.refusal.ending", { ending: wrong });
  if (files.length > AGENT_CHECK_LIMITS.files) throw refuse("workbench.checks.refusal.endings", { limit: AGENT_CHECK_LIMITS.files });
  if (input.timeout_ms !== undefined && !(Number.isSafeInteger(input.timeout_ms) && input.timeout_ms > 0)) throw refuse("workbench.checks.refusal.limit");
  if (!matcherOf(input.matcher)) throw refuse("workbench.checks.refusal.matcher");
  if (fileInCode({ command: input.command, when: input.when, pace: input.pace ?? "batch" })) throw refuse("workbench.checks.refusal.file-in-code");
  return input;
}

/** Written whole or not at all, and only to the folder's own `.molis`: never through a link that leads out of it. */
async function writeHooks(folder: string, text: string): Promise<void> {
  const root = await realpath(folder), file = join(root, MOLIS_HOOKS_FILE), home = dirname(file);
  await mkdir(home, { recursive: true });
  const linked = async (path: string) => (await lstat(path).catch(() => undefined))?.isSymbolicLink() === true;
  if (await linked(home) || await linked(file)) throw agentErrors.check_invalid("The hooks file is a link", { key: "workbench.checks.refusal.linked" });
  const next = join(home, `.hooks-${randomUUID()}.json`);
  try { await writeFile(next, text, { flag: "wx" }); await rename(next, file); }
  finally { await rm(next, { force: true }); }
}

/** Where the hooks file stops making sense, with the beginning of that line for the person to find it by. */
function brokenAt({ source, broken }: RepositoryChecks): NonNullable<AgentChecksView["broken"]> {
  const text = broken?.line === undefined ? undefined : source?.split("\n")[broken.line - 1]?.trim().slice(0, 200);
  return { ...broken, ...(text ? { text } : {}) };
}

/** The commands the folder's project already has, offered while the person has no check of their own there. */
async function commandsOf(folder: string): Promise<NonNullable<AgentChecksView["suggested"]>> {
  const there = new Set((await Promise.all(PROJECT_COMMAND_FILES.map(async file => await lstat(join(folder, file)).then(seen => seen.isFile(), () => false) ? [file] : []))).flat());
  const manifest = there.has("package.json") ? parseJson<unknown>(await readFile(join(folder, "package.json"), "utf8").catch(() => undefined), undefined) : undefined;
  return projectCommands(file => there.has(file), manifest)?.commands ?? [];
}

export function createChecksDesk({ checks, permissions, sandboxed, folderState, roundOf }: ChecksDeskDeps): AgentChecksCapability {
  const { store } = checks;
  const isOn = (at: AgentChecksAt) => (id: string) => checkIsOn(permissions, at.project_id, at.workspace_id, id);
  const turn = (at: AgentChecksAt, caller: ActionExecutionContext, list: readonly AgentCheck[], on: boolean) =>
    turnChecks(permissions, caller, { projectId: at.project_id, workspaceId: at.workspace_id, folder: at.folder }, list, on);
  const keep = async (at: AgentChecksAt, change: Parameters<typeof store.change>[2]) => {
    const kept = await store.change(at.project_id, at.workspace_id, change);
    checks.changed(at, kept);
    return kept;
  };
  const missing = () => agentErrors.check_invalid("The check is not there any more", { key: "workbench.checks.refusal.gone" });
  const writable = (at: AgentChecksAt) => { if (at.read_only) throw agentErrors.check_invalid("The folder is read-only", { key: "workbench.checks.refusal.read-only" }); };
  const edited = <T>(work: () => T): T => {
    try { return work(); }
    catch (error) { if (error instanceof HooksFileBroken) throw agentErrors.check_invalid("The hooks file cannot be read", { key: "workbench.checks.refusal.broken" }); throw error; }
  };
  const placesOf = (repository: RepositoryChecks, id: string) => repository.hooks.filter(hook => hook.check.check_id === id).map(hook => hook.place);

  /** What each folder lost last, for as long as this Host runs: enough to put it back exactly, with everything its file said. */
  const removed = new Map<string, { readonly check: AgentCheck; readonly on: boolean; readonly at?: number; readonly file?: { readonly before: string; readonly after: string } }>();
  const folderKey = (at: AgentChecksAt) => `${at.project_id}\0${at.workspace_id}\0${at.folder}`;
  const remove = async (at: AgentChecksAt, caller: ActionExecutionContext, id: string) => {
    const [kept, repository] = await Promise.all([store.read(at.project_id, at.workspace_id), repositoryChecks(at.folder)]);
    const place = kept.own.findIndex(check => check.check_id === id), places = placesOf(repository, id), on = isOn(at)(id);
    if (place >= 0) {
      await keep(at, held => ({ ...held, own: held.own.filter(check => check.check_id !== id) }));
      removed.set(folderKey(at), { check: kept.own[place]!, on, at: place });
    } else if (places.length) {
      writable(at);
      const before = repository.source!, after = edited(() => removeHook(before, places));
      await caller.beforeEffect();
      await writeHooks(at.folder, after);
      removed.set(folderKey(at), { check: repository.hooks.find(hook => hook.check.check_id === id)!.check, on, file: { before, after } });
    } else throw missing();
    await turn(at, caller, [removed.get(folderKey(at))!.check], false);
  };
  /** Undoes the last removal. A file that says something else by now is not written over. */
  const restore = async (at: AgentChecksAt, caller: ActionExecutionContext, id: string) => {
    const last = removed.get(folderKey(at));
    if (last?.check.check_id !== id) throw missing();
    if (last.file) {
      writable(at);
      if ((await repositoryChecks(at.folder)).source !== last.file.after) throw missing();
      await caller.beforeEffect();
      await writeHooks(at.folder, last.file.before);
    } else await keep(at, held => { const others = held.own.filter(one => one.check_id !== id); return { ...held, own: [...others.slice(0, last.at), last.check, ...others.slice(last.at)] }; });
    removed.delete(folderKey(at));
    if (last.on) await turn(at, caller, [last.check], true);
  };

  const save = async (at: AgentChecksAt, caller: ActionExecutionContext, change: Extract<AgentChecksChange, { save: unknown }>) => {
    const input = checkedInput(change.save), check = checkOf(change.shared ? "repository" : "own", input), { replaces } = change;
    const [kept, repository] = await Promise.all([store.read(at.project_id, at.workspace_id), repositoryChecks(at.folder)]);
    const before = replaces === undefined ? undefined : kept.own.find(one => one.check_id === replaces) ?? repository.hooks.find(hook => hook.check.check_id === replaces)?.check;
    if (replaces !== undefined && !before) throw missing();
    // Changed while off, it stays off: only a new check, or one that was on, runs from now on.
    const on = !before || isOn(at)(before.check_id);
    if (!before && kept.own.length >= AGENT_CHECK_LIMITS.checks) throw agentErrors.check_invalid("Too many checks", { key: "workbench.checks.refusal.many", args: { limit: AGENT_CHECK_LIMITS.checks } });
    if (change.shared) {
      writable(at);
      const places = before?.origin === "repository" ? placesOf(repository, before.check_id) : [];
      await caller.beforeEffect();
      const wrote = edited(() => places.length ? replaceHook(repository.source!, places, check) : addHook(repository.source, check));
      await writeHooks(at.folder, wrote.source);
      if (before?.origin === "own") await keep(at, held => ({ ...held, own: held.own.filter(one => one.check_id !== before.check_id) }));
      // By where it was just written: another hook of the same command there is one the person has not looked at.
      const now = await repositoryChecks(at.folder), theirs = now.hooks.filter(({ place }) => wrote.places.some(at => at.event === place.event && at.group === place.group && at.hook === place.hook));
      await keep(at, held => rememberSeen(held, theirs));
      // The new one is on before the old one is off: a step that is looked at meanwhile is never without either.
      await turn(at, caller, theirs.map(hook => hook.check), on);
      if (before && !theirs.some(hook => hook.check.check_id === before.check_id)) await turn(at, caller, [before], false);
      return;
    }
    const without = before?.origin === "repository" ? edited(() => removeHook(repository.source!, placesOf(repository, before.check_id))) : undefined;
    if (without !== undefined) { writable(at); await caller.beforeEffect(); }
    // Beside the old one until it is on: a step that is looked at meanwhile is never without either.
    await keep(at, held => {
      const others = held.own.filter(one => one.check_id !== check.check_id || one.check_id === before?.check_id), place = others.findIndex(one => one.check_id === before?.check_id);
      return { ...held, own: place < 0 ? [...others, check] : before!.check_id === check.check_id ? others.map((one, index) => index === place ? check : one) : [...others.slice(0, place + 1), check, ...others.slice(place + 1)] };
    });
    await turn(at, caller, [check], on);
    if (without !== undefined) await writeHooks(at.folder, without);
    if (!before || before.check_id === check.check_id) return;
    if (before.origin === "own") await keep(at, held => ({ ...held, own: held.own.filter(one => one.check_id !== before.check_id) }));
    await turn(at, caller, [before], false);
  };

  return {
    worksIn: run => checks.worksIn(run.session_id, run.run_id),
    async read(at) {
      const [kept, last, repository, claude] = await Promise.all([store.read(at.project_id, at.workspace_id), store.last(at.project_id, at.workspace_id), repositoryChecks(at.folder), claudeHooks(at.folder)]);
      const rows = await checkRows({ folder: at.folder, kept, repository, last, isOn: isOn(at) });
      const suggested = kept.own.length ? [] : await commandsOf(at.folder);
      return { checks: rows, sandboxed: sandboxed(), ...(repository.broken ? { broken: brokenAt(repository) } : {}), ...(claude && kept.imported !== claude.digest ? { importable: claude.rows } : {}), ...(suggested.length ? { suggested } : {}) };
    },
    async change(at, caller, change) {
      // Asked here as well as at the door: what a check runs is only ever the person's own act (S-42).
      if (!isDirectPerson(caller)) throw notThePerson("Only the person changes their checks");
      if ("save" in change) return save(at, caller, change);
      if ("remove" in change) return remove(at, caller, change.remove);
      if ("restore" in change) return restore(at, caller, change.restore);
      const [kept, repository] = await Promise.all([store.read(at.project_id, at.workspace_id), repositoryChecks(at.folder)]);
      if ("take" in change) {
        const claude = await claudeHooks(at.folder), taken = (claude?.rows ?? []).filter(row => change.take.includes(row.check_id) && !row.problem).map(({ on: _on, scripts: _scripts, problem: _problem, loose: _loose, whole: _whole, ...check }): AgentCheck => check);
        const own = [...kept.own.filter(one => !taken.some(check => check.check_id === one.check_id)), ...taken];
        if (own.length > AGENT_CHECK_LIMITS.checks) throw agentErrors.check_invalid("Too many checks", { key: "workbench.checks.refusal.many", args: { limit: AGENT_CHECK_LIMITS.checks } });
        await keep(at, held => ({ ...held, ...(claude ? { imported: claude.digest } : {}), own }));
        return turn(at, caller, taken, true);
      }
      if ("decide" in change) {
        // One that came into the file after the question was drawn was not part of it, and is still asked about. What a changed one was before keeps
        // its own yes: it is not there to run, and back on the branch that has it nothing is asked again.
        const shown = unseenHooks(repository, kept, isOn(at)).filter(hook => change.shown.includes(hook.check.check_id));
        await keep(at, held => rememberSeen(held, shown));
        return turn(at, caller, shown.map(hook => hook.check).filter(check => change.decide.includes(check.check_id)), true);
      }
      const hook = repository.hooks.find(one => one.check.check_id === change.turn), seen = change.on ? undefined : kept.seen.find(one => one.check_id === change.turn);
      // One that is on and cannot be read right now can still be turned off, by what the person saw of it.
      const check = kept.own.find(one => one.check_id === change.turn) ?? hook?.check ?? (seen && { ...seen, origin: "repository" as const });
      if (!check || hook?.problem && check === hook.check) throw missing();
      if (hook) await keep(at, held => rememberSeen(held, [hook]));
      return turn(at, caller, [check], change.on);
    },
    async tryOnce(at, input, signal) {
      // A read-only folder is read, never executed in (S-directory-read-only).
      if (at.read_only) throw directoryReadOnly(at.workspace_id);
      const check = checkOf("own", checkedInput(input));
      let files: string[] = [];
      if (check.when === "after-changes") {
        // The file changed last stands for what an AI would have changed.
        const listed = await folderState?.(at.folder), state = listed === "no-git" ? undefined : listed, written = (mark: string) => BigInt(mark.split(":")[1] ?? 0);
        files = [...state ?? []].filter(([file]) => !check.files?.length || check.files.some(ending => file.endsWith(ending))).sort(([, a], [, b]) => written(b) > written(a) ? 1 : -1).slice(0, 1).map(([file]) => file);
      }
      return checks.tryOnce({ project: at.project_id, workspace: at.workspace_id, folder: at.folder }, check, files, signal);
    },
    async round(at, run) {
      const { checks: record } = await roundOf(run), guards = [...standingCheckRuns(record?.runs ?? [], "before-step").values()].flat();
      // By each check's own last run: another that let a later step pass says nothing about the one that could not run.
      const held = guards.filter(one => one.state === "not-run" && isOn(at)(one.check_id)).at(-1);
      const [kept, repository] = held ? await Promise.all([store.read(at.project_id, at.workspace_id), repositoryChecks(at.folder)]) : [];
      const command = held && (kept!.own.find(one => one.check_id === held.check_id) ?? repository!.hooks.find(hook => hook.check.check_id === held.check_id)?.check ?? kept!.seen.find(one => one.check_id === held.check_id))?.command;
      return { ...(held ? { held: { check_id: held.check_id, display_name: held.display_name, command: command ?? "", ...(held.reason ? { reason: held.reason } : {}), ...(held.output ? { output: held.output } : {}) } } : {}), ...(checks.catching(run.run_id) ? { catching_up: true as const } : {}) };
    },
    async catchUp(run, ids) {
      const { files, checks: record } = await roundOf(run);
      await checks.catchUp(run.session_id, run.run_id, [...new Set([...files, ...record?.by_commands ?? []])], ids);
    },
  };
}
