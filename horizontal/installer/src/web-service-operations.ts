import { promises as fs, type Stats } from "node:fs";
import path from "node:path";
import type { MolisWorkWebServiceDetection } from "@molis-ai/molis-work-contracts/platform/app-host";
import { lstatOrNull, readTextOrNull } from "@molis-ai/molis-work-host-base";
import { digest, installerErrors, replaceTextFile, textWriteMatches, unboundConfirmation, type ConfirmationAuthority } from "./errors.js";
import {
  commandError,
  delay,
  detectWebService,
  launchAgentProcessId,
  SERVICE_LABEL,
  SERVICE_OWNER,
  WebServiceEnvironment,
  writeServiceFileAtomic,
  type WebServiceReceipt,
} from "./web-service-platform.js";

/** Owns launchctl transitions and process-identity readiness, not install files or confirmation. */
export class WebServiceProcess {
  constructor(private readonly environment: WebServiceEnvironment) {}

  async isRunningProcess(processId: number): Promise<boolean> {
    return launchAgentProcessId(await this.environment.launchctl(["print", this.environment.serviceTarget()])) === processId;
  }

  /** launchd owns replacing the process; this deliberately does not claim readiness. */
  async restartLoaded(authority: ConfirmationAuthority = unboundConfirmation): Promise<void> {
    authority.current();
    authority.effect();
    const result = await this.environment.launchctl(["kickstart", "-k", this.environment.serviceTarget()]);
    authority.current();
    if (result.code !== 0) throw commandError("restart", result);
  }

  async start(authority: ConfirmationAuthority = unboundConfirmation): Promise<void> {
    authority.current();
    await this.assertPortAvailable(authority);
    authority.current();
    await this.startAfterPortCheck(authority);
    authority.current();
  }

  async startAfterPortCheck(authority: ConfirmationAuthority = unboundConfirmation): Promise<void> {
    authority.current();
    await this.loadAndWaitForRunning(authority);
    authority.current();
    await this.waitForReady(authority);
    authority.current();
  }

  private async loadAndWaitForRunning(authority: ConfirmationAuthority = unboundConfirmation): Promise<void> {
    authority.current();
    authority.effect();
    let bootstrap = await this.environment.launchctl(["bootstrap", this.environment.domainTarget(), this.environment.plistPath]);
    authority.current();
    for (let attempt = 1; bootstrap.code === 37 && attempt < 25; attempt += 1) {
      await delay(this.environment.transitionDelayMilliseconds);
      authority.current();
      authority.effect();
      bootstrap = await this.environment.launchctl(["bootstrap", this.environment.domainTarget(), this.environment.plistPath]);
      authority.current();
    }
    if (bootstrap.code !== 0) {
      if (bootstrap.code !== 5) throw commandError("start", bootstrap);
      const status = await this.environment.launchctl(["print", this.environment.serviceTarget()]);
      authority.current();
      if (status.code !== 0) throw commandError("start", bootstrap);
      authority.effect();
      const kickstart = await this.environment.launchctl(["kickstart", "-k", this.environment.serviceTarget()]);
      authority.current();
      if (kickstart.code !== 0) throw commandError("start", kickstart);
    }
    await this.waitForRunning(authority);
    authority.current();
  }

  async stop(authority: ConfirmationAuthority = unboundConfirmation): Promise<void> {
    authority.current();
    authority.effect();
    const result = await this.environment.launchctl(["bootout", this.environment.serviceTarget()]);
    authority.current();
    if (result.code !== 0) {
      const status = await this.environment.launchctl(["print", this.environment.serviceTarget()]);
      authority.current();
      if (status.code !== 113) throw commandError("stop", result);
    }
    if (result.code === 0) await this.waitForUnloaded(authority);
    authority.current();
  }

