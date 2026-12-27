import assert from "node:assert/strict";
import test from "node:test";
import { inspectApiConnection, withConnectorConnections, withConnectorProtocols } from "@molis-ai/molis-work-service-connectors";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { catalogHome, catalogSource, catalogWorker, later } from "./fixtures/catalog-source.js";

/** What a service holds: an id and when it last changed. */
interface Row { id: string; at: number }
interface Ask { url: URL; path: string; query: URLSearchParams; body: Record<string, unknown> }
type Listing = {
  id: string; token?: string; size: number;
  /** The entries, in the order and page the service's public reference gives for what was asked, and its answer's own way on. */
  answer(ask: Ask, rows: readonly Row[], page: (mark: string | null | undefined, order: "newest" | "oldest", size: number) => { rows: Row[]; next: string }): unknown;
};

const iso = (at: number) => new Date(at).toISOString();
const linked = (body: unknown, url: string, next: string, extra = "") => Response.json(body, next ? { headers: { link: `<${url}>; rel="next"${extra}` } } : {});

const LISTINGS: readonly Listing[] = [
  { id: "outlook", size: 50, answer({ path, query }, _rows, page) {
    if (path === "/v1.0/me") return { userPrincipalName: "ada@example.test" };
    assert.equal(path, "/v1.0/me/mailFolders/inbox/messages", "the inbox, not every folder");
    const { rows, next } = page(query.get("$skip"), query.get("$orderby") === "receivedDateTime desc" ? "newest" : "oldest", Number(query.get("$top")));
    return { value: rows.map(row => ({ id: row.id, subject: row.id, receivedDateTime: iso(row.at) })),
      ...(next ? { "@odata.nextLink": `https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?$top=50&$skip=${next}` } : {}) };
  } },
  { id: "teams", size: 50, answer({ path, query }, _rows, page) {
    if (path === "/v1.0/me") return { userPrincipalName: "ada@example.test" };
    const { rows, next } = page(query.get("$skiptoken"), query.get("$orderby") === "lastMessagePreview/createdDateTime desc" ? "newest" : "oldest", Number(query.get("$top")));
    return { value: rows.map(row => ({ id: row.id, topic: row.id, lastUpdatedDateTime: iso(0), lastMessagePreview: { createdDateTime: iso(row.at) } })),
      ...(next ? { "@odata.nextLink": `https://graph.microsoft.com/v1.0/me/chats?$skiptoken=${next}` } : {}) };
  } },
  { id: "google-drive", size: 50, answer({ path, query }, _rows, page) {
    if (path === "/drive/v3/about") return { user: { emailAddress: "ada@example.test" } };
    const { rows, next } = page(query.get("pageToken"), query.get("orderBy") === "modifiedTime desc" ? "newest" : "oldest", Number(query.get("pageSize")));
    return { files: rows.map(row => ({ id: row.id, name: row.id, modifiedTime: iso(row.at) })), ...(next ? { nextPageToken: next } : {}) };
  } },
  { id: "notion", size: 20, answer({ path, body }, _rows, page) {
    if (path === "/v1/users/me") return { id: "bot", name: "Ada" };
    const { rows, next } = page(body.start_cursor as string, "newest", body.page_size as number);
    return { results: rows.map(row => ({ id: row.id, last_edited_time: iso(row.at) })), has_more: !!next, next_cursor: next || null };
  } },
  { id: "jira", token: "acme.atlassian.net|ada@example.test|fixture", size: 50, answer({ path, query }, _rows, page) {
    if (path === "/rest/api/3/myself") return { displayName: "Ada" };
    assert.match(query.get("fields")!, /\bupdated\b/u, "the new search answers only the fields that are named");
    const { rows, next } = page(query.get("nextPageToken"), query.get("jql")!.endsWith("ORDER BY updated DESC") ? "newest" : "oldest", Number(query.get("maxResults")));
    return { issues: rows.map(row => ({ id: row.id, key: row.id, fields: { summary: row.id, updated: iso(row.at) } })), ...(next ? { nextPageToken: next } : {}) };
  } },
  { id: "confluence", token: "acme.atlassian.net|ada@example.test|fixture", size: 50, answer({ path, query }, _rows, page) {
    if (path === "/wiki/rest/api/user/current") return { displayName: "Ada" };
    const { rows, next } = page(query.get("cursor"), "newest", Number(query.get("limit")));
    return { results: rows.map(row => ({ id: row.id, title: row.id, ...(query.get("expand") === "version" ? { version: { when: iso(row.at) } } : {}) })),
      _links: next ? { next: `/rest/api/content/search?cursor=${next}&limit=50` } : {} };
  } },
  { id: "hubspot", size: 50, answer({ path, body }, _rows, page) {
    if (path === "/integrations/v1/me") return { hub_domain: "fixture" };
    const [sort] = (body.sorts ?? []) as Array<{ propertyName: string; direction: string }>;
    const { rows, next } = page(body.after as string | undefined, sort?.propertyName === "lastmodifieddate" && sort.direction === "DESCENDING" ? "newest" : "oldest", body.limit as number);
    return { results: rows.map(row => ({ id: row.id, properties: { email: row.id, lastmodifieddate: iso(row.at) } })), ...(next ? { paging: { next: { after: next } } } : {}) };
  } },
  { id: "salesforce", token: "https://acme.my.salesforce.com|fixture", size: 200, answer({ path, query }, _rows, page) {
    if (path === "/services/oauth2/userinfo") return { preferred_username: "ada" };
    const kept = /^\/services\/data\/v60\.0\/query\/kept-(\d+)$/u.exec(path)?.[1];
    if (!kept) assert.match(query.get("q")!, /ORDER BY LastModifiedDate DESC$/u);
    const { rows, next } = page(kept, "newest", 200);
    return { records: rows.map(row => ({ Id: row.id, Subject: row.id, LastModifiedDate: iso(row.at) })), done: !next, ...(next ? { nextRecordsUrl: `/services/data/v60.0/query/kept-${next}` } : {}) };
  } },
  { id: "x", size: 20, answer({ path, query }, _rows, page) {
    if (path === "/2/users/me") return { data: { id: "7", username: "ada" } };
    assert.equal(path, "/2/users/7/tweets");
    const { rows, next } = page(query.get("pagination_token"), "newest", Number(query.get("max_results")));
    return { data: rows.map(row => ({ id: row.id, text: row.id, created_at: iso(row.at) })), meta: next ? { next_token: next } : {} };
  } },
  { id: "linear", size: 50, answer({ body }, _rows, page) {
    const query = String(body.query);
    if (query.includes("viewer")) return { data: { viewer: { id: "7", name: "Ada" } } };
    const { after: mark } = body.variables as { after: string | null };
    // Without `orderBy` the list is in the order the issues were created, not changed.
    const { rows, next } = page(mark, query.includes("orderBy: updatedAt") ? "newest" : "oldest", 50);
    return { data: { issues: { nodes: rows.map(row => ({ id: row.id, title: row.id, updatedAt: iso(row.at) })), pageInfo: { hasNextPage: !!next, endCursor: next || null } } } };
  } },
  { id: "gitlab", size: 50, answer({ path, query }, _rows, page) {
    if (path === "/api/v4/user") return { username: "ada" };
    const { rows, next } = page(query.get("page"), "newest", Number(query.get("per_page")));
    return linked(rows.map(row => ({ id: row.id, action_name: row.id, created_at: iso(row.at) })), `https://gitlab.com/api/v4/events?page=${next}&per_page=50`, next);
  } },
  { id: "stripe", size: 20, answer({ path, query }, all, page) {
    if (path === "/v1/account") return { id: "acct", display_name: "Ada" };
    const last = query.get("starting_after");
    const { rows, next } = page(last && String([...all].sort((a, b) => b.at - a.at).findIndex(row => row.id === last) + 1), "newest", Number(query.get("limit")));
    return { data: rows.map(row => ({ id: row.id, type: row.id, created: row.at / 1000 })), has_more: !!next };
  } },
  { id: "vercel", size: 50, answer({ path, query }, all, page) {
    if (path === "/v2/user") return { user: { username: "ada" } };
    const until = query.get("until");
    const { rows, next } = page(until && String([...all].sort((a, b) => b.at - a.at).findIndex(row => row.at < Number(until))), "newest", Number(query.get("limit")));
    return { deployments: rows.map(row => ({ uid: row.id, name: row.id, created: row.at })), pagination: { next: next ? rows.at(-1)!.at : null } };
  } },
  { id: "sentry", size: 50, answer({ path, query }, _rows, page) {
    if (path === "/api/0/organizations/") return [{ id: "1", slug: "acme", name: "Acme" }];
    assert.equal(query.get("sort"), "date");
    const { rows, next } = page(query.get("cursor"), "newest", Number(query.get("limit")));
    // Sentry names a next page even after the last one, and says beside it that it is empty.
    return linked(rows.map(row => ({ id: row.id, title: row.id, lastSeen: iso(row.at) })), `https://sentry.io${path}?cursor=${next || "end"}`, next || "end", `; results="${!!next}"; cursor="${next}"`);
  } },
  { id: "huggingface", size: 50, answer({ path, query }, _rows, page) {
    if (path === "/api/whoami-v2") return { name: "ada" };
    const { rows, next } = page(query.get("cursor"), query.get("sort") === "lastModified" && query.get("direction") === "-1" ? "newest" : "oldest", Number(query.get("limit")));
    return linked(rows.map(row => ({ id: row.id, ...(query.get("expand") === "lastModified" ? { lastModified: iso(row.at) } : {}) })), `https://huggingface.co/api/models?cursor=${next}`, next);
  } },
  { id: "canva", size: 50, answer({ path, query }, _rows, page) {
    if (path === "/rest/v1/users/me") return { team_user: { user_id: "7", team_id: "1" } };
    const { rows, next } = page(query.get("continuation"), query.get("sort_by") === "modified_descending" ? "newest" : "oldest", Number(query.get("limit")));
    return { items: rows.map(row => ({ id: row.id, title: row.id, updated_at: row.at / 1000 })), ...(next ? { continuation: next } : {}) };
  } },
  { id: "clickup", size: 100, answer({ path, query }, all, page) {
    if (path === "/api/v2/user") return { user: { id: 7, username: "ada" } };
    if (path === "/api/v2/team") return { teams: [{ id: "9" }] };
    assert.equal(path, "/api/v2/team/9/task", "the tasks, not the workspaces");
    const after = Number(query.get("date_updated_gt") ?? 0), kept = all.filter(row => row.at > after).sort((a, b) => b.at - a.at);
    const from = Number(query.get("page")) * 100;
    void page;
    return { tasks: kept.slice(from, from + 100).map(row => ({ id: row.id, name: row.id, date_updated: String(row.at) })), last_page: from + 100 >= kept.length };
  } },
  { id: "intercom", size: 20, answer({ path, body }, all) {
    if (path === "/me") return { email: "ada@example.test" };
    assert.equal(path, "/conversations/search");
    const { value } = body.query as { value: number }, { starting_after, per_page } = body.pagination as { starting_after?: string; per_page: number };
    // The search states no order, so it answers in the least helpful one.
    const kept = all.filter(row => row.at / 1000 > value).sort((a, b) => a.at - b.at), from = Number(starting_after ?? 0), next = from + per_page;
    return { conversations: kept.slice(from, next).map(row => ({ id: row.id, source: { subject: row.id }, updated_at: row.at / 1000 })),
      pages: next < kept.length ? { next: { starting_after: String(next) } } : {} };
  } },
];

