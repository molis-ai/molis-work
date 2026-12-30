import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { keepHomePicture, releaseHomePictures } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { homeLayoutActions, SURFACES_PROVIDER_ID, type HomeLayoutSave, type HomePiece, type HomePictureKept } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

// The pictures a person puts on their home (decision 132): kept as what their bytes are, read back only by the person in the project they
// were put in, never served as a page, and let go of once no arrangement shows them.

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

test("a home picture is kept by its bytes, read by its own person and project only, and released when no arrangement shows it", async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Pictures"), other = await f.project("Elsewhere");
  for (const { reference } of [project, other]) await f.host.withProject(reference, () => undefined);
  const at = (id: string, rest = "") => `/projects/${id}/api/host/surface-home${rest}`;
  const keep = (content: Buffer, type = "image/png") => fetch(f.origin + at(project.project_id, "/picture"), { method: "POST", body: new Uint8Array(content),
    headers: { origin: f.origin, "content-type": type, "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-control-token": f.token } });
  const read = (id: string, asset: string) => f.request(at(id, "/picture?asset=" + encodeURIComponent(asset)));

  const answer = await keep(PNG, "text/html"), kept = await answer.json() as HomePictureKept;
  assert.equal(answer.status, 200, JSON.stringify(kept));
  assert.equal(kept.media_type, "image/png", "the type is what the bytes are, not what was said");
  const shown = await read(project.project_id, kept.asset);
  assert.deepEqual(Buffer.from(await shown.arrayBuffer()), PNG);
  assert.equal(shown.headers.get("x-content-type-options"), "nosniff");
  assert.match(shown.headers.get("content-security-policy") ?? "", /default-src 'none'; sandbox/u, "opened by itself it is a picture and can run nothing");
  for (const content of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'), Buffer.from("<html>"), Buffer.alloc(0)])
    assert.equal((await keep(content, "image/png")).status, 400);
  assert.equal((await read(other.project_id, kept.asset)).status, 404, "C-11: another project has nothing of it");
  assert.equal((await read(project.project_id, randomUUID())).status, 404);
  const foreign = randomUUID();
  await openAssetBlobStore(f.home).put({ asset_uuid: foreign, owner: "system.surfaces", object_id: "home:someone-else", partition_id: project.project_id, media_type: "image/png", content: PNG });
  assert.equal((await read(project.project_id, foreign)).status, 404, "C-11: another person's picture is not found");

  const save = async (change: HomeLayoutSave) => {
    const response = await f.request(at(project.project_id), { method: "POST", body: { layout: { change: "save", ...change } } });
    assert.equal(response.status, 200, await response.clone().text());
  };
  const content = { kind: "picture" as const, ...kept, pixel_width: 1, pixel_height: 1, alt: "门口" };
  await save({ layout: { blocks: [{ id: "a", kind: "piece", piece_id: "one" }] }, pieces: [{ piece_id: "one", content }] });
  const page = await (await f.request(at(project.project_id), { method: "POST", body: {} })).json() as { pieces?: Record<string, HomePiece> };
  assert.deepEqual(page.pieces?.one?.content, content);

  const store = openAssetBlobStore(f.home), later = Date.now() + 2 * 60 * 60 * 1000, person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id };
  releaseHomePictures(f.home, person, () => [], Date.now());
  assert.ok(store.record(kept.asset), "one just put here may still be on its way into an arrangement");
  releaseHomePictures(f.home, person, () => [{ piece_id: "one", content, created_at: "" }], later);
  assert.ok(store.record(kept.asset));
  releaseHomePictures(f.home, person, () => [], later);
  assert.equal(store.record(kept.asset), null);
  assert.ok(store.record(foreign), "another person's stays");
});

test("a picture goes with the change that takes it off, made by the assistant too", async t => {
  const pluginUuid = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
  const f = await serveHomeRuntime(t), project = await f.project("By the assistant", [pluginUuid]), person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id };
  await f.host.withProject(project.reference, () => undefined);
  const kept = await keepHomePicture(f.home, person, PNG, { signal: new AbortController().signal, beforeEffect: async () => {} });
  // Kept two hours ago: one just put here is left alone, for it may still be on its way into an arrangement.
  const db = new DatabaseSync(join(f.home, "home", "home.db"));
  try { db.prepare("UPDATE asset_blobs SET kept_at = ?").run(new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()); } finally { db.close(); }
  const client = f.host.actionClient(project.reference), caller = { ...await f.host.localPersonContext(project.reference), audience: "agent" as const };
  const save = (input: HomeLayoutSave) => client.invoke(caller, { ...homeLayoutActions.save, provider_id: SURFACES_PROVIDER_ID }, input);
  await save({ layout: { blocks: [{ id: "a", kind: "piece", piece_id: "one" }] }, pieces: [{ piece_id: "one", content: { kind: "picture", ...kept, pixel_width: 1, pixel_height: 1, alt: "" } }] });
  await save({ layout: { blocks: [] } });
  assert.ok(openAssetBlobStore(f.home).record(kept.asset), "one step back would bring it back");
  await save({ layout: { blocks: [{ id: "b", kind: "text", body: "" }] } });
  assert.equal(openAssetBlobStore(f.home).record(kept.asset), null);
  // Agent and plugin callers (even audience: "user" with a plugin principal and explicit action grant) may not inject card or page pieces into the person's home layout.
  const humanCaller = await f.host.localPersonContext(project.reference);
  await f.host.permissions!.service.recordGrant(
    { principal: humanCaller.principal, project_id: project.project_id },
    { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: `plugin:${pluginUuid}`, capability: capability.action(homeLayoutActions.save.capability_id), origin: "explicit_grant", effect: "allow" },
  );
  const pluginCaller = { ...humanCaller, audience: "user" as const, principal: { kind: "plugin" as const, plugin_uuid: pluginUuid } };
  const pluginSave = (input: HomeLayoutSave) => client.invoke(pluginCaller, { ...homeLayoutActions.save, provider_id: SURFACES_PROVIDER_ID }, input);
  for (const runSave of [save, pluginSave]) {
    await assert.rejects(
      runSave({ layout: { blocks: [{ id: "c", kind: "piece", piece_id: "p-card" }] }, pieces: [{ piece_id: "p-card", content: { kind: "card", items: [{ kind: "object", subject: { kind: "todo_item", id: "1" } }] } }] }),
      { code: "actions.forbidden" },
    );
    await assert.rejects(
      runSave({ layout: { blocks: [{ id: "p", kind: "piece", piece_id: "p-page" }] }, pieces: [{ piece_id: "p-page", content: { kind: "page", html: "<p>x</p>", css: "", js: "", asked: "x" } }] }),
      { code: "actions.forbidden" },
    );
  }
});