  private async waitForUnloaded(authority: ConfirmationAuthority = unboundConfirmation): Promise<void> {
    authority.current();
    let status = await this.environment.launchctl(["print", this.environment.serviceTarget()]);
    authority.current();
    for (let attempt = 1; status.code === 0 && attempt < 25; attempt += 1) {
      await delay(this.environment.transitionDelayMilliseconds);
      authority.current();
      status = await this.environment.launchctl(["print", this.environment.serviceTarget()]);
      authority.current();
    }
    if (status.code === 0) {
      throw installerErrors["installer.service.command_failed"]("Timed out unloading the LaunchAgent", { key: "workbench.installer.error.service-stop-timeout" });
    }
  }

  private async waitForRunning(authority: ConfirmationAuthority = unboundConfirmation): Promise<void> {
    authority.current();
    let status = await this.environment.launchctl(["print", this.environment.serviceTarget()]);
    authority.current();
    for (let attempt = 1; launchAgentProcessId(status) == null && attempt < 25; attempt += 1) {
      await delay(this.environment.transitionDelayMilliseconds);
      authority.current();
      status = await this.environment.launchctl(["print", this.environment.serviceTarget()]);
      authority.current();
    }
    if (launchAgentProcessId(status) == null) {
      throw installerErrors["installer.service.command_failed"](`No running process after startup (launchctl status ${status.code})`, { key: "workbench.installer.error.service-not-running" });
    }
  }

  private async waitForReady(authority: ConfirmationAuthority = unboundConfirmation): Promise<void> {
    authority.current();
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const status = await this.environment.launchctl(["print", this.environment.serviceTarget()]);
      authority.current();
      const processId = launchAgentProcessId(status);
      if (processId != null && await this.environment.healthCheck(processId)) {
        await delay(this.environment.transitionDelayMilliseconds);
        authority.current();
        const stableStatus = await this.environment.launchctl(["print", this.environment.serviceTarget()]);
        authority.current();
        const stableProcessId = launchAgentProcessId(stableStatus);
        if (stableProcessId != null && await this.environment.healthCheck(stableProcessId)) { authority.current(); return; }
        authority.current();
      } else if (attempt < 24) {
        await delay(this.environment.transitionDelayMilliseconds);
        authority.current();
      }
    }
    throw installerErrors["installer.service.command_failed"]("Managed web service failed its identity check", { key: "workbench.installer.error.service-health", args: { path: this.environment.stderrLog } });
  }

  async restoreRunningState(authority: ConfirmationAuthority = unboundConfirmation): Promise<void> {
    authority.current();
    const status = await this.environment.launchctl(["print", this.environment.serviceTarget()]);
    authority.current();
    if (launchAgentProcessId(status) != null) return;
    await this.assertPortAvailable(authority);
    authority.current();
    await this.loadAndWaitForRunning(authority);
    authority.current();
  }

  async assertPortAvailable(authority: ConfirmationAuthority = unboundConfirmation): Promise<void> {
    authority.current();
    if (!await this.environment.portCheck()) return;
    authority.current();
    throw installerErrors["installer.service.conflict"]("All web service ports are occupied", this.environment.portsBusy);
  }
}

/** Runs confirmed service operations, preserving files and prior running state on failure. */
export class WebServiceOperations {
  constructor(private readonly environment: WebServiceEnvironment, private readonly process: WebServiceProcess) {}

