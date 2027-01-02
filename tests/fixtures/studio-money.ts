import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { StudioDrafts, type StudioRehearsal } from "@molis-ai/molis-work-plugin-studio";
import { pluginStudioSandboxFor } from "@molis-ai/molis-work-app-local-host/testing";
import { readSqliteStore } from "@molis-ai/molis-work-storage";
import { studioHome } from "./studio-home.js";
import { declaredAction } from "./studio-manifest.js";

// A plugin of the person's that keeps what they spent, in use, and later versions of it to try in its place (batch 114-4).

export const V1 = "CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, title TEXT NOT NULL, amount REAL NOT NULL, note TEXT)";
export interface Money { readonly size?: number; readonly schema?: string; readonly table?: string; readonly start?: string; readonly columns?: string; readonly shown?: string; readonly after?: string; readonly partition?: object; readonly more?: string; readonly beside?: string; readonly actions?: readonly object[]; readonly permissions?: readonly string[]; readonly declared?: object; readonly prompts?: Record<string, string> }
/** Keeps what was spent. What a later version does otherwise is given: its tables, what it does at a start, what it reads. */
export const money = ({ size = 2, schema = V1, table = "entries", start = "", columns = "id, title, amount, note", shown = columns, after = "", partition = {}, more = "", beside = "", actions = [], permissions = [], declared = {}, prompts = {} }: Money = {}) => ({
  code: `import { ActionError, moveRows } from "@molis-ai/molis-work-plugin-sdk";
export default { async start({ services }: any) { const db = services.database; void [ActionError, moveRows]; ${start}
  return { actions: [
    { capability_id: "money.add", async handle(_caller: any, one: any) { await db.transaction((tx: any) => tx.run("INSERT INTO ${table} (id, title, amount, note) VALUES (?, ?, ?, ?)", [one.id, one.title, one.amount, one.note ?? null])); return {}; } },
    { capability_id: "money.list", handle(_caller: any, { cursor }: any) {
      const rows = db.all("SELECT ${shown} FROM ${table} WHERE id > ? ORDER BY id LIMIT ${size + 1}", [cursor ?? ""]);
      return { items: rows.slice(0, ${size})${after}, next_cursor: rows.length > ${size} ? rows[${size - 1}].id : null, read_at: Date.now() };
    } },
    ${more}
  ]${beside} }; } };\n`,
  manifest: {
    permissions: ["storage:private", "money:read", "money:write", ...permissions].map(permission => ({ permission, reason: "what was spent" })),
    databases: { partition: { version: 1, read_permission: "money:read", write_permission: "money:write", schema, ...partition } },
    actions: [declaredAction("money.add", { permissions: ["money:write"] }), { ...declaredAction("money.list", { query: true, permissions: ["money:read"] }), action: { ...declaredAction("money.list", { query: true, permissions: ["money:read"] }).action,
      input_schema: { type: "object", properties: { cursor: { type: "string" } } },
      output_schema: { type: "object", properties: { items: { type: "array", items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, amount: { type: "number" }, note: { type: ["string", "null"] } } } } } } } }, ...actions],
    ...declared,
  },
  prompts,
});

export const SPENT = [["r1", "Train", 120.5, "to Osaka"], ["r2", "Dinner", 88, null], ["r3", "Taxi", 36.4, "late"], ["r4", "Hotel", 410, null], ["r5", "Coffee", 4, null]] as const;

/** The packages of one plugin's versions, built in a Home of their own: for a page that is handed them like a file. */
export async function moneyPackages(t: Pick<TestContext, "after">, ...versions: readonly Money[]): Promise<{ readonly plugin_uuid: string; readonly bundles: readonly PluginPackageBundle[] }> {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "money-packages-"))), drafts = new StudioDrafts(home, () => join(home, "projects", PERSONAL_SPACE_PROJECT_ID)), draft = await drafts.create("Money"), bundles: PluginPackageBundle[] = [];
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const version of versions) {
    const { code, manifest } = money(version), folder = drafts.folders(draft.build_uuid).draft;
    mkdirSync(join(folder, "src"), { recursive: true });
    writeFileSync(join(folder, "manifest.json"), JSON.stringify({ plugin_uuid: draft.plugin_uuid, name: "Money", publisher: { publisher_id: "studio" }, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, ...manifest }));
    writeFileSync(join(folder, "src/index.ts"), code);
    const { errors } = await drafts.build(draft.build_uuid);
    if (errors.length) throw new Error(JSON.stringify(errors));
    bundles.push((await drafts.package(draft.build_uuid)).bundle);
  }
  return { plugin_uuid: draft.plugin_uuid, bundles };
}

/** The person uses the first version, with entries in it; `next` builds a later one from the same draft and tries it. */
export async function using(t: Parameters<typeof studioHome>[0], first: Money = {}, home?: string) {
  const h = await studioHome(t, home), v1 = money(first), draft = await h.built("Money", v1.code, v1.manifest, v1.prompts);
  await h.install((await h.drafts.package(draft.build_uuid)).bundle);
  for (const [id, title, amount, note] of SPENT) await h.installed(draft.plugin_uuid, "money.add", { id, title, amount, ...(note ? { note } : {}) });
  const sandbox = pluginStudioSandboxFor(h.f.home);
  const next = async (change: Money): Promise<StudioRehearsal> => {
    const { code, manifest, prompts } = money(change);
    await h.built("Money", code, manifest, prompts, draft);
    return sandbox.rehearse({ build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, build: h.drafts.folders(draft.build_uuid).build, locale: "en" });
  };
  return { ...h, draft, sandbox, next };
}
export const found = ({ spaces }: StudioRehearsal) => spaces.flatMap(({ findings }) => findings);

export const V2 = `${V1}; CREATE TABLE IF NOT EXISTS entries_2 (id TEXT PRIMARY KEY, title TEXT NOT NULL, amount REAL NOT NULL, note TEXT, currency TEXT)`;
/** Copied again at every start. */
export const every = "await db.transaction((tx: any) => tx.run(\"INSERT OR IGNORE INTO entries_2 (id, title, amount, note) SELECT id, title, amount, note FROM entries\"));";
/** What is in the person's own library now, read from the file. */
export const library = (home: string, plugin: string, space: string = PERSONAL_SPACE_PROJECT_ID) => join(home, "projects", space, "libraries", `${plugin}.db`);
export const rowsIn = (file: string) => readSqliteStore(file, db => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()] as const));

/** The second version's table, and its rows copied there once as the handbook says. `ends`: what it does after that. */
export const ONCE = { from: "entries", key: "id", to: "entries_2", to_key: "id" };
export const moves = (values = "[row.id, row.title, row.amount, row.note]", ends = "") => `await moveRows(db, ${JSON.stringify(ONCE)}, (row: any, tx: any) => { tx.run("INSERT INTO entries_2 (id, title, amount, note) VALUES (?, ?, ?, ?)", ${values}); }); ${ends}`;
