import { promptHash } from "@molis-ai/molis-work-service-prompts";
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import type { PromptOverridesFile } from "@molis-ai/molis-work-contracts/services/prompts";
import type { PluginPackageExport } from "@molis-ai/molis-work-contracts/services/kit";
import { homeAgentDefinitions, pluginPackageExport, promptOverrideActions } from "@molis-ai/molis-work-app-local-host/testing";
import { CONTENT_PLUGIN_ID, contentBundle } from "./fixtures/content-package.js";
import { kitHost } from "./fixtures/kit-host.js";
import { packageAuthor } from "./fixtures/code-package.js";

// 「导出这个包」 (specs/archive/capability-pack/contract-design.md §4.9, CPK-06): a content package exactly as kept, installed again elsewhere with the
// same UUID and package contents; the person's prompt edits out to a file and back row by row.

const rejects = (code: string) => (error: unknown) => (error as { code?: string }).code === code;

test("a blank row refuses the whole import at preview and leaves only the earlier valid file to confirm", async t => {
  const h = await kitHost(t), { prompts } = homeAgentDefinitions(h.f.home);
  const db = new DatabaseSync(join(h.f.home, "home", "home.db"), { readOnly: true });
  t.after(() => db.close());
  const owner_id = "system:knowledge", key = `${owner_id}/knowledge.locate`;
  const row = (prompt_id: string, body: string) => ({ owner_id, prompt_id, title: "Prompt", base_hash: prompts.defaultHash(`${owner_id}/${prompt_id}`), body });
  const preview = (...overrides: PromptOverridesFile["overrides"]) =>
    h.invoke<{ preview_id: string; rows: Array<{ row_id: string }> }>(promptOverrideActions.preview,
      { file: { format: "molis.prompt-overrides", format_version: 1, exported_at: new Date().toISOString(), overrides } });
  const exact = " \n\t\uFEFFKeep these spaces.\u3000\n ";
  const held = await preview(row("knowledge.locate", exact));
  const snapshot = () => ["prompt_edits", "prompt_edit_history", "personal_prompt_edits_replica_changes",
    "personal_prompt_edits_replica_outbox"].map(table => db.prepare(`SELECT * FROM ${table}`).all());
  const before = snapshot();
  for (const blank of ["", "  ", "\n", "\t", "\uFEFF", "\u3000", " \n\t\uFEFF\u3000"]) {
    await assert.rejects(preview(row("knowledge.organize", "Also skipped"), row("knowledge.locate", blank)), rejects("actions.input_invalid"));
    assert.deepEqual(snapshot(), before);
  }
  const done = await h.invoke<{ applied: unknown[] }>(promptOverrideActions.confirm, { preview_id: held.preview_id, row_ids: [held.rows[0]!.row_id] });
  assert.deepEqual(done.applied, [{ key, revision: 1 }]);
  assert.equal(prompts.edit(key)!.body, exact);
  assert.equal(db.prepare("SELECT body FROM prompt_edit_history WHERE key = ?").get(key)!.body, exact);
});

test("CPK-06: a content package exports as kept and installs in another Home with the same UUID and package contents; a code package, preinstalled or not, is not exported", { timeout: 180_000 }, async t => {
  const a = await kitHost(t), b = await kitHost(t), publisher = packageAuthor(), bundle = contentBundle(publisher);
  await a.install(bundle);
  const packs = (await a.kit()).packs, content = packs.find(pack => pack.source?.plugin_id === CONTENT_PLUGIN_ID)!;
  assert.equal(content.export.package, true);
  const file = await a.invoke<PluginPackageExport>(pluginPackageExport, { install_id: content.source!.install_id });
  assert.deepEqual(JSON.parse(file.content), bundle, "the bundle as installed");
  const installed = await b.install(JSON.parse(file.content));
  assert.equal(installed.plugin_id, file.plugin_id);
  const coding = packs.find(pack => pack.source?.plugin_id === "4195638c-0ef3-4d89-9f95-e97baad5e8c8")!;
  assert.equal(coding.export.package, false);
  // 129-6 ⑤a: the same answer as for any code package.
  await assert.rejects(a.invoke(pluginPackageExport, { install_id: coding.source!.install_id }), {
    code: "plugin.export_unavailable", text_key: "workbench.plugin-package.error.content-only", details: { reason: "not_content_package" },
  });
});