test("a source of the newest entries brings everything that came in while the person was away, page by page", async t => {
  const home = await catalogHome(t);
  for (const listing of LISTINGS) await t.test(listing.id, async () => {
    const start = Math.floor(Date.now() / 1000) * 1000 - 20 * 60 * 60_000;
    const add = (prefix: string, count: number, from: number): Row[] => Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}`, at: from + index * 1_000 }));
    let rows = add("old", listing.size + 5, start);
    home.answer((address, init) => {
      const url = new URL(address);
      const result = listing.answer({ url, path: url.pathname, query: url.searchParams, body: init.body ? JSON.parse(init.body) as Record<string, unknown> : {} }, rows, (mark, order, size) => {
        assert.ok(size > 0);
        const sorted = [...rows].sort((a, b) => order === "newest" ? b.at - a.at : a.at - b.at), from = listing.id === "gitlab" ? (Number(mark ?? 1) - 1) * size : Number(mark ?? 0), next = from + size;
        return { rows: sorted.slice(from, next), next: next < sorted.length ? String(listing.id === "gitlab" ? next / size + 1 : next) : "" };
      });
      return result instanceof Response ? result : Response.json(result);
    });
    const source = await home.source(listing.id, listing.token);
    const brought = (items: ReadonlyArray<{ externalId: string }>, id: string) => items.some(item => item.externalId.endsWith(`-${id}`));
    const first = await source.pull();
    assert.ok(brought(first.items, `old${listing.size + 4}`), "the first pull brings the newest entry");

    // More than two pages come in before the next pull.
    const arrived = add("new", listing.size * 2 + 3, start + 10 * 60 * 60_000);
    rows = [...rows, ...arrived];
    const second = await source.pull(later(first.cursor));
    assert.deepEqual(arrived.filter(row => !brought(second.items, row.id)).map(row => row.id), [], "nothing between the two pulls is lost");
    assert.ok(second.batches > 1, "each page is stored before the next is read");
    assert.ok(second.batches <= 4, `and the rest of the history is left alone: ${second.batches}`);

    const third = await source.pull(later(second.cursor));
    assert.equal(third.batches, 1, "with nothing new one page is enough");
  });
});

test("a pull cut short goes on from the page it had reached, and a page the service forgot is found again from the first", async t => {
  const day = "2026-12-20T00:00:", files = Array.from({ length: 130 }, (_, index) => ({ id: `f${index}`, name: `f${index}`, modifiedTime: iso(Date.parse(`${day}00.000Z`) - index * 60_000) }));
  let forgets = false;
  const asked: string[] = [];
  const source = await catalogSource(t, "google-drive", address => {
    const url = new URL(address);
    if (url.pathname.endsWith("/about")) return Response.json({ user: { emailAddress: "ada@example.test" } });
    const mark = url.searchParams.get("pageToken") ?? "0", from = Number(mark);
    asked.push(mark);
    if (forgets && from) return new Response("{}", { status: 400 });
    return Response.json({ files: files.slice(from, from + 50), nextPageToken: String(from + 50) });
  });
  const position = { ...(await source.pull()).cursor as object, since: iso(Date.parse(`${day}00.000Z`) - 110 * 60_000), next_poll_at: iso(0) };
  asked.length = 0;
  const one = await source.sync({ cursor: position });
  assert.ok(one.ok && one.more);
  // The next batch does not wait for the poll window: it is the same pull.
  const two = await source.sync({ cursor: one.cursor });
  assert.ok(two.ok);
  assert.deepEqual(asked, ["0", "50"]);

  forgets = true;
  const refused = await source.sync({ cursor: two.cursor });
  assert.equal(refused.ok, false, "a mark refused at once is an error, not a reason to begin again");
  asked.length = 0;
  const resumed = await source.sync({ cursor: { ...two.cursor as object, synced_at: iso(0) } });
  assert.ok(resumed.ok);
  assert.deepEqual(asked, ["100", "0"], "after a long break the first page stands in for the forgotten one");
});

test("OneDrive, Dropbox and Box follow the service's list of changes, and say so when the service no longer keeps the position", async t => {
  const home = await catalogHome(t);
  const services = [
    { id: "onedrive", fresh: "onedrive-new", answer(url: URL) {
      if (url.pathname === "/v1.0/me") return { displayName: "Ada" };
      assert.equal(url.pathname, "/v1.0/me/drive/root/delta", "`drive/recent` stopped answering in November 2026");
      const token = url.searchParams.get("token")!, link = (next: string) => `https://graph.microsoft.com/v1.0/me/drive/root/delta?token=${next}`;
      if (token === "latest") return { value: [], "@odata.deltaLink": link("p1") };
      if (token === "p1") return { value: [{ id: "folder", name: "folder", folder: {} }], "@odata.nextLink": link("p1b") };
      assert.equal(token, "p1b");
      return { value: [{ id: "new", name: "new.docx", file: {}, lastModifiedDateTime: iso(1) }, { id: "gone", deleted: {} }], "@odata.deltaLink": link("p2") };
    } },
    { id: "dropbox", fresh: "dropbox-new", answer(url: URL, body: Record<string, unknown>) {
      if (url.pathname.endsWith("/get_current_account")) return { email: "ada@example.test" };
      if (url.pathname.endsWith("/get_latest_cursor")) { assert.deepEqual([body.path, body.recursive], ["", true], "every folder, not the top one"); return { cursor: "p1" }; }
      assert.ok(url.pathname.endsWith("/list_folder/continue"));
      return body.cursor === "p1" ? { entries: [{ ".tag": "folder", id: "folder", name: "folder" }], cursor: "p1b", has_more: true }
        : { entries: [{ ".tag": "file", id: "new", name: "new.docx", server_modified: iso(1) }, { ".tag": "deleted", name: "gone" }], cursor: "p2", has_more: false };
    } },
    { id: "box", fresh: "box-new", answer(url: URL) {
      if (url.pathname === "/2.0/users/me") return { login: "ada@example.test" };
      assert.equal(url.pathname, "/2.0/events", "every folder, not the top one");
      const position = url.searchParams.get("stream_position");
      return position === "now" ? { entries: [], next_stream_position: 11 }
        : position === "11" ? { entries: [{ source: { type: "file", id: "new", name: "new.docx", modified_at: iso(1) } }, { source: { type: "folder", id: "folder" } }], next_stream_position: 12 }
          : { entries: [], next_stream_position: 12 };
    } },
  ];
  for (const service of services) await t.test(service.id, async () => {
    let gone = false;
    home.answer((address, init) => {
      const url = new URL(address);
      const result = service.answer(url, init.body && init.body !== "null" ? JSON.parse(init.body) as Record<string, unknown> : {});
      return gone && !/me$|account$/u.test(url.pathname) ? new Response("{}", { status: service.id === "dropbox" ? 409 : 410 }) : Response.json(result);
    });
    const source = await home.source(service.id);
    const first = await source.pull();
    assert.deepEqual(first.items, [], "a first pull starts here, and says nothing of the files already there");
    const second = await source.pull(later(first.cursor));
    assert.deepEqual(second.items.map(item => item.externalId), [service.fresh]);
    gone = true;
    const lost = await source.sync({ cursor: later(first.cursor) });
    assert.ok(!lost.ok);
    assert.equal(lost.failure, "stale_history");
    gone = false;
    const rebuilt = await source.sync({ cursor: later(first.cursor), mode: "rebuild_cursor" });
    assert.ok(rebuilt.ok, "a rebuild takes the present position");
  });
});

