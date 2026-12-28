import { existsSync, readFileSync, realpathSync } from "node:fs";
import path, { join } from "node:path";
import {
  cliFlagValue,
  cliText,
  dispatchCli,
  dispatchCliProjectCommand,
  parseCliLocale,
  printCliJson,
  printCliLine,
  printV1Help,
  readCliJsonPayload,
  resolveEnvCliLocale,
  withCliText,
  type CliCommandPorts,
  type CliTextFn,
} from "./cli-protocol.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { listArg, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { UI_LOCALE_FILE, UI_LOCALE_RELATIVE_PATH } from "@molis-ai/molis-work-service-appearance";
import { readProductEnv, readStorageSpace, resolveHomeDirectory } from "@molis-ai/molis-work-storage";
import {
  createHomeSnapshot,
  homeRestoreErrors,
  homeSnapshotErrors,
  listRestoredOriginals,
  removeRestoredOriginals,
  restoreHomeSnapshot,
  type HomeRestoreOriginals,
  type HomeRestoreResult,
} from "./home-backup.js";
import { requestResidentHomeSnapshot } from "./home-backup.js";
import { ensureHomeStorageOwner } from "./home-storage-lifetime.js";
import { homeHostUrl } from "./host-endpoint.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import type { MolisWorkHomeInstallResult, MolisWorkUninstallPlan, MolisWorkWebServiceAction, MolisWorkWebServicePlan } from "@molis-ai/molis-work-service-installer";
import { hostInstaller } from "./host-installer.js";
import {
  bindStandaloneReviewActions,
  catalogManagementProject,
  catalogManagementProjects,
  residentManagementActions,
} from "./management-action-client.js";
import { preflightMemoryHome } from "./memory/memory-plugin-scene.js";
import { NATIVE_SESSION_FILE } from "./personal-auth.js";
import { resolveConfiguredHome } from "./product-home.js";
import { readWorkbenchText, runWithLocale } from "@molis-ai/molis-work-host-base";
import { createMolisWorkLocalHost, type MolisWorkLocalHost } from "./project-host.js";
import { namedDatabasePath, prepareLocalProjectStorage } from "./catalog-lookup.js";
import { cliAccountUncertain, connectResidentAccount, type ResidentAccountConnection } from "./management-action-client.js";
import { DEFAULT_WEB_LOCALE, WEB_LOCALES, isWebLocale, type WebLocale } from "./web-locale.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { createLocalUninstallService } from "./web-runtime-settings.js";
import { WEB_CONTROL_TOKEN_RELATIVE_PATH } from "./web-control-token.js";
import type { WorkAssetRestoreWarning } from "./work-assets.js";

// ── Home snapshot / restore / originals CLI ──────────────────────────────────────────────────────────────────────────

function homeUsage(): string {
  return "molis-work home snapshot --to DIRECTORY [--home PATH] [--json]\n"
    + "molis-work home restore --from DIRECTORY [--home PATH] [--json]\n"
    + "molis-work home originals [--remove NAME] [--home PATH] [--json]\n\n"
    + cliText("workbench.cli.home-help");
}

const HOME_ALLOWED_FLAGS = { snapshot: ["--home", "--to", "--json"], restore: ["--home", "--from", "--json"], originals: ["--home", "--remove", "--json"] } as const;
const HOME_SWITCH_FLAGS = new Set(["--json"]);

function parseHomeFlags(args: string[], operation: keyof typeof HOME_ALLOWED_FLAGS): Map<string, string | true> {
  const allowed: readonly string[] = HOME_ALLOWED_FLAGS[operation];
  const values = new Map<string, string | true>();
  for (let at = 1; at < args.length; at += 1) {
    const name = args[at]!;
    if (!allowed.includes(name) || values.has(name)) throw homeSnapshotErrors.invalid("Unknown or duplicate Home flag", { key: "workbench.cli.home-bad-flag", args: { flag: name } });
    if (HOME_SWITCH_FLAGS.has(name)) values.set(name, true);
    else {
      const value = args[++at];
      if (typeof value !== "string" || !value.trim() || value.startsWith("--"))
        throw homeSnapshotErrors.invalid("Missing Home flag path", { key: "workbench.cli.home-empty-path", args: { flag: name } });
      values.set(name, value);
    }
  }
  return values;
}

