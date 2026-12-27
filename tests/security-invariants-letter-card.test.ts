import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { completeApiOAuth, startApiOAuth } from "@molis-ai/molis-work-service-connectors";
import { projectReviewDecisions } from "@molis-ai/molis-work-service-permissions";
import { connectionsProbe } from "./fixtures/connections-runtime.js";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { PAGE_LETTERS_HOME_TABLES } from "../apps/local-host/dist/page-letters-tables.js";
import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import { pageText } from "./fixtures/page-text.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

// S-plugin-letter-card (docs/system/security-invariants/S-plugin-letter-card.md), the Host's half: the trusted shell reads the person's mailboxes
// and sends the letter through `POST /api/host/plugin-page-letter` with the outer document's page header. What a plugin's own page can send
// never reaches it, and every refusal below asserts that nothing went to the mail service.
const PATH = "/api/host/plugin-page-letter", SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
const LETTER = { to: "terrace@venue.example", subject: "露台的两件事", text: "您好，想再确认两件事。" };

async function letters(t: TestContext) {
  const probe = connectionsProbe("letters");
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } });
  await homeIntegrationRegistry(f.home);
  const project = await f.project("Letters"), other = await f.project("Elsewhere"), prefix = `/projects/${project.project_id}`, origin = "http://127.0.0.1:4173";
  await f.host.inspectActions(person([], project.project_id), project.reference);
  const authorize = async (scopes: string[], connectionId?: string) => {
    const start = await startApiOAuth(f.home, { serviceId: "gmail", displayName: "Work", origin, ...(connectionId ? { connectionId, clientId: "", additionalScopes: scopes } : { clientId: "app", clientSecret: "secret" }) });
    const params = new URL(start.authorization_url).searchParams, scope = params.get("scope") ?? "";
    await completeApiOAuth(f.home, { origin, state: params.get("state")!, code: "code" }, async url => Response.json(String(url).endsWith("/token")
      ? { access_token: "access", refresh_token: "refresh", expires_in: 3600, scope } : { id: "work", sub: "work", email: "hello@riverside.example" }));
    return start.connection_id;
  };
  const sent: { url: string; body: string }[] = [];
  let reply: () => Response | Promise<Response> = () => Response.json({ id: "m", threadId: "t" });
  oauthNetwork(t, (url, init) => { sent.push({ url: String(url), body: init.body }); return reply(); });
  const opened = await f.request(prefix + "/api/host/plugin-pages", { method: "POST", body: { plugin_id: probe.id } });
  const page = (await opened.json() as { page_id: string }).page_id;
  const card = (body: unknown, headers: Record<string, string> = { "x-molis-context-page": page }, path = prefix + PATH, signal?: AbortSignal) => f.request(path, { method: "POST", headers, body, ...(signal ? { signal } : {}) });
  const read = async () => await (await card({ operation: "read" })).json() as { accounts: Record<string, string>[]; services: { service_id: string; title: string }[] };
  return { f, project, other, page, card, read, authorize, sent, answer: (next: () => Response | Promise<Response>) => { reply = next; } };
}
const codeOf = async (response: Response) => (JSON.parse(await response.text()) as { code?: string }).code;

test("S-plugin-letter-card the person's own send goes out once, from the account they chose, and what the service said is what the card is told", { timeout: 120_000 }, async t => {
  const c = await letters(t);
  assert.deepEqual((await c.read()).accounts, [], "no mailbox connected");
  assert.ok((await c.read()).services.some(service => service.service_id === "gmail"), "a mailbox that could be connected is named");
  const account = await c.authorize([]);
  const [mailbox] = (await c.read()).accounts;
  assert.deepEqual([mailbox!.account, mailbox!.capability_id], [account, "gmail.message.send"]);
  const { capability_id, provider_id } = mailbox!, send = { operation: "send", capability_id, provider_id, account, ...LETTER };
  assert.equal(await codeOf(await c.card(send)), "service.scope_required", "connected, but not yet allowed to send");
  assert.equal(c.sent.length, 0);
  await c.authorize([SEND_SCOPE], account);
  const done = await c.card(send);
  assert.deepEqual([done.status, await done.json()], [200, { sent: true }]);
  assert.equal(c.sent.length, 1);
  const [headers, content] = Buffer.from((JSON.parse(c.sent[0]!.body) as { raw: string }).raw, "base64url").toString().split("\r\n\r\n");
  assert.ok(headers!.includes("To: " + LETTER.to));
  assert.equal(Buffer.from(content!, "base64").toString(), LETTER.text);
  c.answer(() => Response.json({}, { status: 503 }));
  assert.equal(await codeOf(await c.card(send)), "actions.outcome_unknown", "a letter nobody confirmed is not called unsent");
});

