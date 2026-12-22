import assert from "node:assert/strict";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, placementActions, publishingActions } from "@molis-ai/molis-work-contracts/services/placement";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { pagesActions, PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID, PAGES_SUBJECT_KIND } from "@molis-ai/molis-work-plugin-pages";
import { pagesBodyContent } from "@molis-ai/molis-work-plugin-pages/contract";
import { openTestHome } from "./fixtures/test-home.js";

const paragraph = (text: string, more: object = {}, marks: object[] = []) => ({ type: "paragraph", ...more, content: [{ type: "text", text, ...(marks.length ? { marks } : {}) }] });

/** Pages in the personal space and two projects, each as the person uses it. */
async function fixture(t: test.TestContext) {
  const { home, host, createProject } = await openTestHome(t);
  const [one, two] = [await createProject("One", [PAGES_PLUGIN_ID]), await createProject("Two", [PAGES_PLUGIN_ID])];
  const space = await host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home }, async catalog => {
    const personal = await catalog.ensurePersonalSpace();
    catalog.addProjectPlugin({ project_id: personal.project_id, plugin_id: PAGES_PLUGIN_ID, actor_id: LOCAL_PERSON_ACTOR_ID });
    return personal;
  });
  const personalRef = molisWorkHostProjectReference({ databasePath: space.database_path, projectId: space.project_id });
  const person = await host.localPersonContext(one.reference);
  const as = (ref: typeof personalRef, more: Partial<ActionCallContext> = {}) => bindActionClient(host.actionClient(ref), () => ({ ...person, project_id: ref.project_id,
    permissions: [...new Set([...person.permissions, ...PAGES_ACTION_PERMISSIONS])], ...more }));
  const placement = bindActionClient(host.homeActionClient(), () => ({ ...person, project_id: null,
    permissions: [...new Set([...person.permissions, PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, ...PAGES_ACTION_PERMISSIONS])] }));
  return { as, placement, personalRef, one: one.reference, two: two.reference, personal: as(personalRef), a: as(one.reference), b: as(two.reference) };
}
type Client = Awaited<ReturnType<typeof fixture>>["a"];
const offered = async (client: Client) => (await client.invoke(pagesActions.templates, {})).items.filter(item => item.source !== "builtin");

test("a document kept as a template in a project goes to the personal space whole, without its comments and notes", async t => {
  const f = await fixture(t);
  const { document } = await f.a.invoke(pagesActions.create, { title: "Screening", body: { type: "doc", content: [
    paragraph("East gate", { attrs: { note: "for me" } }, [{ type: "font_color", attrs: { tone: "red" } }, { type: "comment", attrs: { id: "c1", text: "check" } }])] } });
  const { document: made } = await f.a.invoke(pagesActions.saveTemplate, { id: document.id, title: "Guide" });
  assert.deepEqual((await f.a.invoke(pagesActions.get, { id: document.id })).document, document, "the document itself does not change");
  await f.placement.invoke(placementActions.move, { object: { kind: PAGES_SUBJECT_KIND, id: made.id, project_id: f.one.project_id }, to_project_id: f.personalRef.project_id });
  assert.deepEqual(await offered(f.a), [], "a project does not see the personal space's templates");
  const [template] = await offered(f.personal);
  assert.deepEqual([template!.id, template!.title, template!.summary, template!.source, template!.template_key], [made.id, "Guide", "East gate", "saved", made.template_key]);
  const { document: copy } = await f.personal.invoke(pagesActions.create, { template_id: template!.id });
  assert.equal(copy.title, "Guide");
  assert.equal(copy.template_key, undefined, "what starts from a template is an ordinary document");
  assert.deepEqual(pagesBodyContent(copy.body), pagesBodyContent({ type: "doc", content: [paragraph("East gate", { attrs: { note: "" } }, [{ type: "font_color", attrs: { tone: "red" } }])] }));
});

test("S-publishing PUB-12 a project lists the templates published to it at the version it uses, and no other space's", async t => {
  const f = await fixture(t);
  const source = (await f.personal.invoke(pagesActions.create, { title: "Draft", markdown: "Version one" })).document;
  const template = (await f.personal.invoke(pagesActions.saveTemplate, { id: source.id, title: "Guide" })).document;
  const publish = (id: string) => f.placement.invoke(publishingActions.publish, { subject: { kind: PAGES_SUBJECT_KIND, id }, to_partition_ids: [f.one.project_id] });
  await publish(source.id);
  assert.deepEqual(await offered(f.a), [], "a published document that is no template is not offered as one");
  const first = await publish(template.id);
  await f.personal.invoke(pagesActions.update, { id: template.id, markdown: "Version two" });
  const [listed, ...more] = await offered(f.a);
  assert.deepEqual([listed!.title, listed!.summary, listed!.source, listed!.ordinal, more.length], ["Guide", "Version one", "published", 1, 0], "later edits stay private");
  assert.ok(!JSON.stringify(listed).includes(template.id), "the project never learns which original it came from");
  assert.deepEqual(await offered(f.b), [], "a project it was not published to is told nothing");
  const { document } = await f.a.invoke(pagesActions.create, { template_id: listed!.id });
  assert.deepEqual([document.title, document.template_key], ["Guide", undefined]);
  assert.match(JSON.stringify(document.body), /Version one/u);
  await assert.rejects(f.b.invoke(pagesActions.create, { template_id: listed!.id }), { code: "pages.invalid" });

  await f.placement.invoke(publishingActions.withdraw, { version_uuid: first.publication.version.asset_uuid });
  assert.deepEqual(await offered(f.a), [], "a withdrawn one is gone at once");
  await assert.rejects(f.a.invoke(pagesActions.create, { template_id: listed!.id }), { code: "pages.invalid" });
  assert.match(JSON.stringify((await f.a.invoke(pagesActions.get, { id: document.id })).document.body), /Version one/u, "what was made from it stays");
});

test("the default template follows the person, wherever that template can be used, and is nobody else's to read or set", async t => {
  const f = await fixture(t);
  const source = (await f.personal.invoke(pagesActions.create, { title: "Draft", markdown: "Text" })).document;
  const template = (await f.personal.invoke(pagesActions.saveTemplate, { id: source.id, title: "Guide" })).document;
  const defaults = async (client: Client) => (await client.invoke(pagesActions.templates, {})).items.filter(item => item.is_default).map(item => item.title);
  await f.personal.invoke(pagesActions.defaultTemplate, { template_key: template.template_key! });
  assert.deepEqual([await defaults(f.personal), await defaults(f.a)], [["Guide"], []], "not where it was not published");
  await f.placement.invoke(publishingActions.publish, { subject: { kind: PAGES_SUBJECT_KIND, id: template.id }, to_partition_ids: [f.one.project_id] });
  assert.deepEqual([await defaults(f.a), await defaults(f.b)], [["Guide"], []]);
  const agent = f.as(f.one, { audience: "agent", principal: { kind: "assistant" } });
  assert.deepEqual(await defaults(agent), []);
  await assert.rejects(agent.invoke(pagesActions.defaultTemplate, { template_key: null }));
  await assert.rejects(f.b.invoke(pagesActions.defaultTemplate, { template_key: template.template_key! }), { code: "pages.not_found" });
  await f.a.invoke(pagesActions.defaultTemplate, { template_key: null });
  assert.deepEqual(await defaults(f.personal), []);
});
