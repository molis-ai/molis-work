import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { serveHomeRuntime } from "./home-runtime.js";

/**
 * One press of the person's over an installed plugin in a Host of its own process, ended by SIGKILL right before the nth write that lasts of any database.
 * `at` 0 lets it finish and says how many there were.
 *   node --import tsx plugin-replace-killed-process.ts <home> <plugin> <press> <at> [<bundle file>]
 */
export const presses = ["replace", "back", "clear"] as const;
export type Press = (typeof presses)[number];

const BASE = `/projects/${PERSONAL_SPACE_PROJECT_ID}/api/plugin-trust`;
export const rowOf = async (f: Awaited<ReturnType<typeof serveHomeRuntime>>, plugin: string) => (await f.web.get<{ plugins: ProjectPluginInstalledView[] }>(`${BASE}/overview`)).plugins.find(one => one.plugin_id === plugin)!;
/** What the press asks, in two: what is shown first writes nothing that matters here. */
export async function pressed(f: Awaited<ReturnType<typeof serveHomeRuntime>>, plugin: string, press: Press, bundle?: object): Promise<() => Promise<unknown>> {
  const named = { plugin_id: plugin, target: (await rowOf(f, plugin)).uninstall_target };
  if (press === "clear") return () => f.web.post(`${BASE}/installed/earlier/clear`, named);
  const { preview_id } = await f.web.post<{ preview_id: string }>(`${BASE}/install/preview`, press === "back" ? { previous: named } : { bundle });
  return () => f.web.post(`${BASE}/install/confirm`, { preview_id, consent: true });
}

if (process.argv[1]?.endsWith("plugin-replace-killed-process.ts")) {
  const [home, plugin, press, at, file] = process.argv.slice(2) as [string, string, Press, string, string?];
  let moments = 0, armed = false;
  // A connection of the plugin's copies, which are thrown away, is none of what lasts.
  const lasting = (db: DatabaseSync) => (db.location() ?? "").startsWith(home);
  const moment = (db: DatabaseSync) => { if (armed && lasting(db) && ++moments === Number(at)) process.kill(process.pid, "SIGKILL"); };
  const { exec, prepare } = DatabaseSync.prototype;
  DatabaseSync.prototype.exec = function (sql) { if (/^\s*COMMIT/iu.test(sql)) moment(this); return exec.call(this, sql); };
  DatabaseSync.prototype.prepare = function (sql, ...more) {
    const statement = prepare.call(this, sql, ...more), { run } = statement, writes = !/^\s*(SELECT|PRAGMA)/iu.test(sql);
    statement.run = ((...given: Parameters<typeof run>) => { if (writes && !this.isTransaction) moment(this); return run.apply(statement, given); }) as typeof run;
    return statement;
  };
  const f = await serveHomeRuntime({ after() {} } as never, { homeDirectory: home });
  const go = await pressed(f, plugin, press, file ? JSON.parse(readFileSync(file, "utf8")) as object : undefined);
  armed = true;
  await go();
  armed = false;
  process.stdout.write(JSON.stringify({ moments }), () => { process.exit(0); });
}
