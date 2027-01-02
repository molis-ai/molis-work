import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pluginStudioSandboxFor } from "@molis-ai/molis-work-app-local-host/testing";
import type { StudioSandboxCall, StudioSpace, StudioSpacePreview } from "@molis-ai/molis-work-plugin-studio";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import { studioHome } from "./studio-home.js";
import { declaredAction } from "./studio-manifest.js";

// A person with a project in which they use a plugin of their own making, one the app ships and an earlier version of a draft, for what is tried
// on a copy of it (S-studio-sandbox-contained, decided 2027-01-01).

export const TODO = builtinPluginUuid("todo");
const reasons = (permissions: readonly string[]) => permissions.map(permission => ({ permission, reason: "the week" }));
const kept = (permission: string, schema: string) => ({ databases: { partition: { version: 1, schema, read_permission: `${permission}:read`, write_permission: `${permission}:write` } } });

/** Who came: a plugin of the person's own. It asks a model too. */
export const SIGN_IN = {
  code: `export default { start({ services }: any) { const db = services.database; return { actions: [
  { capability_id: "signin.add", async handle(_caller: any, input: any) { await db.transaction((tx: any) => tx.run("INSERT INTO people (name) VALUES (?)", [input.name])); return { added: input.name }; } },
  { capability_id: "signin.list", handle() { return { people: db.all("SELECT name FROM people ORDER BY id").map((row: any) => row.name) }; } },
  { capability_id: "signin.greet", async handle() { return { text: (await services.model.complete({ prompt_id: "greet", data: db.all("SELECT name FROM people").map((row: any) => row.name).join() })).text }; } },
  { capability_id: "signin.invite", handle() { throw new Error("the code that sends must not run"); } },
] }; } };\n`,
  manifest: {
    permissions: reasons(["storage:private", "signin:read", "signin:write", "model:invoke"]), ...kept("signin", "CREATE TABLE IF NOT EXISTS people (id INTEGER PRIMARY KEY, name TEXT NOT NULL)"),
    prompts: [{ prompt_id: "greet", kind: "instruction", class: "editable", reply_language: "follow", person_words: false, title: { literal: "Greet" }, purpose: { literal: "Greets them" } }],
    actions: [declaredAction("signin.add", { permissions: ["signin:write"] }), declaredAction("signin.list", { query: true, permissions: ["signin:read"] }),
      declaredAction("signin.greet", { permissions: ["model:invoke", "signin:read"], scheduling: "concurrent" }), declaredAction("signin.invite", { effect: "external_send", scheduling: "concurrent" })],
  },
  prompts: { greet: "Greet them." },
};

/** The draft: notes of its own, and what it gets from the others. `start` runs as it starts, `shown` is what it tells of a note, `requires` what it declares it works with. */
export const weekly = ({ start = "", shown = "text", schema = "CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL)", requires = ["signin.list", "signin.add", "signin.greet", "signin.invite", "todo.items.list", "todo.items.create"] }: { start?: string; shown?: string; schema?: string; requires?: readonly string[] } = {}) => ({
  code: `export default { async start({ services }: any) { const db = services.database; ${start}
  return { actions: [
  { capability_id: "weekly.note", async handle(_caller: any, { text }: any) { await db.transaction((tx: any) => tx.run("INSERT INTO notes (text) VALUES (?)", [text])); return {}; } },
  { capability_id: "weekly.notes", handle() { return { notes: db.all("SELECT ${shown} AS text FROM notes ORDER BY id").map((row: any) => row.text) }; } },
  { capability_id: "weekly.clear", async handle() { await db.transaction((tx: any) => tx.run("DELETE FROM notes", [])); return {}; } },
  { capability_id: "weekly.ask", async handle(_caller: any, { of, input, how }: any) { return services.actions[how ?? "dependencies"].invoke({ capability_id: of }, input ?? {}); } },
  { capability_id: "weekly.write", async handle() { return { text: (await services.model.complete({ prompt_id: "weekly", data: db.all("SELECT text FROM notes").map((row: any) => row.text).join() })).text }; } },
  { capability_id: "weekly.send", handle() { throw new Error("the code that sends must not run"); } },
] }; } };\n`,
  manifest: {
    permissions: reasons(["storage:private", "weekly:read", "weekly:write", "actions:invoke", "actions:delegate", "model:invoke"]), ...kept("weekly", schema),
    requires: requires.map(capability_id => ({ capability_id, optional: true, reason: "the week" })),
    prompts: [{ prompt_id: "weekly", kind: "instruction", class: "editable", reply_language: "follow", person_words: false, title: { literal: "Weekly" }, purpose: { literal: "Writes the week up" } }],
    actions: [declaredAction("weekly.note", { permissions: ["weekly:write"] }), declaredAction("weekly.notes", { query: true, permissions: ["weekly:read"] }), declaredAction("weekly.clear", { permissions: ["weekly:write"] }),
      declaredAction("weekly.ask", { permissions: ["actions:invoke", "actions:delegate"], scheduling: "concurrent" }), declaredAction("weekly.write", { permissions: ["model:invoke", "weekly:read"], scheduling: "concurrent" }),
      declaredAction("weekly.send", { effect: "external_send", scheduling: "concurrent" })],
  },
  prompts: { weekly: "Write the week up in one sentence." },
});

