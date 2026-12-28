import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { checkCandidateKey, completeApiOAuth, rememberCandidateCheck, startApiOAuth, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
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
  /** `unnamed`: the service answers without saying what it granted. */
  async function oauth(serviceId: string, identity: object, upgrade?: { connectionId: string; additionalScopes: string[] }, unnamed = false) {
    const start = await startApiOAuth(home, { serviceId, origin, displayName: "Studio",
      ...(upgrade ? { ...upgrade, clientId: "" } : { clientId: "studio-id", clientSecret: "studio-secret",
        ...(serviceId === "confluence" && { settings: { site_url: site } }) }) });
    const params = new URL(start.authorization_url).searchParams;
    await completeApiOAuth(home, { origin, state: params.get("state")!, code: "fixture-code" }, async (url, init) => {
      if (String(url).endsWith("/accessible-resources")) return Response.json([{ id: cloud, url: site }]);
      return Response.json(init?.method === "POST" ? { ...(unnamed ? {} : { scope: params.get("scope") }), access_token: "studio-" + serviceId,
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
  page.id = "another-page";
  await assert.rejects(call("notion.page.read", { page_id: "page" }), { code: "service.upstream" });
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
    return Response.json(url.endsWith("/footer-comments") ? {} : { id: "42" });
  });
  await assert.rejects(call("confluence.page.create", create), { code: "service.scope_required" });
  assert.deepEqual(sent, []);
  assert.deepEqual(await call("confluence.content.search", { cql: "type=page" }),
    { items: [{ id: "12", title: "April", type: "page" }], next_cursor: null });
  assert.equal(await oauth("confluence", identity, { connectionId, additionalScopes: ["write:page:confluence", "write:comment:confluence"] }), connectionId);
  assert.deepEqual(await call("confluence.page.create", { account: connectionId, ...create }), { id: "42" });
  const edit = { id: "42", version: { number: 2 }, title: "Notes", status: "current", body };
  await assert.rejects(call("confluence.page.update", { page_id: "other", ...edit }), { code: "service.invalid" });
  assert.deepEqual(await call("confluence.page.update", { page_id: "42", ...edit }), { id: "42" });
  await assert.rejects(call("confluence.page.comment", comment), { code: "actions.outcome_unknown" });
  assert.deepEqual(delivered, [create, edit, comment]);
  assert.deepEqual(sent, [base + "/rest/api/content/search?cql=type%3Dpage", base + "/api/v2/pages",
    base + "/api/v2/pages/42", base + "/api/v2/footer-comments"]);
});

test("reading a known design or page rejects another object's content", async t => {
  const { call, oauth } = await setup(t);
  const identity = { accountId: "editor", displayName: "Editor" };
  const connectionId = await oauth("confluence", identity);
  await oauth("confluence", identity, { connectionId, additionalScopes: ["read:page:confluence"] });
  await oauth("canva", { team_user: { user_id: "user", team_id: "team" } });
  const sent = oauthNetwork(t, url => Response.json(url.startsWith("https://api.canva.com/")
    ? { design: { id: "another", created_at: 1, updated_at: 2 } }
    : { id: "another", title: "Notes", spaceId: "1", version: { number: 2 }, body: { storage: { value: "Draft" } } }));
  await assert.rejects(call("canva.design.read", { design_id: "mine" }), { code: "service.upstream" });
  await assert.rejects(call("confluence.page.read", { page_id: "mine" }), { code: "service.upstream" });
  assert.equal(sent.length, 2);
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
  assert.deepEqual(await call("slack.message.search", { account: user, query: "draft & spec" }), { items: [], next_cursor: null, more: false, omitted: 0 });
});

test("a Slack message is known by its channel and time wherever it is read, and its first reply changes neither", async t => {
  const { call, oauth, token, home } = await setup(t), message = { ts: "1790000000.000100", text: "Spec?", user: "U1" };
  let replied = false;
  oauthNetwork(t, url => {
    const path = new URL(url).pathname, link = `https://t1.slack.com/archives/C1/p1790000000000100${replied ? "?thread_ts=1790000000.000100" : ""}`;
    if (path === "/api/auth.test") return Response.json({ ok: true, user: "Ada", user_id: "U2", team_id: "T1" }, { headers: { "x-oauth-scopes": "search:read" } });
    if (path === "/api/conversations.history") return Response.json({ ok: true, messages: [message], has_more: false });
    assert.equal(path, "/api/search.messages");
    return Response.json({ ok: true, messages: { matches: [{ ...message, channel: { id: "C1", name: "design" }, permalink: link }], paging: { pages: 1, total: 1 } } });
  });
  const identity = { ok: true, team_id: "T1", user_id: "U1", user: "Ada" };
  await oauth("slack", identity, { connectionId: await oauth("slack", identity), additionalScopes: ["channels:history", "groups:history"] });
  const read = await call("slack.channel.messages", { channel: "C1" }) as { items: object[] };
  assert.deepEqual(read.items, [{ ...message, channel: { id: "C1" } }]);
  const check = await checkCandidateKey(home, { serviceId: "slack", token: "fixture-search-key" });
  const user = token("slack", "fixture-search-key");
  rememberCandidateCheck(home, user, check!);
  const known = async () => { const { items: [found] } = await call("slack.message.search", { account: user, query: "spec" }) as { items: { ts: string; channel: { id: string } }[] }; return [found!.channel.id, found!.ts]; };
  const before = await known(); replied = true;
  assert.deepEqual([before, await known()], [["C1", message.ts], ["C1", message.ts]]);
});

test("Slack HTTP throttling is a definite refusal without a second send", async t => {
  const { call, token } = await setup(t);
  token("slack");
  const sent = oauthNetwork(t, () => new Response(null, { status: 429 }));
  await assert.rejects(call("slack.message.send", { channel: "C1", text: "One copy" }), { code: "service.rate_limited" });
  assert.deepEqual(sent, ["https://slack.com/api/chat.postMessage"]);
});

test("Teams worker reads a chat with an opaque cursor and ignores the origin and path of nextLink", async t => {
  const { call, oauth } = await setup(t);
  const identity = { id: "U1", userPrincipalName: "editor@example.org" };
  const connectionId = await oauth("teams", identity);
  const post = { id: "123", createdDateTime: "2026-10-01T12:00:00Z", body: { contentType: "text", content: "Working on it" } };
  const path = "https://graph.microsoft.com/v1.0/chats/19%3Atest%40thread.v2/messages";
  const returned = { ...post, body: { ...post.body, extra: "other" }, attachments: [{ url: "private" }] };
  const sent = oauthNetwork(t, url => Response.json(url === path
    ? { value: [returned], "@odata.nextLink": "https://another.example.org/other?$skiptoken=next%2Bpage" } : { value: url.includes("/channels/") ? [returned] : [] }));
  await assert.rejects(call("teams.channel.messages", { team_id: "team", channel_id: "channel" }), { code: "service.scope_required" });
  const chat = { chat_id: "19:test@thread.v2" };
  const page = await call("teams.chat.messages", chat) as { items: unknown[]; next_cursor: string };
  assert.deepEqual(page.items, [{ ...post, chatId: chat.chat_id }], "the same number in another chat is another message");
  assert.ok(page.next_cursor);
  assert.deepEqual(await call("teams.chat.messages", { ...chat, cursor: page.next_cursor }), { items: [], next_cursor: null });
  assert.deepEqual(sent, [path, path + "?%24skiptoken=next%2Bpage"]);
  await oauth("teams", identity, { connectionId, additionalScopes: ["ChannelMessage.Read.All"] });
  assert.deepEqual(await call("teams.channel.messages", { team_id: "team", channel_id: "channel" }), { items: [{ ...post, channelId: "channel" }], next_cursor: null });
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

test("Notion worker continues after a page without title matches and sends only the reviewed page fields", async t => {
  const { call, token } = await setup(t);
  token("notion");
  const parent = { page_id: "parent" };
  const rich_text = [{ type: "text", text: { content: "A  B\n日本語" } }];
  const properties = { title: { title: rich_text } };
  const children = [{ object: "block", type: "paragraph", paragraph: { rich_text } }];
  const writes: unknown[] = [];
  const sent = oauthNetwork(t, (url, init) => {
    assert.equal(init.headers["notion-version"], "2026-12-01");
    const body = JSON.parse(init.body);
    if (url.endsWith("/search")) {
      assert.equal(init.method, "POST");
      assert.equal(body.query, "notes");
      if (!body.start_cursor) return Response.json({ results: [], has_more: true, next_cursor: "position" });
      assert.deepEqual(body, { query: "notes", start_cursor: "position" });
      return Response.json({ results: [
        { object: "page", id: "a", properties: { Title: { title: [{ plain_text: "April" }, { plain_text: " Notes" }] } }, url: "https://notion.so/a" },
        { object: "data_source", id: "b", title: [{ plain_text: "Notes" }], url: "https://notion.so/b" },
      ], has_more: false, next_cursor: null });
    }
    writes.push([init.method, new URL(url).pathname, body]);
    return Response.json(url.endsWith("/children") ? { results: [{ id: "b" }] } : { id: "a" });
  });
  const page = await call("notion.content.search", { query: "notes" }) as { items: unknown[]; next_cursor: string };
  assert.deepEqual(page.items, []);
  assert.ok(page.next_cursor);
  assert.deepEqual(await call("notion.content.search", { query: "notes", cursor: page.next_cursor }),
    { items: [{ object: "page", id: "a", title: "April Notes", url: "https://notion.so/a" },
      { object: "data_source", id: "b", title: "Notes", url: "https://notion.so/b" }], next_cursor: null });
  assert.deepEqual(await call("notion.page.create", { parent, properties }), { id: "a" });
  assert.deepEqual(await call("notion.page.append", { page_id: "a", children }), { block_ids: ["b"] });
  assert.deepEqual(await call("notion.page.update", { page_id: "a", properties }), { id: "a" });
  assert.deepEqual(await call("notion.page.comment", { parent, rich_text }), { id: "a" });
  await assert.rejects(call("notion.page.update", { page_id: "a", properties, in_trash: true }), { code: "actions.input_invalid" });
  assert.deepEqual(writes, [["POST", "/v1/pages", { parent, properties }], ["PATCH", "/v1/blocks/a/children", { children }],
    ["PATCH", "/v1/pages/a", { properties }], ["POST", "/v1/comments", { parent, rich_text }]]);
  assert.ok(sent.every(url => url.startsWith("https://api.notion.com/v1/")));
});

test("Teams worker sends to the reviewed chat, channel or reply thread after the same account gains access", async t => {
  const { call, oauth } = await setup(t);
  const identity = { id: "U1", userPrincipalName: "editor@example.org" };
  const connectionId = await oauth("teams", identity);
  const body = { content: "Line 1\n  Line 2" };
  const post = { team_id: "T1", channel_id: "19:test@thread", body };
  const sent = oauthNetwork(t, (_url, init) => {
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), { body });
    return Response.json({ id: "new" }, { status: 201 });
  });
  await assert.rejects(call("teams.channel.send", post), { code: "service.scope_required" });
  assert.deepEqual(sent, []);
  await oauth("teams", identity, { connectionId, additionalScopes: ["ChannelMessage.Send", "ChatMessage.Send"] });
  assert.deepEqual(await call("teams.chat.send", { chat_id: "C1", body }), { id: "new" });
  assert.deepEqual(await call("teams.channel.send", post), { id: "new" });
  assert.deepEqual(await call("teams.channel.reply", { ...post, message_id: "M1" }), { id: "new" });
  const base = "https://graph.microsoft.com/v1.0";
  const channel = base + "/teams/T1/channels/19%3Atest%40thread/messages";
  assert.deepEqual(sent, [base + "/chats/C1/messages", channel, channel + "/M1/replies"]);
});

test("Discord worker sends bot replies once and distinguishes forbidden from an uncertain response", async t => {
  const { call, token } = await setup(t);
  token("discord");
  const reply = { content: "Thanks!", message_reference: { message_id: "80" } };
  const input = { channel_id: "71", ...reply };
  let status = 200;
  const sent = oauthNetwork(t, (_url, init) => {
    assert.equal(init.headers.authorization, "Bot fixture-key-discord");
    assert.deepEqual(JSON.parse(init.body), reply);
    return Response.json({ id: "81", channel_id: "71" }, { status });
  });
  assert.deepEqual(await call("discord.message.send", input), { id: "81", channel_id: "71" });
  status = 403;
  await assert.rejects(call("discord.message.send", input), { code: "service.forbidden" });
  status = 503;
  await assert.rejects(call("discord.message.send", input), { code: "actions.outcome_unknown" });
  assert.deepEqual(sent, Array(3).fill("https://discord.com/api/v10/channels/71/messages"));
});

test("Figma and Canva workers publish on the reviewed design and surface explicit token scope refusals", async t => {
  const { call, token } = await setup(t);
  token("figma");
  token("canva");
  const message = "Check  spacing\nここ";
  let denied = false;
  const sent = oauthNetwork(t, (url, init) => {
    assert.equal(init.method, "POST");
    if (denied) return Response.json({}, { status: 403, headers: { "www-authenticate": 'Bearer error="insufficient_scope"' } });
    if (url.startsWith("https://api.figma.com/")) {
      assert.deepEqual(JSON.parse(init.body), { message });
      return Response.json({ id: "FC" });
    }
    assert.deepEqual(JSON.parse(init.body), { message_plaintext: message });
    return Response.json({ thread: { id: "CC" } });
  });
  const figma = { file_key: "F1", message };
  assert.deepEqual(await call("figma.comment.create", figma), { id: "FC" });
  assert.deepEqual(await call("canva.comment.create", { design_id: "D1", message_plaintext: message }), { id: "CC" });
  denied = true;
  await assert.rejects(call("figma.comment.create", figma), { code: "service.scope_required" });
  const file = "https://api.figma.com/v1/files/F1/comments";
  assert.deepEqual(sent, [file, "https://api.canva.com/rest/v1/designs/D1/comments", file]);
});

for (const [service, origin] of [["feishu", "https://open.feishu.cn"], ["lark", "https://open.larksuite.com"]]) {
  test(service + " worker reads through the tenant exchange and sends messages, replies and documents only to its own origin", async t => {
    const { call, token } = await setup(t);
    token(service, "application:fixture-secret");
    const group = { chat_id: "oc_1", name: "Testing" };
    const text = { msg_type: "text", content: JSON.stringify({ text: "Testing  123" }) };
    const message = { message_id: "om_1", msg_type: "text", body: { content: text.content }, create_time: "1700000000" };
    const document = { folder_token: "folder", title: "New document" };
    let denied = false;
    const sent = oauthNetwork(t, (url, init) => {
      assert.equal(new URL(url).origin, origin);
      if (url.endsWith("/internal")) {
        assert.deepEqual(JSON.parse(init.body), { app_id: "application", app_secret: "fixture-secret" });
        return Response.json({ code: 0, tenant_access_token: "tenant-token" });
      }
      assert.equal(init.headers.authorization, "Bearer tenant-token");
      const ok = (data: unknown) => Response.json({ code: 0, data });
      switch (url.slice(origin.length)) {
        case "/open-apis/im/v1/chats": return ok({ items: [{ ...group, owner_id: "private" }], has_more: true, page_token: "page+2" });
        case "/open-apis/im/v1/chats?page_token=page%2B2": return ok({ items: [], has_more: false });
        case "/open-apis/im/v1/messages?container_id_type=chat&container_id=oc_1&sort_type=ByCreateTimeDesc&page_size=50":
          return ok({ items: [{ ...message, extra: "private", body: { ...message.body, extra: "private" } }], has_more: false });
        case "/open-apis/docx/v1/documents/doc/raw_content": return ok({ content: "A  B" });
        case "/open-apis/im/v1/messages?receive_id_type=chat_id":
          assert.deepEqual(JSON.parse(init.body), { receive_id: group.chat_id, ...text });
          return ok({ message_id: "om_2" });
        case "/open-apis/im/v1/messages/om_1/reply":
          assert.deepEqual(JSON.parse(init.body), text);
          return denied ? Response.json({ code: 99991672 }) : ok({ message_id: "om_3" });
        case "/open-apis/docx/v1/documents":
          assert.deepEqual(JSON.parse(init.body), document);
          return ok({ document: { document_id: "doc" } });
        default: throw new Error(url);
      }
    });
    const first = await call(service + ".chat.list", {}) as { items: unknown[]; next_cursor: string };
    assert.deepEqual(first.items, [group]);
    assert.ok(first.next_cursor);
    assert.deepEqual(await call(service + ".chat.list", { cursor: first.next_cursor }), { items: [], next_cursor: null });
    assert.deepEqual(await call(service + ".chat.messages", { chat_id: group.chat_id }), { items: [message], next_cursor: null });
    assert.deepEqual(await call(service + ".document.read", { document_id: "doc" }), { content: "A  B" });
    assert.deepEqual(await call(service + ".message.send", { receive_id: group.chat_id, ...text }), { message_id: "om_2" });
    const reply = { message_id: message.message_id, ...text };
    assert.deepEqual(await call(service + ".message.reply", reply), { message_id: "om_3" });
    assert.deepEqual(await call(service + ".document.create", document), { document_id: "doc" });
    denied = true;
    await assert.rejects(call(service + ".message.reply", reply), { code: "service.scope_required" });
    assert.ok(sent[0].endsWith("/internal"));
  });
}

test("WeCom worker uses the application exchange, preserves partial delivery and refuses missing permissions", async t => {
  const { call, token } = await setup(t);
  token("wechat", "corporation:fixture-secret");
  const input = { touser: "u1|u2", agentid: 123, msgtype: "text", text: { content: "Review  draft" } };
  let denied = false;
  oauthNetwork(t, (url, init) => {
    const { origin, pathname, searchParams } = new URL(url);
    assert.equal(origin, "https://qyapi.weixin.qq.com");
    if (pathname === "/cgi-bin/gettoken") return Response.json({ errcode: 0, access_token: "temporary-token" });
    assert.equal(searchParams.get("access_token"), "temporary-token");
    assert.equal(init.headers.authorization, undefined);
    if (pathname === "/cgi-bin/user/get") {
      assert.equal(searchParams.get("userid"), "u1");
      return Response.json({ errcode: 0, userid: "u1", name: "Ada" });
    }
    assert.equal(pathname, "/cgi-bin/message/send");
    assert.deepEqual(JSON.parse(init.body), input);
    return Response.json(denied ? { errcode: 48002 } : { errcode: 0, msgid: "m1", invaliduser: "u2" });
  });
  assert.deepEqual(await call("wechat.member.read", { userid: "u1" }), { userid: "u1", name: "Ada" });
  assert.deepEqual(await call("wechat.message.send", input), { msgid: "m1", invaliduser: "u2" });
  denied = true;
  await assert.rejects(call("wechat.message.send", input), { code: "service.scope_required" });
});

test("an application token the service ended early is dropped: a read is asked again with a new one, a send is not repeated", async t => {
  const { call, token } = await setup(t);
  token("wechat", "corporation:fixture-secret");
  let exchanges = 0, alive = "token-1";
  const delivered: string[] = [];
  oauthNetwork(t, (url, init) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/cgi-bin/gettoken") return Response.json({ errcode: 0, access_token: alive = `token-${++exchanges}`, expires_in: 7200 });
    if (init.method === "POST") delivered.push(searchParams.get("access_token")!);
    if (searchParams.get("access_token") !== alive) return Response.json({ errcode: 40014, errmsg: "invalid access_token" });
    return Response.json(init.method === "POST" ? { errcode: 0, msgid: "m1" } : { errcode: 0, userid: "u1", name: "Ada" });
  });
  const read = () => call("wechat.member.read", { userid: "u1" });
  const send = () => call("wechat.message.send", { touser: "u1", agentid: 1, msgtype: "text", text: { content: "Hello" } });
  await read(); await read();
  assert.equal(exchanges, 1, "one token serves until it ends");

  alive = "ended by the service";
  assert.deepEqual(await read(), { userid: "u1", name: "Ada" });
  assert.equal(exchanges, 2);

  alive = "ended again";
  await assert.rejects(send(), { code: "service.reauth_required" });
  assert.deepEqual(delivered, ["token-2"], "the send went out once");
  assert.deepEqual(await send(), { msgid: "m1" });
  assert.deepEqual([exchanges, delivered], [3, ["token-2", "token-3"]], "and the next one takes a new token");
});

test("a permission only assumed to be granted is offered again when the service says it is missing", async t => {
  const { call, oauth } = await setup(t);
  const identity = { id: "7", login: "ada@example.test" };
  const account = await oauth("box", identity, undefined, true);
  await oauth("box", identity, { connectionId: account, additionalScopes: ["root_readwrite"] }, true);
  const sent = oauthNetwork(t, () => new Response("{}", { status: 403, headers: { "www-authenticate": 'Bearer realm="Service", error="insufficient_scope"' } }));
  await assert.rejects(call("box.file.rename", { fileId: "123", name: "new.txt" }), (error: any) => {
    assert.equal(error.code, "service.scope_required");
    assert.deepEqual([error.details.account, error.details.scopes, error.details.repair], [account, ["root_readwrite"], "reconnect"]);
    return true;
  });
  assert.equal(sent.length, 1);
});

test("Notion binds each data source to one encoded path segment and keeps the query when paging", async t => {
  const { call, token } = await setup(t);
  token("notion");
  const id = "notion.data-source.query";
  const input = { data_source_id: "project #1", filter: { property: "Done", checkbox: { equals: true } } };
  const row = { id: "item", url: "https://notion.so/item", properties: { Done: { checkbox: true } } };
  const sent = oauthNetwork(t, (url, init) => {
    assert.equal(url, "https://api.notion.com/v1/data_sources/project%20%231/query");
    assert.equal(init.method, "POST");
    const body = JSON.parse(init.body);
    assert.deepEqual(body.filter, input.filter);
    if (!body.start_cursor) return Response.json({ results: [row], has_more: true, next_cursor: "second" });
    assert.equal(body.start_cursor, "second");
    return Response.json({ results: [], has_more: false, next_cursor: null, request_status: { type: "incomplete" } });
  });
  for (const data_source_id of ["parent/other", ".", ".."]) {
    await assert.rejects(call(id, { ...input, data_source_id }), { code: "actions.input_invalid" });
  }
  await assert.rejects(call("notion.content.search", { query: "mutation Change { publish }" }), { code: "service.forbidden" });
  assert.deepEqual(sent, []);
  const first = await call(id, input) as { items: unknown[]; next_cursor: string };
  assert.deepEqual(first.items, [row]);
  assert.deepEqual(await call(id, { ...input, cursor: first.next_cursor }), { items: [], next_cursor: null, more: true });
});

test("P1-74: figma 401, feishu/lark auth codes, and wechat auth/HTTP refusals map to definite failures", async t => {
  const { call, token } = await setup(t);
  token("figma");
  token("feishu", "application:fixture-secret");
  token("lark", "application:fixture-secret");
  token("wechat", "corporation:fixture-secret");
  let mode: string = "figma-401";
  oauthNetwork(t, url => {
    if (url.endsWith("/internal")) return Response.json({ code: 0, tenant_access_token: "tenant-token" });
    if (new URL(url).pathname === "/cgi-bin/gettoken") return Response.json({ errcode: 0, access_token: "wecom-token" });
    switch (mode) {
      case "figma-401": return new Response(null, { status: 401 });
      case "code-99991661": return Response.json({ code: 99991661 });
      case "code-99991663": return Response.json({ code: 99991663 });
      case "code-99991679": return Response.json({ code: 99991679 });
      case "code-0-missing": return Response.json({ code: 0 });
      case "err-40001": return Response.json({ errcode: 40001 });
      case "err-41001": return Response.json({ errcode: 41001 });
      case "http-401": return new Response(null, { status: 401 });
      case "http-403": return new Response(null, { status: 403 });
      case "http-429": return new Response(null, { status: 429 });
      case "err-0-missing": return Response.json({ errcode: 0 });
      default: throw new Error("unexpected mode: " + mode);
    }
  });
  mode = "figma-401";
  await assert.rejects(call("figma.comment.create", { file_key: "F1", message: "hi" }), { code: "service.reauth_required" });
  const text = { msg_type: "text", content: JSON.stringify({ text: "hi" }) };
  for (const service of ["feishu", "lark"] as const) {
    for (const [id, input] of [
      [service + ".message.send", { receive_id: "oc_1", ...text }],
      [service + ".message.reply", { message_id: "om_1", ...text }],
      [service + ".document.create", { title: "Doc" }],
    ] as const) {
      for (const [nextMode, code] of [
        ["code-99991661", "service.reauth_required"],
        ["code-99991663", "service.reauth_required"],
        ["code-99991679", "service.forbidden"],
        ["code-0-missing", "actions.outcome_unknown"],
      ] as const) {
        mode = nextMode;
        await assert.rejects(call(id, input), { code });
      }
    }
  }
  const wechatInput = { touser: "u1", agentid: 1, msgtype: "text", text: { content: "hi" } };
  for (const [nextMode, code] of [
    ["err-40001", "service.reauth_required"],
    ["err-41001", "service.reauth_required"],
    ["http-401", "service.reauth_required"],
    ["http-403", "service.forbidden"],
    ["http-429", "service.rate_limited"],
    ["err-0-missing", "actions.outcome_unknown"],
  ] as const) {
    mode = nextMode;
    await assert.rejects(call("wechat.message.send", wechatInput), { code });
  }
});

test("P1-75: notion.page.update normalizes UUID case and hyphens without masking a mismatched page ID", async t => {
  const { call, token } = await setup(t);
  token("notion");
  const canonical = "12345678-90ab-cdef-1234-567890abcdef";
  const compact = "1234567890abcdef1234567890abcdef";
  const uppercase = canonical.toUpperCase();
  const properties = { title: { title: [{ type: "text", text: { content: "Hi" } }] } };
  let replyId = canonical;
  oauthNetwork(t, () => Response.json({ id: replyId }));
  assert.deepEqual(await call("notion.page.update", { page_id: compact, properties }), { id: canonical });
  assert.deepEqual(await call("notion.page.update", { page_id: uppercase, properties }), { id: canonical });
  replyId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  await assert.rejects(call("notion.page.update", { page_id: compact, properties }), { code: "actions.outcome_unknown" });
});

test("P1-76: collaboration path-segment parameters reject traversal values before any outbound request", async t => {
  const { call, token, oauth } = await setup(t);
  token("feishu", "application:fixture-secret");
  token("lark", "application:fixture-secret");
  token("notion");
  token("discord");
  await oauth("canva", { team_user: { user_id: "user", team_id: "team" } });
  await oauth("confluence", { accountId: "editor", displayName: "Editor" });
  await oauth("figma", { id: "U1", handle: "Ada" });
  await oauth("teams", { id: "U1", userPrincipalName: "editor@example.org" });
  const sent = oauthNetwork(t, url => { throw new Error("unexpected outbound request: " + url); });
  const text = { msg_type: "text", content: JSON.stringify({ text: "hi" }) };
  const properties = { title: { title: [{ type: "text", text: { content: "Hi" } }] } };
  const children = [{ object: "block", type: "paragraph", paragraph: { rich_text: [{ type: "text", text: { content: "Hi" } }] } }];
  const body = { content: "hi" };
  const checks: [string, string, Record<string, unknown>][] = [
    ["feishu.document.read", "document_id", {}],
    ["lark.document.read", "document_id", {}],
    ["feishu.message.reply", "message_id", text],
    ["lark.message.reply", "message_id", text],
    ["notion.page.read", "page_id", {}],
    ["notion.page.append", "page_id", { children }],
    ["notion.page.update", "page_id", { properties }],
    ["canva.design.read", "design_id", {}],
    ["canva.comment.create", "design_id", { message_plaintext: "hi" }],
    ["confluence.page.read", "page_id", {}],
    ["confluence.page.update", "page_id", { id: "1", status: "current", title: "T", version: { number: 1 }, body: { representation: "storage", value: "<p>x</p>" } }],
    ["discord.channel.list", "guild_id", {}],
    ["discord.channel.messages", "channel_id", {}],
    ["discord.message.send", "channel_id", { content: "hi" }],
    ["figma.file.read", "file_key", {}],
    ["figma.comment.list", "file_key", {}],
    ["figma.comment.create", "file_key", { message: "hi" }],
    ["teams.channel.list", "team_id", {}],
    ["teams.channel.messages", "team_id", { channel_id: "c1" }],
    ["teams.channel.messages", "channel_id", { team_id: "t1" }],
    ["teams.chat.messages", "chat_id", {}],
    ["teams.chat.send", "chat_id", { body }],
    ["teams.channel.send", "team_id", { channel_id: "c1", body }],
    ["teams.channel.send", "channel_id", { team_id: "t1", body }],
    ["teams.channel.reply", "team_id", { channel_id: "c1", message_id: "m1", body }],
    ["teams.channel.reply", "channel_id", { team_id: "t1", message_id: "m1", body }],
    ["teams.channel.reply", "message_id", { team_id: "t1", channel_id: "c1", body }],
  ];
  for (const [id, field, rest] of checks) {
    for (const bad of ["..", ".", "a/b"]) {
      await assert.rejects(call(id, { ...rest, [field]: bad }), { code: "actions.input_invalid" });
    }
  }
  assert.deepEqual(sent, []);
});

test("P1-80 Feishu, Lark and WeCom reads distinguish access, token and rate errors", async t => {
  const { call, token } = await setup(t);
  for (const [service, origin] of [["feishu", "https://open.feishu.cn"], ["lark", "https://open.larksuite.com"]] as const) {
    token(service, "application:fixture-secret");
    for (const [providerCode, code] of [[99991661, "service.reauth_required"], [99991663, "service.reauth_required"],
      [99991679, "service.forbidden"], [99991672, "service.scope_required"]] as const) {
      oauthNetwork(t, url => {
        assert.equal(new URL(url).origin, origin);
        if (url.endsWith("/internal")) return Response.json({ code: 0, tenant_access_token: "expired-token" });
        return Response.json({ code: providerCode });
      });
      await assert.rejects(call(`${service}.chat.list`, {}), { code }, `${service} ${providerCode}`);
      await assert.rejects(call(`${service}.document.read`, { document_id: "doc" }), { code }, `${service} doc ${providerCode}`);
    }
  }
  token("wechat", "corporation:fixture-secret");
  for (const errcode of [40001, 40014, 41001, 42001, 45009]) {
    oauthNetwork(t, url => {
      const { pathname } = new URL(url);
      if (pathname === "/cgi-bin/gettoken") return Response.json({ errcode: 0, access_token: "expired-token" });
      return Response.json({ errcode });
    });
    const code = errcode === 45009 ? "service.rate_limited" : "service.reauth_required";
    await assert.rejects(call("wechat.member.read", { userid: "u1" }), { code }, `wechat ${errcode}`);
  }
  oauthNetwork(t, url => new URL(url).pathname === "/cgi-bin/gettoken"
    ? Response.json({ errcode: 0, access_token: "valid-token" })
    : Response.json({ errcode: 0, userid: "u2", name: "Another member" }));
  await assert.rejects(call("wechat.member.read", { userid: "u1" }), { code: "service.upstream" });
});
