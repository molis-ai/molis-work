import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { bindActionClient, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { remotePlace, standingOf } from "../plugins/native/git/dist/pulls.js";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { pullShop } from "./fixtures/git-pull-shop.js";
import { NEXT } from "./fixtures/github-pulls.js";
import { gitHomeHost } from "./fixtures/git-home-host.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { startProjectPlugins } from "./fixtures/plugin-callers.js";

test("a remote's address names a repository on GitHub, another host, or nothing to read", () => {
  const github = { kind: "github", owner: "corner", name: "shop.site" };
  for (const address of ["https://github.com/corner/shop.site.git", "https://user@github.com/corner/shop.site/", "git@github.com:corner/shop.site.git", "ssh://git@github.com/corner/shop.site", "ssh://git@ssh.github.com:443/corner/shop.site.git"])
    assert.deepEqual(remotePlace(address), github, address);
  assert.deepEqual(remotePlace("git@gitlab.example.com:corner/shop.git"), { kind: "elsewhere", host: "gitlab.example.com", alias: false });
  // A name that only looks like GitHub's is another host.
  assert.deepEqual(remotePlace("https://github.com.example.net/a/b"), { kind: "elsewhere", host: "github.com.example.net", alias: false });
  // A name from the person's own SSH settings does not say where it leads.
  assert.deepEqual(remotePlace("git@github-work:corner/shop.git"), { kind: "elsewhere", host: "github-work", alias: true });
  assert.deepEqual(remotePlace("http://localhost:3000/corner/shop.git"), { kind: "elsewhere", host: "localhost", alias: false });
  for (const address of ["/srv/git/shop.git", "../shop.git", "C:\\git\\shop", "file:///srv/git/shop.git"]) assert.deepEqual(remotePlace(address), { kind: "local" }, address);
});

const checks = (more: object = {}) => ({ total: 8, passed: 8, failed: 0, running: 0, skipped: 0, ...more });
const listed = (more: object = {}) => ({ id: "PR_1", number: 1, title: "T", url: "https://github.com/a/b/pull/1", state: "open", draft: false, updated_at: "2026-12-23T00:00:00Z", merged_at: null, author: "me", mine: true,
  head: "fix", head_sha: "a".repeat(40), base: "main", from_fork: false, mergeable: "mergeable", merge_state: "clean", review: "none", review_requested: false, reviewed_sha: null, open_threads: 0, checks: checks(), checks_unreadable: false, ...more });

test("whose turn a pull request is follows what stands before its merge", () => {
  for (const [more, turn, state] of [
    [{}, "you", "ready"], [{ merge_state: "unstable" }, "you", "ready"],
    [{ checks: checks({ failed: 1 }), open_threads: 2 }, "you", "failed"], [{ open_threads: 2, checks: checks({ running: 1 }) }, "you", "threads"],
    [{ review: "changes_requested" }, "you", "changes"], [{ mergeable: "conflicting", merge_state: "dirty" }, "you", "conflict"], [{ merge_state: "behind" }, "you", "behind"],
    [{ checks: checks({ running: 1 }), merge_state: "blocked" }, "wait", "running"], [{ merge_state: "blocked" }, "wait", "waiting"], [{ draft: true, merge_state: "draft" }, "wait", "draft"],
    // GitHub has not worked out yet whether it can merge.
    [{ merge_state: "unknown", mergeable: "unknown" }, "wait", "waiting"],
    [{ mine: false, review_requested: true, checks: checks({ failed: 1 }) }, "you", "review"], [{ mine: false }, "wait", "waiting"],
    [{ state: "merged" }, "done", "merged"], [{ state: "closed", checks: checks({ failed: 1 }) }, "done", "closed"],
  ] as const) assert.deepEqual(standingOf(listed(more) as never), { turn, state }, JSON.stringify(more));
});

test("a lost creation receipt is matched to the original fork, even after the folder changes remotes", { timeout: 180_000 }, async t => {
  const { s, project, run, actions, world } = await pullShop(t);
  run("remote", "add", "upstream", "git@github.com:corner-coffee/shop-site.git");
  run("remote", "add", "fork", "git@github.com:linwan/shop-site.git");
  run("update-ref", "refs/remotes/fork/feature/pickup", "HEAD");
  run("branch", "--set-upstream-to=fork/feature/pickup");
  const { send } = await actions.invoke(gitActions.pullsAsk, { what: { kind: "create", title: "Pickup", body: "Try it.", base: "main", draft: true } });
  const post = async <T>(path: string, body: object, headers: Record<string, string> = {}) => {
    const response = await fetch(`${s.origin}/projects/${project.project_id}/api/host/${path}`, { method: "POST", body: JSON.stringify(body),
      headers: { origin: s.origin, "content-type": "application/json", "x-molis-work-control-token": s.controlToken, "x-molis-work-idempotency-key": randomUUID(), ...headers } });
    assert.ok(response.ok, await response.clone().text());
    return await response.json() as T;
  };
  const { page_id } = await post<{ page_id: string }>("plugin-pages", { plugin_id: builtinPluginUuid("git") });
  const headers = { "x-molis-context-page": page_id }, request = { action: "git.pulls.send", request_id: send.id };
  const offer = await post<{ sends: unknown; input: object; accounts: { account: string }[] }>("plugin-page-send", { operation: "read", ...request }, headers);
  world.nextWrite = "lost-after";
  await post("plugin-page-send", { operation: "send", ...request, sends: offer.sends, input: { ...offer.input, account: offer.accounts[0]!.account }, request_key: randomUUID() }, headers);
  const own = world.pulls.pop()!;
  assert.equal(own.headRepository.nameWithOwner, "linwan/shop-site");
  // The first matching branch belongs to another fork, now the one checked out in the folder.
  run("remote", "set-url", "fork", "git@github.com:other/shop-site.git");
  const candidate = (number: number, nameWithOwner: string) => ({ ...own, id: "PR_" + number, number, url: "https://github.com/corner-coffee/shop-site/pull/" + number, headRepository: { nameWithOwner } });
  world.pulls.push(candidate(71, "other/shop-site"), candidate(72, "linwan/shop-next"));
  const check = async () => (await actions.invoke(gitActions.pullsCheckSend, { id: send.id })).send;
  const unsure = await check();
  assert.deepEqual([unsure.state, unsure.result], ["unknown", null]);
  world.pulls.push(own);
  const confirmed = await check();
  assert.deepEqual([confirmed.state, confirmed.result?.number, world.writes.length], ["sent", own.number, 1]);
});

test("another page in the folder is told of its branch's pull request as Git's page has it, and only where pressing it leads there", { timeout: 180_000 }, async t => {
  const s = await pullShop(t), { mine, run } = s, here = async (workspace_id: string) => { const { pull } = await s.actions.invoke(gitActions.pullsHere, { workspace_id }); return pull && [pull.state, pull.checks?.failed, pull.checks_unreadable, pull.open_threads, pull.moved]; };
  await s.actions.invoke(gitActions.pullsList, {});
  assert.deepEqual(await here(s.folder), ["failed", 1, false, 1, false]);
  run("commit", "-q", "--allow-empty", "-m", "more");
  assert.deepEqual(await here(s.folder), ["failed", 1, false, 1, false], "not pushed, it changes nothing about what GitHub has");
  run("push", "-q", "origin", "feature/pickup");
  assert.equal((await here(s.folder))?.at(-1), true, "what was read is of an older commit");
  // GitHub is ahead of this folder: what was read is the newest there is, and nobody looks here for a commit that is not here.
  mine.headRefOid = NEXT;
  await s.actions.invoke(gitActions.pullsList, {});
  assert.equal((await here(s.folder))?.at(-1), false);

  // What is done on Git's page is read there in the one that is open, and told from then on.
  mine.headRefOid = run("rev-parse", "HEAD"); mine.checks = mine.checks.map(check => ({ ...check, conclusion: "SUCCESS" })); mine.threads = mine.threads.map(thread => ({ ...thread, isResolved: true })); mine.reviewDecision = "CHANGES_REQUESTED";
  await s.actions.invoke(gitActions.pullsRead, { number: 18 });
  assert.deepEqual(await here(s.folder), ["changes", 0, false, 0, false], "every check passed, and it is not done all the same");
  const at = async () => (await s.actions.invoke(gitActions.pullsHere, {})).pull!.read_at, read_at = await at();
  await s.actions.invoke(gitActions.pullsRead, { number: 16 });
  assert.equal(await at(), read_at, "another one read since is no news of this one");

  // Git's page opens on the project's default folder: from any other one, the same number may be another repository's.
  const id = s.project.project_id, other = join(s.s.home, "other");
  await mkdir(other);
  await setProjectDefaultFolder(s.s.web, id, other);
  assert.equal(await here(s.folder), null);
  await setProjectDefaultFolder(s.s.web, id, s.root);
  assert.ok(await here(s.folder));

  mine.state = "MERGED"; mine.mergedAt = "2026-12-23T02:00:00Z";
  await s.actions.invoke(gitActions.pullsRead, { number: 18 });
  assert.equal(await here(s.folder), null, "merged, there is nothing left to do in it");
});

const node = (more: object = {}) => ({ id: "PR_18", number: 18, title: "Pickup window", url: "https://github.com/corner/shop/pull/18", isDraft: false, state: "OPEN", updatedAt: "2026-12-23T01:00:00Z", mergedAt: null, viewerDidAuthor: true,
  author: { login: "linwan" }, headRefName: "pickup", headRefOid: "c".repeat(40), baseRefName: "main", isCrossRepository: false, mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED", reviewDecision: null, viewerLatestReviewRequest: null, viewerLatestReview: null,
  reviewThreads: { nodes: [{ isResolved: false }, { isResolved: true }] }, ...more });
const contexts = { checkRunCountsByState: [{ state: "SUCCESS", count: 6 }, { state: "TIMED_OUT", count: 1 }, { state: "IN_PROGRESS", count: 1 }, { state: "SKIPPED", count: 2 }], statusContextCountsByState: [{ state: "PENDING", count: 1 }] };

test("Git reads its folder's pull requests as itself, with the account the person chose", { timeout: 120_000 }, async t => {
  const f = await gitHomeHost(t, { plugins: [builtinPluginUuid("git")] });
  await homeIntegrationRegistry(f.home);
  const caller: ActionCallContext = await f.host.localPersonContext(f.reference);
  const git = bindActionClient(f.host.actionClient(f.reference), () => caller);
  await startProjectPlugins(f.host, f.reference);
  const list = () => git.invoke(gitActions.pullsList, {});
  const sent: { query?: string; variables?: Record<string, unknown>; url: string; authorization?: string }[] = [];
  let answer: (call: (typeof sent)[number]) => Response = () => Response.json({});
  oauthNetwork(t, (url, init) => { const call = { url, authorization: init.headers.authorization, ...(init.body ? JSON.parse(init.body) : {}) }; sent.push(call); return answer(call); });

  assert.deepEqual(await git.invoke(gitActions.pullsHere, {}), { pull: null }, "nothing was read yet");
  assert.deepEqual(await list(), { state: "none" }, "a repository with no remote has nothing to list");
  f.git("remote", "add", "origin", "git@gitlab.example.com:corner/shop.git");
  assert.deepEqual(await list(), { state: "elsewhere", host: "gitlab.example.com", alias: false });
  f.git("remote", "set-url", "origin", "git@github.com:corner/shop.git");
  const repository = { owner: "corner", name: "shop" };
  assert.deepEqual(await list(), { state: "connect", repository }, "no account chosen yet");
  const [chosen] = withConnectorConnections(f.home, store => ["Work", "Private"].map(displayName => store.createToken({ serviceId: "github", displayName, token: "private-key-" + displayName }).connection_id));
  assert.deepEqual(await list(), { state: "connect", repository }, "accounts exist, and none of them is Git's to use until the person says so");
  // The person shares their own accounts with this project: Git could reach both now, and still uses neither before one is chosen for it.
  for (const shared of [capability.spaceCross, capability.spaceUse(f.projectId)]) await f.host.permissions!.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: PERSONAL_SPACE_PROJECT_ID },
    { scope: { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }, subjectKey: `space:${PERSONAL_SPACE_PROJECT_ID}`, capability: shared, enabled: true });
  assert.deepEqual(await list(), { state: "connect", repository });
  await assert.rejects(git.invoke(gitActions.pullsRead, { number: 18 }), { code: "git.account_required", text_key: "git.pulls.connect" });
  assert.deepEqual(await git.invoke(gitActions.signingKnown, { public_key: "ssh-ed25519 AAAA" }), { known: null });
  assert.equal(sent.length, 0);
  const install = (await git.discoverOne(gitActions.pullsList))!.provider.plugin_install_id!;
  withConnectorConnections(f.home, store => store.bind({ scopeId: pluginBindingScope({ install_id: install }), pluginId: builtinPluginUuid("git"), slotId: "github", serviceId: "github", connectionId: chosen! }));

  f.git("checkout", "-q", "-b", "pickup");
  answer = () => Response.json({ data: { viewer: { login: "linwan" }, repository: { open: { totalCount: 1, nodes: [node({ commits: { nodes: [{ commit: { statusCheckRollup: { contexts } } }] } })] }, merged: { nodes: [node({ number: 14, state: "MERGED", headRefName: "old", commits: { nodes: [] } })] } } } });
  const read = await list();
  assert.ok(read.state === "ready");
  assert.deepEqual([read.viewer, read.open_total, sent[0]!.authorization, sent[0]!.variables], ["linwan", 1, "Bearer private-key-Work", { owner: "corner", repository: "shop" }]);
  assert.deepEqual(read.open.map(pull => [pull.number, pull.here, pull.open_threads, pull.checks, pull.standing]), [[18, true, 1, { total: 11, passed: 6, failed: 1, running: 2, skipped: 2 }, { turn: "you", state: "failed" }]]);
  assert.deepEqual(read.merged.map(pull => [pull.number, pull.here, pull.checks, pull.standing.state]), [[14, false, null, "merged"]]);
  sent.length = 0;
  const { sections } = await git.invoke(gitActions.directoryList, { limit: 9 });
  assert.deepEqual([sections[0], sent.length], [{ title_text: { key: "git.pulls.your-turn" }, rows: [{ id: "pull:18", title: "Pickup window" }] }, 0], "the directory shows what was read, and asks GitHub nothing");
  // Another plugin's page in the folder is told of the branch it is on, and only of that one.
  const here = async () => (await git.invoke(gitActions.pullsHere, {})).pull, { read_at, ...pull } = (await here())!;
  assert.deepEqual(pull, { surface: builtinPluginUuid("git"), item_id: "pull:18", number: 18, title: "Pickup window", branch: "pickup", state: "failed", checks: { total: 11, passed: 6, failed: 1, running: 2, skipped: 2 }, checks_unreadable: false, open_threads: 1, moved: false }, "a commit this folder does not have is newer than its own");
  assert.equal(read_at, read.read_at);
  f.git("checkout", "-q", "-");
  assert.deepEqual([await here(), sent.length], [null, 0]);
  f.git("checkout", "-q", "pickup");

  await t.test("a pull request, with what only its source shows named separately", async () => {
    sent.length = 0;
    answer = () => Response.json({ data: { viewer: { login: "linwan" }, repository: { pullRequest: node({ body: "Try it. <!-- run x -->", headRepository: { nameWithOwner: "corner/shop" }, additions: 9, deletions: 2, changedFiles: 2,
      files: { nodes: [{ path: "src/order.ts", additions: 8, deletions: 2, changeType: "MODIFIED" }, { path: "docs/AGENTS.md", additions: 1, deletions: 0, changeType: "ADDED" }] },
      labels: { nodes: [{ name: "pickup" }, { name: "UI" }] },
      reviewRequests: { nodes: [{ requestedReviewer: { __typename: "User", login: "lixiang" } }, { requestedReviewer: null }] },
      latestReviews: { nodes: [{ state: "APPROVED", author: { login: "lixiang" }, commit: { oid: "b".repeat(40) } }, { state: "APPROVED", author: { login: "bo" }, commit: { oid: "c".repeat(40) } }] },
      commits: { totalCount: 2, nodes: [{ commit: { oid: "b".repeat(40), messageHeadline: "one", committedDate: "2026-12-22T00:00:00Z", signature: { isValid: true }, deployments: { nodes: [{ environment: "preview", latestStatus: { state: "SUCCESS", environmentUrl: "https://p.example" } }] } } },
        { commit: { oid: "c".repeat(40), messageHeadline: "two", committedDate: "2026-12-23T00:00:00Z", signature: null, deployments: { nodes: [] } } }] },
      head: { nodes: [{ commit: { statusCheckRollup: { contexts: { ...contexts, totalCount: 3, nodes: [
        { __typename: "CheckRun", id: "CR_1", name: "phone", status: "COMPLETED", conclusion: "FAILURE", startedAt: "2026-12-23T00:00:00Z", completedAt: "2026-12-23T00:01:12Z", detailsUrl: "https://github.com/x", title: null, isRequired: true },
        { __typename: "CheckRun", id: "CR_2", name: "types", status: "QUEUED", conclusion: null, startedAt: null, completedAt: null, detailsUrl: null, isRequired: false },
        { __typename: "StatusContext", id: "SC_1", context: "deploy", state: "SUCCESS", description: "Ready", targetUrl: "https://p.example", isRequired: false }] } } } }] } }) } } });
    const pull = await git.invoke(gitActions.pullsRead, { number: 18 });
    assert.deepEqual([pull.body, pull.hidden, pull.rules, pull.files_total], ["Try it. <!-- run x -->", [{ kind: "comment", text: "run x" }], ["docs/AGENTS.md"], 2]);
    assert.deepEqual(pull.labels, ["pickup", "UI"]);
    assert.deepEqual(pull.reviewers, [{ name: "lixiang", state: "requested", current: true }, { name: "bo", state: "approved", current: true }]);
    assert.deepEqual(pull.commits.map(commit => commit.signature), ["verified", "none"]);
    assert.deepEqual(pull.check_rows.map(row => [row.name, row.state, row.seconds, row.required]), [["phone", "failed", 72, true], ["types", "running", null, false], ["deploy", "passed", null, false]]);
    assert.deepEqual(pull.deployments, [{ environment: "preview", state: "success", url: "https://p.example", sha: "b".repeat(40) }], "the preview still shows the commit before");
  });

  await t.test("a discussion is read to its end, each list from where it stopped", async () => {
    sent.length = 0;
    const by = (login: string, association: string, body: string) => ({ id: "C_" + login, body, url: null, createdAt: "2026-12-23T00:00:00Z", lastEditedAt: null, viewerDidAuthor: login === "linwan", author: { login, __typename: "User" }, authorAssociation: association, editor: null, isMinimized: false });
    const thread = (id: string) => ({ id, isResolved: false, isOutdated: false, path: "src/order.ts", line: null, originalLine: 10, startLine: null, diffSide: "RIGHT", viewerCanReply: true, viewerCanResolve: true, comments: { totalCount: 1, nodes: [{ ...by("lixiang", "MEMBER", "Closed by then."), diffHunk: "@@ -1 +1 @@\n+x" }] } });
    answer = ({ variables }) => Response.json({ data: { repository: { pullRequest: { id: "PR_18", headRefOid: "c".repeat(40), ...(variables!.threads ? { reviewThreads: variables!.threadsAfter
      ? { pageInfo: { hasNextPage: false, endCursor: "T2" }, nodes: [thread("T_2")] } : { pageInfo: { hasNextPage: true, endCursor: "T1" }, nodes: [thread("T_1")] } } : {}),
      ...(variables!.comments ? { comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [by("fan88", "NONE", "Dar\u200bker? <!-- x -->")] }, reviews: { totalCount: 1, nodes: [{ ...by("bo", "COLLABORATOR", ""), createdAt: undefined, submittedAt: "2026-12-23T02:00:00Z", state: "APPROVED" }] } } : {}) } } } });
    const talk = await git.invoke(gitActions.pullsDiscussion, { number: 18 });
    assert.deepEqual(talk.threads.map(row => [row.id, row.line, row.comments[0]!.outside]), [["T_1", 10, false], ["T_2", 10, false]]);
    assert.deepEqual(talk.comments.map(row => [row.author, row.outside, row.hidden]), [["fan88", true, [{ kind: "comment", text: "x" }]]], "one invisible character that came with a paste is not worth telling");
    assert.deepEqual([talk.reviews.map(row => row.verdict), talk.more], [["approved"], false]);
    // GitHub has no such state for a plain comment: it is kept here, and GitHub is asked for nothing but the discussion.
    const { id } = talk.comments[0]!, asked = sent.length;
    for (const handled of [true, false]) {
      await git.invoke(gitActions.pullsHandle, { comment_id: id, handled });
      assert.equal((await git.invoke(gitActions.pullsDiscussion, { number: 18 })).comments[0]!.handled, handled);
    }
    assert.equal(sent.length, asked * 3);
    sent.length = asked;
    assert.deepEqual(sent.map(call => call.variables), [{ owner: "corner", repository: "shop", number: 18, threads: true, comments: true }, { owner: "corner", repository: "shop", number: 18, threads: true, threadsAfter: "T1", comments: false }]);
  });

  await t.test("more reviews than are read at once is said", async () => {
    answer = () => Response.json({ data: { repository: { pullRequest: { id: "PR_18", headRefOid: "c".repeat(40), reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] }, comments: { pageInfo: { hasNextPage: false }, nodes: [] }, reviews: { totalCount: 51, nodes: [] } } } } });
    assert.equal((await git.invoke(gitActions.pullsDiscussion, { number: 18 })).more, true);
  });

  await t.test("a file is the one listed, or the pull request has moved", async () => {
    answer = () => Response.json([{ filename: "src/order.ts", status: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-a\n+b" }]);
    assert.deepEqual(await git.invoke(gitActions.pullsFile, { number: 18, path: "src/order.ts", position: 1 }), { path: "src/order.ts", change: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-a\n+b", previous_path: null });
    assert.equal(sent.at(-1)!.url, "https://api.github.com/repos/corner/shop/pulls/18/files?per_page=1&page=1");
    await assert.rejects(git.invoke(gitActions.pullsFile, { number: 18, path: "src/other.ts", position: 1 }), { code: "git.changed", text_key: "git.error.pulls.moved" });
  });

  await t.test("whether the account lists a signing key, and that not being able to ask is not a no", async () => {
    sent.length = 0;
    answer = ({ url }) => Response.json(url.endsWith("/user") ? { login: "linwan" } : [{ id: 1, key: "ssh-ed25519 AAAAmine work laptop" }]);
    const known = async (public_key: string) => (await git.invoke(gitActions.signingKnown, { public_key })).known;
    assert.deepEqual([await known("ssh-ed25519 AAAAmine"), await known("ssh-ed25519 AAAAother")], [true, false]);
    assert.deepEqual(sent.slice(0, 2).map(call => call.url), ["https://api.github.com/user", "https://api.github.com/users/linwan/ssh_signing_keys?per_page=100"]);
    for (const status of [401, 403, 502]) { answer = () => new Response("", { status }); assert.equal(await known("ssh-ed25519 AAAAmine"), null, String(status)); }
  });

  await t.test("why nothing can be read is told apart from an empty list and from a failure", async () => {
    answer = () => Response.json({ data: { viewer: { login: "linwan" }, repository: null }, errors: [{ type: "NOT_FOUND", path: ["repository"], message: "private" }] });
    assert.deepEqual(await list(), { state: "denied", repository, account: "Work" });
    answer = () => new Response("", { status: 401 });
    assert.deepEqual(await list(), { state: "reconnect", repository, account: "Work" });
    // GitHub says so with 200 and nothing but the errors.
    answer = () => Response.json({ errors: [{ type: "RATE_LIMITED", message: "slow down" }] });
    await assert.rejects(list(), { code: "service.rate_limited" });
    answer = () => new Response("", { status: 502 });
    await assert.rejects(list(), { code: "service.upstream" });
    // The account may read the pull request and not its checks: that is not the same as having none.
    answer = () => Response.json({ data: { viewer: { login: "linwan" }, repository: { open: { totalCount: 1, nodes: [node({ commits: { nodes: [{ commit: { statusCheckRollup: null } }] } })] }, merged: { nodes: [] } } }, errors: [{ type: "FORBIDDEN", path: ["repository", "open", "nodes", 0, "commits", "nodes", 0, "commit", "statusCheckRollup"] }] });
    const partial = await list();
    assert.ok(partial.state === "ready");
    assert.deepEqual([partial.open[0]!.checks, partial.open[0]!.checks_unreadable], [null, true]);
  });
});
