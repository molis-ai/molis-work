import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { TestContext } from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { scheduleActions, type ScheduleItem } from "@molis-ai/molis-work-plugin-schedule";
import { asideReply } from "./background-calls.js";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import { cogniaModelResponse } from "./cognia-model-response.js";
import { seedConfiguredModels } from "./configured-models.js";
import { fireScheduleDue } from "./schedule-runtime.js";
import { openTestHome } from "./test-home.js";
import { typedActionClient } from "./typed-actions.js";

export const personOf = (project_id: string) => ({ actor_id: "web-user", project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["schedule:read", "schedule:write", "risk:read", "risk:write"] });

/** A Home with one project that has Schedule and Risk, and a model that answers, as `answer` says for each of the rounds' own calls from 1 on; the person's own calls to Schedule. */
export async function scheduleHome(t: TestContext, options: { model?: boolean; answer?: (turn: number) => Response | Promise<Response> } = {}) {
  const f = await openTestHome(t), project = await f.createProject("定时项目", ["schedule", "risk"].map(builtinPluginUuid)), prompts: { system: string; body: string; tools: string[] }[] = [];
  const model = createServer(async (request, response) => {
    let body = "";
    for await (const part of request.setEncoding("utf8")) body += part;
    const aside = asideReply(body), read = JSON.parse(body) as { system?: unknown; tools?: { name: string }[] };
    if (!aside) prompts.push({ system: JSON.stringify(read.system ?? ""), body, tools: (read.tools ?? []).map(tool => tool.name) });
    const answered = aside === undefined && options.answer ? await options.answer(prompts.length) : cogniaModelResponse(aside ?? "本周三件事都办完了。");
    response.writeHead(answered.status, { "content-type": answered.headers.get("content-type") ?? "application/json" });
    response.end(await answered.text());
  });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  t.after(async () => { model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); });
  const address = model.address(); assert.ok(address && typeof address === "object");
  if (options.model !== false) await seedConfiguredModels(f.home, [{ provider_id: "fixture", model_id: "fixture" }], `http://127.0.0.1:${address.port}`, f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog));
  const client = typedActionClient(f.host.actionClient(project.reference)), person = personOf(project.project_id);
  return { ...f, project, client, person, prompts,
    create: async (input: object) => (await client.invoke(person, scheduleActions.create, { title: "周一简报", instructions: "把这周的进展写成三句话的简报。", ...input }) as { item: ScheduleItem }).item,
    item: async (id: string) => (await client.invoke(person, scheduleActions.get, { id }) as { item: ScheduleItem }).item,
    fire: (item: ScheduleItem) => fireScheduleDue(f.home, project.project_id, new Date(Date.parse(item.next_at!) + 1000)),
  };
}
