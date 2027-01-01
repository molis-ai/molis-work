import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { createDesktopWebHost } from "@molis-ai/molis-work-app-desktop";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { resolveHomeDirectory } from "@molis-ai/molis-work-storage";
import { pluginInstallRecords } from "@molis-ai/molis-work-app-local-host/testing";
import { runPluginCli, type PluginCliHost } from "@molis-ai/molis-work-plugin-cli";
import { PACKAGE_PLUGIN_ID, packageAuthor, codeBundle } from "./fixtures/code-package.js";
import { installedAccountAuth } from "./fixtures/installed-account.js";
import { isolatedMcpResident } from "./fixtures/isolated-mcp-resident.js";
import { residentManagement } from "./fixtures/resident-management.js";

// S-84 (ac-trust T2), the command line's side: `molis-work plugin install` is made to the Home's resident Host, which runs the same two
// person-only actions the interface does. The route is behind the resident service's gate; a package that does not verify or is not in the
// format is refused before anything is written; without --confirm nothing is installed; no resident Host means no install in the command's own process.

const ROUTE = "/api/internal/action-service";
const sandboxTimeout = { timeout: 240_000 };
const launcher = fileURLToPath(new URL("../apps/desktop/launchers/cli/main.ts", import.meta.url));
const run = promisify(execFile);
/** The command prints one JSON line; Node may print warnings before it. */
const json = (text: string) => JSON.parse(text.trim().split("\n").at(-1)!);

function installCli(home: string, origin: string, args: string[], envOverrides: Readonly<Record<string, string | undefined>> = {}) {
  return run(process.execPath, ["--import", "tsx", launcher, "plugin", "install", ...args],
    { env: { ...process.env, MOLIS_WORK_HOME: home, MOLIS_WORK_WEB_URL: origin, ...envOverrides }, timeout: 120_000 }).then(
    ok => ({ code: 0, stdout: ok.stdout, stderr: ok.stderr }), (error: { code: number; stdout: string; stderr: string }) => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }));
}

