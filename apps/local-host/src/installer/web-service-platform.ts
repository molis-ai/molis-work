import { execFile } from "node:child_process";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { promises as fs, type Stats } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ActionError, ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MolisWorkWebServiceDetection, MolisWorkWebServiceState } from "@molis-ai/molis-work-contracts/platform/app-host";
import { hostChildEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import { DEFAULT_HOST_PORT, loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import { escapeHtml, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { actionGatewayHomeId } from "../action-gateway.js";
import { readTextOrNull } from "../directory-access.js";
import { HOST_PORT_SPAN, readHostEndpoint, selectAvailableHostPort } from "../host-endpoint.js";
import { resolveConfiguredHome } from "../product-home.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { WEB_CONTROL_TOKEN_RELATIVE_PATH, webHealthProof } from "../web-control-token.js";
import { digest, installerErrors, unboundConfirmation, type ConfirmationAuthority } from "./errors.js";

export type { MolisWorkWebServiceState, MolisWorkWebServiceDetection };

// ── Web service LaunchAgent contract ─────────────────────────────────────────

export const SERVICE_OWNER = "molis-work-web-service-v1";
export const SERVICE_LABEL = "com.molis.work.web";

export function isOwnedWebServiceReceipt(receipt: { owner?: string; label?: string } | null | undefined): boolean {
  if (!receipt) return false;
  return receipt.owner === SERVICE_OWNER && receipt.label === SERVICE_LABEL;
}

export type MolisWorkWebServiceAction = "install" | "start" | "stop" | "restart" | "remove";

export interface MolisWorkWebServicePlan {
  plan_id: string;
  action: MolisWorkWebServiceAction;
  status: "ready" | "no_change" | "unsupported" | "conflict";
  next_action: "service_install" | null;
  detection: MolisWorkWebServiceDetection;
  changes: Array<{ operation: "create" | "start" | "stop" | "restart" | "remove"; target: string }>;
  confirmation: string;
  message: string;
}

export interface MolisWorkWebServiceResult {
  status: "installed" | "started" | "stopped" | "restarted" | "removed" | "unchanged" | "declined";
  action: MolisWorkWebServiceAction;
  detection: MolisWorkWebServiceDetection;
  message: string;
}

export interface MolisWorkWebServiceRestartPending {
  status: "restarting";
  action: "restart";
  previous_process_id: number;
  message: string;
}

export interface MolisWorkWebServiceManagerOptions {
  homeDirectory?: string;
  userHomeDirectory?: string;
  nodeExecutablePath?: string;
  platform?: NodeJS.Platform;
  uid?: number;
  runCommand?: (file: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  healthCheck?: (expectedProcessId?: number) => Promise<boolean>;
  portCheck?: () => Promise<boolean>;
  transitionDelayMilliseconds?: number;
}

export interface WebServiceReceipt {
  schema_version: 1;
  owner: string;
  label: string;
  plist_path: string;
  plist_hash: string;
  installed_at: string;
}

export interface PreparedServicePlan {
  words: ActionErrorText;
  publicPlan: MolisWorkWebServicePlan;
  snapshotHash: string;
  expectedPlist: string;
}

// ── LaunchAgent environment & platform primitives (S-36) ─────────────────────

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
      "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin",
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
      state, supported, owned, running, label: SERVICE_LABEL,
      plist_path: this.plistPath, command, stdout_log: this.stdoutLog, stderr_log: this.stderrLog,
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
    const body = JSON.parse(raw.toString("utf8")) as { status?: unknown; process_id?: unknown; service_process_id?: unknown };
    return body.status === "ok" && (expectedProcessId == null || (body.service_process_id ?? body.process_id) === expectedProcessId);
  } catch { return false; }
}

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

export async function writeServiceFileAtomic(filePath: string, content: string, authority: ConfirmationAuthority = unboundConfirmation): Promise<Stats> {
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

// ── LaunchAgent service detection ────────────────────────────────────────────

export const servicePortsBusy = { key: "workbench.installer.error.ports-busy", args: { ports: HOST_PORT_SPAN } };

export async function detectWebService(environment: WebServiceEnvironment) {
  const command = environment.command();
  if (environment.platform !== "darwin") {
    return environment.detection("unsupported", false, false, false, command, { key: "workbench.installer.error.service-unsupported" });
  }
  const launcherAvailable = await fileExists(command[0]!);
  const plist = await readTextOrNull(environment.plistPath);
  const receipt = await readReceipt(environment.receiptPath);
  const receiptOwned = isOwnedWebServiceReceipt(receipt);
  if (plist == null) {
    if (receiptOwned) {
      const status = await environment.launchctl(["print", environment.serviceTarget()]);
      if (launchAgentProcessId(status) != null) {
        return environment.detection("conflict", true, true, true, command, { key: "workbench.installer.error.stop-before-repair" });
      }
      return launcherAvailable
        ? environment.detection("needs_repair", true, true, false, command, { key: "workbench.installer.error.service-config-missing" })
        : environment.detection("unavailable", true, true, false, command, { key: "workbench.installer.error.service-files-missing" });
    }
    if (await environment.portCheck()) return environment.detection("conflict", true, false, false, command, servicePortsBusy);
    return launcherAvailable
      ? environment.detection("absent", true, false, false, command, { key: "workbench.installer.service-absent" })
      : environment.detection("unavailable", true, false, false, command, { key: "workbench.installer.error.repair-installation" });
  }
  const owned = Boolean(receipt && receiptOwned && path.resolve(receipt.plist_path) === environment.plistPath && receipt.plist_hash === digest(plist));
  if (!owned) return environment.detection("conflict", true, false, false, command, { key: "workbench.installer.error.service-unowned" });
  const status = await environment.launchctl(["print", environment.serviceTarget()]);
  const processId = launchAgentProcessId(status);
  const running = processId != null;
  const healthyOwnedInstance = processId != null && await environment.healthCheck(processId);
  if (!launcherAvailable) return environment.detection("unavailable", true, true, running, command, { key: "workbench.installer.error.service-files-missing" });
  if (plist !== environment.plistSource()) {
    if (!healthyOwnedInstance && await environment.portCheck()) return environment.detection("conflict", true, true, running, command, servicePortsBusy);
    return environment.detection("needs_repair", true, true, running, command, { key: "workbench.installer.error.service-repair" });
  }
  if (!running) {
    if (await environment.portCheck()) return environment.detection("conflict", true, true, false, command, servicePortsBusy);
    return environment.detection("stopped", true, true, false, command, status.code === 0
      ? { key: "workbench.installer.error.service-not-running" } : { key: "workbench.installer.service-stopped" });
  }
  if (!healthyOwnedInstance && await environment.portCheck()) return environment.detection("conflict", true, true, true, command, servicePortsBusy);
  return healthyOwnedInstance
    ? environment.detection("running", true, true, true, command, { key: "workbench.installer.service-running" })
    : environment.detection("unhealthy", true, true, true, command, { key: "workbench.installer.error.service-unhealthy" });
}
