import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { hostChildEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import { hostLog } from "@molis-ai/molis-work-host-base";

/**
 * The local MCP programs a Host of this Home has running, each as a process group of its own (POSIX). Each Host keeps its own ledger file
 * in the Home's `connectors/mcp-process-groups/`, named by the Host's pid and start time, so two Hosts of one Home (a second start before
 * the single-instance check, the CLI's local fallback, a test) never rewrite each other's rows. A row is written when a program starts and
 * taken out once its whole group has ended. A Host that crashed or was killed leaves its file, and the Host that next takes the Home's
 * lock ends those groups (C-09): only files whose Host is no longer running (its pid gone, or now a process started at another time), and
 * in them only groups still led by the program that was started then. The files are readable and writable only by this account.
 */
export interface McpProcessGroup { readonly pid: number; readonly started: string; readonly command: string; readonly args: readonly string[] }
interface HostIdentity { readonly pid: number; readonly started: string }

const PROCESS_GROUP_GRACE_MS = 2_000;
const run = promisify(execFile);
const ledgerDirectory = (home: string) => join(home, "connectors", "mcp-process-groups");

/** When a process started, as `ps` shows it (`lstart`, whitespace collapsed); null when it is not running. Paired with the pid it names one process. */
async function startedAt(pid: number): Promise<string | null> {
  try { return (await run("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: hostChildEnvironment(process.env), shell: false })).stdout.trim().replace(/\s+/gu, " ") || null; }
  catch { return null; }
}

let self: Promise<HostIdentity | null> | undefined;
const thisHost = () => self ??= startedAt(process.pid).then(started => started ? { pid: process.pid, started } : null);
/** This process's rows, per Home: written whole to this Host's own file after every change. */
const mine = new Map<string, Map<number, McpProcessGroup>>();

const fileOf = (home: string, host: HostIdentity) => join(ledgerDirectory(home), `${host.pid}-${host.started.replace(/[^0-9A-Za-z]+/gu, "-")}.json`);

function writeMine(home: string, host: HostIdentity): void {
  const rows = [...mine.get(home)?.values() ?? []], file = fileOf(home, host);
  if (!rows.length) { rmSync(file, { force: true }); return; }
  const temp = `${file}.tmp`;
  mkdirSync(ledgerDirectory(home), { recursive: true, mode: 0o700 });
  writeFileSync(temp, JSON.stringify({ host, groups: rows }), { mode: 0o600 });
  renameSync(temp, file);
}

/**
 * A group this Host started, kept until {@link forgetMcpProcessGroup}; the transport waits for it before forgetting. A ledger that cannot
 * be written, or a start time `ps` cannot tell, only loses the crash cleanup of that group.
 */
export async function rememberMcpProcessGroup(home: string, group: Omit<McpProcessGroup, "started">): Promise<void> {
  try {
    const [host, started] = await Promise.all([thisHost(), startedAt(group.pid)]);
    if (!host || !started) return;
    let rows = mine.get(home);
    if (!rows) mine.set(home, rows = new Map());
    rows.set(group.pid, { ...group, started });
    writeMine(home, host);
  } catch (error) { hostLog.warn("connections", "mcp_process_group_record_failed", error); }
}

/** The group has ended (or the Host has done all it does to end it). */
export async function forgetMcpProcessGroup(home: string, pid: number): Promise<void> {
  try {
    const host = await thisHost(), rows = mine.get(home);
    if (!host || !rows?.delete(pid)) return;
    if (!rows.size) mine.delete(home);
    writeMine(home, host);
  } catch (error) { hostLog.warn("connections", "mcp_process_group_record_failed", error); }
}

function readLedger(file: string): { host: HostIdentity; groups: McpProcessGroup[] } | null {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as { host?: Partial<HostIdentity>; groups?: unknown };
    const host = value?.host;
    if (!host || !Number.isInteger(host.pid) || typeof host.started !== "string" || !Array.isArray(value.groups)) return null;
    const groups = value.groups.filter((row): row is McpProcessGroup => Number.isInteger(row?.pid) && row.pid > 1 && typeof row.started === "string"
      && typeof row.command === "string" && Array.isArray(row.args) && row.args.every((arg: unknown) => typeof arg === "string"));
    return { host: { pid: host.pid as number, started: host.started }, groups };
  } catch { return null; }
}

/**
 * Called by the Host that has just taken the Home's lock (`acquireHomeOwner`). Takes each ledger file whose Host is no longer
 * running and ends each group in it still led by the program it started: the leader still has the recorded start time, its pid is the
 * group's id, and its command line is that program's (`ps` shows a script as its interpreter and the script, so the command's name and
 * the arguments are matched, not the whole line). A file whose Host still runs is left as it is; a group whose leader is gone, or whose
 * id now belongs to another process, is left alone.
 */
export async function endLeftoverMcpProcessGroups(home: string): Promise<void> {
  if (process.platform === "win32") return;
  let names: string[];
  try { names = readdirSync(ledgerDirectory(home)).filter(name => name.endsWith(".json")); } catch { return; }
  await Promise.all(names.map(async name => {
    const file = join(ledgerDirectory(home), name), ledger = readLedger(file);
    if (ledger && await startedAt(ledger.host.pid) === ledger.host.started) return; // its Host still runs: the rows are its own
    // Taking the file is what claims its rows: of two Hosts that read it, only the one whose removal succeeds ends the groups.
    try { rmSync(file); } catch { return; }
    await Promise.all((ledger?.groups ?? []).map(row => endIfOurs(row).catch(error => hostLog.warn("connections", "mcp_process_group_cleanup_failed", error))));
  }));
}

/** Whether `line` (a `ps` command line) is the program `row` started. */
function isLeftoverLeader(row: McpProcessGroup, line: string): boolean {
  const name = row.command.split("/").pop() ?? row.command, args = row.args.join(" ");
  const words = line.trim().split(/\s+/u);
  return words.some(word => (word.split("/").pop() ?? word) === name) && (args ? line.trimEnd().endsWith(` ${args}`) : true);
}

async function endIfOurs(row: McpProcessGroup): Promise<void> {
  if (await startedAt(row.pid) !== row.started) return;
  let listed: string;
  try { listed = (await run("ps", ["-ww", "-o", "pgid=,command=", "-p", String(row.pid)], { encoding: "utf8", env: hostChildEnvironment(process.env), shell: false })).stdout; }
  catch { return; /* not running */ }
  const match = /^\s*(\d+)\s+(.*)$/su.exec(listed.trim());
  if (!match || Number(match[1]) !== row.pid || !isLeftoverLeader(row, match[2] ?? "")) return;
  if (!signalGroup(row.pid, "SIGTERM")) return;
  const deadline = Date.now() + PROCESS_GROUP_GRACE_MS;
  while (Date.now() < deadline && groupRunning(row.pid)) await new Promise(resolve => setTimeout(resolve, 100).unref());
  if (groupRunning(row.pid)) signalGroup(row.pid, "SIGKILL");
}

function groupRunning(pid: number): boolean {
  try { process.kill(-pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}
function signalGroup(pid: number, name: NodeJS.Signals): boolean {
  try { process.kill(-pid, name); return true; } catch { return false; }
}
