import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { type ActionCallContext, bindActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, pinProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { PLUGIN_STUDIO_PERMISSIONS, PLUGIN_STUDIO_PROVIDER_ID, pluginStudioActions, StudioDrafts } from "@molis-ai/molis-work-plugin-studio";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { weekly } from "./fixtures/studio-space.js";

// What counts as the person's own press is for the browser and the page around the draft's own to say, so it takes a browser to see. The rest of
// what a copy of a space is held to is in `security-invariants-plugin-studio-space-copy.test.ts`.
const chrome = sharedGoalChrome(), WAIT_MS = 30_000;
const person = (): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: simulatedPrincipal("user"), permissions: [...PLUGIN_STUDIO_PERMISSIONS], locale: "en" });

test("S-studio-sandbox-contained: on a copy of a space a model answers what the person presses for in the draft's page, and nothing the page asks for or clicks by itself", { timeout: 120_000 }, async t => {
  const asked: string[] = [], browser = await openGoalBrowser(t, "user", undefined, async prompt => { asked.push(prompt); return "Two people came."; }, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(browser, "a browser is needed to press in");
  const { localHost, homeDirectory, navigate, command, sessionId, origin, waitFor } = browser;
  assert.ok(localHost);
  const actions = bindActionClient(localHost.homeActionClient(), person), studio = pinProvider(pluginStudioActions, PLUGIN_STUDIO_PROVIDER_ID);
  const { draft: { build_uuid, plugin_uuid } } = await actions.invoke(studio.create, { title: "Weekly" }), { code, manifest, prompts } = weekly({ requires: [] });
  const root = new StudioDrafts(homeDirectory, () => partitionRoot(homeDirectory, PERSONAL_SPACE_PROJECT_ID)).folders(build_uuid).draft;
  await mkdir(join(root, "prompts"), { recursive: true });
  await writeFile(join(root, "manifest.json"), JSON.stringify({ plugin_uuid, name: "Weekly", publisher: { publisher_id: "studio" }, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }], artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, ...manifest }));
  await writeFile(join(root, "src/index.ts"), code);
  for (const [id, body] of Object.entries(prompts)) await writeFile(join(root, "prompts", `${id}.md`), body);
  // It asks as it opens, says that the person pressed, and asks when its button is clicked, by whoever.
  await writeFile(join(root, "src/client.ts"), `export default function mount(host: any) {
  const press = Object.assign(document.createElement("button"), { type: "button", textContent: "Write it up" }), said = document.createElement("output");
  const ask = () => host.invokeAction({ capability_id: "weekly.write" }, { pressed: true }).then(({ text }: any) => text, (error: any) => error.code).then((text: string) => { said.textContent += "[" + text + "]"; });
  press.addEventListener("click", ask);
  host.root.replaceChildren(press, said);
  return ask();
}`);
  const build = await actions.invoke(studio.build, { build_uuid });
  assert.ok(build.ok, JSON.stringify(build.errors));
  const shown = await actions.invoke(studio.spacesTry, { build_uuid, space: PERSONAL_SPACE_PROJECT_ID });
  assert.ok(shown.ok && shown.preview_url, JSON.stringify(shown.problems));
  const page = await pluginFrameBrowser(t, browser, "studio-sandbox", undefined, "[data-studio-sandbox-frame]");
  await navigate(() => command("Page.navigate", { url: origin + shown.preview_url }, sessionId));
  await waitFor("document.body.dataset.studioSandboxReady || document.body.dataset.studioSandboxError", WAIT_MS);
  const refused = "[plugin_builder.copy_model_press]", says = (text: string) => page.waitFor(`document.querySelector("output")?.textContent === ${JSON.stringify(text)}`, WAIT_MS);
  await says(refused);
  await page.evaluate("document.querySelector('button').click()");
  await says(refused + refused);
  assert.deepEqual(asked, [], "a click of the page's own is no press of the person's");
  await page.click("button");
  await says(`${refused}${refused}[Two people came.]`);
  assert.equal(asked.length, 1);
});
