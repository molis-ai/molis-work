import assert from "node:assert/strict";
import { pageText } from "./fixtures/page-text.js";
import { promises as filesystem, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { readRuntimeConfigBackup, type RuntimeIntegrationServiceOptions } from "@molis-ai/molis-work-service-installer";
import { hostInstaller } from "@molis-ai/molis-work-app-local-host";
import { changeMcpClientCredential, createMcpClientProof, hasMcpClientCredential, mcpClientCredentialRef } from "@molis-ai/molis-work-app-local-host/testing";
import { createLazyFileSecretStore, readExistingSecret } from "@molis-ai/molis-work-storage";

async function fixture(t: TestContext, before = 'model = "original"\n') {
  const directory = await mkdtemp(join(tmpdir(), "molis-runtime-owner-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const home = join(directory, "home"), userHome = join(directory, "user");
  const config = join(userHome, ".codex", "config.toml"), skill = join(userHome, ".codex", "skills", "goal-advance");
  const launcher = join(home, "bin", "molis-work-mcp");
  await Promise.all([mkdir(join(home, "config"), { recursive: true }), mkdir(join(home, "bin"), { recursive: true }),
    mkdir(join(home, "releases", "molis-work-test"), { recursive: true }), mkdir(join(userHome, ".codex", "skills"), { recursive: true })]);
  await Promise.all([writeFile(launcher, "#!/bin/sh\nexit 0\n", { mode: 0o755 }), writeFile(config, before),
    writeFile(join(home, "config", "installation.json"), JSON.stringify({ schema_version: 1,
      installer: "molis-work-home-install-v1", version: "test", release_path: "releases/molis-work-test",
      content_digest: "a".repeat(64), updated_at: "2026-01-01T00:00:00.000Z" })),
    writeFile(join(home, "releases", "molis-work-test", "release.json"), JSON.stringify({ schema_version: 1,
      installer: "molis-work-home-install-v1", version: "test", dependencies: "embedded", content_digest: "a".repeat(64),
      created_at: "2026-01-01T00:00:00.000Z" }))]);
  const service = (validateConnection: RuntimeIntegrationServiceOptions["validateConnection"] = () => true) =>
    hostInstaller.runtimeIntegrations({ homeDirectory: home, userHomeDirectory: userHome,
      runtimeExecutables: { codex: launcher }, validateConnection });
  return { directory, home, config, skill, launcher, before, service };
}

test("ARCV-03 Runtime reads the linked configuration, distinguishes a missing target and propagates read errors", async t => {
  const f = await fixture(t);
  const runtime = f.service();
  const target = join(f.directory, "linked-config.toml");
  await rm(f.config);
  await symlink(target, f.config);
  const missing = await runtime.prepare("codex", "connect");
  assert.equal(missing.status, "ready");
  assert.equal(missing.backup_path, null);

  await writeFile(target, f.before);
  const linked = await runtime.prepare("codex", "connect");
  assert.equal(linked.status, "ready");
  assert.ok(linked.backup_path);
  assert.equal(await readlink(f.config), target);

  await rm(f.config);
  await symlink(join(target, "child"), f.config);
  await assert.rejects(runtime.prepare("codex", "connect"), { code: "ENOTDIR" });
});

test("W2-18-RUNTIME-ROLLBACK-01 preserves later config edits after failed validation", async t => {
  const f = await fixture(t);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const runtime = f.service(async () => { entered.resolve(); await release.promise; return false; });
  const plan = await runtime.prepare("codex", "connect");
  const pending = runtime.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "confirmed" });
  t.after(async () => { release.resolve(); await pending; });
  await entered.promise;
  const laterConfig = (await readFile(f.config, "utf8")).replace('model = "original"', 'model = "user-edit"');
  await writeFile(f.config, laterConfig);
  release.resolve();
  const result = await pending;
  assert.equal(result.status, "conflict");
  assert.ok(plan.backup_path);
  const zh = pageText("zh");
  assert.equal(result.message, zh("workbench.installer.error.rollback-backup", {
    reason: zh("workbench.installer.error.validation-failed"), path: plan.backup_path,
  }));
  assert.equal(await readFile(f.config, "utf8"), laterConfig);
  assert.equal((await readRuntimeConfigBackup(f.home, "codex", plan.plan_id)).contents, f.before);
  await assert.rejects(readFile(join(f.home, "runtime-integrations", "codex.json")), { code: "ENOENT" });
});

test("W2-18-RUNTIME-ROLLBACK-02 rolls back only its own unchanged writes and serializes separate service instances", async t => {
  const f = await fixture(t);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const first = f.service(async () => { entered.resolve(); await release.promise; return false; });
  const second = f.service();
  const firstPlan = await first.prepare("codex", "connect"), secondPlan = await second.prepare("codex", "connect");
  const firstPending = first.confirm({ runtime_id: "codex", plan_id: firstPlan.plan_id, decision: "confirmed" });
  t.after(async () => { release.resolve(); await firstPending; });
  await entered.promise;
  let secondSettled = false;
  const secondPending = second.confirm({ runtime_id: "codex", plan_id: secondPlan.plan_id, decision: "confirmed" });
  void secondPending.then(() => { secondSettled = true; }, () => { secondSettled = true; });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(secondSettled, false);
  release.resolve();
  assert.equal((await firstPending).status, "rolled_back");
  assert.equal((await secondPending).status, "connected");
  await assert.rejects(readlink(f.skill), { code: "ENOENT" }, "PEQ-14: connecting writes no goal-advance link");
  assert.equal((await second.detect("codex")).connection_state, "connected");
  assert.equal((await readRuntimeConfigBackup(f.home, "codex", firstPlan.plan_id)).contents, f.before);
});

test("W2-18-RUNTIME-ROLLBACK-03 preserves an identical user replacement file by identity", async t => {
  const f = await fixture(t);
  const runtime = f.service(async () => {
    const sameBytes = await readFile(f.config);
    await rm(f.config); await writeFile(f.config, sameBytes);
    return false;
  });
  const plan = await runtime.prepare("codex", "connect");
  const result = await runtime.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "confirmed" });
  assert.equal(result.status, "conflict");
  assert.match(await readFile(f.config, "utf8"), /\[mcp_servers.molis-work\]/);
  await assert.rejects(readlink(f.skill), { code: "ENOENT" });
});

