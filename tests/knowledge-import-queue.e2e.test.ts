import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openProjectVersionStores } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import { seedBoard } from "./fixtures/goal-application.js";
import { withBody } from "./fixtures/artifacts.js";
import { REVIEW_EVIDENCE, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

async function openImport(t: Parameters<typeof openGoalBrowser>[0], language: "zh" | "en" | "ja" = "zh") {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { chrome });
  if (!b) return null;
  const target = `/projects/${b.projectId}/`;
  const entry = language === "zh" ? target : `/locale?lang=${language}&next=${encodeURIComponent(target)}`;
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + entry }, b.sessionId));
  await b.waitFor("Boolean(document.querySelector('[data-knowledge-import-dialog]'))", 15_000);
  await b.evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'files' } }))");
  await b.waitFor("Boolean(document.querySelector('[data-knowledge-import-open]')?.getClientRects().length)", 10_000);
  await b.click("[data-knowledge-import-open]");
  await b.waitFor("document.querySelector('[data-knowledge-import-dialog]')?.open === true");
  const root = await b.command<{ root: { nodeId: number } }>("DOM.getDocument", {}, b.sessionId);
  const input = await b.command<{ nodeId: number }>("DOM.querySelector", { nodeId: root.root.nodeId, selector: "[data-knowledge-import-pick]" }, b.sessionId);
  return Object.assign(b, {
    pick: (files: string[]) => b.command("DOM.setFileInputFiles", { nodeId: input.nodeId, files }, b.sessionId),
    idle: () => b.waitFor("!document.querySelector('[data-knowledge-import-dialog]').hasAttribute('aria-busy')", 240_000),
    rows: () => b.evaluate<Array<{ name: string; failed: boolean; done: boolean }>>("[...document.querySelectorAll('[data-knowledge-import-picked] li')].map(row => ({ name: row.querySelector('span').textContent, failed: row.classList.contains('is-failed'), done: row.classList.contains('is-done') }))"),
    // Each saved version with its body, which the 成果库 keeps in the Home's asset store (batch 111-3b).
    records: () => openProjectVersionStores(b.store).artifacts.query.listArtifacts(b.projectId!).map(row => withBody(b.homeDirectory, row)),
  });
}

test("SLIM-20-L1h QEA-05 importing a selection stores all 201 files exactly once", { timeout: 360_000 }, async t => {
  const b = await openImport(t, "en"); if (!b) return;
  const folder = join(b.homeDirectory, "chosen"); await mkdir(folder);
  const files = Array.from({ length: 201 }, (_, index) => join(folder, `document-${index}.txt`));
  await Promise.all(files.map((file, index) => writeFile(file, `Document ${index}: independently identifiable content.`)));
  await b.pick(files);
  await b.waitFor("document.querySelectorAll('[data-knowledge-import-picked] li').length === 201");
  await b.click("[data-knowledge-import-submit]"); await b.idle();
  assert.equal(b.records().length, 201);
  await b.setViewport(390, 844);
  await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] }, b.sessionId);
  await b.waitFor("document.documentElement.dataset.resolvedTheme === 'light'");
  assert.match(await b.evaluate<string>("document.querySelector('[data-knowledge-import-status]').textContent"), /201 imported/);
  assert.equal(await b.evaluate(`(() => {
    const dialog = document.querySelector('[data-knowledge-import-dialog]'), box = dialog.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && dialog.scrollWidth <= dialog.clientWidth;
  })()`), true, "the import result fits the narrow English dialog");
  if (shouldSaveReviewScreenshots()) {
    const evidence = `${REVIEW_EVIDENCE}/quality-experience-audit`;
    await mkdir(evidence, { recursive: true });
    const shot = await b.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, b.sessionId);
    await writeFile(`${evidence}/import-complete-en-390-light.png`, Buffer.from(shot.data, "base64"));
  }
  await b.setViewport(1440, 900);
  const rows = await b.rows();
  assert.equal(rows.length, 201);
  assert.ok(rows.every(row => row.done && !row.failed));
  const records = b.records();
  assert.equal(records.length, 201);
  assert.deepEqual(records.map(row => row.title).sort(), Array.from({ length: 201 }, (_, index) => `document-${index}`).sort());
  for (let index = 0; index < 201; index++) {
    const record = records.find(row => row.title === `document-${index}`)!;
    assert.equal((record.payload as Record<string, unknown>).content, `Document ${index}: independently identifiable content.`);
  }
  assert.equal(new Set(records.map(row => row.artifact_id)).size, 201);
  assert.equal(await b.evaluate("document.querySelector('[data-knowledge-import-submit]').disabled"), true);
  // A whole rejected batch must not keep the unattempted tail behind it forever.
  const rejected = Array.from({ length: 200 }, (_, index) => join(folder, `invalid-${index}.txt`));
  await Promise.all(rejected.map(file => writeFile(file, Buffer.from([0xff, 0xfe]))));
  const tail = join(folder, "after-rejected-batch.txt"); await writeFile(tail, "Still worth importing.");
  await b.pick([...rejected, tail]);
  await b.click("[data-knowledge-import-submit]"); await b.idle();
  assert.equal((await b.rows()).filter(row => row.failed).length, 200);
  const tailRecord = b.records().find(row => row.title === "after-rejected-batch");
  assert.equal((tailRecord?.payload as Record<string, unknown> | undefined)?.content, "Still worth importing.", "failed files do not starve the unattempted tail");
  assert.equal(b.records().length, 202);
});

