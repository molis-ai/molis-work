import { readWorkbenchText, runWithLocale } from "@molis-ai/molis-work-host-base";
import { browserExport } from "./fixtures/workbench-browser-module.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { fakeBoundActionClient } from "@molis-ai/molis-work-test-kit";
import {
  ActionError,
  type ActionDefinition,
  type ActionView,
  type BoundActionClient,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AssistantExecutorOffer } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { artifactsActions, libraryBodyUuid } from "@molis-ai/molis-work-module-artifacts";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createLocalArtifactHttp, installHostUiText, readPartitionPrivateValues } from "@molis-ai/molis-work-app-local-host";
import { artifactHandoffExecutors, invalidateExecutorOffers, knownExecutors, offerExecutors } from "../apps/local-host/dist/work-executor.js";
import { consentsChanged } from "../apps/local-host/dist/entry-user-action.js";
import { homePermissionServiceFor } from "../apps/local-host/dist/permission-host.js";
import { platformChanged } from "../apps/local-host/dist/platform-sync-catalog.js";
import { pluginChanged } from "../apps/local-host/dist/partition-plugin-scope.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { payloadOf } from "./fixtures/code-package.js";
import { pageText } from "./fixtures/page-text.js";
import { createPackageProject, openTestHome } from "./fixtures/test-home.js";
import { EXECUTOR_MODES, roleDefinitions, roleOfCapability, roleViews } from "./fixtures/work-executor-fake.js";

const ARTIFACT_HANDOFF_CLIENT_SCRIPT = browserExport("shell/plugin-clients", "createHandoff");

const ARTIFACT_VERSION_UUID = "95d5179e-6d8d-4906-96d9-9dc5a07788a1";
const EXT_EXECUTOR_ID = "9b21e80b-95e0-4d34-9c44-4a31e75d6d11";
const BROKEN_EXECUTOR_ID = "45c20c5c-11ab-4fb8-84fd-a8938982f018";
const UNAVAILABLE_EXECUTOR_ID = "f219e845-23da-44fb-83d7-9a430c29b7c4";

/** The version as the 成果库's browser answers it: a reference to the body it keeps itself (batch 111-3b), with that body in `payload`. */
function sampleVersion(): ArtifactVersionRecord {
  return {
    version_uuid: ARTIFACT_VERSION_UUID,
    project_id: "proj-bl1034",
    artifact_id: "doc-bl1034",
    version: 1,
    artifact_type_id: "molis.imported_document",
    schema_version: 1,
    producer_plugin_id: "artifacts",
    scope: "personal",
    title: "委派对齐测试成果",
    media_type: "text/markdown",
    content_kind: "reference",
    content_ref: libraryBodyUuid("proj-bl1034", ARTIFACT_VERSION_UUID),
    content_digest: "sha256:test",
    size_bytes: 24,
    availability: "available",
    unavailable_reason: null,
    lifecycle_state: "active",
    supersedes_version: null,
    origin: { kind: "imported", file_name: "notes.md" },
    payload: {
      source: "file",
      source_id: "doc-bl1034",
      source_url: null,
      title: "委派对齐测试成果",
      content: "成果正文内容",
      format: "markdown",
      warnings: [],
    },
    metadata: { source: "file" },
    trace: [],
    producer_binding_signature: "artifacts",
    owner_actor_id: "local-person",
    created_by: "local-person",
    created_at: "2026-12-14T00:00:00.000Z",
    archived_at: null,
    archived_by: null,
  };
}

async function artifactDetailEdge(
  t: TestContext,
  options: {
    homeDirectory: string;
    projectId: string;
    views: () => ActionView[];
    onStateCall?: (pluginId: string) => unknown;
  },
) {
  installHostUiText();
  const base = fakeBoundActionClient({
    discover: async () => options.views(),
    invoke: async <Input, Output>(definition: ActionDefinition<Input, Output>) => {
      if (definition.capability_id === artifactsActions.browser.capability_id) {
        const version = sampleVersion();
        return {
          versions: [version],
          selected: version,
          requested: { version_uuid: ARTIFACT_VERSION_UUID },
          compatibility: { artifact: { version_uuid: ARTIFACT_VERSION_UUID }, consumable: true, reason: "compatible_consumer" },
        } as Output;
      }
      if (definition.capability_id === artifactsActions.links.capability_id) {
        return { plugins: [], other: 0 } as Output;
      }
      if (definition.capability_id === artifactsActions.pluginInputs.capability_id) {
        return { inputs: [] } as Output;
      }
      const providerId = (definition as { provider_id?: string }).provider_id ?? "";
      const role = roleOfCapability(providerId, definition.capability_id);
      if (role === "state") {
        if (options.onStateCall) return (await options.onStateCall(providerId)) as Output;
        return { modes: EXECUTOR_MODES, default_mode: "execute", images: false } as Output;
      }
      throw new ActionError("actions.missing", `Unexpected action ${definition.capability_id}`, { text_key: "" });
    },
  });
  const actions = Object.assign(base, { declaredMatching: async () => [] });
  const handle = createLocalArtifactHttp();
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    void runWithLocale("en", () =>
      handle(request, response, url.pathname, {
        projectId: options.projectId,
        routePrefix: `/projects/${options.projectId}`,
        projectTitle: "Alignment Project",
        actions,
        homeDirectory: options.homeDirectory,
        offeredActions: () => actions,
        openOriginal: async () => { throw new Error("unexpected openOriginal"); },
        inputTargetAvailable: async () => false,
        typeFor: () => undefined,
        readArtifactDisplay: async () => () => undefined,
        controlToken: "test-control-token",
        pageCsp: "default-src 'self'",
      }),
    );
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    actions: actions as BoundActionClient,
    async detailHtml() {
      const response = await fetch(`${origin}/artifacts/versions/${ARTIFACT_VERSION_UUID}`, {
        headers: { "accept-language": "en", "x-molis-work-fragment": "artifact-workbench" },
      });
      assert.equal(response.status, 200);
      return await response.text();
    },
  };
}

