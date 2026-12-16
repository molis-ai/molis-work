// Throwaway preview server for 91B-1. Never committed.
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { addProjectPlugin, createProject, LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import { createSingleHomeTestWebServer } from "./fixtures/local-web-core.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";

const port = Number(process.env.PORT ?? 4391), home = await mkdtemp(join(tmpdir(), "preview-91b1-"));
const token = "preview-91b1-control-token-0123456789";
const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null,
  workspacesFor: projectId => withCatalog({ homeDirectory: home }, catalog => catalog.listWorkspaceDirectory(projectId)) });
const withCatalog: typeof withMolisWorkProjectCatalog = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
const server = createSingleHomeTestWebServer({ homeDirectory: home, localHost: host, controlToken: token });
await new Promise<void>(resolve => server.listen(port, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${port}`, web = new LocalHostHttpClient({ origin, controlToken: token });
const post = async (path: string, body: unknown) => {
  const reply = await fetch(origin + path, { method: "POST", body: JSON.stringify(body),
    headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-control-token": token } });
  const text = await reply.text();
  if (!reply.ok) console.error("seed", path, reply.status, text.slice(0, 300));
  return text ? JSON.parse(text) : null;
};
const seed = async (title: string, plugins: string[], full: boolean) => {
  const project = await createProject(web, title);
  for (const name of plugins) await addProjectPlugin(web, project.project_id, builtinPluginUuid(name)).catch(error => console.error(name, String(error).slice(0, 200)));
  const at = (plugin: string, path: string) => `/projects/${project.project_id}/api/plugins/${builtinPluginUuid(plugin)}${path}`;
  if (full) {
    const pages: [string, string][] = [["周六入场指引", "本周六的放映在河岸露台举行。沿河步道临时封闭，请给路上多留十分钟。\n\n## 雨天安排\n\n傍晚下雨就改到东门旁的放映厅，开场时间不变。请留好报名凭证。\n\n" + Array.from({ length: 18 }, (_, i) => `第 ${i + 1} 段：志愿者提前一小时到场，先核对签到表，再检查座椅和电源。遇到排队时把队伍往东侧引。`).join("\n\n")],
      ["志愿者提醒", "请在 17:30 前到东门集合。"], ["致谢词", "谢谢每一位来帮忙的人。"], ["户外放映清单", "投影仪、幕布、音箱、电源线。"], ["片单 2027", "候选六部。"], ["音箱摆法", "往前挪两米。"], ["试映反馈", "字幕偏小。"]];
    for (const [title, markdown] of pages) await post(at("pages", "/pages"), { title, markdown });
    for (const title of ["核对放映设备", "续租投影仪", "交场地费", "给志愿者发提醒"]) await post(at("todo", "/items"), { title });
    for (const body of ["散场时放河水的声音", "请划船的老人讲两分钟开场", "下次放片前先调最后一排的音量"]) await post(at("lingguang", "/sparks"), { body, text: body, title: body });
    await post(at("dataset", "/datasets"), { title: "报名表", columns: [{ id: "a", name: "场次", type: "text" }], rows: [] });
  }
  console.log(`${title}: ${origin}/projects/${project.project_id}/`);
  return project;
};
await seed("河岸放映会", ["pages", "todo", "jelly", "dataset", "ppt", "feed", "coding", "workflows", "lingguang", "goals", "inbox", "issues"], true);
await seed("纸船工作室", ["pages", "todo"], false);
console.log("ready", home);
const stop = async () => { server.closeAllConnections(); server.close(); await host.close(); process.exit(0); };
process.on("SIGTERM", () => void stop()); process.on("SIGINT", () => void stop());
