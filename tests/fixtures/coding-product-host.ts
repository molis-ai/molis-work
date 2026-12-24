import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createSingleHomeTestWebServer } from "./local-web-core.js";
import { ModelProviderStore } from "@molis-ai/molis-work-service-models";
import { ensureSystemAgentService, LOCALE_COOKIE, MolisWorkLocalHost, recordProjectEnabledConsentAtHome, workspaceRefFor } from "@molis-ai/molis-work-app-local-host";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { LocalSqliteStorage, createFileSecretStore, runWithMolisWorkHome, resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import type { AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { cogniaModelResponse } from "./cognia-model-response.js";
import { isKnowledgeOrganize, organizedCard } from "./knowledge-organize.js";
import { isMemoryExtract, MEMORY_EXTRACT_EMPTY } from "./memory-extract.js";
import { CODING_SESSION_TITLE_ANSWER, isCodingSessionTitle } from "./coding-session-title.js";
import { isWorkTitle, WORK_TITLE_ANSWER } from "./work-title.js";
import { LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";

export type CodingProviderRequest = { tools?: Array<{ name: string; description: string }>; system?: string | Array<{ type: string; text?: string }>; messages: Array<{ content: string | Array<{ type: string; text?: string }> }> };

/** Real HTTP, catalog, workspace authorization, Agent Host and the installed SDK; only the provider response is controlled. */
export async function codingProductHost(t: TestContext, respond: (request: CodingProviderRequest, turn: number) => Response | Promise<Response>, options: {
  pluginFixtures?: NonNullable<ConstructorParameters<typeof MolisWorkLocalHost>[0]>["pluginFixtures"];
  /** What the person enables in both projects; Coding brings Git. Diff is reachable only when listed (S-72). */
  plugins?: readonly string[];
  /**
   * Answer the Home's background memory extraction after a completed round (memory.extract, sweep-07 / P1-21) aside with empty drafts,
   * so `respond` and `requests` see only the rounds' own calls. Off for tests that script the extraction themselves.
   */
  memoryExtractAside?: boolean;
  /** Where the sessions of other tools are, and the tools themselves. */
  sessions?: NonNullable<ConstructorParameters<typeof MolisWorkLocalHost>[0]>["sessions"];
} = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "coding-product-"))), directory = join(home, "work");
  const previousBackend = process.env.MOLIS_WORK_SECRET_BACKEND; process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  let release = async () => {};
  let closing: Promise<void> | undefined;
  const close = () => closing ??= release();
  t.after(async () => { try { await close(); } finally {
    if (previousBackend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previousBackend;
    resetSecretStoreCache(); await rm(home, { recursive: true, force: true });
  } });
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  await mkdir(directory);
  const project = await catalog.createProject({ display_name: "Coding product path", actor_id: "web-user" });
  const other = await catalog.createProject({ display_name: "Other material owner", actor_id: "web-user" });
  for (const row of [project, other]) for (const plugin_id of options.plugins ?? [builtinPluginUuid("coding")]) catalog.addProjectPlugin({ project_id: row.project_id, plugin_id, actor_id: "web-user" });
  // The person turned these plugins on (Coding and the Git it brings), as the product's own entries record it (决定 70 行为即授权; batch 113
  // P3): their agreement to the services those plugins use only on a stored allow.
  for (const row of [project, other]) await recordProjectEnabledConsentAtHome(home, row.project_id, catalog.listProjectPlugins(row.project_id));
  catalog.close();
  const requests: CodingProviderRequest[] = [];
  // Every Provider request, including Knowledge and invalid JSON; kept in memory, never printed as diagnostics.
  const providerRequests: string[] = [];
  const provider = createServer(async (request, response) => {
    try {
      let body = "";
      for await (const chunk of request.setEncoding("utf8")) body += chunk;
      providerRequests.push(body);
      const payload = JSON.parse(body) as CodingProviderRequest;
      // Naming a new Coding session is a separate draft. Keep that response out of the scripted turns of its running task.
      const result = isCodingSessionTitle(JSON.stringify(payload.system ?? "")) ? cogniaModelResponse(CODING_SESSION_TITLE_ANSWER)
        : isKnowledgeOrganize(body) ? cogniaModelResponse(organizedCard) : isWorkTitle(body) ? cogniaModelResponse(WORK_TITLE_ANSWER)
        : options.memoryExtractAside && isMemoryExtract(body) ? cogniaModelResponse(MEMORY_EXTRACT_EMPTY) : await respond(payload, requests.push(payload));
      response.writeHead(result.status, Object.fromEntries(result.headers)); response.end(await result.text());
    } catch (error) { response.writeHead(500).end(error instanceof Error ? error.message : String(error)); }
  });
  {
    await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
    t.after(async () => { provider.closeAllConnections(); await new Promise<void>(resolve => provider.close(() => resolve())); });
  }
  const providerAddress = provider.address(); assert.ok(providerAddress && typeof providerAddress === "object");
  const endpoint = `http://127.0.0.1:${providerAddress.port}/v1/messages`, credential = randomUUID();
  const connection = withConnectorConnections(home, store => store.createToken({ serviceId: "model-api", displayName: "Controlled SSE", token: credential }));
  withConnectorConnections(home, store => store.assertTarget(connection.connection_id, "model-api", endpoint));
  const database = new LocalSqliteStorage(join(home, "projects", "catalog.db"));
  try { new ModelProviderStore({ db: database.db, secrets: runWithMolisWorkHome(home, () => createFileSecretStore()) }).upsert({
    provider_id: "fixture", display_name: "Controlled SSE", base_url: endpoint, api_format: "anthropic-messages", credential_ref: connection.credential_ref!,
    models: [{ model_id: "fixture-model", enabled: true }],
  }); } finally { database.close(); }
  const open = async () => {
  const host: MolisWorkLocalHost = new MolisWorkLocalHost({ homeDirectory: home,
    ...(options.pluginFixtures ? { pluginFixtures: options.pluginFixtures } : {}), ...(options.sessions ? { sessions: options.sessions } : {}),
    workspacesFor: projectId => withCatalog({ homeDirectory: home }, catalog => catalog.listWorkspaceDirectory(projectId)),
    workspaceFor: projectId => withCatalog({ homeDirectory: home }, catalog => workspaceRefFor(catalog, projectId)),
    directoriesFor: projectId => withCatalog({ homeDirectory: home }, catalog => catalog.projectDirectories(projectId)),
  }), controlToken = randomUUID();
  // Asked about every command, as the cases here count: a project is an efficient workspace until its person says otherwise (115-2).
  for (const row of [project, other]) await host.permissions!.service.setProjectTrustTier({ principal: { kind: "human", entry: "workbench" }, project_id: row.project_id }, row.project_id, "cautious");
  const withCatalog: ReturnType<MolisWorkLocalHost["configurePersonalPlanning"]> = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  const server = createSingleHomeTestWebServer({ homeDirectory: home, localHost: host, controlToken });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object"); const origin = `http://127.0.0.1:${address.port}`;
  const release = async () => { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); await host.close(); };
    return { host, origin, controlToken, release };
  };
  let current = await open(); release = current.release;
  const call = async <Output>(projectId: string, path: string, body?: unknown, locale?: "en" | "zh" | "ja", method = body === undefined ? "GET" : "POST"): Promise<{ status: number; body: Output }> => {
    const { origin, controlToken } = current;
    const response = await fetch(origin + `/projects/${projectId}` + path, { method, headers: {
      origin, "content-type": "application/json", "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID(),
      ...(locale ? { cookie: `${LOCALE_COOKIE}=${locale}` } : {}),
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as Output };
  };
  // The folder is the project's output, set in the project's settings as the person does: Coding writes and runs only there (SSC-15, SSC-17).
  type Directories = { directories: Array<{ workspace_id: string; canonical_path: string; default: boolean }>; revision: string };
  const read = await call<Directories>(project.project_id, "/api/project-settings/directories");
  assert.equal(read.status, 200, JSON.stringify(read.body));
  const set = await call<Directories>(project.project_id, "/api/project-settings/directories",
    { change: "set_default", input: { workspace_path: directory, expected_revision: read.body.revision } });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const output = set.body.directories.filter(item => item.default);
  assert.equal(output.length, 1, JSON.stringify(set.body));
  const workspaceId = output[0]!.workspace_id;
  const ended = (ref: AgentRunRef) => new Promise<AgentRunView>((resolve, reject) => {
    const adapter = ensureSystemAgentService(current.host, home).agentHost.adapter("prologue");
    let off = () => {}; const timer = setTimeout(() => { off(); reject(new Error("controlled Coding Run did not finish")); }, 15_000);
    off = adapter.observe(ref, view => { if (!["completed", "failed", "cancelled"].includes(view.phase)) return;
      clearTimeout(timer); queueMicrotask(() => off()); resolve(view); });
  });
  return { home, get origin() { return current.origin; }, get host() { return current.host; }, get controlToken() { return current.controlToken; }, directory, project, other, workspaceId, call, ended, requests, providerRequests, providerEndpoint: endpoint, close,
    get web() { return new LocalHostHttpClient(current); },
    async restart() { await close(); current = await open(); release = current.release; closing = undefined; },
  };
}
