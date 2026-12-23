// 115-9 ②: a commit is signed with a key the person's ssh-agent holds and by the identity they reviewed, through `services.vcs` presets
// (S-53, S-git-plugin-command-scope). The agent and its keys are made for this file; no key of this computer is touched.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import { createVcsInstall, createVcsReadClient, createVcsWriteClient, spawnVcsProcess, type VcsProcessRequest } from "@molis-ai/molis-work-app-local-host";
import type { PluginVcsPreset } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";

const exec = promisify(execFile);
const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_") && key !== "SSH_AUTH_SOCK"));
/** This computer's own Git identity and signing settings stay out of it. */
const env = { ...inherited, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

/** A repository whose own configuration would sign with a program that records being run, and an agent of its own holding one key. */
async function setup(t: TestContext) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "sign-"))), out = path.join(root, "out"), sock = path.join(root, "agent");
  await mkdir(out);
  const agent = spawn("ssh-agent", ["-D", "-a", sock], { env, stdio: "ignore" });
  t.after(async () => { agent.kill("SIGTERM"); await rm(root, { recursive: true, force: true }); });
  const keys = { ...env, SSH_AUTH_SOCK: sock };
  const key = async (name: string) => { await exec("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", name, "-f", path.join(root, name)]); return (await readFile(path.join(root, name + ".pub"), "utf8")).trim().split(" ").slice(0, 2).join(" "); };
  const [held, other] = [await key("work laptop"), await key("not-added")];
  for (let tries = 0; ; tries++) try { await exec("ssh-add", ["-q", path.join(root, "work laptop")], { env: keys }); break; } catch (error) { if (tries > 50) throw error; await new Promise(resolve => setTimeout(resolve, 50)); }
  const git = async (...args: string[]) => (await exec("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], { cwd: out, env })).stdout;
  await git("init", "-q", "-b", "main");
  await writeFile(path.join(out, "a.txt"), "one\n"); await git("add", "."); await git("commit", "-qm", "base");
  await writeFile(path.join(root, "signer"), `#!/bin/sh\ntouch ${path.join(root, "ran")}\nexit 1\n`, { mode: 0o755 });
  for (const [name, value] of [["gpg.format", "ssh"], ["gpg.ssh.program", path.join(root, "signer")], ["user.signingkey", "key::" + other], ["user.name", "Configured"], ["user.email", "configured@example.test"], ["author.name", "Author by config"]]) await git("config", "--local", name!, value!);
  const requests: VcsProcessRequest[] = [], state = { environment: keys as NodeJS.ProcessEnv, version: null as string | null };
  const make = () => createVcsInstall({ plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69", install_id: "install-1", project_id: "p1", programs: ["git"], tempRoot: root, environment: state.environment, assertInstall: () => {},
    directories: { async workspace() { return { path: out, writable: true }; } },
    process: async request => { requests.push(request); return state.version && request.argv[0] === "--version" ? { exit_code: 0, stdout: `git version ${state.version}`, stderr: "" } : spawnVcsProcess(request); } });
  const reader = () => createVcsReadClient(make(), () => ({ project_id: "p1", origin: { kind: "background", entry: "background", actor_id: "plugin:x", project_id: "p1" }, check() {}, async beforeEffect() {}, open: () => true }));
  const writer = () => createVcsWriteClient({ install: make(), signal: new AbortController().signal, beforeEffect: async () => {}, review: { workspace_id: "out", paths: [], document: { shape: "operation", action_text: { owner: "x", key: "x" }, fields: [] } as never } });
  let count = 0;
  const commit = async (presets: readonly unknown[], args: readonly string[] = ["commit", "--cleanup=verbatim", "-F", "-"]) => {
    await writeFile(path.join(out, "a.txt"), `change ${++count}\n`); await git("add", ".");
    return writer().run({ program: "git", args, directory: { workspace_id: "out" }, ...(args[0] === "commit" ? { stdin: "work" } : {}), presets: presets as PluginVcsPreset[] });
  };
  const ran = () => readFile(path.join(root, "ran")).then(() => true, () => false);
  return { root, out, git, held, other, commit, reader, writer, requests, state, ran };
}

test("the agent's keys are listed by their public half, and what is missing is said", async t => {
  const f = await setup(t);
  assert.deepEqual(await f.reader().signingKeys(), { keys: [{ public_key: f.held, name: "work laptop" }] });
  // Only the agent is asked: no path of a key file is named to any program.
  assert.deepEqual(f.requests.filter(request => request.program === "ssh-add").map(request => request.argv), [["-L"]]);
  f.state.version = "2.33.1";
  assert.deepEqual(await f.reader().signingKeys(), { keys: [], missing: "git-too-old" });
  f.state.version = null; f.state.environment = env;
  assert.deepEqual(await f.reader().signingKeys(), { keys: [], missing: "no-agent" });
});

test("a commit carries the reviewed key's signature and identity, whatever the repository configures", async t => {
  const f = await setup(t);
  const identity = { name: "Molis Bot", email: "bot@example.test" };
  assert.equal((await f.commit([{ ssh_signature: f.held }, { identity }])).exit_code, 0);
  assert.equal((await f.git("log", "-1", "--format=%an <%ae>|%cn <%ce>")).trim(), "Molis Bot <bot@example.test>|Molis Bot <bot@example.test>");
  await writeFile(path.join(f.root, "allowed"), `bot@example.test ${f.held}\n`);
  assert.equal((await f.git("-c", `gpg.ssh.allowedSignersFile=${path.join(f.root, "allowed")}`, "-c", "gpg.ssh.program=ssh-keygen", "log", "-1", "--format=%G?")).trim(), "G", "Git itself finds the signature good and by this key");
  assert.equal(await f.ran(), false, "the repository's own signing program did not run");

  // Unsigned on purpose, though the configuration asks for a signature.
  await f.git("config", "--local", "commit.gpgsign", "true");
  assert.equal((await f.commit(["no-signature"])).exit_code, 0);
  assert.doesNotMatch(await f.git("cat-file", "commit", "HEAD"), /^gpgsig/mu);
  assert.equal((await f.git("log", "-1", "--format=%an")).trim(), "Author by config", "with no identity given, the person's configuration stands");
  assert.equal(await f.ran(), false);
});

test("a key the agent does not hold, a preset out of place or one that is not plain is refused before anything runs", async t => {
  const f = await setup(t), head = await f.git("rev-parse", "HEAD");
  await assert.rejects(f.commit([{ ssh_signature: f.other }]), { code: "vcs.signing_key_missing", text_key: "workbench.plugin-vcs.error.signing-key-missing" });
  for (const preset of [{ ssh_signature: f.held + " a comment" }, { ssh_signature: "/Users/x/.ssh/id_ed25519" }, { ssh_signature: "ssh-ed25519 AAAA\n[core]" }, { ssh_signature: f.held, program: "x" }, { identity: { name: "A <b>", email: "a@b.c" } }, { identity: { name: "A\nB", email: "a@b.c" } },
    { identity: { name: "", email: "a@b.c" } }, { identity: { name: "A", email: "a b@c.d" } }, { identity: { name: "A" } }]) await assert.rejects(f.commit([preset]), { code: "vcs.value_invalid" }, JSON.stringify(preset));
  await assert.rejects(f.commit([{ ssh_signature: f.held }, "no-signature"]), { code: "vcs.value_invalid" });
  // Only what makes a commit takes them.
  await assert.rejects(f.commit([{ ssh_signature: f.held }], ["switch", "--create=other"]), { code: "vcs.value_invalid" });
  await assert.rejects(f.reader().run({ program: "git", args: ["status", "--porcelain=v1"], directory: { workspace_id: "out" }, presets: [{ identity: { name: "A", email: "a@b.c" } }] }), { code: "vcs.value_invalid" });
  assert.equal(await f.git("rev-parse", "HEAD"), head);
  assert.equal(f.requests.filter(request => request.purpose === "run").length, 0);
  assert.equal(await f.ran(), false);
  // The page may read who a commit will be by and how it is signed, and no other personal setting.
  const read = (key: string) => f.reader().run({ program: "git", args: ["config", "--get-all", key], directory: { workspace_id: "out" } });
  assert.equal((await read("user.email")).stdout.trim(), "configured@example.test");
  for (const key of ["credential.helper", "user.password", "gpg.ssh.program", "http.extraheader"]) await assert.rejects(read(key), { code: "vcs.config_refused" }, key);
});