test("Google says why it refuses: a limit waits, an API that is off is the person's to turn on, and only the rest asks for a new sign-in", async t => {
  const refusal = (reason: string, details: unknown[] = []) => ({ error: { code: 403, status: "PERMISSION_DENIED", errors: [{ reason, domain: "usageLimits" }], details } });
  let answer: Response;
  const home = await catalogHome(t);
  home.answer(() => answer);
  for (const service of ["google-drive", "google-calendar"]) {
    const source = await home.source(service);
    for (const [body, failure] of [
      [refusal("userRateLimitExceeded"), "rate_limited"], [refusal("rateLimitExceeded"), "rate_limited"],
      [refusal("accessNotConfigured"), "configuration"],
      [refusal("forbidden", [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "SERVICE_DISABLED" }]), "configuration"],
      [refusal("insufficientPermissions"), "needs_auth"], [{}, "needs_auth"],
    ] as const) {
      answer = Response.json(body, { status: 403 });
      const result = await source.sync();
      assert.ok(!result.ok);
      assert.equal(result.failure, failure, `${service}: ${JSON.stringify(body)}`);
      assert.ok(result.action);
    }
  }
  const github = await home.source("hubspot");
  answer = new Response("{}", { status: 403, headers: { "retry-after": "120" } });
  const waiting = await github.sync();
  assert.ok(!waiting.ok);
  assert.equal(waiting.failure, "rate_limited");
  assert.ok(waiting.retryAfterAt, "and the time the service named is kept");
});

