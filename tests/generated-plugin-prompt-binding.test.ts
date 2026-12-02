// @requires-platform darwin
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { homeAgentDefinitions } from '@molis-ai/molis-work-app-local-host';
import { newPublisher, PACKAGE_PLUGIN_ID, signedAgentPackage, signedPackage } from './fixtures/sandbox-package.js';
import { openTestHome, createPackageProject } from './fixtures/test-home.js';

test("BL-b47-prompt-register-newest-fallback a running version with no declarations takes back the whole registration", { skip: process.platform !== "darwin" }, async t => {
  const h = await openTestHome(t), a = await createPackageProject(h, "Empty declaration"), b = await createPackageProject(h, "Mixed declaration");
  const publisher = newPublisher();
  const registry = homeAgentDefinitions(h.home);
  const entries = () => [registry.prompts(), registry.roles(), registry.methods()].map(rows => rows.filter(row => row.owner_id === PACKAGE_PLUGIN_ID).length);
  await a.install(signedPackage(publisher));
  assert.deepEqual(entries(), [0, 0, 0]);
  await b.install(signedAgentPackage(publisher, { version: "2.0.0" }));
  assert.deepEqual(entries(), [2, 1, 1], "the newer package supplies an instruction, a role prompt, a role and a method");
  await b.disable(PACKAGE_PLUGIN_ID);
  assert.deepEqual(entries(), [0, 0, 0], "the empty running release wins as soon as the newer one stops");
  // A fresh register reads the durable projection before uninstall has a chance to clean it up.
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { homeAgentDefinitions } from "@molis-ai/molis-work-app-local-host";
    const [home, owner] = process.argv.slice(1);
    assert.equal(homeAgentDefinitions(home).registrations().some(row => row.owner_id === owner), false);
  `, h.home, PACKAGE_PLUGIN_ID]);
  await b.uninstall(PACKAGE_PLUGIN_ID);
  assert.deepEqual(entries(), [0, 0, 0]);
});