/** Whole megabytes, rounded up, so a few bytes never read as nothing. */
const megabytes = (bytes: number) => Math.ceil(bytes / (1024 * 1024));
const removalCommand = (target: string) => displayCommand(["molis-work", "home", "originals", "--remove", path.basename(target), "--home", path.dirname(target)]);

function restoredMessage(result: HomeRestoreResult): string {
  const action = cliText("workbench.cli.home-rs-done");
  return `${action}\n${cliText("workbench.cli.home-rs-originals", { path: result.originals_directory, size: megabytes(result.originals_bytes),
    command: removalCommand(result.originals_directory) })}`;
}

function originalsMessage(items: readonly HomeRestoreOriginals[]): string {
  if (!items.length) return cliText("workbench.cli.home-og-none");
  return items.map(item => cliText("workbench.cli.home-og-item", { path: item.path, size: megabytes(item.bytes), command: removalCommand(item.path) })).join("\n");
}

/** Closed arguments fail before acquiring a Home. */
export async function runHomeCommand(args: string[]): Promise<number> {
  if (!args.length || args[0] === "--help" || args[0] === "-h" || ["snapshot", "restore", "originals"].includes(args[0]!) && args.length === 2 && args[1] === "--help") {
    printCliLine(homeUsage()); return 0;
  }
  const operation = args[0];
  if (operation !== "snapshot" && operation !== "restore" && operation !== "originals") throw homeSnapshotErrors.invalid("Unknown Home command", { key: "workbench.cli.unknown-op", args: { group: "Home", operation: String(operation ?? "") } });
  const values = parseHomeFlags(args, operation), home = values.get("--home"), destination = values.get("--to"), source = values.get("--from");
  if (operation === "snapshot" && typeof destination !== "string") throw homeSnapshotErrors.invalid("Missing snapshot destination", { key: "workbench.cli.home-need-flag", args: { command: "home snapshot", flag: "--to" } });
  if (operation === "restore" && typeof source !== "string") throw homeRestoreErrors.invalid("Missing restore source", { key: "workbench.cli.home-need-flag", args: { command: "home restore", flag: "--from" } });
  const abort = new AbortController(), cancelled = () => abort.abort(new ActionError("actions.cancelled", "Home command cancelled", { text_key: "workbench.cli.home-cancelled" }));
  process.once("SIGINT", cancelled); process.once("SIGTERM", cancelled);
  try {
    const options = { ...(typeof home === "string" ? { homeDirectory: home } : {}), signal: abort.signal };
    if (operation === "originals") {
      const name = values.get("--remove");
      if (typeof name === "string") {
        const removed = await removeRestoredOriginals({ ...options, name });
        if (values.has("--json")) printCliJson({ status: "removed", ...removed });
        else printCliLine(cliText("workbench.cli.home-og-removed", { path: removed.path, size: megabytes(removed.bytes) }));
      } else {
        const items = await listRestoredOriginals(options);
        if (values.has("--json")) printCliJson({ originals: items }); else printCliLine(originalsMessage(items));
      }
    } else if (operation === "snapshot") {
      const online = await requestResidentHomeSnapshot({ ...options, destination: destination as string });
      const result = online ?? await createHomeSnapshot({ ...options, destination: destination as string });
      if (values.has("--json")) printCliJson(result);
      else printCliLine(`${cliText("workbench.cli.home-snap-saved", { path: result.snapshot_directory })}\n${cliText("workbench.cli.home-snap-detail", { files: result.files, databases: result.databases })}`);
    } else {
      // Said before anything moves: a restore takes the Home back to the snapshot, later changes included (user decision 2026-12-01).
      if (!values.has("--json")) printCliLine(cliText("workbench.cli.home-rs-notice"));
      const result = await restoreHomeSnapshot({ ...options, source: source as string });
      if (values.has("--json")) printCliJson(result); else printCliLine(restoredMessage(result));
    }
    return 0;
  } catch (error) {
    if (!values.has("--json") || !(error instanceof ActionError)) throw error;
    process.stderr.write(
      JSON.stringify({ error: { code: error.code, kind: error.kind, message: cliText(error.text_key ?? "common.error.internal", error.text_args) } }) + "\n",
    );
    return 1;
  } finally {
    process.off("SIGINT", cancelled);
    process.off("SIGTERM", cancelled);
  }
}

// ── Install, service, and uninstall CLI ──────────────────────────────────────────────────────────────────────────────

