import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { pluginLocaleReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { CATALOG_CONNECTORS } from "@molis-ai/molis-work-integration-catalog";
import { catalogHome, catalogSource, later } from "./fixtures/catalog-source.js";
import { connectorDefinition, connectorText } from "./fixtures/connector-text.js";

test("every catalog connector has a valid Integration Manifest and identity URL", () => {
  // 39 services plus the three web search services of batch 61 (Brave Search, DeepSeek Search, Tavily; ASC-54).
  assert.equal(CATALOG_CONNECTORS.length, 42);
  const ids = new Set<string>();
  for (const spec of CATALOG_CONNECTORS) {
    assert.equal(ids.has(spec.id), false, spec.id);
    ids.add(spec.id);
    const definition = connectorDefinition(spec.id);
    parsePluginManifest(definition.manifest);
    const text = connectorText(definition);
    if (spec.id === "loom") assert.equal(spec.source_available, false);
    else assert.ok(text(spec.token_label).trim().length > 0, spec.id);
    if (["feishu", "lark", "wechat", "bitbucket"].includes(spec.id)) assert.equal(spec.source_available, false, spec.id);
    assert.ok(text(spec.inbound).trim().length > 0, spec.id);
    assert.ok(spec.setup_links.length > 0, spec.id);
    const urls = new Set<string>();
    for (const link of spec.setup_links) {
      const label = text(link.label);
      assert.match(link.url, /^https:\/\//, `${spec.id}:${label}`);
      assert.ok(label.trim().length > 0, spec.id);
      assert.equal(urls.has(link.url), false, `${spec.id} duplicate ${link.url}`);
      urls.add(link.url);
    }
  }
});

test("a Manifest that names a markup rule or an ended token wrongly is refused", () => {
  const changed = (id: string, change: (manifest: any) => void) => {
    const manifest = structuredClone(connectorDefinition(id).manifest);
    change(manifest);
    return () => parsePluginManifest(manifest);
  };
  const escape = (value: unknown) => changed("linkedin", manifest => { manifest.actions[0].action.account.send.escape = value; });
  const rule = { field: "commentary", prefix: "\\", characters: "\\(" };
  assert.ok(escape(rule)());
  for (const wrong of [{ ...rule, field: "missing" }, { ...rule, field: "distribution" }, { ...rule, prefix: "" }, { ...rule, characters: "a" }, { ...rule, characters: "((" },
    { ...rule, before_word: "(" }, { ...rule, pattern: "." }]) assert.throws(escape(wrong), { code: "plugin.declaration_invalid" }, JSON.stringify(wrong));
  const reads = (value: unknown, id = "dropbox") => changed(id, manifest => { manifest.integrations.find((entry: any) => entry.kind === "source").read_posts = value; });
  const url = "https://api.dropboxapi.com/2/files/list_folder/continue", body = { type: "object", properties: { cursor: { type: "string" } }, required: ["cursor"], additionalProperties: false };
  assert.ok(reads([{ url, body }])());
  for (const wrong of [[], [{ url }], [{ url: url + "?a=1", body }], [{ url: "https://api.linear.app/graphql", body }], [{ url: "/2/files/list_folder/continue", body }],
    [{ url, body: { ...body, additionalProperties: undefined } }], [{ url, body: { type: "string" } }],
    // The document a service runs is written out, never left open.
    [{ url, body: { ...body, properties: { query: { type: "string" } }, required: ["query"] } }]]) {
    assert.throws(reads(JSON.parse(JSON.stringify(wrong))), { code: "plugin.declaration_invalid" }, JSON.stringify(wrong));
  }
  // Where the plugin's own actions send, only a closed GraphQL read envelope (`{ query, variables? }`) is a read.
  const contacts = "https://api.hubapi.com/crm/objects/2026-09/contacts", document = (query: string) => ({ ...body, properties: { query: { type: "string", const: query } }, required: ["query"] });
  assert.throws(reads([{ url: contacts, body }], "hubspot"), { code: "plugin.declaration_invalid" });
  // Trailing slash, percent-encoded segment, and invalid percent-escape collide with or fail path normalization.
  for (const disguised of [contacts + "/", "https://api.hubapi.com/crm/objects/2026-09/%63ontacts", "https://api.hubapi.com/crm/objects/2026-09/%ZZ"]) {
    assert.throws(reads([{ url: disguised, body }], "hubspot"), { code: "plugin.declaration_invalid" }, disguised);
  }
  // GraphQL read-post smuggling: optional `query`, mixing REST write fields, or `extensions`/`operationName`/`_method` are all refused.
  const readQuery = { type: "string", const: "{ viewer { id } }" };
  for (const smuggled of [
    { type: "object", properties: { query: readQuery }, required: [], additionalProperties: false },
    { type: "object", properties: { query: readQuery, channel: { type: "string" }, text: { type: "string" } }, required: ["query", "channel", "text"], additionalProperties: false },
    { type: "object", properties: { query: readQuery, extensions: { type: "object", properties: { persistedQuery: { type: "integer" } }, additionalProperties: false } }, required: ["query"], additionalProperties: false },
    { type: "object", properties: { query: readQuery, operationName: { type: "string" } }, required: ["query"], additionalProperties: false },
    { type: "object", properties: { query: readQuery, _method: { type: "string", const: "DELETE" } }, required: ["query"], additionalProperties: false },
  ]) {
    assert.throws(reads([{ url: contacts, body: smuggled }], "hubspot"), { code: "plugin.declaration_invalid" }, JSON.stringify(smuggled));
    assert.throws(reads([{ url: "https://api.linear.app/graphql", body: smuggled }], "linear"), { code: "plugin.declaration_invalid" }, JSON.stringify(smuggled));
  }
  assert.throws(reads([{ url: "https://api.linear.app/graphql", body: document("mutation { issueDelete }") }], "linear"), { code: "plugin.declaration_invalid" });
  assert.ok(reads([{ url: "https://api.linear.app/graphql", body: document("{ viewer { id } }") }], "linear")());
  // A source without POST has no such reads.
  assert.throws(reads([{ url: "https://gitlab.com/api/v4/events", body }], "gitlab"), { code: "plugin.declaration_invalid" });
  const expired = (value: unknown) => changed("wechat", manifest => { manifest.connection_services[0].card.credential.exchange.expired = value; });
  assert.ok(expired({ field: "errcode", codes: [42001] })());
  for (const wrong of [{ field: "errcode" }, { field: "errcode", codes: [] }, { field: "errcode", codes: ["42001"] }, { field: "/errcode", codes: [1] }, { field: "errcode", codes: [1], retry: true }])
    assert.throws(expired(wrong), { code: "plugin.declaration_invalid" }, JSON.stringify(wrong));
});

test("account consent resolves in each service's installation language", () => {
  for (const id of ["slack", "bitbucket", "adobe", "tavily", "github", "gmail"]) {
    const { manifest, readLocale } = connectorDefinition(id);
    const words = pluginLocaleReader(manifest, readLocale)!;
    const reason = manifest.permissions.find(row => row.permission === "connections:use")?.reason_text;
    assert.ok(reason && "key" in reason, id);
    for (const locale of ["zh", "en", "ja"] as const) {
      const msg = words.pack(locale)?.messages[reason.key];
      assert.ok(typeof msg === "string" ? msg.trim() : msg, id);
    }
  }
});

test("a catalog sync keeps the service status and gives the reconnect step in the requested language", async t => {
  const provider = await catalogSource(t, "gitlab", () => new Response(null, { status: 401 }));
  for (const locale of ["zh", "en", "ja"] as const) {
    const result = await runWithLocale(locale, () => provider.sync());
    assert.ok(!result.ok);
    assert.deepEqual([result.failure, result.httpStatus], ["needs_auth", 401]);
    const words = JSON.parse(readFileSync(new URL(`../plugins/official-integrations/catalog/locales/${locale}.json`, import.meta.url), "utf8"));
    assert.ok(result.action);
    assert.equal(result.action, words.messages["catalog.error.reconnect"]);
    assert.notEqual(result.message, result.action);
  }
});

test("Notion search poll uses the official versioned API", async t => {
  const provider = await catalogSource(t, "notion", (url, init) => {
    assert.equal(init.headers.authorization, "Bearer ntn_liveTokenABCD");
    assert.equal(init.headers["notion-version"], "2022-06-28");
    if (url.endsWith("/users/me")) return Response.json({ object: "user", id: "u1", name: "Ada", bot: { owner: { user: { name: "Ada" } } } });
    assert.equal(init.method, "POST");
    return Response.json({ results: [{ id: "page-1", url: "https://notion.so/page-1", last_edited_time: "2026-09-21T00:00:00.000Z",
      properties: { title: { type: "title", title: [{ plain_text: "产品 " }, { plain_text: "规格" }] } } }] });
  }, "ntn_liveTokenABCD");
  const synced = await provider.sync();
  assert.ok(synced.ok, JSON.stringify(synced));
  assert.equal(synced.items[0]?.title, "产品 规格");
  assert.deepEqual(provider.sent, ["https://api.notion.com/v1/users/me", "https://api.notion.com/v1/search"]);
});

test("Jira uses site|email|token basic auth against the Cloud REST API", async t => {
  const home = await catalogHome(t);
  home.answer((url, init) => {
    assert.equal(url, "https://acme.atlassian.net/rest/api/3/myself");
    assert.equal(init.headers.authorization, "Basic " + Buffer.from("ada@example.com:ATATT3x00000ABCD").toString("base64"));
    return Response.json({ displayName: "Ada", emailAddress: "ada@example.com" });
  });
  const result = await home.account("jira", "acme.atlassian.net|ada@example.com|ATATT3x00000ABCD");
  assert.equal(result?.account?.login, "Ada");
});

test("Adobe receives the client key beside the bearer and the secret keeps its separator", async t => {
  const home = await catalogHome(t);
  home.answer((url, init) => {
    assert.equal(url, "https://ims-na1.adobelogin.com/ims/userinfo/v2?client_id=client-fixture");
    assert.equal(init.headers["x-api-key"], "client-fixture");
    assert.equal(init.headers.authorization, "Bearer opaque|part");
    return Response.json({ name: "Ada" });
  });
  assert.equal((await home.account("adobe", "client-fixture|opaque|part"))?.account?.login, "Ada");
});

test("Cloudflare identity uses the official API token verifier not /user", async t => {
  const home = await catalogHome(t);
  home.answer((url, init) => {
    assert.equal(url, "https://api.cloudflare.com/client/v4/user/tokens/verify");
    assert.equal(init.headers.authorization, "Bearer cf_token_ABCDEFGH");
    return Response.json({ success: true, result: { id: "tok1", status: "active" } });
  });
  assert.equal((await home.account("cloudflare", "cf_token_ABCDEFGH"))?.account?.login, "tok1");
});

test("Jira issue poll uses search/jql after the legacy search sunset", async t => {
  const provider = await catalogSource(t, "jira", url => {
    if (url.endsWith("/myself")) return Response.json({ displayName: "Ada" });
    assert.match(url, /\/rest\/api\/3\/search\/jql\?/);
    return Response.json({ issues: [{ id: "10001", key: "ENG-1", fields: { summary: "登录失败", updated: "2026-09-21T00:00:00.000Z" } }] });
  }, "acme.atlassian.net|ada@example.com|fixture");
  const synced = await provider.sync();
  assert.ok(synced.ok, JSON.stringify(synced));
  assert.equal(synced.items[0]?.title, "ENG-1 登录失败");
  assert.equal(synced.items[0]?.url, "https://acme.atlassian.net/browse/ENG-1");
});

test("Asana task poll supplies workspace because assignee=me alone is rejected", async t => {
  const provider = await catalogSource(t, "asana", url => {
    if (url.endsWith("/users/me")) return Response.json({ data: { name: "Ada", workspaces: [{ gid: "ws1", name: "Team" }] } });
    assert.match(url, /assignee=me/);
    assert.match(url, /workspace=ws1/);
    return Response.json({ data: [{ gid: "t1", name: "写规格", permalink_url: "https://app.asana.com/0/t1" }] });
  }, "2/123456789:asanaPATToken");
  const synced = await provider.sync();
  assert.ok(synced.ok, JSON.stringify(synced));
  assert.equal(synced.items[0]?.title, "写规格");
});

test("monday.com personal tokens go in Authorization without Bearer", async t => {
  const home = await catalogHome(t);
  home.answer((url, init) => {
    assert.equal(url, "https://api.monday.com/v2");
    assert.equal(init.headers.authorization, "mondayPersonalTokenABCD");
    assert.equal(init.headers["api-version"], "2024-10");
    return Response.json({ data: { me: { name: "Ada", email: "ada@example.com" } } });
  });
  assert.equal((await home.account("monday", "mondayPersonalTokenABCD"))?.account?.login, "Ada");
});

test("Dropbox identity POSTs JSON null as the official empty body", async t => {
  const home = await catalogHome(t);
  home.answer((url, init) => {
    assert.equal(url, "https://api.dropboxapi.com/2/users/get_current_account");
    assert.equal(init.body, "null");
    return Response.json({ email: "ada@example.com", name: { display_name: "Ada" } });
  });
  assert.equal((await home.account("dropbox", "sl.dropboxTokenABCD"))?.account?.login, "ada@example.com");
});

test("Google Drive file list encodes the orderBy space", async t => {
  const provider = await catalogSource(t, "google-drive", url => {
    if (url.includes("/drive/v3/about")) return Response.json({ user: { emailAddress: "ada@example.com" } });
    assert.match(url, /orderBy=modifiedTime%20desc/);
    return Response.json({ files: [{ id: "f1", name: "规格.docx", modifiedTime: "2026-09-21T00:00:00.000Z" }] });
  });
  const synced = await provider.sync();
  assert.ok(synced.ok, JSON.stringify(synced));
  assert.equal(synced.items[0]?.title, "规格.docx");
});

test("the application identity is read without returning the temporary token", async t => {
  const home = await catalogHome(t);
  home.answer((url, init) => {
    assert.equal(new URL(url).pathname, "/open-apis/auth/v3/tenant_access_token/internal");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), { app_id: "cli_demo", app_secret: "private:part" });
    return Response.json({ code: 0, tenant_access_token: "private-token" });
  });
  const checked = await home.account("feishu", "cli_demo:private:part");
  assert.equal(checked?.account?.login, "cli_demo");
  assert.doesNotMatch(JSON.stringify(checked), /private/);
  assert.deepEqual(home.sent, ["https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal"]);
});

