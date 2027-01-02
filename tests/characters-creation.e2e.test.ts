import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { ChromeHarness, type ChromePage } from "@molis-ai/molis-work-test-kit/browser";
import { openCharacters } from "./fixtures/characters-store.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { sandboxTimeout } from "./fixtures/home-sandbox.js";
import { openTestHome } from "./fixtures/test-home.js";

const editor = "[data-character-drawer]:not([hidden])";
const title = `${editor} [data-character-title]`, way = `${editor} [data-character-instructions]`;
const newRole = "[data-roles-act=open][data-roles-arg=new]", save = `${editor} [data-roles-drawer=save]`;
const done = `${editor} [data-character-drawer-foot] [data-roles-drawer=close]`;
const mode = (source: string, value: string) => `${editor} [data-character-${source}-options] [data-role-mode=${value}]`;

async function key(page: ChromePage, key: "Escape" | "Enter", modifiers = 0) {
  for (const type of ["rawKeyDown", "keyUp"]) {
    await page.command("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: key === "Escape" ? 27 : 13, modifiers });
  }
}

const rolesSection = "[data-directory-panel=settings] [data-settings-section=characters]";
async function openRoleSettings(page: ChromePage, url: string) {
  await page.viewport(1508, 944);
  await page.command("Page.navigate", { url });
  await page.wait("document.readyState === 'complete' && document.querySelector('[data-bar-you]')");
  await page.click("[data-bar-you]");
  await page.click('#mw-account-menu [data-directory-open="settings"]');
  await page.click(rolesSection);
}

test("New role stays between the workbench tabs and composer, with the settings directory still usable", async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const home = await openTestHome(t);
  const project = await home.createProject("Role settings");
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await openRoleSettings(page, home.origin + "/projects/" + project.project_id + "/");
  await page.click(newRole, { timeoutMs: 30_000 });
  await page.wait(`document.querySelector('${title}:focus')`);
  await page.fill(title, "Review notes");
  await page.click("[data-roles-drawer=tools]");
  await page.click("[data-character-back]");
  await page.wait("document.querySelector('[data-roles-drawer=tools]:focus')");
  const inWorkbench = `(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    const tabs = box('.workbench-header'), composer = box('[data-assistant-island]');
    const heading = box('[data-character-heading]'), button = box('${save}');
    const panel = box('[data-settings-stage-body] > [data-characters]');
    const hit = document.elementFromPoint(button.left + button.width / 2, button.top + button.height / 2);
    return !document.querySelector('dialog:modal') && tabs.height > 0 && composer.height > 0 &&
      heading.width > 0 && heading.left >= panel.left && heading.top >= tabs.bottom &&
      button.bottom <= composer.top && button.right <= panel.right + 1 && document.querySelector('${save}').contains(hit);
  })()`;
  assert.equal(await page.evaluate(inWorkbench), true);
  assert.equal(await page.evaluate(`document.querySelector('${rolesSection}').getBoundingClientRect().right <= document.querySelector('[data-character-heading]').getBoundingClientRect().left`), true);
  await page.click("[data-directory-panel=settings] [data-settings-section=appearance]");
  await page.wait("document.querySelector('[data-settings-panel=appearance]')?.checkVisibility()");
  await page.click(rolesSection);
  await page.wait(`document.querySelector('${title}')?.checkVisibility()`);
  assert.equal(await page.evaluate(`document.querySelector('${title}').value`), "Review notes");
  await page.viewport(390, 640, true);
  await page.wait(inWorkbench);
  await page.click("[data-character-back]");
  await page.click("[data-roles-drawer=ask-drop]");
  await page.wait(`document.querySelector('${newRole}:focus')?.checkVisibility()`);
});

