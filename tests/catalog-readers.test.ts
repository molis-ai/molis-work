import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { IntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { readRssHttpState, withRssHttpSuccess } from "@molis-ai/molis-work-integration-catalog";
import { catalogWorker, later } from "./fixtures/catalog-source.js";
import { connectorControl } from "./fixtures/connector-control.js";
import { servicePlugin, startFixture } from "./fixtures/integration-plugins.js";

installHostUiText();

async function installed(t: TestContext, service: string) {
  const registry = new IntegrationRegistry(), definition = servicePlugin(service);
  const runtime = await startFixture(registry, definition);
  t.after(() => { registry.detach(definition.manifest.plugin_uuid); });
  return runtime.contribution(definition.manifest.plugin_uuid)!;
}

test("checking a recently synced account previews the source even during its polling interval", async t => {
  const plugin = await installed(t, "google-drive");
  const source = await plugin.sources!["google-drive"]!({
    source_id: "drive", has_account: true, connection_id: null, credential_ref: null, config: {},
  });
  const requests: string[] = [];
  const control = connectorControl({ account: {
    async describe() { return { bound: true }; },
    async request({ url }) {
      requests.push(new URL(url).pathname);
      return { status: 200, authenticated: true, headers: {}, body: JSON.stringify(url.includes("/about?")
        ? { user: { emailAddress: "ada@example.test", permissionId: "9" } } : { files: [{ id: "one", name: "notes" }] }) };
    },
  } });
  const first = await source.connector_driver.poll({ cursor: null }, control);
  assert.ok(first.ok);
  const cursor = first.cursor_after;
  const idle = await source.connector_driver.poll({ cursor }, control);
  assert.ok(idle.ok);
  assert.deepEqual(idle.events, []);
  assert.equal(requests.length, 2);
  const preview = await source.connector_driver.poll({ cursor, intent: { sync_mode: "preview" } }, control);
  assert.ok(preview.ok);
  assert.deepEqual(preview.events.map(item => item.payload), first.events.map(item => item.payload));
  assert.deepEqual(preview.cursor_after, {});
  assert.equal(requests.length, 4);
});

test("the account description names the installed source and ignores a position from another service", async t => {
  const plugin = await installed(t, "google-drive");
  const source = await plugin.sources!["google-drive"]!({
    source_id: "drive", has_account: true, connection_id: null, credential_ref: null, config: {},
  });
  const shown = (provider: string) => source.account!({ mode: "live", provider, account_login: "Ada" }, "Earlier");
  assert.equal(shown("notion"), null);
  const descriptions = ["zh", "en", "ja"].map(locale => runWithLocale(locale, () => {
    const account = shown("google-drive")!;
    assert.equal(account.account_label, "Ada");
    assert.ok(typeof account.scope === "string" && account.scope.includes("Google Drive"));
    return account.scope;
  }));
  assert.equal(new Set(descriptions).size, 3);
});

test("an incomplete identity can neither spend nor reset a saved Dropbox position", async () => {
  let account: { email: string; account_id?: string } = { email: "editor@example.test", account_id: "stable" };
  const asked: string[] = [];
  const source = await catalogWorker("dropbox", {}, async (url, init) => {
    if (url.endsWith("/get_current_account")) return Response.json(account);
    asked.push(url.endsWith("/continue") ? JSON.parse(String(init?.body)).cursor : "new");
    return Response.json({ cursor: "same", has_more: false, entries: [] });
  });
  const first = await source.pull();
  delete account.account_id;
  const interrupted = await source.sync({ cursor: later(first.cursor) });
  assert.ok(!interrupted.ok);
  assert.equal(interrupted.failure, "provider");
  assert.deepEqual(asked, ["new"]);
  account = { email: "renamed@example.test", account_id: "stable" };
  await source.pull(later(first.cursor));
  assert.deepEqual(asked, ["new", "same"]);
});

test("a file with no id cannot be imported under a shared synthetic id", async () => {
  const source = await catalogWorker("google-drive", {}, async url => Response.json(url.includes("/about?")
    ? { user: { emailAddress: "editor@example.test" } } : { files: [{ name: "one" }, { name: "two" }] }));
  const answer = await source.sync();
  assert.ok(!answer.ok);
  assert.equal(answer.failure, "provider");
});

test("a timestamp outside the date range does not turn a valid Stripe event into a network outage", async () => {
  const source = await catalogWorker("stripe", {}, async url => Response.json(url.endsWith("/account")
    ? { id: "account" } : { data: [{ id: "event", type: "invoice.paid", created: 9e16 }], has_more: false }));
  const result = await source.sync();
  assert.ok(result.ok);
  assert.deepEqual(result.items.map(item => [item.title, item.occurredAt]), [["invoice.paid", undefined]]);
});

test("a missing Graph page token is not the end of a successful pull", async () => {
  const source = await catalogWorker("sharepoint", {}, async url => Response.json(url.endsWith("/me")
    ? { displayName: "Ada" } : { value: [], "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/followedSites" }));
  const result = await source.sync();
  assert.ok(!result.ok);
  assert.equal(result.failure, "provider");
});

test("a provider that promised another page must supply a usable position", async () => {
  for (const [service, identity, feed] of [
    ["notion", { name: "Ada" }, { results: [], has_more: true }],
    ["linear", { data: { viewer: { id: "7", name: "Ada" } } }, { data: { issues: { nodes: [], pageInfo: { hasNextPage: true } } } }],
    ["salesforce", { preferred_username: "Ada" }, { records: [], done: false }],
    ["salesforce", { preferred_username: "Ada" }, { records: [], done: false, nextRecordsUrl: "/unrelated" }],
    ["confluence", { displayName: "Ada" }, { results: [], _links: { next: "/pages?label=next" } }],
    ["jira", { displayName: "Ada" }, { issues: [], isLast: false }],
    ["intercom", { email: "ada@example.test" }, { conversations: [], pages: { next: {} } }],
    ["hubspot", { portalId: 3 }, { results: [], paging: { next: {} } }],
  ] as const) {
    let calls = 0;
    const source = await catalogWorker(service, service === "confluence" || service === "jira"
      ? { auth_context: { site: "acme.atlassian.net" } } : { origin: "https://acme.my.salesforce.com" },
      async () => Response.json(++calls === 1 ? identity : feed));
    const result = await source.sync();
    assert.equal(calls, 2, service);
    assert.ok(!result.ok, service);
    assert.equal(result.failure, "provider");
  }
});

test("the feed does not persist temporary Canva editing links", async () => {
  const source = await catalogWorker("canva", {}, async url => Response.json(url.endsWith("/me")
    ? { team_user: { user_id: "7", team_id: "1" } }
    : { items: [{ id: "design", title: "Launch", urls: { edit_url: "https://canva.example/private" } }] }));
  const { items } = await source.pull();
  assert.deepEqual(items.map(item => [item.title, item.url]), [["Launch", undefined]]);
});

test("missing or incomplete lists do not advance a position past unread entries", async () => {
  let listing: unknown = { files: [] };
  const drive = await catalogWorker("google-drive", {}, async url => Response.json(url.includes("/about?")
    ? { user: { emailAddress: "a@example.test" } } : listing));
  const first = await drive.pull();
  assert.deepEqual(first.items, []);
  for (listing of [{ error: { code: 503 } }, { files: "unavailable" }, { files: [null] }, { data: [{ id: "wrong", name: "Not a file" }] }]) {
    const refused = await drive.sync({ cursor: later(first.cursor) });
    assert.ok(!refused.ok);
    assert.equal(refused.failure, "provider");
  }
  listing = { files: [{ id: "ok", name: "Available" }] };
  assert.deepEqual((await drive.pull(later(first.cursor))).items.map(row => row.title), ["Available"]);
});

test("only a Dropbox cursor request can omit the list of changes", async () => {
  let changes: unknown = { cursor: "p2" };
  const source = await catalogWorker("dropbox", {}, async url => Response.json(url.endsWith("/get_current_account")
    ? { account_id: "a", email: "ada@example.test" }
    : url.endsWith("/get_latest_cursor") ? { cursor: "p1" } : changes));
  const first = await source.pull();
  assert.deepEqual(first.items, []);
  const incomplete = await source.sync({ cursor: later(first.cursor) });
  assert.ok(!incomplete.ok);
  assert.equal(incomplete.failure, "provider");
  changes = { cursor: "p2", has_more: false, entries: [] };
  assert.deepEqual((await source.pull(later(first.cursor))).items, []);
});

test("an empty timeline can omit data, while a missing post or a partial response is a failure", async () => {
  let listing: unknown = { meta: { result_count: 0 } };
  const source = await catalogWorker("x", {}, async url => Response.json(url.endsWith("/me")
    ? { data: { id: "1", username: "ada" } } : listing));
  assert.deepEqual((await source.pull()).items, []);
  for (listing of [{ meta: { result_count: 1 } }, { errors: [{ message: "missing post" }], data: [] }]) {
    const result = await source.sync();
    assert.ok(!result.ok);
    assert.equal(result.failure, "provider");
  }
});

test("a partial GraphQL response cannot be mistaken for a complete list", async () => {
  const source = await catalogWorker("linear", {}, async (_url, init) => Response.json(String(init?.body).includes("viewer")
    ? { data: { viewer: { id: "1", name: "Ada" } } }
    : { data: { issues: { nodes: [], pageInfo: { hasNextPage: false } } }, errors: [{ message: "could not load data" }] }));
  const result = await source.sync();
  assert.ok(!result.ok);
  assert.equal(result.failure, "provider");
});

test("Notion databases keep the title their owner wrote", async () => {
  const source = await catalogWorker("notion", {}, async url => Response.json(url.endsWith("/me") ? { name: "Ada" }
    : { results: [{ id: "db", object: "database", title: [{ plain_text: "Plan " }, { plain_text: "2027" }] }] }));
  assert.deepEqual((await source.pull()).items.map(item => item.title), ["Plan 2027"]);
});

test("a private chat has a localized label without replacing a topic the person chose", async () => {
  const source = await catalogWorker("teams", {}, async url => Response.json(url.endsWith("/me") ? { displayName: "Ada" }
    : { value: [{ id: "1", chatType: "oneOnOne" }, { id: "2", chatType: "oneOnOne", topic: "oneOnOne" }] }));
  const labels = await Promise.all(["zh", "en", "ja"].map(locale => runWithLocale(locale, async () => {
    const { items } = await source.pull();
    assert.equal(items[1]?.title, "oneOnOne");
    assert.notEqual(items[0]?.title, items[1]?.title);
    return items[0]?.title;
  })));
  assert.equal(new Set(labels).size, 3);
});

test("a service name alone cannot turn a failed account check into a valid connection", async () => {
  for (const name of ["x", "tavily", "brave-search", "deepseek-search"]) {
    const source = await catalogWorker(name, {}, async () => Response.json({ error: { code: "not_available" } }));
    const result = await source.identity();
    assert.ok(!result.ok, name);
    assert.equal(result.failure, "provider");
  }
});

test("search results never expose credentials in a URL and distinguish unsafe results from an empty list", async t => {
  const reader = (await installed(t, "tavily")).web_search!["tavily-web"]!;
  const search = (urls: string[]) => reader.search({ query: "notes", count: 2 }, connectorControl({ account: {
    async describe() { return { bound: true }; },
    async request() {
      return { status: 200, authenticated: true, headers: {}, body: JSON.stringify({ results: urls.map(url => ({ title: "Notes", url })) }) };
    },
  } }));
  const hidden = "https://reader@example.test/a", publicUrl = "https://example.test/b";
  const mixed = await search([hidden, publicUrl]); assert.ok(mixed.ok);
  assert.deepEqual(mixed.results.map(row => row.url), [publicUrl]);
  assert.equal((await search([hidden])).ok, false);
  assert.deepEqual(await search([]), { ok: true, results: [] });
});

test("ending search while the account replies does not turn into results or a suggestion to reconnect", async t => {
  const reader = (await installed(t, "tavily")).web_search!["tavily-web"]!;
  for (const status of [200, 403]) {
    const stop = new AbortController(), reason = new Error("search cancelled");
    const control = connectorControl({ signal: stop.signal, account: {
      async describe() { return { bound: true }; },
      async request() {
        stop.abort(reason);
        return { status, authenticated: true, headers: {}, body: JSON.stringify({ results: [] }) };
      },
    } });
    await assert.rejects(reader.search({ query: "notes", count: 1 }, control), error => error === reason);
    const accountReader = (await installed(t, "tavily")).accounts!.tavily!;
    await assert.rejects(accountReader.identity(control), error => error === reason);
  }
});

test("a new RSS response drops the previous validators, a 304 keeps them", () => {
  const now = new Date().toISOString(), final_url = "https://feed.example/news";
  const first = withRssHttpSuccess(null, { status: 200, not_modified: false, etag: '"first"', last_modified: now, final_url }, now);
  const same = withRssHttpSuccess(first, { status: 304, not_modified: true, final_url }, now);
  assert.deepEqual(readRssHttpState(same), readRssHttpState(first));
  const newPage = readRssHttpState(withRssHttpSuccess(same, { status: 200, not_modified: false, final_url }, now));
  assert.equal(newPage.etag, undefined);
  assert.equal(newPage.last_modified, undefined);
});
