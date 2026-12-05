// @requires-platform darwin
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connector-host";
import { MOLIS_WORK_THEME_STORAGE_KEY } from "@molis-ai/molis-work-design-system";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { chooseWithKeyboard, checkDiscardChoice, retainedSheetNotes } from "./fixtures/install-sheet.js";
import { captureHostLog, molisWorkHostProjectReference, withConnectorConnections, type HostLogEntry } from "@molis-ai/molis-work-app-local-host";
import { fixture, mac } from "./fixtures/home-sandbox.js";
import { reviewEvidenceUrl } from "./fixtures/review-evidence.js";
import { newPublisher, signedPackage, withOwnerFiles } from "./fixtures/code-package.js";
import { serveTestHost } from "./fixtures/test-home.js";

// BL-915 (specs/visual-ui-experience/work-items/batch27-sandbox-recovery/spec.md, option A chosen by the user 2026-11-11): on the 插件 page, an
// uninstall that left something in place says so where the row was: each kind with why, what became of the rest, and 「知道了」. A clean-up
// that stopped part way is said and retried in the same row. Real Host, real signed packages, the person's own clicks.
// Batch 109-3 (user decision 2026-11-28): a signed package is installed into a project and taken off there, so what it left is said in that
// project's 插件 settings, in its own list; taken off with its data kept, the rest is said to be kept for the same plugin.