async function setup(t: Parameters<typeof residentManagement>[0]) {
  const env = await residentManagement(t, { completeText: null });
  const homeId = createHash("sha256").update(resolveHomeDirectory(env.home)).digest("hex");
  const send = async (body: Record<string, unknown>, overrides: Record<string, string | undefined> = {}) => {
    const response = await fetch(env.origin + ROUTE, { method: "POST", headers: env.headers({ "x-molis-work-operation": "plugin.install", ...overrides }), body: JSON.stringify({ operation: "plugin.install", home_id: homeId, project_id: env.project.project_id, ...body }) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const records = () => env.host.withProject(env.reference, runtime => pluginInstallRecords(runtime.store.db).list().filter((item: PluginInstanceRecord) => item.plugin_id === PACKAGE_PLUGIN_ID));
  const nothingWritten = async () => {
    assert.deepEqual(await records(), [], "nothing was installed");
  };
  const cli = (args: string[], envOverrides?: Readonly<Record<string, string | undefined>>) => installCli(env.home, env.origin, args, envOverrides);
  return { ...env, homeId, send, records, nothingWritten, cli };
}

test("RAC-393 S-84 the install route is behind the resident service's gate, takes only POST, and names its Home and project", async t => {
  const env = await setup(t);
  const bundle = codeBundle(packageAuthor());
  assert.equal((await env.send({ bundle }, { "x-molis-work-control-token": undefined })).status >= 400, true, "no control token");
  assert.equal((await env.send({ bundle }, { origin: "http://127.0.0.1:1" })).status >= 400, true, "another origin");
  assert.equal((await fetch(env.origin + ROUTE, { method: "GET", headers: env.headers() })).status, 405);
  assert.equal((await env.send({ bundle, home_id: createHash("sha256").update("another-home").digest("hex") })).body.code, "actions.home_mismatch");
  assert.equal((await env.send({ bundle, project_id: randomUUID() })).body.code, "actions.scope_mismatch");
  assert.equal((await env.send({ bundle, extra: true })).body.code, "actions.input_invalid");
  assert.equal((await env.send({ bundle: "text" })).body.code, "actions.input_invalid");
  await env.nothingWritten();
});

test("RAC-382 S-84 through the route a mismatched Manifest mirror or an invalid file is refused, and nothing is written", async t => {
  const env = await setup(t);
  const altered = codeBundle();
  altered.payload.manifest.name = "Manifest mirror differs";
  const notInTheFormat = codeBundle(packageAuthor(), files => { files["extra.txt"] = "not part of the format"; });
  for (const [bundle, code] of [[altered, "plugin.package_invalid"], [notInTheFormat, "plugin.declaration_invalid"]] as const) {
    assert.equal((await env.send({ bundle })).body.code, code);
  }
  await env.nothingWritten();
});

test("RAC-382 S-84 through the route a valid package previews and installs in one call", sandboxTimeout, async t => {
  const env = await setup(t);
  const publisher = packageAuthor(), bundle = codeBundle(publisher);
  const installed = await env.send({ bundle });
  assert.equal(installed.status, 200, JSON.stringify(installed.body));
  assert.equal((installed.body.preview as { publisher: { publisher_id: string } }).publisher.publisher_id, publisher.label);
  assert.deepEqual(installed.body.installed, { plugin_id: PACKAGE_PLUGIN_ID });
  assert.deepEqual((await env.records()).map(item => [item.install_id, item.state]), [[PACKAGE_PLUGIN_ID, "running"]]);
});

test("RAC-382 S-84 molis-work plugin install installs in one step and replays cleanly; with no resident Host it stops", sandboxTimeout, async t => {
  const env = await setup(t);
  const publisher = packageAuthor(), file = join(env.home, "package.json");
  await writeFile(file, JSON.stringify(codeBundle(publisher)));
  const zhTrust = readWorkbenchText("workbench.plugins.install.not-fully-separated", "zh");
  const enTrust = readWorkbenchText("workbench.plugins.install.not-fully-separated", "en");
  assert.notEqual(zhTrust, enTrust, "install warning is localized across languages");
  const installed = await env.cli([file, env.project.project_id], { MOLIS_WORK_LOCALE: "zh" });
  assert.equal(installed.code, 0, installed.stderr);
  assert.equal(json(installed.stdout).installed.plugin_id, PACKAGE_PLUGIN_ID);
  assert.ok(zhTrust && installed.stderr.includes(zhTrust), "the terminal says what the install sheet says (zh): " + installed.stderr);
  assert.equal((await env.records()).length, 1);
  const repeated = await env.cli([file, env.project.project_id], { MOLIS_WORK_LOCALE: "en" });
  assert.equal(repeated.code, 0, repeated.stderr);
  assert.ok(enTrust && repeated.stderr.includes(enTrust), "the terminal says what the install sheet says (en): " + repeated.stderr);
  assert.deepEqual(json(repeated.stdout).installed, json(installed.stdout).installed);
  assert.equal(json(repeated.stdout).next, undefined);
  assert.equal((await env.records()).length, 1);

  await env.stop();
  const alone = await env.cli([file, env.project.project_id]);
  assert.equal(alone.code, 1);
  assert.equal(json(alone.stderr).code, "actions.service_unavailable");
});

test("QRF-08 QRF-09 S-84 plugin install attaches to the signed-in installation and installs only in its selected project", sandboxTimeout, async t => {
  const home = await mkdtemp(join(tmpdir(), "installed-plugin-cli-"));
  const { origin } = await isolatedMcpResident(home);
  const auth = await installedAccountAuth(home, origin);
  const previous = process.env;
  process.env = { ...previous, ...auth.environment };
  const server = createDesktopWebHost({ ptyClientFilePath: () => "/unused" })({ homeDirectory: home });
  t.after(async () => {
    try { await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())); }
    finally {
      process.env = previous;
      await auth.close();
      await rm(home, { recursive: true, force: true });
    }
  });
  await new Promise<void>(done => server.listen(Number(new URL(origin).port), "127.0.0.1", done));
  const publisher = packageAuthor();
  const file = join(home, "weekly.signed.json");
  await writeFile(file, JSON.stringify(codeBundle(publisher)));
  const unknownProject = randomUUID();
  const anonymous = await installCli(home, origin, [file, unknownProject]);
  assert.equal(anonymous.code, 1);
  const refusal = json(anonymous.stderr);
  assert.equal(refusal.installed, false);
  assert.match(refusal.message, /登录|sign in|ログイン/i);

  const rootToken = (await readFile(join(home, "config/web-control-token"), "utf8")).trim();
  const account = await auth.login(home, rootToken);
  const created = await account.request("/api/settings/projects", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ display_name: "Author's receiver", user_confirmed: true }) });
  assert.equal(created.status, 201, await created.clone().text());
  const { project } = await created.json() as { project: { project_id: string } };
  const overview = async () => {
    const response = await account.request(`/projects/${encodeURIComponent(project.project_id)}/api/plugin-trust/overview`);
    assert.equal(response.status, 200, await response.clone().text());
    return await response.json() as { plugins: PluginInstalledView[] };
  };
  const outside = await installCli(home, origin, [file, unknownProject]);
  assert.equal(outside.code, 1);
  assert.equal(json(outside.stderr).code, "actions.scope_mismatch");
  const before = await overview();
  assert.equal(before.plugins.some(row => row.plugin_id === PACKAGE_PLUGIN_ID), false);
  const confirmed = await installCli(home, origin, [file, project.project_id]);
  assert.equal(confirmed.code, 0, confirmed.stderr);
  assert.ok((["zh", "en", "ja"] as const).some(locale => confirmed.stderr.includes(readWorkbenchText("workbench.plugins.install.not-fully-separated", locale))),
    "the terminal says what the install sheet says in the CLI's resolved locale: " + confirmed.stderr);
  assert.deepEqual(json(confirmed.stdout).installed, { plugin_id: PACKAGE_PLUGIN_ID });
  const rows = (await overview()).plugins.filter(row => row.plugin_id === PACKAGE_PLUGIN_ID);
  assert.deepEqual(rows.map(row => [row.plugin_id, row.state]),
    [[PACKAGE_PLUGIN_ID, "running"]]);
});

