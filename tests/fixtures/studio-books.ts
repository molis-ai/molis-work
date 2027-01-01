import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { assertCodeRoots, closePluginStudioSandbox, confinedNodeArgs, EXTENSION_HOST_DIRECTORY, ExtensionHost, extensionHostCodeRoots, extensionHostLaunch, pluginStudioSandboxFor } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { PLUGIN_STUDIO_HOME_TABLES, PLUGIN_STUDIO_PERMISSIONS, PLUGIN_STUDIO_PROVIDER_ID, type PluginStudioPorts, pluginStudioActionProvider, StudioDrafts, StudioQa, type StudioQaBrowserPort, type StudioQaProblem, type StudioQaState, type StudioRequirement, type StudioSandboxCall, type StudioSandboxReport } from "@molis-ai/molis-work-plugin-studio";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { simulatedPrincipal } from "./principals.js";
import { declaredAction } from "./studio-manifest.js";

registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

const BOOKS = {
  plugin: (starts = "") => `import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
export default { async start({ services, requireGrant }: any) {
  const db = services.database, refuse = (code: string) => { throw new ActionError(code, "No", { kind: "invalid", text_key: "common.error.invalid" }); };
  const keep = (title: string) => db.transaction((tx: any) => tx.run("INSERT INTO books (title) VALUES (?)", [title]));
  ${starts}
  return { views: [], actions: [
    { capability_id: "books.add", async handle(_caller: any, { title, year, how }: any) {
      if (how === "as-the-platform") refuse("actions.input_invalid");
      if (how === "not-granted") requireGrant("network:fetch");
      if (how === "broken") throw new Error("books.year_invalid");
      if (year < 0) refuse("books.year_invalid");
      if (db.get("SELECT 1 FROM books WHERE title = ?", [title])) refuse("books.taken");
      if (how !== "says-so-and-keeps-nothing") await keep(title);
      return { ok: true };
    } },
    { capability_id: "books.careless", async handle(_caller: any, { title }: any) { await keep(title); refuse("books.taken"); } },
    { capability_id: "books.list", handle() { return { books: db.all("SELECT title FROM books ORDER BY title") }; } },
  ] };
} };`,
  manifest: (plugin_uuid: string) => {
    const add = declaredAction("books.add", { permissions: ["books:write"] });
    return { plugin_uuid, name: "Books", publisher: { publisher_id: "studio" }, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
      permissions: ["storage:private", "books:read", "books:write"].map(permission => ({ permission, reason: "books" })),
      actions: [{ ...add, action: { ...add.action, input_schema: { type: "object", required: ["title"], properties: { title: { type: "string", minLength: 1 }, year: { type: "integer" }, price: { type: "number", minimum: 0 }, how: { type: "string" } } } } },
      declaredAction("books.careless", { permissions: ["books:write"] }), declaredAction("books.list", { query: true, permissions: ["books:read"] })],
      databases: { partition: { version: 1, schema: "CREATE TABLE IF NOT EXISTS books (title TEXT PRIMARY KEY)", read_permission: "books:read", write_permission: "books:write" } } };
  },
};