test("enterprise WeChat exchanges corpid:secret for identity whoami and reports no REST feed", async t => {
  const home = await catalogHome(t);
  home.answer(url => {
    if (url.includes("/cgi-bin/gettoken")) {
      assert.equal(new URL(url).searchParams.get("corpsecret"), "corpsecret");
      return Response.json({ errcode: 0, access_token: "wecom-access" });
    }
    assert.equal(url, "https://qyapi.weixin.qq.com/cgi-bin/get_api_domain_ip?access_token=wecom-access");
    return Response.json({ errcode: 0, ip_list: ["1.1.1.1"] });
  });
  const checked = await home.account("wechat", "wwcorpid:corpsecret");
  assert.equal(checked?.account?.login, "wwcorpid");
  assert.equal(home.sent.filter(url => url.includes("/cgi-bin/gettoken")).length, 1);
  assert.equal(home.registry.accountSource("wechat"), undefined);
  assert.doesNotMatch(JSON.stringify(checked), /corpsecret|wecom-access/u);
});

test("X keeps the person's own post whole as the body, long posts included (决定 91); the title is only a label beside it", async t => {
  const short = "  今天把规格写完了 🎉\n\n下一步：**评审**  ";
  const long = `${"长文第一段，".repeat(60)}\n\n- 列表项保持原样\n   多个空格也保持   ${"🧪".repeat(40)}`;
  const provider = await catalogSource(t, "x", url => url.endsWith("/2/users/me") ? Response.json({ data: { id: "x-1", username: "ada" } })
    : Response.json({ data: [
      { id: "1", text: short, created_at: "2026-12-01T00:00:00.000Z" },
      { id: "2", text: long.slice(0, 280), note_tweet: { text: long }, created_at: "2026-12-02T00:00:00.000Z" },
    ] }));
  const synced = await provider.sync();
  assert.ok(synced.ok, JSON.stringify(synced));
  assert.match(provider.sent.at(-1)!, /tweet\.fields=[^&]*note_tweet/);
  assert.equal(synced.items[0]?.body, short.trim());
  assert.equal(synced.items[1]?.body, long);
  for (const entry of synced.items) {
    assert.ok(entry.title && entry.body?.startsWith(entry.title), "the label is a start of the post, never its replacement");
    assert.doesNotMatch(entry.title, /[\uD800-\uDBFF]$/u, "the label keeps whole characters");
  }
});

