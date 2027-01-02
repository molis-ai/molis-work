import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, defineFragmentOffersAction, FRAGMENT_ANY_OBJECT, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PlacementConvertResponse, PlacementConvertTargetView, PlacementDescription } from "@molis-ai/molis-work-contracts/services/placement";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { codeBundle, PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID, packageAuthor } from "./fixtures/code-package.js";
import { createPackageProject, openTestHome, testProjectReference } from "./fixtures/test-home.js";

// Where content can go is declared once. A plugin that only declares an entry for a passage (`intake` with a `prepare`) is a place in every
// list of 「转成…」 and 「放到…」, as one with a content station is; one that declares both for the same kind of object is there once.

/** A third-party plugin that keeps notes and says only that a passage can become one. Nothing else in it, and nothing in the platform, is about converting. */
const notesPackage = () => codeBundle(packageAuthor(), (files, manifest) => {
  const [list, add] = manifest.actions!, OFFERS = "fixture.notes.offers";
  const offers = defineFragmentOffersAction(OFFERS, [FRAGMENT_ANY_OBJECT], "What a passage can become here", [], []);
  const undo = { ...add!, capability_id: "fixture.notes.drop", action: { ...add!.action, local_id: "notes.drop", title: "Drop a note", description: "Take back a note.",
    input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } };
  manifest.actions = [list!, undo, { capability_id: OFFERS, operation: "query", action: { ...offers.action, local_id: "notes.offers" } } as never, { ...add!, action: { ...add!.action, subject_kinds: ["fixture_note"],
    input_schema: { type: "object", properties: { text: { type: "string" }, from: { type: "string" }, request_id: { type: "string" } }, required: ["text", "request_id"] },
    output_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, result_subject: { id: "id" }, undo: { capability_id: undo.capability_id, input: { id: "id" } },
    intake: { intake_id: "note", item_kind: "fixture_note", title: "Example note", verb: "Keep as a note", describe: "Keep a passage as a note.", examples: ["Keep this"], material_field: "text", prepare: { capability_id: OFFERS } } } } as never];
  files[PLUGIN_PACKAGE_FILES.entry] = `export default { start(context) {
    const storage = context.services.storage, read = () => JSON.parse(storage.get("notes") ?? "[]");
    return { views: [], actions: [
      { capability_id: ${JSON.stringify(PACKAGE_ACTIONS.list)}, version: 1, handle: () => read() },
      { capability_id: "fixture.notes.drop", version: 1, handle: () => true },
      { capability_id: ${JSON.stringify(OFFERS)}, version: 1, handle: (_caller, { fragment, request_id }) => ({ offers: [{ offer_id: "note", title: "Keep as a note", action: { capability_id: ${JSON.stringify(PACKAGE_ACTIONS.add)} },
        input: { text: fragment.targets.map(target => target.text).join("\\n"), from: fragment.object.kind + ":" + fragment.object.id, request_id } }] }) },
      { capability_id: ${JSON.stringify(PACKAGE_ACTIONS.add)}, version: 1, handle: (_caller, { text, from, request_id }) => {
        const notes = read(), known = notes.find(note => note.request_id === request_id);
        if (known) return { id: known.id };
        const id = "n" + (notes.length + 1); notes.push({ id, text, from, request_id }); storage.set("notes", JSON.stringify(notes)); return { id };
      } },
    ] };
  } };\n`;
});