for (const header of ['[mcp_servers."molis-work"]', "[ 'mcp_servers' . 'molis-work' ]",
  '["mcp_servers" . "molis\\u002dwork"]', '[mcp_servers."molis\\U0000002Dwork"]']) {
  test(`W2-18-RUNTIME-TOML-01 replaces the existing owned semantic table ${header}`, async t => {
    const prefix = 'model = "keep"\n# user prefix\n';
    const suffix = '[mcp_servers.other]\ncommand = "keep-other"\n';
    const f = await fixture(t, `${prefix}${header}\ncommand = "/old/molis-work-mcp"\n${suffix}`);
    const runtime = f.service(), plan = await runtime.prepare("codex", "connect");
    assert.equal(plan.status, "ready");
    assert.equal((await runtime.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "confirmed" })).status, "connected");
    const after = await readFile(f.config, "utf8");
    const expected = `${prefix}[mcp_servers.molis-work]\ncommand = ${JSON.stringify(f.launcher)}\n\n`
      + `[mcp_servers.molis-work.env]\nMOLIS_WORK_HOME = ${JSON.stringify(f.home)}\n`
      + `MOLIS_WORK_MCP_AUDIENCE = "runtime"\nMOLIS_WORK_RUNTIME_ID = "codex"\n${suffix}`;
    assert.equal(after, expected);
    assert.equal((await runtime.detect("codex")).connection_state, "connected");
  });
}

test("W2-18-RUNTIME-TOML-02 preserves multiline values, arrays and literal-dot tables containing header examples", async t => {
  const before = 'example = """\n[mcp_servers.molis-work]\ncommand = "not-a-table"\n"""\n'
    + 'examples = [\n"[mcp_servers.molis-work]",\n]\n'
    + '["mcp_servers.molis-work"]\ncommand = "literal-dot-user-table"\n';
  const f = await fixture(t, before), runtime = f.service();
  const plan = await runtime.prepare("codex", "connect");
  assert.equal(plan.status, "ready");
  assert.equal((await runtime.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "confirmed" })).status, "connected");
  const removePlan = await runtime.prepare("codex", "remove");
  assert.equal((await runtime.confirm({ runtime_id: "codex", plan_id: removePlan.plan_id, decision: "confirmed" })).status, "removed");
  assert.equal(await readFile(f.config, "utf8"), before);
});

