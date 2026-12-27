import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { PPT_PLUGIN_ID } from "@molis-ai/molis-work-plugin-ppt";
import type { Ability, RunView } from "@molis-ai/molis-work-plugin-workflows";
import { pageText } from "./fixtures/page-text.js";
import { workflowChoices } from "./fixtures/workflows-actions.js";
import { deskAction, deskStep, openWorkflowsHome } from "./fixtures/workflows-home.js";

test("Workflows shows an ability's provider-owned title and description in the person's locale", { timeout: 120_000 }, async t => {
  const s = await openWorkflowsHome(t, { plugins: ["ppt"] }), rows = [], expected = [];
  for (const locale of ["zh", "en", "ja"] as const) {
    const abilities = await workflowChoices(async cursor => (await s.call<Page<Ability>>("GET", "/workflows/abilities" + (cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""), {}, { cookie: `molis_work_locale=${locale}` })).body);
    const create = abilities.find(row => row.action.provider_id === PPT_PLUGIN_ID && row.action.capability_id === "ppt.create"), words = pageText(locale, "ppt");
    rows.push({ locale, title: create?.title, description: create?.description });
    expected.push({ locale, title: words("ppt.cap.create.title"), description: words("ppt.cap.create.description") });
  }
  assert.deepEqual(rows, expected);
});

test("the same completed step shows its action summary and link in each viewer's language", { timeout: 120_000 }, async t => {
  const summary_text = { owner: "workbench", key: "workbench.action-result.guidance-saved" } as const;
  const label_text = { owner: "workbench", key: "workbench.action-result.view-guidance" } as const;
  const action = deskAction("guidance", ["projects:settings"], { result_view: {
    summary: "Raw status", summary_text, link: { label: "Raw link", label_text, href_template: "/projects/{project_id}/" },
  } });
  const s = await openWorkflowsHome(t, { targets: [action] });
  const flow = await s.save("项目说明", [deskStep(action)]), id = await s.start(flow.workflow_id);
  assert.equal((await s.settled(id)).run.state, "done");
  for (const locale of ["zh", "en", "ja"] as const) {
    const { body, status } = await s.call<RunView>("GET", `/workflows/runs/${id}`, {}, { cookie: `molis_work_locale=${locale}` });
    assert.equal(status, 200);
    const shown = body.run.steps[0]!.presentation!, words = pageText(locale);
    assert.deepEqual([shown.summary, shown.link?.label, shown.link?.href], [words(summary_text.key), words(label_text.key), `/projects/${s.projectId}/`]);
    assert.deepEqual([shown.summary_text, shown.link?.label_text], [summary_text, label_text]);
  }
  assert.equal(s.reached.length, 1);
});