test("A delayed copy opens in Settings without taking the next keystroke from chat", async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const home = await openTestHome(t);
  const project = await home.createProject("Copy a role");
  const store = openCharacters(home.home, "web-user");
  t.after(() => store.close());
  store.service.create({ title: "Reader", instructions: "Read both pages", host_tools: null });
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await openRoleSettings(page, home.origin + "/projects/" + project.project_id + "/");
  await page.click("[data-roles-act=more]", { timeoutMs: 30_000 });
  await page.command("Fetch.enable", { patterns: [{ urlPattern: "*/api/platform/characters/roles/content", requestStage: "Response" }] });
  const [{ requestId }] = await Promise.all([
    browser.event("Fetch.requestPaused", (_params, sid) => sid === page.sessionId),
    page.click("[data-roles-act=copy]"),
  ]);
  const composer = "[data-assistant-composer] textarea";
  await page.click(composer);
  await page.command("Input.insertText", { text: "Chat" });
  await page.command("Fetch.continueRequest", { requestId });
  await page.command("Fetch.disable");
  await page.wait(`document.querySelector('${way}')?.value === "Read both pages"`);
  await page.evaluate("new Promise(resolve => requestAnimationFrame(() => resolve(true)))");
  assert.equal(await page.evaluate(`document.activeElement === document.querySelector('${composer}')`), true);
  await page.command("Input.insertText", { text: " draft" });
  assert.equal(await page.evaluate(`document.querySelector('${composer}').value`), "Chat draft");
});