for (const before of ['[mcp_servers."molis-work"]\ncommand = "user-command"\n',
  '[mcp_servers.molis-work]\ncommand = "/old/molis-work-mcp"\n[mcp_servers."molis-work"]\ncommand = "other"\n',
  'mcp_servers = { "molis-work" = { command = "user-command" } }\n',
  'mcp_servers."molis-work".command = "user-command"\n']) {
  test("W2-18-RUNTIME-TOML-03 refuses unknown, duplicate or inline definitions before any write", async t => {
    const f = await fixture(t, before), runtime = f.service();
    const plan = await runtime.prepare("codex", "connect");
    assert.equal(plan.status, "conflict");
    assert.equal((await runtime.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "confirmed" })).status, "conflict");
    assert.equal(await readFile(f.config, "utf8"), before);
    await assert.rejects(readlink(f.skill), { code: "ENOENT" });
  });
}


test("ASR installation confirmation waiting in the real target queue cannot write after withdrawal", async t => {
  const f = await fixture(t), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const first = f.service(async () => { entered.resolve(); await release.promise; return true; }), second = f.service();
  const firstPlan = await first.prepare("codex", "connect"), secondPlan = await second.prepare("codex", "connect");
  const firstPending = first.confirm({ runtime_id: "codex", plan_id: firstPlan.plan_id, decision: "confirmed" });
  t.after(async () => { release.resolve(); await firstPending.catch(() => undefined); });
  await entered.promise;
  assert.equal(secondPlan.plan_id, firstPlan.plan_id, "identical previews name the same existing backup");
  const backup = join(f.home, "runtime-config-backups", "codex", firstPlan.plan_id + ".bak");
  const backupBefore = await readFile(backup), identityBefore = await filesystem.stat(backup);
  let withdrawn = false;
  const cancelled = new Error("old installation confirmation withdrawn");
  const pending = second.confirm({ runtime_id: "codex", plan_id: secondPlan.plan_id, decision: "confirmed" }, () => { if (withdrawn) throw cancelled; });
  const rejected = assert.rejects(pending, error => error === cancelled);
  withdrawn = true; release.resolve();
  assert.equal((await firstPending).status, "connected");
  await rejected;
  assert.equal((await second.detect("codex")).connection_state, "connected", "the legitimate first owner stays intact");
  assert.deepEqual(await readFile(backup), backupBefore, "withdrawal preserves the legitimate first owner's backup");
  const identityAfter = await filesystem.stat(backup);
  assert.deepEqual([identityAfter.dev, identityAfter.ino, identityAfter.mtimeMs], [identityBefore.dev, identityBefore.ino, identityBefore.mtimeMs], "the withdrawn waiter never rewrites that backup");
  assert.equal((await readdir(f.home)).includes("runtime-integration-attempts"), false, "a never-started cancelled confirmation records no new attempt");
});

test("ASR installation withdrawal after validation performs zero post-withdrawal disk writes (C-09 A2)", async t => {
  const f = await fixture(t), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const runtime = f.service(async () => { entered.resolve(); await release.promise; return true; });
  const plan = await runtime.prepare("codex", "connect");
  let withdrawn = false;
  const cancelled = new Error("original installation cancellation");
  const pending = runtime.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "confirmed" }, () => { if (withdrawn) throw cancelled; });
  const rejected = assert.rejects(pending, error => error === cancelled);
  t.after(async () => { release.resolve(); await pending.catch(() => undefined); });
  await entered.promise;
  const configBeforeWithdrawal = await readFile(f.config, "utf8");
  const configStatBeforeWithdrawal = await filesystem.lstat(f.config);
  assert.notEqual(configBeforeWithdrawal, f.before, "validation is after the real config effect");
  await assert.rejects(readlink(f.skill), { code: "ENOENT" }, "PEQ-14: no goal-advance link even mid-confirmation");
  const backup = await readFile(join(f.home, "runtime-config-backups", "codex", plan.plan_id + ".bak"));
  withdrawn = true; release.resolve(); await rejected;
  // User 2026-12-08 A2 ruling (strict C-09 zero-write): zero post-withdrawal CAS restore, credential rollback, receipt, or attempt write.
  assert.equal(await readFile(f.config, "utf8"), configBeforeWithdrawal, "C-09 A2: config file is untouched after withdrawal");
  const configStatAfterWithdrawal = await filesystem.lstat(f.config);
  assert.equal(configStatAfterWithdrawal.ino, configStatBeforeWithdrawal.ino);
  assert.equal(configStatAfterWithdrawal.mtimeMs, configStatBeforeWithdrawal.mtimeMs);
  await assert.rejects(readlink(f.skill), { code: "ENOENT" });
  await assert.rejects(readFile(join(f.home, "runtime-integrations", "codex.json")), { code: "ENOENT" });
  assert.equal((await readdir(f.home)).includes("runtime-integration-attempts"), false);
  assert.deepEqual(await readFile(join(f.home, "runtime-config-backups", "codex", plan.plan_id + ".bak")), backup, "the authorized earlier backup is not rewritten after withdrawal");
  const current = f.service(), retry = await current.prepare("codex", "connect");
  assert.equal((await current.confirm({ runtime_id: "codex", plan_id: retry.plan_id, decision: "confirmed" })).status, "connected");
});


