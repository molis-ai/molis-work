// Publishing a Pages document from the personal space into projects, through the real Host (batch 111-1).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, publishingActions } from "@molis-ai/molis-work-contracts/services/placement";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { pagesActions, PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID, PAGES_SUBJECT_KIND } from "@molis-ai/molis-work-plugin-pages";
import { openTestHome } from "./fixtures/test-home.js";

const body = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

async function fixture(t: test.TestContext) {
  const { home, host, createProject } = await openTestHome(t);
  const a = (await createProject("Project A", [PAGES_PLUGIN_ID])).reference, b = (await createProject("Project B", [])).reference;
  const space = await host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home }, async catalog => {
    const personal = await catalog.ensurePersonalSpace();
    catalog.addProjectPlugin({ project_id: personal.project_id, plugin_id: PAGES_PLUGIN_ID, actor_id: LOCAL_PERSON_ACTOR_ID });
    return personal;
  });
  const personalRef = molisWorkHostProjectReference({ databasePath: space.database_path, projectId: space.project_id });
  const person = await host.localPersonContext(a);
  const permissions = [...new Set([...person.permissions, PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, ...PAGES_ACTION_PERMISSIONS])];
  const at = (ref: typeof a, more: Partial<ActionCallContext> = {}) => bindActionClient(host.actionClient(ref), () => ({ ...person, project_id: ref.project_id, permissions, ...more }));
  const personal = at(personalRef), me = bindActionClient(host.homeActionClient(), () => ({ ...person, project_id: null, permissions }));
  const { document } = await personal.invoke(pagesActions.create, { title: "方案", body: body("第一版正文") });
  const subject = { kind: PAGES_SUBJECT_KIND, id: document.id };
  const publish = (...to: string[]) => me.invoke(publishingActions.publish, { subject, to_partition_ids: to });
  const edit = async (text: string) => {
    const { document: current } = await personal.invoke(pagesActions.get, { id: document.id });
    await personal.invoke(pagesActions.update, { id: document.id, body: body(text), read_version: current.version });
  };
  return { home, host, a, b, at, me, personal, subject, publish, edit, document };
}

test("a document published to a project opens there, gets a new version, is saved as a copy and is withdrawn", async t => {
  const { a, b, at, me, personal, subject, publish, edit, document } = await fixture(t);
  const first = await publish(a.project_id);
  assert.deepEqual(first.targets.map(target => target.error_code), [null]);
  const here = { project_id: a.project_id, reference_id: first.targets[0]!.reference_id! };
  assert.deepEqual((await publish(a.project_id)).publication.version.asset_uuid, first.publication.version.asset_uuid, "unchanged, it is the same version");

  const opened = await me.invoke(publishingActions.open, here);
  assert.equal(opened.generic, false);
  assert.match(opened.file.data, /第一版正文/u);
  const { references } = await me.invoke(publishingActions.references, { project_id: a.project_id });
  assert.equal(references.length, 1);
  assert.ok(!JSON.stringify([references, opened]).includes(document.id), "the project is not told which document it is");

  await edit("第二版正文");
  const second = await publish(a.project_id);
  assert.match((await me.invoke(publishingActions.open, here)).file.data, /第一版正文/u, "it stays on the version it had");
  assert.equal((await me.invoke(publishingActions.reference, here)).reference.state, "newer_available");
  await me.invoke(publishingActions.choose, { ...here, version_uuid: second.publication.version.asset_uuid });
  assert.match((await me.invoke(publishingActions.open, here)).file.data, /第二版正文/u);
  assert.match((await me.invoke(publishingActions.open, { ...here, version_uuid: first.publication.version.asset_uuid })).file.data, /第一版正文/u, "the earlier one still opens");

  const request_id = randomUUID();
  const copy = await me.invoke(publishingActions.saveCopy, { ...here, request_id }), again = await me.invoke(publishingActions.saveCopy, { ...here, request_id });
  assert.equal(again.object.id, copy.object.id, "the same request makes one copy");
  assert.equal(copy.object.project_id, a.project_id);

  assert.deepEqual(await me.invoke(publishingActions.withdraw, { version_uuid: second.publication.version.asset_uuid }), { withdrawn: [a.project_id], unfinished: [] });
  await assert.rejects(me.invoke(publishingActions.open, here), { code: "placement.publish_withdrawn" });
  assert.equal((await me.invoke(publishingActions.reference, here)).reference.state, "withdrawn");
  assert.match(JSON.stringify(await at(a).invoke(pagesActions.get, { id: copy.object.id })), /第二版正文/u, "the copy is the project's own");
  assert.match(JSON.stringify(await personal.invoke(pagesActions.get, { id: document.id })), /第二版正文/u, "the original is as it was");
  const { targets } = await me.invoke(publishingActions.targets, { subject });
  assert.deepEqual(targets.map(target => [target.state, target.settled]), [["withdrawn", true], ["published", true]]);
  await assert.rejects(publish(b.project_id), { code: "placement.publish_plugin_off" });
});

test("deleting the original leaves what was published, and a project's AI reads only what is its own", async t => {
  const { a, b, at, me, personal, publish, document } = await fixture(t);
  const sent = await me.invoke(publishingActions.publish, { subject: { kind: PAGES_SUBJECT_KIND, id: document.id }, to_partition_ids: [a.project_id, b.project_id], enable_plugin: true });
  assert.deepEqual(sent.targets.map(target => target.error_code), [null, null], "the plugin was turned on where it was off");
  await personal.invoke(pagesActions.delete, { id: document.id });
  const here = { project_id: a.project_id, reference_id: sent.targets[0]!.reference_id! }, there = { project_id: b.project_id, reference_id: sent.targets[1]!.reference_id! };
  assert.match((await me.invoke(publishingActions.open, here)).file.data, /第一版正文/u);
  const assistant = at(a, { audience: "agent", principal: { kind: "assistant" } });
  assert.match((await assistant.invoke(publishingActions.open, here)).file.data, /第一版正文/u);
  await assert.rejects(assistant.invoke(publishingActions.open, there), { code: "placement.reference_missing" });
  await assert.rejects(assistant.invoke(publishingActions.publish, { subject: { kind: PAGES_SUBJECT_KIND, id: document.id }, to_partition_ids: [a.project_id] }));
  await assert.rejects(publish(a.project_id));
});
