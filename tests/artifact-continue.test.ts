import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { openTestHome } from "./fixtures/test-home.js";

// specs/artifact-positioning A4b: 「从这一版继续」 starts a new object with the pinned version's content, in the plugin the
// person chose; the version and the original object are left as they are.
test("a pinned document, form, deck and table each continue as a new object of their own plugin", { timeout: 60_000 }, async t => {
  // Pinning is a Home project's: the project library and the plugin library commit one transaction (batch 06 N12), so the project
  // lives in a test Home rather than a standalone library.
  const home = await openTestHome(t);
  const project = await home.createProject("Artifact continue", ["pages", "form", "ppt", "dataset"]);
  const { origin, controlToken } = home, base = `${origin}/projects/${project.project_id}`;
  const post = async (path: string, body: unknown, status = 200) => {
    const response = await fetch(base + path, { method: "POST", body: JSON.stringify(body),
      headers: { "content-type": "application/json", origin, "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID() } });
    assert.equal(response.status, status, `${path}: ${await response.clone().text()}`);
    return await response.json() as Record<string, any>;
  };
  const get = async (path: string) => await (await fetch(base + path)).json() as Record<string, any>;
  const detail = async (artifact: { artifact_id: string; version: number }) => await (await fetch(`${base}/artifacts/${encodeURIComponent(artifact.artifact_id)}/versions/${artifact.version}`,
    { headers: { "x-molis-work-fragment": "artifact-workbench" } })).text();
  const continueFrom = async (artifact: { artifact_id: string; version: number }, plugin_id: string) => (await post("/api/artifacts/continue", { reference: artifact, plugin_id }, 201)).open as { surface: string; id: string; title: string };

  // Pages: a new document with the version's title and text.
  const page = (await post("/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages", { title: "方案", markdown: "第一稿" })).document as { id: string; version: number };
  const pinnedPage = (await post(`/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${page.id}/promote`, { expected_version: page.version })).artifact as { artifact_id: string; version: number };
  assert.match(await detail(pinnedPage), /data-artifact-continue="94020ba8-1177-4976-a21a-f2ee58b702e2"[^>]*>在 Pages 继续</);
  const pageOpen = await continueFrom(pinnedPage, "94020ba8-1177-4976-a21a-f2ee58b702e2");
  assert.notEqual(pageOpen.id, page.id);
  assert.equal(pageOpen.surface, "pages");
  const copiedPage = (await get(`/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${pageOpen.id}`)).document as { title: string; body: unknown };
  assert.equal(copiedPage.title, "方案");
  assert.match(JSON.stringify(copiedPage.body), /第一稿/);

  // Forms: the questions come along; answers never do.
  let form = (await post("/api/plugins/320281a5-951e-4d88-8059-982a0578e75e/forms", { title: "满意度" })).form as { id: string; version: number };
  form = (await post(`/api/plugins/320281a5-951e-4d88-8059-982a0578e75e/forms/${form.id}`, { description: "季度回访", questions: [{ type: "text", title: "哪里可以更好？", required: true }], expected_version: form.version })).form;
  const pinnedForm = (await post(`/api/plugins/320281a5-951e-4d88-8059-982a0578e75e/forms/${form.id}/promote`, { expected_version: form.version })).artifact as { artifact_id: string; version: number };
  const formOpen = await continueFrom(pinnedForm, "320281a5-951e-4d88-8059-982a0578e75e");
  const copiedForm = (await get(`/api/plugins/320281a5-951e-4d88-8059-982a0578e75e/forms/${formOpen.id}`)).form as { title: string; description: string; questions: Array<{ title: string }> };
  assert.deepEqual([copiedForm.title, copiedForm.description, copiedForm.questions.map(question => question.title)], ["满意度", "季度回访", ["哪里可以更好？"]]);

  // W5-01-PPT-02: slides and colours, using the current Runtime collection route.
  let deck = (await post("/api/plugins/a1be8c16-c50b-45ea-9235-3bc9a4df9e89/ppt", { title: "周会" })).presentation as { id: string; version: number };
  deck = (await post(`/api/plugins/a1be8c16-c50b-45ea-9235-3bc9a4df9e89/ppt/${deck.id}`, { slides: [{ title: "进展", bullets: ["上线", "复盘"], notes: "" }], expected_version: deck.version })).presentation;
  const pinnedDeck = (await post(`/api/plugins/a1be8c16-c50b-45ea-9235-3bc9a4df9e89/ppt/${deck.id}/promote`, { expected_version: deck.version })).artifact as { artifact_id: string; version: number };
  const deckOpen = await continueFrom(pinnedDeck, "a1be8c16-c50b-45ea-9235-3bc9a4df9e89");
  const copiedDeck = (await get(`/api/plugins/a1be8c16-c50b-45ea-9235-3bc9a4df9e89/ppt/${deckOpen.id}`)).presentation as { title: string; slides: Array<{ title: string; bullets: string[] }> };
  assert.deepEqual([copiedDeck.title, copiedDeck.slides.map(slide => [slide.title, slide.bullets])], ["周会", [["进展", ["上线", "复盘"]]]]);

  // Dataset: columns and rows.
  let table = (await post("/api/plugins/2c190cf4-acdf-4090-b805-ddfbc6327da3/datasets", { title: "预算" })).dataset as { id: string; version: number; columns: Array<{ id: string }> };
  table = (await post(`/api/plugins/2c190cf4-acdf-4090-b805-ddfbc6327da3/datasets/${table.id}`, { columns: [{ id: "c1", name: "项目", type: "text" }, { id: "c2", name: "金额", type: "number" }],
    rows: [{ id: "r1", cells: { c1: "差旅", c2: "1200" } }], expected_version: table.version })).dataset;
  const pinnedTable = (await post(`/api/plugins/2c190cf4-acdf-4090-b805-ddfbc6327da3/datasets/${table.id}/promote`, { expected_version: table.version })).artifact as { artifact_id: string; version: number };
  const tableOpen = await continueFrom(pinnedTable, "2c190cf4-acdf-4090-b805-ddfbc6327da3");
  const copiedTable = (await get(`/api/plugins/2c190cf4-acdf-4090-b805-ddfbc6327da3/datasets/${tableOpen.id}`)).dataset as { title: string; columns: Array<{ name: string }>; rows: Array<{ cells: Record<string, string> }> };
  assert.deepEqual([copiedTable.title, copiedTable.columns.map(column => column.name), copiedTable.rows.map(row => Object.values(row.cells))], ["预算", ["项目", "金额"], [["差旅", "1200"]]]);

  // Only a plugin that declares it can continue from a type is accepted.
  await post("/api/artifacts/continue", { reference: pinnedTable, plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2" }, 400);
});