test("QEA-06 retry results follow the actual files and selecting during import does not lose work", { timeout: 120_000 }, async t => {
  const b = await openImport(t); if (!b) return;
  const good = join(b.homeDirectory, "good.txt"), large = join(b.homeDirectory, "large.txt"), invalid = join(b.homeDirectory, "invalid.txt"), added = join(b.homeDirectory, "added.txt");
  const whole = "x".repeat(6 * 1024 * 1024) + "\r\n  The final line.";
  await Promise.all([writeFile(good, "First document."), writeFile(large, whole), writeFile(invalid, Buffer.from([0x80, 0x81, 0xff])), writeFile(added, "Added during the first import.")]);
  // Hold a real request before dispatch, then release it to the normal Host. Only timing is controlled; persistence is real.
  await b.evaluate(`(() => {
    const original = window.molisWorkRequest; let held = false;
    window.molisWorkRequest = Object.assign(async (...args) => {
      if (!held && String(args[0]).endsWith('/api/artifacts/import')) {
        held = true; window.__importHeld = true;
        await new Promise(resolve => { window.__releaseImport = resolve; });
      }
      return original(...args);
    }, original);
  })()`);
  await b.pick([good, large, invalid]);
  await b.click("[data-knowledge-import-submit]");
  await b.waitFor("window.__importHeld === true");
  await b.pick([added]);
  const files = '[data-knowledge-import-dialog] input[name="kind"][value="files"]';
  const online = '[data-knowledge-import-dialog] input[name="kind"][value="online"]';
  const checkBusy = async () => {
    assert.equal(await b.evaluate(`document.querySelector('${files}').matches(':checked:disabled')`), true);
    assert.equal(await b.evaluate(`document.querySelector('${online}').disabled`), true);
    assert.equal(await b.evaluate("document.querySelector('[data-knowledge-import-submit]').disabled"), true);
  };
  await checkBusy();
  await b.click('[data-knowledge-import-dialog] header [data-knowledge-import-close]');
  await b.click("[data-knowledge-import-open]");
  await checkBusy();
  await b.evaluate("window.__releaseImport()"); await b.idle();
  assert.deepEqual(await b.rows(), [
    { name: "good.txt", failed: false, done: true }, { name: "large.txt", failed: false, done: true }, { name: "invalid.txt", failed: true, done: false },
    { name: "added.txt", failed: false, done: false },
  ], "after the batch finishes, its results remain and the next file is visible before submission");
  assert.deepEqual(b.records().map(row => row.title).sort(), ["good", "large"]);
  // Once the batch finishes, switching sources must keep the pending files for retry.
  await b.click(online);
  await b.waitFor("document.querySelector('[data-knowledge-import-source] option')");
  assert.equal(await b.evaluate("document.querySelector('[data-knowledge-import-submit]').disabled"), true);
  await b.click(files);
  await b.click("[data-knowledge-import-submit]"); await b.idle();
  assert.deepEqual(await b.rows(), [
    { name: "added.txt", failed: false, done: true }, { name: "invalid.txt", failed: true, done: false },
  ], "the retry marks the invalid file and imports the new selection without repeating successful files");
  const records = b.records();
  assert.ok((records.find(row => row.title === "large")?.payload as { content: string }).content === whole, "the browser uploads the complete large text");
  assert.deepEqual(records.filter(row => row.title !== "large").map(row => [row.title, (row.payload as Record<string, unknown>).content]).sort(), [
    ["added", "Added during the first import."], ["good", "First document."],
  ]);
  await b.click("[data-knowledge-import-submit]"); await b.idle();
  assert.deepEqual(await b.rows(), [{ name: "invalid.txt", failed: true, done: false }]);
  assert.equal(b.records().length, 3);
  assert.doesNotMatch(await b.evaluate<string>("document.querySelector('[data-knowledge-import-status]').textContent"), /点击.*继续/, "a rejected file is explained by its error, not presented as another untouched batch");
  const evidence = `${REVIEW_EVIDENCE}/quality-experience-audit`;
  await mkdir(evidence, { recursive: true });
  for (const language of ["zh", "en"]) {
    if (language === "en") {
      await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/locale?lang=en&next=" + encodeURIComponent(`/projects/${b.projectId}/`) }, b.sessionId));
      await b.waitFor("Boolean(document.querySelector('[data-knowledge-import-dialog]'))");
      await b.evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'files' } }))");
      await b.waitFor("Boolean(document.querySelector('[data-knowledge-import-open]')?.getClientRects().length)");
      await b.click("[data-knowledge-import-open]");
      const { root } = await b.command<{ root: { nodeId: number } }>("DOM.getDocument", {}, b.sessionId);
      const { nodeId } = await b.command<{ nodeId: number }>("DOM.querySelector", { nodeId: root.nodeId, selector: "[data-knowledge-import-pick]" }, b.sessionId);
      await b.command("DOM.setFileInputFiles", { nodeId, files: [invalid] }, b.sessionId);
      await b.click("[data-knowledge-import-submit]"); await b.idle();
      assert.match(await b.evaluate<string>("document.querySelector('[data-knowledge-import-picked] li small').textContent"), /UTF-8/);
      assert.equal(await b.evaluate<string>("document.querySelector('[data-knowledge-import-submit]').textContent"), "Import", "the available action is not labelled as an already completed import");
    }
    for (const width of [1440, 1024, 390]) for (const theme of ["light", "dark"]) {
      await b.setViewport(width, 900);
      await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, b.sessionId);
      await b.waitFor(`document.documentElement.dataset.resolvedTheme === '${theme}'`);
      assert.equal(await b.evaluate(`(() => {
        const dialog = document.querySelector('[data-knowledge-import-dialog]'), r = dialog.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && dialog.scrollWidth <= dialog.clientWidth;
      })()`), true, "the import result fits the viewport");
      if (shouldSaveReviewScreenshots()) {
        const shot = await b.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, b.sessionId);
        await writeFile(`${evidence}/import-retry-${language}-${width}-${theme}.png`, Buffer.from(shot.data, "base64"));
      }
    }
  }
});