function printInstallHelp(): void {
  printCliLine(`molis-work install [--home PATH] [--source PATH] [--version VERSION] [--json]

${cliText("workbench.cli.install-help")}`);
}

function printServiceHelp(): void {
  printCliLine(`molis-work service status [--home PATH] [--json]
molis-work service <start|stop|restart> [--home PATH] [--json]
molis-work service <install|remove> [--home PATH] [--confirm] [--json]

${cliText("workbench.cli.service-help")}`);
}

function installStatusLabel(status: MolisWorkHomeInstallResult["status"]): string {
  if (status === "installed") return cliText("workbench.cli.install-installed");
  if (status === "upgraded") return cliText("workbench.cli.install-upgraded");
  if (status === "refreshed") return cliText("workbench.cli.install-refreshed");
  if (status === "repaired") return cliText("workbench.cli.install-repaired");
  return cliText("workbench.cli.install-unchanged");
}

function displayCommand(args: string[]): string {
  // A command copied from the CLI must keep each argument intact, including spaces, quotes and dollar signs.
  return args.map(value => /^[0-9A-Za-z_./:+-]+$/u.test(value) ? value : `'${value.replaceAll("'", `'"'"'`)}'`).join(" ");
}

function printInstallResult(result: MolisWorkHomeInstallResult): void {
  printCliLine(cliText("workbench.cli.install-summary", { status: installStatusLabel(result.status), version: result.version }));
  printCliLine(cliText("workbench.cli.install-dir", { path: result.home_directory }));
  printCliLine(`CLI: ${result.launchers.cli}`);
  printCliLine(`MCP: ${result.launchers.mcp}`);
  printCliLine(`Web: ${result.launchers.web}`);
  printCliLine(result.next_steps.message);
  printCliLine(cliText("workbench.cli.install-open-web", { command: displayCommand(result.next_steps.web_command) }));
  printCliLine(cliText("workbench.cli.install-service", { command: displayCommand(result.next_steps.service_install_command) }));
  if (["upgraded", "refreshed", "repaired"].includes(result.status)) {
    printCliLine(cliText("workbench.cli.install-restart", { command: displayCommand(result.next_steps.service_restart_command) }));
  }
}

function printServicePlan(plan: MolisWorkWebServicePlan): void {
  printCliLine(plan.message);
  printCliLine(cliText("workbench.cli.field-status", { status: plan.status }));
  printCliLine(`LaunchAgent: ${plan.detection.plist_path}`);
  printCliLine(cliText("workbench.cli.field-command", { command: displayCommand(plan.detection.command) }));
  printCliLine(cliText("workbench.cli.field-logs", { stdout: plan.detection.stdout_log, stderr: plan.detection.stderr_log }));
  if (plan.next_action === "service_install") printCliLine(cliText("workbench.cli.service-next"));
  for (const change of plan.changes) printCliLine(`- ${change.operation}: ${change.target}`);
  if (plan.status === "ready") printCliLine(cliText("workbench.cli.confirm-with-cmd", { command: plan.confirmation }));
}

export async function runLocalInstallCli(args: string[], defaultSourceDirectory: () => string): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    printInstallHelp();
    return 0;
  }
  const result = await hostInstaller.installHome({
    homeDirectory: cliFlagValue(args, "--home"),
    sourceDirectory: cliFlagValue(args, "--source") ?? defaultSourceDirectory(),
    version: cliFlagValue(args, "--version"),
    ifInstalled: args.includes("--if-installed") ? cliFlagValue(args, "--if-installed") ?? "" : undefined,
  });
  if (args.includes("--json")) printCliJson(result);
  else printInstallResult(result);
  return 0;
}

