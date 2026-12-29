import assert from "node:assert/strict";
import test from "node:test";
import { bindActionHandler, defineSubjectContextAction, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindPresentationValuesHandler, definePresentationOverviewAction, definePresentationValuesAction } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { pluginPagesFor } from "../apps/local-host/dist/plugin-page-authority.js";
import { deferred, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { probePlugin } from "./fixtures/probe-plugin.js";

test("Home delivers a row that missed the first paint even when its overview and placement arrived on time", { timeout: 60_000 }, async t => {
  const probe = probePlugin("home-row"), subject = { kind: "home-row-note", id: "one" };
  const overview = definePresentationOverviewAction("home-row.overview", "A note", [probe.read]);
  const reader = defineSubjectContextAction("home-row.note", subject.kind, "Read a note", [probe.read]);
  const values = definePresentationValuesAction("home-row.values", [subject.kind], "Note fields", [probe.read]);
  probe.manifest.actions = [...probe.manifest.actions ?? [], overview, reader, values];
  probe.manifest.presentation = {
    objects: [{ kind: subject.kind, fields: [{ key: "title", role: "title" }], forms: { row: { fields: ["title"] } } }],
    overview: { capability_id: overview.capability_id },
  };
  const release = deferred(), notified = deferred();
  const title = "Review the workshop schedule";
  let displays = 0;
  const plugin = probe.definition(() => ({ actions: [
    bindActionHandler(overview, () => ({ summary: { key: probe.id + ".summary" }, items: [subject], next_cursor: null, start: [] })),
    bindActionHandler(reader, (input, caller) => subjectContextPage({ subject, title, content: title, revision: "1" }, input, caller)),
    bindPresentationValuesHandler(values, async input => {
      const display = input.fields.includes("title");
      if (display) { displays++; await release.promise; }
      return { items: [{ subject, revision: "1", state: "ok", values: display ? { title } : {} }] };
    }),
  ] }));
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [plugin] } });
  const project = await f.project("Slow display");
  await f.host.inspectActions({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, permissions: [], audience: "user", principal: { kind: "human", entry: "workbench" } }, project.reference);
  const page = await fetch(f.origin + "/settings/appearance");
  const proof = /<meta name="molis-work-page-session" content="([^"]+)"/.exec(await page.text())?.[1];
  const cookie = page.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"))?.split(";")[0];
  assert.ok(proof && cookie);
  const read = async (body: unknown) => {
    const response = await f.request("/projects/" + project.project_id + "/api/host/surface-home", { method: "POST", authorized: false,
      headers: { cookie, "x-molis-work-page-session": proof }, body });
    const result = await response.json() as SurfaceHomeDisplay;
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  };
  const events = pluginPagesFor(f.home).events, late = events.late.bind(events);
  const unrelated = new AbortController();
  const leaked: string[] = [];
  t.after(events.subscribe(events.cursor, frame => {
    if (frame.kind === "invalidate" && frame.plugin_uuid === probe.id && frame.reader_partition_id !== undefined) leaked.push(frame.plugin_uuid);
  }, unrelated.signal));
  t.mock.method(events, "late", (...args: Parameters<typeof late>) => {
    late(...args);
    if (args[0].plugin_uuid === probe.id && args[1] === "home" && args[3] === project.project_id) notified.resolve();
  });
  const card = (home: SurfaceHomeDisplay) => home.groups.find(g => g.kind === "plugin" && g.owner_plugin_id === probe.id);
  try {
    const initial = await read({});
    assert.equal(card(initial)?.state, "reading");
    assert.equal(displays, 1);
    assert.equal(initial.display.rows.some(row => row.owner === probe.id), false);
    release.resolve();
    await notified.promise;
    const updated = await read({ slice: probe.id, slice_partition: project.project_id });
    assert.equal(card(updated)?.state, "ok");
    const row = updated.display.rows.find(item => item.owner === probe.id);
    assert.ok(row && "values" in row.read);
    assert.equal(row.read.values?.title, title);
    assert.deepEqual(leaked, [], "the late row belongs to the page session that read it");
    assert.equal(displays, 1, "the page picks up the completed display read without repeating it");
  } finally { release.resolve(); }
});
