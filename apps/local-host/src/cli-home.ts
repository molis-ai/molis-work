import { cliText, printCliJson, printCliLine } from "@molis-ai/molis-work-app-cli";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { createHomeSnapshot, homeRestoreErrors, homeSnapshotErrors, listRestoredOriginals, recoverHomeRestore, removeRestoredOriginals, restoreHomeSnapshot,
  type HomeRestoreOriginals, type HomeRestoreResult } from "./home-backup.js";
import { requestResidentHomeSnapshot } from "./home-maintenance-gateway.js";

function homeUsage(): string {
  return "molis-work home snapshot --to DIRECTORY [--home PATH] [--json]\n"
    + "molis-work home restore --from DIRECTORY [--home PATH] [--json]\n"
    + "molis-work home restore --recover [--home PATH] [--json]\n"
    + "molis-work home originals [--remove NAME] [--home PATH] [--json]\n\n"
    + cliText("workbench.cli.home-help");
}

const ALLOWED = { snapshot: ["--home", "--to", "--json"], restore: ["--home", "--from", "--recover", "--json"], originals: ["--home", "--remove", "--json"] } as const;
const SWITCHES = new Set(["--json", "--recover"]);

function flags(args: string[], operation: keyof typeof ALLOWED): Map<string, string | true> {
  const allowed: readonly string[] = ALLOWED[operation];
  const values = new Map<string, string | true>();
  for (let at = 1; at < args.length; at += 1) {
    const name = args[at]!;
    if (!allowed.includes(name) || values.has(name)) throw homeSnapshotErrors.invalid(cliText("workbench.cli.home-bad-flag", { flag: name }));
    if (SWITCHES.has(name)) values.set(name, true);
    else {
      const value = args[++at];
      if (typeof value !== "string" || !value.trim() || value.startsWith("--"))
        throw homeSnapshotErrors.invalid(cliText("workbench.cli.home-empty-path", { flag: name }));
      values.set(name, value);
    }
  }
  return values;
}

/** Whole megabytes, rounded up, so a few bytes never read as nothing. */
const megabytes = (bytes: number) => Math.ceil(bytes / (1024 * 1024));
const originalsName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

function restoredMessage(result: HomeRestoreResult): string {
  if (result.status === "no_recovery") return cliText("workbench.cli.home-rs-none");
  const action = cliText(result.status === "restored" ? "workbench.cli.home-rs-done" : "workbench.cli.home-rs-final");
  return `${action}\n${cliText("workbench.cli.home-rs-originals", { path: result.originals_directory, size: megabytes(result.originals_bytes),
    name: originalsName(result.originals_directory) })}`;
}

function originalsMessage(items: readonly HomeRestoreOriginals[]): string {
  if (!items.length) return cliText("workbench.cli.home-og-none");
  return items.map(item => cliText("workbench.cli.home-og-item", { path: item.path, size: megabytes(item.bytes), name: item.name })).join("\n");
}

/** Closed arguments fail before acquiring a Home. */
export async function runHomeCommand(args: string[]): Promise<number> {
  if (!args.length || args[0] === "--help" || args[0] === "-h" || ["snapshot", "restore", "originals"].includes(args[0]!) && args.length === 2 && args[1] === "--help") {
    printCliLine(homeUsage()); return 0;
  }
  const operation = args[0];
  if (operation !== "snapshot" && operation !== "restore" && operation !== "originals") throw homeSnapshotErrors.invalid(cliText("workbench.cli.unknown-op", { group: "Home", operation: String(operation ?? "") }));
  const values = flags(args, operation), home = values.get("--home"), destination = values.get("--to"), source = values.get("--from");
  if (operation === "snapshot" && typeof destination !== "string") throw homeSnapshotErrors.invalid(cliText("workbench.cli.home-need-flag", { command: "home snapshot", flag: "--to" }));
  if (operation === "restore" && (typeof source === "string") === values.has("--recover")) throw homeRestoreErrors.invalid(cliText("workbench.cli.home-one-of", { command: "home restore", options: "--from / --recover" }));
  const abort = new AbortController(), cancelled = () => abort.abort(new Error(cliText("workbench.cli.home-cancelled")));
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
        const items = listRestoredOriginals(options);
        if (values.has("--json")) printCliJson({ originals: items }); else printCliLine(originalsMessage(items));
      }
    } else if (operation === "snapshot") {
      const online = await requestResidentHomeSnapshot({ ...options, destination: destination as string });
      const result = online ?? await createHomeSnapshot({ ...options, destination: destination as string });
      if (values.has("--json")) printCliJson(result);
      else printCliLine(`${cliText("workbench.cli.home-snap-saved", { path: result.snapshot_directory })}\n${cliText("workbench.cli.home-snap-detail", { files: result.files, databases: result.databases })}`);
    } else {
      // Said before anything moves: a restore takes the Home back to the snapshot, later changes included (user decision 2026-12-01).
      if (!values.has("--recover") && !values.has("--json")) printCliLine(cliText("workbench.cli.home-rs-notice"));
      const result = values.has("--recover") ? await recoverHomeRestore(options)
        : await restoreHomeSnapshot({ ...options, source: source as string });
      if (values.has("--json")) printCliJson(result); else printCliLine(restoredMessage(result));
    }
    return 0;
  } catch (error) {
    if (!values.has("--json") || !(error instanceof ActionError)) throw error;
    process.stderr.write(
      JSON.stringify({ error: { code: error.code, kind: error.kind, message: error.message } }) +
        "\n",
    );
    return 1;
  } finally {
    process.off("SIGINT", cancelled);
    process.off("SIGTERM", cancelled);
  }
}