test("work-card keep and find target the work's own partition, refuse cross-project URLs, and preserve kept when the project is closed", async t => {
  const f = await serveHomeRuntime(t), projA = await f.project("Work Owner"), projB = await f.project("Other Project");
  for (const { reference } of [projA, projB]) await f.host.withProject(reference, () => undefined);
  const store = f.host.assistantStore!();
  const work = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, scope: projA.project_id, project_ref: projA.reference, origin: null, title: "Plan A" });
  store.addRound(work.work_id, { run_id: "run-1", text: "hi", materials: [], context: null, started_at: new Date().toISOString() } as never);
  store.addWorkCard(work.work_id, { card_id: "wc-1", revision: 1, run_id: "run-1", title: "Card A", summary: "Summary",
    items: [{ kind: "object", subject: { kind: "todo_item", id: "t-1" } }, { kind: "object", subject: { kind: "todo_item", id: "t-2" } }],
    created_at: new Date().toISOString() }, []);

  // Cross-project URL is refused with 403 and touches nothing in Project B.
  const crossRes = await f.request(`/projects/${projB.project_id}/api/assistant/works/${work.work_id}/work-cards/wc-1/keep`, { method: "POST", body: {} });
  assert.equal(crossRes.status, 403);
  const readLayout = async (projectId: string) => (await (await f.request(`/projects/${projectId}/api/host/surface-home`, { method: "POST", body: { layout: { change: "read" } } })).json()) as { layout: { blocks: { id: string }[] } | null };
  assert.equal((await readLayout(projB.project_id)).layout, null, "Project B home layout is untouched");

  // Keep in the work's own partition lands on Project A's home layout.
  const keepRes = await f.request(`/projects/${projA.project_id}/api/assistant/works/${work.work_id}/work-cards/wc-1/keep`, { method: "POST", body: {} });
  assert.equal(keepRes.status, 200, await keepRes.clone().text());
  const kept = await keepRes.json() as { kept?: string };
  assert.ok(kept.kept, "card is kept on its own work's home");
  assert.ok((await readLayout(projA.project_id)).layout?.blocks.some(b => b.id === kept.kept), "kept block is in Project A");

  // Find sees the block while Project A is open, and preserves `kept` without falsely clearing it when Project A is closed.
  const findOpen = await f.request(`/projects/${projA.project_id}/api/assistant/works/${work.work_id}/work-cards/wc-1/find`, { method: "POST", body: {} });
  assert.equal(findOpen.status, 200);
  assert.equal((await findOpen.json() as { kept?: string }).kept, kept.kept);
  await f.host.closeProject(projA.reference);
  const findClosed = await f.request(`/projects/${projA.project_id}/api/assistant/works/${work.work_id}/work-cards/wc-1/find`, { method: "POST", body: {} });
  assert.equal(findClosed.status, 200);
  assert.equal((await findClosed.json() as { kept?: string }).kept, kept.kept, "a closed project does not falsely clear card.kept");
});

test("a drawing far larger than a click is saved, and a home carries what its hidden blocks hold", async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Drawing");
  await f.host.withProject(project.reference, () => undefined);
  const strokes = Array.from({ length: 200 }, (_, index) => ({ tone: "ink" as const, size: 3, points: Array.from({ length: 240 }, (_, at) => (at * 7.3 + index) % 640) }));
  const change: HomeLayoutSave = { layout: { blocks: [{ id: "d", hidden: true, kind: "piece", piece_id: "ink" }] }, pieces: [{ piece_id: "ink", content: { kind: "ink", view_width: 640, view_height: 250, strokes } }] };
  assert.ok(JSON.stringify(change).length > 200_000);
  const path = `/projects/${project.project_id}/api/host/surface-home`;
  const saved = await f.request(path, { method: "POST", body: { layout: { change: "save", ...change } } });
  assert.equal(saved.status, 200, (await saved.clone().text()).slice(0, 300));
  const page = await (await f.request(path, { method: "POST", body: {} })).json() as { pieces?: Record<string, HomePiece> };
  assert.deepEqual(page.pieces?.ink?.content, change.pieces![0]!.content);
});