test("F-btd-02 S-84 plugin install strictly validates flags and refuses unknown ones", async () => {
  const calls: Array<{ project_id: string; plugin_id: string }> = [];
  const bundleFile = join(await mkdtemp(join(tmpdir(), "plugin-cli-flags-")), "bundle.json");
  await writeFile(bundleFile, JSON.stringify(codeBundle(packageAuthor())));
  const host: PluginCliHost = {
    runDevelopment: async () => { throw new Error("unexpected dev call"); },
    install: async (input) => {
      calls.push({ project_id: input.project_id, plugin_id: input.bundle.payload.manifest.plugin_uuid });
      return { preview: { already_installed_here: true }, installed: { plugin_id: PACKAGE_PLUGIN_ID } };
    },
  };
  const run = async (args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runPluginCli(["install", ...args], {
      stdout: (value) => out.push(value),
      stderr: (value) => err.push(value),
    }, host);
    return { code, stdout: out.join(""), stderr: err.join("") };
  };
  for (const invalid of [
    [bundleFile, "proj-1", "--confirm"],
    [bundleFile, "proj-1", "--confrm"],
    [bundleFile, "proj-1", "extra-arg"],
    [bundleFile, "proj-1", "--pin-as", "Example"],
    ["--confirm", "proj-1"],
    [bundleFile, "--confirm"],
  ]) {
    const result = await run(invalid);
    assert.equal(result.code, 2, `expected usage error for ${JSON.stringify(invalid)}`);
    assert.match(result.stderr, /^Usage:/u);
  }
  assert.deepEqual(calls, [], "invalid install invocations must never reach the Host");

  const installed = await run([bundleFile, "proj-1"]);
  assert.equal(installed.code, 0, installed.stderr);
  const personal = await run([bundleFile]);
  assert.equal(personal.code, 0, personal.stderr);
  assert.deepEqual(calls, [
    { project_id: "proj-1", plugin_id: PACKAGE_PLUGIN_ID },
    { project_id: "personal", plugin_id: PACKAGE_PLUGIN_ID },
  ]);
  assert.equal(json(installed.stdout).installed.plugin_id, PACKAGE_PLUGIN_ID);
  assert.equal(json(installed.stdout).next, undefined);
});