test("BL-915 B27-UN-02 B27-UN-04 B27-UN-05 a signed package taken off in a project shows what it left in place of its row in that project's 插件 list until 「知道了」, and a stopped clean-up is said and retried in its row, by pointer and by keyboard", { ...mac, timeout: 240_000 }, async t => {
  const h = await fixture(t), served = await serveTestHost(null, { home: h.home, host: h.host });
  const directory = await mkdtemp(join(tmpdir(), "b27-uninstall-retained-")), shots = fileURLToPath(reviewEvidenceUrl("b27-uninstall-retained"));
  let browser: ChromeHarness | undefined;
  t.after(async () => { try { await browser?.close(); await served.close(); } finally { await rm(directory, { recursive: true, force: true }); } });
  await mkdir(shots, { recursive: true });

  const project = await served.createProject("插件设置"), settings = `/projects/${project.project_id}/settings/plugins`;
  const trust = `/projects/${project.project_id}/api/plugin-trust`;
  /** Installs a signed package into this project through the project's own doors, as the 插件 page does. */
  const installHere = async (bundle: PluginPackageBundle) => {
    const pending = await served.web.post(`${trust}/install/preview`, { bundle }) as { preview_id: string };
    await served.web.post(`${trust}/install/confirm`, { preview_id: pending.preview_id, consent: true });
    return (await served.web.get(`${trust}/overview`) as { plugins: Array<{ plugin_id: string; install_id: string }> })
      .plugins.find(plugin => plugin.plugin_id === bundle.payload.manifest.plugin_uuid)!.install_id;
  };
  // An account bound to the installation (S-71): an uninstall takes the binding off with the last installation, unless the Home's install table
  // cannot be read to tell; then it is kept, and said so (RAC-863).
  const connection = withConnectorConnections(h.home, store => store.createToken({ serviceId: "github", displayName: "GitHub", token: randomUUID() }));
  const keep = async (pluginId: string) => {
    const bundle = signedPackage(newPublisher(), undefined, { pluginId });
    const installId = await installHere(bundle);
    withConnectorConnections(h.home, store => store.bind({ scopeId: pluginBindingScope({ install_id: installId }), pluginId, slotId: "account", serviceId: "github", connectionId: connection.connection_id }));
    return { name: bundle.payload.manifest.name, version: bundle.payload.manifest.version, bound: () => withConnectorConnections(h.home, store => store.binding(pluginBindingScope({ install_id: installId }), pluginId, "account")) !== null };
  };
  /** The Home's install table cannot be opened afresh until the uninstall has asked who still holds the installation (the running Host's own connection stays). */
  const holdersUnreadable = () => {
    const table = join(h.home, "plugin-runtime", "plugin-runtime.db"), seen: HostLogEntry[] = [];
    let readable = false;
    const restore = () => { if (!readable) { readable = true; chmodSync(table, 0o600); } };
    const stopLog = captureHostLog(Object.assign(seen, { push(entry: HostLogEntry) { if (entry.event === "installation_holders_unreadable") restore(); return Array.prototype.push.call(seen, entry); } }));
    chmodSync(table, 0o000);
    let stopped = false;
    const done = () => { restore(); if (!stopped) { stopped = true; stopLog(); } return seen.some(entry => entry.event === "installation_holders_unreadable"); };
    t.after(done);
    return done;
  };
  const kept = await keep("c1903a2b-8bf7-4fc1-bea1-d584042b9fe5");

  browser = await ChromeHarness.start(directory, { executable: requiredHeadlessTestBrowser() });
  const page = await browser.page();
  await page.command("Runtime.enable");
  await page.viewport(1024, 900);
  /** Load a page and wait until the old document is gone and the project's plugin list is drawn. */
  const go = async (path: string | null) => {
    await page.evaluate("window.beforeLoad = true").catch(() => undefined);
    await page.command(path === null ? "Page.reload" : "Page.navigate", path === null ? {} : { url: served.origin + path });
    for (let tries = 0; ; tries++) {
      try { if (await page.evaluate<boolean>("!window.beforeLoad && document.readyState === 'complete' && !!document.querySelector('[data-plugin-trust-list] details')")) break; } catch { /* the page is between documents */ }
      assert.ok(tries < 150, `the page loads: ${path}`); await new Promise(resolve => setTimeout(resolve, 100));
    }
  };
  await go(settings);
  const press = async (scope: string, label: string) => {
    await page.wait(`[...document.querySelectorAll(${JSON.stringify(scope + " button")})].some(b => b.textContent === ${JSON.stringify(label)} && !b.disabled)`);
    await page.evaluate(`[...document.querySelectorAll(${JSON.stringify(scope + " button")})].find(b => b.textContent === ${JSON.stringify(label)} && !b.disabled).click()`);
  };
  /** One key, pressed and let go, as the person's keyboard sends it. */
  const key = async (name: "Tab" | "Enter") => {
    const code = name === "Tab" ? 9 : 13, text = name === "Enter" ? "\r" : undefined;
    await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: name, code: name, windowsVirtualKeyCode: code, ...(text ? { text } : {}) });
    await page.command("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: name, windowsVirtualKeyCode: code });
  };
  const focused = () => page.evaluate<string>("document.activeElement?.textContent?.trim() ?? ''");
  /** Tab until the focused control says `label`, checking each stop is inside `scope`; a control the keyboard cannot reach fails here. */
  const tabTo = async (label: string, scope: string) => {
    for (let stops = 0; stops < 12; stops++) {
      await key("Tab");
      if (await focused() === label) return;
      assert.equal(await page.evaluate(`!!document.activeElement?.closest(${JSON.stringify(scope)})`), true, `focus stays in ${scope} on the way to ${label}`);
    }
    assert.fail(`the keyboard reaches ${label}`);
  };
  const list = "[data-plugin-trust-list]", result = list + " .plugin-trust-result";
  const open = (name: string) => page.evaluate(`[...document.querySelectorAll('${list} details')].find(d => d.querySelector('summary').textContent.includes(${JSON.stringify(name)})).open = true`);

  // B47-K3: the Settings page in each of the three languages; a language change loads it again (rule 93), and both rows stay one line of words.
  const { plugins } = await served.web.get<{ plugins: ProjectPluginInstalledView[] }>(`${trust}/overview`);
  const shipped = plugins.find(row => !row.uninstall_target && (row.state === "running" || row.state === "installed"));
  const signed = plugins.find(row => row.plugin_id === "c1903a2b-8bf7-4fc1-bea1-d584042b9fe5");
  assert.ok(shipped && signed);
  assert.ok(signed.uninstall_target);
  assert.deepEqual([signed.name, signed.version, signed.state, signed.publisher_label], [kept.name, kept.version, "running", null]);
  const projectStatus = `document.getElementById(${JSON.stringify("plugin-trust-description-project-" + shipped.install_id)})?.querySelector("span")`;
  const keptSummary = `document.getElementById(${JSON.stringify("plugin-trust-description-project-" + signed.install_id)})?.closest('summary')`;
  for (const [lang, host, fromPackage, running, installed] of [
    ["en", "Comes with Molis Work", "Installed from a package", "Running", "Installed"],
    ["ja", "Molis Work 付属", "パッケージからインストール", "実行中", "インストール済み"],
    ["zh", "Molis Work 自带", "从安装包装的", "运行中", "已安装"],
  ] as const) {
    await go(`/locale?lang=${lang}&next=${encodeURIComponent(settings)}`);
    const projectText = host + " · " + (shipped.state === "running" ? running : installed);
    // An installed package carries no trust level (decision 70): its row says where it came from, as the platform tells it, and whether it runs.
    const signedText = fromPackage + " · " + running;
    await page.wait(`document.documentElement.lang.startsWith(${JSON.stringify(lang)}) && ${projectStatus}?.textContent === ${JSON.stringify(projectText)} &&
      ${keptSummary}?.querySelector(".setting-copy > strong")?.textContent === ${JSON.stringify(kept.name + " · " + kept.version)} &&
      ${keptSummary}?.querySelector(".setting-copy > span").textContent === ${JSON.stringify(signedText)}`,
      { describe: `[${projectStatus}?.textContent, ${keptSummary}?.textContent, document.documentElement.lang]` });
  }
  await open(kept.name);
  // Taken off keeping its data: what was left is said in this project's list, and the rest is said to be kept, not deleted.
  let unreadable = holdersUnreadable();
  await press(list, "卸载并保留数据");
  await press("dialog[open]", "卸载并保留数据");
  await page.wait(`document.querySelector('${result}') !== null`, { describe: "document.querySelector('[data-plugin-trust-error]')?.innerText" });
  assert.equal(unreadable(), true, "the uninstall could not read who still holds the installation");
  const shown = await page.evaluate<{ text: string; tone: string; focused: boolean; kinds: number; marks: number; rows: number }>(`(() => {
    const result = document.querySelector('${result}'), alert = result.querySelector('.mw-alert');
    return { text: result.innerText, tone: alert.className, focused: document.activeElement === result, kinds: result.querySelectorAll('.plugin-trust-kept > li').length,
      marks: result.querySelectorAll('.plugin-trust-kept svg').length, rows: [...document.querySelectorAll('${list} summary')].filter(s => s.textContent.includes(${JSON.stringify(kept.name)})).length };
  })()`);
  assert.match(shown.text, new RegExp(`已卸载 ${kept.name} · 有 1 项留下了`, "u"));
  assert.match(shown.text, /连接账号的绑定/u); assert.match(shown.text, /有的资料读不了，没法确认还有没有在用，先留着/u);
  assert.match(shown.text, /其余数据都保留着，以后再装同一个插件时会接着用。/u);
  assert.doesNotMatch(shown.text, /其余数据已经删除/u, "data kept is not said to be deleted");
  assert.doesNotMatch(shown.text, /plugin-install-|github|com\.example/u, "no id or account reference is shown");
  assert.match(shown.tone, /mw-alert--warning/u, "something to check is a warning, not just information");
  assert.deepEqual([shown.focused, shown.kinds, shown.marks, shown.rows], [true, 1, 1, 0], "focus moves to the result, one kind with its mark, the row is gone");
  assert.equal(await page.evaluate("document.querySelector('[data-plugin-trust-home] .plugin-trust-result')"), null, "said in the project's own list, not the Home's");
  assert.equal(await page.evaluate("document.querySelector('[data-settings-toast], [data-toast]')?.classList.contains('is-visible') ?? false"), false, "no toast competes with it");
  assert.equal(kept.bound(), true);
  await page.screenshot(join(shots, "kept-1024-zh-light.png"));
  await page.viewport(390, 844, true);
  assert.equal(await page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), true, "no sideways scroll at 390");
  await page.screenshot(join(shots, "kept-390-zh-light.png"));
  // B27-UN-05: at 1440 the result keeps its row's place and width, inside the page's column.
  await page.viewport(1440, 950);
  const wide = await page.evaluate<{ fits: boolean; inColumn: boolean }>(`(() => {
    const result = document.querySelector('${result}').getBoundingClientRect(), list = document.querySelector('${list}').getBoundingClientRect();
    return { fits: document.documentElement.scrollWidth <= window.innerWidth, inColumn: result.left >= list.left - 1 && result.right <= list.right + 1 };
  })()`);
  assert.deepEqual(wide, { fits: true, inColumn: true }, "at 1440 the result sits in the list's column, no sideways scroll");
  await page.screenshot(join(shots, "kept-1440-zh-light.png"));
  await page.viewport(1024, 900);
  await press(list, "知道了");
  await page.wait(`document.querySelector('${result}') === null`);
  assert.doesNotMatch(await page.evaluate<string>(`document.querySelector('${list}').innerText`), new RegExp(kept.name, "u"), "put away, and the plugin is not listed");

  // Taken off deleting its data, in English and dark, by keyboard alone from the row's own summary: open it, reach the button, confirm in the
  // dialog, put the result away. The rest is said to be deleted.
  const deleted = await keep("908d4d37-0efd-4c02-9c2d-a186b7930868");
  // Dark is the app's own theme, as the appearance setting stores it (a viewport change resets emulated media, so it is not the browser's).
  await page.evaluate(`localStorage.setItem(${JSON.stringify(MOLIS_WORK_THEME_STORAGE_KEY)}, "dark")`);
  await go(`/locale?lang=en&next=${encodeURIComponent(settings)}`);
  await page.evaluate(`[...document.querySelectorAll('${list} summary')].find(s => s.textContent.includes(${JSON.stringify(deleted.name)})).focus()`);
  await key("Enter");
  assert.equal(await page.evaluate("document.activeElement.closest('details').open"), true, "Enter on the summary opens the row");
  await tabTo("Uninstall and delete data", `${list} details[open]`);
  unreadable = holdersUnreadable();
  await key("Enter");
  await page.wait("!!document.querySelector('dialog[open]') && !!document.activeElement?.closest('dialog[open]')", { describe: "document.activeElement?.outerHTML" });
  await tabTo("Uninstall and delete data", "dialog[open]");
  await key("Enter");
  await page.wait(`document.querySelector('${result}') !== null`, { describe: "document.querySelector('[data-plugin-trust-error]')?.innerText" });
  assert.equal(unreadable(), true);
  assert.equal(await page.evaluate(`document.activeElement === document.querySelector('${result}')`), true, "the result takes the focus");
  const english = await page.evaluate<string>(`document.querySelector('${result}').innerText`);
  for (const words of [`${deleted.name} is uninstalled · 1 left in place`, "Account connections", "Some data couldn’t be read to check whether it’s still in use, so it was kept", "Everything else was deleted.", "Got it"]) assert.ok(english.includes(words), words);
  assert.equal(english.match(/[㐀-鿿]/u), null, "no Chinese is left in English");
  assert.equal(deleted.bound(), true);
  const dark = "document.documentElement.dataset.resolvedTheme";
  assert.equal(await page.evaluate<string>(dark), "dark", "the dark screenshots are of the dark theme");
  await page.screenshot(join(shots, "kept-1024-en-dark.png"));
  await page.viewport(1440, 950);
  assert.equal(await page.evaluate<string>(dark), "dark", "still dark at 1440");
  await page.screenshot(join(shots, "kept-1440-en-dark.png"));
  await page.viewport(1024, 900);
  await tabTo("Got it", result);
  await key("Enter");
  await page.wait(`document.querySelector('${result}') === null`);
  assert.equal(await page.evaluate("!!document.activeElement && document.activeElement !== document.body && !!document.activeElement.closest('[data-plugin-trust-settings]')"), true,
    "put away by keyboard, the focus stays in the plugin settings, not lost to the page");
  await page.evaluate(`localStorage.removeItem(${JSON.stringify(MOLIS_WORK_THEME_STORAGE_KEY)})`);
  await go(`/locale?lang=zh&next=${encodeURIComponent(settings)}`);

  // B27-UN-05: a package installed in this project whose clean-up stops part way is said and retried in the project's list, and once nothing is
  // left it goes with the usual short note, nothing listed in its place. It declares its own files, so its clean-up is the one that removes
  // their folder and stops at a link (S-64).
  const projectPackage = signedPackage(newPublisher(), withOwnerFiles, { pluginId: "a7b8dc2f-542d-40b1-81eb-c1e7d6cfd761" }), projectName = projectPackage.payload.manifest.name;
  const projectInstall = await installHere(projectPackage);
  const projectFiles = join(h.home, "projects", project.project_id, "plugin-files"), projectHeld = projectFiles + "-held", projectOutside = mkdtempSync(join(tmpdir(), "b27-outside-project-"));
  t.after(() => rmSync(projectOutside, { recursive: true, force: true }));
  mkdirSync(join(projectOutside, projectInstall));
  mkdirSync(join(h.home, "projects", project.project_id), { recursive: true });
  const projectMoved = existsSync(projectFiles);
  if (projectMoved) renameSync(projectFiles, projectHeld);
  symlinkSync(projectOutside, projectFiles);
  await go(null);
  await page.wait(`[...document.querySelectorAll('[data-plugin-trust-list] summary')].some(s => s.textContent.includes(${JSON.stringify(projectName)}))`);
  await page.evaluate(`[...document.querySelectorAll('[data-plugin-trust-list] details')].find(d => d.querySelector('summary').textContent.includes(${JSON.stringify(projectName)})).open = true`);
  await press("[data-plugin-trust-list]", "卸载并删除数据");
  await press("dialog[open]", "卸载并删除数据");
  await page.wait("document.querySelector('[data-plugin-trust-list] .mw-alert--danger') !== null && document.activeElement?.textContent === '重试卸载'", { describe: "document.querySelector('[data-plugin-trust-list]')?.innerText" });
  assert.match(await page.evaluate<string>("document.querySelector('[data-plugin-trust-list] .mw-alert--danger').innerText"), /卸载没做完/u);
  assert.equal(await page.evaluate("document.querySelector('[data-plugin-trust-home] .mw-alert--danger')"), null, "said in the project's own list, not the personal space's");
  await page.viewport(1440, 950);
  await page.screenshot(join(shots, "project-failed-1440-zh-light.png"));
  await page.viewport(1024, 900);
  unlinkSync(projectFiles); if (projectMoved) renameSync(projectHeld, projectFiles);
  await key("Enter");
  await page.wait(`![...document.querySelectorAll('[data-plugin-trust-list] summary')].some(s => s.textContent.includes(${JSON.stringify(projectName)}))`, { describe: "document.querySelector('[data-plugin-trust-list]')?.innerText" });
  assert.equal(await page.evaluate("document.querySelector('[data-plugin-trust-list] .plugin-trust-result')"), null, "nothing was left in the project, so nothing is listed");
  assert.equal(existsSync(join(projectOutside, projectInstall)), true, "the folder outside the Home was never deleted through the link");
});

