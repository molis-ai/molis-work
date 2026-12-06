import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { bindActionHandler, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { definePresentationOverviewAction } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { replaceHomeSlice } from "@molis-ai/molis-work-app-workbench";
import { pluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { withContextJourneys } from "../apps/local-host/dist/context-onboarding-store.js";
import { probePlugin } from "./fixtures/probe-plugin.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { installRecordsOf } from "./fixtures/plugin-installations.js";

// surface-composition §14.6: a protected home response's words, read in another language without composing again.
const route = "/api/host/surface-home";
type Locales = { texts?: { ref: string; owner: string; packs: { owner: string; locale: string; messages: Record<string, string> }[] }[] };

const words = (half: string) => (locale: string) => ({
  "surface-dual.project-summary": locale === "en" ? `Project ${half} in {project}` : `${half} 项目 {project}`,
  "surface-dual.note": locale === "en" ? `Note from ${half}` : `${half} 的说明`,
  "surface-dual.unshown": "never shown",
});

function withLocales(definition: PluginDefinition, half: string) {
  const manifest = { ...definition.manifest, ui: { ...definition.manifest.ui, locales: { default: "zh", available: ["zh", "en"], text_prefix: "surface-dual" } } };
  const messages = words(half);
  return { definition: { ...definition, manifest }, localePacks: () => pluginLocaleReader(manifest, path => {
    const locale = /^locales\/(zh|en)\.json$/u.exec(path)?.[1];
    return locale ? JSON.stringify({ format_version: 1, owner: manifest.plugin_uuid, locale, messages: messages(locale) }) : null;
  }) };
}

async function fixture(t: TestContext) {
  const dual = probePlugin("surface-dual", true);
  Object.assign(dual.actions.project.action, { intake: { intake_id: "surface-dual.project", item_kind: "surface-dual-item", title: "Item", verb: "Start",
    describe: "Start a blank item", accepts: [], examples: [], start: { title: "Start an item", hint: "Begin with a blank one." } } });
  const overview = definePresentationOverviewAction("surface-dual.overview", 1, "Project overview", [dual.read]);
  const start = { capability_id: dual.actions.project.capability_id, version: dual.actions.project.version };
  dual.manifest.actions = [...dual.manifest.actions ?? [], overview];
  dual.manifest.presentation = { objects: [], overview: { capability_id: overview.capability_id, version: overview.version,
    note: { key: "surface-dual.note" }, start: [start] } };
  let reads = 0;
  const project = dual.definition(() => ({ actions: [bindActionHandler(overview, async (_input, caller) => {
    reads++;
    return { summary: { key: "surface-dual.project-summary", args: [{ name: "project", kind: "text", text: caller.project_id! }] }, items: [], next_cursor: null, start: [start] };
  })] }));
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [withLocales(project, "project")] } });
  const created = await f.project("Words"), prefix = "/projects/" + created.project_id;
  const shell = await fetch(f.origin + prefix + "/");
  const cookie = shell.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"))?.split(";")[0];
  const proof = /<meta name="molis-work-page-session" content="([^"]+)"/u.exec(await shell.text())?.[1];
  assert.ok(cookie && proof);
  const headers = { cookie, "x-molis-work-page-session": proof };
  await f.host.inspectActions({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: created.project_id, permissions: [], audience: "user", principal: { kind: "human", entry: "workbench" } }, created.reference);
  const read = async () => {
    const response = await f.request(prefix + route, { method: "POST", body: {}, authorized: false, headers });
    assert.equal(response.status, 200, await response.clone().text());
    return await response.json() as SurfaceHomeDisplay;
  };
  const locales = (query: Record<string, string | string[]>, extra: Record<string, string> = {}) => {
    const parameters = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) for (const item of [value].flat()) parameters.append(key, item);
    return f.request(prefix + "/api/ui/locales?" + parameters, { authorized: false, headers: { ...headers, ...extra } });
  };
  return { ...f, dual, created, prefix, headers, read, locales, reads: () => reads };
}