export async function runLocalServiceCli(args: string[]): Promise<number> {
  if (args.includes("--help") || args.includes("-h") || !args[1]) {
    printServiceHelp();
    return 0;
  }
  const manager = hostInstaller.webService({ homeDirectory: cliFlagValue(args, "--home") });
  if (args[1] === "status") {
    const detection = await manager.detect();
    if (args.includes("--json")) printCliJson(detection);
    else {
      printCliLine(detection.message);
      printCliLine(cliText("workbench.cli.field-status", { status: detection.state }));
      printCliLine(`LaunchAgent: ${detection.plist_path}`);
      printCliLine(cliText("workbench.cli.field-logs", { stdout: detection.stdout_log, stderr: detection.stderr_log }));
    }
    return detection.state === "unavailable" || detection.state === "unsupported" ? 1 : 0;
  }
  const action = args[1] as MolisWorkWebServiceAction;
  if (!["install", "start", "stop", "restart", "remove"].includes(action)) {
    throw new ActionError("actions.input_invalid", "Unknown service command", { text_key: "workbench.cli.unknown-op", text_args: { group: "service", operation: String(args[1] ?? "") } });
  }
  const plan = await manager.prepare(action);
  const installationChange = action === "install" || action === "remove";
  const blocked = plan.status === "conflict" || plan.status === "unsupported";
  if (installationChange ? !args.includes("--confirm") : blocked) {
    if (args.includes("--json")) printCliJson(plan);
    else printServicePlan(plan);
    return blocked ? 1 : 0;
  }
  const result = await manager.confirm({ plan_id: plan.plan_id, decision: "confirmed" });
  if (args.includes("--json")) printCliJson(result);
  else printCliLine(result.message);
  return 0;
}

function printUninstallHelp(): void {
  printCliLine(`molis-work uninstall [--home PATH] [--confirm] [--json]
molis-work uninstall --purge-user-data --confirm --confirm-home PATH --confirm-project-count N [--home PATH] [--json]

${cliText("workbench.cli.uninstall-help")}`);
}

function printUninstallPlan(plan: MolisWorkUninstallPlan): void {
  printCliLine(plan.message);
  printCliLine(cliText("workbench.cli.field-status", { status: plan.status }));
  printCliLine(cliText(plan.purge_user_data ? "workbench.cli.uninst-proj-purge" : "workbench.cli.uninst-proj-keep", { count: plan.user_project_count }));
  for (const change of plan.changes) printCliLine(`- ${change.description}: ${change.target}`);
  for (const conflict of plan.conflicts) printCliLine(cliText("workbench.cli.uninst-conflict", { reason: conflict }));
  printCliLine(plan.confirmation);
}

export async function runLocalUninstallCli(args: string[]): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    printUninstallHelp();
    return 0;
  }
  const service = createLocalUninstallService({ homeDirectory: cliFlagValue(args, "--home") });
  const purgeUserData = args.includes("--purge-user-data");
  const plan = await service.prepare({ purge_user_data: purgeUserData });
  if (!args.includes("--confirm")) {
    if (args.includes("--json")) printCliJson(plan);
    else printUninstallPlan(plan);
    return plan.status === "conflict" ? 1 : 0;
  }
  const projectCountFlag = cliFlagValue(args, "--confirm-project-count");
  const result = await service.confirm({
    plan_id: plan.plan_id,
    decision: "confirmed",
    ...(purgeUserData ? {
      purge_confirmation: {
        home_directory: cliFlagValue(args, "--confirm-home") ?? "",
        user_project_count: projectCountFlag && /^\d+$/u.test(projectCountFlag) ? Number(projectCountFlag) : Number.NaN,
      },
    } : {}),
  });
  if (args.includes("--json")) printCliJson(result);
  else printCliLine(result.message);
  return 0;
}

// ── Project v1 CLI ───────────────────────────────────────────────────────────────────────────────────────────────────

export interface V1CliOptions {
  localHost?: MolisWorkLocalHost;
  homeDirectory?: string;
  actionServiceUrl?: string;
  signal?: AbortSignal;
}

