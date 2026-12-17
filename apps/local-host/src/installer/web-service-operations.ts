import { lstatOrNull, readTextOrNull } from "../file-reads.js";
import { textWriteMatches, replaceTextFile } from "./runtime-installation-files.js";
import { unboundConfirmation, type ConfirmationAuthority } from "./confirmation-authority.js";
import { installerErrors } from "./errors.js";
import { promises as fs } from "node:fs";
import path from "node:path";
import { SERVICE_OWNER, SERVICE_LABEL, type MolisWorkWebServiceDetection, type WebServiceReceipt } from "./web-service-contract.js";
import { WebServiceEnvironment, writeAtomic, digest } from "./web-service-platform.js";
import { detectWebService } from "./web-service-detection.js";
import { WebServiceProcess } from "./web-service-process.js";

/** Runs confirmed service operations, preserving files and prior running state on failure. */
export class WebServiceOperations {
  constructor(private readonly environment: WebServiceEnvironment, private readonly process: WebServiceProcess) {}
  async install(plist: string, authority: ConfirmationAuthority = unboundConfirmation): Promise<MolisWorkWebServiceDetection> {
    authority.current();
    const previousPlist = await readTextOrNull(this.environment.plistPath);
    authority.current();
    const previousReceipt = await readTextOrNull(this.environment.receiptPath);
    authority.current();
    const { detection, words } = await detectWebService(this.environment);
    authority.current();
    if (detection.state === "conflict") {
      throw installerErrors["installer.service.conflict"]("Service conflict before install", words);
    }
    const previousPlistMode = previousPlist == null ? undefined : (await lstatOrNull(this.environment.plistPath))?.mode;
    authority.current();
    const previousReceiptMode = previousReceipt == null ? undefined : (await lstatOrNull(this.environment.receiptPath))?.mode;
    authority.current();
    const previouslyRunning = detection.running;
    let serviceMutated = false;
    let plistIdentity: import("node:fs").Stats | null = null, receiptIdentity: import("node:fs").Stats | null = null;
    let receipt = "";
    try {
      if (detection.owned) {
        authority.effect();
        serviceMutated = true;
        await this.process.stop(authority);
        authority.current();
      }
      await this.process.assertPortAvailable(authority);
      authority.current();
      authority.effect();
      await fs.mkdir(path.dirname(this.environment.plistPath), { recursive: true });
      authority.current();
      authority.effect();
      await fs.mkdir(path.dirname(this.environment.receiptPath), { recursive: true });
      authority.current();
      authority.effect();
      await fs.mkdir(path.dirname(this.environment.stdoutLog), { recursive: true });
      authority.current();
      plistIdentity = await writeAtomic(this.environment.plistPath, plist, authority);
      authority.current();
      receipt = `${JSON.stringify({
        schema_version: 1,
        owner: SERVICE_OWNER,
        label: SERVICE_LABEL,
        plist_path: this.environment.plistPath,
        plist_hash: digest(plist),
        installed_at: new Date().toISOString(),
      } satisfies WebServiceReceipt, null, 2)}\n`;
      receiptIdentity = await writeAtomic(this.environment.receiptPath, receipt, authority);
      authority.current();
      authority.effect();
      serviceMutated = true;
      await this.process.start(authority);
      authority.current();
      const { detection: finalDetection } = await detectWebService(this.environment);
      authority.current();
      if (finalDetection.state !== "running") {
        throw installerErrors["installer.service.command_failed"](`Managed service state after install: ${finalDetection.state}`, { key: "workbench.installer.error.service-not-ready" });
      }
      return finalDetection;
    } catch (error) {
      // Strict C-09 zero-write (User 2026-12-08 A2 ruling): once authority is withdrawn/revoked, perform zero post-revocation disk writes or OS transitions.
      const stillCurrent = () => { try { authority.current(); return true; } catch { return false; } };
      if (!stillCurrent()) throw error;
      let rollbackFailed = false;
      const failed = () => { rollbackFailed = true; };
      if (serviceMutated) await this.process.stop(authority).catch(failed);
      if (!stillCurrent()) throw error;
      // Restore only files still owned by this exact attempt while authority remains current.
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
      if (rollbackFailed) {
        throw installerErrors["installer.service.command_failed"]("Service installation and rollback failed", { key: "workbench.installer.error.service-rollback" });
      }
      throw error;
    }
  }

