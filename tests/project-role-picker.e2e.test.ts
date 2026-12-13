import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { openCharacters } from "./fixtures/characters-store.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { sandboxTimeout } from "./fixtures/home-sandbox.js";

test("Escape closes the role menu before the picker and returns focus to the opener", sandboxTimeout, async t => {
  const b = await openGoalBrowser(t, "user");
  if (!b) return;
  assert.ok(b.projectId);
  const characters = openCharacters(b.homeDirectory, "web-user");
  try {
    const path = join(b.homeDirectory, "example", "AGENTS.md");
    const { character } = characters.service.import({ runtime_id: "codex", config_root: join(b.homeDirectory, "example"),
      captured_at: new Date().toISOString(), rules: [{ path, scope: "global", content: "Check each source." }], skills: [] },
    { rule_paths: [path], skill_ids: [] });
    characters.service.roles.addMember(b.projectId, character.character_id);
  } finally { characters.close(); }
  const add = '[data-roles-act="add"]', more = '[data-roles-act="more"]';
  const escape = async () => {
    for (const type of ["rawKeyDown", "keyUp"]) await b.command("Input.dispatchKeyEvent",
      { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, b.sessionId);
  };
  const open = async () => {
    await b.click(add);
    await b.waitFor(`document.querySelector('[aria-labelledby="roles-add-title"] button:enabled')`);
  };
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + "/settings/characters" }, b.sessionId));
  await b.waitFor(`document.querySelector('${more}')`);
  await open();
  await b.click(more);
  await b.waitFor("document.activeElement.matches('.roles-more [role=menuitem]')");
  await escape();
  assert.equal(await b.evaluate(`document.activeElement.matches('${more}[aria-expanded=false]') && !!document.querySelector('#roles-add-title')`), true);
  await b.evaluate(`document.querySelector('[aria-labelledby="roles-add-title"] button:enabled').focus()`);
  await escape();
  assert.equal(await b.evaluate(`document.activeElement.matches('${add}[aria-expanded=false]') && !document.querySelector('#roles-add-title')`), true);
  await open();
  await escape();
  assert.equal(await b.evaluate(`document.activeElement.matches('${add}[aria-expanded=false]')`), true);
});
