import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { get as httpGet } from "node:http";
import { agentAuthorizationActions, type AuthorizationChange, type AuthorizationEntry, type AuthorizationList } from "@molis-ai/molis-work-contracts/services/agent-host";
import { LOCAL_PERSON_ACTOR_ID, type ActionDefinition, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostStatus } from "@molis-ai/molis-work-contracts/platform/app-host";
import { ALL_AGENTS_SUBJECT_KEY, capability as permissionCapability, type PermissionRevokedEvent } from "@molis-ai/molis-work-contracts/platform/permissions";
import { AssistantActionPolicies } from "../horizontal/assistant/dist/assistant-requests.js";
import { clientCheck } from "../apps/local-host/dist/mcp-action-client.js";
import { randomUUID } from "node:crypto";
import { BrowserSiteDecisions, commandTierActions, ComputerSettings, ensureSystemAgentService, homeConsentLedger, openHomePluginStore, pluginInstallRecords, type CommandTierState } from "@molis-ai/molis-work-app-local-host/testing";
import { ComputerDesk, ComputerRecords } from "@molis-ai/molis-work-service-computer";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { openTestHome } from "./fixtures/test-home.js";
import { clientGrants } from "./fixtures/mcp-client-grants.js";

import { simulatedPrincipal } from "./fixtures/principals.js";
import { desktopState, performSurface, surfaceContext } from "./fixtures/surface-target.js";

/** The person reading the permission list (only the person reads it, C-11). */
const PERSON_READER = { actor_id: "local-person", project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] };

type Changed = { readonly entry: AuthorizationEntry | null };

/** The settings page's own read: the Host's control token, as the workbench sends it. */
function settingsRead<Output>(f: Awaited<ReturnType<typeof openTestHome>>, query: Record<string, string> = {}, path = "/api/settings/authorizations"): Promise<Output> {
  return new Promise<Output>((resolve, reject) => {
    httpGet(f.origin + path + "?" + new URLSearchParams(query), { headers: { "x-molis-work-control-token": f.controlToken } }, response => {
      response.setEncoding("utf8");
      let body = "";
      response.on("data", chunk => { body += chunk; });
      response.once("error", reject);
      response.once("end", () => {
        try { assert.equal(response.statusCode, 200, body); resolve(JSON.parse(body) as Output); }
        catch (error) { reject(error); }
      });
    }).once("error", reject);
  });
}

test("C-09: the permissions page lists what an uninstalled plugin left, and only the person takes it all back at once", { timeout: 30_000 }, async t => {
  const f = await openTestHome(t), uuid = randomUUID(), ledger = homeConsentLedger(f.home);
  ledger.record({ plugin_id: uuid, manifest_digest: "left-behind", granted_by: "user", grants: [{ kind: "default_group", subject: "notes" }],
    at: new Date().toISOString() });
  const service = f.host.permissions!.service, me: Parameters<typeof service.revoke>[0] = { principal: { kind: "human", entry: "workbench" }, project_id: null };
  await service.recordGrant(me, { scope: { kind: "home" }, subjectKey: `plugin:${uuid}`, capability: "local:network", origin: "explicit_grant", source: "install_consent" });
  const told: string[] = [];
  t.after(service.onRevoked((event: PermissionRevokedEvent) => { told.push(event.subjectKey); }));
  const listed = await settingsRead<AuthorizationList>(f, { owner: "uninstalled-plugin" });
  // Plugins shipped with the app or installed somewhere are not listed: only the UUID that is gone.
  assert.deepEqual(listed.entries.map(row => [row.id, row.answer, row.answers, row.scope.length, row.removable]), [[uuid, "allow", [], 2, true]]);
  const [entry] = listed.entries;
  for (const audience of ["agent", "mcp"] as const) {
    await assert.rejects(f.host.homeActionClient().invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, audience, principal: simulatedPrincipal(audience, LOCAL_PERSON_ACTOR_ID),
      project_id: null, permissions: [] }, agentAuthorizationActions.change, { owner: "uninstalled-plugin", id: uuid, expected: entry!.expected, answer: null }), { code: "actions.forbidden" });
  }
  await assert.rejects(f.web.post("/api/settings/authorizations", { owner: "uninstalled-plugin", id: uuid, expected: "older", answer: null }), { code: "actions.conflict" });
  assert.equal((await service.listGrants(PERSON_READER, { subjectKey: `plugin:${uuid}`, effect: "allow" })).items.length, 2, "a refused revocation changes nothing (both local:network and plugin:consent live in permission_grants)");
  for (const answer of ["allow", "ask", "deny"] as const) await assert.rejects(f.web.post("/api/settings/authorizations", { owner: "uninstalled-plugin", id: uuid, expected: entry!.expected, answer }), { code: "actions.input_invalid" });
  const changed = await f.web.post<Changed>("/api/settings/authorizations", { owner: "uninstalled-plugin", id: uuid, expected: entry!.expected, answer: null });
  assert.deepEqual(changed, { entry: null });
  assert.deepEqual(told, [`plugin:${uuid}`, `plugin:${uuid}`], "the permission service tells every listener at once for every revoked capability");
  assert.equal((await service.listGrants(PERSON_READER, { subjectKey: `plugin:${uuid}`, effect: "allow" })).items.length, 0);
  assert.ok(ledger.consents(uuid).every(row => row.revoked_at !== null));
  assert.deepEqual((await settingsRead<AuthorizationList>(f, { owner: "uninstalled-plugin" })).entries, []);

  // Dec 95 / S2A-P1-04: an uninstalled preinstalled plugin UUID must also appear so its retained grant can be revoked.
  const preinstalledUuid = builtinPluginUuid("todo");
  const homeStore = openHomePluginStore(f.home);
  try {
    const records = pluginInstallRecords(homeStore.db);
    const active = records.list(preinstalledUuid).filter(row => row.state !== "uninstalled");
    assert.ok(active.length > 0, "openTestHome reconciles preinstalled todo into home.db");
    for (const row of active) {
      records.save({ ...row, state: "uninstalled", retain_private_data: true, uninstalled_at: new Date().toISOString() });
    }
  } finally { homeStore.db.close(); }
  await service.recordGrant(me, { scope: { kind: "home" }, subjectKey: `plugin:${preinstalledUuid}`, capability: "local:network", origin: "explicit_grant", source: "install_consent" });
  const withPreinstalled = await settingsRead<AuthorizationList>(f, { owner: "uninstalled-plugin" });
  const preinstalledEntry = withPreinstalled.entries.find(row => row.id === preinstalledUuid);
  assert.ok(preinstalledEntry, "uninstalled preinstalled plugin must be listed on uninstalled-plugin authorization page");
  const revokedPreinstalled = await f.web.post<Changed>("/api/settings/authorizations", { owner: "uninstalled-plugin", id: preinstalledUuid, expected: preinstalledEntry.expected, answer: null });
  assert.deepEqual(revokedPreinstalled, { entry: null });
});
test("H1: an old Assistant settings page cannot overwrite the person's newer confirmation choice", { timeout: 30_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("Authorization settings", [builtinPluginUuid("todo")]);
  const path = `/projects/${project.project_id}/api/assistant/capabilities`;
  const read = async () => {
    const { capabilities } = await f.web.get<{ capabilities: Array<{ capability_id: string; provider_id: string; 
      expected: string; reversible: boolean; confirm_always: boolean; enabled: boolean }> }>(path);
    const row = capabilities.find(entry => entry.capability_id === "todo.items.create" && entry.reversible);
    assert.ok(row);
    return row;
  };
  const { capability_id, provider_id, expected } = await read();
  const action = { capability_id, provider_id };
  const revoked: PermissionRevokedEvent[] = [];
  t.after(f.host.permissions!.service.onRevoked(event => revoked.push(event)));
  await assert.rejects(f.web.post(path, { ...action, confirm_always: true }), { status: 400, code: "assistant.invalid" });
  const saved = await f.web.post<{ expected: string }>(path, { ...action, expected, confirm_always: true });
  assert.notEqual(saved.expected, expected);
  assert.equal(revoked.length, 1, "P3b C-09: enabling confirm_always fires UnifiedPermissionService.onRevoked");
  assert.equal(revoked[0]?.subjectKey, "agents", "asked each time, whichever AI does it (S-agent-undo)");
  await assert.rejects(f.web.post(path, { ...action, expected, enabled: false, confirm_always: false }), { status: 409, code: "assistant.conflict" });
  const current = await read();
  assert.deepEqual([current.expected, current.enabled, current.confirm_always], [saved.expected, true, true]);
  const changed = await f.web.post<{ expected: string }>(path, { ...action, expected: current.expected, enabled: false });
  assert.equal(revoked.length, 2, "P3b C-09: disabling an Assistant action fires UnifiedPermissionService.onRevoked");
  const after = await read();
  assert.deepEqual([after.expected, after.enabled, after.confirm_always], [changed.expected, false, true]);
  const stored = async (subjectKey: string) => (await f.host.permissions!.service.listGrants(PERSON_READER, { scopeKey: "home", subjectKey, capabilityPrefix: permissionCapability.action("") })).items.map(row => [row.capability, row.effect]);
  const name = permissionCapability.actionOf(provider_id, capability_id);
  assert.deepEqual([await stored("assistant"), await stored("agents")], [[[name, "deny"]], [[name, "ask"]]], "each is one answer of the permission service, and is kept nowhere else");
  const restored = await f.web.post<{ expected: string }>(path, { ...action, expected: after.expected, enabled: true });
  assert.equal(revoked.length, 2, "P3b C-09: re-enabling (widening) does not fire onRevoked");
  assert.notEqual(restored.expected, current.expected, "the same switches do not revive an older edit");
  await assert.rejects(f.web.post(path, { ...action, expected: current.expected, confirm_always: false }), { status: 409, code: "assistant.conflict" });
});

