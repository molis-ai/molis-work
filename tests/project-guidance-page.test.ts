import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { AddProjectGuidanceResult } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { openTestHome } from "./fixtures/test-home.js";

// 118-2: the project settings' guidance page, served by the real Host over a library with one damaged row.

test("118-2 the guidance page marks only the row whose sources cannot be read, and a switched-off entry can be edited where it is listed", async t => {
  const { web, createProject } = await openTestHome(t), project = await createProject("说明");
  const prefix = `/projects/${project.project_id}`;
  const add = async (content: string) => (await web.post<AddProjectGuidanceResult>(`${prefix}/api/project-guidance`, { kind: "context", content })).entry.guidance_id;
  const broken = await add("读得到的正文"), plain = await add("没有来源"), off = await add("停用的");
  await web.post(`${prefix}/api/project-guidance/${off}`, { action: "deactivate" });
  const db = new DatabaseSync(project.database_path);
  try { db.prepare("UPDATE guidance_entries SET source_refs_json = '{' WHERE guidance_id = ?").run(broken); } finally { db.close(); }

  const html = await (await fetch(`${web.origin}${prefix}/settings/guidance`, { headers: { "accept-language": "zh" } })).text();
  const row = (id: string) => html.split(`data-guidance-entry="${id}"`)[1]!.split("</article>")[0]!;
  assert.ok(row(broken).includes("读得到的正文") && row(broken).includes("暂时无法读取来源"));
  assert.ok(row(plain).includes("没有来源") && !row(plain).includes("暂时无法读取来源"), "an entry with no sources is not marked");
  const inactive = html.split("guidance-inactive-list")[1]!.split("</ul>")[0]!;
  assert.ok(inactive.includes(`data-guidance-edit="${off}"`) && inactive.includes(`data-guidance-action="restore" data-guidance-id="${off}"`));
});
