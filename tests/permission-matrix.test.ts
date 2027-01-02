import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  capability as cap, permissionScopeKey, subjectKeyOf,
  type EffectClass, type PermissionCaller, type PermissionRevokedEvent, type PermissionScope, type PermissionSubject,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey, type PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { createPermissionService, memoryPermissionDatabase, THIS_COMPUTER_SERVICES, type PermissionHost } from "@molis-ai/molis-work-service-permissions";

const PLUGIN_A = "11111111-1111-4111-8111-111111111111" as PluginUuid;
const PLUGIN_B = "22222222-2222-4222-8222-222222222222" as PluginUuid;
const PROJECT_A: PermissionScope = { kind: "partition", partitionId: "proj-a" };
const PROJECT_B: PermissionScope = { kind: "partition", partitionId: "proj-b" };
const PERSONAL: PermissionScope = { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID };
const HOME: PermissionScope = { kind: "home" };

const HUMAN_A: PermissionCaller = { principal: { kind: "human", entry: "workbench" }, project_id: "proj-a" };
const HUMAN_ACT_A: PermissionCaller = { ...HUMAN_A, user_action: { source: "management", conversation_ref: "conv-1", message_ref: "msg-1" } };
const HUMAN_LIST: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "proj-a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
const PLUGIN_CALLER_A: PermissionCaller = { principal: { kind: "plugin", plugin_uuid: PLUGIN_A }, project_id: "proj-a" };
const ASSISTANT_PERSONAL: PermissionCaller = { principal: { kind: "assistant" }, project_id: PERSONAL_SPACE_PROJECT_ID };
const ASSISTANT_A: PermissionCaller = { principal: { kind: "assistant" }, project_id: "proj-a" };
const MCP_CLIENT_CALLER: PermissionCaller = { principal: { kind: "mcp_client", client_id: "client-1" }, project_id: "proj-a" };

function rig(overrides: Partial<PermissionHost> = {}) {
  let fireInvalidation: (() => void) | undefined;
  let fireCallEnded: ((callId: string) => void) | undefined;
  const host: PermissionHost = {
    enabled: overrides.enabled ?? (() => true),
    pathFloor: overrides.pathFloor ?? (() => undefined),
    holdsPermission: overrides.holdsPermission ?? (() => false),
  };
  const { database, close } = memoryPermissionDatabase();
  const service = createPermissionService({
    database,
    host,
    invalidations: fn => { fireInvalidation = fn; return () => { fireInvalidation = undefined; }; },
    callEnded: fn => { fireCallEnded = fn; return () => { fireCallEnded = undefined; }; },
  });
  return { service, database, close, invalidate: () => fireInvalidation?.(), endCall: (id: string) => fireCallEnded?.(id) };
}

test("matrix-01 Layer 0 floors: pathFloor blocks everyone including human; C-03 credential paths block AI/plugins even with allow grant", async () => {
  const { service } = rig({ pathFloor: req => (req.resourcePath?.includes("..") ? "C-03" : undefined) });
  const plugin: PermissionSubject = { kind: "plugin", pluginUuid: PLUGIN_A };
  await service.recordGrant(HUMAN_A, { scope: PROJECT_A, subjectKey: subjectKeyOf(plugin), capability: cap.action("files.read"), origin: "explicit_grant", source: "approval_card" });

  // Path escape floor refuses even direct human.
  const humanEscape = service.check({ scope: PROJECT_A, subject: { kind: "human" }, caller: HUMAN_ACT_A, capability: cap.action("files.read"), effect: "read", resourcePath: "/repo/../etc/passwd" });
  assert.deepEqual(humanEscape, { verdict: "deny", floorId: "C-03", reasonKey: "permissions.deny.floor" });

  // C-03 credential path refuses plugin even with permanent allow grant, while direct human passes.
  const pluginSecret = service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: cap.action("files.read"), effect: "read", resourcePath: "/Users/me/.ssh/id_rsa" });
  assert.deepEqual(pluginSecret, { verdict: "deny", floorId: "C-03", reasonKey: "permissions.deny.floor" });
  const humanSecret = service.check({ scope: PROJECT_A, subject: { kind: "human" }, caller: HUMAN_ACT_A, capability: cap.action("files.read"), effect: "read", resourcePath: "/Users/me/.ssh/id_rsa" });
  assert.deepEqual(humanSecret, { verdict: "allow", via: "action_as_grant" });
});

test("matrix-02 cross-space C-11 isolation and personal space bidirectional cross-space switch", async () => {
  const { service } = rig();
  const plugin: PermissionSubject = { kind: "plugin", pluginUuid: PLUGIN_A };
  const assistant: PermissionSubject = { kind: "assistant" };

  // Ordinary project A -> project B denied for non-human, allowed for direct human.
  assert.equal(service.check({ scope: PROJECT_B, subject: plugin, caller: PLUGIN_CALLER_A, capability: cap.action("notes.read"), effect: "read" }).verdict, "deny");
  assert.equal(service.check({ scope: PROJECT_B, subject: { kind: "human" }, caller: HUMAN_A, capability: cap.action("notes.read"), effect: "read" }).verdict, "allow");

  // Personal space is blind to proj-a by default (both directions).
  assert.equal(service.check({ scope: PROJECT_A, subject: assistant, caller: ASSISTANT_PERSONAL, capability: cap.action("notes.read"), effect: "read" }).verdict, "deny");
  assert.equal(service.check({ scope: PERSONAL, subject: assistant, caller: ASSISTANT_A, capability: cap.action("skills.read"), effect: "read" }).verdict, "deny");

  // Enabling space:cross + space:use:proj-a opens bidirectional permanent access without per-call prompts.
  const spaceKey = `space:${PERSONAL_SPACE_PROJECT_ID}`;
  await service.patchToggle(HUMAN_A, { scope: PERSONAL, subjectKey: spaceKey, capability: cap.spaceCross, enabled: true });
  await service.patchToggle(HUMAN_A, { scope: PERSONAL, subjectKey: spaceKey, capability: cap.spaceUse("proj-a"), enabled: true });
  assert.equal(service.check({ scope: PROJECT_A, subject: assistant, caller: ASSISTANT_PERSONAL, capability: cap.action("notes.read"), effect: "read" }).verdict, "allow");
  assert.equal(service.check({ scope: PERSONAL, subject: assistant, caller: ASSISTANT_A, capability: cap.action("skills.read"), effect: "read" }).verdict, "allow");
  // Unselected proj-b remains isolated.
  assert.equal(service.check({ scope: PROJECT_B, subject: assistant, caller: ASSISTANT_PERSONAL, capability: cap.action("notes.read"), effect: "read" }).verdict, "deny");

  // Turning off space:cross immediately revokes access (C-09).
  const revoked: PermissionRevokedEvent[] = [];
  service.onRevoked(e => revoked.push(e));
  await service.patchToggle(HUMAN_A, { scope: PERSONAL, subjectKey: spaceKey, capability: cap.spaceCross, enabled: false });
  assert.equal(revoked.length, 1);
  assert.equal(service.check({ scope: PROJECT_A, subject: assistant, caller: ASSISTANT_PERSONAL, capability: cap.action("notes.read"), effect: "read" }).verdict, "deny");
});

