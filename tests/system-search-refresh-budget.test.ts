import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { pluginPagesFor } from "@molis-ai/molis-work-app-local-host/testing";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SearchQueryResponse } from "@molis-ai/molis-work-contracts/services/search";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { formActions, FORM_PLUGIN_ID } from "@molis-ai/molis-work-plugin-form";
import { goalsActions, GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { pagesActions, PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { openTextSearchIndex } from "@molis-ai/molis-work-service-search";
import { openTestHome } from "./fixtures/test-home.js";

const plugins = [PAGES_PLUGIN_ID, FORM_PLUGIN_ID, GOALS_PLUGIN_ID];
const document = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

test("BRC-04 · one background search directory refreshes the two changed sources", { timeout: 60_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: Date.parse("2026-11-09T18:00:00Z") });
  const home = await openTestHome(t, { host: { clock: () => new Date() } });
  const project = await home.createProject("Search refresh", ["goals", "pages", "form"].map(builtinPluginUuid));
  const caller = await home.host.localPersonContext(project.reference);
  const actions = home.host.actionClient(project.reference);
  const call = <I, O>(definition: ActionDefinition<I, O>, input: I) => actions.invoke(caller, definition, input) as Promise<O>;
  const search = (query: string) => home.web.post<SearchQueryResponse>(`/projects/${project.project_id}/api/search/query`, { query, scope: "project", plugins });

  const page = (await call(pagesActions.create, { title: "Refresh document", body: document("heliotrope") })).document;
  const form = (await call(formActions.create, { title: "Refresh form" })).form;
  const editedForm = (await call(formActions.update, { id: form.id, read_version: form.version, description: "heliotrope" })).form;
  const bus = pluginPagesFor(home.home).events;
  const seed = Promise.withResolvers<void>();
  const stopSeed = bus.subscribe(bus.cursor, frame => {
    if (frame.kind === "attention" && frame.partition_id === project.project_id) seed.resolve();
  });
  t.after(stopSeed);
  await call(goalsActions.create, { title: "heliotrope", idempotency_key: "search-refresh-goal" });

  await seed.promise;
  stopSeed();
  // Expire registration and seed command timers while no sources are indexed. The first search builds all three.
  t.mock.timers.tick(800);
  assert.deepEqual((await search("heliotrope")).hits.map(hit => hit.plugin_id).sort(), [...plugins].sort());
  const index = openTextSearchIndex({ homeDirectory: home.home });
  t.after(() => index.close());
  /** The project's indexed documents with their bodies: the catalog lists them without content, `document` reads each one back. */
  const indexed = () => index.catalog(project.project_id).entries.map(entry => index.document(entry.source_key, entry.kind, entry.object_id)!);
  assert.equal(indexed().length, 3);

  const counts = { indexer: 0, discover: 0, lists: [0, 0, 0], bodies: [0, 0, 0] };
  const lists = [pagesActions.searchEntries, formActions.searchEntries, goalsActions.searchEntries];
  const bodies = [pagesActions.subject, formActions.subject, goalsActions.subject];
  let measuring = false;
  const prepare = MolisWorkLocalHost.prototype.inspectPreparedActionMetadata;
  t.mock.method(MolisWorkLocalHost.prototype, "inspectPreparedActionMetadata", function (this: MolisWorkLocalHost, ...args: Parameters<typeof prepare>) {
    if (measuring) counts.indexer++;
    return prepare.apply(this, args);
  });
  const discover = ActionService.prototype.discover;
  t.mock.method(ActionService.prototype, "discover", function (this: ActionService, ...args: Parameters<typeof discover>) {
    if (measuring) counts.discover++;
    return discover.apply(this, args);
  });
  const discoverAsync = ActionService.prototype.discoverAsync;
  t.mock.method(ActionService.prototype, "discoverAsync", function (this: ActionService, ...args: Parameters<typeof discoverAsync>) {
    if (measuring) counts.discover++;
    return discoverAsync.apply(this, args);
  });
  const invoke = ActionService.prototype.invoke;
  t.mock.method(ActionService.prototype, "invoke", function (this: ActionService, ...args: Parameters<typeof invoke>) {
    if (measuring) {
      const capability = args[1].capability_id;
      for (const [at, action] of lists.entries()) if (action.capability_id === capability) counts.lists[at]!++;
      for (const [at, action] of bodies.entries()) if (action.capability_id === capability) counts.bodies[at]!++;
    }
    return invoke.apply(this, args);
  });

  // The debounce starts on delivery of the two search invalidations.
  const sources = new Set([PAGES_PLUGIN_ID, FORM_PLUGIN_ID]);
  const delivered = Promise.withResolvers<void>();
  const stop = bus.subscribe(bus.cursor, frame => {
    if (frame.kind !== "invalidate" || frame.partition_id !== project.project_id || !frame.topics.includes("search")) return;
    sources.delete(frame.plugin_uuid);
    if (!sources.size) delivered.resolve();
  });
  t.after(stop);
  await call(pagesActions.update, { id: page.id, body: document("vermillion") });
  await call(formActions.update, { id: form.id, read_version: editedForm.version, description: "vermillion" });
  await delivered.promise;
  stop();
  measuring = true;
  try {
    // Fire search's 800ms timer. The independent Knowledge timer is due at 2s and stays pending.
    t.mock.timers.tick(800);
    const deadline = performance.now() + 10_000;
    while (indexed().filter(row => row.content.includes("vermillion")).length !== 2) {
      assert.ok(performance.now() < deadline, "both new bodies reach the background index before any further query");
      await setImmediate();
    }
  } finally { measuring = false; }

  assert.deepEqual((await search("vermillion")).hits.map(hit => hit.plugin_id).sort(), [FORM_PLUGIN_ID, PAGES_PLUGIN_ID]);
  assert.deepEqual((await search("heliotrope")).hits.map(hit => hit.plugin_id), [GOALS_PLUGIN_ID]);
  assert.deepEqual(counts, { indexer: 1, discover: 1, lists: [1, 1, 0], bodies: [1, 1, 0] });
});
