import { openTestHome } from "./fixtures/test-home.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host";
import { checkCandidateKey } from "../apps/local-host/dist/connectors/access.js";
import { connectorControl } from "./fixtures/connector-control.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { pluginLocaleReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import {
  CATALOG_CONNECTORS,
  catalogWhoami,
  createCatalogProvider,
} from "@molis-ai/molis-work-integration-catalog";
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

test("a catalog sync keeps the service status and gives the reconnect step in the requested language", async () => {
  for (const locale of ["zh", "en", "ja"]) {
    const provider = createCatalogProvider({ connectorId: "gitlab", token: "fixture", locale,
      fetchImpl: async () => new Response(null, { status: 401 }) });
    const result = await provider.sync({ cursor: {} }, connectorControl());
    assert.ok(!result.ok);
    assert.deepEqual([result.failure, result.httpStatus], ["needs_auth", 401]);
    const words = JSON.parse(readFileSync(new URL(`../plugins/official-integrations/catalog/locales/${locale}.json`, import.meta.url), "utf8"));
    assert.ok(result.action);
    assert.equal(result.action, words.messages["catalog.error.reconnect"]);
    assert.notEqual(result.message, result.action);
  }
});

for (const connectorId of ["gitlab", "stripe"] as const) {
  test(`${connectorId} collects every event and refuses a repeated continuation`, async () => {
    let loop = false;
    const provider = createCatalogProvider({ connectorId, token: "fixture", fetchImpl: async input => {
      const url = new URL(String(input));
      if (!url.pathname.endsWith("/events")) return Response.json({ username: "me", display_name: "me" });
      const page = url.searchParams.get(connectorId === "gitlab" ? "page" : "starting_after");
      if (page) assert.equal(page, connectorId === "gitlab" ? "2" : "e19");
      const data = Array.from({ length: page && !loop ? 1 : 20 }, (_, i) => ({
        id: page && !loop ? "last" : "e" + i, type: "created", action_name: "created",
      }));
      return connectorId === "gitlab" ? Response.json(data, { headers: { "x-next-page": !page || loop ? "2" : "" } })
        : Response.json({ data, has_more: !page || loop });
    } });
    const result = await provider.sync({ cursor: {} }, connectorControl());
    assert.ok(result.ok);
    assert.equal(result.items.length, 21);
    assert.equal(result.items.at(-1)?.externalId, connectorId + "-last");
    loop = true;
    assert.equal((await provider.sync({ cursor: {} }, connectorControl())).ok, false);
  });

  test(`${connectorId} incremental polls stop at previously seen event IDs while rebuild_cursor walks full history`, async () => {
    let clock = Date.parse("2026-12-13T00:00:00.000Z");
    const fetchedPages: Array<string | null> = [];
    let latestNew: string[] = [];
    const provider = createCatalogProvider({
      connectorId,
      token: "fixture",
      now: () => new Date(clock),
      fetchImpl: async input => {
        const url = new URL(String(input));
        if (!url.pathname.endsWith("/events")) return Response.json({ username: "me", display_name: "me" });
        const page = url.searchParams.get(connectorId === "gitlab" ? "page" : "starting_after");
        fetchedPages.push(page);
        const ids = !page
          ? [...latestNew, ...Array.from({ length: 20 - latestNew.length }, (_, i) => `e${i}`)]
          : ["hist-1", "hist-2"];
        const data = ids.map(id => ({ id, type: "created", action_name: "created" }));
        const hasMore = !page;
        return connectorId === "gitlab"
          ? Response.json(data, { headers: { "x-next-page": hasMore ? "2" : "" } })
          : Response.json({ data, has_more: hasMore });
      },
    });
    const first = await provider.sync({ cursor: {} }, connectorControl());
    assert.ok(first.ok);
    assert.equal(first.items.length, 22);
    assert.deepEqual(fetchedPages, [null, connectorId === "gitlab" ? "2" : "e19"]);

    // 60s later with 2 new events: incremental sync stops on page 1 as soon as it meets seen e0.
    clock += 60_000;
    fetchedPages.length = 0;
    latestNew = ["new-2", "new-1"];
    const second = await provider.sync({ cursor: first.cursor, mode: "normal" }, connectorControl());
    assert.ok(second.ok);
    assert.deepEqual(second.items.map(item => item.externalId), [`${connectorId}-new-2`, `${connectorId}-new-1`]);
    assert.deepEqual(fetchedPages, [null], "must not walk historical page 2 once seen event IDs are reached");

    // 60s later with no new events: still only fetches page 1 and preserves seen_ids.
    clock += 60_000;
    fetchedPages.length = 0;
    const third = await provider.sync({ cursor: second.cursor, mode: "normal" }, connectorControl());
    assert.ok(third.ok);
    assert.deepEqual(third.items, []);
    assert.deepEqual(fetchedPages, [null]);

    // Explicit rebuild_cursor ignores seen_ids and poll window to re-walk history.
    fetchedPages.length = 0;
    const rebuilt = await provider.sync({ cursor: third.cursor, mode: "rebuild_cursor" }, connectorControl());
    assert.ok(rebuilt.ok);
    assert.equal(rebuilt.items.length, 22);
    assert.equal(fetchedPages.length, 2);
  });
}

