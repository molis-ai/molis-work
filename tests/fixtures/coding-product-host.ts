import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createSingleHomeTestWebServer } from "./local-web-core.js";
import { ModelProviderStore } from "@molis-ai/molis-work-service-models";
import { MODEL_PROVIDER_TEMPLATES } from "@molis-ai/molis-work-service-models/testing";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ensureSystemAgentService, LOCALE_COOKIE, recordProjectEnabledConsentAtHome, workspaceRefFor } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { LocalSqliteStorage, createFileSecretStore, runWithMolisWorkHome, resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import type { AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { closeInOrder } from "./ordered-cleanup.js";
import { cogniaModelResponse } from "./cognia-model-response.js";
import { isKnowledgeOrganize, organizedCard } from "./knowledge-organize.js";
import { isMemoryExtract, MEMORY_EXTRACT_EMPTY, memoryUpkeepNothing } from "./memory-extract.js";
import { CODING_SESSION_TITLE_ANSWER, isCodingSessionTitle } from "./coding-session-title.js";
import { isWorkTitle, WORK_TITLE_ANSWER } from "./work-title.js";
import { secondLookAnswer } from "@molis-ai/molis-work-test-kit";
import { LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";

export type CodingProviderRequest = { tools?: Array<{ name: string; description: string }>; system?: string | Array<{ type: string; text?: string }>; messages: Array<{ content: string | Array<{ type: string; text?: string }> }> };

/** The same answer with what the model thought first, one of its own each time (`THOUGHT_<n>`), as the Messages API signs it. */
function thinkingFirst(stream: string, thought: string): string {
  const block = [{ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }, { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: thought } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: `signed-${thought}` } }, { type: "content_block_stop", index: 0 }];
  const events = stream.split("\n\n").filter(Boolean).map(event => JSON.parse(event.slice(event.indexOf("data: ") + 6)) as { type: string; index?: number });
  return [events[0]!, ...block, ...events.slice(1).map(event => event.index === undefined ? event : { ...event, index: event.index + 1 })].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

/** The same answer as a Chat Completions stream. */
function chatFrames(stream: string): string {
  const frames: string[] = [], send = (choice: object) => frames.push(`data: ${JSON.stringify({ choices: [{ index: 0, ...choice }] })}\n\n`);
  for (const line of stream.split("\n")) {
    if (!line.startsWith("data: ")) continue;
    const { index, content_block, delta } = JSON.parse(line.slice(6)) as { index?: number; content_block?: { type: string; id: string; name: string }; delta?: { text?: string; thinking?: string; partial_json?: string; stop_reason?: string } };
    if (content_block?.type === "tool_use") send({ delta: { tool_calls: [{ index, id: content_block.id, type: "function", function: { name: content_block.name, arguments: "" } }] } });
    if (delta?.thinking) send({ delta: { reasoning_content: delta.thinking } });
    if (delta?.text) send({ delta: { content: delta.text } });
    if (delta?.partial_json) send({ delta: { tool_calls: [{ index, function: { arguments: delta.partial_json } }] } });
    if (delta?.stop_reason) send({ delta: {}, finish_reason: delta.stop_reason === "tool_use" ? "tool_calls" : "stop" });
  }
  return frames.join("") + "data: [DONE]\n\n";
}

/** Real HTTP, catalog, workspace authorization, Agent Host and the installed SDK; only the provider response is controlled. */
export async function codingProductHost(t: TestContext, respond: (request: CodingProviderRequest, turn: number) => Response | Promise<Response>, options: {
  pluginFixtures?: NonNullable<ConstructorParameters<typeof MolisWorkLocalHost>[0]>["pluginFixtures"];
  /** What the person enables in both projects; Coding brings Git. Diff is reachable only when listed (S-72). */
  plugins?: readonly string[];
  /**
   * Answer the Home's background memory work, the extraction after a completed round (memory.extract, sweep-07 / P1-21) and the questions of upkeep, aside with nothing found,
   * so `respond` and `requests` see only the rounds' own calls. Off for tests that script the extraction themselves.
   */
  memoryExtractAside?: boolean;
  /** `respond` answers another AI's look at what a round changed (115-8) as well. Otherwise each is answered with nothing found. */
  looks?: "scripted";
  /** The provider speaks Chat Completions, as a service known to cache by exact prefix does (`ModelWireTraits`). */
  chatCompletions?: true;
  /** The model thinks before every answer, and the provider is set to it. */
  thinking?: true;
  /** The person's own language servers (`language-servers.json`), there before the Host is. */
  languageServers?: readonly object[];
  /** Where the sessions of other tools are, and the tools themselves. */
  sessions?: NonNullable<ConstructorParameters<typeof MolisWorkLocalHost>[0]>["sessions"];
} = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "coding-product-"))), directory = join(home, "work");
  const previousBackend = process.env.MOLIS_WORK_SECRET_BACKEND; process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  let release = async () => {};
  let closing: Promise<void> | undefined;
  const close = () => closing ??= release();
  let stopProvider = async () => {};
  // One hook for everything: a hook that fails stops the ones after it, and a server left open keeps the test process alive.
  t.after(() => closeInOrder("Coding product host", [["Local Host", close], ["model server", () => stopProvider()], ["secret backend", () => {
    if (previousBackend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previousBackend;
    resetSecretStoreCache();
  }], ["temporary Home", () => rm(home, { recursive: true, force: true })]]));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  await mkdir(directory);
  if (options.languageServers) await writeFile(join(home, "language-servers.json"), JSON.stringify({ servers: options.languageServers }));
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
      const night = memoryUpkeepNothing(body), result = isCodingSessionTitle(JSON.stringify(payload.system ?? payload.messages)) ? cogniaModelResponse(CODING_SESSION_TITLE_ANSWER)
        : !options.looks && secondLookAnswer(body) ? secondLookAnswer(body)!
        : isKnowledgeOrganize(body) ? cogniaModelResponse(organizedCard) : isWorkTitle(body) ? cogniaModelResponse(WORK_TITLE_ANSWER)
        : options.memoryExtractAside && isMemoryExtract(body) ? cogniaModelResponse(MEMORY_EXTRACT_EMPTY)
        : options.memoryExtractAside && night !== undefined ? cogniaModelResponse(night) : await respond(payload, requests.push(payload));
      response.writeHead(result.status, Object.fromEntries(result.headers)); const text = await result.text(), answer = options.thinking && text.startsWith("event: ") ? thinkingFirst(text, `THOUGHT_${providerRequests.length}`) : text;
      response.end(options.chatCompletions ? chatFrames(answer) : answer);
    } catch (error) { response.writeHead(500).end(error instanceof Error ? error.message : String(error)); }
  });
  {
    await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
    stopProvider = async () => { provider.closeAllConnections(); await new Promise<void>(resolve => provider.close(() => resolve())); };
  }
  const providerAddress = provider.address(); assert.ok(providerAddress && typeof providerAddress === "object");
  const base = `http://127.0.0.1:${providerAddress.port}`, endpoint = base + (options.chatCompletions ? "/chat/completions" : "/v1/messages"), credential = randomUUID();
  const provides = options.chatCompletions ? { base_url: base, api_format: "openai-chat-completions" as const } : { base_url: endpoint, api_format: "anthropic-messages" as const };
  if (options.chatCompletions) {
    // How a service reads a request is known by its address, from the shipped list.
    const known = MODEL_PROVIDER_TEMPLATES as Array<typeof MODEL_PROVIDER_TEMPLATES[number]>, wire = known.find(one => one.template_id === "deepseek")!.wire;
    const here = { template_id: "fixture", display_name: "Fixture", ...provides, models: [], key_hint: "", ...(wire ? { wire } : {}) };
    known.push(here);
    t.after(() => { known.splice(known.indexOf(here), 1); });
  }
  const connection = withConnectorConnections(home, store => store.createToken({ serviceId: "model-api", displayName: "Controlled SSE", token: credential }));
  withConnectorConnections(home, store => store.assertTarget(connection.connection_id, "model-api", endpoint));
  const database = new LocalSqliteStorage(join(home, "projects", "catalog.db"));
  try { new ModelProviderStore({ db: database.db, secrets: runWithMolisWorkHome(home, () => createFileSecretStore()) }).upsert({
    provider_id: "fixture", display_name: "Controlled SSE", ...provides, ...(options.thinking ? { thinking: "adaptive" as const } : {}), credential_ref: connection.credential_ref!,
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
  const release = () => closeInOrder("Coding product host", [
    ["web server", () => { server.closeAllConnections(); return new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }],
    ["Local Host", () => host.close()],
  ]);
    return { host, server, origin, controlToken, release };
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
  /** The same from Coding's own open page, as the shell sends what its frame asks for. */
  const pages = new Map<string, string>();
  const onPage = async <Output>(projectId: string, path: string, body: unknown, method = "POST"): Promise<{ status: number; body: Output }> => {
    const { origin, controlToken } = current, key = JSON.stringify([origin, projectId]);
    const post = (at: string, sent: unknown, page?: string) => fetch(origin + `/projects/${projectId}` + at, { method: page ? method : "POST", body: JSON.stringify(sent), headers: { origin, "content-type": "application/json",
      "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID(), ...(page ? { "x-molis-plugin-page": page } : {}) } });
    if (!pages.has(key)) {
      const opened = await post("/api/host/plugin-pages", { plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" });
      assert.equal(opened.status, 200, await opened.clone().text());
      pages.set(key, (await opened.json() as { page_id: string }).page_id);
    }
    const response = await post(path, body, pages.get(key));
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
    let off = () => {}; const timer = setTimeout(() => { off(); reject(new Error("controlled Coding Run did not finish")); }, 45_000);
    off = adapter.observe(ref, view => { if (!["completed", "failed", "cancelled"].includes(view.phase)) return;
      clearTimeout(timer); queueMicrotask(() => off()); resolve(view); });
  });
  return { home, get origin() { return current.origin; }, get host() { return current.host; }, get controlToken() { return current.controlToken; }, directory, project, other, workspaceId, call, onPage, ended, requests, providerRequests, providerEndpoint: endpoint, close,
    get server() { return current.server; },
    get web() { return new LocalHostHttpClient(current); },
    async restart() { await close(); current = await open(); release = current.release; closing = undefined; },
  };
}