test("B47-K2 B47-K3 importing a signed package in Settings keeps or discards real notes in three languages and widths", { ...mac, timeout: 300_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null); if (!browser) return;
  const ref = molisWorkHostProjectReference({ projectId: browser.projectId!, databasePath: browser.databasePath });
  const rig = await retainedSheetNotes(browser.localHost!, ref, browser.web);
  const panel = "[data-plugin-trust-preview]", discard = panel + " .mw-btn--danger";
  for (const width of [1440, 1024, 390]) for (const lang of ["zh", "en", "ja"] as const) {
    await browser.setViewport(width, 960);
    const { next, before, saved } = await rig.uninstallKeepingNote();
    // Open Settings after the fixture uninstalls, so its list shows the same state as a person importing the replacement.
    // The language is chosen as the page opens: a change loads the page again (rule 93), so it is not made under an open confirmation.
    await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + `/locale?lang=${lang}&next=${encodeURIComponent(`/projects/${ref.project_id}/settings/plugins`)}` }, browser.sessionId));
    await browser.waitFor(`document.documentElement.lang.startsWith(${JSON.stringify(lang)}) && document.querySelector('[data-plugin-trust-bound]')`);
    for (const proceed of [false, true]) {
      // Deliver the selected file to the same file input the system picker uses.
      await browser.evaluate(`(() => { const input = document.querySelector('[data-plugin-trust-pick]'), files = new DataTransfer();
        files.items.add(new File([${JSON.stringify(JSON.stringify(next))}], 'notes.json', { type: 'application/json' }));
        input.files = files.files; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await browser.waitFor(`document.querySelector('${panel} .mw-btn--primary')`);
      await browser.click(panel + " .mw-btn--primary");
      await browser.waitFor(`document.querySelector('${discard}') && document.activeElement.matches('[data-install-focus]')`);
      if (!proceed) await checkDiscardChoice(browser, lang, width, discard, "settings", next);
      const choice = proceed ? discard : panel + " .mw-btn--secondary";
      if (width === 1024 && lang === "en") await chooseWithKeyboard(browser, choice);
      else await browser.click(choice);
      await browser.waitFor(`document.querySelector('${panel}').hidden`);
      if (proceed) assert.deepEqual(await rig.notes("notes.list"), []);
      else {
        assert.deepEqual(await saved(), before);
        assert.ok(await browser.evaluate("document.activeElement.matches('[data-plugin-trust-choose]')"));
      }
    }
  }
});
