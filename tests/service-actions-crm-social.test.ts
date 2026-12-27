import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { completeApiOAuth, startApiOAuth, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { oauthNetwork, type OAuthNetworkAnswer } from "./fixtures/oauth-network.js";
import { openTestHome } from "./fixtures/test-home.js";

async function setup(t: TestContext, serviceId: string, answer: OAuthNetworkAnswer) {
  const { home, origin, host, createProject } = await openTestHome(t);
  await homeIntegrationRegistry(home);
  const project = await createProject(serviceId);
  const person = await host.localPersonContext(project.reference);
  const client = host.actionClient(project.reference);
  const catalog = await client.discover(person);
  const sent = oauthNetwork(t, answer);
  const token = () => withConnectorConnections(home, store => store.createToken({
    serviceId, displayName: "Work", token: "private-test-token",
  })).connection_id;
  const cli = () => withConnectorConnections(home, store => store.saveCli({
    serviceId, displayName: "Local", externalId: "local", accountLabel: "CLI",
  })).connection_id;
  const call = (capability_id: string, fields: unknown) => {
    const row = catalog.find(item => item.capability_id === capability_id);
    assert.ok(row?.availability.available, capability_id);
    return client.invoke(person, { capability_id, provider_id: row.provider.provider_id }, fields);
  };
  async function authorize(identity: object, upgrade?: { connectionId: string; additionalScopes: string[] }) {
    const start = await startApiOAuth(home, { serviceId, displayName: "Work", origin,
      ...(upgrade ? { ...upgrade, clientId: "" } : { clientId: "test-id", clientSecret: "private-app-key" }) });
    const params = new URL(start.authorization_url).searchParams;
    await completeApiOAuth(home, { origin, state: params.get("state")!, code: "valid-code" }, async (_url, init) =>
      init?.method === "POST" ? Response.json({ access_token: "private-test-access", scope: params.get("scope"),
        ...(serviceId === "salesforce" ? { instance_url: "https://acme.my.salesforce.com" } : {}) }) : Response.json(identity));
    return start.connection_id;
  }
  return { sent, token, cli, call, authorize };
}

test("Salesforce uses the selected instance, searches and saves exactly the reviewed CRM record", async t => {
  const Id = "001000000000001AAA";
  const row = { Id, Name: "A & B" };
  const other = "001000000000002AAA";
  const writes: unknown[] = [];
  let statusCode: string | undefined;
  const { call, authorize, sent } = await setup(t, "salesforce", (url, init) => {
    const target = new URL(url);
    assert.equal(target.origin, "https://acme.my.salesforce.com");
    if (target.pathname.endsWith("/parameterizedSearch/")) {
      assert.equal(target.searchParams.get("q"), row.Name);
      assert.equal(target.searchParams.get("sobject"), "Account");
      return Response.json({ searchRecords: [row] });
    }
    if (init.method === "GET" && target.pathname.includes("/Account/")) return Response.json(row);
    assert.equal(target.pathname, "/services/data/v60.0/composite/sobjects");
    writes.push([init.method, JSON.parse(init.body)]);
    return Response.json([statusCode ? { id: null, success: false, errors: [{ statusCode }] } : { id: Id, success: true, errors: [] }]);
  });
  const account = await authorize({ organization_id: "org", user_id: "u1", preferred_username: "ada" });
  assert.deepEqual(await call("salesforce.record.search", { object: "Account", query: row.Name, fields: ["Name"] }),
    { items: [row], next_cursor: null, more: false });
  assert.deepEqual(await call("salesforce.record.read", { object: "Account", id: Id }), row);
  const record = { attributes: { type: "Account" }, Name: "A  B\n原文" };
  const create = { records: [record] }, change = { records: [{ ...record, Id, Name: "New" }] };
  await assert.rejects(call("salesforce.record.create", { records: [{ attributes: { type: "Payment" } }] }), { code: "actions.input_invalid" });
  assert.equal(sent.length, 2);
  assert.deepEqual(await call("salesforce.record.create", { ...create, account }), { id: Id });
  assert.deepEqual(await call("salesforce.record.update", change), { id: Id });
  assert.deepEqual(writes, [["POST", create], ["PATCH", change]]);
  statusCode = "INVALID_FIELD";
  await assert.rejects(call("salesforce.record.update", change), { code: "service.invalid" });
  statusCode = "UNKNOWN_EXCEPTION";
  await assert.rejects(call("salesforce.record.update", change), { code: "actions.outcome_unknown" });
  assert.equal(writes.length, 4);
  statusCode = undefined;
  assert.deepEqual(await call("salesforce.record.read", { object: "Account", id: Id.slice(0, 15) }), row);
  await assert.rejects(call("salesforce.record.read", { object: "Account", id: other }), { code: "service.upstream" });
  await assert.rejects(call("salesforce.record.update", { records: [{ ...record, Id: other }] }), { code: "actions.outcome_unknown" });
  assert.equal(writes.length, 5, "never repeat the write when the ID in its receipt differs");
});

test("HubSpot keeps grants separate by object and checks the update receipt", async t => {
  const identity = { portalId: 2519445 };
  const contact = { id: "87", properties: { email: "ada@example.org" } };
  const writes: unknown[] = [];
  const query = "Ada & 中文";
  let status = "COMPLETE";
  const { call, authorize, sent } = await setup(t, "hubspot", (url, init) => {
    const path = new URL(url).pathname;
    if (init.method === "GET") {
      assert.ok(["/crm/objects/2026-09/contacts/87", "/crm/objects/2026-09/contacts/88"].includes(path));
      return Response.json({ ...contact, archived: false });
    }
    assert.equal(init.method, "POST");
    if (path.endsWith("/search")) {
      assert.equal(path, "/crm/objects/2026-09/contacts/search");
      const body = JSON.parse(init.body);
      const properties = ["firstname", "lastname", "email"];
      assert.deepEqual(body.properties, properties);
      assert.deepEqual(body, { query, properties, ...(body.after && { after: "10" }) });
      if (body.after === "10") return Response.json({ total: 11, results: [{ id: contact.id, properties: { ...contact.properties, notes: "unrequested" } }] });
      assert.equal(body.after, undefined);
      return Response.json({ total: 11, results: [contact], paging: { next: { after: "10" } } });
    }
    writes.push([path, JSON.parse(init.body)]);
    return Response.json(path.endsWith("/batch/update") ? { status, results: [{ id: "19" }] } : { id: "19" });
  });
  const connectionId = await authorize(identity);
  assert.deepEqual(await call("hubspot.contact.read", { id: "87" }), contact);
  const create = { properties: { dealname: "New  deal", dealstage: "qualifiedtobuy" } };
  await assert.rejects(call("hubspot.deal.create", create), { code: "service.scope_required" });
  assert.equal(await authorize(identity, { connectionId, additionalScopes: ["crm.objects.deals.write"] }), connectionId);
  await assert.rejects(call("hubspot.company.create", { properties: { name: "Company" } }), { code: "service.scope_required" });
  await assert.rejects(call("hubspot.deal.search", { query }), { code: "service.scope_required" });
  assert.equal(sent.length, 1);
  const page = await call("hubspot.contact.search", { query }) as { next_cursor: string };
  assert.deepEqual(await call("hubspot.contact.search", { query, cursor: page.next_cursor }),
    { items: [contact], next_cursor: null, more: false, total: 11 });
  assert.deepEqual(await call("hubspot.deal.create", create), { id: "19" });
  const update = { inputs: [{ id: "19", properties: { dealname: "Renewal" } }] };
  assert.deepEqual(await call("hubspot.deal.update", update), { id: "19" });
  status = "PENDING";
  await assert.rejects(call("hubspot.deal.update", update), { code: "actions.outcome_unknown" });
  assert.deepEqual(writes, [["/crm/objects/2026-09/deals", create], ["/crm/objects/2026-09/deals/batch/update", update],
    ["/crm/objects/2026-09/deals/batch/update", update]]);
  await assert.rejects(call("hubspot.contact.read", { id: "88" }), { code: "service.upstream" });
});

test("X reads long posts, binds pagination and sends the approved reply once", async t => {
  const identity = { data: { id: "123", username: "ada" } };
  const text = "a  b\n".repeat(1000);
  const data = { id: "17", text: "a", note_tweet: { text } };
  const writes: unknown[] = [];
  const { call, authorize, sent, cli } = await setup(t, "x", (url, init) => {
    const target = new URL(url);
    if (init.method === "POST") {
      assert.equal(url, "https://api.x.com/2/tweets");
      writes.push(JSON.parse(init.body));
      return Response.json({ data: { id: "18" } }, { status: 201 });
    }
    assert.equal(target.searchParams.get("tweet.fields"), "note_tweet");
    if (target.pathname === "/2/tweets/17") return Response.json({ data });
    if (target.pathname === "/2/tweets/12" || target.pathname === "/2/tweets/13") return Response.json({ data: { ...data, edit_history_tweet_ids: ["12", "17"] } });
    assert.equal(target.pathname, "/2/tweets/search/recent");
    return Response.json(target.searchParams.get("next_token") === "next&value" ? { meta: { result_count: 0 } }
      : { data: [{ ...data, edit_history_tweet_ids: ["12", "17"] }], meta: { result_count: 1, next_token: "next&value" } });
  });
  const input = { text: "是的。\n  Let's go!", reply: { in_reply_to_tweet_id: "17" } };
  await assert.rejects(call("x.post.publish", { account: cli(), ...input }), { code: "service.method_unsupported" });
  const connectionId = await authorize(identity);
  await assert.rejects(call("x.post.publish", input), { code: "service.scope_required" });
  assert.deepEqual(sent, []);
  assert.deepEqual(await call("x.post.read", { id: "17" }), { id: "17", text });
  assert.deepEqual(await call("x.post.read", { id: "12" }), { id: "17", text });
  await assert.rejects(call("x.post.read", { id: "13" }), { code: "service.upstream" });
  const query = "from:ada";
  const page = await call("x.post.search", { query }) as { next_cursor: string; items: unknown[] };
  assert.deepEqual(page.items, [{ id: "17", text, first_id: "12" }], "an edited post keeps the id it was first published with");
  assert.deepEqual(await call("x.post.search", { query, cursor: page.next_cursor }), { items: [], next_cursor: null });
  await authorize(identity, { connectionId, additionalScopes: ["tweet.write"] });
  assert.deepEqual(await call("x.post.publish", input), { id: "18" });
  assert.deepEqual(writes, [input]);
});

test("Stripe pages payments without exposing private fields, and filters customers and invoices", async t => {
  const payment = { id: "pi_1", customer: "cus_1", status: "succeeded", amount: 500, amount_received: 500, currency: "usd" };
  const customer = { id: "cus_1", name: null, email: "a+b@example.org" };
  const invoice = { id: "in_1", number: null, customer: "cus_1", status: "paid", amount_due: 500, amount_paid: 500, currency: "usd" };
  const { call, token } = await setup(t, "stripe", (url, init) => {
    assert.equal(init.method, "GET");
    const target = new URL(url);
    if (target.pathname === "/v1/customers") {
      assert.equal(target.searchParams.get("email"), customer.email);
      return Response.json({ data: [customer], has_more: false });
    }
    assert.equal(target.searchParams.get("customer"), "cus_1");
    if (target.pathname === "/v1/invoices") return Response.json({ data: [invoice], has_more: false });
    assert.equal(target.pathname, "/v1/payment_intents");
    return Response.json(target.searchParams.get("starting_after") === "pi_1" ? { data: [], has_more: false }
      : { data: [{ ...payment, client_secret: "never-return" }], has_more: true });
  });
  token();
  assert.deepEqual(await call("stripe.customer.list", { email: customer.email }), { items: [customer], next_cursor: null });
  assert.deepEqual(await call("stripe.invoice.list", { customer: customer.id }), { items: [invoice], next_cursor: null });
  const page = await call("stripe.payment.list", { customer: customer.id }) as { items: unknown[]; next_cursor: string };
  assert.deepEqual(page.items, [payment]);
  assert.deepEqual(await call("stripe.payment.list", { customer: customer.id, cursor: page.next_cursor }), { items: [], next_cursor: null });
});

test("Intercom reads conversations and contacts and sends replies and state changes to the chosen conversation", async t => {
  const writes: unknown[] = [];
  const { call, token } = await setup(t, "intercom", (url, init) => {
    assert.equal(init.headers["intercom-version"], "2.13");
    const target = new URL(url);
    if (init.method === "POST") {
      const content = JSON.parse(init.body);
      writes.push([target.pathname, content]);
      return Response.json({ id: "42", state: content.message_type === "close" ? "closed" : "open" });
    }
    if (target.pathname === "/conversations/42" || target.pathname === "/conversations/43") return Response.json({ id: "42", state: "open",
      source: { type: "conversation", subject: "", body: "Question" },
      conversation_parts: { total_count: 501, conversation_parts: [{ id: "2", part_type: "comment", body: "Answer" }] } });
    assert.equal(target.pathname, "/contacts");
    return Response.json(target.searchParams.get("starting_after") === "xyz" ? { data: [], pages: {} }
      : { data: [{ id: "9", name: "Ada", email: null }], pages: { next: { starting_after: "xyz" } } });
  });
  token();
  assert.deepEqual(await call("intercom.conversation.read", { id: "42" }), { id: "42", state: "open", subject: "", body: "Question",
    parts: [{ id: "2", type: "comment", body: "Answer" }], incomplete: true });
  await assert.rejects(call("intercom.conversation.read", { id: "43" }), { code: "service.upstream" });
  const page = await call("intercom.contact.list", {}) as { items: unknown[]; next_cursor: string };
  assert.deepEqual(page.items, [{ id: "9", name: "Ada", email: null }]);
  assert.deepEqual(await call("intercom.contact.list", { cursor: page.next_cursor }), { items: [], next_cursor: null });
  const reply = { type: "admin", admin_id: "7", message_type: "comment", body: "你好！  Thank you.\nAda" };
  const close = { type: "admin", admin_id: "7", message_type: "close" };
  const reopen = { type: "admin", admin_id: "7", message_type: "open" };
  assert.deepEqual(await call("intercom.conversation.reply", { id: "42", ...reply }), { id: "42", state: "open" });
  assert.deepEqual(await call("intercom.conversation.close", { id: "42", ...close }), { id: "42", state: "closed" });
  assert.deepEqual(await call("intercom.conversation.reopen", { id: "42", ...reopen }), { id: "42", state: "open" });
  assert.deepEqual(writes, [["/conversations/42/reply", reply], ["/conversations/42/parts", close], ["/conversations/42/parts", reopen]]);
});

test("LinkedIn returns the post URN, distinguishes a missing grant and never repeats an uncertain post", async t => {
  const input = { author: "urn:li:person:abc", commentary: "新消息  Hello!\nAda", visibility: "PUBLIC",
    lifecycleState: "PUBLISHED", distribution: { feedDistribution: "MAIN_FEED" } };
  const id = "urn:li:share:123";
  let posted = input.commentary;
  let response = new Response(null, { status: 201, headers: { "x-restli-id": id } });
  const { call, token, sent } = await setup(t, "linkedin", (url, init) => {
    assert.equal(url, "https://api.linkedin.com/rest/posts");
    assert.equal(init.method, "POST");
    assert.equal(init.headers["linkedin-version"], "202608");
    assert.equal(init.headers["x-restli-protocol-version"], "2.0.0");
    assert.deepEqual(JSON.parse(init.body), { ...input, commentary: posted });
    return response;
  });
  token();
  assert.deepEqual(await call("linkedin.post.publish", input), { id });
  response = new Response(null, { status: 403, headers: { "www-authenticate": 'Bearer error="insufficient_scope"' } });
  await assert.rejects(call("linkedin.post.publish", input), { code: "service.scope_required" });
  response = new Response(null, { status: 429 });
  await assert.rejects(call("linkedin.post.publish", input), { code: "service.rate_limited" });
  response = new Response(null, { status: 201 });
  await assert.rejects(call("linkedin.post.publish", input), { code: "actions.outcome_unknown" });
  assert.equal(sent.length, 4);

  // LinkedIn reads these characters as markup; unescaped, "(beta)" cuts the post off there. The person's words arrive as they stand.
  const commentary = "Release 2.0 (beta) \\o/ #opensource #3 # alone a_b *new* ~50% <x> [y] {z} | me@example.test";
  posted = "Release 2.0 \\(beta\\) \\\\o/ #opensource #3 \\# alone a\\_b \\*new\\* \\~50% \\<x\\> \\[y\\] \\{z\\} \\| me\\@example.test";
  response = new Response(null, { status: 201, headers: { "x-restli-id": id } });
  assert.deepEqual(await call("linkedin.post.publish", { ...input, commentary }), { id });
});

test("Intercom searches with a structured filter and takes only the cursor from the next page", async t => {
  const query = { field: "source.body", operator: "=", value: "support" };
  const { call, token, sent } = await setup(t, "intercom", (url, init) => {
    assert.equal(url, "https://api.intercom.io/conversations/search");
    assert.equal(init.method, "POST");
    const body = JSON.parse(init.body);
    if (body.pagination) {
      assert.deepEqual(body, { query, pagination: { starting_after: "two" } });
      return Response.json({ conversations: [], pages: {} });
    }
    assert.deepEqual(body, { query });
    return Response.json({ conversations: [{ id: "1", state: "open", source: { type: "chat", subject: "Question" } }],
      pages: { next: { starting_after: "two", url: "https://other.example/next" } } });
  });
  token();
  const action = "intercom.conversation.search";
  await assert.rejects(call(action, { query: "mutation { write }" }), { code: "actions.input_invalid" });
  assert.deepEqual(sent, []);
  const first = await call(action, { query }) as { items: unknown[]; next_cursor: string };
  assert.deepEqual(first.items, [{ id: "1", state: "open", subject: "Question" }]);
  assert.deepEqual(await call(action, { query, cursor: first.next_cursor }), { items: [], next_cursor: null });
});
