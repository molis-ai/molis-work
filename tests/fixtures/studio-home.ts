import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_STUDIO_PERMISSIONS, PLUGIN_STUDIO_PROVIDER_ID, StudioDrafts, type StudioDraft, type StudioSandboxCall } from "@molis-ai/molis-work-plugin-studio";
import type { HostCompleteText } from "@molis-ai/molis-work-service-models";
import { ownerFilesRoot } from "../../apps/local-host/dist/plugin-owner-files.js";
import { pluginStudioRoundsFor } from "../../apps/local-host/dist/plugin-studio/rounds.js";
import { connectionsProbe } from "./connections-runtime.js";
import { serveHomeRuntime } from "./home-runtime.js";
import { person } from "./home-sandbox.js";
import { simulatedPrincipal } from "./principals.js";

/** A person's Home with the Host running on it, in which drafts are built and put in as the person does. */
export async function studioHome(t: TestContext, homeDirectory?: string) {
  /** What answers as the person's model. */
  const model: { answers: HostCompleteText } = { answers: async () => "Two people came." };
  const asked: string[] = [], maker = connectionsProbe("sandboxmaker");
  const f = await serveHomeRuntime(t, { ...(homeDirectory ? { homeDirectory } : {}), pluginFixtures: { project: [maker.definition] }, completeText: async (prompt, options) => { asked.push(prompt); return model.answers(prompt, options); } });
  const personal = await f.personal(), drafts = new StudioDrafts(f.home, () => ownerFilesRoot(f.home, PERSONAL_SPACE_PROJECT_ID));
  const studio = <T>(capability: string, input: Record<string, unknown>, team = false) => f.host.homeActionClient().invoke(
    { ...person(null), ...(team ? { audience: "agent" as const, principal: simulatedPrincipal("agent"), user_action: undefined } : {}), permissions: [...PLUGIN_STUDIO_PERMISSIONS] }, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: `plugin_builder.${capability}` }, input) as Promise<T>;
  const built = async (title: string, code: string, manifest: object, prompts: Record<string, string> = {}, again?: StudioDraft): Promise<StudioDraft> => {
    const draft = again ?? await drafts.create(title), folder = drafts.folders(draft.build_uuid).draft;
    writeFileSync(join(folder, "manifest.json"), JSON.stringify({ plugin_uuid: draft.plugin_uuid, name: title, publisher: { publisher_id: "studio" }, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, ...manifest }));
    writeFileSync(join(folder, "src/index.ts"), code);
    mkdirSync(join(folder, "prompts"), { recursive: true });
    for (const [id, body] of Object.entries(prompts)) writeFileSync(join(folder, "prompts", `${id}.md`), body);
    const build = await drafts.build(draft.build_uuid);
    assert.deepEqual(build.errors, []);
    return draft;
  };
  /** A page of the person's that hands over packages, and what the Host answers the sheet it draws beside it. */
  const opened = async () => {
    const base = `/projects/${PERSONAL_SPACE_PROJECT_ID}`, answer = async <T>(response: Response) => { assert.equal(response.status, 200, await response.clone().text()); return await response.json() as T; };
    const { page_id } = await answer<{ page_id: string }>(await f.request(base + "/api/host/plugin-pages", { method: "POST", body: { plugin_id: maker.id } }));
    return async <T>(body: unknown) => answer<T>(await f.request(base + "/api/host/plugin-page-install", { method: "POST", headers: { "x-molis-context-page": page_id }, body }));
  };
  /** `trial`: only to try, as what the draft of this name makes. */
  const install = async (bundle: PluginPackageBundle, trial?: { readonly ref: string }) => {
    const sheet = await opened(), { preview_id } = await sheet<{ preview_id: string }>({ operation: "preview", bundle, ...(trial ? { trial } : {}) });
    await sheet({ operation: "confirm", preview_id });
  };
  const installed = (plugin: string, capability_id: string, input: unknown = {}, space: { readonly project_id: string; readonly reference: typeof personal.reference } = personal) => f.host.actionClient(space.reference).invoke({ ...person(space.project_id), permissions: ["signin:read", "signin:write", "expenses:read", "expenses:write", "money:read", "money:write", "files:read", "files:write"] }, { capability_id, provider_id: plugin }, input);
  const run = (draft: StudioDraft, capability_id: string, input: unknown = {}, plugin_uuid?: string) =>
    studio<StudioSandboxCall>("sandbox.invoke", { build_uuid: draft.build_uuid, capability_id, input, ...(plugin_uuid ? { plugin_uuid } : {}) });
  /** From here on a call of the team's is made in a round of this draft's. */
  let speaking: string | undefined, qa = false;
  t.mock.method(pluginStudioRoundsFor(f.host)!, "speaker", () => speaking && { build_uuid: speaking, member: qa ? { role_id: "qa", session_id: "qa" } : null });
  return { f, asked, model, drafts, maker: maker.id, studio, built, opened, install, installed, run, speaksFor: (build_uuid: string, checking = false) => { speaking = build_uuid; qa = checking; } };
}
