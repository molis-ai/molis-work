import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { observationActions, type ObservationFactInput, type ObservationQueryInput, type ObservationSummaryInput } from "@molis-ai/molis-work-contracts/services/observation";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ObservationLayer, observationKeys, type ObservationEnvironment } from "@molis-ai/molis-work-service-observation";
import "./observation-block.js";
import { permitsInOneSpace } from "./plugin-permits.js";
import { typedActionClient } from "./typed-actions.js";

export const person = (extra: Partial<ActionCallContext> = {}): ActionCallContext =>
  ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "p1", permissions: [], ...extra });

export const pluginCaller = (plugin_id: string, project_id = "p1", install_id = `${plugin_id}-install`): ActionCallContext => person({
  audience: "plugin", actor_id: `plugin:${plugin_id}`, project_id, principal: { kind: "plugin", plugin_uuid: plugin_id },
  host_plugin: { plugin_id, install_id, actor_id: `plugin:${plugin_id}`, project_id, declaration: { manifest: {} as never }, assertActive: () => {} },
});

/**
 * A Home's observation layer behind its real actions and the kernel's real exit, with the projects a test names. `host` adds what the Host
 * would give the layer beside them (the person's model prices, 75-A).
 */
export function observationHome(t: TestContext, projects: readonly string[] = ["p1", "p2"], start = "2026-12-01T08:00:00.000Z", host: Pick<ObservationEnvironment, "modelBilling" | "readableProjects"> = {}) {
  const home = mkdtempSync(join(tmpdir(), "observation-home-")), secrets = new Map<string, string>();
  let clock = Date.parse(start);
  const env: ObservationEnvironment = { platformVersion: "0.test", now: () => new Date(clock), projectClass: id => projects.includes(id) ? "user" : undefined, readableProjects: async () => [...projects], ...host };
  const layer = new ObservationLayer({ home, env, flushDelayMs: 5, keys: has => observationKeys({ get: key => secrets.get(key) ?? null,
    createIfAbsent: (key, value) => { if (secrets.has(key)) return false; secrets.set(key, value); return true; } }, has) });
  const actions = new ActionService(undefined, { pluginPermits: permitsInOneSpace, observed: (caller, action, value) => layer.observed(caller, action, value) });
  const bound = layer.actions(() => {});
  actions.registerProvider({ provider: { provider_id: "system.observation", title: "工作记录", kind: "system" }, definitions: bound.definitions, handlers: bound.handlers });
  t.after(() => { layer.close(); rmSync(home, { recursive: true, force: true }); });
  const service = typedActionClient(actions);
  return {
    home, layer, service, user: bindActionClient(actions, person),
    at: (iso: string) => { clock = Date.parse(iso); },
    report: (caller: ActionCallContext, ...facts: ObservationFactInput[]) => service.invoke(caller, observationActions.report, { facts }),
    /** What is on record, after what waits is written. */
    records: async (input: ObservationQueryInput = {}, caller = person({ project_id: projects[0]! })) => { layer.flush(); return (await service.invoke(caller, observationActions.recordsQuery, { limit: 500, ...input })).records; },
    summary: (input: ObservationSummaryInput = {}, caller = person({ project_id: projects[0]! })) => { layer.flush(); return service.invoke(caller, observationActions.recordsSummarize, input); },
  };
}
