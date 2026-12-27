// 115-9 ②: a commit is signed with a key the person's ssh-agent holds and by the identity they reviewed, as its review declares (`commit_as`)
// and the platform writes on the card and carries out (S-50, S-53, S-git-plugin-command-scope). The agent and its keys are made for this file; no key of this computer is touched.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import { createVcsInstall, createVcsReadClient, createVcsWriteClient, spawnVcsProcess, type VcsProcessRequest } from "@molis-ai/molis-work-app-local-host/testing";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginReviewCommitAs } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { PluginVcsPreset } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { gitHomeHost } from "./fixtures/git-home-host.js";
import { startProjectPlugins } from "./fixtures/plugin-callers.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { reviewPlugins } from "./fixtures/review-plugins.js";
import { asPersonOf, CLEAN_GIT_ENV, signingAgent } from "./fixtures/signing-agent.js";

const exec = promisify(execFile);
/** A repository whose own configuration would sign with a program that records being run, and an agent of its own holding one key. */
async function setup(t: TestContext) {
  const { root, sock, env: keys, held, other, fingerprint } = await signingAgent(t), out = path.join(root, "out");
  await mkdir(out);
  const git = async (...args: string[]) => (await exec("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], { cwd: out, env: CLEAN_GIT_ENV })).stdout;
  await git("init", "-q", "-b", "main");
  await writeFile(path.join(out, "a.txt"), "one\n"); await git("add", "."); await git("commit", "-qm", "base");
  await writeFile(path.join(root, "signer"), `#!/bin/sh\ntouch ${path.join(root, "ran")}\nexit 1\n`, { mode: 0o755 });
  for (const [name, value] of [["gpg.format", "ssh"], ["gpg.ssh.program", path.join(root, "signer")], ["user.signingkey", "key::" + other], ["user.name", "Configured"], ["user.email", "configured@example.test"], ["author.name", "Author by config"]]) await git("config", "--local", name!, value!);
  const requests: VcsProcessRequest[] = [], state = { environment: keys as NodeJS.ProcessEnv, version: null as string | null };
  const make = () => createVcsInstall({ plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69", install_id: "install-1", project_id: "p1", programs: ["git"], tempRoot: root, environment: state.environment, assertInstall: () => {},
    directories: { async workspace() { return { path: out, writable: true }; } },
    process: async request => { requests.push(request); return state.version && request.argv[0] === "--version" ? { exit_code: 0, stdout: `git version ${state.version}`, stderr: "" } : spawnVcsProcess(request); } });
  const reader = () => createVcsReadClient(make(), () => ({ project_id: "p1", origin: { kind: "background", entry: "background", actor_id: "plugin:x", project_id: "p1" }, check() {}, async beforeEffect() {}, open: () => true }));
  const writer = (commit_as?: PluginReviewCommitAs) => createVcsWriteClient({ install: make(), signal: new AbortController().signal, beforeEffect: async () => {}, review: { workspace_id: "out", ...(commit_as ? { commit_as } : {}), paths: [], document: { shape: "operation", action_text: { owner: "x", key: "x" }, fields: [] } as never } });
  const run = (args: readonly string[], commit_as?: PluginReviewCommitAs, more: { stdin?: string; presets?: readonly PluginVcsPreset[] } = {}) => writer(commit_as).run({ program: "git", args, directory: { workspace_id: "out" }, ...more });
  let count = 0;
  const change = async () => { await writeFile(path.join(out, "a.txt"), `change ${++count}\n`); await git("add", "."); };
  const commit = async (commit_as?: PluginReviewCommitAs, presets?: readonly unknown[]) => {
    await change();
    return run(["commit", "--cleanup=verbatim", "-F", "-"], commit_as, { stdin: "work", ...(presets ? { presets: presets as PluginVcsPreset[] } : {}) });
  };
  /** What Git itself says of the signature of the newest commit, by this key and no other. */
  await writeFile(path.join(root, "allowed"), `*@example.test ${held}\n`);
  const verdict = async () => (await git("-c", `gpg.ssh.allowedSignersFile=${path.join(root, "allowed")}`, "-c", "gpg.ssh.program=ssh-keygen", "log", "-1", "--format=%G?")).trim();
  const people = async () => (await git("log", "-1", "--format=%an <%ae>|%cn <%ce>")).trim();
  const ran = () => readFile(path.join(root, "ran")).then(() => true, () => false);
  return { root, sock, out, git, held, other, fingerprint, change, commit, run, reader, requests, state, ran, verdict, people };
}

test("the agent's keys are listed by their public half, and what is missing is said", async t => {
  const f = await setup(t);
  assert.deepEqual(await f.reader().signingKeys(), { keys: [{ public_key: f.held, name: "work laptop", fingerprint: f.fingerprint }] });
  // Only the agent is asked: no path of a key file is named to any program.
  assert.deepEqual(f.requests.filter(request => request.program === "ssh-add").map(request => request.argv), [["-L"]]);
  f.state.version = "2.34.8";
  assert.deepEqual(await f.reader().signingKeys(), { keys: [], missing: "git-too-old" });
  f.state.version = null; f.state.environment = CLEAN_GIT_ENV;
  assert.deepEqual(await f.reader().signingKeys(), { keys: [], missing: "no-agent" });
});

const BOT = { name: "Molis Bot", email: "bot@example.test" };

test("S-53 S-git-plugin-command-scope ⑧ a commit carries the reviewed key's signature and identity, whatever the repository configures", async t => {
  const f = await setup(t);
  assert.equal((await f.commit({ signature: { ssh: f.held }, identity: BOT })).exit_code, 0);
  assert.equal(await f.people(), "Molis Bot <bot@example.test>|Molis Bot <bot@example.test>");
  assert.equal(await f.verdict(), "G", "Git itself finds the signature good and by this key");
  assert.equal(await f.ran(), false, "the repository's own signing program did not run");

  // Unsigned on purpose, though the configuration asks for a signature.
  await f.git("config", "--local", "commit.gpgsign", "true");
  assert.equal((await f.commit({ signature: "none" })).exit_code, 0);
  assert.doesNotMatch(await f.git("cat-file", "commit", "HEAD"), /^gpgsig/mu);
  assert.equal((await f.git("log", "-1", "--format=%an")).trim(), "Author by config", "with no identity given, the person's configuration stands");
  assert.equal(await f.ran(), false);

  // A picked commit keeps its first author unless the review names one.
  await f.git("config", "--local", "commit.gpgsign", "false");
  const picked = async () => { await f.change(); await writeFile(path.join(f.out, ".git", "CHERRY_PICK_HEAD"), await f.git("rev-list", "--max-parents=0", "HEAD")); return ["commit", "--cleanup=verbatim", "-F", "-"]; };
  assert.equal((await f.run(await picked(), { identity: BOT }, { stdin: "work" })).exit_code, 0);
  assert.equal(await f.people(), "Molis Bot <bot@example.test>|Molis Bot <bot@example.test>");
  assert.equal((await f.run(await picked(), undefined, { stdin: "work" })).exit_code, 0);
  assert.match(await f.people(), /^Fixture <fixture@example\.invalid>\|Configured </u);
});

test("S-53 S-git-plugin-command-scope ⑧ the commit of a merge or a pull is signed as reviewed, whatever the branch's own merge options say", async t => {
  const f = await setup(t), remote = path.join(f.root, "remote");
  await exec("git", ["clone", "-q", f.out, remote], { env: CLEAN_GIT_ENV });
  await f.git("remote", "add", "origin", remote); await f.git("fetch", "-q", "origin");
  await f.git("config", "branch.main.remote", "origin"); await f.git("config", "branch.main.merge", "refs/heads/main");
  let count = 0;
  /** Something to merge that is no fast forward, on a branch or at the remote. */
  const diverge = async (at: string, branch: string) => {
    const there = (...args: string[]) => exec("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: at, env: CLEAN_GIT_ENV });
    await there("switch", "-q", branch); await writeFile(path.join(at, `theirs-${++count}.txt`), "x\n"); await there("add", "."); await there("commit", "-qm", "theirs"); await there("switch", "-q", "main");
    await writeFile(path.join(f.out, `ours-${count}.txt`), "x\n"); await f.git("add", "."); await f.git("-c", "commit.gpgsign=false", "commit", "-qm", "ours");
  };
  await f.git("branch", "other");
  const merge = async (as?: PluginReviewCommitAs) => { await diverge(f.out, "other"); return f.run(["merge", "--no-edit", "--end-of-options", "other"], as); };
  const pull = async (as?: PluginReviewCommitAs) => { await diverge(remote, "main"); return f.run(["pull", "--no-rebase", "--no-edit"], as); };
  for (const [name, make] of [["merge", merge], ["pull", pull]] as const) {
    for (const against of ["--no-gpg-sign", `--gpg-sign=key::${f.other}`]) {
      await f.git("config", "branch.main.mergeOptions", against);
      assert.deepEqual([(await make({ signature: { ssh: f.held }, identity: BOT })).exit_code, await f.verdict(), await f.people()], [0, "G", "Molis Bot <bot@example.test>|Molis Bot <bot@example.test>"], `${name} against ${against}`);
    }
    // Unsigned as reviewed, and unsigned as the configuration says: `mergeOptions` is no part of what the card tells.
    for (const as of [{ signature: "none" } as const, undefined]) {
      assert.equal((await make(as)).exit_code, 0, name);
      assert.doesNotMatch(await f.git("cat-file", "commit", "HEAD"), /^gpgsig/mu, name);
      assert.equal((await f.git("rev-list", "--parents", "-1", "HEAD")).trim().split(" ").length, 3, "a merge commit was made");
    }
  }
  assert.equal(await f.ran(), false);
});

test("S-53 S-git-plugin-command-scope ⑧ a key the agent does not hold, an identity Git would make up and a preset that names either are refused, and nothing is committed", async t => {
  const f = await setup(t), head = await f.git("rev-parse", "HEAD");
  await assert.rejects(f.commit({ signature: { ssh: f.other } }), { code: "vcs.signing_key_missing", text_key: "workbench.plugin-vcs.error.signing-key-missing" });
  // Only the review says it: a run cannot.
  for (const preset of [{ ssh_signature: f.held }, "no-signature", { identity: BOT }]) await assert.rejects(f.commit(undefined, [preset]), { code: "vcs.value_invalid" }, JSON.stringify(preset));
  for (const flag of ["--gpg-sign", "--no-gpg-sign", "--author=A <a@b.c>"]) await assert.rejects(f.run(["commit", flag, "--cleanup=verbatim", "-F", "-"], undefined, { stdin: "work" }), { code: /^vcs\./u }, flag);
  assert.equal(f.requests.filter(request => request.purpose === "run").length, 0);
  // What makes no commit is not touched by it.
  assert.equal((await f.run(["switch", "--create=other"], { signature: { ssh: f.held }, identity: BOT })).exit_code, 0);
  assert.deepEqual(f.requests.filter(request => request.purpose === "run").map(request => request.argv.filter(part => /sign|author/u.test(part))), [[]]);

  const who = (identity?: { name: string; email: string }) => f.reader().commitIdentity({ directory: { workspace_id: "out" }, ...(identity ? { identity } : {}) });
  assert.deepEqual(await who(), { author: { name: "Author by config", email: "configured@example.test" }, committer: { name: "Configured", email: "configured@example.test" } });
  assert.deepEqual((await who({ name: '"Lin" Wan,', email: "'lin@example.test;" }))?.author, { name: 'Lin" Wan', email: "lin@example.test" }, "as Git keeps it");
  for (const unseen of ["\u001b[2J", "\u202e", "\u200b", "\t"]) await assert.rejects(who({ name: `Lin${unseen}Wan`, email: "lin@example.test" }), { code: "vcs.value_invalid" });
  assert.equal((await who({ name: "علی\u200cرضا", email: "a@b.c" }))?.author.name, "علی\u200cرضا", "a joiner is part of a name");
  assert.equal(await who({ name: "<>", email: "a@b.c" }), null);
  for (const key of ["user.name", "user.email"]) await f.git("config", "--local", "--unset", key);
  await f.git("config", "--local", "author.email", "author@example.test");
  assert.equal(await who(), null, "an author and nobody to commit it");
  for (const key of ["author.name", "author.email"]) await f.git("config", "--local", "--unset", key);
  assert.equal(await who(), null, "no name from the computer's account");
  await assert.rejects(f.run(["pull", "--no-edit"], { identity: BOT }), { code: "vcs.value_invalid" }, "a rebase would keep the first authors");
  const made = await f.commit();
  assert.notEqual(made.exit_code, 0); assert.match(made.stderr, /useConfigOnly|auto-detection/u);
  assert.equal(await f.git("rev-parse", "HEAD"), head);
  assert.equal(await f.ran(), false);
  // The page may read how a commit is signed, and no other personal setting.
  const read = (key: string) => f.reader().run({ program: "git", args: ["config", "--get-all", key], directory: { workspace_id: "out" } });
  assert.equal((await read("gpg.format")).stdout.trim(), "ssh");
  for (const key of ["user.email", "credential.helper", "user.password", "gpg.ssh.program", "http.extraheader"]) await assert.rejects(read(key), { code: "vcs.config_refused" }, key);
});

/** A Home whose Git runs with the identity and the agent made here. */
async function hosted(t: TestContext) {
  const agent = await setup(t);
  await writeFile(asPersonOf(t, agent), "[user]\n\tname = Lin Wan\n\temail = lin@example.test\n");
  const f = await gitHomeHost(t, { plugins: [builtinPluginUuid("git")] });
  return { agent, f, reviews: f.agent.agentHost.reviews };
}

test("S-50 any plugin's review says in the platform's words who its commits are by and how they are signed, and one taken back never runs", { timeout: 180_000 }, async t => {
  const { agent, f, reviews } = await hosted(t), id = testPluginUuid("com.example.committer"), own = `${id}.review.label`, fail = { code: "actions.input_invalid" };
  const plugins = reviewPlugins(f.host, f.reference, path.join(f.root, "plugins.sqlite"), { reviewPorts: () => f.agent.pluginReviews, home: f.home });
  t.after(() => plugins.close());
  const define = (name: string): ActionDefinition<Record<string, unknown>, Record<string, unknown>> => ({ capability_id: `committer.${name}`, operation: "command", action: { title: name, description: name, kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: ["committer:ask", "vcs:run"], subject_kinds: [], input_schema: { type: "object" } } });
  const [ask, take] = [define("ask"), define("take")];
  let hold: Promise<void> | undefined, executing = () => {};
  await plugins.start(id, [{ permission: "committer:ask", reason: "Asks" }, { permission: "review:committer-op", reason: "Commits" }, { permission: "vcs:run", reason: "Runs git" }], ["committer:ask", "review:committer-op", "vcs:run"], { vcs: { programs: ["git"] }, definitions: [ask, take], handlers: context => [
    { ...ask, handle: (_caller: unknown, { operation_id, commit_as }: { operation_id: string; commit_as?: PluginReviewCommitAs }) => context.services!.reviews!.prepare({ kind: "committer-op", operation_id, workspace_id: f.workspaceId, proposal_fingerprint: operation_id,
      document: { shape: "operation", action_text: { owner: id, key: own }, fields: [] }, ...(commit_as === undefined ? {} : { commit_as }) }, { check() {}, async execute({ vcs }) {
        executing(); await hold;
        const made = await vcs!.run({ program: "git", args: ["commit", "--cleanup=verbatim", "-F", "-"], directory: { workspace_id: f.workspaceId }, stdin: "work" });
        assert.equal(made.exit_code, 0, made.stderr);
      } }) },
    { ...take, handle: async (_caller: unknown, input: { review_id: string }) => ({ withdrawn: await context.services!.reviews!.withdraw(input) }) },
  ] as never });
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: f.projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["committer:ask", "vcs:run"] }, client = f.host.actionClient(f.reference);
  const prepare = async (operation_id: string, commit_as?: unknown) => (await client.invoke(caller, ask, { operation_id, ...(commit_as === undefined ? {} : { commit_as }) }) as { review_id: string }).review_id;
  const withdraw = async (review_id: string) => (await client.invoke(caller, take, { review_id }) as { withdrawn: boolean }).withdrawn;
  const approve = (review_id: string) => reviews.respond({ review_id, version: reviews.get(review_id)!.reference.version, decision: "approve", actor_id: "web-user" });
  const change = async (text: string) => { await writeFile(path.join(f.repo, "README.md"), text + "\n"); f.git("add", "."); };

  // Not one key in the agent's plain form, not one line Git would keep as written: refused before anyone is asked.
  for (const commit_as of [{}, { signature: "off" }, { signature: { ssh: agent.held + " a comment" } }, { signature: { ssh: "/Users/x/.ssh/id_ed25519" } }, { signature: { ssh: agent.held, program: "x" } }, { identity: { name: "A" } }, { identity: BOT, note: "x" },
    { identity: { name: "A <b>", email: "a@b.c" } }, { identity: { name: "A\nB", email: "a@b.c" } }, { identity: { name: "A\u202eB", email: "a@b.c" } }, { identity: { name: "", email: "a@b.c" } }, { identity: { name: "Lin,", email: "a@b.c" } }]) await assert.rejects(prepare("operation-refused", commit_as), fail, JSON.stringify(commit_as));
  await assert.rejects(prepare("operation-refused", { signature: { ssh: agent.other } }), { code: "vcs.signing_key_missing" });
  assert.deepEqual(reviews.list(f.projectId), []);

  await change("signed");
  const signed = await prepare("operation-signed", { signature: { ssh: agent.held }, identity: BOT }), document = reviews.get(signed)!.document;
  assert.ok(document.kind === "operation");
  assert.deepEqual(document.fields, [
    { label_text: { owner: "workbench", key: "workbench.review.commit-author" }, value: "Molis Bot <bot@example.test>" },
    { label_text: { owner: "workbench", key: "workbench.review.commit-signature" }, value_text: { owner: "workbench", key: "workbench.review.signed-ssh", args: textArgs({ key: "work laptop", fingerprint: agent.fingerprint }) } },
  ], "though the plugin said nothing of either");
  // The same proposal is one review; the same id for another signature is not that review.
  await assert.rejects(prepare("operation-signed", { signature: "none", identity: BOT }), { code: "actions.conflict" });
  assert.equal((await approve(signed)).effect_error, null);
  assert.equal(f.git("log", "-1", "--format=%an <%ae>").trim(), "Molis Bot <bot@example.test>");
  assert.match(f.git("cat-file", "commit", "HEAD"), /^gpgsig -----BEGIN SSH SIGNATURE-----/mu);

  // Asked twice, as after a lost answer: what is taken back is the one review there is.
  await change("taken back");
  const head = f.git("rev-parse", "HEAD"), twice = await prepare("operation-twice", { signature: "none" });
  assert.equal(await prepare("operation-twice", { signature: "none" }), twice);
  assert.equal(await withdraw(twice), true);
  assert.equal(reviews.receipt(twice)?.status, "cancelled");
  await assert.rejects(approve(twice), { code: "agent.review_already_decided" });
  assert.equal(await withdraw(twice), false);
  assert.equal(f.git("rev-parse", "HEAD"), head);
  // Approved first: it runs, and taking it back says so.
  const running = await prepare("operation-running"), started = new Promise<void>(resolve => { executing = resolve; });
  let release = () => {}; hold = new Promise(resolve => { release = resolve; });
  const approved = approve(running);
  await started;
  assert.equal(await withdraw(running), false);
  release();
  assert.equal((await approved).effect_error, null);
  assert.notEqual(f.git("rev-parse", "HEAD"), head);
});

test("a project's choice is what the review says and what the approved commit carries, and what waits can be taken back", { timeout: 180_000 }, async t => {
  const { agent, f, reviews } = await hosted(t);
  const caller: ActionCallContext = await f.host.localPersonContext(f.reference), git = bindActionClient(f.host.actionClient(f.reference), () => caller);
  await startProjectPlugins(f.host, f.reference);
  const configured = { identity: { name: "Lin Wan", email: "lin@example.test" }, signs_with: null };
  const listed = { public_key: agent.held, name: "work laptop", fingerprint: agent.fingerprint };
  assert.deepEqual(await git.invoke(gitActions.signingRead, {}), { how: "git", identity: null, key: null, configured, keys: [listed], missing: null });

  const ask = async (operation_id: string) => {
    await writeFile(path.join(f.repo, "README.md"), operation_id + "\n"); f.git("add", ".");
    const read = await git.invoke(gitActions.inspect, { workspace_id: f.workspaceId, kind: "summary" });
    assert.ok(read.outcome === "summary");
    const { review_id } = await git.invoke(gitActions.prepareOperation, { workspace_id: f.workspaceId, operation_id, revision: read.revision, operation: { action: "commit", message: "work" } });
    const document = reviews.get(review_id)!.document;
    assert.ok(document.kind === "operation");
    return { review_id, said: document.fields.filter(field => "key" in field.label_text && /\.(?:commit-)?(?:author|signature)$/u.test(field.label_text.key)).map(field => field.value ?? (field.value_text && "key" in field.value_text ? field.value_text.key : null)) };
  };
  const approve = (review_id: string) => reviews.respond({ review_id, version: reviews.get(review_id)!.reference.version, decision: "approve", actor_id: "web-user" });
  const reject = async (review_id: string) => { if (reviews.receipt(review_id)?.status === "pending") await reviews.respond({ review_id, version: reviews.get(review_id)!.reference.version, decision: "reject", actor_id: "web-user" }); };
  const first = await ask("operation-first");
  assert.deepEqual(first.said, ["Lin Wan <lin@example.test>", "git.review.value.unsigned"], "as the person's Git is set up");

  // Changed while the first waits: it cannot be edited, so it is taken back and asked again.
  await assert.rejects(git.invoke(gitActions.signingSet, { how: "ssh", public_key: agent.other, identity: null }), { code: "git.invalid", text_key: "git.error.signing.key-missing" });
  await assert.rejects(git.invoke(gitActions.signingSet, { how: "git", identity: { name: "Molis", email: "nowhere" } }), { code: "git.invalid", text_key: "git.error.signing.identity" });
  await assert.rejects(git.invoke(gitActions.signingSet, { how: "git", identity: { name: '"Molis"', email: "bot@example.test" } }), { code: "git.invalid", text_key: "git.error.signing.identity-kept" }, "Git would drop the quotes, so the person says what they want");
  const chosen = await git.invoke(gitActions.signingSet, { how: "ssh", public_key: agent.held, identity: { name: "Molis Bot", email: "bot@example.test" } });
  assert.deepEqual([chosen.how, chosen.key, chosen.identity], ["ssh", { ...listed, held: true }, { name: "Molis Bot", email: "bot@example.test" }]);
  assert.deepEqual(await git.invoke(gitActions.withdrawOperation, { review_id: first.review_id }), { withdrawn: true });
  assert.equal(reviews.receipt(first.review_id)?.status, "cancelled");
  assert.deepEqual(await git.invoke(gitActions.withdrawOperation, { review_id: first.review_id }), { withdrawn: false });
  const second = await ask("operation-second");
  assert.deepEqual(second.said, ["Molis Bot <bot@example.test>", "workbench.review.signed-ssh"], "each said once");
  assert.equal((await approve(second.review_id)).effect_error, null);
  assert.equal(f.git("log", "-1", "--format=%an <%ae>").trim(), "Molis Bot <bot@example.test>");
  assert.match(f.git("cat-file", "commit", "HEAD"), /^gpgsig -----BEGIN SSH SIGNATURE-----/mu);
  assert.deepEqual(await git.invoke(gitActions.withdrawOperation, { review_id: second.review_id }), { withdrawn: false }, "what was approved stands");

  // One review for a commit and its push shows its files, and says and does the same.
  const bare = path.join(f.root, "remote.git"), branch = f.git("symbolic-ref", "--short", "HEAD").trim();
  f.git("init", "-q", "--bare", bare); f.git("remote", "add", "origin", bare);
  await writeFile(path.join(f.repo, "README.md"), "pushed\n");
  const read = await git.invoke(gitActions.inspect, { workspace_id: f.workspaceId, kind: "summary" });
  assert.ok(read.outcome === "summary");
  const { review_id: both } = await git.invoke(gitActions.prepareRemoteOperation, { workspace_id: f.workspaceId, operation_id: "operation-both", revision: read.revision, operation: { action: "commit-push", paths: ["README.md"], message: "both", remote: "origin" } });
  const card = reviews.get(both)!.document;
  assert.ok(card.kind === "file-changes");
  assert.deepEqual(card.fields!.slice(-2).map(field => field.value ?? (field.value_text && "key" in field.value_text ? field.value_text.key : null)), ["Molis Bot <bot@example.test>", "workbench.review.signed-ssh"]);
  assert.equal((await approve(both)).effect_error, null);
  assert.equal(f.git("log", "-1", "--format=%an <%ae>|%s").trim(), "Molis Bot <bot@example.test>|both");
  assert.match(f.git("cat-file", "commit", "HEAD"), /^gpgsig -----BEGIN SSH SIGNATURE-----/mu);
  assert.equal(f.git("--git-dir", bare, "rev-parse", branch), f.git("rev-parse", "HEAD"));

  // What the review says of Git's own settings must still hold when it runs.
  await git.invoke(gitActions.signingSet, { how: "git", identity: null });
  const third = await ask("operation-third"), head = f.git("rev-parse", "HEAD");
  f.git("config", "--local", "commit.gpgsign", "true");
  const refused = await approve(third.review_id).then(receipt => receipt.effect_error, error => error);
  assert.match(JSON.stringify(refused) + String(refused?.code), /git\.(?:changed|error\.signing\.changed)/u);
  assert.equal(f.git("rev-parse", "HEAD"), head);
  await reject(third.review_id);
  f.git("config", "--local", "--unset", "commit.gpgsign");

  // A picked commit keeps its author, and the card names them.
  await writeFile(path.join(f.repo, ".git", "CHERRY_PICK_HEAD"), f.git("rev-parse", "HEAD"));
  const picked = await ask("operation-picked"), said = reviews.get(picked.review_id)!.document;
  assert.deepEqual(picked.said, ["git.review.value.picked-author", "git.review.value.unsigned"]);
  assert.ok(JSON.stringify(said).includes(JSON.stringify(textArgs({ author: "Molis Bot <bot@example.test>", committer: "Lin Wan <lin@example.test>" }))));
  assert.equal((await approve(picked.review_id)).effect_error, null);
  assert.equal(f.git("log", "-1", "--format=%an|%cn").trim(), "Molis Bot|Lin Wan");

  // Who commits is not always who wrote it.
  await writeFile(path.join(agent.root, "gitconfig"), "[user]\n\tname = Lin Wan\n[author]\n\temail = writes@example.test\n[committer]\n\temail = commits@example.test\n");
  const two = await ask("operation-two-people");
  assert.deepEqual(two.said, ["git.review.value.author-committer", "git.review.value.unsigned"]);
  assert.ok(JSON.stringify(reviews.get(two.review_id)!.document).includes(JSON.stringify(textArgs({ author: "Lin Wan <writes@example.test>", committer: "Lin Wan <commits@example.test>" }))));
  await reject(two.review_id);

  // Git would make up a name from the computer's account: said before anyone is asked, with where to fill it in.
  await writeFile(path.join(agent.root, "gitconfig"), "");
  await assert.rejects(ask("operation-nobody"), { code: "git.invalid", text_key: "git.error.signing.no-identity" });
});
