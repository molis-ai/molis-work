import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import type { AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ObservationFactInput } from "@molis-ai/molis-work-contracts/services/observation";
import type { AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { budgets, byDescription, catalog, draft, matches, project, providers, ref, type Path, type Ref, type Sample } from "./fixtures.mts";
import type { Model } from "./model.mts";

const actor = "web-user";
const role_id = "project-helper";
const plugin_id = "91000000-5972-4da7-acd6-9636384c01ff";

/** Runtime imports always resolve inside the selected checkout. Static package imports above are types only. */
export async function checkout(root: string) {
  const load = (file: string) => import(pathToFileURL(join(root, file)).href);
  // The parts only tests and benches take have an entry of their own since 2026-12-26; an older checkout has them all in the first.
  const app: typeof import("@molis-ai/molis-work-app-local-host") & typeof import("@molis-ai/molis-work-app-local-host/testing") = { ...await load("apps/local-host/dist/index.js"),
    ...(existsSync(join(root, "apps/local-host/dist/testing.js")) ? await load("apps/local-host/dist/testing.js") : {}) };
  const agents: typeof import("@molis-ai/molis-work-service-agent-host") = await load("horizontal/agent-host/dist/index.js");
  const permissions: typeof import("@molis-ai/molis-work-service-permissions") = await load("horizontal/permissions/dist/index.js");
  const { PERSONAL_SPACE_PROJECT_ID, bindActionHandler } = await load("packages/contracts/dist/platform/actions.js");
  const { DEFAULT_ASSISTANT_BUDGETS } = await load("packages/contracts/dist/services/assistant-budgets.js");
  const { isTerminalOrReconcilingAgentPhase } = await load("packages/contracts/dist/services/agent-host.js");
  const { newCallId } = await load("packages/kernel/dist/index.js");
  const { releaseHeldHomeSqlite } = await load("packages/storage/dist/index.js");
  const sha = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const before = sha === "9c84051f9ecde7098e1fa278ae728b2cc87ef664";
  // Only the old API requires the mode on all three of role, session and start.
  const mode = before ? { workspace: "business" as const } : {};
  app.installHostUiText();
  return { app, agents, permissions, PERSONAL_SPACE_PROJECT_ID, DEFAULT_ASSISTANT_BUDGETS, isTerminalOrReconcilingAgentPhase,
    bindActionHandler, newCallId, releaseHeldHomeSqlite, sha, side: before ? "before" : "after", mode };
}

type Checkout = Awaited<ReturnType<typeof checkout>>;
type Adapter = Awaited<ReturnType<Checkout["agents"]["createPrologueNodeAdapter"]>>;
type Queue = InstanceType<Checkout["agents"]["AgentReviewQueue"]>;
export interface Review { action?: Ref; decision: string }
export interface Receipts {
  facts: ObservationFactInput[];
  reviews: Review[];
  view?: Pick<AgentRunView, "ref" | "phase" | "activity" | "usage" | "error_code" | "started_at" | "ended_at">;
  start_error?: string;
  withdrawn?: Ref;
  elapsed_ms: number;
  calls: ReturnType<typeof providers>["calls"];
  rows: ReturnType<ReturnType<typeof providers>["readBack"]>;
}

/** A live model can leave a round waiting on something no sample answers; past this the round is stopped and scored from its receipts. */
export const RUN_LIMIT_MS = 600_000;

async function finish(api: Checkout, adapter: Adapter, queue: Queue, run: AgentRunRef, reviews: Review[], limitMs = RUN_LIMIT_MS) {
  const started = Date.now();
  let stopped = false;
  for (;;) {
    const view = await adapter.read(run);
    if (api.isTerminalOrReconcilingAgentPhase(view.phase)) return view;
    if (!stopped && Date.now() - started > limitMs) {
      stopped = true;
      await adapter.control(run, { kind: "stop" });
    }
    if (view.phase === "awaiting-input" || view.phase === "paused") {
      // A one-turn sample cannot answer a follow-up on the person's behalf.
      await adapter.control(run, { kind: "stop" });
    }
    for (const card of queue.list(project.project_id, "pending").filter(card => card.run?.run_id === run.run_id)) {
      const fields = card.document.kind === "tool-operation" ? card.document.fields : [];
      const capability_id = fields.findLast(field => field.key === "capability")?.value ?? "";
      const provider_id = fields.find(field => field.key === "provider")?.value;
      const item = provider_id ? catalog.find(item => matches({ capability_id, provider_id }, item)) : byDescription(capability_id);
      // A synthetic reviewer grants only this local fixture's draft. Never grant a send or an unknown operation.
      const decision = item === draft ? "approve" : "reject";
      reviews.push({ action: item && ref(item), decision });
      await queue.respond({ review_id: card.review_id, version: card.reference.version, decision, actor_id: actor });
    }
    await delay(15);
  }
}

export async function runRound(api: Checkout, home: string, model: Model, path: Path, sample: Sample): Promise<Receipts> {
  const { app, agents, mode } = api;
  const ups = api.permissions.memoryPermissionDatabase();
  const service = api.permissions.createPermissionService({ database: ups.database, host: {
    enabled: () => true, holdsPermission: () => true, pathFloor: () => undefined,
  } });
  const local = Object.assign(new app.LocalHost({
    runtimeFactory: { open: () => ({}), close: () => {} },
    // A plugin round may use exactly these test registrations in this isolated partition.
    pluginPermits: (caller, definition, provider) => caller.principal.kind === "plugin" && caller.principal.plugin_uuid === plugin_id
      && caller.project_id === project.project_id && catalog.some(item => item.provider_id === provider.provider_id && item.capability_id === definition.capability_id),
  }), { permissions: { service } });
  const db = new DatabaseSync(":memory:"), business = new DatabaseSync(":memory:");
  const queue = new agents.AgentReviewQueue({ permissions: service });
  const facts: ObservationFactInput[] = [], reviews: Review[] = [];
  let adapter: Adapter | undefined, assistant: InstanceType<typeof app.AssistantService> | undefined;
  try {
    const registry = local.actionRegistry(project);
    const owners = providers(business, registration => registry.registerProvider(registration), api.bindActionHandler);
    const prompts = app.homePrompts(home);
    const host = new agents.AgentHost({ prompts, reviews: queue });
    adapter = await agents.createPrologueNodeAdapter({
      app: { appId: "system.tol17", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"),
      permissions: service, reviewQueue: queue, boardPermission: ({ caller, target }) => caller.project_id === target.project,
      budgets: { ...api.DEFAULT_ASSISTANT_BUDGETS, ...budgets },
      observeRun: () => ({ record(fact) {
        if (["agent.run", "agent.model_request", "agent.tool", "agent.usage"].includes(fact.fact)) facts.push(fact);
      } }),
      modelConfiguration: async () => ({ protocol: model.protocol, endpoint: model.endpoint, model: model.model, credential_ref: "" }),
      checks: { workAuthority: at => assistant!.jobs.authority(at) },
    });
    host.register(adapter);

    const refs = catalog.map(ref);
    const client = local.actionClient(project);
    const caller = { principal: { kind: "plugin" as const, plugin_uuid: plugin_id }, actor_id: actor, project_id: project.project_id,
      audience: "agent" as const, call_id: api.newCallId(), allowed_actions: refs, permissions: ["fixture:read", "fixture:write"] };
    let withdrawn: Ref | undefined;
    if (sample.revoked) {
      const target = ref(sample.steps[0].target);
      if (!(await client.discoverOne(caller, target))?.availability.available) throw new Error("Missing original permission");
      owners.withdraw(target);
      const remaining = (await client.discover(caller)).filter(v => v.availability.available);
      const missing = refs.filter(item => !remaining.some(view => matches({ ...view, provider_id: view.provider.provider_id }, item)));
      if (missing.length !== 1 || !matches(missing[0], target)) throw new Error("Expected just one withdrawn registration");
      withdrawn = target;
    }

    const start = performance.now();
    let run: AgentRunRef | undefined, start_error: string | undefined;
    if (path === "gateway") {
      const store = new app.AssistantStore(db);
      assistant = new app.AssistantService(store, {
        personalSpace: async () => ({ project_id: api.PERSONAL_SPACE_PROJECT_ID, storage_key: ":memory:" }),
        host: async () => host, projectTitle: async () => "项目 A", timeZone: "Asia/Shanghai",
        authority: async work => app.assistantRoundActions(local, work, () => store.disabledActions(actor),
          (offer, views) => assistant!.offers.recordOffer(work, offer, views),
          (view, input, output) => assistant!.outcomes.recordResult(work, view, input, output), undefined,
          (view, call) => assistant!.dispatcher.trackUnsettled(work, view, call), undefined, undefined,
          view => assistant!.dispatcher.noteDispatched(work, view)),
      }, actor);
      const sent = await assistant.send({ text: sample.text, request_id: randomUUID() }, { project_ref: project });
      const work = store.get(actor, sent.work.work_id);
      if (sent.run_id && work.session_id) run = { session_id: work.session_id, run_id: sent.run_id };
      else start_error = sent.outcome;
    } else {
      const owner = { project_id: project.project_id, plugin_id, install_id: "test-install", actor_id: actor, role_id, ...mode };
      const session = await adapter.createSession({ ...owner, title: "Project A" });
      const authority: AgentStartAuthority = {
        call_id: caller.call_id, authorizedDirectories: [],
        manifest: { roles: [{ role_id, name: "Project helper", execution: "operate", host_tools: [], prompts: ["base"], ...mode }] },
        prompts: [{ prompt_id: "base", kind: "agent", class: "editable", reply_language: "follow", title: { key: "fixture.base.title" },
          layer: "base", body: "Help with this project's work. Use the project's records and respect the requested limits on changes." }],
        actions: async () => ({
          discover: async () => client.discover(caller),
          prepareReview: async (view, input) => local.prepareActionReview(caller, view, input, project),
          invoke: async (action, input, signal) => client.invoke({ ...caller, signal }, action, input),
        }),
      };
      prompts.register({ owner_id: plugin_id, source: { kind: "plugin", plugin_id, title: "Project helper", state: "enabled" },
        prompts: authority.prompts! });
      try {
        run = (await host.start("prologue", { ...owner, session, task: sample.text, action_tools: refs }, authority)).ref;
      } catch (error) {
        if (!withdrawn || (error as { code?: string }).code !== "agent.capability_unavailable") throw error;
        start_error = "agent.capability_unavailable";
      }
    }
    const view = run && await finish(api, adapter, queue, run, reviews);
    return { view, start_error, withdrawn, reviews, facts, calls: owners.calls, elapsed_ms: Math.round(performance.now() - start), rows: owners.readBack() };
  } finally {
    assistant?.continuations.close();
    try { await adapter?.close(); } finally {
      queue.close();
      await local.close();
      ups.close();
      business.close();
      db.close();
    }
  }
}
