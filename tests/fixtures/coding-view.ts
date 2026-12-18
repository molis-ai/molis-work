import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { ensureProjectPlugins, projectPluginProblem, type ProjectPluginHttpPorts } from "@molis-ai/molis-work-app-local-host";
import { readRuntimeStageOwner, runtimeStageOwner, stageEntryFor } from "../../apps/local-host/dist/project-plugin-stages.js";
import { codingFirstPaint } from "../coding-page.js";

/** The registered project instance answers its declared page query. The browser entry draws the resulting directory. */
export const CODING_UNAVAILABLE = /<section class="mw-empty" role="alert">/;
export const CODING_OPENED = /class="coding-layout"/;

export async function codingView(ports: ProjectPluginHttpPorts & { escapeHtml(value: unknown): string }): Promise<string> {
  const record = await ensureProjectPlugins(ports);
  const problem = projectPluginProblem(record, ports.store, CODING_PLUGIN_ID);
  const alert = (message: string) => `<section class="mw-empty" role="alert"><p>${ports.escapeHtml(message)}</p></section>`;
  if (problem) return alert(problem.reason ?? "Coding 插件未能启动");
  return await codingStageContent(record, ports) ?? alert(record.error ?? "Coding 页面未注册");
}

export async function codingStageContent(record: Awaited<ReturnType<typeof ensureProjectPlugins>>,
  ports: Pick<ProjectPluginHttpPorts, "actorId" | "projectId" | "actions">) {
  const entry = stageEntryFor(record, CODING_PLUGIN_ID);
  const owner = entry && runtimeStageOwner(record, entry).owner;
  if (!owner) return undefined;
  const data = await readRuntimeStageOwner(owner, () => bindActionClient(ports.actions.client, () => ({
    actor_id: ports.actorId, project_id: ports.projectId, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: ["artifact:read"],
  })), {}, false, false);
  return codingFirstPaint(ports.projectId, data);
}