export async function runV1CliScoped(args: string[], options: V1CliOptions): Promise<number> {
  const operation = args[0];
  if (!operation || operation === "--help" || operation === "-h") {
    printV1Help();
    return 0;
  }
  // A flag right after a valueless --db or --project would be read as its value and name a database after the flag (`--json`).
  const flagValue = cliFlagValue(args, "--db"), projectValue = cliFlagValue(args, "--project")?.trim();
  let home = options.homeDirectory ?? resolveConfiguredHome();
  const named = projectValue && !projectValue.startsWith("--") ? catalogProjectNamed(home, projectValue) : undefined;
  const typed = flagValue?.startsWith("--") ? undefined : namedDatabasePath(flagValue);
  const location = named?.database_path ?? typed;
  if (!location) throw new ActionError("actions.input_invalid", "Project database required", { text_key: "workbench.cli.protocol-db-required" });
  if (named && typed && !sameFile(named.database_path, typed)) throw new ActionError("actions.scope_mismatch", "Project database mismatch", { text_key: "workbench.cli.protocol-project-mismatch" });
  const origin = options.actionServiceUrl ?? readProductEnv("WEB_URL") ?? homeHostUrl(home);
  let connected: ResidentAccountConnection | undefined;
  let allowLocalFallback = !!options.localHost || options.homeDirectory !== undefined;
  const storage = prepareLocalProjectStorage(location, "existing");
  const { databasePath } = storage;
  if (!options.localHost && databaseInHome(home, databasePath)) {
    const required = options.homeDirectory === undefined && readStorageSpace(home)?.kind !== "personal";
    if (required || existsSync(path.join(home, NATIVE_SESSION_FILE)) || existsSync(path.join(home, WEB_CONTROL_TOKEN_RELATIVE_PATH))) {
      connected = await connectResidentAccount(home, origin, cliAccountUncertain, options.signal, required);
      home = connected.homeDirectory;
      if (connected.installation) allowLocalFallback = false;
      if (!databaseInHome(home, databasePath)) throw new ActionError("actions.scope_mismatch", "Project database belongs to another account", { text_key: "workbench.cli.protocol-account-mismatch" });
    }
  }
  const homeDatabase = databaseInHome(home, databasePath);
  if (storage.status === "missing") {
    throw new ActionError("actions.missing", "Project database missing", { text_key: "workbench.cli.protocol-db-missing", text_args: { path: databasePath } });
  }
  const input = readCliJsonPayload(args);
  let localHost = options.localHost;
  const ownsLocalHost = !options.localHost;
  let reference = molisWorkHostProjectReference({
    databasePath,
    projectId: String(input.project_id ?? cliFlagValue(args, "--project-id") ?? named?.project_id ?? `database:${databasePath}`),
  });
  let homeProject = false;
  const fallback = () => {
    if (!allowLocalFallback && homeDatabase) throw new ActionError("actions.service_unavailable", "Project Host disconnected", { text_key: "workbench.cli.protocol-host-disconnected" });
    if (homeProject || homeDatabase) ensureHomeStorageOwner(localHost ??= createMolisWorkLocalHost({ homeDirectory: home }), home, preflightMemoryHome);
    return bindStandaloneReviewActions(localHost ??= createMolisWorkLocalHost(), reference, options.signal);
  };
  try {
    return await withCallId(newCallId(), async () => {
      const project = options.localHost && !options.actionServiceUrl ? undefined : catalogManagementProject(home, databasePath);
      homeProject = Boolean(project);
      if (connected && !project && !allowLocalFallback) throw new ActionError("actions.scope_mismatch", "Unregistered project database", { text_key: "workbench.cli.protocol-unregistered" });
      if (project && project.project_id !== reference.project_id) throw new ActionError("actions.scope_mismatch", "Project database mismatch", { text_key: "workbench.cli.protocol-project-mismatch" });
      if (project) reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
      const actions = project ? residentManagementActions({ home, databasePath: project.database_path, projectId: project.project_id,
        origin, controlToken: connected?.controlToken, signal: options.signal, fallback,
        uncertain: stage => cliText(stage === "interrupted" ? "workbench.cli.management-interrupted" : "workbench.cli.management-incomplete") }) : fallback();
      return dispatchCliProjectCommand(actions, args, input);
    });
  } finally { if (ownsLocalHost) await localHost?.close(); }
}

/**
 * `--project <id|name>` (BLIND-15): the Home's catalog names the project's library, so nobody types its path. An id is taken before a name;
 * a name that several projects share is refused with each of their ids, for the person to pick one.
 */
function catalogProjectNamed(home: string, wanted: string): { readonly project_id: string; readonly database_path: string } {
  const projects = catalogManagementProjects(home);
  const byId = projects.find(project => project.project_id === wanted);
  const matches = byId ? [byId] : projects.filter(project => project.display_name === wanted);
  if (matches.length === 0) throw new ActionError("actions.missing", "Project not found", { text_key: "workbench.cli.protocol-project-unknown", text_args: { project: wanted } });
  if (matches.length > 1) {
    throw new ActionError("actions.subject_ambiguous", "Ambiguous project name", { text_key: "workbench.cli.protocol-project-ambiguous", text_args: { project: wanted, candidates: listArg(matches.map(project => project.project_id)) } });
  }
  return { project_id: matches[0]!.project_id, database_path: matches[0]!.database_path };
}