test("a plugin that declares once that it takes text is a place in every list, takes it with where it came from, and is asked for nothing else", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t, { host: { completeText: async (): Promise<never> => assert.fail("no model is asked"), functions: {} } });
  const project = await createPackageProject(home, "One declaration"), { project_id } = project, prefix = `/projects/${project_id}/api`;
  for (const plugin of ["todo", "lingguang", "pages"]) await addProjectPlugin(home.web, project_id, builtinPluginUuid(plugin));
  await project.install(notesPackage());
  const person: ActionCallContext = { actor_id: "web-user", project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["todo:read", "lingguang:read", "lingguang:write"] };
  const reference = await testProjectReference(home.host, home.home)(project_id), invoke = <T>(capability_id: string, input: unknown) => home.host.actionClient(reference).invoke(person, { capability_id }, input) as Promise<T>;
  const { spark } = await invoke<{ spark: { id: string } }>("lingguang.create", { title: "露台放映", body: "周六先试一次。\n带延长线。", request_id: "spark-1" });

  const { targets } = await home.web.post<{ targets: PlacementConvertTargetView[] }>(`${prefix}/placement/convert-targets`, {});
  const todo = targets.find(target => target.title === "待办"), note = targets.find(target => target.title === "Example note");
  assert.deepEqual([todo?.kind, note?.to], ["intake", { intake: { provider_id: note!.id.split("/")[0], intake_id: "note" } }]);
  for (const kind of ["station:pages", "station:lingguang"]) assert.equal(targets.filter(target => `${target.kind}:${target.id}` === kind).length, 1);
  assert.ok(!targets.some(target => target.kind === "intake" && (target.title === "文档" || target.title === "灵光")), "a station and an entry for the same kind of object are one place");
  const destinations = () => home.web.post<{ targets: { place: string; title: string }[] }>(`${prefix}/mainline/receive/targets`, {});
  const client = home.host.actionClient.bind(home.host);
  const offline = t.mock.method(home.host, "actionClient", (...args: Parameters<typeof client>) => ({
    ...client(...args), async discover() { throw new ActionError("catalog.unavailable", "Catalog unavailable", { text_key: "common.error.unavailable" }); },
  }));
  await assert.rejects(destinations(), { code: "catalog.unavailable" }, "the failure is distinct from Shelf only");
  offline.mock.restore();
  const { targets: places } = await destinations();
  assert.deepEqual(places.slice(1).map(({ place, title }) => [place, title]), targets.filter(({ kind }) => kind !== "attach").map(({ kind, id, title }) => [`${kind}:${id}`, title]),
    "the card of something done offers the same places, after the Shelf, but nothing whose own words it would become");

  const source = { kind: "lingguang_spark", id: spark.id, project_id };
  const convert = (to: PlacementConvertTargetView["to"], request_id: string) => home.web.post<PlacementConvertResponse>(`${prefix}/placement/convert`, { source, to, to_project_id: project_id, request_id });
  const made = await convert(todo!.to, "c1");
  assert.equal(made.object.kind, "todo_item");
  assert.equal((await convert(todo!.to, "c1")).object.id, made.object.id, "pressed again, it is the same one");
  const { items } = await invoke<{ items: { id: string; title: string; notes: string; sources: { subject: unknown }[] }[] }>("todo.items.list", { view: "all" });
  assert.deepEqual(items.map(item => [item.title, item.notes, item.sources[0]!.subject]), [["露台放映", "露台放映\n周六先试一次。\n带延长线。", { kind: "lingguang_spark", id: spark.id }]]);
  const described = await home.web.post<PlacementDescription>(`${prefix}/placement/describe`, { object: made.object });
  assert.ok(described.associations.some(one => one.type === "derived_from"), "and its own bar says where it came from");

  const receive = (text: string) => home.web.post<PlacementConvertResponse>(`${prefix}/mainline/receive`, {
    place: `${todo!.kind}:${todo!.id}`, source, title: "放映结果", text, request_id: "c1",
  });
  const placed = await receive("放映结果\n带回延长线");
  assert.notEqual(placed.object.id, made.object.id, "the card and Convert have independent requests");
  assert.equal((await receive("放映结果\n新版")).object.id, placed.object.id);
  const listed = await invoke<{ items: { id: string; notes: string }[] }>("todo.items.list", { view: "all" });
  assert.deepEqual(listed.items.filter(item => item.id !== made.object.id).map(item => item.notes), ["放映结果\n带回延长线"]);

  await convert(note!.to, "c2");
  await home.web.post(`${prefix}/mainline/receive`, { place: `${note!.kind}:${note!.id}`, source, title: "放映结果", text: "放映结果\n来了 12 人" });
  assert.deepEqual((await invoke<{ text: string; from: string }[]>(PACKAGE_ACTIONS.list, {})).map(({ text, from }) => [text, from]), [["露台放映\n周六先试一次。\n带延长线。", `lingguang_spark:${spark.id}`], ["放映结果\n来了 12 人", `lingguang_spark:${spark.id}`]]);
  await project.disable(PACKAGE_PLUGIN_ID);
  await assert.rejects(convert(note!.to, "c3"), { code: "placement.target_unavailable" });
});
