import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { markTeamRevoked, resumeTeamEvictions } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { ensureStorageSpace, homeSqlitePath, personalStorageSpace, readSqliteStore, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { ChromeHarness, locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { PluginRealtimeRooms } from "../apps/local-host/dist/plugin-stage-data-http.js";
import { roomSocket } from "./fixtures/room-socket.js";
import { bindTeamCatalogAuthority } from "../apps/local-host/dist/team-spaces.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { testShelfRoot } from "./shelf-direct-actions.js";

function savedDrafts(home: string): number {
  const file = homeSqlitePath(home, "home");
  return existsSync(file) ? readSqliteStore(file, db => db.prepare("SELECT 1 FROM sqlite_schema WHERE name='team_page_drafts'").get()
    ? Number(db.prepare("SELECT count(*) AS drafts FROM team_page_drafts").get()?.drafts) : 0) : 0;
}

test("T7: unsent Pages and project Home assistant text reaches personal Shelf after revocation", { timeout: 90_000 }, async t => {
  const executable = locateTestChrome();
  if (!executable) { t.skip("Chrome is required for the project Home composer"); return; }
  const installation = realpathSync(mkdtempSync(join(tmpdir(), "team-composer-revocation-")));
  t.after(() => rmSync(installation, { recursive: true, force: true }));
  const issuer = "https://auth.example.test", userId = "composer-author", app = "work", teamId = "composer-team";
  const personal = personalStorageSpace(issuer, app, userId), team = teamStorageSpace(issuer, app, teamId);
  const personalHome = join(installation, "spaces", personal.spaceId);
  const teamHome = join(installation, "teams", personal.spaceId, team.spaceId);
  ensureStorageSpace(personalHome, personal);
  (await openMolisWorkProjectCatalog({ homeDirectory: personalHome })).close();
  ensureStorageSpace(teamHome, team);
  let revoked = false;
  const assertTeamCurrent = () => {
    if (revoked) throw new ActionError("actions.forbidden", "Team access ended", { text_key: "" });
  };
  const projectAccess: import("@molis-ai/molis-work-contracts/platform/storage").TeamProjectAccess[] = [];
  const currentStatus = () => ({ teamId, role: "OWNER", active: true, seatAssigned: true, syncEnabled: true, readOnly: false,
        limitBytes: 0, usedBytes: 0, planCode: null, creditBalance: null,
        membershipId: "m", workbenchEpoch: 0, projectEpoch: "1".repeat(64), projectTemplate: { revision: 0, plugins: [] }, projectAccess, abilities: { invokeAI: true, manageAI: false, createProject: true, deleteProject: true, restoreProject: true, purgeProject: true, manageProjectPlugins: true } } as const);
  t.after(bindTeamCatalogAuthority(teamHome, {
    assertCurrent: assertTeamCurrent, currentStatus, readStatus: async () => currentStatus(),
  }));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: teamHome });
  let projectId: string, otherProjectId: string;
  try {
    projectId = (await catalog.createProject({ display_name: "Team project", actor_id: "teammate" })).project_id;
    otherProjectId = (await catalog.createProject({ display_name: "Other team project", actor_id: "teammate" })).project_id;
    catalog.addProjectPlugin({ project_id: projectId, plugin_id: PAGES_PLUGIN_ID, actor_id: "teammate" });
  } finally {
    catalog.close();
  }
  for (const id of [projectId, otherProjectId]) {
    projectAccess.push({ projectId: id, role: "manager", explicitRole: "manager", responsible: 1, deleted: 0, epoch: 0, revision: 1 });
  }
  const projectPath = "/projects/" + encodeURIComponent(projectId);
  const pages = openPagesStore(teamHome, projectId);
  const sharedNote = "Team note: ";
  const document = pages.create({ title: "Shared page", body: {type:"doc",content:[{type:"paragraph", attrs:{note:sharedNote}, content:[{type:"text",text:"Shared paragraph"}]}]} });
  pages.comments.append({ page_id: document.id, thread_id: "posted", request_id: "seed", body: "Existing thread", anchor: { kind: "document" } });
  pages.close();
  const key = "molis.assistant.new-drafts:" + projectId;
  const participant = {kind:"human",userId,id:"member"};
  const lease = {signal:new AbortController().signal,assertCurrent:assertTeamCurrent,async accessToken(){return "test";}};
  // Authorize the page and accept its seed, then withhold acknowledgements across navigation.
  const ownTitle=" 我的标题", ownBody="一骏的正文";
  let sentTitle = false, sentBody = false;
  let seed: unknown;
  let setRoomReadOnly: (locked: boolean) => void;
  const teamRealtime = new PluginRealtimeRooms(()=>({endpoint:"https://sync.invalid",teamId,lease}),()=>false,async (_,target,signal)=>{
    const socket = roomSocket(data=>{
      const message = JSON.parse(data);
      if (message.type === "op" && message.value.seed && !seed) {
        seed = {...message,seq:1,participant};
        socket.emit("message",JSON.stringify(seed));
      }
      if (message.type === "op") {
        if (message.value.title === document.title + ownTitle) sentTitle = true;
        for (const edit of message.value.edits ?? []) {
          if (edit.next?.content?.some((part: { text?: string }) => part.text?.includes(ownBody))) sentBody = true;
        }
      }
    });
    signal.addEventListener("abort",()=>socket.terminate(),{once:true});
    setImmediate(()=>{
      if (seed && target.channel==="room" && !target.after) socket.emit("message",JSON.stringify(seed));
      const ready = (readOnly: boolean) => socket.emit("message",JSON.stringify({type:"ready",readOnly,participant}));
      if (target.channel === "room") setRoomReadOnly = ready;
      ready(false);
    });
    return socket;
  });
  const host = await serveTestHost(null, { home: teamHome, assertAccountCurrent: assertTeamCurrent, teamRealtime });
  let browser: ChromeHarness | undefined;
  const input = { personalHome, teamHome, userId, assertCurrent() {} };
  const shared = "Words filled from a team page:";
  const draft = "  My unsent project Home text\nwith two lines";
  const comment = "  My unsent Pages comment\nwith two lines";
  const note = "My addition to the team note";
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
    await page.viewport(1280, 800);
    const frames = {
      command: browser.command.bind(browser),
      on: browser.on.bind(browser),
      evaluate: <T>(expression: string) => page.evaluate<T>(expression),
      sessionId: page.sessionId,
    };
    const commentsTab = `plugin:${PAGES_PLUGIN_ID}/comments`;
    const commentsOwner = `iframe[data-side-frame][src*="/side/${PAGES_PLUGIN_ID}/comments"]`;
    const documentFrame = await pluginFrameBrowser(t, frames, PAGES_PLUGIN_ID);
    const comments = await pluginFrameBrowser(t, frames, PAGES_PLUGIN_ID, commentsOwner);
    const pagesUrl = `${host.origin}${projectPath}/?${new URLSearchParams({ openPlugin: PAGES_PLUGIN_ID, openItem: document.id })}`;
    const openComments = async (title = "Shared page", duringRestore?: () => Promise<void>) => {
      const { errorText } = await page.command<{ errorText?: string }>("Page.navigate", { url: pagesUrl });
      assert.equal(errorText, undefined, "a cancelled reload would still show the original drafts");
      await documentFrame.waitFor(`document.querySelector('[data-pages-title]')?.value === ${JSON.stringify(title)}`);
      await page.wait(`document.querySelector('[data-side-tool="${commentsTab}"]:not([hidden])')`);
      assert.equal(await page.evaluate(`document.dispatchEvent(new CustomEvent('molis:side-open',{ detail:{tab:${JSON.stringify(commentsTab)}}, cancelable:true }))`), false);
      if (duringRestore) await duringRestore();
      await comments.waitFor("document.querySelector('[data-comment-form]:not([hidden]) textarea:not([disabled])')").catch(async error => {
        const state = await comments.evaluate('({text: document.body.innerText, comments: !!document.querySelector("[data-pages-comments]"), form: document.querySelector("[data-comment-form]")?.hidden, disabled: document.querySelector("[data-comment-draft]")?.disabled})');
        throw new Error(JSON.stringify(state), {cause: error});
      });
    };
    await openComments();
    await documentFrame.waitFor("document.querySelector('.ProseMirror')?.isContentEditable === true");
    await comments.click('[data-comment-mode="notes"]');
    const noteField = "[data-comment-notes] textarea";
    const noteFieldRef = `document.querySelector(${JSON.stringify(noteField)})`;
    await comments.waitFor(`${noteFieldRef}?.value === ${JSON.stringify(sharedNote)}`);
    await comments.click(noteField);
    await comments.evaluate(`${noteFieldRef}.setSelectionRange(${sharedNote.length}, ${sharedNote.length})`);
    await page.command("Input.insertText", { text: note });
    await comments.waitFor(`${noteFieldRef}?.hasAttribute('data-draft-kept') && ${noteFieldRef}.value === ${JSON.stringify(sharedNote + note)}`);
    setRoomReadOnly!(true);
    await documentFrame.waitFor("document.querySelector('.ProseMirror')?.isContentEditable === false");
    await comments.click("[data-comment-notes] .mw-btn--secondary");
    await comments.waitFor("document.querySelector('[data-comment-error]:not([hidden])')?.textContent.length > 0");
    assert.equal(await comments.evaluate(noteFieldRef + ".value"), sharedNote + note);
    assert.equal(await documentFrame.evaluate("document.querySelector('.ProseMirror [data-pages-note]').dataset.pagesNote"), sharedNote);
    setRoomReadOnly!(false);
    await documentFrame.waitFor("document.querySelector('.ProseMirror')?.isContentEditable === true");
    await comments.click('[data-comment-mode="comments"]');
    await comments.click('[data-comment-new]');
    await comments.click("[data-comment-draft]");
    await page.command("Input.insertText", { text: comment });
    await comments.waitFor(`document.querySelector('[data-comment-draft][data-draft-kept]')?.value === ${JSON.stringify(comment)}`);
    // Reopen from the editor between restoring the selected thread and receiving its actual text.
    const reading = Promise.withResolvers<string>();
    const off = browser.on("Fetch.requestPaused", (event, session) => {
      if (session !== page.sessionId) return;
      const body = JSON.parse((event.request as { postData?: string }).postData ?? "{}");
      const requestId = String(event.requestId);
      if (body.key?.startsWith("form-draft:pages-comment:") && !("value" in body)) reading.resolve(requestId);
      else void page.command("Fetch.continueRequest", { requestId });
    });
    await page.command("Fetch.enable", { patterns: [{ urlPattern: "*/api/host/plugin-page-drafts*" }] });
    try {
      await openComments("Shared page", async () => {
        const requestId = await reading.promise;
        await documentFrame.click("[data-pages-comments-open]");
        assert.equal(await comments.evaluate("document.querySelector('[data-comment-draft]').disabled"), true);
        await page.command("Fetch.continueRequest", { requestId });
      });
    } finally {
      off();
      await page.command("Fetch.disable");
    }
    await comments.waitFor(`document.querySelector('[data-comment-draft]').value === ${JSON.stringify(comment)}`);
    await documentFrame.waitFor("document.querySelector('.ProseMirror')?.isContentEditable === true");
    await documentFrame.click("[data-pages-title]");
    await documentFrame.evaluate("document.querySelector('[data-pages-title]').setSelectionRange(11,11)");
    await page.command("Input.insertText", { text: ownTitle });
    await documentFrame.click(".ProseMirror");
    await documentFrame.evaluate("getSelection().collapse(document.querySelector('.ProseMirror p').firstChild, 2)");
    await page.command("Input.imeSetComposition", {text:"yijun",selectionStart:5,selectionEnd:5});
    await page.command("Input.insertText", { text: ownBody });
    await documentFrame.waitFor(`document.querySelector('.ProseMirror').textContent.includes(${JSON.stringify(ownBody)})`);
    // The side drafts predate this edit. Only the room's own sends establish that its local
    // append finished, including the final IME text, before accepting the leave prompt.
    for (const deadline = Date.now() + 5_000; !sentTitle || !sentBody || savedDrafts(teamHome) < 3;) {
      assert.ok(Date.now() < deadline, "the team Home kept the side drafts and sent both unacknowledged room edits");
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    // The room withholds acknowledgements, so Pages can ask to leave even with drafts stored locally.
    await page.command("Page.enable");
    t.after(browser.on("Page.javascriptDialogOpening", (dialog, session) => {
      if (session !== page.sessionId || dialog.type !== "beforeunload") return;
      void page.command("Page.handleJavaScriptDialog", { accept: true }).catch(error => t.diagnostic(String(error)));
    }));
    await openComments("Shared page"+ownTitle);
    await documentFrame.waitFor(`document.querySelector('[data-pages-title]').value === ${JSON.stringify("Shared page"+ownTitle)}
      && document.querySelector('.ProseMirror').textContent.includes(${JSON.stringify(ownBody)})`);
    await comments.waitFor(`document.querySelector('[data-comment-draft]').value === ${JSON.stringify(comment)}`);
    await comments.click("[data-comment-picker] summary");
    await comments.click("[data-comment-threads] button");
    await comments.waitFor("document.querySelector('[data-comment-messages] article p')?.textContent === 'Existing thread'");
    await openComments("Shared page"+ownTitle);
    await comments.waitFor("document.querySelector('[data-comment-messages] article p')?.textContent === 'Existing thread'");
    await comments.click("[data-comment-new]");
    await comments.waitFor(`document.querySelector('[data-comment-draft]').value === ${JSON.stringify(comment)}`);
    await comments.click('[data-comment-mode="notes"]');
    await comments.waitFor(`${noteFieldRef}?.value === ${JSON.stringify(sharedNote + note)}`);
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
        // One list for every window: this one's draft is its only entry.
        const { text } = JSON.parse(options.body.value).at(-1);
        testComposerWrites.push(text);
        const gated = testComposerWrites.length === 1
          ? result.then(async saved => { await new Promise(resolve => window.releaseFirstComposerWrite = resolve); return saved; })
          : result;
        gated.then(() => { window.testSavedComposerDraft = text; },
          () => { window.testRefusedComposerDraft = text; });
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
  assert.equal(contents.length, 5);
  const recovered = contents.map(file => {
    const separator = file.indexOf("\n\n");
    return { source: JSON.parse(file.slice(0, separator)), body: file.slice(separator + 2) };
  });
  const assistant = recovered.find(file => file.source.owner === "assistant");
  assert.ok(assistant);
  assert.deepEqual(assistant.source, { teamId: team.teamId, spaceId: team.spaceId, userId, owner: "assistant",
    projectId, key: JSON.stringify(["system", key, "0"]), revision: 2 });
  assert.equal(assistant.body, draft);
  const pageDrafts = recovered.filter(file => file.source.owner === "94020ba8-1177-4976-a21a-f2ee58b702e2");
  for (const pageDraft of pageDrafts) {
    assert.equal(pageDraft.source.teamId, team.teamId);
    assert.equal(pageDraft.source.spaceId, team.spaceId);
    assert.equal(pageDraft.source.userId, userId);
    assert.equal(pageDraft.source.projectId, projectId);
  }
  assert.deepEqual(pageDrafts.map(file => file.body).sort(), [comment, note, ownBody, ownTitle].sort());
});

test("T7: held team assistant messages preserve base across in-flight typing and failed sends, and untouched prefills never reach Shelf", { timeout: 90_000 }, async t => {
  const executable = locateTestChrome();
  if (!executable) { t.skip("Chrome is required for the project Home composer"); return; }
  const installation = realpathSync(mkdtempSync(join(tmpdir(), "team-held-revocation-")));
  t.after(() => rmSync(installation, { recursive: true, force: true }));
  const issuer = "https://auth.example.test", userId = "held-author", app = "work", teamId = "held-team";
  const personal = personalStorageSpace(issuer, app, userId), team = teamStorageSpace(issuer, app, teamId);
  const personalHome = join(installation, "spaces", personal.spaceId);
  const teamHome = join(installation, "teams", personal.spaceId, team.spaceId);
  ensureStorageSpace(personalHome, personal);
  (await openMolisWorkProjectCatalog({ homeDirectory: personalHome })).close();
  ensureStorageSpace(teamHome, team);
  let revoked = false;
  const assertTeamCurrent = () => {
    if (revoked) throw new ActionError("actions.forbidden", "Team access ended", { text_key: "" });
  };
  const projectAccess: import("@molis-ai/molis-work-contracts/platform/storage").TeamProjectAccess[] = [];
  const currentStatus = () => ({ teamId, role: "OWNER", active: true, seatAssigned: true, syncEnabled: true, readOnly: false,
        limitBytes: 0, usedBytes: 0, planCode: null, creditBalance: null,
        membershipId: "m", workbenchEpoch: 0, projectEpoch: "1".repeat(64), projectTemplate: { revision: 0, plugins: [] }, projectAccess, abilities: { invokeAI: true, manageAI: false, createProject: true, deleteProject: true, restoreProject: true, purgeProject: true, manageProjectPlugins: true } } as const);
  t.after(bindTeamCatalogAuthority(teamHome, {
    assertCurrent: assertTeamCurrent, currentStatus, readStatus: async () => currentStatus(),
  }));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: teamHome });
  let projectId: string;
  try {
    projectId = (await catalog.createProject({ display_name: "Team held project", actor_id: "teammate" })).project_id;
  } finally {
    catalog.close();
  }
  projectAccess.push({ projectId, role: "manager", explicitRole: "manager", responsible: 1, deleted: 0, epoch: 0, revision: 1 });
  const projectPath = "/projects/" + encodeURIComponent(projectId);
  const key = "molis.assistant.new-drafts:" + projectId;
  const host = await serveTestHost(null, { home: teamHome, assertAccountCurrent: assertTeamCurrent });
  let browser: ChromeHarness | undefined;
  const input = { personalHome, teamHome, userId, assertCurrent() {} };
  const shared = "Team confidential prefill: ";
  const ownHeld = "my edited message";
  const untouched = "Untouched team prefill only";
  const ownNext = "typed while send was in flight";
  try {
    browser = await ChromeHarness.start(installation, { executable });
    const page = await browser.page();
    await page.viewport(1280, 800);
    const selector = "[data-assistant-composer] .mw-composer__input";
    const field = `document.querySelector(${JSON.stringify(selector)})`;
    const sendBtn = "[data-assistant-composer] [data-composer-send]";
    await page.command("Page.navigate", { url: host.origin + projectPath + "/" });
    await page.wait(`!!${field} && !!window.molisComposerProgram`, { timeoutMs: 30_000 });
    await page.evaluate(`{
      const request = globalThis.molisWorkRequest;
      window.__pendingSends = [];
      globalThis.molisWorkRequest = Object.assign((path, options) => {
        if (path.endsWith("/api/assistant/send")) {
          return new Promise((_resolve, reject) => {
            window.__pendingSends.push(() => reject(Object.assign(new Error("send refused"), { status: 400 })));
          });
        }
        return request(path, options);
      }, request);
    }`);
    const readEntries = async () => {
      const { value } = await host.web.post<{ value: string | null }>(projectPath + "/api/assistant/composer-draft", { key });
      return value ? JSON.parse(value) as Array<{ id: string; text: string; draft?: true; base?: string }> : [];
    };

    // 1. Team prefill + user edit -> send -> type 2 edits in flight -> fail send -> held entry keeps team base.
    await page.evaluate(`${field}.value = ${JSON.stringify(shared)}; ${field}.dispatchEvent(new Event("input", { bubbles: true }));`);
    await page.click(selector);
    await page.evaluate(`${field}.setSelectionRange(${shared.length}, ${shared.length})`);
    await page.command("Input.insertText", { text: ownHeld });
    for (const deadline = Date.now() + 5_000; !(await readEntries()).some(one => one.text === shared + ownHeld && one.base === shared);) {
      assert.ok(Date.now() < deadline, "edited team draft saved with team base");
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    await page.click(sendBtn);
    await page.wait("window.__pendingSends.length === 1");
    await page.click(selector);
    await page.command("Input.insertText", { text: "first " });
    await page.command("Input.insertText", { text: "second" });
    await page.evaluate("window.__pendingSends.shift()()");
    for (const deadline = Date.now() + 5_000; !(await readEntries()).some(one => !one.draft && one.text === shared + ownHeld && one.base === shared);) {
      assert.ok(Date.now() < deadline, "failed send kept as held entry with team base");
      await new Promise(resolve => setTimeout(resolve, 25));
    }

    // 2. Untouched team prefill -> send -> type while in flight -> fail send -> held entry carries no base.
    await page.evaluate(`${field}.value = ${JSON.stringify(untouched)}; ${field}.dispatchEvent(new Event("input", { bubbles: true }));`);
    for (const deadline = Date.now() + 5_000; !(await readEntries()).some(one => one.draft && one.text === untouched && one.base === undefined);) {
      assert.ok(Date.now() < deadline, "untouched team prefill saved without base");
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    await page.click(sendBtn);
    await page.wait("window.__pendingSends.length === 1");
    await page.click(selector);
    await page.command("Input.insertText", { text: ownNext });
    await page.evaluate("window.__pendingSends.shift()()");
    for (const deadline = Date.now() + 5_000; !(await readEntries()).some(one => !one.draft && one.text === untouched && one.base === undefined)
      || !(await readEntries()).some(one => one.draft && one.text === ownNext && one.base === "");) {
      assert.ok(Date.now() < deadline, "untouched held entry without base and typed draft both stored");
      await new Promise(resolve => setTimeout(resolve, 25));
    }

    markTeamRevoked(input);
    revoked = true;
  } finally {
    try { await browser?.close(); } finally { await host.close(); }
  }
  await resumeTeamEvictions(input);
  assert.equal(existsSync(teamHome), false);
  const shelfRoot = testShelfRoot(personalHome);
  const contents = readdirSync(shelfRoot, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile() && entry.name.endsWith(".txt"))
    .map(entry => readFileSync(join(entry.parentPath, entry.name), "utf8"));
  const bodies = contents.map(file => file.slice(file.indexOf("\n\n") + 2));
  assert.deepEqual(bodies.sort(), [ownHeld, ownNext].sort(), "only user-authored text reaches Shelf; neither team prefill leaks");
  for (const body of bodies) {
    assert.equal(body.includes(shared), false);
    assert.equal(body.includes(untouched), false);
  }
});
