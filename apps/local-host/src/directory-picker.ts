import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { hostChildEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";

const run = promisify(execFile);

/** What the Workspace form can show after the system folder window closes. */
type DirectoryPickResult =
  | { status: "picked"; path: string }
  | { status: "cancelled" }
  | { status: "busy" }
  | { status: "unavailable"; message: string };

export interface DirectoryPickerCommandResult {
  stdout: string;
  stderr: string;
  code: number;
  missing?: boolean;
  timedOut?: boolean;
}

type DirectoryPickerRun = (
  command: string,
  args: readonly string[],
  signal?: AbortSignal,
) => Promise<DirectoryPickerCommandResult>;

const defaultPrompt = () => readWorkbenchText("workbench.directory-picker.prompt");
const openFailed = () => readWorkbenchText("workbench.directory-picker.open-failed");
const notADirectory = () => readWorkbenchText("workbench.directory-picker.not-a-directory");
const timedOut = () => readWorkbenchText("workbench.directory-picker.timed-out");

function dialogCommand(prompt = defaultPrompt()): { command: string; args: string[] } | null {
  if (process.platform === "darwin") {
    const script = ["on run argv", "try", "POSIX path of (choose folder with prompt (item 1 of argv) default location (path to home folder))",
      "on error number -128", '""', "end try", "end run"].join("\n");
    return { command: "osascript", args: ["-e", script, prompt] };
  }
  if (process.platform === "linux") {
    return { command: "zenity", args: ["--file-selection", "--directory", "--title", prompt] };
  }
  if (process.platform === "win32") {
    const script = [
      "Add-Type -AssemblyName System.Windows.Forms",
      "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
      `$dialog.Description = '${prompt.replaceAll("'", "''")}'`,
      "$dialog.UseDescriptionForTitle = $true",
      "if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.SelectedPath }",
    ].join("\n");
    return { command: "powershell.exe", args: ["-NoProfile", "-STA", "-Command", script] };
  }
  return null;
}

/** osascript and zenity emit one terminated path. On Unix, embedded line breaks, spaces and backslashes are filename bytes. */
function cleanPickedPath(raw: string): string | null {
  const line = process.platform === "win32" ? raw.replace(/\r?\n$/u, "") : raw.replace(/\n$/u, "");
  if (!line || line.includes("\0") || !path.isAbsolute(line)) return null;
  const root = path.parse(line).root;
  return root + line.slice(root.length).replace(process.platform === "win32" ? /[\\/]+$/u : /\/+$/u, "");
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The process boundary shared by the default picker and its real child-process regressions. Waits until cancelled unless caller passes an explicit timeoutMs (D8). */
export async function runDirectoryPickerCommand(command: string, args: readonly string[], timeoutMs?: number, signal?: AbortSignal): Promise<DirectoryPickerCommandResult> {
  try {
    const { stdout, stderr } = await run(command, args, {
      encoding: "utf8", signal, env: hostChildEnvironment(process.env), shell: false,
      ...(timeoutMs !== undefined ? { timeout: timeoutMs } : {}),
      windowsHide: false,
    });
    return { stdout: text(stdout), stderr: text(stderr), code: 0 };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & {
      stdout?: string;
      stderr?: string;
      code?: number | string;
      killed?: boolean;
      signal?: NodeJS.Signals;
    };
    if (failure.code === "ENOENT") return { stdout: "", stderr: "", code: 1, missing: true };
    if (failure.killed || failure.signal === "SIGTERM" || failure.code === "ETIMEDOUT") {
      return { stdout: "", stderr: "", code: 1, timedOut: true };
    }
    return {
      stdout: text(failure.stdout),
      stderr: text(failure.stderr),
      code: typeof failure.code === "number" ? failure.code : 1,
    };
  }
}

export function createDirectoryPicker(run: DirectoryPickerRun = (command, args, signal) => runDirectoryPickerCommand(command, args, undefined, signal), commandFor: typeof dialogCommand = dialogCommand) {
  let pending: Promise<DirectoryPickResult> | null = null;
  const open = async (prompt?: string, signal?: AbortSignal): Promise<DirectoryPickResult> => {
    signal?.throwIfAborted();
    const command = commandFor(prompt);
    if (!command) return { status: "unavailable", message: openFailed() };
    const result = await run(command.command, command.args, signal);
    signal?.throwIfAborted();
    if (result.missing) return { status: "unavailable", message: openFailed() };
    if (result.timedOut) return { status: "unavailable", message: timedOut() };
    if (!result.stdout.trim()) {
      return result.code === 0 || result.code === 1
        ? { status: "cancelled" }
        : { status: "unavailable", message: openFailed() };
    }
    const picked = cleanPickedPath(result.stdout);
    if (!picked) return { status: "unavailable", message: notADirectory() };
    try {
      if (!statSync(picked).isDirectory()) return { status: "unavailable", message: notADirectory() };
    } catch {
      return { status: "unavailable", message: notADirectory() };
    }
    return { status: "picked", path: picked };
  };
  return {
    pick(prompt?: string, signal?: AbortSignal): Promise<DirectoryPickResult> {
      if (pending) return Promise.resolve({ status: "busy" });
      const task = open(prompt, signal).finally(() => {
        pending = null;
      });
      pending = task;
      return task;
    },
  };
}

const shared = createDirectoryPicker();

/** One system folder window for this host process. */
export function pickLocalDirectory(prompt?: string, signal?: AbortSignal): Promise<DirectoryPickResult> {
  return shared.pick(prompt, signal);
}