function deferredExecutorBundle(pluginId: string, name: string, options: { failState?: boolean; stateError?: string } = {}) {
  const definitions = roleDefinitions(pluginId, "ext_exec_session", []);
  const manifest: PluginManifest = {
    plugin_uuid: pluginId,
    name,
    publisher: { publisher_id: "io.example.executors" },
    entrypoints: [{ deployment: "local", entrypoint: `./${PLUGIN_PACKAGE_FILES.entry}` }],
    permissions: [{ permission: "storage:private", reason: "Record executor startup count for test verification" }],
    capabilities: { provides: [] },
    actions: definitions,
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
  };
  const code = `
export default {
  start(context) {
    const storage = context.services.storage;
    const prev = Number(storage.get("start_count") ?? "0");
    storage.set("start_count", String(prev + 1));
    return {
      views: [],
      actions: [
        {
          capability_id: ${JSON.stringify(`${pluginId}.state`)},
          version: 1,
          handle() {
            ${options.failState ? `throw new Error(${JSON.stringify(options.stateError ?? "executor status unavailable")});` : `return { modes: [{ id: "plan", title: "Plan", role_id: "planner" }, { id: "run", title: "Run", role_id: "builder" }], default_mode: "run", images: false };`}
          },
        },
        {
          capability_id: ${JSON.stringify(`${pluginId}.session.open`)},
          version: 1,
          handle() { return { session_id: "ext-session-1", runtime_session_id: "ext-runtime-1" }; },
        },
        {
          capability_id: ${JSON.stringify(`${pluginId}.session.read`)},
          version: 1,
          handle(_caller, input) { return { session_id: input.session_id, title: "External", state: "idle", mode: "run", runs: [], runtime_session_id: null, recovery: null, for_caller: null }; },
        },
        {
          capability_id: ${JSON.stringify(`${pluginId}.session.update`)},
          version: 1,
          handle(_caller, input) { return { session_id: input.session_id, mode: input.mode }; },
        },
        {
          capability_id: ${JSON.stringify(`${pluginId}.run.start`)},
          version: 1,
          handle() { return { run_id: "ext-run-1" }; },
        },
        {
          capability_id: ${JSON.stringify(`${pluginId}.run.control`)},
          version: 1,
          handle() { return { accepted: true }; },
        },
      ],
    };
  },
};
`;
  return { payload: payloadOf(manifest, { [PLUGIN_PACKAGE_FILES.entry]: code }) };
}

