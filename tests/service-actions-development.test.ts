import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import {
  activateConnectorConnection, checkCandidateKey, rememberCandidateCheck, withConnectorConnections, withConnectorProtocols,
} from "@molis-ai/molis-work-service-connectors";
import { openTestHome } from "./fixtures/test-home.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";

test("development and task actions reach the provider through the selected account", { timeout: 180_000 }, async t => {
  const { home, host, createProject } = await openTestHome(t);
  await homeIntegrationRegistry(home);
  const project = await createProject("Connected tools");
  const client = host.actionClient(project.reference);
  const person = await host.localPersonContext(project.reference);
  const catalog = await client.discover(person);
  function action(id: string) {
    const row = catalog.find(item => item.capability_id === id);
    assert.ok(row, id);
    return row;
  }
  function connect(context: TestContext, serviceId: string, origin: string, token = "private-test-key-" + serviceId) {
    const calls: { method: string; url: string; body?: unknown }[] = [];
    const replies: unknown[] = [];
    oauthNetwork(context, (url, init) => {
      calls.push({ method: init.method, url, ...(init.body && { body: JSON.parse(init.body) }) });
      const reply = replies.shift();
      return reply instanceof Response ? reply : Response.json(reply);
    });
    const account = activateConnectorConnection(home, { kind: "token", input: { serviceId, displayName: serviceId, token } }).connection_id;
    const cli = withConnectorConnections(home, store => store.saveCli({ serviceId, displayName: "CLI", externalId: serviceId, accountLabel: "CLI" }));
    const invoke = (id: string, fields: object, selected = account) => client.invoke(person,
      { capability_id: id, provider_id: action(id).provider.provider_id }, { account: selected, ...fields });
    function grant(grantedScopes: string[]) {
      withConnectorProtocols(home, store => store.save({ connectionId: account, serviceId, protocol: "token", grantedScopes }));
    }
    return {
      invoke, calls, replies,
      async refuses(id: string, fields: object, reply: unknown, code = "service.upstream") {
        assert.deepEqual(calls, []);
        replies.push(reply);
        await assert.rejects(invoke(id, fields), { code });
        assert.equal(calls.splice(0).length, 1);
      },
      async invalid(id: string, fields: object) {
        await assert.rejects(invoke(id, fields), { code: "actions.input_invalid" });
        assert.deepEqual(calls, []);
      },
      async read(id: string, input: object, scopes: string[], responses: [string, unknown][], expected: unknown) {
        grant([]);
        await assert.rejects(invoke(id, input, cli.connection_id), { code: "service.method_unsupported" });
        if (scopes.length) await assert.rejects(invoke(id, input), { code: "service.scope_required" });
        assert.deepEqual(calls, []);
        grant(scopes);
        replies.push(...responses.map(([, reply]) => reply));
        assert.deepEqual(await invoke(id, input), expected);
        assert.deepEqual(calls.splice(0), responses.map(([path]) => ({ method: "GET", url: origin + path })));
      },
      async query(id: string, input: object, scopes: string[], path: string, variables: object, result: object, expected: object) {
        grant([]);
        await assert.rejects(invoke(id, input, cli.connection_id), { code: "service.method_unsupported" });
        if (scopes.length) await assert.rejects(invoke(id, input), { code: "service.scope_required" });
        grant(scopes);
        replies.push({ data: result });
        assert.deepEqual(await invoke(id, input), expected);
        const body = calls[0]?.body as { query: string };
        assert.ok(body.query.startsWith("query "));
        assert.deepEqual(calls.splice(0), [{ method: "POST", url: origin + path, body: { query: body.query, variables } }]);
      },
      async send(id: string, path: string, scope: string, fields: object, reply: unknown, receipt: unknown, options?: { method: string; body: object } | string) {
        const mutation = typeof options === "string" ? options : undefined;
        grant([]);
        const properties = action(id).action.input_schema.properties as Record<string, { const: string }>;
        const input = mutation ? { query: properties.query!.const, variables: fields } : fields;
        await assert.rejects(invoke(id, input, cli.connection_id), { code: "service.method_unsupported" });
        await assert.rejects(invoke(id, input), { code: "service.scope_required" });
        grant([scope]);
        if (mutation) {
          assert.ok(properties.query!.const.includes(mutation + "("));
          await assert.rejects(invoke(id, { ...input, query: "mutation { other }" }), { code: "actions.input_invalid" });
        }
        assert.deepEqual(calls, []);
        const delivery = typeof options === "object" ? options : { method: "POST", body: input };
        replies.push(reply);
        assert.deepEqual(await invoke(id, input), receipt);
        assert.deepEqual(calls.splice(0), [{ ...delivery, url: origin + path }]);
        replies.push({});
        await assert.rejects(invoke(id, input), { code: "actions.outcome_unknown" });
        assert.deepEqual(calls.splice(0), [{ ...delivery, url: origin + path }]);
        return input;
      },
    };
  }

  await t.test("GitHub reads a pull conversation, posts the full comment and reads pull requests by fixed queries", async context => {
    const github = connect(context, "github", "https://api.github.com");
    const issue = { number: 9, title: "Fix", state: "open", html_url: "https://github.com/a/b/pull/9", node_id: "PR_9",
      repository_url: "https://api.github.com/repos/a/b", body: null };
    const comment = { body: "Ship it", html_url: issue.html_url + "#comment-1" };
    await github.read("github.issue.read", { owner: "a", repository: "b", number: 9 }, [], [
      ["/repos/a/b/issues/9", issue], ["/repos/a/b/issues/9/comments?page=1", [{ ...comment, user: { id: 5 } }]],
    ], { ...issue, comments: [comment], next_cursor: null });
    // What a person sends to a pull request: every field but those in the path is the body, as it stood on the card.
    const to = { owner: "a", repository: "b", number: 9 }, made = { node_id: "IC_1", html_url: "https://github.com/a/b/pull/9#1" }, written = { id: "IC_1", url: made.html_url }, long = "a  b\n".repeat(3000), commit_id = "c0";
    await github.refuses("github.issue.read", to, { ...issue, number: 8 });
    await github.refuses("github.file.read", { owner: "a", repository: "b", path: ["README.md"] },
      { path: "other.md", sha: "c0", content: "", encoding: "base64" });
    await github.send("github.issue.comment", "/repos/a/b/issues/9/comments", "repo", { ...to, body: long }, made, written, { method: "POST", body: { body: long } });
    await github.send("github.pull.reply", "/repos/a/b/pulls/9/comments/77/replies", "repo", { ...to, comment_id: 77, body: "Done" }, made, written, { method: "POST", body: { body: "Done" } });
    const onLine = { path: "src/order.ts", line: 8, side: "RIGHT", body: "Close it" };
    await github.send("github.pull.comment", "/repos/a/b/pulls/9/comments", "repo", { ...to, commit_id, ...onLine }, made, written, { method: "POST", body: { commit_id, ...onLine } });
    const verdict = { commit_id, event: "REQUEST_CHANGES", body: "Two things", comments: [onLine] };
    await github.send("github.pull.review", "/repos/a/b/pulls/9/reviews", "repo", { ...to, ...verdict }, made, written, { method: "POST", body: verdict });
    const opened = { title: "Pickup", head: "pickup", base: "main", body: "", draft: false };
    await github.send("github.pull.create", "/repos/a/b/pulls", "repo", { owner: "a", repository: "b", ...opened }, { ...made, number: 10 }, { ...written, number: 10 }, { method: "POST", body: opened });
    await github.send("github.pull.merge", "/repos/a/b/pulls/9/merge", "repo", { ...to, sha: "c0", merge_method: "squash" }, { sha: "d1", merged: true, message: "" }, { id: "d1" }, { method: "PUT", body: { sha: "c0", merge_method: "squash" } });
    // GitHub answers this one with nothing in it.
    github.replies.push({});
    assert.deepEqual(await github.invoke("github.check.rerun", { owner: "a", repository: "b", job_id: 55 }), { id: "55" });
    assert.deepEqual(github.calls.splice(0), [{ method: "POST", url: "https://api.github.com/repos/a/b/actions/jobs/55/rerun", body: {} }]);
    // The mutation is the action's own: the person reads and sends the thread alone.
    const settled = { data: { result: { record: { id: "T_1" } } } };
    for (const [id, name] of [["github.thread.resolve", "resolveReviewThread"], ["github.thread.unresolve", "unresolveReviewThread"]] as const)
      await github.send(id, "/graphql", "repo", { thread_id: "T_1" }, settled, { id: "T_1" }, { method: "POST", body: { query: `mutation($thread_id:ID!){result:${name}(input:{threadId:$thread_id}){record:thread{id}}}`, variables: { thread_id: "T_1" } } });
    await github.refuses("github.thread.resolve", { thread_id: "T_2" }, settled, "actions.outcome_unknown");
    const reopened = await github.send("github.issue.reopen", "/graphql", "repo", { id: "T_1" }, settled, { id: "T_1" }, "reopenIssue");
    await github.refuses("github.issue.reopen", reopened, { data: { result: { record: { id: "T_2" } } } }, "actions.outcome_unknown");
    await github.refuses("github.issue.reopen", reopened, { ...settled, errors: [{ type: "FORBIDDEN" }] }, "actions.outcome_unknown");
    for (const blank of [{ body: "" }, { body: " \n" }]) await github.invalid("github.issue.comment", { ...to, ...blank });
    // Pull requests: fixed queries, and what may not be read told apart from what is not there.
    const where = { owner: "a", repository: "b" };
    const pull = { id: "PR_9", number: 9, title: "Fix", url: "https://github.com/a/b/pull/9", isDraft: false, state: "OPEN", updatedAt: "2026-12-23T00:00:00Z", mergedAt: null, viewerDidAuthor: false, author: null, headRefName: "fix", headRefOid: "c0", baseRefName: "main",
      isCrossRepository: true, mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN", reviewDecision: "CHANGES_REQUESTED", viewerLatestReviewRequest: { id: "RR_1" }, viewerLatestReview: null, reviewThreads: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: null } }] } };
    const row = { id: "PR_9", number: 9, title: "Fix", url: pull.url, state: "open", draft: false, updated_at: pull.updatedAt, merged_at: null, author: null, mine: false, head: "fix", head_sha: "c0", base: "main", from_fork: true, mergeable: "unknown", merge_state: "unknown",
      review: "changes_requested", review_requested: true, reviewed_sha: null, open_threads: 0, checks: null, checks_unreadable: false };
    await github.query("github.pull.list", where, [], "/graphql", where, { viewer: { login: "me" }, repository: { open: { totalCount: 1, nodes: [pull] }, merged: { nodes: [] } } }, { viewer: "me", open: [row], open_total: 1, more: false, merged: [] });
    await github.query("github.pull.list", where, [], "/graphql", where, { viewer: { login: "me" }, repository: { open: { totalCount: 2, nodes: [pull] }, merged: { nodes: [] } } }, { viewer: "me", open: [row], open_total: 2, more: true, merged: [] });
    const viewer = { login: "me" }, empty = { nodes: [], pageInfo: { hasNextPage: false } };
    await github.refuses("github.pull.list", where, { data: { viewer, repository: { open: null, merged: empty } },
      errors: [{ type: "FORBIDDEN", path: ["repository", "open"] }] }, "service.forbidden");
    await github.refuses("github.pull.list", where, { data: { viewer, repository: { open: empty, merged: empty } } });
    await github.refuses("github.pull.read", { ...where, number: 10 }, { data: { viewer, repository: { pullRequest: pull } } });
    const discussion = { id: "PR_9", headRefOid: "c0", reviewThreads: empty, comments: empty, reviews: empty };
    await github.refuses("github.pull.discussion", to, { data: { repository: { pullRequest: { ...discussion, comments: null } } },
      errors: [{ type: "RATE_LIMITED", path: ["repository", "pullRequest", "comments"] }] }, "service.rate_limited");
    for (const incomplete of [{ reviewThreads: { nodes: [] } }, { reviews: null }, { comments: { ...empty, nodes: [null] } }]) {
      await github.refuses("github.pull.discussion", to, { data: { repository: { pullRequest: { ...discussion, ...incomplete } } } });
    }
    await github.refuses("github.check.read", { id: "CR_1" }, { data: { node: { id: "CR_2", name: "Other" } } });
    github.replies.push(viewer, Response.json([], { headers: { link: '<https://api.github.com/users/me/ssh_signing_keys?page=2>; rel="next"' } }));
    await assert.rejects(github.invoke("github.signing-key.list", {}), { code: "service.upstream" });
    assert.equal(github.calls.splice(0).length, 2);
    // The person's account cannot put its own query in place of the declared one.
    await assert.rejects(github.invoke("github.pull.list", { ...where, query: "{viewer{email}}" }), { code: "actions.input_invalid" });
    for (const [errors, code] of [[[{ type: "NOT_FOUND", path: ["repository"] }], "service.not_found"], [[{ type: "FORBIDDEN", path: ["repository"] }], "service.forbidden"], [[{ type: "RATE_LIMITED" }], "service.rate_limited"], [undefined, "service.upstream"]] as const) {
      github.replies.push({ data: { viewer: { login: "me" }, repository: null }, ...(errors && { errors }) });
      await assert.rejects(github.invoke("github.pull.list", where), { code });
    }
    github.replies.push({ data: { viewer: { login: "me" }, repository: { pullRequest: null } }, errors: [{ type: "NOT_FOUND", path: ["repository", "pullRequest"] }] });
    await assert.rejects(github.invoke("github.pull.read", { ...where, number: 9 }), { code: "service.not_found" });
    github.replies.push({ data: { node: null } });
    await assert.rejects(github.invoke("github.check.read", { id: "CR_1" }), { code: "service.not_found" });
    github.replies.push({ data: { node: { id: "CR_1", name: "unit", status: "COMPLETED", conclusion: "TIMED_OUT", title: "", summary: "", text: null, detailsUrl: "https://github.com/x", steps: { nodes: [{ name: "Test", conclusion: "TIMED_OUT" }, { name: "Set up", conclusion: "SUCCESS" }] }, annotations: { totalCount: 0, nodes: [] } } } });
    assert.deepEqual(await github.invoke("github.check.read", { id: "CR_1" }), { id: "CR_1", name: "unit", state: "failed", title: null, summary: null, text: null, url: "https://github.com/x", failed_steps: ["Test"], places: [], places_total: 0 });
    github.calls.length = 0;
    github.replies.push([{ filename: "a b.png", status: "added", additions: 0, deletions: 0 }]);
    assert.deepEqual(await github.invoke("github.pull.file", { ...where, number: 9, path: "a b.png", position: 2 }), { path: "a b.png", change: "added", additions: 0, deletions: 0, patch: null, previous_path: null });
    assert.deepEqual(github.calls.map(call => [call.method, call.url]), [["GET", "https://api.github.com/repos/a/b/pulls/9/files?per_page=1&page=2"]]);
  });

  await t.test("P1-77 real checkCandidateKey unlocks token reads without x-oauth-scopes and Slack keeps channel read scopes", async context => {
    oauthNetwork(context, url => {
      const target = new URL(url);
      if (target.pathname === "/api/auth.test") {
        return Response.json({ ok: true, user: "Ada", user_id: "U1", team_id: "T1" },
          { headers: { "x-oauth-scopes": "channels:read,groups:read,search:read" } });
      }
      if (target.pathname === "/api/conversations.list") {
        return Response.json({ ok: true, channels: [{ id: "C1", name: "general" }] });
      }
      if (target.pathname === "/2.0/user") {
        return Response.json({ account_id: "bb-1", display_name: "Ada", username: "ada" });
      }
      if (target.pathname === "/2.0/repositories/a/docs/pullrequests") {
        return Response.json({ values: [{ id: 7, title: "Open", state: "OPEN", links: { html: { href: "https://bitbucket.org/a/docs/pull-requests/7" } } }] });
      }
      throw new Error("unexpected URL: " + url);
    });
    const slackCheck = await checkCandidateKey(home, { serviceId: "slack", token: "xoxp-fixture" });
    assert.ok(slackCheck?.scopes?.includes("channels:read"));
    assert.ok(slackCheck?.scopes?.includes("groups:read"));
    const slackId = activateConnectorConnection(home, { kind: "token", input: { serviceId: "slack", displayName: "Slack", token: "xoxp-fixture" } }).connection_id;
    assert.ok(slackCheck);
    rememberCandidateCheck(home, slackId, slackCheck);
    assert.deepEqual(await client.invoke(person, { capability_id: "slack.channel.list", provider_id: action("slack.channel.list").provider.provider_id }, { account: slackId }),
      { items: [{ id: "C1", name: "general" }], next_cursor: null });

    const bbCheck = await checkCandidateKey(home, { serviceId: "bitbucket", token: "ada@example.org:secret" });
    assert.ok(bbCheck && bbCheck.scopes === undefined);
    const bbId = activateConnectorConnection(home, { kind: "token", input: { serviceId: "bitbucket", displayName: "BB", token: "ada@example.org:secret" } }).connection_id;
    rememberCandidateCheck(home, bbId, bbCheck);
    assert.deepEqual(await client.invoke(person, { capability_id: "bitbucket.pull.list", provider_id: action("bitbucket.pull.list").provider.provider_id }, { account: bbId, workspace: "a", repository: "docs" }),
      { items: [{ id: 7, title: "Open", state: "OPEN", url: "https://bitbucket.org/a/docs/pull-requests/7" }], next_cursor: null });

    // All 7 previously inverted services allow "token" on reads; Intercom writes disallow "oauth".
    for (const readId of [
      "canva.design.search", "confluence.content.search", "figma.file.read",
      "hubspot.contact.read", "salesforce.record.read", "teams.chat.list", "x.post.read",
    ]) {
      assert.ok(action(readId).action.account?.methods.includes("token"), `${readId} must allow token`);
    }
    for (const writeId of ["intercom.conversation.reply", "intercom.conversation.close", "intercom.conversation.reopen"]) {
      assert.equal(action(writeId).action.account?.methods.includes("oauth"), false, `${writeId} must not advertise oauth write`);
    }
  });

  await t.test("GitLab encodes nested file paths and reopens a merge request", async context => {
    const gitlab = connect(context, "gitlab", "https://gitlab.com");
    const file = { file_path: "src/a b", blob_id: "abc", content: "YQ==", encoding: "base64" };
    await gitlab.read("gitlab.file.read", { project: "19", path: file.file_path, ref: "a/b" }, ["read_api"],
      [["/api/v4/projects/19/repository/files/src%2Fa%20b?ref=a%2Fb", { ...file, size: 1 }]], file);
    await gitlab.refuses("gitlab.file.read", { project: "19", path: "src/other", ref: "a/b" }, file);
    await gitlab.refuses("gitlab.issue.read", { project: "19", kind: "issues", iid: 4 },
      { id: 917, iid: 8, title: "Other", state: "opened", web_url: "https://gitlab.com/a/b/-/issues/8" });
    await gitlab.send("gitlab.merge.state", "/api/graphql", "api", { projectPath: "a/b", iid: "4", state: "OPEN" },
      { data: { result: { errors: [], record: { id: "mr4" } } } }, { id: "mr4" }, "mergeRequestUpdate");
  });

  await t.test("Bitbucket reads review comments and posts one to the chosen pull request", async context => {
    const bitbucket = connect(context, "bitbucket", "https://api.bitbucket.org", "user@example.org:private-test-key");
    const repo = { workspace: "a", repository: "docs" };
    const path = "/2.0/repositories/a/docs/pullrequests";
    const pull = { id: 3, title: "Ship", state: "OPEN" };
    const url = "https://bitbucket.org/a/docs/pull-requests/3";
    await bitbucket.read("bitbucket.pull.list", repo, ["pullrequest"], [[path + "?page=1", { values: [{ ...pull, links: { html: { href: url } } }] }]],
      { items: [{ ...pull, url }], next_cursor: null });
    await bitbucket.read("bitbucket.pull.read", { ...repo, id: 3 }, ["pullrequest"], [
      [path + "/3", { ...pull, description: "Ready" }],
      [path + "/3/activity", { values: [{ approval: {} }, { comment: { id: 5, content: { raw: "Good" } } }] }],
    ], { ...pull, description: "Ready", comments: [{ id: 5, body: "Good" }], next_cursor: null });
    // The rest of the activity is reached by the mark in `next`. Bitbucket answers a page number with 400.
    bitbucket.replies.push({ ...pull, description: "Ready" }, { values: [], next: "https://api.bitbucket.org" + path + "/3/activity?ctx=m%2F2" });
    const { next_cursor } = await bitbucket.invoke("bitbucket.pull.read", { ...repo, id: 3 }) as { next_cursor: string };
    assert.ok(next_cursor);
    bitbucket.replies.push({ ...pull, description: "Ready" }, { values: [{ comment: { id: 4, content: { raw: "First" } } }] });
    assert.deepEqual(await bitbucket.invoke("bitbucket.pull.read", { ...repo, id: 3, cursor: next_cursor }),
      { ...pull, description: "Ready", comments: [{ id: 4, body: "First" }], next_cursor: null });
    assert.equal(bitbucket.calls.splice(0).at(-1)?.url, "https://api.bitbucket.org" + path + "/3/activity?ctx=m%2F2");
    await bitbucket.refuses("bitbucket.pull.read", { ...repo, id: 3 }, { ...pull, id: 4, description: "Other" });
    const content = { raw: "Thanks!" };
    const input = { ...repo, id: 3, content };
    await bitbucket.send("bitbucket.pull.comment", path + "/3/comments", "pullrequest:write", input,
      { id: 6, content }, { id: 6 }, { method: "POST", body: { content } });
    bitbucket.replies.push(new Response(null, { status: 403 }));
    await assert.rejects(bitbucket.invoke("bitbucket.pull.comment", input), { code: "service.forbidden" });
    assert.deepEqual(bitbucket.calls, [{ method: "POST", url: "https://api.bitbucket.org" + path + "/3/comments", body: { content } }]);
  });

  await t.test("Vercel combines build events with a deployment and redeploys it", async context => {
    const vercel = connect(context, "vercel", "https://api.vercel.com");
    const deployment = { uid: "dpl_1", name: "site", url: "site.example.org", state: "READY" };
    await vercel.read("vercel.deployment.list", { projectId: "prj_1" }, [], [
      ["/v7/deployments?projectId=prj_1", { deployments: [deployment], pagination: { next: null } }],
    ], { items: [deployment], next_cursor: null });
    const detail = { id: "dpl_1", name: "site", url: "site.example.org", readyState: "READY" };
    await vercel.read("vercel.deployment.read", { deploymentId: detail.id, teamId: "t1" }, [], [
      ["/v13/deployments/dpl_1?teamId=t1", detail],
      ["/v3/deployments/dpl_1/events?teamId=t1&follow=0&limit=-1", [{ created: 1, type: "stdout", payload: { text: "built" } }]],
    ], { ...detail, logs: [{ created: 1, type: "stdout", text: "built" }] });
    const next = { ...detail, id: "dpl_2", readyState: "BUILDING" };
    await vercel.refuses("vercel.deployment.read", { deploymentId: detail.id }, next);
    const body = { name: "site", deploymentId: "dpl_1" };
    await vercel.send("vercel.deployment.redeploy", "/v13/deployments?teamId=t1", "read-write:deployment",
      { ...body, teamId: "t1" }, { ...next, projectSettings: {} }, next, { method: "POST", body });
  });

  await t.test("Cloudflare lists Workers under the specified account", async context => {
    const cloudflare = connect(context, "cloudflare", "https://api.cloudflare.com");
    const zone = { id: "z1", name: "example.org" };
    await cloudflare.read("cloudflare.zone.list", { accountId: "tenant" }, [], [
      ["/client/v4/zones?account.id=tenant&page=1", { success: true, result: [zone], result_info: { page: 1, total_pages: 1 } }],
    ], { items: [zone], next_cursor: null });
    await cloudflare.refuses("cloudflare.zone.list", { accountId: "tenant" },
      { success: true, result: [zone], result_info: { page: 0, total_pages: 1 } });
    const worker = { id: "w1", name: "cache" };
    await cloudflare.read("cloudflare.worker.list", { accountId: "tenant" }, ["workers-scripts.read"], [
      ["/client/v4/accounts/tenant/workers/workers?page=1", { success: true, result: [worker], result_info: { page: 1, total_pages: 1 } }],
    ], { items: [worker], next_cursor: null });
    await cloudflare.invalid("cloudflare.cache.purge", { zone: zone.id, purge_everything: false });
    await cloudflare.send("cloudflare.cache.purge", "/client/v4/zones/z1/purge_cache", "cache.purge",
      { zone: zone.id, purge_everything: true }, { success: true, result: { id: zone.id } }, { id: zone.id },
      { method: "POST", body: { purge_everything: true } });
  });

  await t.test("Sentry returns stack locations without local variables", async context => {
    const sentry = connect(context, "sentry", "https://sentry.io");
    const issue = { id: "7", title: "Crash", status: "unresolved", permalink: "https://sentry.io/issues/7" };
    const frame = { filename: "main.ts", function: "main", lineNo: 17 };
    const stacktrace = { frames: [{ ...frame, vars: { local: "private" } }] };
    await sentry.read("sentry.issue.read", { organization: "org", issue: "7" }, ["event:read"], [
      ["/api/0/organizations/org/issues/7/", issue],
      ["/api/0/organizations/org/issues/7/events/latest/", { eventID: "e", entries: [{ type: "exception", data: { values: [{ stacktrace }] } }] }],
    ], { ...issue, eventID: "e", stacks: [[frame]] });
    await sentry.refuses("sentry.issue.read", { organization: "org", issue: "8" }, issue);
    await sentry.send("sentry.issue.status", "/api/0/organizations/org/issues/7/", "event:write",
      { organization: "org", issue: "7", status: "resolved" }, { ...issue, status: "resolved" },
      { id: "7", status: "resolved" }, { method: "PUT", body: { status: "resolved" } });
    for (const reply of [{ id: "8", status: "resolved" }, { id: "7", status: "ignored" }]) {
      await sentry.refuses("sentry.issue.status", { organization: "org", issue: "7", status: "resolved" }, reply, "actions.outcome_unknown");
    }
  });

  await t.test("Supabase reads table definitions without running SQL", async context => {
    const supabase = connect(context, "supabase", "https://api.supabase.com");
    const project = { ref: "abcdefghijklmnopqrst", name: "Demo", status: "ACTIVE_HEALTHY", region: "us-east-1" };
    await supabase.read("supabase.project.list", { organization: "work" }, ["projects:read"], [
      ["/v1/organizations/work/projects?offset=0", { projects: [project], pagination: { offset: 0, count: 1 } }],
    ], { items: [project], next_cursor: null });
    for (const page of [{ projects: [], pagination: { offset: 0, count: 2 } }, { projects: [project], pagination: { offset: 1, count: 2 } }]) {
      await supabase.refuses("supabase.project.list", { organization: "work" }, page);
    }
    const definitions = { tasks: { properties: { title: { type: "string" } } } };
    await supabase.read("supabase.table.schema", { ref: "abcdefghijklmnopqrst", schema: "team" }, ["database:read"],
      [["/v1/projects/abcdefghijklmnopqrst/database/openapi?schema=team", { definitions, paths: {} }]], { definitions });
  });

  await t.test("Hugging Face reads a dataset card", async context => {
    const hub = connect(context, "huggingface", "https://huggingface.co");
    const text = "# Dataset\n\n  Line two\n";
    await hub.read("huggingface.readme.read", { kind: "datasets", owner: "team", name: "docs" }, [],
      [["/datasets/team/docs/raw/main/README.md", new Response(text)]], { text });
    const path = "/api/datasets?search=demo&expand=downloads&expand=likes";
    hub.replies.push(Response.json([{ id: "team/docs", likes: 1, downloads: 5 }], {
      headers: { link: '<https://other.example/page?cursor=a%2Bb>; rel="next"' },
    }));
    const first = await hub.invoke("huggingface.dataset.search", { query: "demo" }) as { next_cursor: string };
    assert.ok(first.next_cursor);
    assert.deepEqual(hub.calls.splice(0), [{ method: "GET", url: "https://huggingface.co" + path }]);
    await hub.read("huggingface.dataset.search", { query: "demo", cursor: first.next_cursor }, [],
      [[path + "&cursor=a%2Bb", []]], { items: [], next_cursor: null });
  });

  await t.test("Linear changes the selected task fields", async context => {
    const linear = connect(context, "linear", "https://api.linear.app");
    const task = { id: "abc", identifier: "DEV-1", title: "Test", url: "https://linear.app/abc" };
    const pageInfo = { hasNextPage: false, endCursor: null };
    const comment = { id: "123", body: "Ready" };
    await linear.query("linear.task.search", { query: "Test" }, [], "/graphql", { term: "Test", after: null },
      { searchIssues: { nodes: [task], pageInfo } }, { items: [task], next_cursor: null });
    await linear.query("linear.task.read", { id: "abc" }, [], "/graphql", { id: "abc" },
      { issue: { ...task, comments: { nodes: [comment], pageInfo } } }, { ...task, comments: [comment], next_cursor: null });
    await linear.refuses("linear.task.read", { id: "DEV-2" }, { data: { issue: task } });
    await linear.refuses("linear.task.read", { id: "DEV-1" }, { data: { issue: task }, errors: [{ path: ["issue", "comments"] }] });
    await linear.refuses("linear.task.search", { query: "Test" }, { data: { searchIssues: { nodes: [task], pageInfo: { hasNextPage: true, endCursor: "" } } } });
    const variables = { id: "abc", input: { stateId: "done", dueDate: "2027-03-04" } };
    const update = await linear.send("linear.task.update", "/graphql", "issues:create", variables,
      { data: { result: { success: true, record: { id: "abc" } } } }, { id: "abc" }, "issueUpdate");
    await linear.refuses("linear.task.update", update, { data: { result: { success: true, record: { id: "wrong" } } } }, "actions.outcome_unknown");
    for (const [status, code] of [[400, "service.invalid"], [403, "service.forbidden"]] as const) {
      linear.replies.push(new Response(null, { status }));
      await assert.rejects(linear.invoke("linear.task.update", update), { code });
      assert.deepEqual(linear.calls.splice(0), [{ method: "POST", url: "https://api.linear.app/graphql", body: update }]);
    }
  });

  await t.test("Jira pins JQL and creation to the connected site", async context => {
    const jira = connect(context, "jira", "https://work.atlassian.net", "work.atlassian.net|user@example.org|private-test-jira-key");
    await jira.read("jira.task.search", { jql: "project = DEMO" }, ["read:jira-work"], [
      ["/rest/api/3/search/jql?jql=project+%3D+DEMO&fields=summary%2Cstatus",
        { issues: [{ id: "10007", key: "DEMO-1", fields: { summary: "Ship", status: { name: "Ready" } } }] }],
    ], { items: [{ id: "10007", key: "DEMO-1", summary: "Ship", status: "Ready" }], next_cursor: null });
    await jira.refuses("jira.task.search", { jql: "project = DEMO" }, { issues: [], isLast: false });
    jira.replies.push({ key: "DEMO-1", fields: { summary: "Ship", status: { name: "Ready" } } }, { total: 1, comments: [] });
    await assert.rejects(jira.invoke("jira.task.read", { key: "DEMO-1" }), { code: "service.upstream" });
    assert.equal(jira.calls.splice(0).length, 2, "a server cannot advance by zero comments");
    await jira.send("jira.task.create", "/rest/api/3/issue", "write:jira-work",
      { fields: { project: { id: "10001" }, issuetype: { id: "5" }, summary: "Review" } },
      { id: "6", key: "DEMO-2", self: "private" }, { id: "6", key: "DEMO-2" });
    const issue = "DEMO-2", fields = { summary: "Ship", assignee: { accountId: "a1" }, duedate: "2027-03-04" };
    await jira.invalid("jira.task.update", { issue, fields: { ...fields, status: "done" } });
    await jira.invalid("jira.task.update", { issue: "DEMO-2/other", fields });
    await jira.send("jira.task.update", "/rest/api/3/issue/DEMO-2", "write:jira-work", { issue, fields },
      new Response(null, { status: 204 }), { issue }, { method: "PUT", body: { fields } });
    const transition = { id: "4" };
    await jira.send("jira.task.transition", "/rest/api/3/issue/DEMO-2/transitions", "write:jira-work", { issue, transition },
      new Response(null, { status: 204 }), { issue }, { method: "POST", body: { transition } });
    await jira.send("jira.task.comment", "/rest/api/2/issue/DEMO-2/comment", "write:jira-work", { issue, body: "Ready" },
      { id: "7", body: "Ready" }, { id: "7" }, { method: "POST", body: { body: "Ready" } });
  });

  await t.test("Asana excludes system stories and creates a workspace task", async context => {
    const asana = connect(context, "asana", "https://app.asana.com");
    const task = { gid: "1", name: "Doc", completed: false, notes: "Notes" };
    await asana.read("asana.task.read", { task: "1" }, ["tasks:read", "stories:read"], [
      ["/api/1.0/tasks/1?opt_fields=name,completed,notes", { data: task }],
      ["/api/1.0/tasks/1/stories?opt_fields=resource_subtype%2Ctext&limit=100", { data: [
        { gid: "a", resource_subtype: "assigned", text: "Assigned" }, { gid: "b", resource_subtype: "comment_added", text: "Hi" },
      ], next_page: null }],
    ], { ...task, comments: [{ gid: "b", text: "Hi" }], next_cursor: null });
    await asana.refuses("asana.task.read", { task: "2" }, { data: task });
    asana.replies.push({ data: task }, { data: [], next_page: {} });
    await assert.rejects(asana.invoke("asana.task.read", { task: "1" }), { code: "service.upstream" });
    assert.equal(asana.calls.splice(0).length, 2);
    await asana.send("asana.task.create", "/api/1.0/tasks", "tasks:write", { data: { workspace: "7", name: "Sketch" } },
      { data: { gid: "2", name: "Sketch" } }, { gid: "2" });
    const update = { relative_path: "/tasks/2", method: "put", data: { completed: true } };
    await asana.invalid("asana.task.update", { data: { actions: [update, update] } });
    await asana.invalid("asana.task.update", { data: { actions: [{ ...update, method: "delete" }] } });
    await asana.send("asana.task.update", "/api/1.0/batch", "tasks:write", { data: { actions: [update] } },
      { data: [{ status_code: 200, body: { data: { gid: "2" } } }] }, { gid: "2" });
    await asana.refuses("asana.task.update", { data: { actions: [update] } },
      { data: [{ status_code: 200, body: { data: { gid: "3" } } }] }, "actions.outcome_unknown");
    const comment = { relative_path: "/tasks/2/stories", method: "post", data: { text: "Looks good!" } };
    await asana.invalid("asana.task.comment", { data: { actions: [{ ...comment, relative_path: "/projects/2" }] } });
    await asana.send("asana.task.comment", "/api/1.0/batch", "stories:write", { data: { actions: [comment] } },
      { data: [{ status_code: 201, body: { data: { gid: "3" } } }] }, { gid: "3" });
    asana.replies.push({ data: [{ status_code: 403, body: { errors: [{ message: "Access denied" }] } }] });
    await assert.rejects(asana.invoke("asana.task.comment", { data: { actions: [comment] } }), { code: "service.forbidden" });
    assert.deepEqual(asana.calls, [{ method: "POST", url: "https://app.asana.com/api/1.0/batch", body: { data: { actions: [comment] } } }]);
  });

  await t.test("ClickUp forwards a tag filter and writes with workspace authorization", async context => {
    const clickup = connect(context, "clickup", "https://api.clickup.com");
    const task = { id: "one", name: "One", url: "https://app.clickup.com/t/one" };
    await clickup.read("clickup.task.search", { workspace: "7", tag: "a & b" }, [], [
      ["/api/v2/team/7/task?page=0&include_closed=true&tags%5B%5D=a+%26+b", { tasks: [{ ...task, status: { status: "open" } }], last_page: true }],
    ], { items: [{ ...task, status: "open" }], next_cursor: null });
    await clickup.refuses("clickup.task.read", { id: "two" }, { ...task, status: { status: "open" }, description: "" });
    const update = { status: "active", assignees: { add: [7], rem: [8] }, due_date: 1799193600000 };
    const comment = { comment_text: "Review\n  next", notify_all: false };
    await clickup.invalid("clickup.task.update", { task_id: "../other", ...update });
    await assert.rejects(clickup.invoke("clickup.task.update", { task_id: task.id }), { code: "service.invalid" });
    clickup.replies.push(task, task, { id: 42 }, { id: 43 });
    assert.deepEqual(await clickup.invoke("clickup.task.create", { list_id: "7", name: task.name }), { id: task.id });
    assert.deepEqual(await clickup.invoke("clickup.task.update", { task_id: task.id, ...update }), { id: task.id });
    assert.deepEqual(await clickup.invoke("clickup.task.comment", { task_id: task.id, ...comment }), { id: "42" });
    assert.deepEqual(await clickup.invoke("clickup.task.comment", { task_id: task.id, ...comment, notify_all: true }), { id: "43" });
    assert.deepEqual(clickup.calls, [
      { method: "POST", url: "https://api.clickup.com/api/v2/list/7/task", body: { name: task.name } },
      { method: "PUT", url: "https://api.clickup.com/api/v2/task/one", body: update },
      { method: "POST", url: "https://api.clickup.com/api/v2/task/one/comment", body: comment },
      { method: "POST", url: "https://api.clickup.com/api/v2/task/one/comment", body: { ...comment, notify_all: true } },
    ]);
  });

  await t.test("monday posts an update to the selected item", async context => {
    const monday = connect(context, "monday", "https://api.monday.com");
    const item = { id: "43", name: "Test" }, comment = { id: "4", body: "Check this" };
    await monday.query("monday.task.search", { board: "1", query: "Test" }, ["boards:read"], "/v2",
      { board: "1", filter: { rules: [{ column_id: "name", operator: "contains_text", compare_value: ["Test"] }] } },
      { boards: [{ items_page: { items: [item], cursor: null } }] }, { items: [item], next_cursor: null });
    await monday.query("monday.task.read", { id: "43" }, ["boards:read", "updates:read"], "/v2", { id: "43", page: 1 },
      { items: [{ ...item, updates: [comment] }] }, { ...item, comments: [comment], next_cursor: null });
    await monday.refuses("monday.task.read", { id: "44" }, { data: { items: [{ ...item, updates: [comment] }] } });
    // A column added by the person has an ID monday made up: the list gives it, and the edit takes it.
    const columns = [{ id: "name", title: "Name", type: "name" }, { id: "text_mkq1z2", title: "负责组", type: "text" }];
    await monday.query("monday.board.columns", { board: "1" }, ["boards:read"], "/v2", { board: "1" }, { boards: [{ columns }] }, { items: columns });
    const change = await monday.send("monday.task.update", "/v2", "boards:write", { board: "1", item: "43", column: "text_mkq1z2", value: "设计" },
      { data: { result: { id: "43" } } }, { id: "43" }, "change_simple_column_value");
    await monday.refuses("monday.task.update", change, { data: { result: { id: "44" } } }, "actions.outcome_unknown");
    await monday.send("monday.task.comment", "/v2", "updates:write", { item: "43", body: "Check this" },
      { data: { result: { id: "5" } } }, { id: "5" }, "create_update");
  });

  await t.test("Airtable reads record fields from a named table", async context => {
    const airtable = connect(context, "airtable", "https://api.airtable.com");
    const record = { id: "rec1", createdTime: "2026-12-11T00:00:00Z", fields: { "Due date": "2026-12-12", Done: true } };
    await airtable.read("airtable.record.read", { base: "app1", table: "Notes & tasks", id: "rec1" }, ["data.records:read"],
      [["/v0/app1/Notes%20%26%20tasks/rec1", record]], record);
    const target = { base: "app1", table: "Notes & tasks" };
    await airtable.refuses("airtable.record.read", { ...target, id: "rec2" }, record);
    const path = "/v0/app1/Notes%20%26%20tasks";
    await airtable.send("airtable.record.create", path, "data.records:write", { ...target, fields: record.fields },
      record, { id: record.id }, { method: "POST", body: { fields: record.fields } });
    const fields = { Done: false };
    await airtable.send("airtable.record.update", path + "/rec1", "data.records:write", { ...target, id: record.id, fields },
      { ...record, fields }, { id: record.id }, { method: "PATCH", body: { fields } });
    await airtable.refuses("airtable.record.update", { ...target, id: "rec2", fields }, record, "actions.outcome_unknown");
  });

  await t.test("P1-74: declared HTTP refusals map deterministically while undeclared ambiguous refusals stay actions.outcome_unknown", async context => {
    const restChecks: readonly (readonly [number, string])[] = [
      [400, "service.invalid"], [401, "service.reauth_required"], [404, "service.not_found"], [403, "actions.outcome_unknown"],
    ];
    const graphqlChecks: readonly (readonly [number, string])[] = [
      [400, "actions.outcome_unknown"], [401, "service.reauth_required"], [403, "actions.outcome_unknown"],
    ];
    const cases: [string, string, string, [string, object, boolean?, (readonly (readonly [number, string])[])?][]][] = [
      ["airtable", "https://api.airtable.com", "data.records:write", [
        ["airtable.record.create", { base: "app1", table: "tbl1", fields: { Done: true } }, false, [...restChecks, [422, "service.invalid"]]],
        ["airtable.record.update", { base: "app1", table: "tbl1", id: "rec1", fields: { Done: false } }, false, [...restChecks, [422, "service.invalid"]]],
      ]],
      ["cloudflare", "https://api.cloudflare.com", "cache.purge", [
        ["cloudflare.cache.purge", { zone: "z1", purge_everything: true }],
      ]],
      ["jira", "https://work.atlassian.net", "write:jira-work", [
        ["jira.task.create", { fields: { project: { id: "10001" }, issuetype: { id: "5" }, summary: "Review" } }],
        ["jira.task.update", { issue: "DEMO-2", fields: { summary: "Ship" } }],
        ["jira.task.transition", { issue: "DEMO-2", transition: { id: "4" } }],
        ["jira.task.comment", { issue: "DEMO-2", body: "Ready" }],
      ]],
      ["sentry", "https://sentry.io", "event:write", [
        ["sentry.issue.status", { organization: "org", issue: "7", status: "resolved" }],
      ]],
      ["vercel", "https://api.vercel.com", "read-write:deployment", [
        ["vercel.deployment.redeploy", { name: "site", deploymentId: "dpl_1", teamId: "t1" }],
      ]],
      ["github", "https://api.github.com", "repo", [
        ["github.issue.create", { repositoryId: "R_1", title: "T" }, true],
        ["github.issue.comment", { owner: "a", repository: "b", number: 9, body: "hi" }, false,
          [[400, "actions.outcome_unknown"], [401, "service.reauth_required"], [403, "service.forbidden"], [404, "service.not_found"], [422, "service.invalid"], [502, "actions.outcome_unknown"]]],
        ["github.pull.merge", { owner: "a", repository: "b", number: 9, sha: "c0", merge_method: "merge" }, false,
          [[401, "service.reauth_required"], [404, "service.not_found"], [405, "service.invalid"], [409, "service.invalid"], [500, "actions.outcome_unknown"]]],
        ["github.thread.resolve", { thread_id: "T_1" }, false, [[401, "service.reauth_required"], [403, "service.forbidden"], [500, "actions.outcome_unknown"]]],
        ["github.issue.close", { owner: "a", repository: "b", number: 9, state: "closed" }, false,
          [[400, "actions.outcome_unknown"], [401, "service.reauth_required"], [403, "actions.outcome_unknown"], [404, "service.not_found"], [422, "service.invalid"]]],
        ["github.issue.reopen", { id: "I_1" }, true],
        ["github.pull.close", { id: "PR_9" }, true],
        ["github.pull.reopen", { id: "PR_9" }, true],
      ]],
      ["gitlab", "https://gitlab.com", "api", [
        ["gitlab.issue.create", { projectPath: "a/b", title: "T" }, true],
        ["gitlab.issue.comment", { noteableId: "gid://gitlab/Issue/1", body: "hi" }, true],
        ["gitlab.issue.state", { projectPath: "a/b", iid: "4", stateEvent: "CLOSE" }, true],
        ["gitlab.merge.state", { projectPath: "a/b", iid: "4", state: "OPEN" }, true],
      ]],
      ["monday", "https://api.monday.com", "boards:write", [
        ["monday.task.create", { board: "1", title: "T" }, true],
        ["monday.task.update", { board: "1", item: "2", column: "status", value: "Done" }, true],
        ["monday.task.comment", { item: "43", body: "Check" }, true],
      ]],
    ];
    for (const [serviceId, origin, scope, actions] of cases) {
      await context.test(serviceId, async sub => {
        const token = serviceId === "jira" ? "work.atlassian.net|user@example.org|private-test-jira-key" : "private-test-key-" + serviceId + "-p1-74";
        const calls: string[] = [];
        const replies: Response[] = [];
        oauthNetwork(sub, (url, init) => {
          assert.equal(new URL(url).origin, origin);
          calls.push(init.method + " " + url);
          return replies.shift()!;
        });
        const account = activateConnectorConnection(home, { kind: "token", input: { serviceId, displayName: serviceId + " P1-74", token } }).connection_id;
        withConnectorProtocols(home, store => store.save({
          connectionId: account, serviceId, protocol: "token",
          grantedScopes: serviceId === "monday" ? [scope, "updates:write"] : [scope],
        }));
        for (const [id, fields, mutation, expectedChecks] of actions) {
          const properties = action(id).action.input_schema.properties as Record<string, { const: string }>;
          const input = mutation ? { query: properties.query!.const, variables: fields } : fields;
          const checks = expectedChecks ?? (mutation ? graphqlChecks : restChecks);
          for (const [status, code] of checks) {
            replies.push(new Response(null, { status }));
            await assert.rejects(client.invoke(person, { capability_id: id, provider_id: action(id).provider.provider_id }, { account, ...input }), { code });
            assert.equal(calls.splice(0).length, 1);
          }
        }
      });
    }
  });
});
