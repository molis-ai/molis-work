import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { PermissionConsentLedger, consentStands, type PluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import { createPermissionService, memoryPermissionDatabase } from "@molis-ai/molis-work-service-permissions";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { PLUGIN_CONSENT_PERMISSIONS, pluginConsentActions, pluginConsentProvider } from "@molis-ai/molis-work-app-local-host/testing";

// S-77 (ac-trust T5): an agreement is taken back by the person and only the person. Revoking writes `revoked_at` once and nothing else
// is rewritten; the host's own build does not agree again afterwards; what stood on the agreement (the 常开 list) stops at once.

const GOALS = "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891";
const AT = "2026-10-25T00:00:00.000Z";
const LATER = "2026-10-26T00:00:00.000Z";
const record = (ledger: PluginConsentLedger, grantedBy: "user" | "host_build" = "host_build") =>
  ledger.record({ plugin_id: GOALS, manifest_digest: "digest", granted_by: grantedBy, grants: [{ kind: "default_group", subject: "group" }], at: AT })[0]!;
const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;

const memory = (): PluginConsentLedger => new MemoryPluginConsentLedger();
const unified = () => {
  const db = memoryPermissionDatabase();
  const service = createPermissionService({
    database: db.database,
    host: { enabled: () => true, holdsPermission: () => false, pathFloor: () => undefined },
  });
  return { ledger: new PermissionConsentLedger(() => service) as PluginConsentLedger, service, close: () => db.close() };
};

function revokesOnce(ledger: PluginConsentLedger): void {
  const row = record(ledger);
  assert.equal(consentStands(ledger.consents(GOALS), "default_group", "group"), true);
  assert.deepEqual(ledger.revoke(row.consent_id, AT), { ...row, revoked_at: AT });
  assert.equal(ledger.revoke(row.consent_id, LATER)?.revoked_at, AT, "revoking again keeps the first time");
  assert.equal(ledger.revoke("no-such-row", AT), null);
  assert.equal(consentStands(ledger.consents(GOALS), "default_group", "group"), false, "the standing agreement is gone at once");
  assert.deepEqual(ledger.consents(GOALS).map(item => [item.consent_id, item.granted_by, item.revoked_at]), [[row.consent_id, "host_build", AT]], "the row stays, with who agreed");
}

function hostDoesNotAgreeAgain(ledger: PluginConsentLedger): void {
  const row = record(ledger);
  ledger.revoke(row.consent_id, AT);
  assert.deepEqual(record(ledger, "host_build"), undefined, "the next start of the Host writes nothing");
  assert.equal(consentStands(ledger.consents(GOALS), "default_group", "group"), false);
  const again = record(ledger, "user");
  assert.notEqual(again.consent_id, row.consent_id);
  assert.equal(consentStands(ledger.consents(GOALS), "default_group", "group"), true, "agreeing again is the person's own act");
}

test("RAC-385 S-77 the memory ledger: revoking writes revoked_at once, answers the row, and an unknown id answers nothing", () => revokesOnce(memory()));
test("RAC-385 S-77 the unified permission ledger: revoking writes revoked_at once, emits onRevoked (C-09), answers the row, and an unknown id answers nothing", () => {
  const u = unified();
  try {
    const revokedEvents: string[] = [];
    const unsub = u.service.onRevoked(event => { revokedEvents.push(event.grantId); });
    revokesOnce(u.ledger);
    unsub();
    assert.equal(revokedEvents.length, 1, "revoking an active consent notifies UnifiedPermissionService onRevoked immediately (C-09)");
  } finally { u.close(); }
});
test("RAC-385 S-77 the memory ledger: the host's build does not agree again once a person took the agreement back", () => hostDoesNotAgreeAgain(memory()));
test("RAC-385 S-77 the unified permission ledger: the host's build does not agree again once a person took the agreement back", () => {
  const u = unified();
  try { hostDoesNotAgreeAgain(u.ledger); } finally { u.close(); }
});

function service(ledger: PluginConsentLedger) {
  const actions = new ActionService();
  actions.registerProvider(pluginConsentProvider(ledger));
  const caller = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: PLUGIN_CONSENT_PERMISSIONS, ...extra });
  const revoke = (consent_id: string, context: ActionCallContext) =>
    actions.invoke(context, { capability_id: pluginConsentActions.revoke.capability_id }, { consent_id });
  return { actions, caller, revoke };
}

class ObservedLedger extends MemoryPluginConsentLedger {
  reads = 0;
  writes = 0;
  override consents(pluginId: string) { this.reads += 1; return super.consents(pluginId); }
  override revoke(id: string, at: string) { this.writes += 1; return super.revoke(id, at); }
}