test("H1: only the person reads the unified settings, and the MCP client owner lists and takes back the permission service's client grants per space", { timeout: 50_000 }, async t => {
  const openedProjects: string[] = [];
  const f = await openTestHome(t, { host: { onRuntimeOpen: ref => { openedProjects.push(ref.project_id); } } });
  const project = await f.createProject("Unified authorizations", [builtinPluginUuid("todo")]);
  const endpoint = "/api/settings/authorizations";
  const get = async <Output>(query: Record<string, string> = {}) => {
    return new Promise<Output>((resolve, reject) => {
      httpGet(f.origin + endpoint + "?" + new URLSearchParams(query), { headers: { "x-molis-work-control-token": f.controlToken } }, response => {
        response.setEncoding("utf8");
        let body = "";
        response.on("data", chunk => { body += chunk; });
        response.once("error", reject);
        response.once("end", () => {
          try { assert.equal(response.statusCode, 200, body); resolve(JSON.parse(body) as Output); }
          catch (error) { reject(error); }
        });
      }).once("error", reject);
    });
  };
  await assert.rejects(f.web.get(endpoint), { code: "actions.forbidden" });
  for (const audience of ["user", "agent", "mcp", "plugin"] as const) {
    await assert.rejects(f.host.homeActionClient().invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, audience, principal: simulatedPrincipal(audience, LOCAL_PERSON_ACTOR_ID), project_id: null, permissions: [] },
      agentAuthorizationActions.list, {}), { code: audience === "plugin" ? "host.plugin_caller_invalid" : "actions.forbidden" });
  }
  const capability = `/projects/${project.project_id}/api/assistant/capabilities`;
  const { capabilities } = await f.web.get<{ capabilities: Array<{ capability_id: string; provider_id: string; expected: string }> }>(capability);
  const todo = capabilities.find(item => item.capability_id === "todo.items.create")!;
  const action = { capability_id: todo.capability_id, provider_id: todo.provider_id };
  const grantKey = permissionCapability.actionOf(todo.provider_id, todo.capability_id);
  await f.web.post(capability, { ...action, expected: todo.expected, confirm_always: true });
  const grantPath = "/api/settings/mcp/actions";
  // The person turns the client on in a space and allows the action there (batch 113 P3a): two grants of the permission service, kept in that space.
  const allow = async (projectId: string) => {
    await f.web.post(grantPath, { client_id: "runtime:test", project_id: projectId, client_switch: true });
    await f.web.post(grantPath, { ...action, client_id: "runtime:test", project_id: projectId, enabled: true });
  };
  await allow(project.project_id);
  // Todo is a partition plugin since batch 108: the MCP grant names the project its action runs in, and is listed there.
  // B112-11: the same action has two independent grants. Looking up their names never opens the other project.
  const other = await f.createProject("Sleeping authorization owner", [builtinPluginUuid("todo")]);
  await allow(other.project_id);
  await f.host.closeProject(other.reference);
  await f.host.closeProject(project.reference);
  openedProjects.length = 0;
  // The client's switch for a space stands or is taken back; an action it was given can have another answer.
  const isSwitch = (row: AuthorizationEntry) => row.answers.length === 0;
  const filtered = await get<AuthorizationList>({ owner: "mcp-client", project: project.project_id });
  assert.deepEqual(filtered.entries.map(row => [row.project_id, row.title, row.answer, row.answers.length]).sort(), [
    [project.project_id, "新建待办", "allow", 3], [project.project_id, filtered.entries.find(isSwitch)?.title, "allow", 0]].sort());
  assert.ok(!openedProjects.includes(other.project_id));
  await f.host.closeProject(project.reference);
  openedProjects.length = 0;
  const across = await get<AuthorizationList>({ owner: "mcp-client" });
  assert.deepEqual(across.entries.filter(row => !isSwitch(row)).map(row => [row.project_id, row.title]).sort(),
    [[project.project_id, "新建待办"], [other.project_id, "新建待办"]].sort());
  assert.equal(openedProjects.length, 0);
  const listed = await get<AuthorizationList>({ project: project.project_id });
  const openProjects: LocalHostStatus["projects"] = f.host.projects();
  assert.ok(openProjects.every(row => row.project_id !== other.project_id), "listing one project leaves the other project closed");
  assert.deepEqual(listed.entries.filter(item => item.owner === "action").map(row => [row.project_id, row.title, row.actor, row.answer, row.answers]),
    [[null, "新建待办", "所有 AI", "ask", ["ask", "deny"]]], "the person's choice for every AI is listed beside the client grants");
  assert.deepEqual(listed.defaults.map(row => [row.kind, row.answer, row.answers.includes("allow")]), [["local_write", null, true], ["external_send", null, false], ["destructive", null, false]]);
  const entry = listed.entries.find(item => item.owner === "mcp-client" && !isSwitch(item))!;
  assert.ok(entry);
  assert.equal(entry.title, "新建待办", "the granted action carries its project plugin’s title");
  const post = (change: AuthorizationChange) => f.web.post<Changed>(endpoint + "?project=" + project.project_id, change);
  const refused = await post({ owner: entry.owner, id: entry.id, expected: entry.expected, answer: "deny" });
  assert.deepEqual([refused.entry?.answer, refused.entry?.title, refused.entry?.project_id], ["deny", "新建待办", project.project_id]);
  // The answer it was made from is gone: neither its id nor its version says anything any more.
  await assert.rejects(post({ owner: entry.owner, id: entry.id, expected: entry.expected, answer: "ask" }), (error: { code?: string }) => ["actions.missing", "actions.conflict"].includes(error.code!));
  const left = (await clientGrants(f.host, "runtime:test")).filter(row => row.capability === grantKey);
  assert.deepEqual(left.map(row => [row.scope.kind === "partition" ? row.scope.partitionId : null, row.effect]).sort(),
    [[project.project_id, "deny"], [other.project_id, "allow"]].sort());
  // Taken away, nothing stands for it any more: what goes is what goes for any client in that space.
  assert.deepEqual(await post({ owner: entry.owner, id: refused.entry!.id, expected: refused.entry!.expected, answer: null }), { entry: null });
  assert.deepEqual((await clientGrants(f.host, "runtime:test")).filter(row => row.capability === grantKey).map(row => row.effect), ["allow"]);
  const untouched = (await get<AuthorizationList>({ owner: "mcp-client" })).entries.find(row => row.project_id === other.project_id && !isSwitch(row));
  assert.deepEqual([untouched?.id, untouched?.answer, openedProjects.includes(other.project_id)], [left.find(row => row.effect === "allow")!.grantId, "allow", false]);
});

