import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import type { SendAsk } from "../plugins/native/git/src/pull-send-schemas.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { fakeGithub, HEAD } from "./fixtures/github-pulls.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { openTestHome } from "./fixtures/test-home.js";

// 115-9 ③: what the person sends to a pull request waits in Git, is shown and approved on the platform's card, and goes out once. GitHub is a
// stand-in that keeps what it is sent, so a later read finds it.
async function shop(t: TestContext) {
  const s = await openTestHome(t), git = builtinPluginUuid("git");
  await homeIntegrationRegistry(s.home);
  const project = await s.createProject("Shop", [git]), root = join(s.home, "shop"), { world, respond } = fakeGithub();
  await mkdir(root);
  const run = (...args: string[]) => execFileSync("git", ["-c", "user.name=F", "-c", "user.email=f@example.test", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" });
  run("init", "-q", "-b", "main"); run("commit", "-q", "--allow-empty", "-m", "init"); run("remote", "add", "origin", "git@github.com:corner-coffee/shop-site.git");
  oauthNetwork(t, respond);
  await setProjectDefaultFolder(s.web, project.project_id, root);
  const caller = await s.host.localPersonContext(project.reference), actions = bindActionClient(s.host.actionClient(project.reference), () => caller);
  const install = (await actions.discoverOne(gitActions.pullsAsk))!.provider.plugin_install_id!;
  const [other, mine] = withConnectorConnections(s.home, store => ["Another", "linwan"].map(displayName => store.createToken({ serviceId: "github", displayName, token: "private-key-" + displayName }).connection_id));
  withConnectorConnections(s.home, store => store.bind({ scopeId: pluginBindingScope({ install_id: install }), pluginId: git, slotId: "github", serviceId: "github", connectionId: mine! }));
  const post = async (path: string, body: object, headers: Record<string, string> = {}) => {
    const answer = await fetch(`${s.origin}/projects/${project.project_id}/api/host/${path}`, { method: "POST", body: JSON.stringify(body), headers: { origin: s.origin, "content-type": "application/json", "x-molis-work-control-token": s.controlToken, "x-molis-work-idempotency-key": randomUUID(), ...headers } });
    return await answer.json() as Record<string, any>;
  };
  const { page_id } = await post("plugin-pages", { plugin_id: git });
  const card = (body: object) => post("plugin-page-send", body, { "x-molis-context-page": page_id });
  const ask = async (what: SendAsk) => (await actions.invoke(gitActions.pullsAsk, { what })).send;
  /** The card for one send, and the person's press on it with what they wrote. */
  const read = (request_id: string) => card({ operation: "read", action: "git.pulls.send", request_id });
  const press = async (request_id: string, change: (input: Record<string, any>) => Record<string, any> = input => input) => {
    const shown = await read(request_id);
    return card({ operation: "send", action: "git.pulls.send", request_id, sends: shown.sends, input: { ...change(shown.input), account: shown.accounts[0].account }, request_key: randomUUID() });
  };
  const waiting = async (number?: number) => (await actions.invoke(gitActions.pullsSends, number === undefined ? {} : { number })).sends;
  return { world, actions, ask, read, press, waiting, mine, other, run };
}

test("a reply goes out as the person wrote it on the card, once, from the account chosen for Git", { timeout: 120_000 }, async t => {
  const s = await shop(t), asked = await s.ask({ kind: "reply", number: 18, thread_id: "t1", comment_id: 1001 });
  assert.deepEqual([asked.kind, asked.target, asked.state, s.world.writes.length], ["reply", "t1", "waiting", 0], "nothing goes out by asking");
  const shown = await s.read(asked.id);
  assert.deepEqual([shown.input, shown.accounts.map((row: { account: string }) => row.account)], [{ owner: "corner-coffee", repository: "shop-site", number: 18, comment_id: 1001, body: "" }, [s.mine]], "only the account on Git's own place is offered");
  assert.deepEqual(shown.rows.map((row: { at: unknown; kind: string; needed?: true }) => [row.at, row.kind, row.needed ?? false]), [[["owner"], "fact", false], [["repository"], "fact", false], [["number"], "fact", false], [["comment_id"], "fact", false], [["body"], "text", true]]);
  assert.equal((await s.press(asked.id)).code, "actions.input_invalid", "a blank reply is not one");
  assert.deepEqual(await s.press(asked.id, input => ({ ...input, body: "Closed by then.\n\nFixed." })), { decided: true });
  assert.deepEqual(s.world.writes, [{ method: "POST", path: "/repos/corner-coffee/shop-site/pulls/18/comments/1001/replies", body: { body: "Closed by then.\n\nFixed." } }]);
  assert.deepEqual(await s.waiting(18), []);
  assert.ok((await s.read(asked.id)).code, "what went out no longer waits");
  assert.equal((await s.actions.invoke(gitActions.pullsDiscussion, { number: 18 })).threads[0]!.comments.at(-1)!.body, "Closed by then.\n\nFixed.");
});

test("a review shows each comment with its line, and goes out as one", { timeout: 120_000 }, async t => {
  const s = await shop(t), { id } = await s.ask({ kind: "review", number: 21, head_sha: "21".padEnd(40, "0"), verdict: "changes", summary: " Two things ", notes: [{ path: "src/pages/MenuList.tsx", line: 4, side: "after", text: "No height" }, { path: "AGENTS.md", line: 4, side: "before", text: "Keep this" }] });
  const { rows } = await s.read(id), notes = rows.filter((row: { at: unknown[] }) => row.at[0] === "comments");
  assert.deepEqual(notes.map((row: { at: unknown; kind: string }) => [row.at, row.kind]), [[["comments", 0, "body"], "text"], [["comments", 1, "body"], "text"]]);
  assert.match(notes[0].label, /MenuList\.tsx · 4/u);
  assert.deepEqual(await s.press(id, input => ({ ...input, comments: [{ ...input.comments[0], body: "It has no height, so the list jumps." }, input.comments[1]] })), { decided: true });
  assert.deepEqual(s.world.writes[0]!.body, { commit_id: "21".padEnd(40, "0"), event: "REQUEST_CHANGES", body: "Two things", comments: [{ path: "src/pages/MenuList.tsx", line: 4, side: "RIGHT", body: "It has no height, so the list jumps." }, { path: "AGENTS.md", line: 4, side: "LEFT", body: "Keep this" }] });
});

test("a refused send waits again with its reason, and one cut off is looked for before anything is sent twice", { timeout: 120_000 }, async t => {
  const s = await shop(t), comment = { kind: "comment", number: 18 } as const, words = (input: Record<string, any>) => ({ ...input, body: "Thanks" });
  s.world.nextWrite = 404;
  const { id } = await s.ask(comment);
  assert.deepEqual(await s.press(id, words), { decided: true });
  const [refused] = await s.waiting(18);
  assert.equal(refused!.state, "waiting");
  assert.ok(refused!.problem);
  assert.equal((await s.read(id)).input.body, "Thanks", "what was written is still there");

  // The connection drops before it arrives: GitHub has nothing of it, so it can go again.
  s.world.nextWrite = "lost-before";
  await s.press(id);
  assert.equal((await s.waiting(18))[0]!.state, "unknown");
  await assert.rejects(s.ask(comment), { code: "git.changed", text_key: "git.error.sends.unsettled" });
  assert.deepEqual(await s.actions.invoke(gitActions.pullsCheckSend, { id }).then(({ send }) => [send.state, send.problem?.text_key]), ["waiting", "git.sends.not-there"]);
  // It drops after it arrived: found there, it is not sent again.
  s.world.nextWrite = "lost-after";
  await s.press(id);
  assert.equal((await s.waiting(18))[0]!.state, "unknown");
  assert.equal((await s.actions.invoke(gitActions.pullsCheckSend, { id })).send.state, "sent");
  assert.deepEqual([s.world.writes.length, (await s.waiting(18)).length], [1, 0]);
});

test("a merge names the commit that was read, and settling a thread or running a check again takes one press", { timeout: 120_000 }, async t => {
  const s = await shop(t), merge = { kind: "merge", number: 18, head_sha: HEAD, method: "squash" } as const;
  assert.deepEqual((await s.actions.invoke(gitActions.pullsRead, { number: 18 })).merge_methods, ["squash", "merge"], "the usual way first, and only what the repository allows");
  s.world.pulls[0]!.headRefOid = "f".repeat(40);
  const { id } = await s.ask(merge);
  await s.press(id);
  assert.deepEqual((await s.waiting(18)).map(send => send.state), ["waiting"], "someone pushed since: GitHub refuses, and says so for sure");
  s.world.pulls[0]!.headRefOid = HEAD;
  await s.press(id);
  assert.equal((await s.actions.invoke(gitActions.pullsRead, { number: 18 })).state, "merged");

  for (const what of [{ kind: "settle", number: 18, thread_id: "t1", resolved: true }, { kind: "rerun", number: 18, job_id: 9001 }] as const) await s.press((await s.ask(what)).id);
  assert.deepEqual(s.world.writes.slice(-2).map(({ path, body }) => [path, body.variables ?? body]), [["/graphql", { thread_id: "t1" }], ["/repos/corner-coffee/shop-site/actions/jobs/9001/rerun", {}]]);
});

test("a pull request goes out from the pushed branch the folder is on, from a fork too, and one that was cut off is found again", { timeout: 120_000 }, async t => {
  const s = await shop(t), create = { kind: "create", title: "Pickup", body: "- first\n- second", base: "main", draft: true } as const, refusal = (text_key: string) => ({ code: "git.invalid", text_key });
  await assert.rejects(s.ask(create), refusal("git.error.pr-push-first"), "the branch is on no remote");
  /** As a push leaves the repository, without one: nothing here reaches a network. */
  const pushed = (remote: string, branch: string) => { s.run("update-ref", `refs/remotes/${remote}/${branch}`, "HEAD"); s.run("config", `branch.${branch}.remote`, remote); s.run("config", `branch.${branch}.merge`, `refs/heads/${branch}`); };
  pushed("origin", "main");
  await assert.rejects(s.ask(create), refusal("git.error.pr-base-current"));
  s.run("switch", "-q", "-c", "pickup"); pushed("origin", "pickup"); s.run("commit", "-q", "--allow-empty", "-m", "more");
  await assert.rejects(s.ask(create), refusal("git.error.pr-push-first"), "a commit is not there yet");
  pushed("origin", "pickup");
  const opened = await s.ask(create);
  const shown = await s.read(opened.id);
  assert.deepEqual(shown.rows.filter((row: { kind: string }) => row.kind === "fixed").map((row: { at: unknown; words?: string }) => [row.at, row.words]), [[["draft"], "是"]]);
  assert.deepEqual(shown.input, { owner: "corner-coffee", repository: "shop-site", title: "Pickup", head: "pickup", base: "main", body: "- first\n- second", draft: true });
  s.world.nextWrite = "lost-after";
  await s.press(opened.id);
  await assert.rejects(s.ask(create), { text_key: "git.error.sends.unsettled" }, "not a second one before the first is looked for");
  const { send } = await s.actions.invoke(gitActions.pullsCheckSend, { id: opened.id });
  assert.deepEqual([send.state, send.result?.number, s.world.writes.length], ["sent", s.world.pulls.at(-1)!.number, 1]);

  s.run("remote", "rename", "origin", "upstream"); s.run("remote", "add", "origin", "git@github.com:linwan/shop-site.git");
  s.run("switch", "-q", "-c", "hours"); pushed("origin", "hours");
  const fork = await s.ask({ ...create, title: "Hours" });
  assert.equal(fork.target, "linwan:hours");
  s.world.nextWrite = "lost-after";
  await s.press(fork.id);
  assert.equal((await s.actions.invoke(gitActions.pullsCheckSend, { id: fork.id })).send.state, "sent");
  assert.equal(s.world.writes.at(-1)!.path, "/repos/corner-coffee/shop-site/pulls", "opened in the repository the fork came from");
});