test("Writing a role, narrowing access, retrying and reopening the same role in place", async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const home = await openTestHome(t);
  const project = await home.createProject("Review");
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    const waitFor = (selector: string) => page.wait(`document.querySelector(${JSON.stringify(selector)})`);
    const roles = openCharacters(home.home, "web-user");
    t.after(() => roles.close());
    await page.viewport(1180, 760);
    await page.command("Network.enable");
    await page.command("Page.navigate", { url: home.origin + "/settings/characters" });
    await waitFor(newRole);
    assert.equal(await page.evaluate(`!!document.querySelector('${editor}')`), false);
    await page.click(newRole);
    await waitFor(title + ":focus");
    assert.equal(await page.evaluate(`document.querySelector('${save}').disabled`), true);
    // Test what the person sees. The generic Settings textarea rule used to override the title and restore both boxes.
    assert.equal(await page.evaluate(`(() => {
      const name = document.querySelector('${title}'), body = document.querySelector('${way}');
      const face = document.querySelector('[data-character-portrait] svg').getBoundingClientRect();
      const button = document.querySelector('${save}').getBoundingClientRect();
      const stage = name.closest('${editor}').getBoundingClientRect();
      const column = name.closest('.settings-content').getBoundingClientRect();
      return !name.closest('dialog') && stage.left >= column.left && stage.right <= column.right &&
        stage.top >= column.top && stage.bottom <= column.bottom && !document.querySelector('${newRole}').checkVisibility() &&
        face.width > 200 && face.bottom < name.getBoundingClientRect().top &&
        parseFloat(getComputedStyle(name).fontSize) > parseFloat(getComputedStyle(body).fontSize) &&
        getComputedStyle(body).borderTopWidth === '0px' && button.bottom <= stage.bottom;
    })()`), true);
    const name = "Review <A> & B", text = "Check the original first.\nKeep the units and the  two spaces.\nFlag any difference.";
    await page.fill(title, name);
    await page.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,isComposing:true,bubbles:true}))`);
    assert.equal(await page.evaluate(`document.activeElement.matches('${title}') && !document.querySelector('${save}').disabled`), true);
    await key(page, "Enter");
    await waitFor(way + ":focus");
    // The same picture moves out of the writing area. Reduced motion is on in this viewport.
    assert.equal(await page.evaluate(`(() => {
      const face = document.querySelector('[data-character-portrait]');
      const body = document.querySelector('${way}').getBoundingClientRect();
      return face.getBoundingClientRect().right < body.left && face.getAnimations().length === 0;
    })()`), true);
    const initialHeight = await page.evaluate<number>(`document.querySelector('${way}').clientHeight`);
    await page.command("Input.insertText", { text });
    assert.equal(await page.evaluate(`getComputedStyle(document.querySelector('${way}')).textAlign`), "start");
    assert.equal(await page.evaluate(`(() => {
      const field = document.querySelector('${way}');
      return field.clientHeight > ${initialHeight} && field.clientHeight >= field.scrollHeight;
    })()`), true, "three lines grow beyond the two-line minimum without scrolling");
    await page.click("[data-roles-drawer=tools]");
    await page.click(mode("tools", "choose"));
    await page.fill("[data-character-tools]", "read-file");
    await page.click(mode("tools", "none"));
    await page.click(mode("tools", "choose"));
    assert.equal(await page.evaluate("document.querySelector('[data-character-tools]').value"), "read-file");
    await page.click(mode("tools", "follow"));
    await page.click(mode("actions", "none"));
    await key(page, "Escape");
    await page.click("[data-roles-drawer=skills]");
    const skill = "[data-character-skills-list] input:enabled";
    await waitFor(skill);
    await page.click(skill);
    await page.fill("[data-character-skill-search]", "no-matching-skill-98241");
    assert.equal(await page.evaluate(`document.querySelector('${skill}')`), null);
    await key(page, "Escape");
    await waitFor(skill + ":checked");
    await page.click(".roles-detail-nav button:last-child");
    await key(page, "Escape");
    await waitFor("[data-roles-drawer=ask-keep]");
    await key(page, "Escape");
    await waitFor(way + ":focus");
    assert.equal(await page.evaluate(`document.querySelector('${way}').value`), text);
    await page.command("Network.setBlockedURLs", { urls: ["*/api/platform/characters/originals"] });
    await page.click(save);
    await waitFor("[data-character-drawer-notice]:not(:empty)");
    assert.equal(roles.service.list().length, 0);
    assert.equal(await page.evaluate("document.querySelector('[data-character-receipt]').checkVisibility()"), false);
    assert.equal(await page.evaluate(`document.querySelector('${title}').value`), name);
    await page.command("Network.setBlockedURLs", { urls: [] });
    await key(page, "Enter", 2);
    await waitFor(done + ":enabled");
    const originals = roles.service.list();
    assert.equal(originals.length, 1);
    const record = roles.service.get(originals[0]!.character_id);
    assert.ok(record);
    assert.deepEqual([record.title, record.instructions, record.host_tools, record.action_tools, record.skills?.length],
      [name, text, null, [], 1]);
    const result = await page.evaluate(`(() => {
      const receipt = document.querySelector('[data-character-receipt]');
      return [receipt.checkVisibility(), document.querySelector('${way}').checkVisibility(),
        receipt.querySelector('[data-character-saved-name]').textContent,
        receipt.querySelector('[data-character-saved-words]').textContent,
        !!receipt.querySelector('[data-character-saved-skills]').textContent];
    })()`);
    assert.deepEqual(result, [true, false, name, text, true]);
    await page.click(done);
    await waitFor("[data-character-id]:focus");
    assert.equal(await page.evaluate("document.querySelector('[data-roles-default=personal]').value"), "");
    await page.command("Page.reload");
    await waitFor(".roles-name");
    await page.click(".roles-name");
    await waitFor(way + ":focus");
    assert.equal(await page.evaluate(`document.querySelector('${way}').value`), text);
    assert.equal(await page.evaluate(`document.querySelector('${way}').clientHeight > ${initialHeight}`), true, "reopening also fits the saved lines");
    assert.equal(await page.evaluate(`(() => {
      const face = document.querySelector('${editor} [data-character-portrait]').getBoundingClientRect();
      return face.width > 200 && face.right < document.querySelector('${way}').getBoundingClientRect().left
        && !document.querySelector('[data-character-receipt]').checkVisibility()
        && document.querySelector('${mode("actions", "none")}').ariaPressed === "true";
    })()`), true);
    assert.equal(await page.evaluate("document.querySelectorAll('[data-character-skills-list] input:checked').length"), 1);
    await key(page, "Escape");

    // Even an unnamed draft can contain real changes. Abandoning it must not change the existing role.
    await page.click(newRole);
    await page.click("[data-roles-drawer=tools]");
    await page.click(mode("tools", "none"));
    await key(page, "Escape");
    await key(page, "Escape");
    await page.click("[data-roles-drawer=ask-drop]");
    assert.equal(roles.service.list().length, 1);
    await page.click(newRole);
    await waitFor(title + ":focus");
    assert.equal(await page.evaluate(`document.querySelector('${title}').value`), "");
    await page.fill(title, "Name only");
    await key(page, "Escape");
    await waitFor("[data-roles-drawer=ask-keep]");
    await key(page, "Escape");
    await waitFor(title + ":focus");
    await page.fill(title, "");
    await page.click("[data-roles-drawer=tools]");
    assert.equal(await page.evaluate(`document.querySelector('${mode("tools", "follow")}').ariaPressed`), "true");
    await key(page, "Escape");
    await key(page, "Escape");
    assert.equal(await page.evaluate(`!!document.querySelector('${editor}')`), false);

    // Project scope can add an existing role without creating one. A failed join retries on the same original.
    await page.viewport(390, 844, true);
    await page.command("Page.navigate", { url: home.origin + "/projects/" + project.project_id + "/settings/characters" });
    await waitFor("[data-roles-act=add]");
    await page.click("[data-roles-act=add]");
    await page.click("[data-roles-act=member-add]");
    await waitFor("[id^=roles-row-member-]");
    assert.equal(await page.evaluate(`!!document.querySelector('${editor}')`), false);
    assert.equal(roles.service.list().length, 1);
    await page.click("[data-roles-act=add]");
    const projectRoles = "[data-character-scope=project] ";
    const existingMembers = roles.service.roles.memberIds(project.project_id);
    await page.click(projectRoles + newRole);
    const longName = "Film festival planning and production ".repeat(3).trim();
    await page.fill(title, longName);
    await page.wait(`(() => {
      const field = document.querySelector('${title}');
      return field.clientHeight > 1.5 * parseFloat(getComputedStyle(field).lineHeight);
    })()`);
    const wrapped = await page.evaluate<number>(`document.querySelector('${title}').clientHeight`);
    assert.equal(await page.evaluate(`document.querySelector('${title}').value`), longName);
    await page.fill(title, "Second role");
    await page.wait(`document.querySelector('${title}').clientHeight < ${wrapped}`);
    const height = () => page.evaluate<number>(`document.querySelector('${way}').clientHeight`);
    const long = Array.from({ length: 24 }, (_, index) => `Read paragraph ${index + 1}.`).join("\n");
    await page.fill(way, long);
    await page.wait(`(() => {
      const field = document.querySelector('${way}');
      return field.scrollHeight > field.clientHeight && getComputedStyle(field).overflowY === "auto" &&
        field.clientHeight <= Math.min(240, innerHeight * .4) + 1 && field.clientHeight > 2 * parseFloat(getComputedStyle(field).lineHeight);
    })()`);
    const expanded = await height();
    assert.equal(await page.evaluate(`document.querySelector('${way}').value`), long);
    await page.viewport(390, 500, true);
    await page.wait(`document.querySelector('${way}').clientHeight <= 201 && document.querySelector('${way}').clientHeight < ${expanded}`);
    assert.equal(await page.evaluate(`document.querySelector('${way}').value`), long);
    await page.viewport(390, 844, true);
    await page.wait(`document.querySelector('${way}').clientHeight === ${expanded}`);
    await page.fill(way, "Keep a copy.");
    await page.wait(`document.querySelector('${way}').clientHeight < ${expanded}`);
    assert.equal(await page.evaluate(`document.querySelector('${way}').value`), "Keep a copy.");
    await page.click(projectRoles + "[data-roles-drawer=skills]");
    await page.click(projectRoles + skill);
    await key(page, "Escape");
    await page.click(projectRoles + "[data-roles-drawer=tools]");
    await page.click(mode("tools", "none"));
    await page.click(mode("actions", "none"));
    await key(page, "Escape");
    assert.equal(await page.evaluate(`['[data-character-drawer]', '[data-character-drawer-body]','[data-character-drawer-foot]'].every(s => {
      const part = document.querySelector("[data-character-scope=project] " + s);
      return part.clientWidth > 0 && part.scrollWidth <= part.clientWidth && part.getBoundingClientRect().right <= innerWidth;
    })`), true);
    await page.command("Network.setBlockedURLs", { urls: ["*/api/platform/characters/members"] });
    await page.click(save);
    await waitFor(projectRoles + "[data-character-drawer-notice]:not(:empty)");
    assert.equal(roles.service.list().length, 2);
    assert.equal(roles.service.list().find(role => role.title === "Second role")?.skills?.length, 1);
    await page.command("Network.setBlockedURLs", { urls: [] });
    await page.click(projectRoles + "[data-roles-drawer=skills]");
    await page.click(projectRoles + skill + ":checked");
    await key(page, "Escape");
    await page.fill(way, "Keep both copies.");
    await page.click(save);
    await waitFor(done + ":enabled");
    assert.equal(roles.service.list().length, 2);
    const added = roles.service.list().find(role => role.title === "Second role")!;
    assert.deepEqual([added.host_tools, added.action_tools, added.skills ?? [], added.instructions], [[], [], [], "Keep both copies."]);
    assert.equal(await page.evaluate("document.querySelectorAll('[id^=roles-row-member-]').length"), 2);
    // Undo has two writes. Resume after removing the member, then retry only the read if the catalog fails.
    const undo = `${editor} [data-roles-drawer=undo]`;
    const notice = `${editor} [data-character-drawer-notice]:not(:empty)`;
    await page.command("Network.setBlockedURLs", { urls: ["*/api/platform/characters/originals/*/state"] });
    await page.click(undo);
    await waitFor(notice);
    assert.deepEqual(roles.service.roles.memberIds(project.project_id), existingMembers);
    assert.equal(roles.service.get(added.character_id)?.state, "active");
    await page.command("Network.setBlockedURLs", { urls: ["*/api/platform/characters/roles"] });
    await page.click(undo);
    await waitFor(notice);
    assert.equal(roles.service.get(added.character_id)?.state, "disabled");
    await page.command("Network.setBlockedURLs", { urls: ["*/api/platform/characters/*/state"] });
    await page.click(undo);
    await page.wait(`!document.querySelector('${editor}') && document.querySelectorAll('[id^=roles-row-member-]').length === 1`);
    assert.equal(roles.service.get(added.character_id)?.state, "disabled");
    assert.equal(roles.service.get(record.character_id)?.state, "active");
    await page.command("Network.setBlockedURLs", { urls: [] });

    // A name is sufficient. Saving does not require visiting other controls or expose their placeholder text.
    await page.click(projectRoles + "[data-roles-act=add]");
    await page.click(projectRoles + newRole);
    await page.fill(title, "Brief");
    await key(page, "Enter", 2);
    await waitFor(done + ":enabled");
    assert.equal(await page.evaluate(`document.querySelector('${editor} [data-character-receipt]').innerText.trim()`), "Brief");
    await page.click(done);
    await waitFor("[id^=roles-row-member-]:focus");
    assert.equal(roles.service.list().find(role => role.title === "Brief")?.instructions, "");
  } finally { await browser.close(); }
});

test("Preview, edit, undo and return to the same role without changing defaults or leaking project edits", async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const home = await openTestHome(t);
  const project = await home.createProject("Interviews");
  const store = openCharacters(home.home, "web-user");
  t.after(() => store.close());
  const { service } = store;
  const original = { title: "Transcript", instructions: "Quote the source.", host_tools: null };
  const id = service.create(original).character_id;
  const other = service.create({ ...original, title: "Research" }).character_id;
  service.roles.setDefault(null, { layer: "personal", selection: { kind: "personal", character_id: other } });
  const member = service.roles.addMember(project.project_id, id);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    const waitFor = (selector: string) => page.wait(`document.querySelector(${JSON.stringify(selector)})`);
    const block = (urls: string[]) => page.command("Network.setBlockedURLs", { urls });
    const row = `[data-character-id="${id}"] .roles-name`;
    const undo = `${editor} [data-roles-drawer=undo]`;
    const changed = "Keep line breaks.\nShow the original  time.";
    await page.viewport(1180, 760);
    await page.command("Network.enable");
    await page.command("Page.navigate", { url: home.origin + "/settings/characters" });
    await waitFor(row);
    const preview = () => page.evaluate("document.querySelector('.roles-study svg g path').getAttribute('d')");
    const first = await preview();
    await page.evaluate(`document.querySelector('${row}').focus()`);
    assert.notEqual(await preview(), first);
    assert.equal(await page.evaluate("document.querySelector('[data-roles-default=personal]').value"), other);

    // Never let a failed read turn into an empty overwrite.
    await block(["*/api/platform/characters/roles/content"]);
    // Native buttons activate on the text-producing Enter event.
    await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await page.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    const retry = `${editor} [data-character-drawer-notice] button`;
    await waitFor(retry);
    assert.equal(await page.evaluate(`document.querySelector('${save}').disabled && document.querySelector('${way}').closest('[inert]') !== null`), true);
    await block([]);
    await page.click(retry);
    await waitFor(way + ":focus");
    assert.equal(await page.evaluate(`document.querySelector('${way}').value`), original.instructions);
    await page.fill(title, "Edited transcript");
    await page.fill(way, changed);
    await block(["*/api/platform/characters/originals/" + id]);
    await page.click(save);
    await waitFor(`${editor} [data-character-drawer-notice]:not(:empty)`);
    assert.equal(service.get(id)?.title, original.title);
    assert.equal(await page.evaluate(`document.querySelector('${way}').value`), changed);
    await block([]);
    await page.click(save);
    await waitFor(undo + ":enabled");
    assert.equal(service.get(id)?.instructions, changed);
    assert.equal(service.get(id)?.title, "Edited transcript");
    assert.equal(await page.evaluate(`document.querySelector('${way}').checkVisibility()`), true);
    await block(["*/api/platform/characters/roles/content"]);
    await page.click(undo);
    await waitFor(retry);
    assert.equal(service.get(id)?.instructions, original.instructions);
    assert.equal(await page.evaluate(`document.querySelector('${way}').closest('[inert]') !== null`), true);
    await block(["*/api/platform/characters/originals/" + id]);
    await page.click(retry);
    await waitFor(way + ":focus");
    await block([]);
    assert.equal(await page.evaluate(`document.querySelector('${title}').value`), original.title);
    assert.equal(service.get(id)?.instructions, original.instructions);
    await page.fill(title, "Interview notes");
    await page.click(save);
    await waitFor(done + ":enabled");
    await page.click(done);
    await waitFor(row + ":focus");
    assert.equal(await page.evaluate("document.activeElement.innerText.trim()"), "Interview notes");
    assert.equal(service.list().length, 2);
    assert.equal(await page.evaluate("document.querySelector('[data-roles-default=personal]').value"), other);

    await page.viewport(390, 844, true);
    await page.command("Page.navigate", { url: home.origin + "/projects/" + project.project_id + "/settings/characters" });
    const inProject = "[data-character-scope=project] .roles-index .roles-name";
    await waitFor(inProject);
    await page.click(inProject);
    await waitFor(way + ":focus");
    assert.equal(await page.evaluate(`document.querySelector('${title}').readOnly`), true);
    await page.fill(way, changed);
    assert.equal(await page.evaluate(`document.querySelector('${editor} [data-roles-where=project]').ariaPressed`), "true");
    await page.click(save);
    await waitFor(done + ":enabled");
    const projectText = () => service.roles.content(project.project_id, member.current).content.instructions;
    assert.equal(projectText(), changed);
    assert.equal(service.get(id)?.instructions, original.instructions);
    await page.click(done);
    await waitFor(inProject + ":focus");
    await page.click(inProject);
    await waitFor(way + ":focus");
    assert.equal(await page.evaluate(`document.querySelector('${way}').value`), changed);
    const follow = `${editor} [data-roles-section=work_style]`;
    await page.fill(way, "Unsaved");
    assert.equal(await page.evaluate(`document.querySelector('${follow}').disabled`), true);
    await key(page, "Escape");
    await page.click(`${editor} [data-roles-drawer=ask-drop]`);
    await waitFor(inProject + ":focus");
    assert.equal(projectText(), changed);
    await page.click(inProject);
    await waitFor(way + ":focus");
    await page.click(follow);
    await page.wait(`document.querySelector('${way}').value === ${JSON.stringify(original.instructions)}`);
    assert.equal(projectText(), original.instructions);

    // Losing a member is not a request to start using the person's default.
    const ref = { kind: "project" as const, member_id: member.current.member_id };
    service.roles.setDefault(project.project_id, { layer: "project", selection: ref });
    service.roles.setMemberState(project.project_id, ref.member_id, "removed");
    await page.command("Page.reload");
    const pick = `document.querySelector('[data-roles-default=project]')`;
    await page.wait(`${pick}?.selectedOptions[0]?.disabled`);
    assert.ok(await page.evaluate(`${pick}.selectedOptions[0].text === t.text("workbench.roles.assistant-instead")`));
    assert.deepEqual(service.roles.defaults(project.project_id).project, ref);
    await page.evaluate(`(() => { const select = ${pick}; select.value = "inherit"; select.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await waitFor('[data-roles-default=project] option[value=inherit][selected]');
    assert.equal(service.roles.effective(project.project_id).source, "personal");
  } finally { await browser.close(); }
});

