import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { MolisWorkWebServiceDetection } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText, readTextOrNull } from "@molis-ai/molis-work-host-base";
import { digest, installerErrors, type ConfirmationAuthority } from "./errors.js";
import { LAUNCHER_NAMES, shellQuote } from "./home-contract.js";
import type { InstallerHost } from "./installer-host.js";
import { serializeRuntimeConfirmation } from "./runtime-integration-planner.js";
import { WebServiceOperations, WebServiceProcess } from "./web-service-operations.js";
import {
  detectWebService,
  SERVICE_LABEL,
  WebServiceEnvironment,
  type MolisWorkWebServiceAction,
  type MolisWorkWebServiceManagerOptions,
  type MolisWorkWebServicePlan,
  type MolisWorkWebServiceRestartPending,
  type MolisWorkWebServiceResult,
  type PreparedServicePlan,
} from "./web-service-platform.js";

// ── Web service plan calculation helpers ─────────────────────────────────────

function planStatus(
  action: MolisWorkWebServiceAction,
  { detection, needsStop }: Awaited<ReturnType<typeof detectWebService>>,
  managedArtifactsAbsent: boolean,
): MolisWorkWebServicePlan["status"] {
  if (!detection.supported) return "unsupported";
  if (detection.state === "conflict") {
    if (action === "remove" && detection.owned) return "ready";
    if (action === "remove" && !detection.owned && managedArtifactsAbsent) return "no_change";
    if (action === "stop" && detection.owned) return detection.running ? "ready" : "no_change";
    return "conflict";
  }
  if (detection.state === "unavailable") {
    if (action === "remove" && detection.owned) return "ready";
    if (action === "remove" && !detection.owned) return "no_change";
    if (action === "stop" && detection.running) return "ready";
    return "conflict";
  }
  if (action === "install") return detection.state === "running" ? "no_change" : "ready";
  if (action === "start") {
    if (detection.state === "absent" || detection.state === "needs_repair") return "conflict";
    return detection.state === "running" ? "no_change" : "ready";
  }
  if (action === "stop") return needsStop ? "ready" : "no_change";
  if (action === "restart") return detection.state === "needs_repair" ? "conflict" : detection.owned ? "ready" : "conflict";
  return detection.state === "absent" ? "no_change" : detection.owned ? "ready" : "conflict";
}

/** A process that is already up but cannot serve the page has to be restarted. */
function serviceOperation(action: MolisWorkWebServiceAction, detection: MolisWorkWebServiceDetection): MolisWorkWebServiceAction {
  return action === "start" && detection.state === "unhealthy" ? "restart" : action;
}

function serviceChanges(
  action: MolisWorkWebServiceAction,
  detection: MolisWorkWebServiceDetection,
  status: MolisWorkWebServicePlan["status"],
  plistPath: string,
): MolisWorkWebServicePlan["changes"] {
  if (status !== "ready") return [];
  if (action === "install") return [
    ...(detection.state === "absent" || detection.state === "needs_repair" ? [{ operation: "create" as const, target: plistPath }] : []),
    { operation: detection.state === "unhealthy" ? "restart" : "start", target: SERVICE_LABEL },
  ];
  return [{ operation: action, target: action === "remove" ? plistPath : SERVICE_LABEL }];
}

function confirmationFor(action: MolisWorkWebServiceAction, detection: MolisWorkWebServiceDetection): string {
  if (action === "install") return readWorkbenchText(detection.state === "needs_repair" ? "workbench.installer.service.confirm-repair" : "workbench.installer.service.confirm-install");
  if (action === "remove") return readWorkbenchText("workbench.installer.service.confirm-remove");
  return readWorkbenchText(action === "start" ? "workbench.installer.service.confirm-start" : action === "stop" ? "workbench.installer.service.confirm-stop" : "workbench.installer.service.confirm-restart");
}

export function serviceRepairWords(action: "start" | "restart", home: string) {
  const cli = join(home, "bin", LAUNCHER_NAMES.cli);
  const command = `${shellQuote(cli)} service install --home ${shellQuote(home)} --confirm`;
  return { key: "workbench.installer.error.repair-first", args: { action, command } };
}

function planMessage(action: MolisWorkWebServiceAction, status: MolisWorkWebServicePlan["status"], detection: MolisWorkWebServiceDetection, words: ActionErrorText): string {
  if (status === "unsupported" || status === "conflict") return readWorkbenchText(words.key, undefined, words.args && textArgs(words.args));
  if (status === "no_change") return readWorkbenchText("workbench.installer.service.no-change", undefined, textArgs({ detail: detection.message }));
  if (action === "install" && detection.state === "needs_repair") return readWorkbenchText("workbench.installer.service.plan-repair");
  return readWorkbenchText(action === "install" ? "workbench.installer.service.plan-install"
    : action === "start" ? "workbench.installer.service.plan-start"
      : action === "stop" ? "workbench.installer.service.plan-stop"
        : action === "restart" ? "workbench.installer.service.plan-restart"
          : "workbench.installer.service.plan-remove");
}

