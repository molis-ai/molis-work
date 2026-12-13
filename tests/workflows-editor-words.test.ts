import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { PPT_PLUGIN_ID } from "@molis-ai/molis-work-plugin-ppt";
import { WORKFLOWS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-workflows";
import { pageText } from "./fixtures/page-text.js";
import { openTestHome } from "./fixtures/test-home.js";
import { workflowChoices } from "./fixtures/workflows-actions.js";

test("Workflows shows a step's provider-owned title and description in the person's locale", { timeout: 120_000 }, async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Workflow step words", [WORKFLOWS_PLUGIN_ID, PPT_PLUGIN_ID]);
  type Choice = { ref: { provider_id: string; capability_id: string }; title: string; description: string };
  const rows = [], expected = [];
  for (const locale of ["zh", "en", "ja"] as const) {
    const choices = await workflowChoices(async cursor => {
      const url = new URL(`/projects/${project.project_id}/api/plugins/${WORKFLOWS_PLUGIN_ID}/workflows/steps/actions`, home.origin);
      if (cursor) url.searchParams.set("cursor", cursor);
      const response = await fetch(url, { headers: { cookie: `molis_work_locale=${locale}`, origin: home.origin, "x-molis-work-control-token": home.controlToken } });
      assert.equal(response.status, 200, await response.clone().text());
      return await response.json() as Page<Choice>;
    });
    const create = choices.find(row => row.ref.provider_id === PPT_PLUGIN_ID && row.ref.capability_id === "ppt.create");
    assert.ok(create);
    const words = pageText(locale, "ppt");
    rows.push({ locale, title: create.title, description: create.description });
    expected.push({ locale, title: words("ppt.cap.create.title"), description: words("ppt.cap.create.description") });
  }
  assert.deepEqual(rows, expected);
});