for (const action of ["connect", "remove"] as const) for (const replacement of [false, true]) {
  test(`ASR withdrawal after final Runtime ${action} receipt effect performs zero post-withdrawal writes (C-09 A2, replacement=${replacement})`, async t => {
    const f = await fixture(t), runtime = f.service();
    const initial = await runtime.prepare("codex", "connect");
    assert.equal((await runtime.confirm({ runtime_id: "codex", plan_id: initial.plan_id, decision: "confirmed" })).status, "connected");
    const receipt = join(f.home, "runtime-integrations", "codex.json");
    await filesystem.chmod(receipt, 0o600);
    if (action === "connect") await writeFile(f.config, f.before);
    const beforeReceipt = await readFile(receipt);
    const plan = await runtime.prepare("codex", action); assert.equal(plan.status, "ready");
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let held = false, withdrawn = false;
    const cancelled = new Error("the original account ended during the final receipt effect");
    const realRename = filesystem.rename.bind(filesystem), realRemove = filesystem.rm.bind(filesystem);
    t.mock.method(filesystem, "rename", async (source: Parameters<typeof realRename>[0], target: Parameters<typeof realRename>[1]) => {
      await realRename(source, target);
      if (action === "connect" && String(target) === receipt && !held) {
        held = true; entered.resolve(); await release.promise;
      }
    });
    t.mock.method(filesystem, "rm", async (target: Parameters<typeof realRemove>[0], options: Parameters<typeof realRemove>[1]) => {
      await realRemove(target, options);
      if (action === "remove" && String(target) === receipt && !held) {
        held = true; entered.resolve(); await release.promise;
      }
    });
    const pending = runtime.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "confirmed" }, () => { if (withdrawn) throw cancelled; });
    const rejected = assert.rejects(pending, error => error === cancelled);
    t.after(async () => { release.resolve(); await pending.catch(() => undefined); });
    await entered.promise;
    const configBeforeWithdrawal = await readFile(f.config, "utf8");
    const configStatBeforeWithdrawal = await filesystem.lstat(f.config);
    const effectReceipt = action === "connect" ? await readFile(receipt) : beforeReceipt;
    let receiptStatBeforeWithdrawal: Awaited<ReturnType<typeof filesystem.lstat>> | undefined;
    if (replacement) {
      const temporary = receipt + ".user-replacement";
      await writeFile(temporary, effectReceipt, { mode: 0o640 });
      await realRename(temporary, receipt);
      receiptStatBeforeWithdrawal = await filesystem.lstat(receipt);
    } else if (action === "connect") {
      receiptStatBeforeWithdrawal = await filesystem.lstat(receipt);
    }
    withdrawn = true; release.resolve(); await rejected;
    // User 2026-12-08 A2 ruling (strict C-09 zero-write): neither config nor receipt is rewritten/restored after withdrawal.
    assert.equal(await readFile(f.config, "utf8"), configBeforeWithdrawal, "C-09 A2: config stays untouched after withdrawal");
    const configStatAfterWithdrawal = await filesystem.lstat(f.config);
    assert.equal(configStatAfterWithdrawal.ino, configStatBeforeWithdrawal.ino);
    assert.equal(configStatAfterWithdrawal.mtimeMs, configStatBeforeWithdrawal.mtimeMs);
    await assert.rejects(readlink(f.skill), { code: "ENOENT" }, "PEQ-14: no goal-advance link either way");
    if (receiptStatBeforeWithdrawal) {
      assert.deepEqual(await readFile(receipt), effectReceipt);
      const finalReceipt = await filesystem.lstat(receipt);
      assert.equal(finalReceipt.ino, receiptStatBeforeWithdrawal.ino, "C-09 A2: receipt inode untouched after withdrawal");
      assert.equal(finalReceipt.dev, receiptStatBeforeWithdrawal.dev);
      assert.equal(finalReceipt.mode, receiptStatBeforeWithdrawal.mode);
    } else {
      await assert.rejects(filesystem.lstat(receipt), { code: "ENOENT" }, "C-09 A2: removed receipt is not rewritten after withdrawal");
    }
    assert.equal((await readdir(f.home)).includes("runtime-integration-attempts"), false, "a withdrawn confirmation records no new attempt");
  });
}