test("BL-1034 server handoff alignment handles zero, single external, unavailable, state-read-failure, and removal without eagerly calling state()", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-bl1034-edge-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const projectId = "proj-bl1034";
  const scope = { homeDirectory: home, projectId };
  let currentViews: ActionView[] = [];
  const stateCalls: string[] = [];
  let failBrokenState = true;

  const edge = await artifactDetailEdge(t, {
    homeDirectory: home,
    projectId,
    views: () => currentViews,
    onStateCall: pluginId => {
      stateCalls.push(pluginId);
      if (pluginId === BROKEN_EXECUTOR_ID && failBrokenState) {
        throw new Error("executor mode catalog failed to load");
      }
      return { modes: EXECUTOR_MODES, default_mode: "execute", images: false };
    },
  });

  // 1. Zero executors: only "Hand to the Assistant" is rendered.
  currentViews = [];
  const emptyHtml = await edge.detailHtml();
  assert.match(emptyHtml, /data-artifact-hand="assistant"/);
  assert.doesNotMatch(emptyHtml, /data-artifact-executor=/);
  assert.deepEqual(stateCalls, [], "opening artifact detail with zero executors calls no state action");

  // 2. Single external executor (non-Coding UUID) + unavailable executor:
  // opening artifact detail lists only the available external executor and does NOT invoke state() eagerly.
  const extViews = roleViews(EXT_EXECUTOR_ID, "External Studio", "ext_session");
  const unavailableViews = roleViews(UNAVAILABLE_EXECUTOR_ID, "Revoked Runner", "revoked_session").map(view =>
    view.capability_id.endsWith(".run.start")
      ? { ...view, availability: { available: false as const, code: "actions.not_granted", reason: "Grant revoked" } }
      : view,
  );
  currentViews = [...extViews, ...unavailableViews];
  const singleHtml = await edge.detailHtml();
  assert.match(singleHtml, new RegExp(`data-artifact-hand="${EXT_EXECUTOR_ID}" data-artifact-executor="${EXT_EXECUTOR_ID}"`));
  assert.match(singleHtml, /Hand to External Studio/);
  assert.doesNotMatch(singleHtml, new RegExp(UNAVAILABLE_EXECUTOR_ID));
  assert.deepEqual(stateCalls, [], "opening artifact detail must not eagerly invoke state() on discovered executors");

  // 3. Executor whose state/mode read fails: once offerExecutors observes the failure,
  // artifact detail reuses that conclusion and omits the broken executor without invoking state() again.
  const brokenViews = roleViews(BROKEN_EXECUTOR_ID, "Broken Runner", "broken_session");
  currentViews = [...extViews, ...brokenViews, ...unavailableViews];
  const offers = await offerExecutors(edge.actions, scope);
  assert.equal(offers.find(offer => offer.plugin_id === EXT_EXECUTOR_ID)?.problem, undefined);
  assert.equal(offers.find(offer => offer.plugin_id === BROKEN_EXECUTOR_ID)?.problem, readWorkbenchText("common.error.internal"));
  assert.equal(offers.find(offer => offer.plugin_id === UNAVAILABLE_EXECUTOR_ID)?.problem, readWorkbenchText("workbench.assistant.error.executor-revoked"));
  assert.deepEqual(stateCalls.sort(), [BROKEN_EXECUTOR_ID, EXT_EXECUTOR_ID].sort(), "unavailable executor never had state() called");

  stateCalls.length = 0;
  const alignedHtml = await edge.detailHtml();
  assert.match(alignedHtml, new RegExp(`data-artifact-executor="${EXT_EXECUTOR_ID}"`));
  assert.doesNotMatch(alignedHtml, new RegExp(BROKEN_EXECUTOR_ID), "executor whose state read failed must not be selectable");
  assert.doesNotMatch(alignedHtml, new RegExp(UNAVAILABLE_EXECUTOR_ID), "unavailable executor must not be selectable");
  assert.deepEqual(stateCalls, [], "reusing offerExecutors conclusion on detail load must not re-invoke state()");

  // 4. Mid-session removal from project: removing EXT_EXECUTOR_ID immediately excludes it from detail and handoff list.
  currentViews = [...brokenViews];
  assert.deepEqual(await artifactHandoffExecutors(edge.actions, scope), []);
  const afterRemovalHtml = await edge.detailHtml();
  assert.doesNotMatch(afterRemovalHtml, new RegExp(EXT_EXECUTOR_ID));
  assert.doesNotMatch(afterRemovalHtml, /data-artifact-executor=/);

  // 5. After plugin manifest/lifecycle change, a repaired executor recovers cleanly.
  failBrokenState = false;
  pluginChanged(home);
  const recovered = await artifactHandoffExecutors(edge.actions, scope);
  assert.deepEqual(recovered.map(item => item.plugin_id), [BROKEN_EXECUTOR_ID]);
});