test("a source that reads its whole list says what is in it: monday's boards past the first hundred, Zoom's scheduled meetings on every page", async t => {
  const boards = Array.from({ length: 130 }, (_, index) => ({ id: `b${index}`, name: `b${index}` }));
  const home = await catalogHome(t);
  home.answer((_url, init) => {
    const { query, variables } = JSON.parse(init.body) as { query: string; variables?: { page: number } };
    if (query.includes("me {")) return Response.json({ data: { me: { id: "7", name: "Ada" } } });
    const from = (variables!.page - 1) * 100;
    return Response.json({ data: { boards: boards.slice(from, from + 100) } });
  });
  assert.equal((await (await home.source("monday")).pull()).items.length, 130);

  home.answer(address => {
    const url = new URL(address);
    if (url.pathname === "/v2/users/me") return Response.json({ id: "7", email: "ada@example.test" });
    assert.deepEqual([url.pathname, url.searchParams.get("type")], ["/v2/users/me/meetings", "scheduled"], "what is planned, not what was recorded");
    return Response.json(url.searchParams.get("next_page_token") === "p2" ? { meetings: [{ id: 2, topic: "Second", start_time: "2026-12-30T09:00:00Z" }], next_page_token: "" }
      : { meetings: [{ id: 1, topic: "First", start_time: "2026-12-29T09:00:00Z" }], next_page_token: "p2" });
  });
  assert.deepEqual((await (await home.source("zoom")).pull()).items.map(item => [item.externalId, item.title, item.occurredAt]),
    [["zoom-1", "First", "2026-12-29T09:00:00Z"], ["zoom-2", "Second", "2026-12-30T09:00:00Z"]]);
});