test("matrix-02b P2-1: personal space explicit space:use:<project> deny overrides space:use:all in both directions and asset reads", async () => {
  const { service } = rig();
  const assistant: PermissionSubject = { kind: "assistant" };
  const assistantB: PermissionCaller = { principal: { kind: "assistant" }, project_id: "proj-b" };
  const spaceKey = `space:${PERSONAL_SPACE_PROJECT_ID}`;

  await service.patchToggle(HUMAN_A, { scope: PERSONAL, subjectKey: spaceKey, capability: cap.spaceCross, enabled: true });
  await service.patchToggle(HUMAN_A, { scope: PERSONAL, subjectKey: spaceKey, capability: cap.spaceUse("all"), enabled: true });
  assert.equal(service.check({ scope: PROJECT_A, subject: assistant, caller: ASSISTANT_PERSONAL, capability: cap.action("notes.read"), effect: "read" }).verdict, "allow");
  assert.equal(service.check({ scope: PROJECT_B, subject: assistant, caller: ASSISTANT_PERSONAL, capability: cap.action("notes.read"), effect: "read" }).verdict, "allow");
  assert.equal(service.check({ scope: PERSONAL, subject: assistant, caller: assistantB, capability: cap.action("skills.read"), effect: "read" }).verdict, "allow");

  // Explicitly unticking proj-b under "all projects" denies proj-b in both directions and for cross-space asset reads, while proj-a stays allowed.
  await service.setAnswer(HUMAN_A, { scope: PERSONAL, subjectKey: spaceKey, capability: cap.spaceUse("proj-b"), answer: "deny" });
  assert.equal(service.check({ scope: PROJECT_B, subject: assistant, caller: ASSISTANT_PERSONAL, capability: cap.action("notes.read"), effect: "read" }).verdict, "deny");
  assert.equal(service.check({ scope: PERSONAL, subject: assistant, caller: assistantB, capability: cap.action("skills.read"), effect: "read" }).verdict, "deny");
  assert.equal(service.check({ scope: PERSONAL, subject: assistant, caller: ASSISTANT_PERSONAL, capability: cap.assetRead("asset-b"), effect: "read", assetPartition: "proj-b" }).verdict, "deny");
  assert.equal(service.check({ scope: PROJECT_A, subject: assistant, caller: ASSISTANT_PERSONAL, capability: cap.action("notes.read"), effect: "read" }).verdict, "allow");
  assert.equal(service.check({ scope: PERSONAL, subject: assistant, caller: ASSISTANT_A, capability: cap.action("skills.read"), effect: "read" }).verdict, "allow");
  assert.equal(service.check({ scope: PERSONAL, subject: assistant, caller: ASSISTANT_PERSONAL, capability: cap.assetRead("asset-a"), effect: "read", assetPartition: "proj-a" }).verdict, "allow");

  // Clearing the explicit deny restores proj-b access via space:use:all.
  await service.setAnswer(HUMAN_A, { scope: PERSONAL, subjectKey: spaceKey, capability: cap.spaceUse("proj-b"), answer: null });
  assert.equal(service.check({ scope: PROJECT_B, subject: assistant, caller: ASSISTANT_PERSONAL, capability: cap.action("notes.read"), effect: "read" }).verdict, "allow");
  assert.equal(service.check({ scope: PERSONAL, subject: assistant, caller: ASSISTANT_PERSONAL, capability: cap.assetRead("asset-b"), effect: "read", assetPartition: "proj-b" }).verdict, "allow");
});

test("matrix-03 explicit deny and C-09 disabled subject override allow/scope_default; non-person sources cannot lift explicit deny", async () => {
  let pluginEnabled = true;
  const { service } = rig({ enabled: subj => subj.kind !== "plugin" || pluginEnabled });
  const plugin: PermissionSubject = { kind: "plugin", pluginUuid: PLUGIN_A };
  const subjectKey = subjectKeyOf(plugin);

  await service.patchToggle(HUMAN_A, { scope: PROJECT_A, subjectKey, capability: cap.action("notes.write"), enabled: false });
  assert.deepEqual(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: cap.action("notes.write"), effect: "local_write" }),
    { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.explicit" });

  // Non-person source (install_consent) cannot lift an explicit deny.
  await service.recordGrant(HUMAN_A, { scope: PROJECT_A, subjectKey, capability: cap.action("notes.write"), origin: "action_as_grant", source: "install_consent" });
  assert.equal(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: cap.action("notes.write"), effect: "local_write" }).verdict, "deny");

  // Direct person ui_toggle lifts the explicit deny.
  await service.patchToggle(HUMAN_A, { scope: PROJECT_A, subjectKey, capability: cap.action("notes.write"), enabled: true });
  assert.equal(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: cap.action("notes.write"), effect: "local_write" }).verdict, "allow");

  // Disabling plugin refuses immediately with C-09 even when allow grant exists.
  pluginEnabled = false;
  assert.deepEqual(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: cap.action("notes.write"), effect: "local_write" }),
    { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" });
});