test("BL-1034 observedOffers negative cache invalidates on model, directory, connection, permission, consent, and in-flight changes without eagerly calling state()", async t => {
  const homeA = await mkdtemp(join(tmpdir(), "molis-bl1034-inv-a-"));
  const homeB = await mkdtemp(join(tmpdir(), "molis-bl1034-inv-b-"));
  const workspaceDir = await mkdtemp(join(tmpdir(), "molis-bl1034-ws-"));
  t.after(() => Promise.all([
    rm(homeA, { recursive: true, force: true }),
    rm(homeB, { recursive: true, force: true }),
    rm(workspaceDir, { recursive: true, force: true }),
  ]));

  const catalogA = await openMolisWorkProjectCatalog({ homeDirectory: homeA });
  t.after(() => catalogA.close());
  const projectA = await catalogA.createProject({ display_name: "Inv A", actor_id: "fixture-user" });
  const scopeA = { homeDirectory: homeA, projectId: projectA.project_id };
  const scopeB = { homeDirectory: homeB, projectId: "proj-b" };

  const brokenViews = roleViews(BROKEN_EXECUTOR_ID, "Broken Runner", "broken_session");
  let stateCalls = 0;
  let blockState: PromiseWithResolvers<void> | null = null;
  const actions = fakeBoundActionClient({
    discover: async () => brokenViews,
    invoke: async <Input, Output>(definition: ActionDefinition<Input, Output>) => {
      const providerId = (definition as { provider_id?: string }).provider_id ?? "";
      if (roleOfCapability(providerId, definition.capability_id) === "state") {
        stateCalls += 1;
        if (blockState) await blockState.promise;
        throw new Error("model provider or workspace missing");
      }
      throw new ActionError("actions.missing", `Unexpected action ${definition.capability_id}`, { text_key: "" });
    },
  });

  const seedFailure = async (scope: { homeDirectory: string; projectId: string }) => {
    const offers = await offerExecutors(actions, scope);
    assert.ok(offers[0]?.problem);
    stateCalls = 0;
    assert.deepEqual(await artifactHandoffExecutors(actions, scope), [], "cached failure hides broken executor");
    assert.equal(stateCalls, 0, "artifactHandoffExecutors must not eagerly invoke state()");
  };

  // 1. Model provider update in homeA invalidates homeA's stale negative cache while leaving homeB's intact.
  await seedFailure(scopeA);
  await seedFailure(scopeB);
  catalogA.models.upsert({
    provider_id: "local-test-provider",
    display_name: "Local Test Provider",
    base_url: "http://127.0.0.1:11434/v1",
    api_format: "anthropic-messages",
    auth_mode: "none",
    models: [{ model_id: "test-model", enabled: true }],
  });
  stateCalls = 0;
  assert.deepEqual(
    (await artifactHandoffExecutors(actions, scopeA)).map(item => item.plugin_id),
    [BROKEN_EXECUTOR_ID],
    "adding a model provider invalidates homeA negative cache without pluginChanged",
  );
  assert.equal(stateCalls, 0, "recovering after invalidation still does not eagerly invoke state()");
  assert.deepEqual(await artifactHandoffExecutors(actions, scopeB), [], "homeA change must not evict homeB cache");

  // 2. Project workspace directory change invalidates homeA negative cache without pluginChanged.
  await seedFailure(scopeA);
  const dirs = catalogA.projectDirectories(projectA.project_id);
  catalogA.changeDirectories({
    project_id: projectA.project_id,
    actor_id: "fixture-user",
    change: { kind: "add", workspace_path: workspaceDir },
    expected_revision: dirs.revision,
  });
  stateCalls = 0;
  assert.deepEqual(
    (await artifactHandoffExecutors(actions, scopeA)).map(item => item.plugin_id),
    [BROKEN_EXECUTOR_ID],
    "adding a workspace directory invalidates stale negative cache",
  );
  assert.equal(stateCalls, 0);

  // 3. Unrelated platform topics (appearance / assistant) keep cached observation; connections topic invalidates it.
  await seedFailure(scopeA);
  platformChanged(homeA, "appearance");
  platformChanged(homeA, "assistant");
  assert.deepEqual(await artifactHandoffExecutors(actions, scopeA), [], "unrelated topics do not prematurely clear cache");
  platformChanged(homeA, "connections");
  assert.deepEqual(
    (await artifactHandoffExecutors(actions, scopeA)).map(item => item.plugin_id),
    [BROKEN_EXECUTOR_ID],
    "connections platform change invalidates stale negative cache",
  );

  // 4. Consent and permission revocation changes invalidate cached negative observation.
  await seedFailure(scopeA);
  consentsChanged();
  assert.deepEqual(
    (await artifactHandoffExecutors(actions, scopeA)).map(item => item.plugin_id),
    [BROKEN_EXECUTOR_ID],
    "consent change invalidates stale negative cache",
  );
  await seedFailure(scopeA);
  const permissionsA = homePermissionServiceFor(homeA);
  await permissionsA.patchToggle(
    { principal: { kind: "human", entry: "workbench" }, project_id: projectA.project_id },
    {
      scope: { kind: "partition", partitionId: projectA.project_id },
      subjectKey: `plugin:${BROKEN_EXECUTOR_ID}`,
      capability: "service:terminal:run",
      enabled: false,
    },
  );
  assert.deepEqual(
    (await artifactHandoffExecutors(actions, scopeA)).map(item => item.plugin_id),
    [BROKEN_EXECUTOR_ID],
    "permission revocation invalidates stale negative cache",
  );

  // 5. In-flight invalidation while state() is failing prevents caching the stale pre-change failure.
  blockState = Promise.withResolvers<void>();
  const inFlight = offerExecutors(actions, scopeA);
  await new Promise(resolve => setImmediate(resolve));
  invalidateExecutorOffers(homeA);
  blockState.resolve();
  blockState = null;
  await inFlight;
  stateCalls = 0;
  assert.deepEqual(
    (await artifactHandoffExecutors(actions, scopeA)).map(item => item.plugin_id),
    [BROKEN_EXECUTOR_ID],
    "in-flight state() failure that raced with a settings change must not be negatively cached",
  );
  assert.equal(stateCalls, 0);
});

