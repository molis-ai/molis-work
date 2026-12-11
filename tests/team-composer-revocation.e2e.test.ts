import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { markTeamRevoked, resumeTeamEvictions } from "@molis-ai/molis-work-app-local-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { ensureStorageSpace, homeSqlitePath, personalStorageSpace, readSqliteStore, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { ChromeHarness, locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { serveTestHost } from "./fixtures/test-home.js";
import { testShelfRoot } from "./shelf-direct-actions.js";

function savedDrafts(home: string): number {
  const file = homeSqlitePath(home, "home");
  return existsSync(file) ? readSqliteStore(file, db => db.prepare("SELECT 1 FROM sqlite_schema WHERE name='team_page_drafts'").get()
    ? Number(db.prepare("SELECT count(*) AS drafts FROM team_page_drafts").get()?.drafts) : 0) : 0;
}

test("T7: unsent project Home assistant text reaches personal Shelf after revocation", { timeout: 90_000 }, async t => {
  const executable = locateTestChrome();
  if (!executable) { t.skip("Chrome is required for the project Home composer"); return; }
  const installation = realpathSync(mkdtempSync(join(tmpdir(), "team-composer-revocation-")));
  t.after(() => rmSync(installation, { recursive: true, force: true }));
  const issuer = "https://auth.example.test", userId = "composer-author", app = "work";
  const personal = personalStorageSpace(issuer, app, userId), team = teamStorageSpace(issuer, app, "composer-team");
  const personalHome = join(installation, "spaces", personal.spaceId);
  const teamHome = join(installation, "teams", personal.spaceId, team.spaceId);
  ensureStorageSpace(personalHome, personal);
  (await openMolisWorkProjectCatalog({ homeDirectory: personalHome })).close();
  ensureStorageSpace(teamHome, team);
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: teamHome });
  let projectId: string, otherProjectId: string;
  try {
    projectId = (await catalog.createProject({ display_name: "Team project", actor_id: "teammate" })).project_id;
    otherProjectId = (await catalog.createProject({ display_name: "Other team project", actor_id: "teammate" })).project_id;
  } finally {
    catalog.close();
  }
  const projectPath = "/projects/" + encodeURIComponent(projectId);
  const key = "molis.assistant.new-draft:" + projectId;
  let revoked = false;
  const host = await serveTestHost(null, { home: teamHome, assertAccountCurrent() {
    if (revoked) throw new ActionError("actions.forbidden", "Team access ended");
  } });
  let browser: ChromeHarness | undefined;
  const input = { personalHome, teamHome, userId, assertCurrent() {} };
  const shared = "Words filled from a team page:";
  const draft = "  My unsent project Home text\nwith two lines";
  try {
    await assert.rejects(host.web.post("/api/assistant/composer-draft", { key, value: "outside a project" }), { status: 400 });
    assert.equal(savedDrafts(teamHome), 0);
    const personalHost = await serveTestHost(null, { home: personalHome });
    try {
      const project = await personalHost.createProject("Personal project");
      await assert.rejects(personalHost.web.post("/projects/" + encodeURIComponent(project.project_id) + "/api/assistant/composer-draft",
        { key, value: "outside a team Home" }), { code: "actions.forbidden" });
      assert.equal(savedDrafts(personalHome), 0);
    } finally {
      await personalHost.close();
    }
    browser = await ChromeHarness.start(installation, { executable });
    const page = await browser.page();
    const selector = "[data-assistant-composer] .mw-composer__input";
    const field = `document.querySelector(${JSON.stringify(selector)})`;
    await page.command("Page.navigate", { url: host.origin + projectPath + "/" });
    await page.wait(`!!${field} && !!window.molisComposerProgram`, { timeoutMs: 30_000 });
    // Hold the generic composer's debounce so the production input event must save on its own.
    await page.evaluate(`{
      const schedule = window.setTimeout;
      window.setTimeout = (fn, wait, ...args) => schedule(fn, wait === 500 ? 60_000 : wait, ...args);
      const request = globalThis.molisWorkRequest;
      window.testComposerWrites = [];
      globalThis.molisWorkRequest = Object.assign((path, options) => {
        const result = request(path, options);
        if (!path.endsWith("/api/assistant/composer-draft") || typeof options.body?.value !== "string") return result;
        testComposerWrites.push(options.body.value);
        const gated = testComposerWrites.length === 1
          ? result.then(async saved => { await new Promise(resolve => window.releaseFirstComposerWrite = resolve); return saved; })
          : result;
        gated.then(() => { window.testSavedComposerDraft = options.body.value; },
          () => { window.testRefusedComposerDraft = options.body.value; });
        return gated;
      }, request);
    }`);
    await page.evaluate(`${field}.value = ${JSON.stringify(shared)};
      ${field}.dispatchEvent(new Event("input", { bubbles: true }));`);
    await page.wait("!!window.releaseFirstComposerWrite");
    await page.click(selector);
    await page.evaluate(`${field}.setSelectionRange(${shared.length}, ${shared.length})`);
    await page.command("Input.insertText", { text: draft.slice(0, 11) });
    await page.command("Input.insertText", { text: draft.slice(11, 26) });
    await page.command("Input.insertText", { text: draft.slice(26) });
    assert.deepEqual(await page.evaluate("testComposerWrites"), [shared]);
    await page.evaluate("window.releaseFirstComposerWrite()");
    await page.wait(`window.testSavedComposerDraft === ${JSON.stringify(shared + draft)}`);
    assert.deepEqual(await page.evaluate("testComposerWrites"), [shared, shared + draft]);
    assert.equal(await page.evaluate(`localStorage.getItem(${JSON.stringify(key)})`), null);
    assert.deepEqual(await host.web.post("/projects/" + encodeURIComponent(otherProjectId) + "/api/assistant/composer-draft", { key }), { value: null });
    markTeamRevoked(input);
    revoked = true;
    const late = "Too late after team revocation";
    await page.fill(selector, late);
    await page.wait(`window.testRefusedComposerDraft === ${JSON.stringify(late)}`);
  } finally {
    try { await browser?.close(); } finally { await host.close(); }
  }
  await resumeTeamEvictions(input);
  assert.equal(existsSync(teamHome), false);
  const shelfRoot = testShelfRoot(personalHome);
  const contents = readdirSync(shelfRoot, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile() && entry.name.endsWith(".txt"))
    .map(entry => readFileSync(join(entry.parentPath, entry.name), "utf8"));
  assert.equal(contents.length, 1);
  const [source, body] = contents[0]!.split("\n\n");
  assert.deepEqual(JSON.parse(source!), { teamId: team.teamId, spaceId: team.spaceId, userId, owner: "assistant",
    projectId, key: JSON.stringify(["system", key, null]), revision: 2 });
  assert.equal(body, draft);
});
