import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import type { SendAsk } from "../plugins/native/git/src/pull-send-schemas.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { fakeGithub, HEAD } from "./fixtures/github-pulls.js";
import { oauthNetwork, type OAuthNetworkAnswer } from "./fixtures/oauth-network.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { openTestHome } from "./fixtures/test-home.js";

// 115-9 ③: what the person sends to a pull request waits in Git, is shown and approved on the platform's card, and goes out once. GitHub is a
// stand-in that keeps what it is sent, so a later read finds it.
/** Not the Home's own lock, which is held the whole time. */
const holdsSends = (file: string): boolean => { const opened = new DatabaseSync(file, { readOnly: true }); try { return opened.prepare("SELECT 1 FROM sqlite_master WHERE name = 'git_pull_sends'").get() !== undefined; } catch { return false; } finally { opened.close(); } };
async function shop(t: TestContext, through: (respond: OAuthNetworkAnswer) => OAuthNetworkAnswer = respond => respond) {
  const s = await openTestHome(t), git = builtinPluginUuid("git");
  await homeIntegrationRegistry(s.home);
  const project = await s.createProject("Shop", [git]), root = join(s.home, "shop"), { world, respond } = fakeGithub();
  await mkdir(root);
  const run = (...args: string[]) => execFileSync("git", ["-c", "user.name=F", "-c", "user.email=f@example.test", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" });
  run("init", "-q", "-b", "main"); run("commit", "-q", "--allow-empty", "-m", "init"); run("remote", "add", "origin", "git@github.com:corner-coffee/shop-site.git");
  oauthNetwork(t, through(respond));
  await setProjectDefaultFolder(s.web, project.project_id, root);
  const caller = await s.host.localPersonContext(project.reference), actions = bindActionClient(s.host.actionClient(project.reference), () => caller);
  const install = (await actions.discoverOne(gitActions.pullsAsk))!.provider.plugin_install_id!;
  const [other, mine] = withConnectorConnections(s.home, store => ["Another", "linwan"].map(displayName => store.createToken({ serviceId: "github", displayName, token: "private-key-" + displayName }).connection_id));
  const post = async (path: string, body: object, headers: Record<string, string> = {}) => {
    const answer = await fetch(`${s.origin}/projects/${project.project_id}/api/host/${path}`, { method: "POST", body: JSON.stringify(body), headers: { origin: s.origin, "content-type": "application/json", "x-molis-work-control-token": s.controlToken, "x-molis-work-idempotency-key": randomUUID(), ...headers } });
    return await answer.json() as Record<string, any>;
  };
  const bind = (connectionId: string) => withConnectorConnections(s.home, store => store.bind({ scopeId: pluginBindingScope({ install_id: install }), pluginId: git, slotId: "github", serviceId: "github", connectionId }));
  bind(mine!);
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
  /** Looked for once nothing can still be on its way, or `after` some seconds. */
  const check = async (id: string, { after = 20, ...more }: { absent?: true; after?: number } = {}) => {
    if (after) {
      const kept = new DatabaseSync(sends(), { timeout: 10_000 }), times = ["attempted_at", "lost_at", "moved_at"] as const, row = kept.prepare("SELECT attempted_at, lost_at, moved_at FROM git_pull_sends WHERE send_id = ?").get(id)!;
      kept.prepare("UPDATE git_pull_sends SET attempted_at = ?, lost_at = ?, moved_at = ? WHERE send_id = ?").run(...times.map(name => row[name] === null ? null : new Date(Date.parse(String(row[name])) - after * 1000).toISOString()), id);
      kept.close();
    }
    const { send } = await actions.invoke(gitActions.pullsCheckSend, { id, ...more });
    return [send.state, send.problem];
  };
  /** Git's own database in this Home. */
  const sends = (): string => readdirSync(s.home, { recursive: true, encoding: "utf8" }).map(name => join(s.home, name)).find(file => /\.(?:sqlite|db)$/u.test(file) && holdsSends(file))!;
  return { world, actions, ask, read, press, waiting, check, bind, mine: mine!, other: other!, run };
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
  assert.equal(refused!.problem, "refused");
  // As the page does it: the person presses Comment again.
  assert.equal((await s.ask(comment)).id, id);
  assert.equal((await s.read(id)).input.body, "Thanks", "what was written is still there");

  // The connection drops before it arrives: GitHub has nothing of it, so it can go again.
  s.world.nextWrite = "lost-before";
  await s.press(id);
  assert.equal((await s.waiting(18))[0]!.state, "unknown");
  await assert.rejects(s.ask(comment), { code: "git.changed", text_key: "git.error.sends.unsettled" });
  assert.deepEqual(await s.check(id, { after: 0 }), ["unknown", "soon"], "GitHub may still be at it");
  assert.deepEqual(await s.check(id, { after: 0, absent: true }), ["unknown", "soon"], "whoever looked");
  assert.deepEqual(await s.check(id), ["waiting", "not-there"]);
  await s.ask(comment);
  // It drops after it arrived: found there, it is not sent again.
  s.world.nextWrite = "lost-after";
  await s.press(id);
  assert.equal((await s.waiting(18))[0]!.state, "unknown");
  assert.deepEqual(await s.check(id), ["sent", null]);
  assert.deepEqual([s.world.writes.length, (await s.waiting(18)).length], [1, 0]);
});

test("what was changed on the card stays when it is asked for again, and what the page now asks differently is taken from the page", { timeout: 120_000 }, async t => {
  const s = await shop(t), line = { kind: "line", number: 18, head_sha: HEAD, path: "src/components/OrderPanel.tsx", line: 8, side: "after" } as const;
  s.world.nextWrite = 422;
  const { id } = await s.ask(line);
  await s.press(id, input => ({ ...input, body: "Name this" }));
  await s.ask({ ...line, head_sha: "f".repeat(40) });
  const { input } = await s.read(id);
  assert.deepEqual([input.body, input.commit_id], ["Name this", "f".repeat(40)], "the same words, at the commit the line was pressed on now");
  // A summary left empty by the page and written on the card; then the page itself says something else.
  const review = { kind: "review" as const, number: 21, head_sha: "21".padEnd(40, "0"), verdict: "changes" as const, summary: "Two things", notes: [] };
  s.world.nextWrite = 403;
  const asked = await s.ask(review);
  await s.press(asked.id, given => ({ ...given, body: "Two things, and a third" }));
  assert.deepEqual((await s.waiting(21)).map(send => [send.state, send.problem]), [["waiting", "signed-out"]], "GitHub said no for sure");
  await s.ask(review);
  assert.equal((await s.read(asked.id)).input.body, "Two things, and a third");
  await s.ask({ ...review, summary: "One thing" });
  assert.equal((await s.read(asked.id)).input.body, "One thing");
  // One more note leaves what was changed in the first.
  const note = { path: "AGENTS.md", line: 4, side: "before" as const, text: "Keep this" };
  await s.ask({ ...review, notes: [note] });
  s.world.nextWrite = 403;
  await s.press(asked.id, given => ({ ...given, comments: [{ ...given.comments[0], body: "Keep this, please" }] }));
  await s.ask({ ...review, notes: [note, { ...note, line: 5, text: "And this" }] });
  assert.deepEqual((await s.read(asked.id)).input.comments.map((one: { body: string }) => one.body), ["Keep this, please", "And this"]);
  await s.press(asked.id);
  const [posted] = await s.waiting(21);
  assert.deepEqual([posted!.state, typeof posted!.attempted_at], ["sent", "string"], "the page is told, to clear a draft it still holds");
  assert.deepEqual(posted!.wrote, { summary: "Two things", notes: [note, { ...note, line: 5, text: "And this" }] }, "by what the page gave, not by what was changed on the card");
});

test("S-irreversible-callers a send that was cut off goes again only when everything was looked at and it is not there; otherwise the person looks", { timeout: 240_000 }, async t => {
  const s = await shop(t), words = (body: string) => (input: Record<string, any>) => ({ ...input, body }), first = s.world.pulls[0]! as { comments: Record<string, any>[]; threads: Record<string, any>[] };
  const cut = async (what: SendAsk, body: string, fate: "lost-before" | "lost-after" = "lost-after") => { const { id } = await s.ask(what); s.world.nextWrite = fate; await s.press(id, body ? words(body) : undefined); return id; };
  const comment = { kind: "comment", number: 18 } as const, line = { kind: "line", number: 18, head_sha: HEAD, path: "src/components/OrderPanel.tsx", line: 8, side: "after" } as const;

  await t.test("it left from an account that is not Git's any more", async () => {
    const id = await cut(comment, "From one account");
    first.comments.at(-1)!.viewerDidAuthor = false;
    s.bind(s.other);
    assert.deepEqual(await s.check(id), ["unknown", "unsure"]);
    await assert.rejects(s.ask(comment), { text_key: "git.error.sends.unsettled" });
    s.bind(s.mine); first.comments.at(-1)!.viewerDidAuthor = true;
    assert.deepEqual(await s.check(id), ["sent", null]);
  });
  await t.test("the discussion is longer than is read, and the person says what they saw", async () => {
    const id = await cut(comment, "In a long discussion", "lost-before");
    s.world.endless = true;
    assert.deepEqual(await s.check(id, { after: 0, absent: true }), ["unknown", "soon"], "told why it does not end yet");
    // Looking does not start the wait again: sixteen seconds after it was lost, and six after it was looked for, what they say stands.
    assert.deepEqual(await s.check(id, { after: 10 }), ["unknown", "unsure"]);
    assert.match((await s.waiting(18))[0]!.place_url, /^https:\/\/github\.com\/corner-coffee\/shop-site\/pull\/18$/u);
    assert.deepEqual(await s.check(id, { after: 6, absent: true }), ["waiting", null]);
    s.world.endless = false;
    await s.ask(comment);
    assert.equal((await s.read(id)).input.body, "In a long discussion");
    await s.press(id);
  });
  await t.test("the line moved with a push", async () => {
    const id = await cut(line, "Name this");
    Object.assign(first.threads.at(-1)!, { line: 11 });
    assert.deepEqual(await s.check(id), ["sent", null]);
  });
  await t.test("the folder leads to another repository now", async () => {
    const id = await cut(comment, "Before the move");
    s.run("remote", "set-url", "origin", "git@github.com:someone/other.git");
    s.world.requests.length = 0;
    assert.deepEqual(await s.check(id), ["sent", null]);
    assert.deepEqual(s.world.requests.map(({ variables }) => `${variables.owner}/${variables.repository}`), ["corner-coffee/shop-site"]);
    s.run("remote", "set-url", "origin", "git@github.com:corner-coffee/shop-site.git");
  });
  await t.test("this computer's clock is off, either way", async () => {
    for (const clock of [-600_000, 600_000]) {
      s.world.clock = clock;
      assert.deepEqual(await s.check(await cut(comment, `Clock ${clock}`)), ["sent", null]);
      // The same words from long ago are not this send.
      first.comments.push({ ...first.comments.at(-1)!, id: "old" + clock, body: "Bump", createdAt: "2026-12-01T00:00:00Z" });
      const id = await cut(comment, "Bump", "lost-before");
      assert.deepEqual(await s.check(id), ["waiting", "not-there"]);
      await s.press(id);
    }
    s.world.clock = 0;
  });
  await t.test("a review is there with its verdict and its notes, not with any comment of the person's", async () => {
    const pull = s.world.pulls.find(one => one.number === 21)! as { headRefOid: string; reviews: Record<string, any>[] }, note = { path: "AGENTS.md", line: 4, side: "before" as const, text: "Keep this" }, review: SendAsk & { kind: "review" } = { kind: "review", number: 21, head_sha: pull.headRefOid, verdict: "approve", summary: "", notes: [note] };
    await s.press((await s.ask({ kind: "line", number: 21, head_sha: pull.headRefOid, path: "src/pages/MenuList.tsx", line: 4, side: "after" })).id, words("On its own"));
    assert.deepEqual([pull.reviews.at(-1)!.state, pull.reviews.at(-1)!.body], ["COMMENTED", ""]);
    const id = await cut(review, "", "lost-before");
    assert.deepEqual(await s.check(id), ["waiting", "not-there"]);
    s.world.nextWrite = "lost-after";
    await s.press(id);
    assert.deepEqual(await s.check(id), ["sent", null]);
    const silent = await cut({ ...review, verdict: "comment", notes: [{ ...note, text: "Another" }] }, "", "lost-before");
    assert.deepEqual(await s.check(silent), ["waiting", "not-there"], "nor with a review around another comment");
  });
  await t.test("the list of pull requests cannot be read", async () => {
    s.run("switch", "-q", "-c", "pickup"); s.run("update-ref", "refs/remotes/origin/pickup", "HEAD"); s.run("config", "branch.pickup.remote", "origin"); s.run("config", "branch.pickup.merge", "refs/heads/pickup");
    const id = await cut({ kind: "create", title: "Pickup", body: "", base: "main", draft: false }, "");
    s.world.answer = () => new Response("{}", { status: 401 });
    assert.deepEqual(await s.check(id), ["unknown", "unsure"]);
    s.world.answer = null;
    assert.deepEqual(await s.check(id), ["sent", null]);
  });
});

test("while GitHub is slow to take a send, nobody looks for it yet, and the folder's other commands go on", { timeout: 120_000 }, async t => {
  let reached = () => {}, release = () => {};
  const there = new Promise<void>(resolve => { reached = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
  const s = await shop(t, respond => async (url, init) => { if (init.method === "POST" && url.endsWith("/issues/18/comments")) { reached(); await held; } return respond(url, init); });
  const { id } = await s.ask({ kind: "comment", number: 18 }), pressed = s.press(id, input => ({ ...input, body: "Thanks" }));
  await there;
  assert.deepEqual(await s.check(id, { after: 0 }), ["sending", null], "a second window asks");
  assert.deepEqual(await s.check(id, { after: 0, absent: true }), ["sending", null]);
  assert.deepEqual(await s.actions.invoke(gitActions.pullsHandle, { comment_id: "c2", handled: true }), { handled: true });
  // GitHub does not answer at all: it is not there, and this computer still waits, so only the person can say so.
  assert.deepEqual(await s.check(id), ["unknown", "unsure"]);
  release();
  assert.deepEqual(await pressed, { decided: true });
  assert.deepEqual([s.world.writes.length, (await s.waiting(18)).length], [1, 0], "the answer that did come settles it");
});

test("an answer that is lost while it is looked for is one just lost: not being there says nothing yet", { timeout: 120_000 }, async t => {
  const step = () => { let done = () => {}; return { reached: new Promise<void>(resolve => { done = resolve; }), done: () => done() }; };
  const left = step(), lost = step(), looked = step(), read = step();
  let looking = false;
  const s = await shop(t, respond => async (url, init) => {
    if (init.method === "POST" && url.endsWith("/issues/18/comments")) { left.done(); await lost.reached; throw new Error("reset"); }
    if (looking) { looked.done(); await read.reached; }
    return respond(url, init);
  });
  const { id } = await s.ask({ kind: "comment", number: 18 }), pressed = s.press(id, input => ({ ...input, body: "Thanks" }));
  await left.reached;
  looking = true;
  const checked = s.check(id, { after: 17 });
  await looked.reached;
  lost.done(); await pressed; read.done();
  assert.deepEqual(await checked, ["unknown", "soon"]);
});

test("S-irreversible-callers a send the person ended is cut off before another goes", { timeout: 120_000 }, async t => {
  let stalled: { reached: () => void; signal?: AbortSignal } | null = null, release = () => {};
  const there = new Promise<void>(resolve => { stalled = { reached: resolve }; }), held = new Promise<void>(resolve => { release = resolve; });
  // The connection stalls once; a request that was cut off never reaches GitHub, one that was not does when it comes back.
  const s = await shop(t, respond => async (url, init) => {
    if (init.method === "POST" && url.endsWith("/issues/18/comments") && stalled) { const mine = stalled; stalled = null; mine.reached(); await held; if (init.signal?.aborted) throw new Error("aborted"); }
    return respond(url, init);
  });
  const comment = { kind: "comment", number: 18 } as const, { id } = await s.ask(comment), first = s.press(id, input => ({ ...input, body: "Thanks" }));
  await there;
  // GitHub never answers. The person looks at the pace a person does, and is not put off again each time.
  assert.deepEqual(await s.check(id, { after: 17 }), ["unknown", "unsure"]);
  assert.deepEqual(await s.check(id, { after: 0, absent: true }), ["waiting", null]);
  await s.ask(comment);
  assert.deepEqual(await s.press(id), { decided: true });
  release();
  await first;
  assert.deepEqual([s.world.writes.map(write => write.body), (await s.waiting(18)).length], [[{ body: "Thanks" }], 0]);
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
  assert.equal(s.world.writes.at(-1)!.body.head_repo, undefined);
  // A fork the same owner keeps under another name: the owner alone would name the first repository.
  s.run("remote", "set-url", "origin", "git@github.com:corner-coffee/shop-next.git"); s.run("switch", "-q", "-c", "prices"); pushed("origin", "prices");
  const { input } = await s.read((await s.ask({ ...create, title: "Prices" })).id);
  assert.deepEqual([input.head, input.head_repo], ["corner-coffee:prices", "shop-next"]);
});
