import assert from "node:assert/strict";
import { pageText } from "./fixtures/page-text.js";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import type { SupportedRuntimeId } from "@molis-ai/molis-work-contracts/platform/app-host";
import { readRuntimeConfigBackup, type RuntimeIntegrationService, type RuntimeIntegrationServiceOptions } from "@molis-ai/molis-work-service-installer";
import { hostInstaller, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { validateMolisWorkMcpLauncher } from "@molis-ai/molis-work-app-mcp";
import { RUNTIME_DISPLAY_NAMES, SUPPORTED_RUNTIME_IDS } from "@molis-ai/molis-work-contracts/platform/app-host";
import { runtimeContextHostFromEnvironment } from "../apps/desktop/launchers/mcp/server.js";

interface Fixture {
  directory: string;
  home: string;
  userHome: string;
  release: string;
  launcher: string;
  executables: Record<SupportedRuntimeId, string>;
}

async function withFixture<T>(run: (fixture: Fixture) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-runtime-integration-"));
  try {
    const home = join(directory, "molis-work-home");
    await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
    const userHome = join(directory, "user-home");
    const release = join(home, "releases", "molis-work-test");
    const launcher = join(home, "bin", "molis-work-mcp");
    const codex = join(directory, "bin", "codex");
    const claude = join(directory, "bin", "claude");
    const opencode = join(directory, "bin", "opencode");
    const pi = join(directory, "bin", "pi");
    const grok = join(directory, "bin", "grok");
    await Promise.all([
      mkdir(join(home, "config"), { recursive: true }),
      mkdir(release, { recursive: true }),
      mkdir(join(home, "bin"), { recursive: true }),
      mkdir(join(directory, "bin"), { recursive: true }),
      mkdir(userHome, { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(home, "config", "installation.json"), `${JSON.stringify({
        schema_version: 1,
        installer: "molis-work-home-install-v1",
        version: "test",
        release_path: "releases/molis-work-test",
        content_digest: "a".repeat(64), updated_at: "2026-01-01T00:00:00.000Z",
      }, null, 2)}\n`),
      writeFile(join(release, "release.json"), JSON.stringify({ schema_version: 1, installer: "molis-work-home-install-v1",
        version: "test", dependencies: "embedded", content_digest: "a".repeat(64), created_at: "2026-01-01T00:00:00.000Z" })),
      writeFile(launcher, "#!/bin/sh\nexit 0\n", { mode: 0o755 }),
      writeFile(codex, "#!/bin/sh\nexit 0\n", { mode: 0o755 }),
      writeFile(claude, "#!/bin/sh\nexit 0\n", { mode: 0o755 }),
      writeFile(opencode, "#!/bin/sh\nexit 0\n", { mode: 0o755 }),
      writeFile(pi, "#!/bin/sh\nexit 0\n", { mode: 0o755 }),
      writeFile(grok, "#!/bin/sh\nexit 0\n", { mode: 0o755 }),
    ]);
    return await run({
      directory,
      home,
      userHome,
      release,
      launcher,
      executables: { codex, "claude-code": claude, opencode, "pi-agent": pi, "grok-build": grok },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function service(
  fixture: Fixture,
  options: Pick<RuntimeIntegrationServiceOptions, "validateConnection"> = {},
): RuntimeIntegrationService {
  return hostInstaller.runtimeIntegrations({
    homeDirectory: fixture.home,
    userHomeDirectory: fixture.userHome,
    runtimeExecutables: fixture.executables,
    validateConnection: options.validateConnection ?? (() => true),
  });
}

async function pathMissing(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
}

const closedInputLauncher = `#!/bin/sh
exec 0<&-
printf '%s\\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","capabilities":{},"serverInfo":{"name":"closed-input","version":"1"}}}'
sleep 0.2
`;

const shellArgument = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

async function waitForLauncherDone(path: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (await pathMissing(path)) {
    if (Date.now() >= deadline) throw new Error("the owned short-lived launcher did not finish");
    await new Promise<void>(resolve => setTimeout(resolve, 20));
  }
}

test("CI-MCP-PIPE-01 a real closed launcher input returns false without an unhandled parent pipe error", async () => {
  await withFixture(async fixture => {
    await writeFile(fixture.launcher, closedInputLauncher, { mode: 0o755 });
    assert.equal(await validateMolisWorkMcpLauncher({ runtime_id: "codex", launcher_path: fixture.launcher,
      home_directory: fixture.home, plan_id: "closed-input" }), false);
    // This assertion runs in the same parent after the asynchronous EPIPE was absorbed.
    assert.match(await readFile(join(fixture.release, "release.json"), "utf8"), /"version":"test"/);
  });
});

test("QRF-09 a protocol refusal settles immediately at the matching handshake step", { timeout: 8000 }, async () => {
  await withFixture(async fixture => {
    for (const [id, step] of [[1, "initialize"], [2, "tools/list"]] as const) {
      const reply = JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message: "sign in" } });
      const script = join(fixture.directory, "refuse-" + id + ".mjs");
      await writeFile(script, `import {createInterface} from "node:readline";
for await (const line of createInterface({input:process.stdin})) {
  const req=JSON.parse(line);
  if (req.id===${id}) console.log(${JSON.stringify(reply)});
  else if(req.id===1) console.log(JSON.stringify({jsonrpc:"2.0",id:1,result:{protocolVersion:"2024-11-05"}}));
}`);
      await writeFile(fixture.launcher, `#!/bin/sh\nexec ${shellArgument(process.execPath)} ${shellArgument(script)}\n`, { mode: 0o755 });
      const errors: [string, number][] = [];
      const result = await validateMolisWorkMcpLauncher({ runtime_id: "codex", launcher_path: fixture.launcher,
        home_directory: fixture.home, plan_id: "denied", onProtocolError: (method, code) => errors.push([method, code]) });
      assert.equal(result, false);
      assert.deepEqual(errors, [[step, -32603]]);
    }
  });
});

test("CI-MCP-PIPE-01 a settled failure ignores a later initialize reply in the same real stdout chunk", async () => {
  await withFixture(async fixture => {
    const methods = join(fixture.directory, "stdin-methods"), done = join(fixture.directory, "launcher-done");
    const script = join(fixture.directory, "queued-launcher.mjs");
    await writeFile(script, `import { appendFileSync, writeFileSync } from "node:fs";
const methods = ${JSON.stringify(methods)}, done = ${JSON.stringify(done)};
let input = "", replied = false;
// Only this fixture delays SIGTERM, for 250ms, so a forbidden extra write is observable before its own exit.
process.on("SIGTERM", () => {});
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
  input += chunk;
  while (input.includes("\\n")) {
    const at = input.indexOf("\\n"), line = input.slice(0, at); input = input.slice(at + 1);
    appendFileSync(methods, JSON.parse(line).method + "\\n");
    if (!replied) {
      replied = true;
      process.stdout.write('not-json\\n{"jsonrpc":"2.0","id":1,"result":{}}\\n');
      setTimeout(() => { writeFileSync(done, "done"); process.exit(0); }, 250);
    }
  }
});
setTimeout(() => { writeFileSync(done, "no-initialize"); process.exit(1); }, 1500).unref();
`);
    await writeFile(fixture.launcher, `#!/bin/sh\nexec ${shellArgument(process.execPath)} ${shellArgument(script)}\n`, { mode: 0o755 });
    assert.equal(await validateMolisWorkMcpLauncher({ runtime_id: "codex", launcher_path: fixture.launcher,
      home_directory: fixture.home, plan_id: "queued-reply" }), false);
    await waitForLauncherDone(done);
    assert.equal(await readFile(done, "utf8"), "done");
    assert.deepEqual((await readFile(methods, "utf8")).trim().split("\n"), ["initialize"], "after finish(false), the queued id=1 must not trigger tools/list");
  });
});

test("CI-MCP-PIPE-02 real default validation rolls a closed pipe back to exact config and existing receipt, then reconnects", async () => {
  await withFixture(async fixture => {
    const config = join(fixture.userHome, ".codex", "config.toml"), skill = join(fixture.userHome, ".codex", "skills", "goal-advance");
    const receipt = join(fixture.home, "runtime-integrations", "codex.json"), unrelated = join(fixture.userHome, ".claude.json");
    await mkdir(join(fixture.userHome, ".codex"), { recursive: true });
    await writeFile(config, 'model = "gpt-test"\n[mcp_servers.other]\ncommand = "other-mcp"\n');
    await writeFile(unrelated, '{"privateNote":"KEEP-CLAUDE","mcpServers":{}}\n');
    const server = fileURLToPath(new URL("../dist/mcp/server.js", import.meta.url));
    const available = `#!/bin/sh\nexec ${shellArgument(process.execPath)} ${shellArgument(server)}\n`;
    await writeFile(fixture.launcher, available, { mode: 0o755 });
    // The production default validator is essential; service() above normally injects a successful stand-in.
    const integration = hostInstaller.runtimeIntegrations({ homeDirectory: fixture.home,
      userHomeDirectory: fixture.userHome, runtimeExecutables: fixture.executables });
    const initial = await integration.prepare("codex", "connect");
    assert.equal((await integration.confirm({ runtime_id: "codex", plan_id: initial.plan_id, decision: "confirmed" })).status, "connected");
    const connectedConfig = await readFile(config, "utf8"), stanza = connectedConfig.indexOf("[mcp_servers.molis-work]");
    assert.ok(stanza > 0);
    await writeFile(config, connectedConfig.slice(0, stanza));
    const beforeConfig = await readFile(config), beforeReceipt = await readFile(receipt), beforeUnrelated = await readFile(unrelated);
    await writeFile(fixture.launcher, closedInputLauncher, { mode: 0o755 });
    const repair = await integration.prepare("codex", "connect");
    assert.equal(repair.status, "ready", "the fixture's missing stanza forces actual validation rather than already_connected");
    const refused = await integration.confirm({ runtime_id: "codex", plan_id: repair.plan_id, decision: "confirmed" });
    assert.equal(refused.status, "rolled_back");
    assert.deepEqual(await readFile(config), beforeConfig);
    assert.deepEqual(await readFile(receipt), beforeReceipt, "failed validation writes no new successful connection receipt");
    assert.deepEqual(await readFile(unrelated), beforeUnrelated);
    assert.equal(await pathMissing(skill), true, "no goal-advance link is written (PEQ-14)");
    await writeFile(fixture.launcher, available, { mode: 0o755 });
    const retry = await integration.prepare("codex", "connect");
    assert.equal((await integration.confirm({ runtime_id: "codex", plan_id: retry.plan_id, decision: "confirmed" })).status, "connected");
    assert.equal(await pathMissing(skill), true, "connecting writes no goal-advance link (PEQ-14)");
    assert.match(await readFile(config, "utf8"), /\[mcp_servers\.molis-work\]/);
    assert.match(await readFile(config, "utf8"), /\[mcp_servers\.other\]\ncommand = "other-mcp"/);
    assert.deepEqual(await readFile(unrelated), beforeUnrelated);
  });
});

test("default integration validation uses the real MCP launcher and rolls back an exited launcher", async () => {
  await withFixture(async (fixture) => {
    const serverPath = fileURLToPath(new URL("../dist/mcp/server.js", import.meta.url));
    await writeFile(fixture.launcher, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(serverPath)}\n`, { mode: 0o755 });
    const integration = hostInstaller.runtimeIntegrations({ homeDirectory: fixture.home,
      userHomeDirectory: fixture.userHome, runtimeExecutables: fixture.executables });
    const plan = await integration.prepare("codex", "connect");
    const result = await integration.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "confirmed" });
    assert.equal(result.status, "connected", result.message);
    const codexConfig = await readFile(join(fixture.userHome, ".codex", "config.toml"), "utf8");
    assert.match(codexConfig, /\[mcp_servers.molis-work\]/);
    assert.equal(await pathMissing(join(fixture.userHome, ".codex", "skills", "goal-advance")), true, "PEQ-14: no goal-advance link");

    await writeFile(fixture.launcher, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const failedPlan = await integration.prepare("claude-code", "connect");
    const failed = await integration.confirm({ runtime_id: "claude-code", plan_id: failedPlan.plan_id, decision: "confirmed" });
    assert.equal(failed.status, "rolled_back");
    assert.equal(await pathMissing(join(fixture.userHome, ".claude.json")), true);
    assert.equal(await pathMissing(join(fixture.userHome, ".claude", "skills", "goal-advance")), true);
    assert.equal(await readFile(join(fixture.userHome, ".codex", "config.toml"), "utf8"), codexConfig,
      "a failed integration for another Runtime cannot revert the successful one");
  });
});

test("detect and prepare are read-only and public plans never expose the user's full config", async () => {
  await withFixture(async (fixture) => {
    const codexConfig = join(fixture.userHome, ".codex", "config.toml");
    const claudeConfig = join(fixture.userHome, ".claude.json");
    await mkdir(join(fixture.userHome, ".codex"), { recursive: true });
    await writeFile(codexConfig, 'model = "gpt-test"\nprivate_note = "DO-NOT-LEAK-CODEX"\n');
    await writeFile(claudeConfig, '{\n  "privateNote": "DO-NOT-LEAK-CLAUDE",\n  "mcpServers": {}\n}\n');
    const beforeCodex = await readFile(codexConfig, "utf8");
    const beforeClaude = await readFile(claudeConfig, "utf8");
    const integration = service(fixture);

    const detections = await integration.detectAll();
    assert.deepEqual(detections.map((item) => [item.runtime_id, item.connection_state]), [
      ["codex", "not_connected"],
      ["claude-code", "not_connected"],
      ["opencode", "not_connected"],
      ["pi-agent", "not_connected"],
      ["grok-build", "not_connected"],
    ]);
    const codexPlan = await integration.prepare("codex", "connect");
    const claudePlan = await integration.prepare("claude-code", "connect");
    assert.equal(codexPlan.status, "ready");
    assert.equal(claudePlan.status, "ready");
    assert.match(codexPlan.changes[0].after, /MOLIS_WORK_RUNTIME_ID/);
    assert.match(claudePlan.changes[0].after, /molis-work-mcp/);
    assert.deepEqual(codexPlan.restart_instructions, [
      pageText("zh")("workbench.installer.restart.new-session", { tool: codexPlan.display_name }),
      pageText("zh")("workbench.installer.restart.continue-prompt"),
    ]);
    assert.doesNotMatch(codexPlan.restart_instructions.join("\n"), /设为这个目录的默认项目/);
    const publicPlans = JSON.stringify([codexPlan, claudePlan]);
    assert.doesNotMatch(publicPlans, /DO-NOT-LEAK/);
    assert.doesNotMatch(publicPlans, /private_note|privateNote/);
    assert.equal(await readFile(codexConfig, "utf8"), beforeCodex);
    assert.equal(await readFile(claudeConfig, "utf8"), beforeClaude);
    assert.equal(await pathMissing(join(fixture.home, "runtime-integrations")), true);
  });
});

test("runtime integration follows the registered Codex and OpenCode roots from detection through removal", async () => {
  await withFixture(async fixture => {
    const configEnvironment = { CODEX_HOME: join(fixture.directory, "my codex"), XDG_CONFIG_HOME: join(fixture.directory, "xdg") };
    const options = { homeDirectory: fixture.home, userHomeDirectory: fixture.userHome,
      runtimeExecutables: { codex: null, opencode: null }, validateConnection: () => true };
    const integration = hostInstaller.runtimeIntegrations({ ...options, configEnvironment });
    const relative = hostInstaller.runtimeIntegrations({ ...options, configEnvironment: { CODEX_HOME: "./codex", XDG_CONFIG_HOME: "other" } });
    for (const [id, config, fallback, original] of [
      ["codex", join(configEnvironment.CODEX_HOME, "config.toml"), join(fixture.userHome, ".codex", "config.toml"), 'model = "keep"\n'],
      ["opencode", join(configEnvironment.XDG_CONFIG_HOME, "opencode", "opencode.json"), join(fixture.userHome, ".config", "opencode", "opencode.json"), '{"model":"keep"}\n'],
    ] as const) {
      await mkdir(dirname(fallback), { recursive: true });
      await writeFile(fallback, original);
      assert.equal((await relative.detect(id)).config_path, fallback);
      assert.equal((await integration.detect(id)).connection_state, "not_detected");
      await mkdir(dirname(config), { recursive: true });
      await writeFile(config, original);
      const detection = await integration.detect(id);
      assert.equal(detection.config_path, config);
      assert.equal(detection.connection_state, "not_connected");
      const plan = await integration.prepare(id, "connect");
      assert.equal(plan.changes.find(change => change.kind === "runtime_config")?.target_path, config);
      assert.equal(await readFile(config, "utf8"), original);
      configEnvironment[id === "codex" ? "CODEX_HOME" : "XDG_CONFIG_HOME"] = fixture.userHome;
      const connected = await integration.confirm({ runtime_id: id, plan_id: plan.plan_id, decision: "confirmed" });
      assert.equal(connected.status, "connected");
      assert.equal((await readRuntimeConfigBackup(fixture.home, id, plan.plan_id)).contents, original);
      assert.match(await readFile(config, "utf8"), /molis-work/);
      assert.equal(await readFile(fallback, "utf8"), original);
      const remove = await integration.prepare(id, "remove");
      assert.equal(remove.changes.find(change => change.kind === "runtime_config")?.target_path, config);
      assert.equal((await integration.confirm({ runtime_id: id, plan_id: remove.plan_id, decision: "confirmed" })).status, "removed");
      const remaining = await readFile(config, "utf8");
      assert.match(remaining, /keep/);
      assert.doesNotMatch(remaining, /molis-work/);
      assert.equal(await readFile(fallback, "utf8"), original);
    }
  });
});

test("M14: a copied configuration needs confirmation at its new location, and the old removal loses ownership", async () => {
  await withFixture(async fixture => {
    const first = join(fixture.directory, "first"), second = join(fixture.directory, "second");
    const options = { homeDirectory: fixture.home, userHomeDirectory: fixture.userHome, runtimeExecutables: { codex: null } };
    const old = hostInstaller.runtimeIntegrations({ ...options, configEnvironment: { CODEX_HOME: first }, validateConnection: () => true });
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const moved = hostInstaller.runtimeIntegrations({ ...options, configEnvironment: { CODEX_HOME: second },
      validateConnection: async () => { entered.resolve(); await release.promise; return true; } });
    const confirm = (service: RuntimeIntegrationService, plan: { plan_id: string }) =>
      service.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "confirmed" });
    const a = join(first, "config.toml"), b = join(second, "config.toml");
    const receipt = join(fixture.home, "runtime-integrations", "codex.json");
    await mkdir(first);
    await writeFile(a, 'model = "keep"\n');
    assert.equal((await confirm(old, await old.prepare("codex", "connect"))).status, "connected");
    const removeA = await old.prepare("codex", "remove");
    const installed = await readFile(a), previous = await readFile(receipt);
    await mkdir(second);
    await writeFile(b, installed);
    assert.equal((await moved.detect("codex")).connection_state, "needs_repair");
    assert.equal((await moved.prepare("codex", "remove")).status, "conflict");
    const plan = await moved.prepare("codex", "connect");
    assert.equal(plan.status, "ready");
    assert.deepEqual(plan.changes.map(change => change.kind), ["ownership_receipt"]);
    assert.ok(plan.changes[0].after.includes(b));
    assert.deepEqual(await readFile(receipt), previous);
    assert.deepEqual(await readFile(b), installed);
    const repairing = confirm(moved, plan);
    await Promise.race([entered.promise, repairing]);
    const removing = confirm(old, removeA);
    release.resolve();
    assert.equal((await repairing).status, "connected");
    assert.equal((await removing).status, "stale");
    assert.equal((await confirm(moved, plan)).status, "already_connected");
    assert.equal((await moved.detect("codex")).connection_state, "connected");
    assert.equal((await old.detect("codex")).connection_state, "needs_repair");
    assert.deepEqual(await readFile(b), installed);
    assert.equal(JSON.parse(await readFile(receipt, "utf8")).config_path, b);
    assert.equal((await confirm(moved, await moved.prepare("codex", "remove"))).status, "removed");
    assert.doesNotMatch(await readFile(b, "utf8"), /molis-work/);
    assert.match(await readFile(b, "utf8"), /keep/);
    assert.deepEqual(await readFile(a), installed);
  });
});

test("Codex App user data is sufficient detection when no codex CLI is on PATH", async () => {
  await withFixture(async (fixture) => {
    await mkdir(join(fixture.userHome, ".codex"), { recursive: true });
    const integration = hostInstaller.runtimeIntegrations({
      homeDirectory: fixture.home,
      userHomeDirectory: fixture.userHome,
      runtimeExecutables: { codex: null, "claude-code": null, opencode: null, "pi-agent": null, "grok-build": null },
      validateConnection: () => true,
    });

    const codex = await integration.detect("codex");
    assert.equal(codex.executable_path, null);
    assert.equal(codex.connection_state, "not_connected");
    assert.equal((await integration.prepare("codex", "connect")).status, "ready");
    assert.equal((await integration.detect("claude-code")).connection_state, "not_detected");
  });
});

test("C-06 a Runtime is found only in an absolute PATH entry: one in a relative entry, resolved against the Host's working directory, is not", async () => {
  await withFixture(async (fixture) => {
    const detect = (pathEnvironment: string) => hostInstaller.runtimeIntegrations({ homeDirectory: fixture.home, userHomeDirectory: fixture.userHome,
      pathEnvironment, validateConnection: () => true }).detect("claude-code");
    const previous = process.cwd();
    process.chdir(fixture.directory);
    try {
      // `bin` here is the fixture's own `bin`, where `claude` is: a shell would find it through each of these entries.
      for (const relative of ["bin", "./bin", `.${sep}bin`]) assert.equal((await detect(relative)).executable_path, null, relative);
      assert.equal((await detect(`bin${delimiter}${join(fixture.directory, "bin")}`)).executable_path, fixture.executables["claude-code"]);
    } finally {
      process.chdir(previous);
    }
  });
});

test("IMETA-04 remove is already complete when program artifacts are gone and unrelated Runtime config remains", async () => {
  await withFixture(async (fixture) => {
    await mkdir(join(fixture.userHome, ".codex"), { recursive: true });
    await writeFile(join(fixture.userHome, ".codex", "config.toml"), 'model = "keep-me"\n');
    await writeFile(join(fixture.userHome, ".claude.json"), '{"mcpServers":{"other":{"command":"keep-me"}}}\n');
    await rm(fixture.home, { recursive: true, force: true });

    const integration = service(fixture);
    assert.equal((await integration.prepare("codex", "remove")).status, "no_change");
    assert.equal((await integration.prepare("claude-code", "remove")).status, "no_change");
    assert.match(await readFile(join(fixture.userHome, ".codex", "config.toml"), "utf8"), /keep-me/);
    assert.match(await readFile(join(fixture.userHome, ".claude.json"), "utf8"), /keep-me/);
  });
});

test("IMETA-04 unsupported installation or referenced release refuses Runtime connection before and after preview without writes", async () => {
  await withFixture(async fixture => {
    const config = join(fixture.userHome, ".codex", "config.toml"), skill = join(fixture.userHome, ".codex", "skills", "goal-advance");
    await mkdir(join(fixture.userHome, ".codex"), { recursive: true }); await writeFile(config, 'model = "kept"\n');
    const installationPath = join(fixture.home, "config", "installation.json"), releasePath = join(fixture.release, "release.json");
    const installationText = await readFile(installationPath, "utf8"), releaseText = await readFile(releasePath, "utf8");
    const installation = JSON.parse(installationText), release = JSON.parse(releaseText);
    for (const [target, metadata] of [
      [installationPath, { ...installation, schema_version: 4 }], [releasePath, { ...release, schema_version: 4 }],
      [releasePath, { schema_version: 1, installer: "molis-work-home-install-v1", version: "test", source_directory: fixture.directory, created_at: release.created_at }],
      [releasePath, { ...release, content_digest: "f".repeat(64) }],
    ] as const) for (const afterPreview of [false, true]) {
      let validations = 0;
      const integration = service(fixture, { validateConnection() { validations++; return true; } });
      const prepared = afterPreview ? await integration.prepare("codex", "connect") : null;
      if (prepared) assert.equal(prepared.status, "ready");
      await writeFile(target, JSON.stringify(metadata));
      try {
        const before = (await readdir(fixture.home, { recursive: true })).sort();
        const plan = prepared ?? await integration.prepare("codex", "connect");
        if (!afterPreview) assert.equal(plan.status, "unavailable");
        const result = await integration.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "confirmed" });
        assert.equal(result.status, "unavailable"); assert.equal(validations, 0);
        assert.equal(await readFile(config, "utf8"), 'model = "kept"\n');
        assert.equal(await pathMissing(skill), true);
        assert.deepEqual((await readdir(fixture.home, { recursive: true })).sort(), before, "no receipt, attempt or backup is written");
      } finally { await writeFile(installationPath, installationText); await writeFile(releasePath, releaseText); }
    }
    const connected = service(fixture);
    const first = await connected.prepare("codex", "connect");
    assert.equal((await connected.confirm({ runtime_id: "codex", plan_id: first.plan_id, decision: "confirmed" })).status, "connected");
    const repeat = await connected.prepare("codex", "connect"); assert.equal(repeat.status, "no_change");
    const beforeConfig = await readFile(config), receiptPath = join(fixture.home, "runtime-integrations", "codex.json");
    const beforeReceipt = await readFile(receiptPath);
    await writeFile(releasePath, JSON.stringify({ ...release, schema_version: 4 }));
    assert.equal((await connected.confirm({ runtime_id: "codex", plan_id: repeat.plan_id, decision: "confirmed" })).status, "unavailable");
    assert.deepEqual(await readFile(config), beforeConfig); assert.deepEqual(await readFile(receiptPath), beforeReceipt);
    const remove = await connected.prepare("codex", "remove");
    assert.equal((await connected.confirm({ runtime_id: "codex", plan_id: remove.plan_id, decision: "confirmed" })).status, "removed",
      "a valid ownership receipt still permits safe removal when installation metadata is unsupported");
  });
});

test("Codex first and repeated connection preserve unrelated TOML and create a backup and receipt", async () => {
  await withFixture(async (fixture) => {
    const config = join(fixture.userHome, ".codex", "config.toml");
    await mkdir(join(fixture.userHome, ".codex"), { recursive: true });
    const before = [
      'model = "gpt-test"',
      'private_note = "KEEP-ME"',
      "",
      "[mcp_servers.other]",
      'command = "other-mcp"',
      "",
    ].join("\n");
    await writeFile(config, before);
    const integration = service(fixture);
    const plan = await integration.prepare("codex", "connect");
    const result = await integration.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "confirmed" });

    assert.equal(result.status, "connected");
    assert.ok(result.backup_path);
    assert.equal((await readRuntimeConfigBackup(fixture.home, result.runtime_id, result.plan_id)).contents, before);
    const after = await readFile(config, "utf8");
    assert.match(after, /private_note = "KEEP-ME"/);
    assert.match(after, /\[mcp_servers\.other\][\s\S]*command = "other-mcp"/);
    assert.match(after, /\[mcp_servers\.molis-work\]/);
    assert.match(after, new RegExp(fixture.launcher.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.doesNotMatch(after, /env_vars\s*=|CODEX_THREAD_ID|MOLIS_WORK_WORK_CONTEXT_ID/);
    assert.equal(await pathMissing(join(fixture.userHome, ".codex", "skills", "goal-advance")), true, "PEQ-14: no goal-advance link");
    const receipt = await readFile(join(fixture.home, "runtime-integrations", "codex.json"), "utf8");
    assert.match(receipt, /molis-work-runtime-integration-v1/);
    assert.doesNotMatch(receipt, /KEEP-ME/);

    const replay = await integration.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "confirmed" });
    assert.equal(replay.status, "already_connected");
    assert.equal(await readFile(config, "utf8"), after);
    const freshPlan = await integration.prepare("codex", "connect");
    assert.equal(freshPlan.status, "no_change");
    assert.equal((await integration.detect("codex")).connection_state, "connected");
  });
});

test("a person's comments above the table after ours are theirs: they neither ask for a repair nor go with a repair or a removal", async () => {
  await withFixture(async fixture => {
    for (const [runtime, directory] of [["codex", ".codex"], ["grok-build", ".grok"]] as const) {
      const config = join(fixture.userHome, directory, "config.toml"), integration = service(fixture);
      const run = async (action: "connect" | "remove") => {
        const plan = await integration.prepare(runtime, action);
        assert.equal(plan.status, "ready", `${runtime} ${action}: ${plan.message}`);
        return (await integration.confirm({ runtime_id: runtime, plan_id: plan.plan_id, decision: "confirmed" })).status;
      };
      await mkdir(join(fixture.userHome, directory), { recursive: true });
      await writeFile(config, 'model = "keep"\n\n');
      assert.equal(await run("connect"), "connected");
      const theirs = "\n# my own GitHub server, do not remove\n\n  # token lives in 1Password\n[mcp_servers.github]\ncommand = \"gh-mcp\" # mine\n\n# last words\n";
      const connected = await readFile(config, "utf8") + theirs;
      await writeFile(config, connected);
      assert.equal((await integration.detect(runtime)).connection_state, "connected", `${runtime}: nothing of ours changed`);

      // A repair rewrites our own keys and leaves every byte of theirs.
      await writeFile(config, connected.replace(/^command = .*$/mu, 'command = "/old/molis-work-mcp"'));
      assert.equal((await integration.detect(runtime)).connection_state, "needs_repair");
      assert.equal(await run("connect"), "connected");
      assert.equal(await readFile(config, "utf8"), connected);

      assert.equal(await run("remove"), "removed");
      assert.equal(await readFile(config, "utf8"), 'model = "keep"\n\n' + theirs);
    }
  });
});

test("Codex connection replaces the old static project DB integration instead of preserving a second path", async () => {
  await withFixture(async (fixture) => {
    const config = join(fixture.userHome, ".codex", "config.toml");
    await mkdir(join(fixture.userHome, ".codex"), { recursive: true });
    await writeFile(config, [
      'model = "gpt-test"',
      "",
      "[mcp_servers.molis-work]",
      'command = "node"',
      'args = ["/old/source/dist/mcp/server.js"]',
      "",
      "[mcp_servers.molis-work.env]",
      'MOLIS_WORK_DATABASE = "/old/project.db"',
      'MOLIS_WORK_PROJECT_ID = "old-board"',
      "",
    ].join("\n"));
    const integration = service(fixture);
    assert.equal((await integration.detect("codex")).connection_state, "needs_repair");
    const plan = await integration.prepare("codex", "connect");
    assert.equal(plan.status, "ready");
    const result = await integration.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "confirmed" });
    assert.equal(result.status, "connected");
    const after = await readFile(config, "utf8");
    assert.doesNotMatch(after, /MOLIS_WORK_DATABASE|MOLIS_WORK_PROJECT_ID|\/old\/source|\/old\/project/);
    assert.match(after, /MOLIS_WORK_RUNTIME_ID = "codex"/);
    assert.match(after, /model = "gpt-test"/);
  });
});

test("a declined connection explains the alternative in the language used to confirm", async () => {
  await withFixture(async fixture => {
    const integration = service(fixture);
    const plan = await runWithLocale("zh", () => integration.prepare("codex", "connect"));
    const result = await runWithLocale("en", () => integration.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "declined" }));
    assert.equal(result.status, "declined");
    const en = pageText("en");
    assert.equal(result.message, en("workbench.installer.runtime.declined", {
      tool: plan.display_name, alternative: en("workbench.installer.plan.alternative"),
    }));
    assert.ok(await pathMissing(join(fixture.userHome, ".codex", "config.toml")));
  });
});

test("a confirmed connection gives every restart instruction in the current language", async () => {
  await withFixture(async fixture => {
    const integration = service(fixture);
    const plan = await runWithLocale("en", () => integration.prepare("pi-agent", "connect"));
    const result = await runWithLocale("ja", () => integration.confirm({ runtime_id: "pi-agent", plan_id: plan.plan_id, decision: "confirmed" }));
    assert.equal(result.status, "connected");
    const ja = pageText("ja");
    const instructions = [
      ja("workbench.installer.restart.new-session", { tool: plan.display_name }),
      ja("workbench.installer.restart.continue-prompt"),
      ja("workbench.installer.restart.pi-adapter-note"),
    ];
    assert.equal(result.message, ja("workbench.installer.runtime.connected", {
      tool: plan.display_name, instructions: instructions.join(" "),
    }));
    assert.equal((await integration.detect("pi-agent")).connection_state, "connected");
  });
});

test("declined, mismatched, stale, and conflicting plans never overwrite Runtime configuration or Skill", async () => {
  await withFixture(async (fixture) => {
    const config = join(fixture.userHome, ".codex", "config.toml");
    const skill = join(fixture.userHome, ".codex", "skills", "goal-advance");
    await mkdir(join(fixture.userHome, ".codex", "skills"), { recursive: true });
    await writeFile(config, 'model = "gpt-test"\n');
    const integration = service(fixture);
    const plan = await integration.prepare("codex", "connect");
    const before = await readFile(config, "utf8");

    const declined = await integration.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "declined" });
    assert.equal(declined.status, "declined");
    assert.equal(await readFile(config, "utf8"), before);
    assert.equal(await pathMissing(skill), true);

    const mismatched = await integration.confirm({ runtime_id: "claude-code", plan_id: plan.plan_id, decision: "confirmed" });
    assert.equal(mismatched.status, "confirmation_mismatch");
    assert.equal(await readFile(config, "utf8"), before);

    await writeFile(config, 'model = "changed-after-preview"\n');
    const stale = await integration.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "confirmed" });
    assert.equal(stale.status, "stale");
    assert.equal(await readFile(config, "utf8"), 'model = "changed-after-preview"\n');

    // A same-named entry Molis Work did not write (its command names someone else's server); a user file at the old Skill path is left alone too (PEQ-14).
    await writeFile(config, '[mcp_servers.molis-work]\ncommand = "someone-elses-server"\n');
    await writeFile(skill, "user-owned skill\n");
    const conflictPlan = await integration.prepare("codex", "connect");
    assert.equal(conflictPlan.status, "conflict");
    const conflictBefore = await readFile(config, "utf8");
    const key = "workbench.installer.error.config-conflict";
    assert.equal(conflictPlan.message, pageText("zh")(key));
    const conflict = await runWithLocale("ja", () => integration.confirm({ runtime_id: "codex", plan_id: conflictPlan.plan_id, decision: "confirmed" }));
    assert.equal(conflict.status, "conflict");
    assert.equal(conflict.message, pageText("ja")(key));
    assert.equal(await readFile(config, "utf8"), conflictBefore);
    assert.equal(await readFile(skill, "utf8"), "user-owned skill\n");
  });
});

test("failed validation restores Codex config bytes and Skill state", async () => {
  await withFixture(async (fixture) => {
    const config = join(fixture.userHome, ".codex", "config.toml");
    await mkdir(join(fixture.userHome, ".codex"), { recursive: true });
    const before = 'model = "gpt-test"\n';
    await writeFile(config, before);
    const integration = service(fixture, { validateConnection: () => false });
    const plan = await integration.prepare("codex", "connect");
    const result = await integration.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "confirmed" });

    assert.equal(result.status, "rolled_back");
    assert.equal(await readFile(config, "utf8"), before);
    assert.equal(await pathMissing(join(fixture.userHome, ".codex", "skills", "goal-advance")), true);
    assert.equal(await pathMissing(join(fixture.home, "runtime-integrations", "codex.json")), true);
    const attempts = await stat(join(fixture.home, "runtime-integration-attempts"));
    assert.ok(attempts.isDirectory());
    const directory = join(fixture.home, "runtime-integration-attempts");
    const files = await readdir(directory);
    assert.equal(files.length, 1);
    const attempt = JSON.parse(await readFile(join(directory, files[0]!), "utf8"));
    assert.equal(attempt.plan_id, plan.plan_id);
    assert.equal(attempt.status, "rolled_back");
    assert.deepEqual(attempt.error, { code: "installer.installation_invalid", text_key: "workbench.installer.error.validation-failed" });
    assert.equal("message" in attempt, false);
    const zh = pageText("zh");
    assert.equal(result.message, zh("workbench.installer.error.rolled-back", { reason: zh("workbench.installer.error.validation-failed") }));
  });
});

test("N34-MCP-01 default validation allows cold startup beyond ten seconds before initialize and tools-list", async () => {
  await withFixture(async (fixture) => {
    const builtServer = join(process.cwd(), "dist", "mcp", "server.js");
    await writeFile(fixture.launcher, `#!/bin/sh\nsleep 11.2\nexec node ${JSON.stringify(builtServer)}\n`, { mode: 0o755 });
    const integration = hostInstaller.runtimeIntegrations({
      homeDirectory: fixture.home,
      userHomeDirectory: fixture.userHome,
      runtimeExecutables: fixture.executables,
    });
    const plan = await integration.prepare("codex", "connect");
    const result = await integration.confirm({ runtime_id: "codex", plan_id: plan.plan_id, decision: "confirmed" });
    assert.equal(result.status, "connected");
  });
});

for (const runtime_id of ["claude-code", "pi-agent"] as const) {
  test(`${runtime_id} keeps other servers byte for byte on connect and removal`, async () => {
    await withFixture(async fixture => {
      const integration = service(fixture);
      const config = (await integration.detect(runtime_id)).config_path;
      await mkdir(dirname(config), { recursive: true });
      const sibling = '"other" : { "command" : "keep", "id": 9007199254740993 }';
      const original = '{"mcpServers": { ' + sibling + ' }, "theme": "dark"}\n';
      await writeFile(config, original);
      for (const action of ["connect", "remove"] as const) {
        const plan = await integration.prepare(runtime_id, action);
        assert.equal(plan.status, "ready");
        const result = await integration.confirm({ runtime_id, plan_id: plan.plan_id, decision: "confirmed" });
        assert.equal(result.status, action === "connect" ? "connected" : "removed");
        const content = await readFile(config, "utf8");
        assert.ok(content.includes(sibling), content);
        assert.equal(Object.hasOwn(JSON.parse(content).mcpServers, "molis-work"), action === "connect");
      }
    });
  });
}

for (const runtime_id of ["claude-code", "pi-agent", "opencode"] as const) {
  test(`${runtime_id} preserves a non-object server list instead of treating it as empty`, async () => {
    await withFixture(async fixture => {
      const integration = service(fixture);
      const config = (await integration.detect(runtime_id)).config_path;
      await mkdir(dirname(config), { recursive: true });
      const original = JSON.stringify({ [runtime_id === "opencode" ? "mcp" : "mcpServers"]: [{ command: "keep" }] });
      await writeFile(config, original);
      const plan = await integration.prepare(runtime_id, "connect");
      assert.equal(plan.status, "conflict");
      assert.deepEqual(plan.changes, []);
      const invalid = "workbench.installer.error.config-invalid";
      assert.equal(plan.message, pageText("zh")(invalid));
      assert.equal((await integration.detect(runtime_id)).message, plan.message);
      const result = await runWithLocale("ja", () => integration.confirm({ runtime_id, plan_id: plan.plan_id, decision: "confirmed" }));
      assert.equal(result.status, "conflict");
      assert.equal(result.message, pageText("ja")(invalid));
      assert.equal(await readFile(config, "utf8"), original);
    });
  });
}

test("Claude Code connection and removal preserve unrelated JSON and other MCP servers", async () => {
  await withFixture(async (fixture) => {
    const config = join(fixture.userHome, ".claude.json");
    await writeFile(config, `${JSON.stringify({
      privateNote: "KEEP-CLAUDE",
      mcpServers: { other: { type: "stdio", command: "other-mcp", args: [] } },
      projects: { example: { allowed: true } },
    }, null, 2)}\n`);
    const integration = service(fixture);
    const connectPlan = await integration.prepare("claude-code", "connect");
    const connected = await integration.confirm({
      runtime_id: "claude-code",
      plan_id: connectPlan.plan_id,
      decision: "confirmed",
    });
    assert.equal(connected.status, "connected");
    const afterConnect = JSON.parse(await readFile(config, "utf8")) as Record<string, any>;
    assert.equal(afterConnect.privateNote, "KEEP-CLAUDE");
    assert.deepEqual(afterConnect.projects, { example: { allowed: true } });
    assert.equal(afterConnect.mcpServers.other.command, "other-mcp");
    assert.equal(afterConnect.mcpServers["molis-work"].command, fixture.launcher);
    assert.equal(afterConnect.mcpServers["molis-work"].env.MOLIS_WORK_RUNTIME_ID, "claude-code");

    const removePlan = await integration.prepare("claude-code", "remove");
    assert.equal(removePlan.status, "ready");
    const removed = await integration.confirm({
      runtime_id: "claude-code",
      plan_id: removePlan.plan_id,
      decision: "confirmed",
    });
    assert.equal(removed.status, "removed");
    const afterRemove = JSON.parse(await readFile(config, "utf8")) as Record<string, any>;
    assert.equal(afterRemove.privateNote, "KEEP-CLAUDE");
    assert.equal(afterRemove.mcpServers.other.command, "other-mcp");
    assert.equal(afterRemove.mcpServers["molis-work"], undefined);
    assert.equal(await pathMissing(join(fixture.userHome, ".claude", "skills", "goal-advance")), true);
    assert.equal(await pathMissing(join(fixture.home, "runtime-integrations", "claude-code.json")), true);
    const replay = await integration.confirm({
      runtime_id: "claude-code",
      plan_id: removePlan.plan_id,
      decision: "confirmed",
    });
    assert.equal(replay.status, "already_removed");
  });
});

test("removal refuses to delete Molis Work entries changed after connection", async () => {
  await withFixture(async (fixture) => {
    const config = join(fixture.userHome, ".claude.json");
    await writeFile(config, '{"mcpServers":{}}\n');
    const integration = service(fixture);
    const connectPlan = await integration.prepare("claude-code", "connect");
    assert.equal((await integration.confirm({
      runtime_id: "claude-code",
      plan_id: connectPlan.plan_id,
      decision: "confirmed",
    })).status, "connected");

    const changed = JSON.parse(await readFile(config, "utf8")) as Record<string, any>;
    changed.mcpServers["molis-work"].args = ["--user-change"];
    await writeFile(config, `${JSON.stringify(changed)}\n`);
    const before = await readFile(config, "utf8");

    const removePlan = await integration.prepare("claude-code", "remove");
    assert.equal(removePlan.status, "conflict");
    const result = await integration.confirm({
      runtime_id: "claude-code",
      plan_id: removePlan.plan_id,
      decision: "confirmed",
    });
    assert.equal(result.status, "conflict");
    assert.equal(await readFile(config, "utf8"), before);
  });
});

test("OpenCode, Pi Agent, and Grok Build write official MCP locations and no Skill link (PEQ-14)", async () => {
  await withFixture(async (fixture) => {
    const integration = service(fixture);
    const opencodeConfig = join(fixture.userHome, ".config", "opencode", "opencode.json");
    const piConfig = join(fixture.userHome, ".pi", "agent", "mcp.json");
    const grokConfig = join(fixture.userHome, ".grok", "config.toml");
    await mkdir(join(fixture.userHome, ".config", "opencode"), { recursive: true });
    await mkdir(join(fixture.userHome, ".pi", "agent"), { recursive: true });
    await mkdir(join(fixture.userHome, ".grok"), { recursive: true });
    await writeFile(opencodeConfig, `${JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      model: "keep-opencode",
      mcp: { other: { type: "local", command: ["keep-me"] } },
    }, null, 2)}\n`);
    await writeFile(piConfig, `${JSON.stringify({
      settings: { toolPrefix: "mcp" },
      mcpServers: { other: { command: "keep-pi" } },
    }, null, 2)}\n`);
    await writeFile(grokConfig, 'model = "keep-grok"\n\n[mcp_servers.other]\ncommand = "keep-grok"\n');

    for (const runtimeId of ["opencode", "pi-agent", "grok-build"] as const) {
      const plan = await integration.prepare(runtimeId, "connect");
      assert.equal(plan.status, "ready", runtimeId);
      const result = await integration.confirm({ runtime_id: runtimeId, plan_id: plan.plan_id, decision: "confirmed" });
      assert.equal(result.status, "connected", runtimeId);
      assert.equal((await integration.detect(runtimeId)).connection_state, "connected", runtimeId);
    }

    const opencode = JSON.parse(await readFile(opencodeConfig, "utf8")) as {
      model: string;
      mcp: Record<string, { type?: string; command?: string[]; environment?: Record<string, string> }>;
    };
    assert.equal(opencode.model, "keep-opencode");
    assert.deepEqual(opencode.mcp.other.command, ["keep-me"]);
    assert.equal(opencode.mcp["molis-work"].type, "local");
    assert.deepEqual(opencode.mcp["molis-work"].command, [fixture.launcher]);
    assert.equal(opencode.mcp["molis-work"].environment?.MOLIS_WORK_RUNTIME_ID, "opencode");
    assert.equal(await pathMissing(join(fixture.userHome, ".config", "opencode", "skills", "goal-advance")), true);

    const pi = JSON.parse(await readFile(piConfig, "utf8")) as {
      settings: { toolPrefix: string };
      mcpServers: Record<string, { command?: string; env?: Record<string, string>; lifecycle?: string }>;
    };
    assert.equal(pi.settings.toolPrefix, "mcp");
    assert.equal(pi.mcpServers.other.command, "keep-pi");
    assert.equal(pi.mcpServers["molis-work"].command, fixture.launcher);
    assert.equal(pi.mcpServers["molis-work"].env?.MOLIS_WORK_RUNTIME_ID, "pi-agent");
    assert.equal(pi.mcpServers["molis-work"].lifecycle, "eager");
    assert.equal(await pathMissing(join(fixture.userHome, ".pi", "agent", "skills", "goal-advance")), true);

    const grok = await readFile(grokConfig, "utf8");
    assert.match(grok, /model = "keep-grok"/);
    assert.match(grok, /\[mcp_servers\.other\][\s\S]*command = "keep-grok"/);
    assert.match(grok, /\[mcp_servers\.molis-work\]/);
    assert.match(grok, /MOLIS_WORK_RUNTIME_ID = "grok-build"/);
    assert.equal(await pathMissing(join(fixture.userHome, ".grok", "skills", "goal-advance")), true);
  });
});

test("Runtime host keeps Session identity independent from the canonical workspace", () => {
  const codex = runtimeContextHostFromEnvironment({
    MOLIS_WORK_RUNTIME_ID: "codex",
    CODEX_THREAD_ID: "codex-thread-123",
    PWD: "/workspace/alpha",
  }, "/fallback");
  assert.equal(codex?.runtimeContext.stable_work_context_id, "codex-thread-123");
  assert.equal(codex?.runtimeContext.host_declares_stable, true);
  assert.deepEqual(codex?.runtimeContext.workspace, {
    canonical_path: "/workspace/alpha",
    realpath_verified: false,
  });

  const claude = runtimeContextHostFromEnvironment({
    MOLIS_WORK_RUNTIME_ID: "claude-code",
    CLAUDE_CODE_SESSION_ID: "claude-session-456",
  }, "/workspace/beta");
  assert.equal(claude?.runtimeContext.stable_work_context_id, "claude-session-456");
  assert.equal(claude?.runtimeContext.workspace?.canonical_path, "/workspace/beta");

  const explicit = runtimeContextHostFromEnvironment({
    MOLIS_WORK_RUNTIME_ID: "codex",
    MOLIS_WORK_WORK_CONTEXT_ID: "explicit-id",
    MOLIS_WORK_WORK_CONTEXT_STABLE: "true",
    CODEX_THREAD_ID: "ignored-thread",
  }, "/workspace/gamma");
  assert.equal(explicit?.runtimeContext.stable_work_context_id, "explicit-id");

  // Hosts that do not inject a Session ID still provide a separate workspace;
  // Molis Work must not turn that directory into a fake machine-wide Session.
  const unknown = runtimeContextHostFromEnvironment({ MOLIS_WORK_RUNTIME_ID: "some-runtime" }, "/workspace/delta");
  assert.equal(unknown?.runtimeContext.stable_work_context_id, null);
  assert.equal(unknown?.runtimeContext.host_declares_stable, false);
  assert.equal(unknown?.runtimeContext.workspace?.canonical_path, "/workspace/delta");

  const legacyEnv = runtimeContextHostFromEnvironment({
    GOALBOARD_RUNTIME_ID: "codex",
    GOALBOARD_HOME: "/tmp/legacy-home",
    GOALBOARD_WEB_URL: "http://127.0.0.1:4173",
    CODEX_THREAD_ID: "legacy-thread",
  }, "/workspace/legacy");
  assert.equal(legacyEnv, null);

  const nextEnvWins = runtimeContextHostFromEnvironment({
    MOLIS_WORK_RUNTIME_ID: "claude-code",
    GOALBOARD_RUNTIME_ID: "codex",
  }, "/workspace/next");
  assert.equal(nextEnvWins?.runtimeContext.runtime_id, "claude-code");

  const codexFallback = runtimeContextHostFromEnvironment({
    MOLIS_WORK_RUNTIME_ID: "codex",
    PWD: "/workspace/epsilon",
  }, "/fallback");
  assert.equal(codexFallback?.runtimeContext.stable_work_context_id, null);
  assert.equal(codexFallback?.runtimeContext.host_declares_stable, false);
  assert.equal(codexFallback?.runtimeContext.workspace?.canonical_path, "/workspace/epsilon");

  // No runtime ID and no usable workspace still means no identity at all.
  assert.equal(runtimeContextHostFromEnvironment({}, "/workspace/epsilon"), null);
  const noWorkspace = runtimeContextHostFromEnvironment({ MOLIS_WORK_RUNTIME_ID: "codex" }, "");
  assert.equal(noWorkspace?.runtimeContext.stable_work_context_id, null);
  assert.equal(noWorkspace?.runtimeContext.host_declares_stable, false);
  assert.equal(noWorkspace?.runtimeContext.workspace, null);
});

test("RAC-1240 the installer shows each Runtime with RUNTIME_DISPLAY_NAMES, and its adapter file writes none of those names itself", async () => {
  await withFixture(async (fixture) => {
    const integration = service(fixture);
    const detections = await integration.detectAll();
    assert.deepEqual(
      new Set(detections.map((detection) => detection.runtime_id)),
      new Set(SUPPORTED_RUNTIME_IDS),
    );
    for (const detection of detections) {
      assert.equal(
        detection.display_name,
        RUNTIME_DISPLAY_NAMES[detection.runtime_id],
        `installer shows ${detection.runtime_id} as ${detection.display_name}`,
      );
    }
    const source = await readFile(
      new URL("../horizontal/installer/src/runtime-config-adapters.ts", import.meta.url),
      "utf8",
    );
    for (const name of Object.values(RUNTIME_DISPLAY_NAMES)) {
      assert.ok(
        !source.includes(`"${name}"`) && !source.includes(`'${name}'`),
        `horizontal/installer/src/runtime-config-adapters.ts writes "${name}" itself instead of taking it from RUNTIME_DISPLAY_NAMES`,
      );
    }
  });
});

test("F-host-subsystems-w2-10 OpenCode JSONC connect and remove preserve comments and handle brace/quote tokens inside comments", async () => {
  await withFixture(async fixture => {
    const integration = service(fixture);
    const opencodeConfig = join(fixture.userHome, ".config", "opencode", "opencode.json");
    await mkdir(join(fixture.userHome, ".config", "opencode"), { recursive: true });
    const withMcp = [
      "// Leading comment before root object",
      "{",
      "  // Model comment with } and \" inside",
      "  \"$schema\": \"https://opencode.ai/config.json\",",
      "  \"model\": \"keep-jsonc\", /* inline block comment with } ] \" */",
      "  /* Block comment before mcp */",
      "  \"mcp\": /* comment after colon */ {",
      "    // Comment inside mcp with } ] \" characters",
      "    \"other\": { \"type\": \"local\", \"command\": [\"keep-me\"] }",
      "  }",
      "  // Trailing comment before closing brace",
      "}",
      "",
    ].join("\n");
    await writeFile(opencodeConfig, withMcp);

    const connectPlan = await integration.prepare("opencode", "connect");
    assert.equal(connectPlan.status, "ready");
    const connected = await integration.confirm({ runtime_id: "opencode", plan_id: connectPlan.plan_id, decision: "confirmed" });
    assert.equal(connected.status, "connected");
    const afterConnect = await readFile(opencodeConfig, "utf8");
    assert.ok(afterConnect.includes(withMcp.split("\n")[7]!));
    assert.match(afterConnect, /\/\/ Leading comment before root object/);
    assert.match(afterConnect, /\/\* Block comment before mcp \*\//);
    assert.match(afterConnect, /\/\* comment after colon \*\//);
    assert.match(afterConnect, /\/\/ Trailing comment before closing brace/);
    assert.equal((await integration.detect("opencode")).connection_state, "connected");

    const removePlan = await integration.prepare("opencode", "remove");
    assert.equal(removePlan.status, "ready");
    const removed = await integration.confirm({ runtime_id: "opencode", plan_id: removePlan.plan_id, decision: "confirmed" });
    assert.equal(removed.status, "removed");
    const afterRemove = await readFile(opencodeConfig, "utf8");
    assert.ok(afterRemove.includes(withMcp.split("\n")[7]!));
    assert.match(afterRemove, /\/\/ Leading comment before root object/);
    assert.match(afterRemove, /\/\* Block comment before mcp \*\//);
    assert.match(afterRemove, /"other"/);
    assert.doesNotMatch(afterRemove, /"molis-work"/);
    assert.equal((await integration.detect("opencode")).connection_state, "not_connected");

    // Also preserve comments when inserting "mcp" into a JSONC file that does not have "mcp" yet.
    const withoutMcp = [
      "{",
      "  // User OpenCode notes",
      "  \"$schema\": \"https://opencode.ai/config.json\",",
      "  \"model\": \"keep-without-mcp\" // inline comment on last property",
      "}",
      "",
    ].join("\n");
    await writeFile(opencodeConfig, withoutMcp);
    const insertPlan = await integration.prepare("opencode", "connect");
    assert.equal(insertPlan.status, "ready");
    const inserted = await integration.confirm({ runtime_id: "opencode", plan_id: insertPlan.plan_id, decision: "confirmed" });
    assert.equal(inserted.status, "connected");
    const afterInsert = await readFile(opencodeConfig, "utf8");
    assert.match(afterInsert, /\/\/ User OpenCode notes/);
    assert.match(afterInsert, /\/\/ inline comment on last property/);
    assert.equal((await integration.detect("opencode")).connection_state, "connected");
  });
});

for (const [duplicate, original] of [
  ["server group", '{"mcpServers": {"other": {}}, "mcpServers": {}}'],
  ["registration", '{"mcpServers": {"molis-work": {"command":"keep"}, "molis\\u002dwork": {"command":"molis-work-old"}}}'],
] as const) {
  test(`a duplicate ${duplicate} cannot select one registration for preview and another for writing`, async () => {
    await withFixture(async fixture => {
      const integration = service(fixture);
      const config = join(fixture.userHome, ".claude.json");
      await writeFile(config, original);
      const plan = await integration.prepare("claude-code", "connect");
      assert.equal(plan.status, "conflict");
      assert.deepEqual(plan.changes, []);
      assert.equal(plan.message, pageText("zh")("workbench.installer.error.config-invalid"));
      assert.equal(await readFile(config, "utf8"), original);
    });
  });
}
