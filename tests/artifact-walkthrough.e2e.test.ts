import assert from "node:assert/strict";
import test from "node:test";
import { openProjectVersionStores } from "@molis-ai/molis-work-app-local-host";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pinnedArtifact } from "./fixtures/artifacts.js";

// What the artifact-positioning walkthrough in an isolated Home turned up (desktop and 390), each kept fixed here.
for (const width of [1440, 390]) {
  test(`成果库 ${width}px: titles, the side panel, the Goal card and the import dialog read as one product`, { timeout: 120_000 }, async t => {
    const b = await openGoalBrowser(t, "seeded", undefined, null); if (!b) return;
    const { command, sessionId, evaluate, waitFor, click, navigate, store, projectId } = b;
    await command("Emulation.setDeviceMetricsOverride", { width, height: width === 390 ? 844 : 950, deviceScaleFactor: 1, mobile: width === 390 }, sessionId);
    const library = openProjectVersionStores(store);
    library.artifacts.commands.registerVersion({ project_id: projectId!, actor_id: "web-user", artifact_id: "pages-brief", version: 1,
      artifact_type_id: "io.molis.work.pages.document", schema_version: 1,
      producer: { plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", plugin_version: "1.0.0", binding_signature: "94020ba8-1177-4976-a21a-f2ee58b702e2" },
      content: { kind: "inline", payload: { title: "需求说明", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "范围与验收" }] }] } } },
      ...pinnedArtifact("需求说明", { kind: "pages_document", id: "brief" }, "1") });
    const scope = { kind: "personal" as const, id: projectId! };
    createContextLedger(store.db, { authorize: () => true }).commands.put({ actor_id: "web-user", scope }, { key: "goal.output:V1:fixture", type: "goal.output", cause: "goals.deliverable",
      source: { module: "plugins", plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", object_type: "goal", id: "V1", version: null, scope }, target: { module: "artifacts", id: "pages-brief", version: 1, scope } });

    // A direct link opens the workbench on the version, and the tab is named after it, not its address.
    await navigate(() => command("Page.navigate", { url: `${b.origin}/projects/${projectId}/artifacts/pages-brief/versions/1` }, sessionId));
    await waitFor("document.body.dataset.desktopSurface === 'artifacts' && Boolean(document.querySelector('[data-artifact-links]'))", 15_000);
    assert.match(await evaluate<string>("document.title"), /^需求说明 · /);
    // 「被谁引用」 keeps the Goal's name and its role apart.
    assert.ok(await evaluate<number>("parseFloat(getComputedStyle(document.querySelector('[data-artifact-links] li span')).marginLeft)") >= 4);

    // The side panel groups 成果 by the names owners declare, and opens a version in the 成果库.
    await evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'files', focus: true } }))");
    await waitFor("[...document.querySelectorAll('.side-files-group h3')].some(h => h.textContent === '项目成果')", 15_000);
    const groups = await evaluate<string>("[...document.querySelectorAll('[data-side-file]')].map(row => row.closest('section')?.innerText ?? '').join('|')");
    assert.doesNotMatch(groups, /io\.molis\.work\.pages\.document/);
    assert.match(groups, /文档/);

    // The Goal page's card names the type as Pages declares it, and does not claim no plugin can read it.
    const goal = await evaluate<string>(`fetch(${JSON.stringify(`/projects/${projectId}/goals/V1`)}, { headers: { "x-molis-work-fragment": "goal-document" } }).then(r => r.text())`);
    const card = goal.slice(goal.indexOf("<h3>交付物</h3>"));
    assert.match(card, /需求说明/);
    assert.doesNotMatch(card.slice(0, 2000), /没有兼容插件/);
    assert.match(card.slice(0, 2000), /文档 · io\.molis\.work\.pages\.document/);
    // The Goal's overview says what it hands in, without opening 「完成要求」 (F6), and leads there.
    assert.match(goal, /data-event-reader="requirements" data-goal-deliverables-entry><span>交付物<\/span><span>1 份<\/span>/);

    // Importing is the side panel's 资料 tab (specs/project-knowledge PMAT-14); its dialog has room around its content at every width.
    await evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'files' } }))");
    await waitFor("Boolean(document.querySelector('[data-knowledge-import-open]')?.getClientRects().length)", 10_000);
    await click("[data-knowledge-import-open]");
    await waitFor("document.querySelector('[data-knowledge-import-dialog]')?.open === true");
    assert.ok(await evaluate<number>("parseFloat(getComputedStyle(document.querySelector('[data-knowledge-import-dialog] form')).paddingLeft) + parseFloat(getComputedStyle(document.querySelector('[data-knowledge-import-dialog]')).paddingLeft)") >= 16);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
  });
}