test("X1-08 a dual card keeps the other partition's overview, opening control and word grant during a partial read", async t => {
  const f = await fixture(t), original = await f.read();
  const project = f.created.project_id, id = f.dual.id;
  const projectCard = original.groups.find(group => group.owner_plugin_id === id && group.kind === "plugin")!;
  assert.equal(original.overview_partitions?.[id], project);
  const grant = original.surface_text?.find(text => text.owner === id);
  assert.equal(grant?.partition_id, project);
  const read = async (partition: string | null) => {
    const response = await f.request(f.prefix + route, { method: "POST", authorized: false, headers: f.headers, body: { slice: id, slice_partition: partition } });
    assert.equal(response.status, 200); return await response.json() as SurfaceHomeDisplay;
  };
  const home = await read(null), foreign = await read("outside-this-project");
  assert.equal(f.reads(), 1);
  assert.equal(foreign.groups.some(group => group.owner_plugin_id === id), false);
  const combined = replaceHomeSlice({ ...original, slice_partitions: { ...original.slice_partitions, [id]: [null, project] } }, home, id, null);
  assert.deepEqual(combined.groups.find(group => group.kind === "plugin" && group.owner_plugin_id === id)?.plugin_card?.summary, projectCard.plugin_card?.summary);
  assert.deepEqual(combined.groups.find(group => group.kind === "plugin" && group.owner_plugin_id === id)?.plugin_card?.open, projectCard.plugin_card?.open);
  assert.ok(combined.surface_text?.some(text => text.ref === grant!.ref));
  const updated = replaceHomeSlice(combined, await read(project), id, project);
  assert.deepEqual(updated.slice_partitions?.[id], [null, project]);
  assert.equal(updated.surface_text?.some(text => text.ref === grant!.ref), false);
  assert.equal(f.reads(), 2);
});

test("SCS-12 the home's own words switch language from their exact source, with no second composition or overview read", { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  const home = await f.read();
  assert.equal(f.reads(), 1);
  const text = home.surface_text?.filter(item => item.owner === f.dual.id) ?? [];
  assert.equal(text.length, 1, JSON.stringify(home.surface_text));
  assert.deepEqual(text[0]!.positions, ["group:" + f.dual.id]);
  for (const [locale, summary, note] of [["en", "Project project in {project}", "Note from project"], ["zh", "project 项目 {project}", "project 的说明"]] as const) {
    const answer = await f.locales({ locale, surface_text: text[0]!.ref });
    assert.equal(answer.status, 200, await answer.clone().text());
    const { texts } = await answer.json() as Locales;
    assert.equal(texts?.length, 1);
    const pack = texts![0]!.packs.find(item => item.locale === locale);
    assert.deepEqual(pack?.messages, { "surface-dual.project-summary": summary, "surface-dual.note": note },
      "the project half's overview supplied the card: its shown keys only, never the Home half's words of the same owner and key");
  }
  assert.equal(f.reads(), 1, "switching languages read no overview again");
});

test("SCS-12 a home word grant is refused once forged, misused, replaced, released or its source changed", { timeout: 60_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await fixture(t);
  const ref = (await f.read()).surface_text!.find(item => item.owner === f.dual.id)!.ref;
  const ok = async () => assert.equal((await f.locales({ locale: "en", surface_text: ref })).status, 200);
  t.mock.timers.tick(45 * 60_000);
  await ok();
  assert.equal((await f.locales({ locale: "en", surface_text: randomUUID() })).status, 403, "a guessed grant reads nothing");
  assert.equal((await f.locales({ locale: "en", page: ref })).status, 403, "a word grant is not a page");
  assert.equal((await f.request(f.prefix + route, { method: "POST", body: {}, authorized: false, headers: { ...f.headers, "x-molis-plugin-page": ref } })).status, 403,
    "nor a page credential on another route");
  const other = await f.project("Elsewhere");
  assert.equal((await f.request("/projects/" + other.project_id + "/api/ui/locales?" + new URLSearchParams({ locale: "en", surface_text: ref }),
    { authorized: false, headers: f.headers })).status, 403, "another project cannot read it");
  assert.equal((await f.request(f.prefix + "/api/ui/locales?" + new URLSearchParams({ locale: "en", surface_text: ref }))).status, 403,
    "a caller without the original browser session cannot read it");

  const records = await f.host.withProject(f.created.reference, runtime => installRecordsOf(runtime.store.db));
  const original = records.list().find(item => item.plugin_id === f.dual.id)!;
  records.save({ ...original, installation_generation: original.installation_generation + 1 });
  try { assert.equal((await f.locales({ locale: "en", surface_text: ref })).status, 403, "a replaced installation keeps none of the old words"); }
  finally { records.save(original); }
  await ok();

  const newer = (await f.read()).surface_text!.find(item => item.owner === f.dual.id)!.ref;
  assert.notEqual(newer, ref);
  const released = await f.request(f.prefix + route, { method: "POST", body: { release_text: [ref] }, authorized: false, headers: f.headers });
  assert.equal(released.status, 200, await released.clone().text());
  assert.equal((await f.locales({ locale: "en", surface_text: ref })).status, 403, "a released response's words are gone");
  assert.equal((await f.locales({ locale: "en", surface_text: newer })).status, 200, "releasing the old response leaves the newer one");

  await f.host.closeProject(f.created.reference);
  await f.host.inspectActions({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: f.created.project_id, permissions: [], audience: "user", principal: { kind: "human", entry: "workbench" } }, f.created.reference);
  assert.equal((await f.locales({ locale: "en", surface_text: newer })).status, 403, "the same release started again is another activation");
});