test("New character draft persists across reload, clears on save or discard, and warns via accountTransition before leave", async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const home = await openTestHome(t);
  const roles = openCharacters(home.home, "web-user");
  t.after(() => roles.close());
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    const waitFor = (selector: string) => page.wait(`document.querySelector(${JSON.stringify(selector)})`);
    const drawerClose = `${editor} [data-character-back]`;
    const drawerDrop = `${editor} [data-roles-drawer=ask-drop]`;
    const reload = async (readySelector: string) => {
      await Promise.all([
        browser.event("Page.loadEventFired", (_params, sid) => sid === page.sessionId, 30_000),
        page.command("Page.reload"),
      ]);
      await waitFor(readySelector);
    };
    const hasDrafts = () => page.evaluate<boolean>("window.molisWorkAccountTransition.hasDrafts()");
    const prepareAndResume = (purpose: "reload" | "logout" | "switch") => page.evaluate<{ prepared: boolean | "late"; drafts: boolean }>(`(async () => {
      const t = window.molisWorkAccountTransition;
      const prepared = await t.prepare(${JSON.stringify(purpose)});
      const drafts = await t.hasDrafts();
      t.resume();
      return { prepared, drafts };
    })()`);

    await page.viewport(1180, 760);
    await page.command("Page.enable");
    await page.command("Page.navigate", { url: home.origin + "/settings/characters" });
    await waitFor(newRole);
    assert.equal(await hasDrafts(), false);

    // 1. New character draft persists across reload (title, instructions, and tool/action modes).
    await page.click(newRole);
    await waitFor(title + ":focus");
    const draftTitle = "Draft Reviewer";
    const draftWay = "Check every edge case.\nKeep  spacing.";
    await page.fill(title, draftTitle);
    await key(page, "Enter");
    await waitFor(way + ":focus");
    await page.command("Input.insertText", { text: draftWay });
    await page.click("[data-roles-drawer=tools]");
    await page.click(mode("tools", "none"));
    await page.click(mode("actions", "none"));
    await key(page, "Escape");
    assert.equal(await hasDrafts(), true);

    await reload(newRole);
    assert.equal(await hasDrafts(), true, "persisted new-character draft stays visible to accountTransition.hasDrafts() after reload");

    await page.click(newRole);
    await waitFor(title + ":focus");
    assert.equal(await page.evaluate(`document.querySelector('${title}').value`), draftTitle);
    assert.equal(await page.evaluate(`document.querySelector('${way}').value`), draftWay);
    assert.equal(await page.evaluate(`document.querySelector('${save}').disabled`), false);
    assert.equal(await page.evaluate(`!!document.querySelector('${editor} [data-character-drawer-notice]').textContent.trim()`), true);
    await page.click("[data-roles-drawer=tools]");
    assert.equal(await page.evaluate(`document.querySelector('${mode("tools", "none")}').ariaPressed`), "true");
    assert.equal(await page.evaluate(`document.querySelector('${mode("actions", "none")}').ariaPressed`), "true");
    await key(page, "Escape");

    // 2. Restored new-character draft warns on both language reload and account logout/switch even without new keystrokes.
    assert.deepEqual(await prepareAndResume("reload"), { prepared: true, drafts: true });
    assert.equal(await page.evaluate(`document.querySelector('${title}').value`), draftTitle);
    assert.deepEqual(await prepareAndResume("logout"), { prepared: true, drafts: true });

    // 3. Explicit discard clears the stored new-character draft without creating any backend character.
    await page.click(drawerClose);
    await waitFor(drawerDrop);
    await page.click(drawerDrop);
    await page.wait(`!document.querySelector('${editor}')`);
    assert.equal(await hasDrafts(), false);
    assert.equal(roles.service.list().length, 0);

    // Clean blank drawer must not trigger false-positive unsaved warnings.
    await page.click(newRole);
    await waitFor(title + ":focus");
    assert.equal(await page.evaluate(`document.querySelector('${title}').value`), "");
    assert.equal(await page.evaluate(`document.querySelector('${way}').value`), "");
    assert.equal(await page.evaluate(`document.querySelector('${editor} [data-character-drawer-notice]').textContent.trim()`), "");
    assert.deepEqual(await prepareAndResume("reload"), { prepared: false, drafts: false });

    // Non-text tool restriction alone marks the new-character draft dirty for accountTransition.
    await page.click("[data-roles-drawer=tools]");
    await page.click(mode("tools", "none"));
    await key(page, "Escape");
    assert.deepEqual(await prepareAndResume("reload"), { prepared: true, drafts: true });

    // 4. Successful save clears the new-character draft cleanly.
    await page.fill(title, "Saved Draft");
    await key(page, "Enter");
    await waitFor(way + ":focus");
    await page.fill(way, "Keep this.");
    await page.click(save);
    await waitFor(done + ":enabled");
    assert.equal(roles.service.list().length, 1);
    assert.equal(await hasDrafts(), false);
    assert.deepEqual(await prepareAndResume("reload"), { prepared: false, drafts: false });
    await page.click(done);
    await page.wait(`!document.querySelector('${editor}')`);

    await reload(newRole);
    assert.equal(await hasDrafts(), false);
    await page.click(newRole);
    await waitFor(title + ":focus");
    assert.equal(await page.evaluate(`document.querySelector('${title}').value`), "");
    assert.equal(await page.evaluate(`document.querySelector('${way}').value`), "");
    await page.click(drawerClose);
    await page.wait(`!document.querySelector('${editor}')`);

    // 5. Duplicate draft persists under its own key without colliding with plain "new", and clears on discard.
    await page.click("[data-roles-act=more]");
    await waitFor("[data-roles-act=copy]");
    await page.click("[data-roles-act=copy]");
    await waitFor(title + ":focus");
    await page.fill(way, "Copied draft text");
    assert.equal(await hasDrafts(), true);

    await reload("[data-roles-act=more]");
    await page.click(newRole);
    await waitFor(title + ":focus");
    assert.equal(await page.evaluate(`document.querySelector('${title}').value`), "");
    await page.click(drawerClose);
    await page.wait(`!document.querySelector('${editor}')`);

    await page.click("[data-roles-act=more]");
    await waitFor("[data-roles-act=copy]");
    await page.click("[data-roles-act=copy]");
    await waitFor(title + ":focus");
    assert.equal(await page.evaluate(`document.querySelector('${way}').value`), "Copied draft text");
    assert.equal(await page.evaluate(`!!document.querySelector('${editor} [data-character-drawer-notice]').textContent.trim()`), true);
    await page.click(drawerClose);
    await waitFor(drawerDrop);
    await page.click(drawerDrop);
    await page.wait(`!document.querySelector('${editor}')`);
    assert.equal(await hasDrafts(), false);

    // 6. Edited existing character also warns via accountTransition on language reload.
    await page.click(".roles-name");
    await waitFor(way + ":focus");
    await page.fill(way, "Edited existing role");
    assert.deepEqual(await prepareAndResume("reload"), { prepared: true, drafts: true });
    await page.click(drawerClose);
    await waitFor(drawerDrop);
    await page.click(drawerDrop);
    await page.wait(`!document.querySelector('${editor}')`);
    assert.equal(await hasDrafts(), false);
  } finally { await browser.close(); }
});