test("S-plugin-letter-card a plugin page's own request, another project's path and any field more never reach the mail service", { timeout: 120_000 }, async t => {
  const c = await letters(t), account = await c.authorize([]);
  await c.authorize([SEND_SCOPE], account);
  const { capability_id, provider_id } = (await c.read()).accounts[0]!, send = { operation: "send", capability_id, provider_id, account, ...LETTER };
  // The frame's own bridge carries `x-molis-plugin-page`: neither it, nor both headers, nor none is the shell.
  for (const headers of [{}, { "x-molis-plugin-page": c.page }, { "x-molis-context-page": c.page, "x-molis-plugin-page": c.page }] as Record<string, string>[]) {
    for (const body of [send, { operation: "read" }]) assert.equal((await c.card(body, headers)).status, 403, JSON.stringify(headers));
  }
  assert.equal((await c.card(send, undefined, `/projects/${c.other.project_id}${PATH}`)).status, 403);
  for (const body of [null, [], { operation: "forward" }, { ...send, cc: "someone@else.example" }, { ...send, raw: "bypass" }, { ...send, to: ["a@b.example"] }, { ...send, to: " " }, { ...send, text: "\n" },
    { operation: "send", ...LETTER }, { operation: "read", account },
    // Only an action that sends letters: not another of the same service, nor any other the person could run.
    { ...send, capability_id: "gmail.message.search" }, { ...send, capability_id: "todo.items.create" }, { ...send, provider_id: "someone-else" }]) {
    assert.equal(await codeOf(await c.card(body)), "actions.input_invalid", JSON.stringify(body));
  }
  assert.equal(await codeOf(await c.card({ ...send, to: "a@b.example\r\nBcc: someone@else.example" })), "service.forbidden");
  assert.equal(c.sent.length, 0, "nothing was sent by any refused request");
});

