import assert from "node:assert/strict";
import test from "node:test";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ONBOARDING_DOCUMENTS_INPUT_SCHEMA, ONBOARDING_DOCUMENTS_RESULT_SCHEMA } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import type { AutomationReportSaveResult } from "@molis-ai/molis-work-contracts/services/automation-recommender";
import { openAutomationBrowser } from "./fixtures/automation-recommendations-browser.js";
import { PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID, signedPackage, withStage } from "./fixtures/code-package.js";
import { mac, operate, operationsOf, person } from "./fixtures/home-sandbox.js";

// The old Studio's suggestion button went with it (113-5 K1); saving a suggestion as a Pages document is the same from the Home entry.
// The file keeps its name because scripts/run-tests/pool.mjs times it by that name.
test("AUT-07: a suggestion saves one editable Pages document and opens it", { timeout: 95_000 }, async t => {
  const { fixture, project, page, base, go, navigate, loaded } = await openAutomationBrowser(t);
  await go("/");
  const open = `[data-automation-open="${project.project_id}"]`;
  await page.wait("!!document.querySelector(" + JSON.stringify(open) + ")");
  await page.click(open);
  await loaded();
  await page.click("[data-automation-save]");
  await page.wait("document.querySelector('[data-automation-progress]')?.textContent.includes('文稿')");
  assert.equal(await page.evaluate("document.querySelector('[data-automation-error]').hidden"), true);
  const saved = await fixture.web.get<{ documents: Array<{ id: string }> }>(base + "/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages");
  assert.equal(saved.documents.length, 1);
  await navigate(() => page.click("[data-automation-save]"));
  await page.wait("document.querySelector('iframe[data-plugin-frame=pages]')?.checkVisibility() || new URL(location.href).searchParams.get('openItem') === " + JSON.stringify(saved.documents[0]!.id));
});

// A signed package runs only in the macOS sandbox: the macOS CI job runs this case.
test("BLIND-28 saves only to the document plugin the person selects in this project", { ...mac, timeout: 95_000 }, async t => {
  const { fixture, project, base, page, go, loaded } = await openAutomationBrowser(t);
  const pagesId = "94020ba8-1177-4976-a21a-f2ee58b702e2";
  const bundle = signedPackage(undefined, (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = `export default { start({ services }) {
      const notes = () => JSON.parse(services.storage.get("notes") ?? "[]");
      return { kind: "app", views: [], actions: [
        { capability_id: ${JSON.stringify(PACKAGE_ACTIONS.list)}, version: 1, handle: () => notes() },
        { capability_id: ${JSON.stringify(PACKAGE_ACTIONS.add)}, version: 1, handle: (_caller, input) => {
          const id = input.request_id, rows = notes();
          if (!rows.some(row => row.id === id)) {
            rows.push({ id, text: input.markdown });
            services.storage.set("notes", JSON.stringify(rows));
          }
          return { parts: [{ subject: { kind: "note", id }, open: { surface: ${JSON.stringify(manifest.plugin_uuid)}, id, title: input.title } }] };
        } }
      ] };
    } };`;
    withStage(files, manifest);
    return { ...manifest, actions: manifest.actions!.map(def => def.capability_id !== PACKAGE_ACTIONS.add ? def : {
      ...def, action: { ...def.action, audiences: ["user"], subject_kinds: ["note"],
        input_schema: ONBOARDING_DOCUMENTS_INPUT_SCHEMA, output_schema: ONBOARDING_DOCUMENTS_RESULT_SCHEMA,
        intake: { intake_id: "notes.documents", item_kind: "note", accepts: [{ kind: "documents" }] } },
    }) };
  });
  const preview = await fixture.web.post<{ preview_id: string }>(base + "/api/plugin-trust/install/preview", { bundle });
  await fixture.web.post(base + "/api/plugin-trust/install/confirm", { preview_id: preview.preview_id, consent: true });
  const other = await fixture.createProject("Pages only", ["pages"]);
  await go("/");
  await fixture.host.closeProject(project.reference);
  const route = (id: string) => "/projects/" + id + "/api/automation/recommendations";
  const token = (id: string) => page.evaluate<string>(`molisWorkRequest(${JSON.stringify(route(id))}).then(report => report.save_token)`);
  const save_token = await token(project.project_id);
  const choice = await fixture.web.post<AutomationReportSaveResult>(route(project.project_id) + "/save", { save_token });
  assert.ok("status" in choice && choice.status === "selection_required");
  assert.deepEqual(choice.candidates.map(item => item.plugin_uuid).sort(), [pagesId, PACKAGE_PLUGIN_ID].sort());
  assert.equal(choice.candidates.find(item => item.plugin_uuid === PACKAGE_PLUGIN_ID)?.name, bundle.payload.manifest.name);
  const otherToken = await token(other.project_id);
  await assert.rejects(fixture.web.post(route(other.project_id) + "/save", { save_token: otherToken, plugin_uuid: PACKAGE_PLUGIN_ID }), { code: "actions.input_invalid" });
  const pages = async (id: string) => (await fixture.web.get<{ documents: { id: string }[] }>(`/projects/${id}/api/plugins/${pagesId}/pages`)).documents;
  const client = fixture.host.actionClient(project.reference), caller = person(project.project_id);
  const list = async () => await operate(client, caller, await operationsOf(client, caller), "notes.list", {}) as { id: string; text: string }[];
  assert.deepEqual(await list(), []);
  assert.deepEqual(await pages(other.project_id), []);
  await page.click(`[data-automation-open="${project.project_id}"]`);
  await loaded();
  await page.click("[data-automation-save]");
  const chooser = "[data-automation-destination]";
  await page.wait(`document.querySelector("${chooser} [role=combobox]")?.getAttribute("aria-expanded") === "true"`);
  assert.deepEqual(await pages(project.project_id), []);
  assert.deepEqual(await list(), []);
  const selected = await page.evaluate<number>(`Array.from(document.querySelector("${chooser} select").options).findIndex(option => option.value === ${JSON.stringify(PACKAGE_PLUGIN_ID)})`);
  assert.ok(selected >= 0);
  await page.click(`${chooser} [data-mw-select-option="${selected}"]:not(:disabled)`);
  await page.wait("document.querySelector('[data-automation-save]').textContent.trim() === globalThis.t.text('workbench.automation.open-document')");
  const notes = await list();
  assert.equal(notes.length, 1);
  assert.ok(notes[0]!.text.includes("review-tests"));
  assert.deepEqual(await pages(project.project_id), []);
});