test("matrix-04 direct human action_as_grant across all 5 EffectClasses (C-08 requires user_action for external_send and destructive)", () => {
  const { service } = rig();
  const human: PermissionSubject = { kind: "human" };
  const effects: readonly EffectClass[] = ["read", "local_write", "exec", "external_send", "destructive"];
  for (const effect of effects) {
    const withoutAction = service.check({ scope: PROJECT_A, subject: human, caller: HUMAN_A, capability: cap.action(`op.${effect}`), effect });
    const withAction = service.check({ scope: PROJECT_A, subject: human, caller: HUMAN_ACT_A, capability: cap.action(`op.${effect}`), effect });
    assert.deepEqual(withAction, { verdict: "allow", via: "action_as_grant" }, `human with user_action allows ${effect}`);
    if (effect === "external_send" || effect === "destructive") {
      assert.equal(withoutAction.verdict, "prompt", `human without user_action prompts on ${effect}`);
    } else {
      assert.deepEqual(withoutAction, { verdict: "allow", via: "action_as_grant" }, `human allows ${effect} without user_action`);
    }
  }
});

test("matrix-05 in-scope cross-capability defaults across all 5 EffectClasses and workspace-auto exec trust tier", async () => {
  const { service } = rig();
  const plugin: PermissionSubject = { kind: "plugin", pluginUuid: PLUGIN_A };
  assert.deepEqual(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: cap.action("other.read"), effect: "read" }),
    { verdict: "allow", via: "scope_default" });
  assert.deepEqual(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: cap.action("other.write"), effect: "local_write" }),
    { verdict: "allow", via: "scope_default" });
  assert.equal(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: cap.action("other.send"), effect: "external_send" }).verdict, "prompt");
  assert.equal(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: cap.action("other.delete"), effect: "destructive" }).verdict, "prompt");

  // Commands inside a project folder: efficient by default (user 2026-12-21), prompt under the cautious tier, allow via tier_default under workspace-auto.
  const byDefault = service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: cap.exec("git"), effect: "exec" });
  assert.deepEqual(byDefault, { verdict: "allow", via: "tier_default" }, "a project whose person never chose is efficient, and names no grant");
  await service.setProjectTrustTier(HUMAN_A, "proj-a", "cautious");
  assert.equal(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: cap.exec("git"), effect: "exec" }).verdict, "prompt");
  await service.setProjectTrustTier(HUMAN_A, "proj-a", "workspace-auto");
  const tiered = service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: cap.exec("git"), effect: "exec" });
  assert.equal(tiered.verdict === "allow" && tiered.via, "tier_default");
  assert.ok(tiered.verdict === "allow" && tiered.grantId, "the tier answer names the tier's own grant as its source");
});

test("matrix-06 directory two-tier model: read-only blocks everyone; read-write allows local_write while destructive still prompts (C-08)", async () => {
  const { service } = rig();
  const plugin: PermissionSubject = { kind: "plugin", pluginUuid: PLUGIN_A };
  const dirCap = cap.dirWrite("ws-1");

  // Unconfigured folder denies non-human write.
  assert.deepEqual(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: dirCap, effect: "local_write" }),
    { verdict: "deny", floorId: "directory_read_only", reasonKey: "permissions.deny.read_only" });

  // Read-only denies even direct human.
  await service.setDirectoryAccess(HUMAN_A, "proj-a", "ws-1", "read-only");
  assert.equal(service.directoryAccess("proj-a", "ws-1"), "read-only");
  assert.equal(service.check({ scope: PROJECT_A, subject: { kind: "human" }, caller: HUMAN_ACT_A, capability: dirCap, effect: "local_write" }).verdict, "deny");

  // Read-write allows plugin local_write, while destructive still prompts (C-08) and MCP server is still denied folder writes.
  await service.setDirectoryAccess(HUMAN_A, "proj-a", "ws-1", "read-write");
  assert.equal(service.directoryAccess("proj-a", "ws-1"), "read-write");
  assert.equal(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: dirCap, effect: "local_write" }).verdict, "allow");
  assert.equal(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: dirCap, effect: "destructive" }).verdict, "prompt");
  assert.equal(service.check({ scope: PROJECT_A, subject: { kind: "mcp", serverId: "srv-1" }, caller: PLUGIN_CALLER_A, capability: dirCap, effect: "local_write" }).verdict, "deny");
});

test("a failed mixed permission batch preserves its once grant and emits no revocation", async t => {
  const { service, close } = rig();
  t.after(close);
  const subject = { kind: "plugin", pluginUuid: PLUGIN_A } as const;
  const capability = cap.action("mail.send");
  const grant = await service.recordGrant(HUMAN_A, { scope: PROJECT_A, subjectKey: subjectKeyOf(subject), capability,
    origin: "explicit_grant", lifespan: "once", call_id: "send" });
  const events: string[] = [];
  service.onRevoked(event => { events.push(event.grantId); });
  assert.throws(() => service.applySync(HUMAN_A, [
    { kind: "revoke", grantId: grant.grantId },
    { kind: "store", input: { scope: PROJECT_A, subjectKey: subjectKeyOf({ kind: "system" }), capability, origin: "explicit_grant" } },
  ]), { code: "actions.forbidden" });
  assert.deepEqual(events, []);
  assert.equal(service.check({ scope: PROJECT_A, subject, caller: { ...PLUGIN_CALLER_A, call_id: "send" },
    capability, effect: "external_send", once_grant_id: grant.grantId }).verdict, "allow");
});