test("S-authorization-settings decision 143: the list gives a row another answer, sets what goes for a whole kind, and never lets sending or deleting through as a kind", { timeout: 30_000 }, async t => {
  const f = await openTestHome(t), service = f.host.permissions!.service, path = "/api/settings/authorizations";
  const change = (body: AuthorizationChange) => f.web.post<Changed>(path, body);
  const revoked: PermissionRevokedEvent[] = [];
  t.after(service.onRevoked(event => revoked.push(event)));
  const tool = "mcp-tool:server-1:send_note#1", mine = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: null };
  await service.recordGrant(mine, { scope: { kind: "home" }, subjectKey: "assistant", capability: tool, origin: "explicit_grant", source: "approval_card", coverage: { server: "Notes", tool: "send_note" } });
  const rowOf = async () => (await settingsRead<AuthorizationList>(f, { owner: "mcp-tool" })).entries;
  const [given] = await rowOf();
  assert.deepEqual([given?.title, given?.scope, given?.answer, given?.answers], ["send_note", ["Notes"], "allow", ["allow", "ask", "deny"]]);
  const { entry: asked } = await change({ owner: "mcp-tool", id: given!.id, expected: given!.expected, answer: "ask" });
  assert.deepEqual([asked?.title, asked?.scope, asked?.answer], ["send_note", ["Notes"], "ask"], "the row still says what it is about");
  assert.equal(revoked.filter(event => event.capability === tool).length, 1, "an allow that ends is told at once (C-09)");
  assert.deepEqual(await change({ owner: "mcp-tool", id: asked!.id, expected: asked!.expected, answer: null }), { entry: null });
  assert.deepEqual(await rowOf(), []);

  // A push and a pull request are named by what they do and the one repository they are for, whatever the answer (S-push-standing).
  for (const object of ["github.com/team/work", JSON.stringify(["account-1", "github.com/team/work"]), "account-1"])
    await service.setAnswer(mine, { scope: { kind: "home" }, subjectKey: "assistant", capability: permissionCapability.actionOf("vcs", "vcs.send", object), answer: "ask" });
  const sends = (await settingsRead<AuthorizationList>(f, { owner: "action" })).entries.filter(row => row.scope.includes("vcs")).map(row => [row.title, row.reason]);
  assert.deepEqual(sends.sort(), [["vcs.send", "只用于 github.com/team/work"], ["vcs.send", "只用于当时选定的账号"], ["推送", "只用于 github.com/team/work"]]);

  // P1-2: an installed non-push plugin (e.g. todo) cannot spoof "推送" even with a repo-like or slash object; a vetted folder-push action (git.prepare-remote-operation) still renders "推送".
  const todoId = builtinPluginUuid("todo"), gitId = builtinPluginUuid("git");
  for (const object of ["github.com/team/work", "org/bot"])
    await service.setAnswer(mine, { scope: { kind: "home" }, subjectKey: "assistant", capability: permissionCapability.actionOf(todoId, "todo.items.create", object), answer: "ask" });
  await service.setAnswer(mine, { scope: { kind: "home" }, subjectKey: "assistant", capability: permissionCapability.actionOf(gitId, "git.prepare-remote-operation", "github.com/team/work"), answer: "ask" });
  const checked = (await settingsRead<AuthorizationList>(f, { owner: "action" })).entries;
  const todoEntries = checked.filter(row => row.title === "新建待办");
  assert.equal(todoEntries.length, 2, "installed non-push actions keep their own title and never spoof Push");
  assert.equal(checked.some(row => row.title === "推送" && row.reason === "只用于 org/bot"), false, "slash account IDs never spoof Push");
  assert.ok(checked.some(row => row.title === "推送" && row.reason === "只用于 github.com/team/work" && row.scope.includes("Git")), "vetted git push action renders Push");

  const defaults = async () => (await settingsRead<AuthorizationList>(f)).defaults.map(row => [row.kind, row.answer]);
  for (const kind of ["external_send", "destructive"] as const) await assert.rejects(change({ default: kind, answer: "allow" }), { code: "actions.input_invalid" }, kind);
  await change({ default: "local_write", answer: "ask" });
  await change({ default: "destructive", answer: "deny" });
  assert.deepEqual(await defaults(), [["local_write", "ask"], ["external_send", null], ["destructive", "deny"]]);
  for (const kind of ["local_write", "destructive"] as const) await change({ default: kind, answer: null });
  assert.deepEqual(await defaults(), [["local_write", null], ["external_send", null], ["destructive", null]]);
});