test("CPK-06: prompt edits go out to a file and back row by row; a file written against another default comes back marked", { timeout: 120_000 }, async t => {
  const h = await kitHost(t);
  const empty = await h.invoke<PromptOverridesFile>(promptOverrideActions.export, {});
  assert.deepEqual(empty.overrides, [], "nothing edited yet");
  const prompt = (await h.kit()).entries.find(entry => entry.kind === "prompt")!;
  if (prompt.kind !== "prompt") throw new Error("no prompt");
  const key = `${prompt.ref.owner_id}/${prompt.ref.prompt_id}`;
  const fileOf = (base_hash: string, body: string): PromptOverridesFile => ({ format: "molis.prompt-overrides", format_version: 1, exported_at: new Date().toISOString(),
    overrides: [{ ...prompt.ref, title: "文件里的标题", base_hash, body }] });
  type Preview = { preview_id: string; rows: Array<{ row_id: string; status: string; title: string; diff: { rows: unknown[] } }> };
  const stale = await h.invoke<Preview>(promptOverrideActions.preview, { file: fileOf(promptHash("另一份默认"), "改过的正文") });
  assert.equal(stale.rows[0]!.status, "default_changed");
  assert.notEqual(stale.rows[0]!.title, "文件里的标题", "the register's title, not the file's");
  const body = "改过的正文\n" + "📗".repeat(20_001) + "末尾";
  const fresh = await h.invoke<Preview>(promptOverrideActions.preview, { file: fileOf(homeAgentDefinitions(h.f.home).prompts.view(key).default_hash, body) });
  assert.equal(fresh.rows[0]!.status, "applicable");
  assert.ok(fresh.rows[0]!.diff.rows.length > 0);
  // No clock on a preview: the person's newer preview takes the place of the earlier one, so only one is held each.
  await assert.rejects(h.invoke(promptOverrideActions.confirm, { preview_id: stale.preview_id, row_ids: [stale.rows[0]!.row_id] }), rejects("prompts.overrides_preview_unknown"));
  const done = await h.invoke<{ applied: Array<{ key: string; revision: number }> }>(promptOverrideActions.confirm, { preview_id: fresh.preview_id, row_ids: [fresh.rows[0]!.row_id] });
  assert.deepEqual(done.applied.map(row => row.key), [`${prompt.ref.owner_id}/${prompt.ref.prompt_id}`]);
  const out = await h.invoke<PromptOverridesFile>(promptOverrideActions.export, {});
  assert.deepEqual(out.overrides.map(row => [row.owner_id, row.prompt_id, row.body]), [[prompt.ref.owner_id, prompt.ref.prompt_id, body]]);
  const again = await h.invoke<Preview>(promptOverrideActions.preview, { file: out });
  assert.equal(again.rows[0]!.status, "same");

  const first = { ...out.overrides[0]!, body: "先核实原资料" }, second = { ...first, body: "请检查日期" };
  const choices = await h.invoke<Preview>(promptOverrideActions.preview, { file: { ...out, overrides: [first, first, second] } });
  assert.equal(choices.rows.length, 3, "the preview includes every row, including repeats");
  await assert.rejects(h.invoke(promptOverrideActions.confirm, { preview_id: choices.preview_id, row_ids: choices.rows.map(row => row.row_id) }), rejects("actions.input_invalid"));
  const selected = await h.invoke<{ applied: Array<{ key: string; revision: number }> }>(promptOverrideActions.confirm, { preview_id: choices.preview_id, row_ids: [choices.rows[0]!.row_id, choices.rows[1]!.row_id] });
  assert.deepEqual(selected.applied, [{ key: done.applied[0]!.key, revision: done.applied[0]!.revision + 1 }]);
  const exported = await h.invoke<PromptOverridesFile>(promptOverrideActions.export, {});
  assert.deepEqual(exported.overrides.map(row => row.body), [first.body]);
});