/** QA at work on a draft that keeps books, in a sandbox of a Home of its own. What the page calls is a real call of the preview's page; `page` says what it then shows. */
export async function checksBooks(t: TestContext, needs: readonly Omit<StudioRequirement, "requirement_id">[], page: { readonly calls?: { capability_id: string; input: object }; readonly answers?: "met" | "unmet" | "already" } = {}) {
  const [home, data] = ["home", "data"].map(kind => realpathSync(mkdtempSync(join(tmpdir(), `molis-studio-books-${kind}-`)))) as [string, string];
  mkdirSync(join(home, "plugin-packages"));
  const roots = assertCodeRoots(extensionHostCodeRoots(home), { home, allowedInHome: [join(home, "plugin-packages")] });
  const host = new ExtensionHost({ launch: process.platform === "win32" ? { command: process.execPath, args: confinedNodeArgs(roots), cwd: EXTENSION_HOST_DIRECTORY } : await extensionHostLaunch(roots), silenceMs: 5_000 });
  t.after(async () => { await closePluginStudioSandbox(home); await host.stop(); for (const folder of [home, data]) rmSync(folder, { recursive: true, force: true }); });
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data }), drafts = new StudioDrafts(home, () => join(home, "projects", "personal")), qa = new StudioQa(home);
  const draft = await drafts.create("Books"), { build_uuid } = draft, folder = drafts.folders(build_uuid).draft;
  const build = async (starts = "") => { writeFileSync(join(folder, "src/index.ts"), BOOKS.plugin(starts)); assert.deepEqual((await drafts.build(build_uuid)).errors, []); };
  writeFileSync(join(folder, "manifest.json"), JSON.stringify(BOOKS.manifest(draft.plugin_uuid)));
  writeFileSync(join(folder, "src/client.ts"), "export default (host: { root: HTMLElement }) => { host.root.textContent = 'hello'; };\n");
  await build();
  const browser: Pick<StudioQaBrowserPort, "check"> = { async check(_sandbox, address) {
    const asked = new URL(address, "http://sandbox").searchParams;
    if (page.calls) await (sandbox as unknown as { invokePreview(...given: unknown[]): Promise<StudioSandboxCall> }).invokePreview(build_uuid, asked.get("i"), asked.get("k"), "en", page.calls);
    return page.answers ?? "met";
  } };
  const service = new ActionService();
  t.after(service.registerProvider(pluginStudioActionProvider(home, () => join(home, "projects", "personal"), { sandbox: () => sandbox, browser: () => browser,
    agent: () => ({ speaker: () => ({ build_uuid, session_id: "lead", words: null, member: { role_id: "qa", session_id: "qa" } }) }) } as unknown as PluginStudioPorts)));
  const call = <T>(name: string, input: object = {}) => service.invoke({ actor_id: "qa", project_id: null, audience: "agent", principal: simulatedPrincipal("agent"), permissions: [...PLUGIN_STUDIO_PERMISSIONS], locale: "en" } as ActionCallContext,
    { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: `plugin_builder.${name}` }, { build_uuid, ...input }) as Promise<T>;
  const saved = qa.save(build_uuid, needs);
  type Recorded = StudioQaState & { problems?: StudioQaProblem[] };
  /** One pass proposed for each of these, by where its requirement stands in the list. */
  const record = async (...runs: readonly (readonly [number, object[]])[]) => {
    const { requirements, problems = [] } = await call<Recorded>("qa.record", { version: drafts.version(build_uuid), findings: runs.map(([at, run]) => ({ requirement_id: saved[at]!.requirement_id, result: "passed", evidence: "Checked", run })) });
    return runs.map(([at]) => { const { result, verification } = requirements[at]!, told = problems.find(one => one.requirement_id === saved[at]!.requirement_id); return { result, steps: verification?.steps ?? [], ...(told ? { recorded: told.recorded, problem: told.problem } : {}) }; });
  };
  assert.equal((await call<StudioSandboxReport>("sandbox.test")).ok, true);
  const put = (title: string) => call<StudioSandboxCall>("sandbox.invoke", { capability_id: "books.add", input: { title } });
  const titles = async () => ((await call<StudioSandboxCall>("sandbox.invoke", { capability_id: "books.list" })).output as { books: { title: string }[] }).books.map(({ title }) => title);
  return { call, record, build, put, titles };
}
export const reopen = { kind: "reopen" }, adds = (input: object, more: object = {}) => ({ kind: "invoke", capability_id: "books.add", input, ...more });
export const finds = (...expected: readonly (readonly [readonly string[], unknown])[]) => ({ kind: "invoke", capability_id: "books.list", checks: expected.map(([path, equals]) => ({ path, equals })) });
export const counts = (equals: number) => finds([["books", "length"], equals]);