test("Decision 70 C-07/C-09: browser sites, desktop apps, and lasting commands live in UPS and fire onRevoked when taken back", { timeout: 30_000 }, async t => {
  const f = await openTestHome(t);
  const service = f.host.permissions!.service;
  const revoked: PermissionRevokedEvent[] = [];
  t.after(service.onRevoked(event => revoked.push(event)));

  const sites = new BrowserSiteDecisions(f.home);
  sites.set("https://docs.example", "allow");
  const computer = new ComputerSettings(f.home);
  computer.setEnabled(true);
  await service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id: null }, {
    scope: { kind: "home" }, subjectKey: "desktop_app:com.apple.TextEdit", capability: "operate:surface",
    origin: "explicit_grant", source: "approval_card", subjectLabel: { literal: "TextEdit" }, coverage: { label: "TextEdit" },
  });
  assert.deepEqual(computer.allowedAppIds(), ["com.apple.TextEdit"]);

  // Settings lists browser and desktop-app grants directly from UPS permission_grants.
  const listed = await settingsRead<AuthorizationList>(f);
  const siteEntry = listed.entries.find(row => row.owner === "browser" && row.title === "https://docs.example");
  const appEntry = listed.entries.find(row => row.owner === "desktop-app" && row.scope[0] === "com.apple.TextEdit");
  assert.ok(siteEntry && siteEntry.answer === "allow");
  assert.ok(appEntry && appEntry.answer === "allow");

  // Revoking browser site in Settings removes it from BrowserSiteDecisions and fires C-09 onRevoked.
  await f.web.post<Changed>("/api/settings/authorizations", { owner: "browser", id: siteEntry.id, expected: siteEntry.expected, answer: null });
  assert.equal(sites.list().some(row => row.scope === "https://docs.example"), false);
  assert.ok(revoked.some(event => event.subjectKey === "browser:https://docs.example"));

  // C-07/C-09: forbidding a permanently allowed desktop app atomically removes the allow and fires onRevoked.
  computer.forbid({ bundle_id: "com.apple.TextEdit", name: "TextEdit" });
  assert.deepEqual(computer.allowedAppIds(), []);
  assert.deepEqual(computer.forbiddenIds(), ["com.apple.TextEdit"]);
  assert.ok(revoked.some(event => event.subjectKey === "desktop_app:com.apple.TextEdit"));
});

test("P0-02 C-07/C-09: storing a new explicit deny without a prior permanent allow fires onRevoked, advances revocationEpoch, and triggers ComputerDesk panicStop", { timeout: 30_000 }, async t => {
  const f = await openTestHome(t);
  const service = f.host.permissions!.service;
  const person = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: null };
  const revoked: PermissionRevokedEvent[] = [];
  t.after(service.onRevoked(event => revoked.push(event)));

  // 1. desktop_app:* forbidden with NO prior permanent allow (e.g. assistant was operating via a one-time grant) triggers panicStop().
  const computer = new ComputerSettings(f.home);
  computer.setEnabled(true);
  const records = new ComputerRecords(f.home);
  const status = { version: "1", pid: 999, bundle_id: "com.molis.helper", last_synthetic: 0, watching: true, permissions: { accessibility: true, screen_recording: true, input_monitoring: true }, presence: { locked: false, screensaver: false, displays_asleep: false, on_console: true, idle_seconds: 0 } };
  const deskState = desktopState({
    bundle_id: "com.example.Notes", name: "Notes", pid: 7, active: true, hidden: false, front_pid: 7,
    window: { title: "Draft", frame: [0, 0, 120, 80], window_id: 1, document: "" },
  });
  const desk = new ComputerDesk({
    helper: {
      on: () => () => {},
      ensure: async () => status,
      status: () => status,
      unsupported: () => null,
      problem: () => null,
      ready: true,
      generation: 1,
      async call<T>(op: string): Promise<T> {
        if (op === "monitor") return { watching: true } as T;
        if (op === "app.open" || op === "app.state") return deskState as T;
        if (op === "apps.installed" || op === "apps.running") return { apps: [{ bundle_id: deskState.bundle_id, name: deskState.name }] } as T;
        if (op === "observe.screenshot") return { png: Buffer.from("png").toString("base64"), included_pids: [7], password_fields: 0, masked: 0 } as T;
        if (op === "observe.tree") return { window: { title: "Draft", frame: [0, 0, 120, 80] }, nodes: [], truncated: false, menus: [] } as T;
        return { done: true } as T;
      },
    },
    settings: computer,
    records,
    onRevoked: listener => service.onRevoked(listener),
  });
  t.after(() => desk.close());
  await performSurface(desk.driver(), { what: "app", app: deskState.bundle_id }, surfaceContext("p0-02-session"));
  assert.equal(desk.state().control.mode, "assistant");

  const epochBeforeApp = service.revocationEpoch();
  computer.forbid({ bundle_id: deskState.bundle_id, name: "Notes" });
  assert.equal(desk.state().control.mode, "taken-over", "P0-02: new desktop_app deny without prior allow must fire onRevoked and trigger panicStop()");
  assert.ok(service.revocationEpoch() > epochBeforeApp, "P0-02: revocationEpoch advances on new desktop_app deny");
  assert.equal(service.revokedSince(epochBeforeApp, "home", `desktop_app:${deskState.bundle_id}`, permissionCapability.operateSurface), true);
  assert.equal(revoked.filter(e => e.subjectKey === `desktop_app:${deskState.bundle_id}`).length, 1);

  // Re-forbidding the already-forbidden app emits zero duplicate revocations.
  computer.forbid({ bundle_id: deskState.bundle_id, name: "Notes" });
  assert.equal(revoked.filter(e => e.subjectKey === `desktop_app:${deskState.bundle_id}`).length, 1);

  // 2. browser:* blocked with NO prior permanent allow fires onRevoked and advances revocationEpoch.
  const sites = new BrowserSiteDecisions(f.home);
  const epochBeforeSite = service.revocationEpoch();
  sites.set("https://blocked-fresh.example", "block");
  assert.ok(service.revocationEpoch() > epochBeforeSite);
  assert.equal(service.revokedSince(epochBeforeSite, "home", "browser:https://blocked-fresh.example", permissionCapability.operateSurface), true);
  assert.equal(revoked.filter(e => e.subjectKey === "browser:https://blocked-fresh.example").length, 1);

  // 3. dir:write:* set to read-only with NO prior permanent allow fires onRevoked and advances revocationEpoch.
  const epochBeforeDir = service.revocationEpoch();
  await service.setDirectoryAccess(person, "proj-p0-02", "dir-1", "read-only");
  assert.ok(service.revocationEpoch() > epochBeforeDir);
  assert.equal(service.revokedSince(epochBeforeDir, "partition:proj-p0-02", "space:proj-p0-02", permissionCapability.dirWrite("dir-1")), true);
  assert.equal(revoked.filter(e => e.capability === permissionCapability.dirWrite("dir-1")).length, 1);

  // 4. action:* explicit deny via recordGrant with NO prior allow fires onRevoked once, and patchToggle(enabled: false) fires once without duplicates.
  const epochBeforeAction = service.revocationEpoch();
  await service.recordGrant(person, {
    scope: { kind: "partition", partitionId: "proj-p0-02" },
    subjectKey: "assistant",
    capability: permissionCapability.action("demo.write"),
    origin: "explicit_grant",
    effect: "deny",
    source: "ui_toggle",
  });
  assert.ok(service.revocationEpoch() > epochBeforeAction);
  assert.equal(service.revokedSince(epochBeforeAction, "partition:proj-p0-02", "assistant", permissionCapability.action("demo.write")), true);
  assert.equal(revoked.filter(e => e.capability === permissionCapability.action("demo.write")).length, 1);

  const epochBeforeToggle = service.revocationEpoch();
  await service.patchToggle(person, {
    scope: { kind: "partition", partitionId: "proj-p0-02" },
    subjectKey: "assistant",
    capability: permissionCapability.action("demo.toggled"),
    enabled: false,
  });
  assert.ok(service.revocationEpoch() > epochBeforeToggle);
  assert.equal(revoked.filter(e => e.capability === permissionCapability.action("demo.toggled")).length, 1, "patchToggle off emits exactly one onRevoked (no duplicate)");
});