const sameFile = (a: string, b: string) => existsSync(a) && existsSync(b) ? realpathSync(a) === realpathSync(b) : path.resolve(a) === path.resolve(b);

/** Resolve the existing ancestor too: an alias outside Home can still name a Home database that does not exist yet. */
function databaseInHome(home: string, database: string): boolean {
  const suffix: string[] = [];
  let ancestor = database;
  while (!existsSync(ancestor)) {
    suffix.unshift(path.basename(ancestor));
    ancestor = path.dirname(ancestor);
  }
  const target = path.resolve(realpathSync(ancestor), ...suffix);
  const root = resolveHomeDirectory(home);
  const relative = path.relative(root, target);
  return relative === "" || relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

// ── CLI locale scope & top-level entrypoints ─────────────────────────────────────────────────────────────────────────

/** Read the saved Home language without creating a Home or a watcher. An inaccessible file falls back to the default. */
function readHomeCliLocale(homeDirectory: string | undefined, args: readonly string[]): WebLocale | null {
  const flagHome = cliFlagValue([...args], "--home");
  const candidate = homeDirectory
    ?? (flagHome && !flagHome.startsWith("--") ? flagHome : undefined)
    ?? process.env.MOLIS_WORK_HOME
    ?? (process.env.MOLIS_WORK_TEST ? undefined : (() => { try { return resolveConfiguredHome(); } catch { return undefined; } })());
  if (!candidate) return null;
  try {
    const raw = readFileSync(join(candidate, UI_LOCALE_RELATIVE_PATH), "utf8");
    const { locale } = UI_LOCALE_FILE.parse(JSON.parse(raw));
    return isWebLocale(locale) ? locale : null;
  } catch {
    return null;
  }
}

function resolveLocalCliLocale(homeDirectory: string | undefined, args: readonly string[] = []): WebLocale {
  // The language named for this command, then the one the person uses in the app, and only then the terminal's.
  const named = parseCliLocale(process.env.MOLIS_WORK_LOCALE, WEB_LOCALES);
  if (isWebLocale(named)) return named;
  const terminal = resolveEnvCliLocale(WEB_LOCALES);
  return readHomeCliLocale(homeDirectory, args) ?? (isWebLocale(terminal) ? terminal : DEFAULT_WEB_LOCALE);
}

function createLocalCliText(locale: WebLocale): CliTextFn {
  return (key, values) => readWorkbenchText(key, locale, values ? textArgs(values) : undefined);
}

function runWithLocalCliLocale<T>(homeDirectory: string | undefined, args: readonly string[], run: (locale: WebLocale) => T): T {
  const locale = resolveLocalCliLocale(homeDirectory, args);
  // Installer and service receipts use the Host reader, while the CLI labels use cliText.
  return runWithLocale(locale, () => withCliText(createLocalCliText(locale), () => run(locale)));
}

/**
 * A work-assets restore, or a read of one, as the command line prints it: its warnings in the words of the destination Home's language (the
 * language the environment or that Home names), resolved only here, at the last boundary (decision 97).
 */
export function workAssetsForCli<R extends { readonly warnings: readonly WorkAssetRestoreWarning[] }>(destination: string, run: () => Promise<R>): Promise<Omit<R, "warnings"> & { warnings: string[] }> {
  return runWithLocalCliLocale(destination, [], async () => {
    const result = await run();
    return { ...result, warnings: result.warnings.map(warning => cliText(warning.key, warning.args)) };
  });
}

export function runV1Cli(args: string[], options: V1CliOptions = {}): Promise<number> {
  return runWithLocalCliLocale(options.homeDirectory, args, () => runV1CliScoped(args, options));
}

export interface LocalCliOptions {
  defaultSourceDirectory(): string;
  withCatalog: LocalWebCatalogRunner;
  runPlugin: CliCommandPorts["plugin"];
}

export function runLocalCli(args: string[], options: LocalCliOptions): Promise<number> {
  return runWithLocalCliLocale(undefined, args, () => dispatchCli(args, {
    home: runHomeCommand,
    plugin: options.runPlugin,
    install: installArgs => runLocalInstallCli(installArgs, options.defaultSourceDirectory),
    service: runLocalServiceCli,
    uninstall: uninstallArgs => runLocalUninstallCli(uninstallArgs),
    v1: projectArgs => runV1CliScoped(projectArgs, {}),
  }));
}