test("BL-1034 real isolated Home: opening artifact detail does not eagerly start a deferred external executor, excludes broken state readers, and reflects mid-session removal", { timeout: 90_000 }, async t => {
  const homeDir = await mkdtemp(join(tmpdir(), "molis-bl1034-home-"));

  let projectId = "";
  let versionUuid = "";
  const readStartCount = async (host: Awaited<ReturnType<typeof openTestHome>>, pluginId: string) => {
    const projectRef = await host.withCatalog({ homeDirectory: homeDir }, catalog => catalog.getProject(projectId));
    const rows = readPartitionPrivateValues(dirname(projectRef.database_path), pluginId, homeDir);
    const entry = rows.find(row => row.item_key === "start_count");
    return entry ? Number(entry.item_value) : 0;
  };

  // Phase 1: Install two deferred external work-executor packages (one healthy, one whose state() fails) and import an artifact.
  {
    const h = await openTestHome(t, { homeDirectory: homeDir });
    const pkgProject = await createPackageProject(h, "BL-1034 Real Home");
    projectId = pkgProject.project_id;
    await pkgProject.install(deferredExecutorBundle(EXT_EXECUTOR_ID, "External Executor"));
    await pkgProject.install(deferredExecutorBundle(BROKEN_EXECUTOR_ID, "Failing State Executor", { failState: true, stateError: "modes unavailable" }));
    const imported = await h.web.post<{ version_uuid: string }>(`/projects/${projectId}/api/artifacts/import`, {
      source: "file",
      filename: "handoff-check.md",
      content: "# Handoff check\n\nReal artifact version.",
    });
    versionUuid = imported.version_uuid;
    assert.equal(await readStartCount(h, EXT_EXECUTOR_ID), 1, "install confirmation runs start() once");
    assert.equal(await readStartCount(h, BROKEN_EXECUTOR_ID), 1, "install confirmation runs start() once");
    await h.close();
    await h.host.close();
  }

  // Phase 2: Reopen the same Home cleanly so deferred plugins register via startOnFirstUse (129-1) without loading workers.
  const reopened = await openTestHome(t, { homeDirectory: homeDir });
  // After the Host's own cleanup, which was registered first.
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const detailUrl = `${reopened.origin}/projects/${projectId}/artifacts/versions/${versionUuid}`;
  const firstDetail = await fetch(detailUrl, { headers: { "accept-language": "en", "x-molis-work-fragment": "artifact-workbench" } });
  assert.equal(firstDetail.status, 200);
  const firstHtml = await firstDetail.text();
  assert.match(firstHtml, new RegExp(`data-artifact-executor="${EXT_EXECUTOR_ID}"`));
  assert.match(firstHtml, /Hand to External Executor/);
  // Opening artifact detail MUST NOT eagerly start deferred executor plugins!
  assert.equal(await readStartCount(reopened, EXT_EXECUTOR_ID), 1, "opening artifact detail must not eagerly load deferred healthy executor");
  assert.equal(await readStartCount(reopened, BROKEN_EXECUTOR_ID), 1, "opening artifact detail must not eagerly load deferred failing executor");

  // Calling GET /api/assistant/executors runs offerExecutors on demand: healthy executor succeeds, broken state reader records problem.
  const offers = await reopened.web.get<{ executors: AssistantExecutorOffer[] }>(`/projects/${projectId}/api/assistant/executors`);
  const healthyOffer = offers.executors.find(offer => offer.plugin_id === EXT_EXECUTOR_ID);
  const brokenOffer = offers.executors.find(offer => offer.plugin_id === BROKEN_EXECUTOR_ID);
  assert.ok(healthyOffer && !healthyOffer.problem, JSON.stringify(offers));
  assert.deepEqual(healthyOffer.modes.map(mode => mode.id), ["plan", "run"]);
  assert.ok(brokenOffer?.problem, JSON.stringify(offers));
  assert.equal(await readStartCount(reopened, EXT_EXECUTOR_ID), 2, "offerExecutors loads the deferred worker on demand");
  assert.equal(await readStartCount(reopened, BROKEN_EXECUTOR_ID), 2, "offerExecutors loads the deferred worker on demand");

  // Reopening artifact detail now reuses the offerExecutors conclusion: broken executor is excluded, healthy remains, no extra starts.
  const secondDetail = await fetch(detailUrl, { headers: { "accept-language": "en", "x-molis-work-fragment": "artifact-workbench" } });
  assert.equal(secondDetail.status, 200);
  const secondHtml = await secondDetail.text();
  assert.match(secondHtml, new RegExp(`data-artifact-executor="${EXT_EXECUTOR_ID}"`));
  assert.doesNotMatch(secondHtml, new RegExp(BROKEN_EXECUTOR_ID), "executor whose state read failed is excluded from artifact detail");
  assert.equal(await readStartCount(reopened, EXT_EXECUTOR_ID), 2);
  assert.equal(await readStartCount(reopened, BROKEN_EXECUTOR_ID), 2);

  // Mid-session removal from project membership immediately removes EXT_EXECUTOR_ID from both endpoints.
  const membershipOf = async () => {
    const { projects: memberships } = await reopened.web.get<{ projects: Array<{ project_id: string; revision: string; plugins: string[] }> }>("/api/settings/project-plugins");
    const row = memberships.find(item => item.project_id === projectId);
    assert.ok(row);
    return row;
  };
  const setMembership = async (method: "DELETE" | "POST", expected_revision: string) => {
    const response = await fetch(`${reopened.origin}/api/settings/projects/${encodeURIComponent(projectId)}/plugins`, {
      method,
      headers: {
        "content-type": "application/json",
        origin: reopened.origin,
        "x-molis-work-control-token": reopened.controlToken,
        "x-molis-work-idempotency-key": randomUUID(),
      },
      body: JSON.stringify({ plugin_id: EXT_EXECUTOR_ID, expected_revision }),
    });
    assert.equal(response.status, 200, await response.text());
  };
  await setMembership("DELETE", (await membershipOf()).revision);
  const afterMembershipOffers = await reopened.web.get<{ executors: AssistantExecutorOffer[] }>(`/projects/${projectId}/api/assistant/executors`);
  const removedOffer = afterMembershipOffers.executors.find(offer => offer.plugin_id === EXT_EXECUTOR_ID);
  assert.ok(!removedOffer || Boolean(removedOffer.problem), `removed executor must not be usable: ${JSON.stringify(afterMembershipOffers)}`);
  const afterMembershipHtml = await (await fetch(detailUrl, { headers: { "accept-language": "en", "x-molis-work-fragment": "artifact-workbench" } })).text();
  assert.doesNotMatch(afterMembershipHtml, new RegExp(EXT_EXECUTOR_ID), "executor removed from project membership leaves artifact detail immediately");
  assert.match(afterMembershipHtml, /data-artifact-hand="assistant"/);

  // Re-adding to project membership restores it, then disabling removes it again.
  await setMembership("POST", (await membershipOf()).revision);
  const afterRejoinOffers = await reopened.web.get<{ executors: AssistantExecutorOffer[] }>(`/projects/${projectId}/api/assistant/executors`);
  const rejoinedOffer = afterRejoinOffers.executors.find(offer => offer.plugin_id === EXT_EXECUTOR_ID);
  assert.ok(rejoinedOffer && !rejoinedOffer.problem, `rejoined executor must become usable again: ${JSON.stringify(afterRejoinOffers)}`);
  const afterRejoinHtml = await (await fetch(detailUrl, { headers: { "accept-language": "en", "x-molis-work-fragment": "artifact-workbench" } })).text();
  assert.match(afterRejoinHtml, new RegExp(`data-artifact-executor="${EXT_EXECUTOR_ID}"`));

  await reopened.web.post(`/projects/${projectId}/api/plugin-trust/installed/disable`, { plugin_id: EXT_EXECUTOR_ID });
  const afterDisableOffers = await reopened.web.get<{ executors: AssistantExecutorOffer[] }>(`/projects/${projectId}/api/assistant/executors`);
  const disabledOffer = afterDisableOffers.executors.find(offer => offer.plugin_id === EXT_EXECUTOR_ID);
  assert.ok(!disabledOffer || Boolean(disabledOffer.problem), `disabled executor must not be offered as usable: ${JSON.stringify(afterDisableOffers)}`);
  const afterDisableHtml = await (await fetch(detailUrl, { headers: { "accept-language": "en", "x-molis-work-fragment": "artifact-workbench" } })).text();
  assert.doesNotMatch(afterDisableHtml, new RegExp(EXT_EXECUTOR_ID), "disabled executor leaves artifact detail immediately");
});