// 105-1 (the person's decision of 2026-12-15 ②): 空间配置 › 权限与放行 › 命令执行 reads and switches the space's tier, the permission service's
// `trust:workspace-auto`, through the person's own door; the sandbox it shows is the Host's own report.
test("105-1: only the person switches a space's command tier; the read shows the Host's sandbox report and the permission service answers commands by it", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("Command tier");
  const service = f.host.permissions!.service, path = "/api/settings/authorizations/command-tier";
  const read = (space: string) => settingsRead<CommandTierState>(f, { project: space }, path);
  const change = (space: string, tier: string) => f.web.post<CommandTierState>(path + "?project=" + encodeURIComponent(space), { tier });
  const agents = ensureSystemAgentService(f.host, f.home);
  await agents.ready;
  // The runtime's own capability report, read another way than the page's read: present only when it is not listed as missing.
  const diagnostics = agents.agentHost.adapter("prologue").diagnostics?.();
  assert.ok(diagnostics);
  const reported = !diagnostics.host.not_present.some(row => row.capability === "sandbox");
  const command = (space: string) => ({ scope: { kind: "partition" as const, partitionId: space }, subject: { kind: "assistant" as const },
    caller: { principal: { kind: "assistant" as const }, project_id: space }, capability: permissionCapability.exec("pnpm"), effect: "exec" as const });
  const revoked: PermissionRevokedEvent[] = [];
  t.after(service.onRevoked(event => { if (event.capability === permissionCapability.workspaceAuto) revoked.push(event); }));

  for (const space of [project.project_id, PERSONAL_SPACE_PROJECT_ID]) {
    const shown = { partition_id: space, exists: true, set_at: null, sandbox: reported, unsandboxed: { allowed: false, set_at: null, offered: !reported && process.platform !== "win32" } };
    // Efficient until the person chooses (user 2026-12-21), with nothing stored for it.
    assert.deepEqual(await read(space), { ...shown, tier: "workspace-auto" });
    const byDefault = service.check(command(space));
    assert.ok(byDefault.verdict === "allow" && byDefault.via === "tier_default" && byDefault.grantId === undefined, JSON.stringify(byDefault));
    await change(space, "cautious");
    revoked.length = 0;
    assert.deepEqual(await read(space), { ...shown, tier: "cautious" });
    assert.equal(service.check(command(space)).verdict, "prompt", "a cautious space asks before a command");

    // No one but the person: not an Agent, an outside client, a plugin or a call that did not come through the page's door, and not
    // the permission service for any of them (C-05). Nothing changes.
    for (const audience of ["user", "agent", "mcp", "plugin"] as const) {
      await assert.rejects(f.host.homeActionClient().invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, audience, principal: simulatedPrincipal(audience, "runtime:test"),
        project_id: null, permissions: [] }, commandTierActions.set.definition, { tier: "workspace-auto" }),
        { code: audience === "plugin" ? "host.plugin_caller_invalid" : "actions.forbidden" }, audience);
    }
    for (const principal of [{ kind: "plugin", plugin_uuid: randomUUID() }, { kind: "assistant" }, { kind: "mcp_client", client_id: "runtime:test" }] as const) {
      await assert.rejects(service.setProjectTrustTier({ principal, project_id: space }, space, "workspace-auto"),
        { code: "actions.forbidden", details: { floor: "C-05" } }, principal.kind);
    }
    await assert.rejects(f.web.get(path + "?project=" + encodeURIComponent(space)), { code: "actions.forbidden" }, "a read without the page's own credential");
    await assert.rejects(change(space, "always"), { code: "actions.input_invalid" }, "only the two tiers");
    assert.equal((await read(space)).tier, "cautious");
    assert.equal(service.check(command(space)).verdict, "prompt");

    const on = await change(space, "workspace-auto");
    assert.deepEqual([on.tier, typeof on.set_at, on.sandbox], ["workspace-auto", "string", reported]);
    assert.deepEqual(await read(space), on, "the read is the same stored allow");
    const tiered = service.check(command(space));
    assert.ok(tiered.verdict === "allow" && tiered.via === "tier_default", JSON.stringify(tiered));
    const [grant] = service.listGrantsSync({ scopeKey: `partition:${space}`, subjectKey: `space:${space}`, capabilityPrefix: permissionCapability.workspaceAuto });
    assert.equal(tiered.grantId, grant?.grantId, "the answer names the tier's own grant, the one the page switched");

    const off = await change(space, "cautious");
    assert.deepEqual([off.tier, off.set_at], ["cautious", null]);
    assert.equal(service.check(command(space)).verdict, "prompt", "back to cautious, the tier answers no command");
    assert.deepEqual(revoked.map(event => [event.scopeKey, event.grantId]), [[`partition:${space}`, grant!.grantId]], "switching back is a revocation (C-09)");
    revoked.length = 0;
  }

  // A space that is gone reads as gone and cannot be switched.
  const gone = randomUUID();
  assert.deepEqual(await read(gone), { partition_id: gone, exists: false, tier: "cautious", set_at: null, sandbox: reported, unsandboxed: { allowed: false, set_at: null, offered: !reported && process.platform !== "win32" } });
  await assert.rejects(change(gone, "workspace-auto"), { code: "actions.missing" });
  assert.equal(service.listGrantsSync({ scopeKey: `partition:${gone}`, capabilityPrefix: permissionCapability.workspaceAuto }).length, 0);

  // The page shows whatever the runtime reports now, not a guess of its own: a runtime that reports the other answer is read so.
  const runtime = agents.agentHost.adapter("prologue");
  assert.equal(runtime.commandSandbox?.(), reported);
  const sandboxDescriptor = Object.getOwnPropertyDescriptor(runtime, "commandSandbox");
  Object.defineProperty(runtime, "commandSandbox", { value: () => !reported, configurable: true });
  t.after(() => {
    if (sandboxDescriptor) Object.defineProperty(runtime, "commandSandbox", sandboxDescriptor);
    else Reflect.deleteProperty(runtime, "commandSandbox");
  });
  assert.equal((await read(project.project_id)).sandbox, !reported);
});