test("Notion search poll uses the official versioned API", async () => {
  const urls: string[] = [];
  const provider = createCatalogProvider({
    connectorId: "notion",
    token: "ntn_liveTokenABCD",
    fetchImpl: async (input, init) => {
      const url = String(input);
      urls.push(url);
      const headers = init?.headers as Record<string, string>;
      assert.equal(headers.Authorization, "Bearer ntn_liveTokenABCD");
      assert.equal(headers["Notion-Version"], "2022-06-28");
      if (url.endsWith("/users/me")) {
        return new Response(JSON.stringify({ object: "user", id: "u1", name: "Ada", bot: { owner: { user: { name: "Ada" } } } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      assert.equal(init?.method, "POST");
      return new Response(JSON.stringify({
        results: [{
          id: "page-1",
          url: "https://notion.so/page-1",
          last_edited_time: "2026-09-21T00:00:00.000Z",
          properties: { title: { type: "title", title: [{ plain_text: "产品 " }, { plain_text: "规格" }] } },
        }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  const synced = await provider.sync({ cursor: {} }, connectorControl());
  assert.equal(synced.ok, true);
  if (!synced.ok) throw new Error("expected live sync");
  assert.equal(synced.items[0]?.title, "产品 规格");
  assert.deepEqual(urls, [
    "https://api.notion.com/v1/users/me",
    "https://api.notion.com/v1/search",
  ]);
});

test("Jira uses site|email|token basic auth against the Cloud REST API", async t => {
  const home = await openTestHome(t);
  await homeIntegrationRegistry(home.home);
  oauthNetwork(t, (url, init) => {
    assert.equal(url, "https://acme.atlassian.net/rest/api/3/myself");
    assert.equal(init.headers.authorization, "Basic " + Buffer.from("ada@example.com:ATATT3x00000ABCD").toString("base64"));
    return Response.json({ displayName: "Ada", emailAddress: "ada@example.com" });
  });
  const result = await checkCandidateKey(home.home, { serviceId: "jira", token: "acme.atlassian.net|ada@example.com|ATATT3x00000ABCD" });
  assert.equal(result?.account?.login, "Ada");
});

test("Adobe receives the client key beside the bearer and the secret keeps its separator", async t => {
  const home = await openTestHome(t);
  await homeIntegrationRegistry(home.home);
  oauthNetwork(t, (url, init) => {
    assert.equal(url, "https://ims-na1.adobelogin.com/ims/userinfo/v2?client_id=client-fixture");
    assert.equal(init.headers["x-api-key"], "client-fixture");
    assert.equal(init.headers.authorization, "Bearer opaque|part");
    return Response.json({ name: "Ada" });
  });
  assert.equal((await checkCandidateKey(home.home, { serviceId: "adobe", token: "client-fixture|opaque|part" }))?.account?.login, "Ada");
});

test("Cloudflare identity uses the official API token verifier not /user", async () => {
  const result = await catalogWhoami({
    connectorId: "cloudflare",
    token: "cf_token_ABCDEFGH",
    fetchImpl: async (input, init) => {
      assert.equal(String(input), "https://api.cloudflare.com/client/v4/user/tokens/verify");
      const headers = init?.headers as Record<string, string>;
      assert.equal(headers.Authorization, "Bearer cf_token_ABCDEFGH");
      return new Response(JSON.stringify({ success: true, result: { id: "tok1", status: "active" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.login, "tok1");
});

test("Jira issue poll uses search/jql after the legacy search sunset", async () => {
  const urls: string[] = [];
  const provider = createCatalogProvider({
    connectorId: "jira",
    token: "host-account", authExtras: { site: "https://acme.atlassian.net" },
    fetchImpl: async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith("/myself")) {
        return new Response(JSON.stringify({ displayName: "Ada" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      assert.match(url, /\/rest\/api\/3\/search\/jql\?/);
      assert.doesNotMatch(url, /\/rest\/api\/3\/search\?/);
      return new Response(JSON.stringify({
        issues: [{ id: "10001", key: "ENG-1", fields: { summary: "登录失败", updated: "2026-09-21T00:00:00.000Z" } }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  const synced = await provider.sync({ cursor: {} }, connectorControl());
  assert.equal(synced.ok, true);
  if (!synced.ok) throw new Error("expected live sync");
  assert.equal(synced.items[0]?.title, "ENG-1 登录失败");
  assert.equal(synced.items[0]?.url, "https://acme.atlassian.net/browse/ENG-1");
});

test("Asana task poll supplies workspace because assignee=me alone is rejected", async () => {
  const urls: string[] = [];
  const provider = createCatalogProvider({
    connectorId: "asana",
    token: "2/123456789:asanaPATToken",
    fetchImpl: async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith("/users/me")) {
        return new Response(JSON.stringify({ data: { name: "Ada", workspaces: [{ gid: "ws1", name: "Team" }] } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      assert.match(url, /assignee=me/);
      assert.match(url, /workspace=ws1/);
      return new Response(JSON.stringify({ data: [{ gid: "t1", name: "写规格", permalink_url: "https://app.asana.com/0/t1" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const synced = await provider.sync({ cursor: {} }, connectorControl());
  assert.equal(synced.ok, true);
  if (!synced.ok) throw new Error("expected live sync");
  assert.equal(synced.items[0]?.title, "写规格");
  assert.equal(urls.filter((url) => url.endsWith("/users/me")).length, 2);
});

test("monday.com personal tokens go in Authorization without Bearer", async () => {
  const result = await catalogWhoami({
    connectorId: "monday",
    token: "mondayPersonalTokenABCD",
    fetchImpl: async (input, init) => {
      assert.equal(String(input), "https://api.monday.com/v2");
      const headers = init?.headers as Record<string, string>;
      assert.equal(headers.Authorization, "mondayPersonalTokenABCD");
      assert.equal(headers["API-Version"], "2024-10");
      return new Response(JSON.stringify({ data: { me: { name: "Ada", email: "ada@example.com" } } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.login, "Ada");
});

test("Dropbox identity POSTs JSON null as the official empty body", async () => {
  const result = await catalogWhoami({
    connectorId: "dropbox",
    token: "sl.dropboxTokenABCD",
    fetchImpl: async (input, init) => {
      assert.equal(String(input), "https://api.dropboxapi.com/2/users/get_current_account");
      assert.equal(init?.body, "null");
      return new Response(JSON.stringify({ email: "ada@example.com", name: { display_name: "Ada" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.login, "ada@example.com");
});

test("Google Drive file list encodes the orderBy space", async () => {
  const provider = createCatalogProvider({
    connectorId: "google-drive",
    token: "ya29.driveTokenABCD",
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.includes("/drive/v3/about")) {
        return new Response(JSON.stringify({ user: { emailAddress: "ada@example.com" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      assert.match(url, /orderBy=modifiedTime%20desc/);
      assert.doesNotMatch(url, /orderBy=modifiedTime desc/);
      return new Response(JSON.stringify({ files: [{ id: "f1", name: "规格.docx", modifiedTime: "2026-09-21T00:00:00.000Z" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const synced = await provider.sync({ cursor: {} }, connectorControl());
  assert.equal(synced.ok, true);
  if (!synced.ok) throw new Error("expected live sync");
  assert.equal(synced.items[0]?.title, "规格.docx");
});

test("the application identity is read without returning the temporary token", async t => {
  const home = await openTestHome(t);
  await homeIntegrationRegistry(home.home);
  const requests = oauthNetwork(t, (url, init) => {
    assert.equal(new URL(url).pathname, "/open-apis/auth/v3/tenant_access_token/internal");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), { app_id: "cli_demo", app_secret: "private:part" });
    return Response.json({ code: 0, tenant_access_token: "private-token" });
  });
  const checked = await checkCandidateKey(home.home, { serviceId: "feishu", token: "cli_demo:private:part" });
  assert.equal(checked?.account?.login, "cli_demo");
  assert.doesNotMatch(JSON.stringify(checked), /private/);
  assert.deepEqual(requests, ["https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal"]);
});

test("enterprise WeChat exchanges corpid:secret for identity whoami and reports no REST feed", async t => {
  const home = await openTestHome(t);
  const registry = await homeIntegrationRegistry(home.home);
  const urls = oauthNetwork(t, url => {
    if (url.includes("/cgi-bin/gettoken")) {
      assert.equal(new URL(url).searchParams.get("corpsecret"), "corpsecret");
      return Response.json({ errcode: 0, access_token: "wecom-access" });
    }
    assert.equal(url, "https://qyapi.weixin.qq.com/cgi-bin/get_api_domain_ip?access_token=wecom-access");
    return Response.json({ errcode: 0, ip_list: ["1.1.1.1"] });
  });
  const checked = await checkCandidateKey(home.home, { serviceId: "wechat", token: "wwcorpid:corpsecret" });
  assert.equal(checked?.account?.login, "wwcorpid");
  assert.equal(urls.filter(url => url.includes("/cgi-bin/gettoken")).length, 1);
  assert.equal(registry.accountSource("wechat"), undefined);
  assert.doesNotMatch(JSON.stringify(checked), /corpsecret|wecom-access/u);
});

test("X keeps the person's own post whole as the body, long posts included (决定 91); the title is only a label beside it", async () => {
  const short = "  今天把规格写完了 🎉\n\n下一步：**评审**  ";
  const long = `${"长文第一段，".repeat(60)}\n\n- 列表项保持原样\n   多个空格也保持   ${"🧪".repeat(40)}`;
  const urls: string[] = [];
  const provider = createCatalogProvider({
    connectorId: "x",
    token: "AAAAxTokenABCD",
    fetchImpl: async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith("/2/users/me")) {
        return new Response(JSON.stringify({ data: { id: "x-1", username: "ada" } }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ data: [
        { id: "1", text: short, created_at: "2026-12-01T00:00:00.000Z" },
        { id: "2", text: long.slice(0, 280), note_tweet: { text: long }, created_at: "2026-12-02T00:00:00.000Z" },
      ] }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  const synced = await provider.sync({ cursor: {} }, connectorControl());
  assert.equal(synced.ok, true);
  if (!synced.ok) throw new Error("expected live sync");
  assert.match(urls.at(-1)!, /tweet\.fields=[^&]*note_tweet/);
  assert.equal(synced.items[0]?.body, short.trim());
  assert.equal(synced.items[1]?.body, long);
  for (const entry of synced.items) {
    assert.ok(entry.title && entry.body?.startsWith(entry.title), "the label is a start of the post, never its replacement");
    assert.doesNotMatch(entry.title, /[\uD800-\uDBFF]$/u, "the label keeps whole characters");
  }
});

test("SharePoint maps provider dates separately and leaves unavailable dates unknown", async () => {
  const created = "2018-01-01T00:00:00.000Z", updated = "2018-02-01T00:00:00.000Z";
  const provider = createCatalogProvider({ connectorId: "sharepoint", token: "fixture", fetchImpl: async input => {
    const { pathname } = new URL(String(input));
    if (pathname === "/v1.0/me") return Response.json({ displayName: "Reader" });
    assert.equal(pathname, "/v1.0/me/followedSites");
    return Response.json({ value: [
      { id: "old", displayName: "Archive", createdDateTime: created, lastModifiedDateTime: updated },
      { id: "unknown", displayName: "Unknown" },
    ] });
  } });
  const result = await provider.sync({ cursor: {} }, connectorControl());
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.items.map(item => [item.sourceCreatedAt, item.sourceUpdatedAt]), [[created, updated], ["", ""]]);
});

const DAY = 86_400_000;

test("a Google Calendar source brings new and changed events past the first page and leaves years of history alone", async () => {
  const now = Date.now();
  const event = (id: string, startsIn: number, updatedAgo: number) => ({ id, start: now + startsIn, updated: now - updatedAgo });
  const changed = event("new-meeting", 2 * DAY, 1_000);
  const events = [
    ...Array.from({ length: 40 }, (_, i) => event(`years-ago-${i}`, -(900 + i) * DAY, 900 * DAY)),
    ...Array.from({ length: 300 }, (_, i) => event(`standup-${i}`, DAY + i * 60_000, 30 * DAY)),
    changed,
  ];
  let clock = now, stuck = false;
  // events.list as its reference describes it: `timeMin` bounds an event's end and `timeMax` its start, both orders ascend,
  // a page holds 250 unless `maxResults` says otherwise, and the rest follows by `pageToken`.
  const provider = createCatalogProvider({ connectorId: "google-calendar", token: "fixture", now: () => new Date(clock), fetchImpl: async input => {
    const url = new URL(String(input)), query = url.searchParams;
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
  } });
  const first = await provider.sync({ cursor: {} }, connectorControl());
  assert.ok(first.ok, JSON.stringify(first));
  const ids = first.items.map(item => item.externalId);
  assert.ok(ids.includes("gcal-new-meeting"), "the meeting added a second ago arrives");
  assert.equal(ids.length, 301, "everything coming up, past the first page");
  assert.equal(ids.some(id => id.startsWith("gcal-years-ago-")), false, "and nothing from years ago");

  clock += 120_000;
  changed.start += DAY;
  changed.updated = now;
  const second = await provider.sync({ cursor: first.cursor }, connectorControl());
  assert.ok(second.ok);
  assert.equal(second.items.find(item => item.externalId === "gcal-new-meeting")?.summary, new Date(changed.start).toISOString());

  clock += 120_000;
  stuck = true;
  assert.equal((await provider.sync({ cursor: second.cursor }, connectorControl())).ok, false, "a page token handed out twice ends the pull");
});

// Each stand-in orders and pages as its service's public reference says, so what a request does not ask for it does not get.
const listings: ReadonlyArray<{ id: string; newest: string; count?: number; service(url: URL, body: Record<string, unknown>): unknown }> = [
  { id: "asana", newest: "asana-new", count: 151, service(url) {
    if (url.pathname.endsWith("/users/me")) return { data: { name: "Ada", workspaces: [{ gid: "w" }] } };
    // GET /tasks documents no order; a page holds at most `limit` (1–100) and `next_page.offset` continues.
    const tasks = [...Array.from({ length: 150 }, (_, i) => `old-${i}`), "new"];
    const from = Number(url.searchParams.get("offset") ?? 0), size = Number(url.searchParams.get("limit"));
    assert.ok(size >= 1 && size <= 100);
    return { data: tasks.slice(from, from + size).map(gid => ({ gid, name: gid })), next_page: from + size < tasks.length ? { offset: String(from + size) } : null };
  } },
  { id: "hubspot", newest: "hubspot-new", service(url, body) {
    if (url.pathname === "/integrations/v1/me") return { hub_domain: "fixture" };
    // Contacts come oldest first; only the search takes a sort.
    const contacts = [...Array.from({ length: 30 }, (_, i) => ({ id: `old-${i}`, changed: i })), { id: "new", changed: 1_000 }];
    const [sort] = (body.sorts ?? []) as Array<{ propertyName: string; direction: string }>;
    if (sort?.propertyName === "lastmodifieddate" && sort.direction === "DESCENDING") contacts.sort((a, b) => b.changed - a.changed);
    const size = Number(body.limit ?? url.searchParams.get("limit") ?? 10);
    return { results: contacts.slice(0, size).map(row => ({ id: row.id, properties: { email: `${row.id}@example.test` } })) };
  } },
  { id: "box", newest: "box-new", service(url) {
    if (url.pathname === "/2.0/users/me") return { login: "ada@example.test" };
    // Folders come before files whatever the sort; `sort` and `direction` order within each.
    const rows = [...Array.from({ length: 30 }, (_, i) => ({ id: `old-${i}`, type: "file", name: `a-${i}`, date: i })),
      { id: "new", type: "file", name: "z", date: 1_000 }, { id: "folder", type: "folder", name: "folder", date: 0 }];
    const by = url.searchParams.get("sort") === "date" ? "date" : "name", down = url.searchParams.get("direction") === "DESC" ? -1 : 1;
    rows.sort((a, b) => Number(a.type === "file") - Number(b.type === "file") || (a[by] < b[by] ? -down : a[by] > b[by] ? down : 0));
    return { entries: rows.slice(0, Number(url.searchParams.get("limit") ?? 100)) };
  } },
  { id: "monday", newest: "monday-new", service(_url, body) {
    const query = String(body.query);
    if (query.includes("me {")) return { data: { me: { name: "Ada" } } };
    // `order_by` is newest first for either value; without it no order is documented.
    const boards = [...Array.from({ length: 30 }, (_, i) => `old-${i}`), "new"];
    if (/order_by:\s*created_at/u.test(query)) boards.reverse();
    return { data: { boards: boards.slice(0, Number(/limit:\s*(\d+)/u.exec(query)?.[1] ?? 25)).map(id => ({ id, name: id })) } };
  } },
];

for (const listing of listings) {
  test(`a ${listing.id} source reaches what was added after its first page of older entries`, async () => {
    const provider = createCatalogProvider({ connectorId: listing.id, token: "fixture", fetchImpl: async (input, init) =>
      Response.json(listing.service(new URL(String(input)), typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {})) });
    const result = await provider.sync({ cursor: {} }, connectorControl());
    assert.ok(result.ok, JSON.stringify(result));
    assert.ok(result.items.some(item => item.externalId === listing.newest), `${listing.newest} arrives`);
    if (listing.count) assert.equal(result.items.length, listing.count);
  });
}
