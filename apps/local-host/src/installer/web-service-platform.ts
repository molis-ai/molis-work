import { readTextOrNull } from "../file-reads.js";
import { unboundConfirmation, type ConfirmationAuthority } from "./confirmation-authority.js";
import { installerErrors } from "./errors.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { type ActionErrorText, type ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostChildEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import { DEFAULT_HOST_PORT, loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import { escapeHtml, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { SERVICE_LABEL, type MolisWorkWebServiceManagerOptions, type MolisWorkWebServiceState, type MolisWorkWebServiceDetection, type WebServiceReceipt } from "./web-service-contract.js";
import { actionGatewayHomeId } from "../action-gateway.js";
import { readHostEndpoint, selectAvailableHostPort } from "../host-endpoint.js";
import { resolveConfiguredHome } from "../product-home.js";
import { WEB_CONTROL_TOKEN_RELATIVE_PATH, webHealthProof } from "../web-control-token.js";
const execFileAsync = promisify(execFile);

export class WebServiceEnvironment {
  readonly homeDirectory: string;
  readonly userHomeDirectory: string;
  readonly plistPath: string;
  readonly receiptPath: string;
  readonly stdoutLog: string;
  readonly stderrLog: string;
  readonly platform: NodeJS.Platform;
  readonly uid: number;
  readonly nodeExecutablePath: string;
  readonly runCommand: NonNullable<MolisWorkWebServiceManagerOptions["runCommand"]>;
  readonly healthCheck: NonNullable<MolisWorkWebServiceManagerOptions["healthCheck"]>;
  readonly portCheck: NonNullable<MolisWorkWebServiceManagerOptions["portCheck"]>;
  readonly transitionDelayMilliseconds: number;
  constructor(options: MolisWorkWebServiceManagerOptions = {}) {
    this.homeDirectory = resolveConfiguredHome(options.homeDirectory);
    this.userHomeDirectory = path.resolve(
      options.userHomeDirectory
        ?? (options.homeDirectory || process.env.MOLIS_WORK_HOME ? path.dirname(this.homeDirectory) : os.homedir()),
    );
    this.platform = options.platform ?? process.platform;
    this.uid = options.uid ?? (typeof process.getuid === "function" ? process.getuid() : 0);
    this.nodeExecutablePath = path.resolve(options.nodeExecutablePath ?? process.execPath);
    this.plistPath = path.join(this.userHomeDirectory, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`);
    this.receiptPath = path.join(this.homeDirectory, "config", "web-service.json");
    this.stdoutLog = path.join(this.homeDirectory, "logs", "web-service.log");
    this.stderrLog = path.join(this.homeDirectory, "logs", "web-service.error.log");
    this.runCommand = options.runCommand ?? runCommand;
    this.healthCheck = options.healthCheck ?? (expectedProcessId => molisWorkWebHealthCheck(this.homeDirectory, expectedProcessId));
    this.portCheck = options.portCheck ?? molisWorkWebPortCheck;
    this.transitionDelayMilliseconds = Math.max(0, options.transitionDelayMilliseconds ?? 250);
  }
  command(): string[] {
    return [path.join(this.homeDirectory, "bin", "molis-work-web"), "--home", this.homeDirectory];
  }

  plistSource(): string {
    const args = this.command().map((value) => `      <string>${escapeHtml(value)}</string>`).join("\n");
    const servicePath = [
      path.dirname(this.nodeExecutablePath),
      path.join(this.userHomeDirectory, ".local", "bin"),
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
    ].filter((value, index, all) => all.indexOf(value) === index).join(":");
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${SERVICE_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${escapeHtml(servicePath)}</string>
  </dict>
  <key>StandardOutPath</key><string>${escapeHtml(this.stdoutLog)}</string>
  <key>StandardErrorPath</key><string>${escapeHtml(this.stderrLog)}</string>
</dict>
</plist>
`;
  }

  async launchctl(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    return this.runCommand("/bin/launchctl", args);
  }

  domainTarget(): string { return `gui/${this.uid}`; }

  serviceTarget(): string { return `${this.domainTarget()}/${SERVICE_LABEL}`; }

  detection(
    state: MolisWorkWebServiceState,
    supported: boolean,
    owned: boolean,
    running: boolean,
    command: string[],
    words: ActionErrorText,
  ): { detection: MolisWorkWebServiceDetection; words: ActionErrorText } {
    const detection = {
      provider: supported ? "macos-launchagent" : "unsupported",
      state,
      supported,
      owned,
      running,
      label: SERVICE_LABEL,
      plist_path: this.plistPath,
      command,
      stdout_log: this.stdoutLog,
      stderr_log: this.stderrLog,
      message: readWorkbenchText(words.key, undefined, words.args && textArgs(words.args)),
    } satisfies MolisWorkWebServiceDetection;
    return { detection, words };
  }
}

async function runCommand(file: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync(file, args, { encoding: "utf8", env: hostChildEnvironment(process.env), shell: false });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const failure = error as Error & { code?: number | string; stdout?: string; stderr?: string };
    return { code: typeof failure.code === "number" ? failure.code : 1, stdout: failure.stdout ?? "", stderr: failure.stderr ?? "" };
  }
}