test("S-plugin-letter-card a letter is kept before it leaves: leaving the page neither stops it nor loses what came of it, and nothing sends it again", { timeout: 120_000 }, async t => {
  const c = await letters(t), account = await c.authorize([]);
  await c.authorize([SEND_SCOPE], account);
  const { capability_id, provider_id } = (await c.read()).accounts[0]!, send = { operation: "send", capability_id, provider_id, account, ...LETTER };
  const decided = () => c.f.host.withProject(c.project.reference, ({ store }) => projectReviewDecisions(store.db, c.project.project_id).recent(10));
  const recent = async () => ((await c.read()) as unknown as { recent: { state: string; to: string; subject: string }[] }).recent.map(({ state, to, subject }) => [state, to, subject]);
  assert.deepEqual([await recent(), (await decided()).length], [[], 0]);

  // The page goes away while the mail service still holds the letter.
  let arrived = Promise.withResolvers<void>(), held = Promise.withResolvers<Response>();
  c.answer(() => { arrived.resolve(); return held.promise; });
  const leaving = new AbortController(), gone = c.card(send, undefined, undefined, leaving.signal).then(() => "answered", () => "left");
  await arrived.promise;
  leaving.abort();
  assert.equal(await gone, "left");
  assert.deepEqual(await recent(), [["sending", LETTER.to, LETTER.subject]]);
  assert.equal((await decided()).length, 1, "the person's press is on record before anything is known of the letter");
  held.resolve(Response.json({ id: "m", threadId: "t" }));
  for (const until = Date.now() + 10_000; (await recent())[0]![0] === "sending" && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(await recent(), [["sent", LETTER.to, LETTER.subject]]);
  assert.equal(c.sent.length, 1);

  // One whose answer never came is being checked, and stays so: it is not sent again by itself.
  c.answer(() => Response.json({}, { status: 503 }));
  assert.equal(await codeOf(await c.card(send)), "actions.outcome_unknown");
  assert.deepEqual((await recent()).map(([state]) => state), ["checking", "sent"]);
  assert.equal(c.sent.length, 2);
  // One that left and cannot be noted as sent now is not called unsent: it reads as one to check.
  withHomeDatabase(c.f.home, PAGE_LETTERS_HOME_TABLES, ({ writer }) => writer.exec("CREATE TRIGGER full BEFORE UPDATE ON page_letters WHEN NEW.state = 'sent' BEGIN SELECT RAISE(FAIL, 'disk full'); END"));
  c.answer(() => Response.json({ id: "m", threadId: "t" }));
  assert.equal((await c.card(send)).status, 200);
  assert.deepEqual([(await recent()).map(([state]) => state), c.sent.length], [["checking", "checking", "sent"], 3]);
  // One too long to be decided on is refused in words before anything is kept.
  assert.equal(await codeOf(await c.card({ ...send, text: "x".repeat(120_000) })), "actions.input_too_large");
  // One that was refused before it left was not sent, and says so by not being here.
  assert.equal(await codeOf(await c.card({ ...send, to: "a@b.example\r\nBcc: someone@else.example" })), "service.forbidden");
  assert.deepEqual([(await recent()).length, c.sent.length], [3, 3]);
  assert.deepEqual((await decided()).map(row => row.decision), ["send", "send", "send", "send"]);
});

// P2-13: pageLetter uses own.area.unread() as its single steady-time clock for letter-update and read() failures.
test("P2-13: pageLetter delegates letter-update and read() error steady gating to area.unread() without a parallel clock", async () => {
  const posted: unknown[] = [];
  const requests: Record<string, unknown>[] = [];
  const t = pageText("en");

  class StubNode {
    className = "";
    innerHTML = "";
    value = "";
    readOnly = false;
    textContent = "";
    dataset: Record<string, string> = {};
    attrs = new Map<string, string>();
    listeners = new Map<string, Array<(event: unknown) => void>>();
    children: StubNode[] = [];
    parent: StubNode | null = null;
    constructor(readonly tag: string) {}
    setAttribute(name: string, value: string) { this.attrs.set(name, value); }
    hasAttribute(name: string) { return this.attrs.has(name); }
    append(...nodes: StubNode[]) { for (const n of nodes) { n.parent = this; this.children.push(n); } }
    contains(other: unknown): boolean {
      for (let cur = other as StubNode | null; cur; cur = cur.parent) if (cur === this) return true;
      return false;
    }
    addEventListener(type: string, fn: (event: unknown) => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    dispatch(type: string, event: Record<string, unknown>) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
    }
    closest(selector: string): StubNode | null {
      for (let cur: StubNode | null = this; cur; cur = cur.parent) {
        if (selector === "[data-framed-control]" && cur.dataset.framedControl) return cur;
      }
      return null;
    }
    querySelector(selector: string): StubNode | null {
      if (selector === "[data-letter-foot]") return foot;
      if (selector === "[data-letter-note]") return noteEl;
      const m = /^\[data-letter="([^"]+)"\]$/.exec(selector);
      if (m) return fields[m[1]!] ?? null;
      return null;
    }
    focus() {}
  }

  const surface = new StubNode("section");
  const foot = new StubNode("footer");
  const noteEl = new StubNode("p");
  const sendBtn = new StubNode("button");
  sendBtn.dataset.framedControl = "send";
  const fields: Record<string, StubNode> = {
    to: new StubNode("textarea"),
    subject: new StubNode("input"),
    text: new StubNode("textarea"),
  };
  for (const [k, el] of Object.entries(fields)) { el.dataset.letter = k; surface.append(el); }
  foot.append(noteEl, sendBtn);
  surface.append(foot);

  let unreadCount = 0;
  let settled = true;
  let mountFn: ((s: StubNode) => void) | null = null;
  const area = {
    surface: null as StubNode | null,
    shown: true,
    height: 308,
    layout() {
      if (!area.surface && mountFn) {
        area.surface = surface;
        mountFn(surface);
      }
    },
    redraw(html: string) { surface.innerHTML = html; },
    unread() { unreadCount++; settled = false; },
    gate() { return settled ? null : { reason: "moved" as const }; },
    close() { area.surface = null; mountFn = null; },
  };

  let failNextRead = false;
  const molisWorkRequest = Object.assign(
    async (_url: string, init: { body: Record<string, unknown> }) => {
      requests.push(init.body);
      if (init.body.operation === "read") {
        if (failNextRead) { failNextRead = false; throw new Error("network down"); }
        return {
          accounts: [{ capability_id: "gmail.message.send", provider_id: "gmail", service_id: "gmail", account: "acc-1", label: "Work" }],
          recent: [],
          services: [{ service_id: "gmail", title: "Gmail" }],
        };
      }
      return { sent: true };
    },
    { show: (el: StubNode, _err: unknown, fallback?: string) => { el.textContent = fallback ?? ""; } },
  );

  const { pageLetter } = browserModule("plugin-frame/letter", {
    document: { activeElement: null },
    window: {},
    CSS: { escape: (s: string) => s },
    molisWorkRequest,
    t: { text: t },
  }) as {
    pageLetter(
      port: { postMessage(msg: unknown): void },
      scope: { alive: boolean; visible: boolean; own(fn: () => void): void },
      areas: { open(opts: { mount(s: StubNode): void }): typeof area },
      pageId: string,
      route: (path: string) => string,
      translate: typeof t,
      owner: string,
      trip: () => void,
    ): (msg: Record<string, unknown>) => void;
  };

  const receive = pageLetter(
    { postMessage: msg => posted.push(msg) },
    { alive: true, visible: true, own() {} },
    { open(opts) { mountFn = opts.mount; area.surface = null; return area; } },
    "page-1",
    p => p,
    t,
    "Todo",
    () => {},
  );

  // 1. Opening reads mailboxes and calls area.unread() once.
  receive({ type: "letter-open", id: 1, draft: { to: "a@b.example", subject: "Hello", text: "v0" } });
  receive({ type: "letter-layout", id: 1, box: { x: 0, y: 0, width: 500, height: 308 } });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(unreadCount, 1, "initial read() arms area.unread()");
  settled = true;

  // 2. letter-update delegates directly to area.unread() (no parallel clock) and refuses early Send with just-changed.
  receive({ type: "letter-update", id: 1, draft: { subject: "Hello", text: "v1" } });
  assert.equal(unreadCount, 2, "letter-update calls area.unread()");
  assert.equal(fields.text!.value, "v1");
  surface.dispatch("click", { isTrusted: true, target: sendBtn, preventDefault() {} });
  assert.ok(foot.innerHTML.includes(t("workbench.letter-card.just-changed")), "early press after letter-update says just-changed");
  assert.equal(requests.filter(r => r.operation === "send").length, 0, "early press sends nothing");

  // 3. Layout move clears justChanged so a move refusal says just-moved-press-again.
  receive({ type: "letter-layout", id: 1, box: { x: 10, y: 20, width: 500, height: 308 } });
  settled = false;
  surface.dispatch("click", { isTrusted: true, target: sendBtn, preventDefault() {} });
  assert.ok(foot.innerHTML.includes(t("common.connection-need.just-moved-press-again")), "move refusal uses just-moved-press-again");

  // 4. User editing subject/text marks written=true and ignores subsequent letter-update (no extra area.unread()).
  fields.text!.value = "person's words";
  surface.dispatch("input", { target: fields.text });
  const unreadBeforeIgnored = unreadCount;
  receive({ type: "letter-update", id: 1, draft: { subject: "Hijack", text: "hijack" } });
  assert.equal(unreadCount, unreadBeforeIgnored, "ignored letter-update after user edit does not call area.unread()");
  assert.equal(fields.text!.value, "person's words");

  // 5. Once area settles, pressing Send delivers the letter.
  settled = true;
  surface.dispatch("click", { isTrusted: true, target: sendBtn, preventDefault() {} });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(requests.filter(r => r.operation === "send").length, 1, "settled press sends the letter");

  // 6. A failed mailbox read() also arms area.unread() so Send-again cannot be clicked immediately.
  failNextRead = true;
  const unreadBeforeFail = unreadCount;
  receive({ type: "letter-open", id: 2, draft: { to: "a@b.example", subject: "Retry", text: "body" } });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(unreadCount, unreadBeforeFail + 1, "failed read() calls area.unread()");
  assert.equal(settled, false, "area is marked unready after failed read()");
});
