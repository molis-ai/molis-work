import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import os from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { completeServiceEnvironment, systemProxyEnvironment, type MachineSetup } from "@molis-ai/molis-work-service-runtime-host";
import { loginProbeEnvironment } from "../horizontal/runtime-host/dist/login-environment.js";

// One machine, one behavior: the local service goes by the person's own setup whoever started it. The desktop opened from the Dock, an
// external AI tool, the system at login and a terminal each hand over something else; the service fills in what is missing (J-1, BLIND-02).

const LOGIN = { PATH: "/custom/bin:/usr/bin:/bin", HTTPS_PROXY: "http://corp:3128", NO_PROXY: "intranet.corp", OLLAMA_HOST: "http://10.0.0.5:11434", SHELL: "/bin/zsh",
  DYLD_INSERT_LIBRARIES: "/evil.dylib", NODE_OPTIONS: "--require=/x.js", BASH_ENV: "/x.sh", OPENAI_API_KEY: "sk-test-not-a-key", MOLIS_WORK_BROWSER_PATH: "/tmp/other-browser" };
const SCUTIL = `<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
    1 : 169.254/16
  }
  HTTPEnable : 1
  HTTPPort : 8080
  HTTPProxy : proxy.corp
  HTTPSEnable : 1
  HTTPSPort : 8443
  HTTPSProxy : proxy.corp
  SOCKSEnable : 0
}`;
const machine = (given: { login?: Record<string, string> | null; proxy?: string; agent?: string } = {}): MachineSetup => ({
  login: async () => given.login === undefined ? LOGIN : given.login, systemProxy: async () => given.proxy ?? "", session: async name => name === "SSH_AUTH_SOCK" ? given.agent ?? "" : "",
});
const directories = (env: NodeJS.ProcessEnv) => (env.PATH ?? "").split(":");

test("whoever starts the service, it finds the same programs and goes through the same proxy", async () => {
  const starters: Record<string, NodeJS.ProcessEnv> = {
    dock: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: "/Users/p", USER: "p" },
    "an external AI tool": { PATH: "/usr/bin:/bin", HOME: "/Users/p", LANG: "en_US.UTF-8" },
    "the system at login": { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: "/Users/p" },
  };
  const completed = await Promise.all(Object.values(starters).map(async env => { await completeServiceEnvironment(env, machine({ agent: "/private/tmp/agent.sock\n" })); return env; }));
  for (const [index, env] of completed.entries()) {
    const who = Object.keys(starters)[index];
    assert.ok(directories(env).includes("/custom/bin"), who);
    assert.ok(directories(env).indexOf("/custom/bin") < directories(env).indexOf("/usr/bin"), `${who}: the person's own programs come before the system's`);
    assert.deepEqual([env.HTTPS_PROXY, env.NO_PROXY, env.OLLAMA_HOST, env.SSH_AUTH_SOCK], ["http://corp:3128", "intranet.corp", "http://10.0.0.5:11434", "/private/tmp/agent.sock"], who);
  }
  assert.equal(new Set(completed.map(env => env.PATH)).size, 1);
});

test("what the starter gave stands, and only the named settings are taken from the login shell (C-06)", async () => {
  const env: NodeJS.ProcessEnv = { PATH: "/project/bin:.:relative/bin:/usr/bin", HTTPS_PROXY: "http://mine:1", SSH_AUTH_SOCK: "/mine.sock" };
  await completeServiceEnvironment(env, machine({ proxy: SCUTIL, agent: "/other.sock" }));
  assert.deepEqual([env.HTTPS_PROXY, env.HTTP_PROXY, env.SSH_AUTH_SOCK], ["http://mine:1", undefined, "/mine.sock"], "one proxy named is the person's choice: the system's is not mixed in");
  assert.equal(directories(env)[0], "/project/bin");
  assert.ok(directories(env).every(directory => directory.startsWith("/")));
  for (const name of ["DYLD_INSERT_LIBRARIES", "NODE_OPTIONS", "BASH_ENV", "OPENAI_API_KEY", "MOLIS_WORK_BROWSER_PATH"]) assert.equal(env[name], undefined, name);
  const pinned: NodeJS.ProcessEnv = { PATH: "/usr/bin", MOLIS_WORK_LOCAL_TOOLS_PATH: "/trial/bin" };
  await completeServiceEnvironment(pinned, machine());
  assert.deepEqual(pinned, { PATH: "/usr/bin", MOLIS_WORK_LOCAL_TOOLS_PATH: "/trial/bin" }, "a trial kept from this machine's tools stays so");
});