// 65-0 (D-28, C-05, C-09): the consent to run commands while this computer has no working sandbox is the person's alone. Giving it
// reaches the running Runtime; withdrawing it, in 「命令执行」 or from the permissions list under 「这台电脑」, is a revocation that
// reaches the Runtime before the withdrawal answers.
test("65-0: only the person gives or withdraws consent to run commands without a sandbox, and the Runtime follows each decision", { timeout: 60_000, skip: process.platform === "win32" && "not offered on Windows" }, async t => {
  const f = await openTestHome(t), project = await f.createProject("No sandbox");
  const service = f.host.permissions!.service, path = "/api/settings/authorizations/command-tier?project=" + encodeURIComponent(project.project_id);
  const read = () => settingsRead<CommandTierState>(f, { project: project.project_id }, "/api/settings/authorizations/command-tier");
  const agents = ensureSystemAgentService(f.host, f.home);
  await agents.ready;
  const runtime = agents.agentHost.adapter("prologue");
  // What the Runtime was told, in order. A withdrawal's hand-over is held until the test lets it go, to see the withdrawal wait for it.
  const told: boolean[] = [];
  let hold: Promise<void> | undefined;
  const real = runtime.setCommandSandboxConsent!.bind(runtime);
  Object.defineProperty(runtime, "setCommandSandboxConsent", { value: async (approved: boolean) => { told.push(approved); if (!approved) await hold; await real(approved); }, configurable: true });
  t.after(() => Reflect.deleteProperty(runtime, "setCommandSandboxConsent"));
  const revoked: PermissionRevokedEvent[] = [];
  t.after(service.onRevoked(event => { if (event.capability === permissionCapability.commandsWithoutSandbox) revoked.push(event); }));
  const stored = () => service.listGrantsSync({ scopeKey: "home", subjectKey: "human", capabilityPrefix: permissionCapability.commandsWithoutSandbox });
  /** Starts a withdrawal with the Runtime's hand-over held, checks it has not answered, then lets the hand-over go. */
  const heldWithdrawal = async <T>(withdraw: () => Promise<T>): Promise<T> => {
    let letGo!: () => void;
    hold = new Promise<void>(resolve => { letGo = resolve; });
    let answered = false;
    const before = told.filter(value => !value).length;
    const pending = withdraw().finally(() => { answered = true; });
    for (let tries = 0; tries < 50 && told.filter(value => !value).length === before; tries += 1) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(told.filter(value => !value).length > before, "the Runtime was told");
    // Long enough for the answer to come back if nothing held it (a local round trip takes a few milliseconds).
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.equal(answered, false, "the withdrawal waits for the Runtime");
    letGo();
    const result = await pending;
    hold = undefined;
    return result;
  };

  // Where the Runtime reports a working sandbox the consent is not offered and cannot be given.
  const sandboxDescriptor = Object.getOwnPropertyDescriptor(runtime, "commandSandbox");
  Object.defineProperty(runtime, "commandSandbox", { value: () => true, configurable: true });
  assert.equal((await read()).unsandboxed.offered, false);
  await assert.rejects(f.web.post(path, { unsandboxed: true }), { code: "actions.unavailable" });
  assert.deepEqual([stored().length, told], [0, []]);
  // From here on this computer has no working sandbox.
  Object.defineProperty(runtime, "commandSandbox", { value: () => false, configurable: true });
  t.after(() => { if (sandboxDescriptor) Object.defineProperty(runtime, "commandSandbox", sandboxDescriptor); else Reflect.deleteProperty(runtime, "commandSandbox"); });

  assert.deepEqual((await read()).unsandboxed, { allowed: false, set_at: null, offered: process.platform !== "win32" });
  // No one but the person: not an Agent, an outside client or a plugin, and not the permission service for any of them (C-05).
  for (const audience of ["user", "agent", "mcp", "plugin"] as const) {
    await assert.rejects(f.host.homeActionClient().invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, audience, principal: simulatedPrincipal(audience, "runtime:test"),
      project_id: null, permissions: [] }, commandTierActions.unsandboxed.definition, { allowed: true }),
      { code: audience === "plugin" ? "host.plugin_caller_invalid" : "actions.forbidden" }, audience);
  }
  for (const principal of [{ kind: "plugin", plugin_uuid: randomUUID() }, { kind: "assistant" }, { kind: "mcp_client", client_id: "runtime:test" }] as const) {
    await assert.rejects(service.patchToggle({ principal, project_id: null }, { scope: { kind: "home" }, subjectKey: "human", capability: permissionCapability.commandsWithoutSandbox, enabled: true }),
      { code: "actions.forbidden", details: { floor: "C-05" } }, principal.kind);
  }
  await assert.rejects(f.web.post(path, { unsandboxed: "yes" }), { code: "actions.input_invalid" }, "only a yes or a no");
  assert.deepEqual([stored().length, told], [0, []], "nothing was stored or told");

  const on = await f.web.post<CommandTierState>(path, { unsandboxed: true });
  assert.equal(on.unsandboxed.allowed, true);
  assert.equal(typeof on.unsandboxed.set_at, "string");
  assert.deepEqual(told, [true], "giving it reaches the running Runtime");
  assert.deepEqual(stored().map(row => row.effect), ["allow"]);

  // Withdrawn from the permissions list, under 「这台电脑」: a revocation, and the Runtime is told before the list answers.
  const entry = (await settingsRead<AuthorizationList>(f)).entries.find(row => row.owner === "unsandboxed-commands");
  assert.ok(entry && entry.project_id === null && entry.answer === "allow", JSON.stringify(entry));
  await heldWithdrawal(() => f.web.post<Changed>("/api/settings/authorizations", { owner: "unsandboxed-commands", id: entry.id, expected: entry.expected, answer: null }));
  assert.deepEqual(told, [true, false]);
  assert.equal(revoked.length, 1);
  assert.deepEqual((await read()).unsandboxed, { allowed: false, set_at: null, offered: true });

  // Given again and withdrawn in 「命令执行」 itself: the same revocation path.
  await f.web.post<CommandTierState>(path, { unsandboxed: true });
  const off = await heldWithdrawal(() => f.web.post<CommandTierState>(path, { unsandboxed: false }));
  assert.deepEqual(off.unsandboxed, { allowed: false, set_at: null, offered: true });
  // The settings answer hands the stored decision over once more after the revocation: the same `false`.
  assert.deepEqual(told.slice(0, 4), [true, false, true, false]);
  assert.ok(told.slice(4).every(value => value === false), JSON.stringify(told));
  assert.equal(revoked.length, 2);
  assert.equal(stored().length, 0);
});

