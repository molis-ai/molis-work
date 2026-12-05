import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { hostLog } from "./host-log.js";

/**
 * The local MCP programs this Home's Host has running, each as a process group of its own (POSIX): written when one starts, taken out once
 * its whole group has ended. A Host that crashed or was killed leaves its rows, and the next Host of the Home ends those groups (C-09).
 * The file sits in the Home's own connectors directory, readable and writable only by this account; one Host holds a Home at a time (C-12).
 */
export interface McpProcessGroup { readonly pid: number; readonly command: string; readonly args: readonly string[] }

const GRACE_MS = 2_000;
const run = promisify(execFile);
const ledgerPath = (home: string) => join(home, "connectors", "mcp-process-groups.json");

function read(home: string): McpProcessGroup[] {
  try {
    const rows: unknown = JSON.parse(readFileSync(ledgerPath(home), "utf8"));
    return Array.isArray(rows) ? rows.filter((row): row is McpProcessGroup => Number.isInteger(row?.pid) && row.pid > 1 && typeof row.command === "string"
      && Array.isArray(row.args) && row.args.every((arg: unknown) => typeof arg === "string")) : [];
  } catch { return []; }
}

function write(home: string, rows: readonly McpProcessGroup[]): void {
  const file = ledgerPath(home), temp = `${file}.${process.pid}.tmp`;
  mkdirSync(join(home, "connectors"), { recursive: true, mode: 0o700 });
  writeFileSync(temp, JSON.stringify(rows), { mode: 0o600 });
  renameSync(temp, file);
}

/** A group this Host started: kept until {@link forgetMcpProcessGroup}. A ledger that cannot be written only loses the crash cleanup. */
export function rememberMcpProcessGroup(home: string, group: McpProcessGroup): void {
  try { write(home, [...read(home).filter(row => row.pid !== group.pid), group]); }
  catch (error) { hostLog.warn("connections", "mcp_process_group_record_failed", error); }
}

/** The group has ended (or the Host has done all it does to end it). */
export function forgetMcpProcessGroup(home: string, pid: number): void {
  try {
    const rows = read(home), left = rows.filter(row => row.pid !== pid);
    if (left.length !== rows.length) write(home, left);
  } catch (error) { hostLog.warn("connections", "mcp_process_group_record_failed", error); }
}

/**
 * Takes the rows an earlier Host of this Home left and ends each group still there whose leader is the program it started: the leader's
 * pid is the group's id and its command line is that program's (`ps` shows a script as its interpreter and the script, so the command's
 * name and the arguments are matched, not the whole line). A group whose leader is gone, or whose id now belongs to something else, is
 * left alone. The rows are taken synchronously, before this Host starts any program of its own.
 */
export function endLeftoverMcpProcessGroups(home: string): Promise<void> {
  if (process.platform === "win32") return Promise.resolve();
  const rows = read(home);
  if (!rows.length) return Promise.resolve();
  forgetAll(home);
  return Promise.all(rows.map(row => endIfOurs(row).catch(error => hostLog.warn("connections", "mcp_process_group_cleanup_failed", error)))).then(() => undefined);
}

function forgetAll(home: string): void {
  try { write(home, []); } catch (error) { hostLog.warn("connections", "mcp_process_group_record_failed", error); }
}

/** Whether `line` (a `ps` command line) is the program `row` started. */
function isLeftoverLeader(row: McpProcessGroup, line: string): boolean {
  const name = row.command.split("/").pop() ?? row.command, args = row.args.join(" ");
  const words = line.trim().split(/\s+/u);
  return words.some(word => (word.split("/").pop() ?? word) === name) && (args ? line.trimEnd().endsWith(` ${args}`) : true);
}

async function endIfOurs(row: McpProcessGroup): Promise<void> {
  let listed: string;
  try { listed = (await run("ps", ["-ww", "-o", "pgid=,command=", "-p", String(row.pid)], { encoding: "utf8" })).stdout; }
  catch { return; /* not running */ }
  const match = /^\s*(\d+)\s+(.*)$/su.exec(listed.trim());
  if (!match || Number(match[1]) !== row.pid || !isLeftoverLeader(row, match[2] ?? "")) return;
  if (!signalGroup(row.pid, "SIGTERM")) return;
  const deadline = Date.now() + GRACE_MS;
  while (Date.now() < deadline && groupRunning(row.pid)) await new Promise(resolve => setTimeout(resolve, 100).unref());
  if (groupRunning(row.pid)) signalGroup(row.pid, "SIGKILL");
}

function groupRunning(pid: number): boolean {
  try { process.kill(-pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}
function signalGroup(pid: number, name: NodeJS.Signals): boolean {
  try { process.kill(-pid, name); return true; } catch { return false; }
}