/** Every regular file under a directory, for a search of plaintext that must not be there. */
const filesUnder = (root: string): string[] => readdirSync(root, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? filesUnder(join(root, entry.name)) : entry.isFile() ? [join(root, entry.name)] : []);

test("D0071-04 S-mcp-client-credentials explicit connect seals a private credential in the secret store; failure and removal revoke it with the config; stale rollback preserves a newer registration", async t => {
  const f = await fixture(t), runtime = f.service(), client = "runtime:codex";
  const plan = await runtime.prepare("codex", "connect");
  assert.equal(hasMcpClientCredential(f.home, client), false, "preview is read-only");
  assert.ok(plan.changes.some(change => change.kind === "client_credential"));
  const declined = await runtime.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "declined" });
  assert.equal(declined.status, "declined"); assert.equal(hasMcpClientCredential(f.home, client), false);
  assert.equal((await runtime.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "confirmed" })).status, "connected");
  const ref = mcpClientCredentialRef(client), original = readExistingSecret(f.home, ref)!, { secret } = JSON.parse(original) as { secret: string };
  assert.ok(createMcpClientProof(f.home, client, f.home, null).startsWith("mcp1."), "the connected client can prove who it is");
  // C-02: the credential is a sealed entry of the secret store, never plaintext anywhere in the Home or the Runtime's config.
  assert.equal(statSync(join(f.home, "config", "mcp-client-credentials"), { throwIfNoEntry: false }), undefined);
  for (const file of [...filesUnder(f.home), f.config]) assert.equal(readFileSync(file).includes(secret), false, file);
  assert.equal((await filesystem.stat(join(f.home, "security", "secrets.json"))).mode & 0o777, 0o600);
  createLazyFileSecretStore(f.home).delete(ref);
  assert.equal((await runtime.detect("codex")).connection_state, "needs_repair");
  // An installation that fails midway takes the credential entry back with the Runtime's config: no orphan entry is left behind.
  const configBefore = await readFile(f.config, "utf8"), failed = f.service(() => false), repair = await failed.prepare("codex", "connect");
  assert.ok(repair.changes.some(change => change.kind === "client_credential" && change.target_path === join(f.home, "security", "secrets.json")));
  assert.equal((await failed.confirm({ runtime_id: "codex", plan_id: repair.plan_id, decision: "confirmed" })).status, "rolled_back");
  assert.equal(hasMcpClientCredential(f.home, client), false);
  assert.equal(readExistingSecret(f.home, ref), null, "no orphan credential entry");
  assert.equal(await readFile(f.config, "utf8"), configBefore, "the Runtime's config is back as it was");
  const fresh = await runtime.prepare("codex", "connect");
  assert.equal((await runtime.confirm({ runtime_id: "codex", plan_id: fresh.plan_id, decision: "confirmed" })).status, "connected");
  const removing = await runtime.prepare("codex", "remove");
  assert.equal((await runtime.confirm({ runtime_id: "codex", plan_id: removing.plan_id, decision: "confirmed" })).status, "removed");
  assert.throws(() => createMcpClientProof(f.home, client, f.home, null), { code: "actions.connection_required" });
  assert.equal(readExistingSecret(f.home, ref), null, "removal deletes the credential entry");
  let cancelled = false;
  const cancelling = f.service(() => { cancelled = true; return true; }), cancellationPlan = await cancelling.prepare("codex", "connect");
  await assert.rejects(cancelling.confirm({ runtime_id: "codex", plan_id: cancellationPlan.plan_id, decision: "confirmed" }, () => {
    if (cancelled) throw new Error("withdrawn fixture");
  }), /withdrawn fixture/);
  // User 2026-12-08 A2 ruling (strict C-09 zero-write): withdrawal performs zero post-withdrawal credential rollback writes.
  assert.equal(hasMcpClientCredential(f.home, client), true, "C-09 A2: withdrawal leaves pre-withdrawal credential untouched with zero rollback write");
  changeMcpClientCredential(f.home, client, "remove");
  const first = changeMcpClientCredential(f.home, client, "connect"); changeMcpClientCredential(f.home, client, "remove");
  changeMcpClientCredential(f.home, client, "connect"); const newer = readExistingSecret(f.home, ref);
  assert.equal(first.rollback(), false); assert.equal(readExistingSecret(f.home, ref), newer);
});

