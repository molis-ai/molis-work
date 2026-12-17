import { readTextOrNull } from "../file-reads.js";
import path from "node:path";
import { HOST_PORT_SPAN } from "../host-endpoint.js";
import { isOwnedWebServiceReceipt } from "./web-service-contract.js";
import { WebServiceEnvironment, fileExists, readReceipt, digest, launchAgentProcessId } from "./web-service-platform.js";

export const servicePortsBusy = { key: "workbench.installer.error.ports-busy", args: { ports: HOST_PORT_SPAN } };

export async function detectWebService(environment: WebServiceEnvironment) {
    const command = environment.command();
    if (environment.platform !== "darwin") {
      return environment.detection("unsupported", false, false, false, command, { key: "workbench.installer.error.service-unsupported" });
    }
    const launcherAvailable = await fileExists(command[0]);
    const plist = await readTextOrNull(environment.plistPath);
    const receipt = await readReceipt(environment.receiptPath);
    const receiptOwned = isOwnedWebServiceReceipt(receipt);
    if (plist == null) {
      if (receiptOwned) {
        const status = await environment.launchctl(["print", environment.serviceTarget()]);
        const running = launchAgentProcessId(status) != null;
        if (running) {
          return environment.detection(
            "conflict",
            true,
            true,
            true,
            command,
            { key: "workbench.installer.error.stop-before-repair" },
          );
        }
        return launcherAvailable
          ? environment.detection("needs_repair", true, true, false, command, { key: "workbench.installer.error.service-config-missing" })
          : environment.detection("unavailable", true, true, false, command, { key: "workbench.installer.error.service-files-missing" });
      }
      if (await environment.portCheck()) {
        return environment.detection(
          "conflict",
          true,
          false,
          false,
          command,
          servicePortsBusy,
        );
      }
      return launcherAvailable
        ? environment.detection("absent", true, false, false, command, { key: "workbench.installer.service-absent" })
        : environment.detection("unavailable", true, false, false, command, { key: "workbench.installer.error.repair-installation" });
    }
    const owned = Boolean(
      receipt
      && receiptOwned
      && path.resolve(receipt.plist_path) === environment.plistPath
      && receipt.plist_hash === digest(plist),
    );
    if (!owned) {
      return environment.detection("conflict", true, false, false, command, { key: "workbench.installer.error.service-unowned" });
    }
    const status = await environment.launchctl(["print", environment.serviceTarget()]);
    const processId = launchAgentProcessId(status);
    const running = processId != null;
    const healthyOwnedInstance = processId != null
      && await environment.healthCheck(processId);
    if (!launcherAvailable) {
      return environment.detection("unavailable", true, true, running, command, { key: "workbench.installer.error.service-files-missing" });
    }
    if (plist !== environment.plistSource()) {
      if (!healthyOwnedInstance && await environment.portCheck()) {
        return environment.detection(
          "conflict",
          true,
          true,
          running,
          command,
          servicePortsBusy,
        );
      }
      return environment.detection("needs_repair", true, true, running, command, { key: "workbench.installer.error.service-repair" });
    }
    if (!running) {
      if (await environment.portCheck()) {
        return environment.detection(
          "conflict",
          true,
          true,
          false,
          command,
          servicePortsBusy,
        );
      }
      return environment.detection("stopped", true, true, false, command, status.code === 0
        ? { key: "workbench.installer.error.service-not-running" }
        : { key: "workbench.installer.service-stopped" });
    }
    if (!healthyOwnedInstance && await environment.portCheck()) {
      return environment.detection(
        "conflict",
        true,
        true,
        true,
        command,
        servicePortsBusy,
      );
    }
    return healthyOwnedInstance
      ? environment.detection("running", true, true, true, command, { key: "workbench.installer.service-running" })
      : environment.detection("unhealthy", true, true, true, command, { key: "workbench.installer.error.service-unhealthy" });
  }