export async function studioSpace(t: Parameters<typeof studioHome>[0], homeDirectory?: string) {
  const h = await studioHome(t, homeDirectory), signIn = await h.built("Sign in", SIGN_IN.code, SIGN_IN.manifest, SIGN_IN.prompts), first = weekly();
  const draft = await h.built("Weekly", first.code, first.manifest, first.prompts);
  for (const { build_uuid } of [signIn, draft]) await h.install((await h.drafts.package(build_uuid)).bundle);
  const trip = await h.f.project("Trip", [TODO, signIn.plugin_uuid, draft.plugin_uuid]);
  /** As the person, in the real project. */
  const real = async <T = unknown>(provider_id: string, capability_id: string, input: unknown = {}, space: typeof trip = trip): Promise<T> =>
    await h.f.host.actionClient(space.reference).invoke(await h.f.host.localPersonContext(space.reference) as never, { capability_id, provider_id }, input) as T;
  await real(signIn.plugin_uuid, "signin.add", { name: "Ann" });
  await real(TODO, "todo.items.create", { title: "Book the hotel" });
  await real(draft.plugin_uuid, "weekly.note", { text: "Boats at nine" });
  const list = async () => (await h.studio<{ spaces: StudioSpace[] }>("spaces.list", { build_uuid: draft.build_uuid })).spaces;
  const attempt = (space: string = trip.project_id, more: object = {}) => h.studio<StudioSpacePreview>("spaces.try", { build_uuid: draft.build_uuid, space, ...more });
  /** A copy the person looks at, and its page's own calls. */
  const on = async (space?: string, more?: object) => {
    const shown = await attempt(space, more);
    assert.equal(shown.ok, true, JSON.stringify(shown.problems));
    return { shown, ...page(shown) };
  };
  /** The page of that copy, which looks at it until the test is over. */
  const looking = new AbortController();
  t.after(() => looking.abort());
  const page = (shown: StudioSpacePreview) => {
    const { searchParams } = new URL(shown.preview_url!, h.f.origin);
    void h.f.request(`/studio-sandbox/${shown.build_uuid}/events?${searchParams}`, { signal: looking.signal }).catch(() => undefined);
    const ask = (body: object) => h.f.request(`/api/plugin-studio/sandbox-preview/${shown.build_uuid}/invoke?${searchParams}`, { method: "POST", body });
    const call = async (capability_id: string, input: unknown = {}, { provider_id }: { provider_id?: string } = {}) =>
      await (await ask({ capability_id, input, ...(provider_id ? { provider_id } : {}) })).json() as StudioSandboxCall;
    return { ask, call, of: async (capability_id: string, input?: unknown) => { const { ok, output, error } = await call("weekly.ask", { of: capability_id, input }); assert.ok(ok, JSON.stringify(error)); return output as Record<string, unknown>; } };
  };
  const rebuilt = async (change: Parameters<typeof weekly>[0]) => { const next = weekly(change); await h.built("Weekly", next.code, next.manifest, next.prompts, draft); };
  return { ...h, signIn, draft, trip, real, list, attempt, on, page, rebuilt, sandbox: pluginStudioSandboxFor(h.f.home) };
}

/** The folders with the data of a Home's sandboxes: one for each run of the Host. */
export function sandboxRuns(home: string): string[] {
  const folder = join(home, "cache", "plugin-studio-sandbox");
  return existsSync(folder) ? readdirSync(folder).map(name => join(folder, name)) : [];
}
/** Every file there is of a draft's sandboxes: where their data is, and where the code they run from is. */
export function filesOf(home: string, build: string): string[] {
  const roots = [...sandboxRuns(home).map(run => join(run, build)), join(home, "plugin-packages", ".studio-sandbox", build)];
  return roots.flatMap(root => existsSync(root) ? readdirSync(root, { recursive: true, withFileTypes: true }).map(entry => join(entry.parentPath, entry.name)) : []);
}
/** Which of them have this in them. */
export const withText = (files: readonly string[], text: string): string[] => files.filter(file => { try { return readFileSync(file).includes(text); } catch { return false; } });
/** The processes this one started. `ps` by its full path: looked for along PATH, each folder without it leaves a process of this one's for a moment, and those are counted too. */
export function children(): number[] {
  const ps = spawnSync("/bin/ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" });
  assert.equal(ps.status, 0, ps.stderr);
  return ps.stdout.trim().split("\n").map(line => line.trim().split(/\s+/).map(Number)).filter(([pid, parent]) => parent === process.pid && pid !== ps.pid).map(([pid]) => pid!);
}
