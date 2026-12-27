import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { installHostUiText, type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { createHostObservation, createHostPermissions, directoryForHome, hostEnabledPlugins } from "@molis-ai/molis-work-app-local-host/testing";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { homePermissionServiceFor } from "../apps/local-host/dist/permission-host.js";
import { changeMcpActionAccess, changeMcpClientSwitch } from "../apps/local-host/dist/web-mcp-action-settings.js";
import { ObservationLayer, observationKeys, readRecords, snapshotText } from "@molis-ai/molis-work-service-observation";
import { observed } from "./fixtures/observation-block.js";

installHostUiText();

// OCL-01, OCL-03 (specs/observation-collection/spec.md; design §4「授权与撤权」): the permission service deletes or writes over the row of a lasting grant, so each one
// given or taken back is a work record, whatever it is for and wherever it was given: when, whose, and whether the person or the Host ended it.

const person = (project_id: string | null): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] });

function homeWithRecords(t: test.TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "observation-grants-"))), observation = createHostObservation(home);
  t.after(() => { observation.close(); rmSync(home, { recursive: true, force: true }); });
  const records = (fact: string) => { observation.layer.flush(); return observed(observation.layer, db => readRecords(db, { fact }))!.value; };
  return { home, observation, records };
}

test("OCL-01 OCL-03: each MCP client switch or single action the person turns on or off in settings is one record of who changed it", async t => {
  const f = homeWithRecords(t);
  // The settings route's own writes (batch 113 P3a): the switch of an outside client in a space, and one action of it, on the Host's
  // permission service; the Host here is only what those two writes read.
  const permissions = createHostPermissions(f.home, hostEnabledPlugins({ projects: { openRuntimes: () => [] }, shelf: () => undefined }));
  t.after(() => permissions.close());
  const view: ActionView = { capability_id: "notes.list", operation: "query", provider: { provider_id: "notes", title: "Notes", kind: "plugin" },
    availability: { available: true }, action: { title: "List", description: "List notes", kind: "query", effect: "read", scope: "project", audiences: ["mcp"],
      permissions: ["notes:read"], subject_kinds: [], input_schema: { type: "object" } } };
  const reference = { project_id: "p1", storage_key: "memory:p1" };
  const host = { permissions, holdAuthorizationProject: () => () => undefined, inspectActions: async () => [view] } as unknown as MolisWorkLocalHost;
  const control = { beforeEffect() {}, assertCurrent() {} }, project = async () => reference;
  const client: ActionCallContext = { actor_id: "runtime:editor", project_id: "p1", audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:editor" }, permissions: [] };
  const action = (enabled: boolean) => changeMcpActionAccess(host, client, { capability_id: "notes.list", provider_id: "notes", enabled }, control, project);
  await changeMcpClientSwitch(host, "runtime:editor", "p1", true, control, project);
  await action(false);
  await action(true);
  await changeMcpClientSwitch(host, "runtime:editor", "p1", false, control, project);
  const records = f.records("grants.lasting"), who = { kind: "action_client", id: "runtime:editor" }, what = { kind: "action", id: "notes.list" };
  assert.deepEqual(records.map(record => [record.stage, record.detail.capability, record.detail.provider_id, record.actor.actor_id, record.entry, record.subjects.slice(1)]), [
    ["granted", "client:use", undefined, LOCAL_PERSON_ACTOR_ID, "workbench", [who]],
    ["revoked", "action", "notes", LOCAL_PERSON_ACTOR_ID, "workbench", [who, what]],
    ["granted", "action", "notes", LOCAL_PERSON_ACTOR_ID, "workbench", [who, what]],
    ["revoked", "client:use", undefined, LOCAL_PERSON_ACTOR_ID, "workbench", [who]],
  ], "whose switch or action, for what, and who turned it");
  for (const record of records) assert.deepEqual([record.owner, record.project_id, record.outcome], [{ kind: "service", id: "grants" }, "p1", "succeeded"]);
});

test("OCL-01 OCL-03: a folder grant given or taken back by the person is recorded one by one, with the folder chosen", async t => {
  const f = homeWithRecords(t), service = directoryForHome(f.home);
  const folders = ["first", "second", "third"].map(name => { const path = join(f.home, name); mkdirSync(path); return path; });
  const binding = { plugin_id: "96cf6f69-4b51-499f-8c4f-858a8eaa9eb2", project_id: null, actor_id: LOCAL_PERSON_ACTOR_ID, install_id: "reader-install",
    installation_generation: "g1", name: "Reader", assertCurrent() {} };
  const connected = service.connect(binding); t.after(() => connected.dispose());
  const choose = async (path: string) => (await service.select({ plugin_id: binding.plugin_id, project_id: null, actor_id: LOCAL_PERSON_ACTOR_ID },
    async () => ({ status: "picked", path })))!;
  const first = await choose(folders[0]!);
  assert.equal(service.revoke({ grant_id: first.grant_id }, person(null)), 1);
  const second = await choose(folders[1]!), third = await choose(folders[2]!);
  assert.equal(service.revoke({ plugin_id: binding.plugin_id }, person(null)), 2);
  const records = f.records("grants.lasting");
  assert.deepEqual(records.map(record => [record.stage, record.subjects[0]?.id, record.actor.actor_id]), [
    ["granted", first.grant_id, LOCAL_PERSON_ACTOR_ID],
    ["revoked", first.grant_id, LOCAL_PERSON_ACTOR_ID],
    ["granted", second.grant_id, LOCAL_PERSON_ACTOR_ID],
    ["granted", third.grant_id, LOCAL_PERSON_ACTOR_ID],
    ["revoked", second.grant_id, LOCAL_PERSON_ACTOR_ID],
    ["revoked", third.grant_id, LOCAL_PERSON_ACTOR_ID],
  ], "each grant that went is its own record: its row is deleted");
  for (const record of records) {
    assert.deepEqual([record.owner, record.project_id, record.subjects[1]],
      [{ kind: "service", id: "grants" }, null, { kind: "plugin", id: binding.plugin_id }]);
  }
  const folder = records[3]!.evidence.find(item => item.role === "folder")?.ref;
  assert.equal(folder?.kind, "snapshot");
  assert.equal(observed(f.observation.layer, (db, keys) => snapshotText(db, keys, folder.kind === "snapshot" ? folder.digest : ""))!.value, folders[2],
    "the folder chosen, kept after its grant's row is gone");
});

test("OCL-01 OCL-03: whatever a lasting grant is for, both ends of it are recorded; what the person typed or has on this computer is kept as content, never in the open fields", async t => {
  const f = homeWithRecords(t), service = homePermissionServiceFor(f.home), space = { kind: "partition", partitionId: "p1" } as const, plugin = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
  const give = async (subjectKey: string, what: string) => (await service.recordGrant(person("p1"), { scope: space, subjectKey, capability: what, origin: "explicit_grant", effect: "allow", source: "approval_card" })).grantId;
  const key = "npm_" + "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z";
  const given = [await give(`plugin:${plugin}`, capability.exec(`npm publish --token ${key}`)), await give("browser:https://bank.example", capability.operateSurface),
    await give("desktop_app:com.example.notes", capability.operateSurface), await give(`plugin:${plugin}`, capability.handWork(plugin)), await give("workflow:w:1", capability.runsByItself)];
  for (const id of given.slice(0, 4)) await service.revoke(person("p1"), id);
  // The workflow is gone: its plugin says so, and nobody pressed anything.
  await service.endUnattended(given[4]!);
  // Only what the person did just now is told: neither a call allowed once, nor what an install opened.
  await service.recordGrant(person("p1"), { scope: space, subjectKey: "assistant", capability: capability.exec("ls"), origin: "explicit_grant", lifespan: "once", call_id: "c1", source: "approval_card" });
  await service.recordGrant(person("p1"), { scope: space, subjectKey: `plugin:${plugin}`, capability: capability.service("notes:read"), origin: "action_as_grant", source: "install_consent" });
  await service.setAgentNetwork(person("p1"), "p1", false);
  const records = f.records("grants.lasting"), kept = (record: typeof records[number]) => record.evidence.map(({ role, ref }) => [role, ref.kind === "snapshot" ? observed(f.observation.layer, (db, keys) => snapshotText(db, keys, ref.digest))!.value : ref.kind]);
  assert.deepEqual(records.map(record => [record.stage, record.entry, record.detail.capability, kept(record).map(([role]) => role)]), [
    ...["exec", "operate:surface", "operate:surface", `hand:${plugin}`, "run:by-itself"].map((what, at) => ["granted", "workbench", what, [["command"], ["site"], ["application"], [], []][at]]),
    ...["exec", "operate:surface", "operate:surface", `hand:${plugin}`].map((what, at) => ["revoked", "workbench", what, [["command"], ["site"], ["application"], []][at]]),
    ["revoked", "host", "run:by-itself", []], ["revoked", "workbench", "trust:agent-network", []],
  ]);
  assert.deepEqual(records.slice(1, 3).flatMap(kept), [["site", "https://bank.example"], ["application", "com.example.notes"]]);
  assert.match(String(kept(records[0]!)[0]![1]), /^npm publish --token \[REDACTED/u);
  const open = JSON.stringify(records.map(({ evidence: _evidence, ...record }) => record));
  for (const theirs of ["npm publish", "bank.example", "com.example.notes", key]) assert.equal(open.includes(theirs), false, theirs);
  for (const [at, id] of given.entries()) assert.deepEqual([records[at]!.subjects[0], records[at + 5]!.subjects[0]], [{ kind: "grant", id }, { kind: "grant", id }], "both ends name the same grant");
});

test("OCL-01 OCL-03: agreeing to more of what runs with nobody there is a grant given as well, and saying the same again is none", async t => {
  const f = homeWithRecords(t), service = homePermissionServiceFor(f.home);
  const agree = (version: string) => service.recordGrant(person("p1"), { scope: { kind: "partition", partitionId: "p1" }, subjectKey: "workflow:w:1", capability: capability.runsByItself, origin: "explicit_grant", effect: "allow", source: "approval_card", coverage: { version } });
  for (const version of ["1", "1", "2"]) await agree(version);
  assert.deepEqual(f.records("grants.lasting").map(record => [record.stage, record.entry]), [["granted", "workbench"], ["granted", "workbench"]]);
});

test("OCL-01 OCL-03: a grant change in a process with no running Host layer is still recorded", async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "observation-grants-file-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const folder = join(home, "chosen"); mkdirSync(folder);
  const service = directoryForHome(home), binding = { plugin_id: "96cf6f69-4b51-499f-8c4f-858a8eaa9eb2", project_id: null, actor_id: LOCAL_PERSON_ACTOR_ID,
    install_id: "reader-install", installation_generation: "g1", name: "Reader", assertCurrent() {} };
  const connected = service.connect(binding); t.after(() => connected.dispose());
  const grant = await service.select({ plugin_id: binding.plugin_id, project_id: null, actor_id: LOCAL_PERSON_ACTOR_ID }, async () => ({ status: "picked", path: folder }));
  assert.ok(grant);
  service.revoke({ grant_id: grant.grant_id }, person(null));
  // No createHostObservation: this is the command-line/uninstall shape, where the layer is written straight to the Home store.
  const layer = new ObservationLayer({ home, env: { platformVersion: "0.test", now: () => new Date(), projectClass: () => undefined },
    keys: has => observationKeys({ get: () => null, createIfAbsent: () => false }, has) });
  t.after(() => layer.close());
  layer.flush();
  const records = observed(layer, db => readRecords(db, { fact: "grants.lasting" }))!.value;
  assert.deepEqual(records.map(record => [record.stage, record.subjects[0]?.kind]), [["granted", "grant"], ["revoked", "grant"]],
    "both the choice and its later withdrawal are kept without a running Host");
});
