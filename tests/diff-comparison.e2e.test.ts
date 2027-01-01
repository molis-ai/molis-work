import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { CODING_CHANGESET_TYPE } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { DIFF_PLUGIN_ID } from "@molis-ai/molis-work-plugin-diff";
import { GIT_PLUGIN_ID } from "@molis-ai/molis-work-plugin-git";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { partitionInstallation, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { diffPageText } from "./fixtures/diff-page-text.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";

test("129-2 Diff opens the two pinned versions, escapes file content and refreshes without reading live edits", { timeout: 120_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const project = await home.project("Shipping notes", [DIFF_PLUGIN_ID, CODING_PLUGIN_ID]);
  const { project_id } = project;
  const prefix = "/projects/" + project_id, directory = join(home.home, "shipping-notes");
  await mkdir(directory);
  const { workspace_id } = await setProjectDefaultFolder(home.web, project_id, directory);
  const file = join(directory, "notes.txt");
  const before = "Ship on Friday\n";
  const fees = (rate: string) => Array.from({ length: 480 }, (_, i) =>
    i % 8 === 0 || (i >= 80 && i < 144) ? `  fee-${i} ${rate}\n` : `Item ${i}\n`).join("");
  const original = before + fees("old");
  await writeFile(file, original);
  await home.web.post(prefix + "/api/materials/capture", { workspace_id, path: ["notes.txt"],
    fingerprint: createHash("sha256").update(original).digest("hex"), port: "before" });
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1440, 900);
    const frame = await pluginFrameBrowser(t, { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) }, DIFF_PLUGIN_ID);
    const next = prefix + "/?openPlugin=" + DIFF_PLUGIN_ID;
    await page.command("Page.enable");
    await page.command("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
      const send = window.fetch;
      window.fetch = (url, init) => window.diffLost && /\\/state(?:\\?|$)/.test(String(url?.url ?? url)) ? Promise.reject(new TypeError('Lost')) : send(url, init);
    })()` });
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=en&next=" + encodeURIComponent(next) });
    await frame.waitFor("document.querySelector('[data-phase=waiting]')?.textContent.includes('Before')", 30_000);
    const instructions = await frame.evaluate<string>("document.querySelector('[data-phase=waiting]').innerText");
    assert.equal(await page.evaluate("!!document.querySelector('[data-companion-content]')"), false);
    const materials = '[data-coding-companion=workbench][data-companion="' + DIFF_PLUGIN_ID + '"] [data-companion-open=materials]';
    assert.equal(await frame.evaluate(`document.querySelector(${JSON.stringify(materials)})?.textContent.trim()`), "Open project materials");
    assert.doesNotMatch(await frame.evaluate<string>("document.body.innerText"), /diff\.stage\./);
    const after = 'Ship <em>on Monday</em> </script><script>window.ran=true</script>';
    await writeFile(file, after + "\n" + fees("new"));
    await frame.click(materials);
    await page.wait("document.querySelector('[data-side-files-root]')?.checkVisibility()");
    assert.equal(await page.evaluate("document.body.dataset.desktopSurface"), DIFF_PLUGIN_ID);
    await page.click('[data-side-file] span[title="notes.txt"]');
    await page.wait(`document.querySelector('[data-side-materials-window]')?.textContent.includes(${JSON.stringify(after)})`);
    await page.click("[data-side-materials=pin]");
    for (const selector of ["[data-side-materials=pin]", "[data-side-materials-menu] [data-port=after]"]) {
      const item = await page.evaluate<string>(`document.querySelector(${JSON.stringify(selector)}).innerText.trim()`);
      assert.ok(item && instructions.includes(item), `the missing version is found under ${item}`);
    }
    await page.click("[data-side-materials-menu] [data-port=after]");
    await frame.waitFor("document.querySelector('[data-phase=ready] .mw-diff-rows')", 30_000);
    const rows = "document.querySelector('.mw-diff-rows').textContent";
    assert.ok(await frame.evaluate(rows + ".includes('Ship on Friday')"));
    assert.ok(await frame.evaluate(rows + ".includes(" + JSON.stringify(after) + ")"));
    assert.equal(await frame.evaluate("!!(window.ran || document.querySelector('.mw-diff-rows :is(em,script)'))"), false);
    const read = diffPageText("en");
    assert.deepEqual(await frame.evaluate(`[...document.querySelectorAll(".diff-versions > span")].map(el => el.innerText)`),
      [read("diff.column.before"), "→", read("diff.column.after")], "two independent captures can have the same version number");
    const line = (fee: string) => `[...document.querySelectorAll('.mw-diff-rows code')].find(el => el.textContent.includes('${fee}'))`;
    const inView = (element: string) => `(el => {
      const r = el.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight && r.height > 0 &&
        el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    })(${element})`;
    // The general frame helper centers targets before pressing them. A sticky control is already visible.
    const pressLayout = async (toggle: string) => {
      const point = await frame.evaluate<{ x: number; y: number }>(`(() => {
        const box = document.querySelector('${toggle}').getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      })()`);
      const offset = await page.evaluate<{ x: number; y: number }>(`(() => {
        const box = document.querySelector('iframe[data-plugin-frame="${DIFF_PLUGIN_ID}"]').getBoundingClientRect();
        return { x: box.left, y: box.top };
      })()`);
      for (const type of ["mousePressed", "mouseReleased"]) {
        await page.command("Input.dispatchMouseEvent", { type, x: offset.x + point.x, y: offset.y + point.y, button: "left", clickCount: 1 });
      }
    };
    // A run of replacements keeps the two versions far apart in unified mode.
    for (const fee of ["fee-112 old", "fee-112 new", "fee-240 new"]) {
      const current = line(fee);
      await frame.evaluate(current + ".scrollIntoView({ block: 'center', behavior: 'instant' })");
      for (const mode of ["split", "unified"]) {
        const toggle = `[data-diff-layout="${mode}"]`;
        assert.ok(await frame.evaluate(inView(`document.querySelector('${toggle}')`)), "the layout control stays within reach");
        await pressLayout(toggle);
        await frame.waitFor(`document.querySelector('.mw-diff')?.dataset.mode === '${mode}'`);
        assert.ok(await frame.evaluate(inView(current)), fee + " stays in view in " + mode);
      }
    }
    await pressLayout('[data-diff-layout="split"]');
    await frame.waitFor("!!document.querySelector('.mw-diff-split')");
    for (const [width, mode] of [[390, "unified"], [1440, "split"]] as const) {
      await page.viewport(width, 900);
      await frame.waitFor(`document.querySelector('.mw-diff')?.dataset.mode === '${mode}'`);
      assert.ok(await frame.evaluate(inView(line("fee-240 new"))), "the same change stays visible at width " + width);
    }
    await pressLayout('[data-diff-layout="unified"]');
    await frame.waitFor("!document.querySelector('.mw-diff-split')");
    await writeFile(file, "Live only\n");
    await frame.evaluate("document.querySelector('[data-companion-list]').scrollTop = 0");
    // Reading again brings the same fixed content, so what is on show stays as it is, with the reader's place in it.
    await frame.evaluate(`(() => { const original = window.molisWorkRequest; window.reads = 0; window.firstRows = document.querySelector('.mw-diff-rows');
      window.molisWorkRequest = Object.assign(async (...input) => { const answer = await original(...input); window.reads += 1; return answer; }, original); })()`);
    await frame.click("[data-companion-refresh]");
    await frame.waitFor("window.reads > 0 && document.querySelector('[data-companion]').getAttribute('aria-busy') === 'false'", 30_000);
    assert.equal(await frame.evaluate("window.firstRows.isConnected"), true);
    assert.ok(await frame.evaluate(rows + ".includes(" + JSON.stringify(after) + ")"));
    assert.equal(await frame.evaluate(rows + ".includes('Live only')"), false);
    // A reading that is lost leaves the comparison and the reader's place in it.
    const retry = "document.querySelector('[data-companion-status] [data-molis-failure-step=retry]')";
    await frame.evaluate("document.querySelector('[data-companion-list]').scrollTop = 400");
    await page.evaluate("window.diffLost = true");
    await frame.evaluate("document.querySelector('[data-companion-refresh]').click()");
    await frame.waitFor(retry + " !== null");
    assert.deepEqual(await frame.evaluate("[window.firstRows.isConnected, document.querySelector('[data-companion-list]').scrollTop >= 400]"), [true, true]);
    await page.evaluate("window.diffLost = false");
    await frame.evaluate(retry + ".click()");
    await frame.waitFor(retry + " === null && document.querySelector('[data-companion]').getAttribute('aria-busy') === 'false'");
    assert.equal(await frame.evaluate("window.firstRows.isConnected"), true);

    // Same file and proposal twice, then the identical text once applied. The active row and receipt follow the selected occurrence.
    const { platform } = await partitionInstallation(home.host, project, CODING_PLUGIN_ID);
    const { artifact } = await home.host.withProject(project.reference, ({ processItems }) => processItems.commands.registerVersion({
      ...pinnedArtifact("Review notes"), project_id, actor_id: LOCAL_PERSON_ACTOR_ID, artifact_id: "review-notes", version: 1,
      artifact_type_id: CODING_CHANGESET_TYPE, schema_version: 1, producer: { plugin_id: CODING_PLUGIN_ID },
      content: { kind: "inline", payload: { scope: "run-frozen", run_id: "r", applied: false, coverage: "text-reviews",
        origin: { session_id: "s", runtime_session_id: "r", workspace_id, workspace_name: "Shipping notes" },
        files: [false, false, true].map((applied, i) => ({ path: "draft.txt", kind: "added", added_lines: 1, removed_lines: 0,
          review: { review_id: String(i), before_text: null, after_text: before, decision: applied ? "approved" : "rejected", execution: applied ? "applied" : "not-applied" } })) } },
    }));
    platform.wiring.publish({ plugin_id: CODING_PLUGIN_ID, port: "changeset", reference: { version_uuid: artifact.version_uuid } });
    await frame.click("[data-companion-refresh]");
    const selected = (index: number, status: string) => `document.querySelector('[data-change-index][aria-current=true]')?.dataset.changeIndex === '${index}' && document.querySelector('.diff-meta .diff-receipt')?.innerText.includes(${JSON.stringify(read(status))})`;
    await frame.waitFor(selected(0, "diff.review.rejected"));
    await frame.click("#diff-choose");
    assert.deepEqual(await frame.evaluate(`[...document.querySelectorAll('.diff-files:popover-open [data-change-index] .diff-receipt')].map(el=>el.innerText)`),
      [read("diff.review.rejected"), read("diff.review.rejected"), read("diff.review.applied")]);
    await frame.click('[data-change-index="1"]');
    await frame.waitFor(selected(1, "diff.review.rejected"));
    await page.evaluate("Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } })");
    await frame.click("[data-diff-copy]");
    await frame.waitFor("document.querySelector('[data-diff-copy]').dataset.copy === 'done'");
    await frame.click('[data-diff-step="1"]');
    await frame.waitFor(selected(2, "diff.review.applied"));
    assert.equal(await frame.evaluate("document.querySelector('[data-diff-copy]').hasAttribute('data-copy')"), false,
      "even identical patches on the same path are different occurrences");
    await frame.evaluate("window.reads = 0");
    await frame.click('[data-diff-source="change-set"]');
    await frame.waitFor("window.reads > 0 && document.querySelector('[data-companion]').getAttribute('aria-busy') === 'false'");
    assert.ok(await frame.evaluate(selected(2, "diff.review.applied")));
    assert.equal(await frame.evaluate(`document.body.innerText.includes(${JSON.stringify(read("diff.review.rejected"))})`), false);
    assert.ok(await frame.evaluate(`document.querySelector('[data-diff-step="1"]').disabled`));
    await frame.click('[data-diff-source="snapshots"]');
    await frame.waitFor("document.querySelector('.mw-diff')?.dataset.group === 'snapshots'");
    await frame.click('[data-diff-source="change-set"]');
    await frame.waitFor(selected(2, "diff.review.applied"));
    await frame.click('[data-diff-step="-1"]');
    await frame.waitFor(selected(1, "diff.review.rejected"));
  } finally { await browser.close(); }
});

test("91B-3 Diff: the change pinned last is shown, the others are one press away, unchanged lines fold, and the layout and the patch are the reader's", { timeout: 100_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const { project_id } = await home.project("Opening hours", [DIFF_PLUGIN_ID, GIT_PLUGIN_ID]);
  const prefix = "/projects/" + project_id, directory = join(home.home, "shop");
  await mkdir(directory);
  const { workspace_id } = await setProjectDefaultFolder(home.web, project_id, directory);
  const git = (...args: string[]) => promisify(execFile)("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args],
    { cwd: directory, env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined } });
  const lines = Array.from({ length: 40 }, (_, at) => `line ${at + 1}`), changed = lines.with(19, "open until ten").toSpliced(20, 0, "lamp on when it rains");
  const put = async (name: string, rows: readonly string[]) => { const text = rows.join("\n") + "\n"; await writeFile(join(directory, name), text); return text; };
  const pin = async (rows: readonly string[], port: string) => { const text = await put("hours.txt", rows);
    await home.web.post(prefix + "/api/materials/capture", { workspace_id, path: ["hours.txt"], fingerprint: createHash("sha256").update(text).digest("hex"), port }); };
  await put("till.txt", ["closed"]);
  await git("init", "-b", "main"); await git("add", "."); await git("commit", "-m", "base");
  await pin(lines, "before"); await pin(changed, "after");
  await put("till.txt", ["open"]);
  await home.web.post(prefix + `/api/plugins/${GIT_PLUGIN_ID}/diff`, { workspace_id, path: ["till.txt"], side: "worktree" });
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1440, 900);
    const { click, evaluate, waitFor } = await pluginFrameBrowser(t, { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) }, DIFF_PLUGIN_ID);
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=en&next=" + encodeURIComponent(prefix + "/?openPlugin=" + DIFF_PLUGIN_ID) });
    const group = (name: string) => `document.querySelector('.mw-diff-rows')?.closest('.mw-diff').dataset.group === '${name}'`;
    const words = (selector: string) => evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(selector)})].filter(node => node.checkVisibility()).map(node => node.textContent.trim().replace(/\\s+/g, ' '))`);

    // Git's change was picked last, though the project's own choice is still the two file versions.
    await waitFor(group("git-change-set"), 30_000);
    assert.deepEqual(await words("[data-diff-source]"), ["File versions", "Git change"]);
    assert.deepEqual(await words(".mw-diff-sides .mw-diff-path, .mw-diff-sides .mw-diff-counts"), ["till.txt", "+1 −1"]);
    const alignedCounts = `new Set([...document.querySelectorAll('.mw-diff-sides [data-sign]')].map(el => el.getBoundingClientRect().top)).size === 1`;
    assert.ok(await evaluate(alignedCounts), "additions and removals share one baseline alongside the filename");
    await page.click("[data-directory-toggle]");
    const fromDirectory = (source: string) => `[data-directory-plugin="${DIFF_PLUGIN_ID}"][data-directory-row="${source}"]`;
    await page.wait(`document.querySelector('${fromDirectory("snapshots")}')?.checkVisibility()`);
    await page.click(fromDirectory("snapshots"));
    await waitFor(group("snapshots"));
    await page.click(fromDirectory("git-change-set"));
    await waitFor(group("git-change-set"));
    await page.click("[data-directory-toggle]");
    await click("[data-mw-open-directory]");
    await waitFor("document.querySelectorAll('[data-page-directory-row]').length === 2");
    assert.deepEqual(await words("[data-page-directory-row]"), ["File versions", "Git change"]);
    await click('[data-page-directory-row="0"]');
    await waitFor(group("snapshots"));
    await click("[data-diff-source=git-change-set]");
    await waitFor(group("git-change-set"));
    await click("[data-diff-source=snapshots]");
    await waitFor(group("snapshots"));
    assert.deepEqual(await words(".mw-diff-sides .mw-diff-path, .mw-diff-sides .mw-diff-counts"), ["hours.txt", "+2 −1"]);
    assert.equal(await evaluate("document.querySelector('[data-diff-source=snapshots]').getAttribute('aria-pressed')"), "true");

    // Three lines around a change stay; the rest opens in place, and stays open in the other layout.
    const shownRows = () => evaluate<number>("[...document.querySelectorAll('.mw-diff-rows > li:not(.mw-diff-fold)')].filter(row => !row.hidden).length");
    assert.deepEqual([await shownRows(), await words("[data-diff-unfold]")], [9, ["Show 16 unchanged lines", "Show 17 unchanged lines"]]);
    await click("[data-diff-unfold]");
    assert.deepEqual([await shownRows(), (await words("[data-diff-unfold]")).length], [25, 1]);
    await click("[data-diff-collapse]");
    assert.equal(await shownRows(), 9);
    assert.equal(await evaluate("document.activeElement === document.querySelector('[data-diff-unfold]')"), true);
    await click("[data-diff-unfold]");
    await click("[data-diff-layout=split]");
    await waitFor("!!document.querySelector('.mw-diff-split')");
    assert.deepEqual(await words("[data-diff-unfold]"), ["Show 17 unchanged lines"]);
    assert.deepEqual(await words("[data-diff-collapse]"), ["Hide 16 unchanged lines"]);
    assert.equal(await evaluate("(row => row.querySelector('.mw-diff-left').textContent + '|' + row.querySelector('.mw-diff-right').textContent)([...document.querySelectorAll('.mw-diff-split > li[data-kind=change]')][0])"), "−line 20|+open until ten");

    await page.evaluate(`Object.defineProperty(navigator, 'clipboard', { value: { writeText: value => {
      window.copied = value; return new Promise(resolve => { window.finishCopy = resolve; });
    } } })`);
    await evaluate(`(() => { const copy = window.molisCopy;
      window.molisCopy = (...args) => (window.copyResult = copy(...args)); })()`);
    await click("[data-diff-copy]");
    await page.wait("typeof window.copied === 'string'");
    assert.match(await page.evaluate<string>("window.copied"), /^--- a\/hours\.txt\n\+\+\+ b\/hours\.txt\n@@ -17,7 \+17,8 @@\n line 17\n line 18\n line 19\n-line 20\n\+open until ten\n\+lamp on when it rains\n line 21\n/u);

    // Deliver the file version's response only once the Git comparison is on screen.
    await click("[data-diff-source=git-change-set]");
    await waitFor(group("git-change-set"));
    await page.evaluate("window.finishCopy()");
    assert.equal(await evaluate("window.copyResult"), true);
    assert.equal(await evaluate("document.querySelector('[data-diff-copy]').matches('[aria-busy], [data-copy]')"), false,
      "a late clipboard result must not claim to have copied the next comparison");
    await click("[data-diff-source=snapshots]");
    await waitFor(group("snapshots"));

    // Two columns do not fit a phone: the rows go back to one, and the choice returns with the room.
    await page.viewport(390, 844);
    await waitFor("!document.querySelector('.mw-diff-split') && !!document.querySelector('.mw-diff-rows')");
    assert.deepEqual(await words("[data-diff-layout]"), []);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    await page.viewport(1440, 900);
    await waitFor("!!document.querySelector('.mw-diff-split')");

    // Every third line changes. The 43rd line is unchanged but has 14 extra rows above it in one column.
    const sample = (side: string) => Array.from({ length: 120 }, (_, i) => (i % 3 === 1 ? side : "same") + " row " + (i + 1));
    await pin(sample("before"), "before");
    await pin(sample("after"), "after");
    await click("[data-companion-refresh]");
    await waitFor("document.querySelectorAll('.mw-diff-split > li').length === 120 && document.querySelector('.mw-diff-split').textContent.includes('after row 2')");
    const pane = "document.querySelector('[data-companion-list]')";
    const marker = "[...document.querySelectorAll('.mw-diff-after')].find(cell => cell.textContent === '43').parentElement";
    const offset = `${marker}.getBoundingClientRect().top - ${pane}.getBoundingClientRect().top`;
    await evaluate(`new Promise(done => {
      ${pane}.addEventListener('scroll', () => done(true), { once: true });
      ${pane}.scrollTop += ${offset} + 5;
    })`);
    const stayed = async () => {
      assert.ok((await evaluate<string>(`${marker}.textContent`)).includes("same row 43"));
      assert.ok(Math.abs(await evaluate<number>(offset) + 5) <= 1);
    };
    await stayed();
    await page.viewport(390, 844);
    await waitFor("document.querySelectorAll('.mw-diff-rows > li').length === 160");
    await stayed();
    await page.viewport(1440, 900);
    await waitFor("document.querySelectorAll('.mw-diff-split > li').length === 120");
    await stayed();
    await evaluate(`${pane}.scrollTop = 0`);

    // In one column already, nothing is redrawn when the room goes: the choice that no longer fits goes all the same.
    await click("[data-diff-layout=unified]");
    await waitFor("!document.querySelector('.mw-diff-split')");
    await page.viewport(390, 844);
    await waitFor("!document.querySelector('[data-diff-layouts]').checkVisibility()");
    assert.deepEqual(await words("[data-diff-layout]"), []);
    assert.ok(await evaluate(alignedCounts));
    assert.ok(await evaluate(`[document.querySelector('[data-companion-list]'),document.querySelector('[data-companion-content]')].every(el => el.scrollWidth <= el.clientWidth)`));
    await click("#diff-page-more-button");
    await waitFor("document.activeElement.matches('#diff-page-more [data-diff-materials]')");
    for (const type of ["rawKeyDown", "keyUp"]) {
      await page.command("Input.dispatchKeyEvent", { type, key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
    }
    await waitFor("document.activeElement.matches('[data-diff-refresh]')");
  } finally { await browser.close(); }
});