test("SharePoint maps provider dates separately and leaves unavailable dates unknown", async t => {
  const created = "2018-01-01T00:00:00.000Z", updated = "2018-02-01T00:00:00.000Z";
  const provider = await catalogSource(t, "sharepoint", url => {
    const { pathname } = new URL(url);
    if (pathname === "/v1.0/me") return Response.json({ displayName: "Reader" });
    assert.equal(pathname, "/v1.0/me/followedSites");
    return Response.json({ value: [
      { id: "old", displayName: "Archive", createdDateTime: created, lastModifiedDateTime: updated },
      { id: "unknown", displayName: "Unknown" },
    ] });
  });
  const result = await provider.sync();
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.items.map(item => [item.sourceCreatedAt, item.sourceUpdatedAt]), [[created, updated], ["", ""]]);
});

const DAY = 86_400_000;

test("a Google Calendar source brings new and changed events past the first page and leaves years of history alone", async t => {
  const now = Date.now();
  const event = (id: string, startsIn: number, updatedAgo: number) => ({ id, start: now + startsIn, updated: now - updatedAgo });
  const changed = event("new-meeting", 2 * DAY, 1_000);
  const events = [
    ...Array.from({ length: 40 }, (_, i) => event(`years-ago-${i}`, -(900 + i) * DAY, 900 * DAY)),
    ...Array.from({ length: 300 }, (_, i) => event(`standup-${i}`, DAY + i * 60_000, 30 * DAY)),
    changed,
  ];
  let stuck = false;
  // events.list as its reference describes it: `timeMin` bounds an event's end and `timeMax` its start, both orders ascend,
  // a page holds 250 unless `maxResults` says otherwise, and the rest follows by `pageToken`.
  const provider = await catalogSource(t, "google-calendar", address => {
    const url = new URL(address), query = url.searchParams;
    if (!url.pathname.endsWith("/events")) return Response.json({ id: "owner@example.test" });
    const order = query.get("orderBy"), min = query.get("timeMin"), max = query.get("timeMax");
    if (order === "startTime" && query.get("singleEvents") !== "true") return new Response(null, { status: 400 });
    const rows = events.filter(row => (!min || row.start + 3_600_000 > Date.parse(min)) && (!max || row.start < Date.parse(max)));
    if (order === "updated") rows.sort((a, b) => a.updated - b.updated);
    if (order === "startTime") rows.sort((a, b) => a.start - b.start);
    const from = Number(query.get("pageToken") ?? 0), size = Number(query.get("maxResults") ?? 250);
    return Response.json({
      items: rows.slice(from, from + size).map(row => ({ id: row.id, summary: row.id, updated: new Date(row.updated).toISOString(),
        start: { dateTime: new Date(row.start).toISOString() } })),
      ...(stuck ? { nextPageToken: "again" } : from + size < rows.length ? { nextPageToken: String(from + size) } : {}),
    });
  });
  const first = await provider.sync();
  assert.ok(first.ok, JSON.stringify(first));
  const ids = first.items.map(item => item.externalId);
  assert.ok(ids.includes("gcal-new-meeting"), "the meeting added a second ago arrives");
  assert.equal(ids.length, 301, "everything coming up, past the first page");
  assert.equal(ids.some(id => id.startsWith("gcal-years-ago-")), false, "and nothing from years ago");

  changed.start += DAY;
  changed.updated = now;
  const second = await provider.sync({ cursor: later(first.cursor) });
  assert.ok(second.ok);
  assert.equal(second.items.find(item => item.externalId === "gcal-new-meeting")?.summary, new Date(changed.start).toISOString());

  stuck = true;
  assert.equal((await provider.sync({ cursor: later(second.cursor) })).ok, false, "a page token handed out twice ends the pull");
});

test("an Asana source reads every page of a list that comes in no stated order", async t => {
  // GET /tasks documents no order; a page holds at most `limit` (1–100) and `next_page.offset` continues.
  const tasks = [...Array.from({ length: 150 }, (_, i) => `old-${i}`), "new"];
  const provider = await catalogSource(t, "asana", address => {
    const url = new URL(address);
    if (url.pathname.endsWith("/users/me")) return Response.json({ data: { name: "Ada", workspaces: [{ gid: "w" }] } });
    const from = Number(url.searchParams.get("offset") ?? 0), size = Number(url.searchParams.get("limit"));
    assert.ok(size >= 1 && size <= 100);
    return Response.json({ data: tasks.slice(from, from + size).map(gid => ({ gid, name: gid })), next_page: from + size < tasks.length ? { offset: String(from + size) } : null });
  });
  const result = await provider.sync();
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.items.length, 151);
  assert.ok(result.items.some(item => item.externalId === "asana-new"));
});
