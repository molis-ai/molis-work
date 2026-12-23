import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { PPT_PLUGIN_ID } from "@molis-ai/molis-work-plugin-ppt";
import type { Ability } from "@molis-ai/molis-work-plugin-workflows";
import { pageText } from "./fixtures/page-text.js";
import { workflowChoices } from "./fixtures/workflows-actions.js";
import { openWorkflowsHome } from "./fixtures/workflows-home.js";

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