test("GitHub's own pace for asking again reaches the source", async t => {
  const source = await catalogSource(t, "github", url => url.endsWith("/user") ? Response.json({ id: 7, login: "ada" })
    : Response.json([], { headers: { "x-poll-interval": "300" } }));
  const result = await source.sync();
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal((result.cursor as { poll_interval_seconds: number }).poll_interval_seconds, 300);
});

test("a page that names itself as the next one ends the pull", async t => {
  const source = await catalogSource(t, "gitlab", url => url.endsWith("/user") ? Response.json({ username: "ada" })
    : linked([{ id: "e", action_name: "e", created_at: iso(Date.now()) }], "https://gitlab.com/api/v4/events?page=2", "2"));
  const first = await source.sync();
  assert.ok(first.ok);
  const second = await source.sync({ cursor: later(first.cursor) });
  assert.ok(second.ok && second.more);
  const third = await source.sync({ cursor: second.cursor });
  assert.ok(!third.ok);
  assert.equal(third.failure, "provider");
});

test("a request the platform kept back is not called a network problem", async () => {
  const text_key = "common.error.forbidden";
  for (const service of ["linear", "github", "gmail"]) for (const [error, failure] of [
    [new ActionError("plugin.connections_read_only", "refused", { text_key }), "configuration"],
    [new ActionError("connector.plugin_requests.origin_refused", "refused", { kind: "forbidden", text_key }), "configuration"],
    [new ActionError("connector.plugin_requests.connection_unavailable", "gone", { kind: "conflict", text_key }), "needs_auth"],
    [new ActionError("connector.plugin_requests.upstream", "no answer", { kind: "upstream", text_key }), "network"],
    [new TypeError("fetch failed"), "network"],
  ] as const) {
    const result = await (await catalogWorker(service, {}, async () => { throw error; })).sync();
    assert.ok(!result.ok);
    assert.equal(result.failure, failure, `${service}: ${error.message}`);
    assert.ok(result.action);
  }
});