function resultMessage(action: MolisWorkWebServiceAction): string {
  if (action === "install") return readWorkbenchText("workbench.installer.service.result-installed");
  if (action === "remove") return readWorkbenchText("workbench.installer.service.result-removed");
  return readWorkbenchText(action === "start" ? "workbench.installer.service.result-started" : action === "stop" ? "workbench.installer.service.result-stopped" : "workbench.installer.service.result-restarted");
}

// ── Public preview / confirm service manager ─────────────────────────────────

/** Public preview/confirm boundary. OS transitions and rollback have separate owners below it. */
export class MolisWorkWebServiceManager {
  readonly homeDirectory: string;
  readonly userHomeDirectory: string;
  readonly plistPath: string;
  readonly receiptPath: string;
  readonly stdoutLog: string;
  readonly stderrLog: string;
  private readonly environment: WebServiceEnvironment;
  private readonly process: WebServiceProcess;
  private readonly operations: WebServiceOperations;
  private readonly plans = new Map<string, PreparedServicePlan>();

  constructor(host: InstallerHost, options: MolisWorkWebServiceManagerOptions = {}) {
    this.environment = new WebServiceEnvironment(host, options);
    this.homeDirectory = this.environment.homeDirectory;
    this.userHomeDirectory = this.environment.userHomeDirectory;
    this.plistPath = this.environment.plistPath;
    this.receiptPath = this.environment.receiptPath;
    this.stdoutLog = this.environment.stdoutLog;
    this.stderrLog = this.environment.stderrLog;
    this.process = new WebServiceProcess(this.environment);
    this.operations = new WebServiceOperations(this.environment, this.process);
  }

  async detect(): Promise<MolisWorkWebServiceDetection> { return (await detectWebService(this.environment)).detection; }

  private async statusFor(action: MolisWorkWebServiceAction, check: Awaited<ReturnType<typeof detectWebService>>) {
    const { detection } = check;
    const managedArtifactsAbsent = action === "remove" && detection.state === "conflict" && !detection.owned
      && await readTextOrNull(this.plistPath) == null && await readTextOrNull(this.receiptPath) == null;
    return planStatus(action, check, managedArtifactsAbsent);
  }

  async prepare(action: MolisWorkWebServiceAction): Promise<MolisWorkWebServicePlan> {
    const check = await detectWebService(this.environment);
    const { detection, words } = check;
    const expectedPlist = this.environment.plistSource();
    const status = await this.statusFor(action, check);
    const operation = serviceOperation(action, detection);
    const repairFirst = status === "conflict" && detection.state === "needs_repair" && (action === "start" || action === "restart");
    const planWords = repairFirst ? serviceRepairWords(action, this.homeDirectory) : words;
    const plan: MolisWorkWebServicePlan = {
      plan_id: `web-service-plan-${randomUUID()}`,
      action, status, next_action: repairFirst ? "service_install" : null, detection,
      changes: serviceChanges(operation, detection, status, this.plistPath),
      confirmation: confirmationFor(operation, detection),
      message: planMessage(operation, status, detection, planWords),
    };
    this.plans.set(plan.plan_id, { publicPlan: plan, words: planWords, snapshotHash: await this.snapshotHash(), expectedPlist });
    return structuredClone(plan);
  }

  async confirm(input: { plan_id: string; decision: "confirmed" | "declined" }, assertCurrent: () => void = () => {}): Promise<MolisWorkWebServiceResult> {
    const request = structuredClone(input);
    return serializeRuntimeConfirmation([this.plistPath], async () => {
      const { prepared, authority } = await this.confirmation(request, assertCurrent);
      const result = await this.applyPlan(prepared, request.decision, authority);
      authority.current(); authority.effect();
      return result;
    });
  }