test("draftWords issues exact-release word grants from the drafting partition and refuses once installation_generation or manifest_digest changes", { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  const rootShell = await fetch(f.origin + "/");
  const cookie = rootShell.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"))?.split(";")[0];
  const proof = /<meta name="molis-work-page-session" content="([^"]+)"/u.exec(await rootShell.text())?.[1];
  assert.ok(cookie && proof);
  const rootHeaders = { cookie, "x-molis-work-page-session": proof };

  const records = await f.host.withProject(f.created.reference, runtime => installRecordsOf(runtime.store.db));
  const original = records.list().find(item => item.plugin_id === f.dual.id)!;
  const journeyId = randomUUID();
  withContextJourneys(f.home, store => {
    const created = store.create(journeyId, f.created.project_id);
    return store.save({
      ...created,
      phase: "review",
      drafts: {
        plugin_id: f.dual.id,
        surface: f.dual.id,
        status: "ready",
        key: "draft-key",
        install_id: original.install_id,
        installation_generation: original.installation_generation,
        manifest_digest: original.manifest_digest,
        total: 1,
        error: null,
        timing: { ms: 0, calls: 0 },
        batches: [{
          batch_id: "batch-1",
          snapshot: {
            batch_id: "batch-1",
            revision: 1,
            notes: [{ key: "surface-dual.note" }],
            reference_only: 0,
            candidates: [{
              candidate_id: "c-1",
              title: "Task",
              selected: true,
              label: { text: { key: "surface-dual.project-summary" }, state: "idle" },
              meta: [],
              decision: null,
            }],
          },
        }],
      },
    });
  });

  const wordsUrl = `/api/onboarding/context/${journeyId}/words?project=${encodeURIComponent(f.created.project_id)}`;
  const wordsRes = await f.request(wordsUrl, { authorized: false, headers: rootHeaders });
  assert.equal(wordsRes.status, 200, await wordsRes.clone().text());
  const { surface_text } = await wordsRes.json() as { surface_text: { ref: string; owner: string; positions: string[]; partition_id?: string | null }[] };
  assert.equal(surface_text.length, 1);
  assert.equal(surface_text[0]!.owner, f.dual.id);
  assert.equal(surface_text[0]!.partition_id, f.created.project_id);
  assert.deepEqual(surface_text[0]!.positions, ["onboarding:drafts"]);

  const ref = surface_text[0]!.ref;
  const locRes = await f.request("/api/ui/locales?" + new URLSearchParams({ locale: "en", surface_text: ref }), { authorized: false, headers: rootHeaders });
  assert.equal(locRes.status, 200, await locRes.clone().text());
  const { texts } = await locRes.json() as Locales;
  assert.equal(texts?.length, 1);
  assert.deepEqual(texts![0]!.packs.find(item => item.locale === "en")?.messages, {
    "surface-dual.project-summary": "Project project in {project}",
    "surface-dual.note": "Note from project",
  });

  // Changing installation_generation invalidates both the existing grant and new draftWords requests.
  records.save({ ...original, installation_generation: original.installation_generation + "-next" });
  try {
    const staleLoc = await f.request("/api/ui/locales?" + new URLSearchParams({ locale: "en", surface_text: ref }), { authorized: false, headers: rootHeaders });
    assert.equal(staleLoc.status, 403, "existing draft word grant refuses after installation_generation changes");
    const staleWords = await f.request(wordsUrl, { authorized: false, headers: rootHeaders });
    assert.equal(staleWords.status, 200);
    assert.deepEqual((await staleWords.json() as { surface_text: unknown[] }).surface_text, [], "draftWords refuses to mint a grant when live installation_generation no longer matches draft time");
  } finally {
    records.save(original);
  }
  const recovered = await f.request("/api/ui/locales?" + new URLSearchParams({ locale: "en", surface_text: ref }), { authorized: false, headers: rootHeaders });
  assert.equal(recovered.status, 200);
});