test("the system's proxy is used when nobody names one, and one the Host cannot use is not", async () => {
  const env: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
  await completeServiceEnvironment(env, machine({ login: null, proxy: SCUTIL }));
  assert.deepEqual([env.HTTP_PROXY, env.HTTPS_PROXY, env.ALL_PROXY], ["http://proxy.corp:8080", "http://proxy.corp:8443", undefined]);
  assert.equal(env.NO_PROXY, "localhost,127.0.0.1,::1,*.local,169.254/16");
  assert.deepEqual(systemProxyEnvironment("<dictionary> {\n  HTTPEnable : 0\n}"), {});
  assert.deepEqual(systemProxyEnvironment("<dictionary> {\n  SOCKSEnable : 1\n  SOCKSPort : 1080\n  SOCKSProxy : socks.corp\n}"), {}, "a SOCKS-only proxy would refuse every fetch");
  assert.deepEqual(systemProxyEnvironment("<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 80\n  HTTPProxy : bad host;rm\n}"), {});
  // P2-8: IPv6 proxy hosts are bracketed for valid URLs, port 0 and >65535 are rejected, and malformed colon hosts are rejected.
  assert.deepEqual(systemProxyEnvironment("<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 8080\n  HTTPProxy : ::1\n  HTTPSEnable : 1\n  HTTPSPort : 8443\n  HTTPSProxy : 2001:db8::1\n}"), {
    HTTP_PROXY: "http://[::1]:8080",
    HTTPS_PROXY: "http://[2001:db8::1]:8443",
    NO_PROXY: "localhost,127.0.0.1,::1",
  });
  assert.deepEqual(systemProxyEnvironment("<dictionary> {\n  HTTPSEnable : 1\n  HTTPSPort : 8443\n  HTTPSProxy : [2001:db8::2]\n}"), {
    HTTPS_PROXY: "http://[2001:db8::2]:8443",
    NO_PROXY: "localhost,127.0.0.1,::1",
  });
  assert.deepEqual(systemProxyEnvironment("<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 0\n  HTTPProxy : proxy.corp\n}"), {});
  assert.deepEqual(systemProxyEnvironment("<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 65536\n  HTTPProxy : proxy.corp\n}"), {});
  assert.deepEqual(systemProxyEnvironment("<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 8080\n  HTTPProxy : not:an:ipv6\n}"), {});
});

test("P2-8 loginProbeEnvironment falls back cleanly when os.userInfo() throws (e.g. arbitrary container UID)", t => {
  const prevUser = process.env.USER, prevLogname = process.env.LOGNAME;
  process.env.USER = "container-user";
  delete process.env.LOGNAME;
  t.after(() => {
    if (prevUser === undefined) delete process.env.USER; else process.env.USER = prevUser;
    if (prevLogname === undefined) delete process.env.LOGNAME; else process.env.LOGNAME = prevLogname;
  });
  t.mock.method(os, "userInfo", () => { throw Object.assign(new Error("uv_os_get_passwd returned ENOENT"), { code: "ERR_SYSTEM_ERROR" }); });
  const env = loginProbeEnvironment("/bin/sh");
  assert.equal(env.USER, "container-user");
  assert.equal(env.LOGNAME, "container-user");
  assert.equal(env.SHELL, "/bin/sh");
  delete process.env.USER;
  const anonymous = loginProbeEnvironment("/bin/sh");
  assert.equal(anonymous.USER, undefined);
  assert.equal(anonymous.LOGNAME, undefined);
  assert.equal(anonymous.SHELL, "/bin/sh");
});

