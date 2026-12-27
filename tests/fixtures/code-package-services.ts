import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { ActionDefinition, ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginContribution, PluginHostServices, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { assertCodeRoots, confinedNodeArgs, EXTENSION_HOST_DIRECTORY, ExtensionHost, extensionHostCodeRoots, extensionHostLaunch } from "@molis-ai/molis-work-app-local-host/testing";

/**
 * A code package's `index.mjs` running in a real ExtensionHost, started with the Host's real service clients (made by the test over
 * ports it controls, so nothing leaves the machine): what a plugin's own code reaches through `context.services.*`, with every value,
 * function and error crossing between its worker and the Host as it does for an installed plugin. A handler is called inside the
 * installation's own action (`runInPluginAction`), the scope the Host's services ask for, as the Runtime calls it.
 */
export const SERVICES_PLUGIN_ID = "af56412c-a036-47f7-aa20-efeb0a8c0cc3";

/** The plugin's code: `actions` maps a capability id to the body of `async (caller, input, services, context) => { … }`. */
export function servicesCode(actions: Record<string, string>, extra = ""): string {
  const entries = Object.entries(actions).map(([id, body]) => `${JSON.stringify(id)}: async (caller, input, services, context) => { ${body} }`).join(",\n");
  return `${extra}
const handlers = {\n${entries}\n};
export default {
  start(context) {
    const services = context.services;
    return { views: [], actions: Object.entries(handlers).map(([capability_id, handle]) =>
      ({ capability_id, version: 1, handle: (caller, input) => handle(caller, input, services, context) })) };
  },
  stop() {},
};\n`;
}

/** An action definition of the plugin's, as the Runtime holds it when it runs one of its handlers. */
export function serviceAction(id: string, options: { operation?: "query" | "command"; permissions?: string[]; scheduling?: "concurrent" | "serial" } = {}): ActionDefinition {
  const operation = options.operation ?? "command";
  return { capability_id: id, operation, action: { title: id, description: "probe", scope: "project", kind: operation === "query" ? "query" : "operation",
    effect: operation === "query" ? "read" : "local_write", subject_kinds: [], audiences: ["user", "agent", "workflow", "mcp", "plugin"],
    permissions: options.permissions ?? [], scheduling: options.scheduling ?? "concurrent", input_schema: { type: "object" } } } as ActionDefinition;
}

/**
 * What a test hands its plugin as `context.services`: the Host's real clients it needs, and `probe`, the test's own channel the plugin's
 * code reports through. A worker sees only what is handed over; `ui` is the one member every activation has, and does nothing here.
 */
export type ProbeServices = Partial<PluginHostServices> & { readonly probe?: object };
const NO_UI: PluginHostServices["ui"] = { register() {}, unregister() {}, invalidate() {} };

export interface StartedPackage {
  readonly contribution: PluginContribution;
  /** Call the handler of `id` as the Runtime does: inside the installation's own action `definition`, for `caller`. */
  call(id: string, input: unknown, options?: { definition?: ActionDefinition; caller?: Partial<ActionExecutionContext>; outside?: boolean }): Promise<unknown>;
  /** End the plugin's worker, as stopping the instance does. */
  unload(): void;
}

export async function packageExtensionHost(home: string): Promise<ExtensionHost> {
  const roots = assertCodeRoots(extensionHostCodeRoots(home), { home, allowedInHome: [join(home, "plugin-packages")] });
  const launch = process.platform === "darwin" || process.platform === "linux"
    ? await extensionHostLaunch(roots)
    : { command: process.execPath, args: confinedNodeArgs(roots), cwd: EXTENSION_HOST_DIRECTORY };
  return new ExtensionHost({ launch, silenceMs: 10_000 });
}

export async function codePackageServices(t: TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "code-package-services-")));
  await mkdir(join(home, "plugin-packages"));
  const host = await packageExtensionHost(home);
  t.after(async () => { await host.stop(); await rm(home, { recursive: true, force: true }); });
  let serial = 0;
  return {
    home,
    /** Load `code` and start it with `services`, as installation `install_id` of `plugin_id` in project `project_id`. */
    async start(code: string, services: ProbeServices, identity: { install_id?: string; installation_generation?: string; project_id?: string; plugin_id?: string } = {}): Promise<StartedPackage> {
      const plugin_id = identity.plugin_id ?? SERVICES_PLUGIN_ID, install_id = identity.install_id ?? "install-sbx", installation_generation = identity.installation_generation ?? "g1";
      const key = `${plugin_id}/${++serial}`, directory = join(home, "plugin-packages", String(serial));
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "index.mjs"), code);
      const loaded = await host.load(key, join(directory, "index.mjs"), { plugin_uuid: plugin_id, name: "Services probe" });
      const context: PluginStartContext = { install_id, installation_generation, provider_id: plugin_id, plugin_id, deployment: "local", grants: [],
        ...(identity.project_id ? { project_id: identity.project_id } : {}), services: { ui: NO_UI, ...services }, requireGrant: () => {} };
      const contribution = await loaded.start(context) as PluginContribution;
      const handlers = new Map((contribution.actions ?? []).map(action => [action.capability_id, action.handle]));
      return {
        contribution,
        call(id, input, options = {}) {
          const handle = handlers.get(id);
          if (!handle) throw new Error(`${id} is not contributed`);
          const caller = { actor_id: "person", audience: "user", project_id: identity.project_id ?? null, permissions: options.definition?.action.permissions ?? [],
            signal: new AbortController().signal, beforeEffect: async () => {}, ...options.caller } as ActionExecutionContext;
          const run = () => Promise.resolve().then(() => handle(caller, input as never));
          return options.outside ? run() : runInPluginAction({ install_id, installation_generation, definition: options.definition ?? serviceAction(id), caller }, run);
        },
        unload: () => { if (host.running(key)) host.unload(key); },
      };
    },
  };
}

/** Matches an error by its code, as an `assert.rejects` validator. */
export const code = (expected: string) => (error: unknown) => (error as { code?: string } | undefined)?.code === expected;