test("BL-1034 client handoff and assistant delegation align on status failures and mid-session removal without reading switcher is-available", async () => {
  // Verify handoff-client no longer depends on plugin-rail-items .is-available or hardcodes Coding.
  assert.doesNotMatch(ARTIFACT_HANDOFF_CLIENT_SCRIPT, /is-available|plugin-rail-items/u);
  assert.doesNotMatch(ARTIFACT_HANDOFF_CLIENT_SCRIPT, /coding|4195638c-0ef3-4d89-9f95-e97baad5e8c8/iu);

  type Listener = (event: { detail?: unknown; target?: unknown }) => void;
  class FakeButton {
    type = "button";
    className = "";
    hidden = false;
    disabled = false;
    textContent = "";
    dataset: Record<string, string> = {};
    parent: FakeRow | null = null;
    constructor(public readonly tagName = "BUTTON") {}
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
      this.parent = null;
    }
    closest(selector: string): unknown {
      if (selector === "[data-artifact-hand]" && "artifactHand" in this.dataset) return this;
      if (selector === "[data-artifact-handoff]") return this.parent;
      return null;
    }
  }
  class FakeRow {
    dataset: Record<string, string> = {
      artifactSubject: ARTIFACT_VERSION_UUID,
      artifactTitle: "Release Brief",
      artifactVersion: "1",
    };
    children: FakeButton[] = [];
    append(child: FakeButton) {
      child.parent = this;
      this.children.push(child);
    }
    querySelectorAll(selector: string) {
      if (selector === "[data-artifact-executor]") return this.children.filter(child => "artifactExecutor" in child.dataset);
      return [];
    }
    closest(selector: string): unknown {
      if (selector === "[data-artifact-handoff]") return this;
      if (selector === "[data-artifact-detail]") return fakeDetail;
      return null;
    }
  }

  const row = new FakeRow();
  const assistantButton = new FakeButton();
  assistantButton.dataset.artifactHand = "assistant";
  assistantButton.textContent = "Hand to the Assistant";
  row.append(assistantButton);

  const fakeDetail = {
    querySelector(selector: string) {
      if (selector === "[data-artifact-handoff]") return row;
      if (selector.includes("artifact-document-preview")) return { innerText: "Preview body" };
      return null;
    },
    querySelectorAll(selector: string) {
      return row.querySelectorAll(selector);
    },
  };

  const docListeners = new Map<string, Listener[]>();
  const winListeners = new Map<string, Listener[]>();
  const documentMock = {
    createElement: (tag: string) => new FakeButton(tag.toUpperCase()),
    addEventListener(type: string, fn: Listener) { docListeners.set(type, [...(docListeners.get(type) ?? []), fn]); },
    dispatchEvent(event: { type: string; detail?: unknown; target?: unknown }) {
      for (const fn of docListeners.get(event.type) ?? []) fn(event);
    },
  };
  const dispatchedMessages: Array<Record<string, unknown>> = [];
  const windowMock = {
    addEventListener(type: string, fn: Listener) { winListeners.set(type, [...(winListeners.get(type) ?? []), fn]); },
    dispatchEvent(event: { type: string; detail?: unknown }) {
      if (event.type === "molis:assistant-message") dispatchedMessages.push(event.detail as Record<string, unknown>);
      for (const fn of winListeners.get(event.type) ?? []) fn(event);
    },
  };

  let serverOffers: AssistantExecutorOffer[] = [
    {
      plugin_id: EXT_EXECUTOR_ID,
      title: "External Studio",
      session_kind: "ext_session",
      capability_ids: { "session.update": `${EXT_EXECUTOR_ID}.session.update`, "run.start": `${EXT_EXECUTOR_ID}.run.start` },
      modes: [{ id: "execute", title: "Execute" }],
      default_mode: "execute",
    },
    {
      plugin_id: BROKEN_EXECUTOR_ID,
      title: "Broken Studio",
      session_kind: "broken_session",
      capability_ids: { "session.update": `${BROKEN_EXECUTOR_ID}.session.update`, "run.start": `${BROKEN_EXECUTOR_ID}.run.start` },
      modes: [],
      default_mode: "",
      problem: "state read failed",
    },
  ];
  let failOffersFetch = false;
  let existingWork: { work_id: string; executor: { kind: string; plugin_id?: string }; scope: { project_id: string } } | null = null;
  let startNewCalls = 0;
  const toasts: string[] = [];
  let panelOpened = false;

  const enText = pageText("en");
  const session = { signal: new AbortController().signal, project: { id: "proj-1", title: "Project 1" }, curId: null as string | null, works: [] };
  const targeting = { nextScope: "project", nextExec: "assistant", nextMode: "" };
  const tray = { materialRevision: 0, files: [] as Record<string, unknown>[], delegatedMaterials: new WeakSet() };
  const noop = () => {};
  const globals = { document: documentMock, window: windowMock, t: { text: enText }, crypto: { randomUUID }, navigator: {}, TextEncoder };
  const host = {
    showToast(message: string) { toasts.push(message); },
    onExecutors(partitionId: string, offers: unknown) { if (partitionId === "proj-1") showHandoff(offers); },
    executors: (): AssistantExecutorOffer[] => choices.executors,
  };
  const shared = { session, targeting, host, readText: enText, getWork: () => existingWork, paintAim: noop };
  const choices = assistantModule("choosers", globals).createChoosers({
    ...shared, island: { isConnected: true, addEventListener: noop }, paintSum: noop,
    api: async () => {
      if (failOffersFetch) throw new Error("transient 503");
      return { executors: serverOffers };
    },
  });
  const messages = assistantModule("page-messages", globals).createPageMessages({
    ...shared, choices, tray, editorState: { sending: 0 }, display: {}, info: { paintSum: noop },
    heading: {
      aboutObject: async () => { session.curId = existingWork?.work_id ?? null; },
      startNew: async () => { session.curId = null; startNewCalls++; existingWork = null; },
    },
    setPanel: (open: boolean) => { panelOpened = open; }, input: { focus: noop }, threadReply: { tidyThread: () => null },
    materials: { paintMats: noop }, composer: { toAssistant: noop, say: async () => {} },
  });
  const showHandoff = new Function("document", "window", "globalThis", "crypto", "CustomEvent", "detail", "host",
    `return ${ARTIFACT_HANDOFF_CLIENT_SCRIPT}(detail, host);`)(documentMock, windowMock, globals, globals.crypto, CustomEvent, fakeDetail, host);
  const ctx = {
    showHandoff, ensureExecutors: choices.ensureExecutors, delegate: messages.delegate,
    state: () => ({ ...targeting, curId: session.curId, files: tray.files.slice(), executors: choices.executors.slice() }),
  };

  // 1. Load offers: healthy external executor renders; broken state reader is omitted and cannot be selected.
  await ctx.ensureExecutors(true);
  const buttons = () => row.querySelectorAll("[data-artifact-executor]");
  assert.deepEqual(buttons().map(button => button.dataset.artifactExecutor), [EXT_EXECUTOR_ID]);
  assert.equal(buttons()[0]!.textContent, "Hand to External Studio");

  // Clicking healthy external executor dispatches molis:assistant-message with actual plugin UUID (not Coding).
  documentMock.dispatchEvent({ type: "click", target: buttons()[0]! });
  assert.equal(dispatchedMessages.length, 1);
  assert.equal(dispatchedMessages[0]!.executor, EXT_EXECUTOR_ID);
  await ctx.delegate({ ...dispatchedMessages[0]!, text: "", work_id: null });
  assert.equal(ctx.state().nextExec, EXT_EXECUTOR_ID);
  assert.equal(ctx.state().files.length, 1);
  assert.equal(toasts.length, 0);

  // Clicking "Hand to the Assistant" resets nextExec back to "assistant".
  documentMock.dispatchEvent({ type: "click", target: assistantButton });
  assert.equal(dispatchedMessages.length, 2);
  assert.equal(dispatchedMessages[1]!.executor, undefined);
  await ctx.delegate({ ...dispatchedMessages[1]!, text: "", work_id: null });
  assert.equal(ctx.state().nextExec, "assistant");

  // 2. Trying to delegate to broken executor (state read failed) is rejected without falling back to Assistant.
  const filesBeforeBroken = ctx.state().files.length;
  await ctx.delegate({
    message_id: "broken-click",
    purpose: "delegate",
    source: { surface: "artifacts", title: "Result" },
    object: { kind: "artifact", id: ARTIFACT_VERSION_UUID, title: "Release Brief", version: 1 },
    materials: [{ title: "Broken mat", text: "Body" }],
    executor: BROKEN_EXECUTOR_ID,
    text: "",
    work_id: null,
  });
  assert.equal(toasts.at(-1), "state read failed");
  assert.equal(ctx.state().files.length, filesBeforeBroken, "rejected executor delegation must not attach materials to Assistant");

  // 3. Mid-session removal race: executor removed on server before plugins-changed fired.
  // Clicking the stale button refreshes offers, rejects delegation cleanly, removes the stale button, and never falls back to Assistant.
  serverOffers = [];
  const staleButton = buttons()[0]!;
  documentMock.dispatchEvent({ type: "click", target: staleButton });
  const staleMessage = dispatchedMessages.at(-1)!;
  assert.equal(staleMessage.executor, EXT_EXECUTOR_ID);
  const filesBeforeStale = ctx.state().files.length;
  await ctx.delegate({ ...staleMessage, text: "", work_id: null });
  assert.equal(toasts.at(-1), enText("workbench.assistant-executor.executor-cannot-be-used-right-now"));
  assert.equal(ctx.state().files.length, filesBeforeStale, "stale executor click must not silently fall back to Assistant");
  assert.deepEqual(buttons(), [], "stale button is removed after live executor refresh");

  // 4. Mid-session removal via molis-work:plugins-changed immediately strips the button even before fetch resolves.
  serverOffers = [{
    plugin_id: EXT_EXECUTOR_ID,
    title: "External Studio",
    session_kind: "ext_session",
    capability_ids: { "session.update": `${EXT_EXECUTOR_ID}.session.update`, "run.start": `${EXT_EXECUTOR_ID}.run.start` },
    modes: [{ id: "execute", title: "Execute" }],
    default_mode: "execute",
  }];
  await ctx.ensureExecutors(true);
  assert.deepEqual(buttons().map(button => button.dataset.artifactExecutor), [EXT_EXECUTOR_ID]);
  serverOffers = [];
  documentMock.dispatchEvent({ type: "molis-work:plugins-changed", detail: { came: [], gone: [EXT_EXECUTOR_ID] } });
  assert.deepEqual(buttons(), [], "molis-work:plugins-changed immediately removes buttons for removed executors");
  assert.equal(ctx.state().nextExec, "assistant");
  assert.equal(panelOpened, true);

  // 5. Transient GET /api/assistant/executors failure pushes null (not []), preserving server-rendered executor buttons.
  const serverBtn = documentMock.createElement("button");
  serverBtn.dataset.artifactHand = EXT_EXECUTOR_ID;
  serverBtn.dataset.artifactExecutor = EXT_EXECUTOR_ID;
  row.append(serverBtn);
  failOffersFetch = true;
  await ctx.ensureExecutors(true);
  ctx.showHandoff();
  assert.deepEqual(buttons().map(button => button.dataset.artifactExecutor), [EXT_EXECUTOR_ID], "transient executors fetch error must not wipe server-rendered buttons");
  failOffersFetch = false;

  // 6. Fresh server fragment omitting a revoked executor is never overwritten by stale knownExecutors on showHandoff().
  serverOffers = [{
    plugin_id: EXT_EXECUTOR_ID,
    title: "External Studio",
    session_kind: "ext_session",
    capability_ids: { "session.update": `${EXT_EXECUTOR_ID}.session.update`, "run.start": `${EXT_EXECUTOR_ID}.run.start` },
    modes: [{ id: "execute", title: "Execute" }],
    default_mode: "execute",
  }];
  await ctx.ensureExecutors(true);
  // Simulate loading a fresh server fragment where EXT_EXECUTOR_ID was omitted after UPS revocation.
  buttons().forEach(button => button.remove());
  ctx.showHandoff();
  assert.deepEqual(buttons(), [], "fresh server fragment omitting an executor must not be repopulated from stale knownExecutors");

  // 7. Clicking Hand to <Executor> when an Assistant work already exists for the artifact starts a new work for that executor.
  existingWork = { work_id: "w-assistant-1", executor: { kind: "assistant" }, scope: { project_id: "proj-1" } };
  const startCallsBefore = startNewCalls;
  await ctx.delegate({
    message_id: "delegate-over-assistant-work",
    purpose: "delegate",
    source: { surface: "artifacts", title: "Result" },
    object: { kind: "artifact", id: ARTIFACT_VERSION_UUID, title: "Release Brief", version: 1 },
    materials: [{ title: "Release Brief", text: "Body" }],
    executor: EXT_EXECUTOR_ID,
    text: "",
    work_id: null,
  });
  assert.equal(startNewCalls, startCallsBefore + 1, "delegating to a plugin executor over an existing Assistant work must call startNew()");
  assert.equal(ctx.state().curId, null);
  assert.equal(ctx.state().nextExec, EXT_EXECUTOR_ID);
});

test("one look that fails does not take a plugin off the list of who takes work: it is asked again the next time, and what it then says is kept", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-known-executors-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const id = "c2b0f5d8-1a57-4c39-9a41-6f5f0e9b7d10", state = { modes: [{ id: "make", title: "Maker", role_id: "maker" }], default_mode: "make", images: false };
  let asked = 0;
  const client = { discover: async () => roleViews(id, "Workshop", "made_thing"), invoke: async () => { if (++asked === 1) throw new Error("timed out once"); return state; } };
  const seen: unknown[] = [];
  for (let look = 0; look < 4; look++) seen.push((await knownExecutors(client as never, { homeDirectory: home, projectId: "p" }))[0]!.state ?? null);
  assert.deepEqual([seen, asked], [[null, state, state, state], 2]);
});
