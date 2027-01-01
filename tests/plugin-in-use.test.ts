import assert from "node:assert/strict";
import test from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInUseBy } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { pluginCallUnderWay } from "../apps/local-host/dist/extension-host/extension-host.js";
import { IN_USE, onceFree } from "../apps/local-host/dist/plugin-in-use.js";
import { codeBundle, PACKAGE_PLUGIN_ID, packageAuthor, type PackageFiles } from "./fixtures/code-package.js";
import { operate, operationsOf, person } from "./fixtures/home-sandbox.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

// Batch 114-4 ③: a version takes the installed one's place once nobody is in the middle of anything with it, where the person would rather wait.

const turn = () => new Promise(resolve => setImmediate(resolve));

test("the change is tried again each time somebody is done, who is waited for is told, and leaving or taking it back ends the wait with nothing made", async () => {
  const use = (by: PluginInUseBy["by"]) => { const over = Promise.withResolvers<void>(); return { by: [{ by, project_id: null }], ended: over.promise, over: over.resolve }; };
  const first = use("assistant"), second = use("workflow"), line = [first, second, undefined, undefined], told: string[] = [];
  let tries = 0;
  const waits = (stands = () => {}, signal?: AbortSignal) => ({ underWay: async () => line[0], stands, waiting: (by: readonly PluginInUseBy[]) => { told.push(by.map(one => one.by).join()); }, ...(signal ? { signal } : {}) });
  const made = onceFree(waits(), async () => { tries += 1; return tries === 1 ? IN_USE : "made"; });
  await turn();
  assert.deepEqual([told, tries], [["assistant"], 0]);
  line.shift();
  first.over();
  await turn();
  assert.deepEqual([told, tries], [["assistant", "workflow"], 0]);
  line.shift();
  second.over();
  // Somebody began again between the look and the attempt: that is no answer, and it is tried once more.
  assert.deepEqual([await made, tries], ["made", 2]);

  for (const ends of ["leaves", "taken back"] as const) {
    const busy = use("person"), leaves = new AbortController();
    let stands = true;
    line.splice(0, line.length, busy);
    const waiting = onceFree(waits(() => { if (!stands) throw new Error("taken back"); }, leaves.signal), async () => { tries += 1; return "made"; });
    await turn();
    if (ends === "leaves") leaves.abort(new Error("leaves")); else { stands = false; busy.over(); }
    await assert.rejects(waiting, { message: ends });
    assert.equal(tries, 2, "nothing was made");
  }
});

test("a version that is to wait answers who is in the middle of something, keeps its sheet, and holds up nothing they need meanwhile", { timeout: 180_000 }, async t => {
  const f = await serveHomeRuntime(t), personal = await f.personal(), base = `/projects/${PERSONAL_SPACE_PROJECT_ID}/api/plugin-trust`, publisher = packageAuthor();
  // Adding a note waits until somebody says "go", beside other calls, and then wants the space's own line of work.
  const waits = (files: PackageFiles, manifest: { actions?: readonly { action: unknown }[] }) => {
    for (const { action } of manifest.actions ?? []) (action as { scheduling?: string }).scheduling = "concurrent";
    files["index.mjs"] = files["index.mjs"]!.replace("const read =", "const waiting = [];\n    const read =")
      .replace("handle: (_caller, input) => {", 'handle: async (_caller, input) => {\n        if (input.text === "go") { for (const go of waiting.splice(0)) go(); return true; }\n        await new Promise(done => waiting.push(done));');
  };
  const version = (label: string) => codeBundle(publisher, waits as never, { version: label });
  const preview = async (label: string) => (await f.web.post<{ preview_id: string }>(base + "/install/preview", { bundle: version(label) })).preview_id;
  const confirm = (preview_id: string, more: object = {}) => f.web.post<{ plugin_id: string; in_use?: PluginInUseBy[] }>(base + "/install/confirm", { preview_id, consent: true, ...more });
  await confirm(await preview("1"));
  const client = f.host.actionClient(personal.reference), caller = person(PERSONAL_SPACE_PROJECT_ID), offered = await operationsOf(client, caller);
  const assistant = { ...caller, audience: "agent" as const, principal: simulatedPrincipal("agent"), user_action: undefined, runtime_session_id: "a-conversation" };
  const under = () => pluginCallUnderWay(f.home, PACKAGE_PLUGIN_ID), called = async () => { while (!await under()) await new Promise(resolve => setTimeout(resolve, 20)); };
  const adding = operate(client, assistant, await operationsOf(client, assistant), "notes.add", { text: "in the middle" });
  await called();
  assert.deepEqual((await under())!.by, [{ by: "assistant", project_id: PERSONAL_SPACE_PROJECT_ID, session_id: "a-conversation" }]);
  const sheet = await preview("2"), refused = await confirm(sheet, { unless_in_use: true });
  assert.deepEqual(refused.in_use, [{ by: "assistant", project_id: PERSONAL_SPACE_PROJECT_ID, session_id: "a-conversation" }]);
  const told: string[] = [], done = onceFree({ underWay: under, stands: () => {}, waiting: by => { told.push(by.map(one => one.by).join()); } },
    async () => { const answer = await confirm(sheet, { unless_in_use: true }); return answer.in_use ? IN_USE : answer; });
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.deepEqual(told, ["assistant"]);
  await operate(client, caller, offered, "notes.add", { text: "go" });
  assert.equal(await adding, true, "what was in the middle finished");
  assert.equal((await done).plugin_id, PACKAGE_PLUGIN_ID);
  assert.deepEqual(await operate(client, caller, await operationsOf(client, caller), "notes.list", {}), [{ id: "1", text: "in the middle" }]);
  // Rather at once: what runs ends with the version it runs in.
  const again = operate(client, caller, await operationsOf(client, caller), "notes.add", { text: "cut short" }).then(() => "finished", () => "ended");
  await called();
  assert.equal((await confirm(await preview("3"))).in_use, undefined);
  assert.equal(await again, "ended");
});