test("the way out is taken whole from the first who names one, however they spell it", async () => {
  const way = async (starter: NodeJS.ProcessEnv, login: Record<string, string>, proxy = "") => {
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin", ...starter };
    await completeServiceEnvironment(env, machine({ login, proxy }));
    return Object.fromEntries(Object.entries(env).filter(([name]) => /_proxy$/iu.test(name)));
  };
  const login = { https_proxy: "http://login:1", no_proxy: "login.corp" };
  assert.deepEqual(await way({ HTTPS_PROXY: "http://mine:1" }, login), { HTTPS_PROXY: "http://mine:1" });
  assert.deepEqual(await way({ ALL_PROXY: "http://mine:1" }, login), { ALL_PROXY: "http://mine:1" });
  assert.deepEqual(await way({ NO_PROXY: "*" }, login, SCUTIL), { NO_PROXY: "*", no_proxy: "*" }, "that there be none is an answer too");
  assert.deepEqual(await way({ NO_PROXY: "mine.corp" }, login), { https_proxy: "http://login:1", NO_PROXY: "mine.corp", no_proxy: "mine.corp" });
  assert.deepEqual(await way({ NO_PROXY: "mine.corp" }, { ...login, no_proxy: "*" }), { https_proxy: "http://login:1", NO_PROXY: "*", no_proxy: "*" });
  assert.deepEqual(await way({}, { NO_PROXY: "login.corp" }, SCUTIL), { HTTP_PROXY: "http://proxy.corp:8080", HTTPS_PROXY: "http://proxy.corp:8443", NO_PROXY: "login.corp", no_proxy: "login.corp" });
});

test("a login shell that answers late is taken in when it does, in place of the system's proxy", { timeout: 20_000 }, async () => {
  const env: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
  let answer!: (login: Record<string, string>) => void;
  await completeServiceEnvironment(env, { ...machine({ proxy: SCUTIL }), login: () => new Promise(resolve => { answer = resolve; }) });
  assert.equal(env.HTTPS_PROXY, "http://proxy.corp:8443");
  answer(LOGIN);
  while (env.HTTPS_PROXY !== LOGIN.HTTPS_PROXY) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([env.HTTP_PROXY, env.NO_PROXY, env.OLLAMA_HOST], [undefined, "intranet.corp", LOGIN.OLLAMA_HOST]);
});

const LAUNCHER = fileURLToPath(new URL("../dist/web/server.js", import.meta.url));
const LOGIN_READER = `import { completeServiceEnvironment } from ${JSON.stringify(new URL("../horizontal/runtime-host/dist/index.js", import.meta.url).href)};
const started = Date.now(); await completeServiceEnvironment(); process.stdout.write(JSON.stringify({ took: Date.now() - started, extra: process.env.OLLAMA_HOST ?? null }));`;

/** A login shell of its own: it runs \`profile\`, then what it was asked. */
async function shell(t: TestContext, profile: string) {
  const home = await mkdtemp(join(tmpdir(), "service-env-")), file = join(home, "shell.sh");
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(file, `#!/bin/sh\n${profile}\n/bin/sh -c "$3"\n`);
  await chmod(file, 0o755);
  return { home, file };
}

test("a profile that leaves something running does not hold the start up, and what it said is taken", { skip: process.platform === "win32", timeout: 30_000 }, async t => {
  const { home, file } = await shell(t, `sleep 600 &\necho $! > "$HOME/left.pid"\nexport OLLAMA_HOST=http://10.0.0.9:11434`);
  const child = spawn(process.execPath, ["--input-type=module", "-e", LOGIN_READER], { env: { PATH: "/usr/bin:/bin", HOME: home, SHELL: file }, stdio: ["ignore", "pipe", "inherit"] });
  let said = "";
  child.stdout.on("data", chunk => { said += String(chunk); });
  await new Promise(resolve => child.once("close", resolve));
  const { took, extra } = JSON.parse(said) as { took: number; extra: string };
  assert.equal(extra, "http://10.0.0.9:11434");
  assert.ok(took < 2_900, `answered at its word, not at the end of the background program (${took} ms)`);
  const left = Number(await readFile(join(home, "left.pid"), "utf8"));
  assert.throws(() => process.kill(left, 0), { code: "ESRCH" }, "what the profile started for the question ended with it");
});

