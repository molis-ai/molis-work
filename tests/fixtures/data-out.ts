import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDataExported, PluginDataPlaces } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { serveHomeRuntime } from "./home-runtime.js";

// Taking a plugin's data out as the person's page does it, and what is in the file (batch 114-4, S-plugin-data). The archive is read by a library that
// has nothing to do with the one that writes it.
export const { unzipSync } = createRequire(new URL("../../plugins/native/pages/package.json", import.meta.url))("fflate") as { unzipSync(bytes: Uint8Array): Record<string, Uint8Array> };

type Host = Pick<Awaited<ReturnType<typeof serveHomeRuntime>>, "request">;
interface Progress { readonly type: "progress"; readonly stage: string; readonly progress: number }
export interface Unpacked { readonly names: string[]; text(name: string): string; bytes(name: string): Uint8Array; rows(name: string): unknown[]; about: Record<string, never> & { spaces: { folder: string; project_id: string; name: string; tables: { table: string; rows: number; columns: string[]; exact: string; sheet: string; broke_off?: true }[]; values?: { count: number; exact: string }; files: { path: string; size: number }[]; left_out?: { table: string; rows: number }[] }[]; settings?: object; settings_kept_back?: number; unread?: object[] } }

export function unpacked(bytes: Uint8Array): Unpacked {
  const files = unzipSync(bytes), at = (name: string) => { assert.ok(files[name], `${name} is in ${Object.keys(files).join(", ")}`); return files[name]; }, text = (name: string) => Buffer.from(at(name)).toString("utf8");
  return { names: Object.keys(files).sort(), text, bytes: at, rows: name => text(name).split("\n").filter(Boolean).map(line => JSON.parse(line) as unknown), about: JSON.parse(text("about.json")) as Unpacked["about"] };
}

/** What is being written, or waits to be fetched, in this Home. */
export const exporting = (home: string): string[] => { const folder = join(home, "cache", "plugin-data-export"); return existsSync(folder) ? readdirSync(folder) : []; };

export function dataDoor(f: Host, space: string = PERSONAL_SPACE_PROJECT_ID) {
  const door = `/projects/${space}/api/plugin-trust/data`;
  const post = (path: string, body: unknown, more: { headers?: Record<string, string>; signal?: AbortSignal } = {}) => f.request(`${door}/${path}`, { method: "POST", body, ...more });
  const places = async (plugin_id: string) => { const response = await post("places", { plugin_id }); return { status: response.status, body: await response.json() as PluginDataPlaces & { code?: string } }; };
  const take = async (body: object, more?: Parameters<typeof post>[2]) => {
    const response = await post("export", body, more), lines = (await response.text()).split("\n").filter(Boolean).map(line => JSON.parse(line) as Progress | { type: "result"; result: PluginDataExported } | { type: "error"; code?: string; error?: { code?: string } });
    const last = lines.at(-1)!, failed = last.type === "error" ? last : undefined;
    return { progress: lines.filter(line => line.type === "progress" && line.stage === "rows").map(line => (line as Progress).progress), made: last.type === "result" ? (last as { result: PluginDataExported }).result : undefined, code: failed?.code ?? failed?.error?.code };
  };
  /** As the person opens it from their Shelf. */
  const onShelf = async (item: string) => { const response = await f.request(`/api/platform/shelf/items/${encodeURIComponent(item)}/file`); assert.equal(response.status, 200, await response.clone().text()); return new Uint8Array(await response.arrayBuffer()); };
  const out = async (body: object) => { const { made, code } = await take(body); assert.ok(made, `exported, and not ${code}`); assert.ok(made.shelf_item_id); return { made, file: unpacked(await onShelf(made.shelf_item_id)) }; };
  const shelved = async () => ((await (await f.request("/api/platform/shelf/")).json()) as { materials: unknown[] }).materials.length;
  return { door, post, places, take, onShelf, out, shelved };
}
