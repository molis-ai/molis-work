import assert from "node:assert/strict";
import test from "node:test";
import { openProjectVersionStores } from "@molis-ai/molis-work-app-local-host";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { sendBarrier } from "./fixtures/assistant-send-journey.js";
import { pinnedArtifact } from "./fixtures/artifacts.js";

// specs/artifact-positioning A4b: in a 成果 version's detail, choose a Goal and record the version as its input.
for (const width of [1440, 390]) {
  test(`成果库 ${width}px: a version becomes a Goal's input from its own detail`, { timeout: 90_000 }, async t => {
    const b = await openGoalBrowser(t, "seeded", undefined, null); if (!b) return;
    const { command, sessionId, evaluate, waitFor, navigate, click, store, projectId } = b;
    await command("Emulation.setDeviceMetricsOverride", { width, height: width === 390 ? 844 : 950, deviceScaleFactor: 1, mobile: width === 390 }, sessionId);
    openProjectVersionStores(store).artifacts.commands.registerVersion({ project_id: projectId!, actor_id: "web-user", artifact_id: "pages-brief", version: 1,
      artifact_type_id: "io.molis.work.pages.document", schema_version: 1,
      producer: { plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", plugin_version: "1.0.0", binding_signature: "official-pages-binding" },
      content: { kind: "inline", payload: { title: "需求说明", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "范围与验收" }] }] } } },
      ...pinnedArtifact("需求说明", { kind: "pages_document", id: "brief" }, "1") });
    // QRF-06: the Goal form is available even while a real Assistant reference response is still on its way.
    const subject = encodeURIComponent(JSON.stringify(["pages-brief", 1]));
    const barrier = await sendBarrier(b, [{ urlPattern: `*/api/assistant/related*id=${subject}`, requestStage: "Response" }]);
    try {
      await navigate(() => command("Page.navigate", { url: `${b.origin}/projects/${projectId}/artifacts/pages-brief/versions/1` }, sessionId));
      await waitFor("document.body.dataset.desktopSurface === 'artifacts' && Boolean(document.querySelector('[data-artifact-attach-target] summary'))", 15_000);
      const held = await barrier.next();
      assert.equal(held.responseStatusCode, 200);
      assert.equal(await evaluate("document.querySelector('[data-artifact-no-references]').hidden"), true);
      await barrier.release(held);
    } finally { await barrier.close(); }
    await waitFor("document.querySelector('[data-artifact-no-references]')?.checkVisibility()", 15_000);
    assert.match(await evaluate<string>("document.querySelector('[data-artifact-links]').innerText"), /还没有引用这一版的对象/);

    await click("[data-artifact-attach-target] summary");
    const target = JSON.stringify({ kind: "goal", id: "V1" });
    await waitFor(`[...document.querySelectorAll('[data-artifact-attach-target] select option')].some(option => option.value === ${JSON.stringify(target)})`, 10_000);
    await evaluate(`(() => { const select = document.querySelector('[data-artifact-attach-target] select'); select.value = ${JSON.stringify(target)}; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await click("[data-artifact-attach-target-form] button[type=submit]");
    // The detail reloads and 「被谁引用」 names the Goal under Goals, as an input, opening it as a workbench item (RAC-2085).
    await waitFor("Boolean(document.querySelector('[data-artifact-links] [data-artifact-linked-plugin] a[data-workbench-item-plugin=\"goals\"][data-workbench-item-id=\"V1\"]'))", 15_000);
    assert.match(await evaluate<string>("document.querySelector('[data-artifact-links] li').innerText"), /输入/);
    const inputs = await evaluate<{ inputs: Array<{ reference: { artifact_id: string; version: number }; proposed: boolean }> }>(
      `fetch(${JSON.stringify(`/projects/${projectId}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/V1/artifact-inputs`)}).then(response => response.json())`);
    assert.deepEqual(inputs.inputs.map(item => [item.reference.artifact_id, item.reference.version, item.proposed]), [["pages-brief", 1, false]]);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
  });
}
