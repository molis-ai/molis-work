import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { ARRANGEMENT_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/arrangement";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import type { ContextJourney } from "../../apps/local-host/dist/context-onboarding-store.js";
import { startModelStandIn } from "./model-stand-in.js";
import { openTestHome } from "./test-home.js";

/** A real Host with a scripted model: each step is the tool the Assistant calls next in the setup conversation. */
export async function arrangingHome(t: TestContext, steps: readonly { name: string; input: unknown }[]) {
  const previous = process.env.MOLIS_WORK_SECRET_BACKEND; process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  t.after(() => { if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous; resetSecretStoreCache(); });
  const directory = mkdtempSync(join(tmpdir(), "molis-arranging-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const left = [...steps], model = await startModelStandIn("arranging-key", "摆好了，你看看。", { tool: () => left.shift() });
  t.after(() => model.close());
  const served = await openTestHome(t, { homeDirectory: directory });
  const request = async (path: string, body?: object, method = "POST") => {
    const response = await fetch(served.origin + path, body === undefined ? {} : { method, headers: { origin: served.origin, "content-type": "application/json",
      "x-molis-work-control-token": served.controlToken, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify(body) });
    const answer = await response.json() as Record<string, unknown>;
    return { status: response.status, answer };
  };
  const ok = async (path: string, body?: object) => { const { status, answer } = await request(path, body); assert.ok(status < 300, `${path}: ${status} ${JSON.stringify(answer).slice(0, 400)}`); return answer; };
  const setModel = () => ok("/api/settings/models/stand-in", { display_name: "本机", base_url: model.baseUrl, api_format: "openai-chat-completions", prompt_cache: "off",
    enabled: true, api_key: "arranging-key", models: [{ model_id: "stand-in", enabled: true }] });
  const journeyOf = async (id: string) => await ok(`/api/onboarding/context/${id}`) as unknown as ContextJourney;
  const until = async (id: string, done: (journey: ContextJourney) => boolean) => {
    for (let tries = 0; tries < 600; tries++) { const journey = await journeyOf(id); if (done(journey)) return journey; await new Promise(resolve => setTimeout(resolve, 50)); }
    assert.fail(`The round did not get there: ${JSON.stringify(await journeyOf(id)).slice(0, 600)}`);
  };
  const folders = async (projectId: string) => {
    const project = await served.withCatalog({ homeDirectory: directory }, catalog => catalog.projectDirectories(projectId));
    return project.directories.filter(folder => !folder.default).map(folder => [folder.canonical_path, folder.access]);
  };
  return { ...served, directory, model, request, ok, setModel, journeyOf, until, folders };
}
export const arrangementCall = (name: string, capability_id: string, input: unknown) => ({ name, input: { capability_id, provider_id: ARRANGEMENT_PROVIDER_ID, input } });