test("QEA-07 dropping a folder keeps every eligible selection beyond 400 and skips dependency directories", { timeout: 120_000 }, async t => {
  const b = await openImport(t); if (!b) return;
  const folder = join(b.homeDirectory, "drop-folder"), ignored = join(folder, "node_modules");
  await mkdir(ignored, { recursive: true });
  await Promise.all(Array.from({ length: 401 }, (_, index) => writeFile(join(folder, `file-${index}.txt`), `File ${index}`)));
  await writeFile(join(ignored, "ignored.txt"), "Not a source file.");
  const point = await b.evaluate<{ x: number; y: number }>("(() => { const r = document.querySelector('[data-knowledge-import-drop]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()");
  for (const type of ["dragEnter", "dragOver", "drop"]) await b.command("Input.dispatchDragEvent", { type, ...point, data: { items: [], files: [folder], dragOperationsMask: 1 } }, b.sessionId);
  await b.waitFor("document.querySelector('[data-knowledge-import-status]').textContent.includes('401')", 15_000);
  assert.equal((await b.rows()).length, 401, "every chosen file is rendered");
  assert.equal((await b.rows()).some(row => row.name.includes("node_modules")), false);
  // A dropped directory stays reachable past the former 16-level boundary.
  await b.click("[data-knowledge-import-dialog] footer [data-knowledge-import-close]");
  await b.click("[data-knowledge-import-open]");
  await b.waitFor("document.querySelector('[data-knowledge-import-dialog]')?.open === true");
  const deepDepthVisited = await b.evaluate<number>(`(() => {
    let maxDepth = 0;
    const makeDir = (depth) => {
      maxDepth = Math.max(maxDepth, depth);
      let readOnce = false;
      return {
        isFile: false,
        isDirectory: true,
        name: "level-" + depth,
        createReader: () => ({
          readEntries: (resolve) => {
            if (readOnce) {
              resolve([]);
              return;
            }
            readOnce = true;
            const entries = [{
              isFile: true,
              isDirectory: false,
              name: "note-" + depth + ".txt",
              file: (ok) => ok(new File(["depth " + depth], "note-" + depth + ".txt", { type: "text/plain" })),
            }];
            if (depth < 25) entries.push(makeDir(depth + 1));
            resolve(entries);
          },
        }),
      };
    };
    const rootEntry = makeDir(0);
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: {
        types: ["Files"],
        items: [{ webkitGetAsEntry: () => rootEntry }],
      },
    });
    document.querySelector("[data-knowledge-import-drop]").dispatchEvent(event);
    return new Promise(resolve => setTimeout(() => resolve(maxDepth), 200));
  })()`);
  assert.equal(deepDepthVisited, 25);
  await b.waitFor("document.querySelectorAll('[data-knowledge-import-picked] li').length === 26", 10_000);
  assert.ok((await b.rows()).some(row => row.name.endsWith("/note-25.txt")));
  // Additional selections append to all the previously selected files.
  await b.evaluate(`(() => {
    const entries = Array.from({ length: 205 }, (_, i) => ({
      isFile: true,
      isDirectory: false,
      name: "extra-" + i + ".txt",
      file: (ok) => ok(new File(["extra " + i], "extra-" + i + ".txt", { type: "text/plain" })),
    }));
    let readOnce = false;
    const rootEntry = {
      isFile: false,
      isDirectory: true,
      name: "wide-dir",
      createReader: () => ({
        readEntries: (resolve) => {
          if (readOnce) { resolve([]); return; }
          readOnce = true;
          resolve(entries);
        },
      }),
    };
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: { types: ["Files"], items: [{ webkitGetAsEntry: () => rootEntry }] },
    });
    document.querySelector("[data-knowledge-import-drop]").dispatchEvent(event);
  })()`);
  await b.waitFor("document.querySelectorAll('[data-knowledge-import-picked] li').length === 231", 10_000);
  assert.ok((await b.rows()).some(row => row.name.endsWith("/extra-204.txt")));

});

// QEA-06: a display path is not a file identity; the artifact service owns content deduplication.
test("QEA-06 same-named selections keep distinct contents and repeated content reuses its artifact", { timeout: 90_000 }, async t => {
  const b = await openImport(t); if (!b) return;
  const files: string[] = [];
  for (const folder of ["alpha", "bravo", "charlie"]) {
    const directory = join(b.homeDirectory, folder); await mkdir(directory);
    const file = join(directory, "report.txt"); await writeFile(file, `Report from ${folder}.`); files.push(file);
  }
  await b.pick(files.slice(0, 2));
  assert.equal((await b.rows()).length, 2, "same-batch names do not discard distinct files");
  await b.pick([files[2]]);
  assert.equal((await b.rows()).length, 3, "later selections do not collide with a display name");
  await b.click("[data-knowledge-import-submit]"); await b.idle();
  assert.equal((await b.rows()).filter(row => row.done).length, 3);
  assert.deepEqual(b.records().map(row => (row.payload as Record<string, unknown>).content).sort(), ["Report from alpha.", "Report from bravo.", "Report from charlie."]);
  const ids = b.records().map(row => row.artifact_id).sort();
  await b.pick([files[0]]);
  await b.click("[data-knowledge-import-submit]"); await b.idle();
  assert.deepEqual(b.records().map(row => row.artifact_id).sort(), ids, "reselecting the same content reuses the stored artifact");
  assert.deepEqual(await b.rows(), [{ name: "report.txt", failed: false, done: true }]);
});