test("RAC-393-ENTRY RAC-393-LIST S-77 both actions refuse non-user audiences and fabricated settings provenance before touching the ledger", async () => {
  const ledger = new ObservedLedger();
  const row = record(ledger);
  const { actions, caller, revoke } = service(ledger);
  const list = (context: ActionCallContext) => actions.invoke(context, pluginConsentActions.list, { plugin_id: GOALS });
  ledger.reads = 0; ledger.writes = 0;
  for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) {
    const context = caller({ audience });
    assert.deepEqual((await actions.discover(context)).filter(view => view.capability_id.startsWith("plugins.consents.")), [], `${audience} does not see them`);
    await assert.rejects(list(context), code("actions.forbidden"), `${audience} cannot list`);
    await assert.rejects(revoke(row.consent_id, context), code("actions.forbidden"), `${audience} cannot revoke`);
    assert.deepEqual([ledger.reads, ledger.writes], [0, 0], `${audience} never touched the ledger`);
  }
  for (const user_action of [undefined, { source: "web", conversation_ref: "web:settings:plugin-consents", message_ref: "web:request:forged" }]) {
    const context = caller({ user_action });
    await assert.rejects(list(context), code("actions.forbidden"));
    await assert.rejects(revoke(row.consent_id, context), code("actions.forbidden"));
  }
  assert.deepEqual([ledger.reads, ledger.writes], [0, 0], "even a user with matching audit text has no Host settings credential");
  assert.deepEqual(ledger.consents(GOALS), [row], "every rejection preserves the original ledger");
});

test("RAC-393 S-77 the Host registers the consent actions with its other platform providers: system providers that belong to no plugin", async () => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-consent-providers-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  try {
    const views = await host.inspectActionMetadata({ actor_id: "local-person", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: PLUGIN_CONSENT_PERMISSIONS });
    const consents = views.filter(view => view.capability_id.startsWith("plugins.consents."));
    assert.deepEqual(consents.map(view => view.capability_id).sort(),
      [pluginConsentActions.list.capability_id, pluginConsentActions.revoke.capability_id, pluginConsentActions.grantDefaultSource.capability_id].sort());
    for (const view of consents) assert.deepEqual([view.provider.kind, view.provider.plugin_id], ["system", undefined]);
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("S-77/C-09: direct UnifiedPermissionService.revoke on a plugin:consent grant preserves explicit deny + revoked_at and blocks host_build re-agreement", async t => {
  const db = memoryPermissionDatabase();
  const makeService = () => createPermissionService({
    database: db.database,
    host: { enabled: () => true, holdsPermission: () => false, pathFloor: () => undefined },
  });
  let service = makeService();
  let ledger: PluginConsentLedger = new PermissionConsentLedger(() => service);
  t.after(() => db.close());

  const humanCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: null, permissions: [] };
  const row = record(ledger, "host_build");
  assert.equal(consentStands(ledger.consents(GOALS), "default_group", "group"), true);

  const revokedEvents: string[] = [];
  const off = service.onRevoked(event => { revokedEvents.push(event.grantId); });
  t.after(off);

  // Direct revocation via UnifiedPermissionService transitions allow -> explicit deny preserving consent_id and revoked_at (S-77, C-09).
  await service.revoke(humanCaller, row.consent_id);
  assert.deepEqual(revokedEvents, [row.consent_id], "direct permissions.revoke emits onRevoked immediately");
  const after = ledger.consent(row.consent_id);
  assert.ok(after?.revoked_at, "revoked_at is preserved on the consent row");
  assert.equal(consentStands(ledger.consents(GOALS), "default_group", "group"), false);

  // Calling permissions.revoke a second time on the explicit deny row must NEVER delete the revoked tombstone.
  await service.revoke(humanCaller, row.consent_id);
  assert.deepEqual(ledger.consent(row.consent_id), after, "re-revoking deny row preserves the revoked consent record intact");

  // Across restart, host_build cannot silently re-agree to a revoked declaration (S-77).
  service = makeService();
  ledger = new PermissionConsentLedger(() => service);
  assert.deepEqual(
    ledger.record({ plugin_id: GOALS, manifest_digest: "digest-2", granted_by: "host_build", grants: [{ kind: "default_group", subject: "group" }], at: LATER }),
    [],
    "host_build must not silently re-agree after direct permissions.revoke",
  );
  assert.equal(consentStands(ledger.consents(GOALS), "default_group", "group"), false);

  // Only the person explicitly agreeing again activates a new consent while keeping the prior revoked row in history.
  const renewed = ledger.record({ plugin_id: GOALS, manifest_digest: "digest-2", granted_by: "user", grants: [{ kind: "default_group", subject: "group" }], at: LATER });
  assert.equal(renewed.length, 1);
  assert.equal(consentStands(ledger.consents(GOALS), "default_group", "group"), true);
  assert.equal(ledger.consents(GOALS).length, 2);
});
