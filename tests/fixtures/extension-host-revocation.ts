import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { codePackageDefinition, confinedNodeArgs, createHostPermissions, EXTENSION_HOST_DIRECTORY, ExtensionHost, type LocalAccessPolicy } from "@molis-ai/molis-work-app-local-host";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { type PluginContribution, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { installedLocalAccess } from "../../apps/local-host/dist/installed-local-access.js";

const pluginId = "4c38ab76-009d-46e1-b046-b985fa128b5c";
const subjectKey = `plugin:${pluginId}`;
const person = { principal: { kind: "human", entry: "workbench" }, project_id: null } as const;
const manifest = parsePluginManifest({
  plugin_uuid: pluginId, name: "File access revocation probe", kind: "app", publisher: { publisher_id: "tests" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  local_access: { files: true, reason_text: { literal: "Read a fixture" } },
  permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
});

export async function extensionHostRevocationFixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "extension-host-revoke-")));
  const home = join(base, "home");
  const directory = join(home, "plugin-packages", pluginId);
  const readable = join(base, "local-file.txt");
  const stopEvidence = join(base, "read-during-stop.txt");
  const lockFile = join(base, "stop-hook.db");
  const signal = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  await mkdir(directory, { recursive: true });
  await writeFile(readable, "contents of the local fixture");
  const setup = new DatabaseSync(lockFile);
  setup.exec("CREATE TABLE fixture (id INTEGER)");
  setup.close();
  await writeFile(join(directory, "index.mjs"), `import { readFileSync, writeFileSync } from "node:fs";
    import { DatabaseSync } from "node:sqlite";
    const read = () => readFileSync(${JSON.stringify(readable)}, "utf8");
    export default {
      start() { return { kind: "app", actions: [{ capability_id: "probe.read", handle: read }] }; },
      async stop(context) {
        const lock = new DatabaseSync(${JSON.stringify(lockFile)});
        lock.exec("BEGIN EXCLUSIVE");
        try {
          await context.services.probe.suspendStop();
          writeFileSync(${JSON.stringify(stopEvidence)}, read());
        } finally { lock.close(); }
      },
    };`);
  const permissions = createHostPermissions(home, { partition: () => [], home: () => undefined });
  const launch = (policy?: LocalAccessPolicy) => new ExtensionHost({ launch: {
    command: process.execPath, args: confinedNodeArgs([EXTENSION_HOST_DIRECTORY, directory], EXTENSION_HOST_DIRECTORY, policy),
    cwd: EXTENSION_HOST_DIRECTORY,
  } });
  // Real worker and Node file permissions. OS-profile behavior has separate platform tests.
  const confined = launch(), elevated = launch({ files: true });
  t.after(async () => {
    resume.resolve();
    await Promise.all([confined.stop(), elevated.stop()]);
    permissions.close();
    await rm(base, { recursive: true, force: true });
  });
  const definition = codePackageDefinition({ pluginId, directory, digest: "fixture", publishedAt: "2026-12-03T00:00:00Z",
    packaged: { manifest, code: { entrySha256: "fixture" } } }, {
    host: async access => access?.files ? elevated : confined,
    localAccess: (value, projectId, revoke) => installedLocalAccess(home, projectId, value, revoke),
  });
  const services = {
    ui: { register() {}, unregister() {}, invalidate() {} },
    probe: { async suspendStop() { signal.resolve(); await resume.promise; } },
  };
  const context: PluginStartContext = {
    install_id: "probe", installation_generation: "g1", provider_id: pluginId, plugin_id: pluginId,
    deployment: "local", grants: [], project_id: "p1", requireGrant() {}, services,
  };
  const grant = await permissions.service.recordGrant(person, {
    scope: { kind: "home" }, subjectKey, capability: capability.localFiles, origin: "explicit_grant",
  });
  const denyIn = (partitionId: string) => permissions.service.recordGrant(person, {
    scope: { kind: "partition", partitionId }, subjectKey, capability: capability.localFiles,
    origin: "explicit_grant", effect: "deny",
  });
  function hookHasFileLock(): boolean {
    const db = new DatabaseSync(lockFile);
    try { db.exec("BEGIN EXCLUSIVE"); return false; }
    catch (error) { if ((error as { errcode?: number }).errcode === 5) return true; throw error; }
    finally { db.close(); }
  }
  return { definition, context, revoke: () => permissions.service.revoke(person, grant.grantId), denyIn, stopEvidence,
    signal, resume: resume.resolve, hookHasFileLock };
}

export function readFromContribution(contribution: PluginContribution) {
  const action = contribution.actions?.find(candidate => candidate.capability_id === "probe.read");
  assert.ok(action);
  return () => action.handle(undefined as never, undefined);
}