// Batch 44 (PEQ-14): the v1 baseline receipt carries only MCP config ownership (no goal-advance Skill fields). Clean v1 receipts are
// accepted, while receipts carrying retired skill_path/skill_target fields or a foreign owner are refused without touching files or symlinks.
test("PEQ-14 runtime integration accepts clean v1 receipts and refuses receipts carrying retired goal-advance fields or foreign owners", async t => {
  const f = await fixture(t);
  const userHome = join(f.directory, "user"), receipts = join(f.home, "runtime-integrations");
  const target = join(f.home, "releases", "molis-work-old", "skills", "goal-advance");
  await Promise.all([mkdir(target, { recursive: true }), mkdir(receipts, { recursive: true }),
    mkdir(join(userHome, ".grok", "skills"), { recursive: true })]);
  const clean = { schema_version: 1, owner: "molis-work-runtime-integration-v1", runtime_id: "codex",
    config_path: f.config, config_entry_fingerprint: "fingerprint-codex", connected_at: "2026-11-01T00:00:00.000Z" };
  const legacySkill = join(userHome, ".codex", "skills", "goal-advance");
  await symlink(target, legacySkill, "dir");
  const legacyText = JSON.stringify({ ...clean, runtime_id: "claude-code", config_path: join(userHome, ".claude.json"),
    skill_path: legacySkill, skill_target: target });
  const foreignText = JSON.stringify({ ...clean, runtime_id: "grok-build", owner: "someone-else" });
  await writeFile(join(receipts, "codex.json"), JSON.stringify(clean));
  await writeFile(join(receipts, "claude-code.json"), legacyText);
  await writeFile(join(receipts, "grok-build.json"), foreignText);

  const runtime = hostInstaller.runtimeIntegrations({ homeDirectory: f.home, userHomeDirectory: userHome,
    runtimeExecutables: { codex: f.launcher, "claude-code": f.launcher, "grok-build": f.launcher }, validateConnection: () => true });
  assert.equal((await runtime.prepare("codex", "remove")).runtime_id, "codex");
  await assert.rejects(runtime.prepare("claude-code", "remove"), { code: "installer.receipt_invalid" });
  await assert.rejects(runtime.prepare("grok-build", "remove"), { code: "installer.receipt_invalid" });
  assert.deepEqual(JSON.parse(await readFile(join(receipts, "codex.json"), "utf8")), clean);
  assert.equal(await readFile(join(receipts, "claude-code.json"), "utf8"), legacyText, "a receipt with retired skill fields is refused and preserved byte for byte");
  assert.equal(await readlink(legacySkill), target, "refusing the receipt does not touch symlinks");
  assert.equal(await readFile(join(receipts, "grok-build.json"), "utf8"), foreignText, "a foreign receipt is refused and preserved byte for byte");
  await assert.doesNotReject(filesystem.stat(target));
});

test("a removal preview lists only existing entries, and a later registration needs a new preview", async t => {
  const f = await fixture(t), runtime = f.service(), client = "runtime:codex";
  const connect = await runtime.prepare("codex", "connect");
  const confirm = (plan_id: string) => runtime.confirm({ runtime_id: "codex", plan_id, decision: "confirmed" });
  assert.equal((await confirm(connect.plan_id)).status, "connected");
  const owned = await runtime.prepare("codex", "remove");
  assert.ok(owned.changes.some(change => change.kind === "client_credential"));
  changeMcpClientCredential(f.home, client, "remove");
  const missing = await runtime.prepare("codex", "remove");
  assert.equal(missing.status, "ready");
  assert.deepEqual(missing.changes.map(change => change.kind), ["runtime_config", "ownership_receipt"]);
  assert.notEqual(missing.plan_id, owned.plan_id);
  const config = await readFile(f.config, "utf8");
  changeMcpClientCredential(f.home, client, "connect");
  assert.equal((await confirm(missing.plan_id)).status, "stale");
  assert.equal(hasMcpClientCredential(f.home, client), true);
  assert.equal(await readFile(f.config, "utf8"), config);
  changeMcpClientCredential(f.home, client, "remove");
  const current = await runtime.prepare("codex", "remove");
  assert.equal((await confirm(current.plan_id)).status, "removed");
  assert.equal(hasMcpClientCredential(f.home, client), false);
});
