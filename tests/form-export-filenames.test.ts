import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { ActionExecutionContext, ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { formActions, createFormActionHandlers } from "@molis-ai/molis-work-plugin-form";
import { openFormStore } from "./fixtures/plugin-home-stores.js";
import { pagePack } from "./fixtures/page-text.js";

// The names a form is exported under (src/fillpage.ts formFillPageFilename and formResultsCsvFilename): the title is cut at 80 characters, not 80 UTF-16 units.
// One 🟢 is one character and two units, so a cut by units kept only part of such a title and could stop between its two halves.

const wide = (count: number) => "🟢".repeat(count);
const PAGE = " · 填写页.html", TABLE = " · 答卷.csv";
/** True when the name survives being written as UTF-8 and read back: half of a two-unit character does not. */
const whole = (name: string) => Buffer.from(name, "utf8").toString("utf8") === name;

/** A form with this title in a real Form library, and the names the two actions give its fill page and its results table. */
async function exported(t: import("node:test").TestContext, title: string) {
  const home = await mkdtemp(join(tmpdir(), "form-export-names-"));
  const forms = openFormStore(home, "p");
  const uninstallText = installTextForTest({ packs: [pagePack("workbench", "zh"), pagePack("form", "zh")], locale: "zh" });
  t.after(async () => { uninstallText(); forms.close(); await rm(home, { recursive: true, force: true }); });
  const handlers: ActionHandlerBinding[] = createFormActionHandlers({ ...ownPartitionStores(run => run(forms)), modelAvailability: () => ({ available: true }) });
  const caller: ActionExecutionContext = { actor_id: "web-user", project_id: "p", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], beforeEffect: async () => {} };
  const form = forms.create({ title });
  forms.update(form.id, { questions: [{ id: "q1", type: "text", title: "你的建议", required: false }] });
  const filename = async (definition: { capability_id: string }) => {
    const handler = handlers.find(item => item.capability_id === definition.capability_id)!;
    return (await (handler.handle(caller, { id: form.id }) as Promise<{ filename: string }>)).filename;
  };
  return { page: await filename(formActions.fillPage), table: await filename(formActions.csv) };
}

test("RAC-1873 RAC-1875 both export names keep the last character across the 80th UTF-16 unit", async t => {
  const title = "a" + wide(40);
  const { page, table } = await exported(t, title);
  assert.ok(whole(page), "the fill page name has no half character");
  assert.ok(whole(table), "the results table name has no half character");
  assert.equal(page, title + PAGE);
  assert.equal(table, title + TABLE);
});

for (const title of [wide(80), "x".repeat(80)]) {
  test(`RAC-1874 RAC-1876 both export names keep all 80 characters (${title.length} UTF-16 units)`, async t => {
    assert.deepEqual(await exported(t, title), { page: title + PAGE, table: title + TABLE });
  });
}
