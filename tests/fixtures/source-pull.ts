import "./own-home.js";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { createSourcePullPort, IntegrationRegistry, type SourcePullPortOptions } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import type { PluginSourcePullClient, SourcePullMaterial, SourcePullOptions, SourcePullRequest, SourcePullResult } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { servicePlugin, startFixture } from "./integration-plugins.js";

export type TestSourcePullClient = Required<Pick<PluginSourcePullClient, "plan" | "pull" | "connector" | "vocabulary">>;

export async function sourceRegistry(partition?: string) {
  const registry = new IntegrationRegistry();
  await startFixture(registry, servicePlugin("rss"), partition);
  await startFixture(registry, servicePlugin("github"), partition);
  await startFixture(registry, servicePlugin("gmail"), partition);
  return registry;
}

/** Direct service fixtures use the Host and running providers. Runtime authority is covered through real invocations. */
export function createTestSourcePull(options: SourcePullPortOptions = {}): TestSourcePullClient {
  installHostUiText();
  let sources: Promise<IntegrationRegistry> | undefined;
  const port = createSourcePullPort({ integrations: () => sources ??= sourceRegistry(options.partitionId), ...options });
  const connector = port.connector!;
  const run = (options?: Partial<SourcePullOptions>) => {
    const signal = options?.signal ?? new AbortController().signal;
    return { signal, hold: options?.hold ?? (async () => {}), current: () => signal.throwIfAborted(), beforeEffect: async () => signal.throwIfAborted(),
      authorize() {}, retainProvider() {} };
  };
  return {
    vocabulary: port.vocabulary,
    plan: async request => port.plan(request),
    pull: (request, options) => port.pull(request, run(options)),
    connector: {
      catalog: () => runWithLocale("zh", () => connector.catalog()),
      configure: request => runWithLocale("zh", () => connector.configure(request, () => {})),
      pull: (request, options) => {
        if ("slot_id" in request) throw new Error("unexpected account");
        return runWithLocale("zh", () => connector.pullConfigured(request, run(options)));
      },
      async open() { throw new Error("unexpected account"); },
      async verifyDelivery() { throw new Error("unexpected account"); },
      async adapt() { throw new Error("unexpected account"); },
      async accounts() { return {}; },
    },
  };
}

/** Feed business tests can supply the same prepared materials for either transport. */
export function withMaterials(client: TestSourcePullClient, pull: TestSourcePullClient["pull"]): TestSourcePullClient {
  return { ...client, pull, connector: { ...client.connector, async pull(request, options) {
    if ("slot_id" in request) throw new Error("unexpected account");
    const result = await pull(request as never, options as SourcePullOptions);
    const at = new Date().toISOString();
    return { receipt_id: request.operation_id, driver_id: request.integration_id, started_at: at, completed_at: at, result: {
      ok: true, mode: "fixture", cursor_after: request.cursor,
      events: result.materials.map(evidence => ({ raw_event_id: evidence.id, provider_dedupe_id: evidence.candidate_id,
        occurred_at: at, observed_at: at, payload: {}, evidence })),
      details: { ...result, outcome: "completed", receipts: [], budget: {} },
    } };
  } } };
}

export async function completedSourcePull(_client: TestSourcePullClient, request: SourcePullRequest, options: SourcePullOptions,
  materials: readonly SourcePullMaterial[] = []): Promise<SourcePullResult> {
  if (materials.length) await options.hold(materials.map(material => material.content_ref));
  return { operation_id: request.operation_id, intent_fingerprint: request.kind === "web_query" ? (await _client.plan(request)).intent_fingerprint : request.operation_id,
    outcome: "completed", requirement_met: true, materials, receipts: [], budget: {}, warnings: [] };
}
