import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { completeApiOAuth, homeIntegrationRegistry, startApiOAuth, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { checkCandidateKey, rememberCandidateCheck } from "../apps/local-host/dist/connectors/access.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { openTestHome } from "./fixtures/test-home.js";

const cloud = "11111111-2222-3333-4444-555555555555";
const site = "https://studio.atlassian.net";

async function setup(t: TestContext) {
  const { home, host, origin, createProject } = await openTestHome(t);
  await homeIntegrationRegistry(home);
  const project = await createProject("Collaboration");
  const person = await host.localPersonContext(project.reference);
  const client = host.actionClient(project.reference);
  const catalog = await client.discover(person);
  function call(capability_id: string, input: unknown) {
    const action = catalog.find(row => row.capability_id === capability_id);
    assert.ok(action, capability_id);
    return client.invoke(person, { capability_id, provider_id: action.provider.provider_id }, input);
  }
  function token(serviceId: string, token = "fixture-key-" + serviceId) {
    return withConnectorConnections(home, store => store.createToken({ serviceId, displayName: "Studio", token })).connection_id;
  }
  async function oauth(serviceId: string, identity: object, upgrade?: { connectionId: string; additionalScopes: string[] }) {
    const start = await startApiOAuth(home, { serviceId, origin, displayName: "Studio",
      ...(upgrade ? { ...upgrade, clientId: "" } : { clientId: "studio-id", clientSecret: "studio-secret",
        ...(serviceId === "confluence" && { settings: { site_url: site } }) }) });
    const params = new URL(start.authorization_url).searchParams;
    await completeApiOAuth(home, { origin, state: params.get("state")!, code: "fixture-code" }, async (url, init) => {
      if (String(url).endsWith("/accessible-resources")) return Response.json([{ id: cloud, url: site }]);
      return Response.json(init?.method === "POST" ? { scope: params.get("scope"), access_token: "studio-" + serviceId,
        refresh_token: "fixture-refresh", expires_in: 3600 } : identity);
    });
    return start.connection_id;
  }
  return { home, call, token, oauth };
}

test("Notion worker reads Markdown and identifies omitted subtrees without losing text", async t => {
  const { call, token } = await setup(t);
  token("notion");
  const page = { id: "page", markdown: "# Title\n\n" + "  text\n".repeat(6000), truncated: true, unknown_block_ids: ["child"] };
  oauthNetwork(t, (url, init) => {
    assert.equal(url, "https://api.notion.com/v1/pages/page/markdown");
    assert.equal(init.method, "GET");
    assert.ok(init.headers["notion-version"]);
    return Response.json({ object: "page_markdown", ...page });
  });
  assert.deepEqual(await call("notion.page.read", { page_id: "page" }), page);
});

test("Confluence worker keeps search and reviewed JSON writes on the authorized tenant and never replays a missing receipt", async t => {
  const { call, oauth } = await setup(t);
  const identity = { accountId: "editor", displayName: "Editor" };
  const connectionId = await oauth("confluence", identity);
  const base = `https://api.atlassian.com/ex/confluence/${cloud}/wiki`;
  const body = { representation: "storage", value: "<p>A  B</p>\n<p>日本語</p>" };
  const create = { spaceId: "567", title: "Notes", body };
  const comment = { pageId: "42", body };
  const delivered: unknown[] = [];
  const sent = oauthNetwork(t, (url, init) => {
    if (init.method === "GET") {
      assert.equal(new URL(url).searchParams.get("cql"), "type=page");
      return Response.json({ results: [{ id: "12", title: "April", type: "page" }], _links: {} });
    }
    delivered.push(JSON.parse(init.body));
    return Response.json(delivered.length === 1 ? { id: "42" } : {});
  });
  await assert.rejects(call("confluence.page.create", create), { code: "service.scope_required" });
  assert.deepEqual(sent, []);
  assert.deepEqual(await call("confluence.content.search", { cql: "type=page" }),
    { items: [{ id: "12", title: "April", type: "page" }], next_cursor: null });
  assert.equal(await oauth("confluence", identity, { connectionId, additionalScopes: ["write:page:confluence", "write:comment:confluence"] }), connectionId);
  assert.deepEqual(await call("confluence.page.create", { account: connectionId, ...create }), { id: "42" });
  await assert.rejects(call("confluence.page.comment", comment), { code: "actions.outcome_unknown" });
  assert.deepEqual(delivered, [create, comment]);
  assert.deepEqual(sent, [base + "/rest/api/content/search?cql=type%3Dpage", base + "/api/v2/pages", base + "/api/v2/footer-comments"]);
});

test("Slack worker separates bot channel grants from user search and refuses Slack errors in HTTP 200", async t => {
  const { home, call, oauth, token } = await setup(t);
  const bot = await oauth("slack", { ok: true, team_id: "T1", user_id: "U1", user: "Ada" });
  const sent = oauthNetwork(t, url => {
    switch (new URL(url).pathname) {
      case "/api/auth.test": return Response.json({ ok: true, user: "Ada", user_id: "U2", team_id: "T1" },
        { headers: { "x-oauth-scopes": "search:read" } });
      case "/api/conversations.list": return Response.json({ ok: true, channels: [{ id: "C1", name: "design" }] });
      case "/api/conversations.history": return Response.json({ ok: false, error: "not_in_channel" });
      case "/api/search.messages":
        assert.equal(new URL(url).searchParams.get("query"), "draft & spec");
        return Response.json({ ok: true, messages: { matches: [], paging: { pages: 0, total: 0 } } });
      default: throw new Error(url);
    }
  });
  await assert.rejects(call("slack.message.search", { query: "spec", account: bot }), { code: "service.method_unsupported" });
  await assert.rejects(call("slack.channel.messages", { channel: "C1" }), { code: "service.scope_required" });
  assert.deepEqual(sent, []);
  assert.deepEqual(await call("slack.channel.list", {}), { items: [{ id: "C1", name: "design" }], next_cursor: null });
  await oauth("slack", { ok: true, team_id: "T1", user_id: "U1", user: "Ada" },
    { connectionId: bot, additionalScopes: ["channels:history", "groups:history"] });
  await assert.rejects(call("slack.channel.messages", { channel: "C1" }), { code: "service.forbidden" });
  const key = "fixture-search-key";
  const check = await checkCandidateKey(home, { serviceId: "slack", token: key });
  assert.ok(check);
  const user = token("slack", key);
  rememberCandidateCheck(home, user, check);
  assert.deepEqual(await call("slack.message.search", { account: user, query: "draft & spec" }), { items: [], next_cursor: null, omitted: 0 });
});

test("Teams worker reads a chat with an opaque cursor and ignores the origin and path of nextLink", async t => {
  const { call, oauth } = await setup(t);
  await oauth("teams", { id: "U1", userPrincipalName: "editor@example.org" });
  const post = { id: "123", createdDateTime: "2026-10-01T12:00:00Z", body: { contentType: "text", content: "Working on it" } };
  const path = "https://graph.microsoft.com/v1.0/chats/19%3Atest%40thread.v2/messages";
  const sent = oauthNetwork(t, url => Response.json(url === path
    ? { value: [post], "@odata.nextLink": "https://another.example.org/other?$skiptoken=next%2Bpage" } : { value: [] }));
  await assert.rejects(call("teams.channel.messages", { team_id: "team", channel_id: "channel" }), { code: "service.scope_required" });
  const chat = { chat_id: "19:test@thread.v2" };
  const page = await call("teams.chat.messages", chat) as { items: unknown[]; next_cursor: string };
  assert.deepEqual(page.items, [post]);
  assert.ok(page.next_cursor);
  assert.deepEqual(await call("teams.chat.messages", { ...chat, cursor: page.next_cursor }), { items: [], next_cursor: null });
  assert.deepEqual(sent, [path, path + "?$skiptoken=next%2Bpage"]);
});

test("Discord worker only uses the bot for guild channels and keeps messages with unavailable content", async t => {
  const { call, oauth, token } = await setup(t);
  const user = await oauth("discord", { id: "42", username: "Ada" });
  const channels = [{ id: "71", name: "team", type: 0 }];
  const messages = [{ id: "80", author: { username: "Ada" }, content: "", timestamp: "2026-10-01T12:00:00Z" }];
  const sent = oauthNetwork(t, (url, init) => {
    assert.equal(init.headers.authorization, "Bot fixture-key-discord");
    return Response.json(url.endsWith("/channels") ? channels : messages);
  });
  await assert.rejects(call("discord.channel.list", { guild_id: "25", account: user }), { code: "service.method_unsupported" });
  token("discord");
  assert.deepEqual(await call("discord.channel.list", { guild_id: "25" }), { items: channels });
  assert.deepEqual(await call("discord.channel.messages", { channel_id: "71" }), { items: messages, next_cursor: null });
  assert.deepEqual(sent, ["https://discord.com/api/v10/guilds/25/channels", "https://discord.com/api/v10/channels/71/messages?limit=100"]);
});

test("Figma worker reads the requested tree depth and comments", async t => {
  const { call, oauth } = await setup(t);
  await oauth("figma", { id: "U1", handle: "Ada" });
  const file = { name: "Team", document: { id: "0:0", name: "Team", type: "DOCUMENT",
    children: [{ id: "0:1", name: "Sign in", type: "CANVAS" }] } };
  const comments = [{ id: "123", message: "Check spacing", user: { handle: "Ada" }, created_at: "2026-10-01T12:00:00Z" }];
  const sent = oauthNetwork(t, url => Response.json(url.endsWith("/comments") ? { comments } : { ...file, thumbnailUrl: "private" }));
  assert.deepEqual(await call("figma.file.read", { file_key: "design", depth: 1 }), file);
  assert.deepEqual(await call("figma.comment.list", { file_key: "design" }), { comments });
  assert.deepEqual(sent, ["https://api.figma.com/v1/files/design?depth=1", "https://api.figma.com/v1/files/design/comments"]);
});

test("Canva worker can find untitled designs and returns metadata without temporary links", async t => {
  const { call, oauth } = await setup(t);
  await oauth("canva", { team_user: { user_id: "user", team_id: "team" } });
  const design = { id: "D1", created_at: 1700000000, updated_at: 1700000001 };
  const sent = oauthNetwork(t, url => Response.json(url.endsWith("/D1")
    ? { design: { ...design, page_count: 3, urls: { edit_url: "private" } } } : { items: [design] }));
  assert.deepEqual(await call("canva.design.search", { query: "A & B" }), { items: [design], next_cursor: null });
  assert.deepEqual(await call("canva.design.read", { design_id: "D1" }), { ...design, page_count: 3 });
  assert.deepEqual(sent, ["https://api.canva.com/rest/v1/designs?query=A+%26+B", "https://api.canva.com/rest/v1/designs/D1"]);
});