test("P1-2 P2-2: global action ask atomically clears partition/account allows; default external_send/destructive cannot be allowed; default local_write respects unset refuse and account scope", { timeout: 30_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("Permission invariants", [builtinPluginUuid("todo")]);
  const service = f.host.permissions!.service;
  const me = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: project.project_id };
  const pluginId = builtinPluginUuid("todo"), capId = "todo.items.create";
  const baseCap = permissionCapability.actionOf(pluginId, capId);
  const acctCap = permissionCapability.actionOf(pluginId, capId, "acct-1");
  const partitionScope = { kind: "partition" as const, partitionId: project.project_id };

  // 1. Refuse "allow" on default:external_send and default:destructive across both setAnswer and recordGrant.
  for (const kind of ["external_send", "destructive"] as const) {
    await assert.rejects(service.setAnswer(me, { scope: { kind: "home" }, subjectKey: ALL_AGENTS_SUBJECT_KEY, capability: permissionCapability.byDefault(kind), answer: "allow" }), { code: "actions.input_invalid" });
    await assert.rejects(service.recordGrant(me, { scope: { kind: "home" }, subjectKey: ALL_AGENTS_SUBJECT_KEY, capability: permissionCapability.byDefault(kind), origin: "explicit_grant", source: "ui_toggle" }), { code: "actions.input_invalid" });
  }

  // 2. Partition-level and account-suffixed allow grants for built-in AI subjects are atomically cleared when (home, agents, action:*, "ask") is set, while external mcp_client allows survive (P1-B).
  const mcpClientId = "runtime:external-client";
  const mcpSubjectKey = `mcp_client:${mcpClientId}`;
  await service.setAnswer(me, { scope: partitionScope, subjectKey: "assistant", capability: baseCap, answer: "allow" });
  await service.setAnswer(me, { scope: partitionScope, subjectKey: "assistant", capability: acctCap, answer: "allow" });
  await service.setAnswer(me, { scope: partitionScope, subjectKey: `plugin:${pluginId}`, capability: baseCap, answer: "allow" });
  await service.setAnswer(me, { scope: { kind: "home" }, subjectKey: ALL_AGENTS_SUBJECT_KEY, capability: acctCap, answer: "allow" });
  await service.setAnswer(me, { scope: { kind: "home" }, subjectKey: mcpSubjectKey, capability: baseCap, answer: "allow" });
  await service.patchToggle(me, { scope: partitionScope, subjectKey: mcpSubjectKey, capability: permissionCapability.clientUse, enabled: true });
  await service.setAnswer(me, { scope: partitionScope, subjectKey: mcpSubjectKey, capability: baseCap, answer: "allow" });
  const revoked: PermissionRevokedEvent[] = [];
  t.after(service.onRevoked(event => revoked.push(event)));

  await service.setAnswer(me, { scope: { kind: "home" }, subjectKey: ALL_AGENTS_SUBJECT_KEY, capability: baseCap, answer: "ask" });
  const remainingAllows = service.listGrantsSync({ capabilityPrefix: baseCap.slice(0, -1), effect: "allow" });
  assert.deepEqual(remainingAllows.map(row => row.subjectKey), [mcpSubjectKey, mcpSubjectKey], "built-in AI allows are cleared atomically while external mcp_client allows survive");
  assert.ok(revoked.length >= 4, `expected revocations for cleared AI allows + ask, got ${revoked.length}`);
  assert.equal(service.check({
    scope: partitionScope, subject: { kind: "assistant" }, caller: { principal: { kind: "assistant" }, project_id: project.project_id },
    capability: permissionCapability.action(capId), provider_id: pluginId, object: "acct-1", effect: "local_write", by_agent: { undoable: true },
  }).verdict, "prompt");
  const mcpActionRow: Omit<ActionView, "availability"> = {
    capability_id: capId, operation: "command", provider: { provider_id: pluginId, kind: "plugin", title: "Todo" },
    action: { title: "Create", description: "Create", kind: "operation", effect: "external_send", scope: "project", audiences: ["mcp"], permissions: [], subject_kinds: [], input_schema: { type: "object" } },
  };
  const mcpHomeActionRow: Omit<ActionView, "availability"> = { ...mcpActionRow, action: { ...mcpActionRow.action, scope: "home" } };
  assert.equal(clientCheck(service, { actor_id: mcpClientId, project_id: project.project_id, audience: "mcp", principal: { kind: "mcp_client", client_id: mcpClientId }, permissions: [] }, mcpActionRow).verdict, "allow", "partition external mcp_client allow must survive ALL_AGENTS ask");
  assert.equal(clientCheck(service, { actor_id: mcpClientId, project_id: null, audience: "mcp", principal: { kind: "mcp_client", client_id: mcpClientId }, permissions: [] }, mcpHomeActionRow).verdict, "allow", "home external mcp_client allow must survive ALL_AGENTS ask");

  // 3. default:local_write = "allow" never bypasses rule.unset.local_write === "refuse" or account-scoped requests (object !== undefined).
  await service.setAnswer(me, { scope: { kind: "home" }, subjectKey: ALL_AGENTS_SUBJECT_KEY, capability: permissionCapability.byDefault("local_write"), answer: "allow" });
  assert.equal(service.check({
    scope: partitionScope, subject: { kind: "assistant" }, caller: { principal: { kind: "assistant" }, project_id: project.project_id },
    capability: permissionCapability.action("notes.write"), provider_id: pluginId, object: "acct-9", effect: "local_write", by_agent: { undoable: false },
  }).verdict, "prompt", "account-scoped write must still ask even with default:local_write = allow");
  assert.equal(service.check({
    scope: partitionScope, subject: { kind: "assistant" }, caller: { principal: { kind: "assistant" }, project_id: project.project_id },
    capability: permissionCapability.service("commands:read"), effect: "local_write", by_agent: { undoable: false },
  }).verdict, "deny", "unset-refuse capability must stay refused even with default:local_write = allow");
  assert.equal(service.check({
    scope: partitionScope, subject: { kind: "assistant" }, caller: { principal: { kind: "assistant" }, project_id: project.project_id },
    capability: permissionCapability.action("notes.write"), provider_id: pluginId, effect: "local_write", by_agent: { undoable: false },
  }).verdict, "allow", "ordinary non-account local_write still uses default:local_write = allow");
});