/** Runs inside the started service: once it answers, it asks for a service's models the way the settings page does. */
const PROBE = `const origin = "http://127.0.0.1:" + process.argv[process.argv.indexOf("--port") + 1];
const { fetchModelsForSettings } = await import(${JSON.stringify(new URL("../horizontal/models/dist/index.js", import.meta.url).href)});
const until = Date.now() + 60000;
const ask = async () => {
  if (!await fetch(origin + "/health").then(response => response.ok, () => false)) { if (Date.now() < until) setTimeout(ask, 100); return; }
  // An address of its own, so that no name is looked up; the proxy refuses it, so that nothing leaves this computer.
  const said = await fetchModelsForSettings({ base_url: "https://1.1.1.1/v1", api_format: "openai-compatible", api_key: "not-a-key" }, AbortSignal.timeout(20000)).then(() => "answered", error => String(error?.code ?? error));
  // Signing in and the account's cloud go out with fetch.
  await fetch("https://1.0.0.1/", { signal: AbortSignal.timeout(20000) }).catch(() => undefined);
  process.stdout.write("ASKED " + said + "\\n");
};
setTimeout(ask, 100);`;

test("what a profile has wrong does not keep the service from starting, nor what it prints from being read past", { skip: process.platform === "win32", timeout: 60_000 }, async t => {
  for (const profile of [
    `echo Welcome; trap 'echo bye' EXIT; export OLLAMA_HOST=http://10.0.0.9:11434`,
    `printf -- '-----BEGIN CERTIFICATE-----\\nbm90IG9uZQ==\\n-----END CERTIFICATE-----\\n' > "$HOME/ca.pem"; export NODE_EXTRA_CA_CERTS="$HOME/ca.pem" OLLAMA_HOST=http://10.0.0.9:11434`,
    `export HTTPS_PROXY='http://user:50%off@127.0.0.1:1' OLLAMA_HOST=http://10.0.0.9:11434`,
  ]) {
    const { home, file } = await shell(t, profile);
    const child = spawn(process.execPath, ["--input-type=module", "-e", LOGIN_READER], { env: { PATH: "/usr/bin:/bin", HOME: home, SHELL: file }, stdio: ["ignore", "pipe", "ignore"] });
    let said = "";
    child.stdout.on("data", chunk => { said += String(chunk); });
    const code = await new Promise(resolve => child.once("close", resolve));
    assert.deepEqual([code, (JSON.parse(said || "{}") as { extra?: string }).extra], [0, "http://10.0.0.9:11434"], profile.slice(0, 40));
  }
});

test("the real service, started with next to nothing, asks a model service and the account through the login shell's proxy", { skip: process.platform === "win32", timeout: 120_000 }, async t => {
  const through: string[] = [];
  const proxy = createServer(), reserved = createServer();
  proxy.on("connect", (request, socket) => { through.push(request.url ?? ""); socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"); });
  for (const server of [proxy, reserved]) await new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); });
  t.after(() => proxy.close());
  const { home, file } = await shell(t, `export HTTPS_PROXY=http://127.0.0.1:${(proxy.address() as AddressInfo).port}`);
  const { port } = reserved.address() as AddressInfo;
  await new Promise(resolve => reserved.close(resolve));
  const molis = join(home, "molis"), probe = join(home, "probe.mjs");
  await mkdir(molis);
  await writeFile(probe, PROBE);
  // What an external AI tool that starts the service hands over: no proxy, no certificates, no shell's search path.
  const child = spawn(process.execPath, ["--import", probe, LAUNCHER, "--home", molis, "--port", String(port)], { env: { PATH: "/usr/bin:/bin", HOME: home, SHELL: file, MOLIS_WORK_HOME: molis }, stdio: ["ignore", "pipe", "pipe"] });
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  t.after(async () => { child.kill("SIGTERM"); await closed; });
  let said = "", errors = "";
  child.stderr.on("data", chunk => { errors = (errors + String(chunk)).slice(-4_000); });
  const asked = new Promise<void>(resolve => child.stdout.on("data", chunk => { said += String(chunk); if (said.includes("ASKED ")) resolve(); }));
  await Promise.race([asked, closed]);
  assert.deepEqual([...new Set(through)], ["1.1.1.1:443", "1.0.0.1:443"], `${said} ${errors}`);
});