  async startPreservingState(previouslyRunning: boolean, authority: ConfirmationAuthority = unboundConfirmation): Promise<MolisWorkWebServiceDetection> {
    authority.current();
    await this.process.assertPortAvailable(authority);
    authority.current();
    let effected = false;
    const originalAuthority = authority;
    authority = { current: () => originalAuthority.current(), effect: () => { originalAuthority.effect(); effected = true; } };
    try {
      await this.process.startAfterPortCheck(authority);
      authority.current();
      return await this.requireRunningDetection("start", authority);
    } catch (error) {
      if (effected) await this.restoreLaunchctlState(previouslyRunning, error, authority);
      throw error;
    }
  }

  async restart(authority: ConfirmationAuthority = unboundConfirmation): Promise<MolisWorkWebServiceDetection> {
    authority.current();
    const { detection: previous, words } = await detectWebService(this.environment);
    authority.current();
    if (previous.state === "conflict") {
      throw installerErrors["installer.service.conflict"]("Service conflict before restart", words);
    }
    let effected = false;
    const originalAuthority = authority;
    authority = { current: () => originalAuthority.current(), effect: () => { originalAuthority.effect(); effected = true; } };
    try {
      await this.process.stop(authority);
      authority.current();
      await this.process.assertPortAvailable(authority);
      authority.current();
      await this.process.startAfterPortCheck(authority);
      authority.current();
      return await this.requireRunningDetection("restart", authority);
    } catch (error) {
      if (effected) await this.restoreLaunchctlState(previous.running, error, authority);
      throw error;
    }
  }

  async remove(authority: ConfirmationAuthority = unboundConfirmation): Promise<void> {
    authority.current();
    const { detection } = await detectWebService(this.environment);
    authority.current();
    if (!detection.owned) {
      throw installerErrors["installer.service.conflict"]("Refused to remove an unowned LaunchAgent", { key: "workbench.installer.error.service-unowned" });
    }
    const beforePlist = await readTextOrNull(this.environment.plistPath);
    authority.current();
    const beforeReceipt = await readTextOrNull(this.environment.receiptPath);
    authority.current();
    const plistIdentity = beforePlist == null ? null : await lstatOrNull(this.environment.plistPath);
    authority.current();
    const receiptIdentity = beforeReceipt == null ? null : await lstatOrNull(this.environment.receiptPath);
    authority.current();
    let plistRemoved = false;
    let receiptRemoved = false;
    try {
      await this.process.stop(authority);
      authority.current();
      if (!await textWriteMatches(this.environment.plistPath, beforePlist, plistIdentity)) {
        throw installerErrors["installer.service.plan_stale"]("LaunchAgent changed before removal", { key: "workbench.installer.error.service-plan-stale" });
      }
      if (beforePlist != null) {
        authority.current();
        authority.effect();
        await fs.rm(this.environment.plistPath, { force: true });
        plistRemoved = true;
        authority.current();
      }
      if (!await textWriteMatches(this.environment.receiptPath, beforeReceipt, receiptIdentity)) {
        throw installerErrors["installer.service.plan_stale"]("LaunchAgent receipt changed before removal", { key: "workbench.installer.error.service-plan-stale" });
      }
      if (beforeReceipt != null) {
        authority.current();
        authority.effect();
        await fs.rm(this.environment.receiptPath, { force: true });
        receiptRemoved = true;
        authority.current();
      }
    } catch (error) {
      // Strict C-09 zero-write (User 2026-12-08 A2 ruling): once authority is withdrawn/revoked, perform zero post-revocation disk writes.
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
    const { detection } = await detectWebService(this.environment);
    authority.current();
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
