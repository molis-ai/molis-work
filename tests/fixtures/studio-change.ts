import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginReplaceEffects, ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { BUILDER_PLUGIN_ID } from "@molis-ai/molis-work-plugin-studio";
import { PluginPackageStore } from "@molis-ai/molis-work-app-local-host/testing";
import { type Money, money, moves, ONCE, using, V2 } from "./studio-money.js";

// A plugin of the person's in use, and what its next version goes in by: the sheet over a page, and the project's settings (batch 114-4).

export const HOME = `/projects/${PERSONAL_SPACE_PROJECT_ID}`;
export const SECOND: Money = { schema: V2, table: "entries_2", partition: { moved: [ONCE] }, start: moves() };
/** It leaves one of the rows where it was. */
export const SHORT: Money = { ...SECOND, start: moves().replace("(row: any, tx: any) => {", "(row: any, tx: any) => { if (row.id === 'r2') throw new Error('no');") };
export interface Sheet { preview_id: string; name: string; own_work?: true; effects?: PluginReplaceEffects; goes_back?: object; tried?: { spaces: { name: string; before?: number; after?: number }[]; found: { text: string }[]; stops: { text: string }[]; way_back: boolean }; permissions: { permission: string; fresh: boolean }[] }
export type Answer<T> = { readonly status: number; readonly body: T & { readonly code?: string } };

export async function changing(t: TestContext, first: Money = {}, home?: string) {
  const h = await using(t, first, home), id = h.draft.plugin_uuid, { f } = h;
  const at = async <T>(path: string, body: unknown, headers?: Record<string, string>, base = HOME): Promise<Answer<T>> => {
    const response = await f.request(base + path, { method: "POST", body, ...(headers ? { headers } : {}) });
    return { status: response.status, body: await response.json() as T & { code?: string } };
  };
  const page = async (plugin_id: string = BUILDER_PLUGIN_ID, base = HOME) => {
    const opened = await at<{ page_id: string }>("/api/host/plugin-pages", { plugin_id }, undefined, base);
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    const { page_id } = opened.body;
    return Object.assign(<T = Sheet>(body: object) => at<T>("/api/host/plugin-page-install", body, { "x-molis-context-page": page_id }, base), { page_id });
  };
  const row = async (base = HOME) => (await (await f.request(base + "/api/plugin-trust/overview")).json() as { plugins: ProjectPluginInstalledView[] }).plugins.find(one => one.plugin_id === id)!;
  return {
    ...h, id, at, page, row,
    build: (change: Money) => { const { code, manifest, prompts } = money(change); return h.built("Money", code, manifest, prompts, h.draft); },
    bundle: async () => (await h.drafts.package(h.draft.build_uuid)).bundle,
    digest: () => new PluginPackageStore(f.home).record(id)!.package_digest,
    add: (entry: string) => h.installed(id, "money.add", { id: entry, title: entry, amount: 1 }),
  };
}