async function molisWorkWebHealthCheck(homeDirectory: string, expectedProcessId?: number): Promise<boolean> {
  try {
    const token = (await fs.readFile(path.join(homeDirectory, WEB_CONTROL_TOKEN_RELATIVE_PATH), "utf8")).trim();
    if (token.length < 32 || token.length > 512 || /[\r\n\0]/.test(token)) return false;
    const port = readHostEndpoint(homeDirectory)?.port ?? DEFAULT_HOST_PORT;
    const challenge = randomBytes(32).toString("base64url");
    const response = await fetch(`${loopbackOrigin(port)}/health?challenge=${challenge}`, {
      headers: { accept: "application/json", "x-molis-work-home-id": actionGatewayHomeId(homeDirectory) },
      redirect: "error",
      signal: AbortSignal.timeout(1_000),
    });
    if (response.status !== 200) return false;
    const proof = response.headers.get("x-molis-work-proof");
    if (!proof || !/^[A-Za-z0-9_-]{43}$/.test(proof)) return false;
    const raw = Buffer.from(await response.arrayBuffer());
    if (raw.length > 4096) return false;
    const expected = webHealthProof(token, challenge, raw);
    const supplied = Buffer.from(proof, "base64url");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return false;
    const body = JSON.parse(raw.toString("utf8")) as {
      status?: unknown;
      process_id?: unknown;
      service_process_id?: unknown;
    };
    return body.status === "ok"
      && (expectedProcessId == null
        || (body.service_process_id ?? body.process_id) === expectedProcessId);
  } catch {
    return false;
  }
}

/** Returns true (conflict) only when every candidate port in 4173–4199 is already occupied. */
async function molisWorkWebPortCheck(): Promise<boolean> {
  return (await selectAvailableHostPort()) === null;
}

const commandWords = {
  start: "workbench.installer.error.service-start-failed",
  stop: "workbench.installer.error.service-stop-failed",
  restart: "workbench.installer.error.service-restart-failed",
} as const;

export function commandError(action: keyof typeof commandWords, result: { code: number }): ActionError {
  return installerErrors["installer.service.command_failed"](`launchctl ${action} failed with exit code ${result.code}`,
    { key: commandWords[action], args: { code: result.code } });
}

export function launchAgentProcessId(result: { code: number; stdout: string }): number | null {
  if (result.code !== 0) return null;
  const match = result.stdout.match(/(?:^|\n)\s*pid\s*=\s*(\d+)\s*(?:\n|$)/i);
  if (!match) return null;
  const processId = Number(match[1]);
  return Number.isSafeInteger(processId) && processId > 0 ? processId : null;
}

export function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function fileExists(filePath: string): Promise<boolean> {
  try { return (await fs.stat(filePath)).isFile(); } catch { return false; }
}

export async function readReceipt(filePath: string): Promise<WebServiceReceipt | null> {
  const text = await readTextOrNull(filePath);
  if (!text) return null;
  try { return JSON.parse(text) as WebServiceReceipt; } catch { return null; }
}

export async function writeAtomic(filePath: string, content: string, authority: ConfirmationAuthority = unboundConfirmation): Promise<import("node:fs").Stats> {
  authority.effect();
  const temporary = `${filePath}.tmp-${randomUUID()}`;
  await fs.writeFile(temporary, content, { encoding: "utf8", mode: 0o644 });
  try {
    authority.current();
    const identity = await fs.lstat(temporary); authority.current(); authority.effect();
    await fs.rename(temporary, filePath);
    return identity;
  } finally { await fs.rm(temporary, { force: true }); }
}

export function digest(value: string): string { return createHash("sha256").update(value).digest("hex"); }