  async install(plist: string, authority: ConfirmationAuthority = unboundConfirmation): Promise<MolisWorkWebServiceDetection> {
    authority.current();
    const previousPlist = await readTextOrNull(this.environment.plistPath); authority.current();
    const previousReceipt = await readTextOrNull(this.environment.receiptPath); authority.current();
    const { detection, words } = await detectWebService(this.environment); authority.current();
    if (detection.state === "conflict") throw installerErrors["installer.service.conflict"]("Service conflict before install", words);
    const previousPlistMode = previousPlist == null ? undefined : (await lstatOrNull(this.environment.plistPath))?.mode; authority.current();
    const previousReceiptMode = previousReceipt == null ? undefined : (await lstatOrNull(this.environment.receiptPath))?.mode; authority.current();
    const previouslyRunning = detection.running;
    let serviceMutated = false;
    let plistIdentity: Stats | null = null, receiptIdentity: Stats | null = null;
    let receipt = "";
    try {
      if (detection.owned) {
        authority.effect();
        serviceMutated = true;
        await this.process.stop(authority); authority.current();
      }
      await this.process.assertPortAvailable(authority); authority.current();
      for (const dir of [path.dirname(this.environment.plistPath), path.dirname(this.environment.receiptPath), path.dirname(this.environment.stdoutLog)]) {
        authority.effect();
        await fs.mkdir(dir, { recursive: true }); authority.current();
      }
      plistIdentity = await writeServiceFileAtomic(this.environment.plistPath, plist, authority); authority.current();
      receipt = `${JSON.stringify({
        schema_version: 1, owner: SERVICE_OWNER, label: SERVICE_LABEL,
        plist_path: this.environment.plistPath, plist_hash: digest(plist), installed_at: new Date().toISOString(),
      } satisfies WebServiceReceipt, null, 2)}\n`;
      receiptIdentity = await writeServiceFileAtomic(this.environment.receiptPath, receipt, authority); authority.current();
      authority.effect();
      serviceMutated = true;
      await this.process.start(authority); authority.current();
      const { detection: finalDetection } = await detectWebService(this.environment); authority.current();
      if (finalDetection.state !== "running") {
        throw installerErrors["installer.service.command_failed"](`Managed service state after install: ${finalDetection.state}`, { key: "workbench.installer.error.service-not-ready" });
      }
      return finalDetection;
    } catch (error) {
      // Strict C-09 zero-write: once authority is withdrawn/revoked, perform zero post-revocation disk writes or OS transitions.
      const stillCurrent = () => { try { authority.current(); return true; } catch { return false; } };
      if (!stillCurrent()) throw error;
      let rollbackFailed = false;
      const failed = () => { rollbackFailed = true; };
      if (serviceMutated) await this.process.stop(authority).catch(failed);
      if (!stillCurrent()) throw error;
      for (const [target, before, written, identity, mode] of [
        [this.environment.plistPath, previousPlist, plist, plistIdentity, previousPlistMode],
        [this.environment.receiptPath, previousReceipt, receipt, receiptIdentity, previousReceiptMode],
      ] as const) {
        if (!stillCurrent()) throw error;
        if (identity && await textWriteMatches(target, written, identity)) {
          if (!stillCurrent()) throw error;
          await replaceTextFile(target, before, mode, () => authority.current()).catch(failed);
        }
      }
      if (serviceMutated && previouslyRunning && previousPlist != null && previousReceipt != null && stillCurrent()) {
        await this.process.restoreRunningState(authority).catch(failed);
      }
      if (!stillCurrent()) throw error;
      if (rollbackFailed) throw installerErrors["installer.service.command_failed"]("Service installation and rollback failed", { key: "workbench.installer.error.service-rollback" });
      throw error;
    }
  }

  async startPreservingState(previouslyRunning: boolean, authority: ConfirmationAuthority = unboundConfirmation): Promise<MolisWorkWebServiceDetection> {
    authority.current();
    await this.process.assertPortAvailable(authority); authority.current();
    let effected = false;
    const original = authority;
    authority = { current: () => original.current(), effect: () => { original.effect(); effected = true; } };
    try {
      await this.process.startAfterPortCheck(authority); authority.current();
      return await this.requireRunningDetection("start", authority);
    } catch (error) {
      if (effected) await this.restoreLaunchctlState(previouslyRunning, error, authority);
      throw error;
    }
  }

