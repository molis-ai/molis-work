import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { HomeConsentLedger } from "@molis-ai/molis-work-app-local-host/testing";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { existingHomeTable, homeBinding, homeListeners, homeSlot, homeTable, homeTablesKey, releaseHomeTables } from "@molis-ai/molis-work-host-base";
import { activePermissionService, onHomePermissionRevoked } from "../apps/local-host/dist/permission-host.js";
import { liveObservation } from "../apps/local-host/dist/observation-live.js";

async function folder(t: TestContext, name: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), `home-tables-${name}-`));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("62-4B-2d one Home's tables are found by every spelling of its path", async t => {
  const root = await folder(t, "spelling"), home = join(root, "Home");
  mkdirSync(home);
  symlinkSync(home, join(root, "link"));
  const slot = homeSlot("test-spelling", () => ({}));
  const value = homeTable(home, slot);
  t.after(() => releaseHomeTables(home));
  assert.equal(homeTable(join(root, "link"), slot), value, "through a link to it");
  const typed = join(root, "home");
  if (existsSync(typed)) assert.equal(homeTable(typed, slot), value, "in another letter case on a disk that does not tell them apart");
});

test("62-4B-2d a link pointed at another folder once the Host let its Home go names that folder", async t => {
  const root = await folder(t, "relink"), first = join(root, "first"), second = join(root, "second"), link = join(root, "link");
  mkdirSync(first); mkdirSync(second);
  symlinkSync(first, link);
  const kept = homeSlot("test-relink", () => ({}), { lifetime: "process" });
  homeTable(link, kept);
  t.after(() => { releaseHomeTables(first); releaseHomeTables(second); });
  assert.equal(homeTablesKey(link), homeTablesKey(first));
  releaseHomeTables(link);
  rmSync(link); symlinkSync(second, link);
  assert.equal(homeTablesKey(link), homeTablesKey(second), "the link is read again, even while the first Home keeps tables");
});

test("62-4B-2d a Host's release drops its Home's tables, keeps what outlives a Host, and leaves other Homes alone", async t => {
  const a = await folder(t, "a"), b = await folder(t, "b");
  const released: unknown[] = [];
  const hostSlot = homeSlot("test-host", () => ({}), { release: value => { released.push(value); } });
  const processSlot = homeSlot("test-process", () => ({}), { lifetime: "process" });
  const binding = homeBinding<object>("test-binding"), listeners = homeListeners<() => void>("test-listeners");
  const ofA = homeTable(a, hostSlot), keptA = homeTable(a, processSlot), ofB = homeTable(b, hostSlot);
  binding.bind(a, ofA);
  const leave = listeners.add(a, () => undefined);
  releaseHomeTables(a);
  assert.deepEqual(released, [ofA], "the release of the Home's own table ran once");
  assert.equal(existingHomeTable(a, hostSlot), undefined);
  assert.equal(binding.get(a), undefined, "a value bound for the Host is gone with it");
  assert.equal(existingHomeTable(a, processSlot), keptA, "what outlives a Host stays");
  assert.equal(listeners.of(a).length, 1, "a subscriber still listening still hears its Home");
  assert.equal(existingHomeTable(b, hostSlot), ofB, "another Home's tables are untouched");
  leave();
  assert.equal(listeners.of(a).length, 0);
  releaseHomeTables(b);
});

test("62-4B-2d closing a Host and opening its Home again gives none of the last Host's services; another Home's Host keeps its own", async t => {
  const a = await folder(t, "host-a"), b = await folder(t, "host-b");
  const first = new MolisWorkLocalHost({ homeDirectory: a, completeText: null });
  const other = new MolisWorkLocalHost({ homeDirectory: b, completeText: null });
  t.after(() => other.close());
  const permissions = activePermissionService(a), otherPermissions = activePermissionService(b);
  assert.ok(permissions && otherPermissions);
  const ownedByHost = homeSlot("test-host-owned", () => ({})), outlivesHost = homeSlot("test-outlives-host", () => ({}), { lifetime: "process" });
  const kept = homeTable(a, outlivesHost);
  homeTable(a, ownedByHost); homeTable(b, ownedByHost);
  await first.close();
  assert.equal(existingHomeTable(a, ownedByHost), undefined, "the Home's own tables went with its Host");
  assert.equal(existingHomeTable(a, outlivesHost), kept, "what outlives a Host stays");
  assert.ok(existingHomeTable(b, ownedByHost), "another Home's tables are untouched");
  assert.equal(activePermissionService(a), undefined, "a closed Host's services are not found under its Home");
  assert.equal(activePermissionService(b), otherPermissions, "closing one Home leaves another Home's Host as it was");
  const again = new MolisWorkLocalHost({ homeDirectory: a, completeText: null });
  t.after(() => again.close());
  const reopened = activePermissionService(a);
  assert.ok(reopened);
  assert.notEqual(reopened, permissions, "the Home opened again has its own services");
  assert.notEqual(liveObservation(a), undefined);
});

test("a standalone consent revocation reaches the same Home listeners as a running Host", async t => {
  const home = await folder(t, "standalone-consent");
  t.after(() => releaseHomeTables(home));
  const revoked: string[] = [];
  const off = onHomePermissionRevoked(home, event => { revoked.push(event.capability); });
  t.after(off);

  const ledger = new HomeConsentLedger(home);
  const pluginId = "00000000-0000-4000-8000-0000000000ab";
  const [record] = ledger.record({
    plugin_id: pluginId,
    manifest_digest: "a".repeat(64),
    at: "2026-12-22T00:00:00.000Z",
    granted_by: "user",
    grants: [{ kind: "local_directory", subject: "/tmp/example-standalone" }],
  });
  assert.ok(record);
  assert.equal(ledger.consents(pluginId).length, 1);
  ledger.revoke(record.consent_id, "2026-12-22T00:01:00.000Z");
  assert.ok(revoked.length > 0, "standalone consent revocation must notify onHomePermissionRevoked listeners");
});
