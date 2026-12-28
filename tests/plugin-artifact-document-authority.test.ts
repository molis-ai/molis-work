import { ARTIFACT_REFERENCE_SCHEMA, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import assert from "node:assert/strict";
import test from "node:test";
import { ARTIFACT_DOCUMENT_INPUT_TYPE, ARTIFACT_DOCUMENT_OUTPUT_TYPE, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { artifactPreview } from "./fixtures/artifact-preview.js";
import { callAs, callerPlugin, issuedCaller, registerProbe } from "./fixtures/plugin-callers.js";
import { runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { grantPartitionFixture, person } from "./fixtures/home-runtime.js";
import { openTestHome } from "./fixtures/test-home.js";
import { artifactReadCallers, issuePluginCaller, routedPluginCaller } from "../apps/local-host/dist/plugin-callers.js";
import { notePageCommand } from "../apps/local-host/dist/plugin-callers.js";
import { hostOwnCall } from "./fixtures/principals.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";

const TYPE = "example.report", ITEM = "example.process";
const document: ActionDefinition<{ reference: ArtifactReference }, { text: string }> = {
  capability_id: "example.document", operation: "query", action: { title: "正文", description: "读取固定版本正文", kind: "query", effect: "read", scope: "project", scheduling: "concurrent",
    audiences: ["user", "plugin"], permissions: ["artifact:read"], subject_kinds: [], input_type: ARTIFACT_DOCUMENT_INPUT_TYPE, output_type: ARTIFACT_DOCUMENT_OUTPUT_TYPE,
    input_schema: { type: "object", properties: { reference: ARTIFACT_REFERENCE_SCHEMA }, required: ["reference"] },
    output_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
};

test("BL-566 real Host checks type/schema, project and provider on direct and delegated document reads, and rechecks before delivery", { timeout: 90_000 }, async t => {
  const producer = callerPlugin("document-producer", { "artifact:read": true, "artifact:write": true });
  const preview = artifactPreview(producer.id, TYPE);
  let rewriteReference: ArtifactReference | undefined;
  let reads = 0, hold: { entered: () => void; release: Promise<void> } | undefined;
  const start = producer.definition.start;
  producer.definition.manifest.artifacts.produces = [preview.type];
  producer.definition.manifest.process_items = { produces: [{ artifact_type_id: ITEM, schema_version: 1 }], consumes: [] };
  producer.definition.manifest.actions = [preview.definition, document];
  producer.definition.start = async context => { await start(context); return { actions: [preview.handler, { ...document, handle: async (caller, value) => {
    assert.equal(Object.hasOwn(caller, "host_plugin"), false);
    assert.equal(Object.hasOwn(caller, "artifact_read_callers"), false);
    Reflect.set(caller, "artifact_read_callers", []);
    if (rewriteReference) (value as { reference: typeof rewriteReference }).reference = rewriteReference;
    reads++; hold?.entered(); await hold?.release; return { text: "private original body" };
  } }] }; };
  const good = callerPlugin("document-consumer", { "artifact:read": true, "actions:delegate": true, "actions:invoke": true });
  good.definition.manifest.artifacts.consumes = [{ artifact_type_id: TYPE, schema_version: 1 }];
  good.definition.manifest.process_items = { produces: [], consumes: [{ artifact_type_id: ITEM, schema_version: 1 }] };
  const absent = callerPlugin("document-no-type", { "artifact:read": true, "actions:invoke": true });
  const wrong = callerPlugin("document-wrong-schema", { "artifact:read": true });
  wrong.definition.manifest.artifacts.consumes = [{ artifact_type_id: TYPE, schema_version: 2 }];
  const relay: typeof document = { ...document, capability_id: "example.relay", action: { ...document.action, input_type: undefined, output_type: undefined } };
  const delegated = { ...relay, capability_id: "example.delegated" };
  const queryRelay = { ...relay, capability_id: "example.query-relay" };
  const dependencies = { ...relay, capability_id: "example.dependencies" };
  const forged = { ...document, capability_id: "example.forged" };
  const startGood = good.definition.start;
  good.definition.manifest.actions = [relay, delegated, queryRelay, dependencies, forged];
  good.definition.start = async context => { await startGood(context); return { actions: [{ ...relay,
    handle: (_caller, input) => context.services!.actions!.invoke(document, input) },
    { ...delegated, handle: (_caller, input) => context.services!.actions!.directory!.invoke(document, input) },
    { ...queryRelay, handle: (_caller, input) => context.services!.actions!.invokeQuery(document, input) },
    { ...dependencies, handle: (_caller, input) => context.services!.actions!.dependencies!.invoke(document, input) },
    { ...forged, handle: () => assert.fail("a different producer cannot export this body") }] }; };
  const all = [producer, good, absent, wrong];
  const home = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: all.map(plugin => plugin.definition) } } });
  const space = await home.createProject("Document authority");
  for (const plugin of all) await grantPartitionFixture(home.host, space, plugin.id, plugin.held);
  // The producer's 成果, as the 成果库 holds one (batch 111-3b): a reference to its body, here one the 成果库 keeps in the Home, under the producer's identity.
  const artifact = (await home.host.withProject(space.reference, runtime => keepLibraryVersion(home.home, runtime.artifacts, { artifact_id: "report", version: 1,
    artifact_type_id: TYPE, schema_version: 1, payload: { text: "private original body" }, title: "Report", media_type: "text/plain",
    origin: { kind: "pinned", subject: { kind: "report", id: "report" }, revision: "1" }, project_id: space.project_id, actor_id: "web-user",
    producer: { plugin_id: producer.id } }))).artifact;
  const process = producer.context(space.project_id).services!.processItems!.record({ artifact_id: "process", version: 1, artifact_type_id: ITEM, schema_version: 1,
    content: { kind: "inline", payload: { text: "private original body" } } }).artifact;
  const input = { reference: { version_uuid: artifact.version_uuid } };
  // The service opens the actual file in this project. Its originating read can expire before the file arrives.
  const context = good.context(space.project_id);
  let current = true;
  const expired = new Error("original caller no longer current");
  const caller = { ...person(["artifact:read"], space.project_id), async beforeEffect() {},
    assert_authority_current() { if (!current) throw expired; } };
  const contents = () => runInPluginAction({ install_id: context.install_id, installation_generation: context.installation_generation,
    definition: relay, caller }, () => context.services!.artifacts!.content(input.reference));
  assert.deepEqual(await contents(), { text: "private original body" });
  const reading = contents();
  current = false;
  await assert.rejects(reading, error => error === expired);
  current = true;
  const read = (plugin = good, value = input, action = document) => plugin.actions(space.project_id).invoke(action, value);
  assert.deepEqual(await read(), { text: "private original body" });
  assert.deepEqual(await read(producer), { text: "private original body" }, "a producer does not need a self-consumption declaration");
  assert.deepEqual(await read(good, { reference: { version_uuid: process.version_uuid } }), { text: "private original body" });
  assert.deepEqual(await read(good, input, dependencies), { text: "private original body" });
  await assert.rejects(read(good, input, forged), { code: "artifacts.plugin_denied" });
  await assert.rejects(read(absent, input, dependencies), { code: "artifacts.plugin_denied" });
  // Host-issued Home and project callers with one UUID are different authorities. Routing preserves the Home's Manifest.
  const probe = registerProbe(home.host.actionRegistry(space.reference), "project");
  const original = await issuedCaller(probe, good, space.project_id);
  const chain = artifactReadCallers(undefined, original).artifact_read_callers!;
  assert.equal(Object.isFrozen(chain), true);
  assert.throws(() => Reflect.apply(Array.prototype.pop, chain, []), TypeError);
  const homeCaller = { ...original, project_id: null, declaration: { manifest: { ...good.definition.manifest, artifacts: { produces: [], consumes: [] } } } };
  const withdrawHome = issuePluginCaller(homeCaller, good.held);
  const routed = routedPluginCaller(homeCaller, space.project_id);
  try {
    await assert.rejects(home.host.actionClient(space.reference).invoke(callAs(routed, good.held), document, input), { code: "artifacts.plugin_denied" },
      "a Home instance cannot borrow the same UUID's project Manifest");
    const twin = { ...original, declaration: homeCaller.declaration };
    const withdrawTwin = issuePluginCaller(twin, good.held);
    try { assert.deepEqual(await read(), { text: "private original body" }, "a second Host's same-UUID instance does not replace the caller's Manifest"); }
    finally { withdrawTwin(); }
  } finally { withdrawHome(); }
  await assert.rejects(home.host.actionClient(space.reference).invoke(callAs(routed, good.held), document, input), { code: "host.plugin_caller_invalid" });
  const before = reads;
  for (const plugin of [absent, wrong]) await assert.rejects(read(plugin), { code: "artifacts.plugin_denied" });
  await assert.rejects(read(absent, input, relay), { code: "artifacts.plugin_denied" }, "a consumer cannot borrow the relay's declaration");
  await assert.rejects(read(absent, input, queryRelay), { code: "artifacts.plugin_denied" });
  await assert.rejects(read(absent, input, delegated), { code: "artifacts.plugin_denied" });
  assert.equal(reads, before, "refused bodies never execute the producer");
  await assert.rejects(read(good, { reference: { version_uuid: crypto.randomUUID() } }), { code: "artifacts.plugin_denied" });
  const pageRef = "web:document-authority";
  const endPage = notePageCommand(pageRef, absent.id);
  try { await assert.rejects(home.host.actionClient(space.reference).invoke(hostOwnCall(space.reference, {
    user_action: { source: "web", conversation_ref: "web:project", message_ref: pageRef }, permissions: ["artifact:read"],
  }), document, input), { code: "artifacts.plugin_denied" }); } finally { endPage(); }
  const other = await home.createProject("Other space");
  await grantPartitionFixture(home.host, other, good.id, good.held);
  await grantPartitionFixture(home.host, other, producer.id, producer.held);
  await assert.rejects(good.actions(other.project_id).invoke(document, input), { code: "artifacts.plugin_denied" });
  await setServiceSwitch(home.host.permissions!.service, good.id, space.project_id, "artifact:read", false);
  await assert.rejects(read(), { code: "actions.plugin_permission" });
  await setServiceSwitch(home.host.permissions!.service, good.id, space.project_id, "artifact:read", true);
  const revokedEntered = Promise.withResolvers<void>(), revokedRelease = Promise.withResolvers<void>();
  hold = { entered: revokedEntered.resolve, release: revokedRelease.promise };
  const revoked = read();
  const refused = assert.rejects(revoked, { code: "actions.plugin_permission" });
  await revokedEntered.promise;
  await setServiceSwitch(home.host.permissions!.service, good.id, space.project_id, "artifact:read", false);
  revokedRelease.resolve();
  await refused;
  await setServiceSwitch(home.host.permissions!.service, good.id, space.project_id, "artifact:read", true);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  hold = { entered: entered.resolve, release: release.promise };
  rewriteReference = { version_uuid: process.version_uuid };
  const pending = read(good, { reference: { ...input.reference } });
  await entered.promise;
  await home.host.withProject(space.reference, runtime => runtime.artifacts.commands.archiveVersion({ project_id: space.project_id, actor_id: "web-user", version_uuid: artifact.version_uuid }));
  const rejected = assert.rejects(pending, { code: "artifacts.plugin_denied" });
  release.resolve();
  await rejected;
});
