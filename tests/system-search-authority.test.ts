import { bindSearchEntriesHandler } from "@molis-ai/molis-work-plugin-sdk";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { defineSearchEntriesAction, defineSubjectContextAction, subjectContext,
  type ActionDefinition, type ActionExecutionContext, type SearchEntry } from "@molis-ai/molis-work-contracts/platform/actions";
import { SEARCH_PROVIDER_ID, searchActions, type SearchQueryResponse } from "@molis-ai/molis-work-contracts/services/search";
import { PROJECT_GUIDANCE_READ_PERMISSION } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { serveTestHost } from "./fixtures/test-home.js";

const marker = "ACA005ORIGINALAUTHORITYBODY";
// PG-007 (RAC-338): indexing reads as the person, so this Host-registered fixture must use a provider the person holds permissions
// over. MCP still receives the exact original grants below; no installation grant or search-revocation assertion is bypassed.
const providerId = "platform";

async function fixture(t: TestContext, defaultOpen = false) {
  const directory = await mkdtemp(join(tmpdir(), "aca005-search-home-"));
  const authorityWaiting = Promise.withResolvers<void>();
  const authorityReleased = Promise.withResolvers<void>();
  let release = () => {};
  let hold = false;
  const unblock = () => { hold = false; const answer = release; release = () => {}; answer(); };
  const releaseAll = () => { unblock(); authorityReleased.resolve(); };
  const disposers: (() => void)[] = [];
  const sdk = new Client({ name: "search-authority-test", version: "1" });
  let closeHome: (() => Promise<void>) | undefined;
  let closeHost: (() => Promise<void>) | undefined;
  let closeOwner: (() => Promise<void>) | undefined;
  t.signal.addEventListener("abort", releaseAll, { once: true });
  t.after(async () => {
    releaseAll();
    t.signal.removeEventListener("abort", releaseAll);
    const failures: unknown[] = [];
    for (const close of [() => sdk.close(), ...disposers, closeHome, closeHost, closeOwner]) {
      try { await close?.(); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, "Search authority fixture cleanup failed");
    await rm(directory, { recursive: true, force: true });
  });
  let acceptedCallId: string | undefined;
  const host = new class extends MolisWorkLocalHost {
    override async inspectPreparedActionMetadata(...args: Parameters<MolisWorkLocalHost["inspectPreparedActionMetadata"]>) {
      // The query may exhaust its indexing budget before both settings requests finish.
      // Hold only this accepted invocation's real authority recheck; settings have no call_id.
      if (acceptedCallId && args[0].call_id === acceptedCallId) {
        authorityWaiting.resolve();
        await authorityReleased.promise;
      }
      return super.inspectPreparedActionMetadata(...args);
    }
  }({ homeDirectory: directory, completeText: null });
  closeHost = () => host.close();
  const home = { ...await serveTestHost(null, { home: directory, host }), host };
  closeHome = home.close;
  const project = await home.createProject("Original search authority");
  // In the defaultOpen cases only the space switch grants the source actions (BLIND-14). A nonempty permission keeps them individually revocable (§5.6).
  // A3 gives a Host-registered source the person's platform read permission. Form's read belongs to its installation.
  const permissions = [PROJECT_GUIDANCE_READ_PERMISSION];
  const entries = defineSearchEntriesAction("fixture.search.entries", [{ kind: "authority_note", title: "Note", surface: "fixture" },
    { kind: "unrelated_note", title: "Other kind", surface: "fixture" }], "HTTP notes", permissions);
  const reader = defineSubjectContextAction("fixture.search.reader", "authority_note", "Read note", permissions);
  const unrelatedReader = defineSubjectContextAction("fixture.search.other-reader", "unrelated_note", "Read another kind", permissions);
  const peer: ActionDefinition = { capability_id: "fixture.search.peer", operation: "command", action: {
    title: "Independent grant", description: "Shares permissions without authority over this note", kind: "operation", effect: "local_write", scope: "project",
    audiences: ["user", "mcp"], permissions, subject_kinds: [],
    input_schema: { type: "object" }, output_schema: { type: "boolean" },
  } };
  const entered = Promise.withResolvers<void>();
  const accepted = Promise.withResolvers<void>();
  const clientId = "runtime:search-authority";
  let queryArmed = false;
  const data: SearchEntry[] = [{ subject: { kind: "authority_note", id: "one" }, revision: "1", title: "An owner's note",
    summary: "Listing metadata contains no body marker", updated_at: null, content: "context", open: { surface: "fixture", id: "one" } }];
  const owner = createServer((_request, response) => {
    const answer = () => { response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(data)); };
    if (!hold) { answer(); return; }
    hold = false;
    release = answer;
    entered.resolve();
  });
  closeOwner = async () => {
    owner.closeAllConnections();
    if (owner.listening) await new Promise<void>((resolve, reject) => owner.close(error => error ? reject(error) : resolve()));
  };
  await new Promise<void>(resolve => owner.listen(0, "127.0.0.1", resolve));
  const address = owner.address(); assert.ok(address && typeof address === "object");
  const ownerUrl = `http://127.0.0.1:${address.port}/entries`;
  const dispose = home.host.actionRegistry(project.reference).registerProvider({ provider: {
    provider_id: providerId, plugin_id: providerId, title: "HTTP owner", kind: "plugin", project_id: project.project_id,
  }, availability: caller => {
    const running = (caller as Partial<ActionExecutionContext>).current_action;
    // Observe the real query handler, not MCP's earlier catalog request or the owner's background refresh.
    if (queryArmed && caller.actor_id === clientId && caller.project_id === project.project_id && caller.audience === "mcp"
      && caller.call_id && running?.capability_id === searchActions.query.capability_id && running.provider_id === SEARCH_PROVIDER_ID) {
      acceptedCallId ??= caller.call_id;
      accepted.resolve();
    }
    return { available: true };
  }, definitions: [entries, reader, unrelatedReader, peer], handlers: [
    bindSearchEntriesHandler(entries, async () => {
      const response = await fetch(ownerUrl);
      assert.equal(response.status, 200);
      return await response.json() as SearchEntry[];
    }),
    { ...reader, handle: (_caller, input) => subjectContext({ subject: { kind: "authority_note", id: String((input as { subject_id: unknown }).subject_id) },
      revision: "1", title: "An owner's note", content: marker, open: { surface: "fixture", id: "one" } }) },
    { ...unrelatedReader, handle: (_caller, input) => subjectContext({ subject: { kind: "unrelated_note", id: String((input as { subject_id: unknown }).subject_id) },
      revision: "1", title: "Another kind", content: "unrelated" }) },
    { ...peer, handle: () => true },
  ] });
  disposers.push(dispose);
  const withCatalog = host.ensureWebCatalog(home.home, openMolisWorkProjectCatalog).withCatalog;
  await withCatalog({ homeDirectory: home.home }, catalog => catalog.bindRuntimeContext({
    context: { runtime_id: "search-authority", stable_work_context_id: "search-authority-session", host_declares_stable: true },
    project_id: project.project_id, actor_id: "user",
  }));
  const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx",
    fileURLToPath(new URL("../apps/desktop/launchers/mcp/server.ts", import.meta.url))], env: {
      ...Object.fromEntries(Object.entries(process.env).filter((pair): pair is [string, string] => pair[1] !== undefined)),
      MOLIS_WORK_HOME: home.home, MOLIS_WORK_RUNTIME_ID: "search-authority", MOLIS_WORK_WEB_URL: home.origin,
      MOLIS_WORK_WORK_CONTEXT_ID: "search-authority-session", MOLIS_WORK_WORK_CONTEXT_STABLE: "true",
    }, stderr: "pipe" });
  await sdk.connect(transport);
  const views = await home.inspect(clientId, project.project_id);
  const view = (definition: ActionDefinition) => {
    const found = views.find(item => item.capability_id === definition.capability_id);
    assert.ok(found); return found;
  };
  await home.grant(clientId, null, [view(searchActions.query)]);
  await home.grant(clientId, project.project_id, [view(peer), ...(defaultOpen ? [] : [view(entries), view(reader), view(unrelatedReader)])]);
  const input = { query: marker, plugins: [providerId], kinds: ["authority_note"], scope: "project" as const };
  const tool = molisWorkActionToolName({ ...searchActions.query, provider_id: view(searchActions.query).provider.provider_id });
  const ask = () => sdk.callTool({ name: tool, arguments: input });
  const positive = await ask();
  assert.equal(hits(positive).length, 1, "ACA005-01: the same real MCP path is authorized before revocation");
  assert.ok(JSON.stringify(positive).includes(marker));
  const addReader = async () => {
    const next = defineSubjectContextAction("fixture.search.new-reader", "authority_note", "Another original reader", permissions);
    disposers.push(home.host.actionRegistry(project.reference).registerProvider({ provider: {
      provider_id: providerId, plugin_id: providerId, title: "HTTP owner", kind: "plugin",
    }, definitions: [next], handlers: [{ ...next, handle: (_caller, value) => subjectContext({
      subject: { kind: "authority_note", id: String((value as { subject_id: unknown }).subject_id) }, revision: "1", title: "An owner's note", content: marker,
    }) }] }));
    const accepted = (await home.inspect(clientId, project.project_id)).find(item => item.capability_id === next.capability_id);
    assert.ok(accepted); await home.grant(clientId, project.project_id, [accepted]);
  };
  return { home, project, entries, reader, unrelatedReader, peer, clientId, entered: entered.promise, accepted: accepted.promise,
    authorityWaiting: authorityWaiting.promise, releaseOwner: unblock, release: releaseAll, addReader,
    ask, refresh: async () => {
      // A completed provider command marks its sources dirty; background knowledge refresh may have renewed their age.
      await home.host.actionClient(project.reference).invoke(await home.host.localPersonContext(project.reference), { ...peer, provider_id: providerId }, {});
      hold = true;
      queryArmed = true;
    },
    ownerQuery: () => home.web.post<SearchQueryResponse>(`/projects/${project.project_id}/api/search/query`, input),
    grant: (actions: ActionDefinition[]) => home.grant(clientId, project.project_id, actions.map(view)),
    revoke: (actions: ActionDefinition[]) => home.revoke(clientId, project.project_id, actions.map(view)),
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
async function duringOwnerWait(f: Fixture, change: () => Promise<unknown>) {
  await f.refresh();
  let finished = false;
  const pending = f.ask().finally(() => { finished = true; });
  try {
    await Promise.race([Promise.all([f.accepted, f.entered]), pending.then(() => { throw new Error("Query answered before its handler and owner's HTTP wait were both observed"); })]);
    assert.equal(finished, false, "the real owner's HTTP fetch is still pending");
    await change();
    assert.equal(finished, false, "the product settings request completed before the same query answered");
    f.releaseOwner();
    await f.authorityWaiting;
    assert.equal(finished, false, "the same query is waiting at its real authority recheck");
    f.release();
    return await pending;
  } finally { f.release(); }
}

function hits(result: Awaited<ReturnType<Client["callTool"]>>) {
  assert.equal(result.isError, false, JSON.stringify(result));
  return (result.structuredContent as SearchQueryResponse).hits;
}

function noDisclosure(result: Awaited<ReturnType<Client["callTool"]>>) {
  assert.equal(JSON.stringify(result).includes(marker), false, "no body marker escapes through text or structured MCP content");
  if (result.isError) assert.match(JSON.stringify(result), /mcp\.action_revoked/);
  else assert.deepEqual(hits(result), [], "no revoked hit or locator is disclosed");
}

for (const target of ["entries", "reader"] as const) for (const regrant of [false, true]) {
  test(`ACA005-02/03/07 real stdio MCP ${target} ${regrant ? "same-value regrant cannot revive the old query" : "revocation stops the pending query"}`,
    { timeout: 30_000 }, async t => {
      const f = await fixture(t);
      const result = await duringOwnerWait(f, async () => {
        await f.revoke([f[target]]);
        if (regrant) await f.grant([f[target]]);
      });
      assert.equal((await f.ownerQuery()).hits.length, 1, "ACA005-01: the owner's indexed note was not deleted");
      assert.equal(hits(await f.ask()).length, regrant ? 1 : 0, "a fresh request uses only its new current authorization");
      const access = await f.home.web.get<{ entries: { capability_id: string; status: string }[] }>(`/api/settings/mcp/actions?client_id=${f.clientId}&project_id=${f.project.project_id}`);
      assert.ok(access.entries.some(entry => entry.capability_id === f.peer.capability_id && entry.status === "enabled"), "the peer keeps the same permissions");
      noDisclosure(result);
    });
}

for (const change of ["none", "unrelated", "unrelated-reader", "idempotent"] as const) {
  test(`ACA005-01/04 real stdio MCP legal pending query survives ${change} grant edit`, { timeout: 30_000 }, async t => {
    const f = await fixture(t);
    const result = await duringOwnerWait(f, () => change === "unrelated" ? f.revoke([f.peer])
      : change === "unrelated-reader" ? f.revoke([f.unrelatedReader])
      : change === "idempotent" ? f.grant([f.entries, f.reader]) : Promise.resolve());
    assert.equal(hits(result).length, 1);
    assert.ok(JSON.stringify(result).includes(marker));
    assert.equal((await f.ownerQuery()).hits.length, 1);
  });
}

test("ACA005-03 a newly registered and granted reader cannot replace this query's revoked reader", { timeout: 30_000 }, async t => {
  const f = await fixture(t);
  const result = await duringOwnerWait(f, async () => { await f.revoke([f.reader]); await f.addReader(); });
  noDisclosure(result);
  assert.equal(hits(await f.ask()).length, 1, "the new invocation may use its new reader grant");
  assert.equal((await f.ownerQuery()).hits.length, 1);
});

test("ACA005-03/04 another reader granted before acceptance keeps the pending query legitimate", { timeout: 30_000 }, async t => {
  const f = await fixture(t); await f.addReader();
  const result = await duringOwnerWait(f, () => f.revoke([f.reader]));
  assert.equal(hits(result).length, 1);
  assert.ok(JSON.stringify(result).includes(marker));
  assert.equal((await f.ownerQuery()).hits.length, 1);
});

for (const target of ["entries", "reader"] as const) {
  test(`ACA005-05 default-open ${target} revoke and explicit regrant keeps the old absence revoked`, { timeout: 30_000 }, async t => {
    const f = await fixture(t, true);
    const result = await duringOwnerWait(f, async () => { await f.revoke([f[target]]); await f.grant([f[target]]); });
    assert.equal(hits(await f.ask()).length, 1);
    noDisclosure(result);
  });
}