test("P1-3: AssistantActionPolicies.forRound respects partition/assistant/default ask and invalidates hold() via UPS revocationEpoch", { timeout: 30_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("Policies round", [builtinPluginUuid("todo")]);
  const service = f.host.permissions!.service;
  const me = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: project.project_id };
  const policies = new AssistantActionPolicies(() => service);
  const pluginId = builtinPluginUuid("todo"), capId = "todo.items.create";
  const view = {
    capability_id: capId, operation: "command", provider: { provider_id: pluginId, kind: "plugin", title: "Todo" }, availability: { available: true },
    action: { title: "Create", description: "Create", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object" } },
  } as unknown as ActionView;
  const destructiveView = { ...view, capability_id: "ext.delete", action: { ...view.action, effect: "destructive" } } as unknown as ActionView;
  const round = policies.forRound(project.project_id);

  // Unset destructive tool must NOT report asksEachTime=true (preserves permanent remember on external MCP tools).
  assert.equal(round.asksEachTime(destructiveView), false);
  assert.equal(round.asksEachTime(view), false);

  // Partition-scoped assistant ask is respected by asksEachTime.
  await service.setAnswer(me, { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: "assistant", capability: permissionCapability.actionOf(pluginId, capId), answer: "ask" });
  assert.equal(round.asksEachTime(view), true);
  await service.setAnswer(me, { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: "assistant", capability: permissionCapability.actionOf(pluginId, capId), answer: null });
  assert.equal(round.asksEachTime(view), false);

  // Partition-level revoke->regrant invalidates hold().
  const holdPartition = round.hold!(view, true);
  await service.setAnswer(me, { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: "assistant", capability: permissionCapability.actionOf(pluginId, capId), answer: "deny" });
  await service.setAnswer(me, { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: "assistant", capability: permissionCapability.actionOf(pluginId, capId), answer: null });
  assert.throws(() => holdPartition(), { code: "assistant.action_revoked" }, "partition revoke->regrant invalidates held approval");

  // Account-suffixed revoke->regrant invalidates hold().
  const holdAccount = round.hold!(view, true);
  await service.setAnswer(me, { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: "assistant", capability: permissionCapability.actionOf(pluginId, capId, "acct-1"), answer: "allow" });
  await service.setAnswer(me, { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: "assistant", capability: permissionCapability.actionOf(pluginId, capId, "acct-1"), answer: null });
  assert.throws(() => holdAccount(), { code: "assistant.action_revoked" }, "account-suffixed revocation invalidates held approval");

  // default:local_write ask->null invalidates hold() and asksEachTime sees default:local_write = ask.
  const holdDefault = round.hold!(view, true);
  await service.setAnswer(me, { scope: { kind: "home" }, subjectKey: ALL_AGENTS_SUBJECT_KEY, capability: permissionCapability.byDefault("local_write"), answer: "ask" });
  assert.equal(round.asksEachTime(view), true);
  await service.setAnswer(me, { scope: { kind: "home" }, subjectKey: ALL_AGENTS_SUBJECT_KEY, capability: permissionCapability.byDefault("local_write"), answer: null });
  assert.throws(() => holdDefault(), { code: "assistant.action_revoked" }, "default:local_write revocation invalidates held approval");
});

test("P2-1 P2-2: renewTrial does not create duplicate installed-plugin row, and nothing_to_undo command is reversible on /api/assistant/capabilities", { timeout: 30_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("Trial and nothing_to_undo", [builtinPluginUuid("todo")]);
  const service = f.host.permissions!.service, me = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: null };
  const todoUuid = builtinPluginUuid("todo");
  const before = (await settingsRead<AuthorizationList>(f, { owner: "plugin" })).entries.find(row => row.id === todoUuid);
  const { grantId } = await service.recordGrant(me, { scope: { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }, subjectKey: `plugin:${todoUuid}`, capability: permissionCapability.renewTrial, origin: "explicit_grant", source: "install_consent" });
  const after = (await settingsRead<AuthorizationList>(f, { owner: "plugin" })).entries.find(row => row.id === todoUuid);
  assert.deepEqual(after, before, "plugin:renew-trial must not add or inflate installed plugin computer-permissions row");
  const trialRows = (await settingsRead<AuthorizationList>(f, { owner: "trial-renewal" })).entries;
  assert.ok(trialRows.some(row => row.id === grantId), "plugin:renew-trial remains listed under trial-renewal");

  // P2-2: service:context and service:context:* grants must not create or inflate installed-plugin computer-permissions row.
  await service.recordGrant(me, { scope: { kind: "home" }, subjectKey: `plugin:${todoUuid}`, capability: permissionCapability.pluginContext, origin: "explicit_grant", source: "ui_toggle" });
  await service.recordGrant(me, { scope: { kind: "home" }, subjectKey: `plugin:${todoUuid}`, capability: `${permissionCapability.pluginContext}:page`, origin: "explicit_grant", source: "ui_toggle" });
  const afterContext = (await settingsRead<AuthorizationList>(f, { owner: "plugin" })).entries.find(row => row.id === todoUuid);
  assert.deepEqual(afterContext, before, "service:context grants must not add or inflate installed plugin computer-permissions row");

  // nothing_to_undo local_write command is marked reversible: true and accepts confirm_always toggle.
  const nothingToUndo: ActionDefinition = { capability_id: "sample.focus.mark", operation: "command", action: {
    title: "Mark focus", description: "Marks focus", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [],
    nothing_to_undo: true, input_schema: { type: "object" }, output_schema: { type: "object" },
  } };
  t.after(f.host.actionRegistry(project.reference).registerProvider({
    provider: { provider_id: "sample.nothing-to-undo", title: "Sample", kind: "system" },
    definitions: [nothingToUndo], handlers: [{ ...nothingToUndo, handle: () => ({}) }],
  }));
  const path = `/projects/${project.project_id}/api/assistant/capabilities`;
  const { capabilities } = await f.web.get<{ capabilities: Array<{ capability_id: string; provider_id: string; expected: string; reversible: boolean; confirm_always: boolean }> }>(path);
  const row = capabilities.find(entry => entry.capability_id === nothingToUndo.capability_id);
  assert.ok(row && row.reversible === true, `expected nothing_to_undo command to be reversible, got ${JSON.stringify(row)}`);
  const updated = await f.web.post<{ confirm_always: boolean }>(path, { capability_id: row.capability_id, provider_id: row.provider_id, expected: row.expected, confirm_always: true });
  assert.equal(updated.confirm_always, true);
});