const files = { files: [{ id: "f", name: "f" }] };
const PREVIEWS: Record<string, { granted: string; answer(url: URL, body: any): unknown }> = {
  linear: { granted: "issues:create", answer: (_url, body) => body.query.includes("viewer") ? { data: { viewer: { id: "7", name: "Ada" } } }
    : { data: { issues: { nodes: [{ id: "f", title: "f" }], pageInfo: { hasNextPage: false } } } } },
  monday: { granted: "boards:write", answer: (_url, body) => body.query.includes("me {") ? { data: { me: { id: "7", name: "Ada", account: { id: "1" } } } } : { data: { boards: [{ id: "f", name: "f" }] } } },
  notion: { granted: "insert_content", answer: url => url.pathname.endsWith("/me") ? { id: "7", name: "Ada" } : { results: [{ id: "f" }] } },
  hubspot: { granted: "crm.objects.contacts.write", answer: url => url.pathname.endsWith("/me") ? { hub_domain: "f", portalId: 1 } : { results: [{ id: "f", properties: { email: "f" } }] } },
  intercom: { granted: "write_conversations", answer: url => url.pathname.endsWith("/me") ? { email: "a@example.test", id: "1", app: { id_code: "a" } } : { conversations: [{ id: "f", source: { subject: "f" } }] } },
  // What changed since now is nothing, and the account is not empty.
  dropbox: { granted: "files.content.write", answer: url => url.pathname.endsWith("/get_current_account") ? { email: "a@example.test", account_id: "1" }
    : url.pathname.endsWith("/list_folder") ? { entries: [{ ".tag": "folder", id: "f", name: "f" }], cursor: "c", has_more: true } : { cursor: "p1", has_more: false, entries: [] } },
  onedrive: { granted: "Files.ReadWrite", answer: url => url.pathname === "/v1.0/me" ? { id: "7", displayName: "Ada" }
    : url.pathname.endsWith("/children") ? { value: [{ id: "f", name: "f", folder: {} }] } : { value: [], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/drive/root/delta?token=p1" } },
  box: { granted: "root_readwrite", answer: url => url.pathname === "/2.0/users/me" ? { id: "7", login: "a" } : url.pathname === "/2.0/folders/0/items" ? { entries: [{ type: "folder", id: "f", name: "f" }] } : { entries: [], next_stream_position: 1 } },
  "google-drive": { granted: "https://www.googleapis.com/auth/drive", answer: url => url.pathname.endsWith("/about") ? { user: { emailAddress: "a@example.test", permissionId: "7" } } : files },
};

test("the settings preview and a record read show what the account holds, before and after the person lets it write", async t => {
  const home = await catalogHome(t);
  for (const [service, { granted, answer }] of Object.entries(PREVIEWS)) for (const write of [false, true]) {
    home.answer((url, init) => Response.json(answer(new URL(url), init.body ? JSON.parse(init.body) : null)));
    const { connection_id } = withConnectorConnections(home.home, store => store.createToken({ serviceId: service, displayName: "Work", token: "fixture-token" }));
    if (write) withConnectorProtocols(home.home, store => store.save({ connectionId: connection_id, serviceId: service, protocol: "token", grantedScopes: [granted] }));
    const read = await inspectApiConnection(home.home, connection_id, true);
    assert.deepEqual([read.record_count, (read.items as Array<{ externalId: string }>)[0]?.externalId.endsWith("-f")], [1, true], `${service}, write: ${write}`);
  }
});

const HOUR = 60 * 60_000, whole = (at: number) => Math.floor(at / 1000) * 1000;

test("an empty page with more behind it does not end a pull, on the first pull either", async t => {
  const base = whole(Date.now()) - 72 * HOUR, row = (id: string, at: number) => ({ id, last_edited_time: iso(at) });
  let pages: Record<string, { rows: unknown[]; next?: string }> = { "": { rows: [], next: "p2" }, p2: { rows: [row("old", base)] } };
  const source = await catalogSource(t, "notion", (url, init) => {
    if (url.endsWith("/me")) return Response.json({ id: "7", name: "Ada" });
    const { rows, next } = pages[(JSON.parse(init.body) as { start_cursor?: string }).start_cursor ?? ""]!;
    return Response.json({ results: rows, has_more: !!next, next_cursor: next ?? null });
  });
  const first = await source.pull();
  assert.deepEqual(first.items.map(item => item.externalId), ["notion-old"]);
  pages = { "": { rows: [row("n3", base + 3 * HOUR)], next: "p2" }, p2: { rows: [], next: "p3" }, p3: { rows: [row("n1", base + HOUR), row("old", base)] } };
  assert.deepEqual((await source.pull(later(first.cursor))).items.map(item => item.externalId), ["notion-n3", "notion-n1", "notion-old"]);
});

test("a HubSpot source goes on past the ten thousandth result, which the search does not reach", async t => {
  const base = whole(Date.now()) - 72 * HOUR;
  let contacts = [{ id: "old", at: base }];
  const source = await catalogSource(t, "hubspot", (url, init) => {
    if (url.endsWith("/me")) return Response.json({ hub_domain: "fixture", portalId: 1 });
    const { after = "0", limit, filterGroups } = JSON.parse(init.body) as { after?: string; limit: number; filterGroups?: [{ filters: [{ value: string }] }] };
    const from = Number(after), until = Number(filterGroups?.[0].filters[0].value ?? Infinity);
    if (from + limit > 10_000) return Response.json({ status: "error" }, { status: 400 });
    const kept = contacts.filter(row => row.at <= until);
    return Response.json({ results: kept.slice(from, from + limit).map(row => ({ id: row.id, properties: { email: row.id, lastmodifieddate: iso(row.at) } })),
      ...(from + limit < kept.length ? { paging: { next: { after: String(from + limit) } } } : {}) });
  });
  const first = await source.pull();
  contacts = [...Array.from({ length: 10_300 }, (_, index) => ({ id: `n${index}`, at: base + (10_300 - index) * 1000 })), ...contacts];
  const brought = new Set((await source.pull(later(first.cursor))).items.map(item => item.externalId));
  assert.equal(contacts.filter(row => !brought.has(`hubspot-${row.id}`)).length, 0);
});

test("a position larger than a number holds keeps every digit", async t => {
  const asked: string[] = [];
  const source = await catalogSource(t, "box", address => {
    const url = new URL(address), json = (body: string) => new Response(body, { headers: { "content-type": "application/json" } });
    if (url.pathname.endsWith("/me")) return Response.json({ id: "7", login: "ada" });
    asked.push(url.searchParams.get("stream_position")!);
    return json(asked.at(-1) === "1152922976252290886" ? '{"entries":[{"source":{"type":"file","id":"new","name":"new"}}],"next_stream_position":1152922976252290900}'
      : `{"entries":[],"next_stream_position":${asked.at(-1) === "now" ? "1152922976252290886" : "1152922976252290900"}}`);
  });
  const first = await source.pull();
  assert.deepEqual((await source.pull(later(first.cursor))).items.map(item => item.externalId), ["box-new"]);
  assert.deepEqual(asked, ["now", "1152922976252290886", "1152922976252290900"]);
});

test("a source given another account starts again there, and a renamed account keeps its place", async t => {
  let account = { account_id: "a", email: "first@example.test" };
  const asked: string[] = [];
  const source = await catalogSource(t, "dropbox", (url, init) => {
    if (url.endsWith("/get_current_account")) return Response.json(account);
    asked.push(url.endsWith("/continue") ? (JSON.parse(init.body) as { cursor: string }).cursor : "new");
    return asked.at(-1) === "place-b" || !account.account_id.startsWith("b") || asked.at(-1) === "new" ? Response.json({ cursor: `place-${account.account_id}`, has_more: false, entries: [] })
      : new Response("{}", { status: 400 });
  });
  const first = await source.pull();
  account = { account_id: "a", email: "renamed@example.test" };
  const renamed = await source.pull(later(first.cursor));
  account = { account_id: "b", email: "second@example.test" };
  const other = await source.pull(later(renamed.cursor));
  await source.pull(later(other.cursor));
  assert.deepEqual(asked, ["new", "place-a", "new", "place-b"]);
});

test("Dropbox and OneDrive are asked for pages the Host can carry, and an answer that is too large says so", async t => {
  const home = await catalogHome(t);
  const bodies: Array<{ limit?: number }> = [];
  home.answer((url, init) => {
    if (url.endsWith("/get_current_account")) return Response.json({ account_id: "a", email: "ada@example.test" });
    bodies.push(JSON.parse(init.body));
    return Response.json(url.endsWith("/get_latest_cursor") ? { cursor: "p1" } : { cursor: "p2", has_more: false, entries: [{ ".tag": "file", id: "f", name: "x".repeat(1_100_000) }] });
  });
  const dropbox = await home.source("dropbox"), first = await dropbox.pull();
  assert.equal(bodies[0]?.limit, 500);
  const large = await dropbox.sync({ cursor: later(first.cursor) });
  assert.ok(!large.ok);
  assert.equal(large.failure, "provider");
  assert.equal(large.action, "服务单次返回的内容超出可读取大小上限，本批次未导入。");

  home.answer(url => url.endsWith("/v1.0/me") ? Response.json({ id: "7", displayName: "Ada" }) : Response.json({ value: [], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/drive/root/delta?token=p1" }));
  await (await home.source("onedrive")).pull();
  const query = new URL(home.sent.at(-1)!).searchParams;
  assert.deepEqual([query.get("token"), query.get("$top")], ["latest", "200"]);
  assert.ok(query.get("$select")?.split(",").includes("lastModifiedDateTime"));
});

test("a ClickUp workspace whose pages are larger than one read is read in shorter stretches of time, none of it lost", async t => {
  const home = await catalogHome(t), now = whole(Date.now()), filler = "x".repeat(30_000);
  // A quiet month behind a busy evening: 100 tasks of either are three times what one read takes.
  const busy = (prefix: string, count: number, from: number, step: number): Row[] => Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}`, at: from + index * step }));
  let rows = busy("old", 120, now - 40 * 24 * HOUR, 5 * HOUR), asked = 0;
  home.answer(address => {
    const { pathname, searchParams: query } = new URL(address);
    if (pathname === "/api/v2/user") return Response.json({ user: { id: 7, username: "ada" } });
    if (pathname === "/api/v2/team") return Response.json({ teams: [{ id: "9" }] });
    asked++;
    const after = Number(query.get("date_updated_gt") ?? 0), until = Number(query.get("date_updated_lt") ?? Infinity), from = Number(query.get("page")) * 100;
    const kept = rows.filter(row => row.at > after && row.at < until).sort((a, b) => b.at - a.at);
    return Response.json({ tasks: kept.slice(from, from + 100).map(row => ({ id: row.id, name: row.id, date_updated: String(row.at), custom_fields: filler })), last_page: from + 100 >= kept.length });
  });
  const source = await home.source("clickup"), first = await source.pull();
  assert.ok(first.items.some(item => item.externalId === "clickup-old119"), "the first pull brings the newest task");

  const arrived = [...busy("day", 40, now - 12 * HOUR, 60_000), ...busy("evening", 230, now - 3 * HOUR, 1_000)];
  rows = [...rows, ...arrived];
  asked = 0;
  const second = await source.pull(later(first.cursor)), brought = new Set(second.items.map(item => item.externalId));
  assert.deepEqual(arrived.filter(row => !brought.has(`clickup-${row.id}`)).map(row => row.id), []);
  assert.ok(second.batches > 1, "each stretch is stored before the next is read");
  assert.ok(asked < 60, `${asked} requests`);
  asked = 0;
  assert.equal((await source.pull(later(second.cursor))).batches, 1);
  assert.equal(asked, 1, "with nothing new one page is enough again");

  // One task alone is more than a read takes: nothing shorter helps, and the page says so.
  rows = [{ id: "huge", at: now }];
  home.answer(address => address.endsWith("/user") ? Response.json({ user: { id: 7, username: "ada" } }) : address.endsWith("/team") ? Response.json({ teams: [{ id: "9" }] })
    : Number(new URL(address).searchParams.get("date_updated_lt") ?? Infinity) <= now ? Response.json({ tasks: [], last_page: true }) : Response.json({ tasks: [{ id: "huge", name: "x".repeat(1_100_000), date_updated: String(now) }], last_page: true }));
  const refused = await source.sync({ cursor: later(first.cursor) });
  assert.ok(!refused.ok);
  assert.equal(refused.failure, "provider");
  assert.equal(refused.action, "服务单次返回的内容超出可读取大小上限，本批次未导入。");
});

test("a Slack workspace larger than one rate limit is read on from the page it had reached", async t => {
  let allowed = 2;
  const asked: string[] = [];
  const source = await catalogSource(t, "slack", address => {
    const url = new URL(address);
    if (url.pathname.endsWith("/auth.test")) return Response.json({ ok: true, user: "ada", team_id: "T", user_id: "U" });
    if (!allowed--) { allowed = 0; return Response.json({ ok: false, error: "ratelimited" }, { status: 429, headers: { "retry-after": "30" } }); }
    const page = Number(url.searchParams.get("cursor") ?? 1);
    asked.push(String(page));
    return Response.json({ ok: true, channels: [{ id: `C${page}`, name: `c${page}` }], response_metadata: { next_cursor: page < 4 ? String(page + 1) : "" } });
  });
  const one = await source.sync();
  assert.ok(one.ok && one.more);
  const two = await source.sync({ cursor: one.cursor });
  assert.ok(two.ok && two.more);
  const limited = await source.sync({ cursor: two.cursor });
  assert.ok(!limited.ok && limited.failure === "rate_limited");
  allowed = 10;
  const rest = await source.pull(two.cursor);
  assert.deepEqual(rest.items.map(item => item.externalId), ["slack-C3", "slack-C4"]);
  assert.deepEqual(asked, ["1", "2", "3", "4"]);
});

test("a file dated in the future hides nothing, and an empty first pull is dated by the service", async t => {
  const now = whole(Date.now()), base = now - 72 * HOUR;
  let rows = [{ id: "future", at: now + 720 * HOUR }, { id: "old", at: base }], date = iso(now - 24 * HOUR);
  const home = await catalogHome(t);
  home.answer(address => {
    const url = new URL(address);
    if (url.pathname.endsWith("/about")) return Response.json({ user: { emailAddress: "ada@example.test", permissionId: "7" } });
    const from = Number(url.searchParams.get("pageToken") ?? 0), sorted = [...rows].sort((a, b) => b.at - a.at);
    return Response.json({ files: sorted.slice(from, from + 50).map(row => ({ id: row.id, name: row.id, modifiedTime: iso(row.at) })), ...(from + 50 < sorted.length ? { nextPageToken: String(from + 50) } : {}) },
      { headers: { date: new Date(date).toUTCString() } });
  });
  const drive = await home.source("google-drive"), first = await drive.pull();
  rows = [...rows, ...Array.from({ length: 120 }, (_, index) => ({ id: `n${index}`, at: now - 12 * HOUR + index * 1000 }))];
  date = iso(now);
  assert.equal((await drive.pull(later(first.cursor))).items.filter(item => item.externalId.startsWith("gdrive-n")).length, 120);

  // This computer is a day ahead of ClickUp.
  const after: string[] = [];
  home.answer(address => {
    const url = new URL(address);
    if (url.pathname.endsWith("/user")) return Response.json({ user: { id: 7, username: "ada" } });
    if (url.pathname.endsWith("/team")) return Response.json({ teams: [{ id: "9" }] });
    after.push(url.searchParams.get("date_updated_gt") ?? "");
    return Response.json({ tasks: [], last_page: true }, { headers: { date: new Date(now - 24 * HOUR).toUTCString() } });
  });
  const clickup = await home.source("clickup"), none = await clickup.pull();
  await clickup.pull(later(none.cursor));
  assert.deepEqual(after, ["", String(now - 24 * HOUR - 1)]);
});
