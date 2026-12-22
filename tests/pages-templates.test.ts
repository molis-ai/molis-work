import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { placementActions, publishingActions } from "@molis-ai/molis-work-contracts/services/placement";
import { pagesActions, PAGES_SUBJECT_KIND } from "@molis-ai/molis-work-plugin-pages";
import { pagesBodyContent } from "@molis-ai/molis-work-plugin-pages/contract";
import { offeredTemplates as offered, pagesSpaces as fixture } from "./fixtures/pages-spaces.js";

const paragraph = (text: string, more: object = {}, marks: object[] = []) => ({ type: "paragraph", ...more, content: [{ type: "text", text, ...(marks.length ? { marks } : {}) }] });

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

test("the default template follows the person, wherever that template can be used, and is nobody else's to read or set", async t => {
  const f = await fixture(t);
  const source = (await f.personal.invoke(pagesActions.create, { title: "Draft", markdown: "Text" })).document;
  const template = (await f.personal.invoke(pagesActions.saveTemplate, { id: source.id, title: "Guide" })).document;
  const defaults = async (client: typeof f.a) => (await client.invoke(pagesActions.templates, {})).items.filter(item => item.is_default).map(item => item.title);
  await f.personal.invoke(pagesActions.defaultTemplate, { template_key: template.template_key! });
  assert.deepEqual([await defaults(f.personal), await defaults(f.a)], [["Guide"], []], "not where it was not published");
  const missing = async (client: typeof f.a) => (await client.invoke(pagesActions.templates, {})).default_missing;
  assert.deepEqual([await missing(f.personal), await missing(f.a)], [false, true]);
  await f.publish(template.id);
  assert.deepEqual([await defaults(f.a), await defaults(f.b)], [["Guide"], []]);
  const agent = f.as(f.one, { audience: "agent", principal: { kind: "assistant" } });
  assert.deepEqual([await defaults(agent), await missing(agent)], [[], false]);
  await assert.rejects(agent.invoke(pagesActions.defaultTemplate, { template_key: null }), { code: "actions.forbidden" });
  await assert.rejects(f.b.invoke(pagesActions.defaultTemplate, { template_key: template.template_key! }), { code: "pages.not_found" });
  await f.a.invoke(pagesActions.defaultTemplate, { template_key: null });
  assert.deepEqual(await defaults(f.personal), []);
});

test("a retry makes nothing twice: the same save, and the same new document after its template was withdrawn", async t => {
  const f = await fixture(t);
  const source = (await f.personal.invoke(pagesActions.create, { title: "Draft", markdown: "Text" })).document;
  const asked = { id: source.id, title: "Guide", request_id: randomUUID() };
  const template = (await f.personal.invoke(pagesActions.saveTemplate, asked)).document;
  await f.personal.invoke(pagesActions.update, { id: source.id, markdown: "Changed since" });
  assert.deepEqual((await f.personal.invoke(pagesActions.saveTemplate, asked)).document, template);
  assert.equal((await offered(f.personal)).length, 1);
  const { publication } = await f.publish(template.id);
  const wanted = { template_id: publication.version.asset_uuid, request_id: randomUUID() };
  const { document } = await f.a.invoke(pagesActions.create, wanted);
  await f.placement.invoke(publishingActions.withdraw, { version_uuid: publication.version.asset_uuid });
  assert.equal((await f.a.invoke(pagesActions.create, wanted)).document.id, document.id);
  // A copy of a template is a template of its own; the person's default stays with the first.
  const { object } = await f.placement.invoke(placementActions.move, { object: { kind: PAGES_SUBJECT_KIND, id: template.id, project_id: f.personalRef.project_id }, to_project_id: f.two.project_id });
  const copied = (await f.placement.invoke(placementActions.copy, { object, to_project_id: f.one.project_id, request_id: randomUUID() })).object;
  const keyOf = async (client: typeof f.a, id: string) => (await client.invoke(pagesActions.get, { id })).document.template_key;
  assert.equal(await keyOf(f.b, object.id), template.template_key);
  assert.ok(await keyOf(f.a, copied.id));
  assert.notEqual(await keyOf(f.a, copied.id), template.template_key);
});

test("a published document whose content is missing here is counted and hides nothing else", async t => {
  const f = await fixture(t);
  const make = async (title: string) => {
    const { document } = await f.personal.invoke(pagesActions.create, { title, markdown: title });
    const template = (await f.personal.invoke(pagesActions.saveTemplate, { id: document.id, title })).document;
    return (await f.publish(template.id)).publication.version.asset_uuid;
  };
  const lost = await make("Lost");
  await make("Kept");
  const blobs = join(f.home, "blobs"), files = readdirSync(blobs, { recursive: true, encoding: "utf8" }).filter(file => file.includes(lost));
  assert.equal(files.length, 1);
  rmSync(join(blobs, files[0]!));
  const read = await f.a.invoke(pagesActions.templates, {});
  assert.deepEqual([read.unreadable, read.items.filter(item => item.source === "published").map(item => item.title), read.items.length], [1, ["Kept"], 11]);
});
