import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { promisify } from "node:util";
import { hostChildEnvironment, isForbiddenDeclaredEnvKey } from "@molis-ai/molis-work-contracts/platform/local-process";
import type { PluginMcpStdioDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { BUILTIN_LANGUAGE_SERVERS, languageServerSettings, type LanguageServerSpec } from "@molis-ai/molis-work-service-code-intelligence";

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
      encoding: "utf8",
      signal,
      env: hostChildEnvironment(process.env),
      shell: false,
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

export function createDirectoryPicker(runPicker: DirectoryPickerRun = (command, args, signal) => runDirectoryPickerCommand(command, args, undefined, signal), commandFor: typeof dialogCommand = dialogCommand) {
  let pending: Promise<DirectoryPickResult> | null = null;
  const open = async (prompt?: string, signal?: AbortSignal): Promise<DirectoryPickResult> => {
    signal?.throwIfAborted();
    const command = commandFor(prompt);
    if (!command) return { status: "unavailable", message: openFailed() };
    const result = await runPicker(command.command, command.args, signal);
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

/**
 * The language servers the person configured for code intelligence, from `<Home>/language-servers.json`.
 *
 * R8 catalog data: the optional Home configuration and managed installation directory are shared by all consumers.
 * Without the file, the built-in language service catalog applies.
 * A file that is there but unreadable or invalid is an error, not a silent "no servers" — a typo in a command should be
 * visible at start, not leave a file type without intelligence forever.
 */
export function codeIntelligenceConfig(homeDirectory: string | undefined): {
  readonly servers: readonly LanguageServerSpec[];
  readonly downloadsAllowed: boolean;
  readonly registry?: string;
  readonly toolsRoot: string;
  /** Set when the optional file exists but cannot be used; the Agent still starts and the symbol tool reports this. */
  readonly problem?: string;
} | undefined {
  if (homeDirectory === undefined) return undefined;
  const file = path.join(homeDirectory, "language-servers.json");
  const toolsRoot = path.join(homeDirectory, "tools", "language-servers");
  // Without the person's file, the built-in servers found on this machine still answer (A4); nothing is downloaded.
  if (!existsSync(file)) return { servers: BUILTIN_LANGUAGE_SERVERS, downloadsAllowed: false, toolsRoot };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
    const settings = languageServerSettings(parsed);
    return {
      // The person's entries first: theirs win for an extension they name.
      servers: [...settings.servers, ...BUILTIN_LANGUAGE_SERVERS],
      downloadsAllowed: settings.downloads,
      // The isolated tools root belongs to this Home, never to a project or a global prefix (Q5).
      toolsRoot,
      ...(settings.registry === undefined ? {} : { registry: settings.registry }),
    };
  } catch {
    /*
     * The file is optional and hand-written: a typo in it disables code intelligence and says why, but must not stop the
     * whole Agent Host — every other action would be unavailable until the person found and fixed it.
     */
    // The readiness port takes display text. Never echo a parser exception containing the file's contents.
    const problem = isRecord(parsed) && parsed.downloads === "allow" && parsed.registry === undefined
      ? readWorkbenchText("workbench.language-server.error.download-source")
      : readWorkbenchText("workbench.language-server.error.settings-invalid");
    return { servers: [], downloadsAllowed: false, toolsRoot, problem };
  }
}

/** What a stdio server is started with: the connection's app credentials, the service origin, and a user token when it has one. */
interface LocalMcpLaunchInput { client_id: string; client_secret: string; origin: string; access_token?: string | null }
export interface StdioMcpLaunch {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** A fresh, empty directory made for this launch alone. */
  cwd: string;
  /** Removes `cwd`; call it once the child has been closed. Calling it again does nothing. */
  cleanup(): void;
}

/**
 * Network settings that make the child able to reach its service from this machine (a required proxy, a company CA). They are the
 * user's own configuration, passed through unchanged. Everything else in the Host's environment (model keys, `GITHUB_TOKEN`, the
 * encryption key, `NODE_OPTIONS`, ...) stays with the Host.
 */
const NETWORK_VARIABLES = [
  "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
] as const;

/**
 * How a declared local stdio MCP server starts (D3 A): the package the method names, pinned in apps/local-host/package.json and
 * pnpm-lock.yaml (only a package the Host depends on resolves), run by the Host's own Node (no `npx`, so nothing is fetched or
 * updated at run time). The transport adds the MCP SDK's small safe default set (HOME, PATH, USER, ...); this adds the variables the
 * method declares for the connection's credentials and the network settings above, nothing else. A package may load
 * `<working directory>/.env` (the Feishu/Lark one calls `dotenv.config()`), and one that looks the proxy up again for each request
 * would let a `HTTP_PROXY` written there decide where the app secret goes. So the working directory is a new empty directory for each
 * launch (readable and writable by this user only), never one that other programs share such as the temp directory itself
 * (`tests/lark-mcp-launch.test.ts` shows both halves: the package honours a `.env` in its directory, and this one has none).
 */
export function stdioMcpLaunch(declaration: PluginMcpStdioDeclaration, input: LocalMcpLaunchInput): StdioMcpLaunch {
  const entry = createRequire(import.meta.url).resolve(`${declaration.package}/${declaration.entry}`);
  const env: Record<string, string> = {};
  for (const name of NETWORK_VARIABLES) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  for (const [name, template] of Object.entries(declaration.environment)) {
    // C-06 defense-in-depth: never let a declaration override user network/proxy/CA/TLS, startup-injection, SHELL, or MOLIS_WORK_* variables.
    if (isForbiddenDeclaredEnvKey(name) || NETWORK_VARIABLES.some(variable => variable.toUpperCase() === name.toUpperCase())) {
      throw new Error(`Refused forbidden stdio MCP environment variable: ${name}`);
    }
    const value = typeof template === "string" ? template : input.access_token ? template.with_token : template.without_token;
    if (!input.access_token && value.includes("{access_token}")) continue;
    env[name] = value.replace(/\{(\w+)\}/gu, (_, field: keyof LocalMcpLaunchInput) => input[field] ?? "");
  }
  const cwd = mkdtempSync(join(tmpdir(), "molis-stdio-mcp-"));
  return { command: process.execPath, args: [entry, ...declaration.args], env, cwd, cleanup: () => rmSync(cwd, { recursive: true, force: true }) };
}