test("matrix-07 permanent persistence across cache invalidation vs single-use call-bound once grants", async () => {
  const { service, invalidate, endCall } = rig();
  const plugin: PermissionSubject = { kind: "plugin", pluginUuid: PLUGIN_A };
  const subjectKey = subjectKeyOf(plugin);
  const sendCap = cap.action("mail.send");

  // Once grant cannot be deny and requires call_id.
  await assert.rejects(service.recordGrant(HUMAN_A, { scope: PROJECT_A, subjectKey, capability: sendCap, origin: "explicit_grant", effect: "deny", lifespan: "once", call_id: "c1" }), { code: "actions.input_invalid", text_key: "workbench.permissions.error.persistent-denial" });
  await assert.rejects(service.recordGrant(HUMAN_A, { scope: PROJECT_A, subjectKey, capability: sendCap, origin: "explicit_grant", lifespan: "once" } as never), { code: "actions.input_invalid" });

  // Once grant bound to call c1 cannot be spent by c2, succeeds once on c1, then is consumed.
  const once = await service.recordGrant(HUMAN_A, { scope: PROJECT_A, subjectKey, capability: sendCap, origin: "explicit_grant", lifespan: "once", call_id: "c1" });
  assert.equal(service.check({ scope: PROJECT_A, subject: plugin, caller: { ...PLUGIN_CALLER_A, call_id: "c2" }, capability: sendCap, effect: "external_send", once_grant_id: once.grantId }).verdict, "prompt");
  assert.deepEqual(service.check({ scope: PROJECT_A, subject: plugin, caller: { ...PLUGIN_CALLER_A, call_id: "c1" }, capability: sendCap, effect: "external_send", once_grant_id: once.grantId }),
    { verdict: "allow", grantId: once.grantId, via: "once" });
  assert.equal(service.check({ scope: PROJECT_A, subject: plugin, caller: { ...PLUGIN_CALLER_A, call_id: "c1" }, capability: sendCap, effect: "external_send", once_grant_id: once.grantId }).verdict, "prompt");

  // Unspent once grant is dropped when callEnded fires.
  const unspent = await service.recordGrant(HUMAN_A, { scope: PROJECT_A, subjectKey, capability: sendCap, origin: "explicit_grant", lifespan: "once", call_id: "c3" });
  endCall("c3");
  assert.equal(service.check({ scope: PROJECT_A, subject: plugin, caller: { ...PLUGIN_CALLER_A, call_id: "c3" }, capability: sendCap, effect: "external_send", once_grant_id: unspent.grantId }).verdict, "prompt");

  // Permanent grant survives cache invalidation (restart reload from DB).
  const perm = await service.recordGrant(HUMAN_A, { scope: PROJECT_A, subjectKey, capability: sendCap, origin: "explicit_grant", source: "approval_card" });
  invalidate();
  assert.deepEqual(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: sendCap, effect: "external_send" }),
    { verdict: "allow", grantId: perm.grantId, via: "persistent_grant" });
});

test("matrix-08 C-09 immediate revocation emits onRevoked and aborts revocationSignal even if another listener throws", async () => {
  const { service } = rig();
  const plugin: PermissionSubject = { kind: "plugin", pluginUuid: PLUGIN_A };
  const subjectKey = subjectKeyOf(plugin);
  const sendCap = cap.action("mail.send");
  const perm = await service.recordGrant(HUMAN_A, { scope: PROJECT_A, subjectKey, capability: sendCap, origin: "explicit_grant", source: "approval_card" });

  const signal = service.revocationSignal({ scopeKey: permissionScopeKey(PROJECT_A), subjectKey, capability: sendCap });
  const seen: string[] = [];
  service.onRevoked(() => { throw new Error("boom"); });
  service.onRevoked(event => { seen.push(event.grantId); });

  await service.revoke(HUMAN_A, perm.grantId);
  assert.equal(signal.aborted, true, "revocationSignal aborts synchronously on revoke");
  assert.deepEqual(seen, [perm.grantId], "later listener still receives revocation despite earlier throwing listener");
  assert.equal(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: sendCap, effect: "external_send" }).verdict, "deny");
});

test("matrix-09 C-05 and C-11 caller guards: non-human cannot mutate or list grants; system subject cannot hold lasting allow", async () => {
  const { service } = rig();
  const pluginCaller: ActionCallContext = { actor_id: "p", project_id: "proj-a", audience: "plugin", principal: { kind: "plugin", plugin_uuid: PLUGIN_A }, permissions: [] };
  const key = pluginSubjectKey(PLUGIN_A);

  await assert.rejects(service.recordGrant(PLUGIN_CALLER_A, { scope: PROJECT_A, subjectKey: key, capability: cap.action("x"), origin: "explicit_grant" }), { code: "actions.forbidden" });
  await assert.rejects(service.patchToggle(PLUGIN_CALLER_A, { scope: PROJECT_A, subjectKey: key, capability: cap.action("x"), enabled: true }), { code: "actions.forbidden" });
  await assert.rejects(service.setDirectoryAccess(PLUGIN_CALLER_A, "proj-a", "ws-1", "read-write"), { code: "actions.forbidden" });
  await assert.rejects(service.listGrants(pluginCaller, { subjectKey: key }), { code: "actions.forbidden" });
  await assert.rejects(service.recordGrant(HUMAN_A, { scope: PROJECT_A, subjectKey: subjectKeyOf({ kind: "system" }), capability: cap.action("x"), origin: "explicit_grant" }), { code: "actions.forbidden" });

  const listed = await service.listGrants(HUMAN_LIST, { subjectKey: key });
  assert.deepEqual(listed.items, []);
});

