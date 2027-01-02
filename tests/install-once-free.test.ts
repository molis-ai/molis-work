import assert from "node:assert/strict";
import test from "node:test";
import type { PluginInUseBy } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { installOnceFree } from "../apps/workbench/src/browser/install-once-free.js";

/** The assistant is using the plugin as they press, and is done once `free` is called. */
function pressed() {
  const asked: string[] = [], by: readonly PluginInUseBy[] = [{ by: "assistant", project_id: null }];
  let free = () => {}, here = true, given_up = false;
  const press = installOnceFree<{ plugin_id: string }>({
    confirm: async now => { asked.push(now ? "confirm now" : "confirm"); return { plugin_id: "one", ...(now || asked.length > 1 ? {} : { in_use: by }) }; },
    wait: signal => { asked.push("wait"); signal.addEventListener("abort", () => { given_up = true; }); return new Promise(resolve => { free = () => resolve({ in_use: [] }); }); },
    waiting() {}, stands: () => here,
  });
  return { asked, press, free: () => free(), gone() { here = false; }, until: async (step: string) => { while (asked.at(-1) !== step) await new Promise(done => setImmediate(done)); }, givenUp: () => given_up };
}

test("a version that waits goes in once it may, and not when they left it, or the place they pressed in is gone, before that", async () => {
  const in_time = pressed();
  await in_time.until("wait"); in_time.free();
  assert.deepEqual([await in_time.press.done, in_time.asked], [{ plugin_id: "one" }, ["confirm", "wait", "confirm"]]);

  const now = pressed();
  await now.until("wait"); now.press.now();
  assert.deepEqual([await now.press.done, now.asked.at(-1)], [{ plugin_id: "one" }, "confirm now"]);

  for (const end of ["leave", "gone", "both at once"]) {
    const left = pressed();
    await left.until("wait");
    // What is waited for may be over in the very moment they go.
    if (end !== "leave") left.gone(); else left.press.leave();
    if (end === "both at once") left.press.leave();
    left.free();
    assert.deepEqual([await left.press.done, left.asked], [null, ["confirm", "wait"]], end);
    await new Promise(done => setImmediate(done));
    assert.equal(left.givenUp(), true, "and nobody waits for it any more");
  }
});