for (const rejected of [false, true]) test(`QEA-23 stopping after the current ${rejected ? "failed" : "saved"} file retains untouched selections and never repeats saved files`, { timeout: 120_000 }, async t => {
  const b = await openImport(t); if (!b) return;
  const names = ["saved", "current", "remaining", "added"];
  const files = names.map(name => join(b.homeDirectory, `${name}.txt`));
  // A byte-order mark with nothing after it is a text file to the browser, and an empty document the Host refuses.
  await Promise.all(files.map((file, index) => writeFile(file, rejected && index === 1 ? Buffer.from([0xff, 0xfe]) : `Document ${names[index]}.`)));
  // Hold the second actual success/refusal after the Host completes it. No fabricated result or store write.
  await b.evaluate(`(() => {
    const original = window.molisWorkRequest; window.__importCalls = 0;
    window.molisWorkRequest = Object.assign(async (...args) => {
      if (!String(args[0]).endsWith('/api/artifacts/import')) return original(...args);
      const call = ++window.__importCalls;
      try { return await original(...args); }
      finally { if (call === 2) { window.__importHeld = true; await new Promise(resolve => { window.__releaseImport = resolve; }); } }
    }, original);
  })()`);
  await b.pick(files.slice(0, 3)); await b.click("[data-knowledge-import-submit]");
  await b.waitFor("window.__importHeld === true", 30_000);
  await b.pick([files[3]!]);
  let staysOpen: unknown;
  try {
    await b.click("[data-knowledge-import-dialog] footer [data-knowledge-import-close]");
    staysOpen = await b.evaluate("document.querySelector('[data-knowledge-import-dialog]').open");
    if (staysOpen) {
      assert.equal(await b.evaluate("document.querySelector('[data-knowledge-import-dialog] footer [data-knowledge-import-close]').disabled"), true);
      assert.match(await b.evaluate<string>("document.querySelector('[data-knowledge-import-status]').textContent"), /当前文件/);
    }
  } finally { await b.evaluate("window.__releaseImport()"); }
  await b.idle();
  assert.equal(staysOpen, true, "stop retains the actual in-flight result instead of closing and silently continuing");
  assert.equal(await b.evaluate("window.__importCalls"), 2, "no remaining file was dispatched after stop");
  assert.deepEqual(b.records().map(row => row.title).sort(), rejected ? ["saved"] : ["current", "saved"]);
  assert.equal(await b.evaluate("document.querySelector('[data-knowledge-import-submit]').disabled"), false);
  assert.match(await b.evaluate<string>("document.querySelector('[data-knowledge-import-status]').textContent"), /2.*待导入|2.*剩余/);
  if (!rejected) await captureStoppedImport(b, "files-zh");
  await b.click("[data-knowledge-import-dialog] header [data-knowledge-import-close]");
  await b.click("[data-knowledge-import-open]");
  assert.equal(await b.evaluate("document.querySelector('[data-knowledge-import-submit]').disabled"), false, "hiding a stopped batch retains its remaining selection");
  await b.click("[data-knowledge-import-submit]"); await b.idle();
  assert.deepEqual((await b.rows()).map(row => [row.name, row.failed]), [
    ["remaining.txt", false], ["added.txt", false], ...rejected ? [["current.txt", true]] : [],
  ]);
  assert.deepEqual(b.records().map(row => [row.title, row.version]).sort(),
    (rejected ? ["added", "remaining", "saved"] : names).sort().map(name => [name, 1]));
  assert.equal(await b.evaluate("window.__importCalls"), rejected ? 5 : 4);
});

async function captureStoppedImport(b: NonNullable<Awaited<ReturnType<typeof openImport>>>, name: string) {
  const evidence = `${REVIEW_EVIDENCE}/quality-experience-audit`; await mkdir(evidence, { recursive: true });
  for (const width of [1440, 1024, 390]) for (const theme of ["light", "dark"]) {
    await b.setViewport(width, 900);
    await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, b.sessionId);
    await b.waitFor(`document.documentElement.dataset.resolvedTheme === '${theme}'`);
    assert.equal(await b.evaluate(`(() => {const d=document.querySelector('[data-knowledge-import-dialog]'),r=d.getBoundingClientRect();return r.left>=0 && r.right<=innerWidth && d.scrollWidth<=d.clientWidth;})()`), true);
    if (shouldSaveReviewScreenshots()) {
      const shot = await b.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, b.sessionId);
      await writeFile(`${evidence}/import-stopped-${name}-${width}-${theme}.png`, Buffer.from(shot.data, "base64"));
    }
  }
  await b.setViewport(1440, 900);
}