  async restart(authority: ConfirmationAuthority = unboundConfirmation): Promise<MolisWorkWebServiceDetection> {
    authority.current();
    const { detection: previous, words } = await detectWebService(this.environment); authority.current();
    if (previous.state === "conflict") throw installerErrors["installer.service.conflict"]("Service conflict before restart", words);
    let effected = false;
    const original = authority;
    authority = { current: () => original.current(), effect: () => { original.effect(); effected = true; } };
    try {
      await this.process.stop(authority); authority.current();
      await this.process.assertPortAvailable(authority); authority.current();
      await this.process.startAfterPortCheck(authority); authority.current();
      return await this.requireRunningDetection("restart", authority);
    } catch (error) {
      if (effected) await this.restoreLaunchctlState(previous.running, error, authority);
      throw error;
    }
  }

  async remove(authority: ConfirmationAuthority = unboundConfirmation): Promise<void> {
    authority.current();
    const { detection } = await detectWebService(this.environment); authority.current();
    if (!detection.owned) throw installerErrors["installer.service.conflict"]("Refused to remove an unowned LaunchAgent", { key: "workbench.installer.error.service-unowned" });
    const beforePlist = await readTextOrNull(this.environment.plistPath); authority.current();
    const beforeReceipt = await readTextOrNull(this.environment.receiptPath); authority.current();
    const plistIdentity = beforePlist == null ? null : await lstatOrNull(this.environment.plistPath); authority.current();
    const receiptIdentity = beforeReceipt == null ? null : await lstatOrNull(this.environment.receiptPath); authority.current();
    let plistRemoved = false, receiptRemoved = false;
    try {
      await this.process.stop(authority); authority.current();
      if (!await textWriteMatches(this.environment.plistPath, beforePlist, plistIdentity)) {
        throw installerErrors["installer.service.plan_stale"]("LaunchAgent changed before removal", { key: "workbench.installer.error.service-plan-stale" });
      }
      if (beforePlist != null) {
        authority.current(); authority.effect();
        await fs.rm(this.environment.plistPath, { force: true });
        plistRemoved = true; authority.current();
      }
      if (!await textWriteMatches(this.environment.receiptPath, beforeReceipt, receiptIdentity)) {
        throw installerErrors["installer.service.plan_stale"]("LaunchAgent receipt changed before removal", { key: "workbench.installer.error.service-plan-stale" });
      }
      if (beforeReceipt != null) {
        authority.current(); authority.effect();
        await fs.rm(this.environment.receiptPath, { force: true });
        receiptRemoved = true; authority.current();
      }
    } catch (error) {
      const stillCurrent = () => { try { authority.current(); return true; } catch { return false; } };
      if (!stillCurrent()) throw error;
      for (const [target, before, identity, removed] of [
        [this.environment.plistPath, beforePlist, plistIdentity, plistRemoved],
        [this.environment.receiptPath, beforeReceipt, receiptIdentity, receiptRemoved],
      ] as const) {
        if (!stillCurrent()) throw error;
        if (removed && before != null && await textWriteMatches(target, null, null)) {
          if (!stillCurrent()) throw error;
          await replaceTextFile(target, before, identity?.mode, () => authority.current());
        }
      }
      throw error;
    }
  }

  private async requireRunningDetection(action: string, authority: ConfirmationAuthority = unboundConfirmation): Promise<MolisWorkWebServiceDetection> {
    authority.current();
    const { detection } = await detectWebService(this.environment); authority.current();
    if (detection.state === "running") return detection;
    throw installerErrors["installer.service.command_failed"](`Managed service state after ${action}: ${detection.state}`, { key: "workbench.installer.error.service-not-ready" });
  }

  private async restoreLaunchctlState(previouslyRunning: boolean, originalError: unknown, authority: ConfirmationAuthority): Promise<void> {
    try {
      authority.current();
      if (previouslyRunning) await this.process.restoreRunningState(authority);
      else await this.process.stop(authority);
    } catch {
      try { authority.current(); } catch { throw originalError; }
      throw installerErrors["installer.service.command_failed"]("Failed to restore the previous LaunchAgent state", { key: "workbench.installer.error.service-rollback" });
    }
  }
}
