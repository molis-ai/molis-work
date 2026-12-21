import { cliFlagValue as flag, cliText, printCliJson, printCliLine } from "@molis-ai/molis-work-app-cli";
import { createLocalUninstallService } from "./web-runtime-settings.js";
import type { MolisWorkUninstallPlan } from "./installer/uninstall-files.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

function printUninstallHelp(): void {
  printCliLine(`molis-work uninstall [--home PATH] [--confirm] [--json]
molis-work uninstall --purge-user-data --confirm --confirm-home PATH --confirm-project-count N [--home PATH] [--json]

${cliText("workbench.cli.uninstall-help")}`);
}

function printUninstallPlan(plan: MolisWorkUninstallPlan): void {
  printCliLine(plan.message);
  printCliLine(cliText("workbench.cli.field-status", { status: plan.status }));
  printCliLine(cliText(plan.purge_user_data ? "workbench.cli.uninst-proj-purge" : "workbench.cli.uninst-proj-keep", { count: plan.user_project_count }));
  for (const change of plan.changes) printCliLine(`- ${change.description}: ${change.target}`);
  for (const conflict of plan.conflicts) printCliLine(cliText("workbench.cli.uninst-conflict", { reason: conflict }));
  printCliLine(plan.confirmation);
}

export async function runLocalUninstallCli(args: string[], withMolisWorkProjectCatalog: LocalWebCatalogRunner): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    printUninstallHelp();
    return 0;
  }
  const service = createLocalUninstallService({ homeDirectory: flag(args, "--home") }, withMolisWorkProjectCatalog);
  const purgeUserData = args.includes("--purge-user-data");
  const plan = await service.prepare({ purge_user_data: purgeUserData });
  if (!args.includes("--confirm")) {
    if (args.includes("--json")) printCliJson(plan);
    else printUninstallPlan(plan);
    return plan.status === "conflict" ? 1 : 0;
  }
  const projectCountFlag = flag(args, "--confirm-project-count");
  const result = await service.confirm({
    plan_id: plan.plan_id,
    decision: "confirmed",
    ...(purgeUserData ? {
      purge_confirmation: {
        home_directory: flag(args, "--confirm-home") ?? "",
        user_project_count: projectCountFlag == null ? Number.NaN : Number(projectCountFlag),
      },
    } : {}),
  });
  if (args.includes("--json")) printCliJson(result);
  else printCliLine(result.message);
  return 0;
}
