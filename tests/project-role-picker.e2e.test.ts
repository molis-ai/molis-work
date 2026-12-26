import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { openCharacters } from "./fixtures/characters-store.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { sandboxTimeout } from "./fixtures/home-sandbox.js";

test("Turning off a role asks inline and changes only the confirmed scope, with undo", sandboxTimeout, async t => {
  const b = await openGoalBrowser(t, "user");
  if (!b) return;
  const project = b.projectId;
  assert.ok(project);
  const characters = openCharacters(b.homeDirectory, "web-user");
  t.after(() => characters.close());
  const path = join(b.homeDirectory, "review", "AGENTS.md");
  const { character } = characters.service.import({ runtime_id: "codex", config_root: join(b.homeDirectory, "review"),
    captured_at: new Date().toISOString(), rules: [{ path, scope: "global", content: "Compare the proposals." }], skills: [] },
  { rule_paths: [path], skill_ids: [] });
  const roles = characters.service.roles, id = character.character_id;
  const member = roles.addMember(project, id).current.member_id;
  const states = () => [roles.personalRole(id)?.state, roles.memberRole(project, member)?.state];
  for (const scope of ["member", "original"] as const) {
    const personal = scope === "original";
    const target = scope + ":" + (personal ? id : member);
    const action = (name: string) => `[data-roles-act="${name}"][data-roles-arg="${target}"]`;
    const more = action("more"), cancel = action("stop-cancel");
    await b.setViewport(personal ? 390 : 1024, 840);
    const url = b.origin + (personal ? "" : "/projects/" + project) + "/settings/characters";
    await b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));
    await b.waitFor(`document.querySelector('${more}')`);
    const ask = async () => {
      await b.click(more);
      await b.click(action("stop"));
      await b.waitFor(`document.activeElement.matches('${cancel}')`);
      assert.deepEqual(states(), ["active", "active"]);
      assert.equal(await b.evaluate(`(() => {
        const prompt = document.activeElement.closest('[role=alert]');
        const title = document.querySelector('#roles-name-${scope}-${personal ? id : member} span').textContent;
        return title.length > 0 && prompt.innerText.includes(title) && prompt.scrollWidth <= prompt.clientWidth;
      })()`), true);
    };
    await ask();
    await b.click(cancel);
    await b.waitFor(`document.activeElement.matches('${more}')`);
    await ask();
    for (const type of ["rawKeyDown", "keyUp"]) await b.command("Input.dispatchKeyEvent",
      { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, b.sessionId);
    await b.waitFor(`document.activeElement.matches('${more}') && !document.querySelector('${cancel}')`);
    await ask();
    await b.click(action("stop-do"));
    await b.waitFor(`document.querySelector('[data-roles-act="${scope}-on"]:enabled') && document.querySelector('[data-roles-undo]')`);
    assert.deepEqual(states(), [personal ? "disabled" : "active", "disabled"]);
    await b.click("[data-roles-undo]");
    await b.waitFor(`document.querySelector('${more}:enabled')`);
    assert.deepEqual(states(), ["active", "active"]);
  }
});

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
