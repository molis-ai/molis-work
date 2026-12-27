import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ActionError, type ActionDefinition, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { SEARCH_PROVIDER_ID, searchActions, type SearchOpenResponse, type SearchQueryResponse } from "@molis-ai/molis-work-contracts/services/search";
import type { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { openTestHome } from "./fixtures/test-home.js";

const MARKER = "FEEDU01PRIVATEMARKER9917";
const SEARCH_REF: ActionReference = { capability_id: searchActions.query.capability_id, provider_id: SEARCH_PROVIDER_ID };
const REFERENCES_REF: ActionReference = { capability_id: searchActions.references.capability_id, provider_id: SEARCH_PROVIDER_ID };
const OPEN_REF: ActionReference = { capability_id: searchActions.open.capability_id, provider_id: SEARCH_PROVIDER_ID };

interface ProbeInput {
  op: "query" | "references" | "open";
  hit_id?: string;
}

function searchProbe(name: string, extraPermissions: readonly string[] = []) {
  const id = testPluginUuid(`com.example.${name}`);
  const action: ActionDefinition<ProbeInput, unknown> = {
    capability_id: `${name}.run`,
    operation: "command",
    action: {
      title: "Run search probe",
      description: "Query, list references, or open search hits as the calling plugin",
      kind: "operation",
      effect: "local_write",
      scope: "project",
      scheduling: "concurrent",
      audiences: ["user"],
      permissions: ["storage:private", "actions:delegate", "search:read", ...extraPermissions],
      subject_kinds: [],
      input_schema: {
        type: "object",
        properties: {
          op: { type: "string" },
          hit_id: { type: "string" },
        },
      },
    },
  };
  const definition: PluginDefinition = {
    manifest: {
      plugin_uuid: id,
      name,
      publisher: { publisher_id: "example" },
      entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
      permissions: [
        { permission: "storage:private", reason: "Probe state" },
        { permission: "actions:delegate", reason: "Invoke system search via the directory" },
        { permission: "search:read", reason: "Query system search" },
        ...extraPermissions.map(permission => ({ permission, reason: `Explicit ${permission}` })),
      ],
      capabilities: { provides: [] },
      artifacts: { produces: [], consumes: [] },
      ui: { contributions: [] },
      actions: [action],
    },
    async start(context) {
      return {
        actions: [{
          ...action,
          async handle(_caller, raw) {
            const input = raw as ProbeInput;
            const actions = context.services?.actions?.directory;
            if (!actions) throw new ActionError("actions.unavailable", "missing action directory", { text_key: "common.error.unavailable" });
            if (input.op === "query") {
              return await actions.invoke(SEARCH_REF, { query: MARKER, scope: "project" });
            }
            if (input.op === "references") {
              return await actions.invoke(REFERENCES_REF, { query: MARKER, kinds: ["feed_item"] });
            }
            return await actions.invoke(OPEN_REF, { hit_id: input.hit_id });
          },
        }],
      };
    },
  };
  return { id, action, definition };
}

async function openPluginPage(s: { origin: string; controlToken: string }, projectId: string, pluginId: string) {
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${s.origin}/projects/${projectId}${path}`, {
      method: "POST",
      headers: {
        origin: s.origin,
        "content-type": "application/json",
        "x-molis-work-control-token": s.controlToken,
        "x-molis-work-idempotency-key": randomUUID(),
        ...headers,
      },
      body: JSON.stringify(body),
    });
  const opened = await post("/api/host/plugin-pages", { plugin_id: pluginId });
  assert.equal(opened.status, 200, await opened.clone().text());
  const { page_id } = await opened.json() as { page_id: string };
  return {
    page_id,
    directSearch: (reference: ActionReference, input: Record<string, unknown>) =>
      post("/api/host/plugin-page-actions", { reference, input }, { "x-molis-plugin-page": page_id }),
    delegated: (probe: ReturnType<typeof searchProbe>, input: ProbeInput) =>
      post("/api/host/plugin-page-actions", { reference: { capability_id: probe.action.capability_id }, input }, { "x-molis-plugin-page": page_id }),
  };
}

function hasFeedLeak(payload: unknown): boolean {
  const text = JSON.stringify(payload);
  return text.includes(MARKER) || text.includes("Private account email");
}

test("3C #36 U-01 host global search enforces explicit feed:read across query, references, open, delegation, and revocation", { timeout: 60_000 }, async t => {
  const withoutFeed = searchProbe("searchfeedno");
  const withFeed = searchProbe("searchfeedyes", ["feed:read"]);
  const s = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [withoutFeed.definition, withFeed.definition] } } });
  const project = await s.createProject("Search Feed U-01", [builtinPluginUuid("feed")]);
  const store = await s.host.withProject(project.reference, (runtime: { store: LocalProjectDatabase }) => runtime.store);
  const source = (await createLocalFeedSourceService(store.db, project.project_id).register({
    kind: "web_query",
    query: "u01-search-feed",
    name: "Private Mail Account",
  })).source;
  createLocalFeedApplication(store.db).ingestItem({
    source,
    externalId: "u01-search-secret-item",
    title: `Private account email ${MARKER}`,
    summary: `Private summary ${MARKER}`,
    body: `Confidential body ${MARKER}`,
    occurredAt: new Date().toISOString(),
    attention: false,
  });

  // 1. Baseline positive: direct local person indexes and finds the Feed item via system.search.
  const owner = await s.host.localPersonContext(project.reference);
  const humanAnswer = await s.host.actionClient(project.reference).invoke(owner, searchActions.query, {
    query: MARKER,
    scope: "project",
  }) as SearchQueryResponse;
  assert.equal(humanAnswer.hits.length, 1, "direct human must find indexed Feed item");
  assert.equal(humanAnswer.hits[0]!.subject.kind, "feed_item");
  const feedHitId = humanAnswer.hits[0]!.hit_id;

  // 2. Peer plugin without feed:read (both plugin-page direct calls and person-delegated calls through the plugin):
  //    MUST receive zero Feed hits from query/references and `unavailable` from open.
  const noFeedPage = await openPluginPage(s, project.project_id, withoutFeed.id);
  const directQuery = await noFeedPage.directSearch(SEARCH_REF, { query: MARKER, scope: "project" });
  assert.equal(directQuery.status, 200, await directQuery.clone().text());
  const directQueryBody = await directQuery.json() as SearchQueryResponse;
  assert.equal(directQueryBody.hits.length, 0, "plugin page without feed:read must get zero Feed hits on search.query");
  assert.equal(hasFeedLeak(directQueryBody), false);

  const directRefs = await noFeedPage.directSearch(REFERENCES_REF, { query: MARKER, kinds: ["feed_item"] });
  assert.equal(directRefs.status, 200, await directRefs.clone().text());
  const directRefsBody = await directRefs.json();
  assert.equal(hasFeedLeak(directRefsBody), false, "plugin page without feed:read must get zero Feed hits on search.references");

  const directOpen = await noFeedPage.directSearch(OPEN_REF, { hit_id: feedHitId });
  assert.equal(directOpen.status, 200, await directOpen.clone().text());
  const directOpenBody = await directOpen.json() as SearchOpenResponse;
  assert.equal(directOpenBody.state, "unavailable", "plugin page without feed:read must not open Feed hit");
  assert.equal(hasFeedLeak(directOpenBody), false);

  for (const input of [
    { op: "query" },
    { op: "references" },
    { op: "open", hit_id: feedHitId },
  ] as const) {
    const res = await noFeedPage.delegated(withoutFeed, input);
    const body = await res.json();
    assert.equal(hasFeedLeak(body), false, `delegated ${input.op} without feed:read must not leak Feed item`);
    if (input.op === "references") {
      // `search.references` admits only `["user", "plugin"]`, never delegated `"workflow"`.
      assert.equal(res.status, 503, JSON.stringify(body));
      assert.equal((body as { code?: string }).code, "actions.dependency_missing");
      continue;
    }
    assert.equal(res.status, 200, JSON.stringify(body));
    if (input.op === "query") assert.equal((body as SearchQueryResponse).hits.length, 0, "delegated query without feed:read returns 0 Feed hits");
    if (input.op === "open") assert.equal((body as SearchOpenResponse).state, "unavailable", "delegated open without feed:read returns unavailable");
  }

  // 3. Forged direct plugin caller (audience: "plugin" without a Host-issued identity) is refused outright.
  const peerDirectCaller = {
    actor_id: withoutFeed.id,
    project_id: project.project_id,
    audience: "plugin" as const,
    principal: { kind: "plugin" as const, plugin_uuid: withoutFeed.id },
    permissions: ["search:read"],
  };
  await assert.rejects(
    s.host.actionClient(project.reference).invoke(peerDirectCaller, searchActions.query, {
      query: MARKER,
      scope: "project",
    }),
    { code: "host.plugin_caller_invalid" },
  );
  await assert.rejects(
    s.host.actionClient(project.reference).invoke(peerDirectCaller, searchActions.open, {
      hit_id: feedHitId,
    }),
    { code: "host.plugin_caller_invalid" },
  );

  // 4. Positive explicit feed:read grant succeeds, and UPS revocation immediately blocks search again (C-09).
  const withFeedPage = await openPluginPage(s, project.project_id, withFeed.id);
  const allowedQuery = await withFeedPage.delegated(withFeed, { op: "query" });
  assert.equal(allowedQuery.status, 200, await allowedQuery.clone().text());
  const allowedQueryBody = await allowedQuery.json() as SearchQueryResponse;
  assert.equal(allowedQueryBody.hits.length, 1, "plugin declaring and holding feed:read sees Feed hit via system.search");

  const allowedOpen = await withFeedPage.delegated(withFeed, { op: "open", hit_id: feedHitId });
  assert.equal(allowedOpen.status, 200, await allowedOpen.clone().text());
  const allowedOpenBody = await allowedOpen.json() as SearchOpenResponse;
  assert.equal(allowedOpenBody.state, "ok", "plugin declaring and holding feed:read can open Feed hit via system.search");

  await s.host.permissions!.service.patchToggle(
    { principal: { kind: "human", entry: "workbench" }, project_id: project.project_id },
    { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: pluginSubjectKey(withFeed.id), capability: capability.action("feed.search.entries"), enabled: false },
  );
  const revokedQuery = await withFeedPage.delegated(withFeed, { op: "query" });
  assert.equal(revokedQuery.status, 200, await revokedQuery.clone().text());
  const revokedQueryBody = await revokedQuery.json() as SearchQueryResponse;
  assert.equal(revokedQueryBody.hits.length, 0, "revoking feed.search.entries immediately removes Feed hits for that plugin");
  assert.equal(hasFeedLeak(revokedQueryBody), false);
});
