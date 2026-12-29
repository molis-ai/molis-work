import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { isRecord, parseJson } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectPerson, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { AGENT_CHECK_LIMITS, AGENT_CHECK_MOMENTS, MOLIS_HOOKS_FILE, type AgentCheck, type AgentCheckInput, type AgentChecksAt, type AgentChecksCapability, type AgentChecksChange, type AgentChecksView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors, notThePerson } from "../errors.js";
import type { RoundChecks } from "../adapters/prologue-checks.js";
import { checkIsOn, checkRows, claudeHooks, rememberSeen, repositoryChecks, turnChecks, unseenHooks, type RepositoryChecks } from "./folder-checks.js";
import { FILE_ENDING, HooksFileBroken, addHook, checkOf, matcherOf, removeHook, replaceHook } from "./hooks-file.js";

/**
 * The person's own hand on their checks (115-3): what the settings page and a conversation's card show and change. Every change is theirs; the
 * caller has been held to that before it gets here, and the permission service holds it to that again.
 */
export interface ChecksDeskDeps {
  readonly checks: RoundChecks;
  readonly permissions: UnifiedPermissionService;
  readonly sandboxed: () => boolean;
  readonly folderState?: (folder: string) => Promise<ReadonlyMap<string, string> | undefined>;
  /** The files a round changed, from its own receipts, and where it worked. */
  readonly changedBy: (run: { readonly session_id: string; readonly run_id: string }) => Promise<readonly string[]>;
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

const SCRIPTS: readonly { readonly kind: "types" | "lint" | "test"; readonly names: readonly string[] }[] = [
  { kind: "types", names: ["typecheck", "type-check", "check-types", "check:types", "tsc"] }, { kind: "lint", names: ["lint"] }, { kind: "test", names: ["test"] }];
const LOCKS: readonly (readonly [file: string, runner: string])[] = [["pnpm-lock.yaml", "pnpm"], ["yarn.lock", "yarn"], ["bun.lock", "bun run"], ["bun.lockb", "bun run"]];
/** The script `npm init` writes: it only fails. */
const NO_TEST = /no test specified/u;

/** The commands a project already has for this, by the names its package file or its language gives them. */
async function projectCommands(folder: string): Promise<NonNullable<AgentChecksView["suggested"]>> {
  const has = (file: string) => lstat(join(folder, file)).then(seen => seen.isFile(), () => false);
  const manifest = parseJson<unknown>(await readFile(join(folder, "package.json"), "utf8").catch(() => undefined), undefined), scripts = isRecord(manifest) && isRecord(manifest.scripts) ? manifest.scripts : {};
  const runner = (await Promise.all(LOCKS.map(async ([file, name]) => await has(file) ? name : undefined))).find(Boolean) ?? "npm run";
  const found = SCRIPTS.flatMap(({ kind, names }) => { const name = names.find(one => typeof scripts[one] === "string" && !NO_TEST.test(scripts[one] as string)); return name ? [{ command: `${runner} ${name}`, kind }] : []; });
  if (found.length) return found;
  if (await has("Cargo.toml")) return [{ command: "cargo check", kind: "types" }, { command: "cargo test", kind: "test" }];
  return await has("go.mod") ? [{ command: "go vet ./...", kind: "lint" }, { command: "go test ./...", kind: "test" }] : [];
}

export function createChecksDesk({ checks, permissions, sandboxed, folderState, changedBy }: ChecksDeskDeps): AgentChecksCapability {
  const { store } = checks;
  const isOn = (at: AgentChecksAt) => (id: string) => checkIsOn(permissions, at.project_id, at.workspace_id, id);
  const turn = (at: AgentChecksAt, caller: ActionExecutionContext, list: readonly AgentCheck[], on: boolean) =>
    turnChecks(permissions, caller, { projectId: at.project_id, workspaceId: at.workspace_id, folder: at.folder }, list, on);
  const keep = async (at: AgentChecksAt, change: Parameters<typeof store.change>[2]) => {
    const kept = await store.change(at.project_id, at.workspace_id, change);
    checks.changed(at.project_id, at.workspace_id, kept.own);
    return kept;
  };
  const missing = () => agentErrors.check_invalid("The check is not there any more", { key: "workbench.checks.refusal.gone" });
  const writable = (at: AgentChecksAt) => { if (at.read_only) throw agentErrors.check_invalid("The folder is read-only", { key: "workbench.checks.refusal.read-only" }); };
  const edited = (work: () => string): string => {
    try { return work(); }
    catch (error) { if (error instanceof HooksFileBroken) throw agentErrors.check_invalid("The hooks file cannot be read", { key: "workbench.checks.refusal.broken" }); throw error; }
  };
  const placesOf = (repository: RepositoryChecks, id: string) => repository.hooks.filter(hook => hook.check.check_id === id).map(hook => hook.place);

  const remove = async (at: AgentChecksAt, caller: ActionExecutionContext, id: string) => {
    const [kept, repository] = await Promise.all([store.read(at.project_id, at.workspace_id), repositoryChecks(at.folder)]);
    const own = kept.own.find(check => check.check_id === id), places = placesOf(repository, id);
    if (own) await keep(at, held => ({ ...held, own: held.own.filter(check => check.check_id !== id) }));
    else if (places.length) { writable(at); await caller.beforeEffect(); await writeHooks(at.folder, edited(() => removeHook(repository.source!, places))); }
    else throw missing();
    await turn(at, caller, [own ?? repository.hooks.find(hook => hook.check.check_id === id)!.check], false);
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
      await writeHooks(at.folder, edited(() => places.length ? replaceHook(repository.source!, places, check) : addHook(repository.source, check)));
      if (before?.origin === "own") await keep(at, held => ({ ...held, own: held.own.filter(one => one.check_id !== before.check_id) }));
      const now = await repositoryChecks(at.folder), theirs = now.hooks.filter(hook => sameAsWritten(hook.check, check));
      if (before && !theirs.some(hook => hook.check.check_id === before.check_id)) await turn(at, caller, [before], false);
      await keep(at, held => rememberSeen(held, theirs));
      await turn(at, caller, theirs.map(hook => hook.check), on);
      return;
    }
    if (before?.origin === "repository") { writable(at); await caller.beforeEffect(); await writeHooks(at.folder, edited(() => removeHook(repository.source!, placesOf(repository, before.check_id)))); }
    await keep(at, held => {
      const place = held.own.findIndex(one => one.check_id === before?.check_id), others = held.own.filter(one => one.check_id !== before?.check_id && one.check_id !== check.check_id);
      return { ...held, own: place < 0 ? [...others, check] : [...others.slice(0, place), check, ...others.slice(place)] };
    });
    if (before && before.check_id !== check.check_id) await turn(at, caller, [before], false);
    await turn(at, caller, [check], on);
  };