  /** A Web server cannot bootout itself and then run the following start command. */
  async confirmFromWeb(input: { plan_id: string; decision: "confirmed" | "declined" }, servingProcessId: number,
    assertCurrent: () => void = () => {}): Promise<{ result: MolisWorkWebServiceResult | MolisWorkWebServiceRestartPending; afterResponse?: () => Promise<void> }> {
    const request = structuredClone(input);
    return serializeRuntimeConfirmation([this.plistPath], async () => {
      const { prepared, authority } = await this.confirmation(request, assertCurrent);
      const plan = prepared.publicPlan;
      if (request.decision === "confirmed" && plan.status === "ready" && serviceOperation(plan.action, plan.detection) === "restart") {
        const detection = await this.detect(); authority.current();
        const running = detection.owned && detection.running && await this.process.isRunningProcess(servingProcessId);
        authority.current();
        if (running) {
          authority.effect();
          let dispatched = false;
          return {
            result: { status: "restarting", action: "restart", previous_process_id: servingProcessId, message: readWorkbenchText("workbench.installer.service.restarting") },
            afterResponse: () => serializeRuntimeConfirmation([this.plistPath], async () => {
              if (dispatched) return;
              authority.current();
              dispatched = true;
              // The confirmation lock was released to send the response. A later
              // plan may already have replaced this job or its running process.
              const snapshot = await this.snapshotHash();
              authority.current();
              const sameJob = snapshot === prepared.snapshotHash && await this.process.isRunningProcess(servingProcessId);
              authority.current();
              if (!sameJob) throw installerErrors["installer.service.plan_stale"]("Service changed before restart", { key: "workbench.installer.error.service-plan-stale" });
              await this.process.restartLoaded(authority);
            }),
          };
        }
      }
      const result = await this.applyPlan(prepared, request.decision, authority);
      authority.current(); authority.effect();
      return { result };
    });
  }

  /** Keep an unstarted plan with its shared owner; a withdrawn waiter must not consume it. */
  private async confirmation(input: { plan_id: string; decision: "confirmed" | "declined" }, assertCurrent: () => void) {
    assertCurrent();
    const prepared = this.plans.get(input.plan_id);
    if (!prepared) throw installerErrors["installer.service.plan_missing"]("Service plan missing or expired", { key: "workbench.installer.error.service-plan-missing" });
    if (input.decision !== "declined") {
      if (prepared.publicPlan.status === "unsupported") throw installerErrors["installer.service.unsupported"]("Unsupported service platform", prepared.words);
      if (prepared.publicPlan.status === "conflict") throw installerErrors["installer.service.conflict"](`Service ${prepared.publicPlan.action} blocked by ${prepared.publicPlan.detection.state}`, prepared.words);
      const snapshot = await this.snapshotHash(); assertCurrent();
      if (snapshot !== prepared.snapshotHash) throw installerErrors["installer.service.plan_stale"]("LaunchAgent changed after preview", { key: "workbench.installer.error.service-plan-stale" });
    }
    let claimed = false;
    const authority: ConfirmationAuthority = {
      current: assertCurrent,
      effect: () => {
        assertCurrent();
        if (claimed) return;
        if (this.plans.get(input.plan_id) !== prepared) throw installerErrors["installer.service.plan_missing"]("Service plan missing or expired", { key: "workbench.installer.error.service-plan-missing" });
        this.plans.delete(input.plan_id); claimed = true;
      },
    };
    return { prepared, authority };
  }

  private async applyPlan(prepared: PreparedServicePlan, decision: "confirmed" | "declined", authority: ConfirmationAuthority): Promise<MolisWorkWebServiceResult> {
    authority.current();
    if (decision === "declined") {
      return { status: "declined", action: prepared.publicPlan.action, detection: await this.detect(), message: readWorkbenchText("workbench.installer.service.declined") };
    }
    if (prepared.publicPlan.status === "no_change") {
      const check = await detectWebService(this.environment);
      const { detection } = check;
      const { action, status } = prepared.publicPlan;
      authority.current();
      const current = await this.statusFor(action, check);
      authority.current();
      if (current !== status) throw installerErrors["installer.service.plan_stale"]("Service state changed after preview", { key: "workbench.installer.error.service-plan-stale" });
      return { status: "unchanged", action, detection, message: planMessage(action, status, detection, prepared.words) };
    }
    const { action, detection } = prepared.publicPlan;
    const operation = serviceOperation(action, detection);
    let finalDetection: MolisWorkWebServiceDetection | null = null;
    if (operation === "install") finalDetection = await this.operations.install(prepared.expectedPlist, authority);
    if (operation === "start") finalDetection = await this.operations.startPreservingState(detection.running, authority);
    if (operation === "stop") await this.process.stop(authority);
    if (operation === "restart") finalDetection = await this.operations.restart(authority);
    if (operation === "remove") await this.operations.remove(authority);
    finalDetection ??= await this.detect();
    if (["install", "start", "restart"].includes(action) && finalDetection.state !== "running") {
      throw installerErrors["installer.service.command_failed"](`Managed service state after ${action}: ${finalDetection.state}`, { key: "workbench.installer.error.service-not-ready" });
    }
    authority.current();
    const status = ({ install: "installed", start: "started", stop: "stopped", restart: "restarted", remove: "removed" } as const)[action];
    return { status, action, detection: finalDetection, message: resultMessage(operation) };
  }

  private async snapshotHash(): Promise<string> {
    return digest(JSON.stringify({ plist: await readTextOrNull(this.plistPath), receipt: await readTextOrNull(this.receiptPath) }));
  }
}