test("Roles retry the client script and the catalog in the same settings page", async (t) => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const home = await openTestHome(t);
  const project = await home.createProject("Settings modules");
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.command("Emulation.setDeviceMetricsOverride", { width: 600, height: 840, deviceScaleFactor: 1, mobile: false });
    await page.command("Network.enable");
    await page.command("Network.setBlockedURLs", { urls: ["*/assets/platform/characters.js*"] });
    await page.command("Page.navigate", { url: home.origin + "/projects/" + project.project_id + "/settings/characters" });
    const retry = "[data-character-body]:not([aria-busy]) [role=alert] + button:enabled";
    await page.wait(`document.querySelector('${retry}')`);
    await page.command("Network.setBlockedURLs", { urls: ["*/api/platform/characters/roles"] });
    await page.click(retry);
    await page.wait(`document.querySelector('[data-characters-mounted] ${retry}')`);
    await page.command("Network.setBlockedURLs", { urls: [] });
    await page.click(retry);
    await page.wait("document.querySelector('[data-character-body] [data-roles-act=add]')");
    assert.equal(await page.evaluate("document.querySelector('[data-character-body]').ariaBusy"), null);
    await page.click("[data-character-body] [data-roles-act=add]");
    await page.wait("document.querySelector('#roles-add-title') && document.activeElement.matches('[data-roles-act=add]')");
    assert.equal(await page.evaluate("['.roles-page', '[data-character-body]', '[aria-labelledby=roles-add-title]'].every(selector => { const el = document.querySelector(selector); return el.clientWidth > 0 && el.scrollWidth <= el.clientWidth; })"), true);
    await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await page.wait("!document.querySelector('#roles-add-title') && document.activeElement.matches('[data-roles-act=add]')");
  } finally {
    await browser.close();
  }
});

const pickerChrome = sharedGoalChrome();

test("Turning off a role asks inline and changes only the confirmed scope, with undo", sandboxTimeout, async t => {
  const b = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome: pickerChrome });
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
  const b = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome: pickerChrome });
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
