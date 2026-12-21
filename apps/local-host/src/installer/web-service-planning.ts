import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { SERVICE_LABEL, type MolisWorkWebServiceAction, type MolisWorkWebServiceDetection, type MolisWorkWebServicePlan } from "./web-service-contract.js";

export function planStatus(
  action: MolisWorkWebServiceAction,
  detection: MolisWorkWebServiceDetection,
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
  if (action === "stop") return detection.running ? "ready" : "no_change";
  if (action === "restart") {
    if (detection.state === "needs_repair") return "conflict";
    return detection.owned ? "ready" : "conflict";
  }
  return detection.state === "absent" ? "no_change" : detection.owned ? "ready" : "conflict";
}

export function serviceChanges(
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

export function confirmationFor(action: MolisWorkWebServiceAction, detection: MolisWorkWebServiceDetection): string {
  if (action === "install") return readWorkbenchText(detection.state === "needs_repair"
    ? "workbench.installer.service.confirm-repair"
    : "workbench.installer.service.confirm-install");
  if (action === "remove") return readWorkbenchText("workbench.installer.service.confirm-remove");
  return readWorkbenchText(action === "start" ? "workbench.installer.service.confirm-start"
    : action === "stop" ? "workbench.installer.service.confirm-stop"
      : "workbench.installer.service.confirm-restart");
}

export function planMessage(action: MolisWorkWebServiceAction, status: MolisWorkWebServicePlan["status"], detection: MolisWorkWebServiceDetection, words: ActionErrorText): string {
  if (status === "unsupported" || status === "conflict") return readWorkbenchText(words.key, undefined, words.args && textArgs(words.args));
  if (status === "no_change") return readWorkbenchText("workbench.installer.service.no-change", undefined, textArgs({ detail: detection.message }));
  if (action === "install" && detection.state === "needs_repair") return readWorkbenchText("workbench.installer.service.plan-repair");
  return readWorkbenchText(action === "install" ? "workbench.installer.service.plan-install"
    : action === "start" ? "workbench.installer.service.plan-start"
      : action === "stop" ? "workbench.installer.service.plan-stop"
        : action === "restart" ? "workbench.installer.service.plan-restart"
          : "workbench.installer.service.plan-remove");
}

export function resultMessage(action: MolisWorkWebServiceAction): string {
  if (action === "install") return readWorkbenchText("workbench.installer.service.result-installed");
  if (action === "remove") return readWorkbenchText("workbench.installer.service.result-removed");
  return readWorkbenchText(action === "start" ? "workbench.installer.service.result-started"
    : action === "stop" ? "workbench.installer.service.result-stopped"
      : "workbench.installer.service.result-restarted");
}
