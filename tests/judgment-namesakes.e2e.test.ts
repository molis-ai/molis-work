import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { withFunctionsService } from "../apps/local-host/dist/judgment-rules-host.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { startModelStandIn } from "./fixtures/model-stand-in.js";

const chrome = sharedGoalChrome();
for (const action of ["keep", "switch", "same name"] as const) {
  test("124-3a choosing a namesake on the model page preserves the intended rule after undo (" + action + ")", { timeout: 60_000 }, async t => {
    const credential = randomUUID();
    const provider = await startModelStandIn(credential);
    t.after(() => provider.close());
    const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome });
    if (!browser) return;
    const { homeDirectory, web, navigate, command, sessionId, click, origin, waitFor, evaluate } = browser;
    await web.post("/api/settings/models/stand-in", {
      display_name: "Loopback", base_url: provider.baseUrl, api_format: "openai-chat-completions", enabled: true, prompt_cache: "off",
      models: [{ model_id: "primary", enabled: true }], api_key: credential, check_connection: true,
    });
    const name = "会议记录";
    const options = [{ key: "save", description: "Save" }, { key: "skip", description: "Skip" }];
    const keys = action === "same name" ? ["notes.first", "notes.second"] : ["notes.first"];
    const id = withFunctionsService(homeDirectory, rules => {
      rules.seedDeclaredRules(keys.map(function_key => ({ declarer: "system." + function_key, use_id: "demo.note",
        rule: { function_key, name, instructions: "Default", options, subject_kinds: ["note"] } })));
      return rules.update(rules.createChoice({ name }).id, { instructions: "Mine", criteria: options }).id;
    });
    const choice = async (key: string) => {
      const { rules } = await web.get<{ rules: { function_key: string; choice: string; own_id: string }[] }>("/api/functions/namesakes");
      const row = rules.find(one => one.function_key === key);
      assert.equal(row?.own_id, id);
      return row?.choice;
    };
    const key = keys.at(-1)!;
    assert.equal(await choice(key), "undecided");
    await navigate(() => command("Page.navigate", { url: origin + "/settings/models" }, sessionId));
    const useOwn = action !== "keep";
    const button = '[data-judgment-namesake="' + key + '"][data-use-own="' + useOwn + '"]';
    await waitFor(`document.querySelector('${button}')?.checkVisibility()`);
    if (action === "same name") {
      const rows = await evaluate<string[]>(`[...document.querySelectorAll('[data-judgment-namesake][data-use-own=true]')].map(b => b.closest('.mw-setting-row')?.innerText)`);
      assert.equal(rows.length, 2);
      for (const row of rows) assert.ok(row?.includes(name));
      assert.notEqual(rows[0], rows[1]);
    }
    await click(button);
    await waitFor(`!document.querySelector('${button}') && document.querySelector('.mw-toast.is-visible')`);
    assert.equal(await choice(key), useOwn ? "own" : "declared");
    if (action === "same name") assert.equal(await choice("notes.first"), "undecided");
    const undo = ".mw-toast.is-visible [data-toast-action]";
    const canUndo = await evaluate<boolean>(`!!document.querySelector('${undo}')`);
    if (canUndo) {
      await evaluate("window.beforeUndo = document.querySelector('[data-judgment-settings]'); void 0");
      await click(undo);
      await waitFor("!window.beforeUndo.isConnected");
    }
    assert.equal(await choice(key), "declared", "undo never switches a person who kept the default to a custom rule");
    assert.equal(canUndo, useOwn);
    assert.equal(withFunctionsService(homeDirectory, rules => rules.asAsked(rules.getByKey(key)!).instructions), "Default");
  });
}
