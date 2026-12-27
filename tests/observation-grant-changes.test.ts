import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { installHostUiText, type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { createHostObservation, createHostPermissions, directoryForHome, hostEnabledPlugins } from "@molis-ai/molis-work-app-local-host/testing";
import { changeMcpActionAccess, changeMcpClientSwitch } from "../apps/local-host/dist/web-mcp-action-settings.js";
import { ObservationLayer, observationKeys, readRecords, snapshotText } from "@molis-ai/molis-work-service-observation";
import { observed } from "./fixtures/observation-block.js";

installHostUiText();

// OCL-01, OCL-03 (specs/observation-collection/spec.md; design §4「授权与撤权」): a folder grant goes by deleting its row and the permission
// service keeps only an MCP client's current answer, so each grant given or taken back is a work record: when, whose, and who changed it —
// the person at their call, or the Host tidying up after an uninstall or a folder that is no longer the one chosen.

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
  const permissions = createHostPermissions(undefined, hostEnabledPlugins({ projects: { openRuntimes: () => [] }, shelf: () => undefined }));
  t.after(() => permissions.close());
  const view: ActionView = { capability_id: "notes.list", operation: "query", provider: { provider_id: "notes", title: "Notes", kind: "plugin" },
    availability: { available: true }, action: { title: "List", description: "List notes", kind: "query", effect: "read", scope: "project", audiences: ["mcp"],
      permissions: ["notes:read"], subject_kinds: [], input_schema: { type: "object" } } };
  const reference = { project_id: "p1", storage_key: "memory:p1" };
  const host = { permissions, holdAuthorizationProject: () => () => undefined, inspectActions: async () => [view] } as unknown as MolisWorkLocalHost;
  const control = { beforeEffect() {}, assertCurrent() {} }, project = async () => reference;
  const client: ActionCallContext = { actor_id: "runtime:editor", project_id: "p1", audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:editor" }, permissions: [] };
  const action = (enabled: boolean) => changeMcpActionAccess(f.home, host, client, { capability_id: "notes.list", provider_id: "notes", enabled }, control, project);
  await changeMcpClientSwitch(f.home, host, "runtime:editor", "p1", true, control, project);
  await action(false);
  await action(true);
  await changeMcpClientSwitch(f.home, host, "runtime:editor", "p1", false, control, project);
  const records = f.records("grants.mcp");
  const actionSubjects = [{ kind: "action_client", id: "runtime:editor" }, { kind: "action", id: "notes.list" }];
  assert.deepEqual(records.map(record => [record.stage, record.detail.enabled, record.detail.switch, record.actor.actor_id, record.entry, record.subjects]), [
    ["granted", true, "client:use", LOCAL_PERSON_ACTOR_ID, "workbench", [{ kind: "action_client", id: "runtime:editor" }]],
    ["revoked", false, undefined, LOCAL_PERSON_ACTOR_ID, "workbench", actionSubjects],
    ["granted", true, undefined, LOCAL_PERSON_ACTOR_ID, "workbench", actionSubjects],
    ["revoked", false, "client:use", LOCAL_PERSON_ACTOR_ID, "workbench", [{ kind: "action_client", id: "runtime:editor" }]],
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
  const records = f.records("grants.directory");
  assert.deepEqual(records.map(record => [record.stage, record.subjects[0]?.id, record.actor.actor_id, record.detail.reason]), [
    ["granted", first.grant_id, LOCAL_PERSON_ACTOR_ID, undefined],
    ["revoked", first.grant_id, LOCAL_PERSON_ACTOR_ID, undefined],
    ["granted", second.grant_id, LOCAL_PERSON_ACTOR_ID, undefined],
    ["granted", third.grant_id, LOCAL_PERSON_ACTOR_ID, undefined],
    ["revoked", second.grant_id, LOCAL_PERSON_ACTOR_ID, undefined],
    ["revoked", third.grant_id, LOCAL_PERSON_ACTOR_ID, undefined],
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
  const records = observed(layer, db => readRecords(db, { fact: "grants.directory" }))!.value;
  assert.deepEqual(records.map(record => [record.stage, record.subjects[0]?.kind]), [["granted", "directory_grant"], ["revoked", "directory_grant"]],
    "both the choice and its later withdrawal are kept without a running Host");
});
