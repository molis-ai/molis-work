// S-publishing (batch 111-1): what a project may read of the personal space rests on the person's own record of what was published there.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { PERSONAL_SPACE_PROJECT_ID as PERSONAL, type ActionCallContext, type ActionClient, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineArtifactPinAction } from "@molis-ai/molis-work-plugin-sdk";
import { capability, permissionSubjectOf, type CallPrincipal } from "@molis-ai/molis-work-contracts/platform/permissions";
import { createPermissionService, memoryPermissionDatabase } from "@molis-ai/molis-work-service-permissions";
import { publishingActions } from "@molis-ai/molis-work-contracts/services/placement";
import { pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { offeredTemplates, pagesSpaces } from "./fixtures/pages-spaces.js";
import { PUBLISHING_SCHEMA_SQL, PublishingService, publishingReferences, publishingRows, publishingTargets, type PublishingPorts } from "@molis-ai/molis-work-service-placement";

const OWNER = "11111111-1111-4111-8111-111111111111", SPACE_A = "project-a", SPACE_B = "project-b";
const uuid = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;
const HUMAN: CallPrincipal = { kind: "human", entry: "workbench" }, ASSISTANT: CallPrincipal = { kind: "assistant" };
const caller = (principal: CallPrincipal = HUMAN, project_id = PERSONAL, more: Partial<ActionCallContext> = {}): ActionExecutionContext =>
  ({ actor_id: "test", project_id, audience: "user", principal, permissions: [], beforeEffect: async () => {}, ...more }) as ActionExecutionContext;
const DOCUMENT = { kind: "page", id: "doc-1" }, REFUSED = { code: "placement.publish_not_allowed" };

function rig(t: TestContext) {
  const libraries = new Map<string, DatabaseSync>();
  const library = (partition: string) => {
    const db = libraries.get(partition);
    if (!db) throw Object.assign(new Error("gone"), { code: "placement.project_missing" });
    return db;
  };
  for (const partition of [PERSONAL, SPACE_A, SPACE_B]) {
    const db = new DatabaseSync(":memory:");
    db.exec(PUBLISHING_SCHEMA_SQL);
    libraries.set(partition, db);
  }
  const memory = memoryPermissionDatabase();
  t.after(() => { memory.close(); for (const db of libraries.values()) db.close(); });
  const permissions = createPermissionService({ database: memory.database, host: { enabled: () => true, pathFloor: () => undefined, holdsPermission: () => false,
    publishing: (partition, version) => { const target = publishingTargets(library(PERSONAL)).get(partition, version); return target?.state; } } });
  const state = { text: "one", versions: [] as { id: string; text: string; withdrawn_at: string | null }[], lies: undefined as string | undefined, cannotEnable: new Set<string>(),
    fail: undefined as string | undefined, off: new Set<string>(), archived: new Set<string>(), told: [] as string[][], unfinished: [] as string[], clock: 0 };
  const pin = defineArtifactPinAction("pages.artifacts.pin", "page", "文档", []);
  const client = {
    discover: async () => [{ ...pin, provider: { provider_id: OWNER, title: "Pages" }, availability: { available: true } }],
    invoke: async () => {
      let version = state.versions.find(item => item.text === state.text && !item.withdrawn_at);
      if (!version) state.versions.push(version = { id: uuid(state.versions.length + 1), text: state.text, withdrawn_at: null });
      return { artifact: { version_uuid: state.lies ?? version.id }, ordinal: 1, recovered: false };
    },
  } as unknown as ActionClient;
  const ports: PublishingPorts = {
    grants: permissions.assetPublishing,
    write(partition, work) {
      if (state.fail === partition) throw new Error("stopped here");
      const db = library(partition);
      db.exec("BEGIN");
      try { const result = work(db); db.exec("COMMIT"); return result; } catch (error) { db.exec("ROLLBACK"); throw error; }
    },
    read: (partition, work) => work(library(partition)),
    spaceId: () => "space-1",
    scope: async partition => ({ client, caller: caller(HUMAN, partition) }),
    kinds: () => ["page"],
    projects: async () => [SPACE_A, SPACE_B].map(project_id => ({ project_id, title: project_id })),
    publisher: kind => (kind === "page" ? { plugin_uuid: OWNER, preview_action: "pages.preview", continue_action: "pages.continue", compare_action: null } : null),
    version: (_partition, owner, id) => {
      const version = state.versions.find(item => item.id === id);
      return version && owner === OWNER ? { ref: { owner: OWNER as never, asset_uuid: id, snapshot: { title: "标题 " + version.text, type: "pages.document", at: "2026-12-12T00:00:00.000Z" } }, object: DOCUMENT, withdrawn_at: version.withdrawn_at } : null;
    },
    withdrawVersion: (_partition, _owner, id, at) => { state.versions.find(item => item.id === id)!.withdrawn_at ??= at; },
    target: partition => (libraries.has(partition) ? { archived: state.archived.has(partition), pluginEnabled: () => !state.off.has(partition) } : null),
    enablePlugin: async partition => { if (state.cannotEnable.has(partition)) throw Object.assign(new Error("busy"), { code: "x" }); state.off.delete(partition); },
    content: async () => { throw new Error("unexpected content read"); },
    derived: () => {},
    changed: () => {}, published: (_caller, _publication, projects) => { state.told.push(projects.filter(item => item.finished).map(item => item.partition_id)); state.unfinished.push(...projects.filter(item => !item.finished).map(item => item.partition_id)); },
    now: () => new Date(Date.UTC(2026, 11, 12, 0, 0, state.clock++)),
  };
  const service = new PublishingService(ports);
  const reads = (partition: string, id: string) => permissions.check({ scope: { kind: "partition", partitionId: partition }, subject: permissionSubjectOf(ASSISTANT), caller: caller(ASSISTANT, partition),
    capability: capability.assetRead(id), assetPartition: PERSONAL, effect: "read" }).verdict === "allow";
  const publish = (to: string[], who = caller(), more = {}) => service.publish(who, { subject: DOCUMENT, to_partition_ids: to, ...more });
  const pushSwitch = (partition: string, enabled: boolean) => permissions.patchToggle(caller(), { scope: { kind: "partition", partitionId: PERSONAL }, subjectKey: "assistant", capability: capability.spacePush(partition), enabled });
  return { service, ports, permissions, state, libraries, reads, publish, pushSwitch };
}

test("S-publishing PUB-01 a project reads exactly the version published to it, and publishing again adds nothing", async t => {
  const { service, reads, publish, state } = rig(t);
  const first = await publish([SPACE_A]), again = await publish([SPACE_A]);
  assert.equal(first.targets[0]!.error_code, null);
  assert.deepEqual(again.targets, first.targets);
  assert.equal(service.references(SPACE_A).length, 1);
  assert.ok(reads(SPACE_A, uuid(1)));
  assert.ok(!reads(SPACE_B, uuid(1)), "another project was not given it");
  state.text = "two";
  await publish([SPACE_B]);
  assert.ok(!reads(SPACE_A, uuid(2)), "a later version not published there stays unread");
  assert.equal(service.references(SPACE_A)[0]!.state, "current");
  assert.ok(!JSON.stringify(service.references(SPACE_A)).includes(DOCUMENT.id), "the project never learns which original it came from");
});

test("S-publishing PUB-02 a new version is offered, and choosing it keeps the same reference", async t => {
  const { service, publish, state } = rig(t);
  await publish([SPACE_A]);
  const [before] = service.references(SPACE_A);
  state.text = "two";
  await publish([SPACE_A]);
  const [offered] = service.references(SPACE_A);
  assert.equal(offered!.state, "newer_available");
  assert.equal(offered!.version.asset_uuid, uuid(1), "it never moves by itself");
  const chosen = service.choose(SPACE_A, before!.reference_id, uuid(2));
  assert.deepEqual([chosen.reference_id, chosen.version.asset_uuid, chosen.state], [before!.reference_id, uuid(2), "current"]);
  assert.equal(service.reference(SPACE_A, before!.reference_id).versions.length, 2);
  assert.throws(() => service.choose(SPACE_A, before!.reference_id, uuid(9)), { code: "placement.publish_withdrawn" });
});

test("S-publishing PUB-03 one cut short is finished from the record, and a project that fails does not hold up another", async t => {
  const { service, reads, publish, state } = rig(t);
  state.fail = SPACE_A;
  const result = await publish([SPACE_A, SPACE_B]);
  assert.deepEqual(result.targets.map(target => target.error_code), ["placement.publish_unfinished", null]);
  assert.equal(service.references(SPACE_B).length, 1);
  assert.equal(await service.settle(), 1, "still failing, it stays for the next pass");
  state.fail = undefined;
  assert.equal(await service.settle(), 0);
  assert.equal(service.references(SPACE_A).length, 1);
  assert.ok(reads(SPACE_A, uuid(1)));
});

test("S-publishing PUB-04 a withdrawal takes the read back at once and nothing gives it again", async t => {
  const { service, permissions, reads, publish, state } = rig(t);
  await publish([SPACE_A, SPACE_B]);
  const stopped = permissions.revocationSignal({ capability: capability.assetRead(uuid(1)), subjectKey: `space:${SPACE_A}` });
  state.fail = SPACE_A;
  assert.deepEqual(await service.withdraw(caller(), uuid(1)), { withdrawn: [SPACE_B], unfinished: [{ partition_id: SPACE_A, readable: false }] });
  assert.ok(stopped.aborted, "what was reading is told");
  assert.ok(!reads(SPACE_A, uuid(1)) && !reads(SPACE_B, uuid(1)), "the read is gone everywhere, also where tidying failed");
  assert.throws(() => permissions.assetPublishing.allow(SPACE_A, uuid(1)), { code: "actions.forbidden" });
  assert.throws(() => permissions.assetPublishing.allow(SPACE_A, uuid(1), caller()), { code: "actions.forbidden" });
  state.fail = undefined;
  assert.equal(await service.settle(), 0);
  const [reference] = service.references(SPACE_A);
  assert.deepEqual([reference!.state, reference!.version.snapshot.title], ["withdrawn", "标题 one"]);
  const fresh = await publish([SPACE_A]);
  assert.equal(fresh.publication.version.asset_uuid, uuid(2), "the same text published again is a new version");
  assert.ok(reads(SPACE_A, uuid(2)) && !reads(SPACE_A, uuid(1)));
});

test("S-publishing PUB-09 a version withdrawn while it is being read, or before the project heard of it, is not handed over or switched to", async t => {
  const { service, ports, publish, state, libraries } = rig(t);
  const id = (await publish([SPACE_A])).targets[0]!.reference_id!;
  state.text = "two";
  await publish([SPACE_A]);
  const started = Promise.withResolvers<void>(), bytes = Promise.withResolvers<Uint8Array>();
  const reading = new PublishingService({ ...ports, content: async () => { started.resolve(); return bytes.promise; } }).open(caller(HUMAN, SPACE_A), SPACE_A, id, uuid(2));
  await started.promise;
  // Only the personal space knows yet: the project's own record still offers both versions.
  publishingTargets(libraries.get(PERSONAL)!).withdraw(uuid(2), new Date().toISOString());
  bytes.resolve(new TextEncoder().encode("two"));
  await assert.rejects(reading, { code: "placement.reference_unreadable" });
  assert.throws(() => service.choose(SPACE_A, id, uuid(2)), { code: "placement.reference_unreadable" });
  assert.equal(service.reference(SPACE_A, id).reference.version.asset_uuid, uuid(1), "it stays on the version it had");
});

test("S-publishing PUB-10 the person finishes exactly the version that was cut short, and nobody else does", async t => {
  const { service, reads, publish, state } = rig(t);
  state.fail = SPACE_A;
  await publish([SPACE_A, SPACE_B]);
  state.fail = undefined;
  state.text = "edited since";
  for (const who of [ASSISTANT, { kind: "plugin", plugin_uuid: OWNER } as CallPrincipal]) await assert.rejects(service.resume(caller(who), uuid(1)), REFUSED);
  assert.deepEqual([service.list()[0]!.unfinished, service.list()[0]!.projects], [true, [SPACE_B]], "where it did not arrive is not said to have it");
  state.archived.add(SPACE_A);
  assert.deepEqual((await service.resume(caller(), uuid(1))).map(target => target.error_code), ["placement.publish_target_archived", null], "a recycled project is left alone");
  assert.equal(service.references(SPACE_A).length, 0);
  state.archived.clear();
  assert.deepEqual((await service.resume(caller(), uuid(1))).map(target => [target.partition_id, target.error_code]), [[SPACE_A, null], [SPACE_B, null]]);
  assert.ok(reads(SPACE_A, uuid(1)));
  assert.deepEqual([state.versions.length, service.list()[0]!.unfinished], [1, false], "the later edit was not fixed or sent");
  await service.withdraw(caller(), uuid(1));
  await assert.rejects(service.resume(caller(), uuid(1)), { code: "placement.publish_withdrawn" });
  await assert.rejects(service.resume(caller(), uuid(9)), { code: "placement.reference_missing" });
});

test("S-publishing PUB-11 looking before publishing fixes nothing, turns nothing on and says what each project has", async t => {
  const { service, ports, publish, state, libraries } = rig(t);
  const fresh = await service.preview([DOCUMENT]);
  assert.deepEqual([fresh.kinds, fresh.items], [["page"], [{ subject: DOCUMENT, newest: null, newest_in: [], changed: null }]]);
  await publish([SPACE_A]);
  state.text = "two";
  await publish([SPACE_B]);
  state.off.add(SPACE_B);
  const before = state.versions.length, { items: [item], projects } = await service.preview([DOCUMENT]);
  assert.deepEqual([item!.newest?.version.asset_uuid, item!.newest_in], [uuid(2), [SPACE_B]]);
  assert.deepEqual(projects.map(project => [project.project_id, project.turns_on, project.references![0]?.version.asset_uuid]), [[SPACE_A, [], uuid(1)], [SPACE_B, [OWNER], uuid(2)]]);
  assert.ok(state.versions.length === before && state.off.has(SPACE_B));
  await assert.rejects(service.preview([{ kind: "unknown", id: "x" }]), { code: "placement.publish_not_supported" });
  // A project whose library cannot be read, or an owner that cannot compare, says nothing for itself and holds up nothing else.
  const partly = new PublishingService({ ...ports, publisher: kind => ({ ...ports.publisher(kind)!, compare_action: "pages.compare" }),
    read: (partition, work) => { if (partition === SPACE_B) throw new Error("damaged"); return ports.read(partition, work); },
    scope: async partition => ({ caller: caller(HUMAN, partition), client: { invoke: async () => { throw new Error("cannot compare"); },
      discover: async () => [{ capability_id: "pages.compare", provider: { provider_id: OWNER, plugin_id: OWNER }, availability: { available: true } }] } as unknown as ActionClient }) });
  const seen = await partly.preview([DOCUMENT]);
  assert.deepEqual([seen.items[0]!.changed, seen.projects.map(project => project.references?.length ?? null)], [null, [1, null]]);
  assert.deepEqual((await partly.targets(DOCUMENT)).targets.map(target => target.in_use), [null, true]);
  // Which project uses which version; one that is not on this device says nothing.
  libraries.delete(SPACE_B);
  assert.deepEqual((await service.targets(DOCUMENT)).targets.map(target => [target.partition_id, target.in_use]), [[SPACE_B, null], [SPACE_A, true]]);
  assert.deepEqual(service.list().map(({ subject, projects, unfinished }) => [subject, projects.toSorted(), unfinished]), [[DOCUMENT, [SPACE_A], false]]);
});

test("S-publishing PUB-05 a reference that came with a project gives no read, whatever it names", async t => {
  const { service, permissions, reads, publish, state, libraries } = rig(t);
  await publish([SPACE_B]);
  const forged = publishingTargets(libraries.get(PERSONAL)!).get(SPACE_B, uuid(1))!;
  publishingReferences(libraries.get(SPACE_A)!, SPACE_A).register({ ...forged, partition_id: SPACE_A });
  assert.equal(service.references(SPACE_A).length, 1);
  await service.settle();
  assert.ok(!reads(SPACE_A, uuid(1)));
  assert.throws(() => permissions.assetPublishing.allow(SPACE_A, uuid(1)), { code: "actions.forbidden" });
  state.lies = uuid(7);
  await assert.rejects(publish([SPACE_A]), { code: "placement.publish_version_mismatch" }, "a version the owner's library does not hold is not published");
});

test("S-publishing PUB-06 the Assistant publishes only where the person turned it on; nothing else of the Host's does", async t => {
  const { service, reads, publish, pushSwitch, state } = rig(t);
  await assert.rejects(publish([SPACE_A], caller(ASSISTANT)), REFUSED);
  await pushSwitch(SPACE_A, true);
  await publish([SPACE_A], caller(ASSISTANT));
  assert.ok(reads(SPACE_A, uuid(1)));
  assert.deepEqual(state.told, [[SPACE_A]], "the person is told");
  await assert.rejects(publish([SPACE_A, SPACE_B], caller(ASSISTANT)), REFUSED, "one project it may not publish to refuses the whole request");
  const others: [string, ActionExecutionContext][] = [
    ["the AI of a project", caller(ASSISTANT, SPACE_A)], ["a plugin", caller({ kind: "plugin", plugin_uuid: OWNER as never })],
    ["a workflow", caller({ kind: "workflow", workflow_id: "w" })], ["a scheduled task", caller({ kind: "scheduled_task", task_id: "t" })],
    ["an outside client", caller({ kind: "mcp_client", client_id: "c" })], ["the runtime itself", caller({ kind: "system" })]];
  for (const [name, who] of others) await assert.rejects(publish([SPACE_A], who), REFUSED, name);
  await assert.rejects(service.withdraw(caller(ASSISTANT), uuid(1)), REFUSED, "withdrawing is the person's");
  state.off.add(SPACE_A);
  await assert.rejects(publish([SPACE_A], caller(ASSISTANT), { enable_plugin: true }), { code: "placement.publish_plugin_off" }, "it never turns a plugin on");
  await publish([SPACE_A], caller(), { enable_plugin: true });
  await pushSwitch(SPACE_A, false);
  await assert.rejects(publish([SPACE_A], caller(ASSISTANT)), REFUSED);
  state.archived.add(SPACE_B);
  await assert.rejects(publish([SPACE_B]), { code: "placement.publish_target_archived" });
});

test("S-publishing PUB-08 a withdrawal is of the version: no other project is given it, while publishing or by a device that had not heard", async t => {
  const { service, permissions, reads, publish, libraries } = rig(t);
  await publish([SPACE_A]);
  // The person withdraws it while the same version is on its way to another project.
  let asked = 0;
  const racing = caller(HUMAN, PERSONAL, { beforeEffect: async () => { if ((asked += 1) === 3) await service.withdraw(caller(), uuid(1)); } } as Partial<ActionCallContext>);
  await assert.rejects(publish([SPACE_A, SPACE_B], racing), { code: "placement.publish_withdrawn" });
  assert.ok(!reads(SPACE_B, uuid(1)) && !reads(SPACE_A, uuid(1)));
  assert.equal(service.references(SPACE_B).length, 0);
  // Another device published it to B before it heard of the withdrawal; its record arrives here.
  const personal = publishingRows(libraries.get(PERSONAL)!), withdrawn = personal.target(SPACE_A, uuid(1))!;
  personal.putTarget({ ...withdrawn, partition_id: SPACE_B, withdrawn_at: null });
  assert.equal(await service.settle(), 0);
  assert.ok(!reads(SPACE_B, uuid(1)));
  assert.throws(() => permissions.assetPublishing.allow(SPACE_B, uuid(1)), { code: "actions.forbidden" });
  assert.equal(personal.target(SPACE_B, uuid(1))!.withdrawn_at, withdrawn.withdrawn_at, "and it is told to the other devices");
});

test("one project that cannot be made ready, or that is gone, is its own result", async t => {
  const { service, publish, state, libraries, pushSwitch } = rig(t);
  state.off.add(SPACE_A); state.cannotEnable.add(SPACE_A);
  const result = await publish([SPACE_A, SPACE_B], caller(), { enable_plugin: true });
  assert.deepEqual(result.targets.map(target => [target.partition_id, target.error_code]), [[SPACE_A, "placement.publish_unfinished"], [SPACE_B, null]]);
  // Deleted for good: its read is gone, so the withdrawal is complete there too.
  libraries.delete(SPACE_B);
  assert.deepEqual(await service.withdraw(caller(), uuid(1)), { withdrawn: [SPACE_B], unfinished: [] });
  assert.equal(await service.settle(), 0);
  state.off.clear(); state.text = "two"; state.fail = SPACE_A;
  await pushSwitch(SPACE_A, true);
  await publish([SPACE_A], caller(ASSISTANT));
  assert.deepEqual([state.told, state.unfinished], [[[]], [SPACE_A]], "the person is not told it is done where it is not");
  libraries.delete(SPACE_A);
  assert.deepEqual([service.unsettled(), await service.settle()], [[], 0], "a project this device does not have is waited for, not tried again and again");
});

test("S-publishing PUB-12 a project lists the templates published to it at the version it uses, and no other space's", async t => {
  const f = await pagesSpaces(t);
  const source = (await f.personal.invoke(pagesActions.create, { title: "Draft", markdown: "Version one" })).document;
  const template = (await f.personal.invoke(pagesActions.saveTemplate, { id: source.id, title: "Guide" })).document;
  const { publish } = f;
  await publish(source.id);
  assert.deepEqual(await offeredTemplates(f.a), [], "a published document that is no template is not offered as one");
  const first = await publish(template.id);
  await f.personal.invoke(pagesActions.update, { id: template.id, markdown: "Version two" });
  const [listed, ...more] = await offeredTemplates(f.a);
  assert.deepEqual([listed!.title, listed!.summary, listed!.source, listed!.ordinal, more.length], ["Guide", "Version one", "published", 1, 0], "later edits stay private");
  assert.ok(!JSON.stringify(listed).includes(template.id), "the project never learns which original it came from");
  assert.deepEqual(await offeredTemplates(f.b), [], "a project it was not published to is told nothing");
  const { document } = await f.a.invoke(pagesActions.create, { template_id: listed!.id });
  assert.deepEqual([document.title, document.template_key], ["Guide", undefined]);
  assert.match(JSON.stringify(document.body), /Version one/u);
  await assert.rejects(f.b.invoke(pagesActions.create, { template_id: listed!.id }), { code: "pages.invalid" });

  await f.placement.invoke(publishingActions.withdraw, { version_uuid: first.publication.version.asset_uuid });
  assert.deepEqual(await offeredTemplates(f.a), [], "a withdrawn one is gone at once");
  await assert.rejects(f.a.invoke(pagesActions.create, { template_id: listed!.id }), { code: "pages.invalid" });
  assert.match(JSON.stringify((await f.a.invoke(pagesActions.get, { id: document.id })).document.body), /Version one/u, "what was made from it stays");
});