test("matrix-10 asset:edit:* ownership: person, judgment-rule manage_permission, memory destructive assistant_on_request; others refused", () => {
  const { service } = rig({
    holdsPermission: (subj, _scope, perm) => subj.kind === "plugin" && subj.pluginUuid === PLUGIN_A && perm === "functions:manage",
  });
  const ruleCap = cap.assetEdit("judgment-rule", "r1");
  const memoryCap = cap.assetEdit("memory", "m1");
  const skillCap = cap.assetEdit("skill", "s1"), promptCap = cap.assetEdit("prompt", "system:knowledge/knowledge.organize");

  // Human owns every editable asset kind via action_as_grant.
  assert.deepEqual(service.check({ scope: PROJECT_A, subject: { kind: "human" }, caller: HUMAN_A, capability: skillCap, effect: "local_write" }),
    { verdict: "allow", via: "action_as_grant" });

  // Enabled plugin holding ASSET_MANAGE_PERMISSIONS["judgment-rule"] ("functions:manage") edits judgment rules; others denied.
  assert.deepEqual(service.check({ scope: PROJECT_A, subject: { kind: "plugin", pluginUuid: PLUGIN_A }, caller: PLUGIN_CALLER_A, capability: ruleCap, effect: "local_write" }),
    { verdict: "allow", via: "manage_permission" });
  assert.deepEqual(service.check({ scope: PROJECT_A, subject: { kind: "plugin", pluginUuid: PLUGIN_B }, caller: { principal: { kind: "plugin", plugin_uuid: PLUGIN_B }, project_id: "proj-a" }, capability: ruleCap, effect: "local_write" }),
    { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.asset_edit" });
  // Skill has no manage permission: plugin and assistant are denied without explicit grant.
  assert.deepEqual(service.check({ scope: PROJECT_A, subject: { kind: "plugin", pluginUuid: PLUGIN_A }, caller: PLUGIN_CALLER_A, capability: skillCap, effect: "local_write" }),
    { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.asset_edit" });
  assert.deepEqual(service.check({ scope: PROJECT_A, subject: { kind: "assistant" }, caller: ASSISTANT_A, capability: skillCap, effect: "local_write" }),
    { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.asset_edit" });

  // So has a prompt, whose id has a colon and a slash of its own.
  assert.equal(service.check({ scope: PROJECT_A, subject: { kind: "human" }, caller: HUMAN_A, capability: promptCap, effect: "local_write" }).verdict, "allow");
  for (const [subject, caller] of [[{ kind: "plugin", pluginUuid: PLUGIN_A }, PLUGIN_CALLER_A], [{ kind: "assistant" }, ASSISTANT_A]] as const) {
    assert.deepEqual(service.check({ scope: PROJECT_A, subject, caller, capability: promptCap, effect: "local_write" }),
      { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.asset_edit" });
  }

  // ASSISTANT_ON_REQUEST allows assistant destructive memory erase in same space; non-destructive and plugin remain denied.
  assert.deepEqual(service.check({ scope: PROJECT_A, subject: { kind: "assistant" }, caller: ASSISTANT_A, capability: memoryCap, effect: "destructive" }),
    { verdict: "allow", via: "assistant_on_request" });
  assert.deepEqual(service.check({ scope: PROJECT_A, subject: { kind: "assistant" }, caller: ASSISTANT_A, capability: memoryCap, effect: "local_write" }),
    { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.asset_edit" });
  assert.deepEqual(service.check({ scope: PROJECT_A, subject: { kind: "plugin", pluginUuid: PLUGIN_A }, caller: PLUGIN_CALLER_A, capability: memoryCap, effect: "destructive" }),
    { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.asset_edit" });
});

test("matrix-10b P0-01 C-09: explicit deny on service:functions:manage in project or home scope blocks manage_permission asset:edit bypass", async () => {
  const { service } = rig({
    holdsPermission: (subj, _scope, perm) => subj.kind === "plugin" && subj.pluginUuid === PLUGIN_A && perm === "functions:manage",
  });
  const subject: PermissionSubject = { kind: "plugin", pluginUuid: PLUGIN_A };
  const subjectKey = pluginSubjectKey(PLUGIN_A);
  const manageCap = cap.service("functions:manage");
  const rule1 = cap.assetEdit("judgment-rule", "r1");
  const rule2 = cap.assetEdit("judgment-rule", "r2");
  const checkInProject = (assetCap = rule1) => service.check({
    scope: PROJECT_A, subject, caller: PLUGIN_CALLER_A, capability: assetCap, effect: "local_write",
  });
  const checkInHome = (assetCap = rule1) => service.check({
    scope: HOME, subject, caller: { principal: { kind: "plugin", plugin_uuid: PLUGIN_A }, project_id: null }, capability: assetCap, effect: "local_write",
  });

  // Baseline: enabled plugin holding functions:manage edits judgment rules via manage_permission.
  assert.deepEqual(checkInProject(rule1), { verdict: "allow", via: "manage_permission" });
  assert.deepEqual(checkInHome(rule1), { verdict: "allow", via: "manage_permission" });

  // 1. Explicit deny on service:functions:manage in project scope blocks manage_permission in that project.
  await service.patchToggle(HUMAN_A, { scope: PROJECT_A, subjectKey, capability: manageCap, enabled: false });
  assert.deepEqual(checkInProject(rule1), { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.asset_edit" });
  assert.deepEqual(checkInProject(rule2), { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.asset_edit" });
  // Re-enabling lifts the explicit deny.
  await service.patchToggle(HUMAN_A, { scope: PROJECT_A, subjectKey, capability: manageCap, enabled: true });
  assert.deepEqual(checkInProject(rule1), { verdict: "allow", via: "manage_permission" });

  // 2. Explicit deny on service:functions:manage in home scope blocks manage_permission in BOTH home and project scopes.
  await service.patchToggle(HUMAN_A, { scope: HOME, subjectKey, capability: manageCap, enabled: false });
  assert.deepEqual(checkInProject(rule1), { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.asset_edit" });
  assert.deepEqual(checkInProject(rule2), { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.asset_edit" });
  assert.deepEqual(checkInHome(rule1), { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.asset_edit" });
  // Re-enabling in home restores manage_permission.
  await service.patchToggle(HUMAN_A, { scope: HOME, subjectKey, capability: manageCap, enabled: true });
  assert.deepEqual(checkInProject(rule1), { verdict: "allow", via: "manage_permission" });
  assert.deepEqual(checkInHome(rule1), { verdict: "allow", via: "manage_permission" });
});

test("matrix-11 local:* and THIS_COMPUTER_SERVICES home-vs-partition scoping and sticky deny on revoke", async () => {
  const { service } = rig();
  const plugin: PermissionSubject = { kind: "plugin", pluginUuid: PLUGIN_A };
  const subjectKey = subjectKeyOf(plugin);

  // local:files is denied by default (never scope_default), allows with grant, and revoke leaves explicit deny.
  assert.equal(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: cap.localFiles, effect: "read" }).verdict, "deny");
  const localGrant = await service.recordGrant(HUMAN_A, { scope: PROJECT_A, subjectKey, capability: cap.localFiles, origin: "action_as_grant", source: "install_consent" });
  assert.equal(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: cap.localFiles, effect: "read" }).verdict, "allow");
  await service.revoke(HUMAN_A, localGrant.grantId);
  assert.equal(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: cap.localFiles, effect: "read" }).verdict, "deny");

  // THIS_COMPUTER_SERVICES allowed in Home applies in partitions unless partition denies.
  const computerCap = cap.service(THIS_COMPUTER_SERVICES[0]!);
  await service.recordGrant(HUMAN_A, { scope: HOME, subjectKey, capability: computerCap, origin: "action_as_grant", source: "install_consent" });
  assert.equal(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: computerCap, effect: "read" }).verdict, "allow");
  await service.patchToggle(HUMAN_A, { scope: PROJECT_A, subjectKey, capability: computerCap, enabled: false });
  assert.equal(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: computerCap, effect: "read" }).verdict, "deny");

  // Non-computer external_send service in Home does NOT leak into partition scope via evaluatePermission.
  const netCap = cap.service("connections:use");
  await service.recordGrant(HUMAN_A, { scope: HOME, subjectKey, capability: netCap, origin: "action_as_grant", source: "install_consent" });
  assert.equal(service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: netCap, effect: "external_send" }).verdict, "deny");
});

test("matrix-12 external MCP client space switch, MCP server tool-prefix isolation, and browser/desktop_app non-defaulting", async () => {
  const { service } = rig({ enabled: subj => subj.kind !== "mcp_client" });
  const mcpClient: PermissionSubject = { kind: "mcp_client", clientId: "client-1" };
  const clientKey = subjectKeyOf(mcpClient);

  // External MCP client is disabled in proj-a until client:use switch is turned on there.
  assert.deepEqual(service.check({ scope: PROJECT_A, subject: mcpClient, caller: MCP_CLIENT_CALLER, capability: cap.action("notes.read"), effect: "read" }),
    { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" });
  await service.patchToggle(HUMAN_A, { scope: PROJECT_A, subjectKey: clientKey, capability: cap.clientUse, enabled: true });
  assert.equal(service.check({ scope: PROJECT_A, subject: mcpClient, caller: MCP_CLIENT_CALLER, capability: cap.action("notes.read"), effect: "read" }).verdict, "allow");
  assert.equal(service.check({ scope: PROJECT_A, subject: mcpClient, caller: MCP_CLIENT_CALLER, capability: cap.action("notes.delete"), effect: "destructive" }).verdict, "prompt");

  // MCP server is in-scope ONLY for its own tool prefix, never another server or Work action.
  const srv: PermissionSubject = { kind: "mcp", serverId: "srv-1" };
  assert.equal(service.check({ scope: PROJECT_A, subject: srv, caller: PLUGIN_CALLER_A, capability: cap.mcpTool("srv-1", "query"), effect: "read" }).verdict, "allow");
  assert.equal(service.check({ scope: PROJECT_A, subject: srv, caller: PLUGIN_CALLER_A, capability: cap.mcpTool("srv-2", "query"), effect: "read" }).verdict, "prompt");
  assert.equal(service.check({ scope: PROJECT_A, subject: srv, caller: PLUGIN_CALLER_A, capability: cap.action("notes.read"), effect: "read" }).verdict, "prompt");

  // Browser sites & desktop apps never receive scope_default (require persistent grant).
  assert.equal(service.check({ scope: PROJECT_A, subject: { kind: "browser", origin: "https://example.com" }, caller: PLUGIN_CALLER_A, capability: cap.action("browser.read"), effect: "read" }).verdict, "prompt");
  assert.equal(service.check({ scope: PROJECT_A, subject: { kind: "desktop_app", bundleId: "com.example.App" }, caller: PLUGIN_CALLER_A, capability: cap.action("desktop.read"), effect: "read" }).verdict, "prompt");
});

test("SLIM-18 same-scope enabled capabilities allow via scope_default while prompting C-08 and isolating ordinary projects", async () => {
  const { service } = rig();
  const pluginA: PermissionSubject = { kind: "plugin", pluginUuid: PLUGIN_A };
  const assistant: PermissionSubject = { kind: "assistant" };
  const mcpServer: PermissionSubject = { kind: "mcp", serverId: "docs-srv" };

  // Same-scope enabled plugin and assistant read/local_write allow via scope_default with zero pre-recorded grants.
  assert.deepEqual(
    service.check({ scope: PROJECT_A, subject: pluginA, caller: PLUGIN_CALLER_A, capability: cap.action("peer.read"), effect: "read" }),
    { verdict: "allow", via: "scope_default" },
  );
  assert.deepEqual(
    service.check({ scope: PROJECT_A, subject: pluginA, caller: PLUGIN_CALLER_A, capability: cap.action("peer.write"), effect: "local_write" }),
    { verdict: "allow", via: "scope_default" },
  );
  assert.deepEqual(
    service.check({ scope: PROJECT_A, subject: assistant, caller: ASSISTANT_A, capability: cap.action("peer.write"), effect: "local_write" }),
    { verdict: "allow", via: "scope_default" },
  );
  assert.deepEqual(
    service.check({ scope: PROJECT_A, subject: mcpServer, caller: ASSISTANT_A, capability: cap.mcpTool("docs-srv", "search"), effect: "read" }),
    { verdict: "allow", via: "scope_default" },
  );

  // C-08 irreversible external_send and destructive still prompt with permanent default lifespan.
  const externalPrompt = service.check({ scope: PROJECT_A, subject: pluginA, caller: PLUGIN_CALLER_A, capability: cap.action("mail.send"), effect: "external_send" });
  assert.equal(externalPrompt.verdict, "prompt");
  assert.equal(externalPrompt.defaultLifespan, "permanent");
  const destructivePrompt = service.check({ scope: PROJECT_A, subject: assistant, caller: ASSISTANT_A, capability: cap.action("repo.delete"), effect: "destructive" });
  assert.equal(destructivePrompt.verdict, "prompt");
  assert.equal(destructivePrompt.defaultLifespan, "permanent");

  // Ordinary project spaces stay isolated (C-11) while personal space uses explicit cross-space switch + C-09 onRevoked.
  const crossProject = service.check({ scope: PROJECT_B, subject: pluginA, caller: PLUGIN_CALLER_A, capability: cap.action("peer.read"), effect: "read" });
  assert.equal(crossProject.verdict, "deny");
  assert.equal(service.check({ scope: PROJECT_A, subject: assistant, caller: ASSISTANT_PERSONAL, capability: cap.action("peer.read"), effect: "read" }).verdict, "deny");

  const spaceKey = `space:${PERSONAL_SPACE_PROJECT_ID}`;
  await service.patchToggle(HUMAN_A, { scope: PERSONAL, subjectKey: spaceKey, capability: cap.spaceCross, enabled: true });
  await service.patchToggle(HUMAN_A, { scope: PERSONAL, subjectKey: spaceKey, capability: cap.spaceUse("proj-a"), enabled: true });
  assert.equal(service.check({ scope: PROJECT_A, subject: assistant, caller: ASSISTANT_PERSONAL, capability: cap.action("peer.read"), effect: "read" }).verdict, "allow");
  assert.equal(service.check({ scope: PERSONAL, subject: assistant, caller: ASSISTANT_A, capability: cap.action("skills.read"), effect: "read" }).verdict, "allow");

  const revoked: PermissionRevokedEvent[] = [];
  service.onRevoked(ev => revoked.push(ev));
  await service.patchToggle(HUMAN_A, { scope: PERSONAL, subjectKey: spaceKey, capability: cap.spaceCross, enabled: false });
  assert.equal(revoked.length, 1);
  assert.equal(service.check({ scope: PROJECT_A, subject: assistant, caller: ASSISTANT_PERSONAL, capability: cap.action("peer.read"), effect: "read" }).verdict, "deny");
});

test("matrix-11 P0-02 C-09: Home explicit deny blocks holdsService in partition for all services, and C-09 disabled blocks Home fallback", async () => {
  let disabledInPartition = false;
  const { service } = rig({
    enabled: (_subj, scope) => !(disabledInPartition && scope.kind === "partition" && scope.partitionId === "proj-a"),
  });
  const subjectKey = pluginSubjectKey(PLUGIN_A);
  const cases = [
    { permission: "terminal:run", effect: "exec" as const },
    { permission: "vcs:run", effect: "exec" as const },
    { permission: "model:invoke", effect: "external_send" as const },
    { permission: "connections:use", effect: "external_send" as const },
    { permission: "connections:use", effect: "external_send" as const, use: "read" as const },
  ];

  // Grant all services in partition proj-a first; holdsService allows each.
  for (const c of cases) {
    await service.patchToggle(HUMAN_A, { scope: PROJECT_A, subjectKey, capability: cap.service(c.permission), enabled: true });
  }
  for (const c of cases) {
    assert.equal(service.holdsService({ plugin_uuid: PLUGIN_A, space: "proj-a", ...c }), true);
  }

  // Home explicit deny overrides partition allow for every service (not just THIS_COMPUTER_SERVICES).
  for (const c of cases) {
    await service.patchToggle(HUMAN_A, { scope: HOME, subjectKey, capability: cap.service(c.permission), enabled: false });
  }
  for (const c of cases) {
    assert.equal(service.holdsService({ plugin_uuid: PLUGIN_A, space: "proj-a", ...c }), false, `Home deny must block ${c.permission}`);
  }

  // Re-enable in Home, remove partition grant, and disable plugin in partition: C-09 must block Home fallback.
  await service.patchToggle(HUMAN_A, { scope: HOME, subjectKey, capability: cap.service("terminal:run"), enabled: true });
  const grants = await service.listGrants(HUMAN_LIST, { scopeKey: permissionScopeKey(PROJECT_A), subjectKey });
  for (const g of grants.items) {
    if (g.capability === cap.service("terminal:run")) await service.revoke(HUMAN_A, g.grantId);
  }
  await service.patchToggle(HUMAN_A, { scope: PROJECT_A, subjectKey, capability: cap.service("terminal:run"), enabled: true });
  disabledInPartition = true;
  assert.equal(service.holdsService({ plugin_uuid: PLUGIN_A, space: "proj-a", permission: "terminal:run", effect: "exec" }), false);
});

test("matrix-13 what each kind of permission answers while the person said nothing, to a plugin that holds nothing and to the person's own act", () => {
  const { service } = rig(), plugin: PermissionSubject = { kind: "plugin", pluginUuid: PLUGIN_A };
  const said = (capability: string, effect: EffectClass, subject: PermissionSubject, caller: PermissionCaller) => {
    const answer = service.check({ scope: PROJECT_A, subject, caller, capability, effect });
    return answer.verdict === "deny" ? answer.reasonKey.replace("permissions.deny.", "") : answer.verdict;
  };
  // [permission, effect, to the plugin, to the person]
  const answers: readonly (readonly [string, EffectClass, string, string])[] = [
    [cap.action("notes.write"), "local_write", "allow", "allow"],
    [cap.action("notes.run"), "exec", "prompt", "allow"],
    [cap.action("notes.send"), "external_send", "prompt", "allow"],
    ["review:own-name", "local_write", "allow", "allow"],
    [cap.dirRead("folder"), "read", "allow", "allow"],
    [cap.dirRead("folder"), "local_write", "prompt", "allow"],
    [cap.exec("npm test"), "exec", "allow", "allow"],
    [cap.exec("npm test"), "local_write", "prompt", "allow"],
    [cap.service("terminal:run"), "exec", "service_not_held", "allow"],
    [cap.service("materials:fetch_local"), "read", "service_not_held", "allow"],
    [cap.service("work-records:read"), "read", "service_not_held", "service_not_held"],
    [cap.assetEdit("skill", "one"), "local_write", "asset_edit", "allow"],
    [cap.assetRead("one"), "read", "asset_not_published", "allow"],
    [cap.spacePush("proj-b"), "external_send", "space_push", "allow"],
    [cap.runsByItself, "exec", "not_turned_on", "allow"],
    [cap.renewTrial, "local_write", "not_turned_on", "allow"],
    // Only the stored allow counts for these, the person's own act included.
    [cap.mcpTrustAnnotations, "read", "permission_required", "permission_required"],
    [cap.localFiles, "read", "local_access", "local_access"],
    [cap.readPredecessor(PLUGIN_B), "read", "predecessor_not_held", "predecessor_not_held"],
    [cap.pluginDir("/somewhere"), "read", "directory_not_held", "directory_not_held"],
    ["plugin:consent:one", "read", "consent_not_held", "consent_not_held"],
    [cap.operateComputer, "read", "computer_disabled", "computer_disabled"],
  ];
  for (const [name, effect, toPlugin, toPerson] of answers) {
    assert.equal(said(name, effect, plugin, PLUGIN_CALLER_A), toPlugin, `${name} ${effect}, a plugin`);
    assert.equal(said(name, effect, { kind: "human" }, HUMAN_ACT_A), toPerson, `${name} ${effect}, the person`);
  }
});

test("matrix-14 what the Home's own rows and switches do to a question asked in a project", async () => {
  let on = PROJECT_A as PermissionScope | undefined;
  const { service } = rig({ holdsPermission: () => true, enabled: (_subject, scope) => on !== undefined && permissionScopeKey(scope) === permissionScopeKey(on) });
  const plugin: PermissionSubject = { kind: "plugin", pluginUuid: PLUGIN_A }, subjectKey = subjectKeyOf(plugin);
  const may = (capability: string, effect: EffectClass = "read", scope: PermissionScope = PROJECT_A) => service.check({ scope, subject: plugin, caller: PLUGIN_CALLER_A, capability, effect }).verdict === "allow";
  const set = (scope: PermissionScope, capability: string, enabled: boolean, key = subjectKey) => service.patchToggle(HUMAN_A, { scope, subjectKey: key, capability, enabled });

  // A folder picked once and a service that reaches this computer hold in every project; another service's allow stays where it was given.
  for (const [name, effect, reaches] of [[cap.pluginDir("/somewhere"), "read", true], [cap.service("commands:read"), "read", true], [cap.service("terminal:run"), "exec", false]] as const) {
    assert.equal(may(name, effect), false, name);
    await set(HOME, name, true);
    assert.equal(may(name, effect), reaches, name);
  }

  // What the person is working on: an item is an ordinary read and work records are agreed to one by one, both under the wider switch,
  // for this plugin or for every plugin.
  const item = cap.service("context:page"), records = cap.service("work-records:read");
  await set(PROJECT_A, records, true);
  for (const key of [subjectKey, "plugins"]) {
    assert.deepEqual([may(item), may(records)], [true, true]);
    await set(HOME, cap.pluginContext, false, key);
    assert.deepEqual([may(item), may(records)], [false, false], key);
    await set(HOME, cap.pluginContext, true, key);
  }

  // A connected tool kept in the Home, called by a plugin at work in a project: it has to be on in that project.
  const tool = cap.mcpTool("server", "search");
  assert.equal(may(tool, "read", HOME), true);
  on = undefined;
  assert.equal(may(tool, "read", HOME), false);
});

test("matrix-15 a lasting allow is not enough where something else has to be true as well", async () => {
  let declares = true;
  const { service } = rig({ holdsPermission: () => declares });
  const plugin: PermissionSubject = { kind: "plugin", pluginUuid: PLUGIN_A }, records = cap.service("work-records:read");
  await service.patchToggle(HUMAN_A, { scope: PROJECT_A, subjectKey: subjectKeyOf(plugin), capability: records, enabled: true });
  const reads = () => service.check({ scope: PROJECT_A, subject: plugin, caller: PLUGIN_CALLER_A, capability: records, effect: "read" }).verdict;
  assert.equal(reads(), "allow");
  declares = false;
  assert.equal(reads(), "deny");

  // Publishing for the person: the Assistant they turned it on for, at work in the personal space, and nobody else holding the same allow.
  const publishes = cap.spacePush("proj-a"), assistant: PermissionSubject = { kind: "assistant" };
  for (const subject of [assistant, plugin]) await service.patchToggle(HUMAN_A, { scope: PERSONAL, subjectKey: subjectKeyOf(subject), capability: publishes, enabled: true });
  const may = (subject: PermissionSubject, caller: PermissionCaller) => service.check({ scope: PERSONAL, subject, caller, capability: publishes, effect: "external_send" }).verdict;
  assert.equal(may(assistant, ASSISTANT_PERSONAL), "allow");
  assert.equal(may(plugin, { ...PLUGIN_CALLER_A, project_id: PERSONAL_SPACE_PROJECT_ID }), "deny");
});

test("C-09 a current refusal also invalidates a pending once grant, but only after commit", async t => {
  const { service, close } = rig();
  t.after(close);
  const subject = { kind: "plugin", pluginUuid: PLUGIN_A } as const;
  const key = { scope: PROJECT_A, subjectKey: subjectKeyOf(subject), capability: cap.action("mail.send") };
  const once = await service.recordGrant(HUMAN_A, { ...key, origin: "explicit_grant", lifespan: "once", call_id: "send" });
  const signal = service.revocationSignal({ grantId: once.grantId });
  const refuse = { kind: "toggle", input: { ...key, enabled: false } } as const;
  assert.throws(() => service.applySync(HUMAN_A, [refuse, {
    kind: "store", input: { ...key, subjectKey: subjectKeyOf({ kind: "system" }), origin: "explicit_grant" },
  }]), { code: "actions.forbidden" });
  assert.equal(signal.aborted, false);
  await service.patchToggle(HUMAN_A, refuse.input);
  const [refusal] = service.listGrantsSync({ scopeKey: permissionScopeKey(key.scope), subjectKey: key.subjectKey, capabilityPrefix: key.capability, effect: "deny" });
  await service.revoke(HUMAN_A, refusal!.grantId);
  const decision = service.check({ scope: key.scope, subject, caller: { ...PLUGIN_CALLER_A, call_id: "send" },
    capability: key.capability, effect: "external_send", once_grant_id: once.grantId });
  assert.equal(decision.verdict, "prompt");
  assert.equal(signal.aborted, true);
});

test("C-09 conversation grants check the current lasting decision before storing or returning an existing grant", async t => {
  const { service, close } = rig();
  t.after(close);
  const subjectKey = subjectKeyOf({ kind: "mcp_client", clientId: "runtime:sandbox" });
  const key = { scope: PERSONAL, subjectKey, capability: cap.clientUse, origin: "explicit_grant" } as const;
  const temporary = { ...key, lifespan: "conversation", conversation_id: "session" } as const;
  const refusal = await service.recordGrant(HUMAN_A, { ...key, effect: "deny" });
  const stopped = new Error("request withdrawn");
  const checked: (string | undefined)[] = [];
  const attempt = () => service.recordGrant(HUMAN_A, temporary, current => { checked.push(current?.grantId); throw stopped; });
  await assert.rejects(attempt(), stopped);
  assert.deepEqual((await service.listGrants(HUMAN_LIST, { subjectKey, effect: "allow" })).items, []);
  await service.revoke(HUMAN_A, refusal.grantId);
  const granted = await service.recordGrant(HUMAN_A, temporary);
  await assert.rejects(attempt(), stopped);
  assert.deepEqual(checked, [refusal.grantId, undefined]);
  assert.deepEqual(await service.recordGrant(HUMAN_A, temporary), granted);
});

test("a finished observation receives no later revocations, even if its owner was already done", async t => {
  const { service, close } = rig();
  t.after(close);
  const done = new AbortController();
  const key = { scope: PROJECT_A, subjectKey: pluginSubjectKey(PLUGIN_A), capability: cap.action("mail.send") };
  const filter = { scopeKey: permissionScopeKey(key.scope), subjectKey: key.subjectKey, capability: key.capability };
  const first = service.revocationSignal(filter, done.signal);
  done.abort();
  const late = service.revocationSignal(filter, done.signal);
  await service.patchToggle(HUMAN_A, { ...key, enabled: false });
  assert.deepEqual([first.aborted, late.aborted], [false, false]);
});