  return {
    async read(at) {
      const [kept, last, repository, claude] = await Promise.all([store.read(at.project_id, at.workspace_id), store.last(at.project_id, at.workspace_id), repositoryChecks(at.folder), claudeHooks(at.folder)]);
      const rows = await checkRows({ folder: at.folder, kept, repository, last, isOn: isOn(at) });
      const suggested = kept.own.length ? [] : await projectCommands(at.folder);
      return { checks: rows, sandboxed: sandboxed(), ...(repository.broken ? { broken: repository.broken } : {}), ...(claude && kept.imported !== claude.digest ? { importable: claude.rows } : {}), ...(suggested.length ? { suggested } : {}) };
    },
    async change(at, caller, change) {
      // Asked here as well as at the door: what a check runs is only ever the person's own act (S-42).
      if (!isDirectPerson(caller)) throw notThePerson("Only the person changes their checks");
      if ("save" in change) return save(at, caller, change);
      if ("remove" in change) return remove(at, caller, change.remove);
      const [kept, repository] = await Promise.all([store.read(at.project_id, at.workspace_id), repositoryChecks(at.folder)]);
      if ("take" in change) {
        const claude = await claudeHooks(at.folder), taken = (claude?.rows ?? []).filter(row => change.take.includes(row.check_id) && !row.problem).map(({ on: _on, scripts: _scripts, problem: _problem, ...check }): AgentCheck => check);
        await keep(at, held => ({ ...held, ...(claude ? { imported: claude.digest } : {}), own: [...held.own.filter(one => !taken.some(check => check.check_id === one.check_id)), ...taken] }));
        return turn(at, caller, taken, true);
      }
      if ("decide" in change) {
        const unseen = unseenHooks(repository, kept, isOn(at)), rows = await checkRows({ folder: at.folder, kept, repository, last: {}, isOn: isOn(at) });
        const chosen = unseen.filter(hook => change.decide.includes(hook.check.check_id)).map(hook => hook.check);
        // What each of them took the place of was allowed as it was, and is no longer there to run.
        const replaced = rows.flatMap(row => row.was === undefined ? [] : kept.seen.filter(one => one.command === row.was)).map(one => ({ ...one, when: "after-changes" as const, origin: "repository" as const }));
        await keep(at, held => rememberSeen(held, unseen));
        await turn(at, caller, replaced, false);
        return turn(at, caller, chosen, true);
      }
      const hook = repository.hooks.find(one => one.check.check_id === change.turn), check = kept.own.find(one => one.check_id === change.turn) ?? hook?.check;
      if (!check || hook?.problem && check === hook.check) throw missing();
      if (hook) await keep(at, held => rememberSeen(held, [hook]));
      return turn(at, caller, [check], change.on);
    },
    async tryOnce(at, input) {
      const check = checkOf("own", checkedInput(input));
      let files: string[] = [];
      if (check.when === "after-changes") {
        // The file changed last stands for what an AI would have changed.
        const state = await folderState?.(at.folder), written = (mark: string) => BigInt(mark.split(":")[1] ?? 0);
        files = [...state ?? []].filter(([file]) => !check.files?.length || check.files.some(ending => file.endsWith(ending))).sort(([, a], [, b]) => written(b) > written(a) ? 1 : -1).slice(0, 1).map(([file]) => file);
      }
      return checks.tryOnce({ project: at.project_id, workspace: at.workspace_id, folder: at.folder }, check, files);
    },
    async catchUp(run) { await checks.catchUp(run.session_id, run.run_id, await changedBy(run)); },
  };
}

/** The same check once it has been through the file: what the file cannot say the same way (one hook for a conversation's start and its end) reads back as two. */
const sameAsWritten = (read: AgentCheck, written: AgentCheck) => read.command === written.command && read.when === written.when && read.display_name === written.display_name
  && (read.pace ?? "") === (written.pace ?? "") && (written.edge === undefined || read.edge === written.edge) && [...read.files ?? []].sort().join() === [...written.files ?? []].sort().join();
