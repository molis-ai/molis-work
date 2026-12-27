import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { HomeConsentLedger, readHomePluginInstallations, SHELF_INSTALLATION_GENERATION } from "@molis-ai/molis-work-app-local-host/testing";
import { pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { assertReleaseInstallations } from "./fixtures/plugin-installations.js";

const SHELF = "system.shelf";
async function startShelf(home: string) {
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  try {
    await host.shelf!.ready();
    const install = host.shelf!.installation(SHELF), manifest = host.shelf!.manifestOf(SHELF);
    assert.ok(install && manifest);
    assert.equal(install.install_id, SHELF);
    assert.equal(install.installation_generation, SHELF_INSTALLATION_GENERATION);
    assert.equal(install.plugin_id, manifest.plugin_uuid);
    assert.equal(install.manifest_digest, pluginManifestDigest(manifest));
    return install;
  } finally { await host.close(); }
}

// RAC-381-T1 / 113-4 ①: Shelf is a fixed platform part (`ShelfPart`), so starting it writes no plugin-runtime install row or consent ledger row.
test("RAC-2366 RAC-381-T1 the platform part Shelf keeps a fixed identity and writes no install or consent row", async () => {
  const home = mkdtempSync(join(tmpdir(), "clean-home-runtime-trust-"));
  try {
    const shelf = await startShelf(home);
    assert.equal(existsSync(join(home, "plugin-runtime")), false, "no separate plugin-runtime directory exists under SLIM-05");
    assertReleaseInstallations(home);
    assert.equal(readHomePluginInstallations(home, { installId: SHELF }).length, 0, "Shelf writes no plugin_runtime_installs row (S-34, 113-4 ①)");
    assert.deepEqual(new HomeConsentLedger(home).consents(SHELF), [], "Shelf records no plugin consent grant");
    const again = await startShelf(home);
    assert.equal(again.install_id, shelf.install_id, "the next start keeps the same fixed platform identity");
    assert.equal(again.installation_generation, shelf.installation_generation);
    assertReleaseInstallations(home);
    assert.equal(readHomePluginInstallations(home, { installId: SHELF }).length, 0);
    assert.deepEqual(new HomeConsentLedger(home).consents(SHELF), []);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