// QEA-25: a real connected source enables the normal form; a held pre-dispatch transport failure avoids external network access.
test("QEA-25 online import offers Hide while waiting and retains the result on reopening", { timeout: 90_000 }, async t => {
  const b = await openImport(t, "en"); if (!b) return;
  withConnectorConnections(b.homeDirectory, store => store.createToken({ serviceId: "notion", displayName: "Fixture", token: "fixture-only-unused-token" }));
  await b.click('[data-knowledge-import-dialog] input[name="kind"][value="online"]');
  // The sources come from the integrations' declarations once online is chosen (44C), in their order; the connected one is picked as a person would.
  await b.waitFor(`document.querySelector('[data-knowledge-import-source] option[value="notion"]')`);
  await b.evaluate(`(() => { const picker = document.querySelector('[data-knowledge-import-source]'); picker.value = 'notion'; picker.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await b.waitFor("!document.querySelector('[data-knowledge-import-submit]').disabled");
  await b.evaluate(`document.querySelector('[data-knowledge-import-url]').value='https://www.notion.so/fixture'`);
  await b.evaluate(`(() => {
    const original=window.molisWorkRequest;
    window.molisWorkRequest=Object.assign(async (...args)=>{
      if(!String(args[0]).endsWith('/api/artifacts/import'))return original(...args);
      window.__onlineHeld=true;
      await new Promise(resolve=>{window.__releaseOnline=resolve;});
      throw new Error('Fixture: document transport unavailable');
    },original);
  })()`);
  await b.click("[data-knowledge-import-submit]"); await b.waitFor("window.__onlineHeld === true");
  try {
    assert.equal(await b.evaluate("document.querySelector('[data-knowledge-import-dialog] footer [data-knowledge-import-close]').textContent"), "Hide");
    await b.click("[data-knowledge-import-dialog] footer [data-knowledge-import-close]");
    assert.equal(await b.evaluate("document.querySelector('[data-knowledge-import-dialog]').open"), false);
    await b.click("[data-knowledge-import-open]");
    assert.equal(await b.evaluate("document.querySelector('[data-knowledge-import-dialog]').hasAttribute('aria-busy')"), true);
  } finally { await b.evaluate("window.__releaseOnline()"); }
  await b.idle();
  const result = "document.querySelector('[data-knowledge-import-status]').textContent";
  assert.match(await b.evaluate<string>(result), /document transport unavailable/);
  await b.click("[data-knowledge-import-dialog] header [data-knowledge-import-close]");
  await b.click("[data-knowledge-import-open]");
  await b.waitFor("!document.querySelector('[data-knowledge-import-submit]').disabled");
  assert.match(await b.evaluate<string>(result), /document transport unavailable/);
  await b.click("[data-knowledge-import-submit]");
  await b.waitFor("document.querySelector('[data-knowledge-import-dialog]').hasAttribute('aria-busy')");
  await b.click("[data-knowledge-import-dialog] footer [data-knowledge-import-close]");
  await b.evaluate("window.__releaseOnline()"); await b.idle();
  await b.click("[data-knowledge-import-open]");
  await b.waitFor("!document.querySelector('[data-knowledge-import-submit]').disabled");
  assert.match(await b.evaluate<string>("document.querySelector('[data-knowledge-import-status]').textContent"), /document transport unavailable/);
  await b.evaluate("document.querySelector('[data-knowledge-import-url]').dispatchEvent(new Event('input'))");
  assert.equal(await b.evaluate("document.querySelector('[data-knowledge-import-status]').textContent"), "");
  assert.equal(b.records().length, 0);
});

test("knowledge editing retains newer drafts, punctuation in a keyword and the external reader identity", async t => {
  const b = await openImport(t, "en"); if (!b) return;
  const entry = fileURLToPath(new URL("../apps/workbench/src/browser/knowledge/settings-page.ts", import.meta.url));
  const bundle = buildSync({ entryPoints: [entry], bundle: true, write: false, platform: "browser", format: "iife", globalName: "editor" }).outputFiles[0]!.text;
  const result = await b.evaluate<{ sent: unknown[]; title: string; brief: string; readers: string }>(`(async () => {
    ${bundle}
    const card = { subject: { kind: "note", id: "saved" }, title: "Old", brief: "", keywords: ["ACME, Inc.", "税"], state: "ready", edited: [], outline: [] };
    const sent = [], pending = Promise.withResolvers(), redrawn = Promise.withResolvers();
    let detail, saved;
    const host = {
      api: async (path, change) => {
        if (path.startsWith("/receipts")) return { total: 2, receipts: ["transcoding-plugin", "assistant-personal-archive"].map(actor_id => ({ actor_id, audience: "mcp", at: null, chars: 1 })) };
        sent.push(change);
        if (sent.length === 1) await pending.promise;
        return { ...card, ...change };
      },
      fail: error => { throw error; }, toast() {},
      replaced: next => { saved = next; detail = editor.renderDetail(saved, host); redrawn.resolve(); }
    };
    detail = editor.renderDetail(card, host);
    const field = key => detail.querySelector("[data-knowledge-field=" + key + "]");
    const set = (key, value) => { const input = field(key); input.value = value; input.dispatchEvent(new Event("input")); };
    const submit = () => detail.querySelector("form").dispatchEvent(new Event("submit", { cancelable: true }));
    set("title", "Saved"); submit();
    set("title", "Later"); set("brief", "My new brief");
    pending.resolve(); await redrawn.promise;
    const title = field("title").value, brief = field("brief").value, readers = detail.textContent;
    set("keywords", "ACME, Inc.;A、B"); submit();
    return { sent, title, brief, readers };
  })()`);
  assert.equal(result.title, "Later");
  assert.equal(result.brief, "My new brief");
  const subject = { kind: "note", id: "saved" };
  assert.deepEqual(result.sent, [{ subject, title: "Saved" }, { subject, title: "Later", brief: "My new brief", keywords: ["ACME, Inc.;A、B", "税"] }]);
  assert.ok(result.readers.includes("transcoding-plugin"));
  assert.ok(result.readers.includes("assistant-personal-archive"));
});

test("project materials follow new imports from another entry point without replacing an open version", { timeout: 120_000 }, async t => {
  const b = await openImport(t); if (!b) return;
  await b.click("[data-knowledge-import-dialog] footer [data-knowledge-import-close]");
  const list = "document.querySelector('[data-side-files-list]')";
  const body = "document.querySelector('[data-side-files-body]')";
  await b.waitFor(`${list}.getAttribute("aria-busy") !== "true"`);
  const save = (content: string) => b.web.post(`/projects/${b.projectId}/api/artifacts/import`, {
    source: "file", source_id: "meeting-minutes", filename: "参展安排.md", title: "参展安排", content,
  });
  const row = '[data-side-file] span[title="参展安排"]';
  const id = `document.querySelector('${row}')?.closest('[data-side-file]').dataset.id`;
  await save("从西门入场");
  await b.waitFor(id);
  assert.ok(await b.evaluate(`[...${list}.querySelectorAll(".side-files-location > span")].some(folder => folder.textContent === "导入的文件")`));
  const first = await b.evaluate<string>(id);
  await b.click(row);
  await b.waitFor(`${body}.innerText.includes('从西门入场')`);
  await save("改从东门入场");
  await b.waitFor(`${id} && ${id} !== ${JSON.stringify(first)}`);
  assert.match(await b.evaluate<string>(`${body}.innerText`), /从西门入场/);
  await b.click("[data-side-files-action=back]");
  await b.click(row);
  await b.waitFor(`${body}.innerText.includes('改从东门入场')`);
  assert.doesNotMatch(await b.evaluate<string>(`${body}.innerText`), /从西门入场/);
  assert.equal(await b.evaluate(`document.querySelectorAll('${row}').length`), 1);
});

test("a failed materials refresh survives a late empty search and retries with the current filter", { timeout: 120_000 }, async t => {
  const b = await openImport(t); if (!b) return;
  await b.click("[data-knowledge-import-dialog] footer [data-knowledge-import-close]");
  const list = "document.querySelector('[data-side-files-list]')";
  await b.waitFor(`${list}.getAttribute("aria-busy") !== "true"`);
  await b.evaluate(`(() => {
    const request = window.molisWorkRequest;
    window.__refresh = { offline: true, failures: 0, searches: [] };
    const state = window.__refresh;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const here = new URL(url, location.href);
      if (state.offline && here.pathname.endsWith("/api/side/files/sources")) {
        state.failures++;
        throw Object.assign(new Error("source temporarily unavailable"), { status: 503 });
      }
      if (here.pathname.endsWith("/api/knowledge/search")) {
        state.searches.push(here.searchParams.get("q"));
        if (state.searches.length === 1) await new Promise(resolve => { state.release = resolve; });
        return { cards: [] };
      }
      return request(url, init);
    }, request);
    const filter = document.querySelector("[data-side-files-filter]");
    filter.value = "参展"; filter.dispatchEvent(new Event("input"));
  })()`);
  await b.waitFor("Boolean(window.__refresh.release)");
  await b.web.post(`/projects/${b.projectId}/api/artifacts/import`, {
    source: "file", source_id: "exhibition-list", filename: "参展名单.md", title: "参展名单", content: "周五布展",
  });
  await b.waitFor(`window.__refresh.failures > 0 && ${list}.getAttribute("aria-busy") === "false"`);
  await b.evaluate("window.__refresh.release(); new Promise(resolve => requestAnimationFrame(() => resolve(true)))");
  assert.ok(await b.evaluate(`Boolean(${list}.querySelector('[role="alert"]'))`), "source failure is still visible after search");
  assert.deepEqual(await b.evaluate("window.__refresh.searches"), ["参展"]);
  await b.evaluate("window.__refresh.offline = false");
  await b.click("[data-side-files-list] button");
  await b.waitFor(`${list}.querySelector('[data-side-file] span[title="参展名单"]') && window.__refresh.searches.length > 1`);
  assert.equal(await b.evaluate(`document.querySelector('[data-side-files-filter]').value`), "参展");
  assert.equal(await b.evaluate("window.__refresh.searches.at(-1)"), "参展");
  assert.equal(await b.evaluate(`${list}.querySelector('[role="alert"]') === null`), true);
});

test("refreshing materials follows fresh cursors only through pages already expanded", { timeout: 120_000 }, async t => {
  const b = await openImport(t); if (!b) return;
  await b.click("[data-knowledge-import-dialog] footer [data-knowledge-import-close]");
  const list = "document.querySelector('[data-side-files-list]')";
  await b.waitFor(`${list}.getAttribute("aria-busy") !== "true"`);
  await b.evaluate(`(() => {
    const request = window.molisWorkRequest;
    const item = id => ({ title: id, folder: [], subject: { id, kind: "attachment" } });
    const state = window.__pages = { version: "a", reads: [], fail: null };
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const here = new URL(url, location.href);
      if (here.pathname.endsWith("/api/side/files/sources")) {
        if (state.fail === "first") return { sources: [{ id: "reports", state: "failed", title: "Reports", error: "offline" }] };
        const page = { entries: [item(state.version + "1")], next_cursor: state.version + "2" };
        return { sources: [{ id: "reports", state: "ready", title: "Reports", page }] };
      }
      if (here.pathname.endsWith("/api/side/files/entries")) {
        const cursor = here.searchParams.get("cursor");
        state.reads.push(cursor);
        if (state.fail === "second") throw new Error("interrupted");
        return { page: { entries: [item(cursor)], next_cursor: state.version + "3" } };
      }
      if (here.pathname.endsWith("/api/knowledge/states")) return { states: [] };
      return request(url, init);
    }, request);
  })()`);
  const ids = `[...${list}.querySelectorAll("[data-side-file]")].map(row => row.dataset.id)`;
  const refresh = "[data-side-files-action=refresh]";
  await b.click(refresh);
  await b.waitFor(`${ids}.includes("a1")`);
  assert.deepEqual(await b.evaluate("window.__pages.reads"), []);
  await b.click("[data-side-files-more=reports]");
  await b.waitFor(`${ids}.includes("a2")`);
  await b.evaluate('window.__pages.version = "b"');
  await b.click(refresh);
  await b.waitFor(`${ids}.includes("b1") && ${list}.getAttribute("aria-busy") === "false"`);
  assert.deepEqual(await b.evaluate(ids), ["b1", "b2"]);
  assert.deepEqual(await b.evaluate("window.__pages.reads"), ["a2", "b2"]);

  const refreshVersion = async (version: string, fail: "first" | "second" | null = null) => {
    await b.evaluate(`Object.assign(window.__pages, ${JSON.stringify({ version, fail })})`);
    await b.click(refresh);
    const visible = fail === "first" ? `!${ids}.length` : `${ids}.includes("${version}1")`;
    await b.waitFor(`${list}.getAttribute("aria-busy") === "false" && ${visible}`);
  };
  await refreshVersion("c", "second");
  assert.deepEqual(await b.evaluate(ids), ["c1"]);
  assert.ok(await b.evaluate(`${list}.querySelector('[data-source-error]')?.textContent`));
  await refreshVersion("d");
  assert.deepEqual(await b.evaluate(ids), ["d1", "d2"], "a failed refresh must not collapse the expanded page");
  await refreshVersion("e", "first");
  assert.deepEqual(await b.evaluate(ids), []);
  await refreshVersion("f");
  assert.deepEqual(await b.evaluate(ids), ["f1", "f2"]);
  await refreshVersion("g", "second");
  await b.evaluate("window.__pages.fail = null");
  await b.click("[data-side-files-more=reports]");
  await b.waitFor(`${ids}.includes("g2")`);
  await refreshVersion("h");
  assert.deepEqual(await b.evaluate(ids), ["h1", "h2"]);
  assert.deepEqual(await b.evaluate("window.__pages.reads"), ["a2", "b2", "c2", "d2", "f2", "g2", "g2", "h2"]);
});

for (const start of ["more", "states", "refresh"] as const) {
  test(`materials keep the requested page depth during a concurrent refresh (${start} first)`, { timeout: 120_000 }, async t => {
    const b = await openImport(t); if (!b) return;
    await b.click("[data-knowledge-import-dialog] footer [data-knowledge-import-close]");
    const list = "document.querySelector('[data-side-files-list]')";
    const ids = `[...${list}.querySelectorAll("[data-side-file]")].map(row => row.dataset.id)`;
    const more = "[data-side-files-more=reports]", refresh = "[data-side-files-action=refresh]";
    await b.waitFor(`${list}.getAttribute("aria-busy") !== "true"`);
    await b.evaluate(`(() => {
      const request = window.molisWorkRequest;
      const item = id => ({ title: id, folder: [], subject: { id, kind: "attachment" } });
      const state = window.__pages = { version: "a", reads: [] };
      window.molisWorkRequest = Object.assign(async (url, init) => {
        const here = new URL(url, location.href);
        if (here.pathname.endsWith("/api/side/files/sources")) {
          const page = { entries: [item(state.version + "1")], next_cursor: state.version + "2" };
          return { sources: [{ id: "reports", state: "ready", title: "Reports", page }] };
        }
        if (here.pathname.endsWith("/api/side/files/entries")) {
          const cursor = here.searchParams.get("cursor");
          state.reads.push(cursor);
          if (cursor === "a2" && ${start === "more"}) await new Promise(resolve => { state.release = resolve; });
          return { page: { entries: [item(cursor)], next_cursor: cursor.slice(0, 1) + "3" } };
        }
        if (here.pathname.endsWith("/api/knowledge/states")) {
          const items = init.body.subjects;
          const stale = items[0].id === "a2" && ${start === "states"};
          if (stale || (items[0].id === "b1" && ${start === "refresh"})) {
            await new Promise(resolve => { state.release = resolve; });
          }
          return { states: items.map(item => ({ ...item, state: "pending" })), model_ready: !stale };
        }
        return request(url, init);
      }, request);
    })()`);
    await b.click(refresh);
    await b.waitFor(`${ids}.includes("a1")`);
    if (start !== "refresh") {
      await b.click(more);
      await b.waitFor("Boolean(window.__pages.release)");
    }
    await b.evaluate('window.__pages.version = "b"');
    await b.click(refresh);
    if (start === "refresh") {
      await b.waitFor("Boolean(window.__pages.release)");
      await b.click(more);
    } else {
      await b.waitFor(`${ids}.includes("b1")`);
    }
    await b.evaluate("window.__pages.release(); new Promise(resolve => requestAnimationFrame(() => resolve(true)))");
    await b.waitFor(`${list}.getAttribute("aria-busy") === "false"`);
    if (start === "states") {
      await b.evaluate("document.querySelector('[data-side-files-filter]').dispatchEvent(new Event('input'))");
      assert.equal(await b.evaluate(`${list}.querySelector('.side-files-state').textContent`),
        await b.evaluate("globalThis.t.text('workbench.side-panel-files.sorting')"), "old page state cannot replace current model availability");
    }
    assert.deepEqual(await b.evaluate(ids), ["b1", "b2"], "a pending click uses the refreshed cursor exactly once");
    assert.deepEqual(await b.evaluate("window.__pages.reads"), start === "refresh" ? ["b2"] : ["a2", "b2"]);
    await b.evaluate('window.__pages.version = "c"');
    await b.click(refresh);
    await b.waitFor(`${ids}.includes("c1")`);
    assert.deepEqual(await b.evaluate(ids), ["c1", "c2"], "the delayed page did not request an extra one");
  });
}

test("a one-character content search reports failure separately and can be retried", async t => {
  const b = await openImport(t); if (!b) return;
  await b.click("[data-knowledge-import-dialog] footer [data-knowledge-import-close]");
  await b.evaluate(`(() => {
    const request = window.molisWorkRequest;
    window.__searches = [];
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const here = new URL(url, location.href);
      if (!here.pathname.endsWith("/api/knowledge/search")) return request(url, init);
      window.__searches.push(here.searchParams.get("q"));
      if (window.__searches.length === 1) throw new Error("interrupted");
      return { status: window.__searches.length === 2 ? "indexing" : "complete", cards: [] };
    }, request);
    const filter = document.querySelector("[data-side-files-filter]");
    filter.value = "税"; filter.dispatchEvent(new Event("input"));
  })()`);
  await b.waitFor("Boolean(document.querySelector('[data-side-files-action=retry-search]'))");
  await b.click("[data-side-files-action=retry-search]");
  await b.waitFor("window.__searches.length === 2 && !!document.querySelector('[role=status] [data-side-files-action=retry-search]')");
  await b.click("[data-side-files-action=retry-search]");
  await b.waitFor("window.__searches.length === 3 && !document.querySelector('[data-side-files-action=retry-search]')");
  assert.deepEqual(await b.evaluate("window.__searches"), ["税", "税", "税"]);
});

test("file drops mark the receiving area and a failed binary preview can be retried in place", { timeout: 120_000 }, async t => {
  const b = await openImport(t);
  if (!b) return;
  const drag = (selector: string) => b.evaluate<boolean[]>(`(() => {
    const target = document.querySelector('${selector}');
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['hi'], 'sample.txt'));
    target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer }));
    const areas = ['[data-side-files-browse]', '[data-knowledge-import-drop]'].map(s => document.querySelector(s));
    const marked = areas.map(n => n.classList.contains('is-over'));
    target.dispatchEvent(new DragEvent('dragleave', { bubbles: true, dataTransfer }));
    return marked.concat(areas.some(n => n.classList.contains('is-over')));
  })()`);
  assert.deepEqual(await drag("[data-knowledge-import-drop]"), [false, true, false]);
  await b.click("[data-knowledge-import-dialog] footer [data-knowledge-import-close]");
  await b.waitFor("!document.querySelector('[data-knowledge-import-dialog]').open");
  assert.deepEqual(await drag("[data-side-files-list]"), [true, false, false]);
  await b.waitFor("document.querySelector('[data-side-files-list]').getAttribute('aria-busy') !== 'true'");
  await b.evaluate(`{
    const request = molisWorkRequest;
    const states = ['pending', 'failed', 'ready'].map((state, i) => ({ state, id:String(i), kind:'attachment', changed: i===2 }));
    const entries = states.map(({id, kind}) => ({ title:'report-' + id + '.bin', folder:[], subject:{id,kind}, media_type:'application/octet-stream' }));
    let attempts = 0;
    globalThis.molisWorkRequest = Object.assign(async (path, options) => {
      if (path.includes('/api/side/files/sources')) return {sources:[{id:'reports', state:'ready', title:'Reports', page:{entries, next_cursor:null}}]};
      if (path.includes('/api/knowledge/states')) return {states,model_ready:true};
      if (path.includes('/api/knowledge/card')) return {card:null};
      if (path.includes('/api/side/files/content')) {
        if (!attempts++) throw Error("offline");
        return {content:{title:'report-0.bin',media_type:'application/octet-stream',encoding:'base64',data:'AP8B',truncated:false}};
      }
      return request(path, options);
    }, request);
  }`);
  await b.click("[data-side-files-action=refresh]");
  await b.waitFor("document.querySelectorAll('[data-side-file][data-source=reports]').length === 3");
  assert.deepEqual(await b.evaluate(`[...document.querySelectorAll('[data-side-file] [data-tone]')].map(n => n.dataset.tone)`),
    ["muted", "problem", "attention"]);
  await b.click("[data-side-file][data-source=reports]");
  await b.waitFor("document.querySelector('[data-side-files-body] [role=alert]')");
  await b.click("[data-side-files-body] button");
  // A file the reader cannot show says so in place, once the retry has read it.
  await b.waitFor("document.querySelector('[data-side-files-body] .side-files-note')");
});

test("online document retry keeps the selected account, even if connection order changes", { timeout: 90_000 }, async t => {
  const b = await openImport(t, "en"); if (!b) return;
  await b.evaluate(`(() => {
    const original = molisWorkRequest;
    const offer = { source: "docs", service_id: "docs", label_ref: {owner: "workbench", key: "workbench.side-panel-files.online-document"} };
    globalThis.importedFrom = [];
    window.molisWorkRequest = Object.assign(async (url, init) => {
      if (url.endsWith("/api/artifacts/import/sources")) {
        const accounts = [["a","b"],["c","b","a"],["c"]][Math.min(2, importedFrom.length)];
        return { offered: [offer], sources: { docs: true },
          connections: accounts.map(id => ({ service_id: "docs", connection_id: id, display_name: "Workspace", account_label: id.toUpperCase(), state: "connected" })) };
      }
      if (url.endsWith("/api/artifacts/import")) {
        importedFrom.push(init.body.connection_id);
        if (importedFrom.length === 3) return { reused: true, title: "Atlas", warnings: [
          {owner: "workbench", key: "common.import.warning-notion-snapshot"},
          {owner: "workbench", key: "common.import.warning-notion-unknown-blocks"},
        ] };
        throw new Error("Fixture: document unavailable");
      }
      return original(url, init);
    }, original);
  })()`);
  await b.click('[data-knowledge-import-dialog] input[value="online"]');
  const select = "document.querySelector('[data-knowledge-import-connection]')";
  const submit = "document.querySelector('[data-knowledge-import-submit]')";
  await b.waitFor(`${select}.querySelector('option[value=b]') !== null`);
  assert.deepEqual(await b.evaluate(`[${select}.value, ${submit}.disabled, new Set([...${select}.options].filter(el => el.value).map(el => el.text)).size]`), ["", true, 2]);
  await b.evaluate(`${select}.value = 'b'; ${select}.dispatchEvent(new Event("change", {bubbles:true}));
    document.querySelector('[data-knowledge-import-url]').value = 'https://docs.example.test/test'`);
  for (let i = 0; i < 2; i++) { await b.click("[data-knowledge-import-submit]"); await b.idle(); }
  const observed = await b.evaluate(`[importedFrom, ${select}.value, ${submit}.disabled]`);
  assert.deepEqual(observed, [["b", "b"], "", true]);
  await b.evaluate(`${select}.value = 'c'; ${select}.dispatchEvent(new Event("change", {bubbles:true}))`);
  await b.waitFor(`!${submit}.disabled`);
  await b.click("[data-knowledge-import-submit]"); await b.idle();
  assert.deepEqual(await b.evaluate("importedFrom"), ["b", "b", "c"]);
  const result = await b.evaluate<string>("document.querySelector('[data-knowledge-import-status]').textContent");
  assert.ok(result.includes("Atlas"));
  for (const key of ["common.import.warning-notion-snapshot", "common.import.warning-notion-unknown-blocks"]) {
    const warning = await b.evaluate<string>(`globalThis.t.text(${JSON.stringify(key)})`);
    assert.ok(warning && warning !== key && result.includes(warning), result);
  }
});

for (const [language, width] of [["zh", 1440], ["en", 1024], ["ja", 390]] as const) test(`keyboard navigation reaches both local file pickers, then cancel (${language})`, { timeout: 90_000 }, async t => {
  const b = await openImport(t, language); if (!b) return;
  await b.command("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: false }, b.sessionId);
  assert.equal(await b.evaluate(`(() => {
    const d = document.querySelector('[data-knowledge-import-dialog]'), box = d.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && d.scrollWidth <= d.clientWidth;
  })()`), true);
  await b.evaluate("document.querySelector('[data-knowledge-import-dialog] input[value=files]').focus()");
  const visited = [];
  for (let i = 0; i < 3; i++) {
    for (const type of ["rawKeyDown", "keyUp"]) await b.command("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 }, b.sessionId);
    visited.push(await b.evaluate(`(() => {
      const el = document.activeElement;
      if (el.matches("footer [data-knowledge-import-close]")) return "cancel";
      if (el.matches("input[type=file]")) return el.webkitdirectory ? "folder" : "file";
      return el.tagName;
    })()`));
  }
  assert.deepEqual(visited, ["file","folder","cancel"]);
});

test("cancelling a pending folder drop excludes its files from the next import", { timeout: 90_000 }, async t => {
  const b = await openImport(t); if (!b) return;
  await b.evaluate(`(() => {
    const event = new Event("drop", { bubbles: true, cancelable: true });
    const entry = { isFile: true, name: "old.txt", file: ok => { window.releaseFile = () => ok(new File(["old"], "old.txt")); } };
    Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], items: [{ webkitGetAsEntry: () => entry }] } });
    document.querySelector("[data-knowledge-import-drop]").dispatchEvent(event);
  })()`);
  await b.waitFor("typeof releaseFile === 'function'");
  await b.click("[data-knowledge-import-dialog] footer [data-knowledge-import-close]");
  await b.click("[data-knowledge-import-open]");
  const file = join(b.homeDirectory, "new.txt"); await writeFile(file, "New batch.");
  await b.pick([file]);
  await b.waitFor("document.querySelector('[data-knowledge-import-picked] li')");
  await b.evaluate("releaseFile(); new Promise(resolve => requestAnimationFrame(() => resolve(true)))");
  await b.click("[data-knowledge-import-submit]"); await b.idle();
  assert.deepEqual(b.records().map(row => row.title).sort(), ["new"]);
});
